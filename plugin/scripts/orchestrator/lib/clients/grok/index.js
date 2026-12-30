// =============================================================
// clients/grok/index.js: Grok Build, as a description (../acp/adapter.js makes the client; ../table.js has its names).
//
// From its docs (https://docs.grok.com/build/cli/headless-scripting and 15-agent-mode.md in xai-org/grok-build, read
// 2026-12-30), not tried in a real run: `grok agent stdio` speaks ACP version 1, asks before edits and shell commands unless
// --always-approve comes before stdio, and has the options model and reasoning_effort. From the npm registry the same day
// (@xai-official/grok 1.0.122): its program is bin/grok, a script for node, and GROK_HOME moves its home folder.
// Not in the docs: whether a folder must be trusted first when it runs over stdio.
// =============================================================
'use strict';

module.exports = require('../acp/adapter.js').acpClient({
  id: 'grok',
  args: ['--no-auto-update', 'agent', 'stdio'],
  builderArgs: ['--no-auto-update', 'agent', '--always-approve', 'stdio'],
  script: '@xai-official/grok/bin/grok',
  envPass: ['GROK_HOME'],
  settings: ['.grok'],
  // The key is there only when the user named it in tracks.launchEnvPass, so it is their choice before the saved sign-in.
  auth: [
    { env: 'XAI_API_KEY', methodId: 'xai.api_key', _meta: { headless: true } },
    { methodId: 'cached_token', _meta: { headless: true } },
  ],
  effortOption: 'reasoning_effort',
});
