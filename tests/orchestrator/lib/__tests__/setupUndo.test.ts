// lib/setupUndo.js: `ravenseat setup --undo [--apply]` takes Claude Code's setup away again. Each test sets up a temp
// project with the real setupProject and runs the undo through undoSetup, the function the command line calls. The command
// itself has one test in setup.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupProject, undoSetup } from '../../../../plugin/scripts/orchestrator/setup.mjs';

const LITE = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/lib/liteMode.js');

const SETTINGS = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
let dir: string;
let folderEnv: string | undefined;

beforeEach(() => {
  folderEnv = process.env.QUEUE_FOLDER;
  delete process.env.QUEUE_FOLDER;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-undo-'));
});
afterEach(() => {
  if (folderEnv === undefined) delete process.env.QUEUE_FOLDER;
  else process.env.QUEUE_FOLDER = folderEnv;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const at = (rel: string) => path.join(dir, ...rel.split('/'));
const has = (rel: string) => fs.existsSync(at(rel));
const read = (rel: string) => fs.readFileSync(at(rel), 'utf8');
const put = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), text);
};
const setup = (o: Record<string, unknown> = {}) => setupProject({ target: dir, claudeMd: true, settings: true, home: dir, env: {}, ...o });
const undo = (...words: string[]) => run(null, ...words);
function run(track: string | null, ...words: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = undoSetup({ args: ['--undo', '--target', dir, ...words], track, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
/** Every file in the project with its text, without the ones `skip` names by their start. */
function files(...skip: string[]) {
  const names = (fs.readdirSync(dir, { recursive: true }) as string[]).map((n) => n.split(path.sep).join('/'));
  return Object.fromEntries(names.filter((n) => fs.statSync(at(n)).isFile() && !skip.some((s) => n.startsWith(s))).sort().map((n) => [n, read(n)]));
}
const project = () => files('.gitignore', 'scripts/.queue/');

describe('setup --undo --apply gives the project back as it was', () => {
  it('a project with nothing in it: every file setup wrote is gone, and .gitignore keeps its lines', () => {
    put('src/a.ts', 'export {};\n');
    const before = project();
    setup();
    expect(Object.keys(project()).length).toBeGreaterThan(4);
    const r = undo('--apply');
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(project()).toEqual(before);
    expect(has('.claude')).toBe(false);
    expect(read('.gitignore')).toContain('scripts/.queue/');
    expect(r.out).toContain('claude plugin uninstall ravenseat@ravenseat');
    expect(r.out).toContain('Nothing was committed');
  });

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('shared files that were there come back byte for byte (%s)', (_name, nl) => {
    put('CLAUDE.md', ['# My rules', '', 'No final newline'].join(nl));
    put('AGENTS.md', `Be kind.${nl}`);
    put(SETTINGS, ['{', '    "permissions": { "allow": ["Bash(ls:*)"], "deny": ["Read(secret)"] },', '    "model": "opus"', '}'].join(nl));
    const before = project();
    setup();
    expect(read('CLAUDE.md')).toContain('@CLAUDE.queue.md');
    expect(read(SETTINGS)).toContain('autoCompactWindow');
    expect(undo('--apply').code).toBe(0);
    expect(project()).toEqual(before);
  });

  it('a second setup that added a setting: the settings file setup made is still removed', () => {
    setup();
    // As an older version left it: without the setting, and with no word of it in the record.
    const { autoCompactWindow, ...older } = JSON.parse(read(SETTINGS));
    expect(autoCompactWindow).toBeDefined();
    const record = JSON.parse(read('scripts/.queue/setup.json'));
    record.written.shared = record.written.shared.filter((n: string) => n !== 'autoCompactWindow');
    delete record.added.shared.autoCompactWindow;
    put('scripts/.queue/setup.json', JSON.stringify(record));
    put(SETTINGS, `${JSON.stringify(older, null, 2)}\n`);
    setup();
    expect(read(SETTINGS)).toContain('autoCompactWindow');
    expect(undo('--apply').code).toBe(0);
    expect(has(SETTINGS)).toBe(false);
  });

  it('AGENTS.md and no CLAUDE.md: the CLAUDE.md setup made is removed', () => {
    put('AGENTS.md', 'Be kind.\n');
    setup();
    expect(read('CLAUDE.md')).toBe('@AGENTS.md\n@CLAUDE.queue.md\n');
    undo('--apply');
    expect(has('CLAUDE.md')).toBe(false);
  });

  it('the personal files, the workflows and the .ravenseat layout too', () => {
    put(LOCAL, '{\n  "permissions": {\n    "allow": [\n      "Bash(mine:*)"\n    ]\n  }\n}\n');
    const before = project();
    setup({ claudeMd: 'local', settings: 'local', ci: true, root: '.ravenseat' });
    expect(read('CLAUDE.local.md')).toContain('@.ravenseat/CLAUDE.queue.md');
    expect(has('.github/workflows/ravenseat-gates.yml')).toBe(true);
    const r = undo('--apply');
    expect(r.code).toBe(0);
    expect(files('.gitignore', '.ravenseat/data/')).toEqual(before);
    expect(r.out).toContain('ravenseat setup --root .ravenseat');
  });

  it('the mode that ravenseat init wrote in queue.config.json is no change of yours', () => {
    setup();
    const written = read('queue.config.json');
    put('queue.config.json', LITE.setModeText(written, 'lite'));
    expect(read('queue.config.json')).not.toBe(written);
    undo('--apply');
    expect(has('queue.config.json')).toBe(false);
  });
});

describe('what is yours is kept and named', () => {
  it('a file you changed, a setting you changed, and one that was there before setup', () => {
    put(SETTINGS, '{\n  "autoCompactWindow": 300000,\n  "env": {\n    "MINE": "1"\n  }\n}\n');
    setup();
    put('CLAUDE.queue.md', `${read('CLAUDE.queue.md')}\nMy own rule.\n`);
    const settings = JSON.parse(read(SETTINGS));
    settings.worktree.baseRef = 'mine';
    settings.permissions.deny.push('Read(mine)');
    put(SETTINGS, JSON.stringify(settings, null, 2));
    const r = undo('--apply');
    expect(r.code).toBe(0);
    expect(read('CLAUDE.queue.md')).toContain('My own rule.');
    expect(JSON.parse(read(SETTINGS))).toEqual({
      autoCompactWindow: settings.autoCompactWindow,
      env: { MINE: '1' },
      worktree: { baseRef: 'mine' },
      permissions: { deny: ['Read(mine)'] },
    });
    expect(r.out).toContain('CLAUDE.queue.md: you changed it');
    expect(r.out).toContain('.claude/settings.json: worktree.baseRef: you changed it');
    expect(r.out).toContain('.claude/settings.json: autoCompactWindow: setup has no record that it added this');
  });

  it('text you added around the import line stays', () => {
    setup();
    put('CLAUDE.md', `# Before\n\n${read('CLAUDE.md')}\n# After\n`);
    undo('--apply');
    expect(read('CLAUDE.md')).toBe('# Before\n\n# After\n');
  });

  it('a queue.config.json you changed stays, and it says that Ravenseat is still active', () => {
    setup();
    put('queue.config.json', read('queue.config.json').replace(/"projectName": *"[^"]*"/, '"projectName": "changed by me"'));
    const r = undo('--apply');
    expect(read('queue.config.json')).toContain('changed by me');
    expect(r.out).toContain('queue.config.json: you changed it');
    expect(r.out).toContain('Ravenseat stays active');
  });

  it('files from a setup with no record of its text are kept', () => {
    setup();
    fs.rmSync(at('scripts/.queue/setup-base'), { recursive: true });
    const r = undo('--apply');
    expect(has('CLAUDE.queue.md')).toBe(true);
    expect(r.out).toContain('CLAUDE.queue.md: setup has no record of what it wrote here');
  });

  it('the queue, the plans and the history are still there', () => {
    setup();
    const data = { 'scripts/.queue/queue.json': '{"tasks":[{"id":"A","status":"approved"}]}', 'scripts/.queue/plans.json': '{"plans":[]}', 'scripts/.queue/changelog.jsonl': '{"n":1}\n' };
    for (const [rel, text] of Object.entries(data)) put(rel, text);
    const r = undo('--apply');
    expect(r.code).toBe(0);
    expect(r.out).toContain('scripts/.queue/: your queue, plans and history');
    for (const [rel, text] of Object.entries(data)) expect(read(rel)).toBe(text);
  });
});

describe('when it changes nothing', () => {
  it.each([[[]], [['--apply', '--dry']]])('%j only lists', (words) => {
    setup();
    const before = files();
    const r = undo(...(words as string[]));
    expect(r.code).toBe(0);
    expect(r.out).toContain('would remove: CLAUDE.queue.md');
    expect(r.out).toContain('would remove: queue.config.json');
    expect(files()).toEqual(before);
  });

  it.each([
    ['running', { id: 'T-1', status: 'running' }],
    ['picked', { id: 'T-1', status: 'picked' }],
    ['in review with an open attempt', { id: 'T-1', status: 'review', attempts: [{ state: 'running' }] }],
  ])('a task that is %s stops --apply', (_name, task) => {
    setup();
    put('scripts/.queue/queue.json', JSON.stringify({ tasks: [task, { id: 'T-2', status: 'merged' }] }));
    const before = files();
    const r = undo('--apply');
    expect(r.code).toBe(1);
    expect(r.err).toBe('Tasks are running: T-1. Let them finish, or stop them first. Nothing was changed.');
    expect(files()).toEqual(before);
    expect(undo().code).toBe(0);
  });

  it('a queue that cannot be read stops --apply too', () => {
    setup();
    put('scripts/.queue/queue.json', '{ half');
    const r = undo('--apply');
    expect(r.code).toBe(1);
    expect(r.err).toContain('it is not known whether a task runs');
    expect(has('CLAUDE.queue.md')).toBe(true);
  });

  it('it is refused in the working folder of a task', () => {
    setup();
    const before = files();
    const r = run('C:/p/.claude/worktrees/agent-1', '--apply');
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot be run from the working folder of a task');
    expect(files()).toEqual(before);
  });

  it('no Ravenseat in this folder: it says so, exit 1', () => {
    put(SETTINGS, '{ "autoCompactWindow": 1 }');
    const before = files();
    const r = undo('--apply');
    expect(r.code).toBe(1);
    expect(r.err).toBe(`There is no Ravenseat in ${dir}, so there is nothing to undo.`);
    expect(files()).toEqual(before);
  });

  it.each([['--overwrite'], ['stray']])('%s next to --undo is a usage error', (word) => {
    setup();
    const before = files();
    expect(undo('--apply', word).code).toBe(2);
    expect(files()).toEqual(before);
  });
});

describe('failures, and running it again', () => {
  it('a settings.json that does not parse: named, not changed, the rest goes on, and a second run finishes', () => {
    put('src/a.ts', '');
    const before = project();
    setup();
    const good = read(SETTINGS);
    put(SETTINGS, '{ broken');
    const r = undo('--apply');
    expect(r.code).toBe(1);
    expect(r.err).toContain('NOT DONE: .claude/settings.json: does not parse');
    expect(read(SETTINGS)).toBe('{ broken');
    expect(has('CLAUDE.md')).toBe(false);
    expect(has('CLAUDE.queue.md')).toBe(false);
    expect(has('queue.config.json')).toBe(true);
    put(SETTINGS, good);
    expect(undo('--apply').code).toBe(0);
    expect(project()).toEqual(before);
  });

  it('stopped half way: the next run finishes, also with a data folder of its own', () => {
    put('CLAUDE.md', '# Mine');
    const before = files('.gitignore', '.data/');
    setup({ dataFolder: '.data/q' });
    // A run that stopped after the settings and the first files: what it does last is still there.
    fs.rmSync(at(SETTINGS));
    fs.rmSync(at('CLAUDE.queue.md'));
    const r = undo('--apply');
    expect(r.code).toBe(0);
    expect(files('.gitignore', '.data/')).toEqual(before);
    expect(r.out).toContain('ravenseat setup --data-folder .data/q');
  });

  it('a second undo says there is nothing to take away', () => {
    setup();
    undo('--apply');
    const before = files();
    const r = undo('--apply');
    expect(r.code).toBe(0);
    expect(r.out).toContain('There is nothing to take away');
    expect(files()).toEqual(before);
  });

  it('setup after an undo works as the first time', () => {
    setup();
    const first = project();
    undo('--apply');
    const log = setup();
    expect(log.copied).toContain('CLAUDE.queue.md');
    expect(project()).toEqual(first);
  });
});
