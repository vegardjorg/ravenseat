// =============================================================
// orchestratorHelp.js: pure helper functions for the gate runner (gates.mjs), worktree preparation
// (prepare-track.mjs) and worktree cleanup (cleanup-worktree.mjs).
//
// Everything here is pure functions without fs, git or processes, so the decisions can be unit tested
// (lib/__tests__/orchestratorHelp.test.ts). The scripts do the I/O and call here to decide. Two exceptions: trackLinks
// lists folders in the main tree for a `*` path in sharedLinks (TTM-6), unless the caller gives its own listDirs, and
// freeBranchHolders runs the git the caller gives it.
// See docs/orchestration.md for how tracks are prepared and cleaned up.
// =============================================================
'use strict';

/** Normalizes paths from git (Windows may give backslashes). */
function normalizePath(s) {
  return String(s).trim().split('\\').join('/');
}

/** Removes ANSI color codes, and the private cursor codes (ESC[?25l) a runner writes before a line (GL-1). */
function withoutColors(s) {
  return String(s).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
}

const summary = (s, max = 200) => {
  const t = String(s).trim().replace(/\s+/g, ' ');
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

/** Makes an absolute path in an error line relative to the root, so the line becomes short and readable. */
function relative(line, root) {
  if (!root) return line;
  const r1 = normalizePath(root).replace(/\/$/, '') + '/';
  const r2 = r1.split('/').join('\\');
  return line.split(r1).join('').split(r2).join('');
}

/**
 * Which kind of tool a gate command is, so firstErrorLine knows what to look for.
 * 'tsc', 'eslint', 'prettier', 'test' (vitest/jest/mocha/node --test,
 * scripts/test-changed.mjs, scripts/test-phases.mjs) or 'other'.
 */
function gateType(command) {
  const k = String(command || '');
  if (/\btsc\b/.test(k)) return 'tsc';
  if (/\beslint\b/.test(k)) return 'eslint';
  if (/\bprettier\b/.test(k)) return 'prettier';
  // SIG-PASSLINE: the repo's own vitest runners count as test gates too.
  if (
    /\b(vitest|jest|mocha)\b|--test\b|\bnpm (run )?test\b|\btest-(changed|phases)\.mjs\b/.test(k)
  ) {
    return 'test';
  }
  return 'other';
}

/**
 * Picks the first meaningful error line from the output of a red gate. `type` is 'tsc', 'eslint',
 * 'prettier', 'test' (or 'jest') or something else (generic). Falls back to the last non-empty line.
 */
function firstErrorLine(type, text, root) {
  // A passing test line (✓ ✔) can hold words like "failed", "flaky" or "missing" in its title: never a failure line,
  // in no branch and not as the last-line fallback either (GL-1). node --test's "✖ failing tests:" is only a header: it
  // is printed for a failing todo test too, on a run that exits 0 (the guard tests' F-216), so it names nothing (GL-1).
  const passMark = /^\s*(✓|✔)/;
  const header = /^\s*✖ failing tests:\s*$/;
  const lines = withoutColors(text)
    .split(/\r?\n/)
    .map((l) => relative(l, root))
    .filter((l) => !passMark.test(l) && !header.test(l));
  const notEmpty = lines.filter((l) => l.trim());
  const find = (re) => lines.find((l) => re.test(l));

  if (type === 'tsc') {
    const l = find(/error TS\d+:/);
    if (l) return summary(l);
  }
  if (type === 'eslint') {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s+(\d+:\d+)\s+error\s+(.*)$/);
      if (!m) continue;
      let file = '';
      for (let j = i - 1; j >= 0; j--) {
        if (lines[j].trim() && !/^\s/.test(lines[j])) {
          file = lines[j].trim();
          break;
        }
      }
      return summary(`${file}:${m[1]} ${m[2]}`);
    }
    const l = find(/(Error|Oops!|Cannot find)/);
    if (l) return summary(l);
  }
  if (type === 'prettier') {
    const l =
      find(/^\[error\]/) ||
      lines.find((x) => /^\[warn\]\s+\S/.test(x) && !/Code style issues|Run Prettier/i.test(x));
    if (l) return summary('not formatted: ' + l.replace(/^\[(warn|error)\]\s*/, ''));
  }
  if (type === 'test' || type === 'jest') {
    const l = lines.find((x) => /^\s*(●|×|✗|FAIL) /.test(x) && !/● Console/.test(x));
    if (l) return summary(l);
  }
  const generic = find(/(^\s*×\s|✗|✖|❌|\bERROR\b|\berror:|\bRED\b|\bError\b|\bviolations?\b|\bmissing\b|\bfailed\b)/);
  if (generic) return summary(generic);
  return summary(notEmpty[notEmpty.length - 1] || (String(text).trim() ? '(no error line: only passing lines)' : '(no output)'));
}

/**
 * Formats the result line for one gate: `name  GREEN 12 s` / `name  RED 40 s: first error line`, and
 * `name  TIMEOUT 900 s: ...` for a command the time budget stopped (gates.mjs, GT-1: a time-out is not a failure), and
 * `name  NOT RUN 1 s` for one that ran nothing on purpose in a track's own run.
 */
function resultLine(r, width = 34) {
  const name = r.name.padEnd(width);
  const s = `${Math.round(r.sec)} s`;
  if (r.status === 'GREEN') return `${name} GREEN ${s}`;
  // NOT RUN (GT-1 item 4): a command that ran nothing on purpose in a track's own run; never green, never red.
  if (r.status === 'NOT RUN') return `${name} NOT RUN ${s}`;
  return `${name} ${r.status === 'TIMEOUT' ? 'TIMEOUT' : 'RED'} ${s}${r.first ? `: ${r.first}` : ''}`;
}

/**
 * What prepare-track.mjs should do with the branch.
 *  - 'keep': already on the wanted branch.
 *  - 'switch': `git switch <branch>` without -B. The target branch already exists with commits not on the base (typically
 *    after `queue.mjs release`, which keeps the branch, or a new worktree for a continuation). A `checkout -B`
 *    would reset it, and the commits would only remain in the reflog.
 *  - 'checkout': new `git checkout -B <branch> <base>` (the worktree is clean, has no commits of its own, and the target
 *    branch does not exist or has no commits ahead of the base).
 *  - 'deny': would throw away work (dirty tree, or commits not on the base).
 *
 * `measureCommits` is the number of commits on the target branch not on the base (0 or undefined when the branch does not exist).
 * `base` is the name of the base in the texts (default "baseBranch").
 */
function branchDecision({ current, branch, dirty, ownCommits, measureCommits = 0, base = 'baseBranch' }) {
  if (current === branch) return { action: 'keep' };
  if (dirty) {
    const reason = `uncommitted changes on ${current || '(detached HEAD)'}`;
    return {
      action: 'deny',
      reason:
        measureCommits > 0
          ? `${reason}; ${branch} exists with ${measureCommits} commit(s) ahead of ${base} and can only be taken over from a clean worktree`
          : reason,
    };
  }
  if (ownCommits > 0)
    return {
      action: 'deny',
      reason: `${current || '(detached HEAD)'} has ${ownCommits} commit(s) that are not on ${base}`,
    };
  if (measureCommits > 0) return { action: 'switch', measureCommits };
  return { action: 'checkout' };
}

/**
 * What prepare-track.mjs should do with the branch under `--continue`: a fix round or continuation of a track in a NEW
 * agent and a new worktree. The branch is taken over as is, never reset (`checkout -B`), and its own commits are counted
 * afterwards against the base.
 *  - 'keep': already on the branch.
 *  - 'switch': `git switch <branch>` without reset.
 *  - 'deny': the branch does not exist, the worktree is dirty, or a detached HEAD has commits not on the base (they would
 *    be left dangling without a branch).
 *
 * Another worktree that has the branch checked out is the caller's next step (freeBranchHolders). An ordinary worktree branch (worktree-agent-x) with its own commits does not block the switch: the commits stay on it.
 */
function continueDecision({
  current,
  branch,
  exists,
  dirty,
  ownCommits = 0,
  base = 'baseBranch',
}) {
  if (!exists)
    return {
      action: 'deny',
      reason: `${branch} does not exist; --continue only takes over an existing branch (new track: run without --continue)`,
    };
  if (current === branch) return { action: 'keep' };
  if (dirty)
    return { action: 'deny', reason: `uncommitted changes on ${current || '(detached HEAD)'}` };
  if (!current && ownCommits > 0)
    return {
      action: 'deny',
      reason: `detached HEAD has ${ownCommits} commit(s) that are not on ${base}; make a branch for them first`,
    };
  return { action: 'switch' };
}

/**
 * May another worktree that has the task's branch checked out be detached (WT-RELEASE-1)? Only when nothing in it can be
 * lost: not the main checkout, no agent that may still run there, no changes (untracked files included) and no commits
 * outside the branch. `status` (git status --porcelain) and `ahead` (the count of commits on its HEAD and not on the
 * branch) are git's own text; null is a failed read and refuses.
 * @param {{ main?: boolean, busy?: boolean, status: string|null, ahead: string|null }} x
 * @returns {{ free: boolean, why?: string }}
 */
function holderDecision({ main = false, busy = false, status, ahead }) {
  const no = (why) => ({ free: false, why });
  if (main) return no('it is the main checkout, which is never detached');
  if (busy) return no('an agent may still run there');
  if (status == null || !/^\d+$/.test(ahead ?? ''))
    return no('git could not read it (if the folder is gone: git worktree prune)');
  if (status.trim()) return no('it has uncommitted or untracked files');
  if (Number(ahead) > 0) return no(`it has ${ahead} commit(s) that are not on the branch`);
  return { free: true };
}

/**
 * May an agent still work for the task (`busy` of holderDecision)? While an attempt is open, or, for a task with no
 * attempts on record, when its status was running. Used by `set <id> waiting` and `release`; prepare-track.mjs runs as
 * the task's one open attempt itself, so it does not ask.
 * @param {{ attempts?: { state?: string }[], status?: string } | null | undefined} task
 * @param {string} [status] the status before the change (default: the task's own)
 */
function agentMayRun(task, status = task?.status) {
  const attempts = task?.attempts ?? [];
  return attempts.some((x) => x?.state !== 'ended') || (!attempts.length && status === 'running');
}

/**
 * Detaches the other worktrees that have `branch` checked out, when holderDecision allows it for every one of them;
 * otherwise none is touched. Only `git switch --detach` runs there: no file moves and the branch keeps every commit.
 * Used by prepare-track.mjs, `set <id> waiting` (cli/taskEdit.mjs) and `release` (cli/merge/blocks.mjs).
 * @param {{ list: string|null, git: (args: string[]) => string|null, branch: string, except?: string|null, busy?: boolean }} o
 *   list: `git worktree list --porcelain`, null when it failed (read by the caller, where the path list gate GATE-23 sees
 *   it); git: runs git in the repository, null when it fails; except: the caller's own worktree
 * @returns {{ freed: string[], held: { dir: string|null, why: string, main?: boolean }[] }}
 */
function freeBranchHolders({ list, git, branch, except = null, busy = false }) {
  const path = require('node:path');
  // Without case on Windows: C:\x and c:\x are one folder, so a drive-letter difference gave a false "other worktree".
  const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  if (list == null) return { freed: [], held: [{ dir: null, why: 'git could not list the worktrees' }] };
  const holders = require('./logic/attempt.js')
    .branchHolders(list, branch)
    .filter((h) => !except || key(h.dir) !== key(except));
  const held = [];
  for (const { dir, main } of holders) {
    const read = (args) => (main || busy ? null : git(['-C', dir, ...args]));
    const d = holderDecision({
      main,
      busy,
      status: read(['status', '--porcelain']),
      ahead: read(['rev-list', '--count', 'HEAD', `^refs/heads/${branch}`]),
    });
    if (!d.free) held.push({ dir, why: d.why, ...(main ? { main } : {}) });
  }
  if (held.length) return { freed: [], held };
  const freed = [];
  for (const { dir } of holders) {
    if (git(['-C', dir, 'switch', '--detach', '-q']) != null) freed.push(dir);
    else held.push({ dir, why: 'git switch --detach failed there' });
  }
  return { freed, held };
}

/** Why a holder was left, with what to do about it (freeBranchHolders `held`). */
function heldText({ dir, why, main }, branch) {
  if (!dir) return `${why}, so it is not known whether another one has ${branch} checked out`;
  const fix = main
    ? 'switch it to another branch there'
    : `when nothing in it is needed or running: git -C "${dir}" switch --detach`;
  return `${branch} is checked out in ${dir}: ${why}; ${fix}`;
}

/** The lines `set <id> waiting` and `release` print for freeBranchHolders' answer: none when no worktree held the branch. */
function holderLines({ freed, held }, branch) {
  return [
    ...freed.map((dir) => `${branch} was checked out in ${dir}, which is clean: freed it (git switch --detach).`),
    ...held.map((h) => `NOTE: ${heldText(h, branch)} (the next start is refused until then).`),
  ];
}

/**
 * The paths (relative to the worktree root, with "/") that prepare-track.mjs creates as links (junction on Windows,
 * symlink otherwise) to the MAIN TREE's folders, and that cleanup-worktree.mjs must remove as LINKS (never recursively) before a
 * worktree is deleted. Both read the list from here, so they never drift apart: a link the cleanup does not know about
 * can be followed by a recursive delete and empty the folder in mainTree.
 *
 * The source is config().sharedLinks (default ['node_modules']). Invalid paths (absolute, with "..", empty) are dropped.
 *
 * TTM-6: a path with `*` (such as `packages/*\/node_modules`, for monorepos) is expanded against the MAIN TREE's folders:
 * one folder level per `*` segment (`*` may stand inside a segment, `pkg-*`), never `**` (dropped), never a hidden folder,
 * and only paths that exist there. At most MAX_LINKS links in all. The expansion is the only part that reads the disk,
 * through `listDirs` (tests give their own); a folder that cannot be read gives no links. A cleanup run after the main
 * tree lost a package misses that one link, which then points at nothing, so a recursive delete cannot follow it.
 * @param {string[]} [sharedLinks]
 * @param {{ root?: string, listDirs?: (relDir: string) => string[] }} [opts] root: the main tree (default config().root);
 *   listDirs: the sub folder names of a folder relative to root ("" is root)
 * @returns {string[]}
 */
function trackLinks(sharedLinks, opts = {}) {
  const list = sharedLinks ?? require('./queueConfig.js').config().sharedLinks ?? [];
  const out = [];
  let listDirs = opts.listDirs ?? null;
  const dirs = (rel) => {
    if (!listDirs) listDirs = diskDirs(opts.root ?? require('./queueConfig.js').config().root);
    try {
      return listDirs(rel) ?? [];
    } catch {
      return []; // error-ignored: a folder that cannot be read gives no links
    }
  };
  for (const raw of Array.isArray(list) ? list : []) {
    if (out.length >= MAX_LINKS) break;
    const rel = normalizePath(raw).replace(/^\.\//, '').replace(/\/+$/, '');
    if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').includes('..'))
      continue;
    if (!rel.includes('*')) {
      if (!out.includes(rel)) out.push(rel);
      continue;
    }
    if (rel.includes('**') || rel.split('/').some((s) => !s || s === '.')) continue;
    for (const hit of expandGlob(rel.split('/'), dirs)) {
      if (out.length >= MAX_LINKS) break;
      if (!out.includes(hit)) out.push(hit);
    }
  }
  return out;
}

/**
 * U1 (P2): the prepare-track warning for a shared link the main tree lacks, or null. A `node_modules` link is the
 * default for every project, so a Go, Rust, .NET or Python project without a package.json next to it got
 * "WARNING mainTree is missing node_modules" on every track; that one is quiet unless a package.json says it belongs.
 * @param {string} rel the link path, with "/"
 * @param {(rel: string) => boolean} exists whether a path relative to the main tree exists
 * @returns {string|null}
 */
function missingLinkWarning(rel, exists) {
  const parts = rel.split('/');
  if (parts[parts.length - 1] === 'node_modules' && !exists([...parts.slice(0, -1), 'package.json'].join('/'))) return null;
  return `WARNING mainTree is missing ${rel}, no link`;
}

/** The most links trackLinks gives (TTM-6): a wide `*` must never make thousands of junctions. */
const MAX_LINKS = 500;

/** A `*` segment as a whole-name pattern; `*` never matches a name that starts with "." (as a shell). */
function segmentMatcher(segment) {
  const re = new RegExp(`^${segment.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
  return (name) => !name.startsWith('.') && re.test(name);
}

/** Expands the segments level by level against `dirs` (sorted per level, so the order is stable). */
function expandGlob(segments, dirs) {
  let paths = [''];
  for (const segment of segments) {
    const next = [];
    for (const base of paths) {
      const names = dirs(base);
      if (segment.includes('*')) {
        const match = segmentMatcher(segment);
        for (const n of [...names].sort()) if (match(n)) next.push(base ? `${base}/${n}` : n);
      } else if (names.includes(segment)) next.push(base ? `${base}/${segment}` : segment);
      if (next.length > MAX_LINKS) break;
    }
    paths = next;
    if (!paths.length) break;
  }
  return paths;
}

/** listDirs on the disk: the folders (and links to folders) in root/rel. */
function diskDirs(root) {
  const fs = require('node:fs');
  const path = require('node:path');
  return (rel) => {
    const dir = path.join(root, ...rel.split('/').filter(Boolean));
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => {
        if (e.isDirectory()) return true;
        if (!e.isSymbolicLink()) return false;
        try {
          return fs.statSync(path.join(dir, e.name)).isDirectory();
        } catch {
          return false; // error-ignored: a broken link is no folder
        }
      })
      .map((e) => e.name);
  };
}

/**
 * The doctor's pnpm rows (TTM-6, cli/doctor.mjs). Nothing without pnpm-lock.yaml. With it: one INFO with the worktree tip
 * (pnpm.io/git-worktrees: `virtualStoreType: global` lets every worktree share one store), and a WARN when the worktree
 * folder and the pnpm store are on different drives (pnpm then copies instead of hard-linking). `sameDisk` null: unknown,
 * no WARN.
 * @param {{ lockFile: boolean, worktreeDir: string, storeDir: string|null, sameDisk: boolean|null }} f
 * @returns {{ status: 'INFO'|'WARN', name: string, message: string, fix: string }[]}
 */
function pnpmRows({ lockFile, worktreeDir, storeDir, sameDisk }) {
  if (!lockFile) return [];
  const rows = [
    {
      status: 'INFO',
      name: 'pnpm',
      message:
        'pnpm-lock.yaml found. For worktrees, pnpm suggests virtualStoreType: global in pnpm-workspace.yaml, so every worktree shares one store (pnpm.io/git-worktrees)',
      fix: 'optional: add virtualStoreType: global to pnpm-workspace.yaml; in a monorepo, also list packages/*/node_modules in sharedLinks (queue.config.json)',
    },
  ];
  if (sameDisk === false)
    rows.push({
      status: 'WARN',
      name: 'pnpm store',
      message: `the worktree folder ${normalizePath(worktreeDir)} and the pnpm store ${normalizePath(storeDir)} are on different drives, so pnpm copies packages instead of linking them`,
      fix: 'set store-dir in .npmrc to a folder on the worktree drive, or move the worktrees to the store drive',
    });
  return rows;
}

module.exports = {
  firstErrorLine,
  continueDecision,
  gateType,
  branchDecision,
  missingLinkWarning,
  normalizePath,
  pnpmRows,
  resultLine,
  trackLinks,
  withoutColors,
  agentMayRun,
  freeBranchHolders,
  heldText,
  holderDecision,
  holderLines,
};
