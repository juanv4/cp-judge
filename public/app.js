'use strict';

const $ = s => document.querySelector(s);
const el = (t, cls, txt) => { const n = document.createElement(t); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

const TEMPLATE = `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    return 0;
}
`;

const state = { problems: [], problem: null, results: [], running: false, selected: null };

// ---------------------------------------------------------------- editor

let editor = null;
function initEditor() {
  const ta = $('#code');
  if (window.CodeMirror) {
    editor = CodeMirror.fromTextArea(ta, {
      mode: 'text/x-c++src', lineNumbers: true, indentUnit: 4, tabSize: 4,
      autoCloseBrackets: true, matchBrackets: true, lineWrapping: false,
      extraKeys: {
        'Ctrl-Enter': submit,
        'Cmd-Enter': submit,
        'Shift-Ctrl-Enter': runCustom,
        Tab: cm => cm.somethingSelected() ? cm.indentSelection('add') : cm.replaceSelection('    '),
      },
    });
    $('#editorStatus').textContent = '';
  } else {
    $('#editorStatus').textContent = 'editor plano (sin conexión al CDN)';
  }
}
const getCode = () => editor ? editor.getValue() : $('#code').value;
const setCode = v => editor ? editor.setValue(v) : ($('#code').value = v);

const codeKey = slug => 'cpjudge:code:' + slug;
function saveCode() { if (state.problem) localStorage.setItem(codeKey(state.problem.slug), getCode()); }

// ---------------------------------------------------------------- problemas

async function loadProblems(keepSlug) {
  state.problems = await fetch('/api/problems').then(r => r.json());
  const list = $('#probList');
  list.innerHTML = '';
  if (!state.problems.length) {
    list.appendChild(el('div', 'empty', 'No hay problemas todavía.'));
  }
  for (const p of state.problems) {
    const li = el('li');
    li.appendChild(el('div', 'p-title', p.title));
    li.appendChild(el('div', 'p-sub', `${p.testCount} tests · ${p.timeLimitMs} ms`));
    li.onclick = () => selectProblem(p.slug);
    li.dataset.slug = p.slug;
    list.appendChild(li);
  }
  const want = keepSlug || localStorage.getItem('cpjudge:last');
  const target = state.problems.find(p => p.slug === want) || state.problems[0];
  if (target) await selectProblem(target.slug);
}

async function selectProblem(slug) {
  saveCode();
  const p = await fetch('/api/problem/' + encodeURIComponent(slug)).then(r => r.json());
  state.problem = p;
  state.results = [];
  state.selected = null;
  localStorage.setItem('cpjudge:last', slug);

  document.querySelectorAll('#probList li').forEach(li => li.classList.toggle('active', li.dataset.slug === slug));

  $('#probMeta').innerHTML =
    `<b>${esc(p.title)}</b> <span>${p.timeLimitMs} ms</span> <span>${p.memoryLimitMb} MB</span>` +
    ` <span>${p.tests.length} tests</span> <span>checker: ${esc(p.checker)}</span>`;

  setCode(localStorage.getItem(codeKey(slug)) ?? TEMPLATE);
  $('#customInput').value = localStorage.getItem('cpjudge:in:' + slug) ?? (p.tests[0]?.input ?? '');

  renderStatement(p);
  renderTests(p);
  $('#results').innerHTML = '<div class="empty">Sin envíos para este problema.</div>';
  $('#verdictBadge').innerHTML = '';
  $('#runSummary').textContent = '';
  $('#tab-detail').innerHTML = '<div class="empty">Tocá un test en Resultados para ver el diff.</div>';
  showTab('statement');
}

function renderStatement(p) {
  const host = $('#tab-statement');
  if (!p.statement.trim()) {
    host.innerHTML = '<div class="empty">Este problema no tiene <code>statement.md</code>.</div>';
    return;
  }
  host.innerHTML = `<div class="md">${window.marked ? marked.parse(p.statement) : '<pre>' + esc(p.statement) + '</pre>'}</div>`;
  if (window.renderMathInElement) {
    try {
      renderMathInElement(host, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\(', right: '\\)', display: false },
          { left: '\\[', right: '\\]', display: true },
        ],
        throwOnError: false,
      });
    } catch {}
  }
}

function renderTests(p) {
  const host = $('#tab-tests');
  host.innerHTML = '';
  if (!p.tests.length) { host.innerHTML = '<div class="empty">Sin tests en <code>tests/</code>.</div>'; return; }
  p.tests.forEach((t, i) => {
    const d = el('details', 'tcase');
    if (i < 2) d.open = true;
    const sum = el('summary');
    sum.append(document.createTextNode(`#${i + 1} · ${t.name}${t.hasExpected ? '' : ' · sin .out'}`));
    d.appendChild(sum);
    const body = el('div', 'body');
    const mk = (title, txt) => { const s = el('div'); s.appendChild(el('h4', null, title)); s.appendChild(el('pre', null, txt ?? '(vacío)')); return s; };
    body.appendChild(mk('entrada', t.input));
    body.appendChild(mk('salida esperada', t.expected));
    d.appendChild(body);
    host.appendChild(d);
  });
}

// ---------------------------------------------------------------- envío

function verdictChip(v) {
  const n = el('span', 'v v-' + v.replace('-', ''), v);
  return n;
}

function resultsTable() {
  const wrap = $('#results');
  wrap.innerHTML = '';
  const t = el('table', 'rt');
  t.innerHTML = '<thead><tr><th>#</th><th>test</th><th>veredicto</th><th>tiempo</th><th>memoria</th><th>detalle</th></tr></thead>';
  const tb = el('tbody');
  t.appendChild(tb);
  wrap.appendChild(t);
  return tb;
}

function addRow(tb, r, tl) {
  const tr = el('tr');
  const pct = Math.min(100, Math.round(100 * r.timeMs / tl));
  tr.innerHTML =
    `<td>${r.idx}</td>` +
    `<td>${esc(r.name)}</td>` +
    `<td></td>` +
    `<td>${r.timeMs} ms <span class="bar${pct > 70 ? ' hot' : ''}"><i style="width:${pct}%"></i></span></td>` +
    `<td>${r.memKb ? (r.memKb / 1024).toFixed(1) + ' MB' : '–'}</td>` +
    `<td class="msg">${esc(r.message || '')}</td>`;
  tr.children[2].appendChild(verdictChip(r.verdict));
  tr.onclick = () => selectResult(r, tr);
  tb.appendChild(tr);
  return tr;
}

async function submit() {
  if (state.running || !state.problem) return;
  saveCode();
  state.running = true;
  state.results = [];
  $('#btnSubmit').disabled = true;
  $('#verdictBadge').innerHTML = '';
  $('#verdictBadge').appendChild(verdictChip('RUN'));
  $('#runSummary').textContent = 'compilando…';
  const tb = resultsTable();

  try {
    const res = await fetch('/api/submit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: state.problem.slug, code: getCode(), stopOnFail: $('#stopOnFail').checked }),
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (line.trim()) handleEvent(JSON.parse(line), tb);
      }
    }
  } catch (e) {
    $('#runSummary').textContent = 'error: ' + e.message;
  } finally {
    state.running = false;
    $('#btnSubmit').disabled = false;
  }
}

function handleEvent(ev, tb) {
  if (ev.type === 'compile') {
    if (!ev.ok) {
      $('#results').innerHTML = '';
      const h = el('div', 'cestderr', ev.stderr || 'error de compilación');
      $('#results').appendChild(h);
      $('#runSummary').textContent = 'no compila';
    } else {
      $('#runSummary').textContent = ev.cached ? 'binario en caché · corriendo tests…' : `compiló en ${ev.ms} ms · corriendo tests…`;
    }
    return;
  }
  if (ev.type === 'test') {
    state.results.push(ev);
    const tr = addRow(tb, ev, state.problem.timeLimitMs);
    if (ev.verdict !== 'AC' && !state.selected) selectResult(ev, tr);
    return;
  }
  if (ev.type === 'done') {
    $('#verdictBadge').innerHTML = '';
    $('#verdictBadge').appendChild(verdictChip(ev.verdict));
    const parts = [`${ev.passed}/${ev.total} tests`];
    if (ev.maxTimeMs != null) parts.push(`pico ${ev.maxTimeMs} ms`);
    if (ev.maxMemKb) parts.push(`${(ev.maxMemKb / 1024).toFixed(1)} MB`);
    if (ev.firstBad) parts.push(`falla en el test ${ev.firstBad.idx} (${ev.firstBad.name})`);
    $('#runSummary').textContent = parts.join(' · ');
  }
}

// ---------------------------------------------------------------- detalle / diff

function firstDiffIndex(a, b) {
  const ta = a.split(/\s+/).filter(Boolean), tbk = b.split(/\s+/).filter(Boolean);
  const n = Math.max(ta.length, tbk.length);
  for (let i = 0; i < n; i++) if (ta[i] !== tbk[i]) return i;
  return -1;
}

function markTokens(text, idx, cls) {
  if (text == null) return '<span class="dim">(vacío)</span>';
  if (idx < 0) return esc(text);
  let seen = -1;
  return esc(text).replace(/\S+/g, m => (++seen === idx ? `<mark class="${cls}">${m}</mark>` : m));
}

function selectResult(r, tr) {
  state.selected = r;
  document.querySelectorAll('table.rt tr').forEach(x => x.classList.remove('sel'));
  if (tr) tr.classList.add('sel');

  const host = $('#tab-detail');
  const idx = (r.verdict === 'WA' && r.expected != null) ? firstDiffIndex(r.expected, r.actual || '') : -1;

  host.innerHTML = '';
  const head = el('div', 'detail-head');
  head.appendChild(verdictChip(r.verdict));
  head.appendChild(el('span', null, `test #${r.idx} · ${r.name} · ${r.timeMs} ms`));
  host.appendChild(head);
  if (r.message) host.appendChild(el('div', 'detail-msg', r.message));

  const grid = el('div', 'detail-grid');
  const sec = (title, html) => {
    const s = el('section');
    s.appendChild(el('h4', null, title));
    const pre = el('pre', 'io');
    pre.innerHTML = html;
    s.appendChild(pre);
    return s;
  };
  grid.appendChild(sec('entrada', esc(r.input ?? '')));
  grid.appendChild(sec('esperado', markTokens(r.expected, idx, 'good')));
  grid.appendChild(sec('tu salida', markTokens(r.actual, idx, 'bad')));
  if (r.stderr) grid.appendChild(sec('stderr', esc(r.stderr)));
  host.appendChild(grid);
  showTab('detail');
}

// ---------------------------------------------------------------- entrada propia

async function runCustom() {
  if (!state.problem) return;
  saveCode();
  showTab('custom');
  const input = $('#customInput').value;
  localStorage.setItem('cpjudge:in:' + state.problem.slug, input);
  const out = $('#customOutput');
  out.textContent = 'compilando y corriendo…';
  try {
    const r = await fetch('/api/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: state.problem.slug, code: getCode(), input, timeLimitMs: 10000, memoryLimitMb: state.problem.memoryLimitMb }),
    }).then(x => x.json());

    if (!r.compileOk) { out.textContent = r.compileStderr; return; }
    const meta = `── ${r.timeMs} ms · ${(r.memKb / 1024).toFixed(1)} MB` +
      (r.timedOut ? ' · TIMEOUT' : '') +
      (r.signal ? ` · señal ${r.signal}` : (r.exitCode ? ` · exit ${r.exitCode}` : ''));
    out.textContent = (r.stdout || '(sin salida)') + '\n\n' + meta + (r.stderr ? '\n\nstderr:\n' + r.stderr : '');
  } catch (e) {
    out.textContent = 'error: ' + e.message;
  }
}

// ---------------------------------------------------------------- tabs / init

function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-body').forEach(b => b.classList.toggle('hidden', b.id !== 'tab-' + name));
}

document.querySelectorAll('.tab').forEach(t => t.onclick = () => showTab(t.dataset.tab));
$('#btnSubmit').onclick = submit;
$('#btnRunCustom').onclick = runCustom;
$('#btnReload').onclick = () => loadProblems(state.problem?.slug);
window.addEventListener('beforeunload', saveCode);
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.shiftKey ? runCustom() : submit(); }
});

initEditor();
loadProblems();
