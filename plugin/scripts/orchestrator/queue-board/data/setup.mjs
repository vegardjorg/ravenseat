// =============================================================
// queue-board/data/setup.mjs: the install and the project setup the gear shows (server only, never served).
//
// The update banner (the installed version read once at start, the published one fetched at most once a day,
// updateNotice for the state), the setup panel of GET /api/settings (migrations, orchestrator, models, install, hooks
// and skills), the tidy line (counted in a worker thread, cached five minutes) and readJson. UXD-5 (G-11): update.drift, setup.duplicateHooks and
// tidy.scratch / tidy.idleAgents for board/settings.js healthLines, each only when there is something to say.
//
// Moved out of queue-board.mjs unchanged (SPLIT-1b). setupData(ctx) builds the functions once; the caches live in its
// closure and resetSetup() drops the tidy line (demo mode). The live paths and ctx.demoOn are getters on ctx; the
// install, the update cache and the setup record are read from the real folders at start, as before the split.
//
// Used by: queue-board.mjs (builds ctx; the server start calls refreshLatest), queue-board/api/settings.mjs and
// queue-board/data/state.mjs (updateNotice).
// Tested in: lib/__tests__/queueUpdate.test.ts, queueBoardSetup.test.ts, queueBoardSettingsGroups.test.ts, helperCustom.test.ts and the other
// tests that start the board server.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const T = require('../../lib/queueBoard.js');
const L = require('../../lib/queueLogic.js');
const U = require('../../lib/queueUpdate.js');
const { orNull } = require('../../lib/smallHelpers.js');

/**
 * HOOKS-3B: the Setup row naming the project's own hooks (config.hooks) that may approve, from lib/userHookPowers.js
 * setupLine; null when none may (the row is left out) or when the hooks cannot be read. Pure.
 * @param {object} config the queue configuration
 * @returns {string|null}
 */
export function userHookPowers(config) {
  try {
    const { hooks } = require('../../lib/userHooks.js').readHooks(config);
    return require('../../lib/userHookPowers.js').setupLine(hooks);
  } catch {
    return null; // error-ignored: no row
  }
}

/**
 * UXD-5 (G-11): the update notice with the version drift (lib/pluginInstall.js versionDrift) as `drift`, only when there
 * is any. No notice but a drift gives { drift } alone (board/start.js draws the drift lines without the other parts); no
 * drift gives the notice unchanged, so the shape stays as before when all is well. Pure.
 * @param {object|null} notice lib/queueUpdate.js notice
 * @param {object[]} drift versionDrift's list
 * @returns {object|null}
 */
export function withDrift(notice, drift) {
  const list = Array.isArray(drift) ? drift.filter((d) => d && (d.kind === 'restart' || d.kind === 'repo')) : [];
  if (!list.length) return notice ?? null;
  return { ...(notice ?? {}), drift: list };
}

/**
 * UXD-5 (G-11): the tidy row's health fields from lib/tidy.js scratchCandidates and idleAgentWorktrees:
 * { scratch?: { bytes, size, count }, idleAgents?: { bytes, size, count } }, each only when there is something to remove
 * (board/settings.js healthLines shows a line only over 100 MB). An idle agent worktree counts only when removable;
 * its bytes come from `sizeOf(path)` (lib/tidy.js folderSize). Pure apart from sizeOf.
 * @param {object[]} scratch scratchCandidates' list ({ bytes, capped })
 * @param {object[]} idle idleAgentWorktrees' list ({ path, removable })
 * @param {{ sizeText: Function, sizeOf?: Function }} io
 */
export function tidyHealth(scratch, idle, { sizeText, sizeOf = () => ({ bytes: 0, capped: false }) }) {
  const out = {};
  const pack = (items) => {
    const bytes = items.reduce((n, x) => n + (Number(x.bytes) || 0), 0);
    return { bytes, size: sizeText(bytes, items.some((x) => x.capped)), count: items.length };
  };
  const s = Array.isArray(scratch) ? scratch.filter(Boolean) : [];
  if (s.length) out.scratch = pack(s);
  const a = (Array.isArray(idle) ? idle : []).filter((w) => w?.removable).map((w) => ({ ...w, ...sizeOf(w.path) }));
  if (a.length) out.idleAgents = pack(a);
  return out;
}

/**
 * The tidy line in Settings > Git & Push (lib/tidy.js, roadmap 1b): the same count as doctor's tidy row, with the
 * command to copy. Read only, but it runs git status in every worktree (seconds), so the server asks for it through
 * tidyInWorker. { error, command } when the count fails; UXD-5 (G-11): old task scratch and idle agent worktrees only
 * when there are any.
 * @param {{ tasks: object[], terminalSince: object, config: object, gitRoot: string, folder: string, command: string }} input
 */
export function tidyCount({ tasks, terminalSince, config, gitRoot, folder, command }) {
  try {
    const TIDY = require('../../lib/tidy.js');
    const minAge = Number(config.tidy?.minAgeHours);
    const common = {
      main: gitRoot,
      base: String(config.baseBranch ?? 'main'),
      prefix: config.branchPrefix ?? 'queue/',
      tasks,
      sharedLinks: config.sharedLinks,
      production: config.productionBranch ?? null,
      exclude: config.excludeBranches ?? [],
      dataFolder: folder,
      lazyStatus: true,
      sharedFacts: {},
    };
    const t = TIDY.scan({ ...common, minAgeHours: Number.isFinite(minAge) && minAge >= 0 ? minAge : 3, sizes: 'removable' }).totals;
    const value = { worktrees: t.worktrees, branches: t.branches, size: TIDY.sizeText(t.worktreeBytes, t.capped), command, at: new Date().toISOString() };
    try {
      let all = tasks;
      try {
        all = require('../../lib/queueArchive.js').withArchive({ tasks: all }, folder).tasks ?? all;
      } catch {
        // error-ignored: the live tasks only
      }
      const scratch = TIDY.scratchCandidates({ tasks: all, terminalSince });
      const idle = TIDY.idleAgentWorktrees({ ...common, sizes: false });
      Object.assign(value, tidyHealth(scratch, idle, { sizeText: TIDY.sizeText, sizeOf: (p) => TIDY.folderSize(p) }));
    } catch {
      // error-ignored: no health lines; the count above stands
    }
    return value;
  } catch (e) {
    return { error: String(e?.message ?? e).split('\n')[0], command };
  }
}

/**
 * tidyCount in a worker thread of its own (this file, workerData.ravenseatTidyInput), so the server keeps answering while
 * git runs. Never rejects: a worker that cannot start, fails or stops gives { error, command }, as a failed count does.
 * @param {Parameters<typeof tidyCount>[0]} input
 * @param {(input: object) => import('node:worker_threads').Worker} [start]
 */
export function tidyInWorker(input, start = (i) => new Worker(new URL(import.meta.url), { workerData: { ravenseatTidyInput: i } })) {
  return new Promise((resolve) => {
    const fail = (e) => resolve({ error: String(e?.message ?? e).split('\n')[0], command: input.command });
    try {
      const worker = start(input);
      worker.on('message', resolve);
      worker.on('error', fail);
      worker.on('exit', (code) => fail(new Error(`the tidy count stopped (exit ${code})`))); // after a message: no effect
      worker.unref();
    } catch (e) {
      fail(e);
    }
  });
}

/** setupData(ctx): the builders bound to the server's context, with their caches in this closure. */
export function setupData(ctx) {
  const { CONFIG, MAIN_TREE, BASE, HERE, REAL } = ctx;

  // ---- The update banner (lib/queueUpdate.js) ------------------------------------------------------------------------
  // The installed version: the plugin manifest (setupSources finds it), or ravenseat-version.json next to the scripts in a vendored
  // install (install.mjs writes it). Read once: a plugin update installs into a new folder, so this board keeps its version.
  const INSTALL = (() => {
    const src = T.setupSources(HERE, REAL.GIT_ROOT, (f) => fs.existsSync(f));
    let version = null;
    try {
      const file = src.manifest ?? path.join(HERE, 'ravenseat-version.json');
      version = JSON.parse(fs.readFileSync(file, 'utf8')).version ?? null;
    } catch {
      version = null;
    }
    // Where the plugin was read from (IN-4 item 4, lib/pluginInstall.js updateHow), so the banner's steps update that
    // copy: a pin-local copy, the copy of install.mjs --user, a project or local install; null keeps the plain steps. Read once, like the version.
    let how = null;
    try {
      const PI = require('../../lib/pluginInstall.js');
      if (src.mode === 'plugin') how = PI.updateHow(PI.readFacts({ env: process.env, projectDir: MAIN_TREE, codeRoot: src.pluginRoot ?? HERE }));
    } catch {
      how = null; // error-ignored: the plain steps
    }
    return { mode: src.mode, version, how, pluginRoot: src.pluginRoot };
  })();
  const UPDATE_CACHE = path.join(REAL.FOLDER, 'update-check.json');
  const SETUP_RECORD = path.join(REAL.FOLDER, 'setup.json');
  // The published version. Fetched at start and then at most once per 12 hours (the cache on disk); null when unknown,
  // turned off or on any error (no message: the banner simply does not show).
  let latestPublished = null;
  async function refreshLatest() {
    if (typeof globalThis.fetch !== 'function') return;
    const r = await U.latestVersion({
      config: CONFIG,
      env: process.env,
      cacheFile: UPDATE_CACHE,
      fs,
      fetch: globalThis.fetch,
    });
    if (r) latestPublished = r.latest;
  }
  // UXD-5 (G-11): the version drift (lib/pluginInstall.js versionDrift) for a plugin install, read at most once a minute
  // (it reads Claude Code's plugin files and the repo's plugin.json, which a merge can change). [] on any error.
  const DRIFT_CACHE_MS = 60_000;
  let driftCache = null;
  function driftNow() {
    if (INSTALL.mode !== 'plugin') return [];
    if (driftCache && Date.now() - driftCache.at < DRIFT_CACHE_MS) return driftCache.value;
    let value = [];
    try {
      const PI = require('../../lib/pluginInstall.js');
      value = PI.versionDrift(PI.readFacts({ env: process.env, projectDir: MAIN_TREE, codeRoot: INSTALL.pluginRoot ?? HERE }));
    } catch {
      value = []; // error-ignored: no drift line
    }
    driftCache = { at: Date.now(), value };
    return value;
  }
  /** What the banner says now (null = nothing). The setup record is read on every state build (a tiny file). */
  const updateNotice = () =>
    // In demo mode the demo banner has the top; the update notice comes back on the real board.
    ctx.demoOn ? null : withDrift(noticeNow(), driftNow());
  const noticeNow = () =>
    U.notice({
      mode: INSTALL.mode,
      installed: INSTALL.version,
      latest: latestPublished,
      setupVersion: U.readSetupRecord(fs, SETUP_RECORD),
      projectFolder: MAIN_TREE,
      how: INSTALL.how,
      // IN-21: the copies the owner edited, read only when the steps are built (lib/projectFiles.js editedCopies).
      edited: () => (INSTALL.pluginRoot ? require('../../lib/projectFiles.js').editedCopies(INSTALL.pluginRoot, MAIN_TREE, REAL.FOLDER) : []),
      // The version closed on the board or with `ravenseat update dismiss` (the same file as the cache).
      dismissed: U.dismissedVersion(fs, UPDATE_CACHE),
    });

  /** A JSON file, or null when it is missing or broken. */
  function readJson(filePath) {
    return orNull(() => JSON.parse(fs.readFileSync(filePath, 'utf8'))); // node-safety-ok: a file with a BOM reads as null
  }

  /**
   * tidyCount for the live paths, kept for five minutes; requests that come while it runs share the one count. A reset
   * while it runs (demo mode) forgets it: its answer goes to who asked, never into the cache. A failed count
   * ({ error } or a rejection) is not kept either: the next request counts again.
   * @returns {Promise<object>}
   */
  const TIDY_CACHE_MS = 5 * 60_000;
  let tidyCache = null;
  let tidyRunning = null;
  async function tidySummary(queue, config) {
    if (tidyCache && Date.now() - tidyCache.at < TIDY_CACHE_MS) return tidyCache.value;
    if (tidyRunning) return tidyRunning;
    const command = `${require('../../lib/projectRoot.js').cliCommand()} tidy`;
    const run = (ctx.tidyRun ?? tidyInWorker)({
      tasks: queue.tasks ?? [],
      terminalSince: queue.terminal_since ?? {},
      config,
      gitRoot: ctx.GIT_ROOT,
      folder: ctx.FOLDER,
      command,
    });
    tidyRunning = run;
    try {
      const value = await run;
      if (tidyRunning === run && !value?.error) tidyCache = { at: Date.now(), value };
      return value;
    } finally {
      if (tidyRunning === run) tidyRunning = null; // a rejected count too, or every later request would get it
    }
  }

  /**
   * The config as it is on disk now (lib/queueConfig.js config({ fresh: true })); the start config when it cannot be read
   * or does not parse (configError), so a broken file does not hide a setting the board already had.
   */
  function freshConfig() {
    try {
      const cfg = require('../../lib/queueConfig.js').config({ fresh: true });
      return cfg?.configError ? CONFIG : cfg;
    } catch {
      return CONFIG; // error-ignored: the start config
    }
  }

  /** The setup in the settings panel (read only, from the real sources). */
  function setup(queue, stat) {
    // The migrations are shown only when the project has turned on the migration flow (config().migrations.folder).
    // FIX-GCM-PROMPT-1: read fresh, as the other board readers do (tracks.mjs), so a change after the board started shows.
    const m = freshConfig().migrations ?? {};
    let migrations = null;
    if (m.folder) {
      let files = [];
      let error = null;
      try {
        files = fs.readdirSync(path.join(ctx.GIT_ROOT, ...String(m.folder).split('/')));
      } catch (e) {
        error = e?.code ?? 'could not read the folder';
      }
      migrations = {
        folder: m.folder,
        error,
        next: queue.next_migr ?? null,
        highest: T.highestMigration(files, m.filePattern),
      };
    }
    const cursor = readJson(ctx.CURSOR);
    // Plugin install: the hooks and skills ship in the plugin folder. Vendored: they are in the project's .claude/.
    const src = T.setupSources(HERE, ctx.GIT_ROOT, (f) => fs.existsSync(f));
    const settings = readJson(src.hooksFile);
    const manifest = src.manifest ? readJson(src.manifest) : null;
    // UXD-5 (G-11): queue hooks a local settings file runs again next to the plugin (doctor's hooks row); plugin only.
    let duplicateHooks = null;
    if (src.mode === 'plugin') {
      try {
        const cli = require('../../lib/projectRoot.js').cliCommand();
        duplicateHooks = require('../../lib/setupSources.js').duplicateHooksWarning(MAIN_TREE, os.homedir(), cli, process.env);
      } catch {
        duplicateHooks = null; // error-ignored: no row
      }
    }
    return {
      ...(duplicateHooks ? { duplicateHooks } : {}),
      baseBranch: BASE,
      migrations,
      orchestrator: { ...L.orchestratorStatus(cursor), updated: cursor?.updated ?? null },
      models: stat.models,
      install: {
        mode: src.mode,
        name: manifest?.name ?? null,
        version: manifest?.version ?? null,
      },
      hooks: settings ? T.hooksCoverage(settings) : null,
      userHookPowers: userHookPowers(CONFIG),
      skills: T.skillsCoverage((name) =>
        fs.existsSync(path.join(src.skillsFolder, name, 'SKILL.md')),
      ),
      rules: T.SKILL_RULES.map((r) => r.text),
      rulesSource: T.SKILL_SOURCE,
    };
  }

  return {
    UPDATE_CACHE,
    refreshLatest,
    updateNotice,
    readJson,
    tidySummary,
    setup,
    /** Every cache of this module back to its start value (demo mode switched the paths behind them). */
    resetSetup() {
      tidyCache = null;
      tidyRunning = null;
      driftCache = null;
    },
  };
}

// This file as the tidy worker (tidyInWorker): one count, one message, then it ends.
if (!isMainThread && workerData?.ravenseatTidyInput && parentPort) parentPort.postMessage(tidyCount(workerData.ravenseatTidyInput));
