// =============================================================
// repoGuardScans.mjs: the scans of the cheap repo guards, shared by the guard tests and scripts/precheck-guards.mjs.
//
// Why: hermeticEnv, renameGuard and noRawQueueSeed were caught only at receive, each costing a fix round (PRECHECK-GUARDS-1).
// The scans are pure text work (no vitest, no child process), so `ravenseat gates --precheck` can run them on the changed
// files in well under a second. The tests (hermeticEnv.test.ts, renameGuard.test.ts, noRawQueueSeed.test.ts) import from
// here, so the test and the precheck can never disagree. scripts/ does not import the plugin.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

// ---------- hermeticEnv (HE-1): see tests/orchestrator/__tests__/redteam/hermeticEnv.test.ts for the rules ----------

const CALL_NAMES = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync', 'exec', 'fork'];
// `x.exec(` is nearly always RegExp#exec and `x.fork(` is never child_process here; the others count as member calls too.
const MEMBER_OK = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync']);

/** The source with strings, template text, comments and regex literals blanked to spaces (newlines kept, same length). */
export function blank(src) {
  const out = src.split('');
  const put = (i) => {
    if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  // A stack of open template literals; each holds the brace depth of its current ${...} (-1: in the template text).
  const tpl = [];
  let i = 0;
  let prev = ''; // the last code character that was not white space
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const inTplText = tpl.length > 0 && tpl[tpl.length - 1] === -1;
    if (inTplText) {
      if (c === '\\') {
        put(i);
        put(i + 1);
        i += 2;
        continue;
      }
      if (c === '`') {
        tpl.pop();
        i++;
        prev = '`';
        continue;
      }
      if (c === '$' && src[i + 1] === '{') {
        tpl[tpl.length - 1] = 0;
        i += 2;
        prev = '{';
        continue;
      }
      put(i);
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') put(i++);
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      while (i < stop) put(i++);
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') put(i++);
        put(i++);
      }
      i++;
      prev = c;
      continue;
    }
    if (c === '`') {
      tpl.push(-1);
      i++;
      continue;
    }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      // A regex literal: blank to the closing slash, honouring escapes and character classes.
      i++;
      let cls = false;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') {
          put(i++);
          put(i++);
          continue;
        }
        if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        else if (src[i] === '/' && !cls) break;
        put(i++);
      }
      i++;
      prev = '/';
      continue;
    }
    if (tpl.length > 0) {
      if (c === '{') tpl[tpl.length - 1]++;
      else if (c === '}') {
        if (tpl[tpl.length - 1] === 0) {
          tpl[tpl.length - 1] = -1;
          i++;
          continue;
        }
        tpl[tpl.length - 1]--;
      }
    }
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'w' : c;
    i++;
  }
  return out.join('');
}

/** The index of the bracket that closes the one at `open` (in blanked code), or the end of the text. */
function closeOf(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length - 1;
}

/** The env expression of a call (blanked call text), '' for none. Shorthand `{ env }` gives 'env'. */
function envExpr(call) {
  const m = /(^|[{,\s])env\s*(:|,|\})/.exec(call);
  if (!m) return '';
  if (m[2] !== ':') return 'env';
  let depth = 0;
  const from = m.index + m[0].length;
  for (let i = from; i < call.length; i++) {
    const c = call[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return call.slice(from, i).trim();
      depth--;
    } else if (c === ',' && depth === 0) return call.slice(from, i).trim();
  }
  return call.slice(from).trim();
}

/**
 * The hermeticEnv hits in one file's source (only files that use child_process have any).
 * @param {string} src
 * @returns {{ line: number, name: string, why: string }[]}
 */
export function scanHermetic(src) {
  if (!/child_process/.test(src)) return [];
  const code = blank(src);
  const lines = src.split('\n');
  const lineOf = (idx) => code.slice(0, idx).split('\n').length;
  const hits = [];
  const re = new RegExp(`(^|[^\\w$])(${CALL_NAMES.join('|')})\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(code))) {
    const name = m[2];
    const at = m.index + m[1].length;
    const before = code.slice(Math.max(0, at - 20), at);
    if (/function\s+$/.test(before)) continue; // a declaration, not a call
    if (m[1] === '.' && !MEMBER_OK.has(name)) continue;
    const open = code.indexOf('(', at);
    const close = closeOf(code, open);
    const line = lineOf(at);
    const marked = lines.slice(Math.max(0, line - 3), lineOf(close)).some((l) => /hermetic-env:\s*\S/.test(l));
    if (marked) continue;
    const call = code.slice(open, close + 1);
    const expr = envExpr(call);
    let why = '';
    if (!expr) why = 'no env option: inherits process.env';
    else if (/process\.env\b/.test(expr)) why = `env passes process.env through: ${expr.replace(/\s+/g, ' ').slice(0, 60)}`;
    else {
      const id = /^([A-Za-z_$][\w$]*)(\s+as\s+[\w.<>[\]\s|,]+)?$/.exec(expr)?.[1];
      if (id && id !== 'undefined') {
        const decl = new RegExp(`(?:const|let|var)\\s+${id}\\b[^=;]*=([^;]*)`).exec(code);
        const deletes = new RegExp(`delete\\s+${id}\\s*[.[]`).test(code);
        if (decl && /process\.env\b/.test(decl[1]) && !deletes) why = `env variable ${id} copies process.env and drops nothing`;
      }
    }
    if (why) hits.push({ line, name, why });
  }
  return hits;
}

/** The hermeticEnv baseline: hits allowed per file (keys relative to tests/orchestrator). */
export function readHermeticBaseline(repo) {
  const f = path.join(repo, 'tests', 'orchestrator', '__tests__', 'redteam', 'hermeticEnv.baseline.json');
  return JSON.parse(fs.readFileSync(f, 'utf8')).files;
}

// ---------- renameGuard: no raw renameSync outside lib/stateFile.js and a short allow list ----------

/** File (repo-relative, forward slashes) -> how many raw renames it may have, and why. */
export const RENAME_ALLOWED = {
  'plugin/scripts/orchestrator/lib/store/memoryBackend.js': { count: 1, why: 'the in-memory fs defines renameSync itself; it renames nothing on disk' },
  'plugin/scripts/orchestrator/lib/stateFile.js': { count: 1, why: 'renameWithRetry itself' },
  'scripts/test-changed.mjs': {
    count: 1,
    why: "the test-pick scan cache (TC-CACHE-1): a failed rename only skips this run's cache write, the pick never depends on it; scripts/ does not import the plugin",
  },
  'plugin/scripts/orchestrator/lib/gateQueue.js': {
    count: 2,
    why: 'taking over a stale gate slot: the rename aside is the atomic claim (a second taker must fail at once); a failed claim is looked at again next round by design',
  },
  'plugin/scripts/orchestrator/hook-dialog-alert.mjs': {
    count: 2,
    why: 'taking over a dead waiter lock: the rename aside is the atomic claim and the give-back (a second waiter must fail at once, audit 11.12)',
  },
};

// Built from two pieces so this line is not itself a raw rename for the scan (it reads scripts/ too).
export const RENAME_RAW = new RegExp(`\\brename${'Sync'}\\s*\\(`);

/** The 1-based line numbers of raw renames in a source text, comment lines left out. */
export function rawRenameLines(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*')) return;
    if (RENAME_RAW.test(line)) out.push(i + 1);
  });
  return out;
}

// ---------- noRawQueueSeed (SEED-QUEUE-2): no new test writes raw queue JSON ----------

export const QUEUE_SEED_RAW = /writeFileSync\(.*('queue\.json'|\bqueueFile\b|\bqf\b|\bqueuePath\b|\bqPath\b).*JSON\.stringify\(/;

/** The number of lines in a test file that write raw queue JSON. */
export function rawQueueSeedCount(text) {
  return text.split('\n').filter((l) => QUEUE_SEED_RAW.test(l)).length;
}

/** The raw queue seed baseline: lines allowed per file (keys repo-relative, forward slashes). */
export function readQueueSeedBaseline(repo) {
  const f = path.join(repo, 'scripts', 'lib', 'rawQueueSeedBaseline.json');
  return JSON.parse(fs.readFileSync(f, 'utf8')).files;
}
