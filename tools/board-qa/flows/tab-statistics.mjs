// Statistics (throughput, lead time and usage over time): the three most common uses. See flows/tabs.mjs for the shape.

export default [
  {
    name: 'statistics-period',
    tab: 'statistics',
    why: 'Changing the period (7, 14, 28 days) is the first thing a user does on the figures.',
    async run(q) {
      await q.step('Statistics', () => q.openTab('statistics'));
      await q.step('28 days', () => q.page.locator('#board').getByRole('button', { name: '28d' }).click());
      await q.expectVisible(q.page.locator('#board').getByRole('button', { name: '28d', pressed: true }), '28d pressed');
      await q.step('7 days', () => q.page.locator('#board').getByRole('button', { name: '7d' }).click());
      await q.expectVisible(q.page.locator('#board').getByRole('button', { name: '7d', pressed: true }), '7d pressed');
    },
  },
  {
    name: 'statistics-flow-and-speed',
    tab: 'statistics',
    why: 'Flow and speed answers "is the queue growing", the most asked question about the numbers.',
    async run(q) {
      await q.step('Statistics', () => q.openTab('statistics'));
      await q.step('Flow and speed', () => q.page.locator('#board').getByRole('tab', { name: 'Flow and speed' }).click());
      await q.expectVisible(q.page.locator('#board').getByRole('tab', { name: 'Flow and speed', selected: true }), 'Flow and speed selected');
      await q.step('Machine and health', () => q.page.locator('#board').getByRole('tab', { name: 'Machine and health' }).click());
    },
  },
  {
    name: 'statistics-needs-attention-link',
    tab: 'statistics',
    why: 'A "Needs attention" line leads straight to where it can be fixed.',
    async run(q) {
      await q.step('Statistics', () => q.openTab('statistics'));
      await q.step('Open Decisions from Needs attention', () =>
        q.page.locator('#board').getByRole('button', { name: 'Open Decisions' }).or(q.page.locator('#board').getByRole('link', { name: 'Open Decisions' })).first().click(),
      );
      await q.expectVisible('#show-decisions[aria-selected="true"]', 'Decisions selected');
    },
  },
];
