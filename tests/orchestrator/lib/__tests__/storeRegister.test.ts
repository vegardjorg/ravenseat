// =============================================================
// storeRegister.test.ts: the family register (lib/store/families.js) is the one list of the files the queue writes,
// and the old hand lists read from it (LAGRING-1 leftovers, track rest3).
//
// Locks: (1) every file the scripts name in the data folder (path.join(FOLDER, '<name>') or
// path.join(dataFolder(), '<name>')) belongs to a family; (2) the owner log, the owner mark key, the guard registry and
// the GitHub write state take their file names from the register, never from a literal of their own; (3) the never-share
// list (lib/queueShare.js) refuses every family the register marks share "never", and a file name it refuses is
// "never" in the register too, so the two can no longer drift.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const FAM = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
const QS = require('../../../../plugin/scripts/orchestrator/lib/queueShare.js');
const WG = require('../../../../plugin/scripts/orchestrator/lib/writeGuard.js');
// The scan and the trust checks are the module the precheck runs (PRECHECK-REGISTER-1), so the two cannot disagree.
import {
  DATA_JOIN,
  DG_FOLDER,
  ELSEWHERE,
  ELSEWHERE_DIRS,
  KNOWN_OWNER_GAPS,
  ORCH,
  OWNER_CHECKS,
  elsewhereProblems,
  excused,
  listed,
  ownerProblems,
  protectedProblems,
  quotedStateNames,
  readScripts,
  resolveConst,
  seenInCode,
  shareProblems,
  storeRegisterProblems,
  trustProblems,
} from '../../../../scripts/lib/storeRegisterScan.mjs';

describe('every file the queue names in the data folder is in the register', () => {
  it('path.join(FOLDER | dataFolder(), <name>) classifies as a family', () => {
    const unknown: string[] = [];
    let seen = 0;
    for (const { file, text } of readScripts()) {
      for (const m of text.matchAll(DATA_JOIN)) {
        seen++;
        if (!FAM.classify(m[1], false) && !FAM.classify(m[1], true)) unknown.push(`${m[1]} (${path.relative(ORCH, file)})`);
      }
    }
    // The scan must find the known writes, or it would pass on nothing.
    expect(seen).toBeGreaterThan(20);
    expect(unknown, 'add a family in lib/store/families.js').toEqual([]);
  });
});

describe('the hand lists read from the register', () => {
  it('the owner log, the owner mark key and the guard registry take their names from it', () => {
    expect(require('../../../../plugin/scripts/orchestrator/lib/ownerLog.js').FILE_NAME).toBe(FAM.family('owner-log').file);
    expect(require('../../../../plugin/scripts/orchestrator/lib/ownerMark.js').KEY_FILE).toBe(FAM.family('owner-mark-key').file);
    expect(require('../../../../plugin/scripts/orchestrator/lib/guardRegistry.js').DEFAULT_FILE).toBe(FAM.family('guards').file);
    expect(require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.inspection.registryFile).toBe(FAM.family('guards').file);
  });

  it('the guard registry family names the setting that moves it, and resolves it', () => {
    const f = FAM.family('guards');
    expect(f.pathSetting).toBe('inspection.registryFile');
    expect(FAM.treeFileOf('guards', {})).toBe(f.file);
    expect(FAM.treeFileOf('guards', { inspection: { registryFile: 'docs/guards.json' } })).toBe('docs/guards.json');
  });

  it('the GitHub write log and the outbound preview are families of their own, never shared', () => {
    expect(FAM.family('gh-write-ledger')).toMatchObject({ file: 'issue-reports.json', share: 'never', kind: 'doc' });
    expect(FAM.family('gh-outbound-preview')).toMatchObject({ file: 'outbound-preview.json', share: 'never' });
    expect(require('../../../../plugin/scripts/orchestrator/lib/ghOutbound.js').PREVIEW_FILE).toBe(FAM.family('gh-outbound-preview').file);
  });

  it.each([
    ['lib/ownerLog.js', 'owner-log.json'],
    ['lib/ownerMark.js', 'owner-mark.key'],
    ['lib/guardRegistry.js', '.ravenseat/guards.json'],
    ['lib/queueConfig.js', '.ravenseat/guards.json'],
    ['cli/ghWrite.mjs', 'issue-reports.json'],
    ['lib/ghOutbound.js', 'outbound-preview.json'],
  ])('%s has no literal %s in code', (rel, name) => {
    // Comments may name the file; code must not.
    const code = fs
      .readFileSync(path.join(ORCH, rel), 'utf8')
      .split(/\r?\n/)
      .filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l))
      .join('\n');
    expect(code.includes(`'${name}'`), `${rel} hand-codes ${name}`).toBe(false);
  });
});

describe('the never-share list and the register agree', () => {
  it('every share "never" file of the register is refused by share.include, and a refused one is "never" in the register', () => {
    expect(shareProblems(FAM.all(), QS.includeProblem)).toEqual([]);
  });

  it('a drift either way is a problem (fixtures)', () => {
    const list = [{ name: 'a', root: 'data', file: 'a.json', share: 'never', match: [] }, { name: 'b', root: 'data', match: ['b.json'], share: 'optIn' }];
    const refuses = (...names: string[]) => (n: string) => (names.includes(n) ? `${n} can never be shared` : null);
    expect(shareProblems(list, refuses('a.json'))).toEqual([]);
    expect(shareProblems(list, refuses())).toEqual(['a.json (a): share "never" but lib/queueShare.js does not refuse it']);
    expect(shareProblems(list, refuses('a.json', 'b.json'))).toEqual(['b.json (b): lib/queueShare.js refuses it but the register does not say share "never"']);
  });

  it('the refusal names the family note', () => {
    expect(QS.includeProblem('approval-waits.json')).toMatch(/agents waiting on a permission prompt/);
  });

  it('the transaction journal is a family (share never, owned by the store), and its recovery has a settings row', () => {
    expect(FAM.family('journal')).toMatchObject({ dir: '.journal', share: 'never', owner: 'lib/store/index.js' });
    expect(FAM.classify('.journal', true)?.name).toBe('journal');
    const REG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
    const row = REG.SETTINGS.find((r: any) => r.key === 'store.journalRecover');
    expect(row).toMatchObject({ category: 'history', type: 'choice', choices: ['auto', 'report'] });
    expect(require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.store.journalRecover).toBe('auto');
  });
});

// ---- DATA-GUARD-1: every data folder file the queue writes carries a trust mark ----------------------------------------
// The scan and the checks, with what they see and their known gaps: scripts/lib/storeRegisterScan.mjs.

type Fam = { name: string; root: string; file?: string; dir?: string; match: (string | RegExp)[]; backup?: string; trust?: string; owner?: string | null; share?: string };
type Guard = { re: RegExp; dir?: RegExp; anywhere?: boolean };
type Seen = { name: string; isDir: boolean | null; where: string };

/** The register's classify rule over a given list, so a fixture register can be checked with the same code. */
function classifyIn(list: Fam[], name: string, isDir: boolean): Fam | null {
  for (const f of list) {
    if (f.root !== 'data') continue;
    if (isDir && f.dir === name) return f;
    if (!isDir && f.file && (f.file === name || `${f.file}.prev` === name)) return f;
    if (f.match.some((m) => (m instanceof RegExp ? m.test(name) : m === name))) return f;
  }
  return null;
}

const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
const AA = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');

describe('every data folder file the queue writes carries a trust mark (DATA-GUARD-1)', () => {
  const guards = WG.PROTECTED as Guard[];
  const register = FAM.all() as Fam[];

  it('the register and the code: every data folder name is a family with a mark, every track-denied file is in PROTECTED', () => {
    const { seen, quoted, joins, constJoins, unresolved } = seenInCode();
    // The scans must find the known names, or the check would pass on nothing.
    expect(joins).toBeGreaterThan(20);
    expect(constJoins).toBeGreaterThan(15);
    expect(quoted.size).toBeGreaterThan(120);
    for (const n of ['claim-cache.json', 'prepush-evidence.json', 'permissions-managed.json', 'permissions-deny-managed.json', 'gate-budget-runs.jsonl', 'instructions-plan.md', 'clean-gate', 'wave-active', 'statusline-run.mjs'])
      expect(seen.some((s) => s.name === n), `the scan no longer sees ${n}`).toBe(true);
    // Fail closed: a constant join the scan cannot read could hide a new state file.
    expect(unresolved, 'name the file with a literal const or family(<name>).file, so the scan can read it').toEqual([]);
    expect(trustProblems(register, guards, seen, FAM.classify), 'mark the family in lib/store/families.js (trust), and deny a track-denied one in lib/writeGuard.js PROTECTED').toEqual([]);
  });

  it('the whole check the precheck runs (storeRegisterProblems) is green, and red on a planted unregistered name', () => {
    const texts = readScripts();
    expect(storeRegisterProblems(texts)).toEqual([]);
    const planted = { file: path.join(ORCH, 'lib', 'planted.js'), text: "fs.writeFileSync(path.join(dataFolder(), 'planted-state.json'), '{}');" };
    expect(storeRegisterProblems([...texts, planted])).toEqual([
      'planted-state.json (lib/planted.js): written in the data folder but not in the register; add a family with a trust mark',
    ]);
    // Fail closed: a scan that finds nothing is a problem, never green.
    expect(storeRegisterProblems([]).join('\n')).toMatch(/the scan finds too few names \(0 joins/);
  });

  it('ELSEWHERE stays honest: each name is still in the code and is no data folder family', () => {
    const scan = seenInCode();
    expect(elsewhereProblems(scan)).toEqual([]);
    // Fixtures: a name gone from the code, and a listed script that no longer names it.
    const quoted = new Map(scan.quoted);
    quoted.delete('package.json');
    quoted.set('tasks.json', new Set(['lib/other.js']));
    expect(elsewhereProblems({ ...scan, quoted })).toEqual([
      'package.json is no longer in the code; drop it from ELSEWHERE',
      'cli/issues.mjs no longer names tasks.json; drop it from ELSEWHERE',
    ]);
  });

  it('every PROTECTED entry denies a family the register marks track-denied (the lists cannot drift apart)', () => {
    expect(protectedProblems(register, guards)).toEqual([]);
    expect(protectedProblems(register, [...guards, { re: /^stray\.json$/ }])).toEqual(['PROTECTED /^stray\\.json$/ denies no track-denied family']);
  });

  it('a track never writes a track-denied file or folder of the data folder with the file tools; the orchestrator may', () => {
    const F = path.resolve(path.sep, 'tmp', 'ravenseat-dg', 'q');
    const targets: string[] = [];
    for (const f of register.filter((x) => x.root === 'data' && x.trust === 'track-denied')) {
      const { files, dirs } = listed(f);
      targets.push(...files.map((n) => path.join(F, n)), ...dirs.map((d) => path.join(F, d, 'x.json')));
    }
    expect(targets.length).toBeGreaterThan(15);
    for (const filePath of targets) {
      expect(WG.assessWrite({ agentType: 'track', filePath, folder: F }), filePath).not.toBeNull();
      expect(WG.assessWrite({ agentType: null, filePath, folder: F }), filePath).toBeNull();
    }
  });

  // cicd-RV55 (DATA-GUARD-1 review gap L1, tests L3): the shell side (lib/gateEvidence.js tamperReason) too, so a shell
  // write is no way around the file tools' deny. Reading a name stays allowed.
  // SHELL-DENY-FAMILIES-1 (ISSUES-POLL-GUARD-1 review L1): the folders of the track-denied families too, not only files.
  it('a track-denied file or folder of the data folder is refused for a shell write too, and reading it is not refused', () => {
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    const denied = register.filter((f) => f.root === 'data' && f.trust === 'track-denied').map(listed);
    const files = denied.flatMap((x) => x.files);
    const dirs = denied.flatMap((x) => x.dirs);
    expect(files.length).toBeGreaterThan(10);
    expect(dirs).toEqual(expect.arrayContaining(['gate-evidence.d', 'issues']));
    for (const n of files) {
      expect(GE.tamperReason(`echo {} > .queue/${n}`), `echo > ${n}`).toBeTruthy();
      expect(GE.tamperReason(`rm .queue/${n}`), `rm ${n}`).toBeTruthy();
    }
    for (const d of dirs)
      for (const c of [
        `echo {} > .queue/${d}/x.json`,
        `rm .queue/${d}/x.json`,
        `rm -r scripts/.queue/${d}`,
        `cp a.json scripts/.queue/${d}/sub/x.json`,
        `Set-Content C:\\p\\scripts\\.queue\\${d}\\12.md x`,
      ])
        expect(GE.tamperReason(c), c).toBeTruthy();
    for (const n of ['owner-mark.key', 'gate-budget-runs.jsonl', 'quarantine.json', 'secret-scan-ignore.json', 'push-chat-word.json']) {
      expect(GE.tamperReason(`echo x >> .queue/${n}`), n).toContain(n);
      expect(GE.tamperReason(`cat .queue/${n}`), `cat ${n}`).toBeNull();
    }
    expect(GE.tamperReason('cat .queue/issues/poll.json')).toBeNull();
  });

  it('the shell side reads its denied set from the register: a new track-denied file or folder is refused with no second list', () => {
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    const families = [
      ...register,
      { name: 'new-rec', root: 'data', trust: 'track-denied', file: 'new-rec.json', backup: 'prev', match: ['new-rec-x.json'] },
      { name: 'new-dir', root: 'data', trust: 'track-denied', dir: 'new-store', match: [] },
      { name: 'new-pub', root: 'data', trust: 'public', file: 'new-pub.json', dir: 'new-pub-dir', match: [] },
    ];
    for (const n of ['new-rec.json', 'new-rec.json.prev', 'new-rec-x.json'])
      expect(GE.tamperReason(`echo {} > .queue/${n}`, { families }), n).toContain(n);
    expect(GE.tamperReason('echo {} > .queue/new-store/a.json', { families })).toContain('new-store/');
    // Without the fixture the names are no state, and a public family stays free.
    expect(GE.tamperReason('echo {} > .queue/new-rec.json')).toBeNull();
    expect(GE.tamperReason('echo {} > .queue/new-store/a.json')).toBeNull();
    expect(GE.tamperReason('echo {} > .queue/new-pub.json', { families })).toBeNull();
    expect(GE.tamperReason('echo {} > .queue/new-pub-dir/a.json', { families })).toBeNull();
  });

  it('every owner-record family is never shared and is closed by its owner module, checked by a real guard call', () => {
    const owners = register.filter((f) => f.root === 'data' && f.trust === 'owner-record');
    expect(owners.length).toBeGreaterThan(4);
    expect(ownerProblems(register, OWNER_CHECKS), 'mark the family public or track-denied, or close it in its owner module').toEqual([]);
  });

  it('the known owner-record gaps are still open (drop the entry from KNOWN_OWNER_GAPS once its guard closes it)', () => {
    for (const n of Object.keys(KNOWN_OWNER_GAPS)) {
      expect(FAM.classify(n, false)?.trust, n).toBe('owner-record');
      expect(AW.guardsFile(path.join(DG_FOLDER, n), DG_FOLDER), `${n} is closed now`).toBeNull();
    }
  });

  it('a track write under owner-said-spent/ is an owner-record write the hook denies to every agent; a look-alike is not', () => {
    // hook-write-guard.mjs turns this finding into a deny for any agent (input.agent.id set) and an ask for the main session.
    const at = (...p: string[]) => path.join(DG_FOLDER, ...p);
    for (const p of [at(AA.SPENT_DIR, 'k'), at(AA.SPENT_DIR, 'sub', 'k.json')])
      expect(AA.ownerRecordWriteFinding({ filePath: p, folderOf: () => DG_FOLDER }), p).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
    expect(AA.ownerRecordWriteFinding({ filePath: at(`${AA.SPENT_DIR}-x`, 'k'), folderOf: () => DG_FOLDER })).toBeNull();
    expect(AA.ownerRecordWriteFinding({ filePath: at('away-loop.json'), folderOf: () => DG_FOLDER })).toBeNull();
  });
});

describe('the trust check fails closed (fixtures, red first)', () => {
  const guard = (name: string): Guard => ({ re: new RegExp(`^${name.replace(/\./g, '\\.')}$`) });
  const fam = (x: Partial<Fam> & { name: string }): Fam => ({ root: 'data', match: [], ...x });
  const check = (list: Fam[], guards: Guard[], seen: Seen[]) => trustProblems(list, guards, seen, (n, d) => classifyIn(list, n, d));

  it('a new state file in a family with no mark fails', () => {
    const list = [fam({ name: 'new-state', file: 'new-state.json' })];
    expect(check(list, [], [{ name: 'new-state.json', isDir: false, where: 'lib/newState.js' }]).join('\n')).toMatch(/new-state: no trust mark/);
  });

  it('a written name the register does not know fails, and so does an unknown mark', () => {
    expect(check([], [], [{ name: 'push-word.json', isDir: false, where: 'lib/push.js' }]).join('\n')).toMatch(/push-word\.json \(lib\/push\.js\): written in the data folder but not in the register/);
    expect(check([fam({ name: 'x', file: 'x.json', trust: 'trusted' })], [], []).join('\n')).toMatch(/x: no trust mark/);
  });

  it('a track-denied file or folder the guard does not deny fails; a pattern in a track-denied family fails', () => {
    expect(check([fam({ name: 'rec', file: 'rec.json', trust: 'track-denied' })], [], []).join('\n')).toMatch(/rec\.json \(rec\): track-denied but lib\/writeGuard\.js PROTECTED does not deny it/);
    expect(check([fam({ name: 'rec', file: 'rec.json', backup: 'prev', trust: 'track-denied' })], [guard('rec.json')], []).join('\n')).toMatch(/rec\.json\.prev/);
    expect(check([fam({ name: 'runs', dir: 'runs.d', trust: 'track-denied' })], [], []).join('\n')).toMatch(/runs\.d\/ \(runs\)/);
    expect(check([fam({ name: 'p', match: [/^p-.+\.json$/], trust: 'track-denied' })], [], []).join('\n')).toMatch(/p: track-denied with a pattern/);
  });

  it('an owner-record family whose owner module only names the file fails: the check calls the guard, it reads no text', () => {
    const own = (x: Partial<Fam> & { name: string }) => fam({ trust: 'owner-record', share: 'never', ...x });
    // lib/pushBatch.js closes no owner record, whatever its text says.
    expect(ownerProblems([own({ name: 'pb', file: 'push-batch.json', owner: 'lib/pushBatch.js' })], OWNER_CHECKS).join('\n')).toMatch(/pb: owner lib\/pushBatch\.js closes no owner record/);
    expect(ownerProblems([own({ name: 'none', file: 'none.json', owner: null })], OWNER_CHECKS).join('\n')).toMatch(/none: owner null closes no owner record/);
    // A real owner module, but a file its guard does not close (lib/awayMode.js names away-loop.json nowhere in GUARDED_NAME).
    expect(ownerProblems([own({ name: 'loop', file: 'away-loop.json', owner: 'lib/awayMode.js' })], OWNER_CHECKS).join('\n')).toMatch(/away-loop\.json \(loop\): lib\/awayMode\.js does not close it/);
    expect(ownerProblems([own({ name: 'mem', dir: 'memory', owner: 'lib/approval/spend.js' })], OWNER_CHECKS).join('\n')).toMatch(/memory\/ \(mem\): lib\/approval\/spend\.js does not close it/);
    expect(ownerProblems([own({ name: 'spent', file: 'owner-said-spent', owner: 'lib/approval/spend.js' })], OWNER_CHECKS).join('\n')).toMatch(/owner-said-spent \(spent\)/);
    // The old facade is no owner any more (SPLIT-APPROVAL-1 moved the guard to lib/approval/spend.js).
    expect(ownerProblems([own({ name: 'spent', dir: AA.SPENT_DIR, owner: 'lib/approvalAsk.js' })], OWNER_CHECKS).join('\n')).toMatch(/spent: owner lib\/approvalAsk\.js closes no owner record/);
    expect(ownerProblems([own({ name: 'away', file: 'away.json', owner: 'lib/awayMode.js', share: 'optIn' })], OWNER_CHECKS).join('\n')).toMatch(/away: an owner record is never shared/);
    // A gap is excused only by name: another .prev copy is not.
    expect(ownerProblems([own({ name: 'a', file: 'away.json', backup: 'prev', owner: 'lib/awayMode.js' })], OWNER_CHECKS).join('\n')).toMatch(/away\.json\.prev \(a\)/);
    // The real owners pass.
    expect(ownerProblems([own({ name: 'away', file: 'away.json', owner: 'lib/awayMode.js' }), own({ name: 'spent', dir: AA.SPENT_DIR, owner: 'lib/approval/spend.js' })], OWNER_CHECKS)).toEqual([]);
  });

  it('a generic ELSEWHERE name is excused only in its own scripts, so a root data folder write elsewhere still fails', () => {
    expect(excused(ELSEWHERE, 'tasks.json', 'cli/issues.mjs')).toBe(true);
    expect(excused(ELSEWHERE, 'tasks.json', 'lib/newThing.js')).toBe(false);
    expect(excused(ELSEWHERE, 'package.json', 'lib/newThing.js')).toBe(true);
    expect(excused(ELSEWHERE_DIRS, 'fast', 'lib/newThing.js')).toBe(false);
    expect(check([], [], [{ name: 'tasks.json', isDir: false, where: 'lib/newThing.js' }]).join('\n')).toMatch(/tasks\.json \(lib\/newThing\.js\): written in the data folder but not in the register/);
  });

  // GUARD-SCAN-FIX-1: a code file the queue writes into the data folder, named in a constant, was never seen.
  it('a .mjs or .cjs state file name in a constant is seen and fails when the register does not know it; a module path is no state name', () => {
    const planted = "const RUNNER = 'hook-runner.cjs';\nconst TRAMP = \"session-run.mjs\";";
    expect(quotedStateNames(planted)).toEqual(['hook-runner.cjs', 'session-run.mjs']);
    const seen = quotedStateNames(planted).map((name) => ({ name, isDir: false, where: 'lib/planted.js' }));
    const problems = trustProblems(FAM.all() as Fam[], WG.PROTECTED as Guard[], seen, FAM.classify).join('\n');
    expect(problems).toMatch(/hook-runner\.cjs \(lib\/planted\.js\): written in the data folder but not in the register/);
    expect(problems).toMatch(/session-run\.mjs \(lib\/planted\.js\): written in the data folder but not in the register/);
    // The plugin's own code: a require, an import, a spawn path and a lower-case local are not state names.
    const code = "require('./x.mjs'); import Y from './y.mjs'; start(path.join(SCRIPTS, 'queue-board.mjs')); const entry = 'run.mjs';";
    expect(quotedStateNames(code)).toEqual([]);
  });

  it('a constant join is read from its const or its register name; one the scan cannot read is unresolved', () => {
    const file = path.join(ORCH, 'cli', 'probe.mjs');
    expect(resolveConst("const PLAN_FILE = 'instructions-plan.md';", file, undefined, 'PLAN_FILE')).toBe('instructions-plan.md');
    expect(resolveConst("const FILE = FAM.family('catalog-index').file;", file, undefined, 'FILE')).toBe('catalog-index.json');
    expect(resolveConst("const GC = require('../lib/gateClean.js');", file, 'GC', 'FOLDER')).toBe('clean-gate');
    expect(resolveConst("import * as GC from '../lib/gateClean.js';", file, 'GC', 'FOLDER')).toBe('clean-gate');
    expect(resolveConst('const PLAN_FILE = pick();', file, undefined, 'PLAN_FILE')).toBeNull();
    expect(resolveConst("const X = require('../lib/nope.js');", file, 'X', 'FILE')).toBeNull();
  });

  it('a marked family, a guarded track-denied file and a known write pass', () => {
    const list = [fam({ name: 'pub', file: 'pub.json', trust: 'public' }), fam({ name: 'rec', file: 'rec.json', trust: 'track-denied' }), fam({ name: 'tree', root: 'tree', file: 'x.json' })];
    expect(check(list, [guard('rec.json')], [{ name: 'pub.json', isDir: false, where: 'a' }, { name: 'rec.json', isDir: null, where: 'b' }])).toEqual([]);
  });
});
