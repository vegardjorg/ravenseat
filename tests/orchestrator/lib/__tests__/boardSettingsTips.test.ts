/* e2e-ok: board DOM test under jsdom (settings.js and checks.js pieces need a real document) */
// BOARD-SETTINGS-TIPS-1 (owner 19.12): the board pieces that show the setting tooltips and the Settings and Checks
// polish: choice lists as wide as their row, switches that keep their pill shape, the weakened banner that folds to one
// line, and in Checks the tab lines, the level pills, the category colours and the badges that never break inside a
// word. The board functions are cut out of their classic scripts and run against a jsdom document (no server, no
// process). The tips themselves (TIPS in lib/settingsRegistry.js) are checked in settingsRegistry.test.ts.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
const QB = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
const SR = require('../../../../plugin/scripts/orchestrator/lib/secretReads.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const BOARD = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
// A checkout with CRLF line ends reads the same.
const source = (f: string): string => fs.readFileSync(path.join(BOARD, f), 'utf8').replace(/\r\n/g, '\n');

/** One top-level declaration of a classic script: a function to its closing brace, a const to its first `;`. */
function decl(src: string, name: string): string {
  const m = new RegExp(`^(?:async )?function ${name}\\(|^const ${name} =`, 'm').exec(src);
  if (!m) throw new Error(`not found: ${name}`);
  const stop = m[0].startsWith('const') ? src.indexOf(';\n', m.index) : src.indexOf('\n}\n', m.index);
  if (stop < 0) throw new Error(`no end: ${name}`);
  return src.slice(m.index, stop + (m[0].startsWith('const') ? 1 : 2));
}

type Store = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; reads: number; data: Map<string, string> };
function makeStore(): Store {
  const data = new Map<string, string>();
  const s: Store = {
    data,
    reads: 0,
    getItem: (k) => {
      s.reads++;
      return data.has(k) ? data.get(k)! : null;
    },
    setItem: (k, v) => void data.set(k, v),
  };
  return s;
}

/** The named declarations of settings.js (and el from core.js) against a fresh jsdom document. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function settingsPieces(store: Store): any {
  const dom = new JSDOM('<!doctype html><body></body>');
  const src = source('settings.js');
  const names = [
    'SETTING_TIP_MAX', 'tipOn', 'selectTipText', 'wideSelect', 'pillSwitch', 'mascotShape', 'settingsShape', 'registryControl',
    'WEAKENED_FOLD_KEY', 'weakenedSignature', 'weakenedFolded', 'rememberWeakenedFold', 'weakenedBanner',
  ];
  const code = [decl(source('core.js'), 'el'), ...names.map((n) => decl(src, n))].join('\n');
  const factory = new Function(
    'document', 'store', '$', 'icon', 'ownTarget', 'settingLink',
    `'use strict';\n${code}\n;return { ${names.join(', ')} };`,
  );
  const doc = dom.window.document;
  const api = factory(
    doc,
    store,
    (id: string) => doc.getElementById(id),
    () => doc.createElement('span'),
    () => null,
    (key: string, text: string) => {
      const a = doc.createElement('a');
      a.textContent = text;
      a.dataset.key = key;
      return a;
    },
  );
  return { ...api, doc };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function checksPieces(): any {
  const dom = new JSDOM('<!doctype html><body></body>');
  const src = source('checks.js');
  const names = [
    'CHECKS_LEVELS', 'CHECKS_PRIORITY', 'CHECKS_SUBS', 'CHECKS_BADGES', 'checksNoWrap', 'checksBadge', 'checksLevelPill',
    'CHECKS_CATEGORY_COLOR', 'checksCategoryName', 'checksTabAbout',
  ];
  const code = [decl(source('core.js'), 'el'), ...names.map((n) => decl(src, n))].join('\n');
  const factory = new Function('document', `'use strict';\n${code}\n;return { ${names.join(', ')} };`);
  return factory(dom.window.document);
}

describe('Settings: choice lists, switches and their tips (board/settings.js)', () => {
  it('a choice list takes the full width, and a long option text is whole in its tip', () => {
    const S = settingsPieces(makeStore());
    const long = 'Automatically when a batch is ready, after every gate, check and review has passed on the tip';
    const r = { key: 'push.mode', type: 'choice', title: 'Who pushes', options: ['owner', 'threshold'], optionLabels: ['Only when I say push', long], valueText: 'threshold', tip: R.TIPS['push.mode'] };
    const control = S.registryControl(r, 'reg-push-mode', () => {});
    const select = control.querySelector('select');
    expect(select.style.width).toBe('100%');
    expect(['0', '0px']).toContain(select.style.minWidth);
    const tip = select.getAttribute('data-tip');
    expect(tip).toContain(long);
    expect(tip.length).toBeLessThanOrEqual(200);
    // A change shows the new words.
    select.value = 'owner';
    select.dispatchEvent(new S.doc.defaultView.Event('change'));
    expect(select.getAttribute('data-tip')).toContain('Only when I say push');
  });

  it('an option text over the tip limit is still whole (the row tip gives way)', () => {
    const S = settingsPieces(makeStore());
    const select = S.doc.createElement('select');
    const o = S.doc.createElement('option');
    o.textContent = 'x'.repeat(190);
    select.append(o);
    S.wideSelect(select, 'A row tip of some length that does not fit with it.');
    expect(select.getAttribute('data-tip')).toBe(`Now: ${'x'.repeat(190)}.`);
  });

  it('a switch, a text field and a choice list of a row carry its tip; no tip, no attribute', () => {
    const S = settingsPieces(makeStore());
    const box = S.registryControl({ key: 'gates.failFast', type: 'onoff', title: 'Fail fast', value: false, tip: 'T1' }, 'a', () => {});
    expect(box.getAttribute('data-tip')).toBe('T1');
    const text = S.registryControl({ key: 'remote', type: 'text', title: 'Remote', value: 'origin', tip: 'T2' }, 'b', () => {});
    expect(text.querySelector('input').getAttribute('data-tip')).toBe('T2');
    const none = S.registryControl({ key: 'x', type: 'onoff', title: 'X', value: true }, 'c', () => {});
    expect(none.hasAttribute('data-tip')).toBe(false);
  });

  it('a switch keeps its pill shape inside a control row (it was a circle in Logo and mascot)', () => {
    const S = settingsPieces(makeStore());
    // The Logo and mascot row as mascotRow draws it: the switch in its label, then the speech choice.
    const section = S.doc.createElement('section');
    section.id = 'setting-mascot';
    const row = S.doc.createElement('div');
    row.className = 'setting-control';
    const label = S.doc.createElement('label');
    const input = S.doc.createElement('input');
    input.type = 'checkbox';
    input.className = 'switch';
    label.append(input);
    const select = S.doc.createElement('select');
    select.id = 'mascot-speech';
    const opt = S.doc.createElement('option');
    opt.textContent = 'Sometimes';
    select.append(opt);
    row.append(label, select);
    section.append(row);
    const other = S.doc.createElement('input');
    other.type = 'checkbox';
    other.className = 'switch';
    S.doc.body.append(section, other);
    S.settingsShape(S.doc.body);
    for (const sw of [input, other])
      expect([sw.style.width, sw.style.height, sw.style.minHeight, sw.style.alignSelf]).toEqual(['44px', '24px', '24px', 'center']);
    expect(select.style.width).toBe('100%');
    expect(select.style.flex).toMatch(/^1 1 100%/);
    expect(row.style.flexWrap).toBe('wrap');
    expect(select.getAttribute('data-tip')).toContain('Now: Sometimes.');
  });
});

describe('Settings: a base limit without badges keeps its "?" help (board/settings.js settingField)', () => {
  // Audit 19.12: the field builder put the "?" only in the badges branch, so the four base limits on Run & Cost
  // (maxConcurrent, dailyBudget, nightRun, nightWindow) drew no toggle and their help and meta line never opened.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function fieldPieces(): any {
    const dom = new JSDOM('<!doctype html><body></body>');
    const src = source('settings.js');
    const names = ['SETTING_TIP_MAX', 'tipOn', 'selectTipText', 'wideSelect', 'HELP_NOTE', 'HELP_OFF', 'splitHelp', 'helpToggle', 'limitHead', 'settingField'];
    const code = [decl(source('core.js'), 'el'), ...names.map((n) => decl(src, n))].join('\n');
    const factory = new Function(
      'document', 'helpOpen', 'saveLimit', 'changedLine', 'usageTodayText', 'SHORT_MAX',
      `'use strict';\n${code}\n;return { ${names.join(', ')} };`,
    );
    return factory(dom.window.document, new Set(), () => {}, () => null, () => 'used today: 1', 160);
  }
  const tip = 'Local time, start-end in whole hours.';
  const nightWindow = { name: 'nightWindow', title: 'Night window', type: 'text', val: '23-06', standard: '23-06', explanation: 'When night is. More text here.' };

  it('a row with o.row and no badges has the toggle, its help region and the row tip', () => {
    const F = fieldPieces();
    const field = F.settingField(nightWindow, {}, { row: { key: 'limits.nightWindow', changed: false, tip }, rowId: 'reg-limits-nightWindow' });
    const button = field.querySelector('.registry-help-toggle');
    expect(button, 'a base limit without badges lost its "?"').not.toBeNull();
    expect(button.getAttribute('aria-controls')).toBe('g-nightWindow-more');
    expect(field.querySelector('#g-nightWindow-more .setting-meta')?.textContent).toContain('default: 23-06');
    expect(button.getAttribute('data-tip')).toBe(tip);
    expect(field.querySelector('label').getAttribute('data-tip')).toBe(tip);
    button.click();
    expect(field.querySelector('#g-nightWindow-more').hidden).toBe(false);
  });

  it('with badges it is the same head; an older server field (no o.row) keeps the plain label and its meta line', () => {
    const F = fieldPieces();
    const badges = F.settingField(nightWindow, {}, { row: { key: 'limits.nightWindow', tip }, badges: F.limitHead('x', 'X', null, null, null) });
    expect(badges.querySelector('.registry-head .registry-help-toggle')).not.toBeNull();
    const plain = F.settingField(nightWindow, {}, {});
    expect(plain.querySelector('.registry-help-toggle')).toBeNull();
    expect(plain.firstElementChild.tagName).toBe('LABEL');
    expect(plain.querySelector('.setting-meta')?.textContent).toContain('now: 23-06');
  });
});

describe('Settings: the weakened banner folds to one line (board/settings.js)', () => {
  const one = [{ key: 'baseGate.enabled', title: 'Base gate after merge', valueText: 'false' }];
  const two = [...one, { key: 'secretScan.enabled', title: 'Secret scan before push', valueText: 'off' }];

  it('open by default: the heading, the list and an x named Collapse in the head row', () => {
    const S = settingsPieces(makeStore());
    const b = S.weakenedBanner(one);
    expect(b.querySelector('#settings-weakened-title').textContent).toBe('One guard is weaker than the default');
    expect(b.querySelector('ul').hidden).toBe(false);
    const x = b.querySelector('.settings-weakened-close');
    expect(x.getAttribute('aria-label')).toBe('Collapse');
    expect(x.tagName).toBe('BUTTON');
    expect(x.parentElement.className).toBe('settings-weakened-head');
  });

  it('the x folds it to the heading line, remembered; the heading opens it again', () => {
    const store = makeStore();
    const S = settingsPieces(store);
    S.doc.body.append(S.weakenedBanner(one));
    S.doc.querySelector('.settings-weakened-close').click();
    const folded = S.doc.getElementById('settings-weakened');
    expect(folded.querySelector('ul').hidden).toBe(true);
    expect(folded.className).toBe('settings-weakened'); // the red tone stays
    const open = folded.querySelector('.settings-weakened-open');
    expect(open.textContent).toBe('One guard is weaker than the default');
    expect(open.getAttribute('aria-expanded')).toBe('false');
    expect(S.doc.activeElement).toBe(open);
    expect(S.weakenedBanner(one).querySelector('ul').hidden).toBe(true); // a redraw keeps it folded
    open.click();
    expect(S.doc.getElementById('settings-weakened').querySelector('ul').hidden).toBe(false);
    expect(S.weakenedFolded(one)).toBe(false);
  });

  it('content that changes while folded opens it again (a new weakened guard, or another value)', () => {
    const store = makeStore();
    const S = settingsPieces(store);
    S.rememberWeakenedFold(one, true);
    expect(S.weakenedFolded(one)).toBe(true);
    expect(S.weakenedFolded(two)).toBe(false);
    expect(S.weakenedBanner(two).querySelector('ul').hidden).toBe(false);
    expect(S.weakenedFolded([{ ...one[0], valueText: 'auto' }])).toBe(false);
  });

  it('no banner: the stored state is not read', () => {
    const store = makeStore();
    const S = settingsPieces(store);
    store.data.set(S.WEAKENED_FOLD_KEY, '');
    expect(S.weakenedFolded([])).toBe(false);
    expect(S.weakenedFolded(undefined)).toBe(false);
    expect(store.reads).toBe(0);
  });
});

describe('Checks: tab lines, level pills, category colours, badges on one line (board/checks.js)', () => {
  const C = checksPieces();

  it('every tab has a plain line of at most 200 characters, shown in its panel and as its tooltip', () => {
    expect(source('checks.js')).toMatch(/'data-tip': x\.about/);
    const missing = C.CHECKS_SUBS.filter((x: { about?: string }) => !x.about?.trim()).map((x: { key: string }) => x.key);
    expect(missing, 'a Checks tab without its explanation').toEqual([]);
    for (const x of C.CHECKS_SUBS) {
      expect(x.about.length, x.key).toBeLessThanOrEqual(200);
      expect(C.checksTabAbout(x).textContent).toBe(x.about);
    }
  });

  it('a tab without its explanation is listed (the check is not empty)', () => {
    const subs = [...C.CHECKS_SUBS, { key: 'new-tab', label: 'New' }];
    expect(subs.filter((x: { about?: string }) => !x.about?.trim()).map((x: { key: string }) => x.key)).toEqual(['new-tab']);
  });

  it('Secret reads says what it counts, the 7 days and the default the code has (log)', () => {
    const about = C.CHECKS_SUBS.find((x: { key: string }) => x.key === 'secrets').about;
    expect(about).toMatch(/\.env/);
    expect(about).toMatch(/environment variables/);
    expect(about).toMatch(/last 7 days/);
    expect(SR.modeOf({})).toBe('log');
    expect(about).toMatch(/Logged by default/);
    expect(about).toMatch(/guards\.secretReads/);
  });

  it('the level is a pill in its tone with its word; an unknown or missing level is neutral, no crash', () => {
    for (const [level, word] of [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]) {
      const p = C.checksLevelPill(level);
      expect(p.className, level).toBe(`checks-pill checks-pill-${level} checks-priority`);
      expect(p.textContent).toBe(word);
      expect(p.style.whiteSpace).toBe('nowrap');
    }
    expect(C.checksLevelPill('urgent').className).toBe('checks-pill checks-pill-off checks-priority');
    expect(C.checksLevelPill('urgent').textContent).toBe('urgent');
    expect(C.checksLevelPill('toString').textContent).toBe('toString');
    expect(C.checksLevelPill(undefined).textContent).toBe('-');
  });

  it('the level tones are the board pills (board.css .checks-pill-high/medium/low: danger, caution, warn)', () => {
    const css = fs.readFileSync(path.join(BOARD, '..', 'board.css'), 'utf8');
    expect(css).toMatch(/\.checks-pill-high \{\s*background: var\(--color-tone-danger\);/);
    expect(css).toMatch(/\.checks-pill-medium \{\s*background: var\(--color-tone-caution\);/);
    expect(css).toMatch(/\.checks-pill-low \{\s*background: var\(--color-tone-warn\);/);
  });

  /** WCAG contrast of two #rrggbb colours. */
  function contrast(a: string, b: string): number {
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  }

  it('each category name has its own colour token, bold, readable at 4.5:1 on the card in both modes', () => {
    const tokens = Object.values(C.CHECKS_CATEGORY_COLOR) as string[];
    expect(new Set(tokens).size).toBe(tokens.length);
    const cats = JSON.parse(fs.readFileSync(path.join(BOARD, '..', '..', 'checks-catalog', 'categories.json'), 'utf8')).map((c: { key: string }) => c.key);
    expect(cats.filter((k: string) => !(k in C.CHECKS_CATEGORY_COLOR)), 'a built-in category without its colour').toEqual([]);
    for (const mode of ['light', 'dark']) {
      const P = QB.PALETTE[mode];
      for (const t of tokens) {
        const fg = P[`category-${t}`];
        expect(fg, `${mode} category-${t}`).toMatch(/^#[0-9a-f]{6}$/i);
        for (const bg of ['surface-container-lowest', 'surface']) expect(contrast(fg, P[bg]), `${mode} ${t} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    const n = C.checksCategoryName('security', 'Security');
    expect(n.style.color).toBe('var(--color-category-plum)');
    expect(n.style.fontWeight).toBe('600');
    expect(n.textContent).toBe('Security');
  });

  it('an unknown category keeps the default text colour, still bold, no crash', () => {
    const n = C.checksCategoryName('made-up', 'Made up');
    expect(n.style.color).toBe('');
    expect(n.style.fontWeight).toBe('600');
    expect(C.checksCategoryName('constructor', undefined).style.color).toBe('');
    expect(C.checksCategoryName(undefined, undefined).textContent).toBe('-');
  });

  it('every badge word, the longest included, stays on one line (Active broke before its "e")', () => {
    const words = Object.keys(C.CHECKS_BADGES).map((k) => C.checksBadge(k));
    const longest = words.reduce((a: HTMLElement, b: HTMLElement) => (b.textContent!.length > a.textContent!.length ? b : a));
    expect(longest.textContent).toBe('Needs attention');
    for (const w of words) {
      expect(w.style.whiteSpace, w.textContent).toBe('nowrap');
      expect(w.style.overflowWrap, w.textContent).toBe('normal');
    }
  });
});
