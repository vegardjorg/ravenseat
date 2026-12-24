// =============================================================
// devilsAdvocate.test.ts: the devil's advocate on a big plan's decision section (PG-7, lib/devilsAdvocate.js;
// plans/plan-gate-vurdering-2026-11-21.md, PG-7).
//
// What the tests prove:
//   - plans.devilsAdvocate is off by default; off means no offer, and on offers only for XL or a zone,
//   - the brief has the decision section and not the investigation (neither its path nor its text),
//   - the answer must have one to three objections, numbered without a gap, and one cheapest test,
//   - the block goes at the end of the decision section, and never completes a missing decision heading.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const DA = require('../../../../plugin/scripts/orchestrator/lib/devilsAdvocate.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const G = require('../../../../plugin/scripts/orchestrator/lib/planGate.js') as any;
const H = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const DOC = [
  '# Exports',
  '## Investigation',
  'We measured the old exporter in plans/old-notes.md and found it slow.',
  '## Decision',
  '**Need and evidence:** three teams asked.',
  '**Success measure:** exports open in a spreadsheet.',
  '',
  '## Later',
  'Something else.',
].join('\n');
const ANSWER = [
  'Some preamble the agent wrote.',
  'OBJECTION 1: The spreadsheet library already reads the format.',
  '**OBJECTION 2:** Only one team uses exports weekly.',
  'OBJECTION 3: The data model change is the real cost.',
  'CHEAPEST TEST: Open last week\'s export in the spreadsheet by hand.',
].join('\n');

describe('the plans.devilsAdvocate switch and the offer', () => {
  it('is off by default, and off means no offer', () => {
    expect(KK.STANDARD.plans.devilsAdvocate).toBe(false);
    expect(DA.setup({}).on).toBe(false);
    expect(DA.setup({ plans: { devilsAdvocate: 'yes' } }).on).toBe(false);
    expect(DA.setup({ plans: { devilsAdvocate: true } }).on).toBe(true);
    expect(DA.offer({ on: false, entry: { id: 'PL-X', size: 'XL' } }).offer).toBe(false);
  });

  it('on, it is offered for XL or a zone only', () => {
    expect(DA.offer({ on: true, entry: { id: 'PL-X', size: 'XL' } })).toMatchObject({ offer: true, why: 'size XL' });
    expect(DA.offer({ on: true, entry: { id: 'PL-Z', size: 'M' }, zones: ['D-0001'] }).why).toBe('in sensitive zone D-0001');
    expect(DA.offer({ on: true, entry: { id: 'PL-L', size: 'L' } }).offer).toBe(false);
  });

  it('runs as the existing challenger helper', () => {
    expect(DA.AGENT).toBe('reviewer-challenger');
    expect(JSON.stringify(H.CATALOG)).toContain('reviewer-challenger');
  });
});

describe('the brief', () => {
  const entry = { id: 'PL-X', title: 'Exports', size: 'XL', sources: [{ path: 'plans/exports.md', anchor: '#investigation', role: 'investigation' }] };
  const section = G.sectionLines(DOC, '#decision').lines.join('\n');
  const text = DA.brief({ entry, section, code: ['src/export/'] });

  it('has the decision section and the code', () => {
    expect(text).toContain('**Success measure:** exports open in a spreadsheet.');
    expect(text).toContain('src/export/');
    expect(text).toMatch(/OBJECTION 1:[\s\S]*CHEAPEST TEST:/);
  });

  it('says nothing is built, there is no review package, and its format replaces the agent\'s own', () => {
    expect(text).toContain('a decision before anything is built');
    expect(text).toContain('There is no review package');
    expect(text).toContain('The format below replaces the answer format in your own instructions');
    expect(text).toContain('one to three OBJECTION lines');
  });

  it('has neither the investigation path nor its text', () => {
    expect(text).not.toContain('plans/exports.md');
    expect(text).not.toContain('old-notes');
    expect(text).not.toContain('found it slow');
  });
});

describe('the answer', () => {
  it('three objections and one cheapest test', () => {
    const a = DA.parseAnswer(ANSWER);
    expect(a.error).toEqual([]);
    expect(a.objections).toEqual([
      'The spreadsheet library already reads the format.',
      'Only one team uses exports weekly.',
      'The data model change is the real cost.',
    ]);
    expect(a.test).toBe("Open last week's export in the spreadsheet by hand.");
  });

  it.each([1, 2, 3])('%i objection(s) and a cheapest test are accepted, and the block follows the number', (n) => {
    const texts = ['a', 'b', 'c'].slice(0, n);
    const a = DA.parseAnswer([...texts.map((t, i) => `OBJECTION ${i + 1}: ${t}`), 'CHEAPEST TEST: try it'].join('\n'));
    expect(a).toEqual({ objections: texts, test: 'try it', error: [] });
    const block = DA.appendBlock(DOC, '#decision', a, { date: '2026-11-21' }).text;
    expect(block.match(/^- Objection \d+: .*$/gm)).toEqual(texts.map((t, i) => `- Objection ${i + 1}: ${t}`));
  });

  it('refuses no objection, four, and numbers with a gap, each with a clear text', () => {
    const refused = (...lines: string[]) => {
      const a = DA.parseAnswer([...lines, 'CHEAPEST TEST: try it'].join('\n'));
      expect(a.objections).toEqual([]);
      expect(a.test).toBeNull();
      return a.error;
    };
    expect(refused()).toEqual(['no OBJECTION line: give one to 3, numbered from 1']);
    expect(refused('OBJECTION 1: a', 'OBJECTION 2: b', 'OBJECTION 3: c', 'OBJECTION 4: d')).toEqual(['at most 3 objections, numbered from 1: OBJECTION 4 does not fit']);
    expect(refused('OBJECTION 1: a', 'OBJECTION 3: c')).toEqual(['OBJECTION 2 must be there once, with text']);
    expect(refused('OBJECTION 2: b')).toEqual(['OBJECTION 1 must be there once, with text']);
    expect(refused('OBJECTION 0: z', 'OBJECTION 1: a')).toEqual(['at most 3 objections, numbered from 1: OBJECTION 0 does not fit']);
    // A number that does not fit is named once; it does not make the ones below it missing.
    expect(refused('OBJECTION 4: d')).toEqual(['at most 3 objections, numbered from 1: OBJECTION 4 does not fit']);
    expect(refused('OBJECTION 1: a', 'OBJECTION 4: d')).toEqual(['at most 3 objections, numbered from 1: OBJECTION 4 does not fit']);
  });

  it.each(['### OBJECTION 3: c', '3. OBJECTION: c', 'OBJECTION #3: c', '__OBJECTION 3:__ c', 'OBJ`ECTION` 3 c', 'OBJECTION three: c', '### Objection: c', 'Third objection: c', '**My last objection** - c', 'Third objection. It is too big', 'The third objection is this: c'])('an objection line it cannot read is refused, never dropped: %s', (line) => {
    const a = DA.parseAnswer(['OBJECTION 1: a', 'OBJECTION 2: b', line, 'CHEAPEST TEST: try it'].join('\n'));
    expect(a).toMatchObject({ objections: [], test: null });
    expect(a.error).toEqual([expect.stringContaining('cannot read this line as an objection')]);
  });

  it('an objection or a test may name another objection by its number', () => {
    const a = DA.parseAnswer('OBJECTION 1: a\nOBJECTION 2: as in objection 1, but slower\nCHEAPEST TEST: try objection 1 first');
    expect(a.error).toEqual([]);
  });

  it('a closing line that only mentions objections is not one', () => {
    const a = DA.parseAnswer('OBJECTION 1: a\nCHEAPEST TEST: try it\nI have no further objections.');
    expect(a).toEqual({ objections: ['a'], test: 'try it', error: [] });
  });

  it('refuses a repeated or an empty objection, and a missing test', () => {
    const lines = ANSWER.split('\n');
    expect(DA.parseAnswer(`${ANSWER}\nOBJECTION 1: again`).error.join(' ')).toMatch(/OBJECTION 1/);
    expect(DA.parseAnswer(ANSWER.replace('The data model change is the real cost.', '')).error.join(' ')).toMatch(/OBJECTION 3/);
    expect(DA.parseAnswer(lines.slice(0, 4).join('\n')).error.join(' ')).toMatch(/CHEAPEST TEST/);
  });
});

// CHALLENGE-1: the chat version has no code of its own, only this section, so its promises are pinned here.
describe('the critical look in the parallel-wave skill', () => {
  const skill = readFileSync(join(__dirname, '../../../../plugin/skills/parallel-wave/SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const section = (skill.split('## A critical look before building\n')[1] ?? '').split('\n## ')[0].replace(/\s+/g, ' ');

  it.each([
    ['only when the owner asks', 'Only when the owner asks, in any wording or language (your judgement); never offer or start one yourself.'],
    ['"be critical" starts no agent', 'answer in chat yourself, no agent'],
    ['a second opinion is one background run', `ONE read-only \`${DA.AGENT}\` run in the background`],
    ['its prompt is neutral', 'never which choice you prefer or who supports it'],
    ['its prompt says there is no package and replaces the format', "nothing is built, there is no review package, and one to three objections plus the cheapest test replace the agent's own answer format"],
    ['"just build it" ends it', '"Just build it" ends the look at once'],
    ['the four mission lines', '`Decision:`, `Why:`, `Left out:`, `Reconsider when:`'],
  ])('%s', (_what, text) => {
    expect(section).toContain(text);
  });
});

describe('the block under the section', () => {
  const answer = DA.parseAnswer(ANSWER);

  it('goes at the end of the decision section, before the next heading', () => {
    const r = DA.appendBlock(DOC, '#decision', answer, { date: '2026-11-21' });
    expect(r.error).toBeNull();
    const lines = r.text.split('\n');
    const block = lines.indexOf("### Devil's advocate (2026-11-21, reviewer-challenger)");
    expect(block).toBeGreaterThan(lines.indexOf('## Decision'));
    expect(block).toBeLessThan(lines.indexOf('## Later'));
    expect(r.text).toContain('- Objection 2: Only one team uses exports weekly.');
    expect(r.text).toContain("- Cheapest test: Open last week's export in the spreadsheet by hand.");
    // The section is still found and has the block in it.
    expect(G.sectionLines(r.text, '#decision').lines.join('\n')).toContain('Objection 3');
  });

  it('never completes a missing decision heading by itself', () => {
    const entry = { id: 'PL-X', size: 'XL', sources: [{ path: 'd.md', anchor: '#decision', role: 'decision' }] };
    const before = G.decisionState(entry, { readDoc: () => DOC });
    const after = G.decisionState(entry, { readDoc: () => DA.appendBlock(DOC, '#decision', answer).text });
    expect(after.missing).toEqual(before.missing);
    expect(before.missing).toContain('Cheapest test');
  });

  it('refuses an anchor with no section', () => {
    expect(DA.appendBlock(DOC, '#nowhere', answer).error).toMatch(/no heading/);
  });
});
