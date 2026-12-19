// Cross-tab flows (layer 2 of qa.mjs): switch between every tab, resize to a narrow window, switch light and dark in
// the settings, and follow "Waiting on you" (the count on the Decisions tab and in the browser tab title).
// A flow: { name, tab, why, theme?, width?, height?, run(q) }; q.step(label, action) takes a picture per step and fails on
// a console or page error; q.expect* are the assertions (see qa.mjs flowApi).
/* global document, window, getComputedStyle */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SURFACES = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'surfaces.json'), 'utf8'));

export default [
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
      await q.expectVisible('.checks-intro', 'Checks intro at 390 px');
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
