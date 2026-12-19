// Project lanes (one row per project): the three most common uses. See flows/tabs.mjs for the shape.
import { cardButton } from './task.mjs';

export default [
  {
    name: 'lanes-read-projects',
    tab: 'lanes',
    why: 'Seeing how far each project has come is what the lanes are for.',
    async run(q) {
      await q.step('Project lanes', () => q.openTab('lanes'));
      for (const title of ['Sign-in and accounts', 'Cloud sync', 'Subscriptions']) await q.expectText(title, '#board');
      await q.step('scroll to the last lane', () => q.page.mouse.wheel(0, 2500));
      await q.expectText('Habit screens', '#board');
    },
  },
  {
    name: 'lanes-open-blocked-card',
    tab: 'lanes',
    why: 'A blocked card in a lane is opened to see what it waits on.',
    async run(q) {
      await q.step('Project lanes', () => q.openTab('lanes'));
      await q.step('open AUTH-4 (blocked)', () => cardButton(q.page, 'AUTH-4').click());
      await q.expectText('Q-SSO', '#panel');
      await q.step('close with Esc', () => q.page.keyboard.press('Escape'));
      await q.expectHidden('#panel', 'the card panel closed');
    },
  },
  {
    name: 'lanes-search-one-project',
    tab: 'lanes',
    why: 'Narrowing the lanes to one project with the search keeps a long board readable.',
    async run(q) {
      await q.step('Project lanes', () => q.openTab('lanes'));
      await q.step('search project:sync', () => q.page.locator('#search').fill('project:sync'));
      await q.expectVisible('li[data-id="SYNC-4"]', 'SYNC-4 in the sync lane');
      await q.expectHidden('li[data-id="AUTH-4"]', 'AUTH-4 hidden');
      await q.step('empty the search', () => q.page.locator('#search').fill(''));
    },
  },
];
