// =============================================================
// lib/readTrim.js: the read guard trims a whole-file Read instead of denying it (CTX-READ-LIMIT-1).
//
// Why: a denial costs the agent a second call. For a file that is mostly noise (a lockfile, a log, a .jsonl, the queue's
// own queue.json, a saved tool output) or any text file over readGuard.blockLines, the hook (hook-read-guard.mjs) can
// instead let the Read run with a limit (PreToolUse allow + updatedInput, measured in Claude Code 2.1.352) and say in
// additionalContext that the file was cut, so the agent never believes the file ends there.
// What stays as it was: an ordinary code file between the largeFiles limit and blockLines is still denied with its
// outline (never cut silently), and a Read with offset or limit, an image, a PDF or a notebook is never touched.
// Pure except trimAllowed (the file system comes in as a parameter); the hook counts the lines and adds the outline
// (lib/readOutline.js). The allow is only given inside the project root or the agent's own tool-results (trimAllowed).
// Settings (read from config().readGuard, defaults here): trim (on/off, default on), trimLines (default 400),
// trimPatterns (more glob patterns, relative to the root, that count as noise).
// =============================================================
'use strict';

const path = require('node:path');

/** Lines a trimmed Read returns (readGuard.trimLines). */
const TRIM_LINES = 400;

const norm = (p) => String(p || '').replace(/\\/g, '/');

/** Images, PDFs and notebooks are never trimmed (Read has its own handling for them). */
const NOT_TEXT = /\.(png|jpe?g|gif|webp|bmp|pdf|ipynb)$/i;

/** Lockfiles, the queue's own data files and saved tool outputs: read from the top. */
const NOISE_HEAD = [
  /(^|\/)package-lock\.json$/i,
  /(^|\/)npm-shrinkwrap\.json$/i,
  /(^|\/)pnpm-lock\.ya?ml$/i,
  /(^|\/)yarn\.lock$/i,
  /(^|\/)Cargo\.lock$/i,
  /(^|\/)composer\.lock$/i,
  /(^|\/)poetry\.lock$/i,
  /(^|\/)Gemfile\.lock$/i,
  /(^|\/)queue\.json$/i,
  /(^|\/)queue-archive\.json$/i,
  /\/tool-results\/[^/]+\.txt$/i,
];

/** Logs and row files: the newest rows are at the end, so the trim keeps the tail. */
const NOISE_TAIL = [/\.log$/i, /\.jsonl$/i];

/** Glob (relative to the root) to a regular expression that matches the end of a path (as lib/trackGuard.js). */
function globToRegex(glob) {
  const g = norm(glob).replace(/^\.\//, '');
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      r += '(?:.*/)?';
      i++;
      if (g[i + 1] === '/') i++;
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`(^|/)${r}$`, 'i');
}

/**
 * The trim settings from config().readGuard, with defaults. Never throws.
 * @param {object|null|undefined} readGuard
 * @returns {{ trim: boolean, trimLines: number, trimPatterns: RegExp[] }}
 */
function trimSettings(readGuard) {
  const g = readGuard && typeof readGuard === 'object' ? readGuard : {};
  const n = Number(g.trimLines);
  const list = Array.isArray(g.trimPatterns) ? g.trimPatterns.filter((v) => typeof v === 'string' && v) : [];
  return {
    trim: g.trim !== false,
    trimLines: Number.isInteger(n) && n > 0 ? n : TRIM_LINES,
    trimPatterns: list.map(globToRegex),
  };
}

/**
 * Is the path a noise file? 'tail' for logs and .jsonl, 'head' for the rest of the list and trimPatterns, null otherwise.
 * @param {string} filePath
 * @param {RegExp[]} [extra]  trimPatterns
 */
function noiseKind(filePath, extra = []) {
  const n = norm(filePath);
  if (NOISE_TAIL.some((re) => re.test(n))) return 'tail';
  if (NOISE_HEAD.some((re) => re.test(n)) || extra.some((re) => re.test(n))) return 'head';
  return null;
}

/**
 * Should this Read be trimmed instead of denied or let through whole?
 * @param {{ filePath?: string, offset?: unknown, limit?: unknown, countLines?: number|null, blockLines?: number,
 *   settings?: ReturnType<typeof trimSettings> }} a  countLines as the hook counts it (null: unknown, never trimmed)
 * @returns {null | { kind: 'noise'|'long', offset: number, limit: number, total: number, tail: boolean }}
 *   offset is 1-based, the first line the trimmed Read returns
 */
function planTrim({ filePath, offset, limit, countLines, blockLines, settings } = {}) {
  const s = settings ?? trimSettings(null);
  if (!s.trim || !filePath) return null;
  if (offset != null || limit != null) return null;
  if (typeof countLines !== 'number' || !Number.isFinite(countLines)) return null;
  if (NOT_TEXT.test(norm(filePath))) return null;
  const noise = noiseKind(filePath, s.trimPatterns);
  if (noise && countLines > s.trimLines) {
    const tail = noise === 'tail';
    return { kind: 'noise', offset: tail ? countLines - s.trimLines + 1 : 1, limit: s.trimLines, total: countLines, tail };
  }
  const block = Number(blockLines) > 0 ? Number(blockLines) : null;
  if (block != null && countLines > block) {
    // Never more than blockLines, so a low blockLines still gives a real cut.
    const n = Math.min(s.trimLines, block);
    return { kind: 'long', offset: 1, limit: n, total: countLines, tail: false };
  }
  return null;
}

/**
 * The note for additionalContext: which lines the agent got, of how many, and how to read the rest.
 * @param {NonNullable<ReturnType<typeof planTrim>>} plan
 * @param {string} filePath
 */
function trimNote(plan, filePath) {
  const name = path.posix.basename(norm(filePath));
  const last = plan.offset + plan.limit - 1;
  const lead = `read-guard: ${name} was trimmed to lines ${plan.offset}-${last} of ${plan.total}`;
  if (plan.tail)
    return (
      `${lead} (the end: in a log or .jsonl the newest rows matter most). Lines 1-${plan.offset - 1} are NOT shown; ` +
      'use offset/limit or Grep for more.'
    );
  const why = plan.kind === 'noise' ? 'a lockfile, data file or saved output is mostly noise' : 'the file is too long to read whole';
  return `${lead} (${why}). The file goes on after line ${last}; use offset/limit or Grep for more.`;
}

/**
 * The hook's answer: allow, the WHOLE original input plus offset/limit (updatedInput replaces the object), and the note.
 * @param {object} toolInput  the original tool_input
 * @param {NonNullable<ReturnType<typeof planTrim>>} plan
 * @param {string} note
 */
function trimAnswer(toolInput, plan, note) {
  const updatedInput = { ...(toolInput || {}), limit: plan.limit };
  if (plan.offset > 1) updatedInput.offset = plan.offset;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput,
      additionalContext: note,
    },
  };
}

/** Is `p` (a resolved path) the folder `base` or inside it? Without case and with either slash on Windows. */
function within(base, p, platform) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const fold = (x) => (platform === 'win32' ? x.replace(/\//g, '\\').toLowerCase() : x);
  const rel = P.relative(fold(base), fold(p));
  return rel === '' || (!rel.startsWith('..') && !P.isAbsolute(rel));
}

const isUnc = (p) => /^(\\\\|\/\/)/.test(String(p));

/**
 * May the trim answer allow this Read (security review H1)? A PreToolUse "allow" skips Claude Code's own permission
 * prompt, ask rules and auto-mode check, so it is only given for a file whose REAL path (symlinks and junctions resolved,
 * ../ resolved) is inside the project root (agent worktrees live under it), or in the agent's own session tool-results
 * folder (<config dir>/projects/<project>/<session>/tool-results/). A UNC path, a path that cannot be resolved, or
 * anything else: false, and the hook gives today's answer. Never throws.
 * @param {string} abs  the absolute path of the Read
 * @param {{ root?: string|null, session?: string|null, configDir?: string|null, fs?: typeof import('node:fs'),
 *   platform?: string }} o
 */
function trimAllowed(abs, { root, session, configDir, fs, platform = process.platform } = {}) {
  try {
    if (!abs || isUnc(abs) || !fs) return false;
    const real = fs.realpathSync.native(abs);
    if (isUnc(real)) return false;
    const realOf = (p) => {
      if (!p || isUnc(p)) return null;
      try {
        const r = fs.realpathSync.native(p);
        return isUnc(r) ? null : r;
      } catch {
        return null;
      }
    };
    const top = realOf(root);
    if (top && within(top, real, platform)) return true;
    const sid = typeof session === 'string' && /^[\w-]+$/.test(session) ? session : null;
    const projects = realOf(configDir ? path.join(configDir, 'projects') : null);
    if (sid && projects && within(projects, real, platform)) {
      const P = platform === 'win32' ? path.win32 : path.posix;
      const parts = P.relative(projects, real).split(/[\\/]/);
      // <project>/<session>/tool-results/<file>
      return parts.length === 4 && parts[1].toLowerCase() === sid.toLowerCase() && parts[2].toLowerCase() === 'tool-results';
    }
    return false;
  } catch {
    return false; // fail closed to today's answer
  }
}

module.exports = { TRIM_LINES, NOISE_HEAD, NOISE_TAIL, trimSettings, noiseKind, planTrim, trimNote, trimAnswer, trimAllowed };
