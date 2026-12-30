// =============================================================
// clients/opencode/index.js: OpenCode, as a description (../acp/adapter.js makes the client; ../table.js has its names).
//
// From its docs (https://opencode.ai/docs/acp/, version 2, read 2026-12-30), not tried in a real run: `opencode acp` speaks ACP
// version 1 on stdin and stdout, takes a model as "provider/model", and allows every tool by itself. It uses the sign-in of
// `opencode auth login`, or a provider's own variable, which the user names in tracks.launchEnvPass. From the
// npm registry the same day (@opencode/cli 2.7.0): its program is bin/opencode.exe on every platform.
// =============================================================
'use strict';

module.exports = require('../acp/adapter.js').acpClient({
  id: 'opencode',
  args: ['acp'],
  script: '@opencode/cli/bin/opencode.exe',
  envPass: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'],
  settings: ['.opencode', 'opencode.json', 'opencode.jsonc'],
});
