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
  /(^|\/)queue-archive(?:-before-months)?\.json$/i,
  /(^|\/)queue-archive\/(?:\d{4}-\d{2}|undated)\.json$/i,
  /\/tool-results\/[^/]+\.txt$/i,
];

/** Logs and row files: the newest rows are at the end, so the trim keeps the tail. */
const NOISE_TAIL = [/\.log$/i, /\.jsonl$/i];

/** Glob (relative to the root) to a regular expression that matches the end of a path: lib/trackGuard.js's own. */
const { globToRegex } = require('./trackGuard.js');
const { folds } = require('./pathKey.js');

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
 * @param {{ filePath?: string, realPath?: string, offset?: unknown, limit?: unknown, countLines?: number|null,
 *   binary?: boolean, blockLines?: number, settings?: ReturnType<typeof trimSettings> }} a  countLines as the hook counts
 *   it (null: unknown, never trimmed); realPath: where a link leads; it must be noise as well as the name (a link named
 *   x.log to a PDF or to code is no log); binary: the file has a NUL byte, so its lines mean nothing (never trimmed)
 * @returns {null | { kind: 'noise'|'long', offset: number, limit: number, total: number, tail: boolean }}
 *   offset is 1-based, the first line the trimmed Read returns
 */
function planTrim({ filePath, realPath = filePath, offset, limit, countLines, binary = false, blockLines, settings } = {}) {
  const s = settings ?? trimSettings(null);
  if (!s.trim || !filePath || binary) return null;
  if (offset != null || limit != null) return null;
  if (typeof countLines !== 'number' || !Number.isFinite(countLines)) return null;
  if (NOT_TEXT.test(norm(filePath)) || NOT_TEXT.test(norm(realPath))) return null;
  // Both must be noise: a link whose own name is denied as a large file is not trimmed because it leads to a log.
  const noise = noiseKind(filePath, s.trimPatterns) && noiseKind(realPath, s.trimPatterns);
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
 * The read rules' answer for the path as given and for the file it leads to (a link to CLAUDE.md is CLAUDE.md). The real
 * path only adds a denial or makes it the auto-loaded one (which is never trimmed); it never lifts the name's own.
 * @template {{ rule?: string } | null} A
 * @param {(file: string) => A} assess
 * @param {string} filePath
 * @param {string} [realPath]
 * @returns {A}
 */
function assessBoth(assess, filePath, realPath = filePath) {
  const named = assess(filePath);
  if (realPath === filePath) return named;
  const real = assess(realPath);
  return real && (!named || real.rule === 'auto-loaded') ? real : named;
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
 * The real path of `p`: the longest part that exists resolved (links, junctions, 8.3 short names, macOS /tmp), the
 * rest appended as written. Null for a UNC path or when nothing resolves. Never throws.
 * @param {typeof import('node:fs')} fs
 * @param {unknown} p
 */
function realLongest(fs, p) {
  try {
    if (!fs || typeof p !== 'string' || !p || isUnc(p)) return null;
    let cur = path.resolve(p);
    const tail = [];
    for (let i = 0; i < 256; i++) {
      try {
        const r = fs.realpathSync.native(cur);
        if (isUnc(r)) return null;
        return tail.length ? path.join(r, ...tail.reverse()) : r;
      } catch {
        const up = path.dirname(cur);
        if (up === cur) return null;
        tail.push(path.basename(cur));
        cur = up;
      }
    }
    return null;
  } catch {
    return null;
  }
}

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

/**
 * Every known location of Claude Code's managed settings file for the platform (the highest settings level). On
 * Windows both the Program Files folder (cli/doctorRepo.mjs managedSettingsFile) and the ProgramData folder, from the
 * environment and at their default paths, so a location this list misses can not silently let a trim through.
 */
function managedSettings(platform, env = process.env) {
  if (platform === 'darwin') return ['/Library/Application Support/ClaudeCode/managed-settings.json'];
  if (platform !== 'win32') return ['/etc/claude-code/managed-settings.json'];
  const dirs = [env.ProgramFiles, 'C:\\Program Files', env.ProgramData, 'C:\\ProgramData'].filter((d) => typeof d === 'string' && d);
  const seen = new Set();
  const out = [];
  for (const d of dirs) {
    const f = path.win32.join(d, 'ClaudeCode', 'managed-settings.json');
    if (!seen.has(f.toLowerCase())) {
      seen.add(f.toLowerCase());
      out.push(f);
    }
  }
  return out;
}

/**
 * The settings files whose Read rules apply: managed, the user's (<config dir>/settings.json), and the project's
 * .claude/settings.json and settings.local.json in the root and in the agent's cwd (its worktree). Each with the folder
 * its "/path" rules are read against.
 */
function settingsFiles({ root, cwd, configDir, platform = process.platform, env = process.env } = {}) {
  const out = managedSettings(platform, env).map((file) => ({ file, base: null }));
  if (configDir) out.push({ file: path.join(configDir, 'settings.json'), base: configDir });
  for (const dir of [root, cwd])
    if (dir)
      for (const name of ['settings.json', 'settings.local.json']) out.push({ file: path.join(dir, '.claude', name), base: dir });
  return out;
}

/** The body of a glob (Claude Code's Read rules are gitignore style) as a regular expression source. */
function globBody(glob) {
  let r = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      r += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return r;
}

/**
 * Does one Read rule body match the path? Generous on purpose: a match only costs the trim (the hook then gives today's
 * answer), never a read. "" / "*" / "**" match all; "//x" is absolute ("//c/x" a Windows drive); "~/x" is under home;
 * "/x" under the settings file's folder or the root; "x" or "./x" under the root or the cwd. A pattern without a slash
 * matches a name at any depth; a match on a folder covers everything in it.
 */
function ruleMatches(body, targets, { bases = [], home, platform = process.platform, realOf } = {}) {
  // H9: case folds wherever the file system folds it (win32 and darwin), not on Windows only.
  const ci = folds(platform);
  const fold = (x) => {
    const s = String(x).replace(/\\/g, '/').replace(/\/+$/, '');
    return ci ? s.toLowerCase() : s;
  };
  const homes = (Array.isArray(home) ? home : [home]).filter((h) => typeof h === 'string' && h);
  let b = String(body).trim();
  if (b === '' || b === '*' || b === '**') return true;
  // Security review r3 M2: the matcher understands only * ? / and plain path characters. A bracket class, a brace
  // list, a backslash (an escape or a Windows separator) or a negation counts as a match, so the trim falls back.
  if (/[[\]{}\\!]/.test(b)) return true;
  // A "." or ".." segment (after a leading "./") is not read here: a match (FIX-READ-TRIM-1).
  if (/(^|\/)\.\.?(\/|$)/.test(b.replace(/^\.\//, ''))) return true;
  let anchors;
  if (b.startsWith('//')) {
    // Absolute: "//etc/x" is /etc/x, "//c/x" is c:/x on Windows; matched from the start of the whole path.
    let p = b.slice(2);
    const drive = /^([a-z])(\/|$)/i.exec(p);
    if (platform === 'win32' && drive) p = `${drive[1]}:${p.slice(1)}`;
    anchors = [{ base: '', pat: p }];
  } else if (platform === 'win32' && /^[a-z]:/i.test(b)) {
    // H9: "C:/x" (a drive path with forward slashes) is absolute too; "C:x" (drive-relative) is not read here: a match.
    if (!/^[a-z]:(\/|$)/i.test(b)) return true;
    anchors = [{ base: '', pat: b }];
  } else if (b === '~' || b.startsWith('~/')) {
    // H9: bare "~" is the whole home folder; without a known home the rule cannot be read: a match.
    if (!homes.length) return true;
    anchors = homes.map((h) => ({ base: h, pat: b.slice(2) }));
  } else if (b.startsWith('~')) return true; // "~user/x": not read here
  else if (b.startsWith('/')) anchors = bases.map((x) => ({ base: x, pat: b.slice(1) }));
  else anchors = bases.map((x) => ({ base: x, pat: b.replace(/^\.\//, '') }));
  // H8: the fixed start of an anchored pattern (before any * or ?) also in its real form (a link, a junction, a macOS
  // /tmp or a Windows 8.3 short name in the rule's own path), so the real path of the Read can not slip past it.
  if (typeof realOf === 'function') {
    for (const a of [...anchors]) {
      if (a.base !== '' && !a.pat.includes('/')) continue; // a name at any depth has no fixed start
      const segs = a.pat.replace(/\/+$/, '').split('/');
      const n = segs.findIndex((s) => /[*?]/.test(s));
      const fixed = segs.slice(0, n < 0 ? segs.length : n);
      if (!fixed.length || (fixed.length === 1 && fixed[0] === '')) continue;
      const restPat = segs.slice(fixed.length).join('/');
      const lit = fixed.join('/');
      let full;
      if (a.base !== '') full = `${String(a.base).replace(/\\/g, '/').replace(/\/+$/, '')}/${lit}`;
      else full = /^[a-z]:/i.test(lit) ? lit : `/${lit}`;
      const r = realOf(full);
      if (!r || fold(r) === fold(full)) continue;
      const head = String(r).replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\//, '');
      anchors.push({ base: '', pat: restPat ? `${head}/${restPat}` : head });
    }
  }
  const pat = (a) => a.pat.replace(/\/+$/, '');
  for (const t of targets) {
    const T = fold(t);
    for (const a of anchors) {
      const p = ci ? pat(a).toLowerCase() : pat(a);
      if (!p) return true;
      const base = a.base === '' ? '' : fold(a.base);
      if (base !== '' && T !== base && !T.startsWith(`${base}/`)) continue;
      const rest = base === '' ? T.replace(/^\//, '') : T.slice(base.length + 1);
      if (base !== '' && !p.includes('/')) {
        if (rest.split('/').some((seg) => new RegExp(`^${globBody(p)}$`).test(seg))) return true;
      } else if (new RegExp(`^${globBody(p)}(/.*)?$`).test(rest)) return true;
    }
  }
  return false;
}

/**
 * Does a Read deny or ask rule in the settings files cover this path (security review r2 M1)? A rule file that exists
 * but cannot be read or parsed, or holds odd rule lists, counts as a match (fail closed to today's answer). Never throws.
 * @param {string} abs
 * @param {{ root?: string|null, cwd?: string|null, configDir?: string|null, home?: string|null,
 *   fs?: typeof import('node:fs'), platform?: string, files?: { file: string, base: string|null }[] }} o
 */
function readRuleBlocks(abs, o = {}) {
  try {
    const { fs, platform = process.platform } = o;
    if (!fs || !abs) return true;
    // H8: the Read's path, the rule bases and home each as given and in their real form (links, junctions, macOS
    // /tmp -> /private/tmp, Windows 8.3 short names), so one spelling on each side can not miss the other.
    const realOf = (p) => realLongest(fs, p);
    const both = (list) => {
      const out = [];
      for (const p of list) for (const q of [p, realOf(p)]) if (typeof q === 'string' && q && !out.includes(q)) out.push(q);
      return out;
    };
    const targets = both([abs]);
    const home = both([o.home]);
    const files = o.files ?? settingsFiles({ ...o, platform });
    for (const { file, base } of files) {
      try {
        fs.statSync(file);
      } catch (e) {
        if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) continue; // no such file: no rules from it
        return true; // there but not reachable: today's answer
      }
      let j;
      try {
        j = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return true;
      }
      const perms = j && typeof j === 'object' ? j.permissions : undefined;
      if (perms == null) continue;
      if (typeof perms !== 'object') return true;
      const bases = both([base, o.root, o.cwd]);
      for (const key of ['deny', 'ask']) {
        const list = perms[key];
        if (list == null) continue;
        if (!Array.isArray(list)) return true;
        for (const rule of list) {
          if (typeof rule !== 'string') return true;
          const m = /^\s*Read\s*(?:\(([\s\S]*)\))?\s*$/.exec(rule);
          if (!m) {
            // A rule that starts like a Read rule but does not parse ("Read(x", "read(x)", "Read:x"): a match.
            if (/^\s*read\b/i.test(rule)) return true;
            continue;
          }
          if (m[1] === undefined || ruleMatches(m[1], targets, { bases, home, platform, realOf })) return true;
        }
      }
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * The one gate every trim allow goes through: inside the allowed scope (trimAllowed) and no Read deny or ask rule
 * (readRuleBlocks). False: the hook gives today's answer.
 */
function mayAllow(abs, o = {}) {
  return trimAllowed(abs, o) && !readRuleBlocks(abs, o);
}

module.exports = {
  TRIM_LINES,
  NOISE_HEAD,
  NOISE_TAIL,
  trimSettings,
  noiseKind,
  planTrim,
  assessBoth,
  trimNote,
  trimAnswer,
  trimAllowed,
  settingsFiles,
  ruleMatches,
  readRuleBlocks,
  mayAllow,
};
