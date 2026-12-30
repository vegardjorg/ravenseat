// =============================================================
// clients/acp/transport.js: runs one prompt in an agent that speaks the Agent Client Protocol (ACP v1): the same shape as
// jsonLines in lib/clientRunner.js, for a program that talks both ways on stdin and stdout and stays alive after its answer.
//
// An adapter names acpLines as `builder.transport` and `helper.transport`, and ./events.js readEvent as its reader. The rules
// come from what other clients ran into: a deadline on every step before the prompt, an answer to every request, allow once
// and never always, no sign-in chosen for the user, and no prompt to another model than the one asked for. An agent that goes
// over to another model or effort during the prompt keeps its work, and the change is told on (`changed`). Reviews have no
// sandbox here: an agent can act without asking, so a refused edit is a second line and not a wall.
// Protocol: https://agentclientprotocol.com/protocol/v1/ (read 2026-12-30). Tested in lib/__tests__/acpTransport.test.ts (no
// process) and __tests__/clientRunner.e2e.test.ts, with a fake agent. No real agent has been run through it yet.
// =============================================================
'use strict';

const path = require('node:path');
const E = require('./events.js');

const PROTOCOL = 1;
/** JSON-RPC error codes: the agent wants a sign-in; we do not have the method it asked for. */
const AUTH_NEEDED = -32000;
const NO_METHOD = -32601;

/** The longest one step before the prompt takes. A first start can load a lot, and a sign-in can wait for a browser. */
const STEP_MS = 120_000;
/** How long the agent gets to end its turn after a cancel, and to exit after its stdin is closed. Together well under the runners' 20 s. */
const CANCEL_MS = 5000;
const CLOSE_MS = 3000;
/** How long an agent that was killed may take to be gone before the run ends without it. */
const KILL_MS = 10_000;
/** How many of the values an agent offers are named in a reason. */
const NAMED = 8;
/** How many changes of model and effort during one prompt are kept. The model and effort that are recorded are always the latest. */
const MAX_CHANGES = 10;

const STOPS = Object.freeze({
  max_tokens: 'the agent stopped at its token limit',
  max_turn_requests: 'the agent stopped at its limit of requests in one turn',
  refusal: 'the agent refused to go on',
  cancelled: 'the agent cancelled its turn',
});

/** A name or value from the agent in one of our reasons: on one line and short. */
const plain = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

/** What an agent offers, in a reason: the first ones by name. */
const offered = (list) => `It offers: ${list.slice(0, NAMED).map(plain).join(', ') || 'nothing'}${list.length > NAMED ? ` and ${list.length - NAMED} more` : ''}`;

/** An error with a reason for the user and, when it has one, a word of lib/clientRunner.js FAILURES. */
const refused = (text, failure = 'unfinished') => Object.assign(new Error(text), { failure });
/** The same for a model or effort the agent does not have. `about` is on the end event, so an adapter can say it in a word of its own. */
const noChoice = (what, text) => Object.assign(refused(text), { about: what });

/**
 * What a JSON-RPC error says. Agents often put the real reason in `data`. Secrets are taken out before the cut: one the cut had
 * split would not be recognised later.
 */
function errorText(e) {
  const more = typeof e?.data === 'string' ? e.data : e?.data?.details ?? e?.data?.message;
  const said = [e?.message, more].filter((t) => typeof t === 'string' && t.trim()).join(': ');
  try {
    return plain(require('../../askBundle.js').redact(said).text) || 'no reason given';
  } catch {
    return 'its reason could not be shown'; // error-ignored: a text that could not be redacted is not kept
  }
}

/** The values of an option; they can lie in groups. */
const valuesOf = (option) => (Array.isArray(option.options) ? option.options : []).flatMap((o) => (Array.isArray(o?.options) ? o.options : [o])).map((o) => o?.value).filter((v) => typeof v === 'string');

/**
 * The answer to a permission request: { outcome } for the agent and { allow, item, option } for the log. A review refuses a
 * call that changes files, by its kind or because it shows a diff. Only the "once" options are used: "always" would change the user's own settings. No such option,
 * or a run that is ending: cancelled.
 */
function decide({ toolCall, options }, { access, kindOf, ending }) {
  const kinds = [toolCall?.kind, kindOf(toolCall?.toolCallId)];
  const edits = kinds.some((k) => E.EDITS.has(k)) || E.showsDiff(toolCall?.content);
  const allow = access === 'full' || !edits;
  const want = allow ? 'allow_once' : 'reject_once';
  const option = ending ? null : (Array.isArray(options) ? options : []).find((o) => o?.kind === want && o.optionId != null);
  const item = String(kinds.find((k) => typeof k === 'string') ?? 'unknown').slice(0, 40);
  return {
    outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' },
    log: { allow: Boolean(option) && allow, item, option: option ? want : 'cancelled' },
  };
}

/**
 * @param {{ command: string, args: string[], cwd: string, env?: object, onEvent: (raw: object) => void, session?: object,
 *   stepMs?: number, cancelMs?: number, closeMs?: number, killMs?: number, spawn?: Function, killTree?: Function, platform?: string }} o
 *   session: what the adapter's command() gave besides args and input: `auth` { methodId, _meta } to sign in with before the
 *   session, `model` and `effort` as the agent names them, `modelOption` and `effortOption` (the option ids, when they are not
 *   the usual ones), `effortIfOffered` (an effort the agent does not offer is left out, and the run goes on with the agent's own),
 *   `access` ('full'; anything else reads only) and `meta` (_meta of session/new). The times and the rest: tests
 * @returns {object} as jsonLines. start gives the pid at once and the talk goes on behind it, so `promptLater`: an event says
 *   when the prompt was sent. stop({ now: true }) kills without asking first.
 */
function acpLines({ session = {}, onEvent, stepMs = STEP_MS, cancelMs = CANCEL_MS, closeMs = CLOSE_MS, killMs = KILL_MS, ...o }) {
  const { lineProcess, jsonRow } = require('../../clientRunner.js');
  const { auth = null, model = null, effort = null, effortIfOffered = false, modelOption = null, effortOption = null, access = 'read-only', meta = null } = session;
  const said = E.collect();
  const pending = new Map();
  const timers = new Set();
  let stdin = null;
  let lastId = 0;
  let sessionId = null;
  let options = [];
  let using = {}; // the model and effort the agent said last during the prompt
  const changed = [];
  let prompting = false;
  let stopping = false;
  let over = false; // the end event was given
  let good = false; // the agent ended its turn itself, so how it exits after that does not count
  let skipped = 0;
  let lastKind = null;
  let resolveEnd;
  const ended = new Promise((r) => (resolveEnd = r));

  const later = (f, ms) => {
    const t = setTimeout(() => {
      timers.delete(t);
      f();
    }, ms);
    timers.add(t);
    return t;
  };
  const drop = (t) => {
    clearTimeout(t);
    timers.delete(t);
  };
  const send = (message) => {
    if (stdin) stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };

  /** Sends one request. `done(error, result)` is called once, in the same turn as the answer is read. */
  const request = (method, params, done, ms = null) => {
    const id = (lastId += 1);
    const timer = ms === null ? null : later(() => settle(id, refused(`the agent did not answer ${method} in time`)), ms);
    pending.set(id, { done, timer });
    send({ id, method, params });
  };
  const settle = (id, error, result) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    drop(p.timer);
    p.done(error, result);
  };
  /** A step before the prompt: it has a deadline. `take` gets the answer at once, before a message that lies right behind it. */
  const step = (method, params, take = () => {}) =>
    new Promise((resolve, reject) =>
      request(method, params, (e, r) => {
        if (e) return reject(e);
        take(r);
        return resolve(r);
      }, stepMs));

  const valuesNow = () => ({ model: E.valueIn(options, 'model', modelOption), effort: E.valueIn(options, 'effort', effortOption) });
  /** What the runners record: the model and effort in use, and what changed during the prompt when something did. */
  const inUse = () => ({ ...valuesNow(), ...(changed.length ? { changed: [...changed] } : {}) });
  /** Notes a model or effort that is another one than before. The first one an agent ever says is no change. */
  const noteChange = () => {
    for (const [what, to] of Object.entries(valuesNow())) {
      const from = using[what];
      if (to === from) continue;
      using[what] = to;
      const known = from !== null || changed.some((c) => c.what === what);
      if (known) changed.push({ what, from: from && plain(from), to: to && plain(to) });
    }
    // Over the cap one in the middle goes: the first and the latest of each kind say where it began and where it ended.
    while (changed.length > MAX_CHANGES) {
      changed.splice(changed.findIndex((c, i) => changed.findIndex((x) => x.what === c.what) < i && changed.findLastIndex((x) => x.what === c.what) > i), 1);
    }
  };

  /** Gives the end event, once. */
  const conclude = (e) => {
    if (over) return;
    over = true;
    onEvent({ type: 'end', skipped, ...e });
  };
  /** Closes the agent's input, waits a moment, and ends its tree when it still runs. */
  const letGo = () => {
    stdin?.end();
    stdin = null;
    later(() => {
      run.stop();
      later(() => resolveEnd({ code: null, signal: null }), killMs);
    }, closeMs);
  };
  const fail = (e) => {
    if (over) return;
    conclude({ error: e.message, failure: e.failure ?? 'unfinished', ...(e.about ? { about: e.about } : {}) });
    letGo();
  };

  const onRequest = (m) => {
    if (m.method !== 'session/request_permission') {
      send({ id: m.id, error: { code: NO_METHOD, message: 'Method not found' } });
      return;
    }
    const answer = decide(m.params ?? {}, { access, kindOf: said.kindOf, ending: stopping || over });
    send({ id: m.id, result: { outcome: answer.outcome } });
    if (!over) onEvent({ type: 'permission', answer: answer.log });
  };

  const onNotice = (m) => {
    const u = m.params?.update;
    if (m.method !== 'session/update' || !u || typeof u !== 'object') return;
    const kind = u.sessionUpdate;
    const isTool = kind === 'tool_call' || kind === 'tool_call_update';
    const isNew = isTool && said.tool(u); // also of a sub-agent's session: it can ask for permission
    if (m.params.sessionId !== sessionId) return;
    if (prompting && !over) {
      if (isNew) said.toolStarted();
      if (kind === 'agent_message_chunk') said.say(u);
    }
    const isConfig = kind === 'config_option_update' && Array.isArray(u.configOptions);
    if (isConfig) {
      options = u.configOptions;
      if (prompting && !over) noteChange();
    }
    // A text comes in very many pieces, and the event log needs only the first of a row. The cost can come after the answer.
    const again = kind === lastKind && /_chunk$/.test(String(kind));
    lastKind = kind;
    if (!again && (!over || kind === 'usage_update')) onEvent({ type: 'update', update: u, ...(isConfig ? { inUse: inUse() } : {}) });
  };

  const run = lineProcess({
    ...o,
    onLine(text) {
      const m = jsonRow(text);
      if (!m) {
        if (text.trim()) skipped += 1; // noise on stdout is no reason to end a run
      } else if (typeof m.method === 'string') {
        if (m.id == null) onNotice(m);
        else onRequest(m);
      } else if (m.error) settle(m.id, refused(errorText(m.error), m.error.code === AUTH_NEEDED ? 'not-signed-in' : 'unfinished'));
      else settle(m.id, null, m.result);
    },
    onLong(head) {
      skipped += 1;
      // An update can be missed. Anything else is an answer or a question, and then one side would wait for ever.
      if (!/"method"\s*:\s*"session\/update"/.test(head)) fail(refused('the agent sent a message that is too long to read'));
    },
  });

  const signIn = async (methodId, _meta) => {
    try {
      await step('authenticate', { methodId, ...(_meta ? { _meta } : {}) });
    } catch (e) {
      throw refused(`the sign-in ${plain(methodId)} failed: ${e.message}`, 'not-signed-in');
    }
  };

  /** Sets one option and reads it back. Throws why it is not as asked for. */
  const choose = async (what, value, id) => {
    const option = E.optionOf(options, what, id);
    if (!option) throw noChoice(what, `the agent offers no choice of ${what}, so ${plain(value)} cannot be set`);
    if (option.currentValue === value) return;
    const offers = valuesOf(option);
    if (!offers.includes(value)) throw noChoice(what, `the agent does not offer the ${what} ${plain(value)}. ${offered(offers)}`);
    try {
      await step('session/set_config_option', { sessionId, configId: option.id, value }, (r) => (options = Array.isArray(r?.configOptions) ? r.configOptions : []));
    } catch (e) {
      throw refused(`the ${what} ${plain(value)} could not be set: ${e.message}`, e.failure);
    }
  };
  const check = (what, value, id) => {
    const now = E.optionOf(options, what, id)?.currentValue;
    if (now !== value) throw refused(`the ${what} ${plain(value)} was asked for, and the agent says it uses ${plain(now) || 'an unknown one'}`);
  };

  const offersEffort = () => {
    const option = E.optionOf(options, 'effort', effortOption);
    return option !== null && (option.currentValue === effort || valuesOf(option).includes(effort));
  };

  /** From the first message to the sent prompt. Throws why it cannot be sent. */
  const talk = async (input) => {
    const version = require('../../projectFiles.js').pluginVersion(path.resolve(__dirname, '..', '..', '..', '..', '..')) ?? 'unknown';
    const hello = await step('initialize', {
      protocolVersion: PROTOCOL,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'ravenseat', title: 'Ravenseat', version },
    });
    if (hello?.protocolVersion !== PROTOCOL) throw refused(`the agent speaks version ${plain(hello?.protocolVersion) || 'unknown'} of the Agent Client Protocol, and Ravenseat speaks version ${PROTOCOL}`);

    // A sign-in of another type (in a terminal) needs a person.
    const methods = (Array.isArray(hello.authMethods) ? hello.authMethods : []).filter((m) => typeof m?.id === 'string');
    const canUse = (m) => m.type == null || m.type === 'agent';
    if (auth?.methodId) {
      const listed = methods.find((m) => m.id === auth.methodId);
      if (listed && !canUse(listed)) throw refused(`the sign-in ${plain(auth.methodId)} needs a person`, 'not-signed-in');
      await signIn(auth.methodId, auth._meta);
    }
    try {
      await step('session/new', { cwd: o.cwd, mcpServers: [], ...(meta ? { _meta: meta } : {}) }, (r) => {
        sessionId = typeof r?.sessionId === 'string' && r.sessionId ? r.sessionId : null;
        options = Array.isArray(r?.configOptions) ? r.configOptions : [];
      });
    } catch (e) {
      // Which account or key is used is the user's choice, and a sign-in can open a browser: none is ever picked here.
      if (e.failure === 'not-signed-in' && !auth?.methodId) {
        throw refused(`the agent needs a sign-in, and Ravenseat chooses none for you. ${offered(methods.map((m) => (canUse(m) ? m.id : `${plain(m.id)} (in a ${plain(m.type)})`)))}`, 'not-signed-in');
      }
      throw refused(`the agent opened no session: ${e.message}`, e.failure);
    }
    if (!sessionId) throw refused('the agent opened a session without an id');
    onEvent({ type: 'session', sessionId, inUse: inUse() });

    // The model first: it can change which efforts there are. Both are read back last, since one can change the other.
    if (model) await choose('model', model, modelOption);
    const level = effortIfOffered && !offersEffort() ? null : effort;
    if (level) await choose('effort', level, effortOption);
    if (model) check('model', model, modelOption);
    if (level) check('effort', level, effortOption);
    if (model || level) onEvent({ type: 'config', inUse: inUse() });

    if (stopping || over) return;
    prompting = true;
    using = valuesNow();
    lastKind = null;
    request('session/prompt', { sessionId, prompt: [{ type: 'text', text: input }] }, (e, r) => {
      if (over) return;
      if (e) return fail(refused(`the agent answered the prompt with an error: ${e.message}`, e.failure));
      const { stopReason } = r ?? {};
      good = stopReason === 'end_turn';
      conclude(good ? { stopReason, text: said.text() } : { stopReason, error: Object.hasOwn(STOPS, String(stopReason)) ? STOPS[stopReason] : `the agent stopped for an unknown reason: ${plain(stopReason) || 'none given'}`, failure: 'unfinished' });
      letGo();
    });
    onEvent({ type: 'prompt' });
  };

  run.finish().then(({ code, signal }) => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    stdin = null;
    // A crash keeps its own outcome; an exit with code 0 before the answer would read as a client that said nothing.
    conclude({ error: `the agent ended before it had answered (${signal ? `signal ${signal}` : `exit code ${code}`})`, failure: code === 0 ? 'unfinished' : null });
    resolveEnd(good ? { code: 0, signal: null } : { code, signal });
  });

  return {
    promptLater: true,
    async start({ input }) {
      const pid = await run.start((s) => (stdin = s));
      talk(input).catch(fail);
      return pid;
    },
    /** The agent has its answer already (onRequest); this is what the event log gets. */
    permission: (answer) => answer,
    stop({ now = false } = {}) {
      if (stopping && !now) return;
      stopping = true;
      if (now || !prompting || over) {
        run.stop();
        return;
      }
      send({ method: 'session/cancel', params: { sessionId } });
      later(() => run.stop(), cancelMs);
    },
    errorText: run.errorText,
    finish: () => ended,
  };
}

module.exports = { acpLines, decide };
