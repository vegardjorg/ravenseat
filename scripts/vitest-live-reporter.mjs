// =============================================================
// scripts/vitest-live-reporter.mjs: the live failure log of a full run (LOG-FULL-1, owner 13.12).
//
// Why: vitest's default output gives the failures only at the end, so a 22-minute full run was silent until it was red
// (scripts/.queue/merge-batch-gates-2.log: 570/570 files green, red on one unhandled Vitest RPC timeout). This reporter
// sits beside the default one, in the full run only: test-phases names the file to its phase child in
// RAVENSEAT_TEST_LIVE_LOG, and the child takes the name out of its environment (so no worker and no nested vitest of a
// test inherits it) and hands vitest an instance of this class. A green run costs one small log file and nothing else.
// It appends, as it happens:
//   FAIL <file> > <test> | <first error line>     at each failed test (a file-level error: FAIL <file> (file) | ...)
//   SLOW <file> > <test> <s> s                    a test that took longer than 60 s
//   UNHANDLED <file|unknown> [vitest-rpc] <type>: <message>, then its stack, indented
//                                                 each unhandled error, seen within 5 s (vitest's state, polled)
//   RUNNING <n> file(s): <file> (<s> s), ...      every 60 s, the files still running
//   START / END                                   the run's start, and its counts at the end
// Every write is a small sync append in a try/catch: the log never fails or changes a run. Tested in
// scripts/__tests__/vitestLiveReporter.test.mjs.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
// Required where it is used, never at load (DEVTEST-ISOLATE-1): a copy without plugin/ beside it must not crash on import.
const isRpcTimeout = (text) => require('../plugin/scripts/orchestrator/lib/outputTrim.js').isRpcTimeout(text);

/** A test slower than this is a SLOW line. */
export const SLOW_MS = 60_000;
/** The RUNNING heartbeat's period. */
export const BEAT_MS = 60_000;
/** How often the unhandled errors and the heartbeat are looked at. */
export const POLL_MS = 5_000;
const LINE_MAX = 400;

const ANSI = /\u001b\[[0-9;]*m/g;
const one = (s) => {
  const l = String(s ?? '').replace(ANSI, '').split('\n').find((x) => x.trim()) ?? '';
  return l.trim().slice(0, LINE_MAX);
};

export default class LiveReporter {
  /**
   * @param {{ file?: string|null, now?: () => number, timers?: { setInterval: Function, clearInterval: Function }, slowMs?: number, beatMs?: number, pollMs?: number }} [o]
   */
  constructor({ file = process.env.RAVENSEAT_TEST_LIVE_LOG || null, now = Date.now, timers = { setInterval, clearInterval }, slowMs = SLOW_MS, beatMs = Number(process.env.RAVENSEAT_TEST_LIVE_BEAT_MS) || BEAT_MS, pollMs = POLL_MS } = {}) {
    this.file = file;
    this.now = now;
    this.timers = timers;
    this.slowMs = slowMs;
    this.beatMs = beatMs;
    this.pollMs = Math.min(pollMs, beatMs);
    this.root = process.cwd();
    this.running = new Map(); // moduleId -> start time
    this.seenUnhandled = 0;
    this.lastBeat = now();
    this.timer = null;
    this.vitest = null;
    this.failed = 0;
  }

  /**
   * P1-1 (review 13.12, DEVTEST-LOG-1 M1): every line is redacted before it is written, as gates.mjs writes its gate logs
   * (lib/askBundle.js redact: the project's .env values, provider keys, JWTs, Bearer values, name = long secret). A
   * failure message or a stack can carry a token, and the log stays on disk. When redact cannot be loaded nothing is
   * written: never a line in clear text.
   */
  write(lines) {
    if (!this.file) return;
    try {
      const { redact } = require('../plugin/scripts/orchestrator/lib/askBundle.js');
      fs.appendFileSync(this.file, `${redact([].concat(lines).join('\n')).text}\n`);
    } catch {
      // error-ignored: the live log is a convenience, the run goes on
    }
  }

  rel(id) {
    const p = String(id ?? '');
    if (!p) return 'unknown';
    const r = path.isAbsolute(p) ? path.relative(this.root, p) : p;
    return r.replace(/\\/g, '/');
  }

  onInit(vitest) {
    this.vitest = vitest;
    try {
      if (vitest?.config?.root) this.root = vitest.config.root;
    } catch {
      // error-ignored: the cwd stays the root
    }
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
    } catch {
      // error-ignored: write() then fails quietly
    }
    this.lastBeat = this.now();
    this.write(`START ${new Date(this.now()).toISOString()} pid ${process.pid}`);
    this.timer = this.timers.setInterval(() => this.tick(), this.pollMs);
    this.timer?.unref?.();
  }

  /** The poll: new unhandled errors, and the heartbeat when it is due. */
  tick() {
    this.unhandled();
    const t = this.now();
    if (t - this.lastBeat >= this.beatMs) {
      this.lastBeat = t;
      const files = [...this.running].map(([id, t0]) => `${this.rel(id)} (${Math.round((t - t0) / 1000)} s)`);
      this.write(`RUNNING ${files.length} file(s): ${files.join(', ') || '-'}`);
    }
  }

  /** Unhandled errors vitest caught since the last look (vitest.state), each with its stack and test file. */
  unhandled() {
    let all = [];
    try {
      all = this.vitest?.state?.getUnhandledErrors?.() ?? [];
    } catch {
      return; // error-ignored: no state, no lines
    }
    for (const e of all.slice(this.seenUnhandled)) {
      const msg = one(e?.message ?? e);
      const rpc = isRpcTimeout(msg);
      const head = `UNHANDLED ${this.rel(e?.VITEST_TEST_PATH)}${rpc ? ' vitest-rpc' : ''} ${e?.type ?? 'Unhandled Error'}: ${e?.name && e.name !== 'Error' ? `${e.name}: ` : ''}${msg}`;
      const stack = String(e?.stack ?? '')
        .replace(ANSI, '')
        .split('\n')
        .slice(1, 16)
        .map((s) => `    ${s.trim()}`)
        .filter((s) => s.trim());
      const test = e?.VITEST_TEST_NAME ? [`    latest test: ${e.VITEST_TEST_NAME}`] : [];
      this.write([head, ...test, ...stack]);
    }
    this.seenUnhandled = Math.max(this.seenUnhandled, all.length);
  }

  onTestModuleStart(m) {
    this.running.set(m?.moduleId, this.now());
  }

  onTestModuleEnd(m) {
    this.running.delete(m?.moduleId);
    try {
      const errs = m?.errors?.() ?? [];
      if (errs.length) this.write(`FAIL ${this.rel(m.moduleId)} (file) | ${one(errs[0]?.message ?? errs[0])}`);
    } catch {
      // error-ignored
    }
    this.unhandled();
  }

  onTestCaseResult(t) {
    try {
      const r = t?.result?.();
      const file = this.rel(t?.module?.moduleId);
      const name = t?.fullName ?? t?.name ?? '?';
      if (r?.state === 'failed') {
        this.failed++;
        const e = r.errors?.[0];
        this.write(`FAIL ${file} > ${name} | ${e ? `${e.name && e.name !== 'Error' ? `${e.name}: ` : ''}${one(e.message)}` : '(no error message)'}`);
      }
      const d = t?.diagnostic?.()?.duration;
      if (Number.isFinite(d) && d > this.slowMs) this.write(`SLOW ${file} > ${name} ${Math.round(d / 1000)} s`);
    } catch {
      // error-ignored
    }
  }

  onTestRunEnd(modules, unhandledErrors, reason) {
    this.unhandled();
    if (this.timer) this.timers.clearInterval(this.timer);
    this.timer = null;
    this.write(`END ${new Date(this.now()).toISOString()} ${reason ?? ''} files ${(modules ?? []).length}, failed tests ${this.failed}, unhandled ${(unhandledErrors ?? []).length}`.replace(/ {2,}/g, ' '));
  }
}
