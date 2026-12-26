// =============================================================
// taskSize.test.ts: task size calibration at add (SIZE-CAL-1, lib/taskSize.js).
//
// Locks: (1) the floor is max(owned files x 8, planned lines / 10); (2) a content_min below it gives one WARNING line,
// at or above it none; (3) 7+ owned files give the split advice, 6 do not, and never both lines; (4) planned lines come from `planned_lines` or
// "<n> lines" in the title/mission; (5) external rows are skipped; (6) lines per content_min at merge.
// Pure.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const S = require('../../../../plugin/scripts/orchestrator/lib/taskSize.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const files = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.js`);

describe('contentFloor', () => {
  it('is owned files x 8 without planned lines', () => {
    expect(S.contentFloor({ owned_files: files(3) })).toEqual({ floor: 24, files: 3, plannedLines: null, byFiles: 24, byLines: 0 });
  });

  it('takes planned lines / 10 when that is larger, rounded up', () => {
    expect(S.contentFloor({ owned_files: files(2), planned_lines: 401 }).floor).toBe(41);
    expect(S.contentFloor({ owned_files: files(6), planned_lines: 100 }).floor).toBe(48);
  });

  it('counts distinct text entries only', () => {
    expect(S.ownedCount({ owned_files: ['a.js', 'a.js', ' ', 3, 'b.js'] })).toBe(2);
    expect(S.ownedCount({})).toBe(0);
  });
});

describe('plannedLines', () => {
  it('prefers the planned_lines field', () => {
    expect(S.plannedLines({ planned_lines: 250, mission: 'about 900 lines' })).toBe(250);
  });

  it('reads "<n> lines" from the title or mission text', () => {
    expect(S.plannedLines({ title: 'Export (about 200 lines)' })).toBe(200);
    expect(S.plannedLines({ mission: 'A ~150 new code lines change' })).toBe(150);
    expect(S.plannedLines({ mission: 'roughly 1,200 lines of parser' })).toBe(1200);
  });

  it('is null without a count, for "line 42" and for a mission path object', () => {
    expect(S.plannedLines({ title: 'Fix', mission: 'see line 42' })).toBeNull();
    expect(S.plannedLines({ planned_lines: -5, mission: { path: 'x.md' } })).toBeNull();
    expect(S.plannedLines(null)).toBeNull();
  });
});

describe('addWarnings', () => {
  it('warns when content_min is below the floor, never otherwise', () => {
    const lines = S.addWarnings([{ id: 'A', content_min: 20, owned_files: files(4) }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^WARNING: A: content_min 20 is below the size floor 32 \(max of 4 owned files x 8\); consider content_min 32\./);
    expect(S.addWarnings([{ id: 'B', content_min: 32, owned_files: files(4) }])).toEqual([]);
  });

  it('names planned lines in the warning and uses the default 30 when content_min is missing', () => {
    const [l] = S.addWarnings([{ id: 'C', owned_files: files(1), planned_lines: 500 }]);
    expect(l).toContain('content_min 30 (default) is below the size floor 50');
    expect(l).toContain('500 planned lines / 10');
  });

  it('suggests a split at 7 owned files, not at 6', () => {
    const seven = S.addWarnings([{ id: 'D', content_min: 120, owned_files: files(7) }]);
    expect(seven).toEqual([expect.stringMatching(/^WARNING: D: too large \(7 owned files, 7 or more\)\. Split it/)]);
    expect(S.addWarnings([{ id: 'E', content_min: 120, owned_files: files(6) }])).toEqual([]);
  });

  it('gives one advice for a large under-sized task, and skips external rows and junk', () => {
    expect(S.addWarnings([{ id: 'F', content_min: 30, owned_files: files(8) }])).toEqual([expect.stringMatching(/too large.*Split it/)]);
    expect(S.addWarnings([{ id: 'G', status: 'external', content_min: 0, owned_files: files(9) }, null, 'x'])).toEqual([]);
    expect(S.addWarnings(undefined)).toEqual([]);
  });
});

describe('linesPerContentMin', () => {
  it('is diff_lines / content_min with one decimal', () => {
    expect(S.linesPerContentMin({ diff_lines: 400, content_min: 30 })).toBe(13.3);
    expect(S.linesPerContentMin({ diff_lines: 0, content_min: 45 })).toBe(0);
  });

  it('is null without measured lines or a positive content_min', () => {
    expect(S.linesPerContentMin({ content_min: 30 })).toBeNull();
    expect(S.linesPerContentMin({ diff_lines: 100 })).toBeNull();
    expect(S.linesPerContentMin({ diff_lines: 100, content_min: 0 })).toBeNull();
  });

  it('exports the review threshold', () => {
    expect(S.ROUND_RISK_RATE).toBe(10);
  });
});
