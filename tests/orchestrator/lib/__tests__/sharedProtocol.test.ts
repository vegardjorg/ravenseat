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

  it('leaves a text without both headings as it is', () => {
    expect(stripSharedProtocol('# T\n## TRACK A\n1. x', 'A')).toBe('# T\n## TRACK A\n1. x');
    expect(stripSharedProtocol('# T\n## SHARED PROTOCOL\n1. x', 'A')).toBe('# T\n## SHARED PROTOCOL\n1. x');
  });
});
