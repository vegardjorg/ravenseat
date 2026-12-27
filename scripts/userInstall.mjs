// =============================================================
// userInstall.mjs: `node scripts/install.mjs --user`: the ravenseat command for your user account, with no Claude Code on
// the machine (SELF-SETUP-1). A client's setup (`ravenseat setup --client codex`) then runs from this one stable folder, so its
// hooks name a path that a later version keeps.
//
// What it writes, all in the home folder:
//   ~/.ravenseat/plugin/        the plugin (a new run replaces it: that is the update)
//   ~/.ravenseat/install.json   what this install wrote, for --undo
//   the user's PATH             ~/.ravenseat/plugin/bin at its end. Windows: the saved user PATH (HKCU\Environment, changed
//                               inside PowerShell, so names with letters outside ASCII and %NAMES% in it stay as they are).
//                               Elsewhere: a marked block in the start files of sh, bash and zsh (profileFiles)
// --undo takes away exactly these: a PATH entry that was there before the install stays, and so does any other file.
//
// Fail closed: a link or a folder of someone else's in the way is refused, and the old copy stays when the new one cannot be
// put in its place. A PATH that cannot be changed does not take the install back: it says which folder to add, exit code 1.
// Used by scripts/install.mjs. Tested in tests/orchestrator/lib/__tests__/userInstall.test.ts (a temp home, a PATH writer
// passed in) and tests/orchestrator/__tests__/esmProject.test.ts (a new shell, and the PowerShell script on a key of its own).
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const { parseJson, renameWithRetry } = createRequire(import.meta.url)('../plugin/scripts/orchestrator/lib/stateFile.js');

const BEGIN = '# >>> ravenseat >>>';
const END = '# <<< ravenseat <<<';

/** Where the install lives in a home folder. */
export function placesOf(home) {
  const root = path.join(home, '.ravenseat');
  const plugin = path.join(root, 'plugin');
  return { root, plugin, bin: path.join(plugin, 'bin'), record: path.join(root, 'install.json') };
}

/**
 * Adds one folder to the end of the user's saved PATH, or takes it out. The old text never leaves PowerShell. An empty part
 * is kept, so an undo gives the same text back. Its last output line is the answer.
 */
const PATH_SCRIPT = `
$ErrorActionPreference = 'Stop'
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:RAVENSEAT_PATH_KEY, $true)
$entry = $env:RAVENSEAT_PATH_ENTRY
$had = $key.GetValueNames() -contains 'Path'
$kind = 'ExpandString'
if ($had) { $kind = [string]$key.GetValueKind('Path') }
if ($kind -ne 'String' -and $kind -ne 'ExpandString') { throw 'the saved PATH is not text' }
$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$parts = $old.Split(';')
$rest = @($parts | Where-Object { $_.TrimEnd('\\') -ne $entry })
$there = $rest.Count -ne $parts.Count
if ($env:RAVENSEAT_PATH_MODE -eq 'add') {
  if ($there) { 'there'; exit 0 }
  $new = $entry
  if ($old) { $new = $old + ';' + $entry }
} else {
  if (-not $there) { 'absent'; exit 0 }
  $new = $rest -join ';'
}
if ($new) { $key.SetValue('Path', $new, $kind) } else { $key.DeleteValue('Path') }
$key.Close()
if ($env:RAVENSEAT_PATH_KEY -eq 'Environment') {
  try { [Environment]::SetEnvironmentVariable('RAVENSEAT_PATH_CHANGED', $null, 'User') } catch { }
}
if ($env:RAVENSEAT_PATH_MODE -eq 'add') { 'added' } else { 'removed' }
`;

/**
 * PATH_SCRIPT on this machine. Clearing a variable that is not there makes Windows tell the desktop that the variables changed,
 * so a terminal opened from now on has the new PATH.
 * @param {'add'|'remove'} mode
 * @param {string} entry
 * @param {{ key?: string, env?: NodeJS.ProcessEnv, run?: typeof execFileSync }} [o] key: the registry key under HKCU (tests)
 * @returns {'added'|'there'|'removed'|'absent'}
 */
export function editWindowsPath(mode, entry, { key = 'Environment', env = process.env, run = execFileSync } = {}) {
  let text;
  try {
    text = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PATH_SCRIPT], {
      encoding: 'utf8',
      env: { ...env, RAVENSEAT_PATH_KEY: key, RAVENSEAT_PATH_ENTRY: entry, RAVENSEAT_PATH_MODE: mode },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
      windowsHide: true,
    });
  } catch (e) {
    throw new Error(String(e.stderr || e.message).trim().split(/\r?\n/)[0]);
  }
  const answer = String(text).trim().split(/\r?\n/).at(-1);
  if (!['added', 'there', 'removed', 'absent'].includes(answer)) throw new Error('PowerShell gave no answer');
  return answer;
}

/** The start files the block goes in: ~/.profile, and the ones bash and zsh read instead of it or beside it. */
function profileFiles(home, env) {
  const has = (name) => fs.existsSync(path.join(home, name));
  const zsh = /(^|\/)zsh$/.test(env.SHELL ?? '') || has('.zshrc') || has('.zshenv');
  return ['.profile', ...['.bash_profile', '.bash_login', '.bashrc'].filter(has), ...(zsh ? ['.zshenv'] : [])].map((name) => path.join(home, name));
}

/** The file's bytes as text that goes back byte for byte (latin1), or null when there is none. */
const readBytes = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : null);

/** The text without our block and the line break before it, which stays when it is all that parts two lines of the user. */
function withoutBlock(text) {
  const from = text.indexOf(`\n${BEGIN}\n`);
  const to = text.indexOf(`\n${END}\n`, from);
  if (from < 0 || to < 0) return text;
  const [before, after] = [text.slice(0, from), text.slice(to + END.length + 2)];
  return before + (before && after && !before.endsWith('\n') ? '\n' : '') + after;
}

/** Puts the block in each start file. Returns the files it is in, with whether this made the file, and what failed. */
function addToProfiles(bin, { home, env }) {
  const quoted = `'${bin.replace(/'/g, "'\\''")}'`;
  const block = Buffer.from(`\n${BEGIN}\ncase ":$PATH:" in *:${quoted}:*) ;; *) export PATH="$PATH":${quoted} ;; esac\n${END}\n`).toString('latin1');
  const files = [];
  const failed = [];
  for (const file of profileFiles(home, env)) {
    try {
      const old = readBytes(file);
      const next = withoutBlock(old ?? '') + block;
      if (next !== old) fs.writeFileSync(file, next, 'latin1');
      files.push({ file, made: old === null });
    } catch (e) {
      failed.push(`${file}: ${e.message}`);
    }
  }
  return { files, failed };
}

/** Takes the block out again; a file the install made, with nothing else in it, goes. */
function takeFromProfile({ file, made }) {
  const old = readBytes(file);
  if (old === null) return;
  const next = withoutBlock(old);
  if (made && next === '') fs.rmSync(file);
  else if (next !== old) fs.writeFileSync(file, next, 'latin1');
}

/** What an earlier install wrote, or null. A record that cannot be read throws. */
function readRecord(file) {
  if (!fs.existsSync(file)) return null;
  const record = parseJson(fs.readFileSync(file, 'utf8'));
  if (record?.name !== 'ravenseat' || !Array.isArray(record.profiles)) throw new Error(`${file} is not the record of this install`);
  return record;
}

const isLink = (p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** Copies the plugin beside the old one and puts it in its place; when that fails the old one is back. */
function placePlugin(source, plugin, rename) {
  const [fresh, old] = [`${plugin}.new`, `${plugin}.old`];
  for (const dir of [fresh, old]) fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(source, fresh, { recursive: true });
  fs.chmodSync(path.join(fresh, 'bin', 'ravenseat'), 0o755);
  const had = fs.existsSync(plugin);
  if (had) rename(plugin, old);
  try {
    rename(fresh, plugin);
  } catch (e) {
    if (had) rename(old, plugin);
    throw e;
  }
  try {
    fs.rmSync(old, { recursive: true, force: true });
  } catch {
    // error-ignored: a program still has the old copy open; the next run removes it
  }
}

/** Do the user's Codex hooks run from this folder? A file that cannot be read says no. */
function codexHooksUse(plugin, { home, env }) {
  try {
    const text = fs.readFileSync(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'hooks.json'), 'utf8');
    return text.includes(JSON.stringify(plugin).slice(1, -1));
  } catch {
    return false; // error-ignored: no hook file, so nothing to warn about
  }
}

/**
 * Installs, or with `undo` takes away, the user's own ravenseat. Returns the exit code.
 * @param {{ source: string, home: string, env?: NodeJS.ProcessEnv, platform?: string, dry?: boolean, undo?: boolean,
 *   windowsPath?: (mode: 'add'|'remove', entry: string) => string, rename?: (from: string, to: string) => void,
 *   out?: (line: string) => void, err?: (line: string) => void }} o
 *   source: the plugin folder to copy; windowsPath and rename: editWindowsPath and renameWithRetry, or a stand-in (tests)
 */
export function userInstall({ source, home, env = process.env, platform = process.platform, dry = false, undo = false, windowsPath = editWindowsPath, rename = renameWithRetry, out = console.log, err = console.error }) {
  const { root, plugin, bin, record: recordFile } = placesOf(home);
  const windows = platform === 'win32';
  const say = (line) => out(`${dry ? '[DRY] ' : ''}${line}`);
  const pathPlace = windows ? 'your user PATH' : profileFiles(home, env).join(', ');
  try {
    for (const p of [root, plugin, recordFile]) if (isLink(p)) throw new Error(`a link is in the way: ${p}`);
    const record = readRecord(recordFile);

    if (undo) {
      if (!record) {
        out(`There is no Ravenseat install in ${root}. Nothing changed.`);
        return 0;
      }
      if (codexHooksUse(plugin, { home, env })) {
        say(`NOTE: your Codex hooks run from ${plugin} and stop working without it. Take them away with "ravenseat setup --client codex --undo <id> --apply" first, or later with node ${path.join(source, 'scripts', 'orchestrator', 'ravenseat.mjs')} in place of ravenseat.`);
      }
      const places = [...(record.windowsPath ? ['your user PATH'] : []), ...record.profiles.map((p) => p.file)];
      say(`remove ${plugin}${places.length ? `, and ${bin} from ${places.join(', ')}` : ''}`);
      if (dry) return 0;
      // The PATH first: when it cannot be changed, the record is still there for another try.
      if (record.windowsPath) windowsPath('remove', bin);
      for (const p of record.profiles) takeFromProfile(p);
      for (const dir of [plugin, `${plugin}.new`, `${plugin}.old`]) fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(recordFile);
      if (fs.readdirSync(root).length === 0) fs.rmdirSync(root);
      out('Done. Open a new terminal: this one still has the old PATH.');
      return 0;
    }

    if (!record && fs.existsSync(plugin)) throw new Error(`${plugin} is there already and was not written by this install; move it away first`);
    if (bin.slice(path.parse(bin).root.length).includes(windows ? ';' : ':')) throw new Error(`${bin} cannot be on a PATH`);
    const { version } = parseJson(fs.readFileSync(path.join(source, '.claude-plugin', 'plugin.json'), 'utf8'));
    say(`${record ? `replace Ravenseat ${record.version} with ${version}` : `install Ravenseat ${version}`} in ${plugin}`);
    say(`put ${bin} on PATH, in ${pathPlace}`);
    if (dry) return 0;

    fs.mkdirSync(root, { recursive: true });
    const now = { name: 'ravenseat', version: record?.version ?? version, windowsPath: record?.windowsPath ?? false, profiles: record?.profiles ?? [] };
    const save = () => fs.writeFileSync(recordFile, `${JSON.stringify(now, null, 2)}\n`);
    save(); // before the copy, so a run that stops halfway can be run again or undone
    placePlugin(source, plugin, rename);
    now.version = version;

    let failed = [];
    if (windows) {
      try {
        if (windowsPath('add', bin) === 'added') now.windowsPath = true;
      } catch (e) {
        failed = [e.message];
      }
    } else {
      const r = addToProfiles(bin, { home, env });
      const before = new Map(now.profiles.map((p) => [p.file, p]));
      for (const p of r.files) if (!before.has(p.file)) before.set(p.file, p);
      now.profiles = [...before.values()];
      failed = r.failed;
    }
    save();
    const undoLine = 'To take it away: node scripts/install.mjs --user --undo';
    if (failed.length) {
      err(`Ravenseat is installed, but the PATH could not be changed (${failed.join('; ')}). Add this folder to your PATH yourself: ${bin}`);
      out(undoLine);
      return 1;
    }
    out('Done. Open a new terminal, and start Codex from there: a program that is open now still has the old PATH.');
    const shell = path.posix.basename(env.SHELL ?? '');
    if (!windows && shell && !/^(?:ba|z|da|k)?sh$/.test(shell)) out(`Your shell (${shell}) does not read these files: add ${bin} to its PATH yourself.`);
    out('Next, in your project: ravenseat setup --client codex --apply');
    out(undoLine);
    return 0;
  } catch (e) {
    err(`install --user${undo ? ' --undo' : ''}: ${e.message}`);
    return 1;
  }
}
