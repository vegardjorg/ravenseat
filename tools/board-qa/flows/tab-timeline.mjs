// Timeline (what ran, what runs, the plan played forward): the three most common uses. See flows/tabs.mjs for the shape.

export default [
  {
    name: 'timeline-read-chart',
    tab: 'timeline',
    why: 'When will the focus be done is the question the Timeline answers.',
    async run(q) {
      await q.step('Timeline', () => q.openTab('timeline'));
      await q.expectText('Ran and running', '#board');
      await q.expectText('done around', '#board');
    },
  },
  {
    name: 'timeline-as-table',
    tab: 'timeline',
    why: 'The table is the readable form of the bars (and the one a screen reader uses).',
    async run(q) {
      await q.step('Timeline', () => q.openTab('timeline'));
      await q.step('show as Table', () => q.page.locator('#board').getByRole('button', { name: 'Table' }).click());
      await q.expectVisible('#board table', 'the timeline table');
      await q.step('back to Chart', () => q.page.locator('#board').getByRole('button', { name: 'Chart' }).click());
    },
  },
  {
    name: 'timeline-rows-by-project',
    tab: 'timeline',
    why: 'Rows per project answer "when is my project done" rather than per focus step.',
    async run(q) {
      await q.step('Timeline', () => q.openTab('timeline'));
      await q.step('rows by Projects', () => q.page.locator('#board').getByRole('button', { name: 'Projects' }).click());
      await q.expectVisible(q.page.locator('#board').getByRole('button', { name: 'Projects', pressed: true }), 'Projects pressed');
      await q.step('back to Focus steps', () => q.page.locator('#board').getByRole('button', { name: 'Focus steps' }).click());
    },
  },
];
