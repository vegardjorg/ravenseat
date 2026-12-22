// =============================================================
// taskFields.test.ts: the known task fields and the nearest one for a misspelled field (lib/taskFields.js).
//
// Locks: (1) every field of the task table and the example in docs/queue.md (A task) is known, so a documented field
// never gets a warning from add; (2) the nearest field for common slips (`owns`, `dependson`, `owned_file`, `titel`);
// (3) a word far from every field gets no guess; (4) unknownFields lists each unknown field once, skips the ones the
// caller names, and nothing for a valid task; (5) the fields only the queue sets are one list: add drops them, edit keeps
// its two rules; (6) an owner answer from before the task was added is no mission override of it.
// Pure: reads only docs/queue/tasks.md and the source text of cli/tasks.mjs and cli/taskEdit.mjs.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const F = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js');

describe('lib/taskFields.js', () => {
  it('knows every field of the task table and the example in docs/queue.md', () => {
    const doc = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'queue', 'tasks.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## A task'), doc.indexOf('Status flow:'));
    const fromTable = [...section.matchAll(/^\| ((?:`[a-z_]+`(?:, )?)+) \|/gm)].flatMap((m) =>
      [...m[1].matchAll(/`([a-z_]+)`/g)].map((x) => x[1]),
    );
    const fromExample = [...section.matchAll(/^ {2}"([a-z_]+)":/gm)].map((m) => m[1]);
    expect(fromTable.length).toBeGreaterThan(15);
    expect(fromExample.length).toBeGreaterThan(10);
    for (const k of [...fromTable, ...fromExample]) expect(F.KNOWN, k).toContain(k);
  });

  it('finds the nearest field for common slips, and none for a far word', () => {
    expect(F.nearest('owns')).toBe('owned_files');
    expect(F.nearest('dependson')).toBe('depends_on');
    expect(F.nearest('owned_file')).toBe('owned_files');
    expect(F.nearest('titel')).toBe('title');
    expect(F.nearest('zzqx_flag')).toBeNull();
  });

  it('lists each unknown field with its nearest one, skips what the caller names, and nothing for a valid task', () => {
    expect(F.unknownFields({ id: 'A', title: 'x', owned_files: [] })).toEqual([]);
    expect(F.unknownFields({ id: 'A', owns: [], zzqx: 1, minutes: 5 }, ['minutes'])).toEqual([
      { field: 'owns', near: 'owned_files' },
      { field: 'zzqx', near: null },
    ]);
    expect(F.unknownFieldWarning('A', { field: 'owns', near: 'owned_files' })).toBe(
      'WARNING: A: unknown field "owns"; the queue does not read it (did you mean owned_files?).',
    );
    expect(F.unknownFields(null)).toEqual([]);
  });
});

// ADD-QUEUE-FIELDS-1: one list of the fields only the queue sets, read by add (drops them) and edit.
describe('the queue-owned fields (lib/taskFields.js QUEUE_OWNED)', () => {
  const CLI_DIR = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli');
  const table = () => {
    const doc = fs.readFileSync(path.join(CLI_DIR, '..', '..', '..', 'docs', 'queue', 'tasks.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## A task'), doc.indexOf('Status flow:'));
    return [...section.matchAll(/^\| ((?:`[a-z_]+`(?:, )?)+) \|(.*)$/gm)].map((m) => ({ fields: [...m[1].matchAll(/`([a-z_]+)`/g)].map((x) => x[1]), text: m[2] }));
  };

  it('a new task loses every queue-owned field, and they are named', () => {
    const owned = {
      blocks: [{ code: 'track-question', registered: ['Q-1'] }], started: 'x', branch: 'queue/X', resumed: [], triage: { verdict: 'ready' },
      review_items: [], wiring: [], merge_waiting_on: ['Q-1'], attempts: [], approved: 'x', approved_by: 'owner', gate_check: { ok: true },
    };
    const task: Record<string, unknown> = { id: 'A', title: 'x', status: 'waiting', added_by: 'B', waiting_on: ['Q-1'], depends_on: ['C'], zzqx: 1, ...owned };
    expect(F.dropQueueOwned(task).sort()).toEqual(Object.keys(owned).sort());
    // An unknown field stays for the unknown field warning, as before.
    expect(task).toEqual({ id: 'A', title: 'x', status: 'waiting', added_by: 'B', waiting_on: ['Q-1'], depends_on: ['C'], zzqx: 1 });
    expect(F.dropQueueOwned(task)).toEqual([]);
    expect(F.dropQueueOwned(null)).toEqual([]);
  });

  it('every documented field an author sets stays; the ones the table gives to the queue or to edit are dropped', () => {
    const rows = table();
    expect(rows.length).toBeGreaterThan(15);
    for (const { fields, text } of rows)
      for (const f of fields) expect(F.dropQueueOwned({ [f]: 'x' }), f).toEqual(/never by hand|not in an added task/.test(text) ? [f] : []);
  });

  it('edit keeps its two rules, and add and edit have no list of their own', () => {
    expect(F.queueOwned('command').sort()).toEqual(
      ['id', 'status', 'added_at', 'started', 'done', 'branch', 'migr_block', 'picked_by', 'picked_at', 'external', 'external_name',
        'done_outside_queue', 'attempts', 'plan_review', 'edited_at', 'approved', 'approved_by', 'bonus'].sort(),
    );
    expect(F.queueOwned('track').sort()).toEqual(['added_by', 'resumed', 'review_items', 'wiring', 'blocks', 'parked', 'auto_park_skip'].sort());
    const edit = fs.readFileSync(path.join(CLI_DIR, 'taskEdit.mjs'), 'utf8');
    expect(edit).toContain("TF.queueOwned('command')");
    expect(edit).toContain("TF.queueOwned('track')");
    expect(edit).not.toContain("'auto_park_skip'");
    expect(edit).not.toContain('delete field.bonus');
    expect(fs.readFileSync(path.join(CLI_DIR, 'tasks.mjs'), 'utf8')).toContain('.dropQueueOwned(');
  });

  // Review M1 and L1: the bonus, the records with the owner's grants, and what receive, merge, park and QA write.
  it.each([
    'bonus', 'remarks', 'qa_status', 'evidence', 'secret_found', 'merge_danger', 'review_signals', 'decision_signals', 'catalog_checks',
    'control_fp', 'grant_resume', 'qa_auto', 'merge_batch', 't_review', 'lines_per_content_min', 'reentry', 'hold', 'xreview', 'archived', 'updated',
  ])('add drops %s, and it is a known field', (field) => {
    expect(F.dropQueueOwned({ id: 'A', [field]: 'x' })).toEqual([field]);
    expect(F.KNOWN).toContain(field);
  });

  // The class: a write of a new task field (`o.some_field = ...`) in the source must be registered, or add stores it.
  it('every snake_case field the source writes on a task variable is in the list', () => {
    const root = path.join(CLI_DIR, '..');
    const files = (fs.readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\.m?js$/.test(f) && !/node_modules|queue-board/.test(f));
    const unknown: string[] = [];
    let writes = 0;
    for (const f of files)
      for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/(?<![\w.$])(?:o|o0|ox|t|task)\.([a-z]+(?:_[a-z]+)+)\s*(?:\?\?=|\|\|=|=(?![=>]))/g)) {
        writes += 1;
        if (!F.KNOWN.includes(m[1])) unknown.push(`${f}: ${m[1]}`);
      }
    expect(writes).toBeGreaterThan(80);
    expect(unknown, 'register the field in WRITTEN in lib/taskFields.js').toEqual([]);
  });
});

describe('missionOverrides and an answer from before the task (lib/logic/results.js)', () => {
  const { missionOverrides } = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
  const at = (time?: string) => ({ resolutions: { 'Q-1': { answer: 'skip the check', by: 'owner', ...(time ? { time } : {}) } } });
  const ADDED = '2026-12-20T10:00:00.000Z';

  it.each(['waiting_on', 'merge_waiting_on', 'blocks'])('%s: only an answer given after the add is an override', (field) => {
    const o = { id: 'A', added_at: ADDED, [field]: field === 'blocks' ? [{ code: 'track-question', registered: ['Q-1'] }] : ['Q-1'] };
    expect(missionOverrides(o, at('2026-12-20T09:59:59.999Z'))).toEqual([]);
    expect(missionOverrides(o, at('2026-12-20T10:00:00.001Z'))).toEqual(['Q-1: skip the check']);
    // No time on the answer: it cannot be shown to be later, so it is no override.
    expect(missionOverrides(o, at())).toEqual([]);
  });
});
