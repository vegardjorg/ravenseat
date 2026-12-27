// =============================================================
// gatePrecheck.js: the precheck before the full gate run (`ravenseat gates --precheck`, gates.mjs).
//
// WHY: a track that only learns about a red error after a long full gate run has spent many minutes (and tokens) on
// waiting. The precheck runs the cheapest checks first, in a fixed order, only on what the track changed, and STOPS at
// the first red one. A red error should show up in 3 to 5 minutes. Only a green precheck goes on: K and U to targeted
// tests and delivery (receive is the single quick gate run), D and D+ to `--full`.
//
// The checks come from `gates.precheck` in queue.config.json. Each element is a shell command (string) or an object
// { name?, command, files?, budgetSec? }:
//   {changed}  is replaced by the relevant changed files (quoted, separated by spaces), in one command
//   {file}     runs the command once per relevant changed file (e.g. `node --check {file}`)
//   files      path patterns (as for the helpers: "*.ts" = that file name anywhere, "src/" = the folder, "**" = any
//              folders); the relevant files are the changed files that match. Without `files` all changed files are.
//   budgetSec  the time budget for the check (default gates.precheckBudgetSec, 120 s). Over budget: TIMEOUT, stop.
// A check is skipped (SKIP) when no changed file is relevant: when it has `files` or a placeholder and nothing matches,
// and always when nothing at all has changed against the base branch. When no check ran at all (none set, or every
// one skipped) the status is NONE and the final line says OFF or NOTHING RAN, never GREEN (PL-FINDING-21: a project
// with gates.precheck [] printed `PRECHECK GREEN in 0 s` while its lint was red). NONE still exits 0.
// When checks ran green but none of them lints (custom gates.precheck without lint, or the standard checks without a
// local eslint) while code files changed, the result has lint 'not run' and the final line says GREEN ... WITHOUT LINT,
// never a plain GREEN (PRECHECK-LINT-1, PL-FINDING-45). Exit stays 0: nothing that ran is red.
// `gates.precheck` null (the default) = the standard checks the project has (standardChecks): syntax check of changed
// .js/.mjs/.cjs, `tsc --noEmit` when tsconfig.json and a local tsc exist, eslint on the changed files when an eslint
// config and a local eslint exist, and the tests related to the changed files (vitest related / jest
// --findRelatedTests) when a local vitest or jest exists. `[]` turns the precheck off (exit 0, PRECHECK OFF).
// The standard checks use only local tools (node_modules/.bin), so npx never fetches from the network. They are left out
// when the quick gate runs in a container (containerGate): that project's code is not to run on this machine.
//
// Pure logic: the caller (gates.mjs) gives the changed files, an `exists` function and a `run` function, so the order,
// the stop, the expansion, the skips and the budget are tested without real long runs (lib/__tests__/gatePrecheck.test.ts).
// =============================================================
'use strict';

const { matchesAny } = require('./queueHelpers.js');
const { withoutColors, normalizePath } = require('./orchestratorHelp.js');

/** The default time budget per check (seconds), when neither the check nor gates.precheckBudgetSec says otherwise. */
const BUDGET_SEC = 120;
/** At most this many error lines per red check in the output. */
const ERROR_LINES = 12;

const JS_FILES = ['*.js', '*.mjs', '*.cjs'];
const TS_FILES = ['*.ts', '*.tsx', '*.mts', '*.cts', 'tsconfig*.json'];
const CODE_FILES = ['*.js', '*.jsx', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.mts', '*.cts'];
const LINT_CODE_FILES = [...CODE_FILES, '*.py', '*.go', '*.rs'];
const ESLINT_CONFIGS = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
];

/** Is there a local bin for the tool (node_modules/.bin/<name>, or <name>.cmd on Windows)? */
const hasBin = (exists, name) =>
  exists(`node_modules/.bin/${name}`) || exists(`node_modules/.bin/${name}.cmd`);

/**
 * The standard checks, in the fixed order, for what the project has. `exists(relPath)` says whether a file exists in
 * the folder the gates run in.
 * @param {(relPath: string) => boolean} exists
 * @returns {{ name: string, command: string, files?: string[], budgetSec?: number }[]}
 */
const standardChecks = (exists, opts = {}) => standardPlan(exists, opts).filter((c) => !c.missing);

/** The standard checks, also those whose tool `hasTool` does not find: they have `missing` (its name) and are skipped. */
function standardPlan(exists, { hasTool = null, platform = process.platform } = {}) {
  const needs = (name) => (typeof hasTool !== 'function' || hasTool(name) ? {} : { missing: name });
  const out = [{ name: 'syntax (node --check)', command: 'node --check {file}', files: JS_FILES, budgetSec: 60 }];
  if (exists('tsconfig.json') && hasBin(exists, 'tsc'))
    out.push({ name: 'tsc --noEmit', command: 'npx tsc --noEmit', files: TS_FILES, budgetSec: 180 });
  if (ESLINT_CONFIGS.some((f) => exists(f)) && hasBin(exists, 'eslint'))
    out.push({ name: 'eslint (changed files)', command: 'npx eslint {changed}', files: CODE_FILES, budgetSec: 120 });
  if ((exists('biome.json') || exists('biome.jsonc')) && hasBin(exists, 'biome'))
    out.push({ name: 'biome (changed files)', command: 'npx biome check {changed}', files: CODE_FILES, budgetSec: 120 });
  if (hasBin(exists, 'vitest'))
    out.push({
      name: 'related tests (vitest)',
      command: 'npx vitest related --run --passWithNoTests {changed}',
      files: CODE_FILES,
      budgetSec: 180,
    });
  else if (hasBin(exists, 'jest'))
    out.push({
      name: 'related tests (jest)',
      command: 'npx jest --findRelatedTests --passWithNoTests {changed}',
      files: CODE_FILES,
      budgetSec: 180,
    });
  // BYO-MULTILANG-1: Python, Go and Rust fast prechecks when the marker file is there; without the binary a skip.
  if (exists('ruff.toml') || exists('.ruff.toml'))
    out.push({ name: 'ruff (changed files)', command: 'ruff check --no-fix {changed}', files: ['*.py'], budgetSec: 120, ...needs('ruff') });
  if (exists('pyproject.toml') || exists('pytest.ini')) {
    const py =
      typeof hasTool === 'function'
        ? hasTool('python3')
          ? 'python3'
          : hasTool('python')
            ? 'python'
            : null
        : platform === 'win32'
          ? 'python'
          : 'python3';
    out.push({
      name: 'syntax (python py_compile)',
      command: `${py ?? 'python3'} -m py_compile {file}`,
      files: ['*.py'],
      budgetSec: 60,
      ...(py ? {} : { missing: 'python3 or python' }),
    });
  }
  if (exists('go.mod')) out.push({ name: 'go vet', command: 'go vet ./...', files: ['*.go'], budgetSec: 180, ...needs('go') });
  if (exists('Cargo.toml')) out.push({ name: 'cargo check', command: 'cargo check', files: ['*.rs'], budgetSec: 180, ...needs('cargo') });
  return out;
}

/** What can stand before the program in a command: a variable, a wrapper, an option of one. */
const BEFORE_PROGRAM = /^(?:\w+=.*|sudo|env|cross-env|time|timeout|\d+[smh]?|winpty|wsl|(?:ba|z)?sh|cmd(?:\.exe)?|\/c|-\S+)$/i;
const CONTAINER_TOOL = /(?:^|[\\/])(?:docker|podman)(?:-compose)?(?:\.exe)?$/i;
/** An option of run, exec or up whose value is the next word: no "=" in it, and not one of the switches without a value. */
const TAKES_VALUE =
  /^(?!-[itPTqV]+$)(?!--(?:rm|init|interactive|tty|privileged|read-only|publish-all|replace|quiet|quiet-pull|build|service-ports|use-aliases|remove-orphans|oom-kill-disable|no-(?!attach$)[\w-]+|force-recreate|abort-on-container-exit|wait)$)--?[a-zA-Z][\w-]*$/;

/**
 * Does the command run something in a container and wait for it: docker or podman (also compose) run, exec or up? One started
 * with -d among its options (before the image) is a service beside the checks (a database), not the place they run. A script that starts the container
 * (npm run test:docker) cannot be seen here. Pure.
 */
function runsInContainer(command) {
  return String(command ?? '').split(/&&|\|\||[;|\n]/).some((part) => {
    const words = (part.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map((w) => w.replace(/["']/g, ''));
    const at = words.findIndex((w) => !BEFORE_PROGRAM.test(w));
    if (at < 0) return false;
    if (/^-\w*c$/.test(words[at - 1] ?? '') && words[at].includes(' ')) return runsInContainer(words[at]); // bash -c "docker run ..."
    if (!CONTAINER_TOOL.test(words[at])) return false;
    const verb = words.findIndex((w, i) => i > at && /^(?:run|exec|up)$/.test(w));
    if (verb < 0) return false;
    for (let i = verb + 1; words[i]?.startsWith('-'); i++) {
      if (/^(?:--detach|-[a-z]*d[a-z]*)$/i.test(words[i])) return false;
      if (TAKES_VALUE.test(words[i]) && !words[i + 1]?.startsWith('-')) i++; // its value is not the image
    }
    return true;
  });
}

/**
 * Does a command of the quick gate run in a container (gates.quick or a class's list in gates.byClass, strings or { cmd } rows)?
 * Then nothing the user did not set runs the project's code here. The precheck does not know the class, so one list is enough.
 */
function containerGate(gates) {
  const { CLASSES, commandsOf } = require('./gateClass.js');
  return [gates?.quick, ...CLASSES.map((c) => gates?.byClass?.[c])].flatMap(commandsOf).some(runsInContainer);
}

/**
 * The checks to run: gates.precheck from the config (strings or objects), or the standard checks when it is not a
 * list. Elements without a command are dropped. With the quick gate in a container (containerGate) the standard checks
 * are one row that is always skipped, with the reason.
 * @param {{ precheck?: unknown, precheckBudgetSec?: unknown, quick?: unknown } | undefined} gates  config().gates
 * @param {(relPath: string) => boolean} exists
 */
function checksFrom(gates, exists, opts = {}) {
  const own = gates?.precheck;
  const budget = Number(gates?.precheckBudgetSec) > 0 ? Number(gates.precheckBudgetSec) : BUDGET_SEC;
  const standard = !Array.isArray(own);
  if (standard && containerGate(gates)) {
    const skip = 'the quick gate runs in a container, so nothing runs on this machine; put container commands in gates.precheck for a precheck';
    return [{ name: 'standard checks', command: 'standard checks', files: undefined, budgetSec: budget, skip }];
  }
  const list = standard ? standardPlan(exists, opts) : own;
  const out = [];
  for (const e of list) {
    const c = typeof e === 'string' ? { command: e } : e && typeof e === 'object' ? e : null;
    if (!c || typeof c.command !== 'string' || !c.command.trim()) continue;
    out.push({
      name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : c.command.trim(),
      command: c.command.trim(),
      files: Array.isArray(c.files) ? c.files.filter((f) => typeof f === 'string' && f) : undefined,
      budgetSec: Number(c.budgetSec) > 0 ? Number(c.budgetSec) : budget,
      ...(standard && c.missing ? { missing: c.missing } : {}),
    });
  }
  return out;
}

/** A file path quoted for the shell (double quotes, which both sh and cmd understand; " inside is escaped). */
const quote = (f) => `"${String(f).replace(/"/g, '\\"')}"`;

/**
 * What one check runs for these changed files: { skip: reason } or { commands: string[] }.
 * {changed} gives one command with all relevant files; {file} one command per file.
 * @param {{ command: string, files?: string[], missing?: string, skip?: string }} check  missing: its tool is not on PATH
 *   (standardPlan); skip: why it never runs (checksFrom)
 * @param {string[]} changed the changed files, relative to the folder the gates run in, with "/"
 */
function planCheck(check, changed) {
  if (changed.length === 0) return { skip: 'nothing changed against the base branch' };
  if (check.skip) return { skip: check.skip };
  const usesFile = check.command.includes('{file}');
  const usesChanged = check.command.includes('{changed}');
  const relevant = check.files ? changed.filter((f) => matchesAny(f, check.files)) : [...changed];
  if ((check.files || usesFile || usesChanged) && relevant.length === 0)
    return { skip: 'no relevant changed files' };
  if (check.missing)
    return {
      skip: `${check.missing} is not on PATH, so this did not run: put it on PATH (activate the venv), or set gates.precheck`,
      missing: check.missing,
    };
  const all = relevant.map(quote).join(' ');
  const fill = (s) => s.split('{changed}').join(all);
  if (usesFile) return { commands: relevant.map((f) => fill(check.command.split('{file}').join(quote(f)))) };
  return { commands: [fill(check.command)] };
}

/**
 * INSP-110: a passing test (✓ √ ✔, "ok 3", "PASS", node --test's ▶ title) and a line that says which test file starts or is
 * done are no error lines, though a title or a file name in them can hold "fail". A pass line that also holds a fail mark,
 * an upper-case FAIL or a count over 0 of failures or errors (FAIL_COUNT: "✓ 5 passed, 1 test failed", "PASS a failed: 1",
 * "PASS a 3 errors") is one. "404 error" and "exits 1 on error" are titles, no counts.
 * RED_FILE names the file with a red test (scripts/test-run-reporter.mjs fileLine).
 */
const PASS_MARK = /^\s*(?:[✓√✔▶]|ok \d+\b|PASS\b)/;
const FAIL_MARK = /[✗✖×✕]|\bFAIL(?:ED)?\b/;
const COUNTED = '(?:test )?(?:tests?|files?|suites?|specs?|checks?|cases?|assertions?)';
const FAIL_COUNT = new RegExp(
  `\\b(?:[1-9]\\d* (?:${COUNTED} )?(?:failed|failing|failures|errors)|1 (?:${COUNTED} )?(?:failure|error))\\b` +
    `|\\b(?:failed|failing|failures?|errors?)(?: ${COUNTED})?\\s*[:=]\\s*[1-9]`,
  'i',
);
const noError = (l) => {
  if (/^test:guards: file (?:started|done): /.test(l)) return true;
  if (!PASS_MARK.test(l)) return false;
  const rest = l.replace(PASS_MARK, '');
  return !FAIL_MARK.test(rest) && !FAIL_COUNT.test(rest);
};
const RED_FILE = /^test:guards: red test in: /;

/**
 * GUARDS-STALL-ROW-1: why the guard tests have no verdict, or null: `npm run test:guards`, or the full gate's
 * `node scripts/test-phases.mjs`, which runs them first. That script (runSteps) stops a silent step itself and exits 3
 * with `test:guards: STALLED: <why>. No verdict ...` when it stood still twice. Both must hold, the line as its last own
 * line (a test can print a copy; the real verdict comes after it), else the run is red. gates.mjs uses it too: there a
 * second time in a row is red for merge, on a new tip, as any stall (lib/baseHealth.js repeatedTimeout). Pure.
 */
function guardsStall(command, r) {
  if (r.status !== 3 || r.timedOut || r.overflow || !/^(?:npm run (?:-s |--silent )?test:guards|node scripts\/test-phases\.mjs)$/.test(command.trim())) return null;
  const last = require('./outputTrim.js').stripAnsi(String(r.out ?? '')).split(/\r?\n/).findLast((l) => l.startsWith('test:guards: '));
  return /^test:guards: STALLED: (.+?)(?:\. No verdict.*)?$/.exec(last ?? '')?.[1].slice(0, 300) ?? null;
}

/**
 * The first relevant error lines of a red check: lines that look like an error or a test failure, or point at a
 * file position (file:line), the first file with a red test before them; otherwise the last non-empty lines. Colors
 * removed, paths relative to `root`. Secrets are redacted in the whole text first, so the cut never leaves half of one.
 * @param {string} text
 * @param {string} [root]
 * @param {number} [max]
 */
function errorLines(text, root, max = ERROR_LINES) {
  const r = root ? normalizePath(root).replace(/\/$/, '') + '/' : null;
  const lines = require('./askBundle.js').redact(withoutColors(text)).text
    .split(/\r?\n/)
    .map((l) => (r ? l.split(r).join('').split(r.split('/').join('\\')).join('') : l))
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim());
  const errorish =
    /error|fail|✗|×|assert|expected|received|cannot find|unexpected|not defined|\b[A-Za-z0-9_./\\-]+\.[a-z]{1,4}[:(]\d+/i;
  const hit = lines.filter((l) => RED_FILE.test(l) || (errorish.test(l) && !noError(l)));
  const red = hit.find((l) => RED_FILE.test(l));
  const pick = hit.length ? (red ? [red, ...hit.filter((l) => l !== red)] : hit).slice(0, max) : lines.slice(-max);
  return pick.map((l) => (l.length > 200 ? `${l.slice(0, 199)}…` : l));
}

/**
 * Runs the checks in order and stops at the first one that is not green (RED, TIMEOUT, or STALLED: guardsStall); the rest are not run.
 * `run(command, { timeoutMs })` runs one shell command and gives (or resolves to) { status, out, timedOut }; `now()`
 * gives ms.
 * The budget covers the whole check (all its commands, for {file} one per file).
 * @param {{ checks: ReturnType<typeof checksFrom>, changed: string[],
 *   run: (command: string, o: { timeoutMs: number }) => any,
 *   now?: () => number, root?: string }} o
 * NONE (ok) when no check ran: there are none (gates.precheck []) or every one was skipped.
 * @returns {Promise<{ ok: boolean, status: 'GREEN'|'NONE'|'RED'|'TIMEOUT'|'STALLED', stoppedAt: string|null, results: object[] }>}
 */
async function runPrecheck({ checks, changed, run, now = Date.now, root }) {
  const results = [];
  let stoppedAt = null;
  let status = 'GREEN';
  for (const check of checks) {
    if (stoppedAt) {
      results.push({ name: check.name, status: 'NOT RUN', sec: 0, reason: `stopped at ${stoppedAt}` });
      continue;
    }
    const plan = planCheck(check, changed);
    if (plan.skip) {
      results.push({ name: check.name, status: 'SKIP', sec: 0, reason: plan.skip, ...(plan.missing ? { missing: plan.missing } : {}) });
      continue;
    }
    const t0 = now();
    const budgetMs = check.budgetSec * 1000;
    let result = { name: check.name, status: 'GREEN', commands: plan.commands.length };
    for (const command of plan.commands) {
      const left = budgetMs - (now() - t0);
      const r = left > 0 ? await run(command, { timeoutMs: left }) : { status: null, out: '', timedOut: true };
      if (r.timedOut) {
        result = {
          ...result,
          status: 'TIMEOUT',
          command,
          reason:
            `over its budget of ${check.budgetSec} s and stopped. This is not a code error: run the class's full ` +
            'gate instead, or raise budgetSec (gates.precheckBudgetSec) for the check.',
        };
        break;
      }
      const stall = guardsStall(command, r);
      if (stall) {
        result = { ...result, status: 'STALLED', command, exit: r.status, reason: `${stall}; it stopped itself, not completed, not red` };
        break;
      }
      if (r.status !== 0) {
        result = { ...result, status: 'RED', command, exit: r.status, errors: errorLines(r.out || '', root) };
        break;
      }
    }
    result.sec = (now() - t0) / 1000;
    results.push(result);
    if (result.status !== 'GREEN') {
      stoppedAt = check.name;
      status = result.status;
    }
  }
  // PL-FINDING-21: no check ran (gates.precheck [] or every check skipped) is NONE, never GREEN. Still ok (exit 0):
  // nothing is red, and a project with the precheck off must not block its tracks; the final line says it.
  const ran = results.some((x) => x.status !== 'SKIP' && x.status !== 'NOT RUN');
  if (status === 'GREEN' && !ran) status = 'NONE';
  return { ok: status === 'GREEN' || status === 'NONE', status, stoppedAt, results, ...lintState(checks, results, changed) };
}

/**
 * A check that lints: its name or its command names a linter (eslint, `npm run lint`, biome, ruff, go vet, clippy, ...).
 * `cargo check` only compiles, so a Rust change without clippy is green WITHOUT LINT.
 */
const LINT_LIKE = /lint|\bbiome\b|\bruff\b|\bgo\s+vet\b|\bclippy\b/i;

/**
 * PRECHECK-LINT-1 (PL-FINDING-45): did a lint check run on the changed code? `lint`: 'ran' (a lint-like check ran,
 * green or red), 'not run' (code files changed, but no check that ran lints: a custom gates.precheck without lint, the
 * standard checks without a local eslint, or a lint check stopped or skipped) or 'no code' (no code file changed).
 * `codeFiles` is the count of changed code files.
 */
function lintState(checks, results, changed) {
  const codeFiles = changed.filter((f) => matchesAny(f, LINT_CODE_FILES)).length;
  if (codeFiles === 0) return { lint: 'no code', codeFiles };
  const linted = results.some((x, i) => ['GREEN', 'RED', 'TIMEOUT', 'STALLED'].includes(x.status) && LINT_LIKE.test(`${x.name} ${checks[i]?.command ?? ''}`));
  return { lint: linted ? 'ran' : 'not run', codeFiles };
}

/**
 * The text lines for the terminal: one line per check (name, status, time), the error lines under a red one, and a
 * final line.
 * @param {Awaited<ReturnType<typeof runPrecheck>>} r
 * @param {{ changedCount: number, base: string, totalSec: number }} o
 */
function precheckLines(r, { changedCount, base, totalSec }) {
  const width = Math.min(40, Math.max(10, ...r.results.map((x) => x.name.length)) + 2);
  const out = [`precheck: ${changedCount} changed file(s) against ${base}`];
  for (const x of r.results) {
    const head = `${x.name.padEnd(width)} ${x.status}`;
    if (x.status === 'SKIP' || x.status === 'NOT RUN') out.push(`${head} (${x.reason})`);
    else if (x.status === 'TIMEOUT' || x.status === 'STALLED') out.push(`${head} ${Math.round(x.sec)} s: ${x.reason}`);
    else out.push(`${head} ${Math.round(x.sec)} s`);
    if (x.status === 'RED') {
      out.push(`  command: ${x.command.length > 200 ? `${x.command.slice(0, 199)}…` : x.command}`);
      for (const l of x.errors || []) out.push(`  ${l}`);
    }
  }
  const total = Math.round(totalSec);
  // WEEKEND-LOW-1: a check with changed files whose tool is not installed is named in the final line too, never silent.
  const gone = r.results.filter((x) => x.missing).map((x) => x.name);
  const goneText = gone.length ? ` Not run for a missing tool: ${gone.join(', ')}.` : '';
  // PL-FINDING-21: GREEN only when a check ran; no check run is never a green result.
  if (r.status === 'NONE' && r.results.length === 0)
    out.push(
      `PRECHECK OFF in ${total} s: no precheck checks are set (gates.precheck is [] in queue.config.json), so nothing ran, ` +
        'not lint and not tests. This is not a green result: run the lint and the targeted tests yourself before you ' +
        'deliver, or set gates.precheck to null for the standard checks.',
    );
  else if (r.status === 'NONE')
    out.push(
      `PRECHECK NOTHING RAN in ${total} s: every check was skipped (see above), so this is not a green result.` +
        (goneText || ' Fine for a change without code; otherwise check the files and the base branch.'),
    );
  else if (r.ok && r.lint === 'not run') {
    // PRECHECK-LINT-1 (PL-FINDING-45): green on what ran, but lint did not run; say so, never a plain GREEN.
    out.push(
      `${'lint'.padEnd(width)} NOT RUN (no check that ran lints the ${r.codeFiles} changed code file(s); ` +
        'gates.precheck has no lint check, or the standard checks found no linter to run)',
    );
    out.push(
      `PRECHECK GREEN in ${total} s WITHOUT LINT: the checks above are green, but lint did not run on the changed code. ` +
        "Run the project's own lint command before you deliver, or add a lint check to gates.precheck; " +
        `receive runs the quick gate.${goneText}`,
    );
  } else if (r.ok) out.push(`PRECHECK GREEN in ${total} s: go on to targeted tests and deliver (receive runs the quick gate).${goneText}`);
  else if (r.status === 'STALLED')
    out.push(`PRECHECK STALLED at "${r.stoppedAt}" (${total} s): no verdict, not green and not a failed test: run the precheck again.`);
  else
    out.push(
      `PRECHECK ${r.status} at "${r.stoppedAt}" (${total} s): fix it before the full gate${r.status === 'TIMEOUT' ? ', or run the full gate if the check is only slow' : ''}.`,
    );
  return out;
}

/**
 * INSP-33: the gate row's `errors` for a precheck run, `{ <check name>: first error line }` for each red check, so the
 * inspection queue (lib/failureSignature.js fromGateRow) tells one precheck failure from another. Without it every red
 * of a check had the empty excerpt, and three different ratchets (raw queue seed, hermetic env, raw rename) counted as
 * "test-ratchets failed 5 times the same way". A header line that ends with ":" ("REPO GUARDS RED (...):") names no
 * failure and is skipped; of the rest, the file with a red test (RED_FILE) wins, else the first that says error or fail (node --check prints "file:1" before its
 * SyntaxError) wins, else the first of the rest, else the first line.
 * @param {{ name: string, status: string, errors?: string[] }[]} results runPrecheck's results
 * @returns {Record<string, string>|null} null when no red check has an error line
 */
function rowErrors(results) {
  const out = {};
  for (const x of results ?? []) {
    if (x?.status !== 'RED' || !Array.isArray(x.errors) || !x.errors.length) continue;
    const named = x.errors.filter((l) => !/:\s*$/.test(String(l)));
    const line = named.find((l) => RED_FILE.test(String(l))) ?? named.find((l) => /error|fail|✗|×|assert/i.test(String(l))) ?? named[0] ?? x.errors[0];
    // Review M1 (security): the row keeps a short, redacted line only, as the full gate's errors do (gates.mjs,
    // failureSignature.gateExcerpt): normalize redacts secrets first and caps the line at 200 characters.
    out[x.name] = require('./failureSignature.js').normalize(String(line));
  }
  return Object.keys(out).length ? out : null;
}

module.exports = {
  BUDGET_SEC,
  standardChecks,
  containerGate,
  checksFrom,
  planCheck,
  errorLines,
  guardsStall,
  runPrecheck,
  precheckLines,
  rowErrors,
};
