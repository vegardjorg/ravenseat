// =============================================================
// fakeAgent.cjs: a made-up agent that speaks the Agent Client Protocol (ACP v1), for the tests of lib/clients/acp/. All its
// text is made up. It follows a script (JSON): agent() is the agent itself, fakeChild() gives it as a child process that is
// none (unit tests), and `node fakeAgent.cjs '<script>'` runs it as a program (the end-to-end tests).
//
// The script: `initialize`, `authenticate`, `session`, `set` say how a step is answered: 'silent', 'die', { error } or fields
// for the result. `needsAuth`: no session before a sign-in. `config`: the session's options; `keeps`: ids of options that stay as
// they are when set; `afterSet`: the options an update names right behind the answer to a set. `turn`: the steps of the prompt (see turn below), then `promptError` or `stop` (end_turn when left out).
// `ignoresCancel`, `ignoresEof`: it goes on. `note`: a file that gets the pid.
// =============================================================
'use strict';

const { EventEmitter } = require('node:events');
const fs = require('node:fs');

const SESSION = 'fake-session';

/** @param {object} s the script @param {{ out: (text: string) => void, exit: (code: number) => void }} io */
function agent(s, { out, exit }) {
  const seen = [];
  const waits = new Map();
  const config = structuredClone(s.config ?? null);
  let nextId = 0;
  let signedIn = false;
  let promptId = null;
  const send = (m) => out(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);

  const answer = (id, how, result) => {
    if (how === 'silent') return;
    if (how === 'die') exit(3);
    else if (how?.error) send({ id, error: how.error });
    else send({ id, result: { ...result, ...how } });
  };
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = `a${(nextId += 1)}`;
      waits.set(id, resolve);
      send({ id, method, params });
    });
  const finish = (result) => {
    if (promptId === null) return;
    const id = promptId;
    promptId = null;
    send({ id, ...result });
  };

  async function turn() {
    for (const step of s.turn ?? []) {
      if (step.update) send({ method: 'session/update', params: { sessionId: step.session ?? SESSION, update: step.update } });
      if (step.raw) out(step.raw);
      if (step.long) {
        // The line is cut before its end, so the reader meets its length limit first.
        const line = JSON.stringify({ jsonrpc: '2.0', method: step.long, params: { pad: 'x'.repeat(5 * 1024 * 1024) } });
        out(line.slice(0, -2));
        out(`${line.slice(-2)}\n`);
      }
      if (step.ask) await Promise.all([step.ask].flat().map((params) => ask('session/request_permission', { sessionId: SESSION, ...params })));
      if (step.request) await ask(step.request, { sessionId: SESSION });
      if (step.write) fs.writeFileSync(step.write[0], step.write[1]);
      if (step.commit) {
        const git = (...a) => require('node:child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { windowsHide: true });
        git('add', step.commit);
        git('commit', '-q', '-m', 'work');
      }
      if (step.die !== undefined) return exit(step.die);
      if (step.hang) return undefined;
    }
    return finish(s.promptError ? { error: s.promptError } : { result: { stopReason: s.stop ?? 'end_turn' } });
  }

  const steps = {
    initialize: (id) => answer(id, s.initialize, { protocolVersion: 1, agentCapabilities: {}, authMethods: s.authMethods ?? [] }),
    authenticate(id) {
      signedIn = !s.authenticate;
      answer(id, s.authenticate, {});
    },
    'session/new': (id) => answer(id, s.needsAuth && !signedIn ? { error: { code: -32000, message: 'Authentication required' } } : s.session, { sessionId: SESSION, ...(config ? { configOptions: config } : {}) }),
    'session/set_config_option'(id, { configId, value }) {
      const option = config.find((o) => o.id === configId);
      if (!s.set && !(s.keeps ?? []).includes(configId)) option.currentValue = value;
      if (s.effortsOf?.[value]) config.find((o) => o.id === 'effort').options = s.effortsOf[value].map((v) => ({ value: v, name: v }));
      if (!s.afterSet) return answer(id, s.set, { configOptions: config });
      // Both in one piece, so the reader has them in the same turn.
      return out([{ id, result: { configOptions: config } }, { method: 'session/update', params: { sessionId: SESSION, update: { sessionUpdate: 'config_option_update', configOptions: s.afterSet } } }].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''));
    },
    'session/prompt'(id) {
      promptId = id;
      turn();
    },
    'session/cancel'() {
      if (!s.ignoresCancel) finish({ result: { stopReason: 'cancelled' } });
    },
  };
  return {
    seen,
    line(text) {
      const m = JSON.parse(text);
      seen.push(m);
      if (m.method) steps[m.method](m.id, m.params);
      else waits.get(m.id)?.(m);
    },
    eof() {
      if (!s.ignoresEof) exit(0);
    },
  };
}

/** Splits what comes in into lines for the agent. */
function lines(onLine) {
  let rest = '';
  return (text) => {
    const parts = (rest + text).split('\n');
    rest = parts.pop();
    parts.filter(Boolean).forEach(onLine);
  };
}

/** The agent as a child process that is none: what lib/clientRunner.js lineProcess uses of one. `die` ends it. */
function fakeChild(script) {
  let gone = false;
  const child = Object.assign(new EventEmitter(), { pid: 4711, stdout: new EventEmitter(), stderr: new EventEmitter() });
  child.die = (code, signal = null) => {
    if (gone) return;
    gone = true;
    setImmediate(() => {
      child.emit('exit', code, signal);
      child.emit('close', code, signal);
    });
  };
  const me = agent(script, { out: (text) => gone || child.stdout.emit('data', Buffer.from(text)), exit: child.die });
  const feed = lines((text) => setImmediate(() => gone || me.line(text)));
  child.seen = me.seen;
  child.stdin = Object.assign(new EventEmitter(), { write: feed, end: () => setImmediate(() => gone || me.eof()) });
  setImmediate(() => child.emit('spawn'));
  return child;
}

module.exports = { SESSION, agent, fakeChild };

if (require.main === module) {
  const script = JSON.parse(process.argv[2]);
  if (script.note) fs.writeFileSync(script.note, String(process.pid));
  const me = agent(script, { out: (text) => process.stdout.write(text), exit: (code) => process.exit(code) });
  process.stdin.setEncoding('utf8').on('data', lines(me.line)).on('end', me.eof);
  setInterval(() => {}, 60_000); // it lives until it is ended
}
