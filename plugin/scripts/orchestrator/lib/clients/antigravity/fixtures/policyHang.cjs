// Test fixture for lib/__tests__/antigravityHooks.test.ts: a policy whose decide never answers and that keeps a handle
// open, so only the bridge's own time limits can end the hook. It tightens the limits so the test runs in well under
// a second. Not a real policy: never name it in a hooks.json.
'use strict';

module.exports = {
  limits: { totalMs: 300 },
  resolveContext: (raw) => ({ client: 'antigravity', session: raw.conversationId, role: 'track' }),
  decide: () => {
    setInterval(() => undefined, 1000);
    return new Promise(() => undefined);
  },
};
