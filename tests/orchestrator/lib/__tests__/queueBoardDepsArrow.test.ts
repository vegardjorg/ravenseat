// =============================================================
// queueBoardDepsArrow.test.ts (BOARD-DEPS-ARROW-1): in the Dependencies graph every arrowhead stops just before the
// next node's ring instead of under it (queue-board/graph.js filePath, ringEdge and the graph-arrow marker).
//
// Why: the marker was anchored at its base (refX 1) and sized by the stroke, so its tip reached about 9 x the stroke
// into the successor and the circle hid it. The functions run alone here (read out of the client script).
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const source = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'graph.js'), 'utf8');
const constOf = (name: string) => new RegExp(`\\n  const ${name} = [^\\n]*\\n`).exec(source)?.[0];
const filePathSrc = /\r?\n {2}function filePath\([\s\S]*?\r?\n {2}}\r?\n/.exec(source)?.[0];

const parts = [constOf('RING_GAP'), constOf('RING_STROKE_MAX'), constOf('ringEdge'), constOf('ARROW_GAP'), constOf('ARROW_SIZE'), filePathSrc];
// eslint-disable-next-line no-new-func
const lib = new Function(`${parts.join('\n')}\nreturn { filePath, ringEdge, ARROW_GAP, ARROW_SIZE, RING_STROKE_MAX, RING_GAP };`)() as {
  filePath: (a: object, b: object) => string;
  ringEdge: (r: number) => number;
  ARROW_GAP: number;
  ARROW_SIZE: number;
  RING_STROKE_MAX: number;
  RING_GAP: number;
};

/** The path's numbers: M x1 y1 C c1x c1y c2x c2y x2 y2. */
const numbers = (d: string) => d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
const end = (d: string) => numbers(d).slice(-2);

describe('Dependencies: the arrowhead stops before the ring', () => {
  it('the parts are found in the client script', () => {
    for (const p of parts) expect(p).toBeTruthy();
  });

  it('the marker is anchored at its tip, in px, so the path end is where the tip is', () => {
    const marker = /id: 'graph-arrow',[\s\S]*?orient:/.exec(source)![0];
    expect(marker).toContain('refX: 10,');
    expect(marker).toContain("markerUnits: 'userSpaceOnUse'");
    expect(marker).toContain('markerWidth: ARROW_SIZE');
    expect(source).toContain("s('path', { class: 'arrow', d: 'M0 0L10 5L0 10z' })");
  });

  it('task to task: the tip ends ARROW_GAP before the ring at its thickest stroke (selected or focused)', () => {
    const a = { x: 100, y: 50, r: 12 };
    const b = { x: 300, y: 80, r: 12 };
    const [x2, y2] = end(lib.filePath(a, b));
    const outer = b.x - (b.r + lib.RING_GAP + lib.RING_STROKE_MAX / 2);
    expect(x2).toBe(outer - lib.ARROW_GAP);
    expect(x2).toBeLessThan(b.x - b.r);
    expect(y2).toBe(b.y);
  });

  it('a gray neighbor with a smaller r gets the same gap from its edge', () => {
    const a = { x: 0, y: 0, r: 12 };
    const big = end(lib.filePath(a, { x: 200, y: 0, r: 12 }))[0];
    const small = end(lib.filePath(a, { x: 200, y: 0, r: 6 }))[0];
    expect((200 - 12) - big).toBe((200 - 6) - small);
  });

  it('a very short edge (nodes close): the end is still in front of the node and the head fits', () => {
    const a = { x: 100, y: 0, r: 8 };
    const b = { x: 140, y: 30, r: 8 };
    const d = lib.filePath(a, b);
    const n = numbers(d);
    const [x2] = end(d);
    expect(x2).toBeLessThan(b.x - b.r);
    // The back curve: the last control point lies before the end, so the head points into the node, never away.
    expect(n[4]).toBeLessThan(x2);
    expect(lib.ARROW_SIZE).toBeGreaterThanOrEqual(9);
  });
});
