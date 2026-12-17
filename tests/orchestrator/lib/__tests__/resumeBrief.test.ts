// =============================================================
// resumeBrief.test.ts: lib/logic/resume.js fixWorkLines (FIXBRIEF-FINDINGS-1, FR-134). A fix round with a merge
// conflict and a findings file lists the conflict first and then the review findings to fix; it never says there are
// no review findings. With no reviewer files and no findings file, the machine check stays the whole work. Pure.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const R = require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js') as {
  fixWorkLines: (p: { o: object; reviewFiles?: string[]; findingsFile?: string | null; base?: string; branch?: string }) => string[];
  resumeBlock: (p: { o: object; round: number; reason: string; original?: string; findingsFile?: string | null }) => string;
};

const NONE = 'There are no review findings';
const FIX = 'Fix the review findings';
const mc = { at: '2026-12-17T08:00:00Z', files: [{ file: 'lib/a.js', tasks: ['B'], commits: [] }] };
const o = { id: 'A', title: 'Task A', class: 'K', branch: 'queue/A', merge_conflict: mc };

describe('fixWorkLines with a conflict (FIXBRIEF-FINDINGS-1)', () => {
  it('a findings file and no reviewer files: the conflict first, then the findings to fix', () => {
    const text = R.fixWorkLines({ o, reviewFiles: [], findingsFile: '/s/findings-A-r1.md', base: 'main', branch: 'queue/A' }).join('\n');
    expect(text).not.toContain(NONE);
    expect(text).toContain(FIX);
    expect(text.indexOf('CONFLICTED')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('CONFLICTED')).toBeLessThan(text.indexOf(FIX));
  });

  it('CI-d9312cb: a findings file that is only the red check output (findingsFromMachine) is no review findings', () => {
    const text = R.fixWorkLines({ o, reviewFiles: [], findingsFile: '/s/findings-A-r1.md', findingsFromMachine: true, base: 'main', branch: 'queue/A' } as never).join('\n');
    expect(text).toContain(NONE);
    expect(text).not.toContain(FIX);
  });

  it('no findings file and no reviewer files: the conflict is the work, as before', () => {
    const text = R.fixWorkLines({ o, reviewFiles: [], base: 'main', branch: 'queue/A' }).join('\n');
    expect(text).toContain('CONFLICTED');
    expect(text).toContain(NONE);
    expect(text).not.toContain(FIX);
  });

  it('reviewer files without a findings file: the findings to fix', () => {
    const text = R.fixWorkLines({ o, reviewFiles: ['reviewer-gap.md'], base: 'main', branch: 'queue/A' }).join('\n');
    expect(text).not.toContain(NONE);
    expect(text).toContain(FIX);
  });

  it('the new agent mission (resumeBlock) passes its findings file on', () => {
    const brief = R.resumeBlock({ o, round: 1, reason: 'fix', original: 'mission', findingsFile: '/nonexistent/findings-A-r1.md' });
    expect(brief).toContain('CONFLICTED');
    expect(brief).not.toContain(NONE);
    expect(brief).toContain(FIX);
  });
});
