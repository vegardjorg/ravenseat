// =============================================================
// nodeSafetyLint.test.ts: LINT-NODE-1, the four unsafe Node patterns on the lines a branch adds
// (lib/nodeSafetyLint.js) and the built-in precheck check (cli/gates/precheck.mjs nodeSafetyCheck).
//
// Locks: each rule flags its bad shape on an added line, skips the same line when it is not added, skips the safe
// shape, and honours `// node-safety-ok:`. precheckMode is red on each shape on an added line and green when the line
// is not added. Unit level: fake changed() and runShell, no process.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { NODE_SAFETY_CHECK, changedFiles, nodeSafetyCheck, precheckMode } from '../../../../plugin/scripts/orchestrator/cli/gates/precheck.mjs';
import NS from '../../../../plugin/scripts/orchestrator/lib/nodeSafetyLint.js';
import QH from '../../../../plugin/scripts/orchestrator/lib/queueHelpers.js';

/**
 * The fixtures are source text the rules read. A call is written `name@(` and the module name split, so the test-pool
 * lint (scripts/test-pools.mjs UNIT_SIGNS) does not read this pure file as one that starts processes; js() restores them.
 */
const js = (s: string) => s.replace(/@\(/g, '(').replace(/CHILD_PROCESS/g, ['child', 'process'].join('_'));

const HEAD = js("const { spawn, spawnSync, execFileSync, execSync } = require('node:CHILD_PROCESS');\nconst fs = require('node:fs');\n");

/** The rules lintText gives for `body` (after HEAD) with these body lines added (1-based within the body). */
function rules(body: string, addedBody: number[] | 'all' = 'all') {
  const offset = HEAD.split('\n').length - 1;
  const added = addedBody === 'all' ? 'all' : new Set(addedBody.map((n) => n + offset));
  return NS.lintText(HEAD + js(body), added, { file: 'x.js' }).map((f: { rule: string; line: number }) => `${f.line - offset}:${f.rule}`);
}

/** One bad shape per rule, on body line 1. */
const BAD: Record<string, string> = {
  'spawn-windows-hide': "const r = spawnSync@('git', ['status'], { encoding: 'utf8' }); if (r.status) throw r.error;\n",
  'spawn-unchecked': "const r = spawnSync@('git', ['status'], { encoding: 'utf8', windowsHide: true });\nconsole.log(r.stdout);\n",
  'json-bom': "const v = JSON.parse(fs.readFileSync('a.json', 'utf8'));\n",
  'date-parse-nan': 'const t = Date.parse(x) + 1;\n',
};

describe('lintText: each rule', () => {
  it('flags each bad shape on an added line', () => {
    for (const [rule, body] of Object.entries(BAD)) expect(rules(body, [1])).toEqual([`1:${rule}`]);
  });

  it('skips the same line when it is not added', () => {
    for (const body of Object.values(BAD)) expect(rules(body, [2, 3])).toEqual([]);
    expect(NS.lintText(HEAD + js(BAD['json-bom']), null)).toEqual([]);
  });

  it('honours a trailing // node-safety-ok: comment', () => {
    for (const body of Object.values(BAD)) {
      const [first, ...rest] = body.split('\n');
      expect(rules([`${first} // node-safety-ok: deliberate`, ...rest].join('\n'), [1])).toEqual([]);
    }
  });

  it('spawn-windows-hide: flags no options and options without windowsHide, skips the safe shapes', () => {
    expect(rules("spawn@('git', ['x']);\n")).toEqual(['1:spawn-windows-hide']);
    expect(rules("execSync@('git status');\n")).toEqual(['1:spawn-windows-hide']);
    expect(rules("execSync@('git status', { stdio: 'inherit' });\n")).toEqual(['1:spawn-windows-hide']);
    expect(rules("spawn@('git', ['x'], {\n  cwd: dir,\n});\n")).toEqual(['1:spawn-windows-hide']);
    expect(rules("spawn@('git', ['x'], { cwd: dir, windowsHide: true });\n")).toEqual([]);
    expect(rules("spawn@('git', ['x'], {\n  cwd: dir,\n  windowsHide: true,\n});\n")).toEqual([]);
    expect(rules("spawn@('node', [f], hiddenStart({ detached: true })).on('error', f);\n")).toEqual([]);
    expect(rules("spawn@('git', ['x'], { ...base, cwd });\n")).toEqual([]);
    expect(rules("spawn@('git', ['x'], opts);\n")).toEqual([]);
    expect(rules("spawn@('git', opts);\n")).toEqual([]);
    expect(rules('function spawnSync@(a) {\n  return a;\n}\n')).toEqual([]);
    expect(rules("other.spawn@('git');\n")).toEqual([]);
    expect(rules("// spawn@('git');\nconst s = \"spawnSync@('x')\";\n")).toEqual([]);
  });

  it('spawn-windows-hide: only in a file that uses child_process', () => {
    expect(NS.lintText(js("spawn@('git', ['x']);\n"), 'all')).toEqual([]);
  });

  it('spawn-unchecked: flags .stdout read with no check, skips a checked or caught result', () => {
    const opt = "{ encoding: 'utf8', windowsHide: true }";
    expect(rules(`const out = spawnSync@('git', ['x'], ${opt}).stdout;\n`)).toEqual(['1:spawn-unchecked']);
    expect(rules(`const { stdout } = spawnSync@('git', ['x'], ${opt});\n`)).toEqual(['1:spawn-unchecked']);
    expect(rules(`const { stdout, status } = spawnSync@('git', ['x'], ${opt});\n`)).toEqual([]);
    expect(rules(`const r = spawnSync@('git', ['x'], ${opt});\nif (r.status !== 0) return null;\nreturn r.stdout;\n`)).toEqual([]);
    expect(rules(`function f() {\n  const r = spawnSync@('git', ['x'], ${opt});\n  const s = r.stdout;\n  if (r.error) return null;\n  return s;\n}\n`)).toEqual([]);
    expect(rules(`try {\n  const r = execFileSync@('git', ['x'], ${opt});\n  use(r.stdout);\n} catch {}\n`)).toEqual([]);
    expect(rules(`const r = spawnSync@('git', ['x'], ${opt});\nfoo();\nbar();\nuse(r.stdout);\n`)).toEqual([]);
  });

  it('json-bom: flags a parse straight over readFileSync, skips a BOM strip and other parses', () => {
    expect(rules("const v = JSON.parse(readFileSync(f, 'utf8'));\n")).toEqual(['1:json-bom']);
    // A name that only contains "bom" between the read and the parse is no strip.
    expect(rules("const s = readFileSync(f, 'utf8');\nconst bomPath = 'sbom.json';\nconst v = JSON.parse(s);\n")).toEqual(['3:json-bom']);
    expect(rules("const s = readFileSync(f, 'utf8');\nconst t = stripBom(s);\nconst v = JSON.parse(s);\n")).toEqual([]);
    expect(rules("const v = JSON.parse(\n  fs.readFileSync(f, 'utf8'),\n);\n")).toEqual(['1:json-bom']);
    expect(rules("const v = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\\uFEFF/, ''));\n")).toEqual([]);
    expect(rules("const v = parseJson(fs.readFileSync(f, 'utf8'));\n")).toEqual([]);
    expect(rules('const v = JSON.parse(text);\n')).toEqual([]);
  });

  it('date-parse-nan: flags an unchecked result, skips a check in the expression or the next statement', () => {
    expect(rules('list.sort((a, b) => Date.parse(a) - Date.parse(b));\n')).toEqual(['1:date-parse-nan']);
    expect(rules('if (Number.isFinite(Date.parse(x))) go();\n')).toEqual([]);
    expect(rules('const t = Date.parse(x);\nif (!Number.isFinite(t)) return;\n')).toEqual([]);
    expect(rules('const t = Date.parse(x);\nif (Number.isNaN(t)) return;\n')).toEqual([]);
    expect(rules('const t = Date.parse(x) || 0;\n')).toEqual([]);
    expect(rules('const t = Date.parse(x);\nfoo(t);\nif (isNaN(t)) return;\n')).toEqual(['1:date-parse-nan']);
  });

  it('date-parse-nan: a check further down passes when it is the first use of a name declared here', () => {
    const guard = 'if (!Number.isFinite(t)) return;\n';
    expect(rules(`const t = Date.parse(x);\nfoo();\nbar({ a: 1 });\n${guard}`)).toEqual([]);
    expect(rules(`const a = Date.parse(x);\nconst b = Date.parse(y);\nconst c = 1;\nif (!Number.isFinite(a) || !Number.isFinite(b)) return;\n`)).toEqual([]);
    // used before the check, first checked inside a branch, no check at all, or a name something else may read: still flagged
    expect(rules(`const t = Date.parse(x);\nfoo();\nconst f = () => t;\n${guard}`)).toEqual(['1:date-parse-nan']);
    expect(rules('const t = Date.parse(x);\nfoo();\nif (z) { if (isNaN(t)) return; }\nuse(t);\n')).toEqual(['1:date-parse-nan']);
    expect(rules('const t = Date.parse(x);\nfoo();\nbar();\n')).toEqual(['1:date-parse-nan']);
    expect(rules(`let t = 0;\nt = Date.parse(x);\nfoo();\nbar();\n${guard}`)).toEqual(['2:date-parse-nan']);
    expect(rules('const t = Date.parse(x);\nfoo();\nbar();\nif (isNaN(t.x)) return;\n')).toEqual(['1:date-parse-nan']);
    // known limit (checkedAtFirstUse): a hoisted function written below the check but called above it is missed
    expect(rules(`const t = Date.parse(x);\nfoo();\nbar();\n${guard}function foo() { use(t); }\n`)).toEqual([]);
  });

  it('json-bom: the word BOM in a comment between the read and the parse is no strip', () => {
    expect(rules("const s = readFileSync(f, 'utf8');\n// a BOM is not expected here\nconst v = JSON.parse(s);\n")).toEqual(['3:json-bom']);
    expect(rules("const s = readFileSync(f, 'utf8'); /* no BOM */\nconst v = JSON.parse(s);\n")).toEqual(['2:json-bom']);
    expect(rules("const v = JSON.parse(readFileSync(f, 'utf8') /* BOM */);\n")).toEqual(['1:json-bom']);
    // a strip next to a comment, and a regex or string that holds "//", still count
    expect(rules("const s = readFileSync(f, 'utf8');\nconst u = 'http://x'; const t = s.replace(/^\\uFEFF/, ''); // BOM\nconst v = JSON.parse(s);\n")).toEqual([]);
  });

  it('blankComments blanks comments only and keeps every position', () => {
    const text = "const a = 'x // y'; // isHeld\n/* one\ntwo */ const r = /\\/\\/ z/;\n";
    const out = NS.blankComments(text);
    expect(out).toHaveLength(text.length);
    expect(out).toContain("const a = 'x // y';");
    expect(out).toContain('const r = /\\/\\/ z/;');
    expect(out).not.toMatch(/isHeld|one|two/);
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
    // a template literal: "//" in its text stays, also after a ${...}; the comment after it goes
    const tpl = 'const u = `http://x/${id}//y`; // isHeld\n';
    expect(NS.blankComments(tpl)).toBe('const u = `http://x/${id}//y`;' + ' '.repeat(' // isHeld'.length) + '\n');
  });

  it('LINT-NODE-2 H3: date-parse-nan accepts a guarded re-assignment or ternary branch (the cli/cost.mjs shape)', () => {
    // cli/cost.mjs:165-166
    expect(rules("const now = time ? Date.parse(time) : Date.now();\nif (!Number.isFinite(now)) die('bad');\n")).toEqual([]);
    expect(rules('let now;\nnow = time ? Date.now() : Date.parse(time);\nif (Number.isNaN(now)) return;\n')).toEqual([]);
    expect(rules('let t = 0;\nt = Date.parse(raw);\nif (!Number.isFinite(t)) return;\n')).toEqual([]);
    expect(rules('const at =\n  Date.parse(raw);\nif (!Number.isFinite(at)) return;\n')).toEqual([]);
    // unguarded, a guard on another name, or a member target: still flagged
    expect(rules('t = Date.parse(raw);\nuse(t);\n')).toEqual(['1:date-parse-nan']);
    expect(rules('const now = time ? Date.parse(time) : Date.now();\nuse(now);\n')).toEqual(['1:date-parse-nan']);
    expect(rules('t = Date.parse(raw);\nif (!Number.isFinite(u)) return;\n')).toEqual(['1:date-parse-nan']);
    expect(rules('o.t = Date.parse(raw);\nif (!Number.isFinite(t)) return;\n')).toEqual(['1:date-parse-nan']);
    expect(rules('if (a === b ? Date.parse(x) : 0) go();\n')).toEqual(['1:date-parse-nan']);
  });

  it('LINT-NODE-2 r1 H1: a guarded ternary is read whatever its condition holds (?. ?? a call with braces, nesting)', () => {
    const guard = '\nif (!Number.isFinite(t)) return;\n';
    expect(rules(`const t = o?.at ? Date.parse(o.at) : 0;${guard}`)).toEqual([]);
    expect(rules(`const t = (o.at ?? '') ? Date.parse(o.at) : 0;${guard}`)).toEqual([]);
    expect(rules(`const t = has(o, { key: 'at' }) ? Date.parse(o.at) : 0;${guard}`)).toEqual([]);
    expect(rules(`const t = a ? 0 : b ? Date.parse(s) : 1;${guard}`)).toEqual([]);
    expect(rules(`const t = a ? (b ? Date.parse(s) : 1) : 0;${guard}`)).toEqual([]);
    // r2 M1: a comparison in the condition (===, <=, !=) is passed, the declaration still gives the target
    expect(rules(`const t = a === b ? Date.parse(s) : 0;${guard}`)).toEqual([]);
    expect(rules(`const t = a <= b ? Date.parse(s) : 0;${guard}`)).toEqual([]);
    expect(rules(`const t = a != b ? Date.parse(s) : 0;${guard}`)).toEqual([]);
    expect(rules('const t = a === b ? Date.parse(s) : 0;\nuse(t);\n')).toEqual(['1:date-parse-nan']);
    // the same shapes unguarded, or the value handed to a call or an arrow: still flagged
    expect(rules('const t = o?.at ? Date.parse(o.at) : 0;\nuse(t);\n')).toEqual(['1:date-parse-nan']);
    expect(rules('use(o?.at ? Date.parse(o.at) : 0);\nif (!Number.isFinite(use)) return;\n')).toEqual(['1:date-parse-nan']);
    expect(rules(`const t = (s) => Date.parse(s);${guard}`)).toEqual(['1:date-parse-nan']);
  });

  it('cicd-RV100: nested ternary, lookback limit, >=, compound and brace-less if/else targets', () => {
    const guard = '\nif (!Number.isFinite(t)) return;\n';
    // a nested ternary unguarded stays flagged
    expect(rules('const t = a ? 0 : b ? Date.parse(s) : 1;\nuse(t);\n')).toEqual(['1:date-parse-nan']);
    // the walk back stops after 300 characters: a target further back is not read, so it stays flagged (safe side)
    expect(rules(`const t = ${'a'.repeat(320)} ? Date.parse(s) : 0;${guard}`)).toEqual(['1:date-parse-nan']);
    expect(rules(`const t = ${'a'.repeat(200)} ? Date.parse(s) : 0;${guard}`)).toEqual([]);
    // >= is passed like <=
    expect(rules(`const t = a >= b ? Date.parse(s) : 0;${guard}`)).toEqual([]);
    // a compound assignment gives its target
    expect(rules(`let t;\nt ??= Date.parse(s);${guard}`)).toEqual([]);
    expect(rules(`let t = 0;\nt += Date.parse(s);${guard}`)).toEqual([]);
    expect(rules('let t;\nt ??= Date.parse(s);\nuse(t);\n')).toEqual(['2:date-parse-nan']);
    // a brace-less if or else branch gives its target
    expect(rules(`let t = 0;\nif (ok) t = Date.parse(s);${guard}`)).toEqual([]);
    expect(rules(`let t = 0;\nif (ok) go();\nelse t = Date.parse(s);${guard}`)).toEqual([]);
    expect(rules('let t = 0;\nif (ok) t = Date.parse(s);\nuse(t);\n')).toEqual(['2:date-parse-nan']);
    // KS-S62 (review KS-S57 light L1): an if head with a call in its condition still gives its target; a call close or a
    // while/for head before the name is no target prefix any more (flagged, the safe side)
    expect(rules(`let t = 0;\nif (f(g(x))) t = Date.parse(s);${guard}`)).toEqual([]);
    expect(rules(`let t = 0;\nfoo(x) t = Date.parse(s);${guard}`)).toEqual(['2:date-parse-nan']);
    expect(rules(`let t = 0;\nwhile (more()) t = Date.parse(s);${guard}`)).toEqual(['2:date-parse-nan']);
    expect(rules(`let t = 0;\nfor (;;) t = Date.parse(s);${guard}`)).toEqual(['2:date-parse-nan']);
    // a computed target is not read: still flagged
    expect(rules('o[k] = Date.parse(s);\nif (!Number.isFinite(o[k])) return;\n')).toEqual(['1:date-parse-nan']);
  });

  it('LINT-NODE-2 r1 M1: a dotted target guarded on the same path passes', () => {
    expect(rules('this.t = Date.parse(s);\nif (!Number.isFinite(this.t)) return;\n')).toEqual([]);
    expect(rules('state.at = x ? Date.parse(x) : 0;\nif (Number.isNaN(state . at)) return;\n')).toEqual([]);
    // a guard on part of the path, or a longer one: still flagged
    expect(rules('this.t = Date.parse(s);\nif (!Number.isFinite(t)) return;\n')).toEqual(['1:date-parse-nan']);
    expect(rules('this.t = Date.parse(s);\nif (!Number.isFinite(this.t.x)) return;\n')).toEqual(['1:date-parse-nan']);
  });

  it('LINT-NODE-2 M5: only a top-level spread of the options skips windowsHide, not a nested one', () => {
    expect(rules("spawn@('git', ['x'], { env: { ...process.env, A: '1' } });\n")).toEqual(['1:spawn-windows-hide']);
    expect(rules("spawn@('git', ['x'], { cwd, env: {\n  ...process.env,\n} });\n")).toEqual(['1:spawn-windows-hide']);
    expect(rules("spawn@('git', ['x'], { ...base, env: { ...process.env } });\n")).toEqual([]);
  });

  it('LINT-NODE-2 M6: an outer try does not exempt spawnSync (it does not throw on a bad exit), only execFileSync', () => {
    const opt = "{ encoding: 'utf8', windowsHide: true }";
    expect(rules(`try {\n  const r = spawnSync@('git', ['x'], ${opt});\n  use(r.stdout);\n} catch {}\n`)).toEqual(['2:spawn-unchecked']);
    expect(rules(`try {\n  const out = spawnSync@('git', ['x'], ${opt}).stdout;\n} catch {}\n`)).toEqual(['2:spawn-unchecked']);
    expect(rules(`try {\n  const { stdout } = spawnSync@('git', ['x'], ${opt});\n  use(stdout);\n} catch {}\n`)).toEqual(['2:spawn-unchecked']);
    expect(rules(`try {\n  const r = spawnSync@('git', ['x'], ${opt});\n  if (r.status !== 0) return;\n  use(r.stdout);\n} catch {}\n`)).toEqual([]);
    expect(rules(`try {\n  const out = execFileSync@('git', ['x'], ${opt}).stdout;\n} catch {}\n`)).toEqual([]);
  });
});

describe('LINT-PACK-PROD-1: G1 files, G2 two-step json-bom, G4 if/else Date.parse, P2 detached-no-error', () => {
  it('G1: in the Ravenseat repo the plugin scripts, the repo scripts and the guard tests; lintFiles skips __tests__', () => {
    const { matchesAny } = QH;
    const globs = NS.filesFor('/repo', (rel: string) => rel === 'plugin/scripts/orchestrator/lib/nodeSafetyLint.js');
    for (const f of ['plugin/scripts/orchestrator/lib/a.js', 'scripts/a.mjs', 'scripts/lib/a.cjs', 'tests/guards/gate-1.test.mjs'])
      expect(matchesAny(f, globs), f).toBe(true);
    expect(matchesAny('tests/orchestrator/a.test.ts', globs)).toBe(false);
    const text = js("const { spawn } = require('node:CHILD_PROCESS');\nspawn@('git', ['x']);\n");
    const lint = (file: string) => NS.lintFiles({ files: [file], added: new Map([[file, 'all']]), readText: () => text });
    expect(lint('tests/guards/gate-1.test.mjs').map((f: { rule: string }) => f.rule)).toEqual(['spawn-windows-hide']);
    expect(lint('scripts/__tests__/a.test.mjs')).toEqual([]);
  });

  it('review r1 M1: a user project (no Ravenseat source) keeps plugin/scripts only, so its own scripts/ is never read', () => {
    const globs = NS.filesFor('/project', () => false);
    expect(globs).toEqual(NS.FILES);
    expect(QH.matchesAny('scripts/build.mjs', globs)).toBe(false);
    expect(QH.matchesAny('tests/guards/a.test.mjs', globs)).toBe(false);
    // through the precheck: a changed scripts/ file in a project without the marker gives no node safety check
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsl-user-'));
    try {
      expect(nodeSafetyCheck({ files: ['scripts/build.mjs'], addedLines: () => new Map() }, { cwd: dir })).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('review r2 M1: in the Ravenseat repo (the marker file present) the precheck reads a changed scripts/ file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsl-rs-'));
    try {
      const mark = path.join(dir, 'plugin', 'scripts', 'orchestrator', 'lib', 'nodeSafetyLint.js');
      fs.mkdirSync(path.dirname(mark), { recursive: true });
      fs.writeFileSync(mark, '');
      const check = nodeSafetyCheck({ files: ['scripts/a.mjs'], addedLines: () => new Map() }, { cwd: dir });
      expect(check).not.toBeNull();
      expect(check?.files).toContain('scripts/**/*.mjs');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('G2: flags JSON.parse over a name a readFileSync was stored in, skips a strip or a new value', () => {
    expect(rules("const raw = fs.readFileSync(f, 'utf8');\nconst v = JSON.parse(raw);\n")).toEqual(['2:json-bom']);
    expect(rules("function f() {\n  let t = readFileSync(p, 'utf8');\n  try {\n    return JSON.parse(t, null);\n  } catch {}\n}\n")).toEqual(['4:json-bom']);
    expect(rules("const raw = fs.readFileSync(f, 'utf8').replace(/^\\uFEFF/, '');\nconst v = JSON.parse(raw);\n")).toEqual([]);
    expect(rules("let raw = fs.readFileSync(f, 'utf8');\nraw = stripBom(raw);\nconst v = JSON.parse(raw);\n")).toEqual([]);
    expect(rules("let raw = fs.readFileSync(f, 'utf8');\nraw = clean(raw);\nconst v = JSON.parse(raw);\n")).toEqual([]);
    expect(rules("const raw = fs.readFileSync(f, 'utf8');\nconst v = JSON.parse(raw.replace(/^\\uFEFF/, ''));\n")).toEqual([]);
    // another name, or the name in another block: not read
    expect(rules("const raw = fs.readFileSync(f, 'utf8');\nconst v = JSON.parse(other);\n")).toEqual([]);
    expect(rules("function a() {\n  const raw = fs.readFileSync(f, 'utf8');\n}\nfunction b(raw) {\n  return JSON.parse(raw);\n}\n")).toEqual([]);
  });

  it('G4: an if/else that sets the same name on both branches reads the guard after the else', () => {
    const guard = '\nif (!Number.isFinite(t)) return;\n';
    expect(rules(`let t;\nif (a) t = Date.parse(x);\nelse t = Date.parse(y);${guard}`)).toEqual([]);
    expect(rules('let t;\nif (a) t = Date.parse(x);\nelse t = Date.parse(y);\nuse(t);\n')).toEqual(['2:date-parse-nan', '3:date-parse-nan']);
    // without an else the window stays two statements
    expect(rules(`let t;\nif (a) t = Date.parse(x);\ngo();${guard}`)).toEqual(['2:date-parse-nan']);
  });

  it('P2: flags a detached start whose child gets no error listener', () => {
    expect(rules("spawn@('node', [f], { detached: true, windowsHide: true }).unref();\n")).toEqual(['1:detached-no-error']);
    expect(rules("const c = spawn@('node', [f], hiddenStart({ detached: true }));\nc.unref();\n")).toEqual(['1:detached-no-error']);
    expect(rules("const c = spawnImpl@(process.execPath, [f], HW.hiddenStart({ detached: true, stdio: 'ignore' }));\nc?.unref?.();\n")).toEqual([
      '1:detached-no-error',
    ]);
  });

  it('P2: in a call over several lines, an added detached line alone is enough; another added line is not', () => {
    const body = "spawn@('node', [f], {\n  detached: true,\n  windowsHide: true,\n}).unref();\n";
    expect(rules(body, [2])).toEqual(['1:detached-no-error']);
    expect(rules(body, [3])).toEqual([]);
  });

  it('P2: skips a listener, a child handed on, a sync start and a non-detached one', () => {
    const opt = '{ detached: true, windowsHide: true }';
    expect(rules(`const c = spawn@('node', [f], ${opt});\nc.on('error', () => {});\nc.unref();\n`)).toEqual([]);
    expect(rules(`const c = spawn@('node', [f], ${opt});\nc?.on?.('error', note);\nc?.unref?.();\n`)).toEqual([]);
    expect(rules(`spawn@('node', [f], ${opt}).on('error', () => {}).unref();\n`)).toEqual([]);
    expect(rules(`spawn@('node', [f], ${opt}).unref().once('error', () => {});\n`)).toEqual([]);
    expect(rules(`return spawn@('node', [f], ${opt});\n`)).toEqual([]);
    expect(rules(`const c = spawn@('node', [f], ${opt});\ntrack(c);\n`)).toEqual([]);
    expect(rules(`let c;\ntry {\n  c = spawn@('node', [f], ${opt});\n} catch {}\nc.once('error', done);\n`)).toEqual([]);
    expect(rules(`const r = spawnSync@('node', [f], ${opt});\nif (r.status) throw r.error;\n`)).toEqual([]);
    expect(rules("start@({ detached: true, windowsHide: true });\n")).toEqual([]);
  });

  it('P2: reads detached options held in a variable', () => {
    const opt = '{ detached: true, windowsHide: true }';
    expect(rules(`const o = ${opt};\nspawn@('node', [f], o).unref();\n`)).toEqual(['2:detached-no-error']);
    expect(rules(`const o = HW.hiddenStart(${opt});\nspawn@('node', [f], o).unref();\n`)).toEqual(['2:detached-no-error']);
    expect(rules(`const o = ${opt};\nconst c = spawn@('node', [f], hiddenStart(o));\nc.unref();\n`)).toEqual(['2:detached-no-error']);
    // either line added is enough; a line between them is not
    const body = `const o = ${opt};\ngo();\nspawn@('node', [f], o).unref();\n`;
    expect(rules(body, [1])).toEqual(['3:detached-no-error']);
    expect(rules(body, [3])).toEqual(['3:detached-no-error']);
    expect(rules(body, [2])).toEqual([]);
    // a listener, a child handed on, a sync start, a changed or another o: not flagged
    expect(rules(`const o = ${opt};\nspawn@('node', [f], o).on('error', () => {}).unref();\n`)).toEqual([]);
    expect(rules(`const o = ${opt};\nreturn spawn@('node', [f], o);\n`)).toEqual([]);
    expect(rules(`const o = ${opt};\nspawnSync@('node', [f], o);\n`)).toEqual([]);
    expect(rules(`const o = ${opt};\no.detached = false;\nspawn@('node', [f], o).unref();\n`)).toEqual([]);
    expect(rules(`const o = ${opt};\nfunction g(f, o) {\n  spawn@('node', [f], o).unref();\n}\n`)).toEqual([]);
    expect(rules(`const o = ${opt};\nspawn@('node', [f], { cwd: o }).unref();\n`)).toEqual(['2:spawn-windows-hide']);
  });

  it('P2: an error listener that is only in a comment does not count', () => {
    expect(rules("const c = spawn@('node', [f], hiddenStart({ detached: true }));\n// c.on('error', note);\nc.unref();\n")).toEqual(['1:detached-no-error']);
  });
});

describe('parseAddedLines', () => {
  it('reads the added lines per file from git diff -U0', () => {
    const diff = [
      'diff --git a/a.js b/a.js',
      '--- a/a.js',
      '+++ b/a.js',
      '@@ -3,0 +4,2 @@ x',
      '+one',
      '+two',
      '@@ -10 +12 @@',
      '-old',
      '+new',
      '@@ -20,2 +23,0 @@',
      '-gone',
      '-gone',
      'diff --git a/b.js b/b.js',
      '--- a/b.js',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-x',
    ].join('\n');
    const m = NS.parseAddedLines(diff);
    expect([...m.get('a.js')]).toEqual([4, 5, 12]);
    expect(m.has('b.js')).toBe(false);
  });

  it('cicd-RV98: an added "++ x" line and a removed "-- y" line are hunk content, never a file header', () => {
    const diff = [
      'diff --git a/a.js b/a.js',
      '--- a/a.js',
      '+++ b/a.js',
      '@@ -2 +2,3 @@',
      '--- y',
      '+++ x',
      '+second',
      '+three',
      '\\ No newline at end of file',
      '@@ -9,0 +11 @@',
      '+eleven',
    ].join('\n');
    const m = NS.parseAddedLines(diff);
    expect([...m.keys()]).toEqual(['a.js']);
    expect([...m.get('a.js')]).toEqual([2, 3, 4, 11]);
  });
});

describe('changedFiles: the added-lines diff (cicd-RV98)', () => {
  it('pins the a/ and b/ prefixes, so diff.mnemonicPrefix or diff.noprefix cannot hide the files', () => {
    const calls: string[][] = [];
    const git = (...a: string[]) => {
      calls.push(a);
      if (a[0] === 'rev-parse') return 'abc\n';
      if (a[0] === 'merge-base') return 'fork\n';
      if (a[0] === 'diff' && a.includes('-U0')) return 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -0,0 +1 @@\n+a\n';
      return '';
    };
    const ch = changedFiles({ git, cwd: os.tmpdir(), K: { baseBranch: 'main', remote: 'origin' }, option: () => null });
    const map = ch.addedLines(['x.js']);
    const diffCall = calls.find((a) => a[0] === 'diff' && a.includes('-U0'));
    expect(diffCall).toEqual(expect.arrayContaining(['--src-prefix=a/', '--dst-prefix=b/']));
    expect([...map.get('x.js')]).toEqual([1]);
  });
});

describe('precheckMode with the node safety check', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const FILE = 'plugin/scripts/orchestrator/lib/x.js';

  /** precheckMode on a temp folder holding FILE with `body`; `added` the added lines of FILE. */
  async function run(body: string, added: Set<number> | 'all') {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'node-safety-'));
    dirs.push(cwd);
    fs.mkdirSync(path.join(cwd, path.dirname(FILE)), { recursive: true });
    fs.writeFileSync(path.join(cwd, FILE), HEAD + js(body));
    const shell: string[] = [];
    const printed: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void printed.push(a.join(' '));
    const exit = await precheckMode({
      args: [],
      cwd,
      K: { root: cwd, gates: { precheck: [{ name: 'syntax', command: 'node --check {file}', files: ['*.js'] }] } },
      logFile: null,
      changed: () => ({ base: 'main', files: [FILE], addedLines: () => new Map([[FILE, added]]) }),
      runShell: async (command: string) => {
        shell.push(command);
        return { status: 0, out: '' };
      },
      writeGateLog: () => null,
      logRun: () => {},
      logCommand: () => {},
    }).finally(() => {
      console.log = log;
    });
    return { exit, shell, printed: printed.join('\n') };
  }

  it('is red on each of the four shapes on an added line, and stops before the shell checks', async () => {
    const offset = HEAD.split('\n').length - 1;
    for (const [rule, body] of Object.entries(BAD)) {
      const r = await run(body, new Set([offset + 1]));
      expect(r.exit).toBe(1);
      expect(r.printed).toContain(NODE_SAFETY_CHECK);
      expect(r.printed).toContain(`${FILE}:${offset + 1} ${rule}`);
      expect(r.shell).toEqual([]);
    }
  });

  it('is green when the line is not added', async () => {
    for (const body of Object.values(BAD)) {
      const r = await run(body, new Set([1]));
      expect(r.exit).toBe(0);
      expect(r.shell).toHaveLength(1);
    }
  });

  it('is not added without addedLines or without a file under plugin/scripts', () => {
    expect(nodeSafetyCheck({ files: [FILE] }, { cwd: '.' })).toBeNull();
    expect(nodeSafetyCheck({ files: ['src/a.js'], addedLines: () => new Map() }, { cwd: '.' })).toBeNull();
    expect(nodeSafetyCheck({ files: [FILE], addedLines: () => new Map() }, { cwd: '.' })?.name).toBe(NODE_SAFETY_CHECK);
  });
});
