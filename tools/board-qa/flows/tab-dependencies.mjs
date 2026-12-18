// Dependencies (which tasks wait on which): the three most common uses. See flows/tabs.mjs for the shape.

export default [
  {
    name: 'dependencies-read-chains',
    tab: 'dependencies',
    why: 'Seeing what holds a task back, and which answer unlocks the most, is what the graph is for.',
    async run(q) {
      await q.step('Dependencies', () => q.openTab('dependencies'));
      await q.expectText('unlocks the most', '#board');
      await q.expectVisible('#board svg', 'the graph');
    },
  },
  {
    name: 'dependencies-per-project',
    tab: 'dependencies',
    why: 'Splitting the graph per project is how a user follows one project\'s chain.',
    async run(q) {
      await q.step('Dependencies', () => q.openTab('dependencies'));
      await q.step('Per project', () => q.page.locator('#board').getByRole('button', { name: 'Per project' }).click());
      await q.expectVisible(q.page.locator('#board').getByRole('button', { name: 'Per project', pressed: true }), 'Per project pressed');
      await q.step('Combined again', () => q.page.locator('#board').getByRole('button', { name: 'Combined' }).click());
    },
  },
  {
    name: 'dependencies-zoom-and-fit',
    tab: 'dependencies',
    why: 'A big graph is zoomed in to read a chain and fitted back to see the whole.',
    async run(q) {
      await q.step('Dependencies', () => q.openTab('dependencies'));
      await q.step('zoom in', () => q.page.locator('#board').getByRole('button', { name: 'Zoom in', exact: true }).click());
      await q.step('fit', () => q.page.locator('#board').getByRole('button', { name: 'Fit', exact: true }).click());
      await q.expectText('Stripe checkout', '#board');
    },
  },
];
