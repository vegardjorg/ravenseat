// =============================================================
// setupUndo.js: `ravenseat setup --undo [--apply]`, setup taken away again in a Claude Code project.
//
// It goes by what setup recorded and never guesses: the text of each file setup wrote (setup-base/, lib/setupMerge.js), the
// settings it added with their values (setup.json `added`), and its deny and permission rules (their own records). What has
// no record, or is not as setup wrote it, is kept and named. The queue, the plans and the history are never touched.
//
// Order: the settings, the import line, the files, then setup's own records, and queue.config.json last. The config says
// where the data folder with the records is, so a run that stopped half way is finished by running it again.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const SM = require('./setupMerge.js');
const { parseJson } = require('./stateFile.js');

/** The lines that load the rules, one per layout (lib/projectRoot.js configHome). */
const IMPORTS = ['@CLAUDE.queue.md', '@.ravenseat/CLAUDE.queue.md'];
const AGENTS_IMPORT = '@AGENTS.md';
const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
/** What setup keeps for itself in the data folder; gone after an undo, so the next setup is a first one. */
const RECORDS = ['setup.json', 'setup-tips.json', 'permissions-managed.json', 'permissions-deny-managed.json', 'statusline-run.mjs'];
/** In setup-base/: a shared file as it was before setup, and a file setup wrote that --update never merges (recordOwn). */
const BEFORE = '.before';
const WRITTEN = '.written';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const lf = (s) => String(s).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const at = (root, rel) => path.join(root, ...rel.split('/'));
const relOf = (root, p) => path.relative(root, p).split(path.sep).join('/');

/** The text of a file, or null when it is not there. Any other read error throws: unread is not the same as gone. */
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
}

/** Is `local` the text setup wrote? The mode counts as setup's: `ravenseat init` writes that one key right after it. */
function asWritten(rel, local, base) {
  if (base == null) return false;
  if (lf(local) === lf(base)) return true;
  if (path.posix.basename(rel) !== 'queue.config.json') return false;
  try {
    return lf(require('./liteMode.js').setModeText(base, parseJson(local).mode)) === lf(local);
  } catch {
    return false; // error-ignored: no mode, or a file that does not parse, is not what setup wrote
  }
}

/** The text setup wrote to a project file, or null without a record. */
const ownText = (dataDir, rel) => SM.readBase(dataDir, rel) ?? readText(SM.basePath(dataDir, rel) + WRITTEN);

/** Is this project file still as setup wrote it? */
function isOwn(target, dataDir, rel) {
  const local = readText(at(target, rel));
  return local != null && asWritten(rel, local, ownText(dataDir, rel));
}

/** Writes a text next to the bases. One that cannot be written is no error: the undo then keeps more, or another layout. */
function save(file, text) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  } catch {
    // error-ignored: see above
  }
}

/** Records the text of a file setup wrote that has no base, since --update never merges it (the config, the workflows). */
const recordOwn = (dataDir, rel, text) => save(SM.basePath(dataDir, rel) + WRITTEN, text);

/**
 * Keeps the text of a shared file from before setup changed it, so the undo gives back its exact layout. Only for files meant
 * for git (never a personal one, which may hold a key). `again`: the file has nothing of ours now, so an older copy is replaced.
 */
function keepBefore(dataDir, rel, text, { again = false } = {}) {
  const file = SM.basePath(dataDir, rel) + BEFORE;
  if (again || !fs.existsSync(file)) save(file, text);
}
const readBefore = (dataDir, rel) => readText(SM.basePath(dataDir, rel) + BEFORE);

/** The project files with a recorded text, and the kept copies from before setup, relative to setup-base/. */
function basesIn(dataDir) {
  const root = path.join(dataDir, 'setup-base');
  if (!fs.existsSync(root)) return { bases: [], befores: [] };
  const all = fs.readdirSync(root, { recursive: true }).map((n) => path.join(root, n)).filter((p) => fs.statSync(p).isFile()).map((p) => relOf(root, p));
  const bases = all.filter((n) => !n.endsWith(BEFORE) && !n.endsWith('.conflict.json')).map((n) => (n.endsWith(WRITTEN) ? n.slice(0, -WRITTEN.length) : n));
  return { bases: [...new Set(bases)].sort(), befores: all.filter((n) => n.endsWith(BEFORE)) };
}

/** Removes a file, and the folders above it that are then empty, up to `root` (which stays). */
function removeFile(root, file) {
  fs.rmSync(file, { force: true });
  for (let dir = path.dirname(file); relOf(root, dir) && !relOf(root, dir).startsWith('..'); dir = path.dirname(dir)) {
    try {
      fs.rmdirSync(dir);
    } catch {
      return; // error-ignored: not empty (or in use), so it stays
    }
  }
}

/** Removes the recorded text of a project file, in both forms. */
function dropOwn(dataDir, rel) {
  for (const end of [WRITTEN, '']) removeFile(dataDir, SM.basePath(dataDir, rel) + end);
}

/** A value without its empty objects and lists, as text: setup may have made or emptied one. */
function shape(v) {
  const prune = (x) => {
    if (!isObject(x)) return x;
    const kept = Object.entries(x).map(([k, y]) => [k, prune(y)]).filter(([, y]) => !(Array.isArray(y) ? !y.length : isObject(y) && !Object.keys(y).length));
    return Object.fromEntries(kept.sort(([a], [b]) => (a < b ? -1 : 1)));
  };
  return JSON.stringify(prune(v));
}

/** A text without the line that loads the rules, and the empty line setup put before it; null when it has none. */
function withoutImport(text) {
  const parts = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const blank = (l) => l === undefined || !l.trim();
  let found = false;
  let gap = false;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!IMPORTS.includes(lf(parts[i]).trim())) continue;
    found = true;
    parts.splice(i, 1);
    if (i > 0 && blank(parts[i - 1]) && blank(parts[i])) {
      gap = true;
      parts.splice(i - 1, 1);
    }
  }
  if (!found) return null;
  const rest = parts.join('');
  // Setup starts a new file with the AGENTS.md line right above ours; in a file that was there, an empty line is between.
  return { text: rest, made: !rest.trim() || (!gap && rest.trim() === AGENTS_IMPORT) };
}

/** Takes what setup recorded out of one parsed settings file, in place. Returns what went; names the rest through `keep`. */
function editSettings(value, { which, rel, record, shipped, deny, keep }) {
  const went = [];
  const added = isObject(record.added?.[which]) ? record.added[which] : {};
  for (const name of new Set([...Object.keys(added), ...shipped])) {
    const dot = name.indexOf('.');
    const parent = dot < 0 ? null : name.slice(0, dot);
    const holder = parent === null ? value : value[parent];
    const key = name.slice(dot + 1);
    if (!isObject(holder) || !Object.hasOwn(holder, key)) continue;
    if (!Object.hasOwn(added, name)) keep(`${rel}: ${name}`, 'setup has no record that it added this');
    else if (JSON.stringify(holder[key]) !== JSON.stringify(added[name])) keep(`${rel}: ${name}`, 'you changed it');
    else {
      delete holder[key];
      if (parent !== null && !Object.keys(holder).length) delete value[parent];
      went.push(name);
    }
  }
  const perms = value.permissions;
  if (isObject(perms) && Array.isArray(perms.deny)) {
    const ours = perms.deny.filter((r) => deny.delete(r));
    if (ours.length) {
      for (const r of ours) perms.deny.splice(perms.deny.indexOf(r), 1);
      if (!perms.deny.length) delete perms.deny;
      if (!Object.keys(perms).length) delete value.permissions;
      went.push(`${ours.length} deny rule(s)`);
    }
  }
  const hooks = require('./setupSources.js').stripLocalHooks(value);
  if (hooks.length) went.push(`${hooks.length} hook(s)`);
  if (String(value.statusLine?.command ?? '').replace(/\\/g, '/').includes(require('./upgradeFlow.js').STATUS_SCRIPT)) {
    delete value.statusLine;
    went.push('the status line');
  }
  return went;
}

/** The plain settings setup ships, as mergeSettings names them (autoCompactWindow, env.X). */
function shippedNames(pluginRoot) {
  const fresh = parseJson(fs.readFileSync(path.join(pluginRoot, 'settings.queue.json'), 'utf8'));
  return Object.entries(fresh)
    .filter(([k]) => !/^[_$]/.test(k) && !['hooks', 'statusLine', 'permissions'].includes(k))
    .flatMap(([k, v]) => (isObject(v) ? Object.keys(v).map((n) => `${k}.${n}`) : [k]));
}

/** A record of setup's in the data folder: {} when it is not there. One that does not parse throws, with its name. */
function readRecord(dataDir, name) {
  const text = readText(path.join(dataDir, name));
  if (text == null) return {};
  try {
    const v = parseJson(text);
    if (isObject(v)) return v;
  } catch {
    // said below, the same as a value that is no object
  }
  throw new Error(`${name} in ${dataDir} does not parse, so what setup added is not known. Fix or delete it`);
}

/** The ids of the tasks an agent works on now. Throws when the queue cannot be read: then nobody knows. */
function runningTasks(dataDir) {
  const text = readText(path.join(dataDir, 'queue.json'));
  if (text == null) return [];
  const tasks = parseJson(text)?.tasks;
  const { current } = require('./logic/attempt.js');
  const works = (o) => {
    const now = current(o);
    return ['running', 'picked'].includes(o?.status) || (o?.status === 'review' && !!now && now.state !== 'ended');
  };
  return (Array.isArray(tasks) ? tasks : []).filter(works).map((o) => o.id);
}

/**
 * What an undo would do here; reads only.
 * @param {{ target: string, dataDir: string, pluginRoot: string, copies: string[] }} o  copies: the project files setup can
 *   write, relative to the target; one with no recorded text is named, not removed
 * @returns {{ here: boolean, take: { text: string, run: () => void }[], config: { rel: string, run: () => void }|null,
 *   keep: { what: string, why: string }[], failed: string[] }}
 */
function plan({ target, dataDir, pluginRoot, copies }) {
  const take = [];
  const keep = [];
  const failed = [];
  let config = null;
  const hold = (what, why) => keep.push({ what, why });
  const attempt = (what, fn) => {
    try {
      fn();
    } catch (e) {
      failed.push(`${what}: ${e.message}`);
    }
  };

  attempt('settings', () => {
    const record = readRecord(dataDir, 'setup.json');
    const rules = readRecord(dataDir, 'permissions-deny-managed.json').deny;
    // Which file the deny rules went to is not in their record: the file setup used is looked in first.
    const deny = new Set(Array.isArray(rules) ? rules : []);
    const shipped = shippedNames(pluginRoot);
    const files = [['shared', SHARED], ['local', LOCAL]];
    if (record.settings === 'local') files.reverse();
    for (const [which, rel] of files)
      attempt(rel, () => {
        const file = at(target, rel);
        const text = readText(file);
        if (text == null) return;
        const read = (t) => {
          try {
            const v = parseJson(t);
            if (isObject(v)) return v;
          } catch {
            // said below, the same as a value that is no object
          }
          throw new Error('does not parse, so nothing in it was changed. Fix it, then run this again');
        };
        let value = read(text);
        const went = [];
        if (which === 'local') {
          // No rules wanted: permissionSync takes out exactly what its record names, and says what it cannot.
          const p = require('./permissionSync.js').plan({ target, dataFolder: dataDir, rules: {} });
          if (p.error) throw new Error(p.error);
          const n = Object.values(p.remove).reduce((sum, l) => sum + l.length, 0);
          if (n) went.push(`${n} permission rule(s)`);
          if (p.settingsText != null) value = read(p.settingsText);
        }
        went.push(...editSettings(value, { which, rel, record, shipped, deny, keep: hold }));
        if (!went.length) return;
        const before = which === 'shared' ? readBefore(dataDir, rel) : null;
        take.push({
          text: `${rel}: ${went.join(', ')}`,
          run() {
            if (before != null && shape(parseJson(before)) === shape(value)) return fs.writeFileSync(file, before);
            // before may be setup's own earlier text, from a second setup; your own empty file came back on the line above.
            if (!Object.keys(value).length) return removeFile(target, file);
            const next = `${JSON.stringify(value, null, 2)}\n`;
            fs.writeFileSync(file, text.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
          },
        });
      });
  });

  for (const rel of ['CLAUDE.md', 'CLAUDE.local.md'])
    attempt(rel, () => {
      const file = at(target, rel);
      const text = readText(file);
      const rest = text == null ? null : withoutImport(text);
      if (!rest) return;
      const before = rel === 'CLAUDE.md' ? readBefore(dataDir, rel) : null;
      const same = (a, b) => lf(a).replace(/\n$/, '') === lf(b).replace(/\n$/, '');
      take.push({
        text: `${rel}: the line that loads the rules`,
        run() {
          if (before != null && same(before, rest.text)) fs.writeFileSync(file, before);
          else if (before == null && rest.made) removeFile(target, file);
          else fs.writeFileSync(file, rest.text);
        },
      });
    });

  attempt('setup-base', () => {
    for (const rel of new Set([...basesIn(dataDir).bases, ...copies]))
      attempt(rel, () => {
        const file = at(target, rel);
        const local = readText(file);
        if (local == null) return;
        const base = ownText(dataDir, rel);
        if (base == null) return hold(rel, 'setup has no record of what it wrote here');
        if (!asWritten(rel, local, base)) return hold(rel, 'you changed it');
        const run = () => {
          removeFile(target, file);
          dropOwn(dataDir, rel);
        };
        if (path.posix.basename(rel) === 'queue.config.json') config = { rel, run };
        else take.push({ text: rel, run });
      });
  });

  attempt('.claude/worktrees', () => {
    const folder = at(target, '.claude/worktrees');
    const n = fs.existsSync(folder) ? fs.readdirSync(folder).length : 0;
    if (n) hold('.claude/worktrees/', `${n} working folder(s) of agents. Remove one with git worktree remove <folder>`);
  });
  if (fs.existsSync(at(target, '.agents/plugins/ravenseat')) || fs.existsSync(path.join(dataDir, 'codex', 'backups')))
    hold('the setup of Codex or Antigravity', 'it has its own undo: the --undo line that setup printed');
  const data = fs.existsSync(dataDir);
  if (data) hold(`${relOf(target, dataDir)}/`, 'your queue, plans and history. Delete the folder when you do not need them');
  const ignore = readText(at(target, '.gitignore')) ?? '';
  const ignores = ignore.split(/\r?\n/).some((l) => l.trim() === 'scripts/.queue/');
  if (ignores || (data && ignore)) hold('.gitignore', 'its lines keep that folder and your personal files out of git');

  const here = data || ignores || take.length > 0 || copies.some((rel) => fs.existsSync(at(target, rel)));
  return { here, take, config, keep, failed };
}

/** Removes setup's own records, and the recorded texts of files that are gone. The text of a file you changed stays. */
function dropRecords(target, dataDir) {
  const { bases, befores } = basesIn(dataDir);
  for (const name of befores) removeFile(dataDir, SM.basePath(dataDir, name));
  for (const rel of bases) if (!fs.existsSync(at(target, rel))) dropOwn(dataDir, rel);
  for (const name of RECORDS) fs.rmSync(path.join(dataDir, name), { force: true });
}

/** How to set up again on the same queue, when it is not in the usual place; the config that said so is gone. */
function againLine(configRel, dataRel) {
  const folder = configRel.startsWith('.ravenseat/');
  const words = [...(folder ? ['--root .ravenseat'] : []), ...(dataRel === (folder ? '.ravenseat/data' : 'scripts/.queue') ? [] : [`--data-folder ${dataRel}`])];
  return words.length ? `To set up again with this queue: ravenseat setup ${words.join(' ')}` : null;
}

/**
 * `ravenseat setup --undo [--apply] [--target <dir>]`. Lists, and changes only with --apply (never with --dry). Never commits.
 * @param {{ args: string[], pluginRoot: string, setupRecordFile: (target: string) => string, copyPairs: (target: string) =>
 *   [string, string][], extra?: string[], track?: string|null, out?: Function, err?: Function }} o  extra: other files setup
 *   can write (the workflows); track: the worktree of a task the call stands in, where it is refused
 * @returns {number} the exit code
 */
function cli({ args, pluginRoot, setupRecordFile, copyPairs, extra = [], track = null, out = console.log, err = console.error }) {
  const i = args.indexOf('--target');
  const named = i >= 0 ? args[i + 1] : null;
  const stray = args.filter((x, n) => !['--undo', '--apply', '--dry', '--target'].includes(x) && !(i >= 0 && n === i + 1));
  if (stray.length || (i >= 0 && (!named || named.startsWith('--')))) {
    err('setup: use ravenseat setup --undo [--apply] [--target <dir>], or ravenseat setup --client codex|antigravity --undo <id> [--apply]');
    return 2;
  }
  if (track) {
    err(`setup --undo cannot be run from the working folder of a task (${track}). Run it in the project's main folder. Nothing was changed.`);
    return 1;
  }
  const PR = require('./projectRoot.js');
  const target = named ? path.resolve(named) : PR.noProjectFolder() ? process.cwd() : PR.roots().main;
  const nothingHere = () => {
    err(`There is no Ravenseat in ${target}, so there is nothing to undo.`);
    return 1;
  };
  if (!fs.existsSync(target) || (!named && PR.noProjectFolder())) return nothingHere();
  const broken = require('./queueConfig.js').config({ root: target }).configError;
  if (broken) {
    err(`queue.config.json does not parse (${broken.message}), and it says where setup's records are. Fix it, then run this again. Nothing was changed.`);
    return 1;
  }
  const dataDir = path.dirname(setupRecordFile(target));
  const copies = [relOf(target, PR.configHome(target).configFile), ...copyPairs(target).map(([, to]) => relOf(target, to)), ...extra];
  const p = plan({ target, dataDir, pluginRoot, copies });
  if (!p.here) return nothingHere();

  const apply = args.includes('--apply') && !args.includes('--dry');
  let running = [];
  let unread = null;
  try {
    running = runningTasks(dataDir);
  } catch (e) {
    unread = `The queue could not be read (${e.message}), so it is not known whether a task runs.`;
  }
  const stop = unread ?? (running.length ? `Tasks are running: ${running.join(', ')}. Let them finish, or stop them first.` : null);
  if (apply && stop) {
    err(`${stop} Nothing was changed.`);
    return 1;
  }

  const taken = [];
  const failed = [...p.failed];
  if (!apply) taken.push(...p.take.map((t) => t.text), ...(p.config ? [p.config.rel] : []));
  else {
    const attempt = (what, fn, said = true) => {
      try {
        fn();
        if (said) taken.push(what);
      } catch (e) {
        failed.push(`${what}: ${e.message}`);
      }
    };
    for (const t of p.take) attempt(t.text, t.run);
    if (!failed.length) attempt("setup's own records", () => dropRecords(target, dataDir), false);
    if (!failed.length && p.config) attempt(p.config.rel, p.config.run);
  }

  const any = taken.length > 0 || failed.length > 0;
  if (!any) out(`There is nothing to take away in ${target}.`);
  else out(apply ? `Ravenseat's setup was taken away in ${target}` : `This is what ravenseat setup --undo would take away in ${target}. Nothing is changed yet.`);
  for (const t of taken) out(`  ${apply ? 'removed' : 'would remove'}: ${t}`);
  for (const f of failed) err(`  NOT DONE: ${f}`);
  if (failed.length && p.config) err(`  ${p.config.rel} goes last, so it stays until the rest is done. Then run ravenseat setup --undo --apply again.`);
  if (p.keep.length) out('Stays, and you can delete it by hand:');
  for (const k of p.keep) out(`  ${k.what}: ${k.why}`);
  if (!p.config && p.keep.some((k) => k.what.endsWith('queue.config.json'))) out('While queue.config.json is there, Ravenseat stays active in this project.');
  if (fs.existsSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json')))
    out('The plugin itself: claude plugin uninstall ravenseat@ravenseat --scope project (or the scope you installed it with).');
  else out("Ravenseat's scripts in scripts/orchestrator/ and its files in .claude/ were copied in by the installer: delete them by hand.");
  const again = p.config && !failed.length ? againLine(p.config.rel, relOf(target, dataDir)) : null;
  if (again) out(again);
  if (apply && taken.length) out('Nothing was committed: look at git status, and commit what you want.');
  if (!apply && stop) out(`${stop} --apply does nothing until then.`);
  else if (!apply && taken.length) out('To do it: ravenseat setup --undo --apply');
  return failed.length ? 1 : 0;
}

module.exports = { isOwn, recordOwn, keepBefore, cli };
