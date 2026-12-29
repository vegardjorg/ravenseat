// =============================================================
// cli/ghWrite.mjs: the GitHub writes, each opt-in and asked (GH-3, GH-4, GH-5 of
// plans/trailhead-gsd-skills-vurdering-2026-11-20.md). Every write goes through lib/ghOutbound.js: a fixed template,
// the secret scan with a block on a hit, the empty-body refusal, the main session only, and one preview of exactly what
// will be posted that the post must match.
//
//   ravenseat issues report [--post] [--json]
//        GH-3, after a push: for each done task with an issue link whose merge commit is on <remote>/<baseBranch> and
//        that was not reported before, the fixed comment (task id, title, merge commit, the pushed tip and its checks,
//        "Posted by Ravenseat"). A pack (merged_from) reports the issues of its parts too, one comment per issue, with
//        the part's id and title and the pack's merge commit (ISSUE-LINK-KEEP-1). issues.onPush: off (default; one line, no gh call), comment, or close (closes the issue
//        with that comment). Without --post it is the preview and posts nothing. A post is recorded in
//        issue-reports.json in the data folder, so it is never posted twice. A failure to post never touches the push:
//        it is reported (NOT POSTED) and tried again on the next run.
//   ravenseat pr [--name <short-name>] [--post] [--json]
//        GH-4, a draft pull request for the batch instead of a push of the base: the merged tasks not yet on
//        <remote>/<baseBranch> go to ONE branch ravenseat/batch-<date> (with --name ravenseat/batch-<date>-<name>, so a second
//        delivery of the day is its own pull request, whose caveats name the open ones it also contains; FLOW-SHIP-1),
//        which must match push.allowBranches. It makes or
//        moves forward the local branch (never backwards), prints the push for the main session to run (so the push
//        guard and the batch rules judge it as any push), and after that push `--post` opens one draft pull request
//        with the fixed body. An open pull request for the branch is never opened again (the push updated it).
//        push.pr "draft" makes push-check point at this route; the command itself works on request either way.
//   ravenseat release-notes [<from-tag>] [--save] [--json] [--github --tag <name> [--post]]
//        GH-5, a release notes draft from the merged tasks since the tag (default: the newest tag on the base, or all
//        history), grouped Added / Changed / Fixed / Hardened (lib/releaseNotes.js). Local, no network: stdout, or
//        --save writes it to release-notes/ in the data folder. --github previews a DRAFT release for --tag on GitHub
//        (the base must be pushed); with --post it creates it. Never published, never marked latest.
//
// The yes: in the owner's own terminal (stdin a TTY) --post asks y/N here. From Claude Code the push guard asks first,
// with Claude Code's own dialog (lib/approvalAsk.js, rule outbound-github, approvals.ask), and names the targets and
// whether the repo is public, whatever approvals.ask says (ASK-OFF). The guard sees only the shell line, so without a
// TTY this command reads that line from the process tree and refuses a --post it does not hold literally
// (GH-POST-SPLIT-1, postLineRefusal: `a=--po; ravenseat pr ${a}st` got no dialog). In dontAsk and bypassPermissions
// the guard denies instead. In a session Codex or Antigravity leads, the owner's yes in its chat to a question with the
// whole command in it is what counts, checked by that client's hook first and once per post (CLIENT-GH-POST-1,
// lib/approval/hostOwner.js), and what is posted must have been previewed before that yes; a client that cannot be seen, or
// a shell below it whose line cannot, is refused there too. Queue agents are denied all
// of these by the push guard (they may run only the read-only queue commands), and the command refuses on a queue branch or
// in a linked worktree.
//
// Exit codes: 0 done (or nothing to do), 1 an error, a block or a failed post, 2 usage. QUEUE_GH replaces gh in the
// tests (cli/ghRun.mjs). Used by: queue.mjs (dispatch), cli/issues.mjs (issues report). Tested in
// __tests__/ghWrite.test.ts and __tests__/redteam/ghWrite.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { a, BASE, CLI, CONFIG, die, FOLDER, GIT_ROOT, gitRead, MAIN_TREE, PREFIX, queueBranchId, read, REMOTE, require, ROOT, val } from './context.mjs';
import { ghRunner } from './ghRun.mjs';

const GO = require('./lib/ghOutbound.js');
const MDG = require('./lib/mergeDanger.js');
const RN = require('./lib/releaseNotes.js');
const PB = require('./lib/pushBatch.js');
const GE = require('./lib/gateEvidence.js');
const BH = require('./lib/baseHealth.js');
const IL = require('./lib/issueLink.js');
const RV = require('./lib/repoVisibility.js');
const GI = require('./lib/githubIssues.js');
const QA = require('./lib/queueArchive.js');
const AA = require('./lib/approvalAsk.js');
const PG = require('./lib/pushGuard.js');
const HP = require('./lib/hostProcess.js');

// The GitHub write log, from the register (lib/store/families.js, family 'gh-write-ledger').
const LEDGER = path.join(FOLDER, require('./lib/store/families.js').family('gh-write-ledger').file);
const json = a.includes('--json');
const post = a.includes('--post');

// ---- shared ------------------------------------------------------------------------------------------------------

const norm = (p) => {
  const r = path.resolve(String(p)).replace(/\\/g, '/');
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

/** Stops outside the main session: a queue branch, or a linked worktree. */
export function refuseOutside(label) {
  const why = GO.mainSessionRefusal({ queueBranch: queueBranchId(), inWorktree: norm(ROOT) !== norm(MAIN_TREE) });
  if (why) die(`${label}: ${why}`);
}

/** owner/name of the origin remote, or a stop. */
export function repoOrStop(label) {
  const repo = IL.originRepo(RV.remoteUrlOf(GIT_ROOT, REMOTE ?? 'origin'));
  if (!repo) die(`${label}: the ${REMOTE ?? 'origin'} remote is not a GitHub repo, so there is nothing to post to. Nothing posted.`);
  return repo;
}

const sha = (ref) => String(gitRead(['rev-parse', '-q', '--verify', `${ref}^{commit}`]) ?? '').trim() || null;

/**
 * The open pull requests of `branch` in this repo. ok false: gh gave no answer, which is never "none open". One from a
 * fork is left out: anyone can open one there under the same branch name.
 * @returns {{ ok: boolean, open: { number: number, url: string }[], r: object }}
 */
export function openPrs(run, repo, branch) {
  const r = run(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number,url,isCrossRepository']);
  let list = null;
  try {
    list = r.code === 0 ? JSON.parse(r.out) : null;
  } catch {
    list = null; // error-ignored: an answer that does not parse is no answer (ok false below)
  }
  if (!Array.isArray(list)) return { ok: false, open: [], r };
  return { ok: true, open: list.filter((x) => x && x.isCrossRepository !== true), r };
}

/** The repo's visibility: the cache of any age, else one gh read (then cached), else unknown. Never the plain network. */
export function visibilityOf(run) {
  const remoteUrl = RV.remoteUrlOf(GIT_ROOT, REMOTE ?? 'origin');
  const c = RV.readCache(FOLDER, { any: true, remote: remoteUrl });
  if (c) return c.visibility;
  const remote = RV.parseRemote(remoteUrl);
  if (!remote || remote.host !== 'github') return 'unknown';
  const r = run(['repo', 'view', `${remote.owner}/${remote.name}`, '--json', 'visibility']);
  const v = r.code === 0 ? RV.fromGh(r.out) : null;
  if (!v) return 'unknown';
  try {
    RV.writeCache(FOLDER, { visibility: v, source: 'gh', remote: remoteUrl, checkedAt: new Date().toISOString() });
  } catch {
    // error-ignored: the answer is used, only asked again next time
  }
  return v;
}

/**
 * The merged task ids on the first-parent line from..to (from null: the whole line), in merge order.
 * cicd-RV98: read with pushBatch's BATCH_FORMAT, so the Queue-Task trailer (GITFLOW-1) names the task first and a
 * squash merge or a conventional commit subject still counts; the old subject rule stays only as the fallback.
 */
function mergedIds(from, to) {
  const range = from ? `${from}..${to}` : to;
  const out = gitRead(['log', '--first-parent', `--format=${PB.BATCH_FORMAT}`, range, '--']);
  if (out == null) return null;
  return PB.summarize(PB.parseRows(out), { prefix: PREFIX }).tasks;
}

/** The tasks of the queue and its archive. */
function allTasks() {
  return QA.withArchive(read(), FOLDER).tasks ?? [];
}

/**
 * The owner's yes for --post. A terminal asks y/N here; from Claude Code the approval dialog has asked before the
 * command ran (approvals.ask), so with it off nothing can ask and --post refuses. Under Codex or Antigravity the yes is
 * the one in the session's chat (lib/approval/hostOwner.js postRefusal), also when the client gives the command a terminal,
 * since the session itself could type the y there. For the same reason a hidden client that is the recorded or last host is
 * refused before the terminal and approvals.postOutsideClaude are looked at.
 */
async function confirmed(label, summary) {
  const list = skipsPostCheck() ? null : processTree();
  const shown = Date.parse(GO.readPreview(FOLDER)?.since); // node-safety-ok: postRefusal refuses a time that is not finite
  const held = require('./lib/approval/hostOwner.js').postRefusal(list, { name: a[0], args: a.slice(1), config: CONFIG }, { folder: FOLDER, shown });
  if (held === null) return true;
  if (held) die(`${label}: ${held} Nothing posted.`);
  if (process.stdin.isTTY) {
    const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(`${label}: ${summary} Post it? [y/N] `);
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      rl.close();
    }
  }
  if (!AA.setupOf(CONFIG).post)
    die(
      `${label}: --post needs your yes, and approvals.ask is off, so the approval dialog cannot ask. Run it in your own ` +
        'terminal (it asks y/N there), or turn approvals.ask on. Nothing posted.',
    );
  const why = postLineRefusal(list);
  if (why) die(`${label}: ${why} (it asks y/N there). Nothing posted.`);
  return true;
}

// GH-POST-SPLIT-1: the push guard (hook-push-guard.mjs, lib/approvalAsk.js rule outbound-github) asks for a post only
// when the shell line holds a literal --post, so `a=--po; ravenseat pr ${a}st` reached here with no dialog. Without a
// TTY, ghWrite reads the line Claude Code ran (the command line of the shell that Claude Code started, from the process
// tree) and refuses a --post it does not hold. Fail closed: a tree that cannot be read, no Claude Code process in it, or
// a line that is not visible (the PowerShell tool hands its script over in an env value) all refuse. A script or CI that
// posts with no terminal and no Claude Code needs approvals.postOutsideClaude true (review r1 M1).
// QUEUE_POST_PROCESSES: a JSON list of { pid, ppid, name, cmd } instead of the machine's (tests); honoured only with
// QUEUE_GH, so it never judges a real gh. With QUEUE_GH alone (the gh test module) the check is skipped: that module,
// not gh, does the post.
const { exe: CLAUDE_PROCESS, script: CLAUDE_CLI } = HP.PROGRAMS.claude;
const LITERAL_POST = /--post\b/i;

/** The gh test module without a list of its own: that module does the post, never gh. */
const skipsPostCheck = () => Boolean(process.env.QUEUE_GH && !process.env.QUEUE_POST_PROCESSES);

/** The process list for the walk, or null when it cannot be read. */
function processTree() {
  if (process.env.QUEUE_GH && process.env.QUEUE_POST_PROCESSES) {
    try {
      return JSON.parse(fs.readFileSync(process.env.QUEUE_POST_PROCESSES, 'utf8'));
    } catch {
      return null;
    }
  }
  return HP.readProcesses();
}

/**
 * Why a --post without a TTY is refused (the line Claude Code ran does not hold it literally), or null.
 * Review r1 M1: CLAUDECODE and the process chain are both in the caller's hands (`(CLAUDECODE= ravenseat pr ${a}st) &`
 * orphans the call from Claude Code), so no Claude Code process above this command refuses too, unless the owner opted
 * in with approvals.postOutsideClaude true in queue.config.json (a control file the push guard protects; for scripts
 * and CI that post with no terminal and no Claude Code). With no client to be seen, no yes can be checked, so the only way it
 * names is the owner's own terminal.
 */
function postLineRefusal(list) {
  if (skipsPostCheck()) return null;
  const optIn = CONFIG?.approvals?.postOutsideClaude === true;
  const hidden = (why) => (optIn ? null : `${why}, so a yes to this post cannot be checked here. Run it in your own terminal`);
  const seen = (why) => `${why}, so the approval dialog did not ask for this post. Write --post as one literal word in a Bash tool line, or run it in your own terminal`;
  if (!Array.isArray(list)) return hidden('the process tree could not be read');
  const isClaude = (p) => CLAUDE_PROCESS.test(path.basename(String(p.name ?? '').replace(/\\/g, '/'))) || CLAUDE_CLI.test(String(p.cmd ?? ''));
  // The chain from the parent up to the root. The OUTERMOST Claude Code process counts: a line can start a copy of a
  // shell named claude below it, never above it.
  const chain = HP.chainAbove(list);
  let top = -1;
  chain.forEach((p, i) => {
    if (isClaude(p)) top = i;
  });
  if (top < 0) return hidden('no Claude Code process was found above this command, nor Codex or Antigravity (a sandbox can hide them; and approvals.postOutsideClaude is not on)');
  const child = top > 0 ? chain[top - 1] : null;
  if (!child) return seen('the command line Claude Code ran could not be read');
  if (/CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT/.test(String(child.cmd ?? ''))) return seen('the PowerShell tool hands its line over out of sight, so the line cannot be read');
  return LITERAL_POST.test(String(child.cmd ?? '')) ? null : seen('--post was not written as one literal word in the command line Claude Code ran');
}

/**
 * The preview and, with --post, the posts. items: [{ target, action, title?, body, args, key? }]. Blocked items are
 * named with their problems and never shown or posted (their text is what the guard stopped).
 * @returns {Promise<{ posted: object[], failed: object[], blocked: object[] }>}
 */
async function previewAndPost({ label, kind, what, repo, visibility, items, run, onPosted = () => {} }) {
  const checked = items.map((x) => ({ ...x, guard: GO.check({ body: x.body, title: x.title ?? null, cfg: CONFIG }) }));
  const ok = checked.filter((x) => x.guard.ok);
  const blocked = checked.filter((x) => !x.guard.ok);
  if (!post) {
    if (json) {
      console.log(JSON.stringify({ ok: true, kind, repo, visibility, posts: ok.map(({ target, action, title, body }) => ({ target, action, title, body })), blocked: blocked.map((x) => ({ target: x.target, problems: x.guard.problems })) }));
    } else {
      if (ok.length) console.log(GO.previewLines({ what, repo, visibility, items: ok }).join('\n'));
      for (const x of blocked) console.log(`BLOCKED ${x.action} ${x.target}: ${x.guard.problems.join('; ')}. Not shown and never posted; fix the task's title.`);
      if (ok.length) console.log(`\nNothing posted. To post exactly this: ${CLI} ${a.filter((x) => x !== '--json').join(' ')} --post (you are asked first).`);
    }
    if (ok.length) GO.writePreview(FOLDER, { kind, repo, visibility, items: ok });
    return { posted: [], failed: [], blocked };
  }
  for (const x of blocked) console.log(`BLOCKED ${x.action} ${x.target}: ${x.guard.problems.join('; ')}. Not posted.`);
  if (!ok.length) return { posted: [], failed: [], blocked };
  const mismatch = GO.previewMismatch(GO.readPreview(FOLDER), { kind, items: ok });
  if (mismatch) die(`${label}: ${mismatch}. Nothing posted.`);
  if (!(await confirmed(label, GO.dialogSummary({ kind, repo, visibility, items: ok })))) die(`${label}: not confirmed. Nothing posted.`);
  const posted = [];
  const failed = [];
  for (const x of ok) {
    const r = run(x.args);
    if (r.code === 0 && !r.missing) {
      const url = (String(r.out).match(/https:\/\/github\.com\/\S+/) ?? [null])[0];
      posted.push({ target: x.target, action: x.action, url });
      onPosted(x, url);
      console.log(`POSTED ${x.action} ${x.target}${url ? ` (${url})` : ''}`);
    } else {
      const f = GI.failure(r);
      failed.push({ target: x.target, action: x.action, reason: f.message });
      console.log(`NOT POSTED ${x.action} ${x.target}: ${f.message}. Fix: ${f.fix}. Tried again on the next run.`);
      if (f.kind === 'auth' || f.kind === 'missing' || f.kind === 'network') break;
    }
  }
  try {
    fs.rmSync(GO.previewFile(FOLDER), { force: true });
  } catch {
    // error-ignored: a used preview no longer matches anything new anyway
  }
  return { posted, failed, blocked };
}

// ---- GH-3: issues report -----------------------------------------------------------------------------------------

function readLedger() {
  try {
    const x = JSON.parse(fs.readFileSync(LEDGER, 'utf8'));
    return x && typeof x.reported === 'object' && x.reported ? x : { reported: {} };
  } catch {
    return { reported: {} };
  }
}

function writeLedger(ledger) {
  fs.mkdirSync(FOLDER, { recursive: true });
  require('./lib/store/fileBackend.js').writeText(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`, { mkdir: false });
}

/**
 * ISSUE-LINK-KEEP-1: the issues a merged task answers, one row per issue: its own link, then those of the tasks packed
 * or folded into it (merged_from, at any depth). A part is cancelled, so it is never a candidate itself; one that has
 * its own merge commit is left to its own report. A part's row has the part's id and title, so its issue never shows
 * the titles of the other parts. The key of the own link is the one used before, a part's has the issue in it.
 */
function issuesOf(task, byId) {
  const base = `${task.id}@${task.merge_commit}`;
  const rows = [];
  const seen = new Set();
  const visited = new Set([task.id]);
  const take = (t, own) => {
    const view = IL.issueView(t.issue);
    if (!view) return;
    const target = `${view.repo}#${view.number}`;
    if (seen.has(target.toLowerCase())) return;
    seen.add(target.toLowerCase());
    rows.push({ key: own ? base : `${base} ${target.toLowerCase()}`, base, target, issue: view, id: t.id, title: t.title, merge_commit: task.merge_commit });
  };
  const walk = (t) => {
    for (const id of Array.isArray(t.merged_from) ? t.merged_from : []) {
      const part = byId.get(id);
      if (!part || visited.has(id)) continue;
      visited.add(id);
      if (part.merge_commit) continue;
      take(part, false);
      walk(part);
    }
  };
  take(task, true);
  walk(task);
  return rows;
}

/** Was this issue reported for this merge before, under its own key or another one of the same task and commit? */
function wasReported(ledger, row) {
  if (ledger.reported[row.key]) return true;
  return Object.entries(ledger.reported).some(
    ([key, x]) => (key === row.base || key.startsWith(`${row.base} `)) && String(x?.target ?? '').toLowerCase() === row.target.toLowerCase(),
  );
}

/** `ravenseat issues report [--post]`. */
export async function cmdIssuesReport() {
  const label = 'ISSUES REPORT';
  const mode = GO.onPushOf(CONFIG);
  if (mode === 'off') {
    const line = `${label}: off (issues.onPush is off), so nothing is posted to GitHub. Turn it on with issues.onPush "comment" or "close" in queue.config.json.`;
    console.log(json ? JSON.stringify({ ok: true, off: true }) : line);
    return;
  }
  refuseOutside(label);
  const repo = repoOrStop(label);
  const remoteRef = `refs/remotes/${REMOTE}/${BASE}`;
  const tip = sha(remoteRef);
  if (!tip) {
    console.log(json ? JSON.stringify({ ok: true, posts: [] }) : `${label}: ${REMOTE}/${BASE} is not known here yet (nothing pushed), so there is nothing to report.`);
    return;
  }
  const ledger = readLedger();
  const tasks = allTasks();
  const byId = new Map(tasks.map((t) => [t?.id, t]));
  const candidates = tasks
    .filter((t) => t?.status === 'done' && /^[0-9a-f]{40}$/i.test(String(t.merge_commit ?? '')))
    .flatMap((t) => {
      const rows = issuesOf(t, byId).filter((x) => !wasReported(ledger, x));
      return rows.length && gitRead(['merge-base', '--is-ancestor', t.merge_commit, remoteRef]) !== null ? rows : [];
    });
  if (!candidates.length) {
    console.log(json ? JSON.stringify({ ok: true, posts: [] }) : `${label}: nothing to report (no merged and pushed task with an issue link that is not reported yet).`);
    return;
  }
  const run = await ghRunner();
  const others = candidates.some((t) => t.issue.repo.toLowerCase() !== repo.toLowerCase());
  const visibility = others ? 'unknown' : visibilityOf(run);
  // dp1 r1 #10: the push proof (a full run on the tip, or a delta proof), as push-check reads it.
  const proof = GE.pushProof({ folder: FOLDER, sha: tip, cfg: CONFIG, git: gitRead });
  const fullGate = proof.verdict;
  const items = candidates.map((t) => {
    const n = String(t.issue.number);
    const body = GO.commentBody({ id: t.id, title: t.title, mergeCommit: t.merge_commit, tip, fullGate, action: mode, proofText: proof.text });
    return {
      key: t.key,
      target: t.target,
      action: mode === 'close' ? 'close' : 'comment',
      body,
      args: mode === 'close' ? ['issue', 'close', n, '--repo', t.issue.repo, '--comment', body] : ['issue', 'comment', n, '--repo', t.issue.repo, '--body', body],
    };
  });
  const r = await previewAndPost({
    label,
    kind: 'issues-report',
    what: mode === 'close' ? 'issue close(s) with a comment' : 'issue comment(s)',
    repo,
    visibility,
    items,
    run,
    onPosted: (x, url) => {
      const l = readLedger();
      l.reported[x.key] = { at: new Date().toISOString(), target: x.target, action: x.action, url };
      writeLedger(l);
    },
  });
  if (post && json) console.log(JSON.stringify({ ok: !r.failed.length && !r.blocked.length, ...r }));
  if (post && (r.failed.length || r.blocked.length)) process.exit(1);
}

// ---- GH-4: the draft pull request --------------------------------------------------------------------------------

function gitWrite(args) {
  execFileSync('git', args, { cwd: GIT_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

/** The caveats of a batch, in words (fixed texts). */
function caveatsOf({ fullGate, health, count }) {
  const out = [];
  if (fullGate === 'red') out.push('the full gate is red on this tip');
  if (fullGate === 'missing') out.push('the full gate has not run on this tip');
  if (health === 'red') out.push('the base is red at this tip');
  if (health === 'unknown') out.push('the base gate has not checked this tip');
  const min = PB.pushSetup(CONFIG).minTasks;
  if (min && count < min) out.push(`a small batch (${count} of push.minTasks ${min})`);
  return out;
}

/**
 * FLOW-SHIP-1, for `pr --name`: the other open pull requests whose commits the new branch holds too, as caveats of the
 * body, so the preview and the posted text both say it. One gh read. What cannot be read or compared is said, never left
 * out; the pull requests of other branches that are not fetched here share one line.
 */
function sharedCaveats({ run, repo, branch, tip, remoteBase }) {
  const r = run(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', 'number,headRefName,headRefOid']);
  let open = null;
  try {
    open = r.code === 0 ? JSON.parse(r.out) : null;
  } catch {
    open = null;
  }
  if (!Array.isArray(open)) return ['the open pull requests could not be read, so this branch may also contain the commits of one'];
  const out = [];
  const notHere = [];
  for (const p of open) {
    const number = Number(p?.number);
    if (!Number.isInteger(number) || p.headRefName === branch) continue;
    const ours = /^ravenseat\/batch-[a-z0-9-]+$/.test(String(p.headRefName ?? '')) ? p.headRefName : null;
    const head = (/^[0-9a-f]{40,64}$/i.test(String(p.headRefOid ?? '')) ? sha(p.headRefOid) : null) ?? (ours ? sha(`refs/remotes/${REMOTE}/${ours}`) : null);
    if (!head && !ours) {
      notHere.push(`#${number}`);
      continue;
    }
    const from = head ? String(gitRead(['merge-base', head, tip]) ?? '').trim() : '';
    const n = from ? Number(String(gitRead(['rev-list', '--count', from, ...(remoteBase ? [`^${remoteBase}`] : []), '--']) ?? 'x').trim()) : NaN;
    if (!Number.isFinite(n)) out.push(`the open pull request #${number} could not be compared with this branch (git fetch, then run this again); it may hold the same commits`);
    else if (n) out.push(`this branch also contains ${n} commit(s) of the open pull request #${number}${ours ? ` (${ours})` : ''}, so merging this one merges those too`);
  }
  if (notHere.length) out.push(`not compared, since their commits are not fetched here: the open pull request(s) ${notHere.join(', ')}`);
  return out;
}

/** `ravenseat pr [--name <short-name>] [--post]`. */
export async function cmdPr() {
  const label = 'PR';
  refuseOutside(label);
  const name = a.includes('--name') ? GO.batchName(val('--name')) : null;
  if (a.includes('--name') && !name)
    die(`${label}: --name needs a short name of letters, digits and "-" (at most 40), for example --name login-page. Nothing changed.`, 2);
  const PR = `${CLI} pr${name ? ` --name ${name}` : ''}`;
  const repo = repoOrStop(label);
  const branch = GO.batchBranch(new Date(), name);
  if (!PG.allowedBranch(branch, CONFIG.push?.allowBranches))
    die(
      `${label}: the batch branch ${branch} is not in push.allowBranches, so the push guard would block its push. Add ` +
        `"ravenseat/batch-*" to push.allowBranches in queue.config.json once (a forced push of it still asks, a delete stays ` +
        'denied). Nothing changed.',
    );
  const tip = sha(`refs/heads/${BASE}`);
  if (!tip) die(`${label}: ${BASE} has no commit. Nothing changed.`);
  const remoteBase = sha(`refs/remotes/${REMOTE}/${BASE}`);
  const ids = mergedIds(remoteBase ? `refs/remotes/${REMOTE}/${BASE}` : null, `refs/heads/${BASE}`) ?? [];
  if (!ids.length) die(`${label}: no merged task is waiting that is not on ${REMOTE}/${BASE}, so there is nothing for a pull request.`);

  // The local branch: made at the base tip, or moved forward to it; never backwards, never over its own commits.
  const local = sha(`refs/heads/${branch}`);
  if (!local) {
    gitWrite(['branch', branch, tip]);
    if (!json) console.log(`${label}: made the local branch ${branch} at ${tip.slice(0, 7)} (${BASE}'s tip).`);
  } else if (local !== tip) {
    if (gitRead(['merge-base', '--is-ancestor', local, tip]) === null)
      die(`${label}: ${branch} exists at ${local.slice(0, 7)} with commits that are not on ${BASE}. Nothing changed; look at it by hand.`);
    gitWrite(['branch', '-f', branch, tip]);
    if (!json) console.log(`${label}: moved the local branch ${branch} forward to ${tip.slice(0, 7)}.`);
  }
  const remoteBranch = sha(`refs/remotes/${REMOTE}/${branch}`);
  const pushed = remoteBranch === tip;
  const run = await ghRunner();
  if (remoteBranch) {
    const { open } = openPrs(run, repo, branch);
    if (open.length) {
      const url = typeof open[0]?.url === 'string' && open[0].url.startsWith('https://github.com/') ? open[0].url : `#${Number(open[0]?.number) || '?'}`;
      const caveats = name ? sharedCaveats({ run, repo, branch, tip, remoteBase }) : [];
      const lines = GO.openPrLines({ label, branch, url, pushed, remote: REMOTE, caveats });
      console.log(json ? JSON.stringify({ ok: true, open: url, pushed, ...(name ? { caveats } : {}) }) : lines.join('\n'));
      return;
    }
  }
  // mergeDanger.show off (lib/doorShow.js): the tasks without a stored door and blast radius, so the body has none.
  const tasks = require('./lib/doorShow.js').hideStored({ tasks: allTasks() }, CONFIG).tasks;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // Door and blast radius per task when receive stored them (lib/mergeDanger.js, MS-1), with a differing reviewer door.
  const list = ids.map((id) => ({ id, title: byId.get(id)?.title ?? '(not in the queue)', ...MDG.prFields(byId.get(id)) }));
  const proof = GE.pushProof({ folder: FOLDER, sha: tip, cfg: CONFIG, git: gitRead });
  const fullGate = proof.verdict;
  const health = BH.verdict(BH.readState(path.join(FOLDER, 'base-health.json')), tip);
  if (post && !pushed)
    die(`${label}: push the branch first, from the main session (the push guard checks it): git push ${REMOTE} ${branch}. Then run ${PR}, read the preview, and ${PR} --post. Nothing posted.`);
  const caveats = [...(name ? sharedCaveats({ run, repo, branch, tip, remoteBase }) : []), ...caveatsOf({ fullGate, health, count: list.length })];
  const body = GO.prBody({ tasks: list, tip, base: BASE, fullGate, health, caveats, proofText: proof.text });
  const title = GO.prTitle(branch, name, list.length);
  const visibility = visibilityOf(run);
  const r = await previewAndPost({
    label,
    kind: 'pr',
    what: 'draft pull request',
    repo,
    visibility,
    items: [{ target: `${repo}:${branch}`, action: 'draft pull request', title, body, args: ['pr', 'create', '--repo', repo, '--draft', '--base', BASE, '--head', branch, '--title', title, '--body', body] }],
    run,
  });
  if (!post && !json && !pushed)
    console.log(
      `\nNext: push the branch from the main session, so the push guard checks it as any push: git push ${REMOTE} ${branch}\n` +
        `Then: ${PR} (the preview again) and ${PR} --post (asks you first). ${BASE} itself is not pushed.`,
    );
  if (post && json) console.log(JSON.stringify({ ok: !r.failed.length && !r.blocked.length, ...r }));
  if (r.failed.length || r.blocked.length) process.exit(1);
}

// ---- GH-5: release notes -----------------------------------------------------------------------------------------

/** `ravenseat release-notes [<from-tag>] [--save] [--json] [--github --tag <name> [--post]]`. */
export async function cmdReleaseNotes() {
  const label = 'RELEASE NOTES';
  const WITH_VALUE = new Set(['--tag']);
  let given = null;
  for (let i = 1; i < a.length; i++) {
    if (WITH_VALUE.has(a[i])) {
      i++;
      continue;
    }
    if (!a[i].startsWith('--')) {
      given = a[i];
      break;
    }
  }
  let from = given;
  if (from && !sha(`refs/tags/${from}`)) die(`${label}: there is no tag ${from}. Nothing written.`);
  if (!from) from = String(gitRead(['describe', '--tags', '--abbrev=0', `refs/heads/${BASE}`]) ?? '').trim() || null;
  const ids = mergedIds(from ? `refs/tags/${from}` : null, `refs/heads/${BASE}`);
  if (ids == null) die(`${label}: git could not read ${BASE}. Nothing written.`);
  const notes = RN.build({ ids, tasks: allTasks() });

  if (!a.includes('--github')) {
    const md = RN.markdown(notes, { from });
    if (json) {
      console.log(JSON.stringify({ ok: true, from, groups: notes.groups, leftOut: notes.leftOut }));
      return;
    }
    if (a.includes('--save')) {
      const dir = path.join(FOLDER, 'release-notes');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}-since-${String(from ?? 'start').replace(/[^A-Za-z0-9._-]/g, '_')}.md`);
      fs.writeFileSync(file, md);
      console.log(`${label}: the draft (${notes.count} task(s)) is in ${file}. Nothing was sent anywhere.`);
      return;
    }
    process.stdout.write(md);
    return;
  }

  refuseOutside(label);
  const tag = val('--tag');
  if (!tag || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(tag) || tag.includes('..'))
    die(`${label}: --github needs --tag <name> for the draft release (letters, digits, dot, dash, slash). Nothing posted.`, 2);
  const repo = repoOrStop(label);
  const tip = sha(`refs/heads/${BASE}`);
  if (!tip || sha(`refs/remotes/${REMOTE}/${BASE}`) !== tip)
    die(`${label}: ${BASE} at ${tip ? tip.slice(0, 7) : 'unknown'} is not on ${REMOTE} yet; push the batch first, so the release points at pushed work. Nothing posted.`);
  const body = RN.markdown(notes, { from, github: true });
  const run = await ghRunner();
  const visibility = visibilityOf(run);
  const r = await previewAndPost({
    label,
    kind: 'release',
    what: 'draft release',
    repo,
    visibility,
    items: [{ target: `${repo}@${tag}`, action: 'draft release', title: tag, body, args: ['release', 'create', tag, '--repo', repo, '--draft', '--target', tip, '--title', tag, '--notes', body] }],
    run,
  });
  if (post && json) console.log(JSON.stringify({ ok: !r.failed.length && !r.blocked.length, ...r }));
  if (r.failed.length || r.blocked.length) process.exit(1);
}
