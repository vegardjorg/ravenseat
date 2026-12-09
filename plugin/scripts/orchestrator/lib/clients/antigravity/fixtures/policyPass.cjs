// Test fixture for lib/__tests__/antigravityHooks.test.ts: a policy that passes every event, to show the bridge's
// clean path as a child process (exit 0, `{}` on stdout). Not a real policy: never name it in a hooks.json.
'use strict';

module.exports = {
  resolveContext: (raw) => ({ client: 'antigravity', session: raw.conversationId, role: 'track' }),
  decide: () => ({ kind: 'pass' }),
};
