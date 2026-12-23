// =============================================================
// pluginEvents.test.ts: the events a plugin can watch and the batch format ravenseat.events.v1 (lib/pluginEvents.js,
// PLUGIN-EVENTS-1), and the `via` stamp in lib/timeLogArchive.js appendText.
//
// Locks: (1) the fixed fields of a batch only grow; (2) every row gets a name, a row without a public one comes as
// log.<name>; (3) no group and no star names one of the seven direct events; (4) without RAVENSEAT_PLUGIN_CHAIN a row is
// written byte for byte as before; (5) plugins.md lists every public name.
// Unit level: pure, and one temp file for appendText.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PE = require(`${LIB}/pluginEvents.js`);
const UH = require(`${LIB}/userHooks.js`);
const TLA = require(`${LIB}/timeLogArchive.js`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugin-events-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the batch format ravenseat.events.v1', () => {
  it('pins every fixed field and its type (removing or renaming one is red)', () => {
    expect(PE.SCHEMA).toBe('ravenseat.events.v1');
    expect(PE.V1_FIELDS).toEqual({
      schema: 'string',
      plugin: 'string',
      dropped: 'number',
      events: 'object[]',
      'events.id': 'string',
      'events.time': 'string',
      'events.name': 'string',
      'events.task': 'string|null',
      'events.source': 'string',
      'events.via': 'string[]',
      'events.data': 'object',
    });
  });

  it('a batch has exactly the pinned fields, and data is the row as it is', () => {
    const row = { time: '2026-12-23T10:00:00.000Z', event: 'gate', track: 'A-1', red: 0 };
    const batch = PE.buildBatch('my-stats', [PE.eventOf(row, 'x-1')], 2);
    expect(batch).toEqual({
      schema: 'ravenseat.events.v1',
      plugin: 'my-stats',
      dropped: 2,
      events: [{ id: 'x-1', time: row.time, name: 'gate.finished', task: 'A-1', source: 'log', via: [], data: row }],
    });
    const fields = [...Object.keys(batch), ...Object.keys(batch.events[0]).map((k) => `events.${k}`)];
    expect(fields.sort()).toEqual(Object.keys(PE.V1_FIELDS).sort());
    expect(PE.eventOf({ event: 'fixRound', task: 'B-2' }, 'x').task).toBe('B-2');
    expect(PE.eventOf({ event: 'load' }, 'x')).toMatchObject({ task: null, time: '' });
  });
});

describe('names, groups and the star', () => {
  it('a row without a public name comes as log.<name>', () => {
    expect(PE.nameOf({ event: 'cloud-start' })).toBe('log.cloud-start');
    expect(PE.nameOf({ event: 'a b' })).toBe('log.other');
    expect(PE.nameOf({ event: 'constructor' })).toBe('log.constructor');
    expect(PE.nameOf({})).toBe('log.other');
  });

  it('matches the star, a group, a public name and a log name', () => {
    const gate = { event: 'gate' };
    expect(PE.matches(['*'], gate)).toBe(true);
    expect(PE.matches(['gate.*'], gate)).toBe(true);
    expect(PE.matches(['gate.finished'], gate)).toBe(true);
    expect(PE.matches(['push.*', 'gate.base'], gate)).toBe(false);
    expect(PE.matches(['log.*'], gate)).toBe(false);
    expect(PE.matches(['log.*'], { event: 'undone' })).toBe(true);
    // A row that gets a public name later still reaches a plugin that named it log.<word>.
    expect(PE.matches(['log.gate'], gate)).toBe(true);
  });

  it('isWatch takes what this version sends, and never one of the seven direct events', () => {
    for (const w of ['*', 'gate.*', 'log.*', 'gate.finished', 'log.undone', 'task.merged', 'question.*', 'plan.changed']) expect(PE.isWatch(w), w).toBe(true);
    for (const w of ['before.*', 'worktree.*', 'after.*', 'task.nope', 'nope.*', 'log.', 'log.a b', '', null, ...UH.EVENTS]) expect(PE.isWatch(w), String(w)).toBe(false);
  });

  it('no public name is one of the seven direct events, so a group and the star only watch', () => {
    for (const n of [...Object.values(PE.PUBLIC), ...PE.QUEUE_NAMES]) expect(UH.EVENTS).not.toContain(n);
  });

  it('the names of queue changes are pinned, apart from the time log names, and no log row can take one', () => {
    expect(PE.QUEUE_NAMES).toEqual([
      'task.created', 'task.status-changed', 'task.merged', 'task.on-hold', 'task.released', 'task.priority-changed',
      'question.opened', 'question.answered', 'review.finding-opened', 'review.finding-closed', 'plan.changed',
    ]);
    for (const n of PE.QUEUE_NAMES) {
      expect(Object.values(PE.PUBLIC)).not.toContain(n);
      expect(PE.nameOf({ event: n })).toBe('log.other');
    }
    expect([['*'], ['task.*'], ['plan.changed'], ['gate.*'], ['log.*'], ['task.delivered']].map((w) => PE.takesQueue(w))).toEqual([true, true, true, false, false, false]);
  });

  it('plugins.md lists every public name and every group', () => {
    const doc = fs.readFileSync(path.join(__dirname, '../../../../plugin/docs/queue/plugins.md'), 'utf8');
    // One table row per group: | `gate.*` | `finished`, ... |
    const rowOf = (g: string) => doc.split(/\r?\n/).find((l) => l.startsWith(`| \`${g}.*\` |`)) ?? '';
    for (const g of PE.GROUPS) expect(rowOf(g), g).not.toBe('');
    for (const n of [...Object.values(PE.PUBLIC), ...PE.QUEUE_NAMES] as string[]) expect(rowOf(n.split('.')[0]), n).toContain(`\`${n.slice(n.indexOf('.') + 1)}\``);
    for (const f of Object.keys(PE.V1_FIELDS)) expect(doc, f).toContain(`\`${f.replace('events.', '')}\``);
    expect(doc).toContain('can be written by any agent');
  });
});

describe('the chain of plugins (no loops)', () => {
  it('nextChain adds the plugin last, each name once, and drops what is no plugin name', () => {
    expect(PE.nextChain(undefined, 'one')).toBe('one');
    expect(PE.nextChain('one', 'two')).toBe('one,two');
    expect(PE.nextChain(['one', 'two'], 'one')).toBe('two,one');
    expect(PE.nextChain('../x, one ,ONE', 'two')).toBe('one,two');
  });

  it('appendText stamps via on every event row a plugin caused; without the chain the bytes are the same', () => {
    const log = path.join(dir, 'times.jsonl');
    const text = '{"time":"2026-12-23T10:00:00.000Z", "event":"gate"}\n{"n":1}\nnot json\n';
    const now = Date.now();
    TLA.appendText(log, text, { now, env: {} });
    expect(fs.readFileSync(log, 'utf8')).toBe(text);
    fs.rmSync(log);
    TLA.appendText(log, text, { now, env: { RAVENSEAT_PLUGIN_CHAIN: 'one,two' } });
    expect(fs.readFileSync(log, 'utf8')).toBe('{"time":"2026-12-23T10:00:00.000Z","event":"gate","via":["one","two"]}\n{"n":1}\nnot json\n');
  });

  it('a row with a via text of its own (setting-changed) keeps it, and the plugins are still read', () => {
    const row = JSON.parse(PE.stampVia('{"event":"setting-changed","via":"advise"}', 'one'));
    expect(row.via).toBe('advise');
    expect(PE.viaOf(row)).toEqual(['one']);
    expect(PE.viaOf({ via: 'advise' })).toEqual([]);
  });
});
