// =============================================================
// missionOutline.test.ts: the "Where things are in your files" section of a mission (CTX-SYMBOL-MAP-1). Pure logic,
// no process: make-mission.mjs is imported for its helpers only (its script part runs only as a child).
//
// Locks: (1) an owned file over 150 lines gets its readOutline lines, capped at about 50 lines in all with "+N more";
// small files, unknown types and no files give no section; (2) the section sits after the shared prefix, which is
// byte-identical with and without it; (3) mission.outline false turns it off; (4) any error gives no section.
// =============================================================
import { describe, expect, it } from 'vitest';

type Read = (rel: string) => string | null;
type MM = {
  OUTLINE_MIN_LINES: number;
  OUTLINE_CAP: number;
  outlineEnabled: (cfg: unknown) => boolean;
  outlineSection: (files: unknown, o?: { read: Read; enabled?: boolean; cap?: number; minLines?: number }) => string;
  composePrompt: (p: Record<string, string>) => string;
};
const MM = (await import('../../../../plugin/scripts/orchestrator/make-mission.mjs')) as unknown as MM;

/** A JS file of `lines` lines with `fns` top-level functions spread over it. */
function jsFile(lines: number, fns: number, name = 'f'): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) out.push(i < fns ? `export function ${name}${i}() {}` : '  // filler');
  return out.join('\n');
}

const reader = (files: Record<string, string>): Read => (rel) => files[rel] ?? null;

describe('outlineSection', () => {
  it('lists the outline of an owned file over 150 lines, with line numbers', () => {
    const s = MM.outlineSection(['src/big.js'], { read: reader({ 'src/big.js': jsFile(200, 3) }) });
    expect(s.split('\n')[0]).toBe('## Where things are in your files');
    expect(s).toContain('- src/big.js (200 lines)');
    expect(s).toContain('  1: export function f0() {}');
    expect(s).toContain('  3: export function f2() {}');
    expect(s).not.toContain('more');
  });

  it('gives no section for small files, unknown types, missing files or none', () => {
    const files = { 'src/small.js': jsFile(150, 5), 'data/big.bin': jsFile(400, 5) };
    expect(MM.outlineSection(['src/small.js', 'data/big.bin', 'src/gone.js'], { read: reader(files) })).toBe('');
    expect(MM.outlineSection([], { read: reader(files) })).toBe('');
    expect(MM.outlineSection(undefined, { read: reader(files) })).toBe('');
  });

  it('caps the section at about 50 lines in all, with "+N more" per file and for files left out', () => {
    const files: Record<string, string> = {};
    const names: string[] = [];
    for (let i = 0; i < 30; i++) {
      names.push(`src/m${i}.ts`);
      files[`src/m${i}.ts`] = jsFile(300, 80, `g${i}_`);
    }
    const one = MM.outlineSection([names[0]], { read: reader(files) });
    const oneRows = one.split('\n').slice(2);
    expect(oneRows.length).toBeLessThanOrEqual(MM.OUTLINE_CAP);
    expect(one).toContain('+');
    expect(oneRows.at(-1)).toMatch(/^ {2}\+\d+ more \(Grep -n\)$/);

    const many = MM.outlineSection(names, { read: reader(files) });
    const rows = many.split('\n').slice(2);
    expect(rows.length).toBeLessThanOrEqual(MM.OUTLINE_CAP + 1);
    expect(rows.at(-1)).toMatch(/^- \+\d+ more files over 150 lines/);
    // Every file shown gets at least one entry before its "+N more".
    const shown = rows.filter((r) => r.startsWith('- src/'));
    expect(shown.length).toBeGreaterThan(1);
    for (const f of shown) expect(rows[rows.indexOf(f) + 1]).toMatch(/^ {2}\d+: /);
  });

  it('is off with mission.outline false and on by default', () => {
    const read = reader({ 'src/big.js': jsFile(200, 3) });
    expect(MM.outlineEnabled({})).toBe(true);
    expect(MM.outlineEnabled({ mission: { outline: true } })).toBe(true);
    expect(MM.outlineEnabled({ mission: { outline: false } })).toBe(false);
    expect(MM.outlineSection(['src/big.js'], { read, enabled: false })).toBe('');
  });

  it('fails open: a reader that throws or no options give no section', () => {
    const read: Read = () => {
      throw new Error('fake-boom');
    };
    expect(MM.outlineSection(['src/big.js'], { read })).toBe('');
    expect(MM.outlineSection(['src/big.js'])).toBe('');
  });
});

describe('composePrompt', () => {
  it('places the section after the shared prefix, which stays byte-identical', () => {
    const outline = MM.outlineSection(['src/big.js'], { read: reader({ 'src/big.js': jsFile(200, 3) }) });
    expect(outline).not.toBe('');
    const parts = { prefix: 'SHARED PROTOCOL\nstatic text', title: 'TRACK X-1', readLine: 'Read these:\n- a.js\n\n', body: 'BODY', checklist: 'CHECK' };
    const without = MM.composePrompt({ ...parts });
    const withIt = MM.composePrompt({ ...parts, outline });
    const shared = `${parts.prefix}\n\n# ${parts.title}\n\n${parts.readLine}`;
    expect(without.startsWith(shared)).toBe(true);
    expect(withIt.startsWith(shared)).toBe(true);
    expect(withIt.indexOf(outline)).toBe(shared.length);
    expect(withIt.replace(`${outline}\n\n`, '')).toBe(without);
  });
});
