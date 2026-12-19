// Plans (the plan register: roadmap and plan entries): the three most common uses. See flows/tabs.mjs for the shape.

export default [
  {
    name: 'plans-open-a-plan',
    tab: 'plans',
    why: 'Opening a plan to read its scope and progress is the main use of the room.',
    async run(q) {
      await q.step('Plans', () => q.openTab('plans'));
      await q.step('open Accounts and sign-in', () => q.page.locator('#plans-room').getByText('Accounts and sign-in').first().click());
      await q.expectText('Back to the roadmap', '#plans-room');
      await q.expectText('AUTH-4 Sign in with Apple', '#plans-room');
    },
  },
  {
    name: 'plans-search',
    tab: 'plans',
    why: 'Searching the plans is how a user finds one entry among many.',
    async run(q) {
      await q.step('Plans', () => q.openTab('plans'));
      await q.step('search sync', () => q.page.locator('#plans-room').getByPlaceholder('Search plans').first().fill('sync'));
      await q.expectText('Cloud sync between devices', '#plans-room');
      await q.expectHidden(q.page.locator('#plans-room').getByText('Accounts and sign-in'), 'Accounts and sign-in filtered out');
    },
  },
  {
    name: 'plans-entries-list',
    tab: 'plans',
    why: 'The Plan entries list is where the owner opens one entry to check its maturity and priority.',
    async run(q) {
      await q.step('Plans', () => q.openTab('plans'));
      await q.step('Plan entries', () => q.page.locator('#plans-room').getByRole('tab', { name: /^Plan entries/ }).click());
      await q.expectText('of 7 entries', '#plans-room');
      await q.step('open the Account group', () => q.page.locator('#plans-room').getByText('Account', { exact: true }).first().click());
      await q.step('open its project', () => q.page.locator('#plans-room').getByText('Sign-in and accounts', { exact: true }).first().click());
      await q.step('select its entry',() => q.page.locator('#plans-room').getByText('Accounts and sign-in').first().click());
      await q.expectHidden(q.page.locator('#plans-room').getByText('Select an entry in the list to see the details.'), 'the details pane shows the entry');
    },
  },
];
