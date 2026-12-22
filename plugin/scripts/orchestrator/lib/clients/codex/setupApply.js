// =============================================================
// clients/codex/setupApply.js: writes ./setupPlan.js's hook plan into the user's Codex hook file (CODEX-HOST-SETUP-1,
// level 3 groundwork). `ravenseat setup --client codex [--apply]`, or `--undo <id> [--apply]`; wired from setup.mjs.
//
//   codexHome    the user's Codex folder: CODEX_HOME when set (absolute only), else ~/.codex (facts.js HOOKS)
//   mergeHooks   pure: the user's config with the plan's entries appended per event; a user entry is never removed or
//                changed, and an entry with the same command is not added twice
//   applyHooks   without apply (the default): what would be added, nothing written. With apply: the old file is copied
//                to <data folder>/codex/backups/<id>/previous first, then the new file is written atomically (a temp
//                file and a rename), then the record (apply.json) undo reads
//   undoApply    puts the old file back byte for byte (or removes a file the apply made); also needs apply. It reads
//                only from <data folder>/codex/backups (owner decision 19.12, option A): the store family codex-setup,
//                track-denied like the Antigravity backups, so a track cannot plant a backup that undo would install
//   cli          the setup entry; --apply refuses while the bridge cannot load the policy as a host (as for Antigravity,
//                owner decision 18.12), since every Codex tool call would then be denied
//
// Fail closed, nothing written: a hook file that is not a JSON object with `hooks` an object of lists (comments, a
// trailing comma), a link on the way, a file changed between the read and the write, an undo whose file changed since
// the apply or whose backup does not match its record. The written file is the same JSON with two-space indent: the
// user's entries keep their values, not their spacing (the backup keeps the exact bytes).
//
// NOT VERIFIED (facts.js HOOKS.verified false): the folder, the file and the shape. A JSON key written twice in the
// user's file reads as its last value (JSON.parse), so the earlier one would be dropped from the merged file; the
// backup keeps it.
// Tested in tests/orchestrator/lib/__tests__/codexSetupApply.test.ts (temp folders, no real Codex).
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { HOOKS } = require('./facts.js');
const { parseJson, renameWithRetry } = require('../../stateFile.js');

/** The Codex folder of the data folder (store family codex-setup); the backups are in its backups/, one per apply id. */
const CODEX_DIR = 'codex';
/** The record of one apply, in its backup folder. */
const RECORD_FILE = 'apply.json';
/** The old file's bytes, in the backup folder (only when there was one). */
const PREVIOUS = 'previous';

const UNVERIFIED =
  'NOT VERIFIED: the Codex hook file, its format and the event names come from a reading of the Codex docs, not from a real Codex run; check that Codex runs the hooks after an apply. Codex may also need hooks switched on in its own config; Ravenseat does not change that.';

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const stamp = (now) => new Date(now ?? Date.now()).toISOString().replace(/[:.]/g, '-');
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The user's Codex folder: CODEX_HOME when set and not empty (absolute only), else ~/.codex. */
function codexHome({ env = process.env, home = os.homedir() } = {}) {
  const v = env?.[HOOKS.homeEnv];
  if (typeof v === 'string' && v.trim() !== '') {
    if (!path.isAbsolute(v)) throw new Error(`${HOOKS.homeEnv} must be an absolute folder`);
    return path.resolve(v);
  }
  return path.join(home, HOOKS.homeDir);
}

/** lstat, or null when the path does not exist; any other error throws (fail closed). */
function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

/** The backup root in a data folder: <data>/codex/backups. */
const backupRootOf = (dataDir) => path.join(dataDir, CODEX_DIR, 'backups');

/**
 * The Codex folder and the backup root (<data>/codex/backups and its codex/ parent): absolute, and a folder, not a link
 * or junction (lstat sees a Windows junction as a link), where they exist.
 */
function checkFolders(home, backupRoot) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw new Error('An absolute Codex folder is required');
  if (typeof backupRoot !== 'string' || !path.isAbsolute(backupRoot)) throw new Error('An absolute backup folder is required');
  for (const dir of [home, path.dirname(backupRoot), backupRoot]) {
    const st = lstatOrNull(dir);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) throw new Error(`A link or file is in the way: ${dir}`);
  }
}

/** The hook file: its bytes and parsed config, or none. A link, a folder or a config that does not read throws. */
function readHookFile(file) {
  const st = lstatOrNull(file);
  if (!st) return { existed: false, bytes: null, config: {} };
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`The Codex hook file is a link or not a file, so nothing was written: ${file}`);
  const bytes = fs.readFileSync(file);
  let config;
  try {
    config = parseJson(bytes.toString('utf8'));
  } catch (e) {
    throw new Error(`The Codex hook file is not plain JSON (${e.message}), so nothing was written: ${file}`);
  }
  if (!isPlain(config)) throw new Error(`The Codex hook file is not a JSON object, so nothing was written: ${file}`);
  if (config.hooks !== undefined) {
    if (!isPlain(config.hooks)) throw new Error(`"hooks" in the Codex hook file is not an object, so nothing was written: ${file}`);
    for (const [event, list] of Object.entries(config.hooks)) {
      if (!Array.isArray(list)) throw new Error(`"hooks.${event}" in the Codex hook file is not a list, so nothing was written: ${file}`);
    }
  }
  return { existed: true, bytes, config };
}

/**
 * The commands already registered for one event that cover a plan group with this matcher: only groups that match every
 * tool (no matcher, "" or "*") or have the same matcher. One the user narrowed would leave tools without the guard.
 */
function commandsOf(list, matcher) {
  const out = new Set();
  for (const group of list ?? []) {
    if (!isPlain(group) || !Array.isArray(group.hooks)) continue;
    if (group.matcher != null && !['', '*', matcher].includes(group.matcher)) continue;
    for (const h of group.hooks) if (isPlain(h) && typeof h.command === 'string') out.add(h.command);
  }
  return out;
}

/**
 * Pure. The user's config with the plan's groups appended to each event, unless every command of a group is there
 * already. Returns { merged, added: [{ event, command }] }. Throws when the result would not keep every user entry.
 */
function mergeHooks(config, planHooks) {
  if (!isPlain(config) || (config.hooks !== undefined && !isPlain(config.hooks))) throw new Error('The Codex hook config is not an object of hook lists');
  if (!isPlain(planHooks)) throw new Error('The hook plan has no hooks');
  const own = config.hooks ?? {};
  const hooks = { ...own };
  const added = [];
  for (const [event, groups] of Object.entries(planHooks)) {
    if (own[event] !== undefined && !Array.isArray(own[event])) throw new Error(`hooks.${event} is not a list`);
    const fresh = [];
    for (const group of groups) {
      const have = commandsOf(own[event], group.matcher);
      const commands = group.hooks.map((h) => h.command);
      if (commands.every((c) => have.has(c))) continue;
      fresh.push(group);
      for (const c of commands) added.push({ event, command: c });
    }
    if (fresh.length) hooks[event] = [...(own[event] ?? []), ...fresh];
  }
  const merged = { ...config, hooks };
  keepsUserEntries(config, merged);
  return { merged, added };
}

/** Throws unless every top-level key and every event entry of the user's config is in merged, unchanged and in place. */
function keepsUserEntries(config, merged) {
  for (const key of Object.keys(config)) {
    if (key !== 'hooks' && merged[key] !== config[key]) throw new Error(`The merge changed the user's "${key}": nothing was written`);
  }
  for (const [event, list] of Object.entries(config.hooks ?? {})) {
    const now = merged.hooks[event];
    if (!Array.isArray(now) || now.length < list.length || list.some((entry, i) => now[i] !== entry)) {
      throw new Error(`The merge changed the user's hooks.${event}: nothing was written`);
    }
  }
}

/** Writes bytes to file through a temp file in the same folder and a rename (a reader never sees half a file; the
 * rename retries while Windows holds the file open for a moment). */
function writeAtomic(file, bytes, id) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.ravenseat-${id}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx' });
    renameWithRetry(tmp, file);
  } catch (e) {
    if (e.code !== 'EEXIST') fs.rmSync(tmp, { force: true }); // EEXIST: the temp file is another run's
    throw e;
  }
}

/** Is the file still exactly what was read (bytes, or still missing)? */
function unchanged(file, bytes) {
  const st = lstatOrNull(file);
  if (!st) return bytes === null;
  return bytes !== null && st.isFile() && !st.isSymbolicLink() && fs.readFileSync(file).equals(bytes);
}

/**
 * Without apply: { applied: false, file, existed, added, backup, id } and nothing is written. With apply and something to
 * add: backup, atomic write, record. Nothing to add: nothing is written either way.
 * @param {{ plan: { hooks: object }, home: string, backupRoot: string, apply?: boolean, now?: number }} o
 *   home: the Codex folder; backupRoot: <data folder>/codex/backups (backupRootOf)
 */
function applyHooks({ plan, home, backupRoot, apply = false, now }) {
  if (!isPlain(plan?.hooks)) throw new Error('A hook plan from setupPlan.js is required');
  checkFolders(home, backupRoot);
  const file = path.join(home, HOOKS.file);
  const current = readHookFile(file);
  const { merged, added } = mergeHooks(current.config, plan.hooks);
  const id = stamp(now);
  const backup = path.join(backupRoot, id);
  const preview = { applied: false, file, existed: current.existed, added, backup, id };
  if (!apply || added.length === 0) return preview;
  if (fs.existsSync(backup)) throw new Error(`A backup with this id exists already, so nothing was written: ${backup}`);
  const text = Buffer.from(`${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  fs.mkdirSync(backup, { recursive: true });
  if (current.existed) {
    const copy = path.join(backup, PREVIOUS);
    fs.writeFileSync(copy, current.bytes, { flag: 'wx' });
    if (!fs.readFileSync(copy).equals(current.bytes)) throw new Error('The backup is not a full copy, so nothing was written');
  }
  if (!unchanged(file, current.bytes)) throw new Error('The Codex hook file changed while setup ran, so nothing was written; run it again');
  fs.mkdirSync(home, { recursive: true }); // a first apply: Codex has not made its folder yet
  writeAtomic(file, text, id);
  const record = { file, existed: current.existed, previousSha256: current.existed ? sha(current.bytes) : null, appliedSha256: sha(text), added, at: new Date(now ?? Date.now()).toISOString(), undone: false };
  try {
    fs.writeFileSync(path.join(backup, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  } catch (e) {
    // Without a record undo cannot run, so the old file goes back now.
    if (current.existed) writeAtomic(file, current.bytes, `${id}-back`);
    else fs.rmSync(file, { force: true });
    throw new Error(`The apply record could not be written, so the old hook file was put back: ${e.message}`);
  }
  return { ...preview, applied: true };
}

/**
 * Puts back the file the apply with this id replaced (removes the file it made). Without apply only says what it would
 * do. The hook file is the caller's (pinned), never the record's, and the backup is read only from backupRoot (the
 * data folder's codex/backups, track-denied).
 */
function undoApply({ home, backupRoot, id, apply = false }) {
  if (typeof id !== 'string' || !/^[0-9TZ-]+$/.test(id)) throw new Error('An apply id (the backup folder name) is required');
  checkFolders(home, backupRoot);
  const file = path.join(home, HOOKS.file);
  const backup = path.join(backupRoot, id);
  const bst = lstatOrNull(backup);
  if (bst && (bst.isSymbolicLink() || !bst.isDirectory())) throw new Error(`The backup ${id} is a link or not a folder: nothing was changed`);
  for (const name of [RECORD_FILE, PREVIOUS]) {
    const fst = lstatOrNull(path.join(backup, name));
    if (fst && (fst.isSymbolicLink() || !fst.isFile())) throw new Error(`The backup ${id} has a link or no plain file as ${name}: nothing was changed`);
  }
  let record;
  try {
    record = parseJson(fs.readFileSync(path.join(backup, RECORD_FILE), 'utf8'));
  } catch {
    throw new Error(`No apply record for ${id}`);
  }
  if (!isPlain(record)) throw new Error(`No apply record for ${id}`);
  if (record.undone) throw new Error(`The apply ${id} is undone already`);
  if (record.file !== file) throw new Error(`The apply record ${id} is for another file than ${file}`);
  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new Error(`The Codex hook file is a link or not a file: ${file}`);
  const now = st ? fs.readFileSync(file) : null;
  if (!now || sha(now) !== record.appliedSha256) throw new Error(`The Codex hook file changed since the apply (or is gone): undo it by hand from ${backup}`);
  let previous = null;
  if (record.existed) {
    try {
      previous = fs.readFileSync(path.join(backup, PREVIOUS));
    } catch {
      throw new Error(`The backup copy is missing: nothing was changed (${backup})`);
    }
    if (sha(previous) !== record.previousSha256) throw new Error(`The backup does not match its record: nothing was changed (${backup})`);
  }
  const preview = { applied: false, file, restores: Boolean(record.existed), removes: !record.existed, backup };
  if (!apply) return preview;
  if (previous) {
    writeAtomic(file, previous, `${id}-undo`);
    if (!fs.readFileSync(file).equals(previous)) throw new Error(`The restored file is not the backup: compare it with ${backup}`);
  } else fs.rmSync(file);
  fs.writeFileSync(path.join(backup, RECORD_FILE), `${JSON.stringify({ ...record, undone: true }, null, 2)}\n`);
  return { ...preview, applied: true };
}

const USAGE = 'Use: ravenseat setup --client codex [--apply], or ravenseat setup --client codex --undo <id> [--apply]';

/** Is this `setup --client` call the Codex one? The adapter answers, so setup.mjs never compares the client name. */
const handles = (args) => Array.isArray(args) && args.includes('--client') && args[args.indexOf('--client') + 1] === 'codex';

/**
 * `ravenseat setup --client codex`: lists the hook entries an apply would add to the Codex hook file (nothing written);
 * --apply writes them (backup first), --undo <id> puts the old file back (with --apply). Returns the exit code (0 ok,
 * 1 refused, 2 usage). The backups go in <projectRoot>/<dataFolder>/codex/backups. plan: a hook plan to use instead of
 * the plugin's (tests).
 */
function cli({ args, pluginRoot, projectRoot, dataFolder, env = process.env, home = os.homedir(), platform = process.platform, node = process.execPath, git, out = console.log, err = console.error, now, plan, policyReady }) {
  const flags = args.filter((a) => a.startsWith('--'));
  const known = ['--client', '--apply', '--undo', '--dry'];
  const bad = flags.filter((f) => !known.includes(f));
  const valueOf = (flag) => (args.includes(flag) ? String(args[args.indexOf(flag) + 1] ?? '') : null);
  if (bad.length) {
    err(`setup --client codex: unknown option ${bad.join(' ')}. ${USAGE}`);
    return 2;
  }
  if (!handles(args)) {
    err(`setup --client: this is the Codex setup. ${USAGE}`);
    return 2;
  }
  const apply = args.includes('--apply') && !args.includes('--dry');
  try {
    const folder = codexHome({ env, home });
    if (typeof projectRoot !== 'string' || typeof dataFolder !== 'string') throw new Error('the project and its data folder are required');
    const backupRoot = backupRootOf(path.resolve(projectRoot, dataFolder));
    if (args.includes('--undo')) {
      const id = valueOf('--undo');
      const r = undoApply({ home: folder, backupRoot, id, apply });
      out(`${r.applied ? '' : '[DRY] '}${r.restores ? 'restore the earlier hook file' : 'remove the hook file the apply made'}: ${r.file}`);
      if (!r.applied) out('Nothing changed. Add --apply to undo.');
      return 0;
    }
    const AG = require('../antigravity/packageBuild.js');
    const orch = path.join(pluginRoot, 'scripts', 'orchestrator');
    const policy = path.join(orch, 'lib', 'clients', 'codex', 'policy.js');
    const hookPlan =
      plan ??
      require('./setupPlan.js').buildHookPlan({
        node,
        bridge: path.join(orch, 'lib', 'clients', 'codex', 'bridge.cjs'),
        policy,
        platform,
        worktrees: git ? AG.linkedWorktrees(git) : [],
      });
    out(UNVERIFIED);
    const r = applyHooks({ plan: hookPlan, home: folder, backupRoot, now });
    if (r.added.length === 0) {
      out(`The Codex hook file ${r.file} has every Ravenseat hook already. Nothing written.`);
      return 0;
    }
    out(`[DRY] ${r.file}: would add ${r.added.length} hook entries${r.existed ? ' (your own entries stay; the old file is backed up first)' : ' (a new file)'}:`);
    for (const a of r.added) out(`  ${a.event}: ${a.command}`);
    if (!apply) {
      out('Nothing written. Add --apply to write them.');
      return 0;
    }
    // Owner decision 18.12 (as for Antigravity): no hooks while the bridge cannot load the policy, or every Codex tool
    // call would be denied.
    if (!(policyReady ?? AG.policyHostReady)(policy)) {
      err('setup --client codex: not written: there is no policy host yet that the hook bridge can load (resolveContext and decide), so every Codex tool call would be denied. The dry run still works.');
      return 1;
    }
    const w = applyHooks({ plan: hookPlan, home: folder, backupRoot, apply: true, now });
    out(`Wrote ${w.added.length} hook entries to ${w.file}${w.existed ? ` (backup ${w.backup})` : ''}. Undo: ravenseat setup --client codex --undo ${w.id} --apply`);
    return 0;
  } catch (e) {
    err(`setup --client codex: ${e.message}`);
    return 1;
  }
}

module.exports = { CODEX_DIR, RECORD_FILE, UNVERIFIED, codexHome, backupRootOf, mergeHooks, applyHooks, undoApply, handles, cli };
