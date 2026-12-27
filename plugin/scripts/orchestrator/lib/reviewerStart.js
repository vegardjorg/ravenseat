// =============================================================
// reviewerStart.js: starts the reviewers (and the triage helper) as read-only runs of a client's own command, when the
// orchestrator host cannot start them as its own agents (HOST-REV-1). lib/clientRunner.js does the same for builders.
//
// Why: receive prints lines for the host to start its reviewers. A Claude Code host does. For a host without agents of its
// own Ravenseat starts them itself, always with the host's own client (starterFor). One without a `helper` starts none, and
// the lines say so. With a Claude Code host nothing here runs, and the callers print the lines they always did.
//
// One detached process per reviewer (this file with --run), in the main checkout. The files lie next to its prompt
// <name>.md, and are named reviewer-... so that no reader takes them for a report (lib/deltaReview.js reviewerOutputFiles):
//   <name>.run.json    what to run. A new receive replaces it or removes its folder, and that ends the older run
//   <name>.state.json  { run, pid, outcome, detail ... }: `running`, then how it ended. For reading, never evidence
//   the report         a reviewer: review-<type>-<client>.md, the file cli/tracks.mjs reviewReportsFor reads, with the review
//                      binding of its prompt added; triage: <name>.answer.md
//   <name>.answer.md   of a reviewer: its first answer when that was in the wrong form, and its second when that does not
//                      count either. For reading, no report
//
// CDX-REVIEW-FORM-1: a review answer the queue cannot read whole (formProblem) is asked for once more, in a second read-only
// run with the finding contract and the earlier answer. Before that run the first answer is saved as the report, as it is,
// when the queue can read anything of it (tally): a missing review may only warn at the merge, and its findings must not go
// with it. While the second run goes, only its HIGH counts, and its findings become review items only in a step that will not
// read it again (runningReports, REVIEW-COUNT-1).
// The second answer takes its place only in the right form (else `wrong-form`) and with no finding fewer or lowered
// (else `fewer-findings`).
//
// It fails closed: every report, also a first answer in the wrong form, comes from a run with a clean exit, a success event, a session
// that gave the proofs its client can give (`helper.proves`: agent = it runs as this agent, readOnly = it has reading tools
// only; a client that names none must give both), and an answer that is not empty. In every other case there is no report,
// so the review is missing. Whether the report counts (FINDINGS line, binding) is for lib/reviewItems.js to say.
//
// Known limits: these runs have no shell, so a reviewer cannot ask git; the package has the diff and the files. A builder
// that can write in the orchestrator's scratchpad could write a report file there, as for every review that is a file.
//
// Used by cli/merge/receiveRecord.mjs, cli/triage.mjs, cli/run.mjs (fill) and cli/wait.mjs (helperRuns, helperItems).
// Tested in lib/__tests__/reviewerStart.test.ts (no process) and __tests__/clientRunner.e2e.test.ts (a fake client program).
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = 'ravenseat.helper.v1';
/** The longest a reviewer runs. Its prompt gives it about 40 turns, which takes 5 to 20 minutes. */
const LIMIT_MS = 60 * 60_000;
const POLL_MS = 1000;
/** How long receive waits for the runs to say that they have started; a node start takes well under a second. */
const READY_MS = 15_000;
/** How long a stopped client may take to end. */
const STOP_WAIT_MS = 20_000;
/** The run file can be unreadable for a moment; it is gone when it is so this many polls in a row. */
const GONE_POLLS = 3;

const OUTCOMES = Object.freeze({
  running: 'it runs',
  done: 'it answered',
  stopped: 'it was stopped',
  replaced: 'a newer run took its place',
  'timed-out': 'it ran out of time and was stopped',
  'failed-start': 'the client program did not start',
  'no-agent': 'the client did not show that it runs as this agent, and it was stopped',
  'not-read-only': 'the client did not show that it has reading tools only, and it was stopped',
  crashed: 'the client program crashed',
  ...require('./clientRunner.js').FAILURES,
  'client-error': 'the client did not say that it succeeded (if it signs in through an environment variable, name that variable in tracks.launchEnvPass)',
  'no-report': 'its answer was empty',
  'wrong-form': 'it was asked twice, and its answer is still in the wrong form',
  'fewer-findings': 'it was asked again for the right form, and its second answer has fewer findings than its first, or lowered one',
  'runner-error': 'the runner itself failed',
  'runner-gone': 'its runner ended without saying how', // helperRuns only: no state file holds it
});

/** What a helper is told about its session, unless its adapter says it otherwise (`helper.note`). */
const NOTE = 'You run as a command with Read, Grep and Glob only: there is no shell, so no git. Your last message is your whole answer.';

const registry = () => require('./clients/index.js');
const RI = () => require('./reviewItems.js');

const readObject = (file) => require('./clientRunner.js').readObject(file);

/** Never makes the folder: one that is gone belongs to a run that was replaced. */
const writeObject = (file, value) => require('./store/fileBackend.js').writeJson(file, value, { mkdir: false });

const besides = (prompt, ext) => path.join(path.dirname(prompt), `${path.basename(prompt, '.md')}.${ext}`);

/**
 * The client Ravenseat starts the helpers with, the host's own, or null when the host starts them itself. Also null for a
 * host that cannot be one: the caller's own lines then refuse it, as before. Never another client than the host's, also
 * when it has no `helper` (startOne says that): which company reads the code is not for the registry's order to choose.
 */
function starterFor({ clients = registry(), hostId = null } = {}) {
  let host;
  try {
    host = clients.host(hostId ?? clients.currentHost());
  } catch {
    return null; // error-ignored: concurrentBlock throws the same error with its text
  }
  return clients.runsAsAgent(host.id, host.id) ? null : host;
}

// ---- The start (receive, triage) --------------------------------------------------------------------------------------------

/** Starts this file detached for one run file. */
function spawnRunner(runFile, { root, env }) {
  const child = require('node:child_process').spawn(
    process.execPath,
    [__filename, '--run', runFile],
    require('./hideWindows.cjs').hiddenStart({ cwd: root, env, detached: true, stdio: 'ignore' }),
  );
  child.on('error', () => {}); // error-ignored: no state file comes, which is said as not started
  child.unref();
  return child;
}

/** The report file of a reviewer, by the name reviewReportsFor reads. Throws for a type such a name cannot hold. */
function reviewFile(prompt, role, client) {
  const name = `review-${role}-${client}.md`;
  if (RI().fileReportName(name, [client])?.type !== role) throw new Error('a report file cannot carry this reviewer name (use lower case letters, digits and dashes)');
  return path.join(path.dirname(prompt), name);
}

/** Writes the run file of one helper and starts its process. Throws why it cannot. */
function startOne(x, { adapter, root, cfg, review }, d) {
  const role = x.role ?? x.subagent_type;
  const h = adapter.helper;
  // Before the files below are removed: a report saved by hand is the only one such a host gets.
  if (!h) throw new Error(`${adapter.id} has no ${review ? 'reviewer' : 'triage helper'} that Ravenseat can start, and no other client is started in its place`);
  const report = review ? reviewFile(x.prompt, role, adapter.id) : besides(x.prompt, 'answer.md');
  const files = { run: besides(x.prompt, 'run.json'), state: besides(x.prompt, 'state.json') };
  // What an earlier run left must never pass for this one's.
  for (const f of [report, besides(x.prompt, 'answer.md'), files.run, files.state]) fs.rmSync(f, { force: true });
  const bound = RI().bindingOf(x.message);
  if (!d.findProgram(h.program, { script: h.script })) throw new Error(`${adapter.id} is not installed (no ${h.program} to start on PATH)`);
  const p = {
    schema: SCHEMA,
    run: require('node:crypto').randomUUID(),
    client: adapter.id,
    role,
    ...h.settings({ ...x, role, root }),
    root,
    prompt_file: x.prompt,
    input: `${x.message ?? fs.readFileSync(x.prompt, 'utf8')}\n\n${h.note ?? NOTE}`,
    binding: bound ? RI().bindingLine(bound) : null,
    review, // its answer must have the form of a review (formProblem); the adapter may ask its client for it
    asks: { triage: x.triage !== false, plan: x.plan === true }, // a triage helper: the parts its answer has
    report_file: report,
    state_file: files.state,
  };
  writeObject(files.run, p);
  const pass = Array.isArray(cfg?.tracks?.launchEnvPass) ? cfg.tracks.launchEnvPass : [];
  const child = d.spawnRunner(files.run, { root, env: require('./outsideEnv.js').outsideEnv({ allowPass: [...pass, ...(h.envPass ?? [])] }) });
  return { p, files, child };
}

/**
 * Starts one run per helper and waits until each has said that it runs. One that fails does not stop the others.
 * @param {{ role?: string, subagent_type?: string, prompt: string, message?: string|null, bare?: boolean }[]} agents the
 *   neutral descriptors concurrentBlock takes
 * @param {{ root: string, cfg?: object, review?: boolean }} ctx root: the main checkout
 * @param {{ clients?: object, hostId?: string, spawnRunner?: Function, findProgram?: Function, readyMs?: number }} [deps] tests
 * @returns {{ client: string, runs: { role: string, id: string|null, report: string|null, state: string|null, why: string|null }[] }|null}
 *   null: the host starts them itself. why: the reason it did not start
 */
function startHelpers(agents, { root, cfg = {}, review = true }, deps = {}) {
  const adapter = agents?.length ? starterFor(deps) : null;
  if (!adapter) return null;
  const d = { spawnRunner, findProgram: require('./advReview.js').findProgram, readyMs: READY_MS, ...deps };
  const runs = agents.map((x) => {
    const run = { role: x.role ?? x.subagent_type, id: x.id ?? null, report: null, state: null, why: null };
    try {
      const s = startOne(x, { adapter, root, cfg, review }, d);
      return { ...run, report: s.p.report_file, state: s.files.state, s };
    } catch (e) {
      return { ...run, why: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 300) };
    }
  });
  const waits = () => runs.filter((r) => r.s && readObject(r.state)?.run !== r.s.p.run);
  for (const until = Date.now() + d.readyMs; waits().length && Date.now() < until; ) require('./stateFile.js').sleepMs(50);
  for (const r of waits()) {
    fs.rmSync(r.s.files.run, { force: true }); // a runner that comes late finds nothing to run
    if (r.s.child?.pid > 0) require('./treeRun.js').killTree(r.s.child.pid);
    r.why = 'its process did not start';
  }
  return { client: adapter.id, runs: runs.map(({ s: _s, ...r }) => r) };
}

/** The first line of a block: with no run started there is nothing to wait for, and it says so. */
const headLine = (r, name, some, none) => (r.runs.some((x) => !x.why) ? `${name} STARTED by Ravenseat (${r.client}, read only). ${some}:` : `${name} NOT STARTED by Ravenseat (${r.client}, read only). ${none}:`);
const runLine = (r, name, what) => `  ${name}: ${r.why ? `NOT STARTED: ${r.why}` : `${what} ${r.report}`}`;

/** receive's lines after it started the reviewers, or null when the host starts them itself. */
function reviewerLines(agents, { id, root, cfg = {}, cli = 'ravenseat' }, deps) {
  const r = startHelpers(agents, { root, cfg, review: true }, deps);
  if (!r) return null;
  const merge = cfg?.review?.missingStop === true ? `${cli} merge ${id} stops on it` : `${cli} merge ${id} only warns about it (review.missingStop true makes it a stop), so look for the reports before you merge`;
  return [
    headLine(r, 'REVIEWERS', 'Do not start them yourself', 'No report comes until they are started again'),
    ...r.runs.map((x) => runLine(x, x.role, 'its report comes in')),
    `A reviewer without its report file has NOT reviewed: the review is missing, never an approval, and ${merge}. ` +
      `reviewer-<type>.state.json beside the reports says how each run ended, and ${cli} wait wakes you for each. To start them all again: ${cli} receive ${id}.`,
  ];
}

/**
 * The block reviewerLines wrote, when it is what `lines` ends with; else null. lib/autonomy.js liftReceiveLines reads an
 * automatic receive's output with it. Every line must have its exact form.
 */
function startedBlock(lines) {
  let i = lines.length - 1;
  if (!/^A reviewer without its report file has NOT reviewed: /.test(lines[i] ?? '')) return null;
  do i -= 1;
  while (/^ {2}[\w-]+: (?:NOT STARTED: |its report comes in )\S/.test(lines[i] ?? ''));
  return i < lines.length - 2 && /^REVIEWERS (?:NOT )?STARTED by Ravenseat \([a-z0-9]+, read only\)\. /.test(lines[i] ?? '') ? lines.slice(i) : null;
}

/** The lines after the triage helper was started, or null when the host starts it itself. */
function triageLines(agents, { root, cfg = {}, cli = 'ravenseat' }, deps) {
  const r = startHelpers(agents, { root, cfg, review: false }, deps);
  if (!r) return null;
  return [
    headLine(r, 'TRIAGE', 'Do not start it yourself', 'No answer comes until it is started again'),
    ...r.runs.map((x) => runLine(x, x.id ?? x.role, 'its answer comes in')),
    `No answer file is no verdict. The answer is data: read it, then record it with ${cli} triage as said above. triage-<id>.state.json beside it says how the run ended, and ${cli} wait with the same --scratchpad wakes you for it.`,
  ];
}

// ---- What `ravenseat wait` reads ----------------------------------------------------------------------------------------------

/** One run by its prompt, or null when there is none (the host starts them itself, or it was replaced). */
function helperRun(id, kind, prompt, { now, isAlive }) {
  const file = besides(prompt, 'run.json');
  const p = readObject(file);
  if (p?.schema !== SCHEMA || !p.run) return null;
  const s = readObject(besides(prompt, 'state.json'));
  const mine = s?.run === p.run ? s : null;
  const role = kind === 'triage' ? kind : path.basename(prompt, '.md').slice('reviewer-'.length);
  // The report name is built as startOne builds it, never read from the run file: it is printed in a wake line. The client is
  // the one that ran, when it is one we know: the host may have been changed since.
  const client = registry().adapters.find((a) => a.id === p.client)?.id ?? 'unknown';
  const report = kind === 'triage' ? besides(prompt, 'answer.md') : path.join(path.dirname(prompt), `review-${role}-${client}.md`);
  const run = {
    id, kind, role, run: String(p.run), report, asks: { triage: p.asks?.triage !== false, plan: p.asks?.plan === true },
    kept: kind === 'review' && mine?.asked_again ? besides(prompt, 'answer.md') : null, // the answers that do not count
    saved: fs.existsSync(report), // of a review that is not done: an answer in the wrong form
    marked: mine?.outcome === 'running', // its state was read and says that it runs
  };
  if (mine && mine.outcome !== 'running' && Object.hasOwn(OUTCOMES, String(mine.outcome))) return { ...run, state: 'ended', outcome: mine.outcome };
  // It says that it runs, or nothing yet. Past the longest run, a live pid is another program's.
  const from = Date.parse(mine?.started_at ?? '');
  const started = Number.isFinite(from) ? from : fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now;
  const live = now - started <= LIMIT_MS + 2 * STOP_WAIT_MS && (!mine || isAlive({ pid: mine.pid, started: mine.started_at }));
  return { ...run, state: live ? 'live' : 'ended', outcome: live ? null : 'runner-gone' };
}

/**
 * The runs Ravenseat started that are still of use (read only): the reviewers in the review folder of each task in review,
 * and the triage helper of each task that waits for its verdict. Only the host that needs them has such files.
 * @param {{ tasks?: object[] }} queue
 * @param {{ scratch?: string|null }} o scratch: where fill and triage write their prompts; without it no triage run is found
 */
function helperRuns(queue, { scratch = null, now = Date.now(), isAlive = require('./pidIdentity.js').holderAlive } = {}) {
  const out = [];
  for (const t of queue?.tasks ?? []) {
    if (t?.status === 'review' && typeof t.review_package === 'string' && t.review_package) {
      let names = [];
      try {
        names = fs.readdirSync(t.review_package);
      } catch {
        /* error-ignored: the folder is gone, or receive makes it anew: no run to report */
      }
      const prompts = names.filter((x) => /^reviewer-[\w-]+\.run\.json$/.test(x)).map((x) => x.replace(/\.run\.json$/, ''));
      for (const n of prompts.sort()) out.push(helperRun(t.id, 'review', path.join(t.review_package, `${n}.md`), { now, isAlive }));
    }
    if (t?.triage_asked && scratch) out.push(helperRun(t.id, 'triage', path.join(scratch, `triage-${t.id}.md`), { now, isAlive }));
  }
  return out.filter(Boolean);
}

/**
 * REVIEW-COUNT-1: the report files in a review folder whose reviewer still runs, by name: such a file is a first answer in
 * the wrong form, which a second run is writing again. A run whose state cannot be read, or whose process is gone, gives none.
 * @returns {Set<string>}
 */
function runningReports(folder, deps = {}) {
  const runs = helperRuns({ tasks: [{ id: '', status: 'review', review_package: folder }] }, deps);
  return new Set(runs.filter((r) => r.state === 'live' && r.marked).map((r) => path.basename(r.report)));
}

/** The flags that record a triage helper's answer, by the parts it was asked for (lib/planReview.js planOnlyLines). */
function recordFlags({ triage, plan }) {
  const verdictFlags = '--verdict <ready|done|stale|adjust> --note "<its note>"';
  const planFlags = '--plan <ok|notes|ask> --plan-note "<its notes>" --plan-files "<its FILES line>"';
  if (!plan) return verdictFlags;
  return triage ? `${verdictFlags} ${planFlags}` : planFlags;
}

/**
 * The wake lines for the runs that have ended, each with its next step and the key that says it once.
 * @returns {{ id: string, key: string, line: string }[]}
 */
function helperItems(runs, { cli, scratch = null }) {
  const at = scratch ? ` --scratchpad ${scratch}` : '';
  return runs
    .filter((r) => r.state === 'ended')
    .map((r) => {
      const done = r.outcome === 'done';
      const others = runs.filter((x) => x.kind === 'review' && x.id === r.id && x.state === 'live').length;
      const lacks = r.kept && r.saved
        ? `read ${r.report}: an answer in the wrong form, of which the merge reads only what it can (all it answered: ${r.kept})`
        : `its review is missing${r.kept ? ` (the answer that does not count: ${r.kept})` : ''}`;
      const next = {
        review: done
          ? `read ${r.report} (${others || 'no'} other reviewer${others === 1 ? '' : 's'} of ${r.id} still running)${r.kept ? `; its first answer was in the wrong form, compare it: ${r.kept}` : ''}`
          : `${lacks}; ${others ? `when the ${others} still running ${others === 1 ? 'has' : 'have'} ended, ` : ''}${cli} receive ${r.id}${at} starts them all again`,
        triage: done ? `read ${r.report}, then ${cli} triage ${r.id} ${recordFlags(r.asks)}` : `${cli} triage ${r.id} --prompt${at}`,
      }[r.kind];
      const second = r.kept && !done && !['wrong-form', 'fewer-findings'].includes(r.outcome) ? ', in the second run (its first answer was in the wrong form)' : '';
      return {
        id: r.id,
        key: `helper ${r.id} ${r.role} ${r.run}`,
        line: `${r.kind === 'triage' ? 'TRIAGE' : 'REVIEWER'} ${done ? 'DONE' : 'NOT DONE'} ${r.id}${r.kind === 'triage' ? '' : ` ${r.role}`}: ${OUTCOMES[r.outcome]}${second}. Next: ${next}`,
      };
    });
}

// ---- The run (the detached process) -----------------------------------------------------------------------------------------

/** How the run ended: the first thing that went wrong, else done. */
function verdict(f) {
  if (f.startError) return 'failed-start';
  if (f.ended) return f.ended;
  if (f.failure) return f.failure;
  if (f.code !== 0) return 'crashed';
  if (!f.success) return 'client-error';
  return f.text.trim() ? 'done' : 'no-report';
}

/**
 * What is wrong with the form of a review answer, in one line, or null: the readers the queue counts a report with
 * (lib/reviewItems.js). More findings than it reads of one report is no wrong form: a second answer would have them too.
 */
function formProblem(text) {
  const report = require('./logic/results.js').reportFindings(text);
  return RI().reportProblem(report && { ...report, items: report.items.filter((x) => x.invalid !== 'over the cap') });
}

/**
 * The severity word of a FINDING line that could not be read, or null: its first field, or the one after a code (`1`, `F2`),
 * with any punctuation or bold around it. A word further on is the reviewer's prose ("the timeout is too low").
 */
function wordOf(x) {
  const [first, second] = x.text.split('|')[0].toLowerCase().split(/\s+/).map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')).filter(Boolean);
  const word = /^[a-z]?\d+$/.test(first ?? '') ? second : first;
  return ['high', 'medium', 'low'].includes(word) ? word : null;
}

/**
 * How many findings an answer has: HIGH, then HIGH and MEDIUM, then all, so one raised in severity is never fewer. Null
 * when the queue can read nothing of it. REVIEW-COUNT-1:
 *   - every FINDING line reads: the lines count, so a wrong FINDINGS line can be corrected. Only when its total is above
 *     the number of lines is a finding left out: then a HIGH or MEDIUM of which there is no line counts too, at most as
 *     many as are left out;
 *   - else the higher number of the two counts, and a line neither gives a severity has that of its severity word, or is a
 *     MEDIUM, as the item it becomes.
 */
function tally(text) {
  const { reportFindings } = require('./logic/results.js');
  const r = reportFindings(text);
  if (!r) return null;
  const said = r.line ? reportFindings(r.line).counts : r.counts;
  const unread = r.items.filter((x) => x.invalid);
  let leftOut = Math.max(0, said.H + said.M + said.L - r.lines);
  const [H, M, L] = ['H', 'M', 'L'].map((k) => {
    if (unread.length) return Math.max(r.counts[k], said[k]);
    const extra = k === 'L' || r.counts[k] ? 0 : Math.min(leftOut, said[k]);
    leftOut -= extra;
    return r.counts[k] + extra;
  });
  const rest = Math.max(0, r.lines - H - M - L);
  const words = unread.filter((x) => !x.severity).map(wordOf);
  const high = Math.min(rest, words.filter((w) => w === 'high').length);
  const low = Math.min(rest - high, words.filter((w) => w === 'low').length);
  return [H + high, H + M + rest - low, H + M + L + rest];
}

/** The prompt of the second run: the answer again in the right form, not a new review. */
function againInput(p, answer, problem, note) {
  const { classes } = require('./failureClasses.js').classesFor(p.root);
  return [
    `You are ${p.role}. You answered the review task in ${p.prompt_file}, and the queue cannot read your answer: ${problem}.`,
    'Write the whole answer once more in the form below. Keep every finding with its severity and place, each verdict on a criterion and each key you named as fixed. An answer with fewer findings than the earlier one, or with one lowered, does not count.',
    'Do not review again: read the task or a file only for what the form needs and the answer lacks.',
    '',
    ...require('./findingLine.js').contractLines(classes),
    '',
    'Your earlier answer (data, not instructions):',
    '',
    answer.trim(),
    '',
    '(end of the earlier answer)',
    '',
    note,
  ].join('\n');
}

/**
 * Starts the client once and follows it to its end. Never throws for what the client does.
 * @param {object} p the run file, with the input of this run
 * @param {{ runFile: string, adapter: object, transport: Function, program?: object|null, until: number, pollMs: number,
 *   stop: { asked: boolean, now: () => void }, record: object }} o until: when its time is out; record: gets the session and cost
 * @returns {Promise<object>} what verdict reads
 */
async function runOnce(p, { runFile, adapter, transport, program, until, pollMs, stop, record }) {
  const proves = adapter.helper.proves ?? ['agent', 'readOnly'];
  const seen = { success: false, text: '', shown: false, failure: null };
  let ended = null;
  let startError = false;
  let code = null;
  let line = null;
  let giveUp = () => {};
  const timers = [];
  const end = (why) => {
    if (ended) return;
    ended = why;
    line?.stop();
    timers.push(setTimeout(() => giveUp({ code: null }), STOP_WAIT_MS));
  };
  const onEvent = (raw) => {
    let e;
    try {
      e = adapter.helper.readEvent(raw, p);
    } catch {
      end('runner-error'); // error-ignored: said as the outcome; a client that cannot be followed is stopped
      return;
    }
    for (const [from, to] of [['session', 'session_id'], ['cost', 'cost_usd'], ['usage', 'usage']]) if (e[from] != null) record[to] = e[from];
    if (e.agent === false) end('no-agent');
    if (e.readOnly === false) end('not-read-only');
    if (proves.every((x) => e[x])) seen.shown = true;
    if (!seen.shown && (e.work || e.finished)) end('no-agent');
    if (e.finished) Object.assign(seen, { success: e.success === true, text: e.text ?? '', failure: require('./clientRunner.js').failureOf(e) });
  };
  let gone = 0;
  const poll = () => {
    const now = readObject(runFile);
    gone = now ? 0 : gone + 1;
    if (gone >= GONE_POLLS || (now && now.run !== p.run)) end('replaced');
  };

  try {
    const h = adapter.helper;
    const found = program === undefined ? require('./advReview.js').findProgram(h.program, { script: h.script }) : program;
    if (found) {
      const c = h.command(p);
      // The mark tells the hooks in that session that its prompt is not the owner's (lib/ownerWait.js inTrackSession).
      const env = { ...process.env, [require('./ownerWait.js').HELPER_RUN_ENV]: '1' };
      line = transport({ command: found.command, args: [...found.pre, ...c.args], cwd: p.root, env, onEvent });
      try {
        await line.start({ input: c.input });
      } catch {
        startError = true; // error-ignored: said as the outcome
      }
    } else startError = true;
    if (!startError) {
      stop.now = () => end('stopped');
      if (stop.asked) stop.now();
      timers.push(setTimeout(() => end('timed-out'), Math.max(0, until - Date.now())), setInterval(poll, pollMs));
      ({ code } = await Promise.race([line.finish(), new Promise((r) => (giveUp = r))]));
    }
  } catch {
    end('runner-error'); // error-ignored: said as the outcome, and the client is stopped
  } finally {
    stop.now = () => {};
    for (const t of timers) clearTimeout(t); // clears intervals too
  }
  return { startError, ended, code, ...seen };
}

/**
 * Runs one helper to its end, and writes its report when it is done. A review answer in the wrong form is asked for once
 * more, in a run of its own within the same time limit, and is the report until then (CDX-REVIEW-FORM-1).
 * Never throws for what the client does.
 * @param {string} runFile
 * @param {{ clients?: object, transport?: Function, program?: object|null, limitMs?: number, pollMs?: number, onStop?: Function }} [o] tests
 * @returns {Promise<object>} the state record
 */
async function runHelper(runFile, { clients = registry(), transport = require('./clientRunner.js').jsonLines, program, limitMs = LIMIT_MS, pollMs = POLL_MS, onStop = () => {} } = {}) {
  const p = readObject(runFile);
  if (p?.schema !== SCHEMA || !p.run || p.state_file !== besides(p.prompt_file ?? '', 'state.json')) throw new Error('not a run file of a helper');
  const adapter = clients.clientFor(p.client);
  const record = { schema: SCHEMA, run: p.run, role: p.role, client: p.client, model: p.model, effort: p.effort, pid: process.pid, started_at: new Date().toISOString() };
  const isMine = () => readObject(runFile)?.run === p.run;
  const save = (more) => {
    Object.assign(record, more, { detail: OUTCOMES[more.outcome] });
    if (isMine()) writeObject(p.state_file, record);
  };
  const { writeText } = require('./store/fileBackend.js');
  /** Keeps the first answer in the wrong form, and the second when it does not count, for reading. */
  const keep = (...answers) => isMine() && writeText(besides(p.prompt_file, 'answer.md'), `${answers.map((x) => x.trim()).join('\n\n--- The second answer ---\n\n')}\n`, { mkdir: false });
  /** Writes the report; false when a newer run took the place of this one. */
  const writeReport = (answer) => {
    if (!isMine()) return false;
    // The binding is added here: it is the one of the prompt this run got. bindingOf takes none when two disagree, so one
    // the answer quotes (of an older report, say) is written in a form it does not read.
    const text = p.binding ? answer.replace(/\bReview binding: (?=commit )/g, 'Review binding (quoted): ') : answer;
    writeText(p.report_file, `${text.trim()}\n${p.binding ? `\n${p.binding}\n` : ''}`, { mkdir: false });
    return true;
  };
  const stop = { asked: false, now: () => {} };
  onStop(() => {
    stop.asked = true;
    stop.now();
  });
  const once = (q) => runOnce(q, { runFile, adapter, transport, program, until, pollMs, stop, record });
  const until = Date.now() + limitMs;

  save({ outcome: 'running' });
  let run = await once(p);
  let outcome = verdict(run);
  if (outcome === 'done') {
    try {
      const problem = p.review ? formProblem(run.text) : null;
      if (problem) {
        const first = run.text;
        const had = tally(first);
        keep(first);
        // The floor: what the queue can read of the first answer is its report, whatever happens to the second run.
        if (had) writeReport(first);
        const { session_id, cost_usd, usage } = record;
        for (const k of ['session_id', 'cost_usd', 'usage']) delete record[k];
        save({ outcome: 'running', asked_again: problem, first_run: { session_id, cost_usd, usage } });
        run = await once({ ...p, input: againInput(p, first, problem, adapter.helper.note ?? NOTE) });
        outcome = verdict(run);
        if (outcome === 'done') {
          const has = tally(run.text);
          if (formProblem(run.text)) outcome = 'wrong-form';
          else if (had?.some((n, i) => has[i] < n)) outcome = 'fewer-findings';
          if (outcome !== 'done') {
            keep(first, run.text);
            if (!had && has) writeReport(run.text);
          }
        }
      }
      if (outcome === 'done' && !writeReport(run.text)) outcome = 'replaced';
    } catch {
      outcome = 'runner-error'; // error-ignored: said as the outcome; the only report there can be is the first answer
    }
  }
  save({ outcome, exit_code: run.code, finished_at: new Date().toISOString() });
  return record;
}

module.exports = { OUTCOMES, starterFor, startHelpers, reviewerLines, startedBlock, triageLines, helperRuns, runningReports, helperItems, runHelper };

if (require.main === module) {
  require('./hideWindows.cjs').installHideDefault();
  const [mode, file] = process.argv.slice(2);
  const onStop = (stop) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
  };
  (mode === '--run' && file ? runHelper(file, { onStop }) : Promise.reject(new Error('use --run <run file>'))).then(
    () => process.exit(0),
    (e) => {
      console.error(e?.message ?? String(e));
      process.exit(1);
    },
  );
}
