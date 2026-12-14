// Test host for tests/orchestrator/lib/__tests__/antigravityBridge.e2e.test.ts: runs the Antigravity bridge's process
// path (bridge.cjs serve: crash handlers, the hard exit, exitWith) with one of the plugin's policy fixtures, which
// bridge.cjs main() refuses as a policy (AG-SEC-1: a fixture is no policy host). It lives under tests/, outside the
// plugin that ships, and takes only a fixture name from the fixed list below, never a path.
'use strict';

const path = require('node:path');

const AG = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity');
const FIXTURES = new Set(['policyPass.cjs', 'policyHang.cjs', 'policyTimerThrow.cjs']);

const name = process.argv[2];
if (!FIXTURES.has(name)) {
  process.stderr.write('Usage: node bridgeHost.cjs <policyPass.cjs|policyHang.cjs|policyTimerThrow.cjs>\n');
  process.exitCode = 2;
} else {
  require(path.join(AG, 'bridge.cjs')).serve(require(path.join(AG, 'fixtures', name)));
}
