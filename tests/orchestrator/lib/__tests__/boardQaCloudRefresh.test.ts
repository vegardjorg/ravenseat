// boardQaCloudRefresh.test.ts: the board QA flow cloud-refresh (tools/board-qa/flows/tab-cloud.mjs) waits for the button
// while its text is "Refreshing …" and it is disabled, then clicks. A fake page, no browser.
import { describe, expect, it } from 'vitest';

import flows from '../../../../tools/board-qa/flows/tab-cloud.mjs';

type Role = { name: RegExp };

/** A page with one button that reads "Refreshing …" (disabled) for `busy` sleeps, then "Refresh". */
function fakePage(busy: number) {
  const state = { left: busy, sleeps: 0, clicks: 0 };
  const text = () => (state.left > 0 ? 'Refreshing …' : 'Refresh');
  const button = (name: RegExp) => {
    const found = () => {
      if (!name.test(text())) throw new Error(`no button matches ${name}: it reads "${text()}"`);
    };
    return {
      first() {
        return this;
      },
      found,
      waitFor: async () => found(),
      isEnabled: async () => {
        found();
        return state.left === 0;
      },
      click: async () => {
        found();
        if (state.left > 0) throw new Error('clicked while disabled');
        state.clicks++;
      },
    };
  };
  const q = {
    page: { locator: () => ({ getByRole: (_role: string, { name }: Role) => button(name) }) },
    openTab: async () => {},
    step: async (_what: string, fn: () => unknown) => fn(),
    expectText: async () => {},
    expectVisible: async (b: { found: () => void }) => b.found(),
    sleep: async () => {
      state.sleeps++;
      state.left--;
    },
  };
  return { q, state };
}

const refresh = (flows as { name: string; run: (q: unknown) => Promise<void> }[]).find((f) => f.name === 'cloud-refresh')!;

describe('board QA: cloud-refresh', () => {
  it('waits while the button reads "Refreshing …" and is disabled, then clicks once', async () => {
    const { q, state } = fakePage(3);
    await refresh.run(q);
    expect(state).toEqual({ left: 0, sleeps: 3, clicks: 1 });
  });

  it('clicks at once when the button is ready', async () => {
    const { q, state } = fakePage(0);
    await refresh.run(q);
    expect(state).toEqual({ left: 0, sleeps: 0, clicks: 1 });
  });
});
