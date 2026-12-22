// =============================================================
// llmToCodeL2L4.test.ts: L2 FIXES commit claims (never a close) & L4 deterministic inbox prematch.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems');
const PI = require('../../../../plugin/scripts/orchestrator/lib/planInbox');

describe('L2 parseCommitFixes & commitFixClaims', () => {
  it('parses FIXES and CLOSES lines with optional colon and comma-separated review-item keys', () => {
    const msg = 'fix: tighten null check\n\nFIXES: reviewer#1:M2, reviewer-gap#1:L1\nCLOSES reviewer-security#2:M1\n';
    expect(RI.parseCommitFixes(msg)).toEqual(['reviewer#1:M2', 'reviewer-gap#1:L1', 'reviewer-security#2:M1']);
  });

  it('claims M/L items only when commit is strictly after item.sha and diff touches item line, stores full sha, and drops resolved skips', () => {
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
    const res = RI.commitFixClaims(task, { commits, diffFor, isAfterItem: (item: { sha: string }, sha: string) => sha !== item.sha });
    expect(res.claims).toEqual([
      { key: 'reviewer#1:M1', sha: fixSha },
      { key: 'reviewer#1:L1', sha: fixSha },
    ]);
    // M1 was skipped on oldSha and claimed on fixSha -> must NOT remain in skipped.
    expect(res.skipped.some((s: { key: string }) => s.key === 'reviewer#1:M1')).toBe(false);
    expect(res.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'reviewer-security#1:H1', reason: expect.stringContaining('HIGH') }),
        expect.objectContaining({ key: 'reviewer#1:M2', reason: expect.stringContaining('did not change') }),
      ]),
    );
  });

  const SHA1 = '1'.repeat(40);
  const SHA2 = '2'.repeat(40);
  const SHA3 = '3'.repeat(40);
  const item = (over: object = {}) => ({
    key: 'reviewer#1:M1', code: 'M1', reviewer: 'reviewer', round: 1, severity: 'M', mark: 'mechanical', class: 'other',
    status: 'open', disposition: null, file: 'src/a.js', line: 12, sha: SHA1, text: 'null check', ...over,
  });

  it('a claim is a mark on an item that stays open, M and LOW alike, and every listing says it is unverified (WEEKEND-REVIEW-1 S3)', () => {
    const o = { id: 'T-1', review_items: [item(), item({ key: 'reviewer#1:L1', code: 'L1', severity: 'L', mark: 'defer' })] };
    const now = '2026-12-21T12:00:00.000Z';
    const done = RI.recordClaims(o, [{ key: 'reviewer#1:M1', sha: SHA2 }, { key: 'reviewer#1:L1', sha: SHA2 }], now);
    expect(done).toEqual(['reviewer#1:M1', 'reviewer#1:L1']);
    expect(RI.openItems(o)).toHaveLength(2);
    expect(o.review_items[0]).toMatchObject({ status: 'open', disposition: null, claimed_fixed: { sha: SHA2, at: now } });
    expect(RI.itemLine(o.review_items[0])).toContain(`track claims fixed in ${SHA2.slice(0, 12)}, unverified`);
    expect(RI.claimLines(o, []).join('\n')).toMatch(/not verified[\s\S]*reviewer#1:M1[\s\S]*reviewer#1:L1/);
    expect(RI.claimLines({ review_items: [item()] }, [])).toEqual([]);
  });

  it('H1: an item reopened by a later round drops the claim and the old commit can not claim it again (WEEKEND-REVIEW-1)', () => {
    const o = { id: 'T-1', review_items: [item({ claimed_fixed: { sha: SHA2, at: 'x' }, status: 'closed', closed: 'x', disposition: { kind: 'fixed', ref: SHA2 } })] };
    // Round 2 reviewed SHA3 and finds the same line again: the fix in SHA2 did not hold.
    const again = item({ key: 'reviewer#2:M1', round: 2, sha: SHA3 });
    const items = RI.mergeItems(o.review_items, [again], { now: 'y' }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: 'open', disposition: null, sha: SHA3 });
    expect(items[0].claimed_fixed).toBeUndefined();
    // The next receive reads the same FIXES commit: it is not after SHA3, so there is no claim and nothing closes.
    const order = [SHA1, SHA2, SHA3];
    const res = RI.commitFixClaims(
      { review_items: items },
      {
        commits: [{ sha: SHA2, message: 'FIXES reviewer#1:M1' }],
        diffFor: () => '@@ -12,1 +12,1 @@\n-a\n+b',
        isAfterItem: (x: { sha: string }, sha: string) => order.indexOf(sha) > order.indexOf(x.sha),
      },
    );
    expect(res.claims).toEqual([]);
    expect(RI.openItems({ review_items: items })).toHaveLength(1);
  });

  it('H1: a still open item a later round repeats drops its claim too; without a reviewed commit no old sha stays', () => {
    const open = item({ claimed_fixed: { sha: SHA2, at: 'x' } });
    const again = item({ key: 'reviewer#2:M1', round: 2, sha: SHA3 });
    const [x] = RI.mergeItems([open], [again], { now: 'y' }).items;
    expect(x).toMatchObject({ status: 'open', sha: SHA3 });
    expect(x.claimed_fixed).toBeUndefined();
    const [y] = RI.mergeItems([open], [{ ...again, sha: undefined }], { now: 'y' }).items;
    expect(y.sha).toBeUndefined();
  });

  it('commit records are read so that a message can not name a commit outside the branch', () => {
    const forged = `feat: x\n\u001e${SHA3}\u001fFIXES reviewer#1:M1`;
    const log = `${SHA1}\n${forged}\u0000${SHA2}\nFIXES reviewer#1:L1\n\u0000${SHA3}\nFIXES reviewer#1:M1\u0000`;
    expect(RI.commitsFromLog(log, [SHA1, SHA2])).toEqual([
      { sha: SHA1, message: forged },
      { sha: SHA2, message: 'FIXES reviewer#1:L1\n' },
    ]);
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
