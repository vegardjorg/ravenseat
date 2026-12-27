// =============================================================
// clients/codex/wake.js: wakes an idle Codex session when its `ravenseat wait` ends (CDX-WAKE-1).
//
// Codex starts no new turn when a command ends. A terminal and `codex queue` that use the same local Codex server can: one
// message to the thread gives one new turn (measured twice on Windows with codex-cli 0.179.0, 2026-12-27; SERVER in ./facts.js).
//
//   openSession(o)   `ravenseat open-codex` (cli/codexHost.mjs): the server on a free port of 127.0.0.1, the terminal connected to it,
//                    and the server stopped when the terminal ends. No server: one line, and Codex starts without it.
//   wakeFor(env)     for cli/wait.mjs: { ok, why, send, watch }. send waits until the session is idle and sends WAKE_TEXT;
//                    watch says when the server is gone, so a wait does not outlive its session.
//
// The token: random, made for each start, and handed on only in the environment (ENV.auth). The server gets its SHA-256 on the
// command line, never the token. Every command the session runs can read it there, as can any program of the same user.
// ravenseat.mjs takes it out of its own environment first (takeAuth), so no agent, gate, hook or plugin it starts gets it.
//
// Idle: the last turn row in the session's own file (./session.js ownFile) says the turn ended. A message during a running turn is
// not measured, so none is sent then. Known gap: a turn that starts between that look and the send. A send that fails is
// tried again (CDX-WAKE-RETRY-1): the session has ended its turn by then, so nobody reads that it failed. A second message after
// one that did arrive is harmless: the pulse-check it asks for finds nothing new. No program or no session file: no new try.
//
// The stop ends the server alone, never the tree below it: the session's commands run there, and a merge or receive in flight must
// outlive Codex. It is a kill of the program openSession started. On POSIX that is SIGTERM: npm's codex.js has become the server
// (execve) or passes the signal on. On Windows codex.js is ended, and the server with it: Node keeps its direct children in a job
// that ends with it, and what they start is outside that job. A session that is killed hard can leave its server running.
// Used by: ./index.js (wake), cli/codexHost.mjs. Tested in: tests/orchestrator/lib/__tests__/codexWake.test.ts and
// tests/orchestrator/__tests__/clientRunner.e2e.test.ts (a fake codex program).
// =============================================================
'use strict';

const { SERVER } = require('./facts.js');

/**
 * What the server's environment gives each command of the session: its address and the token. Codex can leave out names with
 * KEY, SECRET or TOKEN in them when it starts a command, so neither name has one.
 */
const ENV = Object.freeze({ url: 'RAVENSEAT_CODEX_SERVER', auth: 'RAVENSEAT_CODEX_AUTH' });
const LOCAL = /^ws:\/\/127\.0\.0\.1:\d{1,5}$/;
const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const READY_MS = 20_000;
/** After the first answer: a server that could not take the port has ended by then, and the answer was another program's. */
const SETTLE_MS = 300;
const SEND_MS = 60_000;
/** How long an ended wait stays for a turn that still runs: a turn can hold a whole merge. */
const IDLE_MS = 60 * 60_000;
const POLL_MS = 1000;
/** How many times a message that `codex queue` could not send is tried, and the pause between two tries. */
const SENDS = 3;
const RETRY_MS = 5000;
/** How often a wait looks whether its session's server is still there. */
const WATCH_MS = 2000;
/** The end of the session file that is read; what follows a turn's end is short. */
const TAIL = 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reasonOf = (e) => e?.code ?? 'an error';
const findCodex = (env) => {
  const { program, script } = require('./index.js').builder;
  return require('../../advReview.js').findProgram(program, { script, env });
};
const killTree = (pid) => require('../../treeRun.js').killTree(pid);

let taken = null;
/** Takes the token out of this process's environment and keeps it for wakeEnv. */
function takeAuth(env) {
  taken = env[ENV.auth] ?? null;
  delete env[ENV.auth];
}
/** The environment as it was before takeAuth, for wakeFor. */
const wakeEnv = (env) => (taken === null ? env : { ...env, [ENV.auth]: taken });

/** The session a wait runs in: { url, thread }, or { why } when no message can reach it. */
function targetOf(env) {
  if (!LOCAL.test(env[ENV.url] ?? '') || !env[ENV.auth]) return { why: 'this session was not started with ravenseat open-codex' };
  if (!THREAD_ID.test(env.CODEX_THREAD_ID ?? '')) return { why: 'Codex gave this command no session id' };
  return { url: env[ENV.url], thread: env.CODEX_THREAD_ID };
}

/** Is the session of this file between two turns? No turn row in the part read: a long turn, so no. */
function isIdle(file) {
  const tail = require('../claude/transcript.js').readTail(file, TAIL);
  let idle = false;
  for (const line of (tail?.text ?? '').split('\n')) {
    if (!/"(?:task_started|task_complete|turn_aborted)"/.test(line)) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // error-ignored: the row the read cut at its start, or one that is being written; the next look reads it
    }
    if (row?.type === 'event_msg' && /^(?:task_started|task_complete|turn_aborted)$/.test(row.payload?.type)) idle = row.payload.type !== 'task_started';
  }
  return idle;
}

/** Runs `codex queue` once. Resolves with null when it was sent, else with why not. */
function queueMessage({ url, thread }, { env, program, spawn, kill, limitMs }) {
  const args = [...program.pre, SERVER.queue, SERVER.remote, url, SERVER.remoteAuth, ENV.auth, SERVER.thread, thread, SERVER.message, require('./session.js').WAKE_TEXT];
  return new Promise((resolve) => {
    // Its output is dropped: only the exit code is used.
    const child = spawn(program.command, args, { env, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
    const timer = setTimeout(() => {
      if (child.pid > 0) kill(child.pid);
      resolve(`codex queue did not end within ${limitMs / 1000} s`);
    }, limitMs);
    const end = (why) => {
      clearTimeout(timer);
      resolve(why);
    };
    child.on('error', (e) => end(`codex queue did not start (${e.code ?? 'unknown error'})`));
    child.on('exit', (code) => end(code === 0 ? null : `codex queue ended with exit code ${code ?? 'none'}`));
  });
}

/** Does nobody listen on this port of 127.0.0.1? Only a refused connection says so; a slow answer does not. */
function isRefused(port) {
  return new Promise((resolve) => {
    const s = require('node:net').connect({ host: '127.0.0.1', port, timeout: 2000 });
    const end = (refused) => {
      s.destroy();
      resolve(refused);
    };
    s.on('connect', () => end(false));
    s.on('timeout', () => end(false));
    s.on('error', (e) => end(e.code === 'ECONNREFUSED'));
  });
}

/**
 * The wake-up of the session a `ravenseat wait` runs in.
 *   ok     a message can be tried; why says why not
 *   send   waits for the turn to end, sends (again when that failed, SENDS times in all), and says how it went in one
 *          line through `say`. Never throws. While the usage limit pause is on it waits for the reset first (or for the
 *          owner to lift it): a turn started before that fails, and the message would be spent.
 *   watch  calls `end` once, with one line, when the server is gone (two looks in a row): the session is over then, and a wait
 *          that stayed would hold the wait lock against the next session's
 * @param {object} env the environment the wait was started with
 * @param {object} [o] for the tests: pausedUntil, ownFile, idle, find, spawn, kill, refused, idleMs, pollMs, retryMs, limitMs, watchMs
 */
function wakeFor(env = process.env, o = {}) {
  const target = targetOf(env);
  if (target.why) return { ok: false, why: target.why, send: async () => {}, watch: () => {} };
  const d = { pausedUntil: () => require('../../logic/guards.js').usageLimitGuard()?.until ?? null, ownFile: require('./session.js').ownFile, idle: isIdle, find: findCodex, spawn: require('node:child_process').spawn, kill: killTree, refused: isRefused, idleMs: IDLE_MS, pollMs: POLL_MS, retryMs: RETRY_MS, limitMs: SEND_MS, watchMs: WATCH_MS, ...o };
  const attempt = async () => {
    const program = d.find(env);
    if (!program) return 'no codex program on PATH';
    const file = d.ownFile({ env });
    if (!file) return 'the file of this Codex session was not found, so it is not known when a turn ends';
    for (let tries = 1; ; tries++) {
      for (const until = Date.now() + d.idleMs; !d.idle(file); await sleep(d.pollMs))
        if (Date.now() >= until) return `the turn did not end within ${d.idleMs / 60_000} min`;
      const why = await queueMessage(target, { ...d, env, program }).catch(reasonOf);
      if (why === null || tries >= SENDS) return why;
      await sleep(d.retryMs);
    }
  };
  return {
    ok: true,
    why: null,
    async send(say) {
      let why;
      try {
        const until = d.pausedUntil();
        const when = until === null ? 'when it has ended' : `after the usage limit resets (${require('../../usageLimit.js').whenText({ until })})`;
        say(`Wakeup: end the turn now. The wake message comes ${when}.`);
        while (d.pausedUntil() !== null) await sleep(d.pollMs);
        why = await attempt();
      } catch (e) {
        why = reasonOf(e);
      }
      say(why === null ? 'Wakeup: the message was sent.' : `Wakeup: no wake message (${why}). Run ravenseat pulse-check yourself, and keep the turn open while you wait.`);
    },
    async watch(end) {
      const port = Number(target.url.split(':').at(-1));
      for (let misses = 0; misses < 2; ) {
        await sleep(d.watchMs);
        misses = (await d.refused(port)) ? misses + 1 : 0;
      }
      end('Wakeup: the local Codex server has ended, and the session with it. This wait ends too, without a message.');
    },
  };
}

// ---- `ravenseat open-codex` ----------------------------------------------------------------------------------------------------

/** A port of 127.0.0.1 that nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = require('node:net').createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** Does the server on this port say it is ready? */
function isReady(port) {
  return new Promise((resolve) => {
    const req = require('node:http').get({ host: '127.0.0.1', port, path: SERVER.ready, timeout: 2000, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.on('close', () => resolve(false)); // after an answer this changes nothing
  });
}

/** Starts a program and keeps how it ended: { child, ended: null | { code, error }, done }. */
function startProgram(spawn, program, args, options) {
  const run = { child: spawn(program.command, [...program.pre, ...args], { windowsHide: true, ...options }), ended: null, done: null };
  run.done = new Promise((resolve) => {
    const end = (e) => {
      run.ended ??= e;
      resolve();
    };
    run.child.on('error', (e) => end({ code: null, error: e.code ?? 'unknown error' }));
    run.child.on('exit', (code, signal) => end({ code: code ?? 128 + (require('node:os').constants.signals[signal] ?? 0), error: null }));
  });
  return run;
}

/** The local server: { run, env } when it answers, else { why }. A server that does not answer is stopped. */
async function startServer({ env, cwd, program, d, onStart }) {
  let port;
  try {
    port = await d.port();
  } catch (e) {
    return { why: `no free port (${e?.code ?? 'unknown error'})` };
  }
  const { randomBytes, createHash } = require('node:crypto');
  const token = randomBytes(32).toString('hex');
  const url = `ws://127.0.0.1:${port}`;
  const own = { ...env, [ENV.url]: url, [ENV.auth]: token };
  const args = [SERVER.command, SERVER.listen, url, ...SERVER.auth, createHash('sha256').update(token).digest('hex')];
  // Its own process group on POSIX, so a Ctrl+C in this terminal does not reach it. On Windows it has a hidden console of its own.
  const run = startProgram(d.spawn, program, args, { env: own, cwd, stdio: 'ignore', detached: process.platform !== 'win32' });
  onStart(run);
  for (const until = Date.now() + d.readyMs; Date.now() < until && !run.ended; await sleep(100)) {
    if (!(await d.ready(port))) continue;
    await sleep(d.settleMs);
    if (!run.ended) return { run, env: own, url };
  }
  if (run.ended) return { why: run.ended.error ? `it did not start: ${run.ended.error}` : `it stopped at once with exit code ${run.ended.code}; another program may have taken the port` };
  return { why: `it did not answer within ${d.readyMs / 1000} s` };
}

/**
 * `ravenseat open-codex`: Codex in this terminal, on a local server the queue can send its wake message through.
 * @param {{ env: object, cwd: string, say: (line: string) => void, onStop?: (stop: () => void) => void, onTerminal?: () => void }} p
 *   onStop: gets the function that stops the server this call started, for an end this function does not see (a signal);
 *   onTerminal: called right before Codex takes the terminal
 * @param {object} [o] for the tests: find, spawn, port, ready, readyMs, settleMs
 * @returns {Promise<number>} the terminal's exit code
 */
async function openSession({ env, cwd, say, onStop = () => {}, onTerminal = () => {} }, o = {}) {
  const d = { find: findCodex, spawn: require('node:child_process').spawn, port: freePort, ready: isReady, readyMs: READY_MS, settleMs: SETTLE_MS, ...o };
  const program = d.find(env);
  if (!program) {
    say('Codex is not installed: there is no codex program on your PATH.');
    return 1;
  }
  // An address from a session around this one is not ours.
  const plain = { ...env };
  for (const name of Object.values(ENV)) delete plain[name];
  let server = null;
  let stopped = false; // once: a second signal could cut short how the server ends
  const stop = () => {
    if (stopped || !server || server.ended) return;
    stopped = true;
    server.child.kill(); // never killTree: see the top
  };
  onStop(stop);
  const up = await startServer({ env: plain, cwd, program, d, onStart: (run) => (server = run) });
  if (up.why) {
    stop();
    say(`The local Codex server is not running (${up.why}). Codex starts without the wake message, so it keeps its turn open while it waits.`);
  }
  onTerminal();
  const terminal = startProgram(d.spawn, program, up.why ? [] : [SERVER.remote, up.url, SERVER.remoteAuth, ENV.auth], { env: up.env ?? plain, cwd, stdio: 'inherit' });
  await terminal.done;
  if (!up.why && server.ended) say('The local Codex server stopped during the session, so no wake message could be sent. Start again with ravenseat open-codex.');
  stop();
  if (terminal.ended.error) say(`Codex did not start (${terminal.ended.error}).`);
  return terminal.ended.code ?? 1;
}

module.exports = { ENV, isIdle, openSession, takeAuth, wakeEnv, wakeFor };
