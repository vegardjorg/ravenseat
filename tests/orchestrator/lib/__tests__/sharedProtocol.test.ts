// sharedProtocol.test.ts: the review copy of a track prompt leaves out the shared protocol (PERF, 11.12).
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { stripSharedProtocol } = require('../../../../plugin/scripts/orchestrator/lib/sharedProtocol.js');

const PROMPT = [
  '# TRACK A-1 (title)',
  '',
  'Read first: docs/x.md',
  '',
  '## SHARED PROTOCOL FOR TRACKS FROM THE WORK QUEUE (binding)',
  '1. protocol point',
  '2. protocol point',
  '',
  '## TRACK A-1 (title; class K)',
  '1. mission point',
].join('\n');

describe('stripSharedProtocol', () => {
  it('keeps the title, the read-first list and the task block, and names where the protocol is', () => {
    const out = stripSharedProtocol(PROMPT, 'A-1');
    expect(out).toContain('# TRACK A-1 (title)');
    expect(out).toContain('Read first: docs/x.md');
    expect(out).toContain('## TRACK A-1 (title; class K)\n1. mission point');
    expect(out).not.toContain('protocol point');
    expect(out).toContain('prompt-A-1.md');
  });

  // cicd-RV18 (TOKEN-15B L1): the prompt now puts the common protocol part first, then the title and the read-first
  // list, then the part for the class. Both parts go; the title and the read-first list between them stay.
  it('the two-part layout: both protocol parts go, the title and read-first list between them stay, one note', () => {
    const twoPart = [
      '## SHARED PROTOCOL FOR TRACKS FROM THE WORK QUEUE (binding)',
      'common protocol point',
      '',
      '# TRACK A-1 (title)',
      '',
      'Read these in your first turn: docs/x.md',
      '',
      '## SHARED PROTOCOL, THE PART FOR THIS TRACK (binding)',
      'class protocol point',
      '',
      '## TRACK A-1 (title; class K)',
      '1. mission point',
    ].join('\n');
    const out = stripSharedProtocol(twoPart, 'A-1');
    expect(out).not.toMatch(/protocol point/);
    expect(out).toContain('# TRACK A-1 (title)\n\nRead these in your first turn: docs/x.md');
    expect(out).toContain('## TRACK A-1 (title; class K)\n1. mission point');
    expect(out.match(/prompt-A-1\.md/g)).toHaveLength(1);
    expect(out.indexOf('# TRACK A-1 (title)')).toBeLessThan(out.indexOf('## TRACK A-1 (title; class K)'));
  });

  it('leaves a text without both headings as it is', () => {
    expect(stripSharedProtocol('# T\n## TRACK A\n1. x', 'A')).toBe('# T\n## TRACK A\n1. x');
    expect(stripSharedProtocol('# T\n## SHARED PROTOCOL\n1. x', 'A')).toBe('# T\n## SHARED PROTOCOL\n1. x');
  });
});
