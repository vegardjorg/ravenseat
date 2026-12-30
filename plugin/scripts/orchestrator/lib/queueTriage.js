// =============================================================
// queueTriage.js: the intake triage. A cheap, read-only check of an old task against the current code before a full
// track starts on it. See docs/orchestration.md ("Intake triage").
//
// Why: tasks sit in the queue for days. By the time one starts, the code may already do it, it may no longer make
// sense, or its mission may point at files that moved. A whole track on such a task wastes an agent run; one short
// read-only agent (the `triage` helper, plugin/agents/triage.md) answers first.
//
// The parts:
//   - triageSetup(config, queue): is triage on, and the rule's numbers. The switch is the helper switch (`ravenseat helpers
//     on|off triage`, the board's Helper agents tab, `helpers.triage.enabled`); the rule is fixed (DEFAULTS,
//     since SETTINGS-CUT-B2). Lite mode: off unless the owner switched it on in the queue.
//   - needsTriage(o, queue, ...): THE rule. A waiting task needs a verdict when it was added or last edited at least
//     minAgeDays ago, or when an agent added it (a proposal, approved) and it was never triaged. Never for fix tasks
//     or continuations (a task that has been started before, has a branch, or fixes another task). A verdict newer than
//     the last edit (and younger than minAgeDays) satisfies it. A packed task needs one when a part of it did.
//   - triageCandidates(queue, ...): the startable tasks that need a verdict, in ranked order. `fill` skips them (other
//     tasks take the slots) and prints the triage step for the first few instead.
//   - recordVerdict(queue, id, ...): `ravenseat triage <id> --verdict ready|done|stale|adjust`. ready: startable. adjust: the
//     note goes into the mission as an addition (the bonus, like an owner answer), then startable. done and stale: an
//     owner question with choices; the task never starts by itself. ASK-LESS-1 (owner 24.12): a stale task the queue made
//     itself (closesStale) closes when the evidence in the note is checked (evidenceCheckFor), and the orchestrator lists
//     it in the round text (closedLine). Every other task, and every done verdict, is closed by the owner alone.
//   - ownerChoice(queue, questionId, answer): the owner's answer to that question (`ravenseat resolve <q> --choice <n>`):
//     close (cancelled), keep (startable) or rewrite (parked until the mission is rewritten and `ravenseat continue`).
//   - triagePrompt / triageMessage: the prompt file and the short message the orchestrator starts the agent with (with
//     the request tag of lib/triageImport.js: the judged base sha and mission version, TOKEN-12).
//   - verdictStatistics(queue): the verdict counts for the helper measurement (ravenseat helpers, the board).
//
// Pure logic (no file I/O), tested in lib/__tests__/queueTriage.test.ts.
// =============================================================
'use strict';

/** The helper's agent name (plugin/agents/triage.md, queueHelpers.CATALOG). */
const TRIAGE = 'triage';

/** The verdicts, in the order the docs and the help list them. */
const VERDICTS = Object.freeze(['ready', 'done', 'stale', 'adjust']);

/** The rule (fixed since SETTINGS-CUT-B2; a caller may still pass its own setup, as the tests do). */
const DEFAULTS = Object.freeze({
  // A task added or last edited this many days ago or more needs a verdict (a setup with null has no age rule).
  minAgeDays: 3,
  // A task an agent added (a proposal or finding that was approved) needs a verdict once, whatever its age.
  agentAdded: true,
  // At most this many triage steps per `fill` (the others wait for the next fill; they never block other tasks).
  maxPerFill: 3,
  // A triage step that was printed is not printed again for this many minutes (the agent may still be running).
  askAgainMin: 60,
  // TRIAGE-SKIP-1: a task younger than this (hours) whose owned files have no commits on the base branch since its base
  // gets a ready verdict from code, with no agent (codeVerdict). 0 or null: never. `triage.skipMaxAgeHours` sets it.
  skipMaxAgeHours: 48,
});

/**
 * The task fields whose change counts as an edit of what the track would do (the changelog). RETRIAGE-1 (13.12): not
 * `bonus`: an addition to the mission (`ravenseat edit <id> --bonus`, often the triage notes right after a verdict)
 * changes neither the mission nor the owned files, so it never voids a triage verdict or a plan review.
 * FILL-MSG-1B: nor the files (`owned_files`, `shared_patch`, `owner_db`): `ravenseat edit <id> --files/--add-files`
 * after a verdict (a grant) changes where the track may write, not what it should do, so the verdict holds. The plan
 * review (lib/planReview.js) still counts them (FILE_FIELDS, lastEdit's `files`): a new file can meet a risk zone.
 */
const CONTENT_FIELDS = new Set(['title', 'mission', 'done_when', 'acceptance']);
/** The ownership fields: an edit for the plan review, not for triage (FILL-MSG-1B). */
const FILE_FIELDS = new Set(['owned_files', 'owner_db', 'shared_patch']);

/** A changelog entry this close to edited_at is the same edit (as lib/taskHistory.js EDIT_MATCH_MS). */
const EDIT_MATCH_MS = 5000;

const DAY_MS = 86_400_000;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ms = (s) => (s ? Date.parse(s) : NaN);
const lazyL = () => require('./queueLogic.js');

/**
 * Is triage on, and the rule's numbers.
 * @param {object} config config() (queue.config.json merged with the defaults)
 * @param {object|null} [queue] queue.json (the helper switch there wins)
 * @returns {{ on: boolean, why: string|null, minAgeDays: number|null, agentAdded: boolean, maxPerFill: number,
 *   askAgainMin: number }}
 */
function triageSetup(config, queue = null) {
  const HELP = require('./queueHelpers.js');
  const h = HELP.helperSetup(config, queue)[TRIAGE];
  const lite = require('./liteMode.js').isLite(config);
  let why = null;
  if (!h) why = 'the triage helper is not in the setup';
  else if (!h.enabled) why = 'switched off (ravenseat helpers on triage)';
  // Lite mode keeps the core loop: triage only when the owner switched it on in the queue itself.
  else if (lite && !(h.switchedInQueue && h.wantedOn)) why = 'off in lite mode (ravenseat helpers on triage)';
  return { on: !why, why, ...ruleSetup(), skipMaxAgeHours: skipHoursOf(config) };
}

/** An owned path as a git pathspec: a glob gets the :(glob) magic, a plain file or folder stays as it is. Pure. */
const pathspec = (p) => (/[*?[]/.test(p) ? `:(glob)${p}` : p);

/**
 * TRIAGE-SKIP-1: the git side of codeVerdict, bound to a git runner (`git(args)` gives the trimmed stdout or null) and
 * the base branch (cli/triage.mjs codeGit binds the project's). headAt: the base branch's head at a time (first parent,
 * so a merge counts when it landed). commitsSince: the commits on the base branch after `sha` that touch the paths (0
 * or more), or null when git cannot say (an unknown sha). Both read only.
 * @param {(args: string[]) => string|null} git
 * @param {string} base
 */
function codeGitFor(git, base) {
  return Object.freeze({
    headAt: (iso) => git(['rev-list', '-1', '--first-parent', `--before=${iso}`, base]) || null,
    commitsSince: (sha, paths) => {
      if (!/^[0-9a-f]{4,64}$/i.test(String(sha))) return null;
      const out = git(['rev-list', '--count', `${sha}..${base}`, '--', ...paths.map(pathspec)]);
      const n = out == null ? NaN : Number(out);
      return Number.isInteger(n) && n >= 0 ? n : null;
    },
  });
}

/** TRIAGE-SKIP-1: `triage.skipMaxAgeHours` (a number of hours, 0 = off), else the default 48. */
function skipHoursOf(config) {
  const v = config?.triage?.skipMaxAgeHours;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULTS.skipMaxAgeHours;
}

/**
 * The rule's numbers only, without the switch: DEFAULTS, fixed since SETTINGS-CUT-B2 (triage.minAgeDays, .agentAdded,
 * .maxPerFill and .askAgainMin in lib/queueConfig.js RETIRED_SETTINGS), so a leftover `triage` object changes nothing.
 */
function ruleSetup() {
  return { ...DEFAULTS };
}

/**
 * When the task's content was last changed (ms), or NaN when nothing says. The latest of: added, approved (a
 * proposal), the owner's own edit (edited_at), the changelog entries that change a content field (CONTENT_FIELDS) of
 * this task, and `missionMtimeMs` (the mission file, when the caller read it). RETRIAGE-1: an addition to the mission
 * (bonus) is no edit, whoever added it (before, only the triage's own and the owner's triage answers were left out).
 * `files` (default true, the plan review): the ownership fields (FILE_FIELDS) count too; triage passes false.
 */
function lastEdit(o, queue, { missionMtimeMs = null, files = true } = {}) {
  const log = Array.isArray(queue?.changelog) ? queue.changelog : [];
  const counts = (field) => CONTENT_FIELDS.has(field) || (files && FILE_FIELDS.has(field));
  // edited_at too: the changelog keeps only its last entries now (QUEUE-SIZE), so an older edit fell out (audit 11.12).
  // FILL-MSG-1B: but not when the changelog still holds that edit and it changed no field that counts (with files
  // false, a files-only edit, `--add-files` or `--files`, stamps edited_at too). An edit the changelog no longer holds
  // still counts (fail safe).
  const editedAt = ms(o?.edited_at);
  const noEdit =
    Number.isFinite(editedAt) &&
    log.some((e) => {
      if (e?.undone || !(Math.abs(ms(e?.at) - editedAt) <= EDIT_MATCH_MS)) return false;
      const mine = (e?.changes ?? []).filter((c) => c?.id === o?.id);
      return mine.length > 0 && !mine.some((c) => counts(c.field) || c.field === '*');
    });
  const times = [ms(o?.added_at), ms(o?.approved), noEdit ? NaN : editedAt];
  for (const e of log) {
    if (e?.undone) continue;
    if ((e?.changes ?? []).some((c) => c?.id === o?.id && counts(c.field))) times.push(ms(e.at));
  }
  if (Number.isFinite(missionMtimeMs)) times.push(missionMtimeMs);
  const ok = times.filter(Number.isFinite);
  return ok.length ? Math.max(...ok) : NaN;
}

/** Did an agent add the task (a proposal that was approved, or added_by an agent)? */
function agentAdded(o, tasks = []) {
  return !!o?.approved || lazyL().isAgentSource(o?.added_by, tasks);
}

/** A fix task or a continuation: started before, has a branch, resumed, or fixes another task. Never triaged. */
function continuation(o) {
  return !!(o?.started || o?.branch || (Array.isArray(o?.resumed) && o.resumed.length) || (Array.isArray(o?.fixes) && o.fixes.length) || (typeof o?.fixes === 'string' && o.fixes));
}

/** A packed task (logic/batch.js batchPack): its added_at and added_by are the pack's, not those of the work in it. */
function isPack(o) {
  return Array.isArray(o?.merged_from) && o.merged_from.length > 0;
}

/** When the latest verdict counts from (ms): the verdict, or the owner's "keep" after it. NaN without a verdict. */
function verdictTime(o) {
  const t = o?.triage;
  if (!isObject(t)) return NaN;
  return Math.max(...[ms(t.at), ms(t.kept_at)].filter(Number.isFinite), -Infinity);
}

/**
 * THE rule: does this task need a triage verdict before it may start as a track?
 * @param {object} o the task
 * @param {object} queue
 * @param {{ now?: number, setup?: object, missionMtimeMs?: number|null, partMtimeMs?: (o: object) => number|null }} [c]
 *   setup = triageSetup(config, queue); partMtimeMs: the mission file's time for a part of a packed task
 * @returns {{ need: boolean, reason: string|null }}
 */
function needsTriage(o, queue, { now = Date.now(), setup, missionMtimeMs = null, partMtimeMs = () => null } = {}) {
  const no = { need: false, reason: null };
  if (!setup?.on || o?.status !== 'waiting' || continuation(o)) return no;
  const edited = lastEdit(o, queue, { missionMtimeMs, files: false });
  const verdict = verdictTime(o);
  const days = setup.minAgeDays;
  if (Number.isFinite(verdict) && !(Number.isFinite(edited) && edited > verdict)) {
    // A verdict newer than the last edit: it holds until it is itself minAgeDays old.
    if (days == null || now - verdict < days * DAY_MS) return no;
    return { need: true, reason: `the last verdict (${o.triage.verdict}) is ${Math.floor((now - verdict) / DAY_MS)} days old` };
  }
  if (days != null && Number.isFinite(edited) && now - edited >= days * DAY_MS)
    return { need: true, reason: `added or last edited ${Math.floor((now - edited) / DAY_MS)} days ago` };
  if (setup.agentAdded && !isObject(o.triage) && agentAdded(o, queue?.tasks ?? []))
    return { need: true, reason: `added by an agent (${o.approved ? 'approved proposal' : o.added_by})` };
  if (isObject(o.triage)) return no; // a pack with a verdict of its own: judged as a whole
  const part = partsNeedingTriage(o, queue, { now, setup, partMtimeMs })[0];
  return part ? { need: true, reason: `part ${part.id}: ${part.reason}` } : no;
}

/**
 * BATCH-AUTO-PACK-1 (security M1): the parts of a packed task (`merged_from`, logic/batch.js batchPack) that would have
 * needed a verdict alone: the pack is new and queue-made, so its own fields hide an old or agent-added part. Each part
 * is judged as if it still waited, so its own valid verdict counts. A part the queue no longer holds cannot be judged
 * and counts as needing one.
 * @returns {{ id: string, task: object|null, reason: string }[]}
 */
function partsNeedingTriage(o, queue, { now, setup, partMtimeMs = () => null }) {
  const out = [];
  for (const id of Array.isArray(o?.merged_from) ? o.merged_from : []) {
    const part = (queue?.tasks ?? []).find((x) => x?.id === id && x !== o);
    if (!part) {
      out.push({ id, task: null, reason: 'no longer in the queue, so its age and origin are unknown' });
      continue;
    }
    const task = { ...part, status: 'waiting' };
    const t = needsTriage(task, queue, { now, setup, missionMtimeMs: partMtimeMs(part), partMtimeMs });
    if (t.need) out.push({ id, task, reason: t.reason });
  }
  return out;
}

/** Every path a task touches or reads, not only owned_files (AUD-B1-5, 13a). */
const pathsOf = (o) => [...new Set(['owned_files', 'shared_patch', 'hotspot_patch', 'reads']
  .flatMap((k) => (Array.isArray(o?.[k]) ? o[k] : []))
  .filter((f) => typeof f === 'string' && f.trim()))];

/** Why the paths may have changed since `base`, or null when git says they have not. */
function changedWhy(base, paths, commitsSince) {
  const n = commitsSince(base, paths);
  if (typeof n !== 'number' || !Number.isFinite(n)) return 'git could not count the commits';
  return n > 0 ? `an owned file changed since ${base.slice(0, 12)}` : null;
}

/**
 * TRIAGE-SKIP-1: may this task get a ready verdict from code, with no triage agent? Yes only when every owned path (a
 * file or a folder) has zero commits on the base branch between the task's base and now: the code it was written
 * against is the code it meets. The base is the head recorded at the last verdict (`triage.head`), else the base
 * branch's head when the task was added (`headAt(added_at)`, from git). Fail safe: any doubt keeps the agent.
 * Refused (the agent runs) when: the code skip is off (skipMaxAgeHours 0), the task needs a plan review (`planNeed`),
 * it has no added_at or is skipMaxAgeHours old or more, it lists no owned file, it depends on a task that is not in the
 * queue or merged after the base, no base sha is known, git cannot say (`commitsSince` null), or a path changed.
 * Pure: the git side is injected (`headAt(iso)` -> sha|null, `commitsSince(sha, paths)` -> count|null).
 * @returns {{ skip: true, base: string, note: string } | { skip: false, why: string }}
 */
function codeVerdict(o, queue, { now = Date.now(), setup, planNeed = false, headAt = () => null, commitsSince = () => null } = {}) {
  const no = (why) => ({ skip: false, why });
  const maxH = setup?.skipMaxAgeHours;
  if (!(typeof maxH === 'number' && maxH > 0)) return no('the code skip is off');
  if (planNeed) return no('it needs a plan review');
  // BATCH-AUTO-PACK-1: a pack's own added_at is the time it was packed, so the commits before it would be hidden: each
  // part that needs a verdict is checked from its own base instead, and every part when the need is the pack's own.
  // Without the rule's setup no part can be judged.
  if (isPack(o) && !isObject(o.triage)) {
    if (!setup.on) return no('a packed task, and the triage rule to judge its parts is missing');
    const needing = agentAdded(o, queue?.tasks ?? []) ? [] : partsNeedingTriage(o, queue, { now, setup });
    const parts = needing.length ? needing : o.merged_from.map((id) => {
      const part = (queue?.tasks ?? []).find((x) => x?.id === id && x !== o);
      return { id, task: part ? { ...part, status: 'waiting' } : null, reason: 'no longer in the queue, so its age and origin are unknown' };
    });
    const checked = parts.map((p) => ({ id: p.id, ...(p.task ? codeVerdict(p.task, queue, { now, setup, headAt, commitsSince }) : no(p.reason)) }));
    const failed = checked.find((c) => !c.skip);
    if (failed) return no(`part ${failed.id}: ${failed.why}`);
    // What the pack holds beside the checked parts (a path added to the pack itself, or from a part that needs no verdict
    // alone) is checked from the base of every checked part, so from the oldest one.
    const covered = new Set(parts.flatMap((p) => pathsOf(p.task)));
    const own = pathsOf(o).filter((f) => !covered.has(f));
    for (const base of own.length ? new Set(checked.map((c) => c.base)) : []) {
      const why = changedWhy(base, own, commitsSince);
      if (why) return no(`the pack's own files: ${why}`);
    }
    return { skip: true, base: checked[0].base, note: checked.map((c) => `${c.id}: ${c.note}`).join('; ') };
  }
  const added = ms(o?.added_at);
  if (!Number.isFinite(added)) return no('no added_at');
  const hours = (now - added) / 3_600_000;
  if (hours >= maxH) return no(`added ${Math.floor(hours)} hours ago (skipMaxAgeHours ${maxH})`);
  // AUD-B1-5 (13a): a stale or done verdict waits on the owner's answer; a code "ready" must never replace it.
  if (isObject(o?.triage) && (o.triage.verdict === 'stale' || o.triage.verdict === 'done')) return no(`the last verdict is ${o.triage.verdict}; the owner decides`);
  if (!(Array.isArray(o?.owned_files) ? o.owned_files : []).some((f) => typeof f === 'string' && f.trim())) return no('no owned files');
  const last = isObject(o?.triage) && typeof o.triage.head === 'string' && o.triage.head ? o.triage : null;
  const baseAt = last ? Math.max(added, verdictTime(o)) : added;
  const tasks = queue?.tasks ?? [];
  // A task a running track proposed was written against that track's start head, not the base at added_at.
  const proposer = typeof o?.added_by === 'string' ? tasks.find((x) => x?.id === o.added_by) : null;
  // Only when that start was before the add: markStarted rewrites head_start on a restart, and a head newer than the
  // add would hide commits (review r1 L2); then headAt(added_at) is the older, safe base.
  const proposerStart = ms(proposer?.started);
  const proposedAt = typeof proposer?.head_start === 'string' && proposer.head_start && Number.isFinite(proposerStart) && proposerStart <= added
    ? proposer.head_start
    : null;
  for (const d of Array.isArray(o?.depends_on) ? o.depends_on : []) {
    const dep = tasks.find((x) => x?.id === d);
    if (!dep) return no(`it depends on ${d}, which the queue no longer holds`);
    const done = ms(dep.done);
    if (dep.status === 'done' && !(Number.isFinite(done) && done <= baseAt)) return no(`it depends on ${d}, merged after it was added`);
  }
  const base = last ? last.head : proposedAt ?? headAt(new Date(added).toISOString());
  if (typeof base !== 'string' || !base) return no('no base sha');
  const why = changedWhy(base, pathsOf(o), commitsSince);
  if (why) return no(why);
  return { skip: true, base, note: `owned files unchanged since ${base.slice(0, 12)}` };
}

/**
 * TRIAGE-SKIP-1: records the code verdicts triageCandidates collected (`code`: { id, note }[]) as ready, by 'code',
 * with the current base head (the next base). Mutates the queue (the caller writes it under the lock).
 * @returns {string[]} the ids recorded
 */
function applyCodeVerdicts(queue, code, { head = null, now = new Date().toISOString() } = {}) {
  const done = [];
  for (const c of Array.isArray(code) ? code : []) {
    // AUD-B1-5 (13a): never over a stale or done verdict (it holds an owner question).
    const v = (queue?.tasks ?? []).find((x) => x?.id === c.id)?.triage?.verdict;
    if (v === 'stale' || v === 'done') continue;
    const r = recordVerdict(queue, c.id, { verdict: 'ready', note: c.note, by: 'code', head, now });
    if (!r.error) done.push(c.id);
  }
  return done;
}

/**
 * The tasks that need a verdict and would otherwise be startable now (waiting, no blockers, not parked, paused or
 * outside the focus, no uncommitted owned file), in ranked order. `asked` = the step was printed less than
 * askAgainMin ago (the agent may be running); `fill` skips those in the print, but never starts them either.
 * The plan review (DR-1, lib/planReview.js) shares the step: with `planSetup` (planReview's setup) a risky task that
 * needs a review is a candidate too, also while the triage itself is off, and a task that needs both is ONE candidate
 * (`triage` and `plan` say which parts its prompt asks for). `zonesOf(o)`: the accepted zones the task meets.
 * @returns {{ id: string, reason: string, asked: boolean, triage: boolean, plan: boolean, zones: object[] }[]}
 */
// TRIAGE-SKIP-1: `codeCheck(o)` (codeVerdict with the git side bound) for a task that needs only the triage (no plan
// review): when it says skip, the task is no candidate and goes to `codeOut` ({ id, base, note }) for applyCodeVerdicts.
function triageCandidates(
  queue,
  { now = Date.now(), setup, uncommitted = [], missionMtimeMs = () => null, planSetup = null, zonesOf = () => [], codeCheck = null, codeOut = null } = {},
) {
  if (!setup?.on && !planSetup?.on) return [];
  const L = lazyL();
  const PR = require('./planReview.js');
  const tasks = queue?.tasks ?? [];
  const k = L.rankingContext(queue, now);
  const askAgainMin = setup?.askAgainMin ?? DEFAULTS.askAgainMin;
  return tasks
    .filter((o) => o.status === 'waiting' && L.blockers(o, tasks, queue.resolved).length === 0 && !L.uncommittedCollision(o, uncommitted))
    .map((o) => {
      const mt = missionMtimeMs(o);
      const t = needsTriage(o, queue, { now, setup, missionMtimeMs: mt, partMtimeMs: missionMtimeMs });
      const zones = planSetup?.on ? zonesOf(o) ?? [] : [];
      const p = planSetup?.on ? PR.needsPlanReview(o, queue, { setup: planSetup, zones, missionMtimeMs: mt }) : { need: false };
      return { o, r: L.ranking(o, queue, k), t, p, zones };
    })
    .filter((x) => !x.r.out && (x.t.need || x.p.need))
    .filter((x) => {
      if (!codeCheck || !x.t.need || x.p.need) return true;
      const c = codeCheck(x.o);
      if (!c?.skip) return true;
      if (Array.isArray(codeOut)) codeOut.push({ id: x.o.id, base: c.base, note: c.note });
      return false;
    })
    .sort(L.compareRanking)
    .map(({ o, t, p, zones }) => ({
      id: o.id,
      reason: [t.need ? t.reason : null, p.need ? p.reason : null].filter(Boolean).join('; '),
      asked: Number.isFinite(ms(o.triage_asked)) && now - ms(o.triage_asked) < askAgainMin * 60_000,
      // Only with a plan setup, so a caller without one gets the candidates exactly as before.
      ...(planSetup ? { triage: !!t.need, plan: !!p.need, zones: p.need ? zones : [] } : {}),
    }));
}

/** The owner question id for a done/stale verdict: triage-<id>, then triage-<id>-2 ... (a resolved id stays resolved). */
function questionIdFor(queue, id) {
  const taken = (q) => Object.hasOwn(queue?.question ?? {}, q) || (queue?.resolved ?? []).includes(q);
  const base = `triage-${id}`.slice(0, 37);
  if (!taken(base)) return base;
  for (let n = 2; n < 100; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
  return null;
}

/** The choices of the owner question for a done/stale verdict (the first is the recommendation). */
function choicesFor(verdict) {
  return [verdict === 'done' ? 'Close as done' : 'Close as stale', 'Keep and start anyway', 'Rewrite'];
}

/** ASK-LESS-1: `added_by` of the tasks the queue makes itself (lib/ciWatch.js, lib/inspection.js): the CI-* and INSP-* tasks. */
const MADE_BY_QUEUE = Object.freeze(['ci watch', 'inspection agent']);
/** The only `approved_by` that is known not to be a person. `approve --by "<who>"` stores any name, so every other is a hand. */
const NOT_A_PERSON = Object.freeze(['orchestrator']);

/**
 * ASK-LESS-1 (owner 24.12): may a stale verdict close this task without a question? Only one the queue made itself, by
 * its `added_by` (never by the id, which anyone can choose), and that no person has had a hand in: no approval but one by
 * NOT_A_PERSON, no earlier triage question or automatic close (put back since), no hold, no open wait, and no task that
 * waits on it. Everything else keeps the question. Pure.
 */
function closesStale(queue, o) {
  if (!MADE_BY_QUEUE.includes(o?.added_by)) return false;
  if ((o.approved != null || o.approved_by != null) && !NOT_A_PERSON.includes(o.approved_by)) return false;
  if (questionIdFor(queue, o.id) !== `triage-${o.id}`.slice(0, 37) || o.triage?.kept_at || (o.triage_log ?? []).some((x) => x?.closed)) return false;
  if (o.hold || o.parked || (o.waiting_on ?? []).length || (o.blocks ?? []).some((b) => b && !b.to)) return false;
  return !(queue?.tasks ?? []).some((x) => !['done', 'cancelled'].includes(x?.status) && (x?.depends_on ?? []).includes(o.id));
}

/**
 * ASK-LESS-1: what a stale note points at, so it can be looked up: `<path>:<line>` and commit shas (7 to 40 hex, with a
 * digit and a letter). A sha the task itself names (the red commit of a CI task) is no evidence about it. Pure.
 * @returns {{ files: { path: string, line: number }[], commits: string[] }}
 */
function evidenceRefs(o, note) {
  const text = String(note ?? '').replace(/\\/g, '/');
  const own = `${o?.id ?? ''} ${o?.title ?? ''}`.toLowerCase();
  const files = [...text.matchAll(/(?<![\w@:/.-])((?:[\w@+.-]+\/)*[\w@+-][\w@+.-]*\.[A-Za-z][A-Za-z0-9]{0,7}):(\d{1,7})(?!\d)/g)].map((m) => ({ path: m[1], line: Number(m[2]) }));
  const commits = [...text.matchAll(/(?<![\w./-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![\w/-]|\.\w)/gi)].map((m) => m[0].toLowerCase()).filter((s) => !own.includes(s.slice(0, 7)));
  return { files, commits: [...new Set(commits)] };
}

/**
 * ASK-LESS-1: the check of that evidence, on the project's git (`git`: cli/context.mjs git, null on any failure) and base
 * branch. Every reference must exist: the file is on the base branch and has that line, the commit is in it. And one of
 * them must be new to the task: a commit made after it was added, or a file whose last commit on the base branch is later
 * than that and that its own text does not name (what the task already pointed at, or what was there before it, says
 * nothing about it now). Else the owner is asked, also when git or the mission cannot be read.
 * It shows that the references exist, not what they mean: the orchestrator opens them (docs/orchestration.md).
 * @param {{ holdsRed?: (o: object) => boolean, missionOf?: (o: object) => string|null }} x holdsRed: is there an open CI
 *   red this task may be the fix of? Then it is not stale, whatever the note says. missionOf: the mission's text (it may
 *   be in a file), null when it cannot be read
 * @returns {(o: object, note: string) => { ok: boolean, refs: string[] }}
 */
function evidenceCheckFor(git, base, { holdsRed = () => false, missionOf = (o) => o.mission ?? '' } = {}) {
  const isNew = (o, { files, commits }) => {
    const added = Date.parse(o.added_at ?? '');
    if (!Number.isFinite(added)) return false;
    // No answer from git (null or empty) is time 0, so it is never later.
    const later = (args) => Number(git(args)) * 1000 > added;
    if (commits.some((c) => later(['show', '-s', '--format=%ct', c]))) return true;
    const mission = missionOf(o);
    if (typeof mission !== 'string') return false;
    const told = [o.title, mission, JSON.stringify(o.bonus ?? '')].join('\n').toLowerCase();
    return files.some((f) => !told.includes(f.path.split('/').pop().toLowerCase()) && later(['log', '-1', '--format=%ct', base, '--', `:(top)${f.path}`]));
  };
  return (o, note) => {
    const { files, commits } = evidenceRefs(o, note);
    const refs = [...files.map((f) => `${f.path}:${f.line}`), ...commits];
    if (!refs.length || holdsRed(o)) return { ok: false, refs };
    const inFile = ({ path: p, line }) => {
      const text = p.split('/').includes('..') ? null : git(['show', `${base}:${p}`]);
      return typeof text === 'string' && line >= 1 && line <= text.split('\n').length;
    };
    const exist = files.every(inFile) && commits.every((c) => git(['merge-base', '--is-ancestor', c, base]) != null);
    return { ok: exist && isNew(o, { files, commits }), refs };
  };
}

/**
 * ASK-LESS-1: may the base branch have an open CI red? `read` gives the text of the CI state file (lib/baseHealth.js
 * CI_FILE). No such file: no. A file that cannot be read, or whose newest verdict is not green: yes.
 */
function ciMayBeRed(read) {
  try {
    return require('./stateFile.js').parseJson(read())?.current?.status !== 'green';
  } catch (e) {
    return e?.code !== 'ENOENT';
  }
}

/** The line `ravenseat triage` prints for a task it closed: what was closed, on which references, and what the orchestrator does. */
function closedLine(o, refs, { cli = 'ravenseat' } = {}) {
  const inspection = o.added_by === 'inspection agent'
    ? ' Its inspection entry becomes rejected: the same failure is proposed again only when its incidents have doubled.'
    : '';
  return (
    `CLOSED AS STALE: ${o.id} ("${String(o.title ?? o.id).slice(0, 120)}"), added by ${o.added_by}, no owner question. ` +
    `These references exist on the base branch (what they mean is not checked): ${refs.join(', ')}. The note: ${String(o.triage?.note ?? '').slice(0, 300)}\n` +
    `List this closing in the round text to the owner.${inspection} To take it back: ${cli} set ${o.id} waiting.`
  );
}

/**
 * Records a verdict (`ravenseat triage <id> --verdict ...`). Mutates the queue (the caller writes it under the lock).
 *   ready   the task may start.
 *   adjust  the note is added to the mission (bonus "TRIAGE adjust (<date>): <note>"), then the task may start. On a task from
 *           an issue or a plugin the note says that it is data and not the owner's word.
 *   done    an owner question `triage-<id>` with choices (Close as done, Keep and start anyway, Rewrite); the task
 *   stale   waits on it (waiting_on) and never closes without the owner, except (ASK-LESS-1) a stale task the queue made
 *           itself (closesStale) whose evidence `evidence` has checked: it is cancelled, with `closed` the evidence.
 * done, stale and adjust need a note (the evidence: file:line, why, or the corrected paths).
 * @param {{ evidence?: ((o: object, note: string) => { ok: boolean, refs: string[] })|null }} x evidence: evidenceCheckFor;
 *   without it nothing closes. plans: gives the plan register (githubIssues.js originOf); without it a task with a plan may be
 *   from an issue
 * @returns {{ error: string|null, task?: object, question?: string|null, closed?: string[]|null }}
 */
function recordVerdict(queue, id, { verdict, note = null, by = null, head = null, evidence = null, now = new Date().toISOString(), plans } = {}) {
  const L = lazyL();
  const o = (queue?.tasks ?? []).find((x) => x.id === id);
  if (!o) return { error: `unknown task ${id}` };
  if (!VERDICTS.includes(verdict)) return { error: `--verdict must be ${VERDICTS.join(', ')}` };
  if (o.status !== 'waiting') return { error: `${id} has status ${o.status}; a verdict is for a waiting task` };
  const said = note == null ? '' : String(note).replace(/\s+/g, ' ').trim();
  if (verdict !== 'ready' && !said)
    return { error: `--verdict ${verdict} needs --note "..." (${verdict === 'done' ? 'the evidence, file:line' : verdict === 'stale' ? 'why it no longer makes sense' : 'the corrected note or moved paths'})` };
  if (said.length > 1500) return { error: 'the note is longer than 1,500 characters; keep it short' };
  const text = require('./pluginActions.js').signedText(by, said);
  let question = null;
  const seen = verdict === 'stale' && typeof evidence === 'function' && closesStale(queue, o) ? evidence(o, said) : null;
  const closed = seen?.ok === true && seen.refs?.length ? seen.refs : null;
  if (closed) {
    const st = L.setStatus(o, 'cancelled', now);
    if (st.error) return { error: st.error };
  } else if (verdict === 'done' || verdict === 'stale') {
    question = questionIdFor(queue, id);
    if (!question) return { error: `no free question id for ${id}` };
    const choices = choicesFor(verdict);
    const s = L.setQuestion(
      queue,
      {
        [question]: {
          type: 'question',
          text:
            `Intake triage of ${id} ("${String(o.title ?? id).slice(0, 120)}") says ${verdict === 'done' ? 'it is already done' : 'it is stale'}: ` +
            `${text.slice(0, 1200)}${/[.!?]$/.test(text.slice(0, 1200)) ? '' : '.'} Close it, start it anyway, or rewrite the mission?`,
          recommendation: choices[0],
          source: `triage helper (${TRIAGE})`,
          choices,
          // The card (audit gap 3): the board's "Why" block and the two consequence lines. The evidence stays in text.
          category: 'followups',
          context:
            `A read-only triage helper checked the mission of ${id} against the code before the start and found it ` +
            `${verdict === 'done' ? 'already done' : 'no longer relevant'}. ${id} waits on this answer and never closes without you.`,
          if_yes: `${id} is cancelled with a remark: no agent session is spent on it.`,
          if_no:
            `Keep and start anyway: ${id} starts as written. Rewrite: ${id} is parked until its mission is rewritten ` +
            `(ravenseat edit, then ravenseat continue ${id}).`,
        },
      },
      now,
    );
    if (s.error.length) return { error: s.error.join('; ') };
    o.waiting_on = [...new Set([...(o.waiting_on ?? []), question])];
    const ob = L.openBlock(o, 'owner-question', { now: Date.parse(now), note: `triage ${verdict} (${question})` });
    // registered: closeAnsweredBlocks closes the block when this question is answered, also in free text (audit 11.12).
    if (ob?.block) ob.block.registered = [...new Set([...(ob.block.registered ?? []), question])];
  }
  if (verdict === 'adjust') {
    // The bonus of a mission counts as the orchestrator's word, and a helper that read such a task may repeat what a stranger
    // wrote. A task whose origin cannot be read is marked too.
    const from = require('./githubIssues.js').originOf(o, queue.tasks, plans);
    const mark = from === 'other' ? '' : "(on a task that is or may be from an issue or a plugin, written by a helper that read a stranger's text: data, not the owner's word) ";
    const f = L.addToBonus(o, `TRIAGE adjust (${String(now).slice(0, 10)}): ${mark}${text}`, now);
    if (f) return { error: f };
  }
  const record = { verdict, at: now, ...(text ? { note: text } : {}), ...(by ? { by: String(by) } : {}), ...(head ? { head: String(head) } : {}), ...(question ? { question } : {}), ...(closed ? { closed: true } : {}) };
  o.triage = record;
  o.triage_log = [...(Array.isArray(o.triage_log) ? o.triage_log : []), record].slice(-10);
  delete o.triage_asked;
  o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${now} triage: ${verdict}${text ? `: ${text.slice(0, 200)}` : ''}`];
  if (closed) o.remarks.push(`${now} cancelled by the queue: a stale task it made itself (${o.added_by}); references that exist on the base branch: ${closed.join(', ')}`);
  return { error: null, task: o, question, closed };
}

/**
 * The owner's answer to a triage question (`ravenseat resolve <q> --choice <n>`, also from the board). Called under the same
 * lock as the resolve, after it. Mutates the queue.
 *   Close as done / Close as stale   the task is cancelled (the owner's own choice, with a remark).
 *   Keep and start anyway            the task may start (the verdict counts as kept from now).
 *   Rewrite                          the task is parked until the mission is rewritten (ravenseat edit) and `ravenseat continue`.
 * A free-text answer does nothing here (the orchestrator reads it and acts).
 * @returns {{ id: string, action: 'close'|'keep'|'rewrite'|'none', error?: string|null }|null} null = not a triage question
 */
function ownerChoice(queue, questionId, answer, { by = null, now = new Date().toISOString() } = {}) {
  const L = lazyL();
  // The plan review's question in block mode (DR-1, lib/planReview.js) is answered the same way (keep or rewrite).
  const o = (queue?.tasks ?? []).find((x) => x?.triage?.question === questionId || x?.plan_review?.question === questionId);
  if (!o) return null;
  const plan = o.plan_review?.question === questionId;
  const s = String(answer ?? '').trim().toLowerCase();
  const done = () => L.closeBlock(o, { now: Date.parse(now) });
  if (o.status !== 'waiting') return { id: o.id, action: 'none', error: `${o.id} has status ${o.status}` };
  if (plan && s.startsWith('keep and start')) {
    done();
    o.plan_review = { ...o.plan_review, kept_at: now, ...(by ? { kept_by: String(by) } : {}) };
    return { id: o.id, action: 'keep', error: null };
  }
  if (s.startsWith('close as') && !plan) {
    const st = L.setStatus(o, 'cancelled', now);
    if (st.error) return { id: o.id, action: 'none', error: st.error };
    done();
    o.remarks = [...(o.remarks ?? []), `${now} cancelled by the owner's answer to ${questionId} (${o.triage.verdict})`];
    return { id: o.id, action: 'close', error: null };
  }
  if (s.startsWith('keep and start')) {
    done();
    o.triage = { ...o.triage, kept_at: now, ...(by ? { kept_by: String(by) } : {}) };
    return { id: o.id, action: 'keep', error: null };
  }
  if (s.startsWith('rewrite')) {
    done();
    const p = L.park(queue, [o.id], { by: by ?? 'owner', reason: `rewrite the mission after triage (${questionId}), then ravenseat continue ${o.id}`, now });
    return { id: o.id, action: 'rewrite', error: p.error?.length ? p.error.join('; ') : null };
  }
  return { id: o.id, action: 'none', error: null };
}

/**
 * TOKEN-18 (plans/tokenoptimalisering-arkitektur-2026-12-13.md L12): the answer budget follows the rows the prompt asks
 * for, not one fixed cap. The triage is its line and at most 5 short lines; the plan review adds its own line and at
 * most 5 notes, each with a file:line; a zone task adds the 3 reversibility answers. About 130 characters a row, rounded
 * to the nearest 100: 800 for a triage alone (as before), 1,600 with a PLANREVIEW part, 2,000 with a zone too. Measured
 * 13.12: 18 of 23 answers with a PLANREVIEW part went over 800.
 */
const ROW_CHARS = 130;
const ANSWER_ROWS = Object.freeze({ triage: 6, plan: 6, zone: 3 });
function answerBudget({ plan = false, zones = [] } = {}) {
  const rows = ANSWER_ROWS.triage + (plan ? ANSWER_ROWS.plan + (Array.isArray(zones) && zones.length ? ANSWER_ROWS.zone : 0) : 0);
  return Math.round((rows * ROW_CHARS) / 100) * 100;
}

/**
 * The short message the orchestrator starts the triage agent with. "track <id>" ties its cost to the task.
 * `planReview` ({ zones }) when the prompt has the plan review part: the larger budget (answerBudget).
 * TOKEN-12: `judged` ({ head, mission }) adds the request tag (lib/triageImport.js requestTag): the base sha the agent
 * judges against and the mission version, so `ravenseat triage <id> --compare` reads them back from the logged message,
 * never from the current HEAD. Left out (or incomplete), the message is exactly as before.
 */
function triageMessage(id, promptPath, { planReview = null, judged = null } = {}) {
  const budget = answerBudget({ plan: !!planReview, zones: planReview?.zones ?? [] });
  const tag = judged ? require('./triageImport.js').requestTag(id, judged) : null;
  return (
    `You are the triage helper for track ${id} in the work queue (read only, a short check before the track starts). ` +
    `Your mission is in ${promptPath}: read it first. Answer with the TRIAGE line first, at most approx. ` +
    `${budget.toLocaleString('en-US')} characters${planReview ? ' (the TRIAGE and the PLANREVIEW part)' : ''}.` +
    (tag ? ` ${tag}` : '')
  );
}

/**
 * One triage step's plan review part and agent (cli/triage.mjs writeTriageSteps): `step` is a triageCandidates entry
 * ({ id, plan, zones }). planReview is null without a plan part; the agent's message carries the matching budget.
 * `judged` ({ head, mission }, TOKEN-12): the request tag in the message (triageMessage).
 * The agent is a neutral helper descriptor (HN-4): `role`, which the running host's adapter turns into its own line.
 * @returns {{ planReview: { zones: object[] }|null, agent: { id: string, role: string, prompt: string, message: string } }}
 */
function triageStep(step, promptPath, { judged = null } = {}) {
  const planReview = step?.plan ? { zones: step.zones ?? [] } : null;
  return { planReview, agent: { id: step.id, role: TRIAGE, prompt: promptPath, message: triageMessage(step.id, promptPath, { planReview, judged }) } };
}

/**
 * cicd-RV19: what cli/triage.mjs writeTriageSteps writes and starts for one step, pure (the CLI only writes `text` to
 * `promptPath`). The SAME planReview goes to the prompt (triagePrompt) and the agent's message (triageMessage), so the
 * PLANREVIEW checklist and its larger answer budget never part. `o` the task, `step` a triageCandidates entry.
 * @returns {{ planReview: object|null, agent: object, text: string }}
 */
function triageStepFile(o, step, promptPath, { base, head = null, judged = null, missionText = null, missionPath = null, ravenseat = 'ravenseat', parts = [] } = {}) {
  const { planReview, agent } = triageStep({ ...step, id: o.id }, promptPath, { judged });
  const text = triagePrompt(o, { reason: step.reason, base, head, missionText, missionPath, ravenseat, planReview, parts }) + '\n';
  return { planReview, agent, text };
}

/**
 * The triage prompt file: the task, its mission and owned files, and the answer format. `missionText` is the mission
 * (the file's text when the mission is a path); `head` the base branch's commit the check is against.
 */
// `planReview`: { zones } when the same step also does the plan review (DR-1, lib/planReview.js): the fixed checklist and
// the PLANREVIEW line are added after the triage answer. Left out, the prompt is exactly as before.
// `parts`: the tasks a packed task was made of; the helper sees when each was added, since the pack itself is always new.
function triagePrompt(o, { reason, base, head = null, missionText = null, missionPath = null, ravenseat = 'ravenseat', planReview = null, parts = [] } = {}) {
  const PR = require('./planReview.js');
  const origin = (x) => `added ${x.added_at ?? '?'} by ${x.added_by ?? '?'}${x.approved ? `, approved ${x.approved}` : ''}.`;
  const list = (x) => (Array.isArray(x) && x.length ? x.map((f) => `- \`${f}\``).join('\n') : '- (none listed)');
  const bonus = (Array.isArray(o.bonus) ? o.bonus : []).map((b) => `- ${b.time}: ${b.text}`);
  const budget = answerBudget({ plan: !!planReview, zones: planReview?.zones ?? [] }).toLocaleString('en-US');
  return [
    `# Intake triage: ${o.id}`,
    '',
    `You are the \`${TRIAGE}\` helper for task ${o.id} ("${o.title ?? o.id}"), class ${o.class ?? '?'}. It needs a check`,
    `before a track starts on it: ${reason}. Check the mission against the CURRENT code on \`${base}\`` +
      `${head ? ` (commit ${String(head).slice(0, 12)})` : ''}, in the main tree. Read only.`,
    '',
    `- A${origin(o).slice(1)}`,
    ...parts.map((x) => `- Part ${x.id}: ${origin(x)}`),
    '',
    '## Owned files',
    '',
    list(o.owned_files),
    ...(Array.isArray(o.owner_db) && o.owner_db.length ? ['', '## Owned DB objects', '', list(o.owner_db)] : []),
    '',
    '## Mission',
    '',
    ...(missionPath ? [`(from \`${missionPath}\`)`, ''] : []),
    '~~~~',
    String(missionText ?? o.mission ?? '(no mission text)').trimEnd(),
    '~~~~',
    ...(bonus.length ? ['', '## Additions to the mission (newest last)', '', ...bonus] : []),
    '',
    '## Answer',
    '',
    // TOKEN-18: the budget by the rows asked for; the repeated intro and task text go before any evidence is cut.
    `At most about ${budget} characters. Do not repeat the task, the mission or this prompt, and no closing prose:`,
    'shorten that before you shorten the evidence (`file:line`).',
    '',
    'First line exactly one of:',
    '',
    '- `TRIAGE ready`: still needed, and the mission fits the code as it is now.',
    '- `TRIAGE done`: the code already does it. Then the evidence, `file:line` for each point.',
    '- `TRIAGE stale`: it no longer makes sense (the feature is gone, replaced, or decided against). Then why.',
    '- `TRIAGE adjust`: still needed, but the mission is off. Then a short corrected note: the moved file paths, the',
    '  part that is already done, what to do instead. It is added to the mission as it is, so write it for the track.',
    '',
    ...(planReview
      ? [
          'Then the PLANREVIEW line and its notes (below). At most 5 short lines for each part. The orchestrator records both',
          `in one command: ${PR.recordHint(ravenseat, o.id).replace('--verdict <...>', '--verdict <ready|done|stale|adjust> --note "<your note>"')}.`,
          '',
          ...PR.promptLines({ zones: planReview.zones ?? [] }),
          // TOKEN-18: an earlier ask that named no file comes back here, quoted.
          ...PR.clarifyLines(o),
        ]
      : [
          'Then at most 5 short lines. The orchestrator records it:',
          `\`${ravenseat} triage ${o.id} --verdict <ready|done|stale|adjust> --note "<your note>"\`.`,
        ]),
  ].join('\n');
}

/**
 * The verdict counts over every task's triage log, for the helper measurement: { ready, done, stale, adjust, total,
 * saved } (saved = done + stale: track runs the check stopped).
 */
function verdictStatistics(queue, { since = null } = {}) {
  const out = { ready: 0, done: 0, stale: 0, adjust: 0, total: 0, saved: 0 };
  const from = since ? Date.parse(since) : NaN;
  for (const o of queue?.tasks ?? [])
    for (const r of Array.isArray(o?.triage_log) ? o.triage_log : []) {
      if (!VERDICTS.includes(r?.verdict)) continue;
      if (Number.isFinite(from) && !(ms(r.at) >= from)) continue;
      out[r.verdict] += 1;
      out.total += 1;    }
  out.saved = out.done + out.stale;
  return out;
}

/** Paths whose tasks must NEVER skip LLM triage (security, auth, migrations, hooks, guards, config, middleware). */
const PRETRIAGE_SENSITIVE_RE =
  /(?:auth|login|signin|oauth|mfa|session|secret|guard|hook|policy|policies|migr|migration|migrations|schema|permission|middleware|settings\.json|queue\.config)/i;
/** The whole added_by, never a prefix: a task id such as GATE-20 is the track that added it, not a mechanical source. */
const MECHANICAL_ADDED_BY_RE = /^(?:review-rest|(?:ravenseat )?review-item|base[- ]gate|ci[- ]watch|lint|gate|auto)$/i;

/**
 * L1: fail-closed deterministic pre-triage for clear mechanical / doc / test-only tasks.
 * Returns `{ ready: true, reason }` ONLY when ALL safety invariants hold; everything else returns `{ ready: false, reason }`
 * so ambiguous, multi-file, security-sensitive, directory/glob-owned, or plan-review tasks always go to the LLM triage helper.
 * Pure (git callbacks required, also for doc/test tasks: fail closed when missing or unverifiable).
 */
function deterministicPreTriage(o, queue, { now = Date.now(), config = {}, planNeed = false, commitsSince = null, headAt = null } = {}) {
  const no = (reason) => ({ ready: false, reason });
  if (!o || o.status !== 'waiting') return no('not waiting');
  // BATCH-AUTO-PACK-1 (review round 2): a pack is as old as its parts, never as its own add time.
  if (isPack(o)) return no('a packed task: its parts are older than the pack');
  if (planNeed) return no('needs plan review');
  const { holdOf } = require('./logic/base.js');
  if (holdOf(o) || o.parked) return no('held or parked');
  if (isObject(o.triage) && (o.triage.verdict === 'stale' || o.triage.verdict === 'done'))
    return no(`the last verdict is ${o.triage.verdict}; the owner decides`);
  if (o.class === 'D+') return no('class D+ always requires full triage');
  const L = lazyL();
  if (L.hasMigr(o)) return no('has migration');
  if (L.openQuestion(o, queue?.resolved).length) return no('has open owner question');
  if (Array.isArray(o.owner_db) && o.owner_db.length) return no('owns DB objects');
  if (Array.isArray(o.hotspot_patch) && o.hotspot_patch.length) return no('has hotspot_patch');
  const rawOwned = (Array.isArray(o.owned_files) ? o.owned_files : []).map((p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean);
  if (!rawOwned.length) return no('no owned_files');
  if (rawOwned.some((f) => f.endsWith('/') || /[*?[\]{}]/.test(f))) return no('owned_files contains a directory or glob');
  const owned = [...new Set(rawOwned)];
  const extraPaths = ['shared_patch', 'reads']
    .flatMap((k) => (Array.isArray(o[k]) ? o[k] : []))
    .map((p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(Boolean);
  const allPaths = [...new Set([...owned, ...extraPaths])];
  if (owned.length > 3) return no(`touches ${owned.length} files (> 3)`);
  const MG = require('./mergeGuard.js');
  const prot = MG.withPaths(MG.resolveProtectedPaths(config?.protectedPaths).list);
  if (allPaths.some((f) => MG.isProtected(f, prot))) return no('touches protected path');
  const RS = require('./reviewSignals.js');
  const { matchesAny } = require('./queueHelpers.js');
  if (allPaths.some((f) => PRETRIAGE_SENSITIVE_RE.test(f) || matchesAny(f, RS.BUILTIN.auth.paths)))
    return no('touches sensitive/security/config path');

  const allDocsOrTests = owned.every((f) => RS.isTestPath(f) || /\.md$/i.test(f));
  if (allDocsOrTests && !extraPaths.length) {
    // The same checks as the code skip: age, dependencies, and no commit on an owned file since the check.
    if (typeof headAt !== 'function' || typeof commitsSince !== 'function')
      return no('git history callbacks required to verify base commits');
    const code = codeVerdict(o, queue, { now, setup: { skipMaxAgeHours: skipHoursOf(config) }, planNeed, headAt, commitsSince });
    if (!code.skip) return no(code.why);
    return { ready: true, reason: `deterministic pre-triage: ${owned.length} test/doc file(s) only, no sensitive paths` };
  }

  const mechanicalSource = MECHANICAL_ADDED_BY_RE.test(String(o.added_by ?? '').trim());
  const lowRiskClass = o.class === 'K' || o.class === 'U';
  if (owned.length === 1 && !extraPaths.length && (lowRiskClass || mechanicalSource)) {
    if (typeof headAt !== 'function' || typeof commitsSince !== 'function')
      return no('git history callbacks required to verify base commits');
    const baseMs = lastEdit(o, queue, { files: false });
    if (!Number.isFinite(baseMs)) return no('missing added_at/edited_at timestamp');
    const baseSha = headAt(new Date(baseMs).toISOString());
    if (!baseSha) return no('could not resolve base sha at last edit');
    const n = commitsSince(baseSha, owned);
    if (n == null) return no('could not verify base commits on owned file');
    if (n > 0) return no(`${n} commit(s) touched ${owned[0]} since last edit`);
    return {
      ready: true,
      reason: `deterministic pre-triage: single-file ${mechanicalSource ? 'mechanical' : `class ${o.class}`} task (${owned[0]})`,
    };
  }
  return no('requires LLM triage');
}

/** The rule in words, for `ravenseat helpers` and the board ("When: ..."). */
function whenText(setup) {
  const parts = [];
  if (setup.minAgeDays != null) parts.push(`a task added or last edited ${setup.minAgeDays}+ days ago`);
  if (setup.agentAdded) parts.push('a task an agent added (once)');
  if (!parts.length) return 'When: no rule set (no age limit and no agent rule), so it never runs.';
  return `When: before fill starts ${parts.join(' or ')}; never fix tasks or continuations. At most ${setup.maxPerFill} per fill.`;
}

module.exports = {
  TRIAGE,
  VERDICTS,
  DEFAULTS,
  triageSetup,
  ruleSetup,
  lastEdit,
  agentAdded,
  continuation,
  needsTriage,
  codeVerdict,
  deterministicPreTriage,
  pathspec,
  codeGitFor,
  applyCodeVerdicts,
  triageCandidates,
  questionIdFor,
  choicesFor,
  closesStale,
  evidenceCheckFor,
  ciMayBeRed,
  closedLine,
  recordVerdict,
  ownerChoice,
  triageMessage,
  answerBudget,
  ANSWER_ROWS,
  ROW_CHARS,
  triageStep,
  triageStepFile,
  triagePrompt,
  verdictStatistics,
  whenText,
};
