// =============================================================
// queueBoardTitleOff.test.ts (BOARD-TITLE-OFF-1): the top bar shows no "Work queue" heading text, so it gains room;
// the h1 stays for screen readers (visually hidden, hidden-for-eye in board.css) and the browser tab keeps its title.
// Reads the page and runs the heading lines of plans.js on a stand-in element (no DOM needed).
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const BOARD = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const html = readFileSync(join(BOARD, 'index.html'), 'utf8');
const plans = readFileSync(join(BOARD, 'plans', 'plans.js'), 'utf8');
const css = readFileSync(join(BOARD, 'board.css'), 'utf8');

describe('the top bar heading', () => {
  it('the page keeps one h1 with the page name, hidden for the eye only', () => {
    const h1s = html.match(/<h1\b[^>]*>[^<]*<\/h1>/g) ?? [];
    expect(h1s).toEqual(['<h1 class="title hidden-for-eye">{{TITLE}}</h1>']);
    // Not hidden from assistive tech: no hidden attribute, no aria-hidden.
    expect(h1s[0]).not.toMatch(/\shidden[\s>=]|aria-hidden/);
    expect(html).toContain('<title>{{TITLE}}</title>');
    // The class clips the text to 1 px, it does not remove it.
    expect(css).toMatch(/\.hidden-for-eye \{[^}]*clip: rect\(0 0 0 0\)/);
  });

  it('switching to Plans and back names the page for screen readers, never as visible text', () => {
    const classes = new Set(['title', 'hidden-for-eye']);
    const h1 = { textContent: 'Work queue', classList: { add: (c: string) => classes.add(c) } };
    const document = { querySelector: (s: string) => (s === '.top .title' ? h1 : null) };
    // The lines of plans.js that set the heading, run on the stand-in.
    const body = /const h1 = document\.querySelector\('\.top \.title'\);[\s\S]*?\r?\n {4}}\r?\n/.exec(plans)?.[0];
    expect(body).toBeTruthy();
    // eslint-disable-next-line no-new-func
    const set = new Function('document', 'p', body!) as (d: unknown, p: boolean) => void;
    classes.delete('hidden-for-eye');
    set(document, true);
    expect(h1.textContent).toBe('Plans');
    expect(classes.has('hidden-for-eye')).toBe(true);
    set(document, false);
    expect(h1.textContent).toBe('Work queue');
    expect(classes.has('hidden-for-eye')).toBe(true);
    // document.title stays as it was.
    expect(plans).toContain("document.title = p ? 'Plans' : 'Work queue';");
  });
});
