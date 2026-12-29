// =============================================================
// clients/codex/setupApply.js: writes ./setupPlan.js's hook plan into the user's Codex hook file (CODEX-HOST-SETUP-1,
// level 3 groundwork). `ravenseat setup --client codex [--apply]`, or `--undo <id> [--apply]`; wired from setup.mjs.
//
//   codexHome    the user's Codex folder: CODEX_HOME when set (absolute only), else ~/.codex (facts.js HOOKS)
//   mergeHooks   pure: the user's config with the plan's entries appended per event; a user entry is never removed or
//                changed, and an entry with the same command is not added twice. Ravenseat's own entries from another
//                plugin folder, or under an event the plan no longer has (isEarlier), go: a plugin update has a new folder,
//                and the old hooks would run beside the new
//   applyHooks   without apply (the default): what would change, nothing written. With apply: the old files are copied
//                to <data folder>/codex/backups/<id> first (COPIES), then the new ones are written atomically (a temp
//                file and a rename), then the record (apply.json) undo reads
//   instructionsChange, rulesChange   the two other files of one apply (CDX-HOST-1): ./ORCHESTRATOR.md in a marked block
//                of the user's AGENTS.md (hostInstructions.js), and a rule file of our own, rules/ravenseat.rules
//   compactChange   one line in the project's .codex/config.toml: compact at 200,000 tokens (COMPACT-CLIENTS-1). A limit the user has
//                set, there or in their Codex folder, is kept. Undo takes that line out and leaves the rest of the file as it is then
//   undoApply    puts the old files back byte for byte (or removes a file the apply made); also needs apply. It reads
//                only from <data folder>/codex/backups (owner decision 19.12, option A): the store family codex-setup,
//                track-denied like the Antigravity backups, so a track cannot plant a backup that undo would install
//   project files (SELF-SETUP-1): in a project without a queue.config.json the apply also writes the queue's own files
//                (setup.mjs projectFiles); they are in the same record, and undo removes each one nobody changed since
//   cli          the setup entry; --apply refuses while the bridge cannot load ./policyCodex.js as a host (as for
//                Antigravity, owner decision 18.12), since every Codex tool call would then be denied
//
// Fail closed, nothing written: a hook file that is not a JSON object (comments, a trailing comma), `hooks` that is no object,
// or one of the plan's events in it that is no list (another event is left as it is), a link on the way, a file changed
// between the read and the write, an undo whose file changed since the apply or whose backup does not match its record. The written file is the same JSON with two-space indent: the
// user's entries keep their values, not their spacing (the backup keeps the exact bytes).
//
// What was tried in a real Codex and what was not: UNVERIFIED below (facts.js HOOKS.verified stays false until this setup's
// own files are). A JSON key written twice in the user's file reads as its last value (JSON.parse), so the earlier one would be dropped from the merged file; the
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
/** The files an apply can change, by the name the record gives them: the old bytes' name in the backup folder, and a word for it. */
const COPIES = Object.freeze({ hooks: 'previous', agents: 'previous-agents', override: 'previous-override', rules: 'previous-rules', config: 'previous-config' });
const LABELS = Object.freeze({ hooks: 'hook file', agents: 'instruction file', override: 'instruction file', rules: 'rule file', config: 'config of this project' });
/** The project's own Codex config, from its root. Codex reads it only in a project the user trusts. */
const PROJECT_CONFIG = '.codex/config.toml';
/** The instruction files Codex reads in a folder: the override instead of the other one when it is there and not blank. */
const INSTRUCTIONS = Object.freeze({ override: 'AGENTS.override.md', agents: 'AGENTS.md' });
/** Our block in an instruction file. */
const BLOCK = Object.freeze({ begin: '<!-- ravenseat:begin -->', end: '<!-- ravenseat:end -->' });
/**
 * Our own rule file in the Codex folder. A prefix rule matches every command that starts with its words, whatever comes
 * after them, so `ravenseat` allows every subcommand with every argument, outside the sandbox: the two that run any program
 * on their line ask (also as `ravenseat queue <name>`, the same command), and the rest is the hook's to judge
 * (./policyCodex.js: --by owner, an override, a run the queue started itself). So is a push: the hook reads the owner's word for it
 * (SELF-REST-1). Only one that starts with `git push --no-verify` is forbidden here; the hook refuses the same option elsewhere.
 */
const RULES = Object.freeze({
  file: ['rules', 'ravenseat.rules'],
  lines: [
    '# Written by ravenseat setup --client codex. Change nothing here: setup writes the file again.',
    '# Every ravenseat command runs outside the sandbox; heavy and bisect run any command they are given, so Codex asks.',
    'prefix_rule(pattern=["ravenseat"], decision="allow")',
    'prefix_rule(pattern=["ravenseat", "heavy"], decision="prompt")',
    'prefix_rule(pattern=["ravenseat", "bisect"], decision="prompt")',
    'prefix_rule(pattern=["ravenseat", "queue", "heavy"], decision="prompt")',
    'prefix_rule(pattern=["ravenseat", "queue", "bisect"], decision="prompt")',
    '# A push is for the hooks to judge: the owner\'s "push" or yes in the chat lets it through. This one would skip git\'s own check.',
    'prefix_rule(pattern=["git", "push", "--no-verify"], decision="forbidden")',
  ],
});
const RULES_NOTE =
  'The command rules are experimental in Codex and may change with it. They let every ravenseat command run outside the sandbox, and the hooks are what guards those commands.';
/** The one step setup cannot do; every run says it at its end. */
const APPROVE = 'In Codex: approve each Ravenseat hook (/hooks), and again after a change. Codex runs no hook you have not approved, and until then nothing guards the session: the rule file stops only a push that starts with "git push --no-verify", not one with that option later in the line.';
/** How the owner's yes is known in Codex, and the limit (owner decision 27.12: inform, block nothing). docs/clients.md says the same, with more detail. */
const OWNER_NOTE =
  "Ravenseat takes your yes from what you type in the Codex chat, read from Codex's own session file, and that covers normal use. " +
  'It is not a proof of identity: a prompt given on the command line (codex "<text>") counts like typed text, also when a program gives it, and a program that types in your terminal or edits that file could look like you. ' +
  "When git's own check cannot read the chat, an ordinary push still goes out with a line that says so, and a forced one does not. " +
  'Until you have approved the hooks once, a Codex agent can also push without your word. ' +
  'If a yes of yours is not recognised, answer on the board, or push from your own terminal.';

const UNVERIFIED =
  "Tried in a real Codex (0.179.0 on Windows, 2026-12-27): the hooks ran when they were given on Codex's command line, and one Ravenseat hook line in a hooks.json stopped a command. " +
  'Not tried: the whole hooks.json and the rule file this setup writes, your approval with /hooks, and macOS and Linux. So check that Codex runs the hooks after an apply. ' +
  'Codex may also need hooks switched on in its own config; Ravenseat does not change that.';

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

/**
 * The hook file: its bytes and parsed config, or none. A link, a folder or a config that does not read throws, and so does one
 * of the plan's events that is no list; any other event is the user's, and stays as it is.
 */
function readHookFile(file, planHooks) {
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
    for (const event of Object.keys(planHooks)) {
      if (Object.hasOwn(config.hooks, event) && !Array.isArray(config.hooks[event])) throw new Error(`"hooks.${event}" in the Codex hook file is not a list, so nothing was written: ${file}`);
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
 * The whole command setupPlan.js writes, and nothing beside it: node, codex/bridge.cjs of a plugin folder and that folder's
 * policy, each quoted for the shell (Windows: "...", else '...' with '\'' for a quote in the path). The call operator in
 * front (`& `, on Windows) is optional: a line from before CDX-HOOK-PS-1 has none, and it is replaced too.
 */
const OUR_COMMANDS = [
  /^(?:& )?"[^"\r\n]+" "([^"\r\n]*[\\/]clients[\\/]codex[\\/])bridge\.cjs" --policy "\1policyCodex\.js"$/,
  /^(?:& )?'(?:[^'\r\n]|'\\'')+' '((?:[^'\r\n]|'\\'')*\/clients\/codex\/)bridge\.cjs' --policy '\1policyCodex\.js'$/,
];
/**
 * Is this hook one an earlier apply wrote, with a command the plan does not have for its event (another plugin folder, an older
 * line, or an event the plan no longer has)? Or one with the plan's command and an additionalContextLimit the plan leaves out
 * there: Codex warns about it at each start (CDX-NEWPC-1). Another field the user changed in it stays. planned: plannedOf.
 */
const isEarlier = (hook, planned) =>
  isPlain(hook) && typeof hook.command === 'string' && OUR_COMMANDS.some((re) => re.test(hook.command)) &&
  (!planned.has(hook.command) || (hook.additionalContextLimit !== undefined && planned.get(hook.command).additionalContextLimit === undefined));

/** The plan's hooks for one event, by command; none for an event it does not register. */
const plannedOf = (planHooks, event) => new Map(Object.hasOwn(planHooks, event) ? planHooks[event].flatMap((g) => g.hooks.map((h) => [h.command, h])) : []);

/** An event's groups without our earlier hooks; a group that is then empty goes too, and any other group is the same object. */
function withoutEarlier(list, planned) {
  return list.flatMap((group) => {
    if (!isPlain(group) || !Array.isArray(group.hooks) || !group.hooks.some((h) => isEarlier(h, planned))) return [group];
    const rest = group.hooks.filter((h) => !isEarlier(h, planned));
    return rest.length ? [{ ...group, hooks: rest }] : [];
  });
}

/**
 * Pure. The user's config without our earlier hooks, and with the plan's groups appended to each event, unless every command
 * of a group is there already. Returns { merged, added, removed }, both lists of { event, command }. Throws when the
 * result would not keep every user entry.
 */
function mergeHooks(config, planHooks) {
  if (!isPlain(config) || (config.hooks !== undefined && !isPlain(config.hooks))) throw new Error('The Codex hook config is not an object of hook lists');
  if (!isPlain(planHooks)) throw new Error('The hook plan has no hooks');
  const own = config.hooks ?? {};
  const hooks = { ...own };
  const added = [];
  const removed = [];
  for (const [event, list] of Object.entries(own)) {
    if (!Array.isArray(list)) {
      if (Object.hasOwn(planHooks, event)) throw new Error(`hooks.${event} is not a list`);
      continue; // the user's own, and nothing of ours can be in it
    }
    const planned = plannedOf(planHooks, event);
    const earlier = hooksIn(list).filter((h) => isEarlier(h, planned));
    if (!earlier.length) continue;
    for (const h of earlier) removed.push({ event, command: h.command });
    hooks[event] = withoutEarlier(list, planned);
    if (!hooks[event].length) delete hooks[event];
  }
  for (const [event, groups] of Object.entries(planHooks)) {
    const fresh = [];
    for (const group of groups) {
      const have = commandsOf(hooks[event], group.matcher);
      const commands = group.hooks.map((h) => h.command);
      if (commands.every((c) => have.has(c))) continue;
      fresh.push(group);
      for (const c of commands) added.push({ event, command: c });
    }
    if (fresh.length) hooks[event] = [...(hooks[event] ?? []), ...fresh];
  }
  const merged = { ...config, hooks };
  keepsUserEntries(config, merged, planHooks);
  return { merged, added, removed };
}

/** The hooks of an event's groups, in order; an entry that is no group counts as itself. */
const hooksIn = (list) => list.flatMap((group) => (isPlain(group) && Array.isArray(group.hooks) ? group.hooks : [group]));

/** Throws unless every top-level key and every hook of the user's config is in merged, unchanged and in the same order. */
function keepsUserEntries(config, merged, planHooks) {
  for (const key of Object.keys(config)) {
    if (key !== 'hooks' && merged[key] !== config[key]) throw new Error(`The merge changed the user's "${key}": nothing was written`);
  }
  for (const [event, list] of Object.entries(config.hooks ?? {})) {
    if (!Array.isArray(list) && merged.hooks[event] === list) continue;
    const now = merged.hooks[event] ?? [];
    const planned = plannedOf(planHooks, event);
    const users = hooksIn(list).filter((h) => !isEarlier(h, planned));
    const untouched = list.filter((group) => !hooksIn([group]).some((h) => isEarlier(h, planned)));
    if (users.some((h, i) => hooksIn(now)[i] !== h) || untouched.some((group) => !now.includes(group))) {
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

/** The bytes of one of Codex's text files, or null when there is none. A link, a folder and a file that is no UTF-8 text throw. */
function readText(file, what) {
  const st = lstatOrNull(file);
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`The Codex ${what} is a link or not a file, so nothing was written: ${file}`);
  const bytes = fs.readFileSync(file);
  if (bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes)) throw new Error(`The Codex ${what} is not plain text (UTF-8), so nothing was written: ${file}`);
  return bytes;
}

const isBlank = (bytes) => bytes === null || bytes.toString('utf8').trim() === '';

/** The size of the instruction file Codex reads in the project's root: only counted, so a link there (to CLAUDE.md) is followed. */
function projectBytes(root) {
  for (const name of [INSTRUCTIONS.override, INSTRUCTIONS.agents]) {
    try {
      const bytes = fs.readFileSync(path.join(root, name));
      if (!isBlank(bytes)) return bytes.length;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return 0;
}

/**
 * The instruction text as a change of the AGENTS file Codex reads in its own folder (the override when it is there and not
 * blank): our marked block replaced, or put at the end; every other byte stays. It must stay under Codex's limit together
 * with the rest of that file and the one in the project's root (hostInstructions.js); files deeper in the project are not
 * counted.
 */
function instructionsChange({ home, projectRoot }) {
  const { codexInstructions } = require('../hostInstructions.js');
  const read = (name) => readText(path.join(home, INSTRUCTIONS[name]), 'instruction file');
  const name = isBlank(read('override')) ? 'agents' : 'override';
  const file = path.join(home, INSTRUCTIONS[name]);
  const bytes = read(name);
  const old = bytes ?? Buffer.alloc(0);
  const text = codexInstructions().replace(/\r\n/g, '\n').trimEnd();
  const block = Buffer.from(`${BLOCK.begin}\n${text}\n${BLOCK.end}`);
  const [from, to] = [old.indexOf(BLOCK.begin), old.indexOf(BLOCK.end)];
  if (from !== old.lastIndexOf(BLOCK.begin) || to !== old.lastIndexOf(BLOCK.end) || from < 0 !== to < 0 || to < from) {
    throw new Error(`The Ravenseat markers in the Codex instruction file are not one marker pair, so nothing was written: ${file}`);
  }
  let next;
  if (from >= 0) next = Buffer.concat([old.subarray(0, from), block, old.subarray(to + BLOCK.end.length)]);
  else {
    const gap = old.length === 0 ? '' : old.at(-1) === 10 ? '\n' : '\n\n';
    next = Buffer.concat([old, Buffer.from(gap), block, Buffer.from('\n')]);
  }
  codexInstructions({ otherBytes: next.length - Buffer.byteLength(text) + projectBytes(projectRoot) });
  return { name, file, bytes, text: next };
}

/** The command rules as a change of our own rule file; the user's rule files are never touched. */
function rulesChange({ home }) {
  const file = path.join(home, ...RULES.file);
  const dir = lstatOrNull(path.dirname(file));
  if (dir && (dir.isSymbolicLink() || !dir.isDirectory())) throw new Error(`A link or file is in the way: ${path.dirname(file)}`);
  const bytes = readText(file, 'rule file');
  if (bytes && !bytes.toString('utf8').startsWith(RULES.lines[0])) throw new Error(`The Codex rule file was not written by Ravenseat, so nothing was written: ${file}`);
  return { name: 'rules', file, bytes, text: Buffer.from(`${RULES.lines.join('\n')}\n`) };
}

/**
 * COMPACT-CLIENTS-1: the compaction limit as a change of the project's Codex config: { change, note }, change null when nothing is to
 * be written. A limit in that file or in a config of the user's Codex folder is theirs and stays. A config that cannot be read
 * could hold one, so then nothing is written either; the note says so, and the rest of the setup goes on.
 */
function compactChange({ home, projectRoot }) {
  const { COMPACT_LINE, setsCompactLimit, withCompactLine } = require('./setupPlan.js');
  const kept = (file) => ({ change: null, note: `Automatic compaction: the limit you have set in ${file} is kept.` });
  try {
    const file = projectPlace(projectRoot, PROJECT_CONFIG);
    if (path.relative(path.dirname(file), home) === '') throw new Error("this project's .codex is your own Codex folder, which every project reads");
    const bytes = readText(file, LABELS.config);
    const text = bytes?.toString('utf8') ?? '';
    if (text.includes(COMPACT_LINE)) return { change: null, note: null };
    if (setsCompactLimit(text)) return kept(file);
    const own = lstatOrNull(home) ? fs.readdirSync(home).filter((name) => /^(?:.+\.)?config\.toml$/.test(name)) : [];
    for (const name of own) if (setsCompactLimit(fs.readFileSync(path.join(home, name), 'utf8'))) return kept(path.join(home, name));
    return { change: { name: 'config', file, bytes, text: Buffer.from(withCompactLine(text)) }, note: null };
  } catch (e) {
    return { change: null, note: `Automatic compaction: no limit was set, since the Codex config could not be used (${e.message}).` };
  }
}

/** Puts the old bytes back (or removes the file when there were none), and a rules or .codex folder that is then empty. */
function putBack({ name, file, bytes }, id) {
  if (bytes) writeAtomic(file, bytes, id);
  else fs.rmSync(file, { force: true });
  if (['rules', 'config'].includes(name) && !bytes && lstatOrNull(path.dirname(file)) && fs.readdirSync(path.dirname(file)).length === 0) fs.rmdirSync(path.dirname(file));
}

/** The name of a project file's old bytes in the backup folder, by its place in the record's list. */
const projectCopy = (i) => `previous-project-${i}`;

/** A project file of a record as an absolute path. One outside the project, or behind a link, throws. */
function projectPlace(root, file) {
  const full = typeof file === 'string' && typeof root === 'string' ? path.resolve(root, file) : null;
  const rel = full && path.relative(root, full);
  if (!rel || path.isAbsolute(file) || path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') throw new Error(`The apply record names a file that is not in this project: nothing was changed (${file})`);
  for (let dir = path.dirname(full); path.relative(root, dir); dir = path.dirname(dir)) {
    if (lstatOrNull(dir)?.isSymbolicLink()) throw new Error(`A link is in the way: nothing was changed (${dir})`);
  }
  const st = lstatOrNull(full);
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new Error(`The project file is a link or not a file: nothing was changed (${full})`);
  return full;
}

/** Removes the folders setup made, the deepest first; one that holds something else stays. */
function dropFolders(root, folders) {
  for (const dir of [...folders].sort((a, b) => b.length - a.length).map((d) => path.join(root, d))) {
    try {
      fs.rmdirSync(dir);
    } catch {
      // error-ignored: not empty (yours, or the backups), or gone already
    }
  }
}

/**
 * Takes project files that were just written back: the old bytes, or none, and the folders made for them. data: the data
 * folder (relative, forward slashes) when a backup with copies of the user's Codex files stays in it, so git goes on ignoring it.
 */
function takeBack(root, { files, folders }, data = null) {
  for (const f of files) {
    const { bytes } = data && f.file === '.gitignore' ? keepIgnored(f.after, f.before, data) : { bytes: f.before };
    if (bytes) fs.writeFileSync(path.join(root, f.file), bytes);
    else fs.rmSync(path.join(root, f.file), { force: true });
  }
  dropFolders(root, folders);
}

/**
 * The lines setup added to .gitignore for the data folder. That folder stays after an undo (the queue, the backups with copies
 * of the user's Codex files), so these lines do too, or a `git add .` would take it along.
 */
function dataFolderLines(now, before, data) {
  const old = new Set(String(before ?? '').split(/\r?\n/));
  return String(now).split(/\r?\n/).filter((l) => !old.has(l) && l.replace(/^!/, '').startsWith(`${data}/`));
}

/** The .gitignore from before setup (bytes, null: none) with those lines after it: { bytes, lines }. */
function keepIgnored(now, before, data) {
  const lines = dataFolderLines(now, before, data);
  if (!lines.length) return { bytes: before, lines };
  const gap = before?.length && !before.toString('latin1').endsWith('\n') ? '\n' : '';
  return { bytes: Buffer.concat([before ?? Buffer.alloc(0), Buffer.from(`${gap}${lines.join('\n')}\n`)]), lines };
}

/**
 * What undo does with the project files of a record: { file, full, bytes, lines } per file still as setup left it (bytes null:
 * remove it; lines: what stays in a .gitignore, dataFolderLines), and the names of those changed since, which stay. Every place
 * is checked before anything is changed. backup: <data folder>/codex/backups/<id>.
 */
function projectSteps(record, root, backup) {
  const steps = [];
  const keep = [];
  if (record.project === undefined) return { steps, keep, folders: [] };
  const { files, folders } = isPlain(record.project) ? record.project : {};
  if (!Array.isArray(files) || !files.every(isPlain) || !Array.isArray(folders)) throw new Error('The apply record has project files that cannot be read: nothing was changed');
  for (const dir of folders) projectPlace(root, `${dir}/x`);
  files.forEach((f, i) => {
    const full = projectPlace(root, f.file);
    const now = lstatOrNull(full) ? fs.readFileSync(full) : null;
    if (!now || (f.existed && sha(now) === f.previousSha256)) return; // gone, or back already
    if (sha(now) !== f.appliedSha256) return void keep.push(f.file);
    const bytes = f.existed ? fs.readFileSync(path.join(backup, projectCopy(i))) : null;
    if (bytes && sha(bytes) !== f.previousSha256) throw new Error(`The backup does not match its record: nothing was changed (${backup})`);
    const kept = f.file === '.gitignore' ? keepIgnored(now, bytes, path.relative(root, path.resolve(backup, '..', '..', '..')).split(path.sep).join('/')) : { bytes, lines: [] };
    steps.push({ file: f.file, full, ...kept });
  });
  return { steps, keep, folders };
}

/**
 * Without apply: { applied: false, file, existed, added, removed, changes, backup, id } and nothing is written. With apply and
 * something to change: a backup of each file, then the atomic writes, then the record; a failure on the way puts every
 * file back and removes the backup (the error's backupLeft: it is still there). Nothing to change: nothing is written either way.
 * @param {{ plan: { hooks: object }, home: string, backupRoot: string, apply?: boolean, now?: number, extras?: object[], project?: object|null }} o
 *   home: the Codex folder; backupRoot: <data folder>/codex/backups (backupRootOf); extras: the changes beside the hook
 *   file (instructionsChange, rulesChange); project: the project files setup wrote just before ({ files, folders },
 *   setup.mjs projectFiles), which the record then keeps for the undo
 */
function applyHooks({ plan, home, backupRoot, apply = false, now, extras = [], project = null }) {
  if (!isPlain(plan?.hooks)) throw new Error('A hook plan from setupPlan.js is required');
  checkFolders(home, backupRoot);
  const file = path.join(home, HOOKS.file);
  const current = readHookFile(file, plan.hooks);
  const { merged, added, removed } = mergeHooks(current.config, plan.hooks);
  const changesHooks = added.length + removed.length > 0;
  const id = stamp(now);
  const backup = path.join(backupRoot, id);
  const fresh = extras.filter((c) => !c.bytes?.equals(c.text));
  const shown = [...(changesHooks ? [{ name: 'hooks', file, bytes: current.bytes }] : []), ...fresh].map((c) => ({ name: c.name, file: c.file, existed: c.bytes !== null }));
  const preview = { applied: false, file, existed: current.existed, added, removed, changes: shown, backup, id };
  if (!apply || (shown.length === 0 && !project?.files.length)) return preview;
  if (fs.existsSync(backup)) throw new Error(`A backup with this id exists already, so nothing was written: ${backup}`);
  const hooks = changesHooks ? [{ name: 'hooks', file, bytes: current.bytes, text: Buffer.from(`${JSON.stringify(merged, null, 2)}\n`, 'utf8') }] : [];
  const changes = [...hooks, ...fresh];
  /** The error of an apply that failed with every file as it was: the copies are not needed, so they go. */
  const failed = (message) => {
    try {
      fs.rmSync(backup, { recursive: true, force: true });
    } catch {
      // error-ignored: a copy that is held open stays, and backupLeft says so
    }
    return Object.assign(new Error(message), { backupLeft: fs.existsSync(backup) });
  };
  try {
    fs.mkdirSync(backup, { recursive: true });
    for (const c of changes.filter((x) => x.bytes)) {
      const copy = path.join(backup, COPIES[c.name]);
      fs.writeFileSync(copy, c.bytes, { flag: 'wx' });
      if (!fs.readFileSync(copy).equals(c.bytes)) throw new Error('The backup is not a full copy, so nothing was written');
    }
    project?.files.forEach((f, i) => {
      if (f.before) fs.writeFileSync(path.join(backup, projectCopy(i)), f.before, { flag: 'wx' });
    });
    for (const c of changes) if (!unchanged(c.file, c.bytes)) throw new Error(`The Codex ${LABELS[c.name]} changed while setup ran, so nothing was written; run it again`);
  } catch (e) {
    throw failed(e.message);
  }
  const written = [];
  try {
    for (const c of changes) {
      fs.mkdirSync(path.dirname(c.file), { recursive: true }); // a first apply: Codex has not made its folder yet
      writeAtomic(c.file, c.text, id);
      written.push(c);
    }
    const files = changes.map((c) => ({ name: c.name, file: c.file, existed: c.bytes !== null, previousSha256: c.bytes ? sha(c.bytes) : null, appliedSha256: sha(c.text) }));
    const own = project?.files.map((f) => ({ file: f.file, existed: f.before !== null, previousSha256: f.before ? sha(f.before) : null, appliedSha256: sha(f.after) }));
    const record = { files, ...(own ? { project: { files: own, folders: project.folders } } : {}), added, removed, at: new Date(now ?? Date.now()).toISOString(), undone: false };
    fs.writeFileSync(path.join(backup, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  } catch (e) {
    // Without a record undo cannot run, so the old files go back now.
    const left = [];
    for (const c of written) {
      try {
        putBack(c, `${id}-back`);
      } catch {
        left.push(c.file); // error-ignored: named in the error below, and the other files still go back
      }
    }
    if (left.length) throw Object.assign(new Error(`The apply stopped halfway (${e.message}), and these files could not be put back: ${left.join(', ')}. Their old bytes are in ${backup}`), { backupLeft: true });
    throw failed(`The apply could not be finished, so the old hook file was put back: ${e.message}`);
  }
  return { ...preview, applied: true };
}

/** The files of an apply record with their pinned places: a name this file does not know, or another place, throws. */
function recordedFiles(record, home, id, projectRoot) {
  if (!isPlain(record) || !Array.isArray(record.files) || (record.files.length === 0 && !record.project)) throw new Error(`No apply record for ${id}`);
  const places = {
    hooks: path.join(home, HOOKS.file),
    agents: path.join(home, INSTRUCTIONS.agents),
    override: path.join(home, INSTRUCTIONS.override),
    rules: path.join(home, ...RULES.file),
    ...(record.files.some((f) => f?.name === 'config') ? { config: projectPlace(projectRoot, PROJECT_CONFIG) } : {}),
  };
  return record.files.map((f) => {
    const file = isPlain(f) && Object.hasOwn(places, f.name) ? places[f.name] : null;
    // samePath: Windows gives C:\ or c:\ depending on how the shell was opened. Only `file`, the pinned place, is used after this.
    if (!file || typeof f.file !== 'string' || !require('../../projectRoot.js').samePath(f.file, file)) throw new Error(`The apply record ${id} is for another file than the Codex setup in ${home}`);
    return { ...f, file };
  });
}

/** What undo does with one file: its old bytes (null: remove it), or null when it has them already. Throws when it changed. */
function undoStep(f, backup) {
  const st = lstatOrNull(f.file);
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new Error(`The Codex ${LABELS[f.name]} is a link or not a file: ${f.file}`);
  const now = st ? fs.readFileSync(f.file) : null;
  if (f.name === 'config') {
    // Only our line goes, also when the user has changed the rest since. latin1 keeps every byte of a file in any encoding.
    const rest = now && require('./setupPlan.js').withoutCompactLine(now.toString('latin1'));
    return rest === null ? null : { name: f.name, file: f.file, bytes: rest || f.existed ? Buffer.from(rest, 'latin1') : null };
  }
  if (f.existed ? now && sha(now) === f.previousSha256 : !now) return null; // an undo that stopped halfway, run again
  if (!now || sha(now) !== f.appliedSha256) throw new Error(`The Codex ${LABELS[f.name]} changed since the apply (or is gone): undo it by hand from ${backup}`);
  if (!f.existed) return { name: f.name, file: f.file, bytes: null };
  let bytes;
  try {
    bytes = fs.readFileSync(path.join(backup, COPIES[f.name]));
  } catch {
    throw new Error(`The backup copy is missing: nothing was changed (${backup})`);
  }
  if (sha(bytes) !== f.previousSha256) throw new Error(`The backup does not match its record: nothing was changed (${backup})`);
  return { name: f.name, file: f.file, bytes };
}

/**
 * Puts back the files the apply with this id replaced (removes the ones it made). Without apply only says what it would
 * do. The places are the caller's (pinned), never the record's, and the backup is read only from backupRoot (the data
 * folder's codex/backups, track-denied). Every file is checked before the first one is changed. The project files of the apply
 * go too (projectRoot: the project), except those changed since, which are in `kept`.
 */
function undoApply({ home, backupRoot, id, apply = false, projectRoot }) {
  if (typeof id !== 'string' || !/^[0-9TZ-]+$/.test(id)) throw new Error('An apply id (the backup folder name) is required');
  checkFolders(home, backupRoot);
  const backup = path.join(backupRoot, id);
  const bst = lstatOrNull(backup);
  if (bst && (bst.isSymbolicLink() || !bst.isDirectory())) throw new Error(`The backup ${id} is a link or not a folder: nothing was changed`);
  for (const name of [RECORD_FILE, ...Object.values(COPIES)]) {
    const fst = lstatOrNull(path.join(backup, name));
    if (fst && (fst.isSymbolicLink() || !fst.isFile())) throw new Error(`The backup ${id} has a link or no plain file as ${name}: nothing was changed`);
  }
  let record;
  try {
    record = parseJson(fs.readFileSync(path.join(backup, RECORD_FILE), 'utf8'));
  } catch {
    throw new Error(`No apply record for ${id}`);
  }
  const files = recordedFiles(record, home, id, projectRoot);
  if (record.undone) throw new Error(`The apply ${id} is undone already`);
  const rulesDir = lstatOrNull(path.dirname(path.join(home, ...RULES.file)));
  if (rulesDir?.isSymbolicLink()) throw new Error(`A link or file is in the way: ${path.join(home, RULES.file[0])}`);
  const steps = files.map((f) => undoStep(f, backup)).filter(Boolean);
  const project = projectSteps(record, projectRoot, backup);
  // The user changed or removed the limit since: their config stays as it is.
  const theirs = files.filter((f) => f.name === 'config' && !steps.some((s) => s.name === 'config'));
  const kept = [...project.keep, ...theirs.filter((f) => lstatOrNull(f.file)).map(() => PROJECT_CONFIG)];
  const preview = { applied: false, files: files.filter((f) => !theirs.includes(f)), restores: files.some((f) => f.existed), removes: files.some((f) => !f.existed), backup, project: project.steps, kept };
  if (!apply) return preview;
  for (const { full, bytes } of project.steps) {
    if (bytes) writeAtomic(full, bytes, `${id}-undo`);
    else fs.rmSync(full);
  }
  dropFolders(projectRoot, project.folders);
  for (const step of steps) {
    putBack(step, `${id}-undo`);
    if (step.bytes && !fs.readFileSync(step.file).equals(step.bytes)) throw new Error(`The restored file is not the backup: compare it with ${backup}`);
  }
  fs.writeFileSync(path.join(backup, RECORD_FILE), `${JSON.stringify({ ...record, undone: true }, null, 2)}\n`);
  return { ...preview, applied: true };
}

const USAGE = 'Use: ravenseat setup --client codex [--apply], or ravenseat setup --client codex --undo <id> [--apply]';

/** Is this `setup --client` call the Codex one? The adapter answers, so setup.mjs never compares the client name. */
const handles = (args) => Array.isArray(args) && args.includes('--client') && args[args.indexOf('--client') + 1] === 'codex';

/** What applyHooks would change in the Codex folder, or did (its answer's applied), as lines for the user. */
function changeLines(r) {
  const [dry, add, remove, write, first] = r.applied ? ['', 'added', 'removed', 'wrote', ''] : ['[DRY] ', 'would add', 'would remove', 'would write', ' first'];
  const how = (existed, what) => (existed ? ` (your own ${what}; the old file is backed up${first})` : ' (a new file)');
  const lines = [];
  if (r.added.length) lines.push(`${dry}${r.file}: ${add} ${r.added.length} hook entries${how(r.existed, 'entries stay')}:`);
  for (const a of r.added) lines.push(`  ${a.event}: ${a.command}`);
  if (r.removed.length) lines.push(`${dry}${r.file}: ${remove} ${r.removed.length} hook entries of an earlier Ravenseat:`);
  for (const command of new Set(r.removed.map((x) => x.command))) lines.push(`  ${command}`);
  for (const c of r.changes) {
    if (c.name === 'rules') lines.push(`${dry}${c.file}: ${write} the command rules:`, ...RULES.lines.filter((l) => !l.startsWith('#')).map((l) => `  ${l}`));
    else if (c.name === 'config') lines.push(`${dry}${c.file}: ${write} one line${how(c.existed, 'text stays')}: ${require('./setupPlan.js').COMPACT_LINE.split(' #')[0]}. Codex then compacts a session here at that many tokens, once you have trusted the project in Codex.`);
    else if (c.name !== 'hooks') lines.push(`${dry}${c.file}: ${write} the queue instructions in a block of their own${how(c.existed, 'text stays')}. Codex reads them in every project.`);
  }
  return lines;
}

/**
 * `ravenseat setup --client codex`: lists the hook entries an apply would add to the Codex hook file (nothing written);
 * --apply writes them (backup first), --undo <id> puts the old file back (with --apply). Returns the exit code (0 ok,
 * 1 refused, 2 usage). The backups go in <projectRoot>/<dataFolder>/codex/backups. plan: a hook plan to use instead of
 * the plugin's (tests). projectFiles: setup.mjs projectFiles, the queue files of a project that has none yet; without it
 * only the Codex folder is set up, and the project's compaction limit.
 */
function cli({ args, pluginRoot, projectRoot, dataFolder, env = process.env, home = os.homedir(), platform = process.platform, node = process.execPath, git, out = console.log, err = console.error, now, plan, policyReady, projectFiles }) {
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
      const r = undoApply({ home: folder, backupRoot, id, apply, projectRoot });
      const dry = r.applied ? '' : '[DRY] ';
      for (const f of r.files) out(`${dry}${f.name === 'config' ? 'take the compaction limit out of the project\'s Codex config' : f.existed ? `restore the earlier ${LABELS[f.name]}` : `remove the ${LABELS[f.name]} the apply made`}: ${f.file}`);
      for (const f of r.project) out(`${dry}${f.bytes ? 'restore the earlier project file' : 'remove the project file setup made'}: ${f.file}${f.lines.length ? `, but keep ${f.lines.join(' ')} in it: that folder stays` : ''}`);
      for (const f of r.kept) out(`${dry}keep, it was changed after setup: ${f}`);
      out(r.applied ? `The backups stay in ${path.posix.join(dataFolder.split(path.sep).join('/'), CODEX_DIR)}; delete that folder when you do not need them.` : 'Nothing changed. Add --apply to undo.');
      return 0;
    }
    const next = (files) => require('../../clientPresence.js').setupNext('codex', { data: path.resolve(projectRoot, dataFolder), files });
    const AG = require('../antigravity/packageBuild.js');
    const orch = path.join(pluginRoot, 'scripts', 'orchestrator');
    const policy = path.join(orch, 'lib', 'clients', 'codex', 'policyCodex.js');
    // Windows gives the same folder as C:\ or c:\ depending on how the shell was opened. One spelling in the command, or a
    // second setup replaces every hook and the user must approve them all again.
    const oneDrive = (p) => (platform === 'win32' ? p.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : p);
    const hookPlan =
      plan ??
      require('./setupPlan.js').buildHookPlan({
        node: oneDrive(node),
        bridge: oneDrive(path.join(orch, 'lib', 'clients', 'codex', 'bridge.cjs')),
        policy: oneDrive(policy),
        platform,
        worktrees: git ? AG.linkedWorktrees(git) : [],
      });
    out(UNVERIFIED);
    out(RULES_NOTE);
    checkFolders(folder, backupRoot); // before a file in them is read
    const compact = compactChange({ home: folder, projectRoot });
    if (compact.note) out(compact.note);
    const plannedChanges = { plan: hookPlan, home: folder, backupRoot, now, extras: [instructionsChange({ home: folder, projectRoot }), rulesChange({ home: folder }), ...(compact.change ? [compact.change] : [])] };
    const r = applyHooks(plannedChanges);
    const own = projectFiles?.(path.resolve(projectRoot)) ?? null;
    if (r.changes.length === 0) {
      out(`The Codex folder ${folder} has every Ravenseat hook, the instructions and the rules already.${own ? '' : ' Nothing written.'}`);
      if (!own) {
        out(APPROVE);
        out(OWNER_NOTE);
        if (apply) out(next(false));
        return 0;
      }
    }
    const names = own?.names().join(', ');
    if (!apply) {
      if (own) out(`[DRY] would write the project files: ${names}`);
      for (const l of changeLines(r)) out(l);
      out('Nothing written. Add --apply to write them.');
      out(APPROVE);
      out(OWNER_NOTE);
      return 0;
    }
    // Owner decision 18.12 (as for Antigravity): no hooks while the bridge cannot load the policy, or every Codex tool
    // call would be denied.
    if (!(policyReady ?? AG.policyHostReady)(policy)) {
      err('setup --client codex: not written: there is no policy host yet that the hook bridge can load (resolveContext and decide), so every Codex tool call would be denied. The dry run still works.');
      return 1;
    }
    const project = own?.write() ?? null;
    let w;
    try {
      w = applyHooks({ ...plannedChanges, apply: true, project });
    } catch (e) {
      const data = path.relative(projectRoot, path.resolve(projectRoot, dataFolder)).split(path.sep).join('/');
      if (project) takeBack(projectRoot, project, e.backupLeft ? data : null);
      throw e;
    }
    // Said only now: an apply that failed above has written nothing.
    if (own) out(`Wrote the project files: ${names}`);
    for (const l of changeLines(w)) out(l);
    const wrote = [...w.changes.map((c) => c.file), ...(project ? [`${project.files.length} queue files in ${projectRoot}`] : [])];
    out(`Wrote ${wrote.join(', ')}${w.changes.some((c) => c.existed) ? ` (backup ${w.backup})` : ''}. Undo: ravenseat setup --client codex --undo ${w.id} --apply`);
    out(APPROVE);
    out(OWNER_NOTE);
    out(next(Boolean(project)));
    return 0;
  } catch (e) {
    err(`setup --client codex: ${e.message}`);
    return 1;
  }
}

module.exports = { CODEX_DIR, RECORD_FILE, UNVERIFIED, INSTRUCTIONS, BLOCK, RULES, codexHome, backupRootOf, mergeHooks, applyHooks, undoApply, takeBack, handles, cli };
