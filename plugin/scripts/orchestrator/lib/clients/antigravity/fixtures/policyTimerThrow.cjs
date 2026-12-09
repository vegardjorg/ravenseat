// Test fixture for lib/__tests__/antigravityHooks.test.ts: a policy that throws from a timer (an uncaught exception
// outside the bridge's try), so only the bridge's crash handlers can turn it into exit 2. The error text starts with
// fake- and must never reach the output. Not a real policy: never name it in a hooks.json.
'use strict';

module.exports = {
  resolveContext: (raw) => ({ client: 'antigravity', session: raw.conversationId, role: 'track' }),
  decide: () => {
    setTimeout(() => {
      throw new Error('fake-timer-boom-777');
    }, 10);
    return new Promise(() => undefined);
  },
};
