// =============================================================
// cli/cloud.mjs: the cloud commands: cloud, cloud-package and cloud-bundles.
//
// cloud* say which tasks suit a cloud session (and package them), from <remote>/<baseBranch> and the local changes.
// cloud setup and doctor share lib/cloudSetup.js. cloud settings and cloud set read and write the cloud part of queue.config.json.
// cloud collect brings finished sessions home: cloud done, a worktree, prepare-track and receive. Merge stays a step of its own.
//
// PICK-GATEWAY-2: the helpers other modules import (pulse lines, pulse-check items, setup facts, auto send) and cloud
// send live in cli/cloudParts.mjs, and `external` in cli/external.mjs. Collect starts `queue.mjs receive`, which gives
// this file a test-pick edge to cli/merge.mjs; only the cloud commands themselves carry it now, not their importers.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueCloud.test.ts, queueFeatures.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  a, BASE, branchFor, branchInfo, CLI, CONFIG, cut, die, edit, FOLDER, git, GIT_ROOT, gitRead, KK, L, positional, read, REMOTE, require, val,
  WIDTH,
} from './context.mjs';
import { logTime, minutes } from './tracks.mjs';
import { guardWeakening, logWeakened } from './settings.mjs';
import {
  checkLine, cloudAssess, cloudCheck, cloudContext, cloudParts, cloudSend, cloudSetupFacts, gitRemote, hiddenCloudWarnings,
  REMOTE_TIMEOUT_MS, usagePauseStop,
} from './cloudParts.mjs';

// Until queue.mjs dispatches `external` to cli/external.mjs itself (a WIRE line of PICK-GATEWAY-2), it still finds it here.
export { cmdExternal } from './external.mjs';

const CS = require('./lib/cloudSetup.js');

/** `cloud done` fetches a whole delivered branch, which may take longer than a pulse's check, but never forever. */
const DONE_FETCH_MS = 120_000;
/** A short child step of cloud collect (cloud done, prepare-track): its cap, so a hung child cannot hold the loop (LH-T6). */
const STEP_CHILD_MS = 120_000;
const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** How claude is logged in (never who), or null when it cannot be read. */
function claudeAuth() {
  const c = CS.claudeCommand();
  const r = spawnSync(c.command, [...c.before, 'auth', 'status'], { encoding: 'utf8', timeout: REMOTE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    return String(JSON.parse(r.stdout).authMethod ?? '') || null;
  } catch {
    return null;
  }
}

function cloudSetup() {
  const on = KK.featureOn('cloud', CONFIG);
  const facts = { ...cloudSetupFacts(), auth: claudeAuth() };
  const rows = CS.cloudSetupRows(facts);
  console.log(`Cloud tracks are ${on ? 'on' : 'off'}.${on ? '' : ` Turn them on with: ${CLI} cloud on`} This list changes nothing.\n`);
  for (const r of rows) {
    console.log(`${r.status.padEnd(4)}  ${r.name.padEnd(10)}  ${r.message}`);
    if (r.fix) console.log(`${' '.repeat(18)}fix: ${r.fix}`);
  }
  console.log(
    [
      '',
      `To use it: ${CLI} cloud shows what suits the cloud. ${CLI} cloud-start <id> opens a session in your terminal, and from there it runs on its own.`,
      `${CLI} cloud check says when it has finished (the pulse asks too). Then ${CLI} cloud collect <id> fetches it and runs the gates here, and ${CLI} merge <id> merges it, as for a local track.`,
      `What you can set: ${CLI} cloud settings.`,
      '',
      'To start without a terminal (optional, a scheduled task with an API trigger):',
      ...CS.routineSteps(CLI).map((l) => `  ${l}`),
    ].join('\n'),
  );
}

/** Changes the project's queue.config.json, everything else left as it is. */
function changeOwnConfig(change) {
  const file = KK.configFile();
  let text = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') die(`Could not read ${file}: ${e.message}`);
  }
  let own = {};
  if (text != null) {
    try {
      own = JSON.parse(text);
    } catch (e) {
      die(`${file} does not parse (${e.message}). Nothing changed.`);
    }
  }
  const next = `${JSON.stringify(change(own), null, 2)}\n`;
  fs.writeFileSync(file, text?.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
  return file;
}

/** `cloud on|off`: the one switch for all of the cloud part. Off keeps the settings, so on again gives the same setup. */
function cloudSwitch(on) {
  const file = changeOwnConfig((own) => ({ ...own, features: { ...(own.features ?? {}), cloud: on } }));
  const tabHidden = KK.boardSwitches(CONFIG, read()).showCloud === false;
  console.log(
    `Cloud is ${on ? 'on' : 'off'} (features.cloud in ${file}).` +
      (on
        ? ` What it needs: ${CLI} cloud setup. What you can set: ${CLI} cloud settings.${tabHidden ? ` The Cloud tab stays hidden, as you set it: ${CLI} board-setting cloud on.` : ''}`
        : ' The tab, the pulse lines and the offer are gone. Your settings are kept.'),
  );
  const out = read().tasks.filter(L.isCloud);
  if (!on && out.length)
    console.log(`Still out there: ${out.map((o) => o.id).join(', ')}. They keep running. ${CLI} cloud check, then cloud collect or cloud cancel, work while it is off.`);
}

/** `cloud settings`: everything that can be set, with its value. Reads the file, so it is right just after a change. */
function cloudSettings() {
  const fresh = KK.config({ fresh: true });
  const on = KK.featureOn('cloud', fresh);
  const rows = CS.cloudSettingsView(fresh.cloud);
  if (a.includes('--json')) return console.log(JSON.stringify({ on, settings: rows.map(({ key, value }) => ({ key, value })) }));
  console.log(`Cloud is ${on ? 'on' : 'off'}. ${on ? `Hide all of it: ${CLI} cloud off.` : `Turn it on: ${CLI} cloud on.`}\n`);
  for (const r of rows) console.log(`${r.key.padEnd(13)} ${String(r.value).padEnd(9)} ${r.help}`);
  console.log(`\nChange one: ${CLI} cloud set <setting> <value>, or the gear on the board. The Cloud tab alone: ${CLI} board-setting cloud on|off.`);
}

/** `cloud set <setting> <value>`. */
function cloudSet(key, text) {
  const r = CS.parseCloudSetting(key, text);
  if (r.error) die(`${r.error}. Nothing changed.`);
  // The weakening rule of `settings set` (cli/settings.mjs): collect auto weakens a guard (owner decision 2026-11-12), so
  // it needs --i-understand --by owner and is refused from a track worktree; the other values pass through.
  const g = guardWeakening(`cloud.${key}`, r.value, { raw: text, confirmWith: `${CLI} cloud set ${key} ${text}` });
  if (g.weak) logWeakened(g.row, g.now, r.value, g.by);
  const file = changeOwnConfig((own) => ({ ...own, cloud: { ...(own.cloud ?? {}), [key]: r.value } }));
  console.log(`cloud.${key} is ${r.value} (${file}).`);
}

// ---- cloud collect: bring finished sessions home ----------------------------------------------------------------------
/** The folder a branch is checked out in, or null. */
function worktreeOf(branch) {
  let path_ = null;
  for (const line of String(gitRead(['worktree', 'list', '--porcelain']) ?? '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) path_ = line.slice('worktree '.length);
    if (line === `branch refs/heads/${branch}`) return path_;
  }
  return null;
}

/** One finished session: cloud done, a worktree, prepare-track, receive. Returns the exit code of the step that stopped it. */
function collectOne(t) {
  // LH-T6: every step has a cap. prepare-track is short (STEP_CHILD_MS), cloud done also fetches (DONE_FETCH_MS);
  // receive runs the quick gates and the done command, so it gets the same budget as a tick's receive
  // (lib/supervisor.js stepTimeoutsMs, from the gate budget).
  const node = (capMs, cwd, script, ...args) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd, stdio: 'inherit', timeout: capMs, killSignal: 'SIGKILL' });
    if (r.error?.code === 'ETIMEDOUT') {
      console.error(`${t.id}: ${script} ${args[0] ?? ''} was stopped after ${Math.round(capMs / 1000)} s (its time cap). Run that step again by hand.`);
      return 1;
    }
    return r.status ?? 1;
  };
  const QUEUE = 'queue.mjs';
  const receiveMs = require('./lib/supervisor.js').stepTimeoutsMs(CONFIG).receive;
  const done = node(DONE_FETCH_MS + STEP_CHILD_MS, GIT_ROOT, QUEUE, 'cloud', 'done', t.id, '--branch', t.branch, '--sha', t.sha, '--quiet-steps');
  if (done !== 0) return done;
  const local = branchFor(t.id);
  let folder = worktreeOf(local);
  if (!folder) {
    folder = path.join(GIT_ROOT, '.claude', 'worktrees', `cloud-${t.id}`);
    if (git(['worktree', 'add', '-q', folder, local]) == null) {
      console.error(`${t.id}: could not make a worktree for ${local} in ${folder}. The task is in review; do the rest by hand: ${CLI} prepare-track, ${CLI} receive.`);
      return 1;
    }
  }
  const scratch = path.join(FOLDER, 'collect', t.id);
  fs.mkdirSync(scratch, { recursive: true });
  const prepared = node(STEP_CHILD_MS, folder, 'prepare-track.mjs', t.id, '--branch', local, '--continue', '--scratchpad', scratch);
  if (prepared !== 0) return prepared;
  return node(receiveMs, folder, QUEUE, 'receive', t.id, '--scratchpad', scratch);
}

/** `cloud collect [<id> ...] [--dry-run] [--force]`: one at a time, so the machine runs one set of gates. A red one does not stop the next. With explicit ids, --force also collects a pushed branch that lacks a finish marker. */
function cloudCollect(ids) {
  const r = cloudCheck();
  if (!r.reachable) die(`Could not read ${REMOTE}, so nothing is known about the cloud tracks. Their tasks are unchanged.`);
  const force = a.includes('--force');
  const finished = r.tasks.filter(
    (t) => (t.state === 'done' || (force && ids.length > 0 && t.state === 'pushed')) && (!ids.length || ids.includes(t.id)),
  );
  for (const id of ids) if (!finished.some((t) => t.id === id)) {
    const t = r.tasks.find((x) => x.id === id);
    console.log(t ? checkLine(t) : `${id}: not in a cloud session.`);
  }
  if (!finished.length) return console.log('Nothing finished in the cloud to collect.');
  if (a.includes('--dry-run')) {
    console.log(`Would collect ${finished.map((t) => t.id).join(', ')}: fetch the branch, make a worktree, run the quick gates here.`);
    return;
  }
  const red = [];
  for (const t of finished) {
    console.log(`\n--- ${t.id} ---`);
    if (collectOne(t) !== 0) red.push(t.id);
  }
  const green = finished.map((t) => t.id).filter((id) => !red.includes(id));
  console.log(`\nCollected: ${green.length ? `${green.join(', ')} (next: what receive said above, then ${CLI} merge <id>)` : 'none'}.${red.length ? ` Stopped: ${red.join(', ')} (see above).` : ''}`);
  if (red.length) process.exitCode = 1;
}

/** `ravenseat cloud-package` (the usage is at the top of queue.mjs). */
export function cmdCloudPackage() {
  // ---- Cloud: the package for a cloud session (cloud-start and cloud send make it themselves; this one shows it) ----
  // One id, or a bundle of at most 4 (total estimate <= about 120 min) done one after the other in the same cloud session.
  const ids = positional(1, ['--out']);
  if (!ids.length) die('cloud-package <id> [<id> ...] [--out <file>] [--force]');
  const queue = read();
  const parts = cloudParts(queue, ids, '--force makes the package anyway');
  hiddenCloudWarnings(parts);
  const pkg = L.cloudBundlePackage(parts, queue);
  const out = val('--out');
  if (out) {
    fs.writeFileSync(out, `${pkg}\n`);
    console.log(
      `Wrote the cloud package for ${ids.join(', ')} to ${out} (${pkg.length} chars). Start it with ${CLI} cloud-start ${ids.join(' ')} in a terminal, ` +
        `or ${CLI} cloud send ${ids.join(' ')} when cloud.start is routine.`,
    );
  } else process.stdout.write(`${pkg}\n`);
}

/** `ravenseat cloud-bundles` (the usage is at the top of queue.mjs). */
export function cmdCloudBundles() {
  // Proposals for bundles of cloud-suitable tasks (the same project/feature one after the other), by priority.
  const max = Number(val('--max') ?? L.cloudBundleMax());
  const maxMin = Number(val('--max-min') ?? L.CLOUD_BUNDLE_MIN);
  if (!(max >= 1) || !(maxMin > 0)) die('--max and --max-min must be numbers above 0');
  const queue = read();
  const context = cloudContext();
  const register = queue.projects ?? {};
  const candidates = queue.tasks
    .filter((o) => o.status === 'waiting' && cloudAssess(queue, o, context).suitability.suitable)
    .map((o) => ({
      id: o.id,
      project: L.projectFor(o, register),
      feature: o.feature ?? null,
      estimate: L.estimate(o),
      score: L.score(o, queue.tasks, Date.now(), register),
    }));
  const bundles = L.cloudBundles(candidates, { max, maxMin });
  // --json: machine-readable for queueBoard (the "Cloud" view), with a ready command per bundle.
  if (a.includes('--json')) {
    const titleJ = new Map(queue.tasks.map((o) => [o.id, o.title ?? '']));
    console.log(
      JSON.stringify({
        bundles: bundles.map((b) => ({
          ids: b.ids,
          minutes: b.minutes,
          areas: b.areas,
          titles: Object.fromEntries(b.ids.map((id) => [id, titleJ.get(id)])),
          command: `${CLI} ${CONFIG.cloud?.start === 'routine' ? 'cloud send' : 'cloud-start'} ${b.ids.join(' ')}`,
        })),
        sessions: L.cloudSessions(queue),
        max: L.cloudMax(),
        pushed: Boolean(context.pushedHead),
      }),
    );
    process.exit(0);
  }
  if (!bundles.length)
    console.log(
      `No cloud-suitable tasks now${context.pushedHead ? '' : ` (could not find ${REMOTE}/${BASE})`}.`,
    );
  const title = new Map(queue.tasks.map((o) => [o.id, o.title ?? '']));
  bundles.forEach((b, i) => {
    console.log(
      `Bundle ${i + 1}: ${b.ids.length} task(s), ${b.minutes} min · ${b.areas.join(' + ')}`,
    );
    for (const id of b.ids) console.log(cut(`  ${id.padEnd(12)} ${title.get(id)}`, WIDTH));
    console.log(`  → ravenseat cloud-package ${b.ids.join(' ')} --out <file>`);
  });
  const sessions = L.cloudSessions(queue);
  if (bundles.length) console.log(`\n${sessions} cloud session(s) running now (at most ${L.cloudMax()}).`);
}

/** `ravenseat cloud` (the usage is at the top of queue.mjs). */
export function cmdCloud() {
  const [under, id, ...more] = positional(1, ['--run', '--sha', '--branch']);
  const force = a.includes('--force');
  if (under === 'setup') return cloudSetup();
  if (under === 'on' || under === 'off') return cloudSwitch(under === 'on');
  if (under === 'settings') return cloudSettings();
  if (under === 'set') {
    if (!id || !more.length) die('cloud set <setting> <value>. See cloud settings.');
    return cloudSet(id, more[0]);
  }
  if (under === 'collect') return cloudCollect(id ? [id, ...more] : []);
  if (under === 'send')
    return void cloudSend(id ? [id, ...more] : []).catch((e) => die(`cloud send failed: ${e?.message ?? e}`));
  if (under === 'check') {
    const r = cloudCheck();
    if (a.includes('--json')) return console.log(JSON.stringify(r));
    if (!r.reachable) return console.log(`Could not read ${REMOTE}, so nothing is known about the cloud tracks. Their tasks are unchanged.`);
    if (!r.tasks.length) return console.log('Nothing in the cloud now.');
    for (const t of r.tasks) console.log(checkLine(t));
    return;
  }
  if (!under) {
    // Overview: the cloud sessions running, and the pending ones that are suitable.
    const queue = read();
    const inCloud = queue.tasks.filter(L.isCloud);
    console.log(`Cloud sessions (${inCloud.length} of at most ${L.cloudMax()}):`);
    if (!inCloud.length) console.log('  none');
    for (const o of inCloud)
      console.log(
        cut(
          `  ${o.id.padEnd(12)} started ${L.ageText(Date.now() - Date.parse(o.cloud.started))} ago` +
            `${o.cloud.execution ? ` · ${o.cloud.execution}` : ''}  ${o.title ?? ''}`,
          WIDTH,
        ),
      );
    const k = cloudContext();
    const suitable = queue.tasks
      .filter((o) => o.status === 'waiting')
      .filter((o) => cloudAssess(queue, o, k).suitability.suitable)
      .map((o) => ({ o, score: L.score(o, queue.tasks, Date.now(), queue.projects ?? {}) }))
      .sort((x, y) => y.score - x.score || x.o.id.localeCompare(y.o.id));
    console.log(
      `\nSuitable for the cloud now: ${suitable.length}${k.pushedHead ? '' : ` (could not find ${REMOTE}/${BASE})`}`,
    );
    for (const { o } of suitable.slice(0, 15))
      console.log(
        cut(
          `  ${o.id.padEnd(12)} ${String(o.class ?? '?').padEnd(2)} ${`${L.estimate(o)} min`.padEnd(7)} ${o.title ?? ''}`,
          WIDTH,
        ),
      );
    if (suitable.length > 15) console.log(`  ... and ${suitable.length - 15} more`);
    if (suitable.length)
      console.log(`\nStart: ${CLI} ${CONFIG.cloud?.start === 'routine' ? 'cloud send' : 'cloud-start'} <id>. Finished yet? ${CLI} cloud check. What it needs: ${CLI} cloud setup.`);
  } else if (under === 'start') {
    // More ids = a bundle in the same cloud session (the same --run).
    const ids = id ? [id, ...more] : [];
    if (!ids.length) die('cloud start <id> [<id> ...] [--run <session-id|url>] [--force]');
    const execution = val('--run') ?? null;
    if (execution != null && (!execution.trim() || execution.length > 300 || /\s/.test(execution)))
      die('--run must be the session id or link (without whitespace, at most 300 chars)');
    // Suitability needs git (the remote's baseBranch and local changes), so it is computed before the lock.
    const queue0 = read();
    const context = cloudContext();
    const suitability = {};
    for (const x of ids) {
      const o0 = queue0.tasks.find((y) => y.id === x);
      if (!o0) die(`Unknown task ${x}`);
      if (!L.isCloud(o0)) suitability[x] = cloudAssess(queue0, o0, context).suitability;
    }
    // A new start only: setting the run on a session that is already going uses nothing.
    if (Object.keys(suitability).length) usagePauseStop(force);
    const r = edit((queue) => {
      const s = L.cloudStart(queue, ids, { suitability, execution, force });
      if (s.error) die(s.error);
      return s;
    });
    for (const x of r.newOnes) logTime(x, 'cloud-start', execution ? `execution ${execution}` : 'without execution');
    if (r.newOnes.length)
      console.log(
        `Started in the cloud: ${r.newOnes.join(', ')}${execution ? ` (${execution})` : ''}. The cloud creates ${branchFor('<id>')} from ${REMOTE}/${BASE}.`,
      );
    if (r.left.length)
      console.log(
        `Already in the cloud: ${r.left.join(', ')}${execution ? `; the run is set to ${execution}` : ''}.`,
      );
    if (r.overridden.length) console.log(`--force overrode: ${r.overridden.join(' · ')}`);
    console.log(
      `${CLI} cloud check says when it has finished, from the marker on its branch. Then: ${CLI} cloud done <id> [--branch <branch the cloud pushed>] [--sha <sha>]. ` +
        `If it gives up (CLOUD-STOP): ${CLI} cloud cancel <id>.`,
    );
  } else if (under === 'done') {
    if (!id) die('cloud done <id> [--branch <branch>] [--sha <sha>]');
    const o0 = read().tasks.find((x) => x.id === id);
    if (!o0) die(`Unknown task ${id}`);
    if (!L.isCloud(o0)) die(`${id} is not in a cloud session (status ${o0.status}).`);
    const branch = val('--branch') ?? branchFor(id);
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/.test(branch) || branch.includes('..'))
      die(`Invalid branch name: ${branch}`);
    const sha = val('--sha') ?? null;
    if (sha != null && !/^[0-9a-f]{7,40}$/i.test(sha)) die(`Invalid sha: ${sha}`);
    // Fetch the branch the cloud pushed (and baseBranch, so the count is against what is pushed now).
    // Through gitRemote (ARK-1 T3): no password prompt, and a remote that does not answer stops after DONE_FETCH_MS
    // instead of holding the command forever.
    const fetched = gitRemote(
      ['fetch', '-q', REMOTE, `+refs/heads/${branch}:refs/remotes/${REMOTE}/${branch}`, `+refs/heads/${BASE}:refs/remotes/${REMOTE}/${BASE}`],
      { timeoutMs: DONE_FETCH_MS },
    );
    if (fetched == null)
      die(
        `Could not find ${branch} on ${REMOTE} (git fetch failed or took over ${DONE_FETCH_MS / 60_000} min). Did the cloud ` +
          'push to another branch? Use --branch <name>. A slow remote: run the same command again.',
      );
    const remove = `refs/remotes/${REMOTE}/${branch}`;
    const count =
      Number(git(['rev-list', '--count', `refs/remotes/${REMOTE}/${BASE}..${remove}`]) ?? 0) || 0;
    if (count < 1)
      die(`${REMOTE}/${branch} has no commits above ${REMOTE}/${BASE}; nothing to merge.`);
    // The finish marker is an empty commit, so a count alone would take a session that changed nothing for a delivery.
    if (!git(['diff', '--name-only', `refs/remotes/${REMOTE}/${BASE}...${remove}`]))
      die(`${REMOTE}/${branch} has no changes above ${REMOTE}/${BASE}; nothing to merge. If the session gave up: ${CLI} cloud cancel ${id}.`);
    const tips = git(['rev-parse', remove]);
    if (sha && git(['merge-base', '--is-ancestor', sha, remove]) == null)
      die(`${sha} does not exist on ${REMOTE}/${branch} (tip ${tips?.slice(0, 10)}).`);
    // The local queue branch on the cloud's commits, so merge-track and "Merge branch '<queue branch>'" (the external scan) work as
    // for a local track. If a local queue branch has commits that are not included, we stop instead of overwriting them.
    const local = branchFor(id);
    if (branch !== local) {
      const exists = git(['rev-parse', '-q', '--verify', `refs/heads/${local}`]) != null;
      if (exists && git(['merge-base', '--is-ancestor', `refs/heads/${local}`, remove]) == null)
        die(
          `Local ${local} has commits that are not on ${REMOTE}/${branch}; merge by hand (merge-track.mjs ${REMOTE}/${branch}).`,
        );
      if (git(['branch', '-f', local, remove]) == null)
        die(`Could not set ${local} to ${REMOTE}/${branch} (is it checked out in a worktree?).`);
    } else if (git(['rev-parse', '-q', '--verify', `refs/heads/${local}`]) == null) {
      if (git(['branch', local, remove]) == null) die(`Could not create ${local} at ${REMOTE}/${branch}.`);
    } else if (git(['merge-base', '--is-ancestor', `refs/heads/${local}`, remove]) != null) {
      // A failed move was ignored, so cloud done recorded a branch that still pointed at the old tip (audit 11.12).
      if (git(['branch', '-f', local, remove]) == null)
        die(`Could not set ${local} to ${REMOTE}/${branch} (is it checked out in a worktree?).`);
    } else {
      die(`Local ${local} has commits that are not on ${REMOTE}/${branch}; merge by hand.`);
    }
    const r = edit((queue) => {
      const s = L.cloudDone(queue, id, { branch, sha: sha ?? tips });
      if (s.error) die(s.error);
      return s;
    });
    logTime(
      id,
      'cloud-done',
      `${count} commit(s) on ${branch}, ${minutes(r.task.cloud.started, r.task.cloud.done)} min in the cloud`,
    );
    if (a.includes('--quiet-steps')) return void console.log(`${id}: completed in the cloud, review. ${count} commit(s) on ${REMOTE}/${branch}.`);
    console.log(
      [
        `${id}: completed in the cloud, review. ${count} commit(s) on ${REMOTE}/${branch} (tip ${String(tips).slice(0, 10)}).`,
        'Next, as for a local track. The gates run here and the evidence is recorded here, whatever the session says it ran:',
        `  1. git worktree add <folder> ${local}, then in <folder>: ${CLI} prepare-track ${id} --branch ${local} --continue   (the gates need a checkout with the shared links)`,
        `  2. ${CLI} receive ${id} --scratchpad <folder>   (runs the quick gates on the tip, and makes the review package)`,
        `  3. ${CLI} merge ${id}`,
        CONFIG.cloud?.deleteBranch === false
          ? `  4. git push ${REMOTE} --delete ${branch}   (cloud.deleteBranch is off; a session cannot delete branches, and an old one would get in the way of a new attempt)`
          : `  The merge removes ${branch} from ${REMOTE} too (cloud.deleteBranch); a session cannot delete branches, and an old one would get in the way of a new attempt.`,
      ].join('\n'),
    );
  } else if (under === 'cancel') {
    if (!id) die('cloud cancel <id>');
    const before = read().tasks.find((x) => x.id === id);
    const g = branchInfo(before?.branch ?? branchFor(id));
    const r = edit((queue) => {
      const s = L.cloudCancel(queue, id, { commits: g.commits });
      if (s.error) die(s.error);
      return s;
    });
    logTime(id, 'cloud-aborted', '');
    console.log(`${id}: the cloud session is aborted, the task is waiting again.`);
    if (r.warning) console.log(`WARNING: ${r.warning}`);
  } else {
    die('cloud [setup | settings | set <setting> <value> | on | off | start <id> [--run ...] | send <id> | check | collect [<id> ...] [--dry-run] [--force] | done <id> [--branch ...] [--sha ...] | cancel <id>]');
  }
}
