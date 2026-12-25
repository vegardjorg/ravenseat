// =============================================================
// formatVersion.test.ts: lib/formatVersion.js, the line that stops a write to a state file a newer Ravenseat wrote.
// The files themselves, also through the command line, are in queueArchive.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const FV = require('../../../../plugin/scripts/orchestrator/lib/formatVersion.js') as any;

const FILES = ['queue.json', 'queue-archive.json', 'plans.json'];

describe('newerFormat', () => {
  it('no version and version 1 stop nothing, and neither does a value that is no object', () => {
    for (const file of FILES) for (const data of [{}, { tasks: [] }, { version: 1 }, { version: undefined }, null, undefined, []]) expect(FV.newerFormat(data, file)).toBeNull();
  });

  it('a version above the newest known one gives one plain line that names the file and what to do', () => {
    // queue-archive.json is at version 2 (one file per month, ARCHIVE-SHARDS-1); its month files and the others at 1.
    expect(FV.newerFormat({ version: 2 }, 'queue-archive.json')).toBeNull();
    expect(FV.newerFormat({ version: 3 }, 'queue-archive.json')).toContain('queue-archive.json has version 3, written by a newer Ravenseat');
    for (const file of ['queue.json', 'plans.json', 'queue-archive/2026-12.json', 'constructor']) {
      expect(FV.newerFormat({ version: 2 }, file)).toBe(`${file} has version 2, written by a newer Ravenseat: update the plugin. The file was not changed.`);
      expect(FV.newerFormat({ version: 1.5 }, file)).toContain('has version 1.5');
    }
  });

  it('a version that is not a number stops the write in the same way in all three files, on one short line', () => {
    for (const file of FILES) {
      expect(FV.newerFormat({ version: '1' }, file)).toBe(
        `${file} has a version that is not a number ("1"), so a newer Ravenseat may have written it: update the plugin. The file was not changed.`,
      );
      for (const version of ['two\nlines', null, true, NaN, {}, [], 'x'.repeat(5000)]) {
        const line = FV.newerFormat({ version }, file);
        expect(line).toContain(`${file} has a version that is not a number`);
        expect(line).not.toContain('\n');
        expect(line.length).toBeLessThan(250);
      }
    }
  });
});
