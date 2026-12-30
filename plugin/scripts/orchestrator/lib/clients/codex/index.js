// =============================================================
// clients/codex/index.js: the Codex CLI adapter (CX-0b; SELF-CODEX-1: builder and reviewer). It builds the commands and
// reads the events; it never starts a process (./wake.js does, for `ravenseat open-codex` and the wake message: CDX-WAKE-1).
//
// A builder is `codex exec` with full access and no approval prompts in the task's worktree (owner 27.12: no more limits than a
// Claude Code builder has). lib/clientRunner.js starts it through `builder`, with the mission on stdin; `ravenseat pick <id>`
// prints the same run as a command that names the mission file (dispatch). A reviewer or triage helper is `codex exec` with the
// read-only sandbox in the main checkout, started by lib/reviewerStart.js through `helper`; its final message is the review.
// Where that sandbox does not start it runs without it (CDX-REVIEW-SANDBOX-1: helper.accessFor, lib/__tests__/codexReviewSandbox.test.ts).
// Every run is a process of its own, never an agent of the orchestrator's session (agentOf in lib/clients/index.js is empty).
//
// The report starts with the RESULT line. For a printed command codex writes the final message to the report file
// (--output-last-message), where receive finds it. CLW-1: `pick` reserves an attempt for the run, so the line names the attempt and its base, the report path is
// the attempt's own (<scratch>/<id>/a<N>/track-result.md, d.report_file), and the prompt asks for attempt=<id> on the
// RESULT line; receive refuses a RESULT line that names another attempt, and reruns the gates as for any track.
//
// The flags come from ./facts.js, checked against `codex exec --help` of the version in SOURCE.checkedAgainstHelp there.
// Every adapter exports the contract in lib/clients/index.js; lib/__tests__/clientContract.test.ts checks this one too.
// Tested in lib/__tests__/clientCodex.test.ts.
//
// CX-INT-1 added (the registry and the flow above are unchanged): createConnection, an overlay that names the host, the
// worker and the source client of old data over the registry (build plan B1), and readiness, what is still unverified.
// The hook codec (./hooks.js, ./policy.js, ./policyCodex.js, ./patchPaths.js, ./bridge.cjs, ./setupPlan.js) and the exec
// event reader (./events.js) sit next to this file, not in its exports, so capabilities.hooks stays false and the registry
// never loads them. The hooks run in a Codex session once the owner has run `ravenseat setup --client codex --apply`
// (./setupApply.js, CDX-HOST-1); not tried in a real one yet. Tested in lib/__tests__/clientCodexConnection.test.ts.
// CLIENT-EVENTS-1: readOutput reads a launched run's output file through ./events.js (loaded on first use); receive
// calls it through lib/trackActivity.js outputResult. Tested in lib/__tests__/clientEvents.test.ts.
// =============================================================
'use strict';

const { FLAGS, EFFORTS, SOURCE } = require('./facts.js');
const M = require('./mission.js');

/**
 * What Codex gives the queue in this adapter, as data:
 *   sandbox           false: a builder has full access, so no sandbox stands between it and the machine or the network
 *   resume            false: a fix round is a new run; `codex exec resume` is not used until it is checked
 *   usage             false: token use is not read (no price source chosen); cost shows as not measured
 *   hooks             false: the queue does not count on its hooks in a Codex run (the owner installs them, ./setupApply.js)
 *   cloud             false: ravenseat cloud starts Claude Code sessions only
 *   structuredOutput  false: a builder's report is the final message as text, with a RESULT line (a reviewer's answer has a
 *                     schema, see helper)
 */
const capabilities = Object.freeze({
  sandbox: false,
  resume: false,
  usage: false,
  hooks: false,
  cloud: false,
  structuredOutput: false,
});

/**
 * One argument quoted the same way for bash and PowerShell: plain when it has only safe characters, in single quotes
 * otherwise (both shells take a single-quoted text literally). A backslash is never plain (fix round 1, M1): bash drops
 * an unquoted one, so C:\x\y.md is quoted. null when it holds a single quote, one of the curly single quotes PowerShell
 * also ends a quote at (U+2018 to U+201B), or a line break, which no one form quotes for both; the caller then prints the
 * argument list instead. cmd is not a target: it takes single quotes as text and `<` as a redirect, so the printed line
 * says "bash or PowerShell, not cmd".
 */
function quoteArg(s) {
  const t = String(s);
  if (/^[A-Za-z0-9_\-.,/:=@+]+$/.test(t)) return t;
  if (/['\u2018-\u201B\r\n]/.test(t)) return null;
  return `'${t}'`;
}

/** The shells the printed line is quoted for. */
const SHELLS = '(bash or PowerShell, not cmd)';

/** The command as one line, or null when an argument cannot be quoted for both shells. */
function commandLine(bin, args) {
  const q = args.map(quoteArg);
  return q.includes(null) ? null : [bin, ...q].join(' ');
}

/**
 * The worktree and the report file for a descriptor. The worktree is the descriptor's, else the one `pick` names
 * (.claude/worktrees/queue-<id>); the report is the attempt's own (d.report_file, CLW-1: <scratch>/<id>/a<N>/
 * track-result.md, where receive reads only that attempt's report), else <scratch>/<track>/track-result.md, next to the
 * mission file, with the mission file's own separator.
 */
function places(d) {
  const worktree = d.worktree ?? `.claude/worktrees/queue-${d.task_id}`;
  const prompt = d.prompt_file ?? null;
  const sep = prompt && prompt.includes('\\') && !prompt.includes('/') ? '\\' : '/';
  const cut = prompt ? Math.max(prompt.lastIndexOf('/'), prompt.lastIndexOf('\\')) : -1;
  const scratch = cut > 0 ? prompt.slice(0, cut) : '<scratch>';
  const own = typeof d.report_file === 'string' && d.report_file.trim() ? d.report_file : null;
  return { worktree, report: own ?? [scratch, d.track_id, 'track-result.md'].join(sep) };
}

/**
 * An attempt id and a base commit as the queue writes them (a<N>, hex). CLW-1 review L3: one rule with the Antigravity
 * adapter (antigravity/index.js attemptLines): an attempt id that is not a plain word throws, so a run never starts
 * without the attempt= its RESULT line needs; a base that is not plain is left out of the prompt.
 */
const PLAIN_ATTEMPT = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PLAIN_SHA = /^[0-9a-f]{4,64}$/i;

/** The descriptor's attempt and base (CLW-1). No attempt is null; one that is not a plain word throws. */
function attemptOf(d) {
  if (d.attempt_id != null && (typeof d.attempt_id !== 'string' || !PLAIN_ATTEMPT.test(d.attempt_id))) throw new Error('Invalid attempt_id');
  const id = d.attempt_id ?? null;
  const base = typeof d.base_sha === 'string' && PLAIN_SHA.test(d.base_sha) ? d.base_sha : null;
  return { id, base };
}

/**
 * CLW-1: the prompt's attempt sentence. The run names its attempt and base, and the RESULT line carries
 * `attempt=<id>`, so receive can refuse a report from another attempt (lib/logic/attempt.js foreignReports). No quote,
 * dollar or backtick, as for the rest of the prompt. Empty without an attempt.
 */
function attemptSentence(d) {
  const { id, base } = attemptOf(d);
  if (!id) return '';
  const result = new Set(d.expects ?? []).has('result') ? ` Add attempt=${id} to the RESULT line.` : '';
  return `This run is attempt ${id}${base ? ` from base ${base}` : ''}.${result}`;
}

/** The attempt part of a printed line: `attempt a2 from base <sha>; `, or empty. */
function attemptLabel(d) {
  const { id, base } = attemptOf(d);
  return id ? `attempt ${id}${base ? ` from base ${base}` : ''}; ` : '';
}

/**
 * The model to name, or null for the user's own Codex default. The queue's model settings may hold Claude Code's names
 * (models.byClass, an agent file), which Codex would refuse, so those are left out.
 */
const modelOf = (m) => (typeof m === 'string' && m.trim() && !/^inherit$|(?:^|[/.:-])(?:claude|opus|sonnet|haiku|fable)/i.test(m.trim()) ? m.trim() : null);

/** What every run has after its access mode: it never asks, its folder, and the effort and model when Codex knows them. */
function runArgs({ cwd, effort, model }) {
  const level = Object.hasOwn(EFFORTS, String(effort)) ? EFFORTS[effort] : null;
  return [
    FLAGS.config, FLAGS.noApprovals,
    FLAGS.cd, cwd,
    ...(level ? [FLAGS.config, `${FLAGS.effort}=${level}`] : []),
    ...(modelOf(model) ? [FLAGS.model, modelOf(model)] : []),
  ];
}

/** The builder's first line, with its attempt. */
const lead = (d, where) => [M.missionPrompt(d, where), attemptSentence(d)].filter(Boolean).join(' ');

/**
 * The run for a track as a command to print: the program, its argument list, the working directory, the report file,
 * the access mode, and the line to print (null when it cannot be printed safely; print `args` then).
 * @param {ReturnType<typeof import('../../logic/missionDescriptor.js').missionDescriptor>} d
 */
function dispatch(d) {
  const { worktree, report } = places(d);
  const args = [
    FLAGS.exec, FLAGS.sandbox, FLAGS.fullAccess,
    ...runArgs({ cwd: worktree, effort: d.effort, model: d.model }),
    FLAGS.lastMessage, report,
    lead(d, { worktree, report }),
  ];
  return { command: FLAGS.bin, args, cwd: worktree, report, sandbox: FLAGS.fullAccess, line: commandLine(FLAGS.bin, args) };
}

/** What both kinds of run share: the program, what an npm install runs behind the .cmd file on Windows, and its sign-in. */
const PROGRAM = Object.freeze({
  program: FLAGS.bin,
  script: '@openai/codex/bin/codex.js',
  envPass: Object.freeze(['CODEX_HOME', 'CODEX_API_KEY']),
  // Codex's events name no agent, tool list or sandbox, so there is nothing of that kind to wait for (SELF-CORE-1).
  proves: Object.freeze([]),
  readEvent: (raw, p) => require('./events.js').readEvent(raw, p),
});

/**
 * SELF-CODEX-1: Codex started as a command, as a builder (lib/clientRunner.js). The same access as `dispatch`; the
 * mission itself goes on stdin after the first line. `settings` is the folder Codex reads project settings and hooks from:
 * the runner's rule for Claude Code's .claude holds for it too. A mission file that cannot be read throws.
 * No --output-last-message here: it would write a short last message over the report draft-result made. The runner takes the
 * last message (readEvent `text`) as the report only when there is none.
 */
const builder = Object.freeze({
  ...PROGRAM,
  settings: Object.freeze(['.codex']),
  /** @param {object} p the start file (lib/trackLauncher.js buildLaunchPayload) @returns {{ args: string[], input: string }} */
  command(p) {
    const d = { expects: require('../../logic/missionDescriptor.js').EXPECTS, ...p };
    const { worktree, report } = places(d);
    return {
      args: [
        FLAGS.exec, FLAGS.json, FLAGS.sandbox, FLAGS.fullAccess,
        ...runArgs({ cwd: worktree, effort: p.effort, model: p.model }),
        FLAGS.stdin,
      ],
      input: `${lead(d, { worktree, report, inline: true })}\n\n${require('node:fs').readFileSync(p.prompt_file, 'utf8')}`,
    };
  },
});

/** The agent file of a role, the project's own first: its effort, and its text without the frontmatter. Throws for none. */
function roleText(role, { root = '', bare = false } = {}) {
  const path = require('node:path');
  const own = path.join(root, require('../../queueHelpers.js').agentFile(role));
  const shipped = path.resolve(__dirname, '..', '..', '..', '..', '..', 'agents', `${role}.md`);
  for (const file of bare ? [own] : [own, shipped]) {
    let lines;
    try {
      lines = require('node:fs').readFileSync(file, 'utf8').split(/\r?\n/);
    } catch {
      continue; // error-ignored: the next place; none at all throws below
    }
    const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
    return { effort: require('../../helperScan.js').readFrontmatter(lines).keys.effort?.value ?? null, text: lines.slice(end + 1).join('\n').trim() };
  }
  throw new Error(`no instructions for the helper ${role} (${require('../../queueHelpers.js').agentFile(role)})`);
}

/** CDX-REVIEW-FORM-1: said last to a reviewer, since its instructions and task ask for lines. The form: ./review.schema.json. */
const REVIEW_FORM =
  'The form of your last message: one JSON object that follows the schema of this run, also where the text above asks for lines. ' +
  'Ravenseat writes the lines from it (REVIEW BLOCKED when `reviewed` is false, FINDINGS, FINDING, the criteria, FIXED, Unverified, Door, Blast radius), so the rules above for what they say still hold.';

/**
 * A reviewer's JSON answer as the lines the queue reads (lib/findingLine.js contractLines, FIXED in lib/deltaReview.js).
 * Each value is put on one line, so no text in it can add a line of its own. A value that does not fit is written as it is:
 * the reader then says what is wrong. An answer that is not such an object is returned unchanged, to be read as text.
 * REVIEW-BLOCKED-1: `reviewed` false and no finding gives the REVIEW BLOCKED line and no counts, verdicts or FIXED lines,
 * since nothing was read. An answer without the field is read as one that did review.
 */
function reviewText(text) {
  let a;
  try {
    a = JSON.parse(text);
  } catch {
    return text; // error-ignored: no JSON although a schema was given, so it is read as text
  }
  if (!Array.isArray(a?.findings)) return text;
  const one = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const list = (v) => (Array.isArray(v) ? v : []).filter((x) => x != null);
  const counts = { H: 0, M: 0, L: 0 };
  const findings = list(a.findings).map((f) => {
    const severity = one(f.severity);
    counts[severity] = (counts[severity] ?? 0) + 1;
    const file = one(f.file).replaceAll('|', ' ');
    const place = file ? `${file}${Number.isInteger(f.line) && f.line > 0 && !/:\d+$/.test(file) ? `:${f.line}` : ''}` : '-';
    return `FINDING ${severity}${counts[severity]} ${severity} ${one(f.mark)} ${/^[a-z][a-z0-9-]*$/.test(f.class) ? f.class : '-'} @ ${place} | ${one(f.text)}`;
  });
  const [unverified, notes] = [a.unverified, a.notes].map((v) => list(v).map(one).filter(Boolean));
  const unread = unverified.map((u) => `Unverified: ${u}`);
  const other = notes.map((n) => `Note: ${n}`);
  if (a.reviewed === false && !findings.length) return [`REVIEW BLOCKED: ${unverified[0] ?? notes[0] ?? 'it gave no reason'}`, ...unread, ...other].join('\n');
  const previous = list(a.previous).map((p) => ({ key: one(p.key), fixed: p.fixed === true, evidence: one(p.evidence) }));
  // A key that is also said not to be fixed is not named as fixed.
  const open = new Set(previous.filter((p) => !p.fixed).map((p) => p.key.toLowerCase()));
  return [
    `FINDINGS H=${counts.H} M=${counts.M} L=${counts.L}`,
    ...findings,
    ...list(a.criteria).map((c) => one(`${c.id} ${c.status} ${c.evidence}`)),
    // One line per key: a key in a form of its own then spoils no other.
    ...previous.filter((p) => p.fixed && !open.has(p.key.toLowerCase())).map((p) => `FIXED: ${p.key}`),
    ...previous.map((p) => `Checked ${p.key} ${p.fixed ? 'fixed' : 'not fixed'}: ${p.evidence}`),
    ...unread,
    ...(a.door ? [`Door: ${one(a.door)}`] : []),
    ...(a.blast ? [`Blast radius: ${one(a.blast)}`] : []),
    ...other,
  ].join('\n');
}

/**
 * What `codex sandbox` says when Windows does not find the sandbox's own helper program. MEASURED with 0.179.0: an install
 * path that made the path of that program 274 characters gave this, and the same Codex by a short path did not. Only this
 * text drops the sandbox: any other failure can pass by itself, or be the command's own.
 */
const SANDBOX_DOWN = /orchestrator_helper_launch_failed\b.*\(os error 3\)/;
const PROBE_MS = 20_000;
/** The programs without a clear answer in this process, so the reviewers of one command do not each wait for it. */
const unclear = new Set();
/** Which sandbox is chosen, per starter, program and CODEX_HOME in this process: the reviewers of one command ask once. */
const chosen = new WeakMap();

/**
 * CDX-NEWPC-1: the Windows sandbox chosen in Codex, as `codex doctor --json` names it (0.179.0: "disabled", "elevated", or
 * "<redacted>" for the one without Administrator), or null for no clear answer. With "disabled", `codex exec --sandbox
 * read-only` rejects every command, while `codex sandbox` still runs one. No model; about a second. Its exit code is 1 for any warning.
 */
function chosenSandbox(codex, run, key, again) {
  const known = chosen.get(run) ?? new Map();
  if (again || !known.has(key)) {
    let backend = null;
    try {
      backend = JSON.parse(codex(['doctor', '--json']).stdout).checks['sandbox.helpers'].details['sandbox backend'];
    } catch {
      /* error-ignored: no clear answer; a review that could run no command then says it (readNothing) */
    }
    chosen.set(run, known.set(key, typeof backend === 'string' && backend ? backend : null));
  }
  return known.get(key);
}

/**
 * CDX-REVIEW-SANDBOX-1: can a reviewer not use Codex's read-only sandbox here? `why`: "down" (it does not start: a folder is
 * listed through it, with no model), "unchosen" (chosenSandbox), "rejected" (readNothing kept it) or null (use it). "down",
 * "works" and "rejected" are kept per Codex version and path in <data folder>/codex/sandbox.json; "unchosen" is not, and wins over a
 * kept "works". No clear answer is null and is not kept, and `ask` then says where a run may keep "rejected". Nothing is
 * asked outside Windows. Never throws.
 * @param {{ command: string, pre: string[] }|null} program lib/advReview.js findProgram
 * `again` (doctor): a kept fault is asked again, since a remedy can keep the version and the path; no clear answer then
 * leaves it.
 * @param {{ root?: string, env?: NodeJS.ProcessEnv, platform?: string, run?: Function, file?: string, again?: boolean }} [o] platform, run, file: tests
 * @returns {{ why: string|null, ask?: { file: string, key: string } }}
 */
function sandboxDown(program, { root = process.cwd(), env = process.env, platform = process.platform, run = require('node:child_process').spawnSync, file, again = false } = {}) {
  if (!program || platform !== 'win32') return { why: null };
  const at = [program.command, ...program.pre].join(' ');
  let why = null;
  let ask;
  try {
    const own = require('../../outsideEnv.js').outsideEnv({ allowPass: [...PROGRAM.envPass], from: env });
    const codex = (args) => run(program.command, [...program.pre, ...args], { cwd: root, env: own, encoding: 'utf8', input: '', timeout: PROBE_MS, windowsHide: true });
    const v = codex(['--version']);
    const version = v.status === 0 ? String(v.stdout ?? '').trim() : '';
    if (version) {
      const key = `${version} @ ${at}`;
      const kept = file ?? require('node:path').join(require('../../queueConfig.js').dataFolder(), 'codex', 'sandbox.json');
      const answers = readAnswers(kept);
      if (['down', 'rejected'].includes(answers[key])) why = answers[key];
      if (why && !again) return { why };
      const backend = chosenSandbox(codex, run, `${at} @ ${env.CODEX_HOME ?? ''}`, again);
      if (backend === 'disabled') return { why: 'unchosen' };
      if (!backend) ask = { file: kept, key };
      // The test below passes also where every command of a review is rejected, so it does not answer for that.
      if (why === 'rejected' && !backend) return { why };
      if (answers[key] === 'works' || unclear.has(at)) return { why: null, ask };
      const r = codex(['sandbox', FLAGS.config, `sandbox_mode="${FLAGS.readOnly}"`, '--', 'cmd.exe', '/d', '/c', 'dir', '/b']);
      const failed = !r.error && Number.isInteger(r.status) && r.status !== 0;
      const answer = r.status === 0 ? 'works' : failed && SANDBOX_DOWN.test(String(r.stderr ?? '')) ? 'down' : null;
      if (answer) {
        keepAnswer(kept, key, answer);
        return answer === 'down' ? { why: 'down' } : { why: null, ask };
      }
    }
  } catch {
    /* error-ignored: no clear answer, so the sandbox is used as before */
  }
  if (!why) unclear.add(at);
  return { why, ask };
}

/** Keeps one answer beside the others. */
function keepAnswer(file, key, answer) {
  try {
    require('../../store/fileBackend.js').writeJson(file, { answers: { ...readAnswers(file), [key]: answer } });
  } catch {
    /* error-ignored: the answer still holds; the next command asks again */
  }
}

/** The kept answers of sandboxDown. None, or a file that cannot be read, is asked again. */
function readAnswers(file) {
  try {
    return { ...require('../../stateFile.js').parseJson(require('node:fs').readFileSync(file, 'utf8')).answers };
  } catch {
    return {}; // error-ignored: the probe then runs and writes the file anew
  }
}

/** For a text that is the same whatever the reason is (openReviewNote). */
const DOWN_HERE = 'does not start here (no sandbox has been chosen in Codex, or the install path of Codex is too long; ravenseat doctor says which)';
const CHOOSE = 'choose one in Codex, which asks "Set up the Codex agent sandbox" when it starts';
/** Per `why` of sandboxDown: the reason in a start line and a report, and doctor's words with what helps. */
const WHY = Object.freeze({
  down: {
    since: 'that sandbox does not start here (Windows does not find its helper program, most likely because the install path of Codex is too long)',
    fault: 'its read-only sandbox does not start here (Windows does not find its helper program, most likely because the install path of Codex is too long), so a Codex reviewer runs without it. What helps: install Codex in a folder with a shorter path. After any other remedy run doctor again: it tests the sandbox anew, and reviewers then use it',
  },
  unchosen: {
    since: `no sandbox has been chosen in Codex here (Codex then rejects every command of a reviewer in it; the other way is to ${CHOOSE})`,
    fault: `no sandbox has been chosen in Codex here, and Codex then rejects every command of a reviewer in its read-only sandbox, so a Codex reviewer runs without it. What helps: ${CHOOSE}. Reviewers then use it`,
  },
  rejected: {
    since: `Codex rejected every command of an earlier run in it (most likely no sandbox has been chosen in Codex; the other way is to ${CHOOSE}, and then to run ravenseat doctor)`,
    fault: `Codex rejected every command of an earlier review in its read-only sandbox, most likely because no sandbox has been chosen in Codex, so a Codex reviewer runs without it. What helps: ${CHOOSE}, and then run doctor again`,
  },
});
/** What a run file has for a run without the sandbox (helper.accessFor). */
const openAccess = (why) => ({
  access: FLAGS.fullAccess,
  note: 'You run as a command with full access and no sandbox, and you are here to read only: use the shell to read and search files and to ask git, and change nothing, in no folder. Your last message is your whole answer.',
  unsandboxed: `without Codex's read-only sandbox, since ${WHY[why].since}`,
});

/** For doctor: the sandbox fault and what helps, in one line, or null. `o`: sandboxDown's, and `probe` for tests. */
function sandboxFault({ env = process.env, platform, probe } = {}) {
  const program = require('../../advReview.js').findProgram(PROGRAM.program, { script: PROGRAM.script, env, platform });
  const { why } = sandboxDown(program, { env, ...(platform ? { platform } : {}), ...probe, again: true });
  return why && WHY[why].fault;
}

/**
 * CDX-NEWPC-1: has this helper asked for a command, and none was run? Codex's stream (0.179.0) has a rejected command only as its
 * `tool_call`, with no reason; one that ran is a `command_execution` too. Kept in `p`, so the second run of a review, a copy
 * of `p`, knows that the first one did read.
 */
function readNothing(raw, p) {
  const item = raw?.type === 'item.completed' ? raw.item : null;
  if (item?.type === 'tool_call' && /exec|shell/.test(item.tool)) p.asked_command = true;
  if (['command_execution', 'mcp_tool_call'].includes(item?.type)) p.ran_command = true;
  return p.asked_command === true && !p.ran_command;
}

/**
 * SELF-CODEX-1: Codex started as a command, as a reviewer or the triage helper (lib/reviewerStart.js). It only reads: the
 * sandbox stops a write. Codex has no named agents, so the role's agent file goes first on stdin, before the prompt.
 * `note` is what lib/reviewerStart.js tells the helper about its tools. A reviewer (`p.review`) answers in the form of
 * ./review.schema.json, and readEvent gives its answer as lines; triage answers in text.
 * CDX-REVIEW-SANDBOX-1: where the sandbox does not start no command in it runs, so the reviewer could read nothing. It then
 * has a builder's access and is told to change nothing (owner 27.12); accessFor gives the run file what differs.
 * CDX-NEWPC-1: the same where no sandbox has been chosen in Codex. When Codex does not say which one is, a run that could run no
 * command says it: readEvent keeps that answer and changes the run, and lib/reviewerStart.js asks a blocked review once more.
 */
const helper = Object.freeze({
  ...PROGRAM,
  note: 'You run as a command in a read-only sandbox: use the shell to read and search files and to ask git, and change nothing. Your last message is your whole answer.',
  /**
   * What the run file has when the sandbox cannot be used, else {}: `access`, the `note` in place of the one above, and
   * `unsandboxed`, how it ran and why, for the start lines and the report. With no clear answer `sandbox_answer`: where readEvent keeps it.
   */
  accessFor(program, o) {
    const { why, ask } = sandboxDown(program, o);
    return why ? openAccess(why) : ask ? { sandbox_answer: ask } : {};
  },
  /** The role's instructions, with the effort of its agent file. The model there is Claude Code's, so it is not used. */
  settings(x) {
    const own = roleText(x.role, x);
    return { agent: x.role, model: modelOf(x.model), effort: x.effort ?? own.effort, instructions: own.text };
  },
  /** @param {object} p the run file (lib/reviewerStart.js) @returns {{ args: string[], input: string }} */
  command(p) {
    return {
      args: [
        FLAGS.exec, FLAGS.json, FLAGS.sandbox, p.access === FLAGS.fullAccess ? FLAGS.fullAccess : FLAGS.readOnly,
        ...runArgs({ cwd: p.root, effort: p.effort, model: p.model }),
        ...(p.review ? [FLAGS.outputSchema, require.resolve('./review.schema.json')] : []),
        FLAGS.stdin,
      ],
      input: `Your role is ${p.role}. Its instructions come first and your task after them. Where they name the tools Read, Grep, Glob or Bash, use your shell.\n\n${p.instructions}\n\n---\n\n${p.input}${p.review ? `\n\n${REVIEW_FORM}` : ''}`,
    };
  },
  readEvent(raw, p) {
    const e = PROGRAM.readEvent(raw, p);
    const nothing = readNothing(raw, p);
    if (!e.finished) return e;
    if (nothing && e.success && p.sandbox_answer) {
      const { file, key } = p.sandbox_answer;
      keepAnswer(file, key, 'rejected');
      const open = openAccess('rejected');
      Object.assign(p, open, { input: p.input.replace(helper.note, () => open.note), sandbox_answer: undefined });
    }
    if (!p.review) return e;
    const text = reviewText(e.text);
    // An answer that says it reviewed is not believed: it read neither the change nor its own task.
    return { ...e, text: nothing && e.success && !/^REVIEW BLOCKED\b/.test(text) ? 'REVIEW BLOCKED: no command it tried was run, so it read nothing' : text };
  },
});

/**
 * ADV-REVIEW-1 (lib/advReview.js): may the adversarial review send code here, and the run it starts by itself: read-only,
 * as an argument list. Whether Codex is installed and signed in shows when it runs. --skip-git-repo-check (in `codex exec
 * --help`, codex-cli 0.179.0): `cwd` is the package folder, which is outside a repo when the data folder is.
 * cli/advReview.mjs exec marks the run as a helper (RAVENSEAT_HELPER_RUN), so a Codex with Ravenseat's hooks does not judge it
 * as the orchestrator (./policyCodex.js).
 * `script`: what an npm install runs behind the .cmd file on Windows. `envPass`: the names it needs on top of the basic
 * environment (lib/outsideEnv.js): where its sign-in is, or the key that stands in for it. `reviewNote`: what
 * `xreview now` says when it starts this agent. `reviewModel`: the model such a run really gets for the one in the route, null
 * for Codex's own default, so the review never names a model that was not used.
 * CDX-XREVIEW-SANDBOX-1: `access` and `note` are helper.accessFor's (owner 27.12): where the sandbox does not start this run has
 * full access too and is told to change nothing, and `openReviewNote` stands in place of `reviewNote`.
 */
const reviewReady = () => ({ ok: true, reason: null });
const reviewNote = 'the code is sent to OpenAI. The read-only sandbox can also read other files on this machine, .env files and privatePaths too.';
const openReviewNote = `the code is sent to OpenAI. It runs without Codex's read-only sandbox, since that sandbox ${DOWN_HERE}. It is told to change nothing, but nothing stops it from writing, and it can also read other files on this machine, .env files and privatePaths too.`;
/**
 * XREVIEW-OTHER-MODEL-1: the effort this run is given: medium when the user's own config.toml asks for less or says nothing,
 * else null, so a higher one stays. The active profile's value comes before the top one, as in Codex.
 */
function reviewEffort({ env = process.env, read = (file) => require('node:fs').readFileSync(file, 'utf8') } = {}) {
  const path = require('node:path');
  const { HOOKS } = require('./facts.js');
  let text = '';
  try {
    text = read(path.join(env[HOOKS.homeEnv] || path.join(require('node:os').homedir(), HOOKS.homeDir), 'config.toml'));
  } catch {
    // error-ignored: no config, so nothing in it asks for more
  }
  const [top, ...tables] = text.split(/^[ \t]*(?=\[)/m);
  const value = (part, key) => new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*["']([^"']*)["']`, 'm').exec(part ?? '')?.[1] ?? null;
  const profile = value(top.startsWith('[') ? '' : top, 'profile');
  const own = profile && tables.find((t) => t.split(/\r?\n/, 1)[0].replace(/["'\s]/g, '').startsWith(`[profiles.${profile}]`));
  const now = value(own || '', FLAGS.effort) ?? value(top.startsWith('[') ? '' : top, FLAGS.effort);
  return now && !['none', 'minimal', 'low'].includes(now) ? null : EFFORTS.medium;
}
const reviewRun = ({ cwd, report, prompt, model, access, note, effort = reviewEffort() }) => ({
  command: FLAGS.bin,
  script: PROGRAM.script,
  envPass: [...PROGRAM.envPass],
  args: [
    FLAGS.exec, FLAGS.sandbox, access === FLAGS.fullAccess ? FLAGS.fullAccess : FLAGS.readOnly, '--skip-git-repo-check', FLAGS.cd, cwd,
    ...(effort ? [FLAGS.config, `${FLAGS.effort}=${effort}`] : []),
    ...(modelOf(model) ? [FLAGS.model, modelOf(model)] : []), FLAGS.lastMessage, report, note ? `${prompt}\n\n${note}` : prompt,
  ],
});

/** The printed command, or the argument list when one argument cannot be quoted for both shells. */
function printable(x) {
  return x.line ?? `${x.command} with the arguments ${JSON.stringify(x.args)}`;
}

/** The queue-fill.json entry: the neutral fields and the command. */
function fillEntry(d) {
  const r = require('../../logic/missionDescriptor.js').fillRecord(d);
  return { ...r, client: 'codex', command: printable(dispatch(d)) };
}

/** The agent part of a track line. */
function agentLabel() {
  return 'client=codex (its own codex run, full access)';
}

/** The line `pick` prints for a Codex task: the command that runs it. */
function startLine(d) {
  return `Codex, one command (${attemptLabel(d)}full access; a run of its own, not an agent of this session) ${SHELLS}: ${printable(dispatch(d))}`;
}

/** A fix round: a new run with the round's mission (no resume here). */
function resumeLine(d) {
  const label = attemptLabel(d);
  return `Codex takes each round as a new run; start ${d.track_id}${label ? ` (${label.slice(0, -2)})` : ''} with this command ${SHELLS}: ${printable(dispatch(d))}`;
}

/**
 * A helper as the core hands it over (HN-4, neutral descriptor): `role` (or the older `subagent_type`) and the prompt
 * file, no command. A track from dispatch always has a command.
 */
const isHelper = (x) => Boolean(x) && typeof x === 'object' && !('command' in x) && typeof (x.role ?? x.subagent_type) === 'string';

/** The header when a Codex session hosts the orchestrator and starts helpers (reviewers, triage). Unverified shape (HN-9). */
const HELPER_HEADER = 'Start these helpers in the SAME turn (Codex host):';

/** One helper line: the role, a model when one is set, and the message (or the prompt file whose content is the message). */
function helperLine(x) {
  const model = x.model ? ` · model=${x.model}` : '';
  return `  role=${x.role ?? x.subagent_type}${model} · message: ${x.message ? x.message : `the content of ${x.prompt}`}`;
}

/**
 * The commands for one turn: one block of runs, each a process of its own. Helpers (a Codex host's reviewers and
 * triage, HN-4) get a block of their own under HELPER_HEADER.
 */
function sameTurnBlock(list) {
  if (!list?.length) return [];
  const helpers = list.filter(isHelper);
  const tracks = list.filter((x) => !isHelper(x));
  return [
    ...(tracks.length ? ['Start each of these commands in the SAME turn (Codex, full access; each is a run of its own):', ...tracks.map((x) => `  ${printable(x)}`)] : []),
    ...(helpers.length ? [HELPER_HEADER, ...helpers.map(helperLine)] : []),
  ];
}

/**
 * Is this one of the lines sameTurnBlock prints (HN-4)? `helper: true` asks for a helper line only (what autonomy lifts
 * after receive); without it a track command line counts too.
 */
function isDispatchLine(line, { helper = false } = {}) {
  const l = String(line ?? '');
  if (/^ {2}role=\S+ .*· message: /.test(l)) return true;
  // A track line is the exact command dispatch prints (`  codex exec --sandbox danger-full-access ...`), not any line naming codex.
  return !helper && l.startsWith(`  ${FLAGS.bin} ${FLAGS.exec} ${FLAGS.sandbox} ${FLAGS.fullAccess} `);
}

/** How a running Codex track is told something: it has no message tool here, so by hand in its own session. */
function relayWord() {
  return 'a message you paste into its Codex session';
}

/** CDX-WAKE-1: the wake-up of the session this command runs in, for cli/wait.mjs: { ok, why, send, watch } (./wake.js). */
const wake = (env) => {
  const W = require('./wake.js');
  return W.wakeFor(W.wakeEnv(env));
};

/**
 * HN-5: how a Codex host waits for `ravenseat wait` (cli/wait.mjs). In a session started with `ravenseat open-codex` (`wake.ok`) the
 * turn ends and a message starts the next one (CDX-WAKE-1, seen in the live round: readiness.automaticWakeupVerified). In any
 * other one Codex promises no wake-up when a command ends, so the session keeps its turn open. ./ORCHESTRATOR.md says the same.
 * @param {{ command: string, wake?: { ok: boolean, why: string|null }|null }} ctx
 * @returns {string[]}
 */
function wakeLines({ command, wake: w = null }) {
  if (w?.ok)
    return [
      `Wakeup: leave ${command} running and end the turn. When it ends, one message starts a new turn: run ravenseat pulse-check then, do what it lists and start ${command} again. ` +
        'It woke an idle terminal twice on 27 December 2026, with codex-cli 0.179.0 on Windows.',
    ];
  return [
    'Wakeup: Codex promises none when a command ends (from its docs, not tried in a real run), so the session waits in short steps: ' +
      `keep the turn open, run ${command}, and wait on it with empty polls of at most five minutes each. When it ends, run ravenseat pulse-check. ` +
      'Do not build on codex queue --resume: it exits 0 also when it resumed nothing, so its exit code proves nothing.' +
      (w?.why ? ` No wake message here: ${w.why}.` : ''),
  ];
}

/**
 * HN-5: how a Codex host runs the rescue pulse (cli/rescuePulse.mjs). No Codex schedule is known (not tried in a real
 * run), so the prompt is run by hand at each interval.
 * @param {{ prompt: string }} l lib/rescuePulse.js loopLines
 * @returns {{ start: string[], stop: string }}
 */
function scheduleLines(l) {
  return {
    start: [
      'No recurring schedule is known for a Codex host (not tried in a real run). Run this prompt in the orchestrator session at each interval:',
      `  ${l.prompt}`,
    ],
    stop: 'stop running the prompt (no Codex schedule is known)',
  };
}

/**
 * What is verified on a real Codex (build plan A1 to A5); every flag turns true only after a recorded probe.
 *   hookBridgeRegistered     setup --client codex --apply registers ./bridge.cjs; no real Codex has run it yet
 *   hookPayloadVerified      the payload and answer shapes in ./hooks.js are read from docs, not seen
 *   nativeExecutionVerified  a Codex host starting an agent in a given worktree (A1) is not tried
 *   execEventsVerified       true (CXW-2): the `codex exec --json` stream ./events.js reads matched one real read-only
 *                            turn of codex-cli 0.179.0, recorded in tests/fixtures/clients/codex/exec-json-0.179.0-ok.jsonl;
 *                            the success path only (no turn.failed or error stream recorded yet)
 *   automaticWakeupVerified  false on purpose: the message ./wake.js sends woke an idle terminal in the live round (SELF-LIVE-CODEX),
 *                            but only a session of `ravenseat open-codex` gets it, and with true `ravenseat wait` prints no
 *                            wakeLines, which every other Codex session needs
 */
const readiness = Object.freeze({
  hookBridgeRegistered: false,
  hookPayloadVerified: false,
  nativeExecutionVerified: false,
  execEventsVerified: true,
  automaticWakeupVerified: false,
});

/**
 * A connection overlay over the existing registry (from the prototype's index.js, read line by line). It never changes
 * the registry: it only says which client hosts the run, which one a task runs on, and which one wrote old data.
 *   host()          the host client (default: this adapter's id)
 *   worker(id)      the client a task runs on; a task without a client runs on the host
 *   source(id)      the client a log row or task came from; data without a client is the registry's default client,
 *                   whatever the host is, so old data keeps its meaning
 *   dispatch(d)     the worker's dispatch for a descriptor
 *   handleHook(raw, options)  ./hooks.js evaluate; loaded on first use
 * An unknown client id throws (registry.clientFor).
 * @param {{ registry: { clientFor: Function }, host?: string }} opts
 */
function createConnection({ registry, host = 'codex' } = {}) {
  if (typeof registry?.clientFor !== 'function') throw new Error('The existing client registry is required');
  const hostId = registry.clientFor(host).id;
  const worker = (id) => registry.clientFor(id == null || id === '' ? hostId : id);
  return Object.freeze({
    host: () => registry.clientFor(hostId),
    worker,
    source: (id) => registry.clientFor(id),
    dispatch: (descriptor) => worker(descriptor?.client).dispatch(descriptor),
    handleHook: (raw, options) => require('./hooks.js').evaluate(raw, options),
  });
}

/**
 * CLIENT-EVENTS-1: what a launched run's output file (the `codex exec --json` stream, lib/clientLaunch.js
 * withOutputFile) says, through ./events.js. Codex has no soft-deny event: a `turn.failed`, or an `error`
 * with no `turn.completed` after it, is the run's own word that it failed, also when the process exits 0: the `failure`. So is a
 * turn that ended without a final message (SELF-CODEX-1): there is no report then. `usage` comes from
 * turn.completed (null when the stream has none: not measured). The state is as the stream left it (no finish(): the
 * queue does not know the exit code of a launched run).
 * @param {string} text the output file's content
 * @param {{ attemptId?: string }} [o]
 * @returns {{ client: string, state: string, denials: string[], failure: string|null, usage: object|null, lines: number,
 *   bad: number, firstError: string|null }}
 */
function readOutput(text, { attemptId = 'a0' } = {}) {
  const EV = require('./events.js');
  const r = require('../../clientLaunch.js').foldEvents(EV, text, attemptId);
  const s = r.state;
  const silent = s.state === 'completed' && !EV.hasMessage(s);
  return {
    client: 'codex',
    state: s.state,
    denials: [],
    failure: s.state === 'failed' ? (s.error ?? 'Codex reported an error') : silent ? EV.NO_MESSAGE : null,
    usage: s.usage ?? null,
    lines: r.lines,
    bad: r.bad,
    firstError: r.firstError,
  };
}

/** The commands in the user's Codex hook file that run Ravenseat's bridge. */
function bridgeCommands({ env, home }) {
  const fs = require('node:fs');
  const file = require('node:path').join(require('./setupApply.js').codexHome({ env, home }), require('./facts.js').HOOKS.file);
  if (!fs.existsSync(file)) return [];
  const list = (x) => (Array.isArray(x) ? x : []);
  return Object.values(require('../../stateFile.js').parseJson(fs.readFileSync(file, 'utf8'))?.hooks ?? {})
    .flatMap(list)
    .flatMap((group) => list(group?.hooks))
    .map((h) => String(h?.command ?? ''))
    .filter((c) => c.replace(/\\+/g, '/').includes('/clients/codex/bridge.cjs'));
}

/**
 * Does the user's Codex hook file run Ravenseat's bridge? On Windows a line that starts with a quoted path is a text in
 * PowerShell and starts nothing (./setupPlan.js buildHookPlan), so one such line means the guards are not set up.
 */
function hooksSetUp({ env, home, platform = process.platform }) {
  const commands = bridgeCommands({ env, home });
  return commands.length > 0 && !(platform === 'win32' && commands.some((c) => /^\s*["']/.test(c)));
}

module.exports = {
  id: 'codex',
  builder,
  helper,
  sandboxFault,
  hooksSetUp,
  get events() {
    return require('./events.js');
  },
  capabilities,
  facts: SOURCE,
  dispatch,
  fillEntry,
  agentLabel,
  startLine,
  resumeLine,
  sameTurnBlock,
  dispatchHeader: HELPER_HEADER,
  isDispatchLine,
  relayWord,
  wake,
  wakeLines,
  scheduleLines,
  missionAddendum: M.missionAddendum,
  missionPrompt: M.missionPrompt,
  quoteArg,
  readiness,
  createConnection,
  readOutput,
  quota: (o) => require('./quota.js').read(o),
  reviewReady,
  reviewNote,
  openReviewNote,
  reviewModel: modelOf,
  reviewRun,
  reviewEffort,
};
