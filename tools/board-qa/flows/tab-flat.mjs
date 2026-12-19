// Flat (the columns In queue, In progress, Review, Built): the three most common uses. See flows/tabs.mjs for the shape.
import { cardButton } from './task.mjs';

export default [
  {
    name: 'flat-search-by-id',
    tab: 'flat',
    why: 'Finding one task by its id or title is the most frequent question to the board.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('type BILL in the search', () => q.page.locator('#search').fill('BILL'));
      await q.expectVisible('li[data-id="BILL-2"]', 'BILL-2 matches');
      await q.expectHidden('li[data-id="UI-2"]', 'UI-2 hidden by the search');
      await q.step('empty the search', () => q.page.locator('#search').fill(''));
      await q.expectVisible('li[data-id="UI-2"]', 'UI-2 back');
    },
  },
  {
    name: 'flat-read-built-result',
    tab: 'flat',
    why: 'Checking what got built and merged since last time is the daily review.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('open SYNC-3 in Built', () => cardButton(q.page, 'SYNC-3').click());
      await q.expectText('Client sync queue with retry', '#panel');
      await q.step('close with Esc', () => q.page.keyboard.press('Escape'));
      await q.expectHidden('#panel', 'the card panel closed');
    },
  },
  {
    name: 'flat-group-by-project',
    tab: 'flat',
    why: 'Grouping the columns by project is how a user scans one part of a busy queue.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      const options = await q.page.locator('#grouping option').allTextContents();
      q.check(options.length > 1, `the grouping menu has choices (${options.join(', ')})`);
      await q.step(`group by ${options[1]}`, () => q.page.locator('#grouping').selectOption({ index: 1 }));
      await q.expectText('Account › auth', '#board');
      await q.step('no grouping again', () => q.page.locator('#grouping').selectOption({ index: 0 }));
    },
  },
];
