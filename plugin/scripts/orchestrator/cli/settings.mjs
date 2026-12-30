// =============================================================
// cli/settings.mjs: `ravenseat settings`, every setting from the registry (lib/settingsRegistry.js) grouped in its
// category, and `ravenseat settings set`, the one writer for a setting (plans/innstillinger-vurdering-2026-11-12.md).
//   ravenseat settings [<category>] [--advanced] [--all] [--changed] [--json]
//        Read only. Basic rows first; --advanced adds the advanced ones, marked [advanced]. In lite, a full-only row is
//        left out and counted ("+ 2 full mode only (--all)"); --all shows it with the reason. --changed lists only what
//        differs from the default. The first line names the weakened guards.
//   ravenseat settings <key> | <key prefix>
//        Read only (finding M1). An exact key shows that row in full (lib/settingsView.js detailLines): value and where
//        it comes from, the defaults in lite and full, the values, the explanation, what it protects against, what it
//        needs, whether a value weakens a guard and how to change it. The start of a key (`learning.`) lists those rows.
//        An unknown name names the nearest keys and exits 1. A category name still lists its category.
//   ravenseat settings set <key> <value> [--i-understand --by owner]
//        Writes one row with edit "set" to the file its store names: queue.config.json (the project's; the file keeps its
//        form, lib/settingsView.js setJsonText) or queue.json (one person's, under the queue lock). A value that weakens
//        a guard (the row's `weakens`, and weaker than the value now) is written with one WARNING line (SEC-EASE-1);
//        only with approvals.ask on does it need --i-understand --by owner: without them the
//        warning texts are printed, nothing is written and the exit code is 1. A written weakening adds a
//        "setting-weakened" row goes to the time log (key, old and new value, who). A stronger value needs no flag.
//        push.mode towards automatic (threshold, per-merge) always needs --by owner --owner-said "<their line>" (one line
//        in place of a word per push; lib/setupPresets.js pushModeRefusal); the row keeps the line. Towards owner: none.
//        merge.deliver pull-request needs the same line (lib/pullRequest.js ownerLineRefusal); back to local: none.
//        --via <word> (advise, from /ravenseat:tune) adds a "setting-changed" row with via to the time log when the
//        value changed.
//        A permissions.* key (PERM-6) also syncs the managed rules in .claude/settings.local.json in the same call
//        (setup.mjs syncPermissions); a sync error puts the switch back and exits 1. Before `setup --settings` ever
//        ran, the switch is saved and no file is written. Turning one on from the main session asks (lib/approvalAsk.js
//        rule permission-grant).
//   ravenseat settings advise [--json]
//        Read only (ST-1). The rows whose value differs from their advice for this machine and project
//        (lib/settingsAdvise.js), each with "Recommend: X, because Y" and the exact command. Writes no file.
//   ravenseat settings prune [--yes]
//        SETTINGS-HIDE-1. The internal keys (not in lib/settingsRegistry.js CORE) queue.config.json still sets, each with
//        its value and the default that applies once it is gone; --yes removes them, keeping the rest of the file as
//        written. Refused with --yes from inside a track worktree, like set.
// Only the public rows (CORE) are listed by `settings`, a key prefix, the "did you mean" and `advise`; an internal row
// is still shown in full by its exact key, and `set` still writes it.
// Like the other owner commands (cli/surface.mjs, cli/unlock.mjs): `set` is refused from inside a track worktree whatever
// the flags say, and the push guard denies queue agents its writing forms, set, reset and unset (lib/pushGuard.js
// AGENT_QUEUE_COMMANDS; --by owner is denied by itself). Without that refusal an agent could write the main tree's
// queue.config.json (config() finds the main tree from a worktree too) and switch off its own guard.
// The older commands that write a registry value (proposals auto, limit, cloud set, mode, init --lite) call the same
// guardWeakening and logWeakened below, so a weakening needs the same flags whichever command writes it.
//
// Used by: queue.mjs (and the board's /api/setting). Tested in: __tests__/settingsCli.test.ts.
// =============================================================

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { a, CLI, CONFIG, die, edit, FILE, FOLDER, GIT_ROOT, KK, PREFIX, read, require, TIME_LOG } from './context.mjs';
import { applyCommunicationMode, gitWouldCommit, syncPermissions } from '../setup.mjs';

/**
 * The line after queue.config.json was written: "remember to commit" only when git tracks or would track the file
 * (finding #20, setup.mjs gitWouldCommit). Used by `settings set` and `mode`.
 * @param {string} file the config file that was written
 */
export function configSavedLine(file) {
  let committable = true;
  try {
    committable = gitWouldCommit(path.dirname(file), path.basename(file));
  } catch {
    committable = true; // git could not be asked: the old reminder
  }
  return require('./lib/settingsView.js').configSavedText(committable);
}

const R = () => require('./lib/settingsRegistry.js');
const SV = () => require('./lib/settingsView.js');
const PR = () => require('./lib/queueProposals.js');

const USAGE = `${CLI} settings [<category>|<key>|<key prefix>] [--advanced] [--all] [--changed] [--json] | ${CLI} settings advise [--json] | ${CLI} settings prune [--yes] | ${CLI} settings set <key> <value> [--i-understand --by owner] [--via advise]`;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The track branch the cwd is on, or null (the same question cli/surface.mjs and cli/unlock.mjs ask; also cli/checks.mjs
 * turn-on). B7-SETTINGS-PRUNE-PERMS (audit 2.7): a linked worktree counts too, whatever its branch (a detached HEAD, an
 * agent's worktree-agent-* branch), named as "<branch> in a linked worktree" (lib/projectRoot.js gitTree).
 */
export function trackBranchHere() {
  try {
    const branch = execFileSync('git', ['-C', process.cwd(), 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
    if (branch.startsWith(PREFIX) && branch.length > PREFIX.length) return branch;
    const PRT = require('./lib/projectRoot.js');
    const here = PRT.gitTree(process.cwd());
    if (here && !PRT.samePath(here.top, here.main)) return `${branch === 'HEAD' ? 'detached HEAD' : branch} in a linked worktree`;
    return null;
  } catch {
    return null; // Not a git tree: not a track worktree either.
  }
}

/** Writes queue.config.json through a tmp file and a rename (lib/store/fileBackend.js writeText): never half a file. */
function writeConfigAtomic(file, text) {
  require('./lib/store/fileBackend.js').writeText(file, text, { mkdir: false });
}

/** The queue for reading; a queue that does not exist yet reads as empty (the settings still show). */
function queueOrEmpty() {
  return fs.existsSync(FILE) ? read() : { tasks: [] };
}

/** queue.config.json as written (not resolved), so `settings <key>` can say whether the file sets the value. */
function ownConfig() {
  return KK.readConfigFile(KK.configFile()).own;
}

function showSettings() {
  const flags = new Set(a.slice(1).filter((x) => x.startsWith('--')));
  const category = a.slice(1).find((x) => !x.startsWith('--')) ?? null;
  const queue = queueOrEmpty();
  // One setting in full (finding M1): an exact key, without case. No category id is a key, so a category keeps its list.
  // rowFor also knows the rows made on request (models.<agent>, models.byClass.<class>), which SETTINGS does not list.
  const exact = category ? (R().SETTINGS.find((r) => r.key.toLowerCase() === category.toLowerCase()) ?? R().rowFor(category)) : null;
  if (exact) {
    const lines = SV().detailLines(exact.key, { config: CONFIG, queue, own: ownConfig(), cli: CLI });
    if (flags.has('--json')) console.log(JSON.stringify({ key: exact.key, lines }, null, 2));
    else console.log(lines.join('\n'));
    return;
  }
  // SETTINGS-HIDE-1: only the public rows are listed (lib/settingsRegistry.js CORE); an internal one is still shown in
  // full by its exact key above, and a weakened one is still named on the first line.
  const view = SV().settingsView({ config: CONFIG, queue, migrations: !!CONFIG.migrations?.folder, publicOnly: true });
  if (flags.has('--json')) {
    console.log(JSON.stringify(view, null, 2));
    return;
  }
  const wanted = category?.toLowerCase();
  const isCategory = !!wanted && view.categories.some((c) => c.id === wanted || c.title.toLowerCase().startsWith(wanted));
  const getKey = a.slice(1).filter((x) => !x.startsWith('--'))[1];
  if (category === 'get' && getKey) die(`There is no "settings get": use ${CLI} settings ${getKey} (one setting in full).`);
  if (category && !isCategory) {
    // The start of a key (`settings learning.`) lists those rows; anything else names the nearest keys and exits 1.
    if (SV().matchKeys(category, R().PUBLIC_SETTINGS).length) {
      console.log(SV().matchLines(view, category, { cli: CLI }).join('\n'));
      return;
    }
    const near = SV().suggestKeys(category, { rows: R().PUBLIC_SETTINGS });
    die(
      `No setting or category "${category}".` +
        (near.length ? ` Did you mean ${near.join(', ')}?` : '') +
        ` The categories: ${view.categories.map((c) => c.id).join(', ')}. Every key: ${CLI} settings --all.`,
    );
  }
  const lines = SV().cliLines(view, {
    cli: CLI,
    advanced: flags.has('--advanced'),
    all: flags.has('--all'),
    changed: flags.has('--changed'),
    category,
  });
  if (category && lines.length === 1) die(lines[0]);
  console.log(lines.join('\n'));
}

/**
 * Appends the setting-weakened row; a failure stops the change (every weakening is logged, or none is made). `said`: the
 * owner's line the change was made on (push.mode, merge.deliver).
 */
export function logWeakened(row, from, to, by, said = null) {
  try {
    // Through the monthly rotation (lib/timeLogArchive.js); an append error still stops the change.
    require('./lib/timeLogArchive.js').appendText(
      TIME_LOG,
      `${JSON.stringify({ time: new Date().toISOString(), event: 'setting-weakened', key: row.key, from, to, by, store: row.store, ...(said ? { said } : {}) })}\n`,
    );
  } catch (e) {
    die(`could not write the setting-weakened row to ${TIME_LOG} (${e.message}). Nothing was changed.`);
  }
}

/**
 * The one weakening rule, for `settings set` and for every older command that writes a registry value with `weakens`
 * (proposals auto, limit, cloud set, mode, init --lite). `key` is the registry key and `value` the new value. `now` is the value before;
 * left out, it is read from the configuration and `queue` (pass the queue read under the lock).
 * Returns { weak, by, row, now }: weak is true when the change weakens a guard and the owner confirmed it; the caller then
 * logs it with logWeakened(row, now, value, by) before it writes. A weakening without --i-understand --by owner prints the warning texts and
 * exits 1; a weakening from a track worktree exits 1 whatever the flags say. A key without a registry row, or without
 * `weakens`, never weakens. `confirmed`: the caller already has the owner's yes (push.mode's line). `confirmWith` is the command the warning tells the owner to run (without the flags).
 */
export function guardWeakening(key, value, { now, queue = {}, raw = String(value), confirmWith = null, oneLine = false, confirmed = false } = {}) {
  const by = a.includes('--by') ? String(a[a.indexOf('--by') + 1] ?? '').trim() : 'ravenseat';
  const row = R().rowFor(key);
  if (!row?.weakens) return { weak: false, by, row, now };
  const before = now === undefined ? SV().valueOf(row, { config: CONFIG, queue }) : now;
  const standard = SV().standardOf(row, { config: CONFIG, mode: CONFIG.mode === 'lite' ? 'lite' : 'full' });
  if (!SV().needsConfirm(row, value, { now: before, standard })) return { weak: false, by, row, now: before };
  const track = trackBranchHere();
  if (track)
    die(`this weakens a guard (${key}) and cannot be done from inside a track worktree (branch ${track}); ask the owner (ravenseat question). Nothing was changed.`);
  if (confirmed || (a.includes('--i-understand') && by === 'owner')) return { weak: true, by, row, now: before };
  // SEC-EASE-1 (owner 17.12): settings set (oneLine) writes a weakening with one warning line unless approvals.ask is on.
  if (oneLine && !SV().weakenNeedsFlag(CONFIG)) {
    console.log(SV().weakenWarningLine(row, SV().valueText(row, value)));
    return { weak: true, by, row, now: before };
  }
  die(SV().warningLines(row, SV().valueText(row, value), { cli: CLI, raw, confirmWith }).join('\n'));
  return { weak: false, by, row, now: before };
}

/** Writes a queue.json row under the lock, in the form the queue reads it. */
function setQueueValue(queue, row, value) {
  const k = row.key;
  if (k.startsWith('limits.')) queue.limits = { ...(queue.limits ?? {}), [k.slice('limits.'.length)]: value };
  else if (k === 'checksPanel.mode') queue.checksPanel = { ...(queue.checksPanel ?? {}), mode: value ? 'on' : 'off' };
  else if (k === 'checksPanel.marker') queue.checksPanel = { ...(queue.checksPanel ?? {}), marker: !!value };
  else if (k.startsWith('proposals.autoAccept.')) {
    const field = k.slice('proposals.autoAccept.'.length);
    const error = PR().rulesError({ [field]: value });
    if (error.length) die(`Nothing changed: ${error.join('; ')}`);
    const own = isObject(queue.proposals?.autoAccept) ? queue.proposals.autoAccept : {};
    queue.proposals = { ...(queue.proposals ?? {}), autoAccept: { ...own, [field]: value } };
  } else Object.assign(queue, SV().setPath(queue, SV().pathOf(k), value));
}

/**
 * EM-2: the writing style follows its setting at once: the project's CLAUDE.queue.md gets the mode's style lines
 * (setup.mjs applyCommunicationMode, lib/projectFiles.js applyMode). One line when it changed the file.
 */
function styleLines(mode) {
  const r = applyCommunicationMode(GIT_ROOT, mode);
  if (r.result === 'written') console.log(`${r.file}: writing-style lines set to ${mode} (commit it with your other changes).`);
  else if (r.result === 'error') console.log(`${r.file}: could not update the writing-style lines; see ${CLI} doctor.`);
}

// ---- PERM-6: a permissions.* switch syncs the managed rules at once ---------------------------------------------
//
// Why (plans/orchestrator-permissions-2026-12-07.md section 8): a switch that says off while its rule is still in
// .claude/settings.local.json is a lie in the CLI and on the board. So after a successful set of a permissions.* key
// the rules are written in the same call (setup.mjs syncPermissions, lib/permissionSync.js sync). A sync error puts the
// switch back as queue.json had it (set, or not set at all), exits 1 and names the reason. Before the owner ever ran
// `setup --settings` (no record of managed rules in the data folder) no file is written: the switch is saved and the
// line says to run setup once, which applies it (no hook or command writes Claude Code's settings by itself first).

/** The field of a Permission prompts key (`permissions.queueWork` gives `queueWork`), or null for any other key. */
function permissionField(key) {
  return /^permissions\.[A-Za-z]\w*$/.test(key) ? key.slice('permissions.'.length) : null;
}

/** What queue.json itself holds for the switch: { had, value }, so a failed sync can put exactly that back. */
function ownSwitch(queue, field) {
  const own = isObject(queue.permissions) ? queue.permissions : null;
  return own && Object.hasOwn(own, field) ? { had: true, value: own[field] } : { had: false, value: undefined };
}

/**
 * Puts the switch back as it was in queue.json (under the queue lock); a permissions object left empty goes. Only when
 * queue.json still holds the value this call set: a change made in between (another session, the board) is kept.
 * Returns true when it put the switch back.
 */
function putBack(field, before, set) {
  return edit((queue) => {
    const cur = ownSwitch(queue, field);
    if (!cur.had || JSON.stringify(cur.value) !== JSON.stringify(set)) return false;
    const own = isObject(queue.permissions) ? { ...queue.permissions } : {};
    if (before?.had) own[field] = before.value;
    else delete own[field];
    if (Object.keys(own).length) queue.permissions = own;
    else delete queue.permissions;
    return true;
  });
}

/** The sync after a permissions.* set; see the section comment. */
function syncPermissionRules(row, field, before, set) {
  const PS = require('./lib/permissionSync.js');
  const head = `permissions (${PS.FILE_REL})`;
  if (!fs.existsSync(PS.recordFile(FOLDER))) {
    console.log(`${head}: not written; Ravenseat writes its permission rules only after you ran ${CLI} setup --settings once, which then applies this switch.`);
    return;
  }
  let out;
  try {
    out = syncPermissions(GIT_ROOT, { dataDir: FOLDER, config: CONFIG });
  } catch (e) {
    out = { ok: false, wrote: false, error: e?.message ?? String(e) };
  }
  if (out.ok) {
    for (const line of out.lines ?? []) console.log(line);
    return;
  }
  let back = 'the switch was put back';
  try {
    if (!putBack(field, before, set)) back = 'the switch was changed again in the meantime, so it was left as it is now';
    // A rules file already written (only the record write failed): bring it in line with the switch again.
    else if (out.wrote && !syncPermissions(GIT_ROOT, { dataDir: FOLDER, config: CONFIG }).ok)
      back += `, but the rules still follow the new value; run ${CLI} setup --settings`;
  } catch (e) {
    back = `the switch could not be put back (${e?.message ?? e}); set it again`;
  }
  die(`${row.key}: the permission rules could not be synced (${out.error}); ${back}.`);
}

function setSetting() {
  const [, , key, typed] = a;
  let raw = typed;
  if (key == null || raw == null || key.startsWith('--') || raw.startsWith('--')) die(`Use: ${CLI} settings set <key> <value>`);
  // Refused from a track worktree before anything is read: an agent never changes its own guards.
  const track = trackBranchHere();
  if (track)
    die(`${CLI} settings set cannot be run from inside a track worktree (branch ${track}); ask the owner (ravenseat question). Nothing was changed.`);
  const row = R().rowFor(key);
  // The program of an agent the user added: like the word below, no session can pick it here.
  if (!row && /^clients\..+\.acp$/.test(key)) die(`${key} is changed on the board (Settings, Other clients) or in queue.config.json by hand. Nothing was changed.`);
  if (!row) die(`unknown setting ${key}. See ${CLI} settings --all.`);
  // The word that stands for the owner's yes: no flag lets a session pick it (queue-board/api/settings.mjs saves it).
  if (row.key === require('./lib/ownerOverride.js').KEY) die(`${row.key} is changed on the board only (Settings). Nothing was changed.`);
  raw = SV().choiceAlias(row, raw);
  // SAFETY-ALWAYS-ON-1 (owner 14.12): six guards are always on in the code and their rows are read only, so any value
  // would be a dead switch. Refused before the parse and the weakening confirm (also with --i-understand --by owner),
  // with the reason, not the generic read-only line.
  const alwaysOn = require('./lib/alwaysOn.js').refusal(row.key, CLI);
  if (alwaysOn) die(alwaysOn);
  const by = a.includes('--by') ? String(a[a.indexOf('--by') + 1] ?? '').trim() : 'ravenseat';
  const via = viaOf();

  if (row.store === 'queue') {
    const field = permissionField(row.key);
    let before = null;
    const done = edit((queue) => {
      const p = SV().parseValue(row, raw, { limits: queue.limits });
      if ('error' in p) die(p.error);
      const now = SV().valueOf(row, { config: CONFIG, queue });
      if (guardWeakening(row.key, p.value, { now, raw, oneLine: true }).weak) logWeakened(row, now, p.value, by);
      if (field) before = ownSwitch(queue, field);
      setQueueValue(queue, row, p.value);
      if (via && JSON.stringify(now) !== JSON.stringify(p.value)) logChanged(row, now, p.value, by, via);
      return p.value;
    });
    console.log(`${key} = ${SV().valueText(row, done)} (${SV().STORE_TEXT.queue}).`);
    // PERM-6: a Permission prompts switch changes the rules in the same call (the board's POST /api/setting runs this
    // command too). Every permissions.* row is stored in queue.json (lib/settings/permissions.js), so only this branch.
    if (field) syncPermissionRules(row, field, before, done);
    return;
  }

  const now = SV().valueOf(row, { config: CONFIG, queue: {} });
  const p = SV().parseValue(row, raw, { now });
  if ('error' in p) die(p.error);
  // PUSH-AUTO-SETUP-1: push.mode towards automatic needs the owner's line on this very call (never one a parent call left
  // in the environment). It confirms the weakening too, so the owner is asked once.
  // PR-FLOW-1: turning merge.deliver pull-request on needs it too, for the same reason.
  const PRF = require('./lib/pullRequest.js');
  const sends = row.key === 'push.mode' || row.key === PRF.KEY;
  const said = sends ? require('./lib/approvalAsk.js').ownerSaidSplit(process.argv.slice(2)).said : null;
  // PR-FLOW-1: a base pushed by itself and a pull request per task do not go together, and the second needs GitHub. Said
  // first: the owner is not asked for a line on a change that can not be made.
  if (sends) {
    const repo = require('./lib/issueLink.js').originRepo(require('./lib/repoVisibility.js').remoteUrlOf(GIT_ROOT, CONFIG.remote || 'origin'));
    const no = PRF.settingRefusal({ key: row.key, value: p.value, cfg: CONFIG, repo, cli: CLI });
    if (no) die(no);
  }
  const change = { from: now, to: p.value, by, said, cli: CLI };
  const refusal = row.key === 'push.mode' ? require('./lib/setupPresets.js').pushModeRefusal(change) : PRF.ownerLineRefusal({ ...change, key: row.key });
  // What the change does, with the refusal and again with the write (also when the base is the production branch).
  const pushChanges =
    row.key === 'push.mode' && require('./lib/setupPresets.js').pushModeNeedsLine(now, p.value)
      ? require('./lib/settings/push.js').pushModeChanges(CONFIG)
      : PRF.turnsOn({ ...change, key: row.key })
        ? PRF.ON_LINE
        : null;
  if (refusal) die(`${refusal}\n${pushChanges}`);
  const weakened = guardWeakening(row.key, p.value, { now, raw, oneLine: true, confirmed: by === 'owner' && !!said }).weak;
  // A change that needed the owner's line is always logged with it, also from an unknown mode in the file (no rank to weaken).
  const weak = weakened || pushChanges !== null;
  const file = KK.configFile();
  let text = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') die(`settings set: could not read ${file} (${e.message}). Nothing was changed.`);
  }
  let next;
  let routeGone = false; // clientRoutes.adversarial, set by hand, came before the list and is taken out with this change
  try {
    next = SV().setJsonText(text, SV().pathOf(key), p.value);
    if (key === 'adversarialReview.agents') {
      const listed = next;
      next = require('./lib/routeTable.js').withoutAdvRoute(listed);
      routeGone = next !== listed;
    }
    // learning.idleGuardDays is the one row for the idle guard line (0x L2). The old switch learning.idleGuardInfo false
    // still turns the line off, so a number above 0 turns that switch on with it; otherwise the number would do nothing.
    // A BOM in the file (Notepad, PowerShell) is kept by setJsonText; the parse skips it (audit 2.1).
    if (key === 'learning.idleGuardDays' && p.value > 0 && JSON.parse(String(next).replace(new RegExp('^\\uFEFF'), '')).learning?.idleGuardInfo === false)
      next = SV().setJsonText(next, ['learning', 'idleGuardInfo'], true);
  } catch (e) {
    die(`settings set: ${file} is not a JSON object (${e.message}). Nothing was changed.`);
  }
  if (next === text) {
    console.log(`${key} = ${SV().valueText(row, p.value)} already (nothing changed).`);
    // A copy that does not match the mode yet (setup from before EM-2, a hand edit) is brought in line all the same.
    if (key === 'communication.mode') styleLines(p.value);
    reviewLines(key, p.value);
    return;
  }
  if (weak) logWeakened(row, now, p.value, by, said);
  try {
    writeConfigAtomic(file, next);
  } catch (e) {
    die(`settings set: could not write ${file} (${e.message}).`);
  }
  if (via) logChanged(row, now, p.value, by, via);
  console.log(`${key} = ${SV().valueText(row, p.value)} (${configSavedLine(file)}).`);
  if (routeGone) console.log(`clientRoutes.adversarial was taken out of the file: it said ${JSON.stringify(CONFIG.clientRoutes?.adversarial ?? null)}, and it came before this list.`);
  if (pushChanges) console.log(pushChanges);
  if (key === 'communication.mode') styleLines(p.value);
  reviewLines(key, p.value);
}

/**
 * XREVIEW-OTHER-MODEL-1: the external review was turned on, so who reads the code and which company gets it is said here, before any
 * start. An agent that is named makes it forget the one it showed before.
 */
function reviewLines(key, value) {
  if (key === 'adversarialReview.agents') void import('./advReview.mjs').then((m) => m.advReviewChosen(KK.config({ fresh: true })));
  const on = key === 'adversarialReview.enabled' ? value === true : key === 'adversarialReview.starts' && value.length > 0;
  if (on) void import('./advReview.mjs').then((m) => m.advReviewTurnedOn(KK.config({ fresh: true })));
}

/**
 * ST-1: `settings advise [--json]`, the fit check. Read only: the rows whose value differs from their advice for this
 * machine and project (lib/settingsAdvise.js), each with "Recommend: X, because Y" and the exact command. Allowed from a
 * track worktree too, since it writes nothing.
 */
function showAdvice() {
  const SA = require('./lib/settingsAdvise.js');
  let timeLogText = '';
  try {
    timeLogText = fs.readFileSync(TIME_LOG, 'utf8');
  } catch {
    timeLogText = ''; // error-ignored: no time log yet, so no gate times or usage to advise from
  }
  const facts = SA.readFacts({ root: GIT_ROOT, config: CONFIG, timeLogText });
  // SETTINGS-HIDE-1, SETTINGS-TUNE-1: advice for the public and the tunable rows.
  const diffs = SA.differences({ facts, config: CONFIG, queue: queueOrEmpty(), cli: CLI, rows: R().ADVISED_SETTINGS });
  const unusedRows = require('./lib/doctorSummary.js').unusedContextRows(require('./lib/doctorSummary.js').readContextFacts({ root: GIT_ROOT }), { cli: CLI });
  if (a.includes('--json')) console.log(JSON.stringify({ facts, differences: diffs, offers: SA.offers(facts), unused_context: unusedRows }, null, 2));
  else console.log(SA.adviseLines(diffs, { cli: CLI, offers: SA.offers(facts) }).join('\n'));
  if (!a.includes('--json')) for (const r of unusedRows) console.log('\n' + r.message + '\n  ' + r.fix);
}

/**
 * SETTINGS-HIDE-1: `settings prune [--yes]`. Shows the internal keys queue.config.json still sets, each with its value
 * and the default that applies once it is gone (the diff, always first); --yes removes them and keeps the rest of the
 * file as written (lib/settingsView.js removeJsonText). Like `set`, the writing form is refused from a track worktree.
 */
function pruneSettings() {
  const yes = a.includes('--yes');
  if (yes) {
    const track = trackBranchHere();
    if (track)
      die(`${CLI} settings prune --yes cannot be run from inside a track worktree (branch ${track}); ask the owner (ravenseat question). Nothing was changed.`);
  }
  const file = KK.configFile();
  let text = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') die(`settings prune: could not read ${file} (${e.message}). Nothing was changed.`);
  }
  const set = text == null ? [] : SV().internalSet({ config: CONFIG, own: ownConfig() });
  // A guard the file sets stronger than its default is kept (removing it would weaken it).
  const gone = set.filter((s) => !s.keep);
  if (!yes || !gone.length) {
    console.log(SV().pruneLines(set, { cli: CLI }).join('\n'));
    return;
  }
  let next = text;
  try {
    for (const s of gone) next = SV().removeJsonText(next, s.segs);
  } catch (e) {
    die(`settings prune: ${file} is not a JSON object (${e.message}). Nothing was changed.`);
  }
  try {
    writeConfigAtomic(file, next);
  } catch (e) {
    die(`settings prune: could not write ${file} (${e.message}). Nothing was changed.`);
  }
  console.log(SV().pruneLines(set, { cli: CLI, applied: true }).join('\n'));
}

/** `--via <word>` on settings set: where the change came from (advise for /ravenseat:tune), or null. */
function viaOf() {
  if (!a.includes('--via')) return null;
  const via = String(a[a.indexOf('--via') + 1] ?? '').trim();
  if (!/^[a-z][a-z-]{0,30}$/.test(via)) die(`--via takes one word, like advise. Nothing was changed.`);
  return via;
}

/** ST-1: a change made through a named path (`--via advise`) gets a setting-changed row in the time log. */
function logChanged(row, from, to, by, via) {
  try {
    require('./lib/timeLogArchive.js').appendText(
      TIME_LOG,
      `${JSON.stringify({ time: new Date().toISOString(), event: 'setting-changed', key: row.key, from, to, by, via, store: row.store })}\n`,
    );
  } catch (e) {
    console.log(`(could not write the setting-changed row to ${TIME_LOG}: ${e.message}; the setting itself was written.)`);
  }
}

export function cmdSettings() {
  const sub = a[1];
  if (sub === 'set') return setSetting();
  if (sub === 'advise') return showAdvice();
  if (sub === 'prune') return pruneSettings();
  if (sub === 'help') {
    console.log(USAGE);
    return;
  }
  return showSettings();
}
