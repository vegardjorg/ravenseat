// Focus (In focus, Not in focus, On pause): the three most common uses. See flows/tabs.mjs for the shape.

export default [
  {
    name: 'focus-read-steps',
    tab: 'focus',
    why: 'The focus steps say what the queue does next; reading them is why the tab is opened.',
    async run(q) {
      await q.step('Focus', () => q.openTab('focus'));
      await q.expectText('In focus', '#board');
      await q.expectText('Step 3', '#board');
      await q.step('scroll to Not in focus', () => q.page.getByText('Not in focus').first().scrollIntoViewIfNeeded());
      await q.expectText('On pause', '#board');
    },
  },
  {
    name: 'focus-expand-step-tasks',
    tab: 'focus',
    why: 'Opening a step to see its tasks shows what the focus still waits on.',
    async run(q) {
      await q.step('Focus', () => q.openTab('focus'));
      await q.step('open the tasks of step 3', () => q.page.locator('#board').getByText(/^Tasks \(4\)$/).first().click());
      await q.expectText('BILL-3', '#board');
    },
  },
  {
    name: 'focus-how-it-works',
    tab: 'focus',
    why: 'A new user opens "How focus works" before changing the focus.',
    async run(q) {
      await q.step('Focus', () => q.openTab('focus'));
      const before = await q.page.locator('#board').innerText();
      await q.step('open How focus works', () => q.page.locator('#board').getByText('How focus works').first().click());
      const after = await q.page.locator('#board').innerText();
      q.check(after.length > before.length, 'the help text opened (the view got longer)');
      await q.step('close it again', () => q.page.locator('#board').getByText('How focus works').first().click());
    },
  },
];
