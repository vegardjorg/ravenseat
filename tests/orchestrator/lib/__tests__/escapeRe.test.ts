// escapeRe.test.ts: the shared regex escape (lib/escapeRe.js, ESCAPE-RE-SHARED-1). Pure, no process.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const { escapeRe } = require('../../../../plugin/scripts/orchestrator/lib/escapeRe.js') as any;
const calls = require('../../../../plugin/scripts/orchestrator/lib/approval/calls.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

describe('escapeRe', () => {
  it('escapes every regex special character so the text matches only itself', () => {
    const text = 'a.b*c+d?e^f${g}(h)|i[j]\\k';
    const re = new RegExp(`^${escapeRe(text)}$`);
    expect(re.test(text)).toBe(true);
    expect(re.test('aXb*c+d?e^f${g}(h)|i[j]\\k')).toBe(false);
  });

  it('leaves plain text as it is', () => {
    expect(escapeRe('TASK-1_a/b')).toBe('TASK-1_a/b');
  });

  it('coerces a value that is not a string instead of throwing', () => {
    expect(escapeRe(1.5)).toBe('1\\.5');
    expect(escapeRe(null)).toBe('null');
    expect(escapeRe(undefined)).toBe('undefined');
  });

  it('approval/calls.js re-exports the same function (approval/transcript.js imports it there)', () => {
    expect(calls.escapeRe).toBe(escapeRe);
  });

  it('the modules that had a copy define none any more', () => {
    const former = [
      'lib/approval/calls.js',
      'lib/guardProve.js',
      'lib/settingsView.js',
      'lib/startChecks.js',
      'lib/tidy.js',
      'lib/timeLogArchive.js',
      'queue-board/plans/cleanup.js',
    ];
    for (const rel of former) {
      const text = readFileSync(join(ORCH, rel), 'utf8');
      expect(text, rel).not.toMatch(/const escapeRe\s*=/);
    }
  });
});
