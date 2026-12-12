// =============================================================
// readFirstReminder.test.ts: the once-per-track soft reminder before the first Write/Edit on source when no read-first
// file of the mission was Read (lib/readFirstReminder.js, U5). Never a deny; the hook wiring is one line in
// hook-write-guard.mjs's track path.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

import * as RF from '../../../../plugin/scripts/orchestrator/lib/readFirstReminder';

const MISSION = [
  '# TRACK T1 (one)',
  '',
  'Read these in your first turn, all in the same turn:',
  '- src/a.ts:3',
  '- docs/spec.md § 2 (line 3–5)',
  '- C:/scratch/context-pack.md',
  '',
  'Protocol.',
].join('\n');

const readCall = (file: string) =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: file } }] } });

describe('the pure parts', () => {
  it('readFirstEntries takes the list paths without their suffixes, and any context-pack.md', () => {
    expect(RF.readFirstEntries(MISSION)).toEqual(['src/a.ts', 'docs/spec.md', 'C:/scratch/context-pack.md']);
    expect(RF.readFirstEntries('see /tmp/x/context-pack.md first')).toEqual(['/tmp/x/context-pack.md']);
    expect(RF.readFirstEntries('no list here')).toEqual([]);
  });

  it('V3 P1-10a: the template\'s `<folder>/context-pack.md` placeholder is not a read-first path', () => {
    expect(RF.readFirstEntries('- Map: `<folder>/context-pack.md`\nother text')).toEqual([]);
    expect(RF.readFirstEntries('see context-pack.md')).toEqual([]);
  });

  it('V3 P1-10c: keeps `path` § N and (line A–B) suffixes off the path, and quoted paths with spaces whole', () => {
    expect(RF.entryPath('`docs/x.md` § 6.2')).toBe('docs/x.md');
    expect(RF.entryPath('`docs/x.md` (line 3–9)')).toBe('docs/x.md');
    expect(RF.entryPath('`C:/My Docs/a.md`')).toBe('C:/My Docs/a.md');
    expect(RF.readFirstEntries('Map: `C:/Users/John Doe/scratch/T1/context-pack.md`')).toEqual(['C:/Users/John Doe/scratch/T1/context-pack.md']);
  });

  it('V3 P1-10c: an absolute entry matches a relative read path too', () => {
    expect(RF.hasReadAny(['src/a.ts'], ['C:/w/src/a.ts'])).toBe(true);
    expect(RF.hasReadAny(['src/b.ts'], ['C:/w/src/a.ts'])).toBe(false);
  });

  it('readPaths finds the Read calls only', () => {
    const t = [readCall('C:\\w\\src\\a.ts'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Grep', input: { path: 'x' } }] } })].join('\n');
    expect(RF.readPaths(t)).toEqual(['C:\\w\\src\\a.ts']);
  });

  it('hasReadAny matches an absolute read path on the entry suffix, slashes folded', () => {
    expect(RF.hasReadAny(['C:\\w\\src\\a.ts'], ['src/a.ts'])).toBe(true);
    expect(RF.hasReadAny(['C:/w/src/ab.ts'], ['src/a.ts', 'b.ts'])).toBe(false);
    expect(RF.hasReadAny([], ['src/a.ts'])).toBe(false);
  });

  it('isSource: code and tests yes, documentation no', () => {
    expect(RF.isSource('lib/x.js')).toBe(true);
    expect(RF.isSource('tests/x.test.ts')).toBe(true);
    expect(RF.isSource('docs/x.md')).toBe(false);
    expect(RF.isSource(null)).toBe(false);
  });

  it('the line says "Read <file> before you change source."', () => {
    expect(RF.reminderText(['src/a.ts'])).toMatch(/^Read src\/a\.ts before you change source\./);
    expect(RF.reminderText(['src/a.ts', 'b.md'])).toContain('1 more');
  });
});

describe('forWrite', () => {
  let root: string;
  let state: string;
  let transcript: string;
  const env = () => ({ READ_FIRST_STATE: state });
  const input = (id = 'agent-1') => ({ agent: { id, type: 'track' } });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'read-first-'));
    state = join(root, 'state');
    mkdirSync(join(root, 'repo', '.git'), { recursive: true });
    mkdirSync(join(root, 'repo', 'src'));
    mkdirSync(join(root, 'scratch'));
    writeFileSync(join(root, 'scratch', 'prompt-T1.md'), MISSION);
    transcript = join(root, 'agent.jsonl');
    writeFileSync(
      transcript,
      JSON.stringify({ type: 'user', message: { role: 'user', content: `Read ${join(root, 'scratch', 'prompt-T1.md').replace(/\\/g, '/')} and do the work.` } }) + '\n',
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const src = () => join(root, 'repo', 'src', 'b.ts');

  it('reminds once, before the first write on source, when nothing of the list was read', () => {
    expect(RF.forWrite(input(), src(), { env: env(), transcriptPath: transcript })).toEqual([expect.stringMatching(/^Read src\/a\.ts before you change source/)]);
    expect(RF.forWrite(input(), src(), { env: env(), transcriptPath: transcript })).toEqual([]);
  });

  it('says nothing when one read-first file was Read', () => {
    writeFileSync(transcript, `${readFileSync(transcript, 'utf8')}${readCall(join(root, 'repo', 'docs', 'spec.md'))}\n`);
    expect(RF.forWrite(input(), src(), { env: env(), transcriptPath: transcript })).toEqual([]);
  });

  it('a write on documentation does not count; the first source write still gets the line', () => {
    expect(RF.forWrite(input(), join(root, 'repo', 'notes.md'), { env: env(), transcriptPath: transcript })).toEqual([]);
    expect(RF.forWrite(input(), src(), { env: env(), transcriptPath: transcript })).toHaveLength(1);
  });

  it('V3 P1-10c: the marker is made exclusively, so a write that finds it made says nothing', () => {
    mkdirSync(state, { recursive: true });
    // A parallel write made the marker between the existence check and the create: exclusive create fails, no line.
    const fsMod = require('fs');
    const real = fsMod.existsSync;
    fsMod.existsSync = (p: string) => (String(p).endsWith('.done') ? false : real(p));
    try {
      writeFileSync(join(state, 'agent-p.done'), '');
      expect(RF.forWrite(input('agent-p'), src(), { env: env(), transcriptPath: transcript })).toEqual([]);
    } finally {
      fsMod.existsSync = real;
    }
  });

  it('V3 P1-10c: a prompt path with spaces in backticks is read whole', () => {
    const spaced = join(root, 'scratch dir');
    mkdirSync(spaced);
    writeFileSync(join(spaced, 'prompt-T2.md'), MISSION);
    writeFileSync(
      transcript,
      JSON.stringify({ type: 'user', message: { role: 'user', content: `Read \`${join(spaced, 'prompt-T2.md').replace(/\\/g, '/')}\` and do the work.` } }) + '\n',
    );
    expect(RF.forWrite(input('agent-s'), src(), { env: env(), transcriptPath: transcript })).toEqual([expect.stringMatching(/^Read src\/a\.ts/)]);
  });

  it('nothing without an agent id, outside a repo, or without a transcript; never throws', () => {
    expect(RF.forWrite({ agent: {} }, src(), { env: env(), transcriptPath: transcript })).toEqual([]);
    expect(RF.forWrite(input('a2'), join(root, 'scratch', 'x.ts'), { env: env(), transcriptPath: transcript })).toEqual([]);
    expect(RF.forWrite(input('a3'), src(), { env: env(), transcriptPath: null })).toEqual([]);
    expect(RF.forWrite(input('a4'), src(), { env: env(), transcriptPath: join(root, 'missing.jsonl') })).toEqual([]);
  });
});
