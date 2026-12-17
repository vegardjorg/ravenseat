// =============================================================
// queueBoardPlainWords.test.ts (UX-3): the board says things in plain words, not in internal shorthand.
//   - no board text says (J7), T1 / T${n} for a focus step, Rests or dragged along (comments are not board text),
//   - the Dependencies view's batch badge says B with the title Batch, not S,
//   - the Edit class picker reads K Ordinary code, D Database change, D+ High-risk or security, U Research or plan,
//     and still stores the letter,
//   - the Timeline says typical finish and safe estimate (85 %), not P50 and P85.
// Text checks on the client scripts plus one small eval of edit.js's picker; no process, no server.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT, boardScripts } from './boardClient';

const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8');

/** The code lines of a script without its comments (whole-line //, /* and * lines, and a trailing // comment). */
function codeLines(src: string): { n: number; line: string }[] {
  return src
    .split(/\r?\n/)
    .map((line, i) => ({ n: i + 1, line: line.replace(/\s\/\/\s.*$/, '') }))
    .filter(({ line }) => !/^\s*(\/\/|\/\*|\*)/.test(line));
}

const FILES = [...boardScripts(), 'graph.js', 'plan.js', 'plans/plans.js'];
const SHORTHAND: [name: string, re: RegExp][] = [
  ['(J7)', /\(J7\)/],
  ['T1', /\bT1\b/],
  ['T${n}', /\bT\$\{/],
  ['Rests', /\bRests\b/],
  ['dragged along', /dragged along/i],
];

// Lines in files this task could not change (board/views.js is UX-1's area, board/menus.js is wired by the
// orchestrator): each has a WIRE line in track-result.md. When a line is wired it drops out of the hits by itself; a NEW
// hit anywhere still fails.
const PENDING_WIRE = new Set([
  'board/views.js: title: `Takes step T${c.index + 1} (this task) out of the focus. You see what changes before it is saved.`,',
  'board/views.js: text: `In focus through step T${c.index + 1}: ${c.title}. Change that step on the Focus tab.`,',
  'board/views.js: text: `In focus because ${c.by} in step T${c.index + 1} waits on it.`,',
  'board/views.js: text: `${f.dragged_with} dragged along`,',
  "board/views.js: title: `T${pl.step + 1} ${f.stage?.[pl.step]?.title ?? ''}`,",
  "board/views.js: title: 'Ready tasks in the focus steps, including those dragged along.',",
  "board/menus.js: 'on are dragged along. The focus applies until you change it, or until the end date. The focus line at the top ' +",
]);

describe('UX-3: no internal shorthand in board text', () => {
  it('the board scripts were found', () => {
    expect(FILES.length).toBeGreaterThan(10);
    expect(FILES).toContain('board/edit.js');
  });

  it.each(SHORTHAND)('no board text says %s', (_name, re) => {
    const hits: string[] = [];
    for (const f of FILES)
      for (const { line } of codeLines(read(f))) if (re.test(line)) hits.push(`${f}: ${line.trim()}`);
    expect(hits.filter((h) => !PENDING_WIRE.has(h))).toEqual([]);
  });

  it('the keyboard list says what Ctrl K does, without the roadmap id', () => {
    expect(read('board/keys.js')).toContain("['Ctrl K', 'Command palette: go to a view, a card or a setting'],");
  });

  it('the batch badge in Dependencies says B, titled Batch, not S', () => {
    const graph = read('graph.js');
    const badge = /class: 'batch-badge'[\s\S]*?\)\s*:\s*null/.exec(graph)?.[0] ?? '';
    expect(badge).toContain("s('title', { text: 'Batch' })");
    expect(badge).toContain("s('text', { y: 3.5, text: 'B' })");
    expect(badge).not.toMatch(/text: 'S'/);
  });

  it('the Timeline says typical finish and safe estimate (85 %), not P50 or P85', () => {
    const text = codeLines(read('board/timeline.js'))
      .map((x) => x.line)
      .join('\n');
    expect(text).not.toMatch(/\bP50\b|\bP85\b/);
    expect(text).toContain('typical finish');
    expect(text).toContain('safe estimate (85 %)');
  });

  it('a checkpoint badge points to Decisions, not the removed Waiting on you button', () => {
    const cards = codeLines(read('board/cards.js'))
      .map((x) => x.line)
      .join('\n');
    expect(cards).not.toContain('Waiting on you');
    expect(cards).toContain('answer it in Decisions');
  });
});

describe('UX-3: the Edit class picker in plain words', () => {
  it('reads K Ordinary code, D Database change, D+ High-risk or security, U Research or plan; the value stays the letter', () => {
    const src = read('board/edit.js');
    const names = /const TASK_CLASSES = [^\n]*\n[\s\S]*?const TASK_CLASS_NAMES = Object\.freeze\(\{[\s\S]*?\}\);/.exec(src)?.[0];
    expect(names).toBeTruthy();
    // A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
    const P = (0, eval)(`${names}\n;({ TASK_CLASSES, TASK_CLASS_NAMES })`) as {
      TASK_CLASSES: string[];
      TASK_CLASS_NAMES: Record<string, string>;
    };
    expect(P.TASK_CLASSES).toEqual(['K', 'D', 'D+', 'U']);
    expect(P.TASK_CLASSES.map((c) => `${c} ${P.TASK_CLASS_NAMES[c]}`)).toEqual([
      'K Ordinary code',
      'D Database change',
      'D+ High-risk or security',
      'U Research or plan',
    ]);
    expect(src).toContain("el('option', { value: c, text: `${c} ${TASK_CLASS_NAMES[c]}` })");
  });
});
