// Cross-tab flows (layer 2 of qa.mjs) around one task: open a card and close it, filter the board, open and close a
// dialog (the command palette). See flows/tabs.mjs for the flow shape.

/** The title button of a card on the Flat or lanes view. */
export const cardButton = (page, id) => page.locator(`li[data-id="${id}"] .summary-title button`).first();

export default [
  {
    name: 'task-open-and-close',
    tab: 'flat',
    why: 'Reading a card (mission, status, result) is the most common action on the board.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('open AUTH-5 (in Review)', () => cardButton(q.page, 'AUTH-5').click());
      await q.expectVisible('#panel', 'the card panel');
      await q.expectText('Password reset by email', '#panel');
      await q.step('close with the Close button', () => q.page.locator('#panel button[aria-label="Close"]').first().click());
      await q.expectHidden('#panel', 'the card panel closed');
    },
  },
  {
    name: 'task-filter-project',
    tab: 'flat',
    why: 'Narrowing the board to one project is how a user finds their part of the queue.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('open Filter', () => q.page.locator('#filter-button').click());
      await q.expectVisible('#filter-menu', 'the filter menu');
      await q.step('check the billing project', () =>
        q.page.locator('#filter-menu').getByRole('checkbox', { name: /billing|Subscriptions/i }).first().check(),
      );
      await q.step('close the menu', () => q.page.keyboard.press('Escape'));
      await q.expectVisible('li[data-id="BILL-2"]', 'BILL-2 card');
      await q.expectHidden('li[data-id="UI-2"]', 'UI-2 card filtered out');
      await q.step('clear all', async () => {
        await q.page.locator('#filter-button').click();
        await q.page.locator('#filter-menu').getByRole('button', { name: 'Clear all' }).first().click();
        await q.page.keyboard.press('Escape');
      });
      await q.expectVisible('li[data-id="UI-2"]', 'UI-2 card back');
    },
  },
  {
    name: 'task-dialog-palette',
    tab: 'flat',
    why: 'The command palette is the quickest way to a task or view; it must open and close cleanly.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('open Search / Go to', () => q.page.locator('#palette-open').click());
      await q.expectVisible('#palette', 'the palette dialog');
      await q.step('type a task id', () => q.page.keyboard.type('SYNC-4'));
      await q.expectText('SYNC-4', '#palette');
      await q.step('close with Esc', () => q.page.keyboard.press('Escape'));
      await q.expectHidden('#palette', 'the palette closed');
    },
  },
];
