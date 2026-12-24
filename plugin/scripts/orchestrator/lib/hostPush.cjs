// =============================================================
// hostPush.cjs: may this push go, while a client other than Claude Code is the recorded orchestrator? (HOST-PUSH-1)
//
// Why: Claude Code's push hook compares a push with the owner's own words. Codex and Antigravity have no such proven hook,
// so git itself stops the push, and only the owner's own terminal lets it through.
//
// Run by the pre-push block (lib/agentPushBlock.js BLOCK) as `node hostPush.cjs <marker file>`, only while the marker is
// there. The marker (lib/agentPushBlock.js syncHost) has this file's path on its first line, then the path of the
// orchestrator cursor of each queue of the repo that recorded another client, one per line.
// Lets through: prints ALLOWED on stdout. Refuses: the reason on stderr, exit 1. The block asks for the exact ALLOWED
// line, so a crash, a missing file or an empty marker (node with an empty name exits 0) refuses.
//
// The cursors are read because Claude Code can be recorded again before the marker is taken away. Their paths come from the
// marker, never from QUEUE_FOLDER, which the caller of the push can set. That record alone lets nothing through: a program
// nobody can place may be recorded as Claude Code in a queue whose last host was no other client (lib/clients/index.js
// claimRefusal), so Claude Code itself, or the owner's own terminal, must be above the push.
//
// Limits: a layer, not a wall (see lib/hostProcess.js and lib/agentPushBlock.js): `git push --no-verify` skips it.
// Tested in: tests/orchestrator/__tests__/agentPushBlock.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');

/** The answer the pre-push block waits for. The block's text has the same words: change neither alone. */
const ALLOWED = 'ravenseat: push allowed';

/**
 * Why the push is refused, or null. Pure.
 * @param {string} host the recorded host ('' when it cannot be read, which is never read as Claude Code)
 * @param {{ clients: string[], complete: boolean }} above lib/hostProcess.js programsAbove
 */
function refusal(host, above) {
  const claude = require('./clients/index.js').clientIds()[0];
  const other = above.clients.find((x) => x !== claude);
  if (other) return `This push runs under "${other}".`;
  if (above.clients.length) {
    if (host === claude) return null;
    const under = `This push runs under "${claude}"`;
    return host
      ? `${under}, and the recorded orchestrator is "${host}".`
      : `${under}, and no orchestrator is recorded now, or its record cannot be read; the last one was another client. ` +
          'Run "ravenseat orchestrator pulse" in this session, then push again.';
  }
  if (!above.complete)
    return 'The programs above this push do not show who started it ("ravenseat orchestrator programs" lists them). If this is your own terminal, push from an ordinary terminal window.';
  return null;
}

/** The recorded host: another client one of the marker's cursors names, else '' when one cannot be read, else Claude Code. */
function hostIn(marker) {
  const claude = require('./clients/index.js').clientIds()[0];
  const hostOf = (cursor) => {
    try {
      const host = require('./stateFile.js').parseJson(fs.readFileSync(cursor, 'utf8'))?.host;
      return typeof host === 'string' ? host : '';
    } catch {
      return ''; // error-ignored: '' is the answer "not known", and refusal() then asks for the owner's own terminal
    }
  };
  let hosts = [];
  try {
    hosts = fs.readFileSync(marker, 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(hostOf);
  } catch {
    // error-ignored: no host is known, so '' below
  }
  return hosts.find((host) => host && host !== claude) ?? (hosts.length && hosts.every(Boolean) ? claude : '');
}

if (require.main === module) {
  const HP = require('./hostProcess.js');
  const why = refusal(hostIn(process.argv[2]), HP.programsAbove(HP.readProcesses()));
  if (why) {
    console.error(why);
    process.exitCode = 1;
  } else console.log(ALLOWED);
}

module.exports = { ALLOWED, refusal, hostIn };
