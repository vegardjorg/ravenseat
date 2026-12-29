// =============================================================
// reviewSignals.js: review signals lift a reviewer in by what a task's diff ADDS, not only by its class.
//
// Why: the fixed reviewers follow the class (config().reviewers: K and U none, D `reviewer`, D+ also
// `reviewer-security`), and the helper agents are chosen by paths, labels and the plan. So a class K task that changed
// the sign-in flow, added a secret, fetched a URL built from data or wrote raw HTML got no security review at all.
//
// A signal has paths (a changed file matches, lib/queueHelpers.js pathPattern) and words (regular expressions tried on
// the ADDED lines of the diff). It counts only product code: code files (CODE_EXT), never test files, comment lines,
// removed lines or docs. The hit lifts the signal's reviewer in with one line of reason
// ("signal auth: src/Login.tsx, words auth.signOut"). The class stays the floor: a signal only adds, never removes.
// The one exception to "added lines only" is `loosening` (IN-19): it reads what a diff removes or narrows in gate,
// check and guard files, and its reason names file:line per hit ("signal loosening: scripts/check-x.mjs:12 removed a
// guard line"). The reason reaches the receive line ("Review signal: reviewer-security for signal loosening: ...")
// and the Reviewers section of the package, like every other signal.
// `allow-rule` (FR-123) is its mirror for what a diff ADDS: a new allow or grant decision in guard, grant or permission
// code, or a new allow entry in .claude/settings*.json or queue.config.json, again with file:line per hit.
//
// Narrow on purpose. A signal that fires on nearly every task gets ignored, and every review costs: no hit on the word
// "auth" alone or on reading the signed-in user (useAuth(), getUser()). The hit rate per signal is measured from the
// task records (`review_signals` written by receive) and shown by `ravenseat helpers`; a broad signal is marked.
//
// Project setup in queue.config.json, `review.signals`:
//   { "<name>": { "enabled": false } }                       switch a built-in off (a weakening, doctor names it)
//   { "auth": { "paths": ["src/gate/**"], "words": ["\\bmyLogin\\("] } }   add to a built-in
//   { "payments": { "reviewer": "reviewer", "words": ["\\bstripe\\.charges\\."] } }   a signal of its own
// Words are regular expressions (case does not matter). An invalid one is reported in signalSetup().problems and skipped.
//
// Pure logic (no file I/O), tested in lib/__tests__/reviewSignals.test.ts.
// =============================================================
'use strict';

const list = (x) => (Array.isArray(x) ? x.map(String).filter(Boolean) : []);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');

/** A line is cut to this many characters before the words are tried (minified code, a slow match). */
const MAX_LINE = 2000;

/** A signal is broad when it hits on more than this share of at least BROAD_MIN checked tasks. */
const BROAD_PCT = 30;
const BROAD_MIN = 10;

// The storage APIs a token or session must not land in carelessly (web, React Native, Expo, cookies).
const STORES = '(?:localStorage|sessionStorage|AsyncStorage|SecureStore|document\\.cookie|cookies\\.set)';

/**
 * The built-in signals. Words are regex sources (flag i). Paths use the helper path patterns: "dir/" = the folder from
 * the root, a pattern without "/" = that file name anywhere, "**" = any folders.
 */
const BUILTIN = Object.freeze({
  auth: Object.freeze({
    reviewer: 'reviewer-security',
    text: 'Sign-in, session, token storage, MFA, passkeys and route guards.',
    paths: Object.freeze([
      '**/auth/**',
      '**/(auth)/**',
      '**/mfa/**',
      '**/oauth/**',
      '**/login/**',
      '**/passkeys/**',
      '**/webauthn/**',
      'auth.*',
      '*auth.*',
      'auth.config.*',
      // AUD-B1-5: a session module (session.ts, useSession.ts, sessions.py, session-manager.ts, session_handler.py,
      // sessionStore.ts), not any name with "session" (sessionTimer.ts).
      '*session.*',
      '*sessions.*',
      '*session-*',
      '*session_*',
      '*sessionstore*',
      '*sessionmanager*',
      '*sessioncookie*',
      '*sessionmiddleware*',
      '*sessionhandler*',
      // autonomi-RV5 (review security#2 L1): the other common session module names (sessionToken.ts, sessionGuard.ts,
      // sessionService.ts, sessionProvider.tsx, SessionContext.tsx, sessionRefresh.ts); still not sessionTimer.ts.
      '*sessiontoken*',
      '*sessionguard*',
      '*sessionservice*',
      '*sessionprovider*',
      '*sessioncontext*',
      '*sessionrefresh*',
      '*login*',
      '*signin*',
      '*sign-in*',
      '*logout*',
      '*oauth*',
      '*mfa*',
      '*passkey*',
      '*webauthn*',
      '*stepup*',
      '*step-up*',
      'middleware.ts',
      'middleware.js',
    ]),
    words: Object.freeze([
      // Supabase, Firebase, NextAuth, Clerk, Auth0 and the like: calls that CHANGE who is signed in.
      '\\b(?:signIn\\w*|signUp\\w*|signOut|logout|setSession|refreshSession|verifyOtp|exchangeCodeForSession|onAuthStateChange|setActive|loginWithRedirect|handleRedirectCallback)\\s*\\(',
      '\\bauth\\.mfa\\.',
      '\\b(?:refresh_token|access_token|id_token)\\b',
      `${STORES}[^\\n]*(?:token|session|jwt)`,
      `(?:token|session|jwt)[^\\n]*${STORES}`,
      '\\bjwt\\.(?:sign|verify|decode)\\s*\\(',
      '\\b(?:SignJWT|jwtVerify)\\b',
      // Django and Rails sessions.
      '\\b(?:login|logout|authenticate)\\s*\\(\\s*request\\b',
      '\\breset_session\\b',
      '\\bsession\\[:',
    ]),
  }),
  secret: Object.freeze({
    reviewer: 'reviewer-security',
    text: 'A service-role or secret key, or a private key, in the code.',
    paths: Object.freeze([]),
    words: Object.freeze(['SERVICE_ROLE','\\b[A-Z0-9_]*(?:SECRET_KEY|PRIVATE_KEY|CLIENT_SECRET)\\b', 'PRIVATE KEY-----']),
  }),
  'url-from-data': Object.freeze({
    reviewer: 'reviewer-security',
    text: 'A request to a URL that is not a literal (server-side request forgery, open redirect).',
    paths: Object.freeze([]),
    // Not a regex: urlFromData() reads the first argument of the call (see below).
    words: Object.freeze([]),
    check: 'url',
  }),
  'html-sink': Object.freeze({
    reviewer: 'reviewer-security',
    text: 'Raw HTML into the page (cross-site scripting).',
    paths: Object.freeze([]),
    words: Object.freeze([
      '\\.(?:innerHTML|outerHTML)\\s*\\+?=',
      '\\bdangerouslySetInnerHTML\\b',
      '\\binsertAdjacentHTML\\s*\\(',
      '\\bdocument\\.write(?:ln)?\\s*\\(',
      '\\bv-html\\b',
      '\\{@html\\b',
      '\\bmark_safe\\s*\\(',
      '\\.html_safe\\b',
    ]),
  }),
  // IN-19. Friction: it costs one security review, and only when it fires; it stops nothing by itself. On by default:
  // in a real run a track made a check less strict, and only an ad hoc security review found the hole (then another,
  // across three fix rounds). False positives cost one review, a miss costs a hole.
  loosening: Object.freeze({
    reviewer: 'reviewer-security',
    text: 'A gate, check or guard made less strict: a guard line removed, a comparison changed, an allow-list entry added, a new early return or skip.',
    // Gate, check and guard files by name (plus the files the project's gates.quick and gates.full run). A path alone
    // never hits: the diff must also loosen something there (loosening() below).
    paths: Object.freeze(['*gate*', '*guard*', '*check*', '*policy*', '*policies*', '*allow*', '*verify*']),
    // review.signals.loosening.words: more guard-line words (a removed line with one counts as a removed guard).
    words: Object.freeze([]),
    check: 'loosening',
  }),
  // FR-123: a change that ADDS an allow or auto-grant rule (a grant decision, a hook's allow, an allow entry in the
  // settings) is a loosening too, but it removes nothing, so `loosening` did not see it and receive listed only the gap
  // and tests reviewers. Narrow on purpose: only guard-like code files (and the settings files), only added lines that
  // decide "allow" or "grant". Fail closed in the settings: an added entry whose list the hunk does not show counts.
  'allow-rule': Object.freeze({
    reviewer: 'reviewer-security',
    text: 'A new allow or auto-grant rule: a grant or allow decision in guard, grant or permission code, or an allow entry in the settings.',
    // A path alone never hits: an added line must decide allow (allowRules() below).
    paths: Object.freeze(['*grant*', '*guard*', '*approv*', '*permission*', '*policy*', '*policies*', '*allow*', '*hook*']),
    // review.signals["allow-rule"].words: more allow-decision words, tried on the added lines of those files.
    words: Object.freeze([]),
    check: 'allow-rule',
  }),
});

/** The names of the built-in signals. */
const BUILTIN_NAMES = Object.freeze(Object.keys(BUILTIN));

// ---- What counts as product code ----

/** The code file extensions a signal reads (never .md, .txt, .json or images). */
const CODE_EXT = new Set(
  'js jsx mjs cjs ts tsx mts cts vue svelte astro html htm py rb erb go java kt kts swift php cs rs scala dart ex exs lua sql'.split(' '),
);

/** Is the path a code file? */
function isCodePath(p) {
  const m = /\.([a-z0-9]+)$/i.exec(norm(p));
  return !!m && CODE_EXT.has(m[1].toLowerCase());
}

/** Is the path a test file (test folders, *.test.*, *.spec.*, *_test.go, test_*.py)? */
function isTestPath(p) {
  const s = norm(p).toLowerCase();
  return (
    /(^|\/)(__tests__|__mocks__|tests?|spec|specs|e2e|cypress|playwright)\//.test(s) ||
    /\.(test|spec|e2e)\.[a-z0-9]+$/.test(s) ||
    /_test\.go$/.test(s) ||
    /(^|\/)test_[^/]*\.py$/.test(s) ||
    /_spec\.rb$/.test(s)
  );
}

/** Is the line (an added line, without its "+") only a comment? */
function isCommentLine(text) {
  const t = String(text ?? '').trim();
  return /^(\/\/|\/\*|\*|#|<!--|--|\{\/\*)/.test(t);
}

// ---- The diff ----

/**
 * The added lines of a unified diff, per file: [{ file, text }]. The "+++" header and removed lines are never included;
 * a deleted file ("+++ /dev/null") has none.
 */
function addedLines(diff) {
  const out = [];
  let file = null;
  let inHunk = false;
  for (const line of String(diff ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      file = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      file = p === '/dev/null' ? null : norm(p.replace(/^b\//, ''));
      continue;
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (inHunk && file && line.startsWith('+')) out.push({ file, text: line.slice(1) });
  }
  return out;
}

// ---- The url-from-data check ----

// The request calls whose first argument is the URL (fetch, axios, got, ky, Python requests and urllib, Node http).
const REQUEST_CALL =
  /\b(?:fetch|axios(?:\.(?:get|post|put|patch|delete|head|request))?|got(?:\.(?:get|post|put|patch|delete))?|ky(?:\.(?:get|post|put|patch|delete))?|requests\.(?:get|post|put|patch|delete|head|request)|httpx\.(?:get|post|put|patch|delete)|urlopen|https?\.(?:get|request))\s*\(\s*/gi;

/** A fixed start of a URL: scheme + host + "/" or a same-site path ("/x", not "//x"). */
const FIXED_START = /^(?:https?:\/\/[^/\s'"`$]+\/|\/(?!\/))/i;

/**
 * Does a request call on the line take a URL that is not a literal? Fail-closed: a call whose argument cannot be read
 * on the line (nothing after "(") is a hit. A whole literal string is fine; a literal followed by "+" or a template
 * with "${" is fine only when the fixed part starts with scheme + host + "/" or a same-site path.
 */
function urlFromData(text) {
  REQUEST_CALL.lastIndex = 0;
  let m;
  while ((m = REQUEST_CALL.exec(text))) {
    const rest = text.slice(m.index + m[0].length);
    if (!rest.trim()) return true;
    const q = rest[0];
    if (q === "'" || q === '"' || q === '`') {
      const end = rest.indexOf(q, 1);
      if (end < 0) return true;
      const body = rest.slice(1, end);
      const after = rest.slice(end + 1).trimStart();
      if (q === '`' && body.includes('${')) {
        if (!FIXED_START.test(body.slice(0, body.indexOf('${')))) return true;
        continue;
      }
      if (after.startsWith('+')) {
        if (!FIXED_START.test(body)) return true;
        continue;
      }
      continue;
    }
    return true;
  }
  return false;
}

// ---- The loosening check (IN-19) ----
//
// The other signals read what a diff ADDS. A loosening is mostly what it REMOVES or narrows, so this check reads the
// removed and context lines too, only in gate, check and guard files. Four small rules, each one explainable:
//   1. removed a guard line: a removed line with if/throw/raise/assert/return false/exit(1) whose shape (names, strings
//      and numbers blanked) is not added back elsewhere in the file (a rename or a move is not a hit);
//   2. comparison changed: a removed and an added line equal except for a comparison operator or a number in a
//      comparison, and the change is not plainly stricter (== to ===, != to !==, || to &&);
//   3. allow-list entry added: more string entries added than removed in an allow, skip, ignore, exempt or trusted list;
//   4. early return or skip: an added `return;`, `return true`, `continue`, `exit(0)` or a skip word.
// Comment lines never count. Each hit names file:line (the line in the new file) and the rule.

/** Rows of a unified diff per file: [{ file, rows: [{ kind: ' '|'-'|'+', text, line }], context: [hunk header text] }]. */
function diffFiles(diff) {
  const out = [];
  let cur = null;
  let oldName = null;
  let inHunk = false;
  let line = 0;
  for (const raw of String(diff ?? '').split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) {
      cur = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && raw.startsWith('--- ')) {
      oldName = raw.slice(4).trim().replace(/^a\//, '');
      continue;
    }
    if (!inHunk && raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      // A deleted file keeps its old name: deleting a whole check removes its guards.
      cur = { file: norm(p === '/dev/null' ? oldName : p.replace(/^b\//, '')), rows: [], context: [] };
      out.push(cur);
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) {
      inHunk = true;
      line = Number(h[1]);
      if (cur && h[2].trim()) cur.rows.push({ kind: ' ', text: h[2], line: Math.max(1, line - 1), header: true });
      continue;
    }
    if (!inHunk || !cur) continue;
    const k = raw[0];
    if (k === ' ' || k === '+') cur.rows.push({ kind: k, text: raw.slice(1), line: line++ });
    else if (k === '-') cur.rows.push({ kind: k, text: raw.slice(1), line });
  }
  return out;
}

const GUARD_LINE = /\b(?:if|unless|elif|throw|raise|assert|abort|deny)\b|\breturn\s+false\b|\bexit\s*\(\s*[1-9]|\bexitCode\s*=\s*[1-9]|\bexit\s+[1-9]/;
const EARLY = /\breturn\s*(?:true|null|undefined|0)?\s*;?\s*\}?\s*$|\bcontinue\s*;?\s*\}?\s*$|\bexit\s*\(\s*0\s*\)|\bexit\s+0\b/;
// Narrow on purpose: `skipped.length` or a deny list ("disallowed", "untrusted") is not a hit.
const SKIP = /\.skip\b|\bskip\w*\s*\(|\bSKIP_\w+|\bskip\w*\s*[:=]\s*true\b|\bxit\s*\(|\bxdescribe\s*\(/i;
const ALLOW_WORD = /(?<!dis|un)(?:allow|whitelist|safelist|trust|exempt|ignore|bypass|permit)/i;
const BARE_ENTRY = /^\s*(['"`])[^'"`]*\1\s*[,\]]?\s*$/;
const COMPARE = /===|!==|==|!=|<=|>=|&&|\|\||<|>/g;
const KEEP_WORDS = new Set(
  'if else unless elif return throw raise assert true false null undefined none exit continue break new await not and or typeof'.split(' '),
);

/** A line without its strings and its trailing comment. */
function code(text) {
  return String(text).replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, 's').replace(/\s\/\/.*$|\s#.*$/, '');
}

/** The shape of a line: names, strings and numbers blanked, spaces gone (a rename keeps the shape). */
const shape = (text) => code(text).replace(/\b\d+(?:\.\d+)?\b/g, '0').replace(/[A-Za-z_$][\w$]*/g, (w) => (KEEP_WORDS.has(w) ? w : 'x')).replace(/\s+/g, '');

/** The line with its comparison operators and numbers blanked: two lines with the same key differ only there. */
const compareKey = (text) => code(text).replace(/\b\d+(?:\.\d+)?\b/g, '0').replace(COMPARE, '~').replace(/\s+/g, '');

/** Is the change from one comparison operator to another plainly stricter (never a hit)? */
const STRICTER = new Set(['==>===', '!=>!==', '||>&&']);

/** The loosening hits in one file's rows: [{ line, what }]. */
function looseningIn(f, extraWords) {
  const isGuard = (t) => GUARD_LINE.test(code(t)) || extraWords.some((re) => re.test(t));
  const rows = f.rows.filter((r) => !r.header && !isCommentLine(r.text) && r.text.trim());
  const removed = rows.filter((r) => r.kind === '-');
  const added = rows.filter((r) => r.kind === '+');
  const used = new Set();
  const out = [];
  // Rule 2: a comparison changed. Pairs a removed and an added line that differ only in operators or numbers.
  const paired = new Set();
  for (const r of removed) {
    const a = added.find((x) => !used.has(x) && compareKey(x.text) === compareKey(r.text) && code(x.text).replace(/\s+/g, '') !== code(r.text).replace(/\s+/g, ''));
    if (!a) continue;
    used.add(a);
    paired.add(r);
    const from = code(r.text).match(COMPARE) ?? [];
    const to = code(a.text).match(COMPARE) ?? [];
    const i = from.findIndex((op, n) => op !== to[n]);
    if (i >= 0 && from.length === to.length) {
      if (!STRICTER.has(`${from[i]}>${to[i]}`)) out.push({ line: a.line, what: `comparison ${from[i]} to ${to[i]}` });
      continue;
    }
    const nf = code(r.text).match(/\b\d+(?:\.\d+)?\b/g) ?? [];
    const nt = code(a.text).match(/\b\d+(?:\.\d+)?\b/g) ?? [];
    const j = nf.findIndex((x, n) => x !== nt[n]);
    if (j >= 0 && /[<>]/.test(code(a.text))) out.push({ line: a.line, what: `comparison limit ${nf[j]} to ${nt[j]}` });
  }
  // Rule 1: a removed guard line that is not added back (same shape) anywhere in the file.
  for (const r of removed) {
    if (paired.has(r) || !isGuard(r.text)) continue;
    const back = added.find((x) => !used.has(x) && shape(x.text) === shape(r.text));
    if (back) used.add(back);
    else out.push({ line: r.line, what: 'removed a guard line' });
  }
  // Rule 3: more allow-list entries added than removed.
  const allowCtx = /allow/i.test(f.file.split('/').pop());
  const entries = (kind) => {
    const hits = [];
    for (let n = 0; n < f.rows.length; n++) {
      const r = f.rows[n];
      if (r.kind !== kind || isCommentLine(r.text)) continue;
      const strings = (r.text.match(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g) ?? []).length;
      if (!strings) continue;
      if (ALLOW_WORD.test(code(r.text))) hits.push({ r, strings });
      else if (BARE_ENTRY.test(r.text)) {
        let ctx = allowCtx;
        for (let m = n - 1; m >= 0 && !ctx; m--) {
          const p = f.rows[m];
          if (p.kind === (kind === '+' ? '-' : '+')) continue;
          if (ALLOW_WORD.test(code(p.text))) ctx = true;
          else if (!BARE_ENTRY.test(p.text) && !isCommentLine(p.text)) break;
        }
        if (ctx) hits.push({ r, strings });
      }
    }
    return hits;
  };
  const plus = entries('+');
  const minus = entries('-');
  const count = (l) => l.reduce((s, x) => s + x.strings, 0);
  if (plus.length && count(plus) > count(minus)) out.push({ line: plus[0].r.line, what: 'allow-list entry added' });
  // Rule 4: a new early return or skip (an added line not matched to a removed one above).
  for (const a of added) {
    if (used.has(a)) continue;
    const t = code(a.text);
    if (SKIP.test(t)) out.push({ line: a.line, what: 'skip added' });
    else if (EARLY.test(t)) out.push({ line: a.line, what: 'early return added' });
  }
  return out.sort((x, y) => x.line - y.line);
}

/** The files the project's gates run (gates.quick and gates.full): path-like code tokens in the commands. */
function gateFiles(config) {
  const out = new Set();
  for (const key of ['quick', 'full'])
    for (const g of Array.isArray(config?.gates?.[key]) ? config.gates[key] : []) {
      const cmd = typeof g === 'string' ? g : typeof g?.command === 'string' ? g.command : '';
      for (const tok of cmd.split(/\s+/)) {
        const p = norm(tok.replace(/^['"]|['"]$/g, ''));
        if (isCodePath(p)) out.add(p.toLowerCase());
      }
    }
  return out;
}

/** The loosening hits of a diff: [{ file, line, what }], only in gate, check and guard files (`inScope`). */
function loosening(diff, inScope, extraWords = []) {
  const out = [];
  for (const f of diffFiles(diff)) if (inScope(f.file)) for (const h of looseningIn(f, extraWords)) out.push({ file: f.file, ...h });
  return out;
}

// ---- The allow-rule check (FR-123) ----

/** An added line that decides allow or grant: `decision: GRANT`, `permissionDecision: 'allow'`, `autoGrant: true` ... */
const ALLOW_DECISION = [
  /\b\w*(?:decision|verdict|behavior)\s*[:=]\s*['"`]?(?:allow|grant|approve|accept)\w*\b/i,
  /\bauto-?(?:grant|approve|allow)\w*['"`]?\s*[:=]\s*true\b/i,
  /\breturn\s+['"`](?:allow|grant|approve)\w*['"`]/i,
];
/** The settings files whose allow lists the check reads (JSON, so no code file). */
const SETTINGS_FILE =
  /(^|\/)(?:\.claude\/settings(?:\.local)?\.json|\.codex\/hooks\.json|\.agents\/hooks\.json|\.gemini\/settings\.json|queue\.config\.json)$/i;
/** A settings key whose entries let something through; any other key closes the allow context (deny, ask, gates). */
const ALLOW_KEY = /^(?:allow\w*|agentPackages|auto-?(?:grant|approve|allow)\w*|trusted\w*|additionalDirectories)$/i;
const JSON_KEY = /"((?:\\.|[^"\\])*)"\s*:/g;

/** The allow entries added in a settings file: [{ line, what }]. An entry whose list the hunk does not show counts. */
function settingsAllows(f) {
  const out = [];
  let ctx = null; // null = unknown (fail closed), 'allow', 'other'
  for (const r of f.rows) {
    if (r.header || r.kind === '-') continue;
    const keys = [...r.text.matchAll(JSON_KEY)].map((m) => m[1]);
    const ownAllow = keys.some((k) => ALLOW_KEY.test(k));
    if (keys.length) ctx = ALLOW_KEY.test(keys[keys.length - 1]) ? 'allow' : 'other';
    if (r.kind === '+') {
      const entries = (r.text.replace(JSON_KEY, '').match(/"(?:\\.|[^"\\])*"/g) ?? []).length;
      // An allow key of its own (`"allow": [...]`), or a bare entry in an allow list or in a list the hunk does not name.
      if (ownAllow || (entries && !keys.length && ctx !== 'other')) out.push({ line: r.line, what: 'new allow entry' });
    }
    if (/\]/.test(r.text.replace(/"(?:\\.|[^"\\])*"/g, ''))) ctx = null;
  }
  return out;
}

/** The allow-rule hits of a diff: [{ file, line, what }]: code files in scope (`inScope`) and the settings files. */
function allowRules(diff, inScope, isSettings, extraWords = []) {
  const out = [];
  for (const f of diffFiles(diff)) {
    if (isSettings(f.file)) {
      for (const h of settingsAllows(f)) out.push({ file: f.file, ...h });
      continue;
    }
    if (!inScope(f.file)) continue;
    for (const r of f.rows) {
      if (r.kind !== '+' || isCommentLine(r.text)) continue;
      const text = r.text.length > MAX_LINE ? r.text.slice(0, MAX_LINE) : r.text;
      if (ALLOW_DECISION.some((re) => re.test(text)) || extraWords.some((re) => re.test(text)))
        out.push({ file: f.file, line: r.line, what: 'new allow or grant rule' });
    }
  }
  return out;
}

// ---- The setup ----

/** A word as a regular expression, or a problem text. */
function compile(source) {
  try {
    return { re: new RegExp(source, 'i') };
  } catch (e) {
    return { problem: `word ${JSON.stringify(source)} is not a valid regular expression (${e.message})` };
  }
}

const NO_PACKS = Object.freeze({ signals: {}, codeExt: new Set(), codeFiles: new Set() });

/** What the turned-on stack packs add (review.packs). None turned on: nothing, and the pack data is not read. */
function packAdditions(config, packs) {
  const ids = list(config?.review?.packs);
  if (!ids.length) return NO_PACKS;
  const RP = require('./reviewPacks.js');
  return RP.packSignals(ids, packs ?? RP.builtinData());
}

/**
 * The signals for a project: the built-ins, what the turned-on stack packs add (review.packs, lib/reviewPacks.js),
 * what review.signals adds, and the project's own. Each:
 * { name, enabled, reviewer, text, paths, words (RegExp[]), check, builtin, fromPack, problems }. A signal with a
 * problem in its own definition (no reviewer, no paths and words) never hits; an invalid word is skipped and reported.
 * `packs` is the pack data (tests and validation pass their own; otherwise the shipped packs).
 */
function signalSetup(config, packs = undefined) {
  const own = isObject(config?.review?.signals) ? config.review.signals : {};
  const fromPacks = packAdditions(config, packs).signals;
  const out = {};
  const names = [...new Set([...BUILTIN_NAMES, ...Object.keys(fromPacks), ...Object.keys(own)])];
  for (const name of names) {
    // A pack's new signal (raw-sql, access-rule ...) is defined by the pack, with its reviewer and text.
    const b = BUILTIN[name] ?? fromPacks[name] ?? null;
    const p = BUILTIN[name] ? (fromPacks[name] ?? null) : null;
    const x = isObject(own[name]) ? own[name] : {};
    const problems = [];
    const sources = [...(b?.words ?? []), ...(p?.words ?? []), ...list(x.words)];
    const words = [];
    for (const s of sources) {
      const c = compile(s);
      if (c.re) words.push(c.re);
      else problems.push(c.problem);
    }
    const reviewer = typeof x.reviewer === 'string' && x.reviewer ? x.reviewer : (b?.reviewer ?? null);
    const paths = [...(b?.paths ?? []), ...(p?.paths ?? []), ...list(x.paths)];
    if (!b) {
      if (!reviewer) problems.push('no reviewer: set "reviewer" to the agent the signal lifts in');
      if (!paths.length && !list(x.words).length) problems.push('no paths and no words: the signal can never hit');
    }
    out[name] = {
      name,
      enabled: x.enabled !== false,
      reviewer,
      text: typeof x.text === 'string' ? x.text : (b?.text ?? ''),
      paths,
      words,
      check: b?.check ?? null,
      builtin: !!BUILTIN[name],
      fromPack: !BUILTIN[name] && !!fromPacks[name],
      problems,
      broken: !b && problems.some((p) => !p.startsWith('word ')),
    };
  }
  return out;
}

/**
 * The signals that hit for a task: [{ name, reviewer, reason }], at most one per signal. Paths count only for changed
 * code files outside tests; words only on added lines of such files that are not comment lines.
 * @param {{ config: object, changedPaths?: string[], diff?: string|null }} c
 */
function signalHits({ config, changedPaths = [], diff = null, packs = undefined } = {}) {
  const { matchesAny } = require('./queueHelpers.js');
  const setup = signalSetup(config, packs);
  // A pack can make more files count as code (.sql for database rules, .rules for Firebase).
  const extra = packAdditions(config, packs);
  const extraCode = (p) => {
    const f = norm(p);
    const ext = (/\.([a-z0-9]+)$/i.exec(f)?.[1] ?? '').toLowerCase();
    return extra.codeExt.has(ext) || extra.codeFiles.has(f.split('/').pop());
  };
  const product = (p) => (isCodePath(p) || extraCode(p)) && !isTestPath(p);
  const paths = list(changedPaths).map(norm).filter(product);
  const lines = addedLines(diff).filter((l) => product(l.file) && !isCommentLine(l.text));
  const out = [];
  let gates = null;
  for (const s of Object.values(setup)) {
    if (!s.enabled || s.broken || !s.reviewer) continue;
    if (s.check === 'loosening') {
      // A path alone never hits: the diff must loosen something in a gate, check or guard file. Up to three places,
      // each file:line with its rule, so the reviewer knows where to look.
      gates = gates ?? gateFiles(config);
      const inScope = (p) => product(p) && (matchesAny(p, s.paths) || gates.has(norm(p).toLowerCase()));
      const hits = loosening(diff, inScope, s.words);
      if (!hits.length) continue;
      const shown = hits.slice(0, 3).map((h) => `${h.file}:${h.line} ${h.what}`).join('; ');
      const more = hits.length > 3 ? ` and ${hits.length - 3} more` : '';
      out.push({ name: s.name, reviewer: s.reviewer, reason: `signal ${s.name}: ${shown}${more}` });
      continue;
    }
    if (s.check === 'allow-rule') {
      // FR-123: an added allow or grant decision in guard-like code, or an added allow entry in the settings.
      const inScope = (p) => product(p) && matchesAny(p, s.paths);
      const isSettings = (p) => SETTINGS_FILE.test(norm(p)) && !isTestPath(p);
      const hits = allowRules(diff, inScope, isSettings, s.words);
      if (!hits.length) continue;
      const shown = hits.slice(0, 3).map((h) => `${h.file}:${h.line} ${h.what}`).join('; ');
      const more = hits.length > 3 ? ` and ${hits.length - 3} more` : '';
      out.push({ name: s.name, reviewer: s.reviewer, reason: `signal ${s.name}: ${shown}${more}` });
      continue;
    }
    const why = [];
    if (s.paths.length) {
      const hit = paths.find((p) => matchesAny(p, s.paths));
      if (hit) why.push({ file: hit, what: 'path' });
    }
    for (const l of lines) {
      if (why.some((w) => w.what !== 'path')) break;
      const text = l.text.length > MAX_LINE ? l.text.slice(0, MAX_LINE) : l.text;
      if (s.check === 'url' && urlFromData(text)) {
        why.push({ file: l.file, what: 'a request URL that is not a literal' });
        continue;
      }
      const re = s.words.find((w) => w.test(text));
      if (re) {
        const word = (re.exec(text)?.[0] ?? '').trim().slice(0, 40);
        why.push({ file: l.file, what: `words ${word}` });
      }
    }
    if (!why.length) continue;
    const first = why.find((w) => w.what !== 'path') ?? why[0];
    const pathHit = why.find((w) => w.what === 'path');
    const parts = [first.what === 'path' ? `${first.file}` : `${first.file}, ${first.what}`];
    if (pathHit && pathHit !== first) parts.push(`path ${pathHit.file}`);
    out.push({ name: s.name, reviewer: s.reviewer, reason: `signal ${s.name}: ${parts.join(', ')}` });
  }
  return out;
}

// ---- The measurement ----

/**
 * The hit rate per signal from the task records receive writes (`review_signals: { at, hits }`, the latest receive).
 * @returns {{ checked: number, signals: Record<string, { hits: number, pct: number, broad: boolean }> }}
 */
function signalStatistics(queue, config) {
  const tasks = (Array.isArray(queue?.tasks) ? queue.tasks : []).filter((o) => isObject(o?.review_signals));
  const checked = tasks.length;
  const signals = {};
  for (const name of Object.keys(signalSetup(config))) {
    const hits = tasks.filter((o) => list(o.review_signals.hits).includes(name)).length;
    const pct = checked ? Math.round((hits * 100) / checked) : 0;
    signals[name] = { hits, pct, broad: checked >= BROAD_MIN && pct > BROAD_PCT };
  }
  return { checked, signals };
}

/** The measurement in lines for `ravenseat helpers`: one per signal, with the rate and a note when it is broad. */
function statisticsLines(st, setup = null) {
  if (!st.checked) return ['  No tasks checked yet (receive records which signals hit).'];
  return Object.entries(st.signals).map(([name, s]) => {
    const off = setup && setup[name] && !setup[name].enabled ? ' (off)' : '';
    const broad = s.broad ? ` · broad: hits on more than ${BROAD_PCT} %, narrow its paths or words in review.signals` : '';
    return `  ${name}${off}: ${s.hits} of ${st.checked} checked tasks (${s.pct} %)${broad}`;
  });
}

/** Is a value for review.signals a weakening (a built-in switched off)? */
function weakens(value) {
  if (!isObject(value)) return false;
  return Object.entries(value).some(([n, s]) => BUILTIN[n] && isObject(s) && s.enabled === false);
}

// ---- The pre-review facts (REVIEW-PRE-1) ----
//
// Reviewers spent turns finding callers and mechanical issues that code can list. So the review package gets a short
// facts section from code: exports added, removed or changed (the signature line), their callers outside the diff,
// new exports no test file names, new spawn/exec calls without a timeout and new eslint-disable lines. These are FACTS,
// not findings: the section says so, and the reviewers still judge whether one matters.
// Git is injected (`git(args)` returns stdout or null), so the logic stays testable; a git failure only empties the
// export part, never the package.

/** The files whose exports are read (the export scan of lib/contextPack.js exportNames reads JS and TS). */
const EXPORT_EXT = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/i;
/** At most this many exports get a caller search (one git grep each), and this many lines per group in the section. */
const FACT_NAMES = 20;
const FACT_LINES = 15;
const FACT_CALLERS = 5;
// A process call: Node child_process (not `re.exec(`: a call after "." counts only on child_process/cp) and Python
// subprocess. The call's own arguments are read up to its closing parenthesis for a `timeout`.
const SPAWN_CALL =
  /(?:^|[^.\w$])(spawnSync|spawn|execFileSync|execFile|execSync|exec|fork)\s*\(|\b(?:child_process|childProcess|cp)\.(spawnSync|spawn|execFileSync|execFile|execSync|exec|fork)\s*\(|\b(subprocess\.(?:run|call|check_call|check_output|Popen))\s*\(/;

/** The files of a diff with their old and new path (null for /dev/null) and the added rows with their new line. */
function factFiles(diff) {
  const out = [];
  let cur = null;
  let oldPath = null;
  let inHunk = false;
  let line = 0;
  for (const raw of String(diff ?? '').split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) {
      cur = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && raw.startsWith('--- ')) {
      const p = raw.slice(4).trim();
      oldPath = p === '/dev/null' ? null : norm(p.replace(/^a\//, ''));
      continue;
    }
    if (!inHunk && raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      cur = { old: oldPath, new: p === '/dev/null' ? null : norm(p.replace(/^b\//, '')), added: [] };
      out.push(cur);
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) {
      inHunk = true;
      line = Number(h[1]);
      continue;
    }
    if (!inHunk || !cur) continue;
    if (raw[0] === '+') cur.added.push({ text: raw.slice(1), line: line++ });
    else if (raw[0] === ' ') line++;
  }
  return out;
}

/** The new spawn/exec calls in a file's added rows that name no timeout in their own arguments: [{ line, call }]. */
function spawnsWithoutTimeout(added) {
  const out = [];
  for (let i = 0; i < added.length; i++) {
    const r = added[i];
    if (isCommentLine(r.text)) continue;
    const t = code(r.text);
    const m = SPAWN_CALL.exec(t);
    if (!m) continue;
    // The call's arguments: from its "(" to the matching ")", over at most 8 following added lines in a row.
    let text = t.slice(m.index + m[0].length - 1);
    let depth = 0;
    let closed = false;
    for (let j = i; j < added.length && j < i + 9; j++) {
      if (j > i) {
        if (added[j].line !== added[j - 1].line + 1) break;
        text = code(added[j].text);
      }
      for (const ch of text) {
        if (ch === '(') depth++;
        else if (ch === ')' && --depth === 0) {
          closed = true;
          break;
        }
      }
      if (/\btimeout\b/i.test(text)) {
        closed = 'timeout';
        break;
      }
      if (closed) break;
    }
    if (closed !== 'timeout') out.push({ line: r.line, call: m[1] ?? m[2] ?? m[3] });
  }
  return out;
}

/** The `git grep` lines as { file, line }, without the `<rev>:` prefix. */
function grepHits(outText, rev) {
  const pre = rev ? `${rev}:` : '';
  const out = [];
  for (const l of String(outText ?? '').split(/\r?\n/)) {
    const s = pre && l.startsWith(pre) ? l.slice(pre.length) : l;
    const m = /^(.*?):(\d+):/.exec(s);
    if (m) out.push({ file: norm(m[1]), line: Number(m[2]) });
  }
  return out;
}

/**
 * The pre-review facts of a diff, from code. `git(args)` (stdout or null) reads the files at `base` and `tip` and searches
 * callers at `tip`; without it (or without base and tip) the export part is empty and the diff facts still come.
 * @returns {{ exports: {file,name,kind,line}[], callers: Record<string,string[]>, untested: {file,name,line}[],
 *   spawnNoTimeout: {file,line,call}[], eslintDisable: {file,line,text}[] }}
 */
function preReviewFacts({ diff = '', git = null, base = null, tip = null } = {}) {
  const run = (args) => {
    if (typeof git !== 'function') return null;
    try {
      const r = git(args);
      return typeof r === 'string' ? r : null;
    } catch {
      return null;
    }
  };
  const files = factFiles(diff);
  const product = (p) => !!p && isCodePath(p) && !isTestPath(p);
  const facts = { exports: [], callers: {}, untested: [], spawnNoTimeout: [], eslintDisable: [] };
  for (const f of files) {
    if (!product(f.new)) continue;
    for (const s of spawnsWithoutTimeout(f.added)) facts.spawnNoTimeout.push({ file: f.new, ...s });
    for (const r of f.added)
      if (/\beslint-disable/.test(r.text)) facts.eslintDisable.push({ file: f.new, line: r.line, text: r.text.trim().slice(0, 120) });
  }
  // The exports: the export scan on the file at base and at tip.
  if (typeof git === 'function' && base && tip) {
    const { exportNames } = require('./contextPack.js');
    for (const f of files) {
      const p = f.new ?? f.old;
      if (!product(p) || !EXPORT_EXT.test(p)) continue;
      const oldText = f.old ? run(['show', `${base}:${f.old}`]) : '';
      const newText = f.new ? run(['show', `${tip}:${f.new}`]) : '';
      // A file git could not read is skipped: reading it as empty would list every export as removed or added.
      if (oldText == null || newText == null) continue;
      const before = exportNames(oldText);
      const after = exportNames(newText);
      const oldLines = oldText.split(/\r?\n/);
      const newLines = newText.split(/\r?\n/);
      const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
      for (const o of before) {
        const n = after.find((x) => x.name === o.name);
        if (!n) facts.exports.push({ file: p, name: o.name, kind: 'removed', line: null });
        else if (flat(oldLines[o.line - 1]) !== flat(newLines[n.line - 1])) facts.exports.push({ file: p, name: o.name, kind: 'changed', line: n.line });
      }
      for (const n of after)
        if (!before.some((o) => o.name === n.name)) facts.exports.push({ file: p, name: n.name, kind: 'added', line: n.line });
    }
    // The callers outside the diff and the tests, one git grep per name at the tip.
    const changed = new Set(files.flatMap((f) => [f.old, f.new]).filter(Boolean));
    for (const e of facts.exports.slice(0, FACT_NAMES)) {
      if (e.name === 'default' || e.name in facts.callers) continue;
      const hits = grepHits(run(['grep', '-n', '-w', '-F', '-e', e.name, tip, '--']), tip);
      facts.callers[e.name] = hits.filter((h) => !changed.has(h.file) && !isTestPath(h.file)).map((h) => `${h.file}:${h.line}`);
      if (e.kind === 'added' && !hits.some((h) => isTestPath(h.file))) facts.untested.push({ file: e.file, name: e.name, line: e.line });
    }
  }
  return facts;
}

/** The facts as a section of the review package (00-package.md); [] when there is nothing to say. */
function preReviewSection(facts) {
  if (!facts) return [];
  const groups = [];
  const cap = (rows) => (rows.length > FACT_LINES ? [...rows.slice(0, FACT_LINES), `- ... and ${rows.length - FACT_LINES} more`] : rows);
  if (facts.exports?.length) {
    const rows = facts.exports.map((e) => {
      const where = e.line ? `${e.file}:${e.line}` : e.file;
      const c = facts.callers?.[e.name];
      const callers = !c
        ? 'not searched'
        : c.length
          ? c.slice(0, FACT_CALLERS).join(', ') + (c.length > FACT_CALLERS ? ` and ${c.length - FACT_CALLERS} more` : '')
          : 'none';
      return `- \`${e.name}\` (${where}) ${e.kind}; callers outside the diff: ${callers}`;
    });
    groups.push('**Exports added, removed or changed** (JS and TS; changed = the definition line differs):', ...cap(rows));
  }
  // The search stops at FACT_NAMES exports: the new ones past it are counted, so a missing line never reads as tested.
  const unsearched = (facts.exports ?? []).filter((e) => e.kind === 'added' && e.name !== 'default' && !facts.callers?.[e.name]).length;
  if (facts.untested?.length || unsearched)
    groups.push(
      '**New exports no test file names:**',
      ...cap((facts.untested ?? []).map((u) => `- ${u.file}:${u.line} \`${u.name}\``)),
      ...(unsearched ? [`- ${unsearched} more new export(s) not searched (cap ${FACT_NAMES})`] : []),
    );
  if (facts.spawnNoTimeout?.length)
    groups.push('**New spawn/exec calls without a timeout in their arguments:**', ...cap(facts.spawnNoTimeout.map((s) => `- ${s.file}:${s.line} \`${s.call}\``)));
  if (facts.eslintDisable?.length)
    groups.push('**New eslint-disable lines:**', ...cap(facts.eslintDisable.map((d) => `- ${d.file}:${d.line} \`${d.text.replace(/`/g, "'")}\``)));
  if (!groups.length) return [];
  return [
    '',
    '## Pre-review facts (from code, not findings)',
    '',
    'Listed by code (lib/reviewSignals.js preReviewFacts), not judged: each line is a place to look, not a finding. You judge whether it matters; a fact that is fine needs no word in your report. The callers are a word search at the branch tip, so a name can also hit unrelated code.',
    '',
    ...groups,
  ];
}

/** Generic names whose word-grep hits across a repo are mostly noise, skipped by externalCallersOf. */
const GENERIC_CALLER_NAMES = new Set([
  'main', 'run', 'init', 'get', 'set', 'add', 'put', 'del', 'read', 'write', 'render', 'draw', 'test', 'exec',
  'call', 'apply', 'bind', 'toString', 'valueOf', 'constructor', 'default', 'index', 'handler', 'setup', 'close',
  'open', 'start', 'stop', 'parse', 'format', 'check', 'load', 'save', 'list', 'find', 'next', 'prev', 'help',
]);

/**
 * REVIEW-CONTEXTPACK-1: snapshot-safe callers outside the diff for functions whose body or signature changed.
 * Uses `changedFunctions(diff)` + `git grep -n -I -w -F -e <name> <tip> --` (reads the git commit at `tip`, never the
 * working tree). Returns top `maxSummary` lines for `00-package.md` and full `callers.md` markdown (up to `maxAll`),
 * or empty/null when there are no external callers. Never throws.
 */
function externalCallersOf({ diff = '', git = null, tip = null, maxFunctions = 12, maxSummary = 15, maxAll = 100 } = {}) {
  const empty = { entries: [], total: 0, summaryLines: [], markdown: null };
  if (typeof git !== 'function' || !tip || !diff) return empty;
  try {
    const { changedFunctions } = require('./logic/results.js');
    const files = factFiles(diff);
    const changed = new Set(files.flatMap((f) => [f.old, f.new]).filter(Boolean));
    const fns = changedFunctions(diff, { max: 200 }).filter(
      (f) => f.name && f.name.length >= 4 && !GENERIC_CALLER_NAMES.has(f.name) && isCodePath(f.file) && !isTestPath(f.file),
    );
    const unique = fns.filter((f, i) => fns.findIndex((x) => x.name === f.name) === i);
    const picked = unique.slice(0, maxFunctions);
    if (!picked.length) return empty;
    // WEEKEND-LOW-3: a cut list says so, also when the searched functions have no caller.
    const unsearched = unique.length - picked.length;
    const notSearched = unsearched ? [`- ${unsearched} more changed function(s) not searched (cap ${maxFunctions})`] : [];
    const noCallers = unsearched ? { ...empty, summaryLines: ['', '## Callers outside the diff', '', ...notSearched] } : empty;
    // Batch all picked function names into ONE git grep call instead of spawning git once per function.
    let out = null;
    try {
      const r = git(['grep', '-n', '-I', '-w', '-F', ...picked.flatMap((f) => ['-e', f.name]), tip, '--']);
      out = typeof r === 'string' ? r : null;
    } catch {
      out = null;
    }
    if (!out) return noCallers;
    const pre = `${tip}:`;
    const hitsByFn = new Map(picked.map((f) => [f.name, []]));
    const wordRes = picked.map((f) => ({
      name: f.name,
      re: new RegExp(`(?<![A-Za-z0-9_$])${f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_$])`),
    }));
    for (const line of out.split(/\r?\n/)) {
      const s = line.startsWith(pre) ? line.slice(pre.length) : line;
      const m = /^(.*?):(\d+):(.*)$/.exec(s);
      if (!m) continue;
      const file = norm(m[1]);
      if (changed.has(file) || !isCodePath(file)) continue;
      const lineNo = Number(m[2]);
      const body = m[3];
      for (const { name, re } of wordRes) {
        if (re.test(body)) hitsByFn.get(name).push({ file, line: lineNo });
      }
    }
    const entries = [];
    let total = 0;
    for (const fn of picked) {
      const hits = hitsByFn.get(fn.name) ?? [];
      if (!hits.length) continue;
      const prod = [];
      const tests = [];
      const seenHit = new Set();
      for (const h of hits) {
        const key = `${h.file}:${h.line}`;
        if (seenHit.has(key)) continue;
        seenHit.add(key);
        const item = { file: h.file, line: h.line, isTest: isTestPath(h.file) };
        if (item.isTest) tests.push(item);
        else prod.push(item);
      }
      const callers = [...prod, ...tests];
      if (!callers.length) continue;
      total += callers.length;
      entries.push({ name: fn.name, definedIn: `${fn.file}:${fn.line}`, callers });
    }
    if (!entries.length) return noCallers;

    const summaryRows = [];
    let shown = 0;
    for (const e of entries) {
      if (shown >= maxSummary) break;
      const budget = Math.min(3, maxSummary - shown);
      const slice = e.callers.slice(0, budget);
      shown += slice.length;
      const rest = e.callers.length - slice.length;
      const refs = slice.map((c) => `${c.file}:${c.line}${c.isTest ? ' (test)' : ''}`).join(', ');
      summaryRows.push(`- \`${e.name}\` (${e.definedIn}): ${refs}${rest > 0 ? ` (+${rest} more in callers.md)` : ''}`);
    }
    const noLine = entries.length - summaryRows.length;
    if (noLine) summaryRows.push(`- ... and ${noLine} more function(s) with callers in \`callers.md\``);
    const summaryLines = [
      '',
      '## Callers outside the diff',
      '',
      `Snapshot-safe callers at \`${String(tip).slice(0, 12)}\` for functions changed in this diff (${total} site(s); ${total > maxAll ? `the first ${maxAll}` : 'full list'} in \`callers.md\`):`,
      ...summaryRows,
      ...notSearched,
    ];

    const md = [
      `# Callers outside the diff (${String(tip).slice(0, 12)})`,
      '',
      'Generated from `git grep` at the branch tip for functions touched by the diff. Product-code callers come first.',
      '',
    ];
    let emitted = 0;
    for (const e of entries) {
      if (emitted >= maxAll) break;
      md.push(`## \`${e.name}\` (${e.definedIn})`, '');
      for (const c of e.callers) {
        if (emitted >= maxAll) break;
        md.push(`- ${c.file}:${c.line}${c.isTest ? ' (test)' : ''}`);
        emitted++;
      }
      md.push('');
    }
    if (total > emitted) md.push(`_... and ${total - emitted} more caller site(s) omitted (cap ${maxAll})._`, '');
    if (unsearched) md.push(...notSearched, '');
    return { entries, total, summaryLines, markdown: md.join('\n') };
  } catch {
    return empty;
  }
}

/** The section for receive in one call; never throws (a failure leaves the package as before). */
function preReviewPackage({ diff = '', git = null, base = null, tip = null } = {}) {
  try {
    return preReviewSection(preReviewFacts({ diff, git, base, tip }));
  } catch {
    return [];
  }
}

module.exports = {
  preReviewFacts,
  preReviewSection,
  preReviewPackage,
  externalCallersOf,
  BUILTIN,
  BUILTIN_NAMES,
  BROAD_PCT,
  BROAD_MIN,
  isCodePath,
  isTestPath,
  isCommentLine,
  addedLines,
  urlFromData,
  loosening,
  signalSetup,
  signalHits,
  signalStatistics,
  statisticsLines,
  weakens,
};
