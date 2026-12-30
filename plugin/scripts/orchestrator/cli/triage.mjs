// =============================================================
// cli/triage.mjs: the intake triage on the command line: `ravenseat triage` and the triage part of `fill`, `next` and `start`.
//
//   ravenseat triage                                   the tasks that need a verdict before they start, and why
//   ravenseat triage <id> --verdict ready|done|stale|adjust [--note "..."] [--by "..."]
//                                               records the triage helper's answer (lib/queueTriage.js recordVerdict)
//   ravenseat triage <id> --prompt [--scratchpad <dir>]
//                                               writes the triage prompt again and prints the agent line
//   ravenseat triage <id> --compare --agent <agent id> [--transcript <file>]
//                                               COMPARE ONLY (TOKEN-12, lib/triageImport.js): reads the triage agent's
//                                               logged answer and prints what recordVerdict would record and the judged
//                                               sha, or that the reply is old (re-triage) or must be recorded by hand.
//                                               Writes nothing; the --verdict command above stays the way to record.
//
// The rule, the verdicts and the owner question live in lib/queueTriage.js; this module only reads files (the mission
// file and its mtime) and prints. `fill` calls triageState under its lock and writeTriageSteps after it.
//
// Used by: queue.mjs (dispatch), cli/run.mjs (fill, next, start), cli/owner.mjs (resolve).
// Tested in: lib/__tests__/queueTriage.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, CONFIG, CLI, die, edit, FOLDER, git, L, MAIN_TREE, missionFile, PLUGIN_BY, positional, pulseCursor, read, readMission, readPlans, require, val } from './context.mjs';
import { logEvent } from './events.mjs';

export const T = require('./lib/queueTriage.js');
const TI = require('./lib/triageImport.js');
const ER = require('./lib/eventRows.js');
const BH = require('./lib/baseHealth.js');
// The plan review on the same step (DR-1) and the sensitive zones it counts (PG-5 step 0).
const PR = require('./lib/planReview.js');
const Z = require('./lib/catalogZones.js');

/**
 * The accepted zones a task meets (lib/catalogZones.js), read from the catalog once per call. Without a zone in the
 * catalog nothing more is read (no mission file either): the default is no zones.
 */
export function zonesReader() {
  const zf = Z.zonesOnDisk();
  if (zf.empty) return () => [];
  return (o) => {
    // A zone may match by keyword in the mission, so the mission file's text is read (only when a zone exists).
    const m = readMission(o);
    return zf(o, { missionText: m.error ? null : m.text });
  };
}

/** The mission file's mtime (ms) when the mission is a file, otherwise null (an edit of the file counts as an edit). */
function missionMtimeMs(o) {
  try {
    const f = missionFile(o);
    return f ? fs.statSync(f).mtimeMs : null;
  } catch {
    return null;
  }
}

/**
 * TRIAGE-SKIP-1: the git side of lib/queueTriage.js codeVerdict (lib/queueTriage.js codeGitFor, tested there on a temp
 * repo), bound to the project's git and base branch.
 */
export const codeGit = T.codeGitFor(git, BASE);

/** The code check for one task (codeVerdict with the git side bound), or null when the triage is off. */
function codeCheckFor(queue, setup, now) {
  if (!setup.on) return null;
  return (o, { planNeed = false } = {}) => T.codeVerdict(o, queue, { now, setup, planNeed, ...codeGit });
}

/**
 * The triage state of the queue now: the setup, the candidates (lib/queueTriage.js triageCandidates) and the ids that
 * must not start yet (`skip`, for selectNext). Called under the lock by fill, and without it by next and start.
 * TRIAGE-SKIP-1: `code` the tasks that get a ready verdict from code (no candidate, so they may start); fill records
 * them with recordCodeVerdicts under its lock. Without that call nothing is written: they only are not held back.
 */
export function triageState(queue, { now = Date.now(), uncommitted = [] } = {}) {
  const setup = T.triageSetup(CONFIG, queue);
  const planSetup = PR.setupOf(CONFIG);
  const zonesOf = planSetup.on ? zonesReader() : () => [];
  const code = [];
  const codeCheck = codeCheckFor(queue, setup, now);
  // withIndex: blockers per task reuse one index instead of a scan each (audit 11.12).
  const list = L.withIndex(queue.tasks, () =>
    T.triageCandidates(queue, { now, setup, uncommitted, missionMtimeMs, planSetup, zonesOf, codeCheck, codeOut: code }),
  );
  return { setup, planSetup, list, skip: new Set(list.map((x) => x.id)), code };
}

/**
 * TRIAGE-SKIP-1: records the code verdicts of a triageState (`state.code`) as ready by 'code', with the base head now,
 * and logs a triage event for each (by 'code', so the stats count them). Mutates the queue: call it under the lock,
 * inside the same edit as the triageState (fill). Returns the lines to print.
 * AUD-B1-5 (13b): with `rows` (a list) the triage rows go there, not to the log: the caller logs them after its edit
 * wrote the queue, so a later die in the same edit leaves no phantom row.
 */
export function recordCodeVerdicts(queue, state, { now = new Date().toISOString(), rows = null } = {}) {
  if (!state?.code?.length) return [];
  const head = git(['rev-parse', BASE]);
  const ids = T.applyCodeVerdicts(queue, state.code, { head, now });
  for (const id of ids) {
    const row = ER.triageRow({ task: id, verdict: 'ready', by: 'code' });
    if (Array.isArray(rows)) rows.push(row);
    else logEvent(row);
  }
  return ids.map((id) => `${id}: triage ready from code (${state.code.find((c) => c.id === id).note}); no triage agent.`);
}

/** Does this one task need a verdict or a plan review now (start, fill --ids)? The reason, or null. */
export function triageReason(queue, o, { now = Date.now() } = {}) {
  const setup = T.triageSetup(CONFIG, queue);
  const mt = missionMtimeMs(o);
  const t = T.needsTriage(o, queue, { now, setup, missionMtimeMs: mt, partMtimeMs: missionMtimeMs });
  const planSetup = PR.setupOf(CONFIG);
  const p = planSetup.on ? PR.needsPlanReview(o, queue, { setup: planSetup, zones: zonesReader()(o), missionMtimeMs: mt }) : { need: false };
  // TRIAGE-SKIP-1: owned files unchanged since the base: no triage reason (fill records the code verdict).
  const code = t.need && !p.need ? codeCheckFor(queue, setup, now)?.(o) : null;
  const why = [t.need && !code?.skip ? t.reason : null, p.need ? p.reason : null].filter(Boolean);
  return why.length ? why.join('; ') : null;
}

/**
 * Writes `triage-<id>.md` in the scratchpad for each task and returns the agents to start (for the same-turn block)
 * and the lines to print.
 * @returns {{ agents: { id: string, role: string, prompt: string, message: string, triage: boolean, plan: boolean }[], lines: string[] }}
 */
export function writeTriageSteps(queue, steps, { scratch, head }) {
  const agents = [];
  const lines = [];
  if (!steps.length) return { agents, lines };
  fs.mkdirSync(scratch, { recursive: true });
  for (const s of steps) {
    const o = queue.tasks.find((x) => x.id === s.id);
    const m = readMission(o);
    const prompt = path.join(scratch, `triage-${o.id}.md`);
    // The plan review on the same step (DR-1): the checklist joins the prompt, one agent for both. TOKEN-18: with a
    // PLANREVIEW part the agent's message has the larger budget (lib/queueTriage.js triageStep, answerBudget).
    // TOKEN-12: the judged base sha and mission version go into the agent's message (the request tag), so
    // `triage <id> --compare` reads them back from the log instead of the HEAD at compare time.
    const judged = { head, mission: TI.missionVersion(o, queue, { missionMtimeMs: missionMtimeMs(o) }) };
    // cicd-RV19: the prompt text and the agent come from one pure call (lib/queueTriage.js triageStepFile, tested there).
    const { agent, text } = T.triageStepFile(o, s, prompt, {
      base: BASE,
      head,
      judged,
      missionText: m.error ? `(${m.error})` : m.text,
      missionPath: m.path,
      ravenseat: CLI,
      parts: queue.tasks.filter((x) => (o.merged_from ?? []).includes(x.id)),
    });
    fs.writeFileSync(prompt, text);
    // Which parts the step asks for: lib/reviewerStart.js names the command that records them when the helper has ended.
    // `routes`: the task's own choice of client for its triage (lib/clientRoutes.js).
    agents.push({ ...agent, triage: s.triage !== false, plan: s.plan === true, ...(o.client_routes ? { routes: o.client_routes } : {}) });
    lines.push(`  ${o.id}: ${s.reason}. Prompt ${prompt}`);
  }
  const plans = steps.filter((s) => s.plan).length;
  if (PR.planOnly(steps)) {
    return {
      agents,
      lines: PR.planOnlyLines(steps.length, lines, { cli: CLI, helper: require('./lib/projectRoot.js').agentRef(T.TRIAGE) }),
    };
  }
  return {
    agents,
    lines: [
      `TRIAGE ${steps.length} task(s) first (they do not start until they have a verdict; read-only helper ` +
        `${require('./lib/projectRoot.js').agentRef(T.TRIAGE)}, small budget):`,
      ...lines,
      `  When each answers: ${CLI} triage <id> --verdict <ready|done|stale|adjust> --note "<its note>" (the TRIAGE line).`,
      ...(plans
        ? [
            `  With a PLANREVIEW line too: add --plan <ok|notes|ask> --plan-note "<its notes>" --plan-files "<its FILES line>" ` +
              'to the same command.',
          ]
        : []),
    ],
  };
}

/** The line about tasks whose triage step was printed recently (an agent may still run), or null. */
export function askedLine(list) {
  const asked = list.filter((x) => x.asked).map((x) => x.id);
  return asked.length ? `Waiting on a triage verdict (step already given): ${asked.join(', ')}.` : null;
}

/** The parsed rows of a transcript file, streamed (TR.readLines strict: a read error throws, never a partial answer). */
function* transcriptRowsOf(TR, E, file) {
  for (const line of TR.readLines(file, { strict: true })) {
    const r = E.parse(line);
    if (r !== undefined) yield r;
  }
}

/**
 * `ravenseat triage <id> --compare --agent <agent id> [--transcript <file>]` (TOKEN-12): the lines to print. Reads the
 * agent's transcript (found by its id, or the file given) and its meta file (the role), and compares the logged answer
 * with the queue now (lib/triageImport.js compare). Writes nothing.
 */
function compareTriage(id) {
  const agentId = val('--agent') ?? null;
  const given = val('--transcript');
  if (!agentId && !given) die(`triage <id> --compare --agent <agent id> [--transcript <file>]`);
  // HN-2: the triage agent is the running host's own helper (lib/clients/index.js sameTurnLines), so its transcript is
  // read through that client (transcriptsOf); a host that keeps no transcript gives the manual line, never a Claude path.
  const C = require('./lib/clients/index.js');
  const hostId = C.currentHost();
  const TR = C.transcriptsOf({ client: hostId });
  const E = TR ? (C.source(hostId)?.entries ?? null) : null;
  const queue = read();
  const o = queue.tasks.find((x) => x.id === id);
  if (!o) die(`Unknown task ${id}`);
  const cmd = `${CLI} triage ${id} --verdict <${T.VERDICTS.join('|')}> --note "<its note>"`;
  if (!TR || !E)
    return [`TRIAGE-COMPARE ${id}: manual: client ${hostId} keeps no transcript the queue can read (unknown).`, `  Record by hand: ${cmd}`];
  const file = given ? path.resolve(given) : TR.findAgentTranscript(TR.transcriptsDir(MAIN_TREE), agentId);
  if (!file || !fs.existsSync(file)) return [`TRIAGE-COMPARE ${id}: manual: no transcript for agent ${agentId ?? '?'}.`, `  Record by hand: ${cmd}`];
  // A --transcript file named for another agent than --agent is refused (review of TOKEN-12: the agent id must match).
  const fileAgent = TR.agentOfFile(path.basename(file));
  if (agentId && fileAgent && fileAgent !== agentId)
    return [`TRIAGE-COMPARE ${id}: manual: the transcript is agent ${fileAgent}'s, not ${agentId}.`, `  Record by hand: ${cmd}`];
  // The role from the meta file next to the transcript (as cli/cost.mjs reads it); missing or unreadable: unknown.
  let role = null;
  try {
    role = E.agentTypeOf(JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/i, '.meta.json'), 'utf8')));
  } catch {
    role = null; // error-ignored: an unknown role fails closed in compare (manual)
  }
  const planSetup = PR.setupOf(CONFIG);
  const mt = missionMtimeMs(o);
  const planNeeded = planSetup.on && PR.needsPlanReview(o, queue, { setup: planSetup, zones: zonesReader()(o), missionMtimeMs: mt }).need;
  let r;
  try {
    r = TI.compare({
      queue,
      id,
      agentId: agentId ?? fileAgent,
      role,
      rows: transcriptRowsOf(TR, E, file),
      entries: E,
      head: git(['rev-parse', BASE]),
      missionVersion: TI.missionVersion(o, queue, { missionMtimeMs: mt }),
      planNeeded,
      planSetup,
    });
  } catch (e) {
    return [`TRIAGE-COMPARE ${id}: manual: the transcript could not be read (${e.message}).`, `  Record by hand: ${cmd}`];
  }
  return TI.compareLines(r, { id, agentId: agentId ?? fileAgent, cli: CLI });
}

/** `ravenseat triage` (the usage is at the top of queue.mjs). */
export function cmdTriage() {
  const [id] = positional(1, ['--verdict', '--note', '--by', '--scratchpad', '--plan', '--plan-note', '--plan-files', '--agent', '--transcript']);
  if (!id && a.includes('--auto')) {
    const execute = a.includes('--execute');
    const json = a.includes('--json');
    const queue = read();
    const s = triageState(queue);
    if (!s.setup.on) {
      if (json) console.log(JSON.stringify({ ok: true, dry: !execute, on: false, why: s.setup.why, recorded: [], autoReady: [], codeReady: [], inFlight: [], needsLlm: [] }));
      else console.log(`Intake triage is off: ${s.setup.why}.`);
      return;
    }
    const autoReady = [];
    const inFlight = [];
    const needsLlm = [];
    const codeReady = s.code.map((c) => ({ id: c.id, reason: c.note }));
    for (const item of s.list) {
      if (item.asked) {
        inFlight.push({ id: item.id, reason: item.reason });
        continue;
      }
      const o = queue.tasks.find((x) => x.id === item.id);
      const check = T.deterministicPreTriage(o, queue, { config: CONFIG, planNeed: Boolean(item.plan), ...codeGit });
      if (check.ready) autoReady.push({ id: item.id, reason: check.reason, plan: Boolean(item.plan) });
      else needsLlm.push({ id: item.id, reason: check.reason });
    }
    const recorded = [];
    const eventRows = [];
    if (execute && (autoReady.length || s.code.length)) {
      const head = git(['rev-parse', BASE]);
      edit((q) => {
        const liveState = triageState(q);
        const liveById = new Map(liveState.list.map((x) => [x.id, x]));
        // Record TRIAGE-SKIP-1 code-ready tasks under the lock.
        if (liveState.code.length) {
          recordCodeVerdicts(q, liveState, { rows: eventRows });
          for (const c of liveState.code) recorded.push(c.id);
        }
        // Re-verify each deterministicPreTriage candidate under the lock before recording (no TOCTOU).
        for (const item of autoReady) {
          const liveItem = liveById.get(item.id);
          if (!liveItem || liveItem.asked) continue;
          const o = q.tasks.find((x) => x.id === item.id);
          const recheck = T.deterministicPreTriage(o, q, { config: CONFIG, planNeed: Boolean(liveItem.plan), ...codeGit });
          if (!recheck.ready) continue;
          const res = T.recordVerdict(q, item.id, { verdict: 'ready', note: recheck.reason, by: 'code-auto', head });
          if (!res.error) {
            recorded.push(item.id);
            eventRows.push(ER.triageRow({ task: item.id, verdict: 'ready', by: 'code-auto' }));
          }
        }
      });
      for (const row of eventRows) logEvent(row);
      if (recorded.length) pulseCursor(`triage --auto (${recorded.length})`);
    }
    if (json) {
      console.log(JSON.stringify({ ok: true, dry: !execute, recorded, autoReady, codeReady, inFlight, needsLlm }));
      return;
    }
    if (!autoReady.length && !codeReady.length && !inFlight.length && !needsLlm.length) {
      console.log('No task needs a triage verdict now.');
      return;
    }
    console.log(
      `TRIAGE --auto (${execute ? `executed ${recorded.length}` : 'dry-run; add --execute to record'}): ` +
        `${autoReady.length} auto-ready, ${codeReady.length} code-skip, ${inFlight.length} in-flight, ${needsLlm.length} still need LLM triage.`,
    );
    for (const x of autoReady) console.log(`  AUTO-READY ${x.id.padEnd(14)} ${x.reason}`);
    for (const x of codeReady) console.log(`  CODE-READY ${x.id.padEnd(14)} ${x.reason}`);
    for (const x of inFlight) console.log(`  IN-FLIGHT  ${x.id.padEnd(14)} ${x.reason}`);
    for (const x of needsLlm) console.log(`  LLM-TRIAGE ${x.id.padEnd(14)} ${x.reason}`);
    return;
  }
  if (!id) {
    const queue = read();
    const s = triageState(queue);
    if (!s.setup.on && !s.planSetup.on) {
      console.log(`Intake triage is off: ${s.setup.why}.`);
      return;
    }
    if (s.setup.on) console.log(T.whenText(s.setup));
    else console.log(`Intake triage is off (${s.setup.why}); the plan review still runs on its step.`);
    if (s.planSetup.on)
      console.log(`Plan review (${s.planSetup.mode}): before a ${s.planSetup.classes.join(' or ') || 'no class'} task or a task in an accepted sensitive zone starts.`);
    if (!s.list.length) console.log('No task needs a triage verdict now.');
    for (const x of s.list) console.log(`  ${x.id.padEnd(12)} ${x.reason}${x.asked ? '  (step given, waiting on the verdict)' : ''}`);
    for (const c of s.code) console.log(`  ${c.id.padEnd(12)} ready from code at the next fill: ${c.note} (no agent)`);
    return;
  }
  if (a.includes('--prompt')) {
    const scratch = val('--scratchpad') ?? process.env.QUEUE_SCRATCHPAD;
    if (!scratch) die('triage <id> --prompt --scratchpad <folder> (or QUEUE_SCRATCHPAD)');
    const queue = read();
    const o = queue.tasks.find((x) => x.id === id);
    if (!o) die(`Unknown task ${id}`);
    const reason = triageReason(queue, o) ?? 'asked for by hand';
    const planSetup = PR.setupOf(CONFIG);
    const zones = planSetup.on ? zonesReader()(o) : [];
    const plan = planSetup.on && PR.needsPlanReview(o, queue, { setup: planSetup, zones, missionMtimeMs: missionMtimeMs(o) }).need;
    const w = writeTriageSteps(queue, [{ id, reason, plan, zones }], { scratch: path.resolve(scratch), head: git(['rev-parse', BASE]) });
    edit((q) => {
      const x = q.tasks.find((y) => y.id === id);
      if (x) x.triage_asked = new Date().toISOString();
    });
    for (const l of w.lines) console.log(l);
    // HOST-REV-1: a host that cannot run the helper as its own agent gets it started by Ravenseat.
    const started = require('./lib/reviewerStart.js').triageLines(w.agents, { root: MAIN_TREE, cfg: CONFIG, cli: CLI });
    for (const l of started ?? L.concurrentBlock(w.agents)) console.log(l);
    return;
  }
  if (a.includes('--compare')) {
    for (const l of compareTriage(id)) console.log(l);
    return;
  }
  const verdict = val('--verdict');
  // --plan ok|notes|ask [--plan-note "..."]: the plan review's answer (DR-1, lib/planReview.js), with or without a verdict.
  const plan = val('--plan');
  if (!verdict && !plan)
    die(
      `triage <id> --verdict <${T.VERDICTS.join('|')}> [--note "..."] [--plan <${PR.RESULTS.join('|')}> --plan-note "..." ` +
        '[--plan-files "<the FILES line>"]] [--by "..."]',
    );
  const head = git(['rev-parse', BASE]);
  // ASK-LESS-1: a stale task the queue made itself closes when what its note points at exists on the base. Never from a plugin,
  // and never together with a plan review (which is for a task that is to start).
  const evidence = PLUGIN_BY || plan ? null : T.evidenceCheckFor(git, BASE, {
    holdsRed: (o) => o.added_by === 'ci watch' && T.ciMayBeRed(() => fs.readFileSync(path.join(FOLDER, BH.CI_FILE), 'utf8')),
    missionOf: (o) => { try { return readMission(o).text ?? null; } catch { return null; } }, // error-ignored: null asks the owner
  });
  const r = edit((queue) => {
    let question = null;
    let o = null;
    let closed = null;
    if (verdict) {
      const s = T.recordVerdict(queue, id, { verdict, note: val('--note'), by: val('--by'), head, evidence, plans: readPlans });
      if (s.error) die(`No verdict recorded: ${s.error}`);
      question = s.question;
      closed = s.closed ? T.closedLine(s.task, s.closed, { cli: CLI }) : null;
      o = s.task;
    }
    let p = null;
    // A done or stale verdict already waits on the owner; the plan review is recorded either way.
    if (plan) {
      // --plan-files: the helper's FILES line, the structured file field (review round 2); the note's regex is the fallback.
      p = PR.recordPlanReview(queue, id, {
        result: plan,
        note: val('--plan-note'),
        files: val('--plan-files'),
        setup: PR.setupOf(CONFIG),
        by: val('--by'),
      });
      if (p.error) die(`Nothing recorded: ${p.error}`);
      o = p.task;
    }
    return { question, closed, plan: p, title: o?.title };
  });
  if (plan) {
    const p = r.plan;
    if (p.clarify)
      console.log(
        `${id}: plan review ask names no file, so it is not recorded as ok: sent back for clarification. ${id} does ` +
          `not start; the next fill (or ${CLI} triage ${id} --prompt) asks the helper again with its note quoted.`,
      );
    else if (p.vague)
      console.log(
        `${id}: plan review ask names no file again, after ${PR.CLARIFY_MAX} clarification rounds: no new triage run, it ` +
          `goes to the owner. It does not start: owner question ${p.question} (${PR.CHOICES.join(' / ')}); the ask is in ` +
          `the mission. Ask the owner at the end of the round; the answer: ${CLI} resolve ${p.question} --choice <1-2>.`,
      );
    else if (p.dropped) console.log(`${id}: plan review ${plan} dropped: the note names no file (a path, file:line or not), so it counts as ok.`);
    else if (p.question)
      console.log(
        `${id}: plan review ask. It does not start: owner question ${p.question} (${PR.CHOICES.join(' / ')}). ` +
          `Ask the owner at the end of the round; the answer: ${CLI} resolve ${p.question} --choice <1-2>.`,
      );
    else if (plan === 'ok') console.log(`${id}: plan review ok.`);
    else console.log(`${id}: plan review ${plan}. The note is added to the mission (PLAN REVIEW in the track block).`);
    if (!verdict) {
      pulseCursor(`triage ${id} plan ${plan}`);
      return;
    }
  }
  pulseCursor(`triage ${id} ${verdict}`);
  // The triage row (lib/eventRows.js): the verdicts per week (fail open).
  logEvent(ER.triageRow({ task: id, verdict, by: val('--by') ?? null }));
  if (verdict === 'ready' && r.plan?.question) console.log(`${id}: triage ready; it waits on ${r.plan.question} first.`);
  else if (verdict === 'ready' && r.plan?.clarify) console.log(`${id}: triage ready; it waits on a clarified plan review first.`);
  else if (verdict === 'ready') console.log(`${id}: triage ready. It can start (the next fill).`);
  else if (verdict === 'adjust')
    console.log(`${id}: triage adjust. The note is added to the mission (TRIAGE bonus in the track block); it can start (the next fill).`);
  else if (r.closed) console.log(r.closed);
  else
    console.log(
      `${id}: triage ${verdict}. It does not start: owner question ${r.question} registered with choices ` +
        `(${T.choicesFor(verdict).join(' / ')}). Ask the owner at the end of the round; the answer: ` +
        `${CLI} resolve ${r.question} --choice <1-3>. It is not closed without the owner.`,
    );
}
