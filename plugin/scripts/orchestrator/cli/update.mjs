// =============================================================
// cli/update.mjs: the update notice for CLI users (roadmap 0u3) and `ravenseat update`.
//
// The board has shown a banner for a new version since 0.3 (lib/queueUpdate.js). Without the board nobody heard about
// one, so `ravenseat show` and `ravenseat doctor` now say it in one line:
//   ravenseat X is out (you have Y): claude plugin update ravenseat@ravenseat, then ravenseat setup --settings
// The rules (all in lib/queueUpdate.js, cliNotice):
//   - show only reads <dataFolder>/update-check.json, the board's cache. It never waits on the network: a cache older
//     than 12 hours starts a detached `ravenseat update refresh` (the board's latestVersion, same 3 s timeout), so the
//     answer is there next time. At most once a day per version in show (the `shown` stamp in the same file).
//   - doctor prints it as an INFO row every time, and when the cache is old it checks directly (3 s timeout): doctor
//     already reads the machine and the setup, and is run on purpose.
//   - quiet in --json, in an agent (a worktree, or QUEUE_AGENT_ROLE / QUEUE_ROLE), in CI (CI=true) and in hooks
//     (QUEUE_HOOK); never in the other commands, so agent output stays clean.
//   - off with updates.check false (the old name board.updateCheck false still works), DISABLE_UPDATES or
//     CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC. Off never stops any work.
//
// `ravenseat update`                  what is known: installed, the newest seen, when it was checked, what is dismissed;
//                                     with a newer version known, the two update steps (upgradeStepLines)
// `ravenseat update check`            FX-7: asks now (past the 12-hour cache) and prints the update steps for this install:
//                                     a plugin install gets exactly two (B7-UPGRADE-SIMPLIFY, lib/upgradeFlow.js
//                                     upgradeSteps): `claude plugin update <key> --scope <scope>`, then restart Claude
//                                     Code and run `ravenseat setup --upgrade`; a copy without the Claude Code plugin
//                                     gets its own installer instead
// `ravenseat update dismiss [<ver>]`  hides the notice for that version (default: the newest known) in show, doctor and on
//                                     the board (the same `dismissed` field the board's X writes) until a newer one is out
// `ravenseat update refresh`          internal: the background refresh show starts (silent, exit 0)
//
// The orchestrator pulse (pulseUpdateLines) asks the agent to tell the user in the chat, at most every 12 hours, with the
// steps the first time for a version (UPDATE-TELL-1). The morning brief has its own line (lib/morningBrief.js updateNews).
//
// After an update the first queue command upgrades the project's setup itself (upgradeSetupAtExit, UPGRADE-AUTO-1).
//
// Used by: queue.mjs (dispatch, upgradeSetupAtExit), cli/view.mjs (show), cli/doctor.mjs (doctor), cli/orchestrator.mjs (pulse).
// Tested in: lib/__tests__/queueUpdateCli.test.ts (rules), lib/__tests__/queueUpdateNotice.test.ts (end to end).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { a, CLI, CONFIG, FOLDER, HERE, MAIN_TREE, ROOT, require } from './context.mjs';

const U = require('./lib/queueUpdate.js');

/** <dataFolder>/update-check.json: the board's cache, also the CLI's dismissal and "shown" stamp. */
export const UPDATE_FILE = path.join(FOLDER, 'update-check.json');

/** The running install: { mode: 'plugin'|'vendored', version } (version null when it cannot be read). */
export function installInfo() {
  return require('./lib/pluginInstall.js').installedCopy(HERE, MAIN_TREE);
}

/**
 * The update command of the copy that runs here when it is not the plain one (IN-4 item 4, lib/pluginInstall.js
 * pinnedUpdate): a pin-local copy, the copy of install.mjs --user, a project or local install, or another pinned copy.
 * undefined for a user install of the plugin,
 * which keeps today's line. Reads local files only; never throws.
 */
export function installHow() {
  try {
    const src = require('./lib/setupSources.js').setupSources(HERE, MAIN_TREE, (f) => fs.existsSync(f));
    const PI = require('./lib/pluginInstall.js');
    return PI.pinnedUpdate(PI.readFacts({ env: process.env, projectDir: MAIN_TREE, codeRoot: src.pluginRoot ?? HERE })) ?? undefined;
  } catch {
    return undefined; // error-ignored: the plain command
  }
}

/** Why this run keeps quiet (json, agent, ci, hook), or null. A worktree is an agent's (tracks run in one). */
const quiet = () => U.quietReason({ argv: a, env: process.env, inWorktree: ROOT !== MAIN_TREE });

/**
 * The line for `ravenseat show`, or null. Reads the cache only; starts a background refresh when it is old. Records
 * that it was shown, so the next show the same day stays quiet. Never throws, never waits.
 */
export function showUpdateLine() {
  try {
    const inst = installInfo();
    const n = U.cliNotice({
      surface: 'show',
      config: CONFIG,
      env: process.env,
      fs,
      cacheFile: UPDATE_FILE,
      installed: inst.version,
      mode: inst.mode,
      quiet: quiet(),
      how: inst.mode === 'plugin' ? installHow() : undefined,
    });
    if (n.refresh && U.networkAllowed(process.env))
      U.startRefresh({ spawn, execPath: process.execPath, script: path.join(HERE, 'queue.mjs'), fs, cacheFile: UPDATE_FILE });
    if (n.line) U.markShown(fs, UPDATE_FILE, n.version);
    return n.line;
  } catch {
    return null;
  }
}

/**
 * doctor's rows: one INFO row when a newer version is out and not dismissed, otherwise none. With an old cache it
 * checks directly first (the board's latestVersion, 3 s timeout). Never WARN or FAIL, never throws.
 */
// how: the update command of the copy that runs here (lib/pluginInstall.js updateCommand, IN-2), from doctor.
export async function doctorUpdateRows({ how } = {}) {
  try {
    const q = quiet();
    if (q) return [];
    const inst = installInfo();
    const o = { surface: 'doctor', config: CONFIG, env: process.env, fs, cacheFile: UPDATE_FILE, installed: inst.version, mode: inst.mode, how };
    if (U.cliNotice(o).refresh && U.networkAllowed(process.env) && typeof globalThis.fetch === 'function')
      await U.latestVersion({ ...o, fetch: globalThis.fetch, url: U.manifestUrl(process.env) });
    const n = U.cliNotice(o);
    if (!n.line) return [];
    return [{ status: 'INFO', name: 'update', message: n.line, fix: `${CLI} update dismiss hides it until a newer version is out` }];
  } catch {
    return [];
  }
}

/**
 * UPDATE-TELL-1: the orchestrator pulse's request to tell the user about a new version, at most every 12 hours, with the
 * update steps for this install the first time (lib/queueUpdate.js pulseNotice). Reads the cache only; an old cache
 * starts the same detached refresh as show, so the next pulse knows. No line when the time cannot be written down: it
 * would come every round. Never throws, never waits. Wired from cli/orchestrator.mjs (pulse).
 * @returns {string[]}
 */
export function pulseUpdateLines() {
  try {
    const inst = installInfo();
    const how = inst.mode === 'plugin' ? howObject(inst) : null;
    const n = U.pulseNotice({
      config: CONFIG,
      env: process.env,
      fs,
      cacheFile: UPDATE_FILE,
      installed: inst.version,
      mode: inst.mode,
      how,
      projectFolder: MAIN_TREE,
      cli: CLI,
    });
    if (n.refresh && U.networkAllowed(process.env))
      U.startRefresh({ spawn, execPath: process.execPath, script: path.join(HERE, 'queue.mjs'), fs, cacheFile: UPDATE_FILE });
    return n.lines.length && U.markPulsed(fs, UPDATE_FILE, n.version) ? n.lines : [];
  } catch {
    return [];
  }
}

/** Where the plugin was read from as the board's steps want it (lib/pluginInstall.js updateHow), or null. Never throws. */
function howObject(inst) {
  try {
    const PI = require('./lib/pluginInstall.js');
    return PI.updateHow(PI.readFacts({ env: process.env, projectDir: MAIN_TREE, codeRoot: inst.pluginRoot ?? HERE })) ?? null;
  } catch {
    return null; // error-ignored: the plain user-install steps
  }
}

/**
 * `ravenseat update check` (FX-7, FEEDBACK #79): asks GitHub now, past the 12-hour cache, and says what is out with the
 * steps for this install. Writes the cache, so show, doctor, the pulse and the board know too. Exit 1 when the check
 * could not run (off, offline, no answer), so a script can tell.
 */
async function cmdUpdateCheck() {
  const inst = installInfo();
  const off = U.disabledReason(CONFIG, process.env);
  if (off) {
    console.log(`The check is off: ${off}. Nothing was fetched.`);
    process.exit(1);
  }
  if (!U.networkAllowed(process.env) || typeof globalThis.fetch !== 'function') {
    console.log('The check cannot go on the network here (a test run without a local URL, or no fetch). Nothing was fetched.');
    process.exit(1);
  }
  const r = await U.latestVersion({ config: CONFIG, env: process.env, cacheFile: UPDATE_FILE, fs, fetch: globalThis.fetch, url: U.manifestUrl(process.env), force: true });
  if (!r) {
    const known = U.readCache(fs, UPDATE_FILE);
    console.log(`Could not read the published version (offline, a timeout or a bad answer).${known ? ` Last seen: ${known.latest}, checked ${new Date(known.checkedAt).toISOString()}.` : ''}`);
    process.exit(1);
  }
  const installed = U.parse(inst.version) ? String(inst.version) : null;
  console.log(`Published: ravenseat ${r.latest} (checked now). Installed: ravenseat ${installed ?? 'unknown'} (${inst.mode}).`);
  const n = U.notice({ mode: inst.mode, installed, latest: r.latest, projectFolder: MAIN_TREE, how: inst.mode === 'plugin' ? howObject(inst) : null });
  if (!n?.newVersion) {
    console.log(installed ? 'You have the newest version.' : 'The installed version cannot be read, so nothing is compared.');
    return;
  }
  console.log(`What changed: ${n.newVersion.changelog}`);
  console.log('To update:');
  if (inst.mode === 'plugin') for (const l of upgradeStepLines(inst)) console.log(`  ${l}`);
  else n.newVersion.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.text}${s.command ? ` ${s.command}` : ''}`));
}

/**
 * B7-UPGRADE-SIMPLIFY (audit bolk 7, 4.2 point 3): the two update steps for the copy that runs here, with the exact
 * plugin key and scope (lib/upgradeFlow.js upgradeSteps): `claude plugin update <key> --scope <scope>`, then restart and
 * `ravenseat setup --upgrade`. Reads local files only; never throws (the plain user-install steps on an error).
 * @returns {string[]}
 */
export function upgradeStepLines(inst = installInfo()) {
  const UF = require('./lib/upgradeFlow.js');
  let facts = null;
  try {
    const PI = require('./lib/pluginInstall.js');
    facts = PI.readFacts({ env: process.env, projectDir: MAIN_TREE, codeRoot: inst.pluginRoot ?? HERE });
  } catch {
    facts = null; // error-ignored: the plain user-install steps
  }
  return UF.upgradeSteps(facts, { cli: CLI });
}

/** Set for the processes a command starts: only the command the user or the orchestrator ran upgrades the setup. */
const UPGRADE_ENV = 'QUEUE_SETUP_UPGRADE';
/**
 * Set in a process a plugin runs or led to (lib/userHooks.js, lib/pluginEvents.js), a launched task (lib/trackLauncher.js)
 * and a helper run (lib/ownerWait.js). Not in quietReason: that one also decides the update notice.
 */
const NOT_THE_USER = ['RAVENSEAT_PLUGIN', 'RAVENSEAT_PLUGIN_CHAIN', 'RAVENSEAT_TASK_ID', 'RAVENSEAT_HELPER_RUN'];

/**
 * UPGRADE-AUTO-1: the first fill, add, receive, merge or orchestrator pulse in the main tree that finds setup behind the
 * running plugin runs `setup --upgrade` itself and says it in one line (lib/upgradeFlow.js autoUpgrade). Not only at
 * session start: /reload-plugins changes the version inside a running session. An agent (a worktree or a role), CI and
 * hooks never do it, nor does a plugin, a launched task or a helper run (UPGRADE-FIX-1); show only reports.
 * At exit, so the command is done first: a merge refuses files that are not committed, and the upgrade changes files.
 * Only after exit code 0: a merge that stopped halfway never gets more files in its tree. The next command that works does it.
 * On stderr, so --json output stays clean. Never throws and never changes the exit code.
 */
export async function upgradeSetupAtExit() {
  try {
    if (process.env[UPGRADE_ENV] || U.quietReason({ env: process.env, inWorktree: ROOT !== MAIN_TREE }) || NOT_THE_USER.some((n) => process.env[n])) return;
    const inst = installInfo();
    if (!U.setupBehindLine({ mode: inst.mode, installed: inst.version, setupVersion: U.readSetupRecord(fs, path.join(FOLDER, 'setup.json')) })) return;
    process.env[UPGRADE_ENV] = 'parent';
    let steps = null;
    let failed = null;
    try {
      steps = await import('../setup.mjs'); // before the exit handler, which cannot wait
    } catch (e) {
      failed = `setup did not load (${e.message})`;
    }
    const refused = () => failed ?? require('./lib/approval/hostOwner.js').checkSetup(['--upgrade']);
    process.on('exit', (code) => {
      if (code) return;
      try {
        const line = require('./lib/upgradeFlow.js').autoUpgrade({ target: MAIN_TREE, dataDir: FOLDER, pluginRoot: inst.pluginRoot, steps, refused, cli: CLI });
        if (line) fs.writeSync(2, `${line}\n`);
      } catch {
        // error-ignored: the command's own result stands; show still says that setup is behind
      }
    });
  } catch {
    // error-ignored: the command goes on; show still says that setup is behind
  }
}

/** `ravenseat update [check | dismiss [<version>] | refresh]` (the usage is at the top of queue.mjs). */
export async function cmdUpdate() {
  const sub = a[1];
  if (sub === 'check') return cmdUpdateCheck();
  if (sub === 'refresh') {
    // The background refresh: silent, and never an error exit (nobody reads it).
    try {
      if (U.networkAllowed(process.env) && typeof globalThis.fetch === 'function')
        await U.latestVersion({ config: CONFIG, env: process.env, cacheFile: UPDATE_FILE, fs, fetch: globalThis.fetch, url: U.manifestUrl(process.env) });
    } catch {
      /* the next show tries again */
    }
    return;
  }
  const known = U.readCache(fs, UPDATE_FILE);
  if (sub === 'dismiss') {
    const version = a[2] && !a[2].startsWith('-') ? a[2] : known?.latest ?? null;
    if (!version) {
      console.log('No newer version is known yet; nothing to dismiss.');
      return;
    }
    if (!U.parse(version)) {
      console.error(`Not a version: ${version} (expected for example 1.2.3).`);
      process.exit(1);
    }
    if (!U.dismiss(fs, UPDATE_FILE, version)) {
      console.error(`Could not write ${UPDATE_FILE}.`);
      process.exit(1);
    }
    console.log(`The notice about ravenseat ${version} is hidden in show, doctor and on the board until a newer version is out.`);
    return;
  }
  if (sub && sub !== 'status') {
    console.error('Use: ravenseat update [check | dismiss [<version>]]');
    process.exit(1);
  }
  const inst = installInfo();
  const state = U.readState(fs, UPDATE_FILE);
  const off = U.disabledReason(CONFIG, process.env);
  console.log(`Installed: ravenseat ${inst.version ?? 'unknown'} (${inst.mode}).`);
  console.log(
    known
      ? `Newest seen: ${known.latest}, checked ${new Date(known.checkedAt).toISOString()}.`
      : 'Newest seen: not checked yet (ravenseat show starts a check in the background, doctor checks directly).',
  );
  if (U.dismissedVersion(fs, UPDATE_FILE)) console.log(`Dismissed: ${state.dismissed} (ravenseat update dismiss).`);
  if (off) console.log(`The check is off: ${off}.`);
  // A newer version is known: the two steps that take this install there (B7-UPGRADE-SIMPLIFY).
  if (inst.mode === 'plugin' && known?.latest && U.parse(inst.version) && U.compare(known.latest, inst.version) === 1) {
    console.log('To update:');
    for (const l of upgradeStepLines(inst)) console.log(`  ${l}`);
  }
}
