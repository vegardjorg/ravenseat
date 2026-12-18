// Cross-tab keyboard flows (layer 2 of qa.mjs): Tab moves through the top, Enter opens a card, Esc closes what is open
// and gives focus back. See flows/tabs.mjs for the flow shape.
/* global document */

/** A short description of the focused element, for the assertions. */
const focused = (page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return null;
    return { id: a.id, tag: a.tagName, text: (a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 60), card: a.closest('li[data-id]')?.dataset.id ?? null };
  });

export default [
  {
    name: 'keyboard-tab-through-top',
    tab: 'flat',
    why: 'Keyboard users reach every control with Tab, and the focus must be visible.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('Tab 1', () => q.page.keyboard.press('Tab'));
      const first = await focused(q.page);
      q.check(first, 'Tab puts the focus on a control');
      for (let i = 2; i <= 6; i++) await q.step(`Tab ${i}`, () => q.page.keyboard.press('Tab'));
      const sixth = await focused(q.page);
      q.check(sixth && JSON.stringify(sixth) !== JSON.stringify(first), 'Tab moves the focus on');
    },
  },
  {
    name: 'keyboard-enter-esc-card',
    tab: 'flat',
    why: 'Opening a card with Enter and closing it with Esc must return the focus to the card.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('focus the UI-2 card', () => q.page.locator('li[data-id="UI-2"] .summary-title button').first().focus());
      await q.step('Enter opens it', () => q.page.keyboard.press('Enter'));
      await q.expectVisible('#panel', 'the card panel');
      await q.step('Esc closes it', () => q.page.keyboard.press('Escape'));
      await q.expectHidden('#panel', 'the card panel closed');
      const f = await focused(q.page);
      q.check(f?.card === 'UI-2', `the focus is back on UI-2 (now ${JSON.stringify(f)})`);
    },
  },
  {
    name: 'keyboard-shortcut-overview',
    tab: 'flat',
    why: 'The ? overview is where a keyboard user learns the shortcuts; Esc must close it.',
    async run(q) {
      await q.step('Flat view', () => q.openTab('flat'));
      await q.step('press ?', () => q.page.keyboard.press('?'));
      await q.expectVisible('#keys', 'the shortcut overview');
      await q.step('Esc closes it', () => q.page.keyboard.press('Escape'));
      await q.expectHidden('#keys', 'the shortcut overview closed');
    },
  },
];
