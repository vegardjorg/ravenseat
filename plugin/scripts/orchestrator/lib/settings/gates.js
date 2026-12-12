// =============================================================
// settings/gates.js: the rows of Gates, Tests and evidence, and Checks tab and learning (sections 4 to 6).
//
// Part of the settings registry (SPLIT-1): lib/settingsRegistry.js puts the area files together, in the order of
// AREAS there, into SETTINGS. A new row goes into the area file of its category, inside the section of that category,
// with its "Friction:" comment, as row(key, category, type, title, explanation, options) from ./rowKit.js; its default
// goes into lib/queueConfig.js STANDARD and its table row into plugin/docs/queue.md. A `requires` goes into
// ./requires.js. The row's place in this list is its place on the board and in `ravenseat settings`.
//
// Used by: lib/settingsRegistry.js.
// Tested in: lib/__tests__/settingsRegistry.test.ts (coverage, complete rows).
// =============================================================
'use strict';

const { row, BASIC, QUEUE, offWeakens, rankWeakens } = require('./rowKit.js');

/**
 * advise() for gates.timeoutSec (ST-1, lib/settingsAdvise.js): three times the median green quick run, rounded up to a
 * minute, when that is over the base gate limit the empty value uses; else empty (that limit fits). No gate times, no
 * opinion. Three times: a healthy run on a loaded machine takes about twice its median (gateHealth's p95 spread).
 */
function adviseTrackGateTimeout(f, { config } = {}) {
  const q = f.gateSec?.quick;
  if (!Number.isFinite(q) || q <= 0) return null;
  const limit = config?.baseGate?.timeoutSec ?? 900;
  const need = Math.ceil((3 * q) / 60) * 60;
  const median = `your last green quick runs took a median of ${Math.round(q)} s`;
  if (limit > 0 && need > limit)
    return { suggest: need, because: `${median}; three times that is over the ${limit} s base gate limit, so a slow but healthy run goes red` };
  return { suggest: null, because: `${median}, well inside the base gate limit the empty value uses (${limit > 0 ? `${limit} s` : 'none'})` };
}

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 4. Gates ----
  row('gates.quick', 'gates', 'list', 'Quick gate',
    'The commands a track runs before delivery. Set them up with `ravenseat kickstart gates --apply`.', {
      ...BASIC,
      protects: 'A track that delivers work its own quick checks would have failed.',
    }),
  row('gates.full', 'gates', 'list', 'Full gate',
    'The full set of commands receive and merge run. Empty = nothing runs and the gate counts as green, so set it up ' +
    'with `ravenseat kickstart gates --apply`.', {
      ...BASIC,
      protects: 'Broken code merged into the base branch, since receive and merge run these commands before it goes in.',
    }),
  row('maxFixRounds', 'gates', 'integer', 'Fix rounds before an owner question',
    'At this many fix rounds a task becomes an owner question instead of another round. none = no cap, never asks.',
    // Friction: the cap stops the rounds with an owner question (exit 8). none (null) turns it off; not a guard, so no weakens.
    { protects: 'A task that loops through fix rounds without end instead of coming to you.', nullable: true }),
  row('fixPlateau', 'gates', 'onoff', 'Ask when a fix round stalls',
    'Before a fix round, ask when the previous one committed nothing or the check fails the same way.'),
  row('fixRound.continueWithinMin', 'gates', 'integer', 'Continue the agent for a fix round (minutes)',
    'A fix round goes to the agent that delivered when it stopped at most this many minutes ago (warm cache). 0 = always a new agent.'),
  row('fixRound.continueMaxContextK', 'gates', 'integer', 'Continue only under this context (thousand tokens)',
    'A fix round goes to a new agent when the one that delivered had more context than this at its last stop. 0 = no cap.'),
  row('doneCheck.timeoutSec', 'gates', 'integer', 'Done command time limit (seconds)',
    'The timeout for one run of the task\'s done command; a run that takes longer is red.'),
  row('doneCheck.tailLines', 'gates', 'integer', 'Done command output lines kept',
    'How many of the last output lines are kept for the fix brief (only the tail, so early secrets are not copied).'),
  // Friction: the done command runs at receive and again before merge (wall time; red = a fix round). On by default: a
  // task's done_when is its own acceptance test. Off runs it nowhere, for every task (before, only per task done_when).
  row('doneCheck.enabled', 'gates', 'onoff', 'Run the done command',
    'Receive and merge run a task\'s done command (done_when) in the track\'s worktree; red is a fix round. Off: it is ' +
    'not run anywhere, and receive and merge say so in one line.', {
      weakens: offWeakens,
      protects: 'A task merged as done although its own done command fails.',
      whyNot: 'The done command is the task\'s acceptance test; without it a track\'s DONE is taken at its word.',
      changes: 'No done command runs at receive or merge. Doctor will report it.',
    }),
  row('gates.precheck', 'gates', 'list', 'Precheck',
    'The fail-fast checks before the full gate. Empty = the standard checks the project has; [] = no precheck.'),
  row('gates.precheckBudgetSec', 'gates', 'integer', 'Precheck time limit (seconds)',
    'The timeout per precheck when the check sets none.'),
  row('gates.timeoutSec', 'gates', 'integer', 'Gate time limit for a track\'s own run (seconds)',
    'The timeout for the gate run a track starts itself; a gate over it is red. Empty = the gate time limit above ' +
    '(baseGate.timeoutSec); 0 = no limit.', { advise: adviseTrackGateTimeout }),
  row('tests.runFiles', 'load', 'text', 'Test runner for named files', 'The command ravenseat test <id> <files> runs in the task\'s worktree, e.g. npx vitest run {files} ({files} = the files; without it they are appended). Empty = ravenseat test refuses.', { edit: 'file' }),
  row('wait.blockSec', 'gates', 'integer', 'Longest wait before a command hands back (seconds)',
    'Gates, receive and merge wait at most this long, then print RUNNING with the command that waits on. At most 590; 0 = wait until done.'),
  // Friction: none. A hidden window changes no output, exit code or stdio; it only stops a console window opening for
  // each git, cmd or npm call below a detached run (a test run made the screen blink). On by default for that reason;
  // off only as an escape hatch if the preload ever gets in a project's way. Windows only; off weakens no guard.
  row('windows.hideConsoles', 'gates', 'onoff', 'Hide console windows (Windows)',
    'Detached runs (the wait mode, gates, the tree guard, the update check) start everything below them with hidden ' +
    'windows, so a test run opens no console window per git call. Off: the windows show as before.'),
  row('gates.flakyRerun', 'gates', 'onoff', 'Rerun red gate commands once',
    'A red gate in a track reruns only its red commands once on the same commit. Green then counts as flaky.'),
  // Friction: none added; it removes a 35-minute full run before push when only tests and docs changed since a green
  // full run (DP-1, owner 05.12.2026). On by default: it accepts a narrower proof that still runs every changed test and
  // doc reader on the tip, the class comes from git at push time, and a red full run on the tip still wins. Off: the push
  // check and the push guard need a full run on exactly the tip again, and `ravenseat gates --delta` refuses.
  row('gates.deltaProof', 'gates', 'onoff', 'Faster push proof when only tests or docs changed',
    'When only tests and docs changed since a commit with a green full gate, `ravenseat gates --delta` runs the quick ' +
    'gates against that commit (the changed tests) and the push check accepts it, saying what was proven. Off: a full ' +
    'run on exactly the tip is needed.'),
  // Friction: none; it acts only on a gate command the user (or `kickstart gates --apply`, on the owner's word) wrote with
  // {base}, and makes that quick gate shorter (base1, OQ-dp3-1, owner 06.12). On by default for that reason. The tradeoff:
  // a targeted quick gate at receive and merge runs only the tests vitest relates to the change, while the full gate
  // before push still runs everything (never filled there). Off: such a command always runs the whole suite.
  // In the load group (next to gates.progress and testChanged.adaptLoad): the gates group is at its 25-row cap.
  row('gates.targeted', 'load', 'onoff', 'Targeted quick gates ({base})',
    'A gate command may hold `--changed {base}` (e.g. `npx vitest run --changed {base} --passWithNoTests`). In a quick ' +
    'or delta run with a base commit it gets that commit, so only the tests the change reaches run; a full run, or a run ' +
    'with no base, leaves that part out and runs the whole suite. Off: always the whole suite.'),
  // Friction: none added; it removes a sure time-out (GT-1, FR-30/FR-31: a wide or FULL quick gate pick under the fixed
  // 900 s budget was stopped with no failed test). On by default: the budget only grows above the run's own budget,
  // from the measured test run log, and one GATE BUDGET line says it before the tests start. Off: the fixed budget.
  // In the load group: the gates group is at its 25-row cap.
  row('gates.dynamicBudget', 'load', 'onoff', 'Gate time limit from the pick size',
    'A quick gate command that prints its pick (scripts/test-changed.mjs --gate) gets the pick x the p90 seconds per ' +
    'file of the test run log (77 s with too few runs) x a load factor, or for a full-suite pick the p90 of the full ' +
    'runs x 1.25 (75 min with too few), between its own time limit and the ceiling below. A fixed gates.timeoutSec ' +
    'stays fixed. Off: the fixed limit only.'),
  // Friction: none; a cap only. 5400 s (90 min) by default: above the p90 of a full-suite run x 1.25 on this machine.
  row('gates.budgetCeilingSec', 'load', 'integer', 'Gate time limit ceiling (seconds)',
    'The most a quick gate command\'s time limit from its pick (gates.dynamicBudget) can grow to; never under the ' +
    'command\'s own limit.'),
  // Friction: none added; it stops nothing and costs no tokens, and it saves a 35-45 minute full run for a few flaky
  // tests (rf1, owner 06.12: "run that test again, not all of them ... all users also get this"). On by default for
  // that reason. The tradeoff: a test that fails only now and then can pass as flaky-green; it is never hidden (FLAKY
  // lines, push-check's FLAKY line, a finding per file). Off: a red full run stays red, and a track's --full run reruns
  // whole commands again (gates.flakyRerun). In the load group: the gates group is at its 25-row cap.
  row('gates.flakyRerunFiles', 'load', 'onoff', 'Rerun only the red test files of a full run',
    'A red full gate run (also in the main checkout) reruns only its failing test files once on the same commit, never ' +
    'the whole suite. Green then counts as flaky-green, with the files named on screen, in push-check and as findings. ' +
    'Off: a red full run stays red.'),
  // Friction: none; a cap only. 10 by default: more red files than that is rarely flakiness, so the rerun would mostly
  // repeat a real red, and the run says so. Higher: more reruns of big red runs; lower: fewer files ever called flaky.
  // SEC-M3: a cap above the standard weakens (more red files may pass as flaky-green); the off switch above is the
  // stricter direction, so it weakens nothing.
  row('gates.flakyRerunMaxFiles', 'load', 'integer', 'Most red test files to rerun',
    'Above this many failing test files a full run is not rerun ("too many red files to call it flaky") and the red ' +
    'stands. At least 1.', {
      weakens: (v, std) => Number.isInteger(v) && Number.isInteger(std) && v > std,
      protects: 'A broad red full run (many failing test files, a real break) passing as flaky-green after one rerun.',
      whyNot: 'Many red files at once is rarely flakiness; a higher cap lets a real break pass if its files happen to pass alone.',
      changes: 'Full runs with more red test files than the standard cap are rerun file by file and may count as flaky-green.',
    }),
  // TC-0 (lib/gateRun.js). Friction: none added; it only skips work after a run is already red (a 15 s red suite no
  // longer runs a 10-18 min red-team step after it). Off by default for users: every command runs and reports, as before.
  // On, the run stays red and gets no flaky rerun, so it weakens nothing. In the load group: gates is at its 25-row cap.
  row('gates.failFast', 'load', 'onoff', 'Stop a full gate at its first red command',
    'On: a `gates --full` run starts no command after the first red or timed-out one; each skipped command gets a ' +
    'SKIPPED line, the run stays red and gets no flaky rerun. Off (the default): every command runs.'),
  row('gates.quarantine', 'load', 'choice', 'Flaky-test quarantine', 'report: a gate red only in test files the owner listed in quarantine.json in the queue data folder (reason, owner, expiry) ends green with a note naming them, and a vitest worker RPC timeout with no failing test is a load note. An expired entry counts as red and pulse names it. off: every red blocks.', { choices: ['off', 'report'], weakens: (v, std) => v === 'report' && std !== 'report', protects: 'A gate red on a quarantined test passing as green while the entry lives.', whyNot: 'Only the owner lists tests, each with a reason and an expiry; any red outside the list stays red.', changes: 'Gate runs whose only red is quarantined test files or an RPC timeout count as green with a note.' }),
  // Friction: it stops a fix round, but only one that could never help (the gate's own program is missing on this
  // machine, on the tip and on the base), and replaces it with one owner question. On by default for that reason; the
  // rule is narrow (first program only, never "Cannot find module"), so a code failure still gets its fix round.
  row('gates.brokenVerdict', 'gates', 'onoff', 'Ask when a gate cannot run',
    'A red quick gate whose own program is not installed here (also on the base branch) is a setup problem: receive ' +
    'asks you once instead of starting a fix round. A changed gates setup forgets the verdict. Off: a fix round as before.'),
  // Friction: off by default, since clean can stop work: a project whose tests need an ignored local file (a .env, a
  // local config) is red in the copy until that file is listed in gates.clean.include. On: about 2 s more per full gate
  // with linked dependencies (measured 2026-11-20, plans/gos1-clean-gate-analyse-2026-11-20.md), no extra model tokens
  // beyond a wait turn now and then. Only the full gate before merge uses it, never the quick checks.
  row('gates.runner', 'tests', 'choice', 'Where the full gate runs',
    'Worktree: the full gate before merge runs in the track\'s worktree, where untracked and ignored files and the shared ' +
    'node_modules can change the result (the evidence line says so). Clean: it runs in a fresh copy of the exact commit ' +
    'with dependencies linked (or installed) from the lockfile, so a green gate means this commit passed. Clean adds ' +
    'about 2 seconds with linked dependencies and can turn red when tests need an ignored local file; list those in ' +
    'gates.clean.include.', {
      choices: ['worktree', 'clean'],
      protects: 'A green full gate that passed only because of files or packages the commit does not have.',
    }),
  // Friction: none while gates.runner is worktree. Link is the default: about 2 s, and no install script runs at the
  // orchestrator's gate. Install closes the lockfile gap too but takes 25 to 60 s and runs postinstall scripts; auto
  // installs only when the commit's lockfile differs from the linked folder's.
  row('gates.clean.dependencies', 'tests', 'choice', 'Dependencies in the clean copy',
    'Link: the shared folders (sharedLinks, such as node_modules) are linked into the copy, about 2 seconds. Install: ' +
    'a frozen install from the commit\'s lockfile (npm ci, pnpm, yarn or bun), 25 to 60 seconds, and it runs install ' +
    'scripts. Auto: install only when the commit\'s lockfile differs from the one the linked folder was installed from.', {
      choices: ['link', 'install', 'auto'],
    }),
  // Friction: none while gates.runner is worktree. A git worktree copy keeps .git, so tests that call git still work;
  // archive is for a project that wants no .git in the copy.
  row('gates.clean.copy', 'tests', 'choice', 'How the clean copy is made',
    'Worktree: git worktree add --detach, which keeps .git for tests that call git and handles Git LFS. Archive: git ' +
    'archive, a plain copy of the files with no .git.', { choices: ['worktree', 'archive'] }),
  // Friction: it removes friction (the escape hatch for a false red). Empty by default: nothing outside the commit.
  row('gates.clean.include', 'tests', 'list', 'Ignored files copied into the clean copy',
    'Ignored files or folders the tests need, copied from the worktree into the clean copy (for example .env.test). ' +
    'Never an absolute path, .., .git, a key or token file, or an env file that may hold real keys: the gate runs with ' +
    'secrets taken out of its environment, and a file must not bring them back.'),
  // Friction: none while gates.runner is worktree. Only the full gate before merge by default, never a track's quick
  // checks: base and push add the same 2 s to the merge and the push checks.
  row('gates.clean.kinds', 'tests', 'list', 'Gate runs that use a fresh copy of the repo',
    'full: the gate on the delivered tip before merge (receive). base: the gate on the merge commit. push: the full gate ' +
    'in the main checkout before a batch push. A track\'s own run in its worktree never uses it.'),
  // Friction: off: a kept copy takes disk until the sweep. On only while you look into a red clean run.
  row('gates.clean.keepOnRed', 'tests', 'onoff', 'Keep a red clean copy',
    'Keep the copy of a red clean run for inspection. The next clean run or the doctor removes it after ' +
    'gates.clean.sweepAfterHours.'),
  // Friction: none. One hour, as for the gate temp folders: a running gate is never touched (its process is alive).
  row('gates.clean.sweepAfterHours', 'tests', 'integer', 'Remove old clean copies after (hours)',
    'A clean copy whose run has ended is removed after this many hours by the next clean run or the doctor, links ' +
    'first. A copy that cannot be removed stays and the doctor warns.'),
  row('gateEvidence.mode', 'gates', 'choice', 'Gate evidence',
    'Who is trusted that the checks passed: Ravenseat running them itself (own), your CI (external), or the track\'s own ' +
    'word (off). Own is the default, because a track could write a green result it never got. Own: receive and merge ' +
    'run the gates themselves and check your answers and edits against the owner log. External: a green CI check on ' +
    'the same commit counts as the full gate. Off: the track\'s own word counts.', {
      choices: ['own', 'external', 'off'],
      weakens: rankWeakens(['own', 'external', 'off']),
      protects: 'A track that writes a green gate result or an owner row it never got, and has it believed at receive and merge.',
      whyNot: 'External trusts a CI run you do not see, under the check names you list. Off believes the track\'s ' +
        'gates=OK and every owner row in the queue file. A project with empty gates.quick and gates.full runs nothing ' +
        'under own anyway, so off saves no time there; it only removes the owner row check.',
      changes: 'External: a green listed check on the same commit counts as the full gate; the quick gates still run ' +
        'here and owner rows are checked. Off: receive and merge take gates=OK as given and owner rows are not checked. ' +
        'Doctor will report it.',
    }),
  row('gateEvidence.external', 'gates', 'list', 'External checks that count',
    'The GitHub check names (workflow or job) whose green run on the same commit counts as the full gate in mode ' +
    'external. Empty = none counts, and the full gate runs here.'),
  // Friction: an owner row the owner log does not know stops receive and merge (cli/merge/evidence.mjs) until
  // `owner-log accept`. On by default (a track could write an owner answer it never got). Off skips only that check;
  // before, the only way out was gateEvidence.mode off, which also drops the gate evidence. Here, not under Tests and
  // evidence (at its cap of 25 rows): it sits next to gateEvidence.mode, which also switches it off.
  row('ownerLog.check', 'gates', 'onoff', 'Check owner rows against the owner log',
    'Receive and merge stop when a task relies on an owner row (an answer, edit or approval) that no ravenseat command ' +
    'recorded; ravenseat owner-log accept <id> --by owner confirms it. Off: no check; the gates still run.', {
      weakens: offWeakens,
      protects: 'A track writing an owner answer or approval into queue.json that you never gave.',
      whyNot: 'Without the check, a row in the queue file counts as your word whoever wrote it.',
      changes: 'Owner rows in queue.json are believed as they are at receive and merge. Doctor will report it.',
    }),
  row('baseGate.enabled', 'gates', 'choice', 'Base gate after merge',
    'After a merge the base branch\'s new tip is checked; a red base stops further merges until it is green again.', {
      choices: ['auto', true, false],
      weakens: offWeakens,
      protects: 'Merging more tracks on top of a base branch that is already red.',
      whyNot: 'A red base hides which merge broke it, and every later track is checked against broken code.',
      changes: 'The tip is not checked after a merge, and a red base does not stop the next one. Doctor will report it.',
    }),
  row('baseGate.commands', 'gates', 'list', 'Base gate commands',
    'Empty = the quick gates. A list runs after the quick gates (for example the full gate).'),
  row('baseGate.timeoutSec', 'gates', 'integer', 'Gate time limit (seconds)',
    'The timeout for the whole base gate that runs after a merge, shared by its commands (900 by default); a track\'s ' +
    'own gate run uses it too unless gates.timeoutSec is set. Raise it when your gates keep timing out.', BASIC),
  row('baseGate.tailLines', 'gates', 'integer', 'Base gate output lines kept',
    'The output lines kept for the fix task. Empty = the done command\'s value.'),
  row('baseGate.flakyRerun', 'gates', 'onoff', 'Rerun a red base gate once',
    'A red base gate reruns only the failed commands once on the same commit; green then is a flaky finding.'),
  // IN-19 (a review signal, lib/reviewSignals.js; under Gates since Review and agents is full and it is about gates).
  // Friction: one security review, only when the signal fires; it stops nothing by itself and costs 0 tokens when it
  // does not fire. On: in a real run a track loosened a check and only an ad hoc security review found the hole (then
  // another, across three fix rounds). paths and words extend it under review.signals.loosening.
  row('review.signals.loosening.enabled', 'review', 'onoff', 'Security review for a loosened gate or check',
    'A delivery that makes a gate, check or guard less strict (a guard line removed, a comparison changed, an ' +
    'allow-list entry added, a new early return or skip) lifts reviewer-security in, with file:line per hit. Off: ' +
    'only the class and the other review signals decide.', {
      weakens: offWeakens,
      protects: 'A class K or U delivery that quietly loosens a gate or guard, merged without a security review.',
      whyNot: 'A loosened check is a hole that the check itself can no longer catch; only a reviewer sees it.',
      changes: 'A loosened gate, check or guard gets no extra reviewer for it. Doctor will report it.',
    }),

  // ---- 5. Tests and evidence ----
  // What makes a green gate worth something: the tests a track adds or removes, red on base and the QA evidence. Split
  // out of Gates by the owner decision of 2026-11-17 (H2); the keys stayed. The two test weakening switches are basic.
  row('gates.redOnBase', 'tests', 'object', 'Prove that new tests catch the bug',
    'Off until you set a test command, since Ravenseat must know how to run one test file. On: at receive, a track\'s ' +
    'new tests must pass with the change and at least one must fail without it, which shows the test really catches ' +
    'the bug. Only a warning, because a pure refactor rightly has no failing test. The two fix rows in this group need it.',
    { protects: 'A new test that passes with or without the change, so it proves nothing about the bug.' }),
  row('gates.redOnBaseStrict', 'tests', 'onoff', 'A fix needs a proven red test',
    'Off by default: a fix task without a test that fails on the base gets one warning at receive. On: merge stops on it, ' +
    'and the owner can merge past it with --allow-no-test, which is logged. Needs gates.redOnBase.', {
      weakens: offWeakens,
      protects: 'A fix merged with no test that fails without it, so the same bug can come back unnoticed.',
      whyNot: 'Fixes without a proven red test are only warned about and logged as fixed without test.',
      changes: 'Merge no longer stops on a fix without a proven red test; receive still warns.',
    }),
  row('gates.fixWithoutTestWarning', 'tests', 'onoff', 'Warn about a fix without a red test',
    'Needs gates.redOnBase, which is off until you set a test command. A fix task whose red on base check proves no ' +
    'test gets one FIX WITHOUT TEST line at receive, so you see that the bug may come back. On by default: it is one ' +
    'line and stops nothing.', {
      weakens: offWeakens,
      protects: 'A fix that comes in with a test that would pass without it, read past as one more red on base line.',
      whyNot: 'The fix-specific line names the task it fixes, so the owner sees the bug may come back.',
      changes: 'Receive prints only the plain red on base line; the finding log still marks the row fixed without test.',
    }),
  row('testWeakening.enabled', 'tests', 'onoff', 'Test weakening warning',
    'Receive warns about deleted or moved test files and added skip or focus markers.', {
      ...BASIC,
      weakens: offWeakens,
      protects: 'A track that gets green by deleting, moving or skipping tests.',
      whyNot: 'A green gate means little when the tests that would fail were taken away in the same change.',
      changes: 'Receive no longer reports deleted tests or added skip markers. Doctor will report it.',
    }),
  row('testWeakening.focusStop', 'tests', 'onoff', 'Stop on a focus marker',
    'A focus marker (.only, fit, fdescribe) on an added line stops the merge, since the other tests never ran.', {
      weakens: offWeakens,
      protects: 'A merge where only the focused tests ran.',
      whyNot: 'With .only in place the rest of the suite is skipped, so the gate says green without checking it.',
      changes: 'A focus marker gives only a warning, and the merge goes on. Doctor will report it.',
    }),
  // A log row only: the warning and the focus stop are their own rows, so off weakens no guard (owner decision 2026-11-17).
  row('testWeakening.findingLog', 'tests', 'onoff', 'Log test weakening as a finding',
    'What the test weakening check finds also becomes a finding log row, classed as a weak test. Nothing is printed. ' +
    'Off: no such row; the warning and the focus stop stay, so no guard is weaker.'),
  // Friction: none. It appends about 250 bytes to a local, gitignored file after a run that has already ended, the file
  // is cut to its newest 1000 rows past 512 KB, and a failed write is ignored, so it can never slow or stop a run. On by
  // default (TC-1, 2026-11-19): the pick of test:changed and the time a run takes can only be judged from rows that were
  // there all along. A log row only, so off weakens no guard.
  row('testRuns.log', 'tests', 'onoff', 'Log test runs',
    'Each test:changed and plain npm test run in this repo is one row in a local file (time, mode, picked and total ' +
    'files, run time, exit, test and failed counts), read with node scripts/test-changed.mjs --stats. Off: no rows.'),
  // Friction: a 0.5 s CPU sample before vitest starts; on a busy machine the run gets fewer workers, so it can take
  // longer, but it stops nothing. On by default (roadmap 0s V9): under load the 60 s timeouts and worker RPC timeouts
  // gave false reds, which cost a rerun each. Off: the vitest config's values always. In Machine load (GF-4, 2026-12-02):
  // it is about the machine, not about what a test proves, and Tests and evidence is at its cap of 25 rows.
  row('testChanged.adaptLoad', 'load', 'onoff', 'Adapt test runs to load',
    'test:changed measures the load before it starts vitest. With CPU at least 70 % or free memory under 20 % it runs ' +
    'with a quarter of the cores and 120 s timeouts, and says so in one line. RAVENSEAT_TEST_LOAD=off turns it off for ' +
    'one run. Off (the default): the vitest config\'s workers and timeouts, or the fixed values below.'),
  row('testChanged.workers', 'load', 'integer', 'Fixed test workers',
    'A fixed vitest worker count for every test:changed run and quick gate, said in one line. Empty = the vitest ' +
    'config (half the cores).'),
  row('testChanged.testTimeoutSec', 'load', 'integer', 'Fixed test time limit (seconds)',
    'A fixed vitest test and hook time limit for every test:changed run and quick gate, said in one line. Empty = the ' +
    'vitest config (60 s).'),
  row('testWeakening.testPaths', 'tests', 'list', 'More test paths',
    'More file patterns that count as test files for the test weakening warning, on top of the usual ones (the same ' +
    'pattern rules as protectedPaths).'),
  row('testWeakening.markers', 'tests', 'list', 'More skip markers',
    'More regular expressions for an added line in a test file.'),
  // GF-4 (lib/testWeakening.js silentTests). Friction: none. Text work on the added lines receive already has (0 tokens,
  // no run), one more part of the same WARN line, never a stop. On by default: a test that returns before its first
  // assertion or only logs is green whatever the code does. Off is less advice, not a weaker guard: no weakens, like
  // testWeakening.findingLog (the deleted test, skip and focus checks are their own rows).
  row('testWeakening.silentSkip', 'tests', 'onoff', 'Warn about an added test that cannot fail',
    'An added JS or TS test (it or test) whose body returns before its first assertion, or only logs, is one more ' +
    'part of the test weakening warning at receive. Never a stop. Off: no such part; the rest of the warning stays.'),
  row('qa.evidenceTypes', 'tests', 'list', 'Evidence types',
    'The kinds of QA evidence a track may report on an EVIDENCE line, such as a screenshot or a test run. Receive asks ' +
    'for evidence on the labels in qa.evidenceLabels.'),
  row('qa.autoTypes', 'tests', 'list', 'Automatic evidence types',
    'Evidence types closed by `ravenseat qa auto --run` when the auto command is green.'),
  row('qa.manualTypes', 'tests', 'list', 'Manual evidence types',
    'Evidence types a person gathers by hand. They are collected in one manual round for many tasks, not one at a time.'),
  row('qa.autoCommand', 'tests', 'object', 'Automatic evidence command',
    'The command `qa auto --run` runs, with {refs} and {id}. Empty = qa auto only lists.'),
  row('qa.evidenceLabels', 'tests', 'list', 'Labels that need evidence',
    'Receive warns when a task with one of these labels delivers without evidence.'),
  // RA-1 (lib/receiveClaims.js). Friction: none. Reads the time log and git log receive already has (0 tokens); WARN
  // lines and a package section, never a stop. On: a claim with nothing logged behind it is what the reviewer should
  // see first, and off saves nothing. A display only, so off weakens no guard (receive runs the gates itself anyway).
  row('receiveChecks.claims', 'tests', 'onoff', "Check the track's claims against the log",
    'At receive, gates=OK, probe red then green and newly added tests on the RESULT line are held against the ' +
    "track's gate runs in the time log; each claim with no run behind it is one warning line in the output and the " +
    'review package. Never a stop. Off: none of it.'),
  // LN-2 (lib/receiveClaims.js fixRoundWarnings). Friction: none. The numstat and name-status of the round's diff (0
  // tokens); WARN lines, never a stop. On: a fix round that grows or leaves its lane is what a delta review can miss.
  row('receiveChecks.fixRoundLimits', 'tests', 'onoff', 'Hold a fix round to its limits',
    "At receive of a fix round, its own diff is checked: quick gates green (when set), only the task's owned " +
    'files, no protected path (a contract change) and at most the line limit below. Each breach is one warning ' +
    'line in the output and the review package. Never a stop. Off: none of it.'),
  // Friction: none, a threshold for a warning. 200: a fix is a few dozen lines; past 200 it is new work.
  row('receiveChecks.fixRoundMaxLines', 'tests', 'integer', 'Fix round line limit',
    'Changed lines (added plus removed) a fix round may have before receive warns. A warning only.'),
  // RCV-1. Category load, not tests: tests is at its cap of 25 rows (settingsRegistry.test.ts); a wide gate deferred is machine load saved.
  row('receiveChecks.wideProbe', 'load', 'text', 'Wide gate probe', 'A command receive runs in the track worktree before the quick gate (with QUEUE_GATE_BASE). A line starting with FULL, or a pick line "<n> of <total> test files" at or above receiveChecks.wideShare, means the gate would run most of the suite: receive skips it and the batch gate decides. Empty: off.'),
  row('receiveChecks.wideShare', 'load', 'number', 'Wide gate share', 'The share of the test files (over 0, at most 1) from which the wide probe\'s pick counts as wide. Default 0.6.'),
  row('receiveChecks.planBudgetSec', 'load', 'object', 'Receive plan time budget', 'Seconds per class (U, K, D, D+) the receive probe\'s estimate may reach before the quick gate is deferred to the batch/pre-push gate, marked unverified. Default U 20, K 45, D 180, D+ 300; 0 or false turns one off.'),
  // Audit gap 1 (cli/merge/receiveChecks.mjs unregisteredQuestionStop). Friction: one short fix round when a track
  // wrote a question as free text. On: a free-text question reaches the owner with no context and no recommendation.
  row('receiveChecks.unregisteredQuestions', 'review', 'onoff', 'Send back unregistered owner questions',
    'At receive, a track whose RESULT says ownerQuestions=<n> but registered fewer questions with ravenseat question ' +
    'is stopped before review and sent back as a fix round, with the exact command and every card field. Off: one ' +
    'note, and the question reaches the owner as a card marked "Not filled in by the agent" with no recommendation.'),

  // ---- 6. Checks tab and learning ----
  // The Checks tab and everything that suggests a guard: the inspection queue, known bugs and the learning loop over the
  // finding log (learning.* stays the key space). The category's note explains the shared cap of three proposals (M7).
  row('checksPanel.mode', 'learning', 'onoff', 'Show the Checks tab',
    'The Checks tab with suggested checks. Not set, it follows the guidance switch.', QUEUE),
  row('checksPanel.marker', 'learning', 'onoff', 'Red dot on the Checks tab',
    'A small red dot on the Checks tab while an important suggestion is open, so you notice it without opening the ' +
    'tab. Off hides the dot for every reason; the suggestions stay. learning.guardFailedMarker only decides whether a ' +
    'guard that did not hold lights it.', QUEUE),
  row('gates.fromKnownBugs', 'learning', 'choice', 'Gates from known bugs',
    'A known bug that can happen again becomes a gate task: propose (you approve), auto or off.', {
      choices: ['propose', 'auto', 'off'],
      weakens: (v, std) => v === 'auto' && std !== 'auto',
      protects: 'Tasks, and the tokens they use, that start without your approval.',
      whyNot: 'Auto approves every proposed gate task at once; each one runs an agent and uses tokens without asking.',
      changes: 'Gate tasks from known bugs are approved by the queue itself. Doctor will report it.',
    }),
  row('gates.testCovers', 'learning', 'onoff', 'A test in the delivery covers the known bug',
    'When the track reports a known bug and the same delivery has a test for that file, receive recommends no gate ' +
    'task (and prints the command to propose it anyway) instead of a proposal that waits for you. On by default, ' +
    'since the regression test already guards the place. Off: such a bug is always proposed as a gate task.'),
  row('inspection.mode', 'learning', 'choice', 'Propose a guard for a failure that repeats',
    'When the same failure shows up in the gates or CI again and again, Ravenseat proposes one task to build a guard ' +
    'for it; you approve or decline. On by default, since a proposal only waits for your answer. Off: no such ' +
    'proposals, and the Checks card with recipes for failures that keep coming back (and its Build as gate button) is ' +
    'hidden too. Nothing is stopped either way.', {
      ...BASIC,
      choices: ['on', 'off'],
    }),
  row('inspection.minRepeats', 'learning', 'integer', 'Repeats before a proposal',
    'How many separate tasks, branch days or CI commits must fail the same way before it is proposed.'),
  row('inspection.windowDays', 'learning', 'integer', 'Inspection window (days)',
    'Only failures from this many recent days count toward a proposal (30 by default), so a failure fixed for good ' +
    'long ago is not proposed again.'),
  row('inspection.registryFile', 'learning', 'text', 'Guard registry file',
    'The tracked list of guards and what each one guards against, relative to the project root.', { edit: 'file' }),
  // The repeat count on class and area (lib/findingRepeats.js). The count and the guard failed marker are on: they cost
  // no tokens, print nothing and stop nothing. The proposals are off: each one asks for the owner's time.
  row('learning.repeats', 'learning', 'onoff', 'Count failures that come back',
    'Counts failures of the same kind in the same part of the code, across tasks, from the finding log. It prints ' +
    'nothing and stops nothing; the Checks tab uses it to say that a guard did not hold and to suggest recipes. On by ' +
    'default, since it costs no tokens. Off also hides those.', {
      weakens: offWeakens,
      protects: 'A kind of failure that keeps coming back in one place, or past a guard, going unseen because each one ' +
        'was fixed alone.',
      whyNot: 'Without the count the Checks tab cannot say that a guard did not hold, and no guard is proposed.',
      changes: 'The guard failed card, its red marker and the guard proposals from the finding log are gone.',
    }),
  row('learning.windowDays', 'learning', 'integer', 'Repeat window (days)',
    'Only findings this recent count toward a repeat. A guard can be older.'),
  row('learning.areaRepeats', 'learning', 'integer', 'Repeats in one area',
    'How many incidents of a class in one area (separate tasks) make it due. A fix without a proven test counts twice.'),
  row('learning.projectRepeats', 'learning', 'integer', 'Repeats across the project',
    'How many incidents of a class in the whole project make it due when no single area is. An untested fix counts twice.'),
  row('learning.guardFailedMarker', 'learning', 'onoff', 'Red marker when a guard did not hold',
    'A failure class back where a guard for it was in place lights the red marker on the Checks tab, until a new ' +
    'guard or a fix with a proven test is in place there. It stops nothing. On by default: it is rare, and a guard ' +
    'that no longer holds is worth seeing. checksPanel.marker hides the dot for every reason.', {
      weakens: offWeakens,
      protects: 'A guard everyone trusts that no longer catches its own class.',
      whyNot: 'It is the one gap that always gets the red marker, and it is rare, so it does not nag.',
      changes: 'The guard failed card stays on the Checks tab at medium priority, without the red marker.',
    }),
  row('learning.proposals', 'learning', 'onoff', 'Propose guards from the finding log',
    'A class that keeps coming back in one area becomes one proposed gate task (you approve it). It shares one cap ' +
    'of three open proposals with the inspection queue and the gate lines. Off by default, like every opt-in check, ' +
    'since each proposal asks for your time.'),
  // GF-3 (in this group, beside the proposals it feeds, XR-3). Friction: one more line in every reviewer prompt and a few
  // tokens per H/M finding in each answer; a missing field is one warning line at merge, never a stop. Off by default
  // because it costs tokens on every review; on, the findings say what could have caught them.
  row('review.catchableBy', 'review', 'onoff', 'Ask reviewers what could have caught a finding',
    'Each reviewer prompt gets one line asking for `catchable_by: gate|probe|test|instruction|no` on every H and M ' +
    'finding; the value is stored on the finding log row. A finding without it gives a warning line, never a stop. ' +
    'With learning.proposals on, gate, probe, test and instruction become proposals for you. Off: the prompts are as before.'),
  // The database probe recipes (0i section 3.8). Off by default: a probe gate is heavy, needs a running database, and
  // is the one kind of gate that can change data elsewhere when it points at the wrong host. On, it only shows a recipe;
  // building one still takes the owner's click and approve, and the mission demands the host check and the rollback.
  row('learning.dbProbes', 'learning', 'onoff', 'Database probe recipes',
    'Off by default: a probe gate is heavy, needs a running database and can change data when it points at the wrong ' +
    'one. On: for access control and migration failures that keep coming back, the Checks tab shows a recipe for ' +
    'database probes (pgTAP, supabase test db, testcontainers), only when a local or throwaway database is found. A ' +
    'gate built from it must check that its database host is local before it writes, and roll back. Turn on ' +
    'dbGuard.localOnly too, so such a gate is refused when it points at a shared database.'),
  // Recipe precision (0i step 9, lib/recipePrecision.js). On by default, as the plan says (damped automatically): it only
  // moves a recipe the owner keeps declining from the card to the list, never stops work or hides a class, and the owner
  // can show one recipe again (ravenseat checks recipe <id> show). Off, every recipe whose `when` holds is offered.
  row('learning.recipeDamping', 'learning', 'onoff', 'Stop offering recipes you keep declining',
    'A recipe whose gate proposals are seldom accepted is listed on the Checks tab with its numbers, but no longer ' +
    'offered on the card. On by default, so a recipe you keep saying no to stops asking. It stops nothing, and ' +
    'ravenseat checks recipe <id> show offers one again. Off: every recipe that fits is offered.'),
  row('learning.recipeMinProposals', 'learning', 'integer', 'Decided proposals before damping',
    'How many of a recipe\'s proposals must be accepted or declined before it can be damped. Waiting ones do not count.'),
  row('learning.recipeMinProposalsDb', 'learning', 'integer', 'Decided proposals before damping a database recipe',
    'The same for a database probe recipe. Higher, since they are few and often declined for their cost.'),
  row('learning.recipeMinAccepted', 'learning', 'integer', 'Accepted share that keeps a recipe (percent)',
    'A recipe below this share of accepted proposals, after enough are decided, is damped. 1 to 100.'),
  // CI parity for a built gate guard (0i step 9b, lib/quickGate.js). All on: the card only offers, and its write takes
  // the owner's click, only ADDS a command to gates.quick and is refused from a track worktree; the lift only orders the
  // CI cards (never the red marker, section 3.9); the idle line is INFO. None of them stops work or runs a command, so
  // off is less advice, not a weaker guard: no weakens (owner decision 2026-11-17), like scopeNotes.* and client.canary.
  row('learning.quickGateCard', 'learning', 'onoff', 'Suggest adding a built guard to the quick gate',
    'A gate guard in the registry whose command is not in gates.quick gets a card on the Checks tab: one click (or ' +
    'ravenseat checks quick-add <G-n>) adds that command at the end of gates.quick, so every track runs it. Nothing ' +
    'runs from the card, and the write can only add a command, never remove or replace one. On by default, since you ' +
    'still decide. Off: no card, and no guard is weaker.'),
  row('learning.ciParityLift', 'learning', 'onoff', 'Point out a guard that CI skips',
    'When a gate guard\'s kind of check (tests, types, lint) is not run in CI, the cards tests-in-ci and quality-in-ci ' +
    'are put first in their priority and name the guard. They are never raised to the red marker. On by default, ' +
    'since it only changes the order. Off: the usual order, and no guard is weaker.'),
  // One row for the idle guard line (0x L2): the number of days, 0 for off. The old switch learning.idleGuardInfo is
  // no row; false in a file still turns the line off (lib/queueConfig.js resolveOwn), and setting the number turns that
  // switch on with it (cli/settings.mjs).
  row('learning.idleGuardDays', 'learning', 'integer', 'Note a guard that has never run (days)',
    'ravenseat guards and ravenseat doctor give one INFO line for a gate guard with 0 runs since it was built, this ' +
    'many days after it was built. 7 by default, since a guard that never runs protects nothing. It is INFO only and ' +
    'never stops anything. 0 turns it off: no line (the registry still shows 0 runs), and no guard is weaker. The old ' +
    'learning.idleGuardInfo false in queue.config.json still turns it off.'),
  // GF-4 (lib/guardRegistry.js withoutFixture, cli/inspection.mjs fixtureDoctorLine). Friction: none. Doctor reads the
  // registry and checks that each named file exists (0 tokens), never runs a fixture and never stops anything. On by
  // default: a gate never shown red may never fire, so it looks like protection and is not. Off is less advice, not a
  // weaker guard: no weakens, like learning.idleGuardDays.
  row('learning.fixtureCheck', 'learning', 'onoff', 'Note a gate guard with no red fixture',
    'ravenseat doctor gives one INFO row for active gate guards in the registry with no red fixture: a test file that ' +
    'is red without the guard, named with ravenseat guards fixture <G-n> <path>. Doctor only checks that the file ' +
    'exists and never runs it. On by default, since it stops nothing. Off: no row, and no guard is weaker.'),
  // tc1 item 5 (lib/guardLog.js packageSuggestions). Friction: none; doctor reads the time log it already reads (0
  // tokens) and never installs anything. 3 by default: one or two asks are a one-off reach for a tool, three in a week
  // (the same number as guards.askRepeatHint) is a habit worth one install. 0 = off, and no guard is weaker.
  row('learning.packageSuggestAt', 'learning', 'integer', 'Suggest a package agents keep asking for',
    'ravenseat doctor gives one INFO line for a package queue agents tried to run with npx this many times in the last ' +
    '7 days although the project does not have it (the push guard\'s npx-unknown rows), with the install command to ' +
    'consider, e.g. npm i -D eslint. A suggestion only: nothing is installed. 3 by default; 0 = off.'),
]);

module.exports = { ROWS };
