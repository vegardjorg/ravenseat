#!/usr/bin/env node
// =============================================================
// hook-session-start.mjs: SessionStart hook (startup and resume) that says what the queue holds and what to say next.
//
// The user sees one line (systemMessage); Claude gets at most five (additionalContext). The texts and when it stays
// silent: lib/sessionStart.js. After a compaction or a /clear, hook-after-compact.mjs speaks instead.
//
// Not a queue project, or no queue.json yet: does nothing. Reads queue.json itself (no `ravenseat show`, no network) and
// writes nothing. Fails OPEN: any error gives no output and exit 0.
// =============================================================
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PR = require('./lib/projectRoot.js');
if (!PR.hasQueue()) process.exit(0);

async function main() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  const HK = require('./lib/clients/index.js').clientFor().hooks;
  const input = HK.read(JSON.parse(s || '{}'));
  const { config, dataFolder } = require('./lib/queueConfig.js');
  const K = config();
  if (K.configError) return; // the data folder is a guess then, so its counts could be another queue's
  const text = require('./lib/sessionStart.js').answer(input, {
    main: K.root,
    folder: dataFolder(),
    cli: PR.cliCommand(),
    skill: `/${PR.agentRef('queue')}`,
  });
  if (text) process.stdout.write(JSON.stringify({ ...HK.message(text.user), ...HK.context('SessionStart', text.claude) }));
}

main().catch(() => process.exit(0)); // error-ignored: a status line must never disturb a session start
