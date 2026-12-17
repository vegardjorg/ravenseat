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
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

/** The script files under the orchestrator folder (tests and node_modules left out). */
function scripts(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__tests__' || e.name === 'node_modules' || e.name === 'demo-data') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) scripts(p, out);
    else if (/\.(?:m?js)$/.test(e.name)) out.push(p);
  }
  return out;
}

// A data folder path with a literal name: the cli's FOLDER (also QUEUE_FOLDER and the board's REAL.FOLDER), a dataDir or
// dataFolder variable, or a dataFolder() call of any module.
const DATA_JOIN = /path\.join\(\s*(?:QUEUE_FOLDER|REAL\.FOLDER|FOLDER|dataDir|dataFolder|(?:[A-Za-z_]+\.)?dataFolder\(\))\s*,\s*'([^'/]+)'/g;

describe('every file the queue names in the data folder is in the register', () => {
  it('path.join(FOLDER | dataFolder(), <name>) classifies as a family', () => {
    const unknown: string[] = [];
    let seen = 0;
    for (const file of scripts(ORCH)) {
      const text = fs.readFileSync(file, 'utf8');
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
  /** The single file names of the data folder families. */
  const dataFiles = () =>
    FAM.all()
      .filter((f: any) => f.root === 'data')
      .flatMap((f: any) => [f.file, ...f.match.filter((m: unknown) => typeof m === 'string')].filter(Boolean).map((n: string) => [n, f]));

  it('every share "never" file of the register is refused by share.include', () => {
    for (const [n, f] of dataFiles()) if (f.share === 'never') expect(QS.includeProblem(n), `${n} (${f.name})`).toMatch(/can never be shared/);
  });

  it('a register file share.include refuses is share "never" in the register', () => {
    for (const [n, f] of dataFiles()) if (QS.includeProblem(n)) expect(f.share, `${n} (${f.name}) is refused but not "never"`).toBe('never');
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
// Four times a task added a trusted state file to the data folder without the write guard (claim-cache.json,
// prepush-evidence.json, permissions-deny-managed.json, push-chat-word.json), and a reviewer found it. Now the register says
// for each family who may write it with the file tools (lib/store/families.js `trust`), and this test fails closed:
//   - a file the code names in the data folder that the register does not know, or whose family has no mark;
//   - a family marked track-denied whose files (or folder) lib/writeGuard.js PROTECTED does not deny;
//   - a PROTECTED entry that denies no track-denied family (the two lists drift).
// Seen writes: path.join(<data folder>, '<name>') (DATA_JOIN), every quoted state file name ('<name>.json', .jsonl, .key,
// .spent) in the scripts, and every `const <X>_DIR = '<name>'`. A name that lives elsewhere is in ELSEWHERE with where.

type Fam = { name: string; root: string; file?: string; dir?: string; match: (string | RegExp)[]; backup?: string; trust?: string; owner?: string | null; share?: string };
type Guard = { re: RegExp; dir?: RegExp; anywhere?: boolean };
type Seen = { name: string; isDir: boolean | null; where: string };

/** A quoted state file name anywhere in a script. */
const STATE_NAME = /['"]([A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:json|jsonl|key|spent))['"]/g;
/** A folder name constant (`const SPENT_DIR = 'owner-said-spent'`). */
const DIR_CONST = /\bconst\s+[A-Z0-9_]*(?:DIR|FOLDER)[A-Z0-9_]*\s*=\s*['"]([A-Za-z0-9_.-]+)['"]/g;

/** Quoted state file names that are not in the data folder, and where they are. A new one is a decision: add it here or a family. */
const ELSEWHERE: Record<string, string> = {
  'package.json': 'project file', 'package-lock.json': 'project file', 'npm-shrinkwrap.json': 'project file', 'tsconfig.json': 'project file',
  'biome.json': 'project file (checks scan)', 'dprint.json': 'project file (checks scan)', 'knip.json': 'project file (checks scan)', 'renovate.json': 'project file (checks scan)',
  'composer.json': 'project file (lockfiles)', 'lerna.json': 'project file (workspaces)', 'nx.json': 'project file (workspaces)', 'project.json': 'project file (workspaces)', 'turbo.json': 'project file (workspaces)',
  'queue.config.json': 'the project config in the tree', 'failure-classes.json': 'docs/queue in the tree', 'failure-rules.json': 'docs/queue in the tree',
  'plugin.json': 'the plugin', 'marketplace.json': 'the plugin', 'hooks.json': 'the plugin', 'packs.json': 'the plugin (review-packs)', 'pebble.json': 'the plugin (demo-data)',
  'settings.queue.json': 'the plugin', 'queue.config.example.json': 'the plugin', 'pin-local.json': 'the plugin install folder',
  'installed_plugins.json': 'the Claude Code user folder', 'known_marketplaces.json': 'the Claude Code user folder', 'keybindings.json': 'the Claude Code user folder',
  'settings.json': 'Claude Code settings', 'settings.local.json': 'Claude Code settings', 'managed-settings.json': 'Claude Code managed settings', 'mcp_config.json': 'a client config (antigravity)',
  'run.json': 'inside an audit run folder (family audit)', 'units.json': 'inside an audit run folder (family audit)', 'findings.json': 'inside an audit run folder (family audit)', 'log.jsonl': 'inside an audit run folder (family audit)',
  'sealed.json': 'inside gate-evidence.d (family gate-evidence-runs)', 'notes.json': 'inside gate-evidence.d (family gate-evidence-runs)',
  'costs.jsonl': 'inside xreview/ (family xreview)', 'tasks.json': 'a folder of cli/issues.mjs', 'index.json': "the demo board's own data folder (lib/demoMode.js)",
  'progress.json': 'a gate queue slot in the temp folder (lib/gateQueue.js)', 'question.json': 'a temp folder (lib/awayMode.js registerQuestion)',
  'task.json': 'a temp folder (cli/kickstart.mjs, cli/reviewItem.mjs)', 'results.json': "vitest's cache under node_modules/.vite (lib/deltaClass.js)",
};
/** Folder name constants that are not a folder at the top of the data folder. */
const ELSEWHERE_DIRS: Record<string, string> = {
  '.ravenseat': 'the project tree', 'changelog.d': 'the project tree', diffs: 'a review package folder (lib/reviewIndex.js)', failed: 'inside .journal (family journal)',
  fast: 'the gate queue in the temp folder', receive: 'the gate queue in the temp folder', waiting: 'the gate queue in the temp folder', memory: 'the session transcript folder',
};

/** The names of a data folder family that can be listed: its file (and .prev when it keeps one), its exact names, its folder. */
function listed(f: Fam): { files: string[]; dirs: string[] } {
  const files = [f.file, f.file && f.backup === 'prev' ? `${f.file}.prev` : null, ...f.match.filter((m) => typeof m === 'string')].filter(Boolean) as string[];
  return { files, dirs: f.dir ? [f.dir] : [] };
}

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

/** What is wrong with the trust marks; [] when nothing is. Fails closed: a name it cannot classify is a problem. */
function trustProblems(list: Fam[], guards: Guard[], seen: Seen[], classify: (n: string, isDir: boolean) => Fam | null): string[] {
  const out: string[] = [];
  const marks = new Set<string>(FAM.TRUST);
  for (const f of list) {
    if (f.root !== 'data') continue;
    if (!marks.has(String(f.trust))) {
      out.push(`${f.name}: no trust mark (${FAM.TRUST.join(' | ')})`);
      continue;
    }
    if (f.trust !== 'track-denied') continue;
    if (f.match.some((m) => m instanceof RegExp)) out.push(`${f.name}: track-denied with a pattern; name its files exactly so the guard can be checked`);
    const { files, dirs } = listed(f);
    for (const n of files) if (!guards.some((g) => g.re.test(n))) out.push(`${n} (${f.name}): track-denied but lib/writeGuard.js PROTECTED does not deny it`);
    for (const d of dirs) if (!guards.some((g) => g.dir?.test(d))) out.push(`${d}/ (${f.name}): track-denied but lib/writeGuard.js PROTECTED does not deny it`);
  }
  for (const s of seen) {
    const f = s.isDir == null ? (classify(s.name, false) ?? classify(s.name, true)) : classify(s.name, s.isDir);
    if (!f) out.push(`${s.name} (${s.where}): written in the data folder but not in the register; add a family with a trust mark`);
    else if (!marks.has(String(f.trust))) out.push(`${s.name} (${s.where}): its family ${f.name} has no trust mark`);
  }
  return [...new Set(out)];
}

/** Every data folder name the scripts name: the joins, the quoted state file names and the folder constants. */
function seenInCode(): { seen: Seen[]; quoted: Set<string>; dirConsts: Set<string>; joins: number } {
  const seen: Seen[] = [];
  const quoted = new Set<string>();
  const dirConsts = new Set<string>();
  let joins = 0;
  for (const file of scripts(ORCH)) {
    const text = fs.readFileSync(file, 'utf8');
    const where = path.relative(ORCH, file);
    for (const m of text.matchAll(DATA_JOIN)) {
      joins++;
      seen.push({ name: m[1], isDir: null, where });
    }
    for (const m of text.matchAll(STATE_NAME)) {
      quoted.add(m[1]);
      if (!Object.hasOwn(ELSEWHERE, m[1])) seen.push({ name: m[1], isDir: false, where });
    }
    for (const m of text.matchAll(DIR_CONST)) {
      dirConsts.add(m[1]);
      if (!Object.hasOwn(ELSEWHERE_DIRS, m[1])) seen.push({ name: m[1], isDir: true, where });
    }
  }
  return { seen, quoted, dirConsts, joins };
}

describe('every data folder file the queue writes carries a trust mark (DATA-GUARD-1)', () => {
  const guards = WG.PROTECTED as Guard[];
  const register = FAM.all() as Fam[];

  it('the register and the code: every data folder name is a family with a mark, every track-denied file is in PROTECTED', () => {
    const { seen, quoted, joins } = seenInCode();
    // The scans must find the known names, or the check would pass on nothing.
    expect(joins).toBeGreaterThan(20);
    expect(quoted.size).toBeGreaterThan(80);
    for (const n of ['claim-cache.json', 'prepush-evidence.json', 'permissions-managed.json', 'permissions-deny-managed.json', 'gate-budget-runs.jsonl'])
      expect(seen.some((s) => s.name === n), `the scan no longer sees ${n}`).toBe(true);
    expect(trustProblems(register, guards, seen, FAM.classify), 'mark the family in lib/store/families.js (trust), and deny a track-denied one in lib/writeGuard.js PROTECTED').toEqual([]);
  });

  it('ELSEWHERE stays honest: each name is still in the code and is no data folder family', () => {
    const { quoted, dirConsts } = seenInCode();
    for (const n of Object.keys(ELSEWHERE)) {
      expect(quoted.has(n), `${n} is no longer in the code; drop it from ELSEWHERE`).toBe(true);
      expect(FAM.classify(n, false), `${n} is a data folder family; drop it from ELSEWHERE`).toBeNull();
    }
    for (const n of Object.keys(ELSEWHERE_DIRS)) {
      expect(dirConsts.has(n), `${n} is no longer a folder constant; drop it from ELSEWHERE_DIRS`).toBe(true);
      expect(FAM.classify(n, true), `${n} is a data folder family; drop it from ELSEWHERE_DIRS`).toBeNull();
    }
  });

  it('every PROTECTED entry denies a family the register marks track-denied (the lists cannot drift apart)', () => {
    const denied = register.filter((f) => f.root === 'data' && f.trust === 'track-denied').map(listed);
    for (const g of guards) {
      const hit = denied.some(({ files, dirs }) => files.some((n) => g.re.test(n)) || (g.dir != null && dirs.some((d) => g.dir!.test(d))));
      expect(hit, `PROTECTED ${g.re} denies no track-denied family`).toBe(true);
    }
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

  it('owner-record families are never shared, name their owner module, and the owner module names the file', () => {
    const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
    const F = path.resolve(path.sep, 'tmp', 'ravenseat-dg', 'q');
    const owners = register.filter((f) => f.root === 'data' && f.trust === 'owner-record');
    expect(owners.length).toBeGreaterThan(0);
    for (const f of owners) {
      expect(f.share, f.name).toBe('never');
      expect(typeof f.owner === 'string' && f.owner, `${f.name} names no owner module`).toBeTruthy();
      const { files, dirs } = listed(f);
      // Read as text, never required: the mark does not depend on the guard module loading (plan review).
      const code = fs.readFileSync(path.join(ORCH, String(f.owner)), 'utf8');
      for (const n of [...files.filter((x) => !x.endsWith('.prev')), ...dirs]) expect(code.includes(`'${n}'`), `${f.owner} does not name ${n}`).toBe(true);
      // The .prev copy of queued-asks.json is not in guardsFile (a finding for lib/awayMode.js, outside this task).
      if (f.owner === 'lib/awayMode.js') for (const n of files.filter((x) => !x.endsWith('.prev'))) expect(AW.guardsFile(path.join(F, n), F), n).toBeTruthy();
    }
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

  it('a marked family, a guarded track-denied file and a known write pass', () => {
    const list = [fam({ name: 'pub', file: 'pub.json', trust: 'public' }), fam({ name: 'rec', file: 'rec.json', trust: 'track-denied' }), fam({ name: 'tree', root: 'tree', file: 'x.json' })];
    expect(check(list, [guard('rec.json')], [{ name: 'pub.json', isDir: false, where: 'a' }, { name: 'rec.json', isDir: null, where: 'b' }])).toEqual([]);
  });
});
