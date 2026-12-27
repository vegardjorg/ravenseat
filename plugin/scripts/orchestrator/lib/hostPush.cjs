// =============================================================
// hostPush.cjs: may this push go, while a client other than Claude Code is the recorded orchestrator? (HOST-PUSH-1)
//
// Why: Claude Code's push hook compares a push with the owner's own words. Under another client git itself also stops the
// push, since that client's hook may not be approved or may not see it, and these let it through: the owner's own terminal,
// and with Codex as the host push.mode threshold or per-merge, the owner's standing word (SELF-AUTOPUSH-1), or the owner's
// newest words in the session the push runs in (SELF-REST-1).
//
// Run by the pre-push block (lib/agentPushBlock.js BLOCK) as `node hostPush.cjs <marker file> <remote>`, with the refs git
// sends the hook on stdin, only while the marker is there. The marker (lib/agentPushBlock.js syncHost) has this file's path on
// its first line, then the path of the orchestrator cursor of each queue of the repo that recorded another client, one per line.
// Lets through: prints ALLOWED on stdout. Refuses: the reason on stderr, exit 1. The block asks for the exact ALLOWED
// line, so a crash, a missing file or an empty marker (node with an empty name exits 0) refuses.
//
// The cursors are read because Claude Code can be recorded again before the marker is taken away. Their paths come from the
// marker, never from QUEUE_FOLDER, which the caller of the push can set. That record alone lets nothing through: a program
// nobody can place may be recorded as Claude Code in a queue whose last host was no other client (lib/clients/index.js
// claimRefusal), so Claude Code itself, or the owner's own terminal, must be above the push.
//
// push.mode: lib/pushBatch.js modeLetsPush, the push guard's own rules, for every ref of the push. It counts only when all of
// this is known: the refs (an earlier block sends none), the configured remote, and the project's own config file, not one that
// QUEUE_CONFIG or QUEUE_ROOT names, which the caller of the push can set. No session is needed: the background push has none.
//
// Codex's words: clients/codex/session.js finds the session file by CODEX_THREAD_ID and lib/pushBatch.js chatLetsPush reads it,
// as the shell hook does. Codex's hook judges the push line itself and uses the yes up; here a yes that lets one push go is not
// counted a second time, and what is pushed is not compared with it.
//
// Limits: a layer, not a wall (see lib/hostProcess.js and lib/agentPushBlock.js): `git push --no-verify` skips it, a program
// can write another session's id in CODEX_THREAD_ID, and a push the shell hook does not see (from a script) goes on an owner's
// word that is still fresh, also when it was about another branch or tag. Such a push on push.mode is not scanned for secrets.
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
 * The refs of the push, from the lines git sends a pre-push. [] when git named none, so nothing is pushed: the block then
 * sends one empty line. null when they are not known: no text at all (an earlier block) or a line that cannot be read. Pure.
 */
function refsOf(text) {
  const rows = String(text ?? '').split(/\r?\n/).filter(Boolean).map((l) => /^\S+ ([0-9a-f]{40,64}) (\S+) ([0-9a-f]{40,64})$/.exec(l));
  return text && rows.every(Boolean) ? rows.map(([, sha, ref, was]) => ({ sha, ref, was })) : null;
}

/**
 * SELF-AUTOPUSH-1: why push.mode does not let this push through (see the header); null when it does, '' when the mode is owner
 * or its settings cannot be read, so only the owner's word counts.
 */
function modeWhy(cursor, { cwd, refs, remote }) {
  const PR = require('./projectRoot.js');
  const Q = require('./queueConfig.js');
  const cfg = Q.config();
  const PB = require('./pushBatch.js');
  if (cfg.configError || PB.wordNeeded(cfg)) return '';
  const why = () => {
    const { main } = PR.resolveRoots({ cwd, env: {} });
    if (!PR.samePath(Q.configFile(), PR.configHome(main).configFile)) return "the settings read are not the project's own (QUEUE_CONFIG or QUEUE_ROOT is set)";
    if (!refs) return 'the pre-push does not say what is pushed (one from an earlier version never does; the next "ravenseat orchestrator pulse" renews it)';
    if (remote !== (cfg.remote || 'origin')) return `it opens a push to ${cfg.remote || 'origin'} alone`;
    const git = require('./queueGit.js').makeGit(cwd);
    // The settings' own data folder when a queue runs there: another queue of the repo may have written the marker last.
    const own = path.join(main, cfg.dataFolder);
    const folder = fs.existsSync(path.join(own, path.basename(cursor))) ? own : path.dirname(cursor);
    for (const { sha, ref, was } of refs) {
      const head = /^refs\/heads\/(.+)$/.exec(ref);
      const mode = head ? PB.modeLetsPush({ cfg, folder, git, sha, to: head[1], was }) : { ok: false, why: `it opens no push of ${ref}` };
      if (!mode.ok) return mode.why;
    }
    return null;
  };
  const text = why();
  return text === null ? null : `push.mode ${PB.pushSetup(cfg).mode} does not let it through: ${text}.`;
}

/** SELF-REST-1: why the owner's words in the Codex session this push runs in do not let it through; null when they do. */
function wordWhy(folder, { env, home, cwd }) {
  const way = 'Without it, push from your own terminal.';
  try {
    const transcript = require('./clients/codex/session.js').ownFile({ env, home });
    if (!transcript) return `The Codex session it runs in cannot be read (CODEX_THREAD_ID names no session file), so nothing shows your word for it. ${way}`;
    const cfg = require('./queueConfig.js').config();
    if (cfg.configError) return `queue.config.json cannot be read, so your word in the Codex chat is not used. ${way}`;
    const said = require('./pushBatch.js').chatLetsPush({ cfg, transcript, folder, git: require('./queueGit.js').makeGit(cwd) });
    return said.ok ? null : `Your newest words in the Codex chat do not let it through: ${said.why}. ${way}`;
  } catch (e) {
    return `Your word in the Codex chat could not be checked (${e?.code ?? e?.message ?? 'error'}). ${way}`;
  }
}

/**
 * Why neither push.mode nor the owner's words let a push through with Codex as the host; null when one does, or undefined when
 * Codex is not the host or another client is above the push, so neither is looked at. Programs that do not show who started the
 * push are no other client. A push that sends nothing (up to date) needs neither.
 * @param {string} marker
 * @param {{ clients: string[] }} above
 * @param {{ refs?: { sha: string, ref: string, was: string }[]|null, remote?: string, env?: object, home?: string, cwd?: string }} [o]
 */
function codexWhy(marker, above, { refs = null, remote = '', env = process.env, home, cwd = process.cwd() } = {}) {
  // The last one: the queue that wrote its record last (syncHost).
  const queue = recordsIn(marker).findLast((r) => r.host === 'codex');
  if (!queue || above.clients.some((x) => x !== 'codex')) return undefined;
  if (refs?.length === 0) return null;
  let mode;
  try {
    mode = modeWhy(queue.cursor, { cwd, refs, remote });
  } catch (e) {
    mode = `push.mode could not be checked (${e?.code ?? e?.message ?? 'error'}).`; // error-ignored: the owner's word is needed
  }
  if (mode === null) return null;
  const word = wordWhy(path.dirname(queue.cursor), { env, home, cwd });
  return word === null ? null : [mode, word].filter(Boolean).join(' ');
}

/** What git sends the hook on stdin, or '' (no refs known). */
function stdinText() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return ''; // error-ignored: the refs are not known, so push.mode opens nothing
  }
}

if (require.main === module) {
  const HP = require('./hostProcess.js');
  const [marker, remote] = process.argv.slice(2);
  const refs = refsOf(stdinText());
  const above = HP.programsAbove(HP.readProcesses());
  const why = refusal(hostIn(marker), above);
  const codex = why ? codexWhy(marker, above, { refs, remote }) : null;
  if (why && codex !== null) {
    console.error([why, codex].filter(Boolean).join(' '));
    process.exitCode = 1;
  } else console.log(ALLOWED);
}

module.exports = { ALLOWED, refusal, hostIn };
