// Decisions ("Waiting on you": owner questions, QA, proposals, what is stuck): the three most common uses, without
// answering anything (an answer changes the demo queue for the flows after it). See flows/tabs.mjs for the shape.

export default [
  {
    name: 'decisions-since-last-seen',
    tab: 'decisions',
    why: 'After a night run the owner first expands "Since last seen" to see what happened.',
    async run(q) {
      await q.step('Decisions', () => q.openTab('decisions'));
      await q.expectText('Since last seen', '#board');
      await q.step('Expand', () => q.page.locator('#board').getByRole('button', { name: 'Expand' }).first().click());
      await q.expectVisible(q.page.locator('#board').getByRole('button', { name: 'Collapse' }), 'the band is expanded');
      await q.step('Collapse', () => q.page.locator('#board').getByRole('button', { name: 'Collapse' }).first().click());
    },
  },
  {
    name: 'decisions-open-waiting-task',
    tab: 'decisions',
    why: 'Before answering, the owner opens the task the answer unlocks.',
    async run(q) {
      await q.step('Decisions', () => q.openTab('decisions'));
      await q.step('open BILL-3 from the Q-TRIAL card', () => q.page.locator('#board').getByText('BILL-3', { exact: true }).first().click());
      await q.expectText('Free trial', '#panel');
      await q.step('close with Esc', () => q.page.keyboard.press('Escape'));
      await q.expectHidden('#panel', 'the card panel closed');
    },
  },
  {
    name: 'decisions-read-recommendation',
    tab: 'decisions',
    why: 'Each question shows its recommendation and both outcomes; reading them is the decision.',
    async run(q) {
      await q.step('Decisions', () => q.openTab('decisions'));
      await q.expectText('How long should the free trial be?', '#board');
      await q.expectText('As recommended: 14 days', '#board');
      await q.step('scroll to the next question', () => q.page.getByText('Which countries do we charge VAT in at launch?').first().scrollIntoViewIfNeeded());
    },
  },
];
