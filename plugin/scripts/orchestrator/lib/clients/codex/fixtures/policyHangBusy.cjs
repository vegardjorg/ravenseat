// Test fixture (lib/__tests__/clientCodexBridge.test.ts): a policy whose resolveContext never settles and keeps a live
// handle (an interval), so the bridge process stays alive unless the bridge exits on its own.
'use strict';

module.exports = {
  resolveContext: () => new Promise(() => setInterval(() => {}, 1000)),
  decide: () => ({ kind: 'pass' }),
};
