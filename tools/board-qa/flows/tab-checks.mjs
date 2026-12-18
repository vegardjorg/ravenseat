// Checks (the project's own checks and suggestions): the three most common uses, without adding anything to the
// queue. See flows/tabs.mjs for the shape.

export default [
  {
    name: 'checks-read-suggestions',
    tab: 'checks',
    why: 'The suggestion list, highest first, is what a user reads when the tab shows a count.',
    async run(q) {
      await q.step('Checks', () => q.openTab('checks'));
      await q.expectText('Use the checks your project already has as gates', '#board');
      await q.step('open its Details', () => q.page.locator('#board').getByRole('button', { name: 'Details' }).first().click());
      await q.expectVisible(q.page.locator('#board').getByRole('button', { name: 'Details', expanded: true }), 'Details expanded');
    },
  },
  {
    name: 'checks-in-place',
    tab: 'checks',
    why: '"In place" answers "what does my project already check".',
    async run(q) {
      await q.step('Checks', () => q.openTab('checks'));
      await q.step('In place', () => q.page.locator('#board').getByRole('tab', { name: /^In place/ }).click());
      await q.expectVisible(q.page.locator('#board').getByRole('tab', { name: /^In place/, selected: true }), 'In place selected');
    },
  },
  {
    name: 'checks-guards-and-failures',
    tab: 'checks',
    why: 'After a red gate the user looks at Guards and failures for what keeps failing.',
    async run(q) {
      await q.step('Checks', () => q.openTab('checks'));
      await q.step('Guards and failures', () => q.page.locator('#board').getByRole('tab', { name: /^Guards and failures/ }).click());
      await q.expectVisible(q.page.locator('#board').getByRole('tab', { name: /^Guards and failures/, selected: true }), 'Guards and failures selected');
    },
  },
];
