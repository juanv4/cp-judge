#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PROBLEMS_DIR = path.join(ROOT, 'problems');
const WORK_DIR = path.join(ROOT, '.work');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 8080;

const DEFAULTS = {
  title: null,
  timeLimitMs: 1000,
  memoryLimitMb: 256,
  checker: 'token',        // token | exact | float
  epsilon: 1e-6,
  compileFlags: ['-O2', '-std=c++20'],
};

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;   // corte duro de stdout del proceso
const DISPLAY_CHARS = 4000;                 // lo que mandamos al browser por campo
const KILL_GRACE_MS = 400;

const nat = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

// ---------------------------------------------------------------- problemas

async function listProblems() {
  let entries;
  try {
    entries = await fsp.readdir(PROBLEMS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    try {
      const p = await readProblem(e.name);
      out.push({
        slug: p.slug,
        title: p.title,
        timeLimitMs: p.timeLimitMs,
        memoryLimitMb: p.memoryLimitMb,
        checker: p.checker,
        testCount: p.tests.length,
      });
    } catch { /* carpeta rota: la ignoramos */ }
  }
  out.sort((a, b) => nat(a.slug, b.slug));
  return out;
}

async function readProblem(slug) {
  if (!/^[\w.-]+$/.test(slug)) throw new Error('slug invalido');
  const dir = path.join(PROBLEMS_DIR, slug);
  const st = await fsp.stat(dir);
  if (!st.isDirectory()) throw new Error('no es un problema');

  let cfg = {};
  try { cfg = JSON.parse(await fsp.readFile(path.join(dir, 'config.json'), 'utf8')); } catch {}
  const conf = { ...DEFAULTS, ...cfg };

  let statement = '';
  for (const f of ['statement.md', 'enunciado.md', 'README.md']) {
    try { statement = await fsp.readFile(path.join(dir, f), 'utf8'); break; } catch {}
  }

  const testsDir = path.join(dir, 'tests');
  let files = [];
  try { files = await fsp.readdir(testsDir); } catch {}
  const tests = [];
  for (const f of files.filter(f => f.endsWith('.in')).sort(nat)) {
    const base = f.slice(0, -3);
    let expectedPath = null;
    for (const ext of ['.out', '.ans', '.expected']) {
      const cand = path.join(testsDir, base + ext);
      if (fs.existsSync(cand)) { expectedPath = cand; break; }
    }
    tests.push({ name: base, inputPath: path.join(testsDir, f), expectedPath });
  }

  return {
    slug, dir, statement,
    title: conf.title || slug,
    timeLimitMs: Number(conf.timeLimitMs) || 1000,
    memoryLimitMb: Number(conf.memoryLimitMb) || 256,
    checker: conf.checker,
    epsilon: Number(conf.epsilon) || 1e-6,
    compileFlags: Array.isArray(conf.compileFlags) ? conf.compileFlags : DEFAULTS.compileFlags,
    tests,
  };
}

// ---------------------------------------------------------------- compilar

async function compile(code, flags) {
  const hash = crypto.createHash('sha1').update(code + '\0' + flags.join(' ')).digest('hex').slice(0, 16);
  const dir = path.join(WORK_DIR, hash);
  const exe = path.join(dir, 'sol');
  const src = path.join(dir, 'sol.cpp');

  if (fs.existsSync(exe)) {
    await fsp.utimes(dir, new Date(), new Date()).catch(() => {});
    return { ok: true, exe, dir, ms: 0, stderr: '', cached: true };
  }

  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(src, code);

  const t0 = Date.now();
  const res = await new Promise(resolve => {
    const cp = spawn('g++', [...flags, '-o', exe, src], { cwd: dir });
    let err = '';
    cp.stderr.on('data', d => { if (err.length < 200000) err += d; });
    cp.on('error', e => resolve({ code: 1, err: 'no se pudo ejecutar g++: ' + e.message }));
    cp.on('close', code => resolve({ code, err }));
  });

  pruneWorkDir().catch(() => {});
  return { ok: res.code === 0, exe, dir, ms: Date.now() - t0, stderr: res.err, cached: false };
}

async function pruneWorkDir(keep = 40) {
  const names = await fsp.readdir(WORK_DIR).catch(() => []);
  if (names.length <= keep) return;
  const stats = [];
  for (const n of names) {
    const p = path.join(WORK_DIR, n);
    const s = await fsp.stat(p).catch(() => null);
    if (s) stats.push({ p, t: s.mtimeMs });
  }
  stats.sort((a, b) => b.t - a.t);
  for (const s of stats.slice(keep)) await fsp.rm(s.p, { recursive: true, force: true }).catch(() => {});
}

// ---------------------------------------------------------------- ejecutar

function runOne({ exe, cwd, input, inputPath, timeLimitMs, memoryLimitMb }) {
  return new Promise(resolve => {
    const script = `ulimit -v ${Math.round(memoryLimitMb * 1024)} 2>/dev/null; exec "$0"`;
    const child = spawn('/bin/bash', ['-c', script, exe], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });

    const t0 = process.hrtime.bigint();
    let out = Buffer.alloc(0), err = '', outTruncated = false;
    let peakKb = 0, killedByTimeout = false, settled = false;

    const poll = setInterval(() => {
      try {
        const status = fs.readFileSync(`/proc/${child.pid}/status`, 'utf8');
        const m = /VmHWM:\s+(\d+) kB/.exec(status);
        if (m) peakKb = Math.max(peakKb, Number(m[1]));
      } catch {}
    }, 12);

    const timer = setTimeout(() => {
      killedByTimeout = true;
      try { child.kill('SIGKILL'); } catch {}
    }, timeLimitMs + KILL_GRACE_MS);

    child.stdout.on('data', d => {
      if (out.length + d.length > MAX_OUTPUT_BYTES) {
        outTruncated = true;
        try { child.kill('SIGKILL'); } catch {}
        return;
      }
      out = Buffer.concat([out, d]);
    });
    child.stderr.on('data', d => { if (err.length < 20000) err += d; });

    if (inputPath) {
      const rs = fs.createReadStream(inputPath);
      rs.on('error', () => { try { child.stdin.end(); } catch {} });
      child.stdin.on('error', () => {});
      rs.pipe(child.stdin);
    } else {
      child.stdin.on('error', () => {});
      child.stdin.end(input || '');
    }

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      resolve({
        stdout: out.toString('utf8'),
        stderr: err,
        exitCode: code,
        signal,
        timeMs: Math.round(ms),
        peakKb,
        outTruncated,
        timedOut: killedByTimeout || ms > timeLimitMs,
      });
    };

    child.on('error', e => { err += 'no se pudo ejecutar el binario: ' + e.message; finish(127, null); });
    child.on('close', finish);
  });
}

// ---------------------------------------------------------------- checkers

function tokens(s) { return s.split(/\s+/).filter(Boolean); }

function checkOutput(expected, actual, checker, eps) {
  if (checker === 'exact') {
    const norm = s => s.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
    return norm(expected) === norm(actual)
      ? { ok: true }
      : { ok: false, message: 'la salida no coincide byte a byte' };
  }

  const e = tokens(expected), a = tokens(actual);
  const n = Math.max(e.length, a.length);
  for (let i = 0; i < n; i++) {
    if (i >= e.length) return { ok: false, message: `sobran tokens: se esperaban ${e.length}, llegaron ${a.length} (extra: "${a[i]}")` };
    if (i >= a.length) return { ok: false, message: `faltan tokens: se esperaban ${e.length}, llegaron ${a.length} (falta: "${e[i]}")` };
    if (e[i] === a[i]) continue;
    if (checker === 'float') {
      const x = Number(e[i]), y = Number(a[i]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const d = Math.abs(x - y);
        if (d <= eps || d <= eps * Math.max(1, Math.abs(x))) continue;
      }
    }
    return { ok: false, message: `token #${i + 1}: se esperaba "${e[i]}", llego "${a[i]}"`, tokenIndex: i };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- veredictos

function verdictFor(run, expected, problem) {
  if (run.timedOut) return { verdict: 'TLE', message: `excedio ${problem.timeLimitMs} ms` };
  if (run.outTruncated) return { verdict: 'OLE', message: 'salida demasiado grande (>8 MB)' };
  if (run.signal || run.exitCode !== 0) {
    const memHint = run.peakKb >= problem.memoryLimitMb * 1024 * 0.92 ||
      /bad_alloc|Cannot allocate|std::length_error/.test(run.stderr);
    const how = run.signal ? `senal ${run.signal}` : `codigo de salida ${run.exitCode}`;
    if (memHint) return { verdict: 'MLE', message: `${how} — probable limite de memoria (${problem.memoryLimitMb} MB)` };
    return { verdict: 'RE', message: how };
  }
  if (expected === null) return { verdict: 'NO-ANS', message: 'el test no tiene .out esperado' };
  const chk = checkOutput(expected, run.stdout, problem.checker, problem.epsilon);
  return chk.ok ? { verdict: 'AC', message: '' } : { verdict: 'WA', message: chk.message };
}

const clip = (s, n = DISPLAY_CHARS) =>
  s == null ? null : (s.length <= n ? s : s.slice(0, n) + `\n... [recortado, ${s.length} caracteres en total]`);

// ---------------------------------------------------------------- http

function send(res, code, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 5e6) reject(new Error('body demasiado grande')); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

async function handleSubmit(req, res) {
  const body = await readBody(req);
  const problem = await readProblem(body.slug);
  const code = String(body.code || '');
  const stopOnFail = body.stopOnFail !== false;

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const emit = obj => res.write(JSON.stringify(obj) + '\n');

  const c = await compile(code, problem.compileFlags);
  emit({ type: 'compile', ok: c.ok, ms: c.ms, cached: c.cached, stderr: clip(c.stderr, 20000) });
  if (!c.ok) { emit({ type: 'done', verdict: 'CE', passed: 0, total: problem.tests.length }); return res.end(); }

  let passed = 0, maxTime = 0, maxMem = 0, firstBad = null;
  for (let i = 0; i < problem.tests.length; i++) {
    const t = problem.tests[i];
    const run = await runOne({
      exe: c.exe, cwd: c.dir, inputPath: t.inputPath,
      timeLimitMs: problem.timeLimitMs, memoryLimitMb: problem.memoryLimitMb,
    });
    const expected = t.expectedPath ? await fsp.readFile(t.expectedPath, 'utf8') : null;
    const v = verdictFor(run, expected, problem);
    if (v.verdict === 'AC') passed++;
    else if (!firstBad) firstBad = { idx: i + 1, name: t.name, verdict: v.verdict };
    maxTime = Math.max(maxTime, run.timeMs);
    maxMem = Math.max(maxMem, run.peakKb);

    emit({
      type: 'test', idx: i + 1, name: t.name,
      verdict: v.verdict, message: v.message,
      timeMs: run.timeMs, memKb: run.peakKb,
      input: clip(await fsp.readFile(t.inputPath, 'utf8')),
      expected: clip(expected),
      actual: clip(run.stdout),
      stderr: clip(run.stderr, 2000),
    });

    if (stopOnFail && v.verdict !== 'AC' && v.verdict !== 'NO-ANS') break;
  }

  emit({
    type: 'done',
    verdict: firstBad ? firstBad.verdict : (problem.tests.length ? 'AC' : 'SIN-TESTS'),
    firstBad, passed, total: problem.tests.length,
    maxTimeMs: maxTime, maxMemKb: maxMem,
  });
  res.end();
}

async function handleRun(req, res) {
  const body = await readBody(req);
  const flags = body.slug ? (await readProblem(body.slug)).compileFlags : DEFAULTS.compileFlags;
  const tl = Number(body.timeLimitMs) || 5000;
  const ml = Number(body.memoryLimitMb) || 256;

  const c = await compile(String(body.code || ''), flags);
  if (!c.ok) return send(res, 200, { compileOk: false, compileStderr: clip(c.stderr, 20000) });

  const run = await runOne({
    exe: c.exe, cwd: c.dir, input: String(body.input || ''),
    timeLimitMs: tl, memoryLimitMb: ml,
  });
  send(res, 200, {
    compileOk: true, compileMs: c.ms,
    stdout: clip(run.stdout), stderr: clip(run.stderr, 4000),
    timeMs: run.timeMs, memKb: run.peakKb,
    timedOut: run.timedOut, exitCode: run.exitCode, signal: run.signal,
  });
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/problems') return send(res, 200, await listProblems());
    if (p.startsWith('/api/problem/')) {
      const pr = await readProblem(decodeURIComponent(p.slice('/api/problem/'.length)));
      const tests = [];
      for (const t of pr.tests) {
        tests.push({
          name: t.name,
          hasExpected: !!t.expectedPath,
          input: clip(await fsp.readFile(t.inputPath, 'utf8'), 1500),
          expected: t.expectedPath ? clip(await fsp.readFile(t.expectedPath, 'utf8'), 1500) : null,
        });
      }
      return send(res, 200, {
        slug: pr.slug, title: pr.title, statement: pr.statement,
        timeLimitMs: pr.timeLimitMs, memoryLimitMb: pr.memoryLimitMb,
        checker: pr.checker, tests,
      });
    }
    if (p === '/api/submit' && req.method === 'POST') return await handleSubmit(req, res);
    if (p === '/api/run' && req.method === 'POST') return await handleRun(req, res);

    const file = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const full = path.join(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full)) return send(res, 404, { error: 'no encontrado' });
    return send(res, 200, await fsp.readFile(full, 'utf8'), MIME[path.extname(full)] || 'text/plain');
  } catch (e) {
    if (!res.headersSent) send(res, 500, { error: String(e.message || e) });
    else res.end();
  }
});

fs.mkdirSync(WORK_DIR, { recursive: true });
fs.mkdirSync(PROBLEMS_DIR, { recursive: true });
server.listen(PORT, '127.0.0.1', () => {
  console.log(`cp-judge escuchando en http://localhost:${PORT}`);
  console.log(`problemas: ${PROBLEMS_DIR}`);
});
