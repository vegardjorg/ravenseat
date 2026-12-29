// =============================================================
// hostPush.cjs: may this push go, while a client other than Claude Code is the recorded orchestrator? (HOST-PUSH-1)
//
// Why: Claude Code's push hook compares a push with the owner's own words. Under another client git itself also stops the
// push, since that client's hook may not be approved or may not see it, and these let it through: the owner's own terminal,
// and with Codex or Antigravity as the host (CHATS: the same rules for both) push.mode threshold or per-merge, the owner's
// standing word (SELF-AUTOPUSH-1), or the owner's newest words in the session the push runs in (SELF-REST-1).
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
// The words in the chat: the client's reader (clients/codex/session.js, clients/antigravity/session.js) finds the session file by
// the id the client gives a command, and lib/pushBatch.js chatLetsPush reads it, as the shell hook does. That hook judges the push
// line itself and uses the yes up; here a yes that lets one push go is not counted a second time, and what is pushed is
// compared with it only when it was for another branch than the base or batch/ (EXT-GUARDS-1).
//
// A session that cannot be read (CDX-OWNER-NOTE-1, owner decision 27.12): with push.mode owner an ordinary push to the configured
// remote goes on, with uncheckedLine on stderr, unless the base it sends is red (the pre-push run too; a missing one is only said). The shell hook has the
// same rule (policyAntigravity.js ownerPush). A session that can be read and holds no word lets nothing through. A push
// that overwrites or deletes something is refused in both cases, also with the owner's word: that one goes from their own terminal.
// In Codex and Antigravity a command of a builder or a reviewer, or one in a linked worktree (in Antigravity a subagent too), has no
// chat of the owner's. That is known, not unread, so no word opens a push there and an unread chat does not either. push.mode is
// asked first: a push that threshold or per-merge allows goes out from there too.
//
// Limits: a layer, not a wall (see lib/hostProcess.js and lib/agentPushBlock.js): `git push --no-verify` skips it, a program
// can write another session's id in the client's variable, or none (the session then cannot be read), git does not tell a pre-push that
// the force option was given (only what it would overwrite shows), and a push the shell hook does not see (from a script) goes
// on an owner's word that is still fresh, also when it was about the base or a tag and another ref is sent. Such a push is not scanned for secrets.
// Tested in: tests/orchestrator/__tests__/agentPushBlock.test.ts, tests/orchestrator/lib/__tests__/codexSession.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The answer the pre-push block waits for. The block's text has the same words: change neither alone. */
const ALLOWED = 'ravenseat: push allowed';
/** The clients whose chat opens a push: the name, the variable with the session's id, and the reader of the session file. */
const CHATS = Object.freeze({
  codex: { name: 'Codex', idVar: 'CODEX_THREAD_ID', reader: () => require('./clients/codex/session.js') },
  antigravity: { name: 'Antigravity', idVar: 'ANTIGRAVITY_CONVERSATION_ID', reader: () => require('./clients/antigravity/session.js') },
});
/** Can the chat in this session file of the client be read? */
function chatRead(client, file) {
  const { canRead, isSession } = CHATS[client].reader();
  return Boolean(file) && (canRead ?? isSession)(file);
}
/** The one line for a push that goes on although the client's chat could not be read. */
const unchecked = (name) => `ravenseat: this push goes on. The ${name} chat could not be read here, so your word for it could not be checked ("A push from ${name}" in the clients doc says how that works).`;
const OTHER_SETTINGS = "the settings read are not the project's own (QUEUE_CONFIG or QUEUE_ROOT is set)";
const OVERWRITES = 'it overwrites or deletes something on the remote, or git cannot compare the two';
const NO_REFS ='the pre-push does not say what is pushed (one from an earlier version never does; the next "ravenseat orchestrator pulse" renews it)';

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

/** Are the settings read the project's own file, and not one that the caller of the push named? */
function ownSettings(cwd) {
  const PR = require('./projectRoot.js');
  return PR.samePath(require('./queueConfig.js').configFile(), PR.configHome(PR.resolveRoots({ cwd, env: {} }).main).configFile);
}

/**
 * The data folder whose checks count: the settings' own when a queue runs there (another queue of the repo may have written the
 * marker last), else the cursor's.
 */
function checksFolder(cursor, cwd, cfg) {
  const own = path.join(require('./projectRoot.js').resolveRoots({ cwd, env: {} }).main, cfg.dataFolder);
  return fs.existsSync(path.join(own, path.basename(cursor))) ? own : path.dirname(cursor);
}

/**
 * SELF-AUTOPUSH-1: why push.mode does not let this push through (see the header); null when it does, '' when the mode is owner
 * or its settings cannot be read, so only the owner's word counts.
 */
function modeWhy(cursor, { cwd, refs, remote }) {
  const cfg = require('./queueConfig.js').config();
  const PB = require('./pushBatch.js');
  if (cfg.configError || PB.wordNeeded(cfg)) return '';
  const why = () => {
    if (!ownSettings(cwd)) return OTHER_SETTINGS;
    if (!refs) return NO_REFS;
    if (remote !== (cfg.remote || 'origin')) return `it opens a push to ${cfg.remote || 'origin'} alone`;
    const git = require('./queueGit.js').makeGit(cwd);
    const folder = checksFolder(cursor, cwd, cfg);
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

/** Is each ref new on the remote, or a branch that moves forward? What git cannot compare is not. */
function ordinary(refs, git) {
  const none = /^0+$/;
  const forward = ({ sha, ref, was }) => none.test(was) || (ref.startsWith('refs/heads/') && git(['merge-base', '--is-ancestor', was, sha]) !== null);
  return refs.every((r) => !none.test(r.sha) && forward(r));
}

/**
 * The checks of commit `sha` on the base branch, for a push whose chat cannot be read; the shell hook asks it too (policyAntigravity.js).
 * red: what push-check calls BLOCKED for a red or unread check, the pre-push run with it, or ''. note: a pre-push run, or with the
 * CI proof off a full gate, that push-check asks for and nobody has recorded, or ''. That one
 * holds nothing here (owner decision 27.12): it is said in the line of the push.
 */
function baseChecks({ cfg, folder, sha, git }) {
  const BH = require('./baseHealth.js');
  const PE = require('./prepushEvidence.js');
  const proof = require('./gateEvidence.js').pushProof({ folder, sha, cfg, git: (args) => git(args)?.trim() ?? null });
  const at = sha.slice(0, 7);
  // Only a green proof covers the pre-push run here: a missing one stops nothing, so it must not hide a red run.
  const prepush = PE.check({ cfg, folder, sha, proof: proof.verdict === 'green' ? proof : null });
  const broken = prepush.state === 'missing' && fs.existsSync(PE.fileIn(folder));
  const red = [
    BH.ciPushBlockIn(folder)?.text,
    BH.verdict(BH.readState(path.join(folder, 'base-health.json')), sha) === 'red' && `base is red at ${at}`,
    proof.verdict === 'red' && `the full gate is red at ${at}`,
    prepush.state === 'red' && prepush.text,
    broken && 'the pre-push record could not be read, so a red run may be hidden',
    ...require('./pushBatch.js').pushHolds({ cfg, folder, tip: sha, proof }),
  ].filter(Boolean).join('; ');
  const noRun = ['missing', 'stale'].includes(prepush.state) && `No pre-push run is recorded for ${at} ("${PE.RUN}" makes one).`;
  // Only with the CI proof off: with it on, GitHub is not asked here, so a green run there would be called missing.
  const noGate = prepush.state === 'off' && proof.verdict === 'missing' && require('./pushBatch.js').pushSetup(cfg).localGate && `No green full gate is recorded for ${at} ("ravenseat gates --full" makes one).`;
  return { red, note: noRun || noGate || '' };
}

/** That line for a client of CHATS, with the note of baseChecks. Pure. */
const uncheckedLine = (note, client) => [unchecked(CHATS[client].name), note].filter(Boolean).join(' ');

/** Do the settings let a word in the chat open a push at all? If not, an unread chat opens none either. */
const wordCounts = (cfg) => require('./pushBatch.js').chatWordOn(cfg) && !require('./approvalAsk.js').setupOf(cfg).ask;

/** CDX-OWNER-NOTE-1: a push whose chat cannot be read: { why } what holds it, or { why: null, note } when it lacks the owner's word alone. */
function unreadSays({ cfg, cwd, refs, remote, git, cursor }) {
  if (!wordCounts(cfg)) return { why: 'your settings let no word in a chat open a push' };
  if (!ownSettings(cwd)) return { why: OTHER_SETTINGS };
  if (!refs) return { why: NO_REFS };
  if (remote !== (cfg.remote || 'origin')) return { why: `without your word only a push to ${cfg.remote || 'origin'} goes on` };
  if (!ordinary(refs, git)) return { why: OVERWRITES };
  const sha = refs.find((r) => r.ref === `refs/heads/${cfg.baseBranch || 'main'}`)?.sha;
  const { red, note } = sha ? baseChecks({ cfg, folder: checksFolder(cursor, cwd, cfg), sha, git }) : { red: '', note: '' };
  return { why: red || null, note };
}

/**
 * SELF-REST-1: do the owner's words in the client's session this push runs in let it through? `text`: why not, or what to tell the
 * owner about a push that goes on. A word opens no push that overwrites or deletes something. When the session cannot be read, an
 * ordinary push goes on with uncheckedLine (owner decision 27.12), unless something else holds it (`onlyWord` false, or unreadSays).
 */
function wordSays({ cursor, host }, { env, home, cwd, refs, remote, onlyWord }) {
  const { name, reader } = CHATS[host];
  const no = (why) => ({ ok: false, text: `${why} Without it, push from your own terminal.` });
  try {
    const cfg = require('./queueConfig.js').config();
    if (cfg.configError) return no(`queue.config.json cannot be read, so your word in the ${name} chat is not used.`);
    const git = require('./queueGit.js').makeGit(cwd);
    const session = reader();
    if (session.isAgent?.(env, cwd)) return { ok: false, text: `It comes from a builder, a reviewer, a subagent or a linked worktree, and your word in the ${name} chat is not for those. Push it from your own terminal.` };
    const transcript = session.ownFile({ env, home, cwd });
    if (!chatRead(host, transcript)) {
      const { why, note } = onlyWord ? unreadSays({ cfg, cwd, refs, remote, git, cursor }) : { why: '' };
      return why === null ? { ok: true, text: uncheckedLine(note, host) } : no(`The ${name} session it runs in cannot be read, so nothing shows your word for it${why && `, and ${why}`}.`);
    }
    const said = require('./pushBatch.js').chatLetsPush({ cfg, transcript, folder: path.dirname(cursor), git, refs, to: remote });
    if (!said.ok) return no(`Your newest words in the ${name} chat do not let it through: ${said.why}.`);
    if (refs && !ordinary(refs, git)) return { ok: false, text: `Your word in the ${name} chat does not open this push: ${OVERWRITES}. Push it from your own terminal.` };
    return { ok: true, text: '' };
  } catch (e) {
    return no(`Your word in the ${name} chat could not be checked (${e?.code ?? e?.message ?? 'error'}).`);
  }
}

/**
 * Do push.mode or the owner's words let a push through with a client of CHATS as the host? Not when none is, or when another client
 * is above the push: then neither is looked at, and `text` is ''. Programs that do not show who started the push are no other
 * client. A push that sends nothing (up to date) needs neither.
 * @param {string} marker
 * @param {{ clients: string[] }} above
 * @param {{ refs?: { sha: string, ref: string, was: string }[]|null, remote?: string, env?: object, home?: string, cwd?: string }} [o]
 * @returns {{ ok: boolean, text: string }} text: why not, or with ok a line for the owner ('' when there is nothing to say)
 */
function chatSays(marker, above, { refs = null, remote = '', env = process.env, home, cwd = process.cwd() } = {}) {
  const queues = recordsIn(marker).filter((r) => Object.hasOwn(CHATS, r.host) && above.clients.every((x) => x === r.host));
  // The client whose id the push carries, else the queue that wrote its record last (syncHost).
  const queue = queues.findLast((r) => env[CHATS[r.host].idVar]) ?? queues.at(-1);
  if (!queue) return { ok: false, text: '' };
  if (refs?.length === 0) return { ok: true, text: '' };
  let mode;
  try {
    mode = modeWhy(queue.cursor, { cwd, refs, remote });
  } catch (e) {
    mode = `push.mode could not be checked (${e?.code ?? e?.message ?? 'error'}).`; // error-ignored: the owner's word is needed
  }
  if (mode === null) return { ok: true, text: '' };
  // An unread chat is the host's only when the push shows that it comes from that client.
  const onlyWord = mode === '' && (above.clients.includes(queue.host) || Boolean(env[CHATS[queue.host].idVar]));
  const word = wordSays(queue, { env, home, cwd, refs, remote, onlyWord });
  return word.ok ? word : { ok: false, text: [mode, word.text].filter(Boolean).join(' ') };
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
  const chat = why ? chatSays(marker, above, { refs, remote }) : { ok: true, text: '' };
  const text = chat.ok ? chat.text : [why, chat.text].filter(Boolean).join(' ');
  if (text) console.error(text); // stdout holds ALLOWED and nothing else: the block compares all of it
  if (chat.ok) console.log(ALLOWED);
  else process.exitCode = 1;
}

module.exports = { ALLOWED, refusal, hostIn, baseChecks, uncheckedLine, wordCounts, chatRead };
