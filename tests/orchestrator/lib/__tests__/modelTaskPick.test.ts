/**
 * @vitest-environment jsdom
 */
// =============================================================
// modelTaskPick.test.ts: the model and effort of ONE task (MODEL-TASK-PICK-1).
//   - lib/queueTaskEdit.js: the Edit form's model and effort (editFields, editPlan), and runsWith: what the task will run
//     with and where each value comes from, checked against the client's own start line,
//   - queue-board/api/tasks.mjs: GET /api/task sends that for the open card,
//   - board/edit.js: the form drawn in jsdom (Default first, only a changed value is sent, another client's name is kept).
// The flags on `ravenseat add` and `edit` are in queueTaskEdit.test.ts (they start a process). No server here.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
// @ts-expect-error: a plain .mjs module without types
import { taskRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const TE = require('../../../../plugin/scripts/orchestrator/lib/queueTaskEdit.js') as any;
const MR = require('../../../../plugin/scripts/orchestrator/lib/modelRouting.js') as any;
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js') as any;
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const BASE = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const BOARD = resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = (f: string) => readFileSync(join(BOARD, f), 'utf8').replace(/\r\n/g, '\n');

const task = (id: string, extra: object = {}) => ({
  id, title: `Task ${id}`, domain: 'ui', class: 'K', value: 5, content_min: 90, mission: `Do ${id}.`, status: 'waiting',
  depends_on: [], waiting_on: [], owned_files: [], owner_db: [], shared_patch: [], ...extra,
});

let dir = '';
const env = process.env.QUEUE_CONFIG;
const useConfig = (own: object) => {
  writeFileSync(process.env.QUEUE_CONFIG!, JSON.stringify(own));
  KK.config({ fresh: true });
  BASE.resetConfig();
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-task-pick-'));
  process.env.QUEUE_CONFIG = join(dir, 'queue.config.json');
  useConfig({});
});
afterEach(() => {
  if (env === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = env;
  BASE.resetConfig();
  document.body.replaceChildren();
  rmSync(dir, { recursive: true, force: true });
});

/** GET /api/task for one task, through the board's own route. */
function openCard(t: any, config: object = {}) {
  useConfig(config);
  const { file } = seedQueue(join(dir, 'q'), { tasks: [t] });
  let answer: any = null;
  taskRoutes({
    FILE: file,
    FOLDER: join(dir, 'q'),
    json: (_res: unknown, code: number, body: unknown) => (answer = { code, body }),
    branchFor: (o: any) => `queue/${o.id}`,
    branchInfo: () => ({}),
    historyFor: () => null,
    missionFor: () => ({ text: 'Do it.' }),
  }).getTask({}, {}, new URL(`http://x/api/task?id=${t.id}`));
  expect(answer.code).toBe(200);
  return answer.body;
}

describe('the Edit form takes model and effort (lib/queueTaskEdit.js)', () => {
  it('a name and a level are taken trimmed; an empty value removes the choice', () => {
    expect(TE.editFields({ model: ' opus ', effort: 'High' })).toEqual({ error: [], field: { model: 'opus', effort: 'high' } });
    expect(TE.editFields({ model: '', effort: '' })).toEqual({ error: [], field: { model: null, effort: null } });
  });

  it('an effort outside low, medium, high, max is refused with the four values; a name with spaces is refused', () => {
    expect(TE.editFields({ effort: 'huge' }).error).toEqual(['effort must be one of low, medium, high, max']);
    expect(TE.editFields({ model: 'my model' }).error[0]).toMatch(/^model must be 1 to 120 characters/);
  });

  it('editPlan returns only what changed, and refuses a started task', () => {
    const queue = { tasks: [task('A', { model: 'opus' }), task('R', { status: 'running' })], projects: {} };
    expect(TE.editPlan(queue, 'A', { model: 'opus', effort: 'max' })).toEqual({ error: [], field: { effort: 'max' } });
    expect(TE.editPlan(queue, 'A', { model: '' })).toEqual({ error: [], field: { model: null } });
    expect(TE.editPlan(queue, 'A', { effort: '' }).error).toEqual(['nothing changed']);
    expect(TE.editPlan(queue, 'R', { model: 'opus' }).error[0]).toMatch(/only waiting and proposed/);
  });
});

describe('the open card says what the task will run with and where it comes from (GET /api/task)', () => {
  const byClass = { models: { byClass: { K: 'sonnet' }, effortByClass: { K: 'low' } } };
  it.each([
    ['task', { model: 'opus', effort: 'max' }, byClass, 'Model opus (task), effort max (task).'],
    ['task type', {}, byClass, 'Model sonnet (task type), effort low (task type).'],
    ['default', {}, {}, "Model: the agent's own (default), effort medium (default)."],
    ['a mix', { effort: 'high' }, byClass, 'Model sonnet (task type), effort high (task).'],
    ['the default of the agent, set in models.track', {}, { models: { track: 'haiku' } }, 'Model haiku (default), effort medium (default).'],
  ])('from %s', (_name, own, config, text) => {
    expect(openCard(task('A', own), config).run.text).toBe(text);
  });

  it('a name Claude Code does not take is said to be unused, so the card never disagrees with the start line', () => {
    const d = openCard(task('A', { model: 'gpt-5' }), byClass);
    expect(d.run.text).toBe("Model: the agent's own (default), effort low (task type). This client does not take gpt-5 (task).");
    expect(d.run.model).toBe('gpt-5');
  });

  it('a client whose start command sets neither is said to be so, and gets no Claude names to pick from', () => {
    const d = openCard(task('A', { model: 'gpt-5', client: 'codex', class: 'U' }));
    expect(d.run.text).toBe('Model gpt-5 (task), effort medium (default). The start command of this client sets neither.');
    expect(d.run.models).toEqual([]);
  });

  it('a launch command of the project, or of the client, gets the model as it is', () => {
    const launch = ['node', 'run.mjs'];
    const said = 'Model gpt-5 (task), effort medium (default).';
    expect(openCard(task('A', { model: 'gpt-5' }), { tracks: { launch } }).run.text).toBe(said);
    const codex = task('A', { model: 'gpt-5', client: 'codex', class: 'U' });
    expect(openCard(codex, { clients: { codex: { autoLaunch: true, launch } } }).run.text).toBe(said);
    expect(openCard(codex, { tracks: { launch } }).run.text).toMatch(/sets neither/); // run by hand: autoLaunch is off
  });

  it('a task that is not waiting or proposed gets none', () => {
    expect(openCard(task('A', { status: 'running', branch: 'queue/A', started: '2026-12-01T10:00:00.000Z' })).run).toBeNull();
  });

  it('the model and the agent in the text are those the start line prints, for every choice and class', () => {
    for (const models of [{}, { track: 'haiku', 'track-d': 'sonnet' }, { byClass: { K: 'sonnet', D: 'pro' } }])
      for (const cls of ['K', 'D'])
        for (const model of [undefined, 'opus', 'gpt-5']) {
          const t = task('A', { class: cls, ...(model ? { model } : {}) });
          const { run } = openCard(t, { models });
          const r = MR.resolveTaskRouting(t, models);
          const line = CL.clientFor('claude').startLine(MD.missionDescriptor(t, { client: 'claude', promptFile: 'p.md', ...r }));
          const printed = / model=(\S+)/.exec(line)?.[1] ?? null;
          expect(/^Model (\S+) \(/.exec(run.text)?.[1] ?? null, `${cls} ${model} ${JSON.stringify(models)}: ${line}`).toBe(printed);
        }
  });

  it('the panel draws the line from the route in the open part of the card', () => {
    const panel = source('panel.js');
    const finish = panel.slice(panel.indexOf('const finish = '), panel.indexOf('const parts = ['));
    expect(finish).toContain("facts('Runs with', d?.run?.text");
  });
});

describe('the Edit form on the board (board/edit.js)', () => {
  /** edit.js as the page runs it, on this document, with what it takes from the other board scripts. */
  function board(k: any, details: any) {
    const sent: any[] = [];
    const core = source('core.js');
    const at = core.indexOf('function el(');
    const t: any = { taskForm: { id: k.id, mode: 'edit', values: {} }, selected: k.id, perId: new Map([[k.id, { k }]]), details: new Map() };
    if (details) t.details.set(k.id, details);
    const page = new Function(
      't', 'panel', 'drawPanel', 'api', 'busyButton', 'undoToast', 'message', 'update', 'cliChip',
      `let lastButton = null;\n${core.slice(at, core.indexOf('\n}\n', at) + 3)}\n${source('edit.js')}\nreturn { taskEditActions, taskFormDirty };`,
    )(
      t, document.body, () => {}, async (_p: string, body: any) => (sent.push(body), { ok: true }), () => () => {}, () => {}, () => {},
      async () => {}, (s: string) => s,
    );
    const draw = () => document.body.replaceChildren(...[page.taskEditActions(k)].flat().filter(Boolean));
    draw();
    const pick = (id: string, value: string) => {
      const s = document.getElementById(id) as HTMLSelectElement;
      s.value = value;
      s.dispatchEvent(new Event('change'));
    };
    const save = () => document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    const select = (id: string) => document.getElementById(id) as HTMLSelectElement;
    return { sent, draw, pick, save, select, dirty: () => page.taskFormDirty(), names: (id: string) => [...select(id).options].map((o) => o.text) };
  }
  const card = (own: object = {}) => ({ id: 'A', status: 'waiting', class: 'K', value: 5, content_min: 90, ...own });
  const details = (run: object) => ({
    mission: { text: 'Do it.' }, description: null,
    run: { model: null, effort: null, models: ['opus', 'sonnet'], efforts: ['low', 'medium', 'high', 'max'], text: '', ...run },
  });

  it('Model and Effort have Default as the first choice, and it is chosen when the task sets none', () => {
    const b = board(card(), details({}));
    expect(b.names('edit-model')).toEqual(['Default', 'opus', 'sonnet']);
    expect(b.names('edit-effort')).toEqual(['Default', 'low', 'medium', 'high', 'max']);
    expect([b.select('edit-model').value, b.select('edit-effort').value]).toEqual(['', '']);
    expect(b.dirty()).toBe(false);
  });

  it('saves only the one that changed; Default sends an empty value, which removes it', () => {
    const b = board(card(), details({ model: 'opus', effort: 'low' }));
    b.pick('edit-effort', '');
    expect(b.dirty()).toBe(true);
    b.draw(); // a redraw (polling) keeps the choice
    expect(b.select('edit-effort').value).toBe('');
    b.save();
    expect(b.sent[0].form).toEqual({ value: '5', content_min: '90', class: 'K', effort: '' });
  });

  it("another client's model name is shown as chosen and is kept when the form is saved without touching it", () => {
    const b = board(card(), details({ model: 'gpt-5' }));
    expect(b.names('edit-model')).toEqual(['Default', 'opus', 'sonnet', 'gpt-5']);
    expect(b.select('edit-model').value).toBe('gpt-5');
    b.save();
    expect(b.sent[0].form).toEqual({ value: '5', content_min: '90', class: 'K' });
    const queue = { tasks: [task('A', { model: 'gpt-5' })], projects: {} };
    expect(TE.editPlan(queue, 'A', { ...b.sent[0].form, value: '7' })).toEqual({ error: [], field: { value: 7 } });
  });

  it('both wait, disabled, until the task is fetched, and then send nothing', () => {
    const b = board(card(), null);
    expect([b.select('edit-model').disabled, b.select('edit-effort').disabled]).toEqual([true, true]);
    b.save();
    expect(b.sent[0].form).toEqual({ value: '5', content_min: '90', class: 'K' });
  });

  it('a started task gets the CLI line and no form, as before', () => {
    board(card({ status: 'running' }), details({}));
    expect(document.querySelector('form')).toBeNull();
    expect(document.body.textContent).toContain('An agent or a person may be working on this task');
  });
});
