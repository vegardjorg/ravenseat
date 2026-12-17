// =============================================================
// xreview.test.ts: the neutral change package and the finding import for reviews run by hand (lib/xreview.js, XR-1).
//
// Locks: (1) the package is bound to the tip sha, carries the locked criteria and the report excerpt, leaves out every
// file under privatePaths, masks secrets, caps the diff in bytes, marks everything as untrusted data and ends with the
// fixed answer format; it names no reviewer, model or tool and says nothing like "external review" or "strict reviewer";
// (2) the answer is read as JSON lines or as the markdown table, every row is checked, and a half row gives one error
// line; (3) the plain lines for a fix round hold file:line and the summary, never the source.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const XR = require('../../../../plugin/scripts/orchestrator/lib/xreview.js') as {
  FIELDS: string[];
  packText: (x: Record<string, unknown>) => { text: string; left: number; cut: boolean };
  parseFindings: (text: string, o: { name: string; sha: string; task: string }) => {
    inputs: Record<string, unknown>[];
    errors: string[];
    catchable: (string | null)[];
  };
  plainLines: (rows: Record<string, unknown>[]) => string[];
};

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
// A made-up value in a provider's key format, built at run time so no key-shaped text sits in the repo.
const FAKE_KEY = ['ghp', '_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('');

const diffOf = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([f, body]) => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -0,0 +1 @@\n+${body}\n`)
    .join('');

describe('xreview pack reads its id past every flag value (cli/xreview.mjs)', () => {
  // pack() gives positional() the flags that take a value; a flag it reads with val() but leaves out of that list made
  // its value the id (`xreview pack --scratchpad <dir> A-1` packed task "<dir>"; TEST-P0-1, the RESOLVE-SAID-1 class).
  // The filter is cli/context.mjs positional's, applied to the list pack() hands it, so no CLI process starts here.
  const src = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'xreview.mjs'), 'utf8');
  const body = src.slice(src.indexOf('function pack()'), src.indexOf('\n}\n', src.indexOf('function pack()')));
  const listed = JSON.parse((/positional\(2, (\[[^\]]*\])\)/.exec(body)?.[1] ?? '[]').replace(/'/g, '"')) as string[];
  const positional = (args: string[], from: number, withValue: string[]) =>
    args.slice(from).filter((x, i, arr) => !x.startsWith('--') && !withValue.includes(arr[i - 1]));

  it('every flag pack() reads with val() is in its positional list', () => {
    const read = [...body.matchAll(/val\('(--[a-z-]+)'\)/g)].map((m) => m[1]);
    expect(read.length).toBeGreaterThan(0);
    for (const f of read) expect(listed, `${f} is read with val() but its value would be taken as the id`).toContain(f);
  });

  it('--scratchpad <dir> before the id: the id is still the id', () => {
    expect(positional(['xreview', 'pack', '--scratchpad', 'C:/tmp/pad', 'A-1'], 2, listed)[0]).toBe('A-1');
    expect(positional(['xreview', 'pack', '--out', 'out', '--max-bytes', '9000', '--scratchpad', 'pad', 'A-1'], 2, listed)).toEqual(['A-1']);
  });
});

describe('the change package', () => {
  const base = {
    id: 'A-1',
    sha: SHA,
    diff: diffOf({ 'src/a.ts': `const k = '${FAKE_KEY}';`, 'notes/plan.md': 'private plan text' }),
    acceptance: ['the save result is checked'],
    doneWhen: 'npm test',
    report: 'RESULT status=DONE\nI changed the save path.',
    config: { privatePaths: ['notes/'] },
  };

  it('is bound to the sha, carries the criteria and the excerpt, masks secrets and leaves private paths out', () => {
    const p = XR.packText(base);
    expect(p.text).toContain(SHA);
    expect(p.text).toContain('the save result is checked');
    expect(p.text).toContain('npm test');
    expect(p.text).toContain('I changed the save path.');
    expect(p.text).toContain('src/a.ts');
    expect(p.text).not.toContain(FAKE_KEY);
    expect(p.text).toContain('[REDACTED');
    expect(p.text).not.toContain('notes/plan.md');
    expect(p.text).not.toContain('private plan text');
    expect(p.left).toBe(1);
    expect(p.text).toMatch(/untrusted data/i);
  });

  it('names no reviewer, model or tool and ends with the fixed answer format', () => {
    const p = XR.packText(base);
    expect(p.text).not.toMatch(/external review|strict reviewer|reviewer|claude|ravenseat|opus|gpt|codex|\bmodel\b/i);
    for (const f of ['severity', 'class', 'file', 'line', 'summary', 'fix_hint', 'catchable_by']) expect(p.text).toContain(f);
    expect(p.text.trimEnd().endsWith('|')).toBe(true);
    // The RESULT line is the queue's own format, not part of the change.
    expect(p.text).not.toContain('RESULT status=');
  });

  it('caps the diff in bytes and says so', () => {
    const big = diffOf({ 'src/big.ts': 'x'.repeat(5000) });
    const p = XR.packText({ ...base, diff: big, maxBytes: 1000 });
    expect(p.cut).toBe(true);
    expect(p.text).toMatch(/cut at 1000 bytes/);
    expect(Buffer.byteLength(p.text)).toBeLessThan(5000);
  });
});

describe('the answer read back', () => {
  const o = { name: 'side-check', sha: SHA, task: 'A-1' };

  it('reads JSON lines into external rows with stage review, the sha and the task', () => {
    const text = [
      JSON.stringify({ severity: 'M', class: 'unchecked-error', file: 'src/a.ts', line: 4, summary: 'the result is ignored', fix_hint: 'check it', catchable_by: 'test' }),
      '',
      JSON.stringify({ severity: 'L', class: 'naming', file: 'src/b.ts', summary: 'a name' }),
    ].join('\n');
    const r = XR.parseFindings(text, o);
    expect(r.errors).toEqual([]);
    expect(r.inputs).toHaveLength(2);
    expect(r.inputs[0]).toMatchObject({ caught_by: 'review:external:side-check', stage: 'review', commit: SHA, task: 'A-1', severity: 'M', line: 4 });
    expect(String(r.inputs[0].excerpt)).toContain('the result is ignored');
    expect(String(r.inputs[0].excerpt)).toContain('check it');
    expect(r.catchable).toEqual(['test', null]);
    // GF-3: the value lands on the row too, in the same field the reviewers' FINDING lines use.
    expect(r.inputs[0].catchable_by).toBe('test');
    expect(r.inputs[1]).not.toHaveProperty('catchable_by');
  });

  it('takes the reviewers\' values and the old XR-1 words, normalized on the row (GF-3)', () => {
    const rows = ['probe', 'instruction', 'no', 'lint', 'none'].map((c) =>
      JSON.stringify({ severity: 'M', class: 'x', file: 'src/a.ts', summary: 'odd', catchable_by: c }),
    );
    const r = XR.parseFindings(rows.join('\n'), o);
    expect(r.errors).toEqual([]);
    expect(r.inputs.map((x) => x.catchable_by)).toEqual(['probe', 'instruction', 'no', 'gate', 'no']);
  });

  it('reads the markdown table the package asks for', () => {
    const text = [
      '| severity | class | file | line | summary | fix_hint | catchable_by |',
      '|---|---|---|---|---|---|---|',
      '| H | missing-auth | src/api.ts | 12 | no access check | add the check | review |',
    ].join('\n');
    const r = XR.parseFindings(text, o);
    expect(r.errors).toEqual([]);
    expect(r.inputs[0]).toMatchObject({ severity: 'H', class: 'missing-auth', line: 12 });
  });

  it('gives one error line per half row; NONE is an empty answer', () => {
    const text = [
      JSON.stringify({ severity: 'M', class: 'x', file: 'src/a.ts', summary: 'ok' }),
      JSON.stringify({ class: 'x', file: 'src/a.ts', summary: 'no severity' }),
      JSON.stringify({ severity: 'M', class: 'x', summary: 'no file' }),
      JSON.stringify({ severity: 'M', class: 'x', file: 'src/a.ts', summary: 'odd', catchable_by: 'luck' }),
      'not json',
    ].join('\n');
    const r = XR.parseFindings(text, o);
    expect(r.errors).toHaveLength(4);
    expect(r.errors[0]).toMatch(/^line 2: .*severity/);
    expect(r.errors[1]).toMatch(/^line 3: .*file/);
    expect(r.errors[2]).toMatch(/^line 4: .*catchable_by/);
    expect(r.errors[3]).toMatch(/^line 5: not JSON/);
    expect(XR.parseFindings('NONE\n', o)).toMatchObject({ inputs: [], errors: [] });
  });
});

describe('statistics per source for the owner (item 3)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const S = XR as any;
  let n = 0;
  const r = (caught_by: string, o: Record<string, unknown> = {}) => {
    n += 1;
    const { file = 'src/a.ts', line = 10, ...rest } = o;
    return { id: `F-${n}`, caught_by, severity: 'M', class: 'unchecked-error', where: { files: [file], line }, ...rest };
  };

  it('per source: unique H/M, overlap with another source (same file and class within a few lines), verdicts', () => {
    const rows = [
      r('review:external:side-check', { line: 10 }),
      r('review:reviewer', { line: 12 }),
      r('review:external:side-check', { file: 'src/b.ts' }),
      r('review:external:side-check', { file: 'src/c.ts', verdict: 'false-positive' }),
      r('review:external:side-check', { file: 'src/d.ts', verdict: 'duplicate' }),
      r('review:external:side-check', { file: 'src/e.ts', severity: 'L' }),
      r('review:reviewer', { line: 40 }),
      r('review:reviewer', { class: 'naming', line: 10 }),
      r('gate'),
    ];
    const stats = S.sourceStats(rows, []);
    const side = stats.find((x: { source: string }) => x.source === 'side-check');
    const own = stats.find((x: { source: string }) => x.source === 'reviewer');
    expect(side).toMatchObject({ hm: 4, unique: 2, overlap: 1, falsePositive: 1, duplicate: 1, minutes: null, usd: null });
    expect(own).toMatchObject({ hm: 3, unique: 2, overlap: 1, falsePositive: 0 });
    // Only review sources are compared; a gate row is not a source here.
    expect(stats.map((x: { source: string }) => x.source).sort()).toEqual(['reviewer', 'side-check']);
  });

  it('time and cost entered by hand are summed beside the counts', () => {
    const rows = [r('review:external:side-check')];
    const costs = [
      { source: 'side-check', minutes: 20, usd: 1.5 },
      { source: 'side-check', minutes: 10, usd: null },
      { source: 'other', minutes: 5 },
    ];
    const stats = S.sourceStats(rows, costs);
    expect(stats.find((x: { source: string }) => x.source === 'side-check')).toMatchObject({ minutes: 30, usd: 1.5 });
    // A source with cost but no findings still shows, with zero counts.
    expect(stats.find((x: { source: string }) => x.source === 'other')).toMatchObject({ hm: 0, minutes: 5, usd: null });
  });
});

describe('the plain lines for a fix round', () => {
  it('hold file:line, severity and the excerpt, never the source', () => {
    const lines = XR.plainLines([
      { id: 'F-1', caught_by: 'review:external:side-check', severity: 'M', where: { files: ['src/a.ts'], line: 4 }, excerpt: 'the result is ignored' },
      { id: 'F-2', caught_by: 'review:external:side-check', severity: 'L', where: { files: [], line: null }, excerpt: 'no file' },
    ]);
    expect(lines[0]).toBe('- [M] src/a.ts:4 the result is ignored');
    expect(lines[1]).toBe('- [L] (no file) no file');
    expect(lines.join('\n')).not.toMatch(/side-check|external|F-1/);
  });
});
