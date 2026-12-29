// =============================================================
// catalogFlow.test.ts: `ravenseat catalog init|show|check|accept` through the real CLI, in a temporary project
// (lib/catalog.js, cli/catalog.mjs, bolk B3 of the scope drift plan).
//
// Locks: (1) init writes stack.md with the generated block from the manifests, reuse.md and decisions/README.md, never
// over a file that is there, and refreshes only the block; (2) show lists the parts and one choice in full, with the
// plan entries that link to it; (3) check exits 1 on an error, 0 on warnings only, and a project without a catalog is
// fine; (4) the owner lock: accept needs --by owner, is refused from a track worktree whatever --by says, records the
// owner's accept in the data folder, and a status set to accepted by hand is unconfirmed until the owner accepts it;
// the push guard lets a queue agent read the catalog and nothing else, and the write guard keeps it off the record;
// (5) the Checks tab offers the catalog card for a known stack until the folder exists; (6) doctor names a catalog
// error as WARN; (7) plan new warns about a link to a choice the catalog does not have (both always on since
// SETTINGS-CUT-B2-REST retired catalog.doctor and catalog.planLinks).
// Runs queue.mjs against a temporary repo and queue folder. Never the main repo or the real queue.
//
// TEST-CONSOL-1: the catalog's life (no catalog -> init -> check -> show -> propose -> accept -> supersede) is a chain of
// `it`s on ONE project per describe (made in beforeAll), run in the fixed order they are written: a step goes on from the
// state the one before left, so run such a describe whole, never one of its tests alone with -t. A test whose fixture
// must be there before the first init (KD-1, KD-3) or that needs a fresh numbering keeps its own project.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from './fixtures/gitTemplate';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const CAT = 'docs/queue/catalog';

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

const DECISION = [
  '---',
  'id: D-0001',
  'title: Dates through one library',
  'status: proposed',
  'paths: ["lib/**"]',
  'invariant: Code under lib/ handles dates with dayjs only.',
  'plan: PL-DATES',
  '---',
  'Why: one library for one job.',
  '',
].join('\n');

const PACKAGE = JSON.stringify({ scripts: { test: 'vitest run' }, dependencies: { dayjs: '1.11.0' } });
const LIB_A = 'function norm(p) { return p; }\nmodule.exports = { norm };\n';

function project(config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-catalog-flow-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const configFile = path.join(folder, 'queue.config.json');
  const setConfig = (c: Record<string, unknown>) =>
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', mode: 'lite', ...c }));
  setConfig(config);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: folder,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    RAVENSEAT_CLAUDE_DIR: path.join(folder, 'claude'),
    RAVENSEAT_MANAGED_CLAUDE_MD: '',
    RAVENSEAT_INSTRUCTIONS_TOP: repo,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const write = (f: string, text: string, root = repo) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  };
  const g = (args: string[], cwd = repo) => execFileSync('git', ['-C', cwd, ...ID, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  // TEST-CONSOL-1: a copy of the per-worker template (main with package.json and lib/a.js) instead of init + add + commit.
  copyRepo(repo, { branch: 'main', files: { 'package.json': PACKAGE, 'lib/a.js': LIB_A }, message: 'start' });
  g(['branch', 'queue/A']);
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ limits: {}, resolved: [], projects: { p: { title: 'P' } }, tasks: [] }),
  );
  /** `more`: extra environment for this run only (QUEUE_DOCTOR_CHECKS for a doctor run about one check). */
  const run = (args: string[], cwd = repo, more: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env: { ...env, ...more }, cwd });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const read = (f: string) => fs.readFileSync(path.join(repo, f), 'utf8');
  const ledger = path.join(folder, 'catalog-accepted.json');
  return { folder, repo, worktree, run, write, read, ledger, setConfig };
}
type Project = ReturnType<typeof project>;

describe('ravenseat catalog init', () => {
  it('init writes the three parts with the generated block, never over a file, and refreshes only the block', () => {
    const p = project();
    const r = p.run(['catalog', 'init']);
    expect(r.code, r.all).toBe(0);
    const stack = p.read(`${CAT}/stack.md`);
    expect(stack).toMatch(/ravenseat:generated begin/);
    expect(stack).toMatch(/Node/);
    expect(stack).toMatch(/dates and times: dayjs/);
    expect(stack).toMatch(/test: `npm test`/);
    expect(stack).toMatch(/## Prefer/);
    expect(p.read(`${CAT}/reuse.md`)).toMatch(/\| Purpose \| Symbol \| File \|/);
    expect(p.read(`${CAT}/decisions/README.md`)).toMatch(/D-0001-<slug>\.md/);
    expect(stack).not.toMatch(/\r/);
    // The owner's own lines stay; only the block follows the manifests.
    p.write(`${CAT}/stack.md`, `${stack}- dates: use dayjs, not moment\n`);
    p.write(`${CAT}/reuse.md`, 'my own reuse file\n');
    p.write('pyproject.toml', '[project]\nname = "x"\n');
    const again = p.run(['catalog', 'init']);
    expect(again.code, again.all).toBe(0);
    expect(p.read(`${CAT}/reuse.md`)).toBe('my own reuse file\n');
    expect(p.read(`${CAT}/stack.md`)).toMatch(/Python/);
    expect(p.read(`${CAT}/stack.md`)).toMatch(/- dates: use dayjs, not moment/);
    expect(again.out).toMatch(/kept reuse\.md/);
  });

  it('KD-6: propose --applies writes the categories, show names them in plain words, check warns on an unknown value', () => {
    const p = project();
    p.run(['catalog', 'init']);
    const r = p.run(['catalog', 'propose', '--kind', 'design', '--title', 'Visual tasks use tokens', '--invariant', 'Only tokens.', '--applies', 'class:D,label:visaul']);
    expect(r.code, r.all).toBe(0);
    const text = p.read(`${CAT}/decisions/D-0001-visual-tasks-use-tokens.md`);
    expect(text).toMatch(/\napplies: \{"class":\["D"\],"label":\["visaul"\]\}\n/);
    expect(text).toMatch(/\npaths: \[\]\n/);
    expect(p.run(['catalog', 'show']).out).toMatch(/D-0001\s+proposed\s+Visual tasks use tokens\s+\(applies to: D tasks, visaul\)/);
    expect(p.run(['catalog', 'show', 'D-0001']).out).toMatch(/applies: class D, label visaul \(D tasks, visaul\)/);
    // The queue has no task with the label visaul: a typo, a warning (exit 0); class D is a class the queue knows.
    const c = p.run(['catalog', 'check']);
    expect(c.code, c.all).toBe(0);
    expect(c.all).toMatch(/D-0001 .*applies label visaul is on no task/);
    expect(c.all).not.toMatch(/applies class D is on no task/);
    expect(p.run(['catalog', 'propose', '--title', 'X', '--invariant', 'Y.', '--applies', 'colour:red']).err).toMatch(/--applies takes <dimension>:<value>/);
  });

  it('KD-2: propose --kind stack --uses --alternatives --stack writes a stack entry; check warns when the manifest disagrees once accepted', () => {
    const p = project();
    p.run(['catalog', 'init']);
    const r = p.run(['catalog', 'propose', '--kind', 'stack', '--title', 'Dates with dayjs', '--invariant', 'Dates use dayjs.', '--paths', 'package.json', '--uses', 'dates:dayjs', '--alternatives', 'moment,luxon', '--stack', 'npm']);
    expect(r.code, r.all).toBe(0);
    const text = p.read(`${CAT}/decisions/D-0001-dates-with-dayjs.md`);
    expect(text).toMatch(/\nuses: \{"job":"dates","tool":"dayjs"\}\n/);
    expect(text).toMatch(/\nalternatives: \["moment","luxon"\]\n/);
    expect(p.run(['catalog', 'show', 'D-0001']).out).toMatch(/uses: dayjs for dates[\s\S]*alternatives: moment, luxon[\s\S]*stack: npm/);
    expect(p.run(['catalog', 'propose', '--title', 'X', '--invariant', 'Y.', '--paths', 'lib/**', '--uses', 'a:b']).err).toMatch(/need --kind stack/);
    expect(p.run(['catalog', 'propose', '--kind', 'stack', '--title', 'X', '--invariant', 'Y.', '--paths', 'lib/**', '--uses', 'nocolon']).err).toMatch(/--uses must be <job>:<tool>/);
    // The fixture's package.json has dayjs: quiet. With moment in it, the accepted entry warns.
    expect(p.run(['catalog', 'accept', 'D-0001', '--by', 'owner']).code).toBe(0);
    expect(p.run(['catalog', 'check']).all).not.toMatch(/chose dayjs/);
    p.write('package.json', JSON.stringify({ dependencies: { dayjs: '1.11.0', moment: '2.0.0' } }));
    expect(p.run(['catalog', 'check']).all).toMatch(/D-0001: moment is in package\.json, but D-0001 chose dayjs for dates/);
  });

  it('KD-3: a new stack.md gets Dependencies rows from local metadata; an existing one only gets them printed', () => {
    const p = project();
    p.write('lib/when.js', "const dayjs = require('dayjs');\nmodule.exports = { dayjs };\n");
    p.write('node_modules/dayjs/package.json', JSON.stringify({ name: 'dayjs', version: '1.11.10', homepage: 'https://day.js.org' }));
    execFileSync('git', ['-C', p.repo, 'add', '--', 'lib/when.js'], { stdio: 'ignore' });
    const r = p.run(['catalog', 'init']);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/stack\.md \(with 1 proposed Dependencies rows\)/);
    const stack = p.read(`${CAT}/stack.md`);
    expect(stack).toMatch(/## Dependencies\n/);
    expect(stack).toMatch(/\| dayjs \| dates and times \| https:\/\/day\.js\.org \| \|/);
    const check = JSON.parse(p.run(['catalog', 'check', '--json']).out);
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual([]);
    expect(p.run(['catalog', 'show']).out).toMatch(/Dependencies \(stack\.md\):\n {2}dayjs: dates and times \(https:\/\/day\.js\.org\)/);
    // The owner's file without the table: init leaves the text and prints the rows to copy.
    p.write(`${CAT}/stack.md`, stack.replace(/## Dependencies[\s\S]*$/, ''));
    const again = p.run(['catalog', 'init']);
    expect(again.out).toMatch(/Rows you could add under ## Dependencies/);
    expect(again.out).toMatch(/\| dayjs \| dates and times \| https:\/\/day\.js\.org \| \|/);
    expect(p.read(`${CAT}/stack.md`)).not.toMatch(/## Dependencies/);
  });

  it('KD-1: the first init proposes a design entry from the token file; a deleted draft is not written again', () => {
    const p = project();
    p.write('web/tokens.css', ':root {\n  --color-primary: #1a73e8;\n}\n');
    p.write('web/app.css', '.a { color: var(--color-primary); }\n');
    execFileSync('git', ['-C', p.repo, 'add', '--', 'web/tokens.css', 'web/app.css'], { stdio: 'ignore' });
    const r = p.run(['catalog', 'init']);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/D-0001-colours-only-from-the-design-tokens\.md \(a proposed design entry from web\/tokens\.css\)/);
    const text = p.read(`${CAT}/decisions/D-0001-colours-only-from-the-design-tokens.md`);
    expect(text).toMatch(/\nstatus: proposed\n/);
    expect(text).toMatch(/\nkind: design\n/);
    expect(text).toMatch(/\nexcept: \["web\/tokens\.css"\]\n/);
    const one = p.run(['catalog', 'show', 'D-0001']).out;
    expect(one).toMatch(/source: web\/tokens\.css/);
    expect(one).toMatch(/check: warn/);
    expect(p.run(['catalog', 'check']).code).toBe(0);
    fs.rmSync(path.join(p.repo, CAT, 'decisions', 'D-0001-colours-only-from-the-design-tokens.md'));
    expect(p.run(['catalog', 'init']).out).not.toMatch(/design entry/);
    expect(fs.readdirSync(path.join(p.repo, CAT, 'decisions'))).toEqual(['README.md']);
  });
});

// TEST-CONSOL-1 chain 1: one project from no catalog to a superseded choice (was 9 projects, one per test).
describe('a catalog from none to accepted and superseded: check, show, propose, accept, plan links', () => {
  let p: Project;
  beforeAll(() => {
    p = project();
  });
  const keys = () => JSON.parse(p.run(['checks', '--json']).out).suggestions.map((s: { key: string }) => s.key);

  it('check is fine without a catalog; the Checks tab offers the catalog card for a known stack until the folder exists', () => {
    const none = p.run(['catalog', 'check']);
    expect(none.code).toBe(0);
    expect(none.out).toMatch(/no catalog/i);
    expect(keys()).toContain('project-catalog');
    expect(p.run(['catalog', 'init']).code).toBe(0);
    expect(keys()).not.toContain('project-catalog');
  });

  it('a fresh init gives no warnings in check (its own template is a valid stack.md)', () => {
    const r = JSON.parse(p.run(['catalog', 'check', '--json']).out);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('an older init with the intro sentence as plain text does not warn either', () => {
    const stack = p.read(`${CAT}/stack.md`);
    // The template before this fix had the intro as a plain line under ## Prefer.
    p.write(
      `${CAT}/stack.md`,
      stack.replace(
        /## Prefer\n/,
        '## Prefer\n\nOne line per job: what to use, and what not to add. A track gets these lines before it picks a library.\n',
      ),
    );
    const r = JSON.parse(p.run(['catalog', 'check', '--json']).out);
    expect(r.warnings).toEqual([]);
    // The fresh template back for the steps below.
    p.write(`${CAT}/stack.md`, stack);
  });

  it('check exits 1 on an error and 0 on warnings only', () => {
    p.write(`${CAT}/decisions/D-0001-dates.md`, DECISION.replace('status: proposed', 'status: maybe'));
    const bad = p.run(['catalog', 'check']);
    expect(bad.code).toBe(1);
    expect(bad.all).toMatch(/status must be one of/);
    p.write(`${CAT}/decisions/D-0001-dates.md`, DECISION.replace('["lib/**"]', '["nowhere/**"]'));
    const warnOnly = p.run(['catalog', 'check']);
    expect(warnOnly.code, warnOnly.all).toBe(0);
    expect(warnOnly.all).toMatch(/match no tracked file/);
    expect(JSON.parse(p.run(['catalog', 'check', '--json']).out)).toMatchObject({ ok: true, exists: true });
  });

  it('show lists the parts and one choice in full, with the plan entries that link to it', () => {
    p.write(`${CAT}/decisions/D-0001-dates.md`, DECISION);
    fs.writeFileSync(
      path.join(p.folder, 'plans.json'),
      JSON.stringify({ entries: [{ id: 'PL-DATES', title: 'Dates', project: 'p', priority: 'later', priority_set_by: 'owner', maturity: 'idea', decisions: ['D-0001'] }] }),
    );
    const list = p.run(['catalog', 'show']);
    expect(list.code, list.all).toBe(0);
    expect(list.out).toMatch(/D-0001\s+proposed\s+Dates through one library/);
    const one = p.run(['catalog', 'show', 'D-0001']);
    expect(one.out).toMatch(/invariant: Code under lib\/ handles dates with dayjs only\./);
    expect(one.out).toMatch(/linked from plan entries: PL-DATES/);
    expect(p.run(['catalog', 'show', 'D-0099']).code).toBe(1);
  });

  it('KD-0: propose --kind and --except write the fields, and show groups the entries by kind', () => {
    const r = p.run(['catalog', 'propose', '--kind', 'design', '--title', 'Colours from tokens', '--invariant', 'Only tokens.', '--paths', 'lib/**', '--except', 'lib/a.js']);
    expect(r.code, r.all).toBe(0);
    const text = p.read(`${CAT}/decisions/D-0002-colours-from-tokens.md`);
    expect(text).toMatch(/\nkind: design\n/);
    expect(text).toMatch(/\nexcept: \["lib\/a\.js"\]\n/);
    const list = p.run(['catalog', 'show']).out;
    expect(list).toMatch(/Design language \(decisions\/\):\s*\n\s+D-0002\s+proposed\s+Colours from tokens/);
    expect(list).toMatch(/Design choices \(decisions\/\):\s*\n\s+D-0001\s+proposed/);
    expect(p.run(['catalog', 'show', 'D-0002']).out).toMatch(/kind: design[\s\S]*except: lib\/a\.js/);
    expect(JSON.parse(p.run(['catalog', 'show', '--json']).out).decisions.map((d: { kind: string }) => d.kind)).toEqual(['decision', 'design']);
    const wrong = p.run(['catalog', 'propose', '--kind', 'theme', '--title', 'X', '--invariant', 'Y.', '--paths', 'lib/**']);
    expect(wrong.code).toBe(1);
    expect(wrong.err).toMatch(/--kind must be one of decision, design, stack, dependency/);
  });

  it('accept needs --by owner, is refused from a track worktree, and records the owner accept', () => {
    for (const args of [['accept', 'D-0001'], ['accept', 'D-0001', '--by', 'agent'], ['accept', 'D-0001', '--by']]) {
      const r = p.run(['catalog', ...args]);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toMatch(/--by owner/);
    }
    // From the track's own worktree, with the same file there: refused whatever --by says.
    p.write(`${CAT}/decisions/D-0001-dates.md`, DECISION, p.worktree);
    const inTrack = p.run(['catalog', 'accept', 'D-0001', '--by', 'owner'], p.worktree);
    expect(inTrack.code).toBe(1);
    expect(inTrack.err).toMatch(/track worktree/);
    expect(fs.readFileSync(path.join(p.worktree, CAT, 'decisions', 'D-0001-dates.md'), 'utf8')).toBe(DECISION);
    expect(fs.existsSync(p.ledger)).toBe(false);
    expect(p.read(`${CAT}/decisions/D-0001-dates.md`)).toBe(DECISION);

    const ok = p.run(['catalog', 'accept', 'D-0001', '--by', 'owner']);
    expect(ok.code, ok.all).toBe(0);
    expect(p.read(`${CAT}/decisions/D-0001-dates.md`)).toMatch(/status: accepted\naccepted_by: owner\naccepted: \d{4}-\d{2}-\d{2}\n/);
    expect(JSON.parse(fs.readFileSync(p.ledger, 'utf8')).decisions['D-0001']).toMatchObject({ by: 'owner' });
    expect(p.run(['catalog', 'check']).code).toBe(0);
    expect(p.run(['catalog', 'show']).out).toMatch(/D-0001\s+accepted/);
  });

  it('Z-C: propose --supersedes takes the old paths and plan, and its accept marks the old one superseded', () => {
    const nowhere = p.run(['catalog', 'propose', '--title', 'X', '--invariant', 'Y.', '--supersedes', 'D-0042']);
    expect(nowhere.code).toBe(1);
    expect(nowhere.err).toMatch(/D-0042 is not in/);
    // D-0002 is the design entry above: the new one is D-0003.
    const r = p.run(['catalog', 'propose', '--title', 'Dates with the platform', '--invariant', 'Code under lib/ handles dates with Temporal.', '--supersedes', 'D-0001']);
    expect(r.code, r.all).toBe(0);
    const text = p.read(`${CAT}/decisions/D-0003-dates-with-the-platform.md`);
    expect(text).toMatch(/\npaths: \["lib\/\*\*"\]\n/);
    expect(text).toMatch(/\nsupersedes: D-0001\nplan: PL-DATES\n/);
    // Until the accept, the old one holds; the accept of the new one sets it to superseded in the same step.
    expect(p.run(['catalog', 'show']).out).toMatch(/D-0001\s+accepted/);
    const ok = p.run(['catalog', 'accept', 'D-0003', '--by', 'owner']);
    expect(ok.code, ok.all).toBe(0);
    expect(ok.out).toMatch(/D-0001 is now superseded/);
    expect(p.read(`${CAT}/decisions/D-0001-dates.md`)).toMatch(/\nstatus: superseded\n/);
    const check = p.run(['catalog', 'check']);
    expect(check.code, check.all).toBe(0);
    expect(check.all).not.toMatch(/is not marked status: superseded/);
    expect(p.run(['catalog', 'show']).out).toMatch(/D-0001\s+superseded/);
  });

  it('plan new warns about a link to a choice the catalog does not have (always on since SETTINGS-CUT-B2-REST)', () => {
    const entry = (id: string, decisions: string[]) => {
      const f = path.join(p.folder, `${id}.json`);
      fs.writeFileSync(f, JSON.stringify({ id, title: id, project: 'p', priority: 'later', priority_reason: 'Later: no deadline.', maturity: 'idea', decisions }));
      return p.run(['plan', 'new', '--file', f]);
    };
    const known = entry('PL-ONE', ['D-0001']);
    expect(known.code, known.all).toBe(0);
    expect(known.all).not.toMatch(/is not in docs\/queue\/catalog/);
    const unknown = entry('PL-TWO', ['D-0042']);
    expect(unknown.code, unknown.all).toBe(0);
    expect(unknown.all).toMatch(/decision D-0042 is not in docs\/queue\/catalog/);
  });
});

// TEST-CONSOL-1 chain 2: a status set to accepted by hand, what check, show and doctor say about it, the owner's accept,
// and then a proposal next to it (was 3 projects).
describe('a choice accepted by hand, doctor, and catalog propose', () => {
  let p: Project;
  beforeAll(() => {
    p = project();
    expect(p.run(['catalog', 'init']).code).toBe(0);
    p.write(`${CAT}/decisions/D-0001-dates.md`, DECISION.replace('status: proposed', 'status: accepted'));
  });

  it('a status set to accepted by hand is unconfirmed in check and show', () => {
    const forged = p.run(['catalog', 'check']);
    expect(forged.code).toBe(1);
    expect(forged.all).toMatch(/D-0001 says accepted, but the owner did not accept this version/);
    expect(p.run(['catalog', 'show']).out).toMatch(/D-0001\s+unconfirmed/);
  });

  // SETTINGS-CUT-B2-REST: catalog.doctor is retired, so the row is always there; the off case left with the setting.
  it('doctor names a catalog error as WARN', () => {
    // Only the catalog check runs (QUEUE_DOCTOR_CHECKS): the row is all this test reads.
    const rows = () =>
      JSON.parse(p.run(['doctor', '--json', '--all'], p.repo, { QUEUE_DOCTOR_CHECKS: 'catalog' }).out).checks.filter((c: { name: string }) => c.name === 'catalog');
    expect(rows()).toEqual([expect.objectContaining({ status: 'WARN', message: expect.stringMatching(/D-0001 says accepted/) })]);
  });

  it('the owner accept confirms it, and an invariant changed after the accept is unconfirmed again', () => {
    expect(p.run(['catalog', 'accept', 'D-0001', '--by', 'owner']).code).toBe(0);
    expect(p.run(['catalog', 'check']).code).toBe(0);
    const text = p.read(`${CAT}/decisions/D-0001-dates.md`);
    p.write(`${CAT}/decisions/D-0001-dates.md`, text.replace('dayjs only', 'dayjs or moment'));
    expect(p.run(['catalog', 'check']).code).toBe(1);
    // The accepted text back for the step below.
    p.write(`${CAT}/decisions/D-0001-dates.md`, text);
  });

  it('propose writes the next free id as proposed, runs check, and is refused from a track worktree', () => {
    const args = ['catalog', 'propose', '--title', 'Paths with forward slashes', '--invariant', 'Code under lib/ joins paths with path.posix.', '--paths', 'lib/**'];
    const inTrack = p.run(args, p.worktree);
    expect(inTrack.code).toBe(1);
    expect(inTrack.err).toMatch(/track worktree/);
    expect(fs.existsSync(path.join(p.worktree, CAT, 'decisions', 'D-0002-paths-with-forward-slashes.md'))).toBe(false);

    const r = p.run([...args, '--plan', 'PL-DATES', '--why', 'One join for every platform.']);
    expect(r.code, r.all).toBe(0);
    const file = `${CAT}/decisions/D-0002-paths-with-forward-slashes.md`;
    const text = p.read(file);
    expect(text).toMatch(/^---\nid: D-0002\n/);
    expect(text).toMatch(/\nstatus: proposed\n/);
    expect(text).toMatch(/\npaths: \["lib\/\*\*"\]\n/);
    expect(text).toMatch(/One join for every platform\./);
    expect(r.out).toMatch(/Proposed D-0002/);
    expect(r.out).toMatch(/catalog check: 0 error\(s\)/);
    expect(r.out).toMatch(/catalog accept D-0002 --by owner/);
    expect(p.run(['catalog', 'show']).out).toMatch(/D-0002\s+proposed\s+Paths with forward slashes/);

    // A bad proposal writes nothing; the push guard denies it to a queue agent.
    const bad = p.run(['catalog', 'propose', '--title', 'X', '--invariant', 'Y.', '--paths', '../up']);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/Nothing was written/);
    expect(fs.readdirSync(path.join(p.repo, CAT, 'decisions')).filter((n) => n.startsWith('D-0003'))).toEqual([]);
    expect(p.run(['catalog', 'propose', '--title', 'X']).code).toBe(1);
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');
    expect(PG.assess('ravenseat catalog propose --title X --invariant Y --paths a', { agentType: 'track', branch: 'queue/A', environment: null })?.decision).toBe('deny');
  });
});

// The project direction (cli/direction.mjs) has the same owner lock as `catalog accept`, so it is run here beside it.
it('direction approve and save --approve need --by owner, are refused from a track worktree, and work in the main tree', () => {
  const p = project();
  const file = 'docs/queue/direction.md';
  const text = '# Project direction\n\n## What matters most now\n\nOnboarding.\n';
  p.write(file, text);
  p.write(file, text, p.worktree);
  const record = path.join(p.folder, 'direction-approved.json');
  const shown = () => JSON.parse(p.run(['direction', 'show', '--json']).out);
  const edit = path.join(p.folder, 'edit.json');
  fs.writeFileSync(edit, JSON.stringify({ fields: { now: 'Speed.' }, expect: shown().file.version }));
  const approve = ['direction', 'approve'];
  const save = ['direction', 'save', '--file', edit, '--approve'];
  for (const args of [approve, save]) {
    for (const by of [[], ['--by', 'agent']]) {
      const r = p.run([...args, ...by]);
      expect(r.code, r.all).toBe(1);
      expect(r.err).toMatch(/owner's decision \(--by owner\)/);
    }
    const inTrack = p.run([...args, '--by', 'owner'], p.worktree);
    expect(inTrack.code, inTrack.all).toBe(1);
    expect(inTrack.err).toMatch(/track worktree/);
  }
  expect(fs.existsSync(record)).toBe(false);
  expect([p.read(file), fs.readFileSync(path.join(p.worktree, file), 'utf8')]).toEqual([text, text]);

  const ok = p.run([...approve, '--by', 'owner']);
  expect(ok.code, ok.all).toBe(0);
  expect(JSON.parse(fs.readFileSync(record, 'utf8')).approved).toMatchObject({ by: 'owner', fields: { now: 'Onboarding.' } });
  const saved = p.run([...save, '--by', 'owner']);
  expect(saved.code, saved.all).toBe(0);
  expect(p.read(file)).toContain('Speed.');
  expect(shown()).toMatchObject({ state: 'approved', changed: [], fields: { now: 'Speed.' } });
});

describe('the owner lock on accepted: the guards', () => {
  it('the push guard lets a queue agent read the catalog, never accept; the write guard keeps it off the record', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');
    const WG = require('../../../plugin/scripts/orchestrator/lib/writeGuard.js');
    const GE = require('../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const ctx = { agentType: 'track', branch: 'queue/A', environment: null };
    for (const command of ['ravenseat catalog show', 'ravenseat catalog check', 'ravenseat catalog show D-0001'])
      expect(PG.assess(command, ctx)?.decision ?? 'allow', command).not.toBe('deny');
    for (const command of ['ravenseat catalog accept D-0001 --by owner', 'ravenseat catalog init', 'ravenseat catalog accept D-0001'])
      expect(PG.assess(command, ctx)?.decision, command).toBe('deny');
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join('C:\\data', 'catalog-accepted.json'), folder: 'C:\\data', guardedTypes: [] })).not.toBeNull();
    expect(GE.tamperReason('rm .queue/catalog-accepted.json')).toBeTruthy();
  });
});

// Roadmap 0z Z-B: `catalog propose` writes the next free id as proposed and runs check, from the main tree only.
describe('ravenseat catalog propose', () => {
  const withQuestion = (p: Project) =>
    fs.writeFileSync(
      path.join(p.folder, 'queue.json'),
      JSON.stringify({
        limits: {},
        resolved: [],
        projects: { p: { title: 'P' } },
        question: { 'Q-1': { type: 'question', text: 'Which date library?' }, 'Q-2': { type: 'question', text: 'Which vendor this time?' } },
        tasks: [{ id: 'A-1', title: 'Dates', status: 'waiting', waiting_on: ['Q-1'], owned_files: ['lib/'], plan: 'PL-DATES', project: 'p' }],
      }),
    );
  const queueFile = (p: Project) => JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));

  it('Z-A: resolve --keep stores the answer and writes a proposed draft; never accepted', () => {
    const p = project();
    withQuestion(p);
    const r = p.run(['resolve', 'Q-1', '--answer', 'Always dayjs, never moment.', '--keep', '--by', 'owner']);
    expect(r.code, r.all).toBe(0);
    expect(queueFile(p).resolutions['Q-1']).toMatchObject({ answer: 'Always dayjs, never moment.' });
    expect(r.out).toMatch(/KEEP: proposed D-0001 from the answer to Q-1/);
    const text = p.read(`${CAT}/decisions/D-0001-which-date-library.md`);
    expect(text).toMatch(/\nstatus: proposed\n/);
    expect(text).toMatch(/\npaths: \["lib\/\*\*"\]\n/);
    expect(text).toMatch(/\ninvariant: Always dayjs, never moment\.\n/);
    expect(text).toMatch(/\nplan: PL-DATES\n/);
    expect(fs.existsSync(p.ledger)).toBe(false);
    expect(p.run(['catalog', 'show']).out).toMatch(/D-0001\s+proposed/);
    // Without --keep, explicit says nothing; a resolve without an answer has nothing to keep.
    const plain = p.run(['resolve', 'Q-2', '--answer', 'Vendor B', '--by', 'owner']);
    expect(plain.out).not.toMatch(/KEEP/);
  });

  it('Z-A: captureAnswers off refuses resolve --keep and propose before anything changes; suggest prints the line', () => {
    const p = project({ catalog: { captureAnswers: 'off' } });
    withQuestion(p);
    const off = p.run(['resolve', 'Q-1', '--answer', 'Always dayjs.', '--keep']);
    expect(off.code).toBe(1);
    expect(off.err).toMatch(/catalog\.captureAnswers is off/);
    expect(queueFile(p).resolutions ?? {}).toEqual({});
    expect(p.run(['catalog', 'propose', '--title', 'X', '--invariant', 'Y.', '--paths', 'lib/**']).err).toMatch(/captureAnswers is off/);
    expect(p.run(['resolve', 'Q-1', '--answer', 'Always dayjs.', '--keep'], p.worktree).code).toBe(1);

    p.setConfig({ catalog: { captureAnswers: 'suggest' } });
    const hint = p.run(['resolve', 'Q-1', '--answer', 'Always dayjs, never moment.']);
    expect(hint.code, hint.all).toBe(0);
    expect(hint.out).toMatch(/KEEP\?: the answer to Q-1 reads like a lasting rule\. .*catalog propose --from-answer Q-1/);
    expect(p.run(['resolve', 'Q-2', '--answer', 'Vendor B']).out).not.toMatch(/KEEP/);
    const kept = p.run(['catalog', 'propose', '--from-answer', 'Q-1', '--paths', 'lib/dates/**']);
    expect(kept.code, kept.all).toBe(0);
    expect(p.read(`${CAT}/decisions/D-0001-which-date-library.md`)).toMatch(/\npaths: \["lib\/dates\/\*\*"\]\n/);
    expect(p.run(['catalog', 'propose', '--from-answer', 'Q-9']).err).toMatch(/no stored answer/);
  });

  it('works before catalog init: it makes the decisions folder', () => {
    const p = project();
    const r = p.run(['catalog', 'propose', '--title', 'One', '--invariant', 'Code under lib/ stays small.', '--paths', 'lib/**', '--json']);
    expect(r.code, r.all).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, id: 'D-0001', file: `${CAT}/decisions/D-0001-one.md`, errors: [] });
    expect(fs.existsSync(path.join(p.repo, CAT, 'decisions', 'README.md'))).toBe(true);
  });
});

// Bolk B5: the generated index (lib/catalogIndex.js) and `catalog find`. TEST-CONSOL-1: one project in a fixed order
// (was 3): the index, then find over it and the catalog, then a tag on a name that is not exported.
describe('ravenseat catalog index and find', () => {
  const TAGGED = [
    '/**',
    ' * Turn text into a dayjs date.',
    ' * @shared parse a date from user input',
    ' */',
    'function parseDate(s) { return s; }',
    'function norm(p) { return p; }',
    'module.exports = { parseDate, norm };',
    '',
  ].join('\n');
  let p: Project;
  beforeAll(() => {
    p = project();
  });

  it('index builds the cache once and reads only changed files after that', () => {
    p.write('lib/dates.js', TAGGED);
    const first = p.run(['catalog', 'index']);
    expect(first.code, first.all).toBe(0);
    expect(first.out).toMatch(/2 files, 2 read, 0 from the cache; 1 tagged @shared/);
    expect(fs.existsSync(path.join(p.folder, 'catalog-index.json'))).toBe(true);
    const again = p.run(['catalog', 'index', '--json']);
    expect(JSON.parse(again.out).stats).toMatchObject({ files: 2, scanned: 0, reused: 2 });
    p.write('lib/dates.js', `${TAGGED}// changed\n`);
    expect(JSON.parse(p.run(['catalog', 'index', '--json']).out).stats).toMatchObject({ scanned: 1, reused: 1 });
  });

  it('find searches the code index and the catalog, in short lines, and says when nothing matches', () => {
    p.write('lib/dates.js', TAGGED);
    p.run(['catalog', 'init']);
    p.write(`${CAT}/decisions/D-0001-dates.md`, DECISION);
    const r = p.run(['catalog', 'find', 'date']);
    expect(r.code, r.all).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines[1]).toMatch(/^ {2}shared +parseDate +lib\/dates\.js:5 +parse a date from user input$/);
    expect(r.out).toMatch(/D-0001/);
    expect(r.out).toMatch(/prefer|dates and times|dayjs/);
    expect(lines.length).toBeLessThanOrEqual(12);
    const none = p.run(['catalog', 'find', 'zzzqqq']);
    expect(none.code).toBe(0);
    expect(none.out).toMatch(/nothing matches zzzqqq/i);
    expect(p.run(['catalog', 'find']).code).not.toBe(0);
    const j = JSON.parse(p.run(['catalog', 'find', 'parse', '--json']).out);
    expect(j.rows[0]).toMatchObject({ kind: 'shared', name: 'parseDate', file: 'lib/dates.js' });
  });

  it('a @shared tag on a name that is not exported is named by index', () => {
    p.write('lib/x.js', '/** @shared hidden helper */\nfunction hidden() {}\nmodule.exports = {};\n');
    expect(p.run(['catalog', 'index']).out).toMatch(/lib\/x\.js: @shared on hidden \(line 2\), but hidden is not exported/);
  });

  it('a queue agent may run find, never index; the cache is kept off its writes', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');
    const WG = require('../../../plugin/scripts/orchestrator/lib/writeGuard.js');
    const GE = require('../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const ctx = { agentType: 'track', branch: 'queue/A', environment: null };
    expect(PG.assess('ravenseat catalog find date', ctx)?.decision ?? 'allow').not.toBe('deny');
    expect(PG.assess('ravenseat catalog index', ctx)?.decision).toBe('deny');
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join('C:\\data', 'catalog-index.json'), folder: 'C:\\data', guardedTypes: [] })).not.toBeNull();
    expect(GE.tamperReason('rm .queue/catalog-index.json')).toBeTruthy();
  });
});
