// =============================================================
// lib/kickstart.js: what `ravenseat kickstart` knows: which checks the project already has, and the next step toward a small
// set of controls. Pure logic: the files, git and the queue are passed in.
//
// The aim is understanding, not a setup to finish. A user who has never heard of CI reads one plain step with why it
// matters, and decides. Nothing here starts work or spends tokens: a step becomes a PROPOSED task the owner approves, and
// a step the owner cancelled stays declined. Ravenseat holds no stack-specific setup code: the track agent writes it in
// the user's own repo, from the mission below.
//
//   detectChecks({ exists, read, list? })  the project's own check commands (Node/TypeScript, Python, Go, Rust, .NET), each with its
//                                      source; in a monorepo also the packages' (TTM-4, lib/workspaces.js) and `workspace`;
//                                      Makefile, justfile and Taskfile targets (ECO-2: make test, just check, task lint)
//                                      and `sharedLinks` proposals (.venv, Rust's target), never run or written
//   gateLists(checks, targeted)        those commands as gates.quick and gates.full
//   targetedTest({ exists, read })     the targeted quick test gate (vitest `--changed {base}`, jest `--changedSince
//                                      {base}`), or null (base1, MERGE-REUSE-1)
//   fastProof({ exists, read, quick })  whether the delta proof before push (DP-1) works with that quick list (DP-3)
//   gatePrograms(commands), programFound(p, o)   the programs gate commands start, and whether one is installed
//                                      (doctor's gates line, cli/doctorBaseline.mjs); nothing is run
//   steps({ facts, tasks })            the steps in order, each with a state; see STATES
//   nextStep(list)                     the first step the owner can act on now
//
// Used by: cli/kickstart.mjs, cli/doctorBaseline.mjs. Tested in: lib/__tests__/kickstart.test.ts and __tests__/kickstartFlow.test.ts.
// =============================================================

/** done: in place. next: can be acted on now. queued: a task exists. declined: the owner cancelled it. later: waits on an earlier step. */
const STATES = ['done', 'next', 'queued', 'declined', 'later'];

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** npm's placeholder from `npm init`: it always fails, so it is not a check. */
const isPlaceholderTest = (script) => /no test specified/i.test(String(script));

/** The command that runs a package.json script, for the package manager the lockfile shows. */
function nodeRunner(exists) {
  if (exists('pnpm-lock.yaml')) return { name: 'pnpm', test: 'pnpm test', run: (s) => `pnpm run ${s}` };
  if (exists('yarn.lock')) return { name: 'yarn', test: 'yarn test', run: (s) => `yarn run ${s}` };
  if (exists('bun.lockb') || exists('bun.lock')) return { name: 'bun', test: 'bun run test', run: (s) => `bun run ${s}` };
  return { name: 'npm', test: 'npm test', run: (s) => `npm run ${s}` };
}

/**
 * SCAN-SETUP-1 (H5): a script that changes files or never ends is no gate: --fix, --write, --watch (--watchAll) or -w in its
 * text. --watch=false turns the watch off, and --fix-dry-run changes nothing.
 */
const UNSAFE_SCRIPT = /(?:^|[\s"'])(?:--fix|--write|--watch(?:All)?|-w)(?![\w-]|=false\b)/;
const isUnsafe = (script) => UNSAFE_SCRIPT.test(String(script));

const TYPE_SCRIPTS = ['typecheck', 'type-check', 'check-types', 'tsc'];
/** The package.json script each kind of check runs, or null. */
const SCRIPT_FOR = {
  types: (scripts) => TYPE_SCRIPTS.find((s) => scripts[s]) ?? null,
  lint: (scripts) => (scripts.lint ? 'lint' : null),
  test: (scripts) => (scripts.test && !isPlaceholderTest(scripts.test) ? 'test' : null),
  build: (scripts) => (scripts.build ? 'build' : null),
};
const CHECK_SCRIPTS = [...TYPE_SCRIPTS, 'lint', 'test', 'build'];

/** A word for the shell: kept as is when it is plain, else in double quotes. */
const shellWord = (s) => (/^[\w@./:+=-]+$/.test(s) ? s : `"${String(s).replace(/"/g, '\\"')}"`);

/**
 * TTM-4: the command that runs one workspace package's script from the root, the way its package manager selects a
 * workspace: pnpm --filter, yarn workspace (by name), npm --workspace=<folder>, bun --cwd.
 */
function workspaceRun(manager, p, script) {
  const dir = shellWord(p.dir);
  if (manager === 'pnpm') return `pnpm --filter ${shellWord(p.name ?? `./${p.dir}`)} run ${script}`;
  if (manager === 'yarn') return p.name ? `yarn workspace ${shellWord(p.name)} run ${script}` : `yarn --cwd ${dir} run ${script}`;
  if (manager === 'bun') return `bun --cwd ${dir} run ${script}`;
  return script === 'test' ? `npm test --workspace=${dir}` : `npm run ${script} --workspace=${dir}`;
}

/**
 * The root's checks, kind by kind. TTM-4: in a workspace, a kind the root has no check for is filled from the packages
 * that have that script (one check per package), so a monorepo with its linter in packages/a is not "no linter". A root
 * check of a kind wins: a root `lint: turbo run lint` already runs every package's lint. A script that is not safe as a
 * gate (isUnsafe) counts as not there, and is added to `leftOut`.
 */
function nodeChecks(exists, read, ws, leftOut) {
  const safeScripts = (all, from) => {
    const safe = {};
    for (const [name, text] of Object.entries(all)) {
      if (!CHECK_SCRIPTS.includes(name)) continue;
      if (isUnsafe(text)) leftOut.push({ script: name, text: String(text), source: from });
      else safe[name] = text;
    }
    return safe;
  };
  const source = 'package.json';
  const pkg = parseJson(read(source) ?? '');
  const scripts = safeScripts(pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {}, source);
  const packages = (ws?.packages ?? []).map((p) => ({ ...p, scripts: safeScripts(p.scripts ?? {}, `${p.dir}/package.json`) }));
  const run = nodeRunner(exists);
  const out = [];
  for (const kind of ['types', 'lint', 'test', 'build']) {
    const script = SCRIPT_FOR[kind](scripts);
    if (script) {
      out.push({ kind, command: script === 'test' ? run.test : run.run(script), source });
      continue;
    }
    if (kind === 'types' && exists('tsconfig.json')) {
      out.push({ kind, command: 'npx tsc --noEmit', source: 'tsconfig.json' });
      continue;
    }
    for (const p of packages) {
      const own = SCRIPT_FOR[kind](p.scripts);
      if (own) out.push({ kind, command: workspaceRun(run.name, p, own), source: `${p.dir}/package.json` });
    }
  }
  return out;
}

/** The workspace as kickstart lists it: each package with its check scripts (types, lint, test, build). */
function workspaceFacts(ws) {
  const pick = (scripts) => Object.fromEntries(CHECK_SCRIPTS.filter((s) => typeof scripts?.[s] === 'string').map((s) => [s, scripts[s]]));
  return {
    tools: ws.tools,
    packages: ws.packages.map((p) => ({ dir: p.dir, name: p.name, scripts: pick(p.scripts) })),
    total: ws.total,
    more: ws.more,
  };
}

function pythonChecks(exists, read) {
  const pyproject = read('pyproject.toml') ?? '';
  const prefix = exists('uv.lock') ? 'uv run ' : exists('poetry.lock') ? 'poetry run ' : '';
  const out = [];
  if (/^\[tool\.mypy\]/m.test(pyproject) || exists('mypy.ini'))
    out.push({ kind: 'types', command: `${prefix}mypy .`, source: exists('mypy.ini') ? 'mypy.ini' : 'pyproject.toml' });
  if (/^\[tool\.ruff/m.test(pyproject) || exists('ruff.toml'))
    // --no-fix: with fix = true in the project's config a plain check rewrites files, and a gate must change none.
    out.push({ kind: 'lint', command: `${prefix}ruff check --no-fix .`, source: exists('ruff.toml') ? 'ruff.toml' : 'pyproject.toml' });
  if (/^\[tool\.pytest/m.test(pyproject) || exists('pytest.ini') || exists('tests'))
    out.push({ kind: 'test', command: `${prefix}pytest`, source: exists('pytest.ini') ? 'pytest.ini' : exists('tests') ? 'tests/' : 'pyproject.toml' });
  return out;
}

/**
 * The project's own check commands, read from its files. Only what the files show; an unknown stack gives no checks, and
 * the /ravenseat:kickstart skill can then read the project itself.
 * TTM-4: with a workspace layout (lib/workspaces.js: pnpm, npm, yarn, Nx, Turborepo), `workspace` lists the packages
 * with their check scripts, and a kind the root lacks is filled from the packages (nodeChecks). `list` (the names in a
 * folder) expands the package globs; without it only plain folder names in the layout are found.
 * SCAN-SETUP-1: when the root gives no check, the folders one level down are read the same way (subfolderChecks), which
 * needs `list` too. `leftOut` names the package.json scripts that would change files or never end (isUnsafe).
 * @param {{ exists: (file: string) => boolean, read: (file: string) => string|null, list?: (dir: string) => string[] }} fsLike
 * @returns {{ stacks: string[], checks: { kind: string, command: string, source: string }[], workspace?: object,
 *   leftOut?: { script: string, text: string, source: string }[] }}
 */
function detectChecks(fsLike) {
  const found = folderChecks(fsLike);
  return found.checks.length ? found : subfolderChecks(fsLike, found);
}

/** Folders that hold installed, built or sample code, never a part of the project with checks of its own. */
const NOT_A_PART = new Set(['node_modules', 'vendor', 'third_party', 'dist', 'build', 'out', 'target', 'venv', 'env', 'examples', 'fixtures', 'testdata']);

/** Every folder one level down that has checks: each command as `cd <folder> && <command>`, each source with the folder in front. */
function subfolderChecks({ exists, read, list }, root) {
  if (typeof list !== 'function') return root;
  let names;
  try {
    names = list('') ?? [];
  } catch {
    return root; // error-ignored: a root that cannot be listed has no folders to look in
  }
  const stacks = new Set(root.stacks);
  const checks = [];
  const leftOut = [...(root.leftOut ?? [])];
  for (const dir of [...new Set(names.map(String))].sort()) {
    // A name the shell would read as more than a name is never put in a command.
    if (/^[.~-]|["'`$%!\\/;&|<>^\r\n]/.test(dir) || NOT_A_PART.has(dir.toLowerCase())) continue;
    const at = (f) => (f ? `${dir}/${f}` : dir);
    const sub = folderChecks({ exists: (f) => exists(at(f)), read: (f) => read(at(f)), list: (d) => list(at(d)) });
    for (const x of sub.leftOut ?? []) leftOut.push({ ...x, source: at(x.source) });
    if (!sub.checks.length) continue;
    for (const s of sub.stacks) stacks.add(s);
    for (const c of sub.checks) checks.push({ ...c, command: `cd ${shellWord(dir)} && ${c.command}`, source: at(c.source) });
  }
  return { ...root, stacks: [...stacks], checks, ...(leftOut.length ? { leftOut } : {}) };
}

/** The checks of one folder, from the files in it. */
function folderChecks({ exists, read, list }) {
  const stacks = [];
  const checks = [];
  const leftOut = [];
  const ws = require('./workspaces.js').readWorkspaces({ exists, read, list });
  if (exists('package.json')) {
    stacks.push(exists('tsconfig.json') ? 'Node/TypeScript' : 'Node');
    checks.push(...nodeChecks(exists, read, ws, leftOut));
  }
  if (exists('pyproject.toml') || exists('requirements.txt') || exists('setup.py')) {
    stacks.push('Python');
    checks.push(...pythonChecks(exists, read));
  }
  // U1 (P2): Go, Rust and .NET get their toolchain's own test and build commands (the marker file is all it needs:
  // each toolchain finds its tests itself). Before, they got empty gates and the agents ran no checks.
  if (exists('go.mod')) {
    stacks.push('Go');
    checks.push(
      { kind: 'lint', command: 'go vet ./...', source: 'go.mod' },
      { kind: 'test', command: 'go test ./...', source: 'go.mod' },
      { kind: 'build', command: 'go build ./...', source: 'go.mod' },
    );
  }
  if (exists('Cargo.toml')) {
    stacks.push('Rust');
    checks.push({ kind: 'test', command: 'cargo test', source: 'Cargo.toml' }, { kind: 'build', command: 'cargo build', source: 'Cargo.toml' });
  }
  const dotnet = dotnetMarker(list);
  if (dotnet) {
    stacks.push('.NET');
    checks.push({ kind: 'test', command: 'dotnet test', source: dotnet }, { kind: 'build', command: 'dotnet build', source: dotnet });
  }
  // ECO-2: a Makefile, justfile or Taskfile target named test, check, lint, typecheck or fmt is the project's own entry
  // point, so it replaces the check of the same kind read from the stack. Proposals only: nothing here runs a target.
  const own = taskRunnerChecks(exists, read);
  const ownKinds = new Set(own.map((c) => c.kind));
  const merged = [...checks.filter((c) => !ownKinds.has(c.kind)), ...own];
  const links = sharedLinkProposals(exists, stacks);
  return { stacks, checks: merged, ...(ws ? { workspace: workspaceFacts(ws) } : {}), ...(links.length ? { sharedLinks: links } : {}), ...(leftOut.length ? { leftOut } : {}) };
}

/** ECO-2: the target names a task runner file may hold, and the kind of check each one is. fmt is shown, never a gate. */
const RUNNER_TARGETS = Object.freeze({ typecheck: 'types', lint: 'lint', check: 'check', test: 'test', fmt: 'format' });
/** ECO-2: the task runner files, in the order a kind is taken from (the first file with the target wins). */
const RUNNER_FILES = Object.freeze([
  { files: ['Makefile', 'makefile', 'GNUmakefile'], program: 'make', names: (text) => makeTargets(text) },
  { files: ['justfile', 'Justfile', '.justfile'], program: 'just', names: (text) => justRecipes(text) },
  { files: ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml', 'taskfile.yaml'], program: 'task', names: (text) => taskfileTasks(text) },
]);

/** The target names of a Makefile: `name:` or `name another:` at the start of a line, not `name := value`. Pure. */
function makeTargets(text) {
  const out = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_][A-Za-z0-9_.\- ]*?)\s*::?(?!=)/.exec(line);
    if (m) for (const n of m[1].split(/\s+/)) if (n) out.add(n);
  }
  return out;
}

/** The recipe names of a justfile: `name:` or `name arg *args:` (an @ before it is quiet) at the start of a line. Pure. */
function justRecipes(text) {
  const out = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^(?:set|alias|export|import|mod)\s/.test(line)) continue;
    const m = /^@?([A-Za-z_][\w-]*)(?:\s+[^:=]*)?:(?!=)/.exec(line);
    if (m) out.add(m[1]);
  }
  return out;
}

/** The task names of a Taskfile.yml: the keys one level under the top-level `tasks:` key. Pure, no YAML library. */
function taskfileTasks(text) {
  const out = new Set();
  let inTasks = false;
  let indent = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^\S/.test(line)) {
      inTasks = /^tasks:\s*(?:#.*)?$/.test(line);
      indent = null;
      continue;
    }
    if (!inTasks) continue;
    const lead = /^\s*/.exec(line)[0].length;
    if (indent == null) indent = lead;
    if (lead !== indent) continue;
    const m = /^\s+["']?([\w:.-]+)["']?\s*:(?:\s|$)/.exec(line);
    if (m) out.add(m[1]);
  }
  return out;
}

/**
 * ECO-2: the checks a task runner file proposes (`make test`, `just check`, `task lint`), one per kind, from the first
 * file in RUNNER_FILES that has a target of that name. Read only: a target is never run here.
 */
function taskRunnerChecks(exists, read) {
  const out = [];
  const kinds = new Set();
  for (const runner of RUNNER_FILES) {
    const file = runner.files.find((f) => exists(f));
    if (!file) continue;
    const names = runner.names(read(file) ?? '');
    for (const [name, kind] of Object.entries(RUNNER_TARGETS)) {
      if (!names.has(name) || kinds.has(kind)) continue;
      kinds.add(kind);
      out.push({ kind, command: `${runner.program} ${name}`, source: file });
    }
  }
  return out;
}

/**
 * ECO-2: folders a worktree could link from the main tree (the sharedLinks key) beside node_modules: a Python .venv and
 * Rust's target folder, when they exist. A proposal line only: kickstart never writes sharedLinks.
 */
function sharedLinkProposals(exists, stacks) {
  const out = [];
  if (stacks.includes('Python') && exists('.venv')) out.push({ path: '.venv', why: 'the Python virtual environment, so a worktree skips a fresh install' });
  if (stacks.includes('Rust') && exists('target')) out.push({ path: 'target', why: "Rust's build folder, so a worktree skips a cold build" });
  return out;
}

/** The .NET solution or project file in the root (.sln, .slnx, .csproj, .fsproj, .vbproj), or null; needs `list`. */
function dotnetMarker(list) {
  if (typeof list !== 'function') return null;
  let names;
  try {
    names = list('') ?? [];
  } catch {
    return null; // error-ignored: an unreadable root gives no .NET checks
  }
  return [...names].map(String).sort().find((n) => /\.(?:sln|slnx|csproj|fsproj|vbproj)$/i.test(n)) ?? null;
}

/**
 * quick runs before every delivery, so it leaves out the build; full has everything. base1: with `targeted`
 * (targetedTest), quick runs that in place of the test check, and full keeps the whole suite.
 */
function gateLists(checks, targeted = null) {
  // ECO-2: the targeted form stands in for a package.json test check only, never for `make test` or `go test ./...`.
  const swap = (own, c) => own && c.kind === 'test' && (c.source == null || /package\.json$/.test(String(c.source)));
  const commands = (kinds, own = null) => checks.filter((c) => kinds.includes(c.kind)).map((c) => (swap(own, c) ? own : c.command));
  return { quick: commands(['types', 'lint', 'check', 'test'], targeted), full: commands(['types', 'lint', 'check', 'test', 'build']) };
}

/**
 * base1 (DP-3 rest, OQ-dp3-1 = yes, owner 06.12): the targeted quick test gate for a vitest project, the test script run
 * directly with `--changed {base}` (and --passWithNoTests, so a change no test reaches is green, not red): gates.mjs
 * fills {base} with the base commit in a quick or delta run and runs the whole suite without one (lib/deltaClass.js
 * fillBase). Only when the runner is vitest and package.json's test script is itself a plain vitest run
 * (lib/deltaClass.js bareVitest, not through another script): then the gate keeps the script's own arguments. Through
 * npx, which finds the project's own vitest whatever the package manager.
 * MERGE-REUSE-1 (owner 13.12): a Jest project gets the same narrow quick gate, `npx jest --changedSince {base}`
 * (jestTargeted), so a non-Vitest project does not run its whole suite in every quick gate. null otherwise (pytest and
 * the rest: not yet).
 * Friction: none here; it is a proposal that `kickstart gates --apply` writes only on the owner's word.
 * @param {{ exists: (f: string) => boolean, read: (f: string) => string|null }} fsLike
 * @returns {string|null}
 */
function targetedTest({ exists, read }) {
  const runner = require('./fixTests.js').suggestCommand({ exists, read }) ?? '';
  const script = String(parseJson(read('package.json') ?? '')?.scripts?.test ?? '').trim();
  if (/(?:^|\s)jest /.test(runner)) return jestTargeted(script);
  if (!/(?:^|\s)vitest /.test(runner)) return null;
  const DC = require('./deltaClass.js');
  if (!/^(?:npx\s+)?vitest\s/.test(script) || !DC.bareVitest(script)) return null;
  const parts = [/^npx\s/.test(script) ? script : `npx ${script}`, '--changed {base}'];
  if (!/(?:^|\s)--passWithNoTests\b/.test(script)) parts.push('--passWithNoTests');
  const command = parts.join(' ');
  return DC.bareVitest(command) ? command : null;
}

/**
 * Options that make a Jest run something other than a plain run of the suite: watch modes, its own change selection
 * (which `--changedSince {base}` replaces), a listing, a coverage run (whose thresholds a part of the suite can miss) or
 * output that is not the default reporter. A script with one of them gets no targeted form.
 */
const JEST_NOT_PLAIN = /(?:^|\s)(?:--watch\w*|--onlyChanged|-o|--changedSince\S*|--lastCommit|--findRelatedTests|--listTests|--coverage\S*|--collectCoverage\S*|--json|--outputFile\S*|--reporters?\S*|--showConfig|--clearCache|--init)(?=\s|=|$)/;

/**
 * MERGE-REUSE-1: the targeted quick gate for a Jest project: package.json's test script, when it is a plain `jest` run
 * (no shell text, no option in JEST_NOT_PLAIN), run through npx with `--changedSince {base}` and `--passWithNoTests`.
 * gates.mjs fills {base} as for vitest (lib/deltaClass.js fillBase: a flag value), and without a base drops the flag, so
 * the full gate and a run with no base run the whole suite. null for any other form. Pure.
 * @param {string} script the test script
 * @returns {string|null}
 */
function jestTargeted(script) {
  const s = String(script ?? '').trim();
  if (!/^(?:npx\s+)?jest(?:\s|$)/.test(s) || /[;&|`$<>(){}\r\n'"\\]/.test(s) || JEST_NOT_PLAIN.test(s)) return null;
  const parts = [/^npx\s/.test(s) ? s : `npx ${s}`, '--changedSince {base}'];
  if (!/(?:^|\s)--passWithNoTests\b/.test(s)) parts.push('--passWithNoTests');
  return parts.join(' ');
}

/**
 * DP-3: whether the fast push proof (DP-1's delta proof, `ravenseat gates --delta`, gates.deltaProof) works for this
 * project with these quick gates. It writes nothing and proposes no new key: the delta proof reads only what the project
 * already has (gates.quick, run against the proven base; the vitest config's include; vitest's per-file lines), so the
 * proposal is the gate lists `kickstart gates --apply` writes, plus this one line on what they give.
 * The runner comes from lib/fixTests.js suggestCommand (vitest, jest, mocha, node --test, pytest; no new detection).
 * Only vitest is ready: lib/deltaClass.js reads vitest's output and config, so any other runner gets a plain "not yet"
 * and a push keeps needing a full run on the tip, as before. Ready needs a quick command that is a plain `vitest run`
 * (lib/deltaClass.js bareVitest), the form whose failing and passed files the proof can read.
 * Friction: none. A line in `kickstart gates` and a field in `kickstart --json`; it stops nothing and runs nothing.
 * base1: `targeted` (vitest only) is the targeted quick test gate (targetedTest); the line names it when the gates do not
 * use it yet, never with targetedOn false (gates.targeted).
 * @param {{ exists: (f: string) => boolean, read: (f: string) => string|null, quick: string[], deltaProof?: boolean, targetedOn?: boolean }} o
 * @returns {{ runner: string|null, state: 'ready'|'not-plain'|'other-runner'|'no-runner'|'off', command?: string, targeted?: string, say: string }}
 */
function fastProof({ exists, read, quick, deltaProof = true, targetedOn = true }) {
  const form = require('./fixTests.js').suggestCommand({ exists, read });
  const known = ['vitest', 'jest', 'mocha', 'node --test', 'pytest'].find((r) => new RegExp(`(?:^|\\s)${r} `).test(form ?? '')) ?? null;
  if (!deltaProof)
    return { runner: known, state: 'off', say: 'off (gates.deltaProof is false), so a push needs a full gate run on exactly the tip.' };
  if (!known)
    return {
      runner: null,
      state: 'no-runner',
      say: 'no test runner Ravenseat knows was found (vitest, jest, mocha, node --test, pytest), so nothing is proposed: a push needs a full gate run on the tip.',
    };
  if (known !== 'vitest')
    return {
      runner: known,
      state: 'other-runner',
      say: `not for ${known} yet. The delta proof reads vitest's output only, so nothing is proposed: a push needs a full gate run on the tip.`,
    };
  const pkg = parseJson(read('package.json') ?? '');
  const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
  const command = (quick ?? []).find((c) => require('./deltaClass.js').bareVitest(c, scripts));
  // base1: the targeted form kickstart proposes (targetedTest), named in the line when the gates do not use it yet.
  const targeted = targetedOn ? targetedTest({ exists, read }) : null;
  if (!command)
    return {
      runner: known,
      state: 'not-plain',
      ...(targeted ? { targeted } : {}),
      say: 'not with these gates. Your tests run with vitest, but no quick gate is a plain `npx vitest run` (no coverage, reporter or watch option), which the delta proof needs to see which tests ran.',
    };
  const isTargeted = command.includes('{base}');
  return {
    runner: known,
    state: 'ready',
    command,
    ...(targeted ? { targeted } : {}),
    say:
      `ready. After a green \`ravenseat gates --full\`, a change of only tests and the root docs is proven before push by ` +
      `\`ravenseat gates --delta\`, which runs the quick gates (${command}, no build) instead of the full ones.` +
      (isTargeted
        ? ' That test gate runs only the tests related to the change since the base commit; with no base, and in the full gate, the whole suite.'
        : targeted
          ? ` Faster: \`${targeted}\` in gates.quick in place of ${command} runs only the tests the change reaches (the full gate keeps the whole suite).`
          : ''),
  };
}

/**
 * Gate commands that name a package.json script the project does not have: such a gate is red on every run. Only the
 * plain forms (`npm test`, `npm run lint`, `pnpm run x`, `yarn test`, `bun run x`); anything else is not judged.
 * @param {string[]} commands
 * @param {string|null} packageJson the text of package.json, or null when there is none
 * @returns {string[]} the commands that cannot run
 */
function missingScripts(commands, packageJson) {
  const pkg = parseJson(packageJson ?? '');
  const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
  return commands.filter((c) => {
    const m = /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([^\s-]\S*)/.exec(String(c).trim());
    if (!m) return false;
    // TTM-4: a script run in a workspace package (--workspace, -w, --filter, --cwd, --prefix) is not the root's script.
    if (/\s(?:--workspace|--workspaces|-w|--filter|-F|--cwd|--prefix|-C)(?:[\s=]|$)/.test(String(c))) return false;
    const named = /^\S+\s+run\s/.test(String(c).trim()) || m[1] === 'test';
    return named && !scripts[m[1]];
  });
}

/** One command that checks nothing: true, exit 0, an echo, an empty or exit-0-only node -e. */
const NO_OP =
  /^(?:true|:|exit(?:\s+0)?|cmd(?:\.exe)?\s+\/[cC]\s+exit(?:\s+0)?|echo(?:\s.*)?|node\s+(?:-e|--eval)\s+(["']?)\s*(?:process\.exit\(\s*0?\s*\)\s*;?)?\s*\1)$/i;

/**
 * The gate commands that check nothing (red team RT-17): a no-op as above, chained no-ops (&&, ;), or a package script
 * (npm test, npm run x, pnpm/yarn/bun) whose body is one. A gate list of only these is always green, whatever the code
 * does. Pure; a script that is not in package.json is not a no-op here (missingScripts reports it).
 * @param {string[]} commands
 * @param {string|null} packageJson the text of package.json
 * @returns {string[]}
 */
function noOpCommands(commands, packageJson) {
  const pkg = parseJson(packageJson ?? '');
  const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
  const plain = (c, depth = 0) =>
    String(c)
      .split(/&&|;/)
      .map((x) => x.trim())
      .every((x) => {
        if (NO_OP.test(x)) return true;
        const m = /^(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([^\s-]\S*)$/.exec(x);
        return !!m && depth < 3 && typeof scripts[m[1]] === 'string' && plain(scripts[m[1]], depth + 1);
      });
  return commands.filter((c) => typeof c === 'string' && c.trim() && plain(c));
}

/** Words the shell runs itself (sh and cmd.exe), so not a program on PATH. Compared in lower case. */
const BUILTINS = new Set([
  ':', '.', '[', '[[', 'true', 'false', 'cd', 'echo', 'exit', 'export', 'set', 'unset', 'source', 'test', 'eval', 'exec',
  'pushd', 'popd', 'type', 'command', 'builtin', 'read', 'printf', 'pwd', 'shift', 'return', 'wait', 'trap', 'ulimit',
  'umask', 'alias', 'if', 'then', 'else', 'fi', 'for', 'while', 'do', 'done', 'case', 'esac', '!', '{', '}',
  'call', 'rem', 'dir', 'copy', 'del', 'erase', 'md', 'mkdir', 'rd', 'rmdir', 'ren', 'rename', 'move', 'cls', 'ver',
  'vol', 'setlocal', 'endlocal', 'goto', 'start', 'title', 'chdir', 'mklink', 'assoc', 'ftype', 'path', 'prompt', 'break',
]);
/**
 * Not looked up: npm and npx come with Node (doctor checks node), and the script an npm command names is judged by
 * missingScripts. pnpm, yarn and bun are separate installs and are looked up.
 */
const NOT_LOOKED_UP = new Set(['npm', 'npx']);

/** A command line cut at &&, ||, ;, | and & outside quotes; a redirection like 2>&1 is not a cut. */
function segments(command) {
  const out = [];
  let cur = '';
  let quote = null;
  const s = String(command);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === '&' && s[i - 1] === '>') {
      cur += c;
    } else if (c === ';' || c === '|' || c === '&') {
      if (s[i + 1] === c) i++;
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * The programs the gate commands start, for doctor's "is it installed" check (red team scenario 14): per command
 * segment (split at &&, ||, ;, |, &), the first word after env assignments (FOO=1) and an opening "(", quotes removed.
 * Left out: shell builtins, npm and npx (see NOT_LOOKED_UP), and a word the shell expands ($VAR, $(...), backticks,
 * %VAR%, a glob), which cannot be judged without running it. Pure; nothing is run.
 * SCAN-SETUP-1 (H7): a `cd <folder>` first in the command is followed (`dir`). After any other cd the folder is not known,
 * so a relative path is left out too.
 * @param {string[]} commands
 * @returns {{ program: string, command: string, path: boolean, dir?: string }[]}  one per distinct program; `path` when the
 *   word names a file (has / or \), which the caller resolves from the repo root, or from `dir` in it
 */
function gatePrograms(commands) {
  const out = [];
  const seen = new Set();
  for (const command of commands ?? []) {
    if (typeof command !== 'string') continue;
    let dir = ''; // from the repo root; null when it is not known
    for (const [i, segment] of segments(command).entries()) {
      // Words with their quotes kept together ("C:\Program Files\x.exe" is one word), then the quotes removed.
      const words = (segment.trim().replace(/^\(+\s*/, '').match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []);
      while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
      const word = (words[0] ?? '').replace(/["']/g, '');
      if (/^(?:cd|chdir|pushd|popd)$/i.test(word)) {
        const to = (words[1] ?? '').replace(/["']/g, '');
        dir = i === 0 && words.length === 2 && !/^\s*\(/.test(segment) && !/^[~-]|[$`%*?]/.test(to) ? to : null;
        continue;
      }
      if (!word || /[$`%*?]/.test(word) || /^[<>]/.test(word)) continue;
      if (BUILTINS.has(word.toLowerCase()) || NOT_LOOKED_UP.has(word.toLowerCase())) continue;
      const isPath = /[\\/]/.test(word);
      const relative = isPath && !/^(?:[\\/]|[A-Za-z]:)/.test(word);
      if (relative && dir === null) continue;
      const from = relative && dir ? { dir } : {};
      const key = JSON.stringify([from.dir ?? '', word]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ program: word, command: command.trim(), path: isPath, ...from });
    }
  }
  return out;
}

/**
 * Is the program found the way a shell finds it? A path (has / or \) is resolved from `root` (an absolute one as is);
 * a bare name is looked for in each folder of `pathValue`. On Windows the PATHEXT endings are tried as well (also the
 * bare name, which Git Bash runs). Pure apart from the injected `isFile`.
 * @param {{ program: string, path: boolean, dir?: string }} p  from gatePrograms
 * @param {{ pathValue?: string, pathExt?: string, platform?: string, root: string, isFile: (file: string) => boolean,
 *   join: (...parts: string[]) => string, resolve: (...parts: string[]) => string, delimiter: string }} o
 */
function programFound(p, { pathValue = '', pathExt = '', platform = process.platform, root, isFile, join, resolve, delimiter }) {
  const endings = platform === 'win32' ? ['', ...String(pathExt || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  const tryAll = (base) => endings.some((e) => isFile(base + e) || isFile(base + e.toLowerCase()));
  if (p.path) return tryAll(resolve(p.dir ? resolve(root, p.dir) : root, p.program));
  return String(pathValue)
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => tryAll(join(dir.replace(/^"|"$/g, ''), p.program)));
}

/**
 * The gate commands that cannot run, with the reason: the one runnable check that doctor's gates row and `checks` share
 * (finding #16: `checks` said "In place" for a gate doctor failed). A command is not runnable when it names a package
 * script the project does not have (missingScripts) or starts a program that is not found (gatePrograms, programFound).
 * Pure apart from the injected `isFile` in `programOpts`; nothing is run.
 * @param {string[]} commands
 * @param {string|null} packageJson the text of package.json, or null
 * @param {object} programOpts the options programFound takes
 * @returns {{ command: string, kind: 'script'|'program', reason: string, program?: string, path?: boolean }[]}
 */
function unrunnableGates(commands, packageJson, programOpts) {
  const list = [...new Set((commands ?? []).filter((c) => typeof c === 'string').map((c) => c.trim()).filter(Boolean))];
  const scripts = new Set(missingScripts(list, packageJson));
  const out = [];
  for (const command of list) {
    if (scripts.has(command)) {
      out.push({ command, kind: 'script', reason: 'the script is not in package.json' });
      continue;
    }
    const gone = gatePrograms([command]).find((p) => !programFound(p, programOpts));
    if (gone) out.push({ command, kind: 'program', reason: `${gone.program} is not found${gone.path ? '' : ' on PATH'}`, program: gone.program, path: gone.path });
  }
  return out;
}

const NEVER_PUSH ='Never push, deploy or change settings on the git host. Report what the owner must do by hand.';

/** The files a first-check task may touch, for the stack that was found (the merge guard protects these otherwise). */
function firstCheckFiles(stacks) {
  if (stacks.some((s) => s.startsWith('Node'))) return ['package.json', 'package-lock.json', 'tests/'];
  if (stacks.includes('Python')) return ['pyproject.toml', 'tests/'];
  return [];
}

/** The tasks a step can become. Each is proposed: nothing starts before the owner approves it. */
const TASKS = {
  'first-check': (facts) => ({
    id: 'KS-CHECK',
    title: 'Add a first automatic check',
    content_min: 60,
    owned_files: firstCheckFiles(facts.stacks),
    mission:
      'The project has no automatic checks yet. Add the smallest useful one: a test runner that fits the stack, and one ' +
      'test of the most important behavior you can find, plus a project script that runs it (for Node: "test" in ' +
      'package.json). Do not add more tools than that, and do not edit queue.config.json. In track-result.md, say in plain ' +
      `words what the test protects and which command runs it. ${NEVER_PUSH}`,
    acceptance: [
      'One command runs the test and passes on the current code',
      'track-result.md shows that same command failing on a deliberate bug, which is then removed',
    ],
  }),
  secrets: () => ({
    id: 'KS-SECRETS',
    title: 'Keep secret files out of git',
    content_min: 30,
    owned_files: ['.gitignore', '.env.example'],
    mission:
      'Run `ravenseat doctor` and read its `secrets` lines. Add the local secret files to .gitignore (for example .env and .env.* ' +
      'with !.env.example), and add a .env.example with the variable names only, never the values. A secret that is ' +
      'already tracked in git must be changed by the owner, because removing the file does not clean the history: say ' +
      `so in track-result.md, with the file name and never the value. ${NEVER_PUSH}`,
    acceptance: ['No secret file shows as untracked and not ignored', 'track-result.md lists any key the owner must change'],
  }),
  ci: () => ({
    id: 'KS-CI',
    title: 'Run the checks on GitHub on every push',
    content_min: 45,
    owned_files: ['.github/workflows/ravenseat-gates.yml'],
    mission:
      'Write .github/workflows/ravenseat-gates.yml. It runs exactly the commands in gates.quick from queue.config.json on a push ' +
      'to the base branch and on pull requests, not a list of its own. Add the runtime setup and install step for this ' +
      'stack. Read the versions from the project (for example .nvmrc or engines). Set `permissions: contents: read`, ' +
      'cancel replaced runs with `concurrency` and `cancel-in-progress: true`, skip text-only pushes with `paths-ignore` ' +
      'under `on.push`, and pin actions to a major version. Leave `paths-ignore` out under `on.pull_request` when the check ' +
      'is required for merges: a required check that never starts keeps the pull request waiting. ' +
      `The first run can only be checked after the owner pushes: say so in track-result.md. ${NEVER_PUSH}`,
    acceptance: [
      'The workflow runs the same commands as gates.quick',
      'The workflow cancels replaced runs and skips text-only pushes',
      'The commands pass locally, and track-result.md says that the first CI run is still unverified',
    ],
  }),
};

/** A task for a step, ready for `ravenseat add`. added_by makes it proposed (logic/questions.js isAgentSource). */
function taskFor(key, facts) {
  return {
    ...TASKS[key](facts),
    class: 'K',
    domain: 'ci',
    feature: 'CI setup',
    value: 8,
    labels: ['kickstart'],
    added_by: 'kickstart agent',
    own_track: 'a setup step the owner chose',
  };
}

/** The state of a step that can become a task: from the queue when the task exists, otherwise `open`. */
function taskState(id, tasks, open) {
  const task = (tasks ?? []).find((o) => o.id === id);
  if (!task) return open;
  if (task.status === 'cancelled') return 'declined';
  return task.status === 'done' ? 'done' : 'queued';
}

/**
 * The steps in order. `facts` is what the caller read: { git, remote: 'github'|'other'|null, stacks, checks, hasGates,
 * ciHosts, secretsOk, sharedLinks? }. Each step: { key, state, title, why, how, task? (the key for `ravenseat kickstart add`), taskId? }.
 */
function steps({ facts, tasks = [] }) {
  const list = [];
  list.push({
    key: 'git',
    state: facts.git ? 'done' : 'next',
    title: 'Put the project under git',
    why: 'Git keeps every version, so a bad change can be undone. The agents also need it to work side by side.',
    how: 'Ask Claude to run "git init" and make a first commit. A .gitignore should keep secrets and build output out.',
  });
  const gatesReady = !!facts.hasGates;
  if (gatesReady || facts.checks.length || !facts.git) {
    list.push({
      key: 'gates',
      state: gatesReady ? 'done' : facts.git ? 'next' : 'later',
      title: 'Use the checks your project already has',
      why: 'Checks are commands that fail when the code is broken. With them set as gates, every agent has to pass them before it delivers.',
      how: facts.checks.length
        ? `ravenseat kickstart gates --apply sets ${gateLists(facts.checks).full.join(', ')} as gates. It writes queue.config.json only.`
        : 'Set your check commands in gates.quick and gates.full in queue.config.json.',
    });
  } else {
    list.push({
      key: 'gates',
      state: taskState('KS-CHECK', tasks, 'next'),
      title: 'Add a first automatic check',
      why: 'Nothing can tell yet whether a change broke something. One small test is enough to start, and it can grow later.',
      how: 'ravenseat kickstart add gates proposes a task for an agent. It starts only when you approve it.',
      task: 'first-check',
      taskId: 'KS-CHECK',
    });
  }
  list.push({
    key: 'secrets',
    state: !facts.git ? 'later' : facts.secretsOk ? 'done' : taskState('KS-SECRETS', tasks, 'next'),
    title: 'Keep secret files out of git',
    why: 'A password or key in git can be read by anyone with the repo, also in old commits.',
    how: 'ravenseat kickstart add secrets proposes a task for an agent. It starts only when you approve it.',
    task: 'secrets',
    taskId: 'KS-SECRETS',
  });
  if (facts.ciHosts.length) {
    list.push({
      key: 'ci',
      state: 'done',
      // ravenseat only sees that the config exists. It does not read what the config runs, so it must not claim that.
      title: `CI config found (${facts.ciHosts.join(', ')}); ravenseat does not check that it runs your checks`,
      why: `CI config found: ${facts.ciHosts.join(', ')}.`,
      how: '',
    });
  } else if (facts.remote === 'github') {
    list.push({
      key: 'ci',
      state: gatesReady ? taskState('KS-CI', tasks, 'next') : 'later',
      title: 'Run the checks on GitHub on every push (CI)',
      why: 'CI runs your checks on a clean machine, so "it works on my computer" is not the only proof. It is optional, and it uses your CI minutes.',
      how: 'ravenseat kickstart add ci proposes a task for an agent. It starts only when you approve it.',
      task: 'ci',
      taskId: 'KS-CI',
    });
  } else {
    list.push({
      key: 'ci',
      state: 'later',
      title: 'Run the checks on every push (CI)',
      why: facts.remote
        ? 'CI runs your checks on a clean machine. Your git host is not GitHub, so ravenseat has no task for it: run your gates in that host\'s CI.'
        : 'CI runs your checks on a clean machine, but it needs a host such as GitHub. Your code is only on this computer, so there is nothing to do now.',
      how: '',
    });
  }
  // ECO-2: the sharedLinks proposal (.venv, Rust's target) as a plain step the owner reads; never a task and never
  // written. 'later' so it never stands in front of a real next step or keeps "Nothing waits on you here" away.
  if (facts.sharedLinks?.length) {
    const paths = facts.sharedLinks.map((l) => l.path);
    list.push({
      key: 'links',
      state: 'later',
      title: `Proposal: add ${paths.map((p) => `"${p}"`).join(' and ')} to sharedLinks in queue.config.json (optional, nothing is written)`,
      why: `Each worktree then links ${facts.sharedLinks.map((l) => `${l.path} (${l.why})`).join(' and ')} from the main tree.`,
      how: 'Add them to sharedLinks in queue.config.json if you want them.',
    });
  }
  return list;
}

/** The first step the owner can act on now, or null when nothing waits. */
const nextStep = (list) => list.find((s) => s.state === 'next') ?? null;

module.exports = { STATES, detectChecks, gateLists, targetedTest, fastProof, missingScripts, noOpCommands, gatePrograms, programFound, unrunnableGates, steps, nextStep, taskFor };
