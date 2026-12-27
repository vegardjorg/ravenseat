// =============================================================
// hostPush.cjs: may this push go, while a client other than Claude Code is the recorded orchestrator? (HOST-PUSH-1)
//
// Why: Claude Code's push hook compares a push with the owner's own words. Under another client git itself also stops the
// push, since that client's hook may not be approved or may not see it, and two things let it through: the owner's own
// terminal, and with Codex as the host the owner's newest words in the session the push runs in (SELF-REST-1).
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
// Codex's words: clients/codex/session.js finds the session file by CODEX_THREAD_ID and lib/pushBatch.js chatLetsPush reads it,
// as the shell hook does. Codex's hook judges the push line itself and uses the yes up; the block says nothing here about what
// is pushed, so a yes that lets one push go is not counted a second time.
//
// Limits: a layer, not a wall (see lib/hostProcess.js and lib/agentPushBlock.js): `git push --no-verify` skips it, a program
// can write another session's id in CODEX_THREAD_ID, and a push the shell hook does not see (from a script) goes on an owner's
// word that is still fresh, also when it was about another branch or tag.
// Tested in: tests/orchestrator/__tests__/agentPushBlock.test.ts, tests/orchestrator/lib/__tests__/codexSession.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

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

/** The marker's cursors with the host each records ('' when it cannot be read); none when the marker cannot be read. */
function recordsIn(marker) {
  const hostOf = (cursor) => {
    try {
      const host = require('./stateFile.js').parseJson(fs.readFileSync(cursor, 'utf8'))?.host;
      return typeof host === 'string' ? host : '';
    } catch {
      return ''; // error-ignored: '' is the answer "not known", and refusal() then asks for the owner's own terminal
    }
  };
  try {
    return fs.readFileSync(marker, 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map((cursor) => ({ cursor, host: hostOf(cursor) }));
  } catch {
    return []; // error-ignored: no host is known, so hostIn gives ''
  }
}

/** The recorded host: another client one of the marker's cursors names, else '' when one cannot be read, else Claude Code. */
function hostIn(marker) {
  const claude = require('./clients/index.js').clientIds()[0];
  const hosts = recordsIn(marker).map((r) => r.host);
  return hosts.find((host) => host && host !== claude) ?? (hosts.length && hosts.every(Boolean) ? claude : '');
}

/**
 * SELF-REST-1: why the owner's words in the Codex session this push runs in do not let it through; null when they do, or
 * undefined when Codex is not the host or another client is above the push, so no word is looked for. Programs that do not show
 * who started the push are no other client: there the session file decides as well.
 * @param {string} marker
 * @param {{ clients: string[] }} above
 */
function codexWordWhy(marker, above, { env = process.env, home, cwd = process.cwd() } = {}) {
  // The last one: the queue that wrote its record last (syncHost).
  const queue = recordsIn(marker).findLast((r) => r.host === 'codex');
  if (!queue || above.clients.some((x) => x !== 'codex')) return undefined;
  const way = 'Without it, push from your own terminal.';
  try {
    const transcript = require('./clients/codex/session.js').ownFile({ env, home });
    if (!transcript) return `The Codex session it runs in cannot be read (CODEX_THREAD_ID names no session file), so nothing shows your word for it. ${way}`;
    const cfg = require('./queueConfig.js').config();
    if (cfg.configError) return `queue.config.json cannot be read, so your word in the Codex chat is not used. ${way}`;
    const said = require('./pushBatch.js').chatLetsPush({ cfg, transcript, folder: path.dirname(queue.cursor), git: require('./queueGit.js').makeGit(cwd) });
    return said.ok ? null : `Your newest words in the Codex chat do not let it through: ${said.why}. ${way}`;
  } catch (e) {
    return `Your word in the Codex chat could not be checked (${e?.code ?? e?.message ?? 'error'}). ${way}`;
  }
}

if (require.main === module) {
  const HP = require('./hostProcess.js');
  const marker = process.argv[2];
  const above = HP.programsAbove(HP.readProcesses());
  const why = refusal(hostIn(marker), above);
  const word = why ? codexWordWhy(marker, above) : null;
  if (why && word !== null) {
    console.error([why, word].filter(Boolean).join(' '));
    process.exitCode = 1;
  } else console.log(ALLOWED);
}

module.exports = { ALLOWED, refusal, hostIn, codexWordWhy };
