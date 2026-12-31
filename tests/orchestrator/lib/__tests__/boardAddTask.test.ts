// @vitest-environment jsdom
/* e2e-ok: the page's forms against one real board and the real queue commands: the checks, the log and Undo are theirs */
// =============================================================
// boardAddTask.test.ts: a task made or edited on the board has its files and what it waits on (CORE-BOARD-1).
//
// The whole page runs in jsdom and its calls go to one real board on a temporary queue, so each case is what the owner
// does (type, press the button) and what queue.json has afterwards. The parts of the form are in queueBoardEco.test.ts,
// the rules in queueTaskEdit.test.ts.
// =============================================================
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startBoard, type Board } from './helpers/startBoard';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { mountBoard, resetBoardWindow } from './boardClient';

const request = globalThis.fetch;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-board-add-'));
const folder = path.join(root, 'q');
let board: Board;

const task = (id: string, title: string, more: object = {}) => ({ id, title, domain: 'ui', class: 'K', mission: 'Do it.', status: 'waiting', ...more });
const TASKS = [
  task('W-1', 'The first', { owned_files: ['src/a.js'] }),
  task('W-2', 'The second', { depends_on: ['W-1'] }),
  task('W-3', 'The third'),
];
const queueText = () => fs.readFileSync(path.join(folder, 'queue.json'), 'utf8');
const stored = (id: string) => JSON.parse(queueText()).tasks.find((o: { id: string }) => o.id === id);

beforeAll(async () => {
  copyRepo(root, { files: { 'src/a.js': 'a\n', 'src/b.js': 'b\n', '.gitignore': 'q/\n' } });
  const config = path.join(root, 'queue.config.json');
  fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }));
  seedQueue(folder);
  const env = cleanEnvNoGit({ QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), DISABLE_UPDATES: '1' });
  board = await startBoard(root, env);
}, 60_000);
afterAll(async () => {
  await board?.stop();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
beforeEach(() => resetBoardWindow());

/** The page on a queue with these tasks; every call it makes goes to the real board. */
async function page(tasks: object[]) {
  seedQueue(folder, { tasks });
  await mountBoard({
    before: () => {
      sessionStorage.setItem('queue-board-key', board.key);
      window.fetch = ((url: string, init: RequestInit = {}) =>
        request(`${board.base}${url}`, { method: init.method, body: init.body, headers: { ...(init.headers as object), origin: board.base } })) as typeof fetch;
    },
  });
}
/** Waits for what `look` gives; the error names it. The first write of a board also reads the process list, which can be slow. */
async function until<T>(what: string, look: () => T): Promise<NonNullable<T>> {
  for (const end = Date.now() + 80_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
    const x = look();
    if (x) return x;
  }
  throw new Error(`${what} did not come; the page says: ${document.getElementById('message')?.textContent} ${$('.add-task-error, #edit-error')?.textContent}`);
}
const $ = (css: string) => document.querySelector<HTMLInputElement>(css);
const press = (text: string, within = 'body') => [...$(within)!.querySelectorAll('button')].find((b) => b.textContent === text)!.click();
function type(css: string, value: string) {
  $(css)!.value = value;
  $(css)!.dispatchEvent(new Event('input', { bubbles: true }));
}
const key = (css: string, name: string) => $(css)!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
const send = (css: string) => $(css)!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

async function openAdd() {
  await until('the board', () => $('[data-id="W-1"]'));
  $('#add-task-button')!.click();
}
async function openEdit() {
  (await until('the card', () => $('[data-id="W-1"]'))).click();
  await until('Edit', () => [...document.querySelectorAll('.actions button')].find((b) => b.textContent === 'Edit'));
  press('Edit', '.actions');
}

describe('Add task', () => {
  it('a task with two files and one task it waits on has both in the queue', async () => {
    await page(TASKS);
    await openAdd();
    type('#add-task-title', 'Fix the login page');
    type('#add-task-files', 'src/a.js\nsrc/b.js\n');
    // Esc empties the search and leaves the form open.
    type('#add-task-waits', 'first');
    key('#add-task-waits', 'Escape');
    expect($('#add-task-waits')!.value).toBe('');
    type('#add-task-waits', 'THIRD');
    press('W-3 The third', '.add-task');
    send('.add-task-form');
    const made = await until('the new task', () => stored('FIX-THE-LOGIN-PAGE'));
    expect(made).toMatchObject({ status: 'waiting', owned_files: ['src/a.js', 'src/b.js'], depends_on: ['W-3'] });
  }, 100_000);

  it.each([
    ['a path outside the project', { files: '../outside.js' }, 'files', '../outside.js is not a path inside the project'],
    ['an unknown task', { waits: 'NO-SUCH' }, 'waits', 'no task in the queue has the id NO-SUCH'],
    ['itself', { waits: 'ROUND' }, 'waits', 'depends_on would create a cycle: ROUND -> ROUND'],
  ])('%s is refused in the form, and nothing is written', async (_what, field, bad, reason) => {
    await page(TASKS);
    await openAdd();
    const before = queueText();
    type('#add-task-title', 'Round');
    for (const [name, value] of Object.entries(field)) type(`#add-task-${name}`, value);
    send('.add-task-form');
    const line = await until('the reason', () => $('.add-task-error li'));
    expect(line.textContent).toContain(reason);
    expect(line.textContent).not.toContain('QUEUE RULES');
    const control = $(`#add-task-${bad}`)!;
    expect(control.getAttribute('aria-invalid')).toBe('true');
    expect(control.getAttribute('aria-describedby')).toContain('add-task-error');
    expect(document.activeElement).toBe(control);
    expect(control.value).toBe(Object.values(field)[0]);
    expect(queueText()).toBe(before);
  }, 100_000);
});

describe('Edit', () => {
  it('changes title, files and waits on of a waiting task, and Undo takes it back', async () => {
    await page(TASKS);
    await openEdit();
    type('#edit-title', 'The first, renamed');
    type('#edit-files', 'src/b.js');
    type('#edit-waits', 'w-3');
    key('#edit-waits', 'Enter');
    send('.task-edit');
    await until('the edit', () => stored('W-1').title === 'The first, renamed');
    expect(stored('W-1')).toMatchObject({ owned_files: ['src/b.js'], depends_on: ['W-3'] });
    await until('Undo', () => $('#undo-message button'));
    press('Undo', '#undo-message');
    await until('the undo', () => stored('W-1').title === 'The first');
    expect(stored('W-1')).toMatchObject({ owned_files: ['src/a.js'], depends_on: [] });
  }, 100_000);

  it.each([
    ['a path outside the project', { files: 'C:/other/x.js' }, 'files', 'C:/other/x.js is not a path inside the project'],
    ['an unknown task', { waits: 'NO-SUCH' }, 'waits', 'no task in the queue has the id NO-SUCH'],
    ['a ring', { waits: 'W-2' }, 'waits', 'depends_on would create a cycle'],
  ])('%s is refused in the form, and nothing is written', async (_what, field, bad, reason) => {
    await page(TASKS);
    await openEdit();
    const before = queueText();
    for (const [name, value] of Object.entries(field)) type(`#edit-${name}`, value);
    send('.task-edit');
    const error = await until('the reason', () => $('#edit-error'));
    expect(error.textContent).toContain(reason);
    expect($(`#edit-${bad}`)!.getAttribute('aria-invalid')).toBe('true');
    expect($(`#edit-${bad}`)!.getAttribute('aria-describedby')).toContain('edit-error');
    expect($('.task-edit')!.textContent! + $('#edit-files')!.value).toContain(Object.values(field)[0]);
    expect(queueText()).toBe(before);
  }, 100_000);

  it('files someone else added meanwhile are not dropped: the form says so, keeps the text, and the next save goes', async () => {
    await page(TASKS);
    await openEdit();
    type('#edit-files', 'src/b.js');
    seedQueue(folder, { tasks: [{ ...TASKS[0], owned_files: ['src/a.js', 'src/new.js'] }, ...TASKS.slice(1)] });
    send('.task-edit');
    const error = await until('the reason', () => $('#edit-error'));
    expect(error.textContent).toBe('The queue has changed since you opened the task. Look at it again.\nFiles now: src/a.js, src/new.js');
    expect($('#edit-files')!.value).toBe('src/b.js');
    expect(stored('W-1').owned_files).toEqual(['src/a.js', 'src/new.js']);
    send('.task-edit');
    await until('the second save', () => stored('W-1').owned_files.join() === 'src/b.js');
  }, 100_000);
});

describe('the empty board', () => {
  it('names the Add task button first, then the chat and the command, and the button opens the form', async () => {
    await page([]);
    const step = await until('the card', () => $('.onboarding li'));
    expect(step.textContent).toBe('Add work: Add task, or say "add to the queue" in Claude Code (or ravenseat add --file task.json).');
    press('Add task', '.onboarding');
    expect(document.activeElement?.id).toBe('add-task-title');
  }, 100_000);
});
