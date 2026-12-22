/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardPlanToTask.test.ts: "Add to queue" on a plan entry (PC-3, owner 10.12; plan-cleanup-design.md).
//
// What the tests prove:
//   - the CLI: `add --proposed` stores the task as a proposal from the main tree (a plain add stays waiting), `--dry`
//     runs every check and writes nothing, answering with the queue's version, and `--expect-changed` refuses with
//     exit 6 when the queue changed after the preview; --proposed and --approved together are refused,
//   - the route (POST /api/plan-to-task, queue-board/api/planEdits.mjs): the body is checked in words, the call is
//     always `add --plan <id> --proposed` with the task in a temporary file that is removed, dry gives a preview
//     (a refusal is can: false), the save sends --expect-changed and a changed queue is 409 outdated,
//   - the form (plans/read.js, window.QueuePlanToTask): prefilled from the entry, a dialog that needs a preview before
//     "Add to queue", an edit after the preview asks for a new one, the save sends `expect` from the preview, and
//     Escape closes it with focus back where it was; cleanup.js's "Add as task" opens it.
// Everything on disk runs in a temporary folder, never the real project.
// =============================================================
import { describe, it, expect, afterAll, vi } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planToTaskCall, linkProblemLines, planEditRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/planEdits.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
type Any = any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const PLUGIN = path.resolve(ORCH, '..', '..');
const QUEUE = path.join(ORCH, 'queue.mjs');
const readJs = fs.readFileSync(path.join(ORCH, 'queue-board', 'plans', 'read.js'), 'utf8');
const cleanupJs = fs.readFileSync(path.join(ORCH, 'queue-board', 'plans', 'cleanup.js'), 'utf8');
const plansJs = fs.readFileSync(path.join(ORCH, 'queue-board', 'plans', 'plans.js'), 'utf8');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

const FORM = {
  id: 'PLT-1',
  title: 'Close the gap',
  class: 'K',
  domain: 'plans',
  mission: 'Do the thing.\n\nRead also: docs/plan.md',
  files: 'src/a.js, src/b.js',
};

// ---- The CLI: add --proposed, --dry and --expect-changed ----

/** A temporary git repo with a full-mode queue and a plan register with one entry. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-plan-to-task-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-plan-to-task-home-'));
  temporary.push(root, home);
  const data = path.join(root, 'data');
  const configFile = path.join(root, 'queue.config.json');
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: root,
    QUEUE_HOOKS: path.join(PLUGIN, 'hooks', 'hooks.json'),
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    HOME: home,
    USERPROFILE: home,
  };
  delete env.QUEUE_PLAN_SOURCE_ROOT;
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k)) delete env[k];
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe', env });
  g('init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gitignore'), 'data/\n');
  fs.writeFileSync(path.join(root, 'docs', 'plan.md'), '# Plan\n\n## 1. Today\ntext\n');
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// a\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), '// b\n');
  g('add', '.');
  g('commit', '-q', '-m', 'start');
  fs.mkdirSync(data);
  fs.writeFileSync(
    path.join(data, 'queue.json'),
    JSON.stringify({ tasks: [], projects: {}, changed: '2026-12-01T10:00:00.000Z' }),
  );
  fs.writeFileSync(
    path.join(data, 'plans.json'),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id: 'PL-GAP',
          title: 'Close the gap',
          priority: 'later',
          maturity: 'ready',
          sources: [{ path: 'docs/plan.md', role: 'plan' }],
          created: '2026-11-01',
        },
      ],
      archive: {},
      changelog: [],
    }),
  );
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }));
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: root });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  const file = (task: object) => {
    const f = path.join(home, `task-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(f, JSON.stringify(task));
    return f;
  };
  const queueText = () => fs.readFileSync(path.join(data, 'queue.json'), 'utf8');
  const tasks = () => JSON.parse(queueText()).tasks as Any[];
  return { run, file, queueText, tasks };
}

const TASK = {
  id: 'PLT-1',
  title: 'Close the gap',
  class: 'K',
  domain: 'plans',
  mission: 'Do the thing.\n\nRead also: docs/plan.md',
  owned_files: ['src/a.js'],
};
const lastJson = (out: string) => JSON.parse(out.trim().split('\n').filter(Boolean).pop() ?? 'null');

describe('add --proposed, --dry and --expect-changed (cli/tasks.mjs)', () => {
  it('--dry checks everything, writes nothing and answers with the queue version and the status', () => {
    const p = project();
    const before = p.queueText();
    const r = p.run('add', '--file', p.file(TASK), '--plan', 'PL-GAP', '--proposed', '--dry', '--answer-json', '--by', 'theBoard');
    expect(r.code, r.err).toBe(0);
    const a = lastJson(r.out);
    expect(a.ok).toBe(true);
    expect(a.dry).toBe(true);
    expect(a.changed).toBe('2026-12-01T10:00:00.000Z');
    expect(a.added).toEqual([{ id: 'PLT-1', status: 'proposed' }]);
    expect(a.tasks[0]).toMatchObject({ id: 'PLT-1', plan: 'PL-GAP', status: 'proposed', owned_files: ['src/a.js'] });
    expect(p.queueText()).toBe(before);
  });

  it('--dry with a refusal says why and still writes nothing', () => {
    const p = project();
    const before = p.queueText();
    const r = p.run('add', '--file', p.file({ ...TASK, class: 'X' }), '--plan', 'PL-GAP', '--proposed', '--dry', '--answer-json');
    expect(r.code).not.toBe(0);
    expect(`${r.out}${r.err}`).toContain('class must be one of');
    expect(p.queueText()).toBe(before);
  });

  it('--proposed stores a proposal linked to the plan; a plain add stays waiting', () => {
    const p = project();
    const r = p.run('add', '--file', p.file(TASK), '--plan', 'PL-GAP', '--proposed', '--answer-json', '--expect-changed', '2026-12-01T10:00:00.000Z');
    expect(r.code, r.err).toBe(0);
    expect(lastJson(r.out).added).toEqual([{ id: 'PLT-1', status: 'proposed' }]);
    const plain = p.run('add', '--file', p.file({ ...TASK, id: 'PLT-2' }), '--answer-json');
    expect(plain.code, plain.err).toBe(0);
    const stored = p.tasks();
    expect(stored.find((x) => x.id === 'PLT-1')).toMatchObject({ status: 'proposed', plan: 'PL-GAP' });
    expect(stored.find((x) => x.id === 'PLT-2')?.status).toBe('waiting');
  });

  it('--expect-changed older than the queue is refused with exit 6 and nothing is added', () => {
    const p = project();
    const r = p.run('add', '--file', p.file(TASK), '--plan', 'PL-GAP', '--proposed', '--answer-json', '--expect-changed', '2026-11-30T00:00:00.000Z');
    expect(r.code).toBe(6);
    expect(p.tasks()).toEqual([]);
  });

  it('--proposed and --approved together are refused', () => {
    const p = project();
    const r = p.run('add', '--file', p.file(TASK), '--proposed', '--approved');
    expect(r.code).not.toBe(0);
    expect(`${r.out}${r.err}`).toContain('--proposed and --approved');
    expect(p.tasks()).toEqual([]);
  });
});

// ---- The route: POST /api/plan-to-task ----

describe('planToTaskCall (the checked body)', () => {
  it('builds the task and an add call that is always a proposal linked to the plan', () => {
    const c = planToTaskCall({ plan: 'PL-GAP', form: FORM, expect: '2026-12-01T10:00:00.000Z' });
    expect(c.error).toEqual([]);
    expect(c.task).toEqual({ ...TASK, owned_files: ['src/a.js', 'src/b.js'] });
    const args = c.args('/tmp/x.json');
    expect(args.slice(0, 5)).toEqual(['add', '--file', '/tmp/x.json', '--plan', 'PL-GAP']);
    expect(args).toContain('--proposed');
    expect(args).toContain('--answer-json');
    expect(args).not.toContain('--approved');
    expect(args).not.toContain('--dry');
    expect(args.slice(-2)).toEqual(['--expect-changed', '2026-12-01T10:00:00.000Z']);
  });

  it('dry adds --dry and never an expect', () => {
    const args = planToTaskCall({ plan: 'PL-GAP', form: FORM, dry: true, expect: 'not a time' }).args('f');
    expect(args).toContain('--dry');
    expect(args).not.toContain('--expect-changed');
  });

  it('refuses a bad body in words', () => {
    const bad = (form: object, extra: object = {}) =>
      planToTaskCall({ plan: 'PL-GAP', form: { ...FORM, ...form }, ...extra }).error.join('\n');
    expect(planToTaskCall({ plan: 'nope', form: FORM }).error).toContain('invalid plan entry');
    expect(bad({ id: '-x' })).toContain('Id:');
    expect(bad({ title: '  ' })).toContain('Title is missing');
    expect(bad({ title: 'x'.repeat(161) })).toContain('over 160');
    expect(bad({ class: 'X' })).toContain('Class must be one of K, D, D+, U');
    expect(bad({ domain: 'two words' })).toContain('Domain');
    expect(bad({ mission: ' ' })).toContain('Mission is missing');
    expect(bad({ files: '../outside.js' })).toContain('not a path inside the project');
    expect(bad({ files: '/etc/passwd' })).toContain('not a path inside the project');
    expect(bad({ files: 'C:/x.js' })).toContain('not a path inside the project');
    expect(bad({ files: '--force' })).toContain('not a path inside the project');
    expect(bad({}, { expect: 'yesterday' })).toContain('invalid expect');
  });

  it('cleans the title, accepts files as a list and drops duplicates', () => {
    const c = planToTaskCall({ plan: 'PL-GAP', form: { ...FORM, title: '--  A\u0007 title', files: ['src\\a.js', 'src/a.js'] } });
    expect(c.task.title).toBe('A  title');
    expect(c.task.owned_files).toEqual(['src/a.js']);
  });

  it('link problems become one line each', () => {
    expect(
      linkProblemLines({
        id: 'T-1',
        problems: [
          { kind: 'dead', path: 'docs/gone.md' },
          { kind: 'anchor', path: 'docs/a.md', anchor: '§ 9' },
          { kind: 'plan', id: 'PL-X', mergedTo: 'PL-Y' },
        ],
      }),
    ).toEqual([
      'T-1: docs/gone.md does not exist',
      'T-1: docs/a.md has no heading § 9',
      'T-1: the plan entry PL-X is unknown or merged into PL-Y',
    ]);
  });
});

describe('planBulk (the handler): the register changed since the owner looked', () => {
  const body = { action: 'priority', ids: ['PL-A'], priority: 'drop', reason: 'x', dry: false, expect: '2026-12-01T10:00:00.000Z' };
  const ctx: Any = { queueJson: async () => ({ ok: false, code: 6, out: '', data: { ok: false, outdated: true } }) };

  it('the Inbox, which has no preview, gets words that do not name one; the preview dialogs keep theirs', async () => {
    const inbox = await planEditRoutes(ctx).planBulk({ ...body, from: 'inbox' });
    expect(inbox.status).toBe(409);
    expect(inbox.answer).toMatchObject({ outdated: true, message: 'The plans changed. Check your selection and try again.' });
    const other = await planEditRoutes(ctx).planBulk(body);
    expect(other.answer.message).toBe('The plan register has changed since the preview. Review and preview again.');
  });
});

describe('planToTask (the handler)', () => {
  function route(answer: (args: string[]) => Any, features: Record<string, boolean> = { plans: true }) {
    const calls: { args: string[]; task: Any; tmp: string }[] = [];
    let cleared = 0;
    const ctx: Any = {
      FEATURES: features,
      tmpDir: () => os.tmpdir(),
      clearQuick: () => (cleared += 1),
      queueJson: async (args: string[]) => {
        const tmp = args[args.indexOf('--file') + 1];
        calls.push({ args, task: JSON.parse(fs.readFileSync(tmp, 'utf8')), tmp });
        return answer(args);
      },
    };
    return { r: planEditRoutes(ctx), calls, cleared: () => cleared };
  }

  it('dry gives the preview with the queue version, the status and the warnings', async () => {
    const x = route(() => ({
      ok: true,
      code: 0,
      out: '',
      data: {
        ok: true,
        dry: true,
        changed: '2026-12-01T10:00:00.000Z',
        added: [{ id: 'PLT-1', status: 'proposed' }],
        tasks: [{ id: 'PLT-1', class: 'K' }],
        warnings: ['w1'],
        linkProblems: [{ id: 'PLT-1', problems: [{ kind: 'dead', path: 'docs/gone.md' }] }],
      },
    }));
    const a = await x.r.planToTask({ plan: 'PL-GAP', form: FORM, dry: true });
    expect(a.status).toBe(200);
    expect(a.answer).toMatchObject({ ok: true, dry: true, can: true, changed: '2026-12-01T10:00:00.000Z' });
    expect(a.answer.added).toEqual([{ id: 'PLT-1', status: 'proposed' }]);
    expect(a.answer.warnings).toEqual(['w1', 'PLT-1: docs/gone.md does not exist']);
    expect(x.calls[0].args).toContain('--proposed');
    expect(x.calls[0].args).toContain('--dry');
    expect(x.calls[0].task).toMatchObject({ id: 'PLT-1', title: 'Close the gap' });
    expect(fs.existsSync(x.calls[0].tmp)).toBe(false);
    expect(x.cleared()).toBe(0);
  });

  it('a refused dry run is a preview that cannot be saved', async () => {
    const x = route(() => ({ ok: false, code: 1, out: '', error: 'Nothing added: PLT-1: id PLT-1 already exists', data: null }));
    const a = await x.r.planToTask({ plan: 'PL-GAP', form: FORM, dry: true });
    expect(a.status).toBe(200);
    expect(a.answer.can).toBe(false);
    expect(a.answer.error.join(' ')).toContain('already exists');
  });

  it('the save sends --expect-changed; a changed queue is 409 outdated', async () => {
    const x = route(() => ({ ok: false, code: 6, out: '', error: 'Nothing changed: the queue was changed', data: null }));
    const a = await x.r.planToTask({ plan: 'PL-GAP', form: FORM, expect: '2026-12-01T10:00:00.000Z' });
    expect(a.status).toBe(409);
    expect(a.answer).toMatchObject({ ok: false, outdated: true });
    expect(a.answer.message).toContain('Preview again');
    expect(x.calls[0].args.slice(-2)).toEqual(['--expect-changed', '2026-12-01T10:00:00.000Z']);
  });

  it('a saved task is named as a proposal, and the board cache is cleared', async () => {
    const x = route(() => ({ ok: true, code: 0, out: '', data: { ok: true, added: [{ id: 'PLT-1', status: 'proposed' }] } }));
    const a = await x.r.planToTask({ plan: 'PL-GAP', form: FORM, expect: '2026-12-01T10:00:00.000Z' });
    expect(a.status).toBe(200);
    expect(a.answer).toMatchObject({ ok: true, id: 'PLT-1', plan: 'PL-GAP', status: 'proposed' });
    expect(a.answer.message).toContain('proposed task');
    expect(x.cleared()).toBe(1);
  });

  it('is refused with the Plans room off, and a bad body never reaches the CLI', async () => {
    const off = route(() => ({}), { plans: false });
    expect((await off.r.planToTask({ plan: 'PL-GAP', form: FORM, dry: true })).status).toBe(403);
    const bad = route(() => ({}));
    const a = await bad.r.planToTask({ plan: 'PL-GAP', form: { ...FORM, id: '' }, dry: true });
    expect(a.status).toBe(400);
    expect(bad.calls).toEqual([]);
  });
});

// ---- The form: plans/read.js (window.QueuePlanToTask) ----

function client() {
  document.body.replaceChildren();
  const w: Any = { QueuePlanView: V };
  new Function('window', readJs)(w);
  return w.QueuePlanToTask;
}

const ENTRY = {
  id: 'PL-FINDING-12',
  title: 'The gap in the cleanup',
  summary: 'Rows lose their selection.',
  project: 'board',
  sources: [{ path: 'docs/plan.md', anchor: '§ 2' }, { path: 'docs/other.md' }],
  finding: { files: ['src/a.js', 'src/b.js'] },
};

function answerOf(body: Any) {
  return { ok: true, status: 200, json: async () => body };
}

describe('the form (plans/read.js)', () => {
  it('is prefilled from the entry', () => {
    const T = client();
    const f = T.prefill(ENTRY);
    expect(f).toMatchObject({ id: 'FINDING-12', title: 'The gap in the cleanup', class: 'K', domain: 'board', files: 'src/a.js, src/b.js' });
    expect(f.mission).toContain('Rows lose their selection.');
    expect(f.mission).toContain('From plan entry PL-FINDING-12.');
    expect(f.mission).toContain('Read also: docs/plan.md#§ 2, docs/other.md');
    expect(T.prefill({ id: 'PL-X' })).toMatchObject({ id: 'X', domain: 'general', files: '' });
    expect(T.suggestId('PL-ÆØÅ-1')).toBe('1');
    expect(T.suggestId('')).toBe('TASK-1');
    expect(T.localErrors(f)).toEqual([]);
    expect(T.localErrors({ ...f, id: '', class: 'Z' }).length).toBe(2);
  });

  it('needs a preview before Add to queue, and the save sends expect from the preview', async () => {
    const T = client();
    const posts: [string, Any][] = [];
    const messages: string[] = [];
    let refreshed = 0;
    const done = vi.fn();
    const replies = [
      {
        ok: true,
        dry: true,
        changed: '2026-12-01T10:00:00.000Z',
        added: [{ id: 'FINDING-12', status: 'proposed' }],
        tasks: [{ id: 'FINDING-12', class: 'K', domain: 'board', owned_files: ['src/a.js'] }],
        warnings: ['a warning'],
        error: [],
        can: true,
      },
      { ok: true, id: 'FINDING-12', status: 'proposed', message: 'Added FINDING-12 as a proposed task.' },
    ];
    (globalThis as Any).fetch = vi.fn(async (url: string, init: Any) => {
      posts.push([url, JSON.parse(init.body)]);
      return answerOf(replies[posts.length - 1]);
    });
    T.attach({ message: (m: string) => messages.push(m), get: async () => (refreshed += 1), draw: () => undefined }, { entries: [ENTRY] });
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    T.open('PL-FINDING-12', { done });
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    // every id once (the heading and the Title field once shared one, so the label pointed at the heading)
    const ids = [...dialog.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.tagName).toBe('H2');
    expect((dialog.querySelector('#plans-to-task-title') as HTMLInputElement).value).toBe('The gap in the cleanup');
    expect((dialog.querySelector('#plans-to-task-id') as HTMLInputElement).value).toBe('FINDING-12');
    const addButton = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Add to queue') as HTMLButtonElement;
    expect(addButton().disabled).toBe(true);
    await T.preview();
    expect(posts[0][0]).toBe('/api/plan-to-task');
    expect(posts[0][1]).toMatchObject({ plan: 'PL-FINDING-12', dry: true, form: { id: 'FINDING-12', class: 'K' } });
    expect(dialog.textContent).toContain('Preview, nothing is added yet: FINDING-12 for PL-FINDING-12, as proposed.');
    expect(dialog.textContent).toContain('Warning: a warning');
    expect(addButton().disabled).toBe(false);
    await T.save();
    expect(posts[1][1]).toMatchObject({ plan: 'PL-FINDING-12', expect: '2026-12-01T10:00:00.000Z' });
    expect(posts[1][1].dry).toBeUndefined();
    expect(messages).toEqual(['Added FINDING-12 as a proposed task.']);
    expect(done).toHaveBeenCalledTimes(1);
    expect(refreshed).toBe(1);
    expect((document.querySelector('.plans-to-task-background') as HTMLElement).hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it('an edit after the preview asks for a new one; a changed queue says so', async () => {
    const T = client();
    (globalThis as Any).fetch = vi.fn(async () =>
      answerOf({ ok: true, dry: true, changed: 'x', added: [], tasks: [], warnings: [], error: [], can: true }),
    );
    T.open('PL-X', { entry: { id: 'PL-X', title: 'X' } });
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    const addButton = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Add to queue') as HTMLButtonElement;
    await T.preview();
    expect(addButton().disabled).toBe(false);
    const title = dialog.querySelector('#plans-to-task-title') as HTMLInputElement;
    title.value = 'X2';
    title.dispatchEvent(new Event('input'));
    expect(addButton().disabled).toBe(true);
    expect(document.activeElement?.id).toBe('plans-to-task-title');
    await T.preview();
    (globalThis as Any).fetch = vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ ok: false, outdated: true, message: 'The queue has changed since the preview. Preview again.' }),
    }));
    await T.save();
    expect(dialog.textContent).toContain('The queue has changed since the preview. Preview again.');
    expect(addButton().disabled).toBe(true);
  });

  it('a local error is shown without asking the server; Escape closes', async () => {
    const T = client();
    (globalThis as Any).fetch = vi.fn();
    T.open('PL-X', { entry: { id: 'PL-X', title: '' } });
    await T.preview();
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('Title is missing.');
    expect((globalThis as Any).fetch).not.toHaveBeenCalled();
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect((document.querySelector('.plans-to-task-background') as HTMLElement).hidden).toBe(true);
  });

  it('the entry button names its plan, with the visible text first (WCAG 2.5.3)', () => {
    const T = client();
    const h = {
      el: (tag: string, attr: Any) => {
        const e = document.createElement(tag);
        for (const [k, v] of Object.entries(attr ?? {})) {
          if (k === 'text') e.textContent = String(v);
          else if (k === 'class') e.className = String(v);
          else if (!k.startsWith('on')) e.setAttribute(k, String(v));
        }
        return e;
      },
    };
    const b = T.addButton(h, { id: 'PL-X' });
    expect(b.textContent).toBe('Add to queue');
    expect(b.getAttribute('aria-label')?.startsWith('Add to queue')).toBe(true);
    expect(b.getAttribute('aria-haspopup')).toBe('dialog');
  });
});

describe('the wiring', () => {
  it('cleanup.js opens the form, and plans.js gives it to the cleanup panel', () => {
    expect(cleanupJs).toContain('window.QueuePlanToTask');
    expect(plansJs).toContain('window.QueuePlanToTask.open(id)');
  });

  it('cleanup.js "Add as task" opens the form with a reload when it is there', () => {
    const opened: [string, Any][] = [];
    const w: Any = { QueuePlanToTask: { open: (id: string, o: Any) => opened.push([id, o]) } };
    new Function('window', 'sessionStorage', cleanupJs)(w, { getItem: () => '' });
    const rows = [{ id: 'PL-C', verdict: 'add-task', label: 'Add as task?', evidence: 'ready, no tasks', action: 'add-task' }];
    let state: Any = { open: true, data: { rows }, selected: new Set(), busy: false, preview: null };
    const el = (tag: string, attr: Any, ...children: Any[]) => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attr ?? {})) {
        if (v == null || v === false) continue;
        if (k === 'text') e.textContent = String(v);
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
        else e.setAttribute(k, String(v));
      }
      for (const c of children.flat()) if (c != null) e.append(c);
      return e;
    };
    const h: Any = {
      el,
      featureOn: () => true,
      cleanup: () => state,
      setCleanup: (c: Any) => (state = { ...state, ...c }),
      selectEntry: () => undefined,
      message: () => undefined,
      addTask: null,
    };
    const panel = w.QueuePlanCleanup.panel(h) as HTMLElement;
    const act = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Add as task') as HTMLButtonElement;
    act.click();
    expect(opened.map((x) => x[0])).toEqual(['PL-C']);
    expect(typeof opened[0][1].done).toBe('function');
  });
});
