// =============================================================
// secretScan.js: the secret precheck the push guard runs before a plain push of baseBranch from the main session.
//
// WHY: a key that reaches the remote stays in its history, also after the file is deleted. The cheapest moment to
// catch one is right before the push, on exactly what is about to leave the machine. The guard only ASKS on a hit
// (never denies): the owner looks at the named lines and decides. It is a safety net, not a full scanner.
//
// What is scanned: the added lines of EVERY commit the push sends, `git log -p --no-merges <remote>/<baseBranch>..
// <baseBranch>` (M4 in plans/review-2026-11-02.md). The net diff alone missed a key added in one commit and deleted in
// the next: the remote still gets it in the history. A log over secretScan.maxBytes goes to gitleaks as a whole when it is
// on PATH (PUSH-WORD-HOLD-1), else falls back to the net diff (better than nothing).
// A first push has no remote ref, so it scans the branch minus what the remote has on other branches.
//   - gitleaks, when it is on PATH: `gitleaks git --log-opts=<range> --redact`, with the time cap. Any problem with
//     it (an old version without `git`, a crash, the time cap) falls back to the built-in patterns.
//   - otherwise the built-in patterns below (PATTERNS): few, specific formats with a low false-positive rate (JWTs
//     included), plus three rules that skip test, fixture, example and Markdown files: a URI with a password in it
//     (scheme://user:pass@host), a value line in a `.env` style file (.env, .env.local, .env.production; never
//     .env.example and the like), and the generic "name = long value" rule.
// An incomplete scan is a question too, never a silent pass (the owner can still push): the output over
// secretScan.maxBytes even as a net diff, git over secretScan.timeoutMs or the whole scan over DEADLINE_MS, or any error.
// The answer's `incomplete` says why.
// Time (review 2026-11-11, S4): each git or gitleaks call has secretScan.timeoutMs, and the whole scan has one deadline,
// DEADLINE_MS, kept well below the push guard hook's own timeout in hooks/hooks.json (10 s), so the hook always answers.
// Before the cap, a few slow steps could add up past the hook limit; Claude Code then killed the hook and the push went
// without a question. No step gets more time than is left, and a scan out of time is incomplete, which asks.
// The question names file:line, the rule and the commit only, NEVER the matched text (the dialog and the transcript
// would otherwise copy the secret around).
//
// Config: secretScan { enabled, maxBytes, timeoutMs, atReceive, allowlist } in queue.config.json (lib/queueConfig.js);
// atReceive and allowlist are off by default (lib/optInChecks.js). testPrefix (IN-11, receive only): the test fakes
// let through, see isTestFake below.
// QUEUE_SECRET_SCANNER=builtin skips gitleaks (tests).
//
// Used by: hook-push-guard.mjs (secretQuestion -> scanPush), `ravenseat receive` (scanRange on the track's own commits,
// <baseBranch>..<branch>; cli/merge.mjs receiveSecretScan, secretScan.atReceive) and the doctor row for approved commands
// (matchLine; lib/allowlistSecrets.js), and `ravenseat secrets scan` (matchValue, the tracked files and the history;
// lib/repoSecretScan.js). Tested in: lib/__tests__/secretScan.test.ts.
// =============================================================

const { spawnSync } = require('node:child_process');

/**
 * The whole scan's time limit in ms (all git and gitleaks calls together). The push guard hook has 10 s (hooks.json),
 * and node's start, the config and the other git calls of the hook need the rest. Not a setting on purpose: a larger
 * value would let the hook be killed, and a killed hook lets the push through. __tests__/redteam/reviewGaps2.test.ts
 * checks the margin against hooks.json.
 */
const DEADLINE_MS = 6000;
/** The answer of a scan out of time (a slow git call or, round 6 M1, the built-in rules on the lines). */
const tooLong = (ms) => `the scan took too long (it has ${ms / 1000} s in all, so the push guard always answers)`;

/**
 * The built-in patterns: { id, re }. Kept small on purpose; each one is a format a provider issues, so a match is
 * almost always a real key. They run in every file (also tests and docs). lib/askBundle.js redacts with them too.
 */
const PATTERNS = Object.freeze([
  { id: 'private-key', re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { id: 'gitlab-token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { id: 'slack-webhook', re: /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]{20,}/ },
  { id: 'stripe-live-key', re: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'azure-storage-key', re: /AccountKey=[A-Za-z0-9+/]{80,}={0,2}/ },
  { id: 'openai-key', re: /\bsk-[A-Za-z0-9_-]*T3BlbkFJ[A-Za-z0-9_-]{10,}/ },
  { id: 'anthropic-key', re: /\bsk-ant-[a-z]+\d{2}-[A-Za-z0-9_-]{60,}/ },
  { id: 'xai-key', re: /\bxai-[A-Za-z0-9]{60,}/ },
  // A JSON Web Token (three base64url parts, header and payload starting with {"): e.g. a Supabase service_role key.
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { id: 'supabase-secret-key', re: /\bsb_secret_[A-Za-z0-9_-]{20,}/ },
  { id: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { id: 'sendgrid-key', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/ },
  { id: 'huggingface-token', re: /\bhf_[A-Za-z0-9]{34,}\b/ },
  { id: 'digitalocean-token', re: /\bdo[por]_v1_[a-f0-9]{64}\b/ },
  { id: 'google-oauth-secret', re: /\bGOCSPX-[A-Za-z0-9_-]{28}\b/ },
  { id: 'gcp-service-account', re: /"type"\s*:\s*"service_account"/ },
]);

/**
 * The generic rule: a name with password/secret/token/api key (or a cloud key name such as SERVICE_ROLE_KEY,
 * AWS_SECRET_ACCESS_KEY, CLIENT_SECRET) in it, then = or :, then a long value. The value is read up to 512 chars (review
 * round 6 M1): it used to run to the end of the line, so each of many matches on one line cost the whole line again.
 * A longer value is judged on its first 512 chars, which is enough to see a digit, a letter or a placeholder.
 */
const GENERIC =
  /(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|role[_-]?key|signing[_-]?key|encryption[_-]?key|auth[_-]?key)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']?([^\s"'`,;]{16,512})/i;
/**
 * Values that are references or placeholders, not a secret. `<[^<>]*>` (review round 6 M1), not `<.*>`: the old form
 * tried every `<` and ran to the end of the value from each, so a value with thousands of `<` took hundreds of ms.
 */
const PLACEHOLDER = /^[$%{<]|process\.env|os\.environ|getenv|\(|\{\{|example|changeme|your[_-]|x{6,}|\*{4,}|<[^<>]*>/i;
/** A URI with a user and a password: scheme://user:password@host. Group 1 = user, group 2 = password. */
const URI_CREDENTIALS = /\b[a-z][a-z0-9+.-]{1,30}:\/\/([^\s:@/"'`]{1,128}):([^\s@/"'`]{1,256})@[A-Za-z0-9[\]._-]+/i;
/** Passwords in URIs that are local defaults or placeholders, not a secret. */
const DEFAULT_PASSWORDS = new Set([
  'password',
  'pass',
  'passwd',
  'pwd',
  'secret',
  'postgres',
  'root',
  'admin',
  'test',
  'user',
  'changeme',
  'guest',
  'mysql',
]);
/** A value line in a .env style file: NAME=value (optionally `export NAME=value`). Group 1 = the value. */
const ENV_LINE = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*?)\s*$/;

/** Test, fixture, example and docs files: the context rules are skipped there (dummy values are normal in them). */
function isQuietFile(file) {
  const f = String(file || '').replace(/\\/g, '/');
  if (/(^|\/)(tests?|__tests__|spec|specs|fixtures?|testdata|mocks?|__mocks__|examples?)\//i.test(f)) return true;
  const base = f.split('/').pop();
  return (
    /\.(test|spec)\.[a-z0-9]+$/i.test(base) ||
    /_test\.[a-z0-9]+$/i.test(base) ||
    /^test_.*\.py$/i.test(base) ||
    /\.(md|mdx|rst|txt)$/i.test(base) ||
    /\.(example|sample|template|dist)$/i.test(base) ||
    /(^|[.-])lock(\.json|\.ya?ml)?$|-lock\.|\.lock$/i.test(base)
  );
}

// ---- Test fakes (IN-11): the fixed prefix under test paths, at receive only ------------------------------------------
// WHY: a test of token handling (does the token leak?) needs a token-like value, and each such hit stopped the merge
// until the owner ran `merge --allow-secret`. The owner chose one fixed pattern instead: a value that starts with
// secretScan.testPrefix (default `fake-`) in a test path passes at receive, logged every time.
// Friction note: this removes a stop that today needs the owner each time. On by default because the owner chose it;
// it lets through only the fixed prefix in test paths, a real provider key behind the prefix still stops, and every pass
// is a SECRET (test fake, allowed) line and a time log row (cli/merge/receiveChecks.mjs). "" turns it off.
// The push check never passes testPrefix, so it asks on these as before.
// Limits (review round 4 L1), known and accepted:
//   - With gitleaks, a provider key gitleaks knows but the built-in list (PATTERNS) does not, for example a Shopify
//     `shpat_` token, passes when it stands behind the prefix: isTestFake checks the token with the built-in rules only.
//   - A quiet test path (isQuietFile: a `__tests__/` folder, a `*.test.*` file) gets no built-in generic, URI or `.env`
//     hit at all, in the scan or in the rest-of-line check here; only the provider patterns and JWTs run there.

/** The provider patterns that are a real key whatever stands before them. Not jwt: a JWT is a format, and tests sign their own. */
const HIGH_CONFIDENCE = PATTERNS.filter((p) => p.id !== 'jwt');

/**
 * A safe test prefix (review M1): a letter, two or more letters or digits, then - or _ (`fake-`, `test_`). Anything
 * else (`""`, `" "`, `"e"`, `"eyJhb"`, `"fake"` with no separator) means off: a short or separator-less prefix is
 * the start of many real values, so it would pass them. The one place this is decided (isTestFake, gitleaks and the
 * settings row's `weakens` in lib/settings/guards.js all use it).
 */
const SAFE_TEST_PREFIX = /^[A-Za-z][A-Za-z0-9]{2,}[-_]$/;
/** Fillers for the provider probe below: mixed letters and digits, and hex (some providers issue hex tails). */
const PROBE_FILLERS = ['a1B2c3D4e5', 'a0b1c2d3e4'];
const providerPrefixCache = new Map();
/**
 * Does a provider key start with `prefix` (review round 2 L1)? `ghp_`, `xoxb-`, `glpat-` and `npm_` fit the safe form,
 * but a real GitHub, Slack, GitLab or npm token starts with them. Probed: the prefix plus a filler of 1 to 120
 * characters, tested against every high-confidence pattern. Cached per prefix (a few thousand regex tests once).
 */
function providerPrefix(prefix) {
  if (providerPrefixCache.has(prefix)) return providerPrefixCache.get(prefix);
  let hit = false;
  for (const filler of PROBE_FILLERS) {
    const long = filler.repeat(12);
    for (let n = 1; n <= 120 && !hit; n++) {
      const probe = prefix + long.slice(0, n);
      hit = HIGH_CONFIDENCE.some((p) => p.re.test(probe));
    }
  }
  providerPrefixCache.set(prefix, hit);
  return hit;
}
function safeTestPrefix(prefix) {
  return typeof prefix === 'string' && SAFE_TEST_PREFIX.test(prefix) && !providerPrefix(prefix);
}

/** A test path for the fakes: a __tests__/, tests/, test/ or fixtures/ folder, or a *.test.* or *.spec.* file. Narrower than isQuietFile on purpose. */
function isTestPath(file) {
  const f = String(file || '').replace(/\\/g, '/');
  return /(^|\/)(__tests__|tests|test|fixtures)\//.test(f) || /\.(test|spec)\./.test(f.split('/').pop());
}

/**
 * The high-confidence patterns without their word boundaries (review round 3 M1): inside a prefixed token a real key
 * glued after a word character (`fake-x<ghp token>`, `fake-1AKIA...`) has no boundary before it, and one with a word
 * character glued on after it has none after it, so the bounded pattern would never see it. Used only on the text of a
 * prefixed token, so a false hit only stops a fake (safe side).
 */
const HIGH_CONFIDENCE_ANYWHERE = HIGH_CONFIDENCE.map((p) => ({
  id: p.id,
  re: new RegExp(p.re.source.replace(/^\\b|\\b$/g, ''), p.re.flags),
}));
/** Exactly one JWT and nothing else (review round 2 M1): header.payload.signature, anchored at both ends. */
const ONE_JWT = /^eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;

/** A JWT anywhere (review round 4 M1): header.payload with no word boundary, so `x<JWT>` is seen too. */
const JWT_ANYWHERE = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}/;

/**
 * Is the text after the prefix the approved fake JWT (review M2)? Exactly one anchored JWT (round 2 M1) whose payload
 * carries the prefix (a `sub` of `fake-user`), so a real JWT copied behind the prefix is not approved. The payload is
 * decoded in memory (base64url, then JSON) and never printed, returned or stored; one that does not decode to JSON is
 * not approved.
 */
function approvedFakeJwt(s, prefix) {
  const text = String(s);
  if (!ONE_JWT.test(text)) return false;
  try {
    const payload = Buffer.from(text.split('.')[1], 'base64url').toString('utf8');
    JSON.parse(payload);
    return payload.includes(prefix);
  } catch {
    return false;
  }
}

/**
 * Does `s` hold a real secret (review round 4 M1)? The ONE check for both the fake token and the rest of the line: a
 * JWT anywhere (JWT_ANYWHERE, no word boundary), a high-confidence provider key anywhere (HIGH_CONFIDENCE_ANYWHERE), or
 * any rule matchValue runs on this file (the generic one too, review M3). The approved fake JWT is cut out by the
 * caller before this runs; nothing else is let off. Over 4000 chars it answers true without checking (round 5 L1).
 */
function holdsReal(s, file) {
  const text = String(s);
  // Over 4000 chars (review round 5 L1): not checked, counted as real, so the line is no fake (fail closed). JWT_ANYWHERE
  // has no word boundary and was quadratic on a long `eyJeyJ...` run (240 KB took 38 s). Friction: a fake on such a line
  // stops the merge as any hit does. Not a setting on purpose: the same cap as matchValue's, and a larger value only
  // brings back the slow case.
  if (text.length > 4000) return true;
  return JWT_ANYWHERE.test(text) || HIGH_CONFIDENCE_ANYWHERE.some((p) => p.re.test(text)) || !!matchValue(text, file);
}

/**
 * Is a hit a test fake? All of: `prefix` is safe (safeTestPrefix), the file is a test path, the matched `value` sits in a
 * token that starts with the prefix, and holdsReal finds nothing in any such token (with the approved fake JWT cut out,
 * approvedFakeJwt) nor in what is left of `text` once those tokens are blanked (a real key next to the fake still stops).
 * The value is read in memory only; nothing here prints or returns it.
 * @param {string} file  the file of the hit
 * @param {string} text  the line (or, for gitleaks, the matched secret itself)
 * @param {string} value  the matched value
 * @param {string} prefix  secretScan.testPrefix
 */
function isTestFake(file, text, value, prefix) {
  if (!safeTestPrefix(prefix) || !value || !isTestPath(file)) return false;
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The token ends at &, = and : too (review round 2 L2): `fake-a1&api_key=<real>` or `fake-u:<real>` is a fake
  // followed by something else, and the rest-of-line check below must see that something.
  const token = new RegExp(`(?<![A-Za-z0-9_-])${esc}[^\\s"'\`,;()<>{}\\[\\]&=:]*`, 'g');
  let holds = false;
  let real = false;
  const rest = String(text ?? '').replace(token, (t, at, all) => {
    // A key NAME that starts with the prefix (review round 6 L1: `"fake-api-key":"<real>"`, `fake-x_api_key=<real>`)
    // is kept: blanking it also blanked the name the rest-of-line check needs to see the real value after it. A name is
    // a token followed by an optional quote and then : or =. Only fake VALUES are blanked.
    // Sticky from the end of the token, not a 16-character window (round 6 delta L1: a long run of spaces or tabs
    // before : or = was missed, the name was blanked and the real value after it passed). Linear: \s* cannot backtrack
    // into anything but whitespace.
    const nameEnd = /["']?\s*[:=]/y;
    nameEnd.lastIndex = at + t.length;
    if (nameEnd.test(all)) {
      if (holdsReal(t, file)) real = true;
      return t;
    }
    if (t.includes(value)) holds = true;
    // The whole token, prefix included (review round 2 L1: `dop_v1_...` is a real key as a whole), through the same check
    // as the rest of the line (round 4 M1). Only the approved fake JWT is cut out: its header and payload are blanked,
    // the prefix and the signature are still checked. Any other `eyJ...eyJ` in the token (a real JWT glued after a word
    // character, after a fake one, or with text around it, rounds 2 and 3 M1) is a hit.
    const tail = t.slice(prefix.length);
    const checked = approvedFakeJwt(tail, prefix) ? `${prefix} ${tail.split('.')[2]}` : t;
    if (holdsReal(checked, file)) real = true;
    return ' '.repeat(t.length);
  });
  // The rest of the line, the fake tokens cut out, through the same check (round 4 M1: `"x<JWT>"`, `"x<ghp>"` and
  // `"<AKIA key>9"` next to a fake have no word boundary; review M3: `password="fake-..."; api_key="<real>"`).
  return holds && !real && !holdsReal(rest, file);
}

/** A `.env` style file: .env, .env.local, .env.production ... (not the example, sample or template ones). */
function isEnvFile(file) {
  const base = String(file || '').replace(/\\/g, '/').split('/').pop();
  return /^\.env(\.[A-Za-z0-9_-]+)*$/i.test(base) && !/\.(example|sample|template|dist|defaults|schema)$/i.test(base);
}

/**
 * The first match of `re` on `s` that `accept` takes, or null (review round 5 M1). Every candidate is tried: the search
 * restarts one character after each rejected match, so a rejected first match (a placeholder, a word with no digit) can
 * never hide a real value later on the line, and a rejected match that swallowed the next name cannot either.
 * At most MAX_REJECTED rejected matches per line (review round 6 M1): past that the last one is returned as accepted, so
 * the line is a hit (fail closed), never clean. Each try costs up to the value's length, and a 4000-char line of
 * `token=a<<<<<<<` repeated had hundreds of them; 200 such lines ran far past DEADLINE_MS.
 * Friction: a line with more than 32 rejected `name = value` pairs is asked about (or stops the merge) as any hit does.
 * Not a setting on purpose: real code has a handful of such pairs per line, and a larger cap only brings back the slow
 * case.
 */
const MAX_REJECTED = 32;
function firstAccepted(re, s, accept) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let rejected = 0;
  for (let i = 0; i < s.length; ) {
    g.lastIndex = i;
    const m = g.exec(s);
    if (!m) return null;
    if (accept(m) || ++rejected > MAX_REJECTED) return m;
    i = m.index + 1;
  }
  return null;
}

/** The first URI on the line whose password looks real (not a placeholder, a local default or the user name), or null. */
function uriSecret(text) {
  return firstAccepted(URI_CREDENTIALS, text, ([, user, pass]) =>
    pass.length >= 6 && !PLACEHOLDER.test(pass) && !DEFAULT_PASSWORDS.has(pass.toLowerCase()) && pass !== user);
}

/** The first generic match whose value looks real (not a placeholder, has a letter and a digit), or null. */
function genericSecret(text) {
  return firstAccepted(GENERIC, text, ([, v]) => !PLACEHOLDER.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v));
}

/** Is the line a value line in a .env file that holds a value (not a comment, empty, a reference or a placeholder)? */
function envValue(text) {
  if (/^\s*#/.test(text)) return false;
  const m = ENV_LINE.exec(text);
  if (!m) return false;
  const v = m[1].replace(/^(["'])(.*)\1$/, '$2').trim();
  return v.length > 0 && !PLACEHOLDER.test(v);
}

/**
 * The added lines of a unified diff: [{ file, line, text }]. Reads the `+++ b/<path>` headers and the `@@ ... +c,d @@`
 * hunk heads; only `+` lines count (removed lines leave the remote anyway). Also reads `git log -p` output written with
 * `--format=commit %H`: each line then carries `commit` (the short sha of the commit that added it).
 * @param {string} diff  `git diff` or `git log -p` output
 */
function addedLines(diff) {
  const out = [];
  let file = null;
  let line = 0;
  let commit = null;
  // The lines left in the current hunk (from its @@ header). Inside a hunk, "+++ x" is an added line "++ x", never a
  // file header: before, such a line took over `file` and the rest of the hunk was not scanned (audit, 11.12).
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of String(diff || '').split('\n')) {
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (file && (oldLeft > 0 || newLeft > 0)) {
      if (l.startsWith('+')) {
        out.push(commit ? { file, line, text: l.slice(1), commit } : { file, line, text: l.slice(1) });
        line++;
        newLeft--;
        continue;
      }
      if (l.startsWith('-')) {
        oldLeft--;
        continue;
      }
      if (l.startsWith(' ') || l === '') {
        line++;
        oldLeft--;
        newLeft--;
        continue;
      }
      if (l.startsWith('\\')) continue; // "\ No newline at end of file"
      oldLeft = 0;
      newLeft = 0;
    }
    const c = /^commit ([0-9a-f]{40}|[0-9a-f]{64})$/.exec(l);
    if (c) {
      commit = c[1].slice(0, 7);
      file = null;
      continue;
    }
    if (l.startsWith('+++ ')) {
      const p = l.slice(4).replace(/^"(.*)"$/, '$1');
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      continue;
    }
    if (l.startsWith('--- ') || l.startsWith('diff --git ')) continue;
    const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) {
      line = Number(h[2]);
      oldLeft = h[1] == null ? 1 : Number(h[1]);
      newLeft = h[3] == null ? 1 : Number(h[3]);
      continue;
    }
    if (!file) continue;
    if (l.startsWith('+')) {
      out.push(commit ? { file, line, text: l.slice(1), commit } : { file, line, text: l.slice(1) });
      line++;
    } else if (l.startsWith(' ')) line++;
  }
  return out;
}

/**
 * The hits in a list of added lines: [{ file, line, rule, commit? }], at most one per line. The matched text is never
 * returned. `commit` is there when the lines came from `git log -p`.
 * @param {{ file: string, line: number, text: string, commit?: string }[]} lines
 */
function scanLines(lines) {
  return sortLines(lines).hits;
}

/**
 * scanLines with the test fakes apart: { hits, testFakes }. With no `testPrefix` (or "") every hit is in `hits`.
 * @param {{ file: string, line: number, text: string, commit?: string }[]} lines
 * @param {string} [testPrefix]  secretScan.testPrefix (receive only)
 * @param {number} [end]  the scan's deadline (Date.now() ms). Checked before each line (review round 6 M1): out of time
 *   the lines judged so far are kept and `incomplete` says the scan took too long, the same answer as a slow git call.
 * @param {number} [ms]  the scan's whole limit, named in that answer
 */
function sortLines(lines, testPrefix, end, ms = DEADLINE_MS) {
  const hits = [];
  const testFakes = [];
  for (const { file, line, text, commit } of lines) {
    if (typeof end === 'number' && Date.now() > end) return { hits, testFakes, incomplete: tooLong(ms) };
    const m = matchValue(text, file);
    if (!m) continue;
    const hit = commit ? { file, line, rule: m.rule, commit } : { file, line, rule: m.rule };
    (isTestFake(file, text, m.value, testPrefix) ? testFakes : hits).push(hit);
  }
  return { hits, testFakes };
}

/**
 * The rule one line of text hits, or null: the provider formats first (in any file), then, outside test, fixture,
 * example and docs files, the URI, .env and generic rules. The one place the rules are applied, so the push check, the
 * scan at receive and the doctor row for approved commands (lib/allowlistSecrets.js) judge a line the same way.
 * Returns the rule's id only, never the matched text.
 * @param {string} text  the line
 * @param {string} [file]  the file it is in (the context rules depend on it)
 * @returns {string|null}
 */
function matchLine(text, file = '') {
  return matchValue(text, file)?.rule ?? null;
}

/**
 * matchLine with the matched value: { rule, value } or null. The same rules in the same order (matchLine is this
 * function's rule id). For the repo scan (lib/repoSecretScan.js) only, which HASHES the value so the same key is known
 * again across runs, and never stores, prints or logs it. Every other caller uses matchLine.
 * @param {string} text  the line
 * @param {string} [file]  the file it is in
 * @returns {{ rule: string, value: string }|null}
 */
function matchValue(text, file = '') {
  const s = String(text ?? '');
  for (const x of PATTERNS) {
    const m = x.re.exec(s);
    if (m) return { rule: x.id, value: m[0] };
  }
  // Over 4000 chars (a minified bundle or a data blob) only the provider patterns above are tried: a key pasted into a
  // long JSON line was not scanned at all (audit, 11.12). The generic rules below stay off there, as before.
  if (s.length > 4000) return null;
  if (isQuietFile(file)) return null;
  // Every match of the URI and generic rules is judged, not only the first (review round 5 M1): the assumption that
  // kept failing in rounds 1 to 4 was that a rejected FIRST match means the line is clean. isTestFake's rest-of-line
  // check (holdsReal) calls this, so it inherits the fix.
  const uri = uriSecret(s);
  if (uri) return { rule: 'uri-credentials', value: uri[2] };
  if (isEnvFile(file) && envValue(s)) return { rule: 'env-file', value: ENV_LINE.exec(s)[1].replace(/^(["'])(.*)\1$/, '$2').trim() };
  const g = genericSecret(s);
  if (g) return { rule: 'generic-secret', value: g[1] };
  return null;
}

/**
 * gitleaks' JSON report as { hits, testFakes }: file, line and rule only, never the secret. A finding is a test fake by
 * isTestFake on its matched secret (`Secret`) and its line, looked up in the added lines the scan already read (gitleaks'
 * report has no line text), so the same rule holds as for the built-in scan. A finding whose line is not found, or a
 * redacted report (no value), is never a fake.
 * @param {object[]} report  gitleaks' findings
 * @param {string} [testPrefix]  secretScan.testPrefix (receive only)
 * @param {{ file: string, line: number, text: string, commit?: string }[]} [lines]  addedLines of the same range
 */
function gitleaksFindings(report, testPrefix, lines = []) {
  const hits = [];
  const testFakes = [];
  const textOf = (f, file, line) =>
    lines.find((l) => l.file === file && l.line === line && (!l.commit || !f.Commit || String(f.Commit).startsWith(l.commit)))?.text;
  for (const f of report) {
    const hit = { file: String(f.File ?? '?'), line: Number(f.StartLine) || 0, rule: String(f.RuleID ?? 'gitleaks') };
    const secret = typeof f.Secret === 'string' ? f.Secret : '';
    const fake = testPrefix ? isTestFake(hit.file, textOf(f, hit.file, hit.line), secret, testPrefix) : false;
    if (fake) testFakes.push(hit);
    // PUSH-WORD-HOLD-1: the commit too, as the built-in scan has it: the owner's yes is bound to it (holdCode).
    else hits.push(/^[0-9a-f]{7,}$/.test(String(f.Commit ?? '')) ? { ...hit, commit: String(f.Commit).slice(0, 7) } : hit);
  }
  return { hits, testFakes };
}

/**
 * gitleaks on the range as { hits, testFakes }, or null when it is not there or did not give a clean answer (then the
 * built-in scan runs). Exit 0 = no leaks, exit 1 = leaks (JSON report on stdout), anything else = a problem.
 * With a `testPrefix` (receive only) gitleaks runs without --redact, so the matched secret can be checked for the
 * prefix: the report goes to a pipe into this process only (stderr is ignored, nothing is printed or written), and
 * gitleaksFindings keeps file, line and rule. Without it (the push check) the report stays redacted, as before.
 */
function gitleaks(cwd, range, timeoutMs, testPrefix, lines) {
  if (process.env.QUEUE_SECRET_SCANNER === 'builtin') return null;
  const withValue = safeTestPrefix(testPrefix);
  try {
    const r = spawnSync(
      'gitleaks',
      ['git', '--no-banner', ...(withValue ? [] : ['--redact']), '--log-level', 'error', '--report-format', 'json', '--report-path', '-', `--log-opts=${range}`, '.'],
      { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    );
    if (r.error || (r.status !== 0 && r.status !== 1)) return null;
    if (r.status === 0) return { hits: [], testFakes: [] };
    const report = JSON.parse(r.stdout || '[]');
    // Exit 1 is also gitleaks' own error exit: with no finding in the report it is a scan that failed, never a clean one.
    if (!Array.isArray(report) || !report.length) return null;
    return gitleaksFindings(report, testPrefix, lines);
  } catch {
    return null;
  }
}

/**
 * Scan what a push of `branch` to `remote` sends (scanRange on <remote>/<branch>..<branch>).
 * @param {object} o
 * @param {string} o.cwd
 * @param {string} o.remote
 * @param {string} o.branch  the push's target branch on the remote
 * @param {string} [o.source]  HF2-PUSH A1: what the push sends (a ref or a commit sha the caller resolved); default
 *   refs/heads/<branch>. `git push origin <sha>:refs/heads/batch/x` has no local batch/x, so the scan reads <sha>.
 * @param {{ maxBytes?: number, timeoutMs?: number }} [o.setup]
 * @param {number} [o.deadlineMs] a shorter overall limit than DEADLINE_MS (tests)
 */
function scanPush(o) {
  return scanRange({
    cwd: o.cwd,
    from: `refs/remotes/${o.remote}/${o.branch}`,
    to: o.source || `refs/heads/${o.branch}`,
    remote: o.remote,
    setup: o.setup,
    deadlineMs: o.deadlineMs,
    leaksOf: o.leaksOf,
  });
}

/**
 * PUSH-WORD-HOLD-1: the code of one held secret check, "secret <12 hex>": the full sha the push sends and the exact
 * findings (file, line, rule, commit), or why the scan did not finish. The owner's yes is given to this code
 * (lib/pushBatch.js secretYesCheck), so another commit or another finding is another code and holds again. A scan out of
 * time is one reason whatever limit it names (the hook's budget changes from run to run). Never holds the value.
 */
function holdCode(result, tip) {
  const why = String(result?.incomplete ?? '');
  const findings = (result?.hits ?? []).map((h) => JSON.stringify([h.file, h.line, h.rule, h.commit ?? ''])).sort();
  const text = JSON.stringify([String(tip), /too long/.test(why) ? 'time' : why, findings]);
  return `secret ${require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

/** One finding as it is shown: file:line, the rule and the commit, never the value. */
const hitText = (h) => `${h.file}:${h.line} (${h.rule})${h.commit ? ` in ${h.commit}` : ''}`;

/** The most text the full list of one held check may take. A longer one gets no code: a yes covers only what was shown. */
const HOLD_FOUND_MAX = 6000;

/**
 * PUSH-WORD-HOLD-1: every finding under holdCode, and why the scan did not finish, on one line; null when that is more
 * than HOLD_FOUND_MAX. question() names only the first five, and a held reason is cut.
 */
function holdFound(result) {
  const parts = (result?.hits ?? []).map(hitText);
  if (result?.incomplete) parts.push(`the check did not finish: ${result.incomplete}`);
  const text = parts.join(', ').replace(/\s+/g, ' ');
  return text.length <= HOLD_FOUND_MAX ? text : null;
}

/**
 * Scan the commits in `from..to` one by one (`git log -p --no-merges`), so a secret added and later removed in the
 * range is still found. Returns { hits, scanner, incomplete? }; `incomplete` says what was not scanned (the output over
 * the cap, a timeout, any error). With `remote` a missing `from` is a first push: `to` minus all the remote has.
 * The whole scan stops at DEADLINE_MS (or a shorter `deadlineMs`): no call gets more time than is left, and one that
 * would start with none left, or that runs out, makes the scan incomplete ('the scan took too long').
 * `testPrefix` (receive only, secretScan.testPrefix): the test fakes go to `testFakes` instead of `hits` (isTestFake).
 * PUSH-WORD-HOLD-1: at a push, maxBytes is the limit of the built-in scan's diff only. A range over it is given to
 * gitleaks (when it is on PATH), which reads the commits itself, so its answer is the whole range and never `incomplete`.
 * At receive (testPrefix) a net diff over it too stays "too large", as before: a test fake is known from the diff's own
 * lines, and without them each one would stop the track.
 * @param {{ cwd: string, from: string, to: string, remote?: string, setup?: { maxBytes?: number, timeoutMs?: number },
 *   deadlineMs?: number, testPrefix?: string, leaksOf?: typeof gitleaks }} o  leaksOf: a test's stand-in for gitleaks
 */
function scanRange(o) {
  const leaksOf = o.leaksOf ?? gitleaks;
  const maxBytes = Number(o.setup?.maxBytes) > 0 ? Number(o.setup.maxBytes) : 2_000_000;
  const timeoutMs = Number(o.setup?.timeoutMs) > 0 ? Number(o.setup.timeoutMs) : 3000;
  const shorter = typeof o.deadlineMs === 'number' && o.deadlineMs >= 0 ? o.deadlineMs : DEADLINE_MS;
  const limit = Math.min(shorter, DEADLINE_MS);
  const end = Date.now() + limit;
  /** The time the next call may take: its own timeoutMs, never more than is left of the deadline. */
  const left = () => Math.min(timeoutMs, end - Date.now());
  const outOfTime = new Error('out of time');
  const run = (args, extra = {}) => {
    const t = left();
    if (t <= 0) throw outOfTime;
    const r = spawnSync('git', ['-C', o.cwd, ...args], {
      encoding: 'utf8',
      timeout: t,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      ...extra,
    });
    if (r.error?.code === 'ETIMEDOUT') throw outOfTime;
    return r;
  };
  const quote = ['-c', 'core.quotepath=off'];
  const plain = ['--no-color', '--no-ext-diff', '--no-textconv', '--unified=0'];
  const notScanned = (why) => ({ hits: [], scanner: 'none', incomplete: why });
  const overCap = (e) => /ENOBUFS|maxBuffer/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`);
  try {
    if (run(['rev-parse', '-q', '--verify', o.to]).status !== 0) return notScanned(`git cannot read ${o.to}`);
    const hasFrom = run(['rev-parse', '-q', '--verify', o.from]).status === 0;
    if (!hasFrom && !o.remote) return notScanned(`git cannot read ${o.from}`);
    const revs = hasFrom ? [`${o.from}..${o.to}`] : [o.to, '--not', `--remotes=${o.remote}`];
    // Every commit's own added lines. Merge commits are skipped: the commits they bring in are in the range themselves.
    let d = run([...quote, 'log', '-p', '--no-merges', '--format=commit %H', ...plain, ...revs], { maxBuffer: maxBytes });
    let partial = null;
    // With a testPrefix (receive), the hits it let through are in `testFakes` (file, line, rule, never the value).
    const answer = ({ hits, testFakes, incomplete }, scanner) => ({
      hits,
      scanner,
      ...(partial || incomplete ? { incomplete: incomplete ?? partial } : {}),
      ...(o.testPrefix ? { testFakes } : {}),
    });
    // The log over the cap: gitleaks on the whole range first (PUSH-WORD-HOLD-1). At receive (testPrefix) it runs below
    // instead: the test fakes are known from the diff's own lines. Without gitleaks the net diff (it still sees what the
    // tip holds, but not a key deleted again).
    const leaksFirst = overCap(d.error) && !o.testPrefix;
    if (leaksFirst) {
      const whole = left() > 0 ? leaksOf(o.cwd, revs.join(' '), left(), undefined, []) : null;
      if (whole) return answer(whole, 'gitleaks');
    }
    if (overCap(d.error)) {
      partial = 'the commits were too large to read one by one, so only their net result was scanned';
      let netRange = revs;
      if (!hasFrom) {
        const empty = run(['hash-object', '-t', 'tree', '--stdin'], { input: '', stdio: ['pipe', 'pipe', 'ignore'] });
        netRange = [empty.stdout.trim(), o.to];
      }
      d = run([...quote, 'diff', ...plain, ...netRange], { maxBuffer: maxBytes });
    }
    if (overCap(d.error)) return notScanned('what this push sends is too large to scan');
    if (d.error || d.status !== 0) return notScanned('git could not read the commits');
    if (!d.stdout.trim()) return answer({ hits: [], testFakes: [] }, 'none');
    // gitleaks only with time left; out of time or too slow it gives null, and the built-in scan (in process) runs.
    const lines = addedLines(d.stdout);
    const leaks = !leaksFirst && left() > 0 ? leaksOf(o.cwd, revs.join(' '), left(), o.testPrefix, lines) : null;
    if (leaks) {
      partial = null; // gitleaks read every commit of the range, not the net diff
      return answer(leaks, 'gitleaks');
    }
    return answer(sortLines(lines, o.testPrefix, end, limit), 'built-in');
  } catch (e) {
    if (e === outOfTime)
      return notScanned(tooLong(limit));
    return notScanned('the scan failed');
  }
}

/** The push guard's question for the hits or an incomplete scan, or null. Names file:line, the rule and the commit, never the value. */
function question(result) {
  const hits = result?.hits ?? [];
  // Only size has a setting that helps. Time has none: the whole scan's limit stays below the hook's own (DEADLINE_MS).
  const tooLarge = /too large/.test(String(result?.incomplete ?? ''));
  const unfinished = result?.incomplete
    ? `The secret check did not finish: ${result.incomplete}. Nothing here says this push is clean: look for keys ` +
      `yourself (for example with gitleaks)${tooLarge ? ', install gitleaks (the check then reads a push of any size with it), or raise secretScan.maxBytes in queue.config.json and push again' : ''}. ` +
      'Push anyway when you have checked.'
    : null;
  if (!hits.length) return unfinished;
  const shown = hits.slice(0, 5).map(hitText);
  const more = hits.length > 5 ? ` and ${hits.length - 5} more` : '';
  return (
    `Possible secret in what this push sends (${result.scanner} scan): ${shown.join(', ')}${more}. ` +
    'Check those lines before you push: every commit is scanned, so a line deleted again later still counts; once ' +
    `pushed, a key stays in the history, so change it if it was real. A false alarm: push anyway.${unfinished ? ` ${unfinished}` : ''}`
  );
}

module.exports = {
  DEADLINE_MS, PATTERNS, addedLines, scanLines, sortLines, matchLine, matchValue, isQuietFile, isEnvFile, isTestPath, isTestFake,
  safeTestPrefix,
  gitleaksFindings, scanPush, scanRange, holdCode, holdFound, hitText, question,
};
