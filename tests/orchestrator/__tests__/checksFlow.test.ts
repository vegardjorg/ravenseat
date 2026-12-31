// =============================================================
// checksFlow.test.ts: `ravenseat checks` through the real CLI, in a temporary project.
//
// Three CLI smoke tests (TEST-TRIM-1), each one project chain instead of a project per case:
// (1) read-only: before ravenseat init it reads and writes nothing; after, the overview, the saved report, show, the
//     plan refusals, a project's own files in docs/queue/checks (a file with a mistake is named), the stack packs and the
//     client format canary;
// (2) the card lifecycle: set aside and bring back, plan an investigation once (and --approved in full mode), the opt-in
//     cards and their tips, and a card set aside that no longer applies;
// (3) the switches: a project pack, the red marker, packs --apply, instructionSize and client.canary off, a no to the
//     backup (card, doctor and show), quiet guidance and checks off and on.
// The rules behind the cards are unit tested in lib/__tests__/checksCatalog.test.ts, optInChecks.test.ts and
// clientCanary.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const OI = require('../../../plugin/scripts/orchestrator/lib/optInChecks.js');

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

type Card = { key: string; state: string; applies: boolean; priority: string; title: string; detail: string; action?: string; taskId?: string };

function project({ queue = true, config: own0 = {} as object, files = {} as Record<string, string> } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-checks-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const write = (f: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
  };
  for (const [f, text] of Object.entries(files)) write(f, text);
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', mode: 'lite', ...own0 }));
  const env = {
    ...process.env,
    CI: '', // the user's own terminal: show offers nothing in CI (lib/queueUpdate.js quietReason)
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: folder,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    // The instruction size reads the user's Claude folder and the folders above the project: keep both inside the test.
    RAVENSEAT_CLAUDE_DIR: path.join(folder, 'claude'),
    RAVENSEAT_MANAGED_CLAUDE_MD: '',
    RAVENSEAT_INSTRUCTIONS_TOP: repo,
  } as NodeJS.ProcessEnv;
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { env, stdio: 'ignore' });
  // SPD-4: a copy of a per-worker template (main with one empty commit) instead of init + commit.
  copyRepo(repo, { branch: 'main', files: {}, message: 'start' });
  g(['remote', 'add', 'origin', 'https://github.com/x/y.git']);
  if (queue) seedQueue(folder, { projects: {} });
  const run = (...words: (string | NodeJS.ProcessEnv)[]) => {
    const args = words.filter((w): w is string => typeof w === 'string');
    const more = words.find((w) => typeof w !== 'string') as NodeJS.ProcessEnv | undefined;
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env: { ...env, ...more }, cwd: repo });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}`, out: r.stdout ?? '' };
  };
  const json = () => JSON.parse(run('checks', '--json').out);
  const task = (id: string) => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks.find((o: { id: string }) => o.id === id);
  const keys = () => json().suggestions.map((s: { key: string }) => s.key);
  const card = (key: string): Card | undefined => json().suggestions.find((s: Card) => s.key === key);
  const config = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
  /** Changes top-level settings in the config file, keeping what the CLI wrote there. */
  const setConfig = (own: object) => fs.writeFileSync(configFile, JSON.stringify({ ...config(), ...own }));
  /** A main session transcript in the test's transcripts folder (QUEUE_TRANSCRIPTS). */
  const transcript = (rows: object[]) => {
    const dir = path.join(folder, 'transcripts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 's1.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  };
  return { repo, folder, run, json, task, keys, card, config, setConfig, transcript, write };
}

const OWN = 'docs/queue/checks';
const TEMPLATE = (head: string) => `---\n${head}\n---\n\n## Investigate\n\nFind out.\n\n## Plan and build\n\nDo it.\n`;
const NODE = { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }) };
const LONG = Array.from({ length: 201 }, (_, i) => `- rule ${i}`).join('\n') + '\n';
const OPT_IN = ['allowlist-scan', 'gitignore-own-rules', 'secret-scan-receive'];
const SECRET = 'PRIVATE-CONTENT-do-not-leak';
const TURN = { type: 'assistant', version: '2.1.400', message: { id: 'm1', model: 'x', content: [], usage: { input_tokens: 1 } } };
/** A chain test runs many CLI processes in one project: room for a loaded machine (277 s measured; the default is 60 s). */
const CHAIN_MS = 400_000;
const BUSY = { type: 'system', subtype: 'api_error', version: '2.1.400', error: { status: 500, message: SECRET } };

describe('ravenseat checks: read-only views', () => {
  it('before init it reads and writes nothing; after, the overview, the saved report, show, plan refusals, own catalog files, stack packs and the client canary', () => {
    // Before ravenseat init: the overview works and writes nothing; off has nothing to save the choice in.
    const before = project({ queue: false, files: NODE });
    const listed = fs.readdirSync(before.folder).sort();
    const r0 = before.run('checks');
    expect(r0.code).toBe(0);
    expect(r0.all).toContain('Tests: script');
    expect(r0.all).toContain('did not run any of it');
    expect(fs.readdirSync(before.folder).sort()).toEqual(listed);
    const off = before.run('checks', 'off');
    expect(off.code).toBe(1);
    expect(off.all).toContain('ravenseat init');

    // One project for every read-only view after init.
    // A leftover client.shapeLog (retired, SETTINGS-CUT-B) changes nothing: no shape log is written.
    const p = project({
      config: { client: { shapeLog: true } },
      files: {
        'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, dependencies: { next: '16', fastify: '5' } }),
        '.github/workflows/ci.yml': 'on: push\njobs:\n  test:\n    steps:\n      - run: npm test\n',
        'CLAUDE.md': LONG,
        [`${OWN}/suggestions/backups.md`]: TEMPLATE('title: Check the backups\ncategory: ops\npriority: high\nwhy: W'),
        [`${OWN}/suggestions/first-test.md`]: TEMPLATE('title: My own first test\ncategory: tests\npriority: low\nwhy: W'),
        [`${OWN}/suggestions/ci-on-push.md`]: '---\noff: true\n---\n',
        [`${OWN}/suggestions/broken.md`]: 'no header',
        [`${OWN}/categories.json`]: '{not json',
      },
    });
    p.transcript([TURN, { type: 'brand-new-row', version: '2.1.400', text: SECRET }, BUSY]);
    const r = p.run('checks', '--json');
    expect(r.code).toBe(0);
    expect(r.out).not.toContain(SECRET);
    const seen = JSON.parse(r.out);
    // The CI file and its jobs, and the saved report is the same picture.
    expect(seen.found.ci[0]).toMatchObject({ host: 'GitHub Actions', jobs: ['test'], triggers: ['push'] });
    const saved = JSON.parse(fs.readFileSync(path.join(p.folder, 'checks-report.json'), 'utf8'));
    expect(saved.suggestions).toEqual(seen.suggestions);
    expect(saved.version).toBe(1);
    const card = (key: string): Card | undefined => seen.suggestions.find((s: Card) => s.key === key);
    const keys = seen.suggestions.map((s: Card) => s.key);
    // The project's own files: added, replaced and removed suggestions; the file with a mistake is named.
    expect(keys).toContain('backups');
    expect(keys).not.toContain('ci-on-push');
    expect(card('first-test')?.title).toBe('My own first test');
    const text = p.run('checks');
    expect(text.code).toBe(0);
    expect(text.all).toContain('Catalog problem: broken: no header');
    expect(text.all).toContain('categories.json');
    expect(text.all).toContain('first-test');
    // The opt-in cards and the backup's are there while off.
    expect(keys).toEqual(expect.arrayContaining([...OPT_IN, 'queue-backup']));
    // The instruction size: a CLAUDE.md over the limit.
    expect(keys).toContain('slim-instructions');
    // The stack packs, found from the manifests.
    expect(card('stack-review-signals')).toMatchObject({ action: 'packs', priority: 'high', state: 'open' });
    expect(card('stack-review-signals')?.detail).toMatch(/Next\.js/);
    expect(seen.packs).toMatchObject({ detected: ['nextjs'], missing: ['core', 'nextjs'], unpacked: ['fastify'] });
    expect(card('stack-pack-research')?.detail).toMatch(/fastify/);
    // The client format canary: one medium card naming the version and the type, never content; no shape log file,
    // even with the leftover client.shapeLog true.
    expect(card('client-format')).toMatchObject({ priority: 'medium' });
    expect(card('client-format')?.detail).toContain('Claude Code 2.1.400');
    expect(card('client-format')?.detail).toContain('brand-new-row (1)');
    expect(card('client-format')?.detail).not.toContain(SECRET);
    expect(fs.existsSync(path.join(p.folder, 'client-shapes.jsonl'))).toBe(false);

    // show and the plan refusals change nothing.
    expect(p.run('checks', 'show', 'first-test').all).toContain('Plan and build');
    const bad = p.run('checks', 'show', 'nope');
    expect(bad.code).toBe(1);
    expect(bad.all).toContain('ravenseat checks lists');
    expect(p.run('checks', 'show', 'slim-instructions').all).toContain('Ask Claude in your session');
    const slim = p.run('checks', 'plan', 'slim-instructions');
    expect(slim.code).toBe(1);
    expect(slim.all).toContain('a queue agent cannot do it');
    const gates = p.run('checks', 'plan', 'use-gates');
    expect(gates.code).toBe(1);
    expect(gates.all).toContain('kickstart gates --apply');
    const packs = p.run('checks', 'plan', 'stack-review-signals');
    expect(packs.code).toBe(1);
    expect(packs.all).toContain('checks packs --apply');
    const show = p.run('checks', 'packs');
    expect(show.code).toBe(0);
    expect(show.all).toContain('nextjs');
    expect(show.all).toContain('Nothing written');
    expect(p.config().review).toBeUndefined();
    expect(p.task('KS-PLAN-SLIM-INSTRUCTIONS')).toBeUndefined();
  }, CHAIN_MS);
});

describe('ravenseat checks: the card lifecycle', () => {
  it('set aside and back, plan once, opt-in cards and their tips, a card that no longer applies, and --approved in full mode', () => {
    const p = project({
      files: {
        [`${OWN}/suggestions/backups.md`]: TEMPLATE('title: Check the backups\ncategory: ops\npriority: high\nwhy: W'),
        [`${OWN}/suggestions/audit.md`]: TEMPLATE('title: Audit the logs\ncategory: ops\npriority: low\nwhy: W'),
      },
    });
    /** One `checks --json` read serves several expects (each read is a CLI process). */
    const of = (report: { suggestions: Card[] }, key: string) => report.suggestions.find((s) => s.key === key);
    // Set aside, stays aside after a new scan, comes back.
    p.run('checks', 'dismiss', 'first-test');
    expect(p.card('first-test')?.state).toBe('dismissed');
    expect(p.run('checks').all).toContain('1 set aside');
    p.run('checks', 'restore', 'first-test');

    // Plan: a proposed investigation from the project's own template, and not twice.
    expect(p.run('checks', 'plan', 'backups').code).toBe(0);
    expect(p.task('KS-PLAN-BACKUPS')).toMatchObject({ class: 'U', status: 'proposed' });
    expect(p.task('KS-PLAN-BACKUPS').mission).toContain('Do not build it');
    expect(p.task('KS-PLAN-BACKUPS').mission).toContain('Find out.');
    expect(p.run('checks', 'plan', 'backups').all).toContain('already there');
    const planned = p.json();
    expect(of(planned, 'first-test')?.state).toBe('open');
    expect(of(planned, 'backups')).toMatchObject({ state: 'queued', taskId: 'KS-PLAN-BACKUPS' });
    // The opt-in cards (lib/optInChecks.js): plan points at turn-on; only a card with action setting turns anything on.
    expect(planned.suggestions.map((s: Card) => s.key)).toEqual(expect.arrayContaining(OPT_IN));
    expect(p.run('checks', 'plan', 'secret-scan-receive').all).toContain('checks turn-on secret-scan-receive');
    expect(p.run('checks', 'turn-on', 'first-test').code).toBe(1);
    const on = p.run('checks', 'turn-on', 'secret-scan-receive');
    expect(on.code, on.all).toBe(0);
    expect(p.config().secretScan).toEqual({ atReceive: true });
    expect(p.config().baseBranch).toBe('main');
    // A no to a setup tip runs the tip's own "No:" command, which sets the card aside for good.
    for (const key of OPT_IN) {
      const tip = OI.tipLine(OI.OPT_IN.find((c: { suggestion?: string }) => c.suggestion === key));
      const no = /No: ravenseat (.+)$/.exec(tip)?.[1].split(' ') ?? [];
      expect(no, tip).toEqual(['checks', 'dismiss', key]);
      if (key !== 'secret-scan-receive') expect(p.run(...no).code).toBe(0);
    }
    // A card set aside that no longer applies is still listed and can be brought back, but not planned.
    p.run('checks', 'dismiss', 'first-test');
    p.write('package.json', NODE['package.json']);
    const report = p.json();
    expect(of(report, 'secret-scan-receive')).toBeUndefined();
    expect(['allowlist-scan', 'gitignore-own-rules'].map((k) => of(report, k)?.state)).toEqual(['dismissed', 'dismissed']);
    expect(of(report, 'first-test')).toMatchObject({ state: 'dismissed', applies: false });
    expect(report.important).toBe(report.suggestions.filter((s: Card) => s.applies && s.state === 'open' && s.priority === 'high').length);
    const plan = p.run('checks', 'plan', 'first-test');
    expect(plan.code).not.toBe(0);
    expect(plan.all).toMatch(/does not apply to this project now/);
    const back = p.run('checks', 'restore', 'first-test');
    expect(back.code).toBe(0);
    expect(back.all).toMatch(/no longer set aside/);
    expect(p.card('first-test')).toBeUndefined();

    // --approved is ready to run, also in full mode with its project.
    p.setConfig({ mode: 'full' });
    expect(p.run('checks', 'plan', 'audit', '--approved').code).toBe(0);
    expect(p.task('KS-PLAN-AUDIT')).toMatchObject({ status: 'waiting', project: 'cicd' });
  }, CHAIN_MS);
});

describe('ravenseat checks: the switches', () => {
  // e2e-ok: no new test, the backup part takes share-backup's place in this chain; it checks that one no reaches the card, doctor and show, three commands that each read the data folder at start (the rules are in optInChecks.test.ts)
  it('a project pack, the red marker, packs --apply, instructionSize and client.canary off, a no to the backup, quiet guidance and checks off and on', () => {
    const WORD = String.raw`\breply\.setCookie\s*\(`;
    const own = {
      id: 'fastify',
      title: 'Fastify',
      detect: { npm: ['fastify'] },
      signals: { auth: { words: [WORD] } },
      examples: {
        hit: [
          { file: 'src/a.ts', line: "reply.setCookie('sid', v)", signal: 'auth' },
          { file: 'src/b.ts', line: 'reply.setCookie (name, v)', signal: 'auth' },
        ],
        miss: [
          { file: 'src/a.ts', line: 'reply.send(x)' },
          { file: 'src/b.ts', line: 'const setCookieName = 1' },
        ],
      },
    };
    const p = project({
      files: {
        'package.json': JSON.stringify({ dependencies: { next: '16', fastify: '5' } }),
        'docs/queue/review-packs/fastify.json': JSON.stringify(own),
        'CLAUDE.md': LONG,
      },
    });
    // A project pack in docs/queue/review-packs is offered, so no research card for fastify.
    const first = p.json();
    expect(first.catalogErrors).toEqual([]);
    expect(first.packs.missing).toContain('fastify');
    expect(first.suggestions.find((s: Card) => s.key === 'stack-pack-research')).toBeUndefined();
    expect(first.suggestions.map((s: Card) => s.key)).toContain('slim-instructions');
    // The red marker: on, off and on again, and the count of important open cards.
    expect(first.important).toBeGreaterThan(0);
    expect(first.marker).toBe(true);
    expect(p.run('checks', 'marker', 'off').all).toContain('marker: off');
    expect(p.json().marker).toBe(false);
    expect(p.run('checks', 'marker', 'on').code).toBe(0);
    // packs --apply writes review.packs and the project pack's signals, keeps the rest, and the card goes.
    const apply = p.run('checks', 'packs', '--apply');
    expect(apply.code, apply.all).toBe(0);
    expect(p.config().review.packs).toEqual(expect.arrayContaining(['core', 'nextjs', 'fastify']));
    expect(p.config().review.signals.auth.words).toContain(WORD);
    expect(p.config().baseBranch).toBe('main');
    const after = p.json();
    expect(after.marker).toBe(true);
    expect(after.suggestions.find((s: Card) => s.key === 'stack-review-signals')).toBeUndefined();
    expect(p.run('checks', 'packs', '--apply').all).toContain('already on');
    // instructionSize.mode off hides slim-instructions; the canary is always on (client.canary retired), so a new
    // row type still gives its card with a leftover canary false.
    p.setConfig({ instructionSize: { mode: 'off' }, client: { canary: false } });
    p.transcript([TURN, { type: 'brand-new-row', version: '2.1.400' }]);
    const keys = p.keys();
    expect(keys).not.toContain('slim-instructions');
    expect(keys).toContain('client-format');
    // The backup: a card that asks and cannot be turned on as a setting; doctor and show name it. The No from the setup tip
    // silences all three, and the card is only listed as set aside.
    expect(p.card('queue-backup')).toMatchObject({ priority: 'low', action: 'ask', state: 'open' });
    expect(p.run('checks', 'show', 'queue-backup').all).toMatch(/Settings, Backup/);
    const on = p.run('checks', 'turn-on', 'queue-backup');
    expect(on.code).toBe(1);
    expect(p.config().backup).toBeUndefined();
    const doctor = () => {
      const r = p.run('doctor', '--json'); // plain doctor: the row needs no --all
      return (JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1)).checks as { name: string; status: string }[]).filter((c) => c.name === 'backup').map((c) => c.status);
    };
    expect(doctor()).toEqual(['INFO']);
    fs.writeFileSync(path.join(p.folder, 'plans.json'), JSON.stringify({ version: 1, entries: [{ id: 'PL-1', title: 'A plan' }] }));
    expect(p.run('show', { QUEUE_AGENT_ROLE: 'track' }).all).not.toMatch(/^BACKUP:/m);
    expect(p.run('show').all).toMatch(/^BACKUP: .*ravenseat backup on/m);
    expect(p.run('show', '--full').all).not.toMatch(/^BACKUP:/m); // once in 30 days, whichever view
    fs.rmSync(path.join(p.folder, 'setup-tips.json')); // as on a fresh data folder: nothing shown yet
    expect(p.run('show', '--full').all).toMatch(/^BACKUP: .*ravenseat backup on/m);
    const no = /No: ravenseat (.+)$/.exec(OI.tipLine(OI.byKey('backup')))?.[1].split(' ') ?? [];
    expect(p.run(...no).code).toBe(0);
    fs.rmSync(path.join(p.folder, 'setup-tips.json'));
    expect(p.run('show').all).not.toMatch(/^BACKUP:/m);
    expect(p.run('show', '--full').all).not.toMatch(/^BACKUP:/m);
    expect(doctor()).toEqual([]);
    expect(p.card('queue-backup')?.state).toBe('dismissed');
    // On but failing is a problem, not an offer, so the no does not hide it.
    fs.writeFileSync(path.join(p.folder, 'backup.json'), '{"on": ');
    expect(doctor()).toEqual(['WARN']);
    fs.rmSync(path.join(p.folder, 'backup.json'));
    // Quiet guidance stops the overview; checks off stops it too and on brings it back, and its own "on" wins over quiet.
    p.run('guidance', 'quiet');
    expect(p.json()).toEqual({ off: true });
    expect(p.run('checks', 'off').all).toContain('Checks: off');
    expect(p.run('checks').all).toContain('is off');
    expect(p.json()).toEqual({ off: true });
    expect(p.run('checks', 'on').code).toBe(0);
    expect(p.json().suggestions.length).toBeGreaterThan(0);
  }, CHAIN_MS);
});
