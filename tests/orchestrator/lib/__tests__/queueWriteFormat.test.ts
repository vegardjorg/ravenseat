// =============================================================
// queueWriteFormat.test.ts: queue.json is written compact, without indentation (STORE-COMPACT-1).
//
// Why: write() in cli/context.mjs runs on every queue command that changes something, and every command parses the
// file. The indentation was about a quarter of the bytes (1.2 MB of 5 MB on 11.12; 0.55 MB of 2.4 MB on 14.12) and
// about 5 ms per write (measured 14.12 on a 1.8 MB queue: 20.4 ms compact, 25.5 ms indented). A later edit that puts
// `null, 2` back would cost that on every write without any test noticing, so this locks the format.
//
// Static: reads the source of write() and never imports context.mjs (its import reads the queue config and folders).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const CONTEXT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'context.mjs');

/** The body of `export function write(queue)`, up to the first closing brace at column 0. */
function writeBody(src: string): string {
  const start = src.indexOf('export function write(queue)');
  if (start < 0) return '';
  const end = src.indexOf('\n}\n', start);
  return src.slice(start, end < 0 ? undefined : end);
}

describe('queue.json write format (STORE-COMPACT-1)', () => {
  const body = writeBody(fs.readFileSync(CONTEXT, 'utf8'));

  it('finds write() in cli/context.mjs', () => {
    expect(body.length).toBeGreaterThan(100);
  });

  it('serializes the queue compact, one trailing newline', () => {
    expect(body).toContain("JSON.stringify(queue) + '\\n'");
  });

  it('never indents the queue (no space argument to JSON.stringify of the queue)', () => {
    expect(body).not.toMatch(/JSON\.stringify\(\s*queue\s*,/);
  });

  it('the compact text parses back to the same queue', () => {
    const queue = { version: 1, tasks: [{ id: 'A-1', status: 'waiting', files: ['a.js'] }], changed: '2026-12-14T00:00:00.000Z' };
    const text = JSON.stringify(queue) + '\n';
    expect(text.split('\n').length).toBe(2);
    expect(JSON.parse(text)).toEqual(queue);
  });
});
