// Cross-tab flows (layer 2 of qa.mjs): switch between every tab, resize to a narrow window, switch light and dark in
// the settings, and follow "Waiting on you" (the count on the Decisions tab and in the browser tab title).
// A flow: { name, tab, why, theme?, width?, height?, run(q) }; q.step(label, action) takes a picture per step and fails on
// a console or page error; q.expect* are the assertions (see qa.mjs flowApi).
/* global document, window, getComputedStyle */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SURFACES = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'surfaces.json'), 'utf8'));

/** Changes the state the page gets from the board (the server and the demo queue are untouched), then reloads. */
async function withState(q, change) {
  await q.page.route('**/api/state*', async (route) => {
    const response = await route.fetch();
    const body = await response.json().catch(() => null);
    const data = body?.data ?? body;
    if (!data?.columns) return route.fulfill({ response });
    change(data);
    return route.fulfill({ response, json: body });
  });
  await q.page.reload();
}

/** The contrast of each match's text against what is behind it, painted on a canvas so color-mix and alpha count. */
async function contrasts(q, selectors) {
  return q.page.evaluate((list) => {
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    const paint = (colors) => {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 1, 1);
      for (const c of colors) {
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return list.map((selector) => {
      const node = document.querySelector(selector);
      if (!node) return { selector, ratio: 0 };
      const behind = [];
      for (let n = node; n; n = n.parentElement) behind.unshift(getComputedStyle(n).backgroundColor);
      const [a, b] = [paint(behind), paint([...behind, getComputedStyle(node).color])].sort((x, y) => y - x);
      return { selector, ratio: Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100 };
    });
  }, selectors);
}

async function checkContrast(q, selectors) {
  for (const c of await contrasts(q, selectors)) q.check(c.ratio >= 4.5, `contrast of ${c.selector} is at least 4.5 (${c.ratio})`);
}

/** The wide board's parts (BOARD-UI-HARBOR-1), once per theme. */
const wideFlows = (theme) => [
  {
    name: `wide-overview-${theme}`,
    tab: 'flat',
    theme,
    why: 'The four numbers say at a glance what needs the owner, and each leads to what it counts.',
    async run(q) {
      await q.step('Flat with the numbers', () => q.openTab('flat'));
      q.check((await q.page.locator('.overview-tile').count()) === 4, 'four overview numbers');
      await checkContrast(q, ['.overview-name', '.overview-hint', '.overview-tile.attention .overview-number', '.age-over']);
      const n = Number(await q.page.locator('[data-overview="blocked"] .overview-number').textContent());
      await q.step('press Blocked with the keyboard', async () => {
        await q.page.locator('[data-overview="blocked"]').focus();
        await q.page.keyboard.press('Enter');
      });
      const cards = await q.page.locator('.summary[data-id]:not([hidden])').count();
      q.check(cards === n, `Blocked shows the ${n} cards it counts (${cards})`);
      await q.step('press Waiting on you', () => q.page.locator('[data-overview="waiting"]').click());
      await q.expectVisible('#show-decisions[aria-selected="true"]', 'Decisions opened');
    },
  },
  {
    name: `wide-decisions-list-${theme}`,
    tab: 'decisions',
    theme,
    why: 'The list shows everything that waits by day, and a row leads to its card.',
    async run(q) {
      await q.step('Decisions with the list', () => q.openTab('decisions'));
      const rows = q.page.locator('.decide-inbox-row');
      const all = await rows.count();
      const cards = await q.page.locator('.decide-card').count();
      q.check(all > 0 && all === cards, `one row per decision (${all} rows, ${cards} cards)`);
      await checkContrast(q, ['.decide-inbox-row[aria-current] .decide-inbox-rec', '.decide-inbox-row:not([aria-current]) .decide-inbox-rec', '.decide-inbox-day']);
      await q.step('only the questions', () => q.page.locator('[data-focus="inbox-tab:decide"]').click());
      const some = await rows.count();
      q.check(some > 0 && some < all, `the tab filters the list (${some} of ${all})`);
      const key = await rows.last().getAttribute('data-row');
      await q.step('open the last row with Enter', async () => {
        await rows.last().focus();
        await q.page.keyboard.press('Enter');
      });
      q.check((await q.page.evaluate(() => document.activeElement?.dataset.key)) === key, `focus is on the card ${key}`);
    },
  },
  {
    name: `wide-card-progress-${theme}`,
    tab: 'flat',
    theme,
    why: 'How far the reviews and the wiring are, and what is late, must show on the card.',
    async run(q) {
      await q.step('AUTH-5 with reviews and wiring, late', () =>
        withState(q, (data) => {
          const k = data.columns.review.find((x) => x.id === 'AUTH-5');
          Object.assign(k, { reviews: { done: 1, total: 3, missing: ['tests', 'docs'], high: [] }, wiring_open: ['w2'], wiring_total: 2, aging: { measure: 'cycle', limit: 60, age: 200 } });
        }),
      );
      await q.step('Flat', () => q.openTab('flat'));
      const card = '.summary[data-id="AUTH-5"]';
      q.check((await q.page.locator(`${card} progress`).count()) === 2, 'a bar for the reviews and one for the wiring');
      const said = (await q.page.locator(card).innerText()).split('1/3 reviews').length - 1;
      q.check(said === 1, `the card says 1/3 reviews once (${said})`);
      await q.expectText('1/2 wiring', card);
      await q.expectText('waited', card);
      await checkContrast(q, [`${card} .summary-meter span`, `${card} .age-over`]);
    },
  },
  {
    name: `wide-timeline-${theme}`,
    tab: 'timeline',
    theme,
    why: 'By status and over weeks or months the Timeline answers what is where, and Today leads back.',
    async run(q) {
      await q.step('Timeline', () => q.openTab('timeline'));
      const press = (name) => q.page.locator('#board').getByRole('button', { name, exact: true }).click();
      await q.step('rows by Status', () => press('Status'));
      const titles = await q.page.locator('.tl-title.status').allTextContents();
      q.check(titles.length > 1 && titles.every((x) => /\(\d+\)$/.test(x)), `each status row has its count (${titles.join(', ')})`);
      await q.step('Months', () => press('Months'));
      await q.expectText('31 days ahead', '#board');
      await q.step('Weeks', () => press('Weeks'));
      await q.expectText('14 days ahead', '#board');
      const left = () => q.page.locator('.tl-scroll').evaluate((n) => n.scrollLeft);
      await q.step('scroll to the end', () => q.page.locator('.tl-scroll').evaluate((n) => { n.scrollLeft = n.scrollWidth; }));
      const far = await left();
      await q.step('Today', () => press('Today'));
      q.check(far > 0 && (await left()) < far, `Today scrolls back (${far} to ${await left()})`);
      const seen = await q.page.evaluate(() => {
        const box = document.querySelector('.tl-scroll').getBoundingClientRect();
        const line = document.querySelector('.tl-now line').getBoundingClientRect();
        return line.left >= box.left && line.left <= box.right;
      });
      q.check(seen, 'the now line is in view');
    },
  },
];

export default [
  ...wideFlows('light'),
  ...wideFlows('dark'),
  {
    name: 'wide-decisions-held-enter',
    tab: 'decisions',
    why: 'Enter held a moment too long on a list row must open the card, never answer it.',
    async run(q) {
      await q.step('Decisions', () => q.openTab('decisions'));
      const cards = await q.page.locator('.decide-card').count();
      const row = q.page.locator('.decide-inbox-row').first();
      const key = await row.getAttribute('data-row');
      await q.step('hold Enter on the first row', async () => {
        await row.focus();
        // Down again without an up is the keyboard's auto-repeat (event.repeat is true).
        for (let i = 0; i < 4; i += 1) await q.page.keyboard.down('Enter');
        await q.page.keyboard.up('Enter');
      });
      const left = await q.page.locator('.decide-card').count();
      q.check(left === cards, `a held Enter answers nothing (${cards} cards before, ${left} after)`);
      q.check((await q.page.locator('#decide-text').count()) === 0, 'a held Enter opens no answer form');
      q.check((await q.page.evaluate(() => document.activeElement?.dataset.key)) === key, `focus is on the card ${key}`);
    },
  },
  {
    name: 'wide-decisions-list-number-keys',
    tab: 'decisions',
    why: 'Answers are given on the card: a number pressed in the list must not answer a card that may be out of view.',
    async run(q) {
      await q.step('Decisions', () => q.openTab('decisions'));
      const cards = await q.page.locator('.decide-card').count();
      for (const [where, selector] of [['a row', '.decide-inbox-row'], ['a filter tab', '[data-focus="inbox-tab:all"]']]) {
        await q.step(`press 1 to 4 on ${where}`, async () => {
          await q.page.locator(selector).first().focus();
          for (const n of ['1', '2', '3', '4']) await q.page.keyboard.press(n);
        });
        const left = await q.page.locator('.decide-card').count();
        q.check(left === cards, `the number keys answer nothing on ${where} (${cards} cards before, ${left} after)`);
        q.check((await q.page.locator('#decide-text').count()) === 0, `the number keys open no answer form on ${where}`);
      }
    },
  },
  {
    name: 'wide-decisions-held-number',
    tab: 'decisions',
    why: 'A number still held down when focus comes to a card must not answer it.',
    async run(q) {
      await q.step('Decisions', () => q.openTab('decisions'));
      const cards = await q.page.locator('.decide-card').count();
      await q.step('hold 1 from a row to a card', async () => {
        await q.page.locator('.decide-inbox-row').first().focus();
        // The first down is on the row, where it answers nothing; the next ones are repeats (event.repeat) on the card.
        await q.page.keyboard.down('1');
        await q.page.locator('.decide-card').first().focus();
        for (let i = 0; i < 3; i += 1) await q.page.keyboard.down('1');
        await q.page.keyboard.up('1');
      });
      const left = await q.page.locator('.decide-card').count();
      q.check(left === cards, `a held number answers nothing (${cards} cards before, ${left} after)`);
      q.check((await q.page.locator('#decide-text').count()) === 0, 'a held number opens no answer form');
    },
  },
  {
    name: 'wide-overview-no-data',
    tab: 'flat',
    why: 'A number the board has no data for must say so, never 0.',
    async run(q) {
      await q.step('a state with no done task and no inbox time', () =>
        withState(q, (data) => {
          data.columns.built = [];
          for (const s of data.inbox?.question ?? []) s.added_at = null;
        }),
      );
      await q.step('Flat', () => q.openTab('flat'));
      await q.expectText('not measured', '[data-overview="done7"]');
      await q.step('Decisions', () => q.openTab('decisions'));
      const older = await q.page.locator('[data-day="older"] .decide-inbox-row').filter({ hasText: 'no date' }).count();
      q.check(older > 0, `a decision without a time is under Older (${older})`);
    },
  },
  {
    name: 'wide-parts-hidden-narrow',
    tab: 'flat',
    why: 'The narrow layout stays as it was: none of the wide parts shows there.',
    width: 390,
    height: 844,
    async run(q) {
      const parts = '.overview, .decide-inbox, .wide-only';
      for (const id of ['flat', 'decisions', 'timeline']) {
        await q.step(`${id} at 390 px`, () => q.openTab(id));
        await q.expectHidden(parts, `the wide parts on ${id}`);
      }
    },
  },
  {
    name: 'tabs-switch-all',
    tab: 'all',
    why: 'Moving between the views is the first thing every user does.',
    async run(q) {
      for (const tab of SURFACES.tabs) {
        const last = tab.click.at(-1);
        if (tab.optional && !(await q.page.locator(last).isVisible())) {
          // An optional tab can still be hidden after the room tab is clicked; try once from the Queue room.
          await q.page.locator('#room-queue').click();
          if (!(await q.page.locator(last).isVisible())) continue;
        }
        await q.step(`open ${tab.title}`, () => q.openTab(tab.id));
        await q.expectVisible(`${last}[aria-selected="true"]`, `${tab.title} tab selected`);
      }
    },
  },
  {
    name: 'tabs-resize-narrow',
    tab: 'flat',
    why: 'The board is used in a side window next to the terminal, so it must work narrow.',
    async run(q) {
      await q.step('desktop width', () => q.openTab('flat'));
      await q.step('resize to 390 px', () => q.page.setViewportSize({ width: 390, height: 844 }));
      await q.expectVisible('#show-flat', 'Flat tab at 390 px');
      const overflow = await q.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      q.check(overflow <= 1, `no sideways scroll at 390 px (page is ${overflow} px wider)`);
      await q.step('open Decisions narrow', () => q.openTab('decisions'));
      await q.step('back to desktop width', () => q.page.setViewportSize({ width: 1440, height: 900 }));
    },
  },
  {
    name: 'tabs-checks-narrow',
    tab: 'checks',
    why: 'At 390 px the Checks page must keep its heading, its tabs and the action of every row (BOARD-QA-1912-1 H1).',
    async run(q) {
      await q.step('resize to 390 px', () => q.page.setViewportSize({ width: 390, height: 844 }));
      await q.step('open Checks narrow', () => q.openTab('checks'));
      // Where the page stands after the tab opened: the scroll of every scrolled box, and whether the head is rendered.
      const at = await q.page.evaluate(() => {
        const scrolled = [...document.querySelectorAll('*')].filter((n) => n.scrollTop > 0).map((n) => `${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''}.${String(n.className).split(' ')[0]}=${Math.round(n.scrollTop)}`);
        const head = document.querySelector('.checks-head h2');
        const shown = !!head && getComputedStyle(head).display !== 'none' && head.getClientRects().length > 0;
        return { scrolled, shown, window: Math.round(window.scrollY) };
      });
      q.check(at.shown, `the Checks heading is rendered at 390 px (scrolled after open: window ${at.window}, boxes ${at.scrolled.join(', ') || 'none'})`);
      await q.step('scroll to the top', () =>
        q.page.evaluate(() => {
          window.scrollTo(0, 0);
          for (const n of document.querySelectorAll('*')) if (n.scrollTop > 0) n.scrollTop = 0;
        }),
      );
      await q.expectVisible('.checks-head h2', 'Checks heading at 390 px');
      const box = await q.page.locator('.checks-head h2').boundingBox();
      q.check(box && box.y >= 0 && box.y < 844, `the Checks heading is in view at scroll 0 (top ${box ? Math.round(box.y) : 'none'} px)`);
      await q.expectVisible('.checks-head .room-help', 'the "?" with what Checks is at 390 px');
      await q.expectVisible('.checks-view [role="tab"]', 'Checks sub-tabs at 390 px');
      await q.expectVisible('.checks-actions .button', 'first row action at 390 px');
      await q.step('back to desktop width', () => q.page.setViewportSize({ width: 1440, height: 900 }));
    },
  },
  {
    name: 'tabs-theme-switch',
    tab: 'settings',
    why: 'Light and dark are chosen in the settings; the choice must apply at once and stick.',
    async run(q) {
      const html = q.page.locator('html');
      await q.step('open the settings', () => q.page.locator('#settings').click());
      await q.expectVisible('#panel', 'settings panel');
      // UXD-5: the theme radios live in the "Board & Interface" settings tab; the panel opens on "Run & Cost".
      await q.step('open Board & Interface', () => q.page.locator('#settings-tab-board').click());
      await q.expectVisible('#settings-tab-board[aria-selected="true"]', 'Board & Interface tab selected');
      const before = await html.getAttribute('data-theme');
      await q.step('choose Dark', () => q.page.locator('input[name="theme-option"][value="dark"]').check());
      q.check(before !== 'dark', `the theme was not dark before (was ${before})`);
      q.check((await html.getAttribute('data-theme')) === 'dark', 'html data-theme is dark');
      await q.step('close the settings', () => q.page.keyboard.press('Escape'));
      await q.expectHidden('#panel', 'settings panel closed');
      await q.step('reload keeps dark', () => q.page.reload());
      q.check((await html.getAttribute('data-theme')) === 'dark', 'dark after a reload');
      await q.step('back to Light', async () => {
        await q.page.locator('#settings').click();
        await q.page.locator('#settings-tab-board').click();
        await q.page.locator('input[name="theme-option"][value="light"]').check();
        await q.page.keyboard.press('Escape');
      });
      q.check((await html.getAttribute('data-theme')) === 'light', 'html data-theme is light');
    },
  },
  {
    name: 'tabs-waiting-on-you',
    tab: 'decisions',
    why: 'What waits on the owner is the reason to open the board; the count must lead to the list.',
    async run(q) {
      await q.step('board with the count', () => q.openTab('flat'));
      const title = await q.page.title();
      const m = /^\((\d+)\)/.exec(title);
      q.check(m, `the browser tab title starts with the count (title "${title}")`);
      // The Decisions tab marker carries the same count (data-count, and "Decisions, N waiting" as its name).
      const badge = await q.page.locator('#show-decisions').getAttribute('data-count');
      q.check(badge === m[1], `the Decisions marker (${badge}) matches the title count ${m[1]}`);
      await q.step('open Decisions', () => q.openTab('decisions'));
      await q.expectText('Decide', '#board');
    },
  },
];
