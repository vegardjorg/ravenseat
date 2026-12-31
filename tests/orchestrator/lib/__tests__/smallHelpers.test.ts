// smallHelpers.js: the helpers hooks and locks share. It imports nothing (a hook loads it on every tool call).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const FILE = require.resolve('../../../../plugin/scripts/orchestrator/lib/smallHelpers.js');
const H = require(FILE);

describe('smallHelpers', () => {
  it('imports nothing', () => {
    expect(fs.readFileSync(FILE, 'utf8')).not.toMatch(/\brequire\s*\(|\bimport\s*[\s({'"]/);
  });

  it.each([
    [[], null],
    [[7], 7],
    [[9, 1, 5], 5],
    [[10, 2, 4, 1], 3],
  ])('median of %j is %j, and the list is left as it was', (xs, want) => {
    const before = [...xs];
    expect(H.median(xs)).toBe(want);
    expect(xs).toEqual(before);
  });

  it('gives null for a read that throws or JSON that does not parse', () => {
    expect(H.orNull(() => fs.readFileSync(`${FILE}.missing`, 'utf8'))).toBe(null);
    expect(H.parseJson('{"a":1}')).toEqual({ a: 1 });
    expect(H.parseJson('{')).toBe(null);
  });

  it('releases a lock once, and a release that fails throws nothing', () => {
    const before = process.listeners('exit');
    let freed = 0;
    const release = H.releaseAtExit(() => {
      freed++;
      throw new Error('gone');
    });
    const added = process.listeners('exit').filter((l) => !before.includes(l));
    expect(added).toEqual([release]);
    process.removeListener('exit', release);
    release();
    release();
    expect(freed).toBe(1);
  });
});
