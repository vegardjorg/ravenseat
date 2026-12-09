// Test fixture (lib/__tests__/clientCodexBridge.test.ts): a policy whose resolveContext never settles and holds no
// handle, so nothing keeps the bridge process alive but the bridge's own deadline.
'use strict';

module.exports = {
  resolveContext: () => new Promise(() => {}),
  decide: () => ({ kind: 'pass' }),
};
