// =============================================================
// missionRules.test.ts: FRICTION-CUT-2. What a track knows before it starts: the five repo rules that stop most commits
// (this repo's brief P), "Glob first" and "Read for background output" in the track agents, the files other tasks hold
// in its area, and the field list `info` prints for an unknown field. No process: the real commands are in
// missionReadFirst.test.ts (make-mission) and historyFlow.test.ts (info).
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js');
const B = require('../../../../plugin/scripts/orchestrator/lib/briefs.js');

const running = (id: string, owned_files: string[], o: object = {}) => ({ id, status: 'running', owned_files, ...o });
const TASK = { id: 'ME', status: 'running', owned_files: ['src/a/one.js', 'tests/a/__tests__/one.test.ts'], mission: 'Change it. The list is in lib/far/named.js.' };
const HELD_LINE = 'Other tasks hold these now';
const listFor = (tasks: unknown) => MT.missionChecklist(TASK, { cls: 'K', held: MT.heldFiles(TASK, tasks) }) as string;

describe('the files other tasks hold in the mission', () => {
  it('no other task holds files in the area: no line, and the checklist is as before', () => {
    const before = MT.missionChecklist(TASK, { cls: 'K' });
    expect(before).not.toContain(HELD_LINE);
    for (const tasks of [null, [], [TASK], [TASK, running('B', [])], [TASK, running('B', ['src/other/x.js'])]]) expect(listFor(tasks)).toBe(before);
  });

  it('names a held file in the same folder and one the mission names, the named one first', () => {
    const tasks = [TASK, null, running('B', ['src/a/two.js', 'src/b/no.js']), running('C', ['lib/far/named.js'])];
    expect(MT.heldFiles(TASK, tasks)).toEqual(['lib/far/named.js', 'src/a/two.js']);
    expect(listFor(tasks)).toContain(`- [ ] ${HELD_LINE}, so go straight to a WIRE line: lib/far/named.js, src/a/two.js.`);
  });

  it('leaves out its own files, tasks that hold nothing now, and folders every task has files in', () => {
    const tasks = [
      TASK,
      running('OWN', ['SRC/a/one.js']),
      { id: 'W', status: 'waiting', owned_files: ['src/a/waits.js'] },
      { id: 'D', status: 'done', owned_files: ['src/a/done.js'] },
      running('T', ['tests/a/__tests__/two.test.ts']),
    ];
    expect(MT.heldFiles(TASK, tasks)).toEqual([]);
  });

  it('more than ten held files: ten names and a count', () => {
    const files = Array.from({ length: 13 }, (_, i) => `src/a/f${String(i).padStart(2, '0')}.js`);
    const line = listFor([TASK, running('B', files)]).split('\n').find((l) => l.includes(HELD_LINE)) ?? '';
    expect(line).toContain(`${files.slice(0, 10).join(', ')} +3 more.`);
    expect(line).not.toContain(files[10]);
  });
});

describe('info with an unknown field', () => {
  it('lists the fields the task has, names only', async () => {
    const { unknownFieldText } = await import('../../../../plugin/scripts/orchestrator/cli/view.mjs');
    expect(unknownFieldText({ id: 'A', title: 'secret title', status: 'done' }, 'questions')).toBe('A does not have the field questions. It has: id, status, title');
  });
});

describe('the texts a track reads before it starts', () => {
  const briefs = B.readBriefs(path.join(ROOT, 'docs', 'queue', 'briefs'));

  it("this repo's brief P has the five rules that stop most commits, uncut", () => {
    const p = briefs.find((b: { id: string }) => b.id === 'P');
    const text = p.body.join('\n');
    expect(p.cutLines).toBe(0);
    for (const rule of ['e2eFiles baseline', 'spawns or loads a page', 'Date.parse can give NaN', 'explicit env', 'seedQueue']) expect(text, rule).toContain(rule);
  });

  it('brief P leaves room for the other briefs a task gets', () => {
    for (const label of [undefined, 'gate', 'visual']) {
      const s = B.section(briefs, { id: 'X', class: 'K', labels: label ? [label] : [], owned_files: [] });
      expect(s.cut, label).toEqual([]);
      expect(s.ids, label).toHaveLength(label ? 3 : 2);
    }
  });

  it.each(['track.md', 'track-d.md'])('%s says Glob first, and Read for background output', (f) => {
    const s = fs.readFileSync(path.join(ROOT, 'plugin', 'agents', f), 'utf8').replace(/\s+/g, ' ');
    expect(s).toContain('a file name you have not seen: Glob first');
    expect(s).toContain('the output of a background task: Read, never the shell');
  });
});
