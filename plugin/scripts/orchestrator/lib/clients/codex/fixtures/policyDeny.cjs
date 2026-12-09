// Test fixture (lib/__tests__/clientCodexBridge.test.ts): a policy that binds any payload to a track run and denies.
'use strict';

module.exports = {
  resolveContext: (raw) => ({ client: 'codex', session: raw.session_id, agent: raw.agent_id ?? null, role: 'track' }),
  decide: () => ({ kind: 'deny', reason: 'fixture deny' }),
};
