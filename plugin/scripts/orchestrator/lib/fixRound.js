// =============================================================
// fixRound.js: a fix round as a continuation of the agent that delivered, instead of a new agent.
//
// Why: `ravenseat resume <id> --reason fix` used to write a mission for a NEW agent `<id>-r<N>` that carried the whole
// original mission again, and the new agent built its picture of the track from scratch. When the agent that
// delivered is still addressable and its prompt cache is still warm, sending it only the fix list is much cheaper: it
// already knows the mission, the files and its own commits.
//
// The rule (continuation): reason fix, the client can continue an agent, the task is not a cloud session, the newest
// build agent the time log ties to the task has stopped (not killed), its transcript is found and lies in the bound
// orchestrator session (when one is bound), a worktree still has the branch checked out, it was last active within
// fixRound.continueWithinMin minutes (default 60, 0 = off), and its context at the last stop is under
// fixRound.continueMaxContextK thousand tokens (default 200, 0 = no cap; a track compacts at about 267k, so a fuller
// one would compact soon and lose the cache it was continued for). Last active is the newest of its last time log row
// and its transcript's mtime. Otherwise a new agent, with the reason in the output.
//
// Pure, no I/O: the CLI (cli/run.mjs cmdResume) reads the rows, the transcript and the worktrees and passes them in.
// Tested in lib/__tests__/fixRound.test.ts and, end to end, __tests__/queueFixContinue.test.ts.
// =============================================================
'use strict';

const TK = require('./timeCost.js');

/** The defaults of the fixRound settings (queueConfig.js STANDARD.fixRound holds the same values). */
const DEFAULTS = Object.freeze({ continueWithinMin: 60, continueMaxContextK: 200 });
/** From this age a 5m prompt cache is cold: continuation still follows the setting, with one line of advice. */
const FIVE_MIN_CACHE_COLD_MIN = 5;

/** The fixRound settings from the config: numbers >= 0, otherwise the default. */
function fixRoundSetup(config) {
  const own = config?.fixRound ?? {};
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
  return {
    continueWithinMin: num(own.continueWithinMin, DEFAULTS.continueWithinMin),
    continueMaxContextK: num(own.continueMaxContextK, DEFAULTS.continueMaxContextK),
  };
}

/**
 * The agent that delivered last: the build agent (track, track-d) whose newest row is the newest among the agents the
 * time log ties to the task (the track label `<id>` or a fix round `<id>-r<N>`). A reviewer's label is the task id too,
 * so only build agents count.
 * @returns {null | { agent: string, track: string, lastMs: number, stopped: boolean, killed: boolean, context: number|null }}
 */
function lastTrackAgent(rows, taskId) {
  const byAgent = new Map();
  for (const r of rows ?? []) {
    if (!r?.agent_id || !TK.isBuildAgent(r.agent_type)) continue;
    const t = Date.parse(r.time ?? '');
    if (!Number.isFinite(t)) continue;
    const x = byAgent.get(r.agent_id) ?? { ours: false, track: null, last: null, lastT: -Infinity };
    if (r.track && TK.taskIdFor(r.track, (y) => y === taskId) === taskId) {
      x.ours = true;
      x.track = r.track;
    }
    if (t >= x.lastT) {
      x.last = r;
      x.lastT = t;
    }
    byAgent.set(r.agent_id, x);
  }
  let best = null;
  for (const [agent, x] of byAgent) {
    if (!x.ours) continue;
    if (!best || x.lastT >= best.lastMs) {
      const end = x.last.event === 'done' ? x.last.context?.end : null;
      const ttl = x.last.event === 'done' && (x.last.cache_ttl === '5m' || x.last.cache_ttl === '1h') ? x.last.cache_ttl : null;
      best = {
        agent,
        track: x.track,
        lastMs: x.lastT,
        stopped: x.last.event === 'done',
        killed: x.last.event === 'done' && x.last.killed === true,
        context: typeof end === 'number' && Number.isFinite(end) ? end : null,
        ...(ttl ? { cacheTtl: ttl } : {}),
      };
    }
  }
  return best;
}

/**
 * The session a subagent transcript belongs to, by the host's path rule (lib/hostSession.js hostPart, HN-10;
 * lib/clients/claude/transcript.js for Claude). null when the host keeps no transcripts the core can read (Codex and
 * Antigravity today) or the host id is unknown: no session read in Claude's format.
 */
const sessionOfTranscript = (p) => {
  const tr = require('./hostSession.js').hostPart('transcripts');
  return typeof tr?.sessionOfTranscript === 'function' ? tr.sessionOfTranscript(p) : null;
};

/**
 * Continue the agent that delivered, or start a new one? See the rule at the top.
 * @param {{ reason: string, agent: ReturnType<typeof lastTrackAgent>, transcript: { path: string, mtimeMs: number }|null,
 *   orchestratorSession: string|null, worktree: string|null, canContinue: boolean, cloud: boolean, newAgent: boolean,
 *   setup: ReturnType<typeof fixRoundSetup>, now: number }} x
 * @returns {{ mode: 'continue'|'new', why: string, agent?: string, ageMin?: number, contextK?: number|null, advice?: string }}
 */
function continuation(x) {
  const fresh = (why) => ({ mode: 'new', why });
  const { setup, agent } = x;
  if (x.reason !== 'fix') return fresh('not a fix round');
  if (x.newAgent) return fresh('asked for a new agent (--new-agent)');
  if (!setup?.continueWithinMin) return fresh('continuation is off (fixRound.continueWithinMin is 0)');
  if (!x.canContinue) return fresh("the task's client cannot continue an agent");
  if (x.cloud) return fresh('the track runs as a cloud session');
  if (!agent) return fresh('no track agent for the task in the time log');
  if (!agent.stopped) return fresh('the agent that delivered has not stopped');
  if (agent.killed) return fresh('the agent that delivered was killed');
  if (!x.transcript?.path) return fresh("the agent's transcript was not found");
  const session = sessionOfTranscript(x.transcript.path);
  // HOST-AUDIT-FIX-1: a session that cannot be read (a host that keeps no transcripts) is not the same session.
  if (x.orchestratorSession && !session) return fresh("the agent's session could not be read, so it may belong to another session");
  if (x.orchestratorSession && session !== x.orchestratorSession)
    return fresh('the agent belongs to another session (SendMessage cannot reach it from here)');
  if (!x.worktree) return fresh('no worktree has the branch checked out any more');
  const lastMs = Math.max(agent.lastMs ?? -Infinity, x.transcript.mtimeMs ?? -Infinity);
  const ageMin = Math.max(0, Math.round((x.now - lastMs) / 60_000));
  if (ageMin > setup.continueWithinMin) return fresh(`last active ${ageMin} min ago (over ${setup.continueWithinMin})`);
  // WEEKEND-REVIEW-1 (owner 21.12): the setting rules; a cold 5m cache is only advice.
  const cold = (x.cacheTtl ?? agent.cacheTtl) === '5m' && ageMin >= FIVE_MIN_CACHE_COLD_MIN;
  const contextK = agent.context != null ? Math.round(agent.context / 1000) : null;
  if (contextK != null && setup.continueMaxContextK > 0 && contextK > setup.continueMaxContextK)
    return fresh(`context about ${contextK}k (over ${setup.continueMaxContextK}k)`);
  return {
    mode: 'continue',
    agent: agent.agent,
    ageMin,
    contextK,
    why: `last active ${ageMin} min ago${contextK != null ? `, context about ${contextK}k` : ''}`,
    ...(cold
      ? { advice: 'ADVICE: the prompt cache is 5m, so this agent is cold; --new-agent or a lower fixRound.continueWithinMin starts a fresh one.' }
      : {}),
  };
}

/** Every name Vitest itself reads; deltaClass.js CONFIG_NAMES leaves out vite.config.cts and .cjs, so it is not used here. */
const VITEST_CONFIG = /^vite(?:st)?\.config\.[cm]?[jt]s$/;

/**
 * The `runFiles` value gateLines takes, for a new agent and a continued one alike: the project's tests.runFiles when it
 * is set, else null (the Vitest command) in a project with a vitest or vite config or Vitest in package.json, else the Jest
 * command with Jest in package.json (also beside a plain vite config), else '' (no command named). lib/fixTests.js
 * suggestCommand reads package.json. Jest goes through `heavy --now`: the heavy guard (lib/heavyCommand.js) takes any bare
 * Jest run for a heavy one, also of one file, and `--now` takes Jest only with --runTestsByPath. Pure: the caller reads the root's file names and the text of its package.json.
 * @param {{ runFiles?: string|null, rootFiles?: string[], packageText?: string|null }} [o]
 * @returns {string|null}
 */
function roundRunFiles({ runFiles = null, rootFiles = [], packageText = null } = {}) {
  if (typeof runFiles === 'string') return runFiles.trim();
  const configs = rootFiles.filter((f) => VITEST_CONFIG.test(f));
  // Only package.json is shown to it, so the answer is a Node runner or null; without a byte order mark, which it cannot read.
  const raw = String(packageText ?? '');
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const runner = require('./fixTests.js').suggestCommand({ exists: (f) => f === 'package.json', read: (f) => (f === 'package.json' ? text : null) });
  if (runner?.startsWith('npx vitest ') || configs.some((f) => f.startsWith('vitest.'))) return null;
  if (runner?.startsWith('npx jest ')) return 'ravenseat heavy --now -- npx jest --runTestsByPath {files}';
  return configs.length ? null : '';
}

/**
 * The gates line: what to run before the report. Never the quick gates (FIX-RERUN-1): `ravenseat receive` runs them once
 * on the delivered tip, so asking for them here ran them twice per fix round (KS-S8 987 s + 1042 s, same files). The
 * agent runs the test files that failed or that its fix touches, the precheck, and the done command when set. `quick`
 * only says whether receive has a quick gate to run. missionText.js GATE_NOISE_LINE matches this line and the old one.
 */
function gateLines({ quick = [], done = null, runFiles = null } = {}) {
  // "Tools here" in the mission (missionText.js toolCatalog) has the command for tests.runFiles and Vitest, wrapped as the
  // heavy guard wants it, so it is not said again here. It knows no Jest: that command (roundRunFiles) stands here, and
  // `heavy --now` refuses a longer list with exit 2.
  const jest = /\bheavy --now -- npx jest\b/.test(runFiles ?? '');
  const testHint =
    runFiles === ''
      ? ''
      : jest
        ? ` (\`${String(runFiles).replace('{files}', '<files>')}\`, at most ${require('./heavyCommand.js').TARGETED_MAX} files per call)`
        : ' (the command in "Tools here")';
  const parts = [`the test files that failed or that your fix touches${testHint}`, 'the precheck (`ravenseat gates --precheck`)'];
  if (done) parts.push(`the done command \`${done}\``);
  const list = `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  const receive = quick.length ? ' Do not run the quick gate yourself: `ravenseat receive` runs it once on your delivered tip.' : '';
  return `Run before you report: ${list}.${receive}`;
}

/**
 * The fix brief for a continued agent (written to <scratch>/fix-<id>-r<N>.md): only what is new to it. The agent still
 * has the mission, its ownership and its commits in context, so none of that is repeated.
 */
function continueBrief({
  id,
  round,
  branch,
  worktree,
  reportFolder,
  findingsFile = null,
  reviewFolder = null,
  reviewFiles = [],
  work = [],
  gates = {},
}) {
  return [
    `# Fix round ${round} for ${id} (continuation of the same agent)`,
    '',
    `Branch \`${branch}\`, your worktree \`${worktree}\`. Keep working there: the commits you made are kept, do not redo them.`,
    'Your mission, ownership and "Do NOT touch" from the first message still apply.',
    '',
    ...(findingsFile ? [`The findings to fix: ${findingsFile}`] : []),
    ...(reviewFolder && reviewFiles.length ? [`The reviewers' files: ${reviewFolder} (${reviewFiles.join(', ')})`] : []),
    ...(findingsFile || (reviewFolder && reviewFiles.length) ? [''] : []),
    ...work,
    '',
    gateLines(gates),
    '',
    `Then commit, and write track-result.md in ${reportFolder} again with the RESULT line as the FIRST line. It covers the`,
    `whole track (branch=${branch}, commits = all on the branch ahead of the base). Your answer starts with the same RESULT line.`,
    '',
  ].join('\n');
}

/** The short message for the continued agent: it points to the brief, which holds the fix list. */
function continueMessage({ id, round, briefFile }) {
  return (
    `Fix round ${round} for ${id}: read ${briefFile} and fix what it lists, on the same branch in your worktree. ` +
    'Run the checks it names, commit, then write track-result.md in your folder again (RESULT line first) and answer with that RESULT line.'
  );
}

// ---- FIXCAUSE-1: the root cause of a fix round (what the first delivery missed), a short key chosen at resume.
// Kept apart from roundCause.js CAUSES (RES-CAUSE-1: what started the round, e.g. review-H or gate-red) and from the
// error routing (ERR-ROUTE-1: code vs architecture). Saved as `resumed[].rootCause` (an array of keys).

/** The root cause keys, in display order, with what each means. */
const ROOT_CAUSES = Object.freeze({
  ownership: 'a file the task did not own',
  'failure-path': 'an error or edge path not handled',
  'mirror-file': 'a parallel copy not changed',
  'caller-wiring': 'a caller or entry point not wired',
  'guard-bypass': 'a security check a shape got around',
  'test-gap': 'tests did not prove the behaviour',
  'mission-gap': 'the mission left it out',
  'ci-only': 'red only in CI',
  other: 'none of the above',
});
const ROOT_CAUSE_KEYS = Object.freeze(Object.keys(ROOT_CAUSES));

/**
 * The root cause flag's value: `<key>[,<key>]`, deduplicated, in the given order. An unknown or empty key is refused
 * with the list of keys. A missing value (null or undefined) is no cause: `{ ok: true, keys: [] }`.
 * @returns {{ ok: true, keys: string[] } | { ok: false, error: string }}
 */
function parseRootCause(value) {
  if (value == null) return { ok: true, keys: [] };
  const parts = String(value).split(',').map((x) => x.trim());
  const bad = parts.filter((x) => !ROOT_CAUSE_KEYS.includes(x));
  if (bad.length || !parts.length)
    return {
      ok: false,
      error: `unknown root cause ${bad.map((x) => (x ? `"${x}"` : '(empty)')).join(', ')}; use one or more of: ${ROOT_CAUSE_KEYS.join(', ')}`,
    };
  return { ok: true, keys: [...new Set(parts)] };
}

/** The plugin's own mirror-file pairs (single-sided edits suggest a mirror-file fix round); only in its source tree. */
const DEFAULT_MIRROR_PAIRS = Object.freeze([
  ['plugin/hooks/hooks.json', 'plugin/settings.queue.json'],
]);

const INFER_RULES = Object.freeze([
  { key: 'guard-bypass', classes: ['security'], re: /\b(?:guard[- ]bypass|bypass(?:es|ed)?|fail[- ]open|injection|ssrf|xss|path traversal|privatepaths?|secretreads?)\b/i },
  { key: 'mirror-file', classes: [], re: /\b(?:mirror[- ]file|mirror copy|twin file|parallel copy|out of sync)\b/i },
  { key: 'caller-wiring', classes: ['wiring'], re: /\b(?:caller[- ]wiring|not wired|unwired|dead code|never called|missing caller|entry point)\b/i },
  { key: 'ownership', classes: [], re: /\b(?:not owned|owned_files|outside (?:its |the )?ownership|protected path)\b/i },
  { key: 'mission-gap', classes: ['gap'], re: /\b(?:mission[- ]gap|missing from mission|acceptance criteria|not implemented)\b/i },
  { key: 'test-gap', classes: ['tests', 'test-weakening'], re: /\b(?:test[- ]gap|missing test|no test|untested|did not test|test weakening)\b/i },
  { key: 'failure-path', classes: ['error-handling', 'boundary', 'async'], re: /\b(?:failure[- ]path|unhandled|error path|edge case|throws on|invalid date|byte[- ]order mark)\b/i },
  { key: 'ci-only', classes: [], re: /\b(?:ci[- ]only|only in ci|github actions)\b/i },
]);

/**
 * FIXROUND-META-1: deterministic root-cause fallback when `--root-cause` is omitted on a fix round.
 * Reads structured open review items, findings text, single-sided mirror-file diffs, and red check tails.
 * Never invents `other` when nothing clearly matches. Pure, no I/O. DEFAULT_MIRROR_PAIRS count only with isPluginSource
 * true, so a caller that leaves it out never gives another project the plugin's pairs; the project's own `mirrorPairs`
 * always count.
 * @returns {{ keys: string[], source: 'inferred', why: string[] }}
 */
function inferRootCauses({ items = [], findingsText = '', changedFiles = [], mirrorPairs = null, isPluginSource = false, doneCheck = null, gateCheck = null, reason = 'fix' } = {}) {
  if (reason !== 'fix') return { keys: [], source: 'inferred', why: [] };
  const found = new Map();
  const hit = (key, note) => {
    if (!ROOT_CAUSE_KEYS.includes(key) || found.has(key)) return;
    found.set(key, note);
  };
  const openItems = Array.isArray(items) ? items : [];
  for (const item of openItems) {
    const cls = String(item?.class ?? '').trim().toLowerCase();
    const itemText = String(item?.text ?? '');
    let matchedByClass = false;
    for (const r of INFER_RULES) {
      if (cls && r.classes.includes(cls)) {
        hit(r.key, `review item class ${cls}`);
        matchedByClass = true;
      }
    }
    for (const r of INFER_RULES) {
      if (matchedByClass && r.classes.length > 0) continue;
      if (itemText && r.re.test(itemText)) hit(r.key, `review item mentions ${r.key}`);
    }
  }
  const text = String(findingsText ?? '');
  if (!found.size && text.trim()) {
    for (const r of INFER_RULES) {
      if (r.re.test(text)) hit(r.key, `findings mention ${r.key}`);
    }
  }
  const normFile = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  const normChanged = new Set((Array.isArray(changedFiles) ? changedFiles : []).map(normFile));
  const pairs = [...(isPluginSource === true ? DEFAULT_MIRROR_PAIRS : []), ...(Array.isArray(mirrorPairs) ? mirrorPairs : [])];
  for (const pair of pairs) {
    if (Array.isArray(pair) && pair.length >= 2) {
      const touched = pair.filter((p) => normChanged.has(normFile(p)));
      if (touched.length > 0 && touched.length < pair.length) {
        hit('mirror-file', `changed ${touched[0]} without its mirror`);
      }
    } else if (pair && typeof pair === 'object' && Array.isArray(pair.a) && Array.isArray(pair.b) && pair.a.length && pair.b.length) {
      const hitA = pair.a.find((p) => normChanged.has(normFile(p)));
      const hitB = pair.b.find((p) => normChanged.has(normFile(p)));
      if (Boolean(hitA) !== Boolean(hitB)) {
        hit('mirror-file', `changed ${hitA ?? hitB} without its mirror`);
      }
    }
  }
  const checkTail = [...(Array.isArray(doneCheck?.tail) ? doneCheck.tail : []), ...(Array.isArray(gateCheck?.tail) ? gateCheck.tail : [])].join('\n');
  if (checkTail) {
    if (/\b(?:ci[- ]only|only in ci|github actions)\b/i.test(checkTail)) hit('ci-only', 'red check mentions CI');
    else if (!found.size && (/\bAssertionError\b/.test(checkTail) || /^\s*FAIL\s+\S/m.test(checkTail))) hit('test-gap', 'red test failure');
  }
  const keys = ROOT_CAUSE_KEYS.filter((k) => found.has(k));
  return { keys, source: 'inferred', why: keys.map((k) => found.get(k)) };
}

/** The one line resume prints when no root cause was given (no refusal, no prompt). */
function rootCauseHint(flag = '--root-cause') {
  return `No root cause recorded. Next time add ${flag} <key>[,<key>]: ${ROOT_CAUSE_KEYS.join(', ')}.`;
}

/**
 * Fix rounds counted per root cause over a window: a round with two keys counts once under each; a fix round without
 * the field counts as `unrecorded`. Only rounds with reason fix (or no reason) and a time inside [from, to) count; a
 * window bound that is null is open.
 * @param {{ id: string, resumed?: object[] }[]} tasks
 * @returns {{ total: number, per: { cause: string, rounds: number, tasks: number }[] }}
 */
function rootCauseSummary(tasks, { from = null, to = null } = {}) {
  const per = new Map();
  let total = 0;
  for (const t of Array.isArray(tasks) ? tasks : []) {
    for (const r of Array.isArray(t?.resumed) ? t.resumed : []) {
      if (!r || (r.reason != null && r.reason !== 'fix')) continue;
      const ms = Date.parse(r.time ?? '');
      if ((from != null || to != null) && !Number.isFinite(ms)) continue;
      if (from != null && ms < from) continue;
      if (to != null && ms >= to) continue;
      total += 1;
      const keys = (Array.isArray(r.rootCause) ? r.rootCause : [r.rootCause]).filter((k) => ROOT_CAUSE_KEYS.includes(k));
      for (const k of keys.length ? [...new Set(keys)] : ['unrecorded']) {
        const p = per.get(k) ?? { cause: k, rounds: 0, tasks: new Set() };
        p.rounds += 1;
        p.tasks.add(t.id);
        per.set(k, p);
      }
    }
  }
  const order = [...ROOT_CAUSE_KEYS, 'unrecorded'];
  return {
    total,
    per: order.filter((k) => per.has(k)).map((k) => ({ ...per.get(k), tasks: per.get(k).tasks.size })),
  };
}

/** The summary as lines (for ravenseat stats rounds). */
function rootCauseLines(summary, label = 'all time') {
  if (!summary?.total) return [`Fix rounds by root cause (${label}): none recorded.`];
  const out = [`Fix rounds by root cause (${label}, ${summary.total} round(s); a round with two causes counts under each):`];
  for (const x of summary.per) out.push(`  ${x.cause.padEnd(13)} ${String(x.rounds).padStart(3)} round(s) in ${x.tasks} task(s)`);
  return out;
}

module.exports = {
  ROOT_CAUSES,
  ROOT_CAUSE_KEYS,
  parseRootCause,
  inferRootCauses,
  rootCauseHint,
  rootCauseSummary,
  rootCauseLines,
  DEFAULTS,
  fixRoundSetup,
  lastTrackAgent,
  sessionOfTranscript,
  continuation,
  roundRunFiles,
  gateLines,
  continueBrief,
  continueMessage,
};
