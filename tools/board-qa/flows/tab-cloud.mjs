// Cloud (tasks that can run in the cloud, and the cloud sessions): the three most common uses. See flows/tabs.mjs.

export default [
  {
    name: 'cloud-read-sessions',
    tab: 'cloud',
    why: 'Checking what runs in the cloud now is the reason to open the tab.',
    async run(q) {
      await q.step('Cloud', () => q.openTab('cloud'));
      await q.expectText('In cloud now', '#board');
      await q.expectText('Ready bundles', '#board');
    },
  },
  {
    name: 'cloud-refresh',
    tab: 'cloud',
    why: 'Refreshing after starting a cloud session shows whether it was picked up.',
    async run(q) {
      await q.step('Cloud', () => q.openTab('cloud'));
      const refresh = q.page.locator('#board').getByRole('button', { name: /Refresh/ }).first();
      await q.expectVisible(refresh, 'the Refresh button');
      await q.step('wait until Refresh is ready', () => refresh.waitFor({ state: 'visible' }));
      await q.step('click Refresh', async () => {
        if (await refresh.isEnabled()) await refresh.click();
      });
      await q.expectText('In cloud now', '#board');
    },
  },
  {
    name: 'cloud-back-button',
    tab: 'cloud',
    why: 'The browser Back button returns to the last view (the view stands in the address).',
    async run(q) {
      await q.step('Flat', () => q.openTab('flat'));
      await q.step('Cloud', () => q.openTab('cloud'));
      await q.step('browser Back', () => q.page.goBack());
      await q.expectVisible('#show-flat[aria-selected="true"]', 'Flat selected after Back');
    },
  },
];
