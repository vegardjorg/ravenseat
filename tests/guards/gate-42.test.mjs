// Gate GATE-42: a queue command that starts another queue command which starts tasks (`fill`, `merge`, `run`) passes on a
// --scratchpad nobody named. A named --scratchpad wins over the folder saved on each task, so one task's saved folder (or
// a default) passed on as a named one moves every task the next command starts (SCRATCH-OUT-TEMP: the fill step of
// cli/merge/mergeSteps.mjs:273 passed the merged task's own folder).
//
// How: every array in the orchestrator scripts that holds one of those commands and '--scratchpad' is read from the
// source (the parser and scope reader of eslint). The flag is fine when its value is what this command was given:
// namedScratch(), val('--scratchpad') or process.env.QUEUE_SCRATCHPAD, or when it stands in the yes branch of a
// condition on one of them. All else is red. No child process, no network.
//
// Not caught: arguments added later (args.push('--scratchpad', x)), a command line put together as text (a printed
// hint), a command or flag held in a constant, a command that starts one named task (receive, resume, prepare-track), and
// `wait`, whose pulse step gets its folder as a function parameter.
//
// Run: node --test tests/guards/gate-42.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(REPO, 'plugin', 'scripts', 'orchestrator');
// Both come with eslint (a devDependency), so they are resolved from its folder.
const fromEslint = createRequire(createRequire(import.meta.url).resolve('eslint/package.json'));
const espree = fromEslint('espree');
const eslintScope = fromEslint('eslint-scope');

/** The commands that start tasks other than the one they are given. A merge does it in its fill step. */
const STARTS_TASKS = ['fill', 'merge', 'run'];
const FLAG = '--scratchpad';

/** Places that may stay, each with its reason. Key: repo-relative path, a bar and the command. */
const EXCEPTIONS = new Map([
  [
    'plugin/scripts/orchestrator/cli/runOnce.mjs|fill',
    'PL-FINDING-422: run --once passes its own default folder (run-once) to fill. A known fault with its own fix; remove this entry with it.',
  ],
]);

const isText = (n, value) => n?.type === 'Literal' && n.value === value;
const childrenOf = (n) => Object.entries(n).filter(([k]) => k !== 'parent').flatMap(([, v]) => (Array.isArray(v) ? v : [v])).filter((c) => c && typeof c.type === 'string');

/** Each passed-on scratchpad that nobody named: { line, command }. */
function passedOn(source) {
  const ast = espree.parse(source.replace(/^#!.*/, ''), { ecmaVersion: 'latest', sourceType: 'module', loc: true, range: true });
  const variableOf = new Map();
  for (const scope of eslintScope.analyze(ast, { ecmaVersion: 2024, sourceType: 'module' }).scopes) {
    for (const ref of scope.references) if (ref.resolved) variableOf.set(ref.identifier, ref.resolved);
  }
  /** The value a variable is given, when it is given one only (never a parameter), else null. */
  const valueOf = (id) => {
    const v = variableOf.get(id);
    const def = v?.defs.length === 1 ? v.defs[0] : null;
    if (def?.type !== 'Variable' || def.node.id.type !== 'Identifier') return null;
    return v.references.filter((r) => r.isWrite()).length === 1 ? def.node.init : null;
  };
  const isNull = (n) => n.type === 'Literal' && n.value === null;
  /** Is this what the command was given (or nothing)? */
  const isNamed = (n) => {
    if (!n) return false;
    if (n.type === 'Identifier') return isNamed(valueOf(n));
    if (n.type === 'CallExpression') {
      if (n.callee.name === 'namedScratch') return true;
      if (n.callee.name === 'val') return isText(n.arguments[0], FLAG);
      // path.resolve(named): the same folder.
      return n.callee.property?.name === 'resolve' && n.arguments.length === 1 && isNamed(n.arguments[0]);
    }
    if (n.type === 'MemberExpression') return n.property.name === 'QUEUE_SCRATCHPAD' && n.object.property?.name === 'env';
    if (n.type === 'LogicalExpression' && n.operator !== '&&') return isNamed(n.left) && (isNull(n.right) || isNamed(n.right));
    return false;
  };
  /** Does this condition hold only when a scratchpad was named? */
  const onlyNamed = (n) => {
    if (n.type === 'LogicalExpression' && n.operator === '&&') return onlyNamed(n.left) || onlyNamed(n.right);
    if (n.type === 'BinaryExpression' && ['!=', '!=='].includes(n.operator)) return isNull(n.right) && isNamed(n.left);
    return isNamed(n);
  };
  /** The flags in an argument list, also in a spread, a condition or a variable, that pass on an unnamed folder. */
  const unnamedFlags = (n) => {
    if (n?.type === 'ArrayExpression') {
      return n.elements.flatMap((e, i) => (isText(e, FLAG) ? (isNamed(n.elements[i + 1]) ? [] : [e]) : unnamedFlags(e)));
    }
    if (n?.type === 'SpreadElement') return unnamedFlags(n.argument);
    if (n?.type === 'ConditionalExpression') return [...(onlyNamed(n.test) ? [] : unnamedFlags(n.consequent)), ...unnamedFlags(n.alternate)];
    if (n?.type === 'Identifier') return unnamedFlags(valueOf(n));
    return [];
  };
  const out = [];
  const walk = (n) => {
    if (n.type === 'ArrayExpression' && !n.elements.some((e) => isText(e, '--without-fill'))) {
      const command = STARTS_TASKS.find((c) => n.elements.some((e) => isText(e, c)));
      if (command) out.push(...unnamedFlags(n).map((f) => ({ line: f.loc.start.line, command })));
    }
    childrenOf(n).forEach(walk);
  };
  walk(ast);
  return out;
}

const scripts = () =>
  fs.readdirSync(ORCH, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.[cm]?js$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name));

test('reproduction: the fill step of merge before the fix is flagged, and after it not', () => {
  const step = (args) => `export async function mergeSteps({ scratch }) {\n  const command = (step) => {\n    if (step === 'fill') return [process.execPath, [queueMjs, ${args}]];\n  };\n}`;
  assert.deepEqual(passedOn(step(`'fill', '--scratchpad', scratch`)), [{ line: 3, command: 'fill' }]);
  assert.deepEqual(passedOn(step(`'fill', ...(namedScratch() ? ['--scratchpad', scratch] : [])`)), []);
});

test('other ways to pass on an unnamed folder are flagged', () => {
  for (const source of [
    `const scratch = scratchpadFor(o.scratchpad); run(['fill', '--scratchpad', scratch]);`,
    `run(['fill', ...(o.scratchpad ? ['--scratchpad', o.scratchpad] : [])]);`,
    `const more = ['--scratchpad', o.scratchpad]; run(['merge', id, ...more]);`,
    `const s = val('--scratchpad') ?? path.join(FOLDER, 'x'); run(['run', '--once', '--scratchpad', s]);`,
    `run(['fill', ...(namedScratch() ? [] : ['--scratchpad', scratch])]);`,
    `let s = namedScratch(); s = o.scratchpad; run(['fill', '--scratchpad', s]);`,
  ]) {
    assert.equal(passedOn(source).length, 1, source);
  }
});

test('near misses pass: a named folder, no folder, one named task, a merge without fill, a list of commands', () => {
  for (const source of [
    `run(['fill']);`,
    `run(['fill', '--scratchpad', namedScratch()]);`,
    `const s = val('--scratchpad') ?? process.env.QUEUE_SCRATCHPAD ?? null; run(['fill', ...(s ? ['--scratchpad', path.resolve(s)] : [])]);`,
    `run(['fill', ...(namedScratch() != null && on ? ['--scratchpad', scratch] : [])]);`,
    `run(['receive', id, '--scratchpad', o.scratchpad]);`,
    `run(['merge', id, '--without-fill', '--scratchpad', o.scratchpad]);`,
    `const COMMANDS = ['fill', 'merge', 'receive'];`,
  ]) {
    assert.deepEqual(passedOn(source), [], source);
  }
});

test('no orchestrator script passes a scratchpad nobody named on to a command that starts tasks', () => {
  const files = scripts();
  const steps = path.join(ORCH, 'cli', 'merge', 'mergeSteps.mjs');
  assert.ok(files.includes(steps) && /'fill'/.test(fs.readFileSync(steps, 'utf8')), 'the fill step of merge was not found: it moved, so point GATE-42 at it');
  const found = [];
  const used = new Set();
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    if (!source.includes(FLAG)) continue;
    const rel = path.relative(REPO, file).split(path.sep).join('/');
    for (const { line, command } of passedOn(source)) {
      const key = `${rel}|${command}`;
      if (EXCEPTIONS.has(key)) used.add(key);
      else found.push(`${rel}:${line}: ${command} gets a --scratchpad nobody named`);
    }
  }
  assert.deepEqual(
    found,
    [],
    'A named --scratchpad wins over the folder saved on each task, so this moves every task the command starts. Pass the ' +
      "flag on only when this command was given one: ...(namedScratch() ? ['--scratchpad', scratch] : []) (cli/tracks.mjs), " +
      'or add the place to EXCEPTIONS in tests/guards/gate-42.test.mjs with a reason.',
  );
  assert.deepEqual([...EXCEPTIONS.keys()].filter((k) => !used.has(k)), [], 'EXCEPTIONS entries that no longer match: remove them');
});
