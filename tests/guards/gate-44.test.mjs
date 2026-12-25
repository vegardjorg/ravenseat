// Gate GATE-44: a temp work root asked for with `make: false` (scratchRoots.tempRunFolder, workRootFor, ownRunFolder) is
// null on Linux and macOS when the folder is gone (a reboot or a temp cleanup) or is a random queue-track-<x> folder, since
// the owner check finds nothing. Code that maps a path from that root to the kept copy in the data folder then maps nothing,
// and the kept report is never found (task CI-04c461e: cli/tracks.mjs:800 trackReport used moved(file, workRootNow(), ...)).
// The way out is scratchRoots.keptCopyOf, which also names the root by the file's own place when the folder is gone.
//
// How: (1) every orchestrator script is read with the parser and scope reader of eslint; a look-only work root (a call with
// `make: false`, a name given one, or a function that returns one) passed to moved() or as keepCopies({ from }) is red,
// unless the place is in EXCEPTIONS with a reason. (2) keptCopyOf is run with an fs where the folder is gone (uid set, as
// on Linux) for both kinds of work root. No child process, no network.
//
// Not caught: a look-only root used some other way (path.relative, startsWith, a hand-made join), one passed through an
// object field or a function parameter, and a root found by a different function than the three named here.
//
// Run: node --test tests/guards/gate-44.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPTS = path.join(REPO, 'plugin', 'scripts');
const require = createRequire(import.meta.url);
const SCR = require(path.join(SCRIPTS, 'orchestrator', 'lib', 'scratchRoots.js'));
const fromEslint = createRequire(require.resolve('eslint/package.json'));
const espree = fromEslint('espree');
const eslintScope = fromEslint('eslint-scope');

/** The functions that give a temp work root. */
const ROOT_FUNCTIONS = ['tempRunFolder', 'workRootFor', 'ownRunFolder'];

/**
 * Places that may stay, each with its reason. Key: repo-relative path, a bar and the source text of the call.
 */
const EXCEPTIONS = new Map([
  ['plugin/scripts/orchestrator/lib/scratchRoots.js|moved(file, now, to)', 'keptCopyOf itself: when this gives null it names the root by the file\'s own place (isTempRunFolder).'],
  ['plugin/scripts/orchestrator/hook-time.mjs|SCR.moved(report.folder, work, SCR.defaultScratch(at.folder))', 'the report was just found under this root, so the folder is there; null leaves the found folder (?? report.folder).'],
  ['plugin/scripts/orchestrator/cli/tracks.mjs|SCR.keepCopies(files, { id: o.id, from: workRootNow(), to: DEFAULT_SCRATCH })', 'keepResult copies files the track has just written, so the folder is there; null copies nothing and is never a stop.'],
]);

const childrenOf = (n) => Object.entries(n).filter(([k]) => k !== 'parent').flatMap(([, v]) => (Array.isArray(v) ? v : [v])).filter((c) => c && typeof c.type === 'string');
const calleeName = (n) => n?.callee?.type === 'Identifier' ? n.callee.name : n?.callee?.property?.name;

/** Each look-only work root passed on to map a path: { line, text } (text: the source of the call). */
function mapsFromLookOnly(source) {
  const ast = espree.parse(source.replace(/^#!.*/, ''), { ecmaVersion: 'latest', sourceType: 'module', loc: true, range: true });
  const variableOf = new Map();
  for (const scope of eslintScope.analyze(ast, { ecmaVersion: 2024, sourceType: 'module' }).scopes) {
    for (const ref of scope.references) if (ref.resolved) variableOf.set(ref.identifier, ref.resolved);
  }
  /** The value a name is given, when it is given one only (never a parameter), else null. */
  const valueOf = (id) => {
    const v = variableOf.get(id);
    const def = v?.defs.length === 1 ? v.defs[0] : null;
    if (def?.type !== 'Variable' || def.node.id.type !== 'Identifier') return null;
    return v.references.filter((r) => r.isWrite()).length === 1 ? def.node.init : null;
  };
  const makeFalse = (arg) =>
    arg?.type === 'ObjectExpression' &&
    arg.properties.some((p) => p.type === 'Property' && (p.key.name ?? p.key.value) === 'make' && p.value.type === 'Literal' && p.value.value === false);
  /** Is this a work root that is only looked for (null when the folder is gone)? */
  const lookOnly = (n, seen = new Set()) => {
    if (!n || seen.has(n)) return false;
    seen.add(n);
    if (n.type === 'Identifier') return lookOnly(valueOf(n), seen);
    if (n.type === 'LogicalExpression') return lookOnly(n.left, seen) || lookOnly(n.right, seen);
    if (n.type === 'CallExpression') {
      if (ROOT_FUNCTIONS.includes(calleeName(n)) && n.arguments.some(makeFalse)) return true;
      // workRootNow(): a function whose body gives one.
      const fn = n.callee.type === 'Identifier' ? valueOf(n.callee) : null;
      if (fn?.type === 'ArrowFunctionExpression' && fn.expression) return lookOnly(fn.body, seen);
    }
    return false;
  };
  const text = (n) => source.replace(/^#!.*/, '').slice(n.range[0], n.range[1]).replace(/\s+/g, ' ');
  const out = [];
  const walk = (n) => {
    if (n.type === 'CallExpression') {
      const name = calleeName(n);
      const from =
        name === 'moved' ? n.arguments[1] : name === 'keepCopies' ? n.arguments[1]?.properties?.find((p) => p.key?.name === 'from')?.value : null;
      if (lookOnly(from)) out.push({ line: n.loc.start.line, text: text(n) });
    }
    childrenOf(n).forEach(walk);
  };
  walk(ast);
  return out;
}

const scripts = () =>
  fs.readdirSync(SCRIPTS, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.[cm]?js$/.test(e.name) && !e.parentPath.split(path.sep).includes('node_modules'))
    .map((e) => path.join(e.parentPath, e.name));

// ---- The behaviour: keptCopyOf with the folder gone, as on Linux and macOS ----
const TMP = path.resolve('/fake-tmp');
const DATA = path.resolve('/fake-repo/.ravenseat');
const GIT_ROOT = path.resolve('/fake-repo');
const gone = { lstatSync: () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); }, mkdirSync: () => { throw new Error('make: false makes nothing'); } };
const there = (uid) => ({ lstatSync: () => ({ isDirectory: () => true, uid, mode: 0o40700 }), mkdirSync: () => { throw new Error('make: false makes nothing'); } });
const at = (o) => ({ folder: DATA, gitRoot: GIT_ROOT, tmpdir: TMP, ...o });
/** The place the work root has: <temp>/queue-track/<project>-<hash> (the path only, uid null skips the owner check). */
const namedRoot = SCR.tempRunFolder({ gitRoot: GIT_ROOT, tmpdir: TMP, uid: null, make: false });
const kept = path.join(SCR.defaultScratch(DATA), 'GATE-1', 'track-result.md');
/** cli/tracks.mjs trackReport before CI-04c461e: the copy named from the look-only root alone. */
const keptBefore = (file, a) => SCR.moved(file, SCR.tempRunFolder({ ...a, make: false }), SCR.defaultScratch(a.folder));

test('reproduction: the trackReport mapping before the fix is flagged, keptCopyOf after it not', () => {
  const before = [
    'const workRootNow = () => SCR.tempRunFolder({ ...SCR_AT, make: false });',
    'export function trackReport(o) {',
    '  const kept = (file) => SCR.moved(file, workRootNow(), DEFAULT_SCRATCH);',
    '  return kept(o.report);',
    '}',
  ].join('\n');
  assert.deepEqual(mapsFromLookOnly(before), [{ line: 3, text: 'SCR.moved(file, workRootNow(), DEFAULT_SCRATCH)' }]);
  assert.deepEqual(mapsFromLookOnly('export function trackReport(o) {\n  const kept = (file) => SCR.keptCopyOf(file, SCR_AT);\n  return kept(o.report);\n}'), []);
  const file = path.join(namedRoot, 'GATE-1', 'track-result.md');
  assert.equal(keptBefore(file, at({ uid: 1000, fsImpl: gone })), null, 'the old mapping names nothing when the folder is gone');
  assert.equal(SCR.keptCopyOf(file, at({ uid: 1000, fsImpl: gone })), kept);
});

test('other ways to map from a look-only root are flagged', () => {
  for (const source of [
    'const work = SCR.tempRunFolder({ ...at, make: false }); SCR.moved(f, work, to);',
    'moved(f, workRootFor(s, { folder, gitRoot, make: false }), to);',
    'const r = ownRunFolder(name, { make: false }) ?? null; keepCopies(files, { id, from: r, to });',
    'const now = () => tempRunFolder({ gitRoot, make: false }); const w = now(); moved(f, w, to);',
  ]) {
    assert.equal(mapsFromLookOnly(source).length, 1, source);
  }
});

test('near misses pass: a root that is made, a fixed root, keptCopyOf, a look-only root that maps nothing', () => {
  for (const source of [
    'const work = SCR.tempRunFolder({ ...at }); SCR.moved(f, work, to);',
    'moved(f, workRootFor(s, { folder, gitRoot, make: true }), to);',
    'moved(f, SCR.defaultScratch(folder), to);',
    'const k = SCR.keptCopyOf(f, at);',
    'const roots = [tempRunFolder({ ...at, make: false }), ...list].filter(Boolean);',
    'let w = tempRunFolder({ make: false }); w = made(); moved(f, w, to);',
  ]) {
    assert.deepEqual(mapsFromLookOnly(source), [], source);
  }
});

test('keptCopyOf names the kept copy when the work root is gone (Linux, macOS), and near misses', () => {
  const linuxGone = at({ uid: 1000, fsImpl: gone });
  assert.equal(SCR.keptCopyOf(path.join(namedRoot, 'GATE-1', 'track-result.md'), linuxGone), kept, 'named root, gone');
  assert.equal(SCR.keptCopyOf(path.join(TMP, 'queue-track-Ab12Cd', 'GATE-1', 'track-result.md'), linuxGone), kept, 'random root, gone');
  // Near misses: the folder there and this user's own, Windows (no uid), and files outside a temp work root.
  assert.equal(SCR.keptCopyOf(path.join(namedRoot, 'GATE-1', 'track-result.md'), at({ uid: 1000, fsImpl: there(1000) })), kept, 'named root, there');
  assert.equal(SCR.keptCopyOf(path.join(namedRoot, 'GATE-1', 'track-result.md'), at({ uid: null, fsImpl: gone })), kept, 'Windows');
  assert.equal(SCR.keptCopyOf(path.join(TMP, 'other', 'GATE-1', 'track-result.md'), linuxGone), null, 'not a work root');
  assert.equal(SCR.keptCopyOf(path.join(TMP, 'queue-track-a.b', 'GATE-1', 'track-result.md'), linuxGone), null, 'not a random name');
  assert.equal(SCR.keptCopyOf(null, linuxGone), null);
});

test('no plugin script maps a path from a work root that is only looked for', () => {
  const files = scripts();
  const roots = path.join(SCRIPTS, 'orchestrator', 'lib', 'scratchRoots.js');
  assert.ok(files.includes(roots) && /function keptCopyOf/.test(fs.readFileSync(roots, 'utf8')), 'scratchRoots.keptCopyOf was not found: it moved, so point GATE-44 at it');
  const found = [];
  const used = new Set();
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    if (!/make:\s*false/.test(source)) continue;
    const rel = path.relative(REPO, file).split(path.sep).join('/');
    for (const { line, text } of mapsFromLookOnly(source)) {
      const key = `${rel}|${text}`;
      if (EXCEPTIONS.has(key)) used.add(key);
      else found.push(`${rel}:${line}: ${text}`);
    }
  }
  assert.deepEqual(
    found,
    [],
    'A work root asked for with make: false is null on Linux and macOS when the folder is gone, so this maps nothing. Use ' +
      'SCR.keptCopyOf(file, at) (lib/scratchRoots.js), which names the root by the file\'s own place, or add the place to ' +
      'EXCEPTIONS in tests/guards/gate-44.test.mjs with a reason why the folder is there.',
  );
  assert.deepEqual([...EXCEPTIONS.keys()].filter((k) => !used.has(k)), [], 'EXCEPTIONS entries that no longer match: remove them');
});
