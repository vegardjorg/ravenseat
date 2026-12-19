/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardTitleOff.test.ts (BOARD-TITLE-OFF-1): the top bar shows no "Work queue" heading text, so it gains room;
// the h1 stays for screen readers (visually hidden, hidden-for-eye in board.css) and the browser tab keeps its title.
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
    const doc = new DOMParser().parseFromString(html.replaceAll('{{TITLE}}', 'Work queue'), 'text/html');
    const h1s = doc.querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    const h1 = h1s[0] as HTMLElement;
    expect(h1.textContent).toBe('Work queue');
    expect(h1.classList.contains('hidden-for-eye')).toBe(true);
    // Not hidden from assistive tech: no hidden attribute, no aria-hidden, no display none.
    expect(h1.hasAttribute('hidden')).toBe(false);
    expect(h1.getAttribute('aria-hidden')).toBeNull();
    expect(doc.title).toBe('Work queue');
    // The class clips the text to 1 px, it does not remove it.
    expect(css).toMatch(/\.hidden-for-eye \{[^}]*clip: rect\(0 0 0 0\)/);
  });

  it('switching to Plans and back names the page for screen readers, never as visible text', () => {
    const h1 = document.createElement('h1');
    h1.className = 'title hidden-for-eye';
    const top = document.createElement('div');
    top.className = 'top';
    top.append(h1);
    document.body.append(top);
    // The lines of plans.js that set the heading, run on the element.
    const body = /const h1 = document\.querySelector\('\.top \.title'\);[\s\S]*?\r?\n {4}}\r?\n/.exec(plans)?.[0];
    expect(body).toBeTruthy();
    // eslint-disable-next-line no-new-func
    const set = new Function('p', `${body}`) as (p: boolean) => void;
    set(true);
    expect(h1.textContent).toBe('Plans');
    expect(h1.classList.contains('hidden-for-eye')).toBe(true);
    set(false);
    expect(h1.textContent).toBe('Work queue');
    expect(h1.classList.contains('hidden-for-eye')).toBe(true);
    // document.title stays as it was.
    expect(plans).toContain("document.title = p ? 'Plans' : 'Work queue';");
  });
});
