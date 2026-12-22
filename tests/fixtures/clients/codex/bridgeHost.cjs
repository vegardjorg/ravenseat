// Test host for tests/orchestrator/lib/__tests__/antigravityBridge.e2e.test.ts: runs the Codex bridge's process path
// (bridge.cjs serve: the fail-closed handlers, run and exitWith) with one of the plugin's policy fixtures, which
// bridge.cjs main() refuses as a policy (CX-SEC-1: a fixture is no policy host). It lives under tests/, outside the
// plugin that ships, and takes only a fixture name from the fixed list below, never a path.
'use strict';

const path = require('node:path');

const CODEX = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'codex');
const FIXTURES = new Set(['policyDeny.cjs', 'policyHangBusy.cjs', 'policyHangIdle.cjs']);

const name = process.argv[2];
if (!FIXTURES.has(name)) {
  process.stderr.write('Usage: node bridgeHost.cjs <policyDeny.cjs|policyHangBusy.cjs|policyHangIdle.cjs>\n');
  process.exitCode = 2;
} else {
  require(path.join(CODEX, 'bridge.cjs')).serve(require(path.join(CODEX, 'fixtures', name)));
}
