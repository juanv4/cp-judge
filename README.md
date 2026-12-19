# cp-judge

A local, Codeforces-style judge. A dependency-free Node.js server compiles your C++,
runs it against every test under time and memory limits, and shows a verdict per test case.

*Versión en español: [README.es.md](README.es.md).*

## Usage

```bash
node ~/cp-judge/server.js        # http://localhost:8080   (set PORT=9000 to change it)
```

Shortcuts: `Ctrl+Enter` submits, `Ctrl+Shift+Enter` runs with your own input.
Your code is saved automatically in `localStorage`, per problem.

## Workflow

1. Give the problem statement to Claude Code in the chat.
2. Claude writes `problems/<slug>/` with the statement and a test set
   (edge cases, minimum and maximum sizes, random and adversarial cases).
3. Click ⟳ in the sidebar and submit your solution.

## Problem layout

```
problems/my-problem/
├── config.json        # optional
├── statement.md       # optional, Markdown + LaTeX ($...$ and $$...$$)
└── tests/
    ├── 01-sample.in
    ├── 01-sample.out
    ├── 02-min-n.in
    └── 02-min-n.out
```

Each `X.in` is paired with `X.out` (`.ans` and `.expected` also work).
Tests are sorted by name in natural order, so number them.

### config.json

```json
{
  "title": "Maximum subarray sum",
  "timeLimitMs": 1000,
  "memoryLimitMb": 256,
  "checker": "token",
  "epsilon": 1e-6,
  "compileFlags": ["-O2", "-std=c++20"]
}
```

| field | default | notes |
|---|---|---|
| `checker` | `token` | `token`: compares tokens, ignoring spaces and newlines. `exact`: byte by byte (ignores trailing spaces on each line). `float`: like `token`, but numbers are compared with an `epsilon` tolerance (absolute or relative). |
| `timeLimitMs` | 1000 | the process is killed at TL + 400 ms of grace |
| `memoryLimitMb` | 256 | enforced with `ulimit -v` |

## Verdicts

`AC` accepted · `WA` wrong answer (shows the first token that differs) ·
`TLE` time limit exceeded · `MLE` memory limit exceeded · `RE` signal or non-zero exit code ·
`OLE` output > 8 MB · `CE` compilation error · `NO-ANS` the test has no `.out` file.

## Implementation notes

- Binaries are cached in `.work/<sha1 of the code>/`, so resubmitting the same
  code does not recompile. The 40 most recent are kept.
- Peak memory is measured by reading `VmHWM` from `/proc/<pid>/status` every 12 ms;
  for very short programs it may read 0.
- The server listens only on `127.0.0.1` and runs arbitrary code with no sandbox
  beyond the time and memory limits: it is meant for your own code, do not expose it.
