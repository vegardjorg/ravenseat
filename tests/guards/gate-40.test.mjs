// Gate GATE-40: a repeated regex group (`(...)*`, `(...)+`, `(...){n,}`) where one word has two readings. Repeat the word n
// times and there are 2^n ways to read the line; when the rest of the regex then fails, the engine tries them all, and a
// hook that reads a shell line hangs the session (BATCH-S36: the launcher group in lib/clients/claude/ownerPending.js:171
// read `timeout -x time ` as one launcher or as two).
//
// How: the regexes of the hooks and of every file they load are collected, literals from the source and `new RegExp(...)`
// at module level by recording the constructor while the module loads. For each unbounded group, sample words are made
// from the group itself, and a small matcher counts how many ways each word (and each pair of words) can be read, with
// lookaheads. Two ways is red. The scan counts readings and never measures time, so a busy machine changes nothing. No
// child process, no network. The regexes fixed by REGEX-2N-FIX-1 also have a table of lines and a time limit (last tests).
//
// A file is followed in every form Node loads it: './x.js', './x.cjs', './x' and './folder' (its index.js), with / or \.
//
// Not caught: a path put together from parts (path.join(dir, 'x.js')), a RegExp built inside a function, a word only three
// or more iterations long shows, a group with a backreference, a bounded repeat ({0,20}), and polynomial (n^2)
// backtracking such as \s*\s*.
//
// Run: node --test tests/guards/gate-40.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SELF), '..', '..');
const ORCH = path.join(REPO, 'plugin', 'scripts', 'orchestrator');
const require = createRequire(import.meta.url);
// Both come with eslint (a devDependency), so they are resolved from its folder.
const fromEslint = createRequire(require.resolve('eslint/package.json'));
const { parseRegExpLiteral } = fromEslint('@eslint-community/regexpp');
const espree = fromEslint('espree');

/**
 * Groups that may keep two readings, each with its reason. Key: repo-relative path, a bar and the start of the group's
 * source. Empty: every group found so far has been fixed.
 */
const EXCEPTIONS = new Map();
/** The exception for a group, or undefined. */
const exceptionFor = (file, group) => [...EXCEPTIONS.keys()].find((k) => `${file}|${group}`.startsWith(k));

// ---- the matcher: every way to read a text, not only the first ----

const CHAR_NODES = new Set(['Character', 'CharacterSet', 'CharacterClass', 'ExpressionCharacterClass']);

/** One test function per character node: the real engine decides what a class holds. */
function charTest(node, flags) {
  const re = new RegExp(`^(?:${node.raw})$`, flags);
  const seen = new Map();
  return (ch) => {
    if (!seen.has(ch)) seen.set(ch, re.test(ch));
    return seen.get(ch);
  };
}

/** Compiles a node to (text, pos, next): it calls next(end) once for EVERY way the node matches at pos. */
function compile(node, flags) {
  if (CHAR_NODES.has(node.type)) {
    const only = node.type === 'Character' && !flags.includes('i') ? String.fromCodePoint(node.value) : null;
    const ok = only === null ? charTest(node, flags) : (ch) => ch === only;
    return (s, i, next) => {
      if (i < s.length && ok(s[i])) next(i + 1);
    };
  }
  switch (node.type) {
    case 'Alternative': {
      const parts = node.elements.map((e) => compile(e, flags));
      const at = (s, i, k, next) => (k === parts.length ? next(i) : parts[k](s, i, (j) => at(s, j, k + 1, next)));
      return (s, i, next) => at(s, i, 0, next);
    }
    case 'Group':
    case 'CapturingGroup': {
      const alts = node.alternatives.map((a) => compile(a, flags));
      return (s, i, next) => {
        for (const a of alts) a(s, i, next);
      };
    }
    case 'Quantifier': {
      const one = compile(node.element, flags);
      const run = (s, i, n, next) => {
        if (n >= node.min) next(i);
        // JavaScript drops an optional iteration that matched nothing.
        if (n < node.max) one(s, i, (j) => (j > i || n < node.min) && run(s, j, n + 1, next));
      };
      return (s, i, next) => run(s, i, 0, next);
    }
    case 'Assertion':
      return compileAssertion(node, flags);
    default:
      throw new Error(`no reading for ${node.type}`);
  }
}

function compileAssertion(node, flags) {
  const word = (ch) => ch !== undefined && /\w/.test(ch);
  const multi = flags.includes('m');
  let holds;
  if (node.kind === 'start') holds = (s, i) => i === 0 || (multi && s[i - 1] === '\n');
  else if (node.kind === 'end') holds = (s, i) => i === s.length || (multi && s[i] === '\n');
  else if (node.kind === 'word') holds = (s, i) => (word(s[i - 1]) !== word(s[i])) !== node.negate;
  else {
    const alts = node.alternatives.map((a) => compile(a, flags));
    const found = (s, from, ok) => {
      let hit = false;
      for (const a of alts) a(s, from, (j) => (hit ||= ok(j)));
      return hit;
    };
    holds = (s, i) => {
      let hit = false;
      if (node.kind === 'lookahead') hit = found(s, i, () => true);
      else for (let from = i; from >= 0 && !hit; from--) hit = found(s, from, (j) => j === i);
      return hit !== node.negate;
    };
  }
  return (s, i, next) => {
    if (holds(s, i)) next(i);
  };
}

// ---- sample words, made from the group itself ----

const PROBES = ['a', '-', '1', ' ', '/', '=', '.', '"', "'", ';', '\\', '\n', '_', 'Z', '(', ')', ',', ':', '{', '}', '<', '#', '*', '`', '|', '&', 'é'];
const uniq = (list, max) => [...new Set(list)].slice(0, max);

/** Short texts the node can match, the plainest first. `pool`: words tried where a run of any characters stands. */
function samples(node, flags, pool) {
  if (CHAR_NODES.has(node.type)) {
    if (node.type === 'Character') return [String.fromCodePoint(node.value)];
    return PROBES.filter(charTest(node, flags)).slice(0, 4);
  }
  switch (node.type) {
    case 'Alternative': {
      // One element varies at a time from the plainest text, so the list grows with the length and not as a product.
      const parts = node.elements.map((e) => samples(e, flags, pool));
      if (parts.some((p) => p.length === 0)) return [];
      const base = parts.map((p) => p[0]);
      return uniq([base.join(''), ...parts.flatMap((p, k) => p.slice(1).map((v) => base.with(k, v).join('')))], 400);
    }
    case 'Group':
    case 'CapturingGroup': {
      const lists = node.alternatives.map((a) => samples(a, flags, pool));
      return uniq([...lists.map((l) => l[0]), ...lists.flat()].filter((v) => v !== undefined), 400);
    }
    case 'Quantifier': {
      const one = samples(node.element, flags, pool);
      const out = node.min === 0 ? [''] : one.map((v) => v.repeat(node.min));
      if (node.min === 0) out.push(...one);
      if (node.max > node.min && node.max > 1 && one.length) out.push(one[0].repeat(node.min + 1));
      if (CHAR_NODES.has(node.element.type) && node.max === Infinity) {
        const ok = charTest(node.element, flags);
        out.push(...pool.filter((w) => w.length >= node.min && [...w].every(ok)));
      }
      return uniq(out, 60);
    }
    default:
      return [''];
  }
}

const has = (node, test_) => {
  if (test_(node)) return true;
  return [node.element, ...(node.elements || []), ...(node.alternatives || [])].some((n) => n && has(n, test_));
};

/**
 * Every unbounded repeat of more than one character class, inner ones too. Not one that ends its regex (`last`): nothing
 * after it can fail, so the engine takes the first reading and never tries another (the word splitters).
 */
function repeatedGroups(node, last = true, out = []) {
  if (node.type === 'Quantifier' && node.max === Infinity && !CHAR_NODES.has(node.element.type) && !last) out.push(node);
  if (node.element) repeatedGroups(node.element, false, out);
  (node.elements || []).forEach((n, k, all) => repeatedGroups(n, last && k === all.length - 1, out));
  for (const n of node.alternatives || []) repeatedGroups(n, last && node.type !== 'Assertion', out);
  return out;
}

/**
 * The first two readings of `word` as whole iterations of the group, or null. The word stands twice in the text, so a
 * lookahead at its end sees what follows it in a repeat. Each reading: the iterations it splits into.
 */
function twoReadings(one, word) {
  const text = word + word;
  const found = [];
  const loop = (i, split) => {
    if (found.length > 1) return;
    if (i === word.length) found.push(split);
    else if (i < word.length) one(text, i, (j) => j > i && loop(j, [...split, text.slice(i, j)]));
  };
  loop(0, []);
  return found.length > 1 ? found : null;
}

/** The groups of one regex where a word has two readings: { group, word, readings }. */
function ambiguousGroups(source, flags = '') {
  const own = flags.replace(/[gyd]/g, '');
  const pattern = parseRegExpLiteral(new RegExp(source, flags)).pattern;
  const out = [];
  for (const q of repeatedGroups(pattern)) {
    if (has(q, (n) => n.type === 'Backreference')) continue;
    const one = compile(q.element, own);
    const pool = uniq(samples(q.element, own, []).flatMap((s) => s.split(/\s+/)).filter(Boolean), 40);
    const words = samples(q.element, own, pool).filter(Boolean);
    const hit = firstHit(one, words);
    if (hit) out.push({ group: q.raw, ...hit });
  }
  return out;
}

function firstHit(one, words) {
  for (const w of words) {
    const readings = twoReadings(one, w);
    if (readings) return { word: w, readings };
  }
  // The second word only in its plainest forms (one per branch comes first in samples): every pair would take minutes.
  for (const a of words) {
    for (const b of words.slice(0, 24)) {
      const readings = twoReadings(one, a + b);
      if (readings) return { word: a + b, readings };
    }
  }
  return null;
}

// ---- the regexes of the hooks ----

const isFile = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true;

/** The script a relative path in `file` loads, as Node finds it (the extension and a folder's index may be left out), or null. */
function scriptAt(file, spec) {
  const p = path.resolve(path.dirname(file), spec.replace(/\\/g, '/'));
  const hit = [p, `${p}.js`, `${p}.cjs`, `${p}.mjs`, path.join(p, 'index.js')].find(isFile);
  return hit && /\.[cm]?js$/.test(hit) ? hit : null;
}

/**
 * The hook files and every script they name in a relative path, and so on: { file, literals, built, paths } (scan), each
 * file read and parsed once. A file that cannot be read or parsed throws with its name: it is never left out.
 */
function hookFiles({ first = fs.readdirSync(ORCH).filter((f) => /^hook-.*\.mjs$/.test(f)).map((f) => path.join(ORCH, f)), read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const todo = [...first];
  const seen = new Set(todo);
  const out = [];
  for (const file of todo) {
    let found;
    try {
      found = scan(read(file));
    } catch (e) {
      throw new Error(`GATE-40 cannot scan ${rel(file)}: ${e.message}`, { cause: e });
    }
    out.push({ file, ...found });
    for (const spec of found.paths) {
      const next = scriptAt(file, spec);
      if (next && !seen.has(next)) {
        seen.add(next);
        todo.push(next);
      }
    }
  }
  return out;
}

/** The regex literals of one source file, the relative paths it names, and whether it builds a RegExp outside every function. */
function scan(text) {
  const ast = espree.parse(text.replace(/^#!.*/, ''), { ecmaVersion: 'latest', sourceType: 'module', loc: true });
  const literals = [];
  // Also a path in a comment or inside a longer string, as before.
  const paths = new Set([...text.matchAll(/['"`](\.{1,2}\/[\w./-]+\.m?js)['"`]/g)].map((m) => m[1]));
  let built = false;
  const walk = (n, inFunction) => {
    if (n.regex) literals.push({ line: n.loc.start.line, source: n.regex.pattern, flags: n.regex.flags });
    const said = n.type === 'Literal' ? n.value : n.type === 'TemplateLiteral' && n.quasis.length === 1 ? n.quasis[0].value.cooked : null;
    if (typeof said === 'string' && /^\.{1,2}[\\/]/.test(said)) paths.add(said);
    if (!inFunction && (n.type === 'NewExpression' || n.type === 'CallExpression') && n.callee.name === 'RegExp') built = true;
    const inside = inFunction || n.type === 'FunctionDeclaration';
    for (const v of Object.values(n)) {
      for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string') walk(c, inside);
    }
  };
  walk(ast, false);
  return { literals, built, paths: [...paths] };
}

/** The file and line of one stack line: a path with spaces or brackets, a Windows path or a file URL. Null for node's own. */
function frameAt(line) {
  const m = /(?:\(|at (?:async )?)((?:file:\/\/|[A-Za-z]:[\\/]|\/).*):(\d+):\d+\)?$/.exec(line);
  return m && { file: m[1].startsWith('file:') ? fileURLToPath(m[1]) : m[1], line: Number(m[2]) };
}

/** Loads the files with RegExp replaced by a recorder. Each: { file, line, source, flags }. */
async function builtRegexes(files) {
  const out = [];
  const Real = globalThis.RegExp;
  const record = (re) => {
    const at = String(new Error('where').stack).split('\n').slice(1).map(frameAt).find((m) => m && path.resolve(m.file) !== SELF);
    if (at) out.push({ ...at, source: re.source, flags: re.flags });
    return re;
  };
  globalThis.RegExp = new Proxy(Real, {
    construct: (T, args) => record(new T(...args)),
    apply: (T, _self, args) => record(T(...args)),
  });
  // As a library: a guard hook then only gives its exports, and never reads stdin or ends this process (as gate-22).
  const flag = Object.getOwnPropertyDescriptor(globalThis, 'RAVENSEAT_HOOK_LIBRARY');
  globalThis.RAVENSEAT_HOOK_LIBRARY = true;
  try {
    for (const f of files) await import(pathToFileURL(f).href);
  } finally {
    globalThis.RegExp = Real;
    if (flag) Object.defineProperty(globalThis, 'RAVENSEAT_HOOK_LIBRARY', flag);
    else delete globalThis.RAVENSEAT_HOOK_LIBRARY;
  }
  return out;
}

const rel = (file) => path.relative(REPO, file).split(path.sep).join('/');

async function hookRegexes() {
  const all = [];
  const building = [];
  for (const { file, literals, built } of hookFiles()) {
    all.push(...literals.map((l) => ({ ...l, file: rel(file) })));
    if (built) building.push(file);
  }
  all.push(...(await builtRegexes(building)).map((r) => ({ ...r, file: rel(r.file) })));
  return [...new Map(all.map((r) => [`${r.file}|${r.source}|${r.flags}`, r])).values()];
}

// ---- the tests ----

/** A short launcher group with the timeout row as it was before the fix (95d606f93), and after it. */
const group = (rows) => `(?:^|[;&|(\\n])\\s*(?:(?:${rows.map((r) => `(?:${r})`).join('|')})\\s+)*ravenseat`;
const FLAGS_BEFORE = String.raw`(?:\s+(?:-[sk]\s+(?:[^\s-]\S*|-(?=\s))|--[\w-]+(?:=\S+)?|-[A-Za-z]+))*(?:\s+--(?=\s))?`;
const FLAGS_AFTER = String.raw`(?:\s+(?:-[sk]\s+(?!--\s)\S+|--[\w-]+(?:=\S+)?|-(?![sk]\s+(?!--\s)\S)[A-Za-z]+))*(?:\s+--(?=\s))?`;
const DURATION = String.raw`(?:[\d.$%+]\S*|q[^\s=]*(?=\s)|inf(?:inity)?(?=\s))`;
const BEFORE = group([String.raw`[A-Za-z_]\w*=\S*`, 'time', 'nohup', String.raw`timeout${FLAGS_BEFORE}\s+\S+`]);
const AFTER = group([String.raw`[A-Za-z_]\w*=\S*`, 'time', 'nohup', String.raw`timeout${FLAGS_AFTER}\s+${DURATION}`]);

test('reproduction: the launcher group before the fix has a word with two readings, and after it none', () => {
  const [hit] = ambiguousGroups(BEFORE);
  assert.ok(hit, 'the group before the fix is flagged');
  assert.equal(hit.readings.length, 2);
  for (const r of hit.readings) assert.equal(r.join(''), hit.word);
  assert.deepEqual(ambiguousGroups(AFTER), []);
});

test('other forms with two readings are flagged', () => {
  for (const source of [
    String.raw`^(?:\w+\s*)*$`,
    String.raw`(?:a|a)+b`,
    String.raw`git(?:\s+-C\s+("[^"]*"|\S+))*\s+x`,
    String.raw`(?:yarn(?:\s+(?:exec|dlx))?\s+|exec\s+)*x`,
    String.raw`(?:-u\s+\S+\s+|-\w+\s+|a\s+)*x`,
    String.raw`^(?:x(?:\w+,?)+)?$`,
    String.raw`"(?:[^"]|\\.)*"`,
  ]) {
    assert.equal(ambiguousGroups(source).length, 1, source);
  }
});

test('near misses pass: a separator between the words, exclusive branches, a lookahead that decides, a bounded repeat', () => {
  for (const source of [
    String.raw`^(?:\w+\s+)*$`,
    String.raw`^\w+(?:,\w+)*$`,
    String.raw`"(?:[^"\\]|\\.)*"`,
    String.raw`(?:yarn(?:\s+dlx)?\s+|exec\s+)*x`,
    String.raw`(?:-u\s+\S+\s+|-(?!u\s)\w+\s+|a\s+)*x`,
    String.raw`(?:\w+\s*){0,3}$`,
    String.raw`\s*\S+\s*$`,
    String.raw`(?:"[^"]*"|\S)+`,
  ]) {
    assert.deepEqual(ambiguousGroups(source), [], source);
  }
});

test('no repeated regex group in a hook, or in a file a hook loads, gives one word two readings', async () => {
  const regexes = await hookRegexes();
  // The scan saw the group this gate was made for: a built regex, so the recorder works.
  assert.ok(
    regexes.some((r) => r.file.endsWith('lib/clients/claude/ownerPending.js') && r.source.includes('timeout') && r.source.includes('fill')),
    'the queue step regex of ownerPending.js was not collected: it moved or is built another way, so point GATE-40 at it',
  );
  const found = [];
  const used = new Set();
  for (const r of regexes) {
    for (const h of ambiguousGroups(r.source, r.flags)) {
      const key = exceptionFor(r.file, h.group);
      if (key) used.add(key);
      else found.push(`${r.file}:${r.line}: ${JSON.stringify(h.word)} reads as ${h.readings.map((x) => JSON.stringify(x)).join(' and as ')} in ${h.group.slice(0, 160)}`);
    }
  }
  assert.deepEqual(
    found,
    [],
    'A repeated regex group in a hook gives one word two readings, so n repeats cost 2^n steps and the hook hangs. Give ' +
      'each word one reading: make the branches exclusive (a negative lookahead, or a class without the separator), or ' +
      'add the group to EXCEPTIONS in tests/guards/gate-40.test.mjs with a reason.',
  );
  assert.deepEqual([...EXCEPTIONS.keys()].filter((k) => !used.has(k)), [], 'EXCEPTIONS entries that no longer match: remove them');
});

test('the scan follows every form a script is loaded in, and names a file it cannot read', async (t) => {
  // A folder name with a space and brackets, as a repo path on Windows can have.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gate 40 (x) ')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, text) => {
    const f = path.join(dir, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    return f;
  };
  const start = put('hook-x.mjs', [
    "import './side.mjs';", "export * from './again.mjs';", "require('./plain.cjs');", "require('./bare');", "require('./folder');",
    'await import(`./tick.js`);', String.raw`load('.\\win\\back.js');`, "read('./data.json');", "require('./gone.js');",
  ].join('\n'));
  const names = ['side.mjs', 'again.mjs', 'plain.cjs', 'bare.js', 'folder/index.js', 'tick.js', 'win/back.js'];
  for (const n of names) put(n, '');
  put('data.json', '{}');
  const got = hookFiles({ first: [start] }).map((f) => path.relative(dir, f.file).split(path.sep).join('/'));
  assert.deepEqual(got.sort(), ['hook-x.mjs', ...names].sort());

  const read = (f) => {
    if (f.endsWith('plain.cjs')) throw new Error('EACCES');
    return fs.readFileSync(f, 'utf8');
  };
  assert.throws(() => hookFiles({ first: [start], read }), /GATE-40 cannot scan .*plain\.cjs: EACCES/);

  // The recorder names the file and line, sets the library flag while it loads, and puts the flag back.
  const built = put('built.mjs', "\nif (globalThis.RAVENSEAT_HOOK_LIBRARY !== true) throw new Error('not a library');\nexport const re = new RegExp('(?:a|a)+b');\n");
  assert.deepEqual(await builtRegexes([built]), [{ file: built, line: 3, source: '(?:a|a)+b', flags: '' }]);
  assert.equal('RAVENSEAT_HOOK_LIBRARY' in globalThis, false);
  assert.deepEqual(frameAt(String.raw`    at f (C:\My Repo (x)\a.js:7:2)`), { file: String.raw`C:\My Repo (x)\a.js`, line: 7 });
  assert.equal(frameAt('    at node:internal/modules/cjs/loader:1:2'), null);
});

/** Test markers, put together here so that no line of this file reads as one. */
const [ONLY, SKIP] = [['on', 'ly'], ['sk', 'ip']].map((p) => p.join(''));

/**
 * The regexes REGEX-2N-FIX-1 fixed. `has`: a text only that regex holds; `before`: the regex before the fix; `yes` and
 * `no`: lines that match and lines that do not, before and after; `slow`: near misses, a head, a repeated word, a tail.
 */
const FIXED = [
  {
    file: 'configGuard.js',
    has: '--work-tree',
    before: /(^|[\s"'\\/])git(\.exe)?(\s+(-C|-c|--git-dir|--work-tree)\s+("[^"]*"|'[^']*'|\S+)|\s+-\S+)*\s+push\b|\balias\.[^=\s]+=!?\s*push\b/i,
    yes: [
      'git push', 'git.exe push origin main', '/usr/bin/git push', 'git -C "C:\\My Repo" push', "git -C 'my repo' push origin main",
      'git -C "" push', 'git -C repo --no-pager push', 'git -c user.name="x" push', 'git -c "a=b"c push', "git -C 'it'\\''s' push", 'git -C "open push',
      'git -C - push', 'git -C --no-pager push', 'git -C -C repo push', 'git -C push', 'git --git-dir .git --work-tree . push',
      'git --git-dir=.git push', 'git -c alias.p=push p',
    ],
    no: ['git status', 'git -C "C:\\My Repo" status', 'git -C repo log push', 'git -c core.pager=cat log', 'git pushy', 'legit push', 'git -C "" -C ""'],
    slow: [['git', ' -C ""', ''], ['git', ' -C "a -b"', ''], ['git', ' -C -C', ''], ['git', ' -C "a', ''], ['', 'git -C ', '']],
  },
  {
    file: 'approval/ownerLine.js',
    has: String.raw`^[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+(?:\.[A-Za-z`,
    before: /^[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+(?:\.[A-Za-z0-9_]*\d[A-Za-z0-9_]*)*$/,
    yes: ['T-1', 'KS-S5-REST-1', 'token-poll-hint', 'AUD-B3-5.fixcap3', 'CTX-MAP-LANG-1.plateau1', 'A-1.11', 'A-1.r2.3x_4', 'A-1._1a'],
    no: ['T1', 'my-file.ts', 'A-1.', 'A-1..1', 'A-1.r2.md', 'A-1.11-', '1-A', 'A-1.r 2'],
    slow: [['A-1', '.11', '-'], ['A-1.', '1', '-'], ['A-1', '.a1b2', '.x'], ['A', '-1', '.']],
  },
  {
    file: 'approval/ownerLine.js',
    has: '^[A-Z][A-Z0-9_]*(?:-',
    before: /^[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)+(?:\.[A-Za-z0-9_]*\d[A-Za-z0-9_]*)*$/,
    yes: ['T-12', 'KS-S5-REST-1', 'AUD-B3-5.fixcap3', 'A-1.11', 'A-1.r2.3x_4'],
    no: ['follow-up', 'T-12.md', 'T-12.write', 'A-1.', 'A-1.11-', 'token-poll-1'],
    slow: [['A-1', '.11', '-'], ['A-1.', '1', '-'], ['A-1', '.a1b2', '.x'], ['A', '-1', '.']],
  },
  {
    file: 'deltaClass.js',
    has: 'xdescribe',
    before: /\.\s*(only|skip|todo|skipIf|runIf|fails)\b|\[\s*['"`](only|skip|todo|skipIf|runIf|fails)['"`]\s*\]|\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(|(?:^|[{,(])\s*(?:\/\*.*?\*\/\s*)*['"`]?(only|skip|todo|fails)['"`]?\s*[:,})]|\b(skip|todo)\s*\(/,
    yes: [
      `it.${ONLY}('x', fn)`, `it['${SKIP}']('x')`, `it('x', { ${SKIP}: true }, fn)`, `  ${SKIP}: true,`, `{ /* why */ ${SKIP}: true }`,
      `{ /* a */ /* b */ "${ONLY}": 1 }`, `{ /**/ ${SKIP} }`, `/* a * b / c **/ ${SKIP},`, `{ /* a\u00e9 */\n  ${ONLY}: true }`, `({ ${SKIP} }) => ${SKIP}()`,
      // A comment that holds the start of another one.
      `{ /* a, /* b */ ${SKIP}: 1 }`, `{ /* a ,/*/ ${SKIP}: 1 }`, `{ /**/ /* (/* */ ${SKIP}: 1 }`,
    ],
    no: [
      "it('x', fn)", `{ /* ${SKIP}: */ name: 1 }`, `{ /* open ${SKIP}: true`, `const ${SKIP}ped = 1;`, `{ /* a\nb */ ${ONLY}: 1 }`, `{ /*/ ${SKIP}: 1 }`,
      '{ /**/ /**/ x: 1 }',
    ],
    slow: [['{', '/**/', 'x'], ['{', '/* a */ ', 'x'], ['', ',/*', ''], ['{/*', '*', 'x'], ['', ',/**/ /*', ''], ['', ',/* ', '*/ x']],
  },
];

/** The regex as it stands in the file now. */
function regexNow({ file, has: mark }) {
  const hits = scan(fs.readFileSync(path.join(ORCH, 'lib', file), 'utf8')).literals.filter((l) => l.source.includes(mark));
  assert.equal(hits.length, 1, `${file}: one regex holds ${mark}`);
  return new RegExp(hits[0].source, hits[0].flags);
}

for (const f of FIXED) {
  test(`${f.file} (${f.has}): matches the same lines as before the fix`, () => {
    const now = regexNow(f);
    for (const [lines, want] of [[f.yes, true], [f.no, false]]) {
      for (const line of lines) {
        assert.equal(f.before.test(line), want, `before: ${line}`);
        assert.equal(now.test(line), want, `now: ${line}`);
      }
    }
  });

  test(`${f.file} (${f.has}): under 100 ms on a near miss of 5000 characters`, () => {
    const re = regexNow(f);
    for (const [head, word, tail] of f.slow) {
      const text = head + word.repeat(Math.ceil((5000 - head.length - tail.length) / word.length)) + tail;
      // vm stops a regex that hangs, so a red run ends. The best of five, so a busy machine does not turn it red.
      const context = vm.createContext({ re, text });
      const times = Array.from({ length: 5 }, () => {
        const start = performance.now();
        assert.equal(vm.runInContext('re.test(text)', context, { timeout: 2000 }), false);
        return performance.now() - start;
      });
      assert.ok(Math.min(...times) < 100, `${JSON.stringify(word)} repeated: ${Math.min(...times).toFixed(0)} ms`);
    }
  });
}
