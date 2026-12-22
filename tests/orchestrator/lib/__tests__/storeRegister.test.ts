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
// Any name, with or without an extension, in single or double quotes.
const DATA_JOIN = /path\.join\(\s*(?:QUEUE_FOLDER|REAL\.FOLDER|FOLDER|dataDir|dataFolder|(?:[A-Za-z_]+\.)?dataFolder\(\))\s*,\s*['"]([^'"/]+)['"]/g;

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
//   - an owner-record family whose owner module does not close the file by a real guard call (no text mention counts).
// Seen writes: path.join(<data folder>, '<name>') with any name, extensionless too (DATA_JOIN); path.join(<data folder>,
// <CONST> | <alias>.<CONST>) with the constant read from its `const <CONST> = '<name>'` or family('<f>').file (DATA_JOIN_CONST);
// every quoted file name ('<name>.json', .jsonl, .key, .spent, .md, .log) in the scripts; a .mjs or .cjs name held in an
// upper-case constant (STATE_SCRIPT_CONST, GUARD-SCAN-FIX-1); and every `const <X>_DIR = '<name>'`.
// A name that lives elsewhere is in ELSEWHERE with where; a generic name is excused only in the files listed with it, so
// the same name written at the top of the data folder by another script still fails.
// Known gaps (forms the scan cannot see; a reviewer checks them by hand): a template-literal name (merge-state-${id}.json,
// covered by the RegExp matchers of public families); a name held in a lowercase variable (path.join(dataFolder, name) in
// lib/tidy.js, queue-board.mjs, queue-takeover.mjs: they walk names the register already lists); a name of another
// extension (.txt, .html) quoted outside a data folder join.

type Fam = { name: string; root: string; file?: string; dir?: string; match: (string | RegExp)[]; backup?: string; trust?: string; owner?: string | null; share?: string };
type Guard = { re: RegExp; dir?: RegExp; anywhere?: boolean };
type Seen = { name: string; isDir: boolean | null; where: string };

/** A quoted state or text file name anywhere in a script (r1: .md and .log too). */
const STATE_NAME = /['"]([A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:json|jsonl|key|spent|md|log))['"]/g;
/**
 * GUARD-SCAN-FIX-1: a code file the queue writes into the data folder (statusline-run.mjs, B7-UPGRADE-SIMPLIFY) is a
 * .mjs or .cjs name held in a constant (`const TRAMPOLINE = 'statusline-run.mjs'`). Only that form: a quoted module
 * name in a require, an import or a spawn path is the plugin's own code, not a state file, so it is not scanned.
 */
const STATE_SCRIPT_CONST = /\bconst\s+[A-Z][A-Z0-9_]*\s*=\s*['"]([A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:mjs|cjs))['"]/g;

/** The quoted state file names of one script text: STATE_NAME, and a .mjs/.cjs name held in a constant. Pure. */
function quotedStateNames(text: string): string[] {
  return [...[...text.matchAll(STATE_NAME)].map((m) => m[1]), ...[...text.matchAll(STATE_SCRIPT_CONST)].map((m) => m[1])];
}
/** A folder name constant (`const SPENT_DIR = 'owner-said-spent'`). */
const DIR_CONST = /\bconst\s+[A-Z0-9_]*(?:DIR|FOLDER)[A-Z0-9_]*\s*=\s*['"]([A-Za-z0-9_.-]+)['"]/g;
/** A data folder join whose name is a constant: path.join(FOLDER, PLAN_FILE) or path.join(FOLDER, GC.FOLDER). */
const DATA_JOIN_CONST = /path\.join\(\s*(?:QUEUE_FOLDER|REAL\.FOLDER|FOLDER|dataDir|dataFolder|(?:[A-Za-z_]+\.)?dataFolder\(\))\s*,\s*(?:([A-Za-z_$][\w$]*)\.)?([A-Z][A-Z0-9_]*)\s*[,)]/g;

/** A script's path relative to the orchestrator folder, with forward slashes. */
const relOf = (file: string) => path.relative(ORCH, file).split(path.sep).join('/');

/**
 * The value of a constant a data folder join names: a literal (`const X = '<name>'`) or a register name
 * (`const X = family('<f>').file`), read in the script itself, or in the module `alias` (or a destructured require) loads.
 * Null when it cannot be read: the join then fails the test (fail closed).
 */
function resolveConst(text: string, file: string, alias: string | undefined, name: string): string | null {
  const defIn = (src: string): string | null => {
    const lit = new RegExp(`\\bconst\\s+${name}\\s*=\\s*['"]([^'"]+)['"]`).exec(src);
    if (lit) return lit[1];
    const fam = new RegExp(`\\bconst\\s+${name}\\s*=\\s*[\\w.]*family\\(\\s*['"]([^'"]+)['"]\\s*\\)\\.(file|dir)\\b`).exec(src);
    if (fam) return (FAM.family(fam[1])[fam[2]] as string) ?? null;
    return null;
  };
  // A relative spec from the script's folder, or from the orchestrator folder (the cli's require is made there).
  const load = (spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    for (const p of [path.resolve(path.dirname(file), spec), path.resolve(ORCH, spec)]) if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
    return null;
  };
  // Every module the specs load, in order; the first that defines the constant wins (an alias may be reused per function).
  const fromSpecs = (re: RegExp): string | null => {
    for (const m of text.matchAll(re)) {
      const src = load(m[1]);
      const v = src ? defIn(src) : null;
      if (v) return v;
    }
    return null;
  };
  if (!alias) return defIn(text) ?? fromSpecs(new RegExp(`\\b(?:const|let|var)\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]\\s*\\)`, 'g'));
  const a = alias.replace(/\$/g, '\\$');
  return (
    fromSpecs(new RegExp(`\\b(?:const|let|var)\\s+${a}\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]\\s*\\)`, 'g')) ??
    fromSpecs(new RegExp(`\\bimport\\s+(?:\\*\\s+as\\s+)?${a}\\s+from\\s+['"]([^'"]+)['"]`, 'g'))
  );
}

/**
 * Quoted file names that are not in the data folder, and where they are. A new one is a decision: add it here or a family.
 * A plain text: a name that can never be a data folder state file (a project, plugin or Claude Code file). [where, files]:
 * a generic name, excused only in those scripts (relative to plugin/scripts/orchestrator), so the same name written at
 * the top of the data folder by another script still fails.
 */
const ELSEWHERE: Record<string, string | [string, string[]]> = {
  'package.json': 'project file', 'package-lock.json': 'project file', 'npm-shrinkwrap.json': 'project file', 'tsconfig.json': 'project file',
  'biome.json': 'project file (checks scan)', 'dprint.json': 'project file (checks scan)', 'knip.json': 'project file (checks scan)', 'renovate.json': 'project file (checks scan)',
  'captainhook.json': ['a project hook-tool file the merge stops on (lib/mergeGuard.js MERGE_STOP_EXTRA)', ['lib/mergeGuard.js']],
  'composer.json': 'project file (lockfiles)', 'lerna.json': 'project file (workspaces)', 'nx.json': 'project file (workspaces)', 'project.json': 'project file (workspaces)', 'turbo.json': 'project file (workspaces)',
  'queue.config.json': 'the project config in the tree', 'failure-classes.json': 'docs/queue in the tree', 'failure-rules.json': 'docs/queue in the tree',
  'plugin.json': 'the plugin', 'marketplace.json': 'the plugin', 'hooks.json': 'the plugin', 'packs.json': ['the plugin (review-packs)', ['lib/reviewPacks.js']], 'pebble.json': ['the plugin (demo-data)', ['lib/demoMode.js']],
  'settings.queue.json': 'the plugin', 'queue.config.example.json': 'the plugin', 'pin-local.json': ['the plugin install folder', ['cli/pinLocal.mjs', 'lib/pluginInstall.js']],
  'installed_plugins.json': 'the Claude Code user folder', 'known_marketplaces.json': 'the Claude Code user folder', 'keybindings.json': 'the Claude Code user folder',
  'settings.json': 'Claude Code settings', 'settings.local.json': 'Claude Code settings', 'managed-settings.json': 'Claude Code managed settings', 'mcp_config.json': ['a client config (antigravity)', ['lib/clients/antigravity/facts.js']],
  'run.json': ['inside an audit run folder (family audit)', ['cli/audit.mjs']], 'units.json': ['inside an audit run folder (family audit)', ['cli/audit.mjs']],
  'findings.json': ['inside an audit run folder (family audit)', ['cli/audit.mjs']], 'log.jsonl': ['inside an audit run folder (family audit)', ['cli/audit.mjs']],
  'report.md': ['inside an audit run folder (cli/audit.mjs) or a track scratchpad (lib/logic/resume.js)', ['cli/audit.mjs', 'lib/logic/resume.js']],
  'sealed.json': ['inside gate-evidence.d (family gate-evidence-runs)', ['lib/gateEvidence.js']], 'notes.json': ['inside gate-evidence.d (family gate-evidence-runs)', ['lib/gateEvidence.js']],
  'costs.jsonl': ['inside xreview/ (family xreview)', ['cli/xreview.mjs']], 'tasks.json': ['a folder of cli/issues.mjs', ['cli/issues.mjs']], 'poll.json': ['inside issues/ (family issues, ISSUES-POLL-1)', ['lib/githubIssues.js']],'index.json': ["the demo board's own data folder (lib/demoMode.js)", ['lib/demoMode.js']],
  'progress.json': ['a gate queue slot in the temp folder (lib/gateQueue.js)', ['lib/gateQueue.js']], 'question.json': ['a temp folder (lib/awayMode.js registerQuestion)', ['lib/awayMode.js']],
  'task.json': ['a temp folder (cli/kickstart.mjs, cli/reviewItem.mjs)', ['cli/kickstart.mjs', 'cli/reviewItem.mjs']], 'results.json': ["vitest's cache under node_modules/.vite (lib/deltaClass.js)", ['lib/deltaClass.js']],
  // r1: .md and .log names. The project's instruction and doc files can never be a data folder state file.
  'README.md': 'a project doc', 'readme.md': 'a project doc (lib/deltaClass.js docs list)', 'CHANGELOG.md': 'a project doc', 'changelog.md': 'a project doc (lib/deltaClass.js docs list)',
  'install.md': 'a project doc (lib/deltaClass.js docs list)', 'architecture.md': 'a project doc (lib/deltaClass.js docs list)', 'contributing.md': 'a project doc (lib/deltaClass.js docs list)',
  'CLAUDE.md': 'an instruction file', 'CLAUDE.local.md': 'an instruction file', 'CLAUDE.queue.md': 'an instruction file', 'claude.queue.md': 'an instruction file',
  'AGENTS.md': 'an instruction file', 'agents.md': 'an instruction file', 'GEMINI.md': 'an instruction file', 'gemini.md': 'an instruction file', 'ORCHESTRATOR.md': 'an instruction file (antigravity setup)',
  'MEMORY.md': "Claude Code's auto-memory index", 'SKILL.md': 'a skill folder of the plugin', 'mission-template.md': 'docs/queue in the tree',
  'stack.md': 'docs/queue/catalog in the tree', 'reuse.md': 'docs/queue/catalog in the tree',
  // A track's scratchpad and a review package folder: generic names, so each is excused only in the scripts that use it.
  'track-result.md': ['a track scratchpad', ['cli/ask.mjs', 'cli/draftResult.mjs', 'lib/clients/antigravity/index.js', 'lib/clients/codex/index.js', 'lib/logic/attempt.js', 'lib/logic/resume.js', 'lib/tidy.js', 'lib/trackLauncher.js']],
  'gates.log': ['a track scratchpad (cli/draftResult.mjs --log default)', ['cli/draftResult.mjs']],
  'bundle.md': ['an ask bundle in the scratchpad (cli/ask.mjs)', ['cli/ask.mjs']],
  'context-pack.md': ['a track scratchpad (lib/contextPack.js)', ['lib/contextPack.js']],
  'queue-track-fill.md': ['the scratchpad (cli/run.mjs)', ['cli/run.mjs']], 'queue-common.md': ['the scratchpad (cli/run.mjs)', ['cli/run.mjs']],
  '00-package.md': ['a review package folder', ['cli/merge/receive.mjs', 'cli/run.mjs', 'lib/deltaReview.js']], 'mission.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'diff-index.md': ['a review package folder', ['lib/deltaReview.js', 'lib/reviewIndex.js']], 'trackReply.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'trackReport.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']], 'previous-findings.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'previous-gate.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'callers.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'pulse-checklist.md': ['docs/ of the plugin (lib/rescuePulse.js CHECKLIST)', ['lib/rescuePulse.js']],
  'reviewer-web-checkpoints.md': ['docs/ of the plugin (lib/logic/results.js WEB_CHECKPOINTS)', ['lib/logic/results.js']],
  'testRuns.log': ['a retired settings key, no file (lib/queueConfig.js)', ['lib/queueConfig.js']],
  'x.md': ['a probe mission name, no file (cli/batch.mjs)', ['cli/batch.mjs']], 'x.log': ['a probe path for git check-ignore, no file (cli/gates/gateLogs.mjs)', ['cli/gates/gateLogs.mjs']],
  'a.md': ['an example in a comment (lib/taskDescription.js)', ['lib/taskDescription.js']], '2026-11.md': ['an example in a comment (lib/store/index.js)', ['lib/store/index.js']],
  'prompt-A-4.md': ['an example in a comment (lib/logic/select.js)', ['lib/logic/select.js']], 'prompt-A-4-r2.md': ['an example in a comment (lib/logic/select.js)', ['lib/logic/select.js']],
  // GUARD-SCAN-FIX-1: .mjs/.cjs names in a constant that are the plugin's own scripts, not data folder files.
  'queue.mjs': ['a plugin script the cloud setup runs (cli/cloud.mjs)', ['cli/cloud.mjs']], 'gates.mjs': ['the plugin gate script (lib/gateBudget.js OWN_SOURCE)', ['lib/gateBudget.js']],
  // AG-HOST-SETUP-1 r3: inside the antigravity/ folder (family antigravity-package, dir only, so a project install.json stays free).
  'PORT-NOTES.md': ['inside antigravity/build/ (family antigravity-package)', ['lib/clients/antigravity/packageBuild.js']],
  'install.json': ['inside antigravity/backups/<id>/ (family antigravity-package)', ['lib/clients/antigravity/packageBuild.js']],
  // CODEX-HOST-SETUP-1 r1: inside the codex/ folder (family codex-setup, dir only, so a project apply.json stays free).
  'apply.json': ['inside codex/backups/<id>/ (family codex-setup)', ['lib/clients/codex/setupApply.js']],
  // AGW-WRITE-1: the Antigravity worker's per-track settings file, inside the track worktree, never the data folder.
  'agy-settings.json': ['inside <worktree>/.ravenseat-scratch (Antigravity writing worker)', ['lib/clients/antigravity/setupPlan.js']],
};
/** Folder name constants that are not a folder at the top of the data folder, and the scripts that hold them. */
const ELSEWHERE_DIRS: Record<string, string | [string, string[]]> = {
  '.ravenseat': 'the project tree', 'changelog.d': 'the project tree', diffs: ['a review package folder (lib/reviewIndex.js)', ['lib/reviewIndex.js']],
  failed: ['inside .journal (family journal)', ['lib/store/index.js']], fast: ['the gate queue in the temp folder', ['lib/gateQueue.js']],
  receive: ['the gate queue in the temp folder', ['lib/gateQueue.js']], waiting: ['the gate queue in the temp folder', ['lib/gateQueue.js']],
  memory: ['the session transcript folder', ['lib/approval/spend.js']],
  '.ravenseat-scratch': ['a track worktree (Antigravity writing worker scratchpad, AGW-WRITE-1)', ['lib/clients/antigravity/setupPlan.js']],
};

/** Is `name`, seen in script `where`, excused by an ELSEWHERE table? */
function excused(table: Record<string, string | [string, string[]]>, name: string, where: string): boolean {
  if (!Object.hasOwn(table, name)) return false;
  const e = table[name];
  return typeof e === 'string' || e[1].includes(where);
}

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

// ---- owner-record: closed by a real guard call, never by a text mention (r1, security M1) ------------------------------
const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
const AA = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');
/** A data folder for the guard calls (no file is written). */
const DG_FOLDER = path.resolve(path.sep, 'tmp', 'ravenseat-dg', 'q');

type OwnerCheck = (name: string, isDir: boolean) => boolean;
/**
 * The only modules that close an owner record, each with the call that proves it for one name. Any other owner fails.
 *   lib/awayMode.js     guardsFile(<data folder>/<name>) names the file (hook-write-guard.mjs denies it: rule away-file)
 *   lib/approval/spend.js  the folder is its SPENT_DIR and ownerRecordWriteFinding asks for a file in it (rule
 *                          owner-record-write; the hook denies it to every agent)
 */
const OWNER_CHECKS: Record<string, OwnerCheck> = {
  'lib/awayMode.js': (n, isDir) => !isDir && Boolean(AW.guardsFile(path.join(DG_FOLDER, n), DG_FOLDER)),
  'lib/approval/spend.js': (n, isDir) =>
    isDir && n === AA.SPENT_DIR && AA.ownerRecordWriteFinding({ filePath: path.join(DG_FOLDER, n, 'k'), folderOf: () => DG_FOLDER })?.rule === 'owner-record-write',
};
/** Owner-record names the owner module does not close yet, each with its finding. A closed one must leave this list. */
const KNOWN_OWNER_GAPS: Record<string, string> = {
  'queued-asks.json.prev': 'lib/awayMode.js GUARDED_NAME misses the .prev copy (PL-FINDING-188, DATA-GUARD-2)',
};

/** What is wrong with the owner-record families; [] when nothing is. Fails closed: an owner without a check is a problem. */
function ownerProblems(list: Fam[], checks: Record<string, OwnerCheck>, gaps: Record<string, string> = KNOWN_OWNER_GAPS): string[] {
  const out: string[] = [];
  for (const f of list) {
    if (f.root !== 'data' || f.trust !== 'owner-record') continue;
    if (f.share !== 'never') out.push(`${f.name}: an owner record is never shared (share "never")`);
    const check = typeof f.owner === 'string' && Object.hasOwn(checks, f.owner) ? checks[f.owner] : null;
    if (!check) {
      out.push(`${f.name}: owner ${String(f.owner)} closes no owner record by a guard call (only ${Object.keys(checks).join(', ')})`);
      continue;
    }
    const { files, dirs } = listed(f);
    for (const n of files) if (!check(n, false) && !Object.hasOwn(gaps, n)) out.push(`${n} (${f.name}): ${f.owner} does not close it`);
    for (const d of dirs) if (!check(d, true)) out.push(`${d}/ (${f.name}): ${f.owner} does not close it`);
  }
  return out;
}

/** Every data folder name the scripts name: the joins (literal and constant), the quoted file names and the folder constants. */
function seenInCode(): { seen: Seen[]; quoted: Map<string, Set<string>>; dirConsts: Map<string, Set<string>>; joins: number; constJoins: number; unresolved: string[] } {
  const seen: Seen[] = [];
  const quoted = new Map<string, Set<string>>();
  const dirConsts = new Map<string, Set<string>>();
  const unresolved: string[] = [];
  const note = (m: Map<string, Set<string>>, k: string, where: string) => m.set(k, (m.get(k) ?? new Set<string>()).add(where));
  let joins = 0;
  let constJoins = 0;
  for (const file of scripts(ORCH)) {
    const text = fs.readFileSync(file, 'utf8');
    const where = relOf(file);
    for (const m of text.matchAll(DATA_JOIN)) {
      joins++;
      seen.push({ name: m[1], isDir: null, where });
    }
    for (const m of text.matchAll(DATA_JOIN_CONST)) {
      constJoins++;
      const name = resolveConst(text, file, m[1], m[2]);
      if (name) seen.push({ name, isDir: null, where });
      else unresolved.push(`${m[1] ? `${m[1]}.` : ''}${m[2]} (${where})`);
    }
    for (const name of quotedStateNames(text)) {
      note(quoted, name, where);
      if (!excused(ELSEWHERE, name, where)) seen.push({ name, isDir: false, where });
    }
    for (const m of text.matchAll(DIR_CONST)) {
      note(dirConsts, m[1], where);
      if (!excused(ELSEWHERE_DIRS, m[1], where)) seen.push({ name: m[1], isDir: true, where });
    }
  }
  return { seen, quoted, dirConsts, joins, constJoins, unresolved };
}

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

  it('ELSEWHERE stays honest: each name is still in the code and is no data folder family', () => {
    const { quoted, dirConsts } = seenInCode();
    const honest = (table: Record<string, string | [string, string[]]>, found: Map<string, Set<string>>, isDir: boolean, label: string) => {
      for (const [n, e] of Object.entries(table)) {
        expect(found.has(n), `${n} is no longer in the code; drop it from ${label}`).toBe(true);
        expect(FAM.classify(n, isDir), `${n} is a data folder family; drop it from ${label}`).toBeNull();
        if (typeof e !== 'string') for (const w of e[1]) expect(found.get(n)?.has(w), `${w} no longer names ${n}; drop it from ${label}`).toBe(true);
      }
    };
    honest(ELSEWHERE, quoted, false, 'ELSEWHERE');
    honest(ELSEWHERE_DIRS, dirConsts, true, 'ELSEWHERE_DIRS');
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
