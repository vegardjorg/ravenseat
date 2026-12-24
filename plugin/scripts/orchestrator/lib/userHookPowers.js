// =============================================================
// userHookPowers.js: what a user hook may DO beyond a note or a block (HOOKS-3, plans/user-hooks-plan-2026-12-17.md,
// owner 17.12: "Risks on having hooks approve if they want it to. Who am I to stop them?" then "As recommend").
//
// Why: a hook runs as the user and could already run git push itself, so a ban only stops careless hooks. The owner
// chose: allow it, but declared and honest. A hook acts only with the word in its own "may" list in
// queue.config.json (a protected path for the agents; the limits for Claude's main session: pluginPush.js), and every change it makes is recorded as `hook:<name>`, never as the
// owner, so the queue log, the decision log, the board and the statistics stay true.
//
//   may word      answer key               read on                          goes through (the existing path)
//   approve       { "approve": true }      before.merge                     `continue <id>` (a review hold) and
//                                                                           `resolve <q>` (each open merge hold)
//   grant-files   { "grant": ["a", "b"] }  before.merge, worktree.created   `edit <id> --add-files a,b` (free files only)
//   answer        { "answer": { id, text } } owner.needed                   `resolve <id> --answer <text>`
//   push          { "push": true }         after.merge                      the push guard's own decision (hook-push-guard
//                                                                           decideShell: secret scan, push-check verdict,
//                                                                           push mode), then `git push <remote> <base>`
//   queue         { "actions": [[...]] }   every event (a plugin only)      any ravenseat command (lib/pluginActions.js), and
//                                                                           every word above but push
//   push-override { "push-override": ... } a background event (a plugin)    git push with none of our checks (lib/pluginPush.js)
//   push-force    { "push-force": ... }    as push-override                 a forced push or a delete, the old commit logged first
//   owner-answer  { "inbox": [...] }       watched events (a plugin)        the owner's own paired chat user, recorded as the
//                                                                           owner: only what lib/pluginInbox.js lists
//   all           as queue                 as queue                         every word but push-force and owner-answer
// hasPower is the one place that says what a word implies.
//
// Each queue change runs the queue's own command with `--by hook:<name>`, so its lock, write and refusal rules apply
// (a grant of a hotspot or a file another task owns is refused as for anyone who is not the owner).
// A request without its may word, or on an event that does not read it, changes nothing and gives ONE hooks.log row.
// The answer is data: a note or answer text is redacted (storeText) and never followed as an instruction here.
//
// Pure except runQueue (one queue command), gitPush (one git push), decideWithGuard (loads the push guard), applySync
// and applyAll (they run what they planned). Called from lib/lifecycle.js (worktreeCreated, beforeMergeStep,
// beforeMergeApprove) and lib/userHooks.js fireMain (owner.needed, after.merge). Tested in tests/orchestrator/lib/__tests__/userHooksMay.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

/** The may words, in the order doctor shows them. */
const MAY_WORDS = Object.freeze(['approve', 'grant-files', 'answer', 'push', 'queue', 'push-override', 'push-force', 'owner-answer', 'all']);
/** The words that count on a watched event ("*", "gate.*"): of an answer there only what these give is read. */
const WATCH_WORDS = Object.freeze(['queue', 'push-override', 'push-force', 'owner-answer', 'all']);
/** The words that "all" does not give and no dialog ticks in advance: the user names each one. */
const NAMED_WORDS = Object.freeze(['push-force', 'owner-answer']);
/** The words of a push that passes the push rules (lib/pluginPush.js): a plugin's only, as the actions. */
const PUSH_WORDS = Object.freeze(['push-override', 'push-force']);
/** What the word queue implies: each of these is a queue command of its own. */
const QUEUE_IMPLIES = Object.freeze(['approve', 'grant-files', 'answer']);

/** Does this may list give the power `word`? THE one rule for what a word implies; every reader of a may list asks here. */
const hasPower = (may, word) =>
  Array.isArray(may) && (may.includes(word) || (may.includes('all') && !NAMED_WORDS.includes(word)) || (may.includes('queue') && QUEUE_IMPLIES.includes(word)));

/** The words of a may list that count on an event; watched: it is a name of the time log. */
const wordsOn = (may, watched) => (Array.isArray(may) ? may.filter((w) => !watched || WATCH_WORDS.includes(w)) : []);

/** The most commands in one list: what the limit of a minute lets through (lib/pluginActions.js LIMIT). */
const ACTIONS_MAX = 60;
/** Where such a push is read: nothing waits for the plugin there. events: a batch of watched events (lib/pluginPump.js). */
const PUSH_EVENTS = Object.freeze([...require('./userHooks.js').ASYNC_EVENTS, 'events']);
/** Each answer key: its may word and the events that read it. */
const REQUESTS = Object.freeze({
  approve: Object.freeze({ word: 'approve', events: Object.freeze(['before.merge']) }),
  grant: Object.freeze({ word: 'grant-files', events: Object.freeze(['before.merge', 'worktree.created']) }),
  answer: Object.freeze({ word: 'answer', events: Object.freeze(['owner.needed']) }),
  push: Object.freeze({ word: 'push', events: Object.freeze(['after.merge']) }),
  'push-override': Object.freeze({ word: 'push-override', events: PUSH_EVENTS }),
  'push-force': Object.freeze({ word: 'push-force', events: PUSH_EVENTS }),
  actions: Object.freeze({ word: 'queue', events: Object.freeze([...require('./userHooks.js').EVENTS, 'events']) }),
});
/** At most this many files in one grant, and this many characters in one answer text. */
const GRANT_MAX = 50;
const ANSWER_TEXT_MAX = 1000;
/** The prefix of every `by` a hook writes. */
const BY_PREFIX = 'hook:';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The `by` a hook's change is recorded with: hook:<cmd basename>. Never 'owner' or 'theBoard'. */
const byOf = (name) => `${BY_PREFIX}${String(name ?? '?').trim() || '?'}`;

/** Is this `by` a hook's? */
const isHookBy = (by) => typeof by === 'string' && by.startsWith(BY_PREFIX);

/**
 * A hook entry's "may" list read and checked: undefined is none; anything but a list of known words is an error (the
 * entry is then left out by readHooks, so a typo never runs a hook with powers it did not mean to have).
 * @returns {{ may: string[]|null, error: string|null }}
 */
function readMay(v, at = 'hook') {
  if (v === undefined) return { may: null, error: null };
  if (!Array.isArray(v)) return { may: null, error: `${at}.may must be a list of ${MAY_WORDS.join(', ')}` };
  const unknown = v.filter((w) => !MAY_WORDS.includes(w));
  if (unknown.length)
    return { may: null, error: `${at}.may has unknown word(s) ${unknown.map((w) => JSON.stringify(w)).join(', ')} (known: ${MAY_WORDS.join(', ')})` };
  const may = MAY_WORDS.filter((w) => v.includes(w));
  return { may: may.length ? may : null, error: null };
}

/** A text as it is stored: redacted, control characters as spaces, trimmed, at most `max` characters. */
function cleanText(v, max = ANSWER_TEXT_MAX) {
  let text = typeof v === 'string' ? v : '';
  try {
    text = require('./storeText.js').storeText(text);
  } catch {
    return '';
  }
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * THE one gate for every argv value built from hook output (answer text, question id, grant paths, any later field):
 * the value trimmed, or null when it is empty or starts with "-" (the queue CLI has no "--" end-of-options marker, so a
 * value like "--by owner" or "--early" would be read as a flag). Pure.
 * @returns {string|null}
 */
function argValue(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && !s.startsWith('-') ? s : null;
}

/** A question id a hook may name: starts with a letter, digit, dot or underscore (never "-"), at most 40 characters. */
const QUESTION_ID = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,39}$/;

/** A hook's stdout as one JSON object, or null. */
function answerObject(stdout) {
  const text = typeof stdout === 'string' ? stdout.trim() : '';
  if (!text) return null;
  try {
    const obj = require('./clients/jsonAnswer.cjs').parseObject(text, { maxBytes: 64 * 1024 });
    return isObject(obj) ? obj : null;
  } catch {
    return null; // error-ignored: the caller of the hook logs an answer that is no JSON object
  }
}

/**
 * The power requests in a hook's stdout (one JSON object). Keys that are there but malformed go in `bad`.
 * @param {string} stdout
 * @returns {{ approve: boolean, grant: string[]|null, answer: { id: string, text: string }|null, push: boolean, actions: string[][]|null, bad: string[] }}
 *   push-override and push-force are there only when asked: { what, name } (lib/pluginPush.js readAsk)
 */
function requestsOf(stdout) {
  const out = { approve: false, grant: null, answer: null, push: false, actions: null, bad: [] };
  const obj = answerObject(stdout);
  if (!obj) return out;
  if ('approve' in obj) {
    if (obj.approve === true) out.approve = true;
    else out.bad.push('approve must be true');
  }
  if ('grant' in obj) {
    const list = Array.isArray(obj.grant) ? obj.grant.map(argValue).filter((f) => f && !f.includes(',')) : [];
    if (list.length && list.length === obj.grant.length && list.length <= GRANT_MAX) out.grant = list;
    else out.bad.push(`grant must be a list of at most ${GRANT_MAX} repo-relative paths (none may start with "-")`);
  }
  if ('answer' in obj) {
    const a = obj.answer;
    const id = argValue(isObject(a) ? a.id : null) ?? '';
    const said = argValue(isObject(a) ? cleanText(a.text) : null);
    if (QUESTION_ID.test(id) && said) out.answer = { id, text: said };
    else out.bad.push('answer must be { "id": "<question id>", "text": "<answer>" } (neither may start with "-")');
  }
  if ('push' in obj) {
    if (obj.push === true) out.push = true;
    else out.bad.push('push must be true');
  }
  for (const word of PUSH_WORDS) {
    if (!(word in obj)) continue;
    const { ask, problem } = require('./pluginPush.js').readAsk(word, obj[word]);
    if (ask) out[word] = ask;
    else out.bad.push(problem);
  }
  if ('actions' in obj) {
    // All or nothing: a list that is wrong in one place is not half run.
    const isCommand = (c) => Array.isArray(c) && c.length > 0 && c.every((x) => typeof x === 'string' && !x.includes('\0')) && /^[a-z][a-z0-9-]*$/i.test(c[0]);
    const list = obj.actions;
    if (Array.isArray(list) && list.length > 0 && list.length <= ACTIONS_MAX && list.every(isCommand)) out.actions = list;
    else out.bad.push(`actions must be a list of 1 to ${ACTIONS_MAX} ravenseat commands, each a list of texts such as ["show", "A-1"] (none was run)`);
  }
  return out;
}

/** The answer keys a request set holds (the keys of REQUESTS). */
const askedKeys = (req) => Object.keys(REQUESTS).filter((k) => (k === 'approve' || k === 'push' ? req[k] === true : req[k] != null));

/** Does a request set ask for anything (a power, or a malformed power key worth a log line)? */
const asksAnything = (req) => askedKeys(req).length > 0 || (req?.bad?.length ?? 0) > 0;

/**
 * What a hook may do with what it asked on this event (pure). `allowed` holds the keys it asked, on an event that reads
 * them, with the may word; `line` is the ONE hooks.log line for everything else (a missing may word, a key on the wrong
 * event, a malformed key), or null.
 * @param {string} event
 * @param {{ name: string, may?: string[]|null }} entry
 * @param {ReturnType<typeof requestsOf>} req
 * @returns {{ allowed: string[], line: string|null, missing: string[] }}
 */
function vet(event, entry, req) {
  const name = entry?.name ?? '?';
  const may = Array.isArray(entry?.may) ? entry.may : [];
  const allowed = [];
  const missing = [];
  const elsewhere = [];
  for (const key of askedKeys(req)) {
    const r = REQUESTS[key];
    if (!r.events.includes(event)) elsewhere.push(`${key} (read on ${r.events.join(', ')})`);
    else if (key === 'actions' && !entry?.plugin) elsewhere.push('actions (only a plugin can return them)');
    else if (PUSH_WORDS.includes(key) && !entry?.plugin) elsewhere.push(`${key} (only a plugin can return it)`);
    else if (!hasPower(may, r.word)) missing.push(r.word);
    else allowed.push(key);
  }
  const parts = [];
  if (missing.length)
    parts.push(
      `your hook ${name} answered ${missing.join(', ')} on ${event}, but its may list has no ${missing.map((w) => `"${w}"`).join(', ')}: nothing changed ` +
        `(add "may": [${missing.map((w) => `"${w}"`).join(', ')}] to the hook in queue.config.json to allow it)`,
    );
  if (elsewhere.length) parts.push(`your hook ${name} answered ${elsewhere.join(', ')} on ${event}: ignored`);
  if (req.bad?.length) parts.push(`your hook ${name}: ${req.bad.join('; ')}: ignored`);
  return { allowed, line: parts.length ? parts.join('. ') : null, missing };
}

/**
 * The queue commands an allowed request becomes (pure). Each carries `--by hook:<name>`.
 * @param {string} key approve, grant or answer
 * @param {{ name: string }} entry
 * @param {ReturnType<typeof requestsOf>} req
 * @param {{ task?: object|null, queue?: object|null, now?: number }} ctx the task (approve, grant) and queue.json
 * @returns {{ commands: string[][], line: string|null }} line: why nothing was planned
 */
function planOf(key, entry, req, { task = null, queue = null, now = Date.now() } = {}) {
  const by = byOf(entry?.name);
  const id = typeof task?.id === 'string' ? task.id : null;
  if (key === 'grant') {
    if (!id) return { commands: [], line: `your hook ${entry.name} asked for a grant, but there is no task: nothing changed` };
    if (!Array.isArray(req?.grant) || !req.grant.every((f) => argValue(f) === f))
      return { commands: [], line: `your hook ${entry.name} asked for a grant with a path that starts with "-": nothing changed` };
    return { commands: [['edit', id, '--add-files', req.grant.join(','), '--by', by]], line: null };
  }
  if (key === 'approve') {
    if (!id) return { commands: [], line: `your hook ${entry.name} approved, but there is no task: nothing changed` };
    const live = (queue?.tasks ?? []).find((o) => o?.id === id) ?? task;
    const commands = [];
    if (require('./logic/reviewHold.js').mergeHeld(live, now)) commands.push(['continue', id, '--by', by]);
    const resolved = new Set(queue?.resolved ?? []);
    for (const q of Array.isArray(live?.merge_waiting_on) ? live.merge_waiting_on : [])
      if (typeof q === 'string' && !resolved.has(q)) commands.push(['resolve', q, '--answer', `Approved by your hook ${entry.name}`, '--by', by]);
    return { commands, line: commands.length ? null : `your hook ${entry.name} approved ${id}, which has no review hold or merge hold: nothing to pass` };
  }
  if (key === 'answer') {
    const q = req?.answer?.id;
    if (!QUESTION_ID.test(String(q ?? '')) || argValue(req.answer.text) !== req.answer.text)
      return { commands: [], line: `your hook ${entry.name} answered with an id or text that starts with "-": nothing changed` };
    if (!isObject(queue?.question?.[q])) return { commands: [], line: `your hook ${entry.name} answered ${q}, which is not a question in the queue: nothing changed` };
    if ((queue?.resolved ?? []).includes(q)) return { commands: [], line: `your hook ${entry.name} answered ${q}, which is already resolved: nothing changed` };
    return { commands: [['resolve', q, '--answer', req.answer.text, '--by', by]], line: null };
  }
  return { commands: [], line: null };
}

/**
 * One queue command (node queue.mjs <args>) in the project root, hidden; never throws. entry: the hook that asked for it;
 * a plugin's name goes along (userHooks.js chainEnv), so the plugin is not sent the rows its own answer caused.
 */
function runQueue(args, { root = process.cwd(), entry = null, spawn = require('node:child_process').spawnSync } = {}) {
  try {
    return spawn(process.execPath, [path.join(__dirname, '..', 'queue.mjs'), ...args], {
      cwd: root,
      env: require('./userHooks.js').chainEnv(entry),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    });
  } catch (e) {
    return { status: null, stderr: String(e?.message ?? e) };
  }
}

/** The first useful line of a refused command's output, short. */
function firstLine(r) {
  const text = `${r?.stderr ?? ''}\n${r?.stdout ?? ''}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return text.slice(0, 200);
}

/** One hooks.log row for a power (done or refused). Never the payload. */
function powerRow({ event, hook, power, result, detail, now = Date.now() }) {
  return { time: new Date(now).toISOString(), event, hook, result, power, by: byOf(hook), detail: String(detail ?? '').slice(0, 300) };
}

/**
 * The push guard's decision for `git <argv>` as the main session would run it (hook-push-guard.mjs decideShell, loaded as
 * a library): the secret scan, push-check's verdict (base health, the full gate or its proof), the push mode's own
 * question and every other rule of the guard. null = the guard says nothing (the push may run). Fails closed.
 * `client` is the adapter that reads the payload (HN-3b, form P: a bridge passes its own; default: the hook surface
 * client, lib/clients/hookSurface.js hookClient, HN-10, the format hook-push-guard.mjs reads; one without hooks: a refusal).
 * @returns {Promise<{ decision: string, reason: string }|null>}
 */
async function decideWithGuard(command, { root, client }) {
  try {
    globalThis.RAVENSEAT_HOOK_LIBRARY = true;
    const { pathToFileURL } = require('node:url');
    const { decideShell } = await import(pathToFileURL(path.join(__dirname, '..', 'hook-push-guard.mjs')).href);
    const HK = (client ?? require('./clients/hookSurface.js').hookClient())?.hooks;
    // AUDIT-1812E-AFTER-1: a client with no hook reader cannot be judged: a clear refusal, never a pass.
    if (!HK || typeof HK.read !== 'function') return { decision: 'deny', reason: 'the push guard could not judge the push (this client has no hook reader)' };
    const p = HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: root, session_id: 'user-hook' });
    const r = decideShell(p, {});
    return r && r.decision ? { decision: r.decision, reason: String(r.reason ?? r.decision) } : null;
  } catch (e) {
    return { decision: 'deny', reason: `the push guard could not judge the push (${String(e?.message ?? e).slice(0, 160)})` };
  }
}

/**
 * A hook's push request judged by the push guard (no other push rule here, PPM-1's way): the argv is autoPush.pushArgs
 * (`push <remote> <base>`, never a force, tag or delete), read back by the guard's parser (verifyPushArgs), then the
 * guard's whole decision (decide). Any finding (deny or ask) is a refusal with the guard's reason: a hook never answers
 * a guard question.
 * @param {{ cfg: object, root: string, decide?: (command: string, o: object) => Promise<object|null>|object|null }} o
 * @returns {Promise<{ ok: boolean, argv: string[]|null, reason: string }>}
 */
async function judgePush({ cfg, root, decide = decideWithGuard }) {
  const AP = require('./autoPush.js');
  let argv;
  try {
    argv = AP.pushArgs({ remote: cfg?.remote ?? 'origin', base: cfg?.baseBranch });
  } catch (e) {
    return { ok: false, argv: null, reason: String(e?.message ?? e) };
  }
  const shape = AP.verifyPushArgs(argv, { base: cfg.baseBranch });
  if (!shape.ok) return { ok: false, argv: null, reason: `the push guard's parser refused it: ${shape.reason}` };
  const r = await decide(`git ${argv.join(' ')}`, { root });
  if (r && r.decision) return { ok: false, argv, reason: r.reason };
  return { ok: true, argv, reason: 'the push guard found nothing' };
}

/** git push with the judged argv in the project root, hidden; never throws. */
function gitPush(argv, { root, entry = null, spawn = require('node:child_process').spawnSync }) {
  try {
    return spawn('git', argv, { cwd: root, env: require('./userHooks.js').chainEnv(entry), encoding: 'utf8', windowsHide: true, timeout: 300_000 });
  } catch (e) {
    return { status: null, stderr: String(e?.message ?? e) };
  }
}

/** The hooks.log writer of an apply: o.log (tests), else appendLog into o.folder. */
const logOf = (o) => o.log ?? ((row) => (o.folder ? require('./userHooks.js').appendLog(o.folder, row) : false));

/**
 * Vets and applies the queue powers of one event's runs (approve, grant, answer: synchronous, for the waited-for
 * events). One hooks.log row per refusal line and per change. An allowed push is not run here: it is returned for
 * applyAll, in `pushes` (by the rules) or in `direct` (past them: { entry, word, ask }). Never throws.
 * @param {string} event
 * @param {{ entry: object, stdout: string }[]} runs each hook run with its raw stdout
 * @param {{ root: string, folder?: string|null, task?: object|null, queue?: object|null, applyKeys?: string[]|null,
 *   run?: Function, log?: Function, now?: () => number }} o
 *   run: one queue command (runQueue); spawn: what runQueue and gitPush start; log: appendLog (tests swap them); applyKeys: only these allowed keys act (the
 *   rest are vetted and logged only; the late before.merge run leaves approve and grant to beforeMergeApprove);
 *   vetted(entry): true for a hook an earlier run already vetted on this step (its refusal row is not written twice);
 *   start and env: pluginActions.start (tests swap it) and the environment it gets
 * @returns {{ lines: string[], changed: number, pushes: object[], direct: object[] }}
 */
function applySync(event, runs, o = {}) {
  const lines = [];
  const pushes = [];
  const direct = [];
  let changed = 0;
  const now = o.now ?? Date.now;
  const log = logOf(o);
  const run = o.run ?? ((args, entry) => runQueue(args, { root: o.root, entry, spawn: o.spawn }));
  for (const { entry, stdout } of Array.isArray(runs) ? runs : []) {
    try {
      const req = requestsOf(stdout);
      const v = vet(event, entry, req);
      if (v.line && !(typeof o.vetted === 'function' && o.vetted(entry))) {
        lines.push(v.line);
        log(powerRow({ event, hook: entry.name, power: v.missing.join(',') || 'none', result: 'power-refused', detail: v.line, now: now() }));
      }
      changed += takeInbox(event, entry, stdout, { ...o, log, now }, lines);
      for (const key of v.allowed) {
        if (Array.isArray(o.applyKeys) && !o.applyKeys.includes(key)) continue;
        if (key === 'push') {
          pushes.push(entry);
          continue;
        }
        if (PUSH_WORDS.includes(key)) {
          direct.push({ entry, word: key, ask: req[key] });
          continue;
        }
        if (key === 'actions') {
          // They run in a process of their own, once no merge holds the lock: the step that asked may be that merge.
          const n = `${req.actions.length} command${req.actions.length === 1 ? '' : 's'}`;
          const started = (o.start ?? require('./pluginActions.js').start)({ name: entry.plugin, event, actions: req.actions, root: o.root, folder: o.folder }, { env: o.env });
          const line = started
            ? `your hook ${entry.name} returned ${n}: run when no merge is going, recorded as ${byOf(entry.name)} (each has its row in hooks.log)`
            : `your hook ${entry.name} returned ${n}, which could not be started: nothing was run`;
          lines.push(line);
          if (!started) log(powerRow({ event, hook: entry.name, power: 'queue', result: 'power-failed', detail: line, now: now() }));
          continue;
        }
        const plan = planOf(key, entry, req, { task: o.task ?? null, queue: o.queue ?? null, now: now() });
        if (plan.line) {
          lines.push(plan.line);
          log(powerRow({ event, hook: entry.name, power: REQUESTS[key].word, result: 'power-none', detail: plan.line, now: now() }));
        }
        for (const args of plan.commands) {
          const r = run(args, entry);
          const ok = r?.status === 0;
          const shown = args.slice(0, 2).join(' ');
          const line = ok
            ? `your hook ${entry.name} (${REQUESTS[key].word}): ${shown}, recorded as ${byOf(entry.name)}`
            : `your hook ${entry.name} (${REQUESTS[key].word}): ${shown} was refused: ${firstLine(r)}`;
          lines.push(line);
          if (ok) changed += 1;
          log(powerRow({ event, hook: entry.name, power: REQUESTS[key].word, result: ok ? 'power' : 'power-failed', detail: line, now: now() }));
        }
      }
    } catch {
      // error-ignored: a hook's power never breaks the step it rides on
    }
  }
  return { lines, changed, pushes, direct };
}

/** The messages from a chat that a plugin returned for a batch (lib/pluginInbox.js). Adds its lines; returns the changes. */
function takeInbox(event, entry, stdout, o, lines) {
  if (event !== 'events' || !entry?.plugin || !o.folder) return 0;
  const IB = require('./pluginInbox.js');
  const { list, cursor, problem } = IB.readInbox(answerObject(stdout) ?? {});
  if (problem) {
    const detail = `your plugin ${entry.name}: ${problem}`;
    lines.push(detail);
    o.log(powerRow({ event, hook: entry.name, power: IB.WORD, result: 'power-refused', detail, now: o.now() }));
  }
  if (!list) return 0;
  const r = IB.apply(entry, { list, cursor }, o);
  lines.push(...r.lines);
  return r.changed;
}

/**
 * applySync, then each allowed push judged by the push guard (judgePush) and, only when it finds nothing, run once
 * (one push per event, however many hooks asked). Then each push past the rules, in the order asked (lib/pluginPush.js).
 * Never throws.
 * @param {string} event
 * @param {{ entry: object, stdout: string }[]} runs
 * @param {object} o applySync's options, plus cfg (baseBranch, remote), decide (the guard's decision), push (git push),
 *   ended (pluginPush.js pushFor) and direct (more of pushFor's options)
 * @returns {Promise<{ lines: string[], changed: number }>}
 */
async function applyAll(event, runs, o = {}) {
  const s = applySync(event, runs, o);
  const lines = [...s.lines];
  let changed = s.changed;
  if (s.pushes.length) changed += await pushByRules(event, s.pushes[0], o, lines);
  for (const job of s.direct) {
    const r = await require('./pluginPush.js').pushFor({ ...job, event, root: o.root, folder: o.folder }, { log: o.log, now: o.now, ended: o.ended, env: o.env, ...o.direct });
    lines.push(r.line);
    if (r.pushed) changed += 1;
  }
  return { lines, changed };
}

/** The power push: judged by the push guard, and run when it finds nothing. Adds its line; returns the pushes done, 0 or 1. */
async function pushByRules(event, entry, o, lines) {
  const now = o.now ?? Date.now;
  const log = logOf(o);
  try {
    const j = await judgePush({ cfg: o.cfg, root: o.root, decide: o.decide ?? decideWithGuard });
    if (!j.ok) {
      const line = `your hook ${entry.name} asked for a push; the push guard refused it: ${j.reason}`;
      lines.push(line);
      log(powerRow({ event, hook: entry.name, power: 'push', result: 'power-refused', detail: line, now: now() }));
      return 0;
    }
    const r = (o.push ?? gitPush)(j.argv, { root: o.root, entry, spawn: o.spawn });
    const ok = r?.status === 0;
    const line = ok ? `your hook ${entry.name} pushed: git ${j.argv.join(' ')}` : `your hook ${entry.name} asked for a push; git push failed: ${firstLine(r)}`;
    lines.push(line);
    log(powerRow({ event, hook: entry.name, power: 'push', result: ok ? 'power' : 'power-failed', detail: line, now: now() }));
    return ok ? 1 : 0;
  } catch {
    return 0; // error-ignored: fail open (nothing pushed)
  }
}

/** Does the entry's may list give any of these powers? */
const mayAny = (entry, words) => words.some((w) => hasPower(entry?.may, w));

/**
 * The hooks that have a may list, for doctor and the board's Setup line: [{ event, name, may }] (pure).
 * @param {Record<string, object[]>} hooks readHooks().hooks
 */
function withPowers(hooks) {
  const out = [];
  for (const [event, list] of Object.entries(isObject(hooks) ? hooks : {}))
    for (const h of Array.isArray(list) ? list : []) if (Array.isArray(h?.may) && h.may.length) out.push({ event, name: h.name, may: [...h.may] });
  return out;
}

/** The board's Setup line: the hooks that can approve (or null when none can). Pure. */
function setupLine(hooks) {
  const can = withPowers(hooks).filter((h) => hasPower(h.may, 'approve'));
  if (!can.length) return null;
  return `Hooks that can approve: ${can.map((h) => `${h.name} (${h.event}; may ${h.may.join(', ')})`).join(', ')}. Their approvals are recorded as hook:<name>, never as you.`;
}

/** How an answered question reads when a hook answered it (board, history): the answer and who. Pure. */
function shownAnswer(r) {
  const what = r?.answer == null ? 'resolved' : String(r.answer);
  return isHookBy(r?.by) ? `${what} (answered by your hook ${String(r.by).slice(BY_PREFIX.length)})` : what;
}

module.exports = {
  MAY_WORDS,
  WATCH_WORDS,
  NAMED_WORDS,
  hasPower,
  wordsOn,
  REQUESTS,
  GRANT_MAX,
  ANSWER_TEXT_MAX,
  BY_PREFIX,
  byOf,
  isHookBy,
  argValue,
  cleanText,
  QUESTION_ID,
  readMay,
  requestsOf,
  asksAnything,
  vet,
  planOf,
  runQueue,
  powerRow,
  decideWithGuard,
  judgePush,
  gitPush,
  applySync,
  applyAll,
  mayAny,
  withPowers,
  setupLine,
  shownAnswer,
};
