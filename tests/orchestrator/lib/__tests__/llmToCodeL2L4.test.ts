// =============================================================
// llmToCodeL2L4.test.ts: L2 diff-verified FIXES commit close & L4 deterministic inbox prematch.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems');
const PI = require('../../../../plugin/scripts/orchestrator/lib/planInbox');

describe('L2 parseCommitFixes & commitFixCloses', () => {
  it('parses FIXES and CLOSES lines with optional colon and comma-separated review-item keys', () => {
    const msg = 'fix: tighten null check\n\nFIXES: reviewer#1:M2, reviewer-gap#1:L1\nCLOSES reviewer-security#2:M1\n';
    expect(RI.parseCommitFixes(msg)).toEqual(['reviewer#1:M2', 'reviewer-gap#1:L1', 'reviewer-security#2:M1']);
  });

  it('auto-closes verified M/L items only when commit is strictly after item.sha and diff touches item line, stores full sha, and drops resolved skips', () => {
    const task = {
      review_items: [
        { key: 'reviewer#1:M1', severity: 'M', status: 'open', file: 'src/a.js', line: 12, sha: '0000000000000000000000000000000000000001', text: 'null check' },
        { key: 'reviewer#1:L1', severity: 'L', status: 'open', file: 'src/b.js', line: 5, sha: '0000000000000000000000000000000000000001', text: 'typo' },
        { key: 'reviewer-security#1:H1', severity: 'H', status: 'open', file: 'src/c.js', line: 20, sha: '0000000000000000000000000000000000000001', text: 'auth hole' },
        { key: 'reviewer#1:M2', severity: 'M', status: 'open', file: 'src/d.js', line: 40, sha: '0000000000000000000000000000000000000001', text: 'wrong line' },
      ],
    };
    const oldSha = '0000000000000000000000000000000000000001';
    const fixSha = 'abcdef1234567890abcdef1234567890abcdef12';
    const commits = [
      { sha: oldSha, message: 'feat: initial commit\n\nFIXES reviewer#1:M1' },
      {
        sha: fixSha,
        message: 'fix: handle review items\n\nFIXES reviewer#1:M1, reviewer#1:L1, reviewer-security#1:H1, reviewer#1:M2',
      },
    ];
    const diffFor = (item: { file: string }) => {
      if (item.file === 'src/a.js') return '@@ -12,1 +12,2 @@\n-old\n+new\n+guard';
      if (item.file === 'src/b.js') return '@@ -5,1 +5,1 @@\n-tyop\n+typo';
      if (item.file === 'src/d.js') return '@@ -1,1 +1,1 @@\n-unrelated\n+top';
      return '';
    };
    const res = RI.commitFixCloses(task, { commits, diffFor, isAfterItem: (item: { sha: string }, sha: string) => sha !== item.sha });
    expect(res.closed.map((c: { key: string }) => c.key)).toEqual(['reviewer#1:M1', 'reviewer#1:L1']);
    expect(res.closed[0].ref).toBe(fixSha);
    // M1 was skipped on oldSha and closed on fixSha -> must NOT remain in skipped.
    expect(res.skipped.some((s: { key: string }) => s.key === 'reviewer#1:M1')).toBe(false);
    expect(res.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'reviewer-security#1:H1', reason: expect.stringContaining('HIGH') }),
        expect.objectContaining({ key: 'reviewer#1:M2', reason: expect.stringContaining('did not change') }),
      ]),
    );
  });
});

describe('L4 prematchInbox', () => {
  it('clusters duplicate inbox items, flags stale items, and suggests projects deterministically', () => {
    const now = Date.parse('2026-12-21T12:00:00Z');
    const reg = {
      entries: [
        {
          id: 'PL-SEC-1',
          title: 'Add secretReads Grep coverage for env files',
          summary: 'Cover Grep tool calls in hook-read-guard',
          project: 'general',
          priority: 'later',
          inbox: { at: '2026-10-01T10:00:00Z', by: 'owner' },
        },
        {
          id: 'PL-SEC-2',
          title: 'Grep coverage for secretReads on env files',
          summary: 'Make hook-read-guard inspect Grep calls too',
          project: 'general',
          priority: 'later',
          inbox: { at: '2026-12-20T10:00:00Z', by: 'owner' },
        },
        {
          id: 'PL-BOARD-1',
          title: 'Optimize queue board polling speed',
          summary: 'Reduce latency in queue-board settings endpoint',
          project: 'general',
          priority: 'later',
          inbox: { at: '2026-12-19T10:00:00Z', by: 'owner' },
        },
      ],
    };
    const projects = {
      general: { title: 'General' },
      security: { title: 'Security guards and secretReads' },
      board: { title: 'Queue Board UI' },
    };
    const pm = PI.prematchInbox(reg, [], projects, { now, staleDays: 30 });
    expect(pm.total).toBe(3);
    expect(pm.staleCount).toBe(1);
    expect(pm.duplicateCount).toBe(2);
    expect(pm.clusters).toEqual([{ members: ['PL-SEC-1', 'PL-SEC-2'] }]);
    const sec1 = pm.items.find((i: { id: string }) => i.id === 'PL-SEC-1');
    expect(sec1.stale).toBe(true);
    expect(sec1.suggestedProject?.project).toBe('security');
    const board1 = pm.items.find((i: { id: string }) => i.id === 'PL-BOARD-1');
    expect(board1.suggestedProject?.project).toBe('board');
    expect(board1.stale).toBe(false);

    // Substring-only key match (`api` inside `capital`) and single short word overlap must NOT false-suggest a project,
    // while Norwegian Unicode tokens (æøå) still match cleanly.
    const pm2 = PI.prematchInbox(
      {
        entries: [
          { id: 'PL-SUB-1', title: 'Capitalization in headings', summary: 'Fix title case', project: 'general', priority: 'later', inbox: { at: '2026-12-20T10:00:00Z' } },
          { id: 'PL-NO-1', title: 'Bedre oppfølging av kjøring i køen', summary: 'Håndtering av feil i køen', project: 'general', priority: 'later', inbox: { at: '2026-12-20T10:00:00Z' } },
        ],
      },
      [],
      {
        api: { title: 'API' },
        drift: { title: 'Oppfølging og håndtering' },
      },
      { now, staleDays: 30 },
    );
    expect(pm2.items.find((i: { id: string }) => i.id === 'PL-SUB-1')?.suggestedProject).toBeNull();
    expect(pm2.items.find((i: { id: string }) => i.id === 'PL-NO-1')?.suggestedProject?.project).toBe('drift');
  });
});
