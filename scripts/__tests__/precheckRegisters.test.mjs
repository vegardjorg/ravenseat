// precheckRegisters.test.mjs: scripts/precheck-guards.mjs checkRegisters (PRECHECK-REGISTERS-1; INSP-66, INSP-68) on a
// throw-away repo with small stand-in registers, plus the pure scans in scripts/lib/repoGuardScans.mjs. The one process is esbuild's, which
// reads the TypeScript of the register tests (checkRegisterCases).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { canonRels, checkDocDrift, checkRegisterCases, checkFiles, checkPathLists, checkRegisters, REGISTER_TESTS } from '../precheck-guards.mjs';
import { docKeys, missingDocRows, unlistedSinks } from '../lib/repoGuardScans.mjs';

let repo;
const put = (rel, text) => {
  const f = path.join(repo, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

const LIB = 'plugin/scripts/orchestrator/lib';
const DOC = 'plugin/docs/queue/configuration.md';
const REGISTRY = (keys) => `module.exports = { SETTINGS: ${JSON.stringify(keys.map((key) => ({ key })))} };\n`;
const DOC_WITH = (keys) => ['## Configuration', '', '| Setting | Marks |', '|---|---|', ...keys.map((k) => `| \`${k}\` | |`), ''].join('\n');
const SINKS = (files) =>
  'const AGENT_TEXT = /\\b(tailOf|readTail)\\(|track-result\\.md/;\n' +
  'const WRITES = /\\b(writeFileSync|appendFileSync)\\(/;\n' +
  `module.exports = { ROUTES: {}, AGENT_TEXT, WRITES, SINKS: ${JSON.stringify(files.map((file) => ({ file })))} };\n`;
const WRITER = "const fs = require('node:fs');\nfunction save(p, reply) { fs.writeFileSync(p, tailOf(reply, 20).join('\\n')); }\n";

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-'));
  put('package.json', '{"name":"pr-test","private":true}\n');
  put(`${LIB}/settingsRegistry.js`, REGISTRY(['tracks.max', 'gates.quick']));
  put(`${LIB}/settings/gates.js`, 'module.exports = {};\n');
  put(DOC, DOC_WITH(['tracks.max', 'gates.quick']));
  put(`${LIB}/sinkRegister.js`, SINKS(['lib/listed.js']));
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('settings doc row (INSP-66)', () => {
  it('red: a changed settings file whose registry key has no doc row names the key and the fix', () => {
    put(`${LIB}/settingsRegistry.js`, REGISTRY(['tracks.max', 'gates.quick', 'gates.newKey']));
    const out = checkRegisters([`${LIB}/settings/gates.js`], repo);
    expect(out[0]).toBe(`settings doc: gates.newKey: no row in ${DOC}`);
    expect(out.join('\n')).toContain('same change as the registry row');
    expect(checkFiles([`${LIB}/settingsRegistry.js`], repo)).toContain(out[0]);
  });
  it('green: with the row in the doc; and an unrelated change does not load the registry', () => {
    put(`${LIB}/settingsRegistry.js`, REGISTRY(['tracks.max', 'gates.quick', 'gates.newKey']));
    put(DOC, DOC_WITH(['tracks.max', 'gates.quick', 'gates.newKey']));
    expect(checkRegisters([`${LIB}/settings/gates.js`, DOC], repo)).toEqual([]);
    put(`${LIB}/settingsRegistry.js`, 'throw new Error("not loaded");\n');
    expect(checkRegisters(['scripts/other.mjs'], repo)).toEqual([]);
  });
  it('a cut doc row is caught when the doc itself changes', () => {
    put(DOC, DOC_WITH(['tracks.max']));
    expect(checkRegisters([DOC], repo)).toContain(`settings doc: gates.quick: no row in ${DOC}`);
  });
  it('fails closed: a registry that cannot load is a guard message, not a stack trace', () => {
    put(`${LIB}/settingsRegistry.js`, 'throw new Error("broken registry");\n');
    expect(checkRegisters([`${LIB}/settings/gates.js`], repo)[0]).toMatch(/^registers: cannot load .*settingsRegistry\.js: broken registry/);
  });
});

describe('sink register row (INSP-68)', () => {
  it('red: a changed module that writes the tail of a reply and has no row is named', () => {
    put(`${LIB}/replyTailLog.js`, WRITER);
    const out = checkRegisters([`${LIB}/replyTailLog.js`], repo);
    expect(out[0]).toBe(`sink register: ${LIB}/replyTailLog.js: writes files and reads agent text, but has no row in lib/sinkRegister.js`);
    expect(out.join('\n')).toContain('lib/storeText.js');
  });
  it('green: with its row; a writer without agent text, a test folder and a missing file pass', () => {
    put(`${LIB}/sinkRegister.js`, SINKS(['lib/listed.js', 'lib/replyTailLog.js']));
    put(`${LIB}/replyTailLog.js`, WRITER);
    put(`${LIB}/plain.js`, "require('node:fs').writeFileSync('x', 'y');\n");
    put(`${LIB}/__tests__/t.js`, WRITER);
    const files = ['replyTailLog.js', 'plain.js', '__tests__/t.js', 'gone.js'].map((f) => `${LIB}/${f}`);
    expect(checkRegisters(files, repo)).toEqual([]);
  });
  it('a writer under a dot folder is checked, as sinkRegister.test.ts sources() does (review security L1)', () => {
    put(`${LIB}/.cache/replyTailLog.js`, WRITER);
    expect(checkRegisters([`${LIB}/.cache/replyTailLog.js`], repo)[0]).toBe(
      `sink register: ${LIB}/.cache/replyTailLog.js: writes files and reads agent text, but has no row in lib/sinkRegister.js`,
    );
  });
  it('a path with .. segments, an absolute path or (on Windows) another case still triggers (review security L2)', () => {
    put(`${LIB}/replyTailLog.js`, WRITER);
    const want = `sink register: ${LIB}/replyTailLog.js: writes files and reads agent text, but has no row in lib/sinkRegister.js`;
    expect(checkRegisters([`scripts/../${LIB}/replyTailLog.js`], repo)[0]).toBe(want);
    expect(checkRegisters([path.join(repo, LIB, 'replyTailLog.js')], repo)[0]).toBe(want);
    if (process.platform === 'win32') expect(checkRegisters([`${LIB.toUpperCase()}/REPLYTAILLOG.JS`], repo)[0]).toBe(want);
    put(`${LIB}/settingsRegistry.js`, REGISTRY(['tracks.max', 'gates.quick', 'gates.newKey']));
    expect(checkRegisters([`./${LIB}/x/../settings/gates.js`], repo)[0]).toBe(`settings doc: gates.newKey: no row in ${DOC}`);
  });
  it('a real file outside the repo (.. or absolute) gives no repo path and is never read (review KS-S62 r2 tests L1)', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-out-'));
    try {
      fs.mkdirSync(path.join(out, ...LIB.split('/')), { recursive: true });
      fs.writeFileSync(path.join(out, ...LIB.split('/'), 'w.js'), WRITER);
      const viaDots = path.relative(repo, path.join(out, LIB, 'w.js'));
      expect(viaDots.startsWith('..')).toBe(true);
      for (const raw of [viaDots, path.join(out, LIB, 'w.js')]) {
        expect(canonRels(repo, raw), raw).toEqual([]);
        expect(checkRegisters([raw], repo), raw).toEqual([]);
      }
      expect(canonRels(repo, '..')).toEqual([]);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
  // A directory junction (no admin right needed on Windows) or a symlink; an OS that refuses both skips with the reason.
  const linkDir = (target, at, ctx) => {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    try {
      fs.symlinkSync(target, at, 'junction');
    } catch (e) {
      ctx.skip(`the OS refused the junction or symlink: ${e?.code ?? e}`);
    }
  };
  it('a link in the repo that points OUT is checked at its own place (fail closed; review KS-S62 r2 tests M1)', (ctx) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-out-'));
    try {
      fs.writeFileSync(path.join(out, 'w.js'), WRITER);
      linkDir(out, path.join(repo, LIB, 'linked'), ctx);
      // Red if the real (outside) path were used: it leaves the repo, so nothing would be checked.
      expect(canonRels(repo, `${LIB}/linked/w.js`)).toEqual([`${LIB}/linked/w.js`]);
      expect(checkRegisters([`${LIB}/linked/w.js`], repo)[0]).toBe(
        `sink register: ${LIB}/linked/w.js: writes files and reads agent text, but has no row in lib/sinkRegister.js`,
      );
    } finally {
      fs.rmSync(path.join(repo, LIB, 'linked'), { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
  it('a link into the orchestrator from docs/ in the repo is checked at the link path too (review KS-S62 r2 security L1)', (ctx) => {
    put('docs/w.js', WRITER);
    linkDir(path.join(repo, 'docs'), path.join(repo, LIB, 'docs-link'), ctx);
    expect(canonRels(repo, `${LIB}/docs-link/w.js`).sort()).toEqual(['docs/w.js', `${LIB}/docs-link/w.js`]);
    expect(checkRegisters([`${LIB}/docs-link/w.js`], repo)[0]).toBe(
      `sink register: ${LIB}/docs-link/w.js: writes files and reads agent text, but has no row in lib/sinkRegister.js`,
    );
  });
  it('checkFiles and checkPathLists read the same canonical form (review KS-S62 r2 security L2)', () => {
    for (const b of ['hermeticEnv', 'renameAllowed', 'rawQueueSeed']) put(`tests/orchestrator/__tests__/redteam/${b}.baseline.json`, '{"files":{}}\n');
    put('scripts/r.mjs', "import fs from 'node:fs';\nfs.renameSync('a', 'b');\n");
    const red = checkFiles(['scripts/r.mjs'], repo).find((l) => l.startsWith('renameGuard:'));
    expect(red).toMatch(/^renameGuard: scripts\/r\.mjs:2: 1 raw rename/);
    expect(checkFiles([`plugin/../scripts/r.mjs`], repo)).toContain(red);
    expect(checkFiles([path.join(repo, 'scripts', 'r.mjs')], repo)).toContain(red);
    if (process.platform === 'win32') expect(checkFiles(['SCRIPTS/R.MJS'], repo)).toContain(red);
  });
  const BASELINES = () => {
    for (const b of ['hermeticEnv', 'renameAllowed', 'rawQueueSeed']) put(`tests/orchestrator/__tests__/redteam/${b}.baseline.json`, '{"files":{}}\n');
  };
  const RENAME = "import fs from 'node:fs';\nfs.renameSync('a', 'b');\n";
  it('checkPathLists reads the canonical form: .., absolute and (win32) case spellings give one gate-23 line (review KS-S62 r3 tests M1)', () => {
    // An unquoted git path list (no import line: a child_process specifier here would move this file to the e2e pool).
    put('plugin/scripts/x.mjs', "const r = spawnSync('git', ['status', '--porcelain']);\n");
    const want = checkPathLists(['plugin/scripts/x.mjs'], repo)[0];
    expect(want).toMatch(/^gate-23 \(path lists\): plugin\/scripts\/x\.mjs:1 /);
    // Red if checkPathLists read the argv spelling (relOf) instead of canonAll: none of these starts with plugin/scripts/.
    expect(checkPathLists(['plugin/../plugin/scripts/x.mjs'], repo)[0]).toBe(want);
    expect(checkPathLists([path.join(repo, 'plugin', 'scripts', 'x.mjs')], repo)[0]).toBe(want);
    if (process.platform === 'win32') expect(checkPathLists(['PLUGIN/SCRIPTS/X.MJS'], repo)[0]).toBe(want);
  });
  it('rootLex fallback: an absolute path through a link to the repo, to a link pointing out, keeps its place (review KS-S62 r3 tests L1)', (ctx) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-out-'));
    const alias = path.join(os.tmpdir(), `pr-alias-${path.basename(repo)}`);
    try {
      BASELINES();
      fs.writeFileSync(path.join(out, 'r.mjs'), RENAME);
      linkDir(out, path.join(repo, 'scripts', 'out'), ctx);
      linkDir(repo, alias, ctx);
      const raw = path.join(alias, 'scripts', 'out', 'r.mjs');
      // Red without the rootLex base: against the real root the path leaves the repo, and the link's target is outside too.
      expect(canonRels(alias, raw)).toEqual(['scripts/out/r.mjs']);
      expect(checkFiles([raw], alias)).toContain('renameGuard: scripts/out/r.mjs:2: 1 raw rename(s), allowed 0');
    } finally {
      fs.rmSync(alias, { recursive: true, force: true });
      fs.rmSync(path.join(repo, 'scripts', 'out'), { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
  it('checkFiles flags a raw rename in a .mjs under scripts/ reached through a link pointing out (review KS-S62 r3 tests L2)', (ctx) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-out-'));
    try {
      BASELINES();
      fs.writeFileSync(path.join(out, 'r.mjs'), RENAME);
      linkDir(out, path.join(repo, 'scripts', 'out'), ctx);
      // Red if checkFiles read only the link's real (outside) place: it would be skipped as leaving the repo.
      expect(checkFiles(['scripts/out/r.mjs'], repo)).toContain('renameGuard: scripts/out/r.mjs:2: 1 raw rename(s), allowed 0');
    } finally {
      fs.rmSync(path.join(repo, 'scripts', 'out'), { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
  it('fails closed: a path whose realpath throws is a named problem line in every guard, never an empty list (review KS-S62 r3 security L1)', () => {
    BASELINES();
    put('scripts/r.mjs', RENAME);
    put(`${LIB}/replyTailLog.js`, WRITER);
    // A volume where realpath throws (the injected io, as e2eFiles.mjs `read`).
    const io = {
      realpath: () => {
        throw Object.assign(new Error('fake-io'), { code: 'EIO' });
      },
    };
    const want = 'precheck: cannot resolve scripts/r.mjs: EIO';
    expect(() => canonRels(repo, 'scripts/r.mjs', io)).toThrow(want);
    expect(checkPathLists(['scripts/r.mjs'], repo, io)).toEqual([want]);
    expect(checkRegisters([`${LIB}/replyTailLog.js`], repo, io)).toEqual([`precheck: cannot resolve ${LIB}/replyTailLog.js: EIO`]);
    expect(checkFiles(['scripts/r.mjs'], repo, io)).toEqual([want]); // once, though three guards read the path
    // A path that does not exist is still a plain skip (a deleted file in the change list), not a problem.
    expect(checkFiles(['scripts/gone.mjs'], repo)).toEqual([]);
  });
  it('fails closed: a stat error other than ENOENT (EACCES, ELOOP) is a named line, not a skip as if deleted (fix round 1 security L1)', () => {
    put('scripts/r.mjs', RENAME);
    put(`${LIB}/replyTailLog.js`, WRITER);
    for (const code of ['EACCES', 'ELOOP']) {
      const io = {
        stat: () => {
          throw Object.assign(new Error('fake-stat'), { code });
        },
      };
      // Red with fs.existsSync: it swallows the error, so the path is skipped and the list is empty.
      expect(() => canonRels(repo, 'scripts/r.mjs', io)).toThrow(`precheck: cannot resolve scripts/r.mjs: ${code}`);
      expect(checkRegisters([`${LIB}/replyTailLog.js`], repo, io)).toEqual([`precheck: cannot resolve ${LIB}/replyTailLog.js: ${code}`]);
    }
    // ENOENT with no link at the place: really absent, a plain skip.
    expect(canonRels(repo, 'scripts/gone.mjs')).toEqual([]);
  });
  it('fails closed: a dangling link in the repo is a named line (fix round 1 security L1)', (ctx) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-out-'));
    try {
      linkDir(out, path.join(repo, 'scripts', 'dead'), ctx);
      fs.rmSync(out, { recursive: true, force: true });
      expect(() => canonRels(repo, 'scripts/dead')).toThrow('precheck: cannot resolve scripts/dead: EDANGLING');
    } finally {
      fs.rmSync(path.join(repo, 'scripts', 'dead'), { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
  it('fails closed: a path inside the repo with no spelling on disk (8.3, NFC/NFD) is a named line (fix round 1 security L2)', () => {
    put(`${LIB}/replyTailLog.js`, WRITER);
    // A directory read that never lists the name, as a short name or another Unicode form would give.
    const io = { readdir: () => [] };
    // Red without the throw: caseOnDisk gives null and the own place is dropped without a word ([] when the target is outside).
    expect(() => canonRels(repo, `${LIB}/replyTailLog.js`, io)).toThrow(`precheck: cannot resolve ${LIB}/replyTailLog.js: ENOCANON`);
    expect(checkFiles([`${LIB}/replyTailLog.js`], repo, io)).toContain(`precheck: cannot resolve ${LIB}/replyTailLog.js: ENOCANON`);
  });
  it('a name on disk in another Unicode normal form (NFD) than the argv path (NFC) is found, not ENOCANON (cicd-RV115)', () => {
    const nfc = 'réply.js';
    const nfd = nfc.normalize('NFD');
    put(`${LIB}/${nfc}`, WRITER);
    // The directory read gives the decomposed spelling for that file, as macOS or a copied tree can; every other folder as it is.
    const io = { readdir: (p) => fs.readdirSync(p).map((n) => (n.normalize('NFC') === nfc ? nfd : n)) };
    // Red before: no exact or case match, so ENOCANON. Now the own place carries the spelling on disk (the real path may
    // add the other spelling as its target place).
    expect(canonRels(repo, `${LIB}/${nfc}`, io)).toContain(`${LIB}/${nfd}`);
  });
  it('fails closed on a register without its patterns', () => {
    put(`${LIB}/sinkRegister.js`, 'module.exports = {};\n');
    put(`${LIB}/replyTailLog.js`, WRITER);
    expect(checkRegisters([`${LIB}/replyTailLog.js`], repo)).toEqual([`registers: ${LIB}/sinkRegister.js has no WRITES, AGENT_TEXT and SINKS`]);
  });
});

describe('docs that name a setting key or flag that is gone (DOC-KEY-DRIFT-1)', () => {
  const GUIDE = 'plugin/docs/guide.md';
  const SKILL = 'plugin/skills/queue/SKILL.md';
  const BUNDLED = 'plugin/docs/queue/hooks-examples/machines';
  beforeEach(() => {
    const rows = [{ key: 'tracks.max' }, { key: 'gates.quick' }, { key: 'prices', type: 'object' }, { key: 'features.plans.legal' }];
    put(`${LIB}/settingsRegistry.js`, `module.exports = { SETTINGS: ${JSON.stringify(rows)}, INTERNAL: ['hooks'] };\n`);
    put(`${LIB}/queueConfig.js`, "module.exports = { RETIRED_SETTINGS: { 'gates.oldLine': 'on', 'wait.oldSec': '280' } };\n");
    put(`${LIB}/waitMode.js`, "const UNTIL = '--until-done';\n");
    put(`${LIB}/approval/ownerSaid.js`, '\n');
    put('plugin/scripts/orchestrator/setup.mjs', "// --was-removed is gone\nconst up = argv.includes('--upgrade');\n");
    put('plugin/scripts/orchestrator/cli/show.mjs', '\n');
    put(`${BUNDLED}/index.mjs`, "// --was-removed is gone\nif (args.includes('--throw-away')) drop();\n");
    put('plugin/docs/queue/hooks-examples/one-file.mjs', "run('other-tool', ['--not-ours']);\n");
    put('plugin/scripts/orchestrator/usage/show.txt', 'node scripts/orchestrator/queue.mjs show [--full]\n');
    put(GUIDE, '# Guide\n');
    put(SKILL, '# Skill\n');
    put('plugin/CLAUDE.queue.md', '# Rules\n');
  });

  it('a key the registry does not have is named with file and line, in a doc, a skill and CLAUDE.queue.md', () => {
    put(GUIDE, 'Set `tracks.max`.\r\n\r\nWaits at most `wait.oldSec` (280 s).\r\n');
    put(SKILL, 'one\n`gates.neverWas: false` turns it off\n');
    put('plugin/CLAUDE.queue.md', 'See gates.oldLine for this.\n');
    const out = checkDocDrift(repo);
    expect(out.slice(0, 3)).toEqual([
      `doc drift: ${GUIDE}:3 wait.oldSec: a retired setting, named as live`,
      `doc drift: ${SKILL}:2 gates.neverWas: no such setting in the registry`,
      'doc drift: plugin/CLAUDE.queue.md:1 gates.oldLine: a retired setting, named as live',
    ]);
    expect(out[3]).toContain('Fix:');
    expect(out).toHaveLength(4);
  });
  it('green: live keys, a file name, a listed other name, and a retired key that the text or the retired list calls gone', () => {
    put(GUIDE, 'Set `tracks.max`, `prices.opus`, `hooks.x`, `plans.legal` in `gates.mjs`; `worktree.created` and `other.tool`.\n`gates.oldLine` is a\nretired setting.\n');
    put(DOC, `${DOC_WITH(['tracks.max'])}\nSettings that are gone: \`gates.oldLine\` (on),\nand \`wait.oldSec\` (280).\n\n### Next\n`);
    expect(checkDocDrift(repo)).toEqual([]);
    put(DOC, `Settings that are gone: \`gates.oldLine\`.\n\nUse \`wait.oldSec\`.\n`);
    expect(checkDocDrift(repo)[0]).toBe(`doc drift: ${DOC}:3 wait.oldSec: a retired setting, named as live`);
  });
  it('the word retired about something else does not excuse a key', () => {
    put(GUIDE, 'A retired guard waits `wait.oldSec` seconds.\n');
    expect(checkDocDrift(repo)[0]).toContain(`${GUIDE}:1 wait.oldSec`);
  });
  it('a known mention passes up to its count, one more is red', () => {
    const known = new Map([[`${GUIDE} wait.oldSec`, [1, 'why']]]);
    put(GUIDE, '`wait.oldSec`\n');
    expect(checkDocDrift(repo, known)).toEqual([]);
    put(GUIDE, '`wait.oldSec`\n`wait.oldSec`\n');
    expect(checkDocDrift(repo, known)[1]).toBe(`doc drift: ${GUIDE}:2 wait.oldSec: a retired setting, named as live (2 mentions, 1 known)`);
  });
  it('a flag no usage text has is named with file and line, in a wrapped span and in a fenced block', () => {
    put(GUIDE, 'Run `ravenseat show\n--gone-flag` now.\n\n```\n$ ravenseat show --full --old-flag\n```\n');
    put(SKILL, '`ravenseat setup --was-removed`\n'); // only a comment names it
    expect(checkDocDrift(repo).slice(0, 3)).toEqual([
      `doc drift: ${GUIDE}:2 --gone-flag: no usage text has this flag`,
      `doc drift: ${GUIDE}:5 --old-flag: no usage text has this flag`,
      `doc drift: ${SKILL}:1 --was-removed: no usage text has this flag`,
    ]);
  });
  it('a flag of another tool gives no row; a flag from a usage file, a command or the wait mode is known', () => {
    put(
      GUIDE,
      '`git push --force-with-lease`, `npm ci --ignore-scripts`, `npx vitest run --reporter=dot`, `claude --resume`.\n' +
        '`ravenseat heavy -- npx vitest run --bail` and `ravenseat show | rg --hidden`.\n' +
        '`ravenseat show --full`, `ravenseat setup --upgrade`, `ravenseat gates --until-done`.\n',
    );
    expect(checkDocDrift(repo)).toEqual([]);
  });
  it('a flag only a bundled plugin command has is known; one no code has, or only a one-file example, is not', () => {
    put(GUIDE, '`ravenseat machines sync A --throw-away`\n');
    expect(checkDocDrift(repo)).toEqual([]);
    put(GUIDE, '`ravenseat machines sync A --throw-away --no-such`\n`ravenseat machines sync --not-ours`\n');
    expect(checkDocDrift(repo).slice(0, 2)).toEqual([
      `doc drift: ${GUIDE}:1 --no-such: no usage text has this flag`,
      `doc drift: ${GUIDE}:2 --not-ours: no usage text has this flag`,
    ]);
    // Failure path: the folder of the bundled plugins cannot be read.
    fs.rmSync(path.join(repo, 'plugin/docs/queue/hooks-examples'), { recursive: true, force: true });
    expect(checkDocDrift(repo)[0]).toBe('doc drift: cannot read plugin/docs/queue/hooks-examples: ENOENT');
  });
  it('fails closed: a missing or empty docs folder, usage folder, file or registry is an error, never green', () => {
    const gone = (rel) => fs.rmSync(path.join(repo, rel), { recursive: true, force: true });
    gone('plugin/skills');
    expect(checkDocDrift(repo)).toContain('doc drift: cannot read plugin/skills: ENOENT');
    fs.mkdirSync(path.join(repo, 'plugin/skills'));
    expect(checkDocDrift(repo).join('\n')).toContain('file in plugin/skills');
    put(SKILL, '# Skill\n');
    gone('plugin/docs');
    expect(checkDocDrift(repo)).toEqual(['doc drift: cannot read plugin/docs: ENOENT']);
    put(GUIDE, '# Guide\n');
    gone('plugin/CLAUDE.queue.md');
    expect(checkDocDrift(repo)).toEqual(['doc drift: cannot read plugin/CLAUDE.queue.md: ENOENT']);
    put('plugin/CLAUDE.queue.md', '# Rules\n');
    gone('plugin/scripts/orchestrator/usage');
    expect(checkDocDrift(repo)).toEqual(['doc drift: cannot read plugin/scripts/orchestrator/usage: ENOENT']);
  });
  it('fails closed: a settings registry that cannot load is an error', () => {
    fs.rmSync(path.join(repo, LIB, 'queueConfig.js'));
    expect(checkDocDrift(repo)[0]).toMatch(/^doc drift: cannot load the settings registry: /);
  });
  it('this repo is green', () => {
    expect(checkDocDrift()).toEqual([]);
  });
});

describe('the pure scans', () => {
  it('docKeys reads every backticked key of the first cell only, CRLF too', () => {
    const keys = docKeys('| `a.b`, `c` | `notKey` |\r\n| plain | x |\r\ntext `d`\n');
    expect([...keys]).toEqual(['a.b', 'c']);
    expect(missingDocRows('| `a.b` |', [{ key: 'a.b' }, { key: 'z' }])).toEqual([`z: no row in ${DOC}`]);
  });
  it('unlistedSinks skips the register itself and listed files', () => {
    const reg = { WRITES: /writeFileSync\(/, AGENT_TEXT: /tailOf\(/, SINKS: [{ file: 'lib/a.js' }] };
    const mods = ['lib/a.js', 'lib/sinkRegister.js', 'lib/b.js'].map((file) => ({ file, text: WRITER }));
    expect(unlistedSinks(mods, reg)).toEqual(['lib/b.js: writes files and reads agent text, but has no row in lib/sinkRegister.js']);
  });
});

// GUARD-GATE-FAST-1: npm run test:guards runs the four register test files as plain Node (checkRegisterCases). A broken
// sample of each rule: the real repo with the modules and texts below in place of its own.
/** `node:fs` where a file whose path ends on a key of `texts` reads as the value makes it, and one in `gone` is not there. */
function fsWith(texts, gone = []) {
  const slashed = (f) => String(f).replace(/\\/g, '/');
  return {
    ...fs,
    existsSync: (f) => !gone.some((g) => slashed(f).endsWith(g)) && fs.existsSync(f),
    readFileSync: (f, ...a) => {
      const text = fs.readFileSync(f, ...a);
      const key = Object.keys(texts).find((k) => slashed(f).endsWith(k));
      return key ? texts[key](text) : text;
    },
  };
}
/** A swap for checkRegisterCases: the modules by the end of their id. */
const tree = (modules, texts = {}, gone = []) => (id, real) => {
  if (id === 'node:fs') return fsWith(texts, gone);
  const key = Object.keys(modules).find((k) => id.endsWith(k));
  return key ? { ...real, ...modules[key](real) } : real;
};
const rows = (R, change) => R.SETTINGS.map((r) => ({ ...r, ...change(r) }));
const DASH = '—';

const TREES = {
  // Every row says too little or the opposite of what it said.
  rows: tree({
    'settingsRegistry.js': (R) => ({
      SETTINGS: rows(R, (r) => ({
        category: r.category === 'gates' ? 'board' : 'gates', level: r.level === 'basic' ? 'advanced' : 'basic', modes: r.modes.length > 1 ? ['full'] : ['lite', 'full'], type: 'odd', store: 'odd',
        title: '', explanation: `x${DASH}`, choices: [], weakens: r.weakens ? (v, s) => !r.weakens(v, s) : () => true, protects: 'two. lines', whyNot: null, requires: [r.key], tip: undefined, advise: undefined,
      })),
      CATEGORIES: R.CATEGORIES.slice(1).map((c) => ({ ...c, title: '', note: 7 })),
      LABELS: {}, REQUIRES: { 'no.such.row': ['x'] }, TIPS: { ...R.TIPS, 'limits.nightWindow': `Default: never. <b>${DASH}`, 'limits.maxConcurrent': 'x' },
      CORE: [...R.CORE, 'agentPushBlock.enabled', 'agentPushBlock.enabled', 'ownerFirst.enabled', 'ownerQuestions.popup', 'locks'],
      PUBLIC_SETTINGS: [...R.PUBLIC_SETTINGS, ...R.PUBLIC_SETTINGS], isPublic: () => true,
      TUNABLE: [...R.TUNABLE, ...R.TUNABLE, 'mode'], isTunable: () => false, ADVISED_SETTINGS: [],
      rowFor: (k) => ({ ...R.rowFor(k), store: 'queue', tip: 'x' }),
    }),
    'settingsView.js': (V) => ({ doctorRows: () => [], parseValue: () => ({ value: 1 }), internalSet: () => [{ key: 'locks', keep: false, segs: ['locks'] }], optionsOf: () => [], removeJsonText: V.removeJsonText }),
    'sessionLogSize.js': () => ({ thresholdBytes: () => 1, DEFAULT_MB: 1 }),
    'ownerWait.js': () => ({ awayOfferLine: () => '' }),
  }),
  // A setting, a limit and a default without a row, a row twice, and code and docs that do not follow the registry.
  code: tree(
    {
      'settingsRegistry.js': (R) => ({ SETTINGS: [...R.SETTINGS, R.SETTINGS[0], { ...R.SETTINGS[1], key: 'zz.seededDeadKey' }] }),
      'queueConfig.js': (Q) => ({ STANDARD: { ...Q.STANDARD, zzNew: 1 }, FEATURES: { ...Q.FEATURES, zzNew: true }, RETIRED_SETTINGS: { ...Q.RETIRED_SETTINGS, mode: 'x' } }),
      'logic/guards.js': (G) => ({ LIMIT_NAME: [...G.LIMIT_NAME, 'zzNew'] }),
      'logic/base.js': (L) => ({ DEFAULT_LIMITS: { ...L.DEFAULT_LIMITS, maxConcurrent: 99, nightWindow: '22-07' } }),
      'sinkRegister.js': (S) => ({ SINKS: S.SINKS.slice(1).map((s, i) => (i ? s : { ...s, file: 'lib/gone.js' })) }),
      'storeText.js': () => ({ forStore: (t) => ({ text: t, withheld: false, count: 0 }) }),
      'doneCheck.js': () => ({ tailOf: (t, n) => t.split('\n').slice(-n) }),
    },
    {
      'docs/queue/configuration.md': (t) => t.replace('\n### ', '\n### No such group '),
      'docs/guide.md': () => '',
      'cli/kickstart.mjs': (t) => `${t}\nguardWeakening();`,
      'lib/tidy.js': (t) => `${t}\ncfg.client?.canary;`,
      'queue-board/board/settings.js': (t) => t.replace('const OWN_SECTION = {', "const OWN_SECTION = {\n  'zz.seeded': 'Gone',"),
      // The instructions: too long, and without what they must say.
      'plugin/CLAUDE.queue.md': () => DASH.repeat(6800),
      'SKILL.md': () => `---\ndescription: ${'d'.repeat(6500)}\n---\n${`${DASH}\n`.repeat(6000)}`,
      'mission-template.md': (t) => t + 'x'.repeat(16550),
      'skill-queue-details.md': () => '',
      'skill-setup-details.md': () => '',
      'skill-add-details.md': () => '',
      'reference.md': () => '',
    },
  ),
  // What the two above hide: another rule stopped the case first.
  rest: tree(
    {
      'settingsRegistry.js': (R) => ({
        SETTINGS: [...rows(R, (r) => ({ choices: r.type === 'choice' ? ['zz'] : r.choices, category: r.requires ? 'zz' : r.category, explanation: 'x', defaultByMode: null })), { ...R.SETTINGS[0], key: 'compact.focus' }],
        PUBLIC_SETTINGS: R.PUBLIC_SETTINGS.map((r) => ({ ...r, tip: undefined })),
      }),
      'queueConfig.js': (Q) => ({ STANDARD: { ...Q.STANDARD, permissions: { ...Q.STANDARD.permissions, tests: true } } }),
    },
    { 'docs/queue/configuration.md': (t) => t.replace('| `mode`', '| `no.mode`') },
  ),
};

/** One green run of every case for the tests below: { names, said, problems }. */
let green;
const greenRun = () => (green ??= (async () => {
  const names = [];
  const said = [];
  const problems = await checkRegisterCases(undefined, undefined, { ran: (n) => names.push(n), say: (l) => said.push(l) });
  return { names, said, problems };
})());

/** They try the helpers inside the test file on texts of their own, so no broken repo can turn them red. */
const NOT_ON_THE_REPO = ['> red on a planted read or printed name', '> autonomi-RV13 L1: an excuse covers', '> red on a seeded dead row'];

describe('the register tests without vitest (checkRegisterCases)', () => {
  it('green on this repo: every case of the four files runs, and the line says how many', async () => {
    const { names, said, problems } = await greenRun();
    expect(problems).toEqual([]);
    expect(said).toEqual([`register tests: ${names.length} cases in 4 files green`]);
    // Every case the texts declare: each `it(` once, each `it.each(` at least once.
    for (const f of REGISTER_TESTS) {
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/^\s*it\((['"])(.*?)\1, /gm)) expect(names.some((n) => n.endsWith(`> ${m[2].replace(/\\(.)/g, '$1')}`)), m[2]).toBe(true);
    }
    expect(names.length).toBeGreaterThan(130);
  }, 60_000);

  it('red: a broken sample of every rule in the four files is a problem line with its file and case', async () => {
    const { names } = await greenRun();
    const out = [];
    for (const swap of Object.values(TREES)) out.push(...(await checkRegisterCases(undefined, undefined, { swap })));
    const left = names.filter((n) => !out.some((l) => l.startsWith('register tests: tests/') && l.includes(`.test.ts: ${n}: `)));
    expect(left.filter((n) => !NOT_ON_THE_REPO.some((s) => n.includes(s)))).toEqual([]);
    expect(left).toHaveLength(NOT_ON_THE_REPO.length);
    expect(out.at(-1)).toMatch(/^ {2}Fix: `npx vitest run/);
  }, 60_000);

  it('red with the file name, never skipped: a file that cannot be read, one without cases, and a call the runner does not have', async () => {
    const run = async (text) => {
      if (text !== null) put('t/a.test.ts', text);
      return (await checkRegisterCases(['t/a.test.ts'], repo))[0];
    };
    const head = "import { describe, expect, it, vi } from 'vitest';\n";
    expect(await run(null)).toMatch(/^register tests: cannot run t\/a\.test\.ts: ENOENT/);
    expect(await run('export const x = 1;\n')).toBe('register tests: cannot run t/a.test.ts: it has no cases');
    expect(await run('const x = ;\n')).toMatch(/^register tests: cannot run t\/a\.test\.ts: Transform failed/);
    expect(await run(`${head}${['it', 'skip'].join('.')}('x', () => {});\n`)).toMatch(/cannot run t\/a\.test\.ts: .*not a function/);
    expect(await run(`${head}describe('d', async () => { it('x', () => {}); });\n`)).toMatch(/cannot run t\/a\.test\.ts: describe "d" gives a value/);
    // What a case reads and cannot: red with the case and the path. An async case is waited for.
    expect(await run(`${head}it('reads', () => { require('node:fs').readFileSync(__dirname + '/gone.md'); });\n`)).toMatch(/^register tests: t\/a\.test\.ts: reads: ENOENT.*gone\.md/);
    expect(await run(`${head}it('late', async () => { await null; expect(1).toBe(2); });\n`)).toMatch(/^register tests: t\/a\.test\.ts: late: expected 1 to be 2/);
  });

  it('the QUEUE_, RAVENSEAT_ and CLAUDE_ variables of the caller are away while the cases run, and back after', async () => {
    const env = { QUEUE_PLANTED: 'x', RAVENSEAT_PLANTED: 'y', PATH: 'z' };
    put('t/env.test.ts', "import { expect, it } from 'vitest';\nit('env', () => { expect(require('node:fs').env).toEqual({ PATH: 'z' }); });\n");
    expect(await checkRegisterCases(['t/env.test.ts'], repo, { env, swap: () => ({ env }) })).toEqual([]);
    expect(env).toEqual({ QUEUE_PLANTED: 'x', RAVENSEAT_PLANTED: 'y', PATH: 'z' });
  });
});
