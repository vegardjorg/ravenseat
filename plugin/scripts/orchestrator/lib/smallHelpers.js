// =============================================================
// smallHelpers.js: the small helpers that many files need, one copy of each.
//
// It imports NOTHING, not even a node builtin, and must stay that way: hooks load it on every tool call. Keep it short;
// a helper that needs fs takes the read as a function (orNull).
// Tested in tests/orchestrator/lib/__tests__/smallHelpers.test.ts.
// =============================================================
'use strict';

/** What fn() gives, or null when it throws (a missing file, broken JSON). */
function orNull(fn) {
  try {
    return fn();
  } catch {
    return null; // error-ignored: null is the answer, each caller says what it means there
  }
}

/** The value of a JSON text, or null when it does not parse. */
const parseJson = (text) => orNull(() => JSON.parse(text));

/** Median of the numbers (null for an empty list). The list is not changed, and nothing is filtered out. */
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** All of stdin as text; what has come after 3 s when it never closes. Never rejects. */
function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const done = () => resolve(data);
    const t = setTimeout(done, 3000);
    t.unref();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (data += d));
    process.stdin.on('end', () => {
      clearTimeout(t);
      done();
    });
    process.stdin.on('error', done);
  });
}

/** The hook input on stdin as JSON ({} when empty). Rejects on broken JSON, and has no time limit of its own. */
async function readIn() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return JSON.parse(s || '{}');
}

/** A release() that calls free() once, also run when the process exits. free() may throw. */
function releaseAtExit(free) {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      free();
    } catch {
      /* a lock that cannot be removed is taken over as stale by the next merge (the pid is gone) */
    }
  };
  process.on('exit', release);
  return release;
}

/** Ctrl-C, a kill or a closed terminal: release(), then exit 130. */
function releaseOnSignal(release) {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try {
      process.on(sig, () => {
        release();
        process.exit(130);
      });
    } catch {
      /* a signal this platform does not have */
    }
  }
}

/** A task id that fits on a trailer line. */
const TASK_ID_SAFE = /^[^\s',]+$/;
const TASK_TRAILER_LINE = /^Queue-Task:[ \t]*(\S+)[ \t]*$/i;

/**
 * The task id from the Queue-Task trailer, or null. `trailer` is the value of pushBatch.js TASK_TRAILER_FORMAT (git
 * parsed it; the first value wins); without it, `body` (the full message, %B) is read: only its closing paragraph,
 * never the subject.
 */
function taskIdFromTrailer(trailer, body) {
  if (trailer != null) {
    const first = String(trailer)
      .split(/[,\n]/)
      .map((s) => s.trim())
      .find(Boolean);
    return first && TASK_ID_SAFE.test(first) ? first : null;
  }
  const para = String(body ?? '').replace(/\s+$/, '').split(/\r?\n[ \t]*\r?\n/);
  if (para.length < 2) return null;
  for (const line of para[para.length - 1].split(/\r?\n/)) {
    const m = TASK_TRAILER_LINE.exec(line.trim());
    if (m && TASK_ID_SAFE.test(m[1])) return m[1];
  }
  return null;
}

module.exports = { orNull, parseJson, median, readStdin, readIn, releaseAtExit, releaseOnSignal, TASK_ID_SAFE, taskIdFromTrailer };
