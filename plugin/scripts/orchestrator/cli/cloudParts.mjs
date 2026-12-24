// =============================================================
// cli/cloudParts.mjs: the cloud helpers other modules use, and cloud send.
//
// Suitability (cloudContext, cloudAssess, cloudParts), the read of the pushed cloud branches (cloudCheck, checkLine), the
// pulse lines and pulse-check items, the setup facts doctor shares, and cloud send / the auto send of fill.
// cloud send fires a scheduled task (lib/cloudFire.js), only when the owner has set cloud.start to routine and only when someone
// runs it. cloud check reads the pushed branches once; the pulse does the same at most every 5 minutes, so there is no loop here.
//
// Why a module of its own (PICK-GATEWAY-2): cli/cloud.mjs's collect step starts `queue.mjs receive`, which gives it a
// test-pick edge to cli/merge.mjs. run, orchestrator, doctor and pulseCheck import only these helpers, so they import
// them from here and no longer carry that edge. Nothing in this file may start queue.mjs with a command word.
// The code was moved as it was: same output, exit codes and files.
//
// Used by: cli/cloud.mjs, cli/run.mjs (tryAutoCloudSend), cli/orchestrator.mjs (cloudPulseLines),
// cli/doctor.mjs (cloudSetupFacts), cli/pulseCheck.mjs (cloudPulseItems).
// Tested in: lib/__tests__/queueCloud.test.ts, queueCloudTracks.test.ts, queueFeatures.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  a, BASE, CLI, CONFIG, die, edit, FOLDER, git, GIT_ROOT, gitRead, KK, L, missionFile, read, REMOTE, require, uncommittedPaths,
} from './context.mjs';
import { logTime } from './tracks.mjs';

const CF = require('./lib/cloudFire.js');
const CS = require('./lib/cloudSetup.js');
const GS = require('./lib/gitSync.js');

/** How often the pulse reads the remote for cloud tracks. */
const CHECK_EVERY_MS = 5 * 60 * 1000;
/** A remote that does not answer must not hold up a pulse. */
export const REMOTE_TIMEOUT_MS = 15_000;

// ---- queue.mjs cloud: suitability with git --------------------------------------------------------------------
/** <remote>/<baseBranch> and the paths changed locally since it (committed and not pushed, plus uncommitted). */
export function cloudContext() {
  const pushedHead =
    gitRead(['rev-parse', '-q', '--verify', `refs/remotes/${REMOTE}/${BASE}`])?.trim() || null;
  const changed = new Set();
  if (pushedHead) {
    const diff = gitRead(['diff', '--name-only', `refs/remotes/${REMOTE}/${BASE}...${BASE}`]);
    for (const s of String(diff ?? '').split('\n')) if (s.trim()) changed.add(s.trim());
  }
  for (const s of uncommittedPaths()) changed.add(s);
  return { pushedHead, changed: [...changed] };
}
/** The mission text and the suitability for one task. */
export function cloudAssess(queue, o, context = cloudContext()) {
  const file = missionFile(o);
  const text = file ? fs.readFileSync(file, 'utf8') : String(o.mission ?? '');
  const ownPath = file ? String(o.mission) : null;
  const suitability = L.cloudSuitable(queue, o.id, { ...context, missionText: text, ownPath });
  return { text, ownPath, suitability };
}
/** A cloud start during the usage limit pause would only fail, and it shares the plan's limits: exit 12, as for a local start. */
export function usagePauseStop(force) {
  const stop = L.usageLimitGuard();
  if (stop && !force) die(`${stop.message} One cloud start anyway: add --force.`, stop.code);
}

/** The parts of a package, with what makes them unsuitable. Refuses unless --force. */
export function cloudParts(queue, ids, usage) {
  const context = cloudContext();
  const parts = ids.map((id) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (!o) die(`Unknown task ${id}`);
    return { o, ...cloudAssess(queue, o, context) };
  });
  const reasons = [
    ...parts.flatMap((d) => d.suitability.reasons.map((g) => `${d.o.id}: ${g}`)),
    ...L.cloudBundleCap(parts.map((d) => d.o)).map((g) => `bundle: ${g}`),
  ];
  if (reasons.length) {
    const text = reasons.join('\n  ');
    if (!a.includes('--force')) die(`Not suitable for the cloud:\n  ${text}\n(${usage})`);
    // To stderr, so the package on stdout is clean (the board copies it).
    console.error(`WARNING: not suitable for the cloud (--force):\n  ${text}`);
  }
  return parts;
}

// ---- Noticing that a cloud track has finished ------------------------------------------------------------------------
/**
 * git against the remote, with a time limit (default REMOTE_TIMEOUT_MS) and never a prompt for a password. null when it
 * fails or runs out of time. `spawn` is node's spawnSync (a test passes its own to read the env).
 */
export function gitRemote(args, { timeoutMs = REMOTE_TIMEOUT_MS, spawn = spawnSync } = {}) {
  const r = spawn('git', args, {
    cwd: GIT_ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    // FIX-GCM-PROMPT-1: no terminal prompt and no Git Credential Manager window (GCM_INTERACTIVE=never).
    env: GS.quietGitEnv(process.env),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** What tipMessage returns when the tip is not in this repo and it was told not to fetch. */
const UNREAD = Symbol('unread');

/** The message of the tip, fetching it first when this repo does not have it yet (with fetch: false, UNREAD instead). */
function tipMessage(branch, sha, { fetch = true } = {}) {
  if (git(['cat-file', '-e', `${sha}^{commit}`]) == null) {
    if (!fetch) return UNREAD;
    if (gitRemote(['fetch', '-q', REMOTE, `+refs/heads/${branch}:refs/remotes/${REMOTE}/${branch}`]) == null) return null;
  }
  return git(['log', '-1', '--format=%B', sha]);
}

/**
 * One read of the remote for the tasks in the cloud: which of their two branches exist, and what the tip says. The state of a
 * task is nothing (no branch yet), pushed (no finish marker yet), done or stop. Fetches a tip it needs; never changes the queue.
 * With fetch: false nothing is fetched, and a tip that is not in this repo gives the state unread (for pulse-check).
 * @returns {{ reachable: boolean, tasks: { id: string, state: string, branch: string|null, sha: string|null, reason: string|null }[] }}
 */
export function cloudCheck(queue = read(), { fetch = true } = {}) {
  const inCloud = queue.tasks.filter(L.isCloud);
  if (!inCloud.length) return { reachable: true, tasks: [] };
  const refs = inCloud.flatMap((o) => L.cloudBranches(o.id)).map((b) => `refs/heads/${b}`);
  const listed = gitRemote(['ls-remote', '--heads', REMOTE, ...refs]);
  if (listed == null) return { reachable: false, tasks: [] };
  const tips = new Map();
  for (const line of listed.split('\n')) {
    const m = /^([0-9a-f]{7,64})\s+refs\/heads\/(.+)$/.exec(line.trim());
    if (m) tips.set(m[2], m[1]);
  }
  const tasks = inCloud.map((o) => {
    const found = L.cloudBranches(o.id).filter((b) => tips.has(b));
    let unread = null;
    for (const branch of found) {
      const message = tipMessage(branch, tips.get(branch), { fetch });
      if (message === UNREAD) {
        unread ??= branch;
        continue;
      }
      const marker = L.cloudMarker(message, o.id);
      if (marker) return { id: o.id, state: marker.kind, branch, sha: tips.get(branch), reason: marker.reason };
    }
    // Only without a fetch: a tip this repo has not seen may carry a finish marker, so it is a state of its own.
    if (unread) return { id: o.id, state: 'unread', branch: unread, sha: tips.get(unread), reason: null };
    return found.length
      ? { id: o.id, state: 'pushed', branch: found[0], sha: tips.get(found[0]), reason: null }
      : { id: o.id, state: 'nothing', branch: null, sha: null, reason: null };
  });
  return { reachable: true, tasks };
}

/** The line for one task, with the next step. The stop reason comes from outside, so it stays quoted data. */
export function checkLine(t) {
  if (t.state === 'done') {
    const byHand = `${CLI} cloud done ${t.id} --branch ${t.branch}`;
    const mode = CS.cloudSettingsView(CONFIG.cloud).find((s) => s.key === 'collect').value;
    const next =
      mode === 'off'
        ? `Next: ${byHand}`
        : mode === 'auto'
          ? `Run now (cloud.collect is auto): ${CLI} cloud collect ${t.id}. By hand: ${byHand}`
          : `Next, once the owner says yes: ${CLI} cloud collect ${t.id}. By hand: ${byHand}`;
    return `${t.id}: finished in the cloud (${t.branch} at ${t.sha.slice(0, 10)}). ${next}`;
  }
  if (t.state === 'stop')
    return (
      `${t.id}: stopped in the cloud, reason given: "${t.reason ?? 'none'}" (${t.branch}). Next: ${CLI} cloud cancel ${t.id}, and ` +
      `git push ${REMOTE} --delete ${t.branch}. If it needs something only found locally, give the task the label not-cloud.`
    );
  if (t.state === 'pushed')
    return (
      `${t.id}: pushed to ${t.branch} (${t.sha.slice(0, 10)}), no finish marker yet: still working, or look at the session on claude.ai/code. ` +
      `Only when that session shows it finished without the marker (never while it still works): ${CLI} cloud collect ${t.id} --force (or ${CLI} cloud done ${t.id} --branch ${t.branch}); never make a worktree by hand.`
    );
  return `${t.id}: nothing pushed yet.`;
}

/** For the pulse: only what needs doing, at most every CHECK_EVERY_MS, and it never gets in the pulse's way. */
export function cloudPulseLines(now = Date.now()) {
  try {
    const queue = read();
    if (!queue.tasks.some(L.isCloud)) return [];
    const file = path.join(FOLDER, 'cloud-check.json');
    let last = 0;
    try {
      last = Date.parse(JSON.parse(fs.readFileSync(file, 'utf8')).at) || 0;
    } catch {
      /* no earlier check */
    }
    if (now - last < CHECK_EVERY_MS) return [];
    fs.writeFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString() })}\n`);
    // Off hides the cloud, but work that is out there must not vanish with it.
    if (!KK.featureOn('cloud', CONFIG)) return [`Cloud is off, but still out there: ${queue.tasks.filter(L.isCloud).map((o) => o.id).join(', ')}. ${CLI} cloud check, then cloud collect or cloud cancel.`];
    return cloudCheck(queue).tasks.filter((t) => t.state === 'done' || t.state === 'stop').map((t) => `Cloud: ${checkLine(t)}`);
  } catch {
    return [];
  }
}

/**
 * For pulse-check (cli/pulseCheck.mjs): the cloud tracks that need the orchestrator, read-only. No fetch, no
 * cloud-check.json (that gate is the pulse's), so a tick can never change what the pulse later sees. `action` lines are
 * work for the orchestrator now; `owner` holds the finished tracks that wait on the owner's yes (cloud.collect ask).
 * @returns {{ action: string[], owner: string[] }}
 */
export function cloudPulseItems(queue = read()) {
  const out = { action: [], owner: [] };
  try {
    const inCloud = queue.tasks.filter(L.isCloud);
    if (!inCloud.length) return out;
    if (!KK.featureOn('cloud', CONFIG)) {
      out.action.push(`CLOUD: cloud is off, but still out there: ${inCloud.map((o) => o.id).join(', ')}. Next: ${CLI} cloud check`);
      return out;
    }
    const check = cloudCheck(queue, { fetch: false });
    if (!check.reachable) return out; // offline: the next tick tries again, like the pulse
    const mode = CS.cloudSettingsView(CONFIG.cloud).find((s) => s.key === 'collect').value;
    for (const t of check.tasks) {
      if (t.state === 'done') {
        if (mode === 'ask') out.owner.push(t.id);
        else
          out.action.push(
            `CLOUD ${t.id}: finished in the cloud (${t.branch}). Next: ` +
              (mode === 'auto' ? `${CLI} cloud collect ${t.id}` : `${CLI} cloud done ${t.id} --branch ${t.branch}`),
          );
      } else if (t.state === 'stop') out.action.push(`CLOUD ${t.id}: stopped in the cloud (${t.branch}). Next: ${CLI} cloud check`);
      else if (t.state === 'unread') out.action.push(`CLOUD ${t.id}: a new tip on ${t.branch}, not read yet. Next: ${CLI} cloud check`);
    }
  } catch {
    /* never stops the check, like the pulse's cloud step */
  }
  return out;
}

// ---- Setup ----------------------------------------------------------------------------------------------------------
/** The facts lib/cloudSetup.js needs, read locally. Doctor uses this too, so nothing here writes or goes online. */
export function cloudSetupFacts() {
  const own = CONFIG.cloud ?? {};
  const pushed = git(['rev-parse', '-q', '--verify', `refs/remotes/${REMOTE}/${BASE}`]) != null;
  return {
    remote: REMOTE,
    base: BASE,
    remoteUrl: git(['remote', 'get-url', REMOTE]) || null,
    pushed,
    unpushed: pushed ? Number(git(['rev-list', '--count', `refs/remotes/${REMOTE}/${BASE}..${BASE}`]) ?? 0) || 0 : 0,
    start: own.start ?? 'terminal',
    send: own.send ?? 'off',
    fireUrlValid: fireUrlOk(own.fireUrl),
    tokenSet: Boolean(process.env[CF.TOKEN_ENV]),
    maxSessions: L.cloudMax(),
    paused: L.usageLimitGuard()?.summary ?? null,
    setupScript: CS.suggestSetupScript(rootFiles()),
    ravenseat: CLI,
  };
}
function rootFiles() {
  try {
    return fs.readdirSync(GIT_ROOT);
  } catch {
    return [];
  }
}
const fireUrlOk = (url) => CF.validFireUrl(url, { allowLoopback: process.env.QUEUE_CLOUD_ALLOW_LOOPBACK === '1' });

// ---- cloud send: a session without a terminal ---------------------------------------------------------------------
/** Fires the scheduled task once. Only with cloud.start routine: starting something outward is the owner's choice. */
export async function cloudSend(ids) {
  const force = a.includes('--force');
  if (!ids.length) die('cloud send <id> [<id> ...] [--force]');
  const own = CONFIG.cloud ?? {};
  const TL = require('./lib/trackLauncher.js');
  const useLauncher = TL.isEnabled(CONFIG, 'track') && !fireUrlOk(own.fireUrl);
  if (!useLauncher) {
    if (own.start !== 'routine')
      die(`cloud send needs cloud.start set to "routine" in queue.config.json (it is "${own.start ?? 'terminal'}"). It starts a session on your plan, so it is off until you choose it. See ${CLI} cloud setup, or use ${CLI} cloud-start <id> in a terminal.`);
    if (!fireUrlOk(own.fireUrl))
      die(`cloud.fireUrl must be the trigger's URL, https://api.anthropic.com/v1/claude_code/routines/trig_.../fire. See ${CLI} cloud setup.`);
    const token = process.env[CF.TOKEN_ENV];
    if (!token) die(`The environment variable ${CF.TOKEN_ENV} is not set. See ${CLI} cloud setup.`);
  }
  const token = process.env[CF.TOKEN_ENV];
  usagePauseStop(force);
  const unpushed = Number(git(['rev-list', '--count', `refs/remotes/${REMOTE}/${BASE}..${BASE}`]) ?? 0) || 0;
  if (unpushed > 0 && !force)
    die(`${BASE} has ${unpushed} commit(s) not pushed to ${REMOTE}, and the session would start without them. Push ${BASE} first, or use --force.`);
  const queue0 = read();
  const parts = cloudParts(queue0, ids, '--force sends it anyway');
  hiddenCloudWarnings(parts);
  const pkg = L.cloudBundlePackage(parts, queue0);
  if (pkg.length > CF.FIRE_TEXT_MAX)
    die(`The package is ${pkg.length} characters; the endpoint takes at most ${CF.FIRE_TEXT_MAX}. Send fewer tasks at once, or shorten the mission.`);
  const suitability = Object.fromEntries(parts.map((d) => [d.o.id, d.suitability]));
  // Marked first, under the lock: the cap holds even when two sends race, and a session is never left without its task.
  const started = edit((queue) => {
    const s = L.cloudStart(queue, ids, { suitability, force });
    if (s.error) die(s.error);
    return s;
  });
  for (const x of started.newOnes) logTime(x, 'cloud-start', 'cloud send');
  let r;
  if (useLauncher) {
    // PLUGIN-DECIDE-2: a certain failure (it never ran, an error before it, or an exit status that is not 0) made no
    // session, so the new tasks wait again; a time-out can have made one. A launcher that ran leaves its mark either way.
    // The mark is set before the launcher runs, so it is there when this process is killed before the result is stored; it
    // is taken back when the launcher never ran.
    let lr;
    let before = null;
    const now = new Date().toISOString();
    try {
      const CL = require('./lib/clients/index.js');
      const pkgDir = path.join(FOLDER, 'cloud-packages');
      fs.mkdirSync(pkgDir, { recursive: true });
      const pkgFile = path.join(pkgDir, `cloud-${ids.join('-')}.md`);
      fs.writeFileSync(pkgFile, pkg);
      const firstTask = read().tasks.find((x) => x.id === ids[0]) ?? { id: ids[0], class: 'K' };
      const payload = TL.buildLaunchPayload(
        { task_id: firstTask.id, track_id: ids.join('+'), class: firstTask.class, branch: firstTask.branch ?? `queue/${firstTask.id}`, prompt_file: pkgFile, client: firstTask.client },
        { root: GIT_ROOT, baseBranch: BASE, scratchpad: pkgDir, mode: 'cloud', role: 'track', reason: 'cloud-send', pausedAccounts: require('./lib/usageLimit.js').pausedAccounts(require('./lib/usageLimit.js').read(FOLDER)) },
      );
      edit((queue) => {
        const mine = queue.tasks.filter((t) => ids.includes(t.id));
        before = new Map(mine.map((t) => [t.id, t.launcher_started]));
        for (const t of mine) TL.markStarted(t, { now, mode: 'cloud' });
      });
      lr = CL.launchThroughClient(payload, CONFIG, { root: GIT_ROOT, launchDir: pkgDir });
    } catch (e) {
      lr = { ok: false, error: `the launch stopped: ${e?.message ?? e}` };
    }
    if (before && !lr.ok && !lr.ran)
      edit((queue) => {
        for (const t of queue.tasks) {
          if (!before.has(t.id)) continue;
          if (before.get(t.id)) t.launcher_started = before.get(t.id);
          else delete t.launcher_started;
        }
      });
    r = lr.ok
      ? { ok: true, sessionId: lr.sessionId ?? lr.externalId, sessionUrl: lr.sessionUrl }
      : { ok: false, message: lr.error ?? 'tracks.launch failed', ...(lr.unclear ? {} : { created: false }) };
  } else {
    r = await CF.fireRoutine({ url: own.fireUrl, token, text: pkg });
  }
  if (r.ok) {
    // The id first: claude -p "..." --cloud <id> needs it for a follow-up, and the address is built from it.
    const execution = r.sessionId ?? r.sessionUrl ?? null;
    if (execution) edit((queue) => void L.cloudStart(queue, ids, { execution, force: true }));
    console.log(`Started in the cloud: ${ids.join(', ')}${r.sessionUrl ?? execution ? ` (${r.sessionUrl ?? execution})` : ''}. ${CLI} cloud check says when it has finished.`);
    return;
  }
  if (r.created === false) {
    edit((queue) => {
      for (const id of started.newOnes) L.cloudCancel(queue, id, { commits: 0 });
    });
    const refused = useLauncher ? `The launch failed (${r.message})` : `The endpoint refused (HTTP ${r.status}: ${r.message})`;
    for (const x of started.newOnes) logTime(x, 'cloud-aborted', useLauncher ? 'cloud send: the launch failed' : `cloud send refused: HTTP ${r.status}`);
    die(
      `${refused}, so no session started and ${started.newOnes.length ? `${started.newOnes.join(', ')} wait again` : 'the tasks stay as they were'}.` +
        (r.retryAfter ? ` It asks you to wait ${r.retryAfter} s (Retry-After).` : ''),
    );
  }
  die(
    `The answer was unclear (${r.status ? `HTTP ${r.status}: ` : ''}${r.message}), so a session may have started. Not sent again: every accepted call makes a new session. ` +
      `Look on https://claude.ai/code. If there is none: ${ids.map((id) => `${CLI} cloud cancel ${id}`).join('; ')}.`,
  );
}

/**
 * Opt-in automatic cloud routine dispatch called by `ravenseat fill` when `cloud.send` is `auto` (GitHub #8).
 * Returns { sent, fallback, unclear, lines, skippedReason }. Never throws: an unexpected error returns cleanly so fill continues locally.
 */
export async function tryAutoCloudSend({ uncommitted = [], skip = new Set(), localOnly = false, cap = Infinity } = {}) {
  try {
    const CAS = require('./lib/cloudAutoSend.js');
    const context = cloudContext();
    const unpushed = context.pushedHead
      ? Number(git(['rev-list', '--count', `refs/remotes/${REMOTE}/${BASE}..${BASE}`]) ?? 0) || 0
      : 0;
    return await CAS.autoCloudSend({
      cfg: CONFIG,
      env: process.env,
      cli: CLI,
      featureOn: KK.featureOn('cloud', CONFIG),
      L,
      readQueue: read,
      editQueue: edit,
      assess: (q, o) => cloudAssess(q, o, context),
      logTime,
      unpushed,
      usagePaused: Boolean(L.usageLimitGuard()),
      localOnly,
      uncommitted,
      skip,
      cap,
    });
  } catch (e) {
    return {
      sent: [],
      fallback: [],
      unclear: [],
      lines: [`CLOUD AUTO-SEND: failed (${e?.message ?? e}), continuing locally.`],
      skippedReason: 'error',
    };
  }
}

/**
 * FEEDBACK #77 / FR-16: the same one WARNING line as add, batch pack and make-mission when a mission has hidden bidi or
 * control characters (code points only, lib/helperScan.js), for cloud-package and cloud send (which builds and sends
 * the package itself, so nobody saw it before). To stderr, so a package on stdout stays clean. Always on and without a
 * switch: it stops nothing and costs no tokens.
 */
export function hiddenCloudWarnings(parts) {
  for (const d of parts) {
    const hidden = require('./lib/helperScan.js').hiddenCharWarning(d.o.id, d.text, 'mission');
    if (hidden) console.error(hidden);
  }
}
