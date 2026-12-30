// =============================================================
// startChecksFlow.test.ts: the checks before a task starts (PS-1..3, lib/startChecks.js) through `ravenseat add` and
// `ravenseat start`.
//
// Locks: (1) add warns about a path the mission names outside the task's files, about a D task with no owned_files and
// about a D task without content_min, and the task is added anyway; (2) such a D task is stored with content_min null
// (the estimate still counts 30) and start says the size is a guess, and repeats the warnings; (3) with the
// the retired planChecks switches (SETTINGS-CUT-B2) left in a config change nothing.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT). Never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { seedQueue } from './helpers/seedQueue';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

function setup(config: Record<string, unknown> = {}, { dataInRepo = false } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-start-checks-')));
  temporary.push(base);
  const repo = path.join(base, 'repo');
  const tmp = path.join(base, 'tmp');
  fs.mkdirSync(tmp);
  // dataInRepo: the data folder where setup puts it, scripts/.queue in the repo, with setup's own .gitignore line.
  const folder = dataInRepo ? path.join(repo, 'scripts', '.queue') : base;
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(repo, 'src', 'widgets'), { recursive: true });
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  fs.writeFileSync(path.join(repo, 'src', 'widgets', 'a.ts'), 'export {};\n');
  if (dataInRepo) fs.writeFileSync(path.join(repo, '.gitignore'), 'scripts/.queue/\n');
  g(['add', '--', 'README.md', 'src/widgets/a.ts', ...(dataInRepo ? ['.gitignore'] : [])]);
  g(['commit', '-q', '-m', 'start']);
  const queueFile = path.join(folder, 'queue.json');
  seedQueue(path.dirname(queueFile), { projects: {}, extra: { next_migr: 3600 }, now: '2026-01-01T00:00:00.000Z' });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...config }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5', // a free machine, so a start without --force is not stopped by the load guard
    TEMP: tmp, // the tracks' work folders are made there, not in the shared temp folder
    TMP: tmp,
    TMPDIR: tmp,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: repo,
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const tasks = () => (JSON.parse(fs.readFileSync(queueFile, 'utf8')) as { tasks: Record<string, unknown>[] }).tasks;
  const prepare = (cwd: string, ...args: string[]) =>
    spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'prepare-track.mjs'), ...args], { encoding: 'utf8', env, cwd }).stdout ?? '';
  const takeover = () =>
    JSON.parse(spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue-takeover.mjs'), '--json'], { encoding: 'utf8', env, cwd: repo }).stdout) as { activeOnes: { id: string; assessment: string }[] };
  return { run, tasks, repo, tmp, env, g, prepare, takeover };
}

const dTask = (extra: Record<string, unknown> = {}) => ({
  id: 'D1',
  title: 'A database task',
  domain: 'db',
  class: 'D',
  value: 6,
  mission: 'Change lib/store.js, see https://example.com/x.js, and look in src/widgets/ and README.md.',
  ...extra,
});
/** TASKQ-MISSION-1: a "Failure paths" section, so add's FP1 line stays out of a test about another warning. */
const FP_NONE = '\nFailure paths: none (a test fixture).';

describe('the checks before a task starts, at add and start', () => {
  it('add warns about named paths, empty ownership and the missing size, and adds the task', () => {
    const p = setup();
    const r = p.run('add', '--json', JSON.stringify(dTask()));
    expect(r.code, r.error).toBe(0);
    // ADD-ONE-LINE-1: one line for the task, and each warning in full with add --warnings.
    expect(r.out.split('\n').filter((l) => /^(WARNING|NOTE)/.test(l)), r.out).toEqual([expect.stringMatching(/^WARNING: D1: \d+ warnings: .*class D with no owned_files.*In full: .*add --warnings D1$/)]);
    const w = p.run('add', '--warnings', 'D1');
    expect(w.code, w.error).toBe(0);
    expect(w.out).toContain('WARNING: D1: the mission names paths the task does not own, share or read: lib/store.js, src/widgets/, README.md.');
    expect(w.out).not.toContain('example.com');
    expect(w.out).toContain('WARNING: D1: class D with no owned_files');
    expect(w.out).toContain('WARNING: D1: class D without content_min (size not set)');
    // TASKQ-MISSION-1: no "Failure paths" section is its own warning (the tests below set one, so it stays out of theirs).
    expect(w.out).toContain('WARNING: D1: FP1 class D mission has no "Failure paths" section');
    expect(w.out).toContain('without feature: D1');
    const t = p.tasks().find((x) => x.id === 'D1')!;
    expect(t.content_min).toBeNull();
  });

  it('a K task of 40 minutes with value 8 is refused, and a D+ task of 60 minutes is added and named as too large', () => {
    const p = setup();
    const small = { id: 'K9', title: 'A small task', domain: 'docs', class: 'K', value: 8, content_min: 40, mission: 'Edit README.md.', owned_files: ['README.md'] };
    const no = p.run('add', '--json', JSON.stringify(small));
    expect(no.code).not.toBe(0);
    expect(no.error + no.out).toMatch(/K9: small task \(40 min, below 90 for K\): .*"batched": true/);
    const yes = p.run('add', '--json', JSON.stringify([{ ...small, own_track: 'the release waits for it' }, dTask({ class: 'D+', value: 8, content_min: 60 })]));
    expect(yes.code, yes.error).toBe(0);
    expect(p.tasks().map((x) => x.id)).toEqual(['K9', 'D1']);
    expect(yes.out).toMatch(/^WARNING: D1: \d+ warnings: .*too large for D\+ \(content_min 60, the class takes up to 30\)/m);
  });

  it('fill right after add prints none of its warnings again, and prints them when the task has changed since', () => {
    const p = setup();
    const missionFile = path.join(p.repo, 'docs', 'D3.md');
    fs.mkdirSync(path.dirname(missionFile));
    fs.writeFileSync(missionFile, 'Change lib/store.js.\n');
    const add = p.run('add', '--json', JSON.stringify([1, 2, 3, 4, 5, 6].map((n) => dTask({ id: `D${n}`, ...(n === 3 ? { mission: 'docs/D3.md' } : {}) }))));
    expect(add.code, add.error).toBe(0);
    expect(add.out.split('\n').filter((l) => /warning|^NOTE|HINT/i.test(l)), add.out).toHaveLength(6);
    expect(p.run('edit', 'D2', '--json', '{"title":"Another title"}').code).toBe(0);
    fs.writeFileSync(missionFile, 'Change lib/other.js.\n'); // the file only: no edit command sees it
    const r = p.run('fill', '--ids', 'D1,D2,D3', '--force', '--scratchpad', p.tmp);
    expect(r.code, r.error).toBe(0);
    expect(p.tasks().slice(0, 3).map((x) => x.status), r.out).toEqual(['running', 'running', 'running']);
    expect(r.out).not.toContain('WARNING: D1:');
    expect(r.out).toContain('WARNING: D2: class D with no owned_files');
    expect(r.out).toMatch(/WARNING: D3: the mission names a path the task does not own, share or read: lib\/other\.js/);
  });

  it('fill says the start warnings of a task whose add the orchestrator did not read: a proposal, and one the queue writes itself', () => {
    const p = setup({ helpers: { triage: { enabled: false } } }); // an agent's proposal is triaged before it starts otherwise
    expect(p.run('add', '--proposed', '--json', JSON.stringify(dTask())).code).toBe(0);
    expect(p.run('add', '--approved', '--json', JSON.stringify(dTask({ id: 'D2', added_by: 'ravenseat review-item' }))).code).toBe(0);
    const yes = p.run('approve', 'D1');
    expect(yes.code, yes.error).toBe(0);
    const r = p.run('fill', '--ids', 'D1,D2', '--force', '--scratchpad', p.tmp);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('WARNING: D1: class D with no owned_files');
    expect(r.out).toContain('WARNING: D2: class D with no owned_files');
  });

  // e2e-ok: the record is written by add and read by fill, two real commands with a change on disk between them
  it('fill says only what is new when a folder the mission names came after the add', () => {
    const p = setup();
    expect(p.run('add', '--json', JSON.stringify(dTask({ mission: `Change lib/store.js and src/gadgets/.${FP_NONE}` }))).code).toBe(0);
    fs.mkdirSync(path.join(p.repo, 'src', 'gadgets'));
    const r = p.run('fill', '--ids', 'D1', '--force', '--scratchpad', p.tmp);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('WARNING: D1: the mission names paths the task does not own, share or read: lib/store.js, src/gadgets/.');
    expect(r.out).not.toContain('WARNING: D1: class D');
  });

  it("fill says the start warnings of a proposal the owner's rules accepted at the add", () => {
    const p = setup({ helpers: { triage: { enabled: false } }, proposals: { autoAccept: { enabled: true, classes: ['K'], maxEstimateMin: 1000 } } });
    const k = { id: 'K1', title: 'A task', domain: 'docs', class: 'K', value: 5, content_min: 90, feature: 'f', mission: `Change lib/store.js.${FP_NONE}`, owned_files: ['src/widgets/a.ts'] };
    const add = p.run('add', '--proposed', '--json', JSON.stringify(k));
    expect(add.out, add.error).toContain('Auto-accepted K1');
    const r = p.run('fill', '--ids', 'K1', '--force', '--scratchpad', p.tmp);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('WARNING: K1: the mission names a path');
  });

  it('add --warnings: an unknown id says none are kept, no id is refused, and only the newest 200 tasks are kept', () => {
    const p = setup();
    const record = path.join(path.dirname(p.repo), 'edit-warned.json');
    fs.writeFileSync(record, JSON.stringify(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`X${i}`, { add: [`WARNING: X${i}: old`] }]))));
    expect(p.run('add', '--json', JSON.stringify(dTask())).code).toBe(0);
    for (const id of ['X0', 'NOPE']) {
      const none = p.run('add', '--warnings', id);
      expect(none.code, none.error).toBe(0);
      expect(none.out).toContain(`${id}: no warnings kept from an add`);
    }
    expect(p.run('add', '--warnings', 'X1').out).toContain('WARNING: X1: old');
    for (const args of [['--warnings'], ['--warnings', '--json']]) {
      const bad = p.run('add', ...args);
      expect(bad.code).not.toBe(0);
      expect(bad.error + bad.out).toContain('add --warnings requires a task id');
    }
  });

  it('an unreadable record of the warnings makes fill say them all, and add --warnings say none are kept', () => {
    const p = setup();
    expect(p.run('add', '--json', JSON.stringify(dTask())).code).toBe(0);
    fs.writeFileSync(path.join(path.dirname(p.repo), 'edit-warned.json'), '{ broken');
    expect(p.run('add', '--warnings', 'D1').out).toContain('D1: no warnings kept from an add');
    const r = p.run('fill', '--ids', 'D1', '--force', '--scratchpad', p.tmp);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('WARNING: D1: class D with no owned_files');
  });

  it('planChecks.addChecks false turns the numbered points off at the add too', () => {
    const mission = `${Array.from({ length: 6 }, (_, i) => `${i + 1}. Point ${i + 1} in README.md`).join('\n')}${FP_NONE}`;
    const k = { id: 'K1', title: 'A task', domain: 'docs', class: 'K', value: 5, content_min: 100, feature: 'f', mission, owned_files: ['README.md'] };
    for (const [config, said] of [[{}, true], [{ planChecks: { addChecks: false } }, false]] as const) {
      const r = setup(config).run('add', '--json', JSON.stringify(k));
      expect(r.code, r.error).toBe(0);
      expect(r.out.includes('6 numbered content points'), r.out).toBe(said);
    }
  });

  it('a protected file the mission names is said as protected on the line, never in its edit command', () => {
    const p = setup();
    const r = p.run('add', '--json', JSON.stringify(dTask({ mission: 'Change .claude/settings.json and src/widgets/a.ts.' })));
    expect(r.code, r.error).toBe(0);
    const line = r.out.split('\n').find((l) => l.startsWith('WARNING: D1: ')) ?? '';
    expect(line, r.out).toMatch(/protected, in no ready command: \.claude\/settings\.json[,;]/);
    expect(line).not.toMatch(/edit D1 --(add-)?files \S*\.claude/);
  });

  it('add --dry says each of its warnings in full, as text and in the JSON answer, and adds nothing', () => {
    const p = setup();
    const json = JSON.stringify(dTask({ content_min: 60, branch: 'queue/D1' }));
    const [large, dropped] = [/^WARNING: D1: too large for D \(content_min 60, .*A hint, not a refusal\.$/, /^WARNING: D1: added without branch: only the queue sets this field\.$/];
    const text = p.run('add', '--dry', '--json', json);
    expect(text.code, text.error).toBe(0);
    for (const w of [large, dropped]) expect(text.out.split('\n').filter((l) => w.test(l)), text.out).toHaveLength(1);
    expect(text.out).not.toContain('In full:');
    const answer = JSON.parse(p.run('add', '--dry', '--answer-json', '--json', json).out) as { dry: boolean; warnings: string[] };
    expect(answer.dry).toBe(true);
    for (const w of [large, dropped]) expect(answer.warnings.filter((l) => w.test(l)), answer.warnings.join('\n')).toHaveLength(1);
    expect(p.tasks()).toEqual([]);
  });

  it('a mission with the word Docs gives no path hint; a path in it still does', () => {
    const p = setup();
    fs.mkdirSync(path.join(p.repo, 'Docs'));
    const k = (id: string, mission: string) => ({ id, title: 'Write', domain: 'docs', class: 'K', value: 5, content_min: 90, feature: 'f', mission: mission + FP_NONE, owned_files: ['src/widgets/a.ts'] });
    const r = p.run('add', '--json', JSON.stringify(k('K1', 'Docs and src need an update.')));
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toContain('the mission names');
    expect(p.run('add', '--json', JSON.stringify(k('K2', 'Docs need an update, see lib/planGate.js.'))).out).toMatch(/the mission names a path the task does not own, share or read/);
  });

  it('a task that owns what its mission names gets no path line', () => {
    const p = setup();
    // PLAN-1: lib/store.js is not on the base branch, so it is marked new (without new_files it gets the owned-path line).
    const r = p.run('add', '--json', JSON.stringify(dTask({ mission: dTask().mission + FP_NONE, owned_files: ['lib/store.js', 'src/widgets/'], new_files: ['lib/store.js'], reads: ['README.md'], content_min: 40, acceptance: ['The store keeps one row (test)'] })));
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toContain('WARNING: D1');
    expect(p.tasks()[0].content_min).toBe(40);
  });

  it('a D task without criteria gets the line at add and start; --no-criteria-reason is stored and quiets it (PS-7)', () => {
    const p = setup();
    const owned = { mission: dTask().mission + FP_NONE, owned_files: ['lib/store.js', 'src/widgets/'], new_files: ['lib/store.js'], reads: ['README.md'], content_min: 40 };
    const r = p.run('add', '--json', JSON.stringify(dTask(owned)));
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('WARNING: D1: 2 warnings: class D with no acceptance and no done_when; without feature.');
    const s = p.run('start', 'D1', '--force');
    expect(s.code, s.error).toBe(0);
    expect(s.out).toContain('WARNING: D1: class D with no acceptance and no done_when');
    // D2 shares D1's files; depends_on D1 keeps the PLAN-1 shared-owner line quiet.
    const q = p.run('add', '--json', JSON.stringify(dTask({ ...owned, id: 'D2', depends_on: ['D1'] })), '--no-criteria-reason', 'a spike: the report is the result');
    expect(q.code, q.error).toBe(0);
    expect(q.out, q.out).not.toContain('WARNING: D2');
    expect(p.tasks().find((x) => x.id === 'D2')!.no_criteria_reason).toBe('a spike: the report is the result');
  });

  it('a task over the size limit gets the split line at add, and is added anyway (PS-6)', () => {
    const p = setup();
    const r = p.run('add', '--json', JSON.stringify(dTask({ owned_files: ['lib/store.js', 'src/widgets/'], reads: ['README.md'], content_min: 240, done_when: 'node -v' })));
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('too large for D (content_min 240, the class takes up to 50)');
    expect(p.tasks()[0].content_min).toBe(240);
  });

  it('a mission file that names itself (a source line) is never a path the task should own (FB-1 #76)', () => {
    const p = setup();
    fs.mkdirSync(path.join(p.repo, 'missions'));
    fs.writeFileSync(path.join(p.repo, 'missions', 'K2.md'), 'Source: missions/K2.md (this file). Edit README.md.\n');
    const k = { id: 'K2', title: 'A small task', domain: 'docs', class: 'K', value: 5, content_min: 90, mission: 'missions/K2.md', owned_files: ['README.md'] };
    const r = p.run('add', '--json', JSON.stringify(k));
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toContain('WARNING: K2: the mission names');
    const s = p.run('start', 'K2', '--force');
    expect(s.code, s.error).toBe(0);
    expect(s.out).not.toContain('WARNING: K2: the mission names');
  });

  it('start repeats the warnings and marks the estimate as a guess', () => {
    const p = setup();
    expect(p.run('add', '--json', JSON.stringify(dTask())).code).toBe(0);
    const r = p.run('start', 'D1', '--force');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/estimate \d+ min \(size not set, a guess\)/);
    expect(r.out).toContain('WARNING: D1: the mission names paths');
    expect(r.out).toContain('WARNING: D1: class D with no owned_files');
  });

  // e2e-ok: the ids are read from the real command line
  it('start with two ids and no --machine starts none, and names the command that starts both', () => {
    const p = setup();
    expect(p.run('add', '--json', JSON.stringify([dTask(), dTask({ id: 'D2' })])).code).toBe(0);
    const r = p.run('start', 'D1', 'D2', '--force');
    expect(r.error).toContain('ravenseat fill --ids D1,D2');
    expect(r.error).toContain('Nothing was started.');
    expect(r.code).toBe(1);
    expect(p.tasks().map((x) => x.status)).toEqual(['waiting', 'waiting']);
    // The value of a flag is no task id: the orchestrator marker reads --session and --host on every start.
    const one = p.run('start', 'D1', '--force', '--session', 'orch 2', '--host', 'claude');
    expect(one.code, one.error).toBe(0);
    expect(p.tasks().map((x) => x.status)).toEqual(['running', 'waiting']);
  });

  // e2e-ok: only the real start writes the prompt file, and only git itself says what it ignores
  it('start with no scratchpad writes the prompt in the data folder, git status stays clean, and the work folder is in temp (SCRATCH-OUT-TEMP)', () => {
    const p = setup({}, { dataInRepo: true });
    expect(p.run('add', '--json', JSON.stringify(dTask())).code).toBe(0);
    const r = p.run('start', 'D1', '--force');
    expect(r.code, r.error).toBe(0);
    const root = path.join(p.repo, 'scripts', '.queue', 'mission', 'tracks');
    const prompt = path.join(root, 'prompt-D1.md');
    expect(fs.existsSync(prompt), r.out).toBe(true);
    expect(p.tasks()[0].scratchpad).toBe(root);
    expect(p.g(['status', '--porcelain', '--untracked-files=all'])).toBe('');
    // The mission names the temp folder as the scratchpad root: an isolated agent cannot write in the main checkout.
    const text = fs.readFileSync(prompt, 'utf8');
    const work = /--scratchpad "([^"]+)"/.exec(text)?.[1] ?? '';
    expect(path.dirname(path.resolve(work))).toBe(path.join(p.tmp, 'queue-track'));

    // The track reports from its work folder; a reboot then clears the temp folder, and the result is still found.
    p.g(['branch', 'queue/D1']);
    const own = path.join(work, 'D1');
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, 'handover.md'), 'what is left\n');
    fs.writeFileSync(path.join(own, 'judgement.json'), JSON.stringify({ status: 'PARTIAL', summary: 'half of it' }));
    const d = p.run('draft-result', 'D1', '--scratchpad', work, '--judgement', path.join(own, 'judgement.json'));
    expect(d.code, d.error).toBe(0);
    expect(fs.existsSync(path.join(own, 'track-result.md'))).toBe(true);
    fs.rmSync(path.join(p.tmp, 'queue-track'), { recursive: true, force: true });
    expect(fs.readFileSync(path.join(root, 'D1', 'handover.md'), 'utf8')).toBe('what is left\n');
    const found = p.run('deliveries');
    expect(found.out, found.error).toContain('D1');
    // The next agent's mission goes in the data folder too, and names a work folder in temp again.
    const next = p.run('resume', 'D1', '--reason', 'context', '--new-agent');
    expect(next.code, next.error).toBe(0);
    const again = fs.readdirSync(root).find((f) => /^prompt-D1-r\d+\.md$/.test(f)) ?? '';
    expect(fs.readFileSync(path.join(root, again), 'utf8')).toContain(`--scratchpad "${work}"`);
    expect(p.g(['status', '--porcelain', '--untracked-files=all'])).toBe('');

    // A named scratchpad is used as before, for the prompt and for the work folder.
    const named = path.join(p.tmp, 'named');
    expect(p.run('add', '--json', JSON.stringify(dTask({ id: 'D2', domain: 'other' }))).code).toBe(0);
    const s = p.run('start', 'D2', '--force', '--scratchpad', named);
    expect(s.code, s.error).toBe(0);
    expect(fs.readFileSync(path.join(named, 'prompt-D2.md'), 'utf8')).toContain(`--scratchpad "${named}"`);
    expect(fs.existsSync(path.join(root, 'prompt-D2.md'))).toBe(false);
  });

  // e2e-ok: the folder is chosen in start and fill themselves, so only the real commands show a restart keeps it
  it('start, fill and fill --ids keep the folder saved on the task, and only a task without one gets the default (SCRATCH-OUT-TEMP)', () => {
    const p = setup({}, { dataInRepo: true });
    const root = path.join(p.repo, 'scripts', '.queue', 'mission', 'tracks');
    const saved = (id: string) => path.join(p.tmp, `saved-${id}`);
    const scratchOf = (id: string) => p.tasks().find((x) => x.id === id)!.scratchpad;
    const task = (id: string, extra = {}) => ({
      id, title: `Task ${id}`, domain: id.toLowerCase(), class: 'K', value: 5, content_min: 90, mission: `Do ${id}.${FP_NONE}`, owned_files: [`src/${id}.ts`], new_files: [`src/${id}.ts`], ...extra,
    });
    for (const id of ['S1', 'S2', 'S3', 'S4']) {
      const added = p.run('add', '--approved', '--json', JSON.stringify(task(id)));
      expect(added.code, added.error).toBe(0);
    }
    const file = path.join(p.repo, 'scripts', '.queue', 'queue.json');
    const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const t of queue.tasks) if (t.id !== 'S4') t.scratchpad = saved(t.id);
    queue.limits = { ...queue.limits, maxConcurrent: 5 }; // room for all four
    fs.writeFileSync(file, JSON.stringify(queue));

    const s = p.run('start', 'S1', '--force');
    expect(s.code, s.error).toBe(0);
    expect(scratchOf('S1')).toBe(saved('S1'));
    expect(fs.existsSync(path.join(saved('S1'), 'prompt-S1.md')), s.out).toBe(true);

    const one = p.run('fill', '--ids', 'S2');
    expect(one.code, one.error).toBe(0);
    expect(scratchOf('S2')).toBe(saved('S2'));
    expect(fs.readFileSync(path.join(saved('S2'), 'prompt-S2.md'), 'utf8')).toContain(`--scratchpad "${saved('S2')}"`);

    // One fill, two folders: each prompt in its own task's, and queue-fill.json names both.
    const rest = p.run('fill');
    expect(rest.code, rest.error).toBe(0);
    expect(scratchOf('S3')).toBe(saved('S3'));
    expect(scratchOf('S4')).toBe(root);
    expect(fs.existsSync(path.join(saved('S3'), 'prompt-S3.md')), rest.out).toBe(true);
    expect(fs.existsSync(path.join(root, 'prompt-S4.md')), rest.out).toBe(true);
    expect(fs.readdirSync(root).filter((f) => f.startsWith('prompt-'))).toEqual(['prompt-S4.md']);
    const filled = JSON.parse(fs.readFileSync(path.join(root, 'queue-fill.json'), 'utf8'));
    expect(filled.track.map((x: { id: string }) => x.id).sort()).toEqual(['S3', 'S4']);
  }, 120_000);

  // PARALLEL-LOCK-1 (FR-206). The rules are unit tested in lib/__tests__/queueDiagnose.test.ts (freeSlotLine).
  // e2e-ok: only the real commands show that set waiting and fill --ids print the line
  it('fill --ids and set waiting say when slots are free and tasks are ready, and say nothing when none is left', () => {
    const p = setup({}, { dataInRepo: true });
    const LINE = /^(\d) slots? free, (\d) tasks? ready: run ravenseat fill\. Parallel is the standard/m;
    for (const id of ['P1', 'P2']) {
      const t = { id, title: `Task ${id}`, domain: id.toLowerCase(), class: 'K', value: 5, content_min: 90, mission: `Do ${id}.${FP_NONE}`, owned_files: [`src/${id}.ts`], new_files: [`src/${id}.ts`] };
      const added = p.run('add', '--approved', '--json', JSON.stringify(t));
      expect(added.code, added.error).toBe(0);
    }
    const file = path.join(p.repo, 'scripts', '.queue', 'queue.json');
    const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
    queue.limits = { ...queue.limits, maxConcurrent: 4 };
    fs.writeFileSync(file, JSON.stringify(queue));

    const one = p.run('fill', '--ids', 'P1');
    expect(one.code, one.error).toBe(0);
    expect(LINE.exec(one.out)?.slice(1), one.out).toEqual(['3', '1']);
    const two = p.run('fill', '--ids', 'P2');
    expect(two.code, two.error).toBe(0);
    expect(two.out).not.toMatch(LINE);
    const back = p.run('set', 'P2', 'waiting');
    expect(back.code, back.error).toBe(0);
    expect(LINE.exec(back.out)?.slice(1), back.out).toEqual(['3', '1']);
    const done = p.run('set', 'P2', 'cancelled');
    expect(done.out).not.toMatch(LINE);
  }, 120_000);

  // PARALLEL-FREE-1. e2e-ok: only the real receive and merge show that the line is their last one, after the start lines
  it('receive and merge --without-fill end with the free slots line; full slots, nothing ready or an unread load give none', () => {
    const p = setup({}, { dataInRepo: true });
    const LINE = /^(\d) slots? free, (\d) tasks? ready: run ravenseat fill\. Parallel is the standard/;
    const lines = (out: string) => out.trimEnd().split(/\r?\n/);
    const count = (out: string) => lines(out).filter((l) => LINE.test(l)).length;
    for (const id of ['P1', 'P2']) {
      const t = { id, title: `Task ${id}`, domain: id.toLowerCase(), class: 'K', value: 5, content_min: 90, mission: `Do ${id}.${FP_NONE}`, owned_files: [`src/${id}.ts`], new_files: [`src/${id}.ts`] };
      expect(p.run('add', '--approved', '--json', JSON.stringify(t)).code).toBe(0);
    }
    const file = path.join(p.repo, 'scripts', '.queue', 'queue.json');
    const change = (maxConcurrent: number, p2: Record<string, unknown>) => {
      const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
      queue.limits = { ...queue.limits, maxConcurrent };
      Object.assign(queue.tasks.find((t: { id: string }) => t.id === 'P2'), p2);
      fs.writeFileSync(file, JSON.stringify(queue));
    };
    change(4, {});
    expect(p.run('fill', '--ids', 'P1').code).toBe(0);
    const wt = path.join(p.tmp, 'wt');
    p.g(['worktree', 'add', '-q', '-b', 'queue/P1', wt]);
    fs.writeFileSync(path.join(wt, 'src', 'P1.ts'), 'export {};\n');
    p.g(['-C', wt, 'add', '--', 'src/P1.ts']);
    p.g(['-C', wt, 'commit', '-q', '-m', 'P1']);
    const receive = (wanted: number) => {
      const r = p.run('receive', 'P1', '--result', 'RESULT status=DONE branch=queue/P1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-');
      expect(r.code, r.out + r.error).toBe(0);
      expect(r.out).toContain('END SUMMARY P1');
      expect(count(r.out), r.out).toBe(wanted);
      return r.out;
    };

    const out = receive(1);
    expect(lines(out).at(-1)).toMatch(/^4 slots free, 1 task ready: run ravenseat fill\./);
    expect(lines(out).at(-2)).toBe('END SUMMARY P1');
    p.env.QUEUE_LOAD = 'cpu=5'; // the free memory could not be read
    receive(0);
    p.env.QUEUE_LOAD = 'free=100,cpu=5';
    change(1, { status: 'running', started: new Date().toISOString() });
    receive(0);
    change(4, { status: 'cancelled' });
    receive(0);

    change(4, { status: 'waiting', started: null });
    p.g(['config', 'user.name', 'Free Slots']); // merge refuses a test identity
    p.g(['config', 'user.email', 'free-slots@test.local']);
    const m = p.run('merge', 'P1', '--without-fill', '--allow-unreviewed');
    expect(m.code, m.out + m.error).toBe(0);
    expect(count(m.out), m.out).toBe(1);
    expect(lines(m.out).at(-1)).toMatch(/^4 slots free, 1 task ready: run ravenseat fill\./);

    // The last task: nothing is ready after its merge, so no line.
    expect(p.run('fill', '--ids', 'P2').code).toBe(0);
    const wt2 = path.join(p.tmp, 'wt2');
    p.g(['worktree', 'add', '-q', '-b', 'queue/P2', wt2]);
    fs.writeFileSync(path.join(wt2, 'src', 'P2.ts'), 'export {};\n');
    p.g(['-C', wt2, 'add', '--', 'src/P2.ts']);
    p.g(['-C', wt2, 'commit', '-q', '-m', 'P2']);
    expect(p.run('receive', 'P2', '--result', 'RESULT status=DONE branch=queue/P2 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-').code).toBe(0);
    const last = p.run('merge', 'P2', '--without-fill', '--allow-unreviewed');
    expect(last.code, last.out + last.error).toBe(0);
    expect(count(last.out), last.out).toBe(0);
  }, 240_000);

  // e2e-ok: the line is printed as the process exits, where a stop on a broken queue would change the exit code
  it('a queue that cannot be read gives no line and leaves the exit code alone', () => {
    const p = setup({}, { dataInRepo: true });
    fs.writeFileSync(path.join(p.repo, 'scripts', '.queue', 'queue.json'), '{ broken');
    const url = pathToFileURL(path.join(ROOT, 'scripts', 'orchestrator', 'cli', 'freeSlots.mjs')).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { printFreeSlotsLast } from '${url}'; printFreeSlotsLast();`], { encoding: 'utf8', env: p.env, cwd: p.repo });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
  });

  it('add and edit advise depends_on for a shared file only when it may not be shared', () => {
    const p = setup();
    const k = (id: string, value: number, owned: string[]) =>
      JSON.stringify({ id, title: `Task ${id}`, domain: 'ui', class: 'K', value, content_min: 90, mission: `Do ${id}.${FP_NONE}`, owned_files: owned });
    expect(p.run('add', '--approved', '--json', k('P1', 9, ['src/widgets/a.ts', 'README.md'])).code).toBe(0);
    const added = p.run('add', '--approved', '--json', k('P2', 5, ['src/widgets/a.ts']));
    expect(added.code, added.error).toBe(0);
    expect(added.out + p.run('add', '--warnings', 'P2').out).not.toContain('depends_on path joins');
    const soft = p.run('edit', 'P2', '--json', JSON.stringify({ mission: `Do more.${FP_NONE}`, owned_files: ['src/widgets/'] }));
    expect(soft.code, soft.error).toBe(0);
    expect(soft.out).not.toContain('depends_on path joins');
    const hard = p.run('edit', 'P2', '--json', JSON.stringify({ mission: `Do less.${FP_NONE}`, owned_files: ['src/widgets/a.ts', 'README.md'] }));
    expect(hard.code, hard.error).toBe(0);
    expect(hard.out).toContain('P2 shares owned files with P1 (waiting: README.md) and no depends_on path joins them');
  }, 60_000);

  // e2e-ok: only the real edit joins the added text to the mission after it is saved (BONUS-FP-1; the rules are in missionBonusFp.test.ts)
  it('edit --bonus on a mission that ends with "Failure paths" names a line without a test, never the added text', () => {
    const p = setup();
    const k = (id: string, last: string) =>
      JSON.stringify({ id, title: `Task ${id}`, domain: 'ui', class: 'K', content_min: 90, mission: `Do it.\n\nFailure paths:\n- a -> b (test)\n- ${last}`, owned_files: ['src/widgets/a.ts'] });
    for (const [id, last, named] of [['G1', 'c -> d (test)', false], ['B1', 'c -> d', true]] as const) {
      expect(p.run('add', '--approved', '--json', k(id, last)).code).toBe(0);
      const r = p.run('edit', id, '--bonus', 'Also look at the second list.\n\n- and at the third');
      expect(r.code, r.error).toBe(0);
      expect(r.out).toContain(`${id} changed: bonus`);
      if (named) expect(r.out).toContain('"Failure paths" line 2 names no test');
      else expect(r.out).not.toContain('FP2');
    }
  }, 60_000);

  // e2e-ok: draft-result, prepare-track and receive each choose the folder themselves, and prepare-track needs a real worktree
  it('with the default folder: --out never reaches another task\'s prompt, a fix round\'s context pack reads its prompt, and receive finds the plans in temp (SCRATCH-OUT-TEMP)', () => {
    const p = setup({}, { dataInRepo: true });
    const root = path.join(p.repo, 'scripts', '.queue', 'mission', 'tracks');
    const task = { ...dTask({ id: 'U1', class: 'U', domain: 'docs', content_min: 90, mission: `Look at src/widgets/a.ts.${FP_NONE}`, owned_files: ['src/widgets/a.ts'] }) };
    expect(p.run('add', '--approved', '--json', JSON.stringify(task)).code).toBe(0);
    const s = p.run('start', 'U1', '--force');
    expect(s.code, s.error).toBe(0);
    const work = /--scratchpad "([^"]+)"/.exec(fs.readFileSync(path.join(root, 'prompt-U1.md'), 'utf8'))?.[1] ?? '';
    const wt = path.join(p.tmp, 'wt');
    p.g(['worktree', 'add', '-q', '-b', 'queue/U1', wt]);
    fs.writeFileSync(path.join(wt, 'src', 'widgets', 'b.ts'), 'export {};\n\nexport function widgetName() {}\n'); // not owned: only the findings name it
    p.g(['-C', wt, 'add', '--', 'src/widgets/b.ts']);
    p.g(['-C', wt, 'commit', '-q', '-m', 'U1']);

    // The path mirrors another task's prompt in the data folder.
    fs.writeFileSync(path.join(root, 'prompt-V.md'), 'theirs\n');
    fs.mkdirSync(path.join(work, 'U1', 'plans'), { recursive: true });
    const judgement = path.join(work, 'U1', 'judgement.json');
    fs.writeFileSync(judgement, JSON.stringify({ status: 'PARTIAL', summary: 'half of it' }));
    const d = p.run('draft-result', 'U1', '--out', path.join(work, 'prompt-V.md'), '--judgement', judgement);
    expect(d.code, d.error).toBe(0);
    expect.soft(fs.readFileSync(path.join(root, 'prompt-V.md'), 'utf8')).toBe('theirs\n'); // soft: the three findings are independent

    // The round's prompt is in the data folder, not next to the work folder; the file it names is in the pack.
    const findings = path.join(p.tmp, 'findings.md');
    fs.writeFileSync(findings, '- src/widgets/b.ts:1 widgetName is wrong\n');
    fs.writeFileSync(path.join(root, 'prompt-U1-r1.md'), `The findings to fix: "${findings}"\n`);
    fs.writeFileSync(path.join(work, 'prompt-U1-r1.md'), 'planted by another track\n'); // every track can write in the work root
    const prepared = p.prepare(wt, 'U1-r1', '--branch', 'queue/U1', '--continue', '--scratchpad', work);
    expect(prepared).toMatch(/^READY U1-r1:/);
    expect.soft(prepared).toContain('Moved src/widgets/b.ts:1 widgetName -> :3');

    // A result the track wrote by hand, not copied to the data folder yet: a takeover sees the delivery.
    const byHand = path.join(work, 'U1', 'track-result.md');
    fs.writeFileSync(byHand, `RESULT status=DONE branch=queue/U1 head=${p.g(['rev-parse', 'queue/U1'])} commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\n`);
    expect.soft(p.takeover().activeOnes[0].assessment).toBe('DELIVERED (track-result.md DONE)');
    fs.rmSync(byHand);

    // No report: the plan the track wrote in its work folder is still copied to the main tree.
    fs.mkdirSync(path.join(p.repo, 'plans'));
    fs.writeFileSync(path.join(work, 'U1', 'plans', 'next.md'), 'the plan\n');
    const r = p.run('receive', 'U1');
    expect(r.out, r.error).toContain('PLAN: copied next.md');
    expect(fs.readFileSync(path.join(p.repo, 'plans', 'next.md'), 'utf8')).toBe('the plan\n');
    // Recorded for this task in the data folder, so a corrected plan replaces the copy (lib/planCopy.js).
    const record = path.join(p.repo, 'scripts', '.queue', 'plans-copied', 'U1.json');
    expect(Object.keys(JSON.parse(fs.readFileSync(record, 'utf8')))).toEqual(['next.md']);
    // The failure path: a plan changed by hand is kept, and receive names the file that waits.
    fs.writeFileSync(path.join(p.repo, 'plans', 'next.md'), 'changed by hand\n');
    const kept = p.run('receive', 'U1');
    expect(kept.out, kept.error).toContain('PLAN NOT COPIED: next.md (plans/next.md is there with other text)');
    expect(fs.readFileSync(path.join(p.repo, 'plans', 'next.md'), 'utf8')).toBe('changed by hand\n');
  }, 120_000);

  it('start.uncommittedCheck: an owned file uncommitted in the main tree refuses start by default; false starts it (off switch)', () => {
    const k = { id: 'K1', title: 'A small task', domain: 'docs', class: 'K', value: 5, content_min: 90, mission: 'Edit README.md.', owned_files: ['README.md'] };
    for (const off of [false, true]) {
      const p = setup(off ? { start: { uncommittedCheck: false } } : {});
      expect(p.run('add', '--json', JSON.stringify(k)).code).toBe(0);
      fs.writeFileSync(path.join(p.repo, 'README.md'), 'changed by another session\n');
      const r = p.run('start', 'K1');
      if (off) {
        expect(r.error).not.toContain('uncommitted in the main tree');
        expect(r.code, r.error).toBe(0);
      } else {
        expect(r.code).not.toBe(0);
        expect(r.error).toContain('file README.md is uncommitted in the main tree');
      }
    }
  });

  // SETTINGS-CUT-B2: the switches are retired; a leftover false changes nothing.
  it('with leftover switches off, add still warns and stores no size', () => {
    const p = setup({ planChecks: { missionPaths: false, emptyOwnership: false, sizeNotSet: false, criteriaClasses: [] } });
    const r = p.run('add', '--json', JSON.stringify(dTask()));
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('WARNING: D1');
    expect(p.tasks()[0].content_min).toBeNull();
  });

  // PLAN-1 smoke: the base branch's file list reaches the add check through the CLI (the logic is unit tested in
  // lib/__tests__/startChecks.test.ts). Red first: before PLAN-1 this add exited 0.
  it('PLAN-1: add refuses an owned path that is a typo of a base file, with did you mean; new_files must be owned', () => {
    const p = setup();
    const r = p.run('add', '--json', JSON.stringify(dTask({ owned_files: ['src/widgets/A.ts'], content_min: 40, acceptance: ['x'] })));
    expect(r.code).not.toBe(0);
    expect(r.error + r.out).toContain('owned_files "src/widgets/A.ts" is not on the base branch; did you mean src/widgets/a.ts?');
    const n = p.run('add', '--json', JSON.stringify(dTask({ owned_files: ['src/widgets/a.ts'], new_files: ['lib/x.js'], content_min: 40, acceptance: ['x'] })));
    expect(n.code).not.toBe(0);
    expect(n.error + n.out).toContain('new_files "lib/x.js" is not in owned_files');
    expect(p.tasks()).toEqual([]);
  });
});
