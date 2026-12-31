// ECO-6 (owner 17.12): board quick wins, unit level (no process, no server, no DOM).
//   - Add task (board/addtask.js): a small form (title, description, optional project) that writes through the plan's
//     Add to queue action (POST /api/plan-to-task without a plan): empty, saving, error and done states.
//   - Editor links (board/editorlink.js): board.editor off (default), vscode, cursor or zed; a file:line becomes a link of
//     that editor's scheme, plain text with off.
//   - Headless start (lib/headlessOpen.js): WSL, a container, Codespaces or SSH print the plain link, no browser start.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { planToTaskCall, planEditRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/planEdits.mjs';
import { taskRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const require_ = createRequire(import.meta.url);
const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const LINK: Any = require_(path.join(ORCH, 'queue-board', 'board', 'editorlink.js'));
const HEADLESS: Any = require_(path.join(ORCH, 'lib', 'headlessOpen.js'));
const addTaskJs = fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'addtask.js'), 'utf8');
const boardMjs = fs.readFileSync(path.join(ORCH, 'queue-board.mjs'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ORCH, 'queue-board', 'index.html'), 'utf8');

/** board/addtask.js's window.QueueAddTask, loaded the way the page loads it (without a document it adds no button). */
function addTask(): Any {
  const w: Any = {};
  new Function('window', addTaskJs)(w);
  return w.QueueAddTask;
}

const T = addTask();
const typed = (f: Any, field: Any) => f.input({ title: '', description: '', project: '', ...field });

describe('Add task (board/addtask.js)', () => {
  it('starts empty: Add is off and says why', () => {
    const f = T.flow({ post: vi.fn() });
    expect(f.state().phase).toBe('empty');
    expect(T.view(f.state())).toMatchObject({ addDisabled: true, addText: 'Add task', hint: 'Write a title first.', locked: false });
    typed(f, { title: 'A task' });
    expect(f.state().phase).toBe('ready');
    expect(T.view(f.state())).toMatchObject({ addDisabled: false, hint: '' });
  });

  it('adds through the plan dialog action: a dry run first, then the save with its queue version', async () => {
    const post = vi.fn(async (_p: string, b: Any) =>
      b.dry ? { ok: true, dry: true, can: true, changed: '2026-12-18T10:00:00.000Z', error: [] } : { ok: true, id: 'FIX-THE-LOGIN', message: 'Added FIX-THE-LOGIN as a proposed task.' },
    );
    const done = vi.fn();
    const f = T.flow({ post, done, ids: () => ['OTHER-1'] });
    typed(f, { title: 'Fix the login', description: 'The login form loses the email.', project: 'auth' });
    const answer = await f.submit();
    expect(answer.ok).toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
    const [p1, b1] = post.mock.calls[0];
    const [p2, b2] = post.mock.calls[1];
    expect(p1).toBe('/api/plan-to-task');
    expect(p2).toBe('/api/plan-to-task');
    expect(b1).toMatchObject({
      plan: null,
      dry: true,
      form: { id: 'FIX-THE-LOGIN', title: 'Fix the login', class: 'K', domain: 'auth', project: 'auth', mission: 'The login form loses the email.' },
    });
    expect(b2).toMatchObject({ plan: null, expect: '2026-12-18T10:00:00.000Z', form: { id: 'FIX-THE-LOGIN' } });
    expect(b2.dry).toBeUndefined();
    expect(done).toHaveBeenCalledWith(answer);
    expect(f.state().phase).toBe('done');
    // Without a description the title is the mission; without a project the domain is general.
    expect(T.body({ title: 'Only a title' }).form).toMatchObject({ mission: 'Only a title', domain: 'general' });
    expect(T.body({ title: 'Only a title' }).form.project).toBeUndefined();
  });

  it('shows the saving state while the server works', async () => {
    let release: (x: Any) => void = () => {};
    const seen: string[] = [];
    const f = T.flow({ post: vi.fn(() => new Promise((r) => (release = r))), changed: () => seen.push(f.state().phase) });
    typed(f, { title: 'A task' });
    const running = f.submit();
    expect(f.state().phase).toBe('saving');
    expect(T.view(f.state())).toEqual({ locked: true, busy: true, addDisabled: true, addText: 'Adding …', hint: 'Checking and adding the task …', error: [] });
    // A second click while it saves sends nothing.
    expect(await f.submit()).toBeNull();
    release({ can: false, error: ['stop'] });
    await running;
    expect(seen).toEqual(['ready', 'saving', 'error']);
  });

  it('a refused dry run and a failed save are error states that keep the fields', async () => {
    const refused = T.flow({ post: vi.fn(async () => ({ ok: true, dry: true, can: false, error: ['Domain: one short word'] })) });
    typed(refused, { title: 'A task' });
    expect(await refused.submit()).toBeNull();
    expect(refused.state()).toMatchObject({ phase: 'error', error: ['Domain: one short word'], field: { title: 'A task' } });
    expect(T.view(refused.state())).toMatchObject({ error: ['Domain: one short word'], addDisabled: false });

    const outdated = Object.assign(new Error('changed'), { answer: { outdated: true } });
    const failing = T.flow({
      post: vi.fn(async (_p: string, b: Any) => {
        if (b.dry) return { can: true, changed: 'v1', error: [] };
        throw outdated;
      }),
    });
    typed(failing, { title: 'A task' });
    await failing.submit();
    expect(failing.state().phase).toBe('error');
    expect(failing.state().error[0]).toContain('queue changed');

    const offline = T.flow({ post: vi.fn(async () => Promise.reject(new Error('The board does not answer.'))) });
    typed(offline, { title: 'A task' });
    await offline.submit();
    expect(offline.state().error).toEqual(['The board does not answer.']);
    // Typing again clears the error.
    typed(offline, { title: 'A task again' });
    expect(offline.state()).toMatchObject({ phase: 'ready', error: [] });
  });

  it('a local error never reaches the server, and a taken id is replaced by the next free one', async () => {
    const post = vi.fn();
    const f = T.flow({ post });
    typed(f, { title: 'A task', project: 'two words' });
    await f.submit();
    expect(post).not.toHaveBeenCalled();
    expect(f.state().error.join(' ')).toContain('Project');
    const empty = T.flow({ post });
    await empty.submit();
    expect(empty.state()).toMatchObject({ phase: 'empty', error: ['Title is missing.'] });

    const seen: string[] = [];
    const again = T.flow({
      post: vi.fn(async (_p: string, b: Any) => {
        seen.push(b.form.id);
        if (b.dry && b.form.id === 'A-TASK') return { can: false, error: ['Nothing added: A-TASK: id A-TASK already exists'] };
        return b.dry ? { can: true, changed: 'v1', error: [] } : { ok: true };
      }),
    });
    typed(again, { title: 'A task' });
    await again.submit();
    expect(seen).toEqual(['A-TASK', 'A-TASK-2', 'A-TASK-2']);
    expect(T.suggestId('', [])).toBe('TASK-1');
    expect(T.suggestId('Fix it', ['FIX-IT'])).toBe('FIX-IT-2');
    expect(T.projectList(['board', 'auth', 'board', null])).toEqual(['auth', 'board']);
  });

  it('Enter on an empty title shows the error alone, not the hint as well', async () => {
    const f = T.flow({ post: vi.fn() });
    await f.submit();
    const v = T.view(f.state());
    expect(v.error).toEqual(['Title is missing.']);
    expect(v.hint).toBe('');
  });

  it('keeps the focus in the dialog: the hint while saving, the title after a failed save', async () => {
    expect(T.focusAfter('ready', 'saving')).toBe('hint');
    expect(T.focusAfter('saving', 'error')).toBe('title');
    expect(T.focusAfter('saving', 'done')).toBeNull();
    expect(T.focusAfter('ready', 'ready')).toBeNull();
    expect(T.focusAfter(null, 'empty')).toBeNull();

    // The form itself on a small fake document: who has the focus after each step.
    const doc: Any = { activeElement: null };
    doc.createElement = (tag: string) => {
      const e: Any = { tagName: tag.toUpperCase(), attrs: {}, children: [], on: {}, value: '', disabled: false, hidden: false, textContent: '' };
      e.setAttribute = (k: string, v: string) => (e.attrs[k] = v);
      e.addEventListener = (k: string, fn: Any) => (e.on[k] = fn);
      e.append = (...c: Any[]) => e.children.push(...c);
      e.replaceChildren = (...c: Any[]) => (e.children = c);
      e.focus = () => {
        if (!e.disabled) doc.activeElement = e;
      };
      return e;
    };
    let release: (x: Any) => void = () => {};
    const form = T.create({ document: doc, post: vi.fn(() => new Promise((r) => (release = r))) });
    form.title.value = 'A task';
    form.title.focus();
    const running = form.submit();
    expect(form.state().phase).toBe('saving');
    expect(form.title.disabled).toBe(true);
    expect(doc.activeElement?.className).toContain('add-task-hint');
    release(Promise.reject(new Error('The board does not answer.')));
    await running;
    expect(form.state().phase).toBe('error');
    expect(form.title.disabled).toBe(false);
    expect(doc.activeElement).toBe(form.title);
  });

  it('the editor link has its own style: primary colour, underline and the focus ring', () => {
    const css = fs.readFileSync(path.join(ORCH, 'queue-board', 'board.css'), 'utf8');
    const rule = /\.editor-link \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('color: var(--color-primary)');
    expect(rule).toContain('text-decoration: underline');
    expect(css).toMatch(/\.editor-link:focus-visible \{[^}]*outline: var\(--focus\)/);
  });

  it('the board loads it and puts the button after the search and Filter', () => {
    expect(indexHtml).toMatch(/<script src="\/board\/addtask\.js" defer><\/script>/);
    expect(boardMjs).toContain("'addtask.js',");
    expect(addTaskJs).toContain("doc.getElementById('search-filter')");
    expect(addTaskJs).toContain('anchor.after(button)');
  });
});

describe('the server action without a plan (api/planEdits.mjs)', () => {
  const FORM = { id: 'FIX-1', title: 'Fix it', class: 'K', domain: 'auth', project: 'auth', mission: 'Fix it.', files: '' };

  it('is the same add call, without --plan and --proposed (a waiting task), with the project', () => {
    const c = planToTaskCall({ plan: null, form: FORM, dry: true });
    expect(c.error).toEqual([]);
    expect(c.task).toMatchObject({ id: 'FIX-1', project: 'auth', domain: 'auth' });
    const args = c.args('/tmp/x.json');
    expect(args).not.toContain('--plan');
    expect(args).not.toContain('--proposed');
    expect(args).not.toContain('--approved');
    expect(args).toContain('--dry');
    // The plan dialog keeps its proposal.
    expect(planToTaskCall({ plan: 'PL-GAP', form: FORM, dry: true }).args('f')).toEqual(expect.arrayContaining(['--plan', 'PL-GAP', '--proposed']));
    expect(planToTaskCall({ plan: 'nope', form: FORM, dry: true }).error).toContain('invalid plan entry');
    expect(planToTaskCall({ form: { ...FORM, project: 'two words' }, dry: true }).error.join(' ')).toContain('Project');
  });

  it('works with the Plans room off, and the answer names no plan', async () => {
    const ctx: Any = {
      FEATURES: { plans: false },
      tmpDir: () => os.tmpdir(),
      clearQuick: () => {},
      queueJson: async () => ({ ok: true, code: 0, out: '', data: { ok: true, added: [{ id: 'FIX-1', status: 'waiting' }] } }),
    };
    const a = await planEditRoutes(ctx).planToTask({ form: FORM, expect: '2026-12-18T10:00:00.000Z' });
    expect(a.status).toBe(200);
    expect(a.answer).toMatchObject({ ok: true, id: 'FIX-1', plan: null, status: 'waiting' });
    expect(a.answer.message).toBe('Added FIX-1; it waits in the queue.');
    expect((await planEditRoutes(ctx).planToTask({ plan: 'PL-GAP', form: FORM, dry: true })).status).toBe(403);
  });
});

describe('saving the Edit form while the queue changes (api/tasks.mjs)', () => {
  const task = (more: object = {}) => ({ id: 'A', title: 'Task A', domain: 'd', class: 'K', mission: 'm', status: 'waiting', owned_files: ['a.js'], depends_on: [], ...more });
  const START = { title: 'Task A', owned_files: ['a.js'], depends_on: [] };
  /** A save where the first `refused` calls find a newer queue; `after`: the task as it is then. */
  async function save(refused: number, after: object, more: object = {}) {
    const stamps: Any[] = [];
    let reads = 0;
    const queueNow = () => ({ changed: `2026-12-18T10:0${reads}:00.000Z`, projects: {}, tasks: [reads++ ? after : task()] });
    const queueJson = async (args: string[]) => {
      stamps.push(args[args.indexOf('--expect-changed') + 1]);
      return stamps.length <= refused ? { ok: false, code: 6, out: '', data: { ok: false, outdated: true } } : { ok: true, code: 0, out: '', data: { ok: true, log: 7 } };
    };
    const body = { type: 'edit', id: 'A', form: { owned_files: 'a.js\nb.js' }, start: START, ...more };
    const { status, answer } = await taskRoutes({ queueJson, clearQuick: () => {} } as Any).taskEdit(body, queueNow);
    return { status, answer: answer as Any, stamps };
  }
  const [FIRST, SECOND] = ['2026-12-18T10:00:00.000Z', '2026-12-18T10:01:00.000Z'];

  it('a write to another task does not refuse the save: it is sent once more, with the new stamp', async () => {
    expect(await save(1, task())).toEqual({ status: 200, answer: { ok: true, log: 7 }, stamps: [FIRST, SECOND] });
  });

  it('it is not sent again when the task itself changed or started, twice in a row, or with a stamp of the caller', async () => {
    expect(await save(1, task({ owned_files: ['a.js', 'c.js'] }))).toMatchObject({ status: 409, answer: { outdated: true, now: { owned_files: ['a.js', 'c.js'] } }, stamps: [FIRST] });
    expect(await save(1, task({ status: 'running' }))).toMatchObject({ status: 400, stamps: [FIRST] });
    expect(await save(2, task())).toMatchObject({ status: 409, answer: { outdated: true }, stamps: [FIRST, SECOND] });
    expect(await save(1, task(), { expect: FIRST })).toMatchObject({ status: 409, answer: { outdated: true }, stamps: [FIRST] });
  });
});

describe('editor links (board/editorlink.js)', () => {
  it('builds the vscode, cursor and zed links from the project root', () => {
    expect(LINK.editorUrl('vscode', 'C:\\work\\repo', 'src/a.js', 12)).toBe('vscode://file/C:/work/repo/src/a.js:12');
    expect(LINK.editorUrl('cursor', '/home/me/repo/', 'src/a.js', 3)).toBe('cursor://file/home/me/repo/src/a.js:3');
    expect(LINK.editorUrl('zed', '/home/me/repo', 'docs/my file.md', null)).toBe('zed://file/home/me/repo/docs/my%20file.md');
    expect(LINK.editorUrl('vscode', '/r', 'a#b?.js', 1)).toBe('vscode://file/r/a%23b%3F.js:1');
  });

  it('is off by default and keeps a path out of the project plain', () => {
    expect(LINK.editorName(undefined)).toBe('off');
    expect(LINK.editorName('emacs')).toBe('off');
    expect(LINK.editorUrl('off', '/r', 'src/a.js', 1)).toBeNull();
    expect(LINK.editorUrl('vscode', '/r', '../etc/passwd', 1)).toBeNull();
    expect(LINK.editorUrl('vscode', '/r', '/etc/passwd', 1)).toBeNull();
    expect(LINK.editorUrl('vscode', '/r', '/r/src/a.js', 1)).toBe('vscode://file/r/src/a.js:1');
    expect(LINK.editorUrl('vscode', '', 'src/a.js', 1)).toBeNull();
  });

  it('splits file:line', () => {
    expect(LINK.splitFileLine('src/a.js:12')).toEqual({ file: 'src/a.js', line: 12 });
    expect(LINK.splitFileLine('src/a.js:12:4')).toEqual({ file: 'src/a.js', line: 12 });
    expect(LINK.splitFileLine('src/a.js')).toEqual({ file: 'src/a.js', line: null });
    expect(LINK.splitFileLine('C:/r/a.js:7')).toEqual({ file: 'C:/r/a.js', line: 7 });
  });

  it('a finding file:line or an owned file is a link of the editor scheme, plain text with off', () => {
    for (const editor of ['vscode', 'cursor', 'zed'])
      expect(LINK.link('src/a.js:12', { editor, root: '/home/me/repo' })).toEqual({
        href: `${editor}://file/home/me/repo/src/a.js:12`,
        title: `Open in ${{ vscode: 'VS Code', cursor: 'Cursor', zed: 'Zed' }[editor]}`,
      });
    expect(LINK.link('plugin/x.js', { editor: 'zed', root: 'C:/repo' })?.href).toBe('zed://file/C:/repo/plugin/x.js');
    expect(LINK.link('src/a.js:12', { editor: 'off', root: '/home/me/repo' })).toBeNull();
    expect(LINK.link('src/a.js:12', { root: '/home/me/repo' })).toBeNull();
  });

  it('code() wraps the <code> in the link, and draws the plain <code> with off', () => {
    const made: Any[] = [];
    const doc: Any = {
      createElement: (tag: string) => {
        const e: Any = { tagName: tag.toUpperCase(), children: [] as Any[], attrs: {} as Record<string, string> };
        e.setAttribute = (k: string, v: string) => (e.attrs[k] = v);
        e.append = (c: Any) => e.children.push(c);
        made.push(e);
        return e;
      },
    };
    const a = LINK.code('src/a.js:12', { editor: 'vscode', root: '/r', document: doc });
    expect(a.tagName).toBe('A');
    expect(a.attrs.href).toBe('vscode://file/r/src/a.js:12');
    expect(a.children[0]).toMatchObject({ tagName: 'CODE', textContent: 'src/a.js:12' });
    const plain = LINK.code('src/a.js:12', { editor: 'off', root: '/r', document: doc });
    expect(plain).toMatchObject({ tagName: 'CODE', textContent: 'src/a.js:12' });
  });

  it('the board serves it before the panel and answers the setting behind the key', () => {
    expect(boardMjs).toMatch(/'editorlink\.js',\r?\n\s*'panel\.js',/);
    expect(indexHtml).toMatch(/<script src="\/board\/editorlink\.js" defer><\/script>\r?\n\s*<script src="\/board\/panel\.js" defer><\/script>/);
    expect(boardMjs).toContain("filePath === '/api/editor'");
    expect(boardMjs).toContain('EDITOR_LINK.editorName(KK.config({ fresh: true }).board?.editor)');
  });
});

describe('headless start (lib/headlessOpen.js)', () => {
  const none = () => false;

  it('WSL, Codespaces, a dev container, SSH and Docker mean no browser start', () => {
    expect(HEADLESS.headlessReason({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, platform: 'linux', exists: none })).toBe('WSL');
    expect(HEADLESS.headlessReason({ env: { CODESPACES: 'true' }, platform: 'linux', exists: none })).toBe('Codespaces');
    expect(HEADLESS.headlessReason({ env: { REMOTE_CONTAINERS: 'true' }, platform: 'linux', exists: none })).toBe('a dev container');
    expect(HEADLESS.headlessReason({ env: { SSH_CONNECTION: '10.0.0.1 5 10.0.0.2 22' }, platform: 'darwin', exists: none })).toBe('an SSH session');
    expect(HEADLESS.headlessReason({ env: {}, platform: 'linux', exists: (p: string) => p === '/.dockerenv' })).toBe('a container');
  });

  it('a desktop, an empty or false sign, and /.dockerenv off Linux start the browser as before', () => {
    expect(HEADLESS.headlessReason({ env: {}, platform: 'win32', exists: () => true })).toBeNull();
    expect(HEADLESS.headlessReason({ env: { CODESPACES: 'false', SSH_CONNECTION: '' }, platform: 'linux', exists: none })).toBeNull();
    expect(
      HEADLESS.headlessReason({
        env: {},
        platform: 'linux',
        exists: () => {
          throw new Error('EACCES');
        },
      }),
    ).toBeNull();
  });

  it('the line is the plain localhost link, never the key', () => {
    const line = HEADLESS.headlessLine('http://127.0.0.1:2000/', 'WSL', 'ravenseat');
    expect(line).toContain('http://127.0.0.1:2000/');
    expect(line).toContain('no browser start in WSL');
    expect(line).not.toContain('#key=');
  });

  it('the board prints that line and skips the browser start when headless (start and board open)', () => {
    expect(boardMjs).toContain('HEADLESS.headlessLine(plainLink(), headless, cli)');
    expect(boardMjs).toContain("if (!KEY_FILE && !headless && !a.includes('--no-open')");
    expect(boardMjs).toMatch(/const headless = HEADLESS\.headlessReason\(\);\s+if \(headless\)/);
  });
});

// cicd-RV91 (ECO-6 review rest, merged from addTaskAria.test.ts by TEST-CONSOLIDATE-1): board/addtask.js. An error is
// tied to its field (aria-invalid and aria-describedby on the error list), and Enter on an empty title shows one
// message, not the hint and the error both. A small fake document, no process, no server.
describe('Add task: an error is tied to its field (cicd-RV91)', () => {
  function fakeDoc(): Any {
    const doc: Any = { activeElement: null };
    doc.createElement = (tag: string) => {
      const e: Any = { tagName: tag.toUpperCase(), attrs: {}, children: [], on: {}, value: '', disabled: false, hidden: false, textContent: '' };
      e.setAttribute = (k: string, v: string) => (e.attrs[k] = v);
      e.removeAttribute = (k: string) => delete e.attrs[k];
      e.addEventListener = (k: string, fn: Any) => (e.on[k] = fn);
      e.append = (...c: Any[]) => e.children.push(...c);
      e.replaceChildren = (...c: Any[]) => (e.children = c);
      e.focus = () => (doc.activeElement = e);
      return e;
    };
    return doc;
  }

  describe('invalidFields', () => {
    it.each([
      [['Title is missing.'], ['title']],
      [['Project: one short word (letters, digits, dot, dash or underscore).'], ['project']],
      [['Not added.\nfiles: ../x is not a path inside the project\nwaits on: no task in the queue has the id X'], ['files', 'waits']],
      [['Nothing added:\n  A: owned_files src/a.js is a hotspot'], ['files']],
      [['Nothing added: depends_on would create a cycle: A -> A'], ['waits']],
      [['The board does not answer.'], []],
      [null, []],
    ])('%j marks %j', (errors, fields) => {
      const bad = T.invalidFields(errors);
      expect(Object.keys(bad).filter((name) => bad[name])).toEqual(fields);
    });
  });

  it('waitsMatches: every word in the id or the title, open tasks only, an id that starts with the text first', () => {
    const tasks = [
      { id: 'UI-1', title: 'Log in page', status: 'waiting' },
      { id: 'LOG-2', title: 'Rotate', status: 'running' },
      { id: 'LOG-3', title: 'Old', status: 'done' },
    ];
    const ids = (text: string, without?: string[]) => T.waitsMatches(tasks, text, without).map((k: Any) => k.id);
    expect(ids('log')).toEqual(['LOG-2', 'UI-1']);
    expect(ids('PAGE log')).toEqual(['UI-1']);
    expect(ids('log', ['LOG-2'])).toEqual(['UI-1']);
    expect(ids('  ')).toEqual([]);
  });

  describe('the form ties an error to its field', () => {
    it('Enter on an empty title: one message (the error), the title invalid and described by the error list', async () => {
      const form = T.create({ document: fakeDoc(), post: vi.fn() });
      await form.submit();
      const v = T.view(form.state());
      expect(v.error).toEqual(['Title is missing.']);
      expect(v.hint).toBe('');
      expect(form.title.attrs['aria-invalid']).toBe('true');
      expect(form.title.attrs['aria-describedby']).toBe('add-task-error');
      expect(form.project.attrs['aria-invalid']).toBeUndefined();
      expect(form.project.attrs['aria-describedby']).toBe('add-task-project-help');
    });

    it('a bad project keeps its help and adds the error list; typing clears the marks again', async () => {
      const form = T.create({ document: fakeDoc(), post: vi.fn() });
      form.title.value = 'A task';
      form.project.value = 'two words';
      await form.submit();
      expect(form.project.attrs['aria-invalid']).toBe('true');
      expect(form.project.attrs['aria-describedby']).toBe('add-task-project-help add-task-error');
      expect(form.title.attrs['aria-invalid']).toBeUndefined();
      form.project.value = 'one';
      form.project.on.input();
      expect(form.project.attrs['aria-invalid']).toBeUndefined();
      expect(form.project.attrs['aria-describedby']).toBe('add-task-project-help');
    });
  });
});
