// =============================================================
// liteMode.test.ts: the zero-config mode ("mode": "lite", lib/liteMode.js).
//
// Why: a new user met classes, value, content_min, focus, the batch queue and a small-task guard that refused tiny
// tasks before anything ran. Lite keeps the core loop: `add` with only a title, nothing refused for its size, the order
// added, a short help, and owner questions as before. Full mode stays the default for every config without `mode`, and
// an existing install is never switched by `init` without a flag. The pure parts are asserted directly; the CLI is run
// once per flow (init, add, help, mode) against a temporary queue, because that is where the rules are enforced.
// =============================================================
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue, type SeedTask } from '../../__tests__/helpers/seedQueue';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';

type Task = Record<string, unknown>;
/* eslint-disable @typescript-eslint/no-require-imports */
const LM = require('../../../../plugin/scripts/orchestrator/lib/liteMode') as {
  MODES: string[];
  LITE_DEFAULTS: Task;
  mode: (cfg: unknown) => string;
  isLite: (cfg: unknown) => boolean;
  nextId: (ids: string[], prefix: string) => string;
  liteDefaults: (tasks: Task[], queue?: Task) => { tasks: Task[]; notes: string[] };
  quickTask: (f: Task) => { task?: Task; error: string[] };
  setModeText: (text: string | null, mode: string) => string;
};
const H = require('../../../../plugin/scripts/orchestrator/lib/cliHelp') as {
  QUEUE_COMMANDS: string[];
  LITE_GROUPS: { commands: { cmd: string; usage: string }[] }[];
  shortHelp: (ravenseat?: string, o?: { lite?: boolean }) => string[];
  undoHint: (ravenseat?: string) => string;
};
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig') as { STANDARD: Task; merge: (a: Task, b: Task) => Task };
/* eslint-enable @typescript-eslint/no-require-imports */

describe('mode', () => {
  it('is full unless the config says lite (a config without the key keeps full)', () => {
    expect(LM.mode(KK.merge(KK.STANDARD, {}))).toBe('full');
    expect(LM.mode({})).toBe('full');
    expect(LM.mode({ mode: 'something' })).toBe('full');
    expect(LM.isLite(KK.merge(KK.STANDARD, { mode: 'lite' }))).toBe(true);
  });
});

describe('liteDefaults and quickTask', () => {
  const queue = { tasks: [{ id: 'T-001' }, { id: 'T-007' }, { id: 'X-99' }], projects: { tasks: { prefixes: ['T-'] } } };

  it('a title alone becomes a full task: next padded id, class K, neutral value and size, mission = title', () => {
    const { tasks, notes } = LM.liteDefaults([{ title: 'Fix the login bug' }, { title: 'Second' }], queue);
    expect(tasks[0]).toEqual({
      id: 'T-008',
      title: 'Fix the login bug',
      class: 'K',
      domain: 'general',
      feature: 'General',
      value: 5,
      content_min: 30,
      mission: 'Fix the login bug',
      project: 'tasks',
    });
    expect(tasks[1].id).toBe('T-009');
    expect(notes).toEqual([]);
  });

  it('given fields win, and the batch flag is dropped with a note (lite has no batch queue)', () => {
    const { tasks, notes } = LM.liteDefaults(
      [{ id: 'A-1', title: 't', class: 'D', value: 9, content_min: 5, project: 'other', batched: true }],
      queue,
    );
    expect(tasks[0]).toMatchObject({ id: 'A-1', class: 'D', value: 9, content_min: 5, project: 'other' });
    expect(tasks[0]).not.toHaveProperty('batched');
    expect(notes.join()).toMatch(/no batch queue/);
  });

  it('ids sort in the order they were added, and use the first project when "tasks" is missing', () => {
    expect(LM.nextId([], 'T-')).toBe('T-001');
    expect(LM.nextId(['T-009'], 'T-') < LM.nextId(['T-010'], 'T-')).toBe(true);
    const { tasks } = LM.liteDefaults([{ title: 'x' }], { tasks: [], projects: { example: { prefixes: ['EX-'] } } });
    expect(tasks[0]).toMatchObject({ id: 'EX-001', project: 'example' });
  });

  it('quickTask: --priority is the value (1-10), --files the owned files, no title is an error', () => {
    expect(LM.quickTask({ title: ' Do it ', priority: '8', files: 'src/a.js, src/b/' }).task).toEqual({
      title: 'Do it',
      value: 8,
      owned_files: ['src/a.js', 'src/b/'],
    });
    expect(LM.quickTask({ title: 'x', priority: '11' }).error.join()).toMatch(/1-10/);
    expect(LM.quickTask({ title: 'x', depends: 'T-001, T-002' }).task?.depends_on).toEqual(['T-001', 'T-002']);
    expect(LM.quickTask({}).error.join()).toMatch(/needs a title/);
  });
});

describe('setModeText', () => {
  it('a nested mode key (push.mode) stays as it is, and only the one word changes', () => {
    const src = '{\n  "push": { "mode": "owner" },\n  "mode": "lite",\n  "gates": { "quick": [] }\n}\n';
    expect(LM.setModeText(src, 'full')).toBe(src.replace('"lite"', '"full"'));
    const same = '{\n  "push": { "mode": "lite" },\n  "mode": "lite"\n}\n';
    expect(LM.setModeText(same, 'full')).toBe('{\n  "push": { "mode": "lite" },\n  "mode": "full"\n}\n');
  });

  it('inserts the key with the file own indentation and keeps the rest as written', () => {
    const src = '{\n    "projectName": "x",\n    "gates": { "quick": [] }\n}\n';
    const out = LM.setModeText(src, 'lite');
    expect(out).toBe('{\n    "mode": "lite",\n    "projectName": "x",\n    "gates": { "quick": [] }\n}\n');
    expect(LM.setModeText(out, 'full')).toBe(out.replace('"lite"', '"full"'));
    expect(LM.setModeText(out, 'lite')).toBe(out);
  });

  it('handles an empty file, a one-line object and refuses what is not a JSON object', () => {
    expect(JSON.parse(LM.setModeText('', 'lite'))).toEqual({ mode: 'lite' });
    expect(JSON.parse(LM.setModeText('{"a":"$1"}', 'lite'))).toEqual({ mode: 'lite', a: '$1' });
    expect(() => LM.setModeText('[1]', 'lite')).toThrow();
    expect(() => LM.setModeText('{', 'lite')).toThrow();
    expect(() => LM.setModeText('{}', 'turbo')).toThrow();
  });
});

describe('the lite help', () => {
  it('lists only core commands that exist, and says how to switch to full mode', () => {
    for (const c of H.LITE_GROUPS.flatMap((g) => g.commands)) expect(H.QUEUE_COMMANDS).toContain(c.cmd);
    const lite = H.shortHelp('ravenseat', { lite: true }).join('\n');
    expect(lite).toMatch(/lite mode/);
    expect(lite).toMatch(/ravenseat mode full/);
    expect(lite).not.toMatch(/approve|takeover|pick/);
    expect(H.shortHelp('ravenseat').join('\n')).not.toMatch(/lite mode/);
  });

  // Friction review 22.11 (Q2): the lite user is the one who cannot `git revert`, so the safe way back is in their help.
  it('has undo <id> (the git-free way to take a merged task out), within the cap of 15', () => {
    const all = H.LITE_GROUPS.flatMap((g) => g.commands);
    expect(all.find((c) => c.cmd === 'undo')?.usage).toBe('undo <id>');
    expect(all.length).toBeLessThanOrEqual(15);
    expect(H.shortHelp('ravenseat', { lite: true }).join('\n')).toMatch(/ravenseat undo <id> +\S/);
  });

  it('the bare undo hint names undo <id>, so one word doing two things is said out loud', () => {
    expect(H.undoHint('ravenseat')).toBe('Undo the last queue edit. To take a merged task back out: ravenseat undo <id>.');
  });
});

// ---- The CLI against a temporary queue -------------------------------------------------------------------------
let root = '';
let env: NodeJS.ProcessEnv = {};
const DIR = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
// Async (not spawnSync), so a slow, loaded machine does not block the vitest worker.
const run = (script: string, ...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(DIR, script), ...args], { cwd: root, env });
    let stdout = '';
    let stderr = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    p.on('error', reject);
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
const ravenseat = (...args: string[]) => run('queue.mjs', ...args);
const configFile = () => path.join(root, 'queue.config.json');
const queue = () => JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8'));
/**
 * What a fresh `ravenseat init --lite` leaves, by file (SEED-QUEUE-1): the config with mode lite and the lite queue, with
 * `tasks` added the way lite add stores them (seedQueue.test.ts holds both to the CLI). The init tests above and the
 * first test below still run init and add themselves.
 */
const liteInit = (tasks: SeedTask[] = []) => {
  fs.writeFileSync(configFile(), `${JSON.stringify({ mode: 'lite' }, null, 2)}\n`);
  seedQueue(path.join(root, 'q'), { mode: 'lite', tasks });
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-lite-'));
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: path.join(root, 'q'),
    QUEUE_CONFIG: configFile(),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('ravenseat init and .gitignore', () => {
  it('in a git repo, a fresh init adds the data folder once; a second init adds nothing', async () => {
    expect(spawnSync('git', ['init', '-q'], { cwd: root }).status).toBe(0);
    const init = await ravenseat('init');
    expect(init.status, init.stderr).toBe(0);
    // The lines setup writes (IGNORE-LINES-1), and the data folder in use.
    expect(init.stdout).toMatch(/^Added \S.* \.claude\/worktrees\/ .*CLAUDE\.local\.md .* q\/ to \.gitignore/m);
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toContain('\nq/\n');
    expect(spawnSync('git', ['check-ignore', '-q', 'q'], { cwd: root }).status).toBe(0);
    expect(spawnSync('git', ['check-ignore', '-q', '.claude/worktrees/x'], { cwd: root }).status).toBe(0);
    await ravenseat('init');
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').match(/^q\/$/gm)).toHaveLength(1);
  });

  it('what git already ignores is left alone', async () => {
    expect(spawnSync('git', ['init', '-q'], { cwd: root }).status).toBe(0);
    const all = 'q/\n.claude/\nscripts/\nCLAUDE.local.md\n.ravenseat/hooks/*-sync.json*\n.env\n.env.*\n!.env.example\n';
    fs.writeFileSync(path.join(root, '.gitignore'), all);
    expect((await ravenseat('init')).stdout).not.toContain('to .gitignore');
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe(all);
  });

  it('a data folder git already ignores does not stop the worktrees line', async () => {
    expect(spawnSync('git', ['init', '-q'], { cwd: root }).status).toBe(0);
    fs.writeFileSync(path.join(root, '.gitignore'), 'q/\n');
    expect((await ravenseat('init')).stdout).toMatch(/^Added .*\.claude\/worktrees\/ .*to \.gitignore/m);
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').match(/^q\/$/gm)).toHaveLength(1);
  });

  it('outside a git repo: no .gitignore', async () => {
    const init = await ravenseat('init');
    expect(init.status, init.stderr).toBe(0);
    expect(fs.existsSync(path.join(root, '.gitignore'))).toBe(false);
  });
});

describe('ravenseat init and the base branch', () => {
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root, encoding: 'utf8' });
  const own = () => JSON.parse(fs.readFileSync(configFile(), 'utf8'));

  it('a repo on master without main: writes master, and a second init changes nothing', async () => {
    expect(git('init', '-q', '-b', 'master').status).toBe(0);
    expect(git('commit', '-q', '--allow-empty', '-m', 'x').status).toBe(0);
    const init = await ravenseat('init');
    expect(init.status, init.stderr).toBe(0);
    expect(init.stdout).toContain('Base branch: master');
    expect(own()).toMatchObject({ mode: 'lite', baseBranch: 'master' });
    expect((await ravenseat('init')).stdout).toContain('already exists');
    expect(own().baseBranch).toBe('master');
  });

  it('a repo with main, on a feature branch: the default stays and nothing is written', async () => {
    expect(git('init', '-q', '-b', 'main').status).toBe(0);
    expect(git('commit', '-q', '--allow-empty', '-m', 'x').status).toBe(0);
    expect(git('switch', '-q', '-c', 'feature').status).toBe(0);
    const init = await ravenseat('init');
    expect(init.stdout).not.toContain('Base branch');
    expect(own().baseBranch).toBeUndefined();
  });

  it('a base branch the config names is never replaced', async () => {
    expect(git('init', '-q', '-b', 'master').status).toBe(0);
    fs.writeFileSync(configFile(), JSON.stringify({ baseBranch: 'develop' }));
    await ravenseat('init');
    expect(own().baseBranch).toBe('develop');
  });

  it('outside git: nothing about a base branch', async () => {
    const init = await ravenseat('init');
    expect(init.status, init.stderr).toBe(0);
    expect(own().baseBranch).toBeUndefined();
  });
});

// CODEX-ONLY-START-1. The other cases of the line are in clientPresence.test.ts (initNext).
describe('ravenseat init and the next step', () => {
  const codexHooks = () => {
    env.CODEX_HOME = path.join(root, 'codex-home');
    fs.mkdirSync(env.CODEX_HOME);
    fs.writeFileSync(path.join(env.CODEX_HOME, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'node /p/clients/codex/bridge.cjs' }] }] } }));
  };

  it('in a Codex project: ravenseat open-codex, and no slash command', async () => {
    codexHooks();
    const init = await ravenseat('init');
    expect(init.status, init.stderr).toBe(0);
    expect(init.stdout).toMatch(/^Next: ravenseat add ".*", then start Codex with ravenseat open-codex and ask it to take over the queue\.$/m);
    expect(init.stdout).not.toContain('/ravenseat:');
  });

  it('in a project set up for Claude Code: still /ravenseat:queue, also with Codex set up for the user', async () => {
    codexHooks();
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Mine\n\n@CLAUDE.queue.md\n');
    expect((await ravenseat('init')).stdout).toMatch(/^Next: ravenseat add ".*", then \/ravenseat:queue \(or ravenseat fill\) to start it\./m);
  });
});

describe('ravenseat init, add, help and mode', () => {
  it('a fresh init is lite; add takes a title, refuses nothing for its size, keeps owner questions', async () => {
    const init = await ravenseat('init');
    expect(init.status, init.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8'))).toEqual({ mode: 'lite' });
    expect(Object.keys(queue().projects)).toEqual(['tasks']);

    const typo = await ravenseat('add', 'Later', '--depends', 'T-999');
    expect(typo.status).not.toBe(0);
    expect(typo.stderr + typo.stdout).toContain('unknown task(s): T-999');
    const a = await ravenseat('add', 'Fix the login bug');
    expect(a.status, a.stderr).toBe(0);
    expect(a.stdout).toContain('Added: T-001');
    // A 5-minute task with low value: refused by the small-task guard in full mode, added in lite.
    const small = await ravenseat('add', '--json', '{"title":"Tiny fix","content_min":5,"value":2}');
    expect(small.status, small.stderr).toBe(0);
    // Owner questions stay: waiting_on with a registered question blocks the task until it is resolved.
    const q = await ravenseat(
      'add',
      '--json',
      '{"tasks":[{"title":"Needs you","waiting_on":["Q-1"]}],"question":{"Q-1":{"type":"question","text":"Which colour?","category":"ui","context":"The theme needs one accent.","if_yes":"Blue ships this round.","if_no":"Another colour needs a new contrast check.","recommendation":"Blue"}}}',
    );
    expect(q.status, q.stderr).toBe(0);
    const t = queue().tasks;
    expect(t.map((o: Task) => o.id)).toEqual(['T-001', 'T-002', 'T-003']);
    expect(t[0]).toMatchObject({ class: 'K', value: 5, content_min: 30, status: 'waiting', mission: 'Fix the login bug' });
    const next = await ravenseat('next');
    expect(next.stdout).toContain('T-001');
    expect(next.stdout).not.toContain('T-003');

    const help = await run('ravenseat.mjs', 'help');
    expect(help.stdout).toContain('(lite mode)');
    expect(help.stdout).toContain('ravenseat mode full');
  });

  it('lite refuses a new owner question without the card fields, like full mode (owner 22.11)', async () => {
    liteInit();
    const bare = await ravenseat(
      'add',
      '--json',
      '{"tasks":[{"title":"Needs you","waiting_on":["Q-2"]}],"question":{"Q-2":{"type":"question","text":"Which colour?"}}}',
    );
    expect(bare.status).not.toBe(0);
    expect(bare.stderr + bare.stdout).toMatch(/card fields \(missing: category, context, if_yes, if_no, recommendation\)/);
    expect(queue().tasks).toEqual([]);
    const q = await ravenseat('question', 'Q-3', '--text', 'Which font?');
    expect(q.status).not.toBe(0);
    expect(q.stderr + q.stdout).toMatch(/card fields/);
    expect(queue().question?.['Q-3']).toBeUndefined();
  });

  it('bare undo says which undo it is and points to undo <id>; the JSON the board reads has no extra line', async () => {
    liteInit();
    const u = await ravenseat('undo', '--show');
    expect(u.stdout.split('\n')[0]).toBe('Undo the last queue edit. To take a merged task back out: ravenseat undo <id>.');
    const j = await ravenseat('undo', '--show', '--json');
    expect(() => JSON.parse(j.stdout)).not.toThrow();
    expect(j.stdout).not.toContain('undo <id>');
  });

  it('ravenseat mode full switches back: the guard and the JSON-only add return', async () => {
    liteInit();
    const m = await ravenseat('mode', 'full');
    expect(m.status, m.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).mode).toBe('full');
    const quick = await ravenseat('add', 'A title');
    expect(quick.status).not.toBe(0);
    expect(quick.stderr).toMatch(/lite mode/);
    const small = await ravenseat(
      'add',
      '--json',
      '{"id":"T-9","title":"t","domain":"d","class":"K","mission":"m","content_min":5,"value":2}',
    );
    expect(small.status).not.toBe(0);
    expect(small.stderr).toMatch(/small task/);
    expect((await ravenseat('mode')).stdout).toMatch(/Mode: full/);
  });

  it('lite to full and back (red team 17): the queue is untouched, the other config keys stay, and the work goes on', async () => {
    // Two tasks made in lite, the second a tiny one lite accepts and full mode would refuse at add.
    liteInit([{ title: 'First' }, { title: 'Tiny', content_min: 5, value: 2 }]);
    // The owner's own config next to the mode, in their own layout.
    const own = '{\n  "mode": "lite",\n  "gates": { "quick": ["npm test"] },\n  "push": { "mode": "owner" }\n}\n';
    fs.writeFileSync(configFile(), own);
    const queueFile = path.join(root, 'q', 'queue.json');
    const tasksBefore = fs.readFileSync(queueFile, 'utf8');

    // To full: only the mode word changes; the tasks made in lite are all there and still offered.
    expect((await ravenseat('mode', 'full')).status).toBe(0);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(own.replace('"mode": "lite"', '"mode": "full"'));
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(tasksBefore);
    const next = await ravenseat('next');
    expect(next.status, next.stderr).toBe(0);
    expect(next.stdout).toContain('T-001');
    expect(next.stdout).toContain('T-002');
    const doctor = JSON.parse((await ravenseat('doctor', '--json')).stdout) as { checks: { status: string; name: string }[] };
    expect(doctor.checks.filter((c) => ['config', 'queue'].includes(c.name)).map((c) => c.status)).toEqual(['OK', 'OK']);
    // A task added in full mode, the full way.
    const full = await ravenseat(
      'add',
      '--json',
      '{"id":"T-010","title":"Full","domain":"d","class":"K","mission":"m","content_min":120,"value":8}',
    );
    expect(full.status, full.stderr).toBe(0);

    // And back to lite: the config is as the owner wrote it, nothing is lost, and the ids go on after the highest one.
    // Full to lite softens two guards, so it needs the owner's flags (owner decision 2026-11-12).
    expect((await ravenseat('mode', 'lite')).status).toBe(1);
    expect((await ravenseat('mode', 'lite', '--i-understand', '--by', 'owner')).status).toBe(0);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(own);
    expect(queue().tasks.map((o: Task) => o.id)).toEqual(['T-001', 'T-002', 'T-010']);
    const again = await ravenseat('add', 'After the round trip');
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain('Added: T-011');
    expect(queue().tasks.map((o: Task) => o.status)).toEqual(['waiting', 'waiting', 'waiting', 'waiting']);
  });

  it('never switches an existing install or a config with its own mode', async () => {
    // A config with mode full: a fresh init keeps full and the example project.
    fs.writeFileSync(configFile(), '{\n  "mode": "full"\n}\n');
    expect((await ravenseat('init')).status).toBe(0);
    expect(Object.keys(queue().projects)).toEqual(['example']);
    // An existing queue with a config without mode: init changes nothing.
    fs.writeFileSync(configFile(), '{\n  "projectName": "x"\n}\n');
    const again = await ravenseat('init');
    expect(again.stdout).toContain('already exists');
    expect(fs.readFileSync(configFile(), 'utf8')).toBe('{\n  "projectName": "x"\n}\n');
    // With a flag it does switch (the user asked). The project runs in full (no mode key), so lite is a confirmed
    // weakening (owner decision 2026-11-12): without the owner's flags nothing is written.
    expect((await ravenseat('init', '--lite')).status).toBe(1);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe('{\n  "projectName": "x"\n}\n');
    expect((await ravenseat('init', '--lite', '--i-understand', '--by', 'owner')).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8'))).toEqual({ mode: 'lite', projectName: 'x' });
  });
});

// ---- B7-BOM-SETUP-SAFETY (audit bolk 7, findings 2.1 and 2.6): the CLI paths, in this existing E2E file ----------
// The pure BOM readers are in bomReaders.test.ts. Here: doctor --fix leaves .gitignore alone when queue.config.json does
// not parse (writeGitignore rewrote it from the defaults); mode lite and kickstart gates --apply work on a BOM config
// (both crashed with SyntaxError); kickstart keeps CRLF and BOM and refuses a gates value that is not an object (a
// string was spread into character keys); a BOM queue.json reads (cli/context.mjs read()).
const BOM = String.fromCharCode(0xfeff);
const safetyTemp: string[] = [];
afterAll(() => {
  for (const m of safetyTemp) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

/** A git repo (main, one commit), a data folder with a queue, and a config file with the given text. */
function safetyProject(configText: string, files: Record<string, string> = { 'package.json': '{}' }) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-bom-cli-'));
  safetyTemp.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  fs.mkdirSync(repo);
  fs.mkdirSync(data);
  const cfg = path.join(folder, 'queue.config.json');
  fs.writeFileSync(cfg, configText);
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const e = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: folder,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: cfg,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    RAVENSEAT_INSTRUCTIONS_TOP: repo,
    DISABLE_UPDATES: '1',
    QUEUE_DOCTOR_CHECKS: 'store', // the --fix step runs before the checks; one cheap check is enough here
  } as NodeJS.ProcessEnv;
  delete e.QUEUE_SCRATCHPAD;
  delete e.QUEUE_SESSION;
  copyRepo(repo, { branch: 'main', files, message: 'start' });
  seedQueue(data, { projects: { p: { title: 'P' } } });
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(DIR, 'queue.mjs'), ...args], { encoding: 'utf8', env: e, cwd: repo, timeout: 60_000 });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  return { repo, data, cfg, cli };
}
const scripts = { 'package.json': JSON.stringify({ scripts: { lint: 'eslint .', test: 'node --test' } }) };

describe('doctor --fix and .gitignore (B7-BOM-SETUP-SAFETY)', () => {
  it('leaves .gitignore unchanged when queue.config.json does not parse', () => {
    const p = safetyProject('{ "baseBranch": "main", ');
    const gitignore = path.join(p.repo, '.gitignore');
    const own = 'node_modules/\n# shared queue data\n!data/queue.json\n';
    fs.writeFileSync(gitignore, own);
    const r = p.cli('doctor', '--fix');
    expect(r.all).toMatch(/\.gitignore left as it is: queue\.config\.json does not parse/);
    expect(fs.readFileSync(gitignore, 'utf8')).toBe(own);
  });

  it('with a config that parses, doctor --fix still writes .gitignore (the guard above is not a dead switch)', () => {
    const p = safetyProject(JSON.stringify({ baseBranch: 'main', mode: 'lite' }));
    const gitignore = path.join(p.repo, '.gitignore');
    fs.writeFileSync(gitignore, 'node_modules/\n');
    const r = p.cli('doctor', '--fix', '--json');
    expect(JSON.parse(r.all.slice(r.all.indexOf('{'))).fixed).toBeTruthy();
    expect(fs.readFileSync(gitignore, 'utf8')).not.toBe('node_modules/\n');
  });
});

describe('a BOM queue.config.json and queue.json through the CLI (B7-BOM-SETUP-SAFETY)', () => {
  it('ravenseat mode lite switches a BOM config and keeps the BOM', () => {
    const p = safetyProject(`${BOM}{\n  "baseBranch": "main",\n  "mode": "full"\n}\n`);
    const r = p.cli('mode', 'lite', '--i-understand', '--by', 'owner');
    expect(r.code, r.all).toBe(0);
    const text = fs.readFileSync(p.cfg, 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(JSON.parse(text.slice(1)).mode).toBe('lite');
  });

  it('kickstart gates --apply writes the gates into a BOM CRLF config and keeps both', () => {
    const p = safetyProject(`${BOM}{\r\n  "baseBranch": "main",\r\n  "mode": "lite"\r\n}\r\n`, scripts);
    const r = p.cli('kickstart', 'gates', '--apply');
    expect(r.code, r.all).toBe(0);
    const text = fs.readFileSync(p.cfg, 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    const own = JSON.parse(text.slice(1));
    expect(own).toMatchObject({ baseBranch: 'main', mode: 'lite' });
    expect(own.gates.quick.length).toBeGreaterThan(0);
  });

  it('kickstart gates --apply refuses a gates value that is not an object and writes nothing', () => {
    const before = JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: 'npm test' });
    const p = safetyProject(before, scripts);
    const r = p.cli('kickstart', 'gates', '--apply');
    expect(r.code).not.toBe(0);
    expect(r.all).toMatch(/gates in queue\.config\.json is not an object/);
    expect(fs.readFileSync(p.cfg, 'utf8')).toBe(before);
  });

  it('a BOM queue.json reads (show), instead of "queue.json does not parse"', () => {
    const p = safetyProject(JSON.stringify({ baseBranch: 'main', mode: 'lite' }));
    const file = path.join(p.data, 'queue.json');
    fs.writeFileSync(file, `${BOM}${fs.readFileSync(file, 'utf8')}`);
    const r = p.cli('show');
    expect(r.code, r.all).toBe(0);
    expect(r.all).not.toMatch(/does not parse/);
  });
});
