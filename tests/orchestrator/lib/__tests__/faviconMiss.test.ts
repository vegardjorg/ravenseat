// faviconMiss.test.ts: the screenshot tool's crash guard skips only the browser's own favicon 404 (tools/board-qa).
import { describe, expect, it } from 'vitest';
import { isFaviconMiss } from '../../../../tools/board-qa/faviconMiss.mjs';

describe('isFaviconMiss', () => {
  it('a favicon 404 is skipped', () => {
    expect(isFaviconMiss({ url: 'http://127.0.0.1:2077/favicon.ico' })).toBe(true);
  });

  it('any other miss, and an entry without a url, stays an error', () => {
    for (const entry of [{ url: 'http://127.0.0.1:2077/board/app.js' }, { url: 'http://127.0.0.1:2077/x?f=/favicon.ico' }, {}, null]) expect(isFaviconMiss(entry)).toBe(false);
  });
});
