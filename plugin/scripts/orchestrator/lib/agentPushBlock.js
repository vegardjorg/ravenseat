// =============================================================
// agentPushBlock.js: a git pre-push hook that stops a push from a track's worktree (owner decision B1, 2026-11-12).
//
// Why: the push guard (lib/pushGuard.js) reads the command text. A push started by something it cannot see (a script the
// agent wrote and ran, a tool that pushes by itself) goes past it (review 2026-11-11, S2). Git runs the pre-push hook for
// every push whatever started it, so a block there does not depend on reading anything.
//
// How it tells a track from everything else: prepare-track writes a marker file (MARKER) into the worktree's own git dir
// (<common>/worktrees/<name>/, `git rev-parse --absolute-git-dir`). The hook stops the push when that file exists. The
// main checkout never has one (prepare-track refuses to run there), so the owner's and the orchestrator's pushes from the
// main checkout go on, and so does a worktree the owner made by hand or one Claude Code made for an interactive session.
// The marker goes away with the worktree (`git worktree remove` deletes that folder).
//
// How it chains to a hook that is already there (husky, lefthook, a plain .git/hooks/pre-push, core.hooksPath): it does
// not replace the file. BLOCK, a few lines of POSIX sh between two marker comments, goes in right after the first line
// of the existing pre-push, which must be a shell script (#!...sh, bash, dash, zsh, ksh). The rest of the file is kept as
// it was and still runs, with the same $0, arguments and stdin (husky's runner finds the user's script by $0). With no
// pre-push it writes a new one: "#!/bin/sh" and BLOCK. A pre-push in another language (node, python) is left alone
// and reported (status 'unsupported'); the text guard still applies there.
//
// Idempotent and removable: install() does nothing when BLOCK is there; remove() takes out exactly BLOCK and deletes a
// file it wrote itself. ensure() installs it (always on since SAFETY-ALWAYS-ON-1: agentPushBlock.enabled false is ignored,
// lib/alwaysOn.js); fill, start and resume run it for the
// hooks folder of the main checkout, and prepare-track for the worktree's own folder when it differs (a relative
// core.hooksPath, as husky sets, points every worktree at its own folder).
//
// The main folder (HOST-PUSH-1): while a client other than Claude Code is the recorded orchestrator, a second marker
// (HOST_MARKER, in the common git dir, written and removed by syncHost when the cursor is written) makes the
// block run lib/hostPush.cjs, which lets a push through from the owner's own terminal, and with Codex as the host also on the
// owner's word in its chat or as push.mode allows. Without that marker the block starts nothing new: the one git call is the
// one it always made.
//
// An earlier version's block (OLD_BLOCKS) is still known: install() puts BLOCK in its place, and hookHash, stripBlock and
// remove() treat it as the block.
//
// The git surface (lib/gitExecSurface.js, lib/gitSurfaceBaseline.js) hashes the hooks folder. hookHash() is what it uses
// for pre-push: the file with exactly the block taken out, and a file that is only "#!/bin/sh" and it counts as no file.
// So installing or removing the block is never a difference from the accepted baseline (no STOP in receive the first
// time), and anything else in the file is still seen: taking out a known, harmless text cannot hide anything.
//
// Limits (the same as for any hook): `git push --no-verify` skips it, and the agent runs as the same OS user, so it can
// delete the marker or the block. It is a second layer under the text guard, not a sandbox. Doctor says when it is not
// installed.
//
// Pure: hookHash, insertBlock, stripBlock, isShellScript. The rest is I/O and never throws. Tested in
// __tests__/agentPushBlock.test.ts and __tests__/gitSurfaceBaseline.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/** The hook file name git runs before a push. */
const HOOK = 'pre-push';
/** The marker file in a track worktree's own git dir. */
const MARKER = 'ravenseat-track';
/** The marker file in the common git dir: another client is the orchestrator's host (its lines: lib/hostPush.cjs). */
const HOST_MARKER = 'ravenseat-host';
/** The first and last line of the block. */
const BEGIN = '# >>> ravenseat agent push block (agentPushBlock in queue.config.json). Do not edit between these lines.';
const END = '# <<< ravenseat agent push block';
/** The stop for a track's worktree. Part of OLD_BLOCKS too: never change it here, write a new one. */
const TRACK_STOP = [
  '  echo "push stopped: this is a queue track\'s worktree, and queue agents never push. The orchestrator merges the branch and pushes the base in batches (agentPushBlock)." >&2',
  '  exit 1',
  'fi',
];
/**
 * The blocks earlier versions wrote, exact text, newest first. The git surface, install and remove recognise them, so a
 * project needs no `ravenseat surface accept` after an update. Never change or drop one: a project may still have it.
 */
const OLD_BLOCKS = Object.freeze([
  [
    BEGIN,
    'ravenseat_git="$(git rev-parse --absolute-git-dir 2>/dev/null)" || ravenseat_git=',
    'if [ -f "$ravenseat_git/ravenseat-track" ]; then',
    ...TRACK_STOP,
    'ravenseat_host="$ravenseat_git/ravenseat-host"',
    'if [ -f "$ravenseat_git/commondir" ]; then ravenseat_host="$ravenseat_git/../../ravenseat-host"; fi',
    'if [ -e "$ravenseat_host" ]; then',
    '  ravenseat_check=',
    '  read -r ravenseat_check < "$ravenseat_host" || :',
    '  if [ "$(node "$ravenseat_check" "$ravenseat_host" </dev/null)" != "ravenseat: push allowed" ]; then',
    '    echo "push stopped: a client other than Claude Code is the recorded orchestrator, so a push goes only from your own terminal (agentPushBlock). No reason above means the check could not run: ravenseat orchestrator pulse sets it up again." >&2',
    '    exit 1',
    '  fi',
    'fi',
    END,
    '',
  ].join('\n'),
  [BEGIN, 'if [ -f "$(git rev-parse --absolute-git-dir 2>/dev/null)/ravenseat-track" ]; then', ...TRACK_STOP, END, ''].join('\n'),
]);
/**
 * The block, with its own line ending. Static text: the git surface recognises exactly this. When you change it, put the
 * old text in OLD_BLOCKS, else it shows as a hook change in every project that has it.
 * It goes into the user's own script, so: nothing that ends the script under `sh -eu`, and variable names of its own. Only
 * while another client is the host is stdin read, since the check asks what is pushed (hostPush.cjs), and the refs git sent are
 * then put back for their part. A linked worktree's git dir has a commondir file and lies two folders under the common one.
 */
const BLOCK = [
  BEGIN,
  'ravenseat_git="$(git rev-parse --absolute-git-dir 2>/dev/null)" || ravenseat_git=',
  'if [ -f "$ravenseat_git/ravenseat-track" ]; then',
  ...TRACK_STOP,
  'ravenseat_host="$ravenseat_git/ravenseat-host"',
  'if [ -f "$ravenseat_git/commondir" ]; then ravenseat_host="$ravenseat_git/../../ravenseat-host"; fi',
  'if [ -e "$ravenseat_host" ]; then',
  '  ravenseat_check=',
  '  read -r ravenseat_check < "$ravenseat_host" || :',
  '  ravenseat_refs="$(cat)" || ravenseat_refs=unread',
  '  if [ "$(printf \'%s\\n\' "$ravenseat_refs" | node "$ravenseat_check" "$ravenseat_host" "${1:-}")" != "ravenseat: push allowed" ]; then',
  '    echo "push stopped: a client other than Claude Code is the recorded orchestrator, so a push goes from your own terminal, and with Codex also on your word in its chat or as push.mode allows (agentPushBlock). No reason above means the check could not run: ravenseat orchestrator pulse sets it up again." >&2',
  '    exit 1',
  '  fi',
  '  if [ -n "$ravenseat_refs" ]; then',
  '    exec <<RAVENSEAT_REFS',
  '$ravenseat_refs',
  'RAVENSEAT_REFS',
  '  else',
  '    exec </dev/null',
  '  fi',
  'fi',
  END,
  '',
].join('\n');
/** Every block text this version knows. */
const KNOWN = Object.freeze([BLOCK, ...OLD_BLOCKS]);
/** The first line of a pre-push the block wrote itself. */
const SHEBANG = '#!/bin/sh';
const FRESH = `${SHEBANG}\n${BLOCK}`;

/** Is the text a shell script (a #! line naming sh, bash, dash, zsh or ksh)? Pure. */
function isShellScript(text) {
  const first = String(text ?? '').split(/\r?\n/, 1)[0];
  return /^#!\s*\S*?(?:\/|\benv\s+(?:-\S+\s+)*)(?:sh|bash|dash|zsh|ksh)\b/.test(first);
}

const hasBlock = (text) => KNOWN.some((b) => text.includes(b));

/** The text with exactly the block taken out (the first of each known version), or the text itself. Pure. */
function stripBlock(text) {
  return KNOWN.reduce((s, b) => s.replace(b, ''), String(text ?? ''));
}

/**
 * The text with BLOCK in it: in the place of an earlier version's block, else after the first line of a shell script;
 * null when it is not a shell script. Pure.
 */
function insertBlock(text) {
  let s = String(text ?? '');
  // The replacement is a function: BLOCK holds "$", which replace() gives a meaning in a text.
  for (const old of OLD_BLOCKS) s = s.replace(old, () => (s.includes(BLOCK) ? '' : BLOCK));
  if (s.includes(BLOCK)) return s;
  if (!isShellScript(s)) return null;
  const nl = s.indexOf('\n');
  if (nl < 0) return `${s}\n${BLOCK}`;
  return s.slice(0, nl + 1) + BLOCK + s.slice(nl + 1);
}

/**
 * The hash the git surface keeps for a pre-push file (lib/gitExecSurface.js hookFiles): `armed` ('x' or '-') and the
 * sha256 of the content without the block; null when the file is only what install() writes into an empty place (it counts
 * as no file). Pure.
 * @param {Buffer|string} content
 * @param {string} armed
 */
function hookHash(content, armed) {
  const text = Buffer.isBuffer(content) ? content.toString('utf8') : String(content);
  if (!hasBlock(text)) return `${armed}${crypto.createHash('sha256').update(content).digest('hex')}`;
  const rest = stripBlock(text);
  if (rest === `${SHEBANG}\n`) return null;
  return `${armed}${crypto.createHash('sha256').update(rest).digest('hex')}`;
}

// ---- I/O -------------------------------------------------------------------------------------------------------

/** git in `cwd`: trimmed stdout, or null. */
function gitOut(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The hooks folder git uses for `cwd` (it follows core.hooksPath, relative to the worktree), or null. */
function hooksDirFor(cwd) {
  const p = gitOut(cwd, ['rev-parse', '--git-path', 'hooks']);
  return p == null ? null : path.resolve(cwd, p);
}

/**
 * What is in a hooks folder: 'installed' | 'outdated' (an earlier version's block; install replaces it) | 'missing' (no
 * block yet; install can add it) | 'unsupported'.
 */
function status(dir) {
  let text = null;
  try {
    text = fs.readFileSync(path.join(dir, HOOK), 'utf8');
  } catch {
    return 'missing';
  }
  if (OLD_BLOCKS.some((b) => text.includes(b))) return 'outdated';
  if (text.includes(BLOCK)) return 'installed';
  return isShellScript(text) ? 'missing' : 'unsupported';
}

/**
 * Puts the block into dir/pre-push, in the place of an earlier version's. @returns 'installed' (written now) | 'present'
 * (already there) | 'unsupported' (a pre-push that is not a shell script; left alone) | 'error'.
 */
function install(dir) {
  const file = path.join(dir, HOOK);
  try {
    let text = null;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      text = null;
    }
    if (text == null) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, FRESH);
      fs.chmodSync(file, 0o755);
      return 'installed';
    }
    const next = insertBlock(text);
    if (next == null) return 'unsupported';
    if (next === text) return 'present';
    fs.writeFileSync(file, next); // keeps the file's mode
    return 'installed';
  } catch {
    return 'error';
  }
}

/** Takes the block out of dir/pre-push. @returns 'removed' | 'absent' | 'error'. A file install() wrote is deleted. */
function remove(dir) {
  const file = path.join(dir, HOOK);
  try {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return 'absent';
    }
    if (!hasBlock(text)) return 'absent';
    const rest = stripBlock(text);
    if (rest === `${SHEBANG}\n`) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, rest);
    return 'removed';
  } catch {
    return 'error';
  }
}

/**
 * Is agentPushBlock on in this config? Always (SAFETY-ALWAYS-ON-1, owner 14.12): a config that still sets
 * agentPushBlock.enabled false keeps loading, the block is installed all the same and doctor names the key
 * (lib/alwaysOn.js infoLine).
 */
const enabledIn = () => true;

/**
 * install() for the hooks folder git uses in `cwd` (always on, enabledIn; the config is not read). Never throws.
 * @returns {{ dir: string|null, result: string }}
 */
function ensure(cwd) {
  const dir = hooksDirFor(cwd);
  if (!dir) return { dir: null, result: 'error' };
  return { dir, result: install(dir) };
}

/** The cursors the marker names, one per queue; [] when there is no marker, null when it cannot be read. */
function cursorsIn(marker) {
  try {
    return fs.readFileSync(marker, 'utf8').split(/\r?\n/).slice(1).filter(Boolean);
  } catch (e) {
    return e?.code === 'ENOENT' ? [] : null;
  }
}

/**
 * The host a cursor holds the stop for, or null. A cursor that is gone (its queue stopped, or a temp queue was deleted) or
 * records Claude Code holds nothing; one that cannot be read does.
 */
function heldBy(cursor, claude) {
  try {
    const host = require('./stateFile.js').parseJson(fs.readFileSync(cursor, 'utf8'))?.host;
    return host === claude ? null : typeof host === 'string' && host ? host : UNREAD;
  } catch (e) {
    return e?.code === 'ENOENT' ? null : UNREAD;
  }
}
const UNREAD = 'a client that cannot be read';

/**
 * When the cursor is written (cli/orchestrator.mjs, the pulse; cli/context.mjs pulseCursor, fill, start and the like): for
 * a host other than Claude Code, writes HOST_MARKER and installs the block, so git refuses a push that hostPush.cjs does not
 * let through; for Claude Code, takes the marker away. The marker is in the common git dir, not next to the
 * hook: core.hooksPath can name one folder per worktree, and the git surface hashes the hooks folder. Never throws.
 *
 * One marker serves every queue of the repo (a temp queue has its own QUEUE_FOLDER), with one line per queue that records
 * another client. A queue adds and takes away its own line, and a line that holds nothing any more (heldBy) goes with it; a
 * marker that cannot be read is left as it is. The file is taken away only when no other queue holds it, and Claude Code or
 * the owner's own terminal is above the command: a caller nobody can place can be recorded as Claude Code too, when no other
 * client was this queue's last host (lib/clients/index.js claimRefusal). Two queues that write at the same moment can lose a line; the next pulse of that queue adds it again.
 * @param {string} cwd the main checkout
 * @param {string} host the host the takeover recorded
 * @param {string} cursorFile the orchestrator cursor (hostPush.cjs reads the host there)
 * @param {{ above?: () => { clients: string[], complete: boolean } }} [o] above: the programs above this command (default:
 *   the machine's process list, read only when there is a marker to take away; tests)
 * @returns {string|null} a WARNING line when the stop is not in place, or stays while Claude Code is the host; else null
 */
function syncHost(cwd, host, cursorFile, { above = null } = {}) {
  const common = gitOut(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const marker = common && path.join(common, HOST_MARKER);
  const claude = require('./clients/index.js').clientIds()[0];
  const own = path.resolve(cursorFile);
  const isOwn = (cursor) => path.relative(own, path.resolve(cursor)) === '';
  const named = marker ? cursorsIn(marker) : [];
  const others = named
    ? named.filter((cursor) => !isOwn(cursor)).map((cursor) => ({ cursor, host: heldBy(cursor, claude) })).filter((x) => x.host)
    : [{ cursor: marker, host: UNREAD }];
  const write = (cursors) => {
    if (named) fs.writeFileSync(marker, [path.join(__dirname, 'hostPush.cjs').replace(/\\/g, '/'), ...cursors, ''].join('\n'));
  };
  if (host === claude) {
    if (!marker || !fs.existsSync(marker)) return null;
    if (others.length) {
      try {
        write(others.map((x) => x.cursor));
      } catch {
        // error-ignored: this queue's line stays, and holds nothing now that its cursor records Claude Code
      }
      const who = others.map((x) => `${x.cursor} records ${x.host}`).join(', ');
      return `WARNING: pushes from this repo are still checked, since another queue of it has another client as its orchestrator: ${who}. A Claude Code pulse in that queue ends the check.`;
    }
    const HP = require('./hostProcess.js');
    const by = above ? above() : HP.programsAbove(HP.readProcesses());
    if (by.clients.some((x) => x !== claude) || !(by.clients.length || by.complete))
      return `WARNING: pushes from this repo are still checked: the programs above this command do not show Claude Code or your own terminal. Run "ravenseat orchestrator pulse" from Claude Code or an ordinary terminal window. Only the owner deletes ${marker}, never an agent.`;
    try {
      fs.rmSync(marker, { force: true });
      return null;
    } catch (e) {
      return `WARNING: could not remove ${marker} (${e.message}), so every push is still checked. Only the owner deletes the file, never an agent.`;
    }
  }
  const no = (why) => `WARNING: git does not stop a push from this folder while "${host}" is the orchestrator: ${why}.`;
  if (!marker) return no('git cannot say where its folder is');
  try {
    write([...others.map((x) => x.cursor), own]);
  } catch (e) {
    return no(`could not write ${marker} (${e.message})`);
  }
  const { dir, result } = ensure(cwd);
  if (result === 'unsupported') return no(`${path.join(dir, HOOK)} is not a shell script`);
  return result === 'error' ? no(`could not write ${HOOK} in ${dir ?? 'the hooks folder'}`) : null;
}

/**
 * For prepare-track in a track worktree: writes the marker and, when the worktree's hooks folder is not the main
 * checkout's (a relative core.hooksPath), installs the block there too. A folder inside the worktree that git tracks is
 * left alone (the block would become part of the track's change); one that does not exist yet is created with a
 * .gitignore of "*", as husky does for its own. Never throws.
 * @returns {{ marker: boolean, dir: string|null, result: string }}  result also 'tracked' or 'not-ignored' (left alone)
 */
function prepareWorktree(worktree, mainCheckout) {
  let marker = false;
  const gitDir = gitOut(worktree, ['rev-parse', '--absolute-git-dir']);
  const common = gitOut(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  try {
    // Only in a linked worktree: its git dir is not the common one.
    if (gitDir && common && path.resolve(gitDir) !== path.resolve(common)) {
      fs.writeFileSync(path.join(gitDir, MARKER), 'This worktree belongs to a queue track (written by prepare-track).\n');
      marker = true;
    }
  } catch {
    marker = false;
  }
  const own = hooksDirFor(worktree);
  const shared = mainCheckout ? hooksDirFor(mainCheckout) : null;
  const same = (a, b) => {
    try {
      return fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase();
    } catch {
      return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    }
  };
  if (!own || (shared && same(own, shared))) return { marker, dir: own, result: 'shared' };
  const rel = path.relative(worktree, own);
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  if (inside) {
    if (!fs.existsSync(own)) {
      try {
        fs.mkdirSync(own, { recursive: true });
        fs.writeFileSync(path.join(own, '.gitignore'), '*\n');
      } catch {
        return { marker, dir: own, result: 'error' };
      }
    } else {
      const tracked = gitOut(worktree, ['ls-files', '--', rel.split(path.sep).join('/')]);
      if (tracked) return { marker, dir: own, result: 'tracked' };
      const ignored = spawnSync('git', ['-C', worktree, 'check-ignore', '-q', '--', path.join(rel, HOOK).split(path.sep).join('/')], {
        windowsHide: true,
      });
      if (ignored.status !== 0) return { marker, dir: own, result: 'not-ignored' };
    }
  }
  return { marker, dir: own, result: install(own) };
}

/**
 * The doctor row for the hook in the main checkout's hooks folder (the setting itself is in the settings row).
 * @returns {{ status: 'OK'|'INFO'|'WARN', message: string, fix: string|null }}
 */
function doctorRow(mainCheckout, _k, cli = 'ravenseat') {
  const dir = hooksDirFor(mainCheckout);
  if (!dir) return { status: 'INFO', message: 'agent push block: git cannot say where the hooks folder is', fix: null };
  const s = status(dir);
  if (s === 'installed') return { status: 'OK', message: `agent push block installed in ${path.join(dir, HOOK)}`, fix: null };
  if (s === 'unsupported')
    return {
      status: 'WARN',
      message: `agent push block cannot be installed: ${path.join(dir, HOOK)} is not a shell script, so agents can push from git itself when the text guard does not see the command`,
      fix: `make it a shell script that starts the other program, then run ${cli} fill or start`,
    };
  const message = s === 'outdated' ? 'agent push block is from an earlier version' : 'agent push block not installed yet';
  return { status: 'INFO', message, fix: `the next ${cli} fill, start or resume installs it` };
}

module.exports = {
  HOOK,
  MARKER,
  HOST_MARKER,
  BLOCK,
  OLD_BLOCKS,
  isShellScript,
  stripBlock,
  insertBlock,
  hookHash,
  hooksDirFor,
  status,
  install,
  remove,
  enabledIn,
  ensure,
  syncHost,
  prepareWorktree,
  doctorRow,
};
