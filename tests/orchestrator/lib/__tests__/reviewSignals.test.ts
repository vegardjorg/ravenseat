// =============================================================
// reviewSignals.test.ts: review signals lift a reviewer in by what the diff ADDS (lib/reviewSignals.js).
//
// Why: the fixed reviewers follow the class (K and U none, D reviewer, D+ also reviewer-security), and helpers are
// chosen by paths only. So a class K task that changed the sign-in flow, added a secret, fetched a URL built from data or
// wrote raw HTML got no security review at all. A review signal reads the added lines of the diff (code files only,
// never tests, comment lines or docs) and the changed paths, and lifts its reviewer in with a one-line reason.
//
// Locks: (1) each built-in signal hits on its words and paths; (2) narrow on purpose: no hit on the word "auth" alone,
// on reading the signed-in user, on a removed line, a test file, a comment line or a .md file; (3) a literal URL is
// not a hit, a URL built from data is (fail-closed when the line cannot be read); (4) the class is the floor: a signal
// only adds a reviewer, never removes a fixed one, and a fixed reviewer gets the reason added; (5) the project can add
// paths and words, add its own signal and switch a built-in off; an invalid word is reported, not thrown;
// (6) the hit rate per signal is measured from the tasks' records; (7) switching a built-in off is a weakening.
// =============================================================
import { describe, it, expect } from 'vitest';

const RS = require('../../../../plugin/scripts/orchestrator/lib/reviewSignals.js');
const HELP = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js');
const REG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

/** A unified diff that adds `lines` to `file` (a new file when `isNew`). */
function diffAdding(file: string, lines: string[], { removed = [] as string[] } = {}) {
  return [
    `diff --git a/${file} b/${file}`,
    'index 0000000..1111111 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${removed.length} +1,${lines.length} @@`,
    ...removed.map((l) => `-${l}`),
    ...lines.map((l) => `+${l}`),
    '',
  ].join('\n');
}

const hitsFor = (file: string, lines: string[], config: object = {}, extra: object = {}) =>
  RS.signalHits({ config, changedPaths: [file], diff: diffAdding(file, lines), ...extra });
const names = (hits: { name: string }[]) => hits.map((h) => h.name);

// TSTL-5: a speed cap on pure computation counts the CPU time of this thread, not wall time (a busy machine stretches
// wall time without any code change). Node 20 has no threadCpuUsage: the smaller of the process CPU time and the wall
// time is still an upper bound of this thread's time, so the cap never gets looser.
function cpuMs(fn: () => void): number {
  const thread = (process as { threadCpuUsage?: (prev?: NodeJS.CpuUsage) => NodeJS.CpuUsage }).threadCpuUsage;
  const t0 = performance.now();
  const p0 = process.cpuUsage();
  const th0 = thread?.call(process);
  fn();
  if (thread && th0) {
    const th = thread.call(process, th0);
    return (th.user + th.system) / 1000;
  }
  const p = process.cpuUsage(p0);
  return Math.min(performance.now() - t0, (p.user + p.system) / 1000);
}

describe('added lines', () => {
  it('reads the added lines per file, never the removed ones or the +++ header', () => {
    const d = diffAdding('src/a.ts', ['const x = 1;'], { removed: ['const y = 2;'] }) + diffAdding('src/b.ts', ['let z;']);
    expect(RS.addedLines(d)).toEqual([
      { file: 'src/a.ts', text: 'const x = 1;' },
      { file: 'src/b.ts', text: 'let z;' },
    ]);
  });

  it('a deleted file has no added lines', () => {
    const d = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone', ''].join('\n');
    expect(RS.addedLines(d)).toEqual([]);
  });
});

describe('what counts as product code', () => {
  it.each(['src/x.test.ts', 'src/__tests__/x.ts', 'tests/x.py', 'test/x.js', 'spec/x.rb', 'e2e/login.ts', 'x_test.go', 'test_x.py', 'src/x.spec.tsx'])(
    '%s is a test file',
    (p) => expect(RS.isTestPath(p)).toBe(true),
  );
  it.each(['src/x.ts', 'app/(auth)/login.tsx', 'lib/session.js', 'views.py', 'app/controllers/x.rb', 'src/X.vue', 'index.html'])(
    '%s is a code file',
    (p) => expect(RS.isCodePath(p) && !RS.isTestPath(p)).toBe(true),
  );
  it.each(['README.md', 'docs/auth.md', 'notes.txt', 'data.json', 'img/login.png'])('%s is not a code file', (p) =>
    expect(RS.isCodePath(p)).toBe(false),
  );
  it.each(['// signOut()', '  /* setSession */', ' * refresh_token', '# login(request)', '<!-- innerHTML -->', '-- service_role'])(
    '%s is a comment line',
    (t) => expect(RS.isCommentLine(t)).toBe(true),
  );
});

describe('the auth signal', () => {
  it.each([
    'await supabase.auth.signInWithPassword({ email, password });',
    'await supabase.auth.signOut();',
    'await supabase.auth.setSession(tokens);',
    'await supabase.auth.refreshSession();',
    'supabase.auth.onAuthStateChange((e, s) => go(s));',
    'await supabase.auth.verifyOtp({ phone, token });',
    'await supabase.auth.mfa.challenge({ factorId });',
    'await supabase.auth.exchangeCodeForSession(code);',
    "signIn('github', { callbackUrl });",
    'await signInWithEmailAndPassword(auth, email, password);',
    'const body = { refresh_token: rt };',
    "localStorage.setItem('token', t);",
    "await SecureStore.setItemAsync('session', s);",
    "await AsyncStorage.setItem('access', token);",
    'document.cookie = `session=${id}`;',
    'login(request, user)',
    'reset_session',
    'session[:user_id] = user.id',
    'const t = jwt.sign(payload, key);',
  ])('hits on: %s', (line) => {
    const hits = hitsFor('src/screens/Profile.tsx', [line]);
    expect(names(hits)).toContain('auth');
    const h = hits.find((x: { name: string }) => x.name === 'auth');
    expect(h.reviewer).toBe('reviewer-security');
    expect(h.reason).toMatch(/^signal auth: src\/screens\/Profile\.tsx/);
  });

  it.each([
    'app/(auth)/login.tsx',
    'src/auth/guard.ts',
    'lib/session.ts',
    'hooks/useAuth.ts',
    'src/mfa/Enroll.tsx',
    'src/PasskeyButton.tsx',
    'src/webauthn.ts',
    'src/StepUp.tsx',
    'middleware.ts',
    'app/views/oauth_callback.py',
  ])('hits on the changed path %s', (p) => {
    const hits = RS.signalHits({ config: {}, changedPaths: [p], diff: diffAdding(p, ['export const a = 1;']) });
    expect(names(hits)).toContain('auth');
    expect(hits.find((x: { name: string }) => x.name === 'auth').reason).toContain(p);
  });

  it.each([
    'const { user } = useAuth();',
    "import { useAuth } from '../../../../plugin/scripts/orchestrator/lib/hooks/useAuth';",
    'const auth = getAuth();',
    "<Text>{t('auth.title')}</Text>",
    'const author = post.author;',
    'const { data } = await supabase.auth.getUser();',
  ])('narrow: no hit on %s in a plain screen', (line) => {
    expect(names(hitsFor('src/screens/Home.tsx', [line]))).not.toContain('auth');
  });

  it('no hit in a test file, a comment line, a removed line or a .md file', () => {
    expect(names(hitsFor('src/__tests__/login.test.ts', ['await supabase.auth.signOut();']))).toEqual([]);
    expect(names(hitsFor('src/x.ts', ['// await supabase.auth.signOut();']))).toEqual([]);
    expect(names(hitsFor('docs/login.md', ['await supabase.auth.signOut();']))).toEqual([]);
    const removed = diffAdding('src/x.ts', ['const a = 1;'], { removed: ['await supabase.auth.signOut();'] });
    expect(RS.signalHits({ config: {}, changedPaths: ['src/x.ts'], diff: removed })).toEqual([]);
  });

  // AUD-B1-5 (17e): `*session*` hit any file named with "session" (sessionTimer.ts); a session module still hits.
  it('a file that only has "session" in a longer name is no auth path; a session module is', () => {
    expect(RS.signalHits({ config: {}, changedPaths: ['src/sessionTimer.ts'], diff: diffAdding('src/sessionTimer.ts', ['export const a = 1;']) })).toEqual([]);
    for (const p of ['src/useSession.ts', 'lib/sessions.py', 'app/session.rb', 'src/sessionStore.ts', 'src/session-manager.ts', 'app/session_handler.py', 'src/sessionCookie.ts', 'src/sessionMiddleware.ts']) {
      expect(names(RS.signalHits({ config: {}, changedPaths: [p], diff: diffAdding(p, ['export const a = 1;']) }))).toContain('auth');
    }
  });

  // autonomi-RV5 (review security#2 L1 on AUD-B1-5): the other common session module names get the auth signal too.
  it('session token, guard, service, provider, context and refresh modules are auth paths', () => {
    for (const p of ['src/sessionToken.ts', 'src/sessionGuard.ts', 'src/sessionService.ts', 'src/sessionProvider.tsx', 'src/SessionContext.tsx', 'src/sessionRefresh.ts', 'lib/session_token.py']) {
      expect(names(RS.signalHits({ config: {}, changedPaths: [p], diff: diffAdding(p, ['export const a = 1;']) })), p).toContain('auth');
    }
    for (const p of ['src/sessionTimer.ts', 'src/sessionCount.ts']) {
      expect(RS.signalHits({ config: {}, changedPaths: [p], diff: diffAdding(p, ['export const a = 1;']) }), p).toEqual([]);
    }
  });

  it('a path hit in a test or docs path does not count', () => {
    expect(RS.signalHits({ config: {}, changedPaths: ['src/__tests__/session.test.ts', 'docs/auth/setup.md'], diff: '' })).toEqual([]);
  });
});

describe('the url-from-data signal', () => {
  it.each([
    'const r = await fetch(url);',
    'await fetch(`${base}/api`);',
    'await fetch(input.href, { method: "POST" });',
    "await axios.get(req.query.target);",
    'r = requests.get(url)',
    'await fetch(',
    "await fetch('' + host + '/x');",
  ])('hits on: %s', (line) => {
    expect(names(hitsFor('src/api/client.ts', [line]))).toContain('url-from-data');
  });

  it.each([
    "await fetch('https://api.example.com/v1/items');",
    'await fetch(`https://api.example.com/v1/items/${id}`);',
    "await fetch('/api/items');",
    'await fetch(`/api/items/${id}`);',
    "await fetch('https://api.example.com/v1/' + id);",
  ])('no hit on a literal or fixed-host URL: %s', (line) => {
    expect(names(hitsFor('src/api/client.ts', [line]))).not.toContain('url-from-data');
  });
});

describe('the html-sink and secret signals', () => {
  it.each(['el.innerHTML = html;', '<div dangerouslySetInnerHTML={{ __html: body }} />', "el.insertAdjacentHTML('beforeend', x);", 'document.write(x);', '<div v-html="body"></div>', 'return mark_safe(text)'])(
    'html-sink hits on: %s',
    (line) => expect(names(hitsFor('src/View.tsx', [line]))).toContain('html-sink'),
  );

  it.each(['const key = process.env.SUPABASE_SERVICE_ROLE_KEY;', "createClient(url, Deno.env.get('SERVICE_ROLE'))", 'const k = env.STRIPE_SECRET_KEY;', 'const pem = `-----BEGIN ' + 'PRIVATE KEY-----`;'])(
    'secret hits on: %s',
    (line) => expect(names(hitsFor('src/server/admin.ts', [line]))).toContain('secret'),
  );

  it('no html-sink hit on textContent or on reading innerHTML in a comparison', () => {
    expect(names(hitsFor('src/View.tsx', ['el.textContent = text;']))).toEqual([]);
  });
});

describe('the project setup (review.signals)', () => {
  it('adds paths and words to a built-in signal', () => {
    const config = { review: { signals: { auth: { paths: ['src/gate/**'], words: ['\\bmyLogin\\('] } } } };
    expect(names(RS.signalHits({ config, changedPaths: ['src/gate/x.ts'], diff: diffAdding('src/gate/x.ts', ['a()']) }))).toContain('auth');
    expect(names(hitsFor('src/x.ts', ['myLogin(user)'], config))).toContain('auth');
    // The built-in words are still there.
    expect(names(hitsFor('src/x.ts', ['await supabase.auth.signOut();'], config))).toContain('auth');
  });

  it('switches a built-in off', () => {
    const config = { review: { signals: { auth: { enabled: false } } } };
    expect(names(hitsFor('src/x.ts', ['await supabase.auth.signOut();'], config))).toEqual([]);
  });

  it('adds its own signal with its own reviewer', () => {
    const config = { review: { signals: { payments: { reviewer: 'reviewer', words: ['\\bstripe\\.charges\\.'] } } } };
    const hits = hitsFor('src/pay.ts', ['await stripe.charges.create(x);'], config);
    expect(hits).toEqual([{ name: 'payments', reviewer: 'reviewer', reason: expect.stringMatching(/^signal payments: src\/pay\.ts/) }]);
  });

  it('an invalid word is reported in the setup and skipped, never thrown', () => {
    const setup = RS.signalSetup({ review: { signals: { auth: { words: ['(unclosed'] } } } });
    expect(setup.auth.problems.join(' ')).toMatch(/\(unclosed/);
    expect(names(hitsFor('src/x.ts', ['await supabase.auth.signOut();'], { review: { signals: { auth: { words: ['(unclosed'] } } } }))).toContain('auth');
  });

  it('a signal of its own without a reviewer or without paths and words is a problem and never hits', () => {
    const setup = RS.signalSetup({ review: { signals: { x: { words: ['a'] }, y: { reviewer: 'reviewer' } } } });
    expect(setup.x.problems.length).toBeGreaterThan(0);
    expect(setup.y.problems.length).toBeGreaterThan(0);
    expect(names(hitsFor('src/a.ts', ['a'], { review: { signals: { x: { words: ['a'] } } } }))).toEqual([]);
  });

  it('a very long line is cut before the words are tried (no slow match on minified code)', () => {
    expect(cpuMs(() => hitsFor('src/min.js', ['a'.repeat(200_000) + ' fetch(url)']))).toBeLessThan(2000);
  });
});

describe('the class is the floor (reviewersForTask)', () => {
  const diff = diffAdding('src/Login.tsx', ['await supabase.auth.signOut();']);

  it('a class K task with an auth change gets reviewer-security with the reason', () => {
    const r = HELP.reviewersForTask({ id: 'A', class: 'K' }, { config: {}, changedPaths: ['src/Login.tsx'], diff });
    const sec = r.find((x: { type: string }) => x.type === 'reviewer-security');
    expect(sec).toBeTruthy();
    expect(sec.fixed).toBe(false);
    expect(sec.signal).toBe(true);
    expect(sec.reasons.join(' ')).toMatch(/signal auth: src\/Login\.tsx/);
  });

  it('a D+ task keeps its fixed reviewer-security and gets the reason added, once', () => {
    const r = HELP.reviewersForTask({ id: 'A', class: 'D+' }, { config: {}, changedPaths: ['src/Login.tsx'], diff });
    const sec = r.filter((x: { type: string }) => x.type === 'reviewer-security');
    expect(sec).toHaveLength(1);
    expect(sec[0].fixed).toBe(true);
    expect(sec[0].reasons).toEqual(expect.arrayContaining(['class D+', expect.stringMatching(/^signal auth/)]));
  });

  it('without a diff nothing changes (callers that do not pass one)', () => {
    const r = HELP.reviewersForTask({ id: 'A', class: 'K' }, { config: {}, changedPaths: ['src/Home.tsx'] });
    expect(r.map((x: { type: string }) => x.type)).not.toContain('reviewer-security');
  });

  it('a signal never removes a fixed reviewer, even when every signal is off', () => {
    const config = { review: { signals: { auth: { enabled: false }, secret: { enabled: false }, 'url-from-data': { enabled: false }, 'html-sink': { enabled: false } } } };
    const r = HELP.reviewersForTask({ id: 'A', class: 'D+' }, { config, changedPaths: ['src/Login.tsx'], diff });
    expect(r.map((x: { type: string }) => x.type)).toEqual(['reviewer', 'reviewer-security']);
  });
});

describe('the hit rate per signal', () => {
  it('counts the checked tasks and the hits per signal from the task records', () => {
    const queue = {
      tasks: [
        { id: 'A', class: 'K', review_signals: { at: '2026-11-14T10:00:00Z', hits: ['auth'] } },
        { id: 'B', class: 'K', review_signals: { at: '2026-11-14T10:00:00Z', hits: [] } },
        { id: 'C', class: 'K', review_signals: { at: '2026-11-14T10:00:00Z', hits: ['auth', 'secret'] } },
        { id: 'D', class: 'K', review_signals: { at: '2026-11-14T10:00:00Z', hits: [] } },
        { id: 'E', class: 'K' },
      ],
    };
    const st = RS.signalStatistics(queue, {});
    expect(st.checked).toBe(4);
    expect(st.signals.auth).toEqual({ hits: 2, pct: 50, broad: false });
    expect(st.signals.secret).toEqual({ hits: 1, pct: 25, broad: false });
    expect(st.signals['html-sink']).toEqual({ hits: 0, pct: 0, broad: false });
  });

  it('a signal that hits on a large share of at least 10 checked tasks is marked broad', () => {
    const tasks = Array.from({ length: 10 }, (_, i) => ({ id: `T${i}`, review_signals: { at: 'x', hits: i < 5 ? ['auth'] : [] } }));
    expect(RS.signalStatistics({ tasks }, {}).signals.auth.broad).toBe(true);
  });

  it('the text per signal names the rate, and says when it is broad', () => {
    const tasks = Array.from({ length: 10 }, (_, i) => ({ id: `T${i}`, review_signals: { at: 'x', hits: i < 5 ? ['auth'] : [] } }));
    const lines = RS.statisticsLines(RS.signalStatistics({ tasks }, {}));
    expect(lines.join('\n')).toMatch(/auth: 5 of 10 checked tasks \(50 %\).*broad/);
    expect(RS.statisticsLines(RS.signalStatistics({ tasks: [] }, {})).join('\n')).toMatch(/No tasks checked yet/);
  });
});

// IN-19: a delivery that loosens a gate, check or guard gets the security reviewer. What matters is what the diff
// REMOVES or narrows in gate, check and guard files, so this signal reads removed lines and context too. Neutral names
// only: the fixtures are plain checks, never real attack strings.
describe('the loosening signal (IN-19)', () => {
  /** A unified diff of one hunk from rows prefixed ' ' (context), '-' (removed) or '+' (added), starting at line 1. */
  function diffRows(file: string, rows: string[]) {
    const oldN = rows.filter((r) => r[0] !== '+').length;
    const newN = rows.filter((r) => r[0] !== '-').length;
    return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,${oldN} +1,${newN} @@`, ...rows, ''].join('\n');
  }
  const loose = (file: string, rows: string[], config: object = {}) =>
    RS.signalHits({ config, changedPaths: [file], diff: diffRows(file, rows) }).find((h: { name: string }) => h.name === 'loosening');

  it('a removed guard line fires, with file:line and the reason', () => {
    const h = loose('scripts/check-names.mjs', [
      ' function checkName(n) {',
      "-  if (!n) throw new Error('empty name');",
      '   return true;',
      ' }',
    ]);
    expect(h).toBeTruthy();
    expect(h.reviewer).toBe('reviewer-security');
    expect(h.reason).toMatch(/^signal loosening: scripts\/check-names\.mjs:2 removed a guard line/);
  });

  it.each([
    ['>', '>='],
    ['===', '!=='],
    ['===', '=='],
    ['&&', '||'],
  ])('a comparison changed from %s to %s fires', (from, to) => {
    const h = loose('lib/guard.js', [' function fits(size, limit, a, b) {', `-  if (size ${from} limit) return false;`, `+  if (size ${to} limit) return false;`, ' }']);
    expect(h).toBeTruthy();
    expect(h.reason).toMatch(/lib\/guard\.js:2 comparison/);
  });

  it('a changed limit in a comparison fires', () => {
    const h = loose('lib/guard.js', ['-  if (items.length > 10) return false;', '+  if (items.length > 50) return false;']);
    expect(h?.reason).toMatch(/lib\/guard\.js:1 comparison/);
  });

  it('an added allow-list entry fires', () => {
    const h = loose('scripts/check-imports.mjs', [' const ALLOWED = [', "   'first-name',", "+  'neutral-name',", ' ];']);
    expect(h?.reason).toMatch(/scripts\/check-imports\.mjs:3 allow-list entry added/);
  });

  it('a check wrapped in a new early return or skip fires', () => {
    const early = loose('lib/policy.js', [' function enforce(opts, ok) {', '+  if (opts.fast) return;', "   if (!ok) throw new Error('denied');", ' }']);
    expect(early?.reason).toMatch(/lib\/policy\.js:2 early return/);
    const skip = loose('lib/verify.js', [' function verifyAll(env) {', '+  if (env.SKIP_VERIFY) return true;', ' }']);
    expect(skip?.reason).toMatch(/lib\/verify\.js:2 (early return|skip)/);
  });

  it('names up to three places, so the reviewer knows where to look', () => {
    const h = loose('scripts/gate-run.mjs', [
      "-  if (!a) throw new Error('a');",
      "-  if (!b) throw new Error('b');",
      "-  if (!c) throw new Error('c');",
      "-  if (!d) throw new Error('d');",
      '+  const done = true;',
    ]);
    expect(h.reason.match(/scripts\/gate-run\.mjs:\d+/g)).toHaveLength(3);
    expect(h.reason).toMatch(/and 1 more/);
  });

  it('a pure rename does not fire', () => {
    expect(loose('lib/guard.js', ["-  if (count > max) throw new Error('too many');", "+  if (total > max) throw new Error('too many');"])).toBeUndefined();
  });

  it('a comment change does not fire', () => {
    expect(loose('lib/guard.js', ['-  // the old note', '+  // the new note', "   if (!ok) throw new Error('denied');"])).toBeUndefined();
  });

  it('a guard moved inside the file does not fire', () => {
    expect(loose('lib/guard.js', ["-  if (!ok) throw new Error('denied');", '   const x = 1;', "+  if (!ok) throw new Error('denied');"])).toBeUndefined();
  });

  it('a change outside gate, check and guard files does not fire', () => {
    expect(loose('src/util.js', [' function f(n) {', "-  if (!n) throw new Error('empty');", ' }'])).toBeUndefined();
  });

  it('a test file does not fire', () => {
    expect(loose('lib/__tests__/guard.test.js', ["-  if (!n) throw new Error('empty');"])).toBeUndefined();
  });

  it('a stricter change (a condition added, == to ===) does not fire', () => {
    expect(loose('lib/guard.js', [' function fits(input, size, limit) {', "+  if (!input) throw new Error('missing');", '+  if (size > limit) return false;', ' }'])).toBeUndefined();
    expect(loose('lib/guard.js', ['-  if (a == b) return false;', '+  if (a === b) return false;'])).toBeUndefined();
  });

  it('a project gate file named in gates.quick or gates.full counts too', () => {
    const config = { gates: { quick: ['node tools/lint-rules.mjs --strict'], full: [] } };
    expect(loose('tools/lint-rules.mjs', ["-  if (!n) throw new Error('empty');"], config)).toBeTruthy();
    expect(loose('tools/lint-rules.mjs', ["-  if (!n) throw new Error('empty');"])).toBeUndefined();
  });

  it('review.signals.loosening: switched off, more paths, more guard words', () => {
    const rows = ["-  if (!n) throw new Error('empty');"];
    expect(loose('lib/guard.js', rows, { review: { signals: { loosening: { enabled: false } } } })).toBeUndefined();
    expect(loose('src/rules/a.js', rows, { review: { signals: { loosening: { paths: ['src/rules/**'] } } } })).toBeTruthy();
    expect(loose('lib/guard.js', ['-  denyAccess(user);'])).toBeUndefined();
    expect(loose('lib/guard.js', ['-  denyAccess(user);'], { review: { signals: { loosening: { words: ['\\bdenyAccess\\('] } } } })).toBeTruthy();
  });

  it('a class K task that loosens a check gets reviewer-security with the reason', () => {
    const file = 'scripts/check-names.mjs';
    const r = HELP.reviewersForTask({ id: 'A', class: 'K' }, { config: {}, changedPaths: [file], diff: diffRows(file, ["-  if (!n) throw new Error('empty');"]) });
    const sec = r.find((x: { type: string }) => x.type === 'reviewer-security');
    expect(sec?.signal).toBe(true);
    expect(sec.reasons.join(' ')).toMatch(/signal loosening: scripts\/check-names\.mjs:1/);
  });

  it('is named in the review package like the other signals, with file:line (IN-19 #4)', () => {
    const file = 'scripts/check-names.mjs';
    const reviewers = HELP.reviewersForTask({ id: 'A', class: 'K' }, { config: {}, changedPaths: [file], diff: diffRows(file, ["-  if (!n) throw new Error('empty');"]) });
    const pkg = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js').reviewPackageIndex({ o: { id: 'A', class: 'K' }, branch: 'queue/A', stat: '', base: 'main', migrFolder: null, reviewers });
    expect(pkg).toContain('- `reviewer-security`: review signal. why: signal loosening: scripts/check-names.mjs:1 removed a guard line');
  });

  it('is a built-in, and the setting row and default are there', () => {
    expect(RS.BUILTIN_NAMES).toContain('loosening');
    const row = REG.rowFor('review.signals.loosening.enabled');
    expect(row).toBeTruthy();
    expect(row.weakens(false, true)).toBe(true);
    expect(require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.review.signals.loosening.enabled).toBe(true);
    expect(RS.weakens({ loosening: { enabled: false } })).toBe(true);
  });
});

// FR-123: a change that adds an allow or auto-grant rule (a grant decision, a hook's allow, a settings allow entry) got
// only the gap and tests reviewers. The allow-rule signal lifts reviewer-security for it.
describe('the allow-rule signal (FR-123)', () => {
  function diffRows(file: string, rows: string[]) {
    const oldN = rows.filter((r) => r[0] !== '+').length;
    const newN = rows.filter((r) => r[0] !== '-').length;
    return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,${oldN} +1,${newN} @@`, ...rows, ''].join('\n');
  }
  const allow = (file: string, rows: string[], config: object = {}) =>
    RS.signalHits({ config, changedPaths: [file], diff: diffRows(file, rows) }).find((h: { name: string }) => h.name === 'allow-rule');

  it('a new grant decision in a grant file fires, with file:line', () => {
    const h = allow('plugin/scripts/orchestrator/lib/grantDecision.js', [
      '   if (baseline) {',
      "+    if (guard) return { decision: GRANT, reason: 'a baseline', rule: 'baseline-guard' };",
      "     return { decision: ASK, reason: 'a baseline', rule: 'baseline' };",
      '   }',
    ]);
    expect(h?.reviewer).toBe('reviewer-security');
    expect(h.reason).toMatch(/^signal allow-rule: plugin\/scripts\/orchestrator\/lib\/grantDecision\.js:2 new allow or grant rule/);
  });

  it.each([
    ['lib/approvalAsk.js', "+  return { permissionDecision: 'allow' };"],
    ['lib/writeGuard.js', '+  if (isScratch(p)) return { decision: "approve" };'],
    ['hooks/permission-hook.mjs', '+  out.hookSpecificOutput = { permissionDecision: "allow" };'],
    ['lib/policy.js', "+  const verdict = 'allow';"],
    ['lib/autoGrant.js', '+  autoGrant: true,'],
  ])('%s: an added allow fires', (file, row) => {
    expect(allow(file, [row])).toBeTruthy();
  });

  it('an added allow entry in a settings file fires, a deny entry does not', () => {
    const file = '.claude/settings.json';
    expect(allow(file, ['   "permissions": {', '     "allow": [', '       "Bash(npm test)",', '+      "Bash(git push:*)",', '     ]'])?.reason).toMatch(/\.claude\/settings\.json:4 new allow entry/);
    expect(allow(file, ['+    "allow": ["Bash(rm:*)"],'])).toBeTruthy();
    expect(allow(file, ['     "deny": [', '+      "Bash(rm:*)",', '     ]'])).toBeUndefined();
    expect(allow('queue.config.json', ['   "guards": {', '     "agentPackages": [', '+      "left-pad"', '     ]'])).toBeTruthy();
  });

  it('fails closed: an added settings entry whose list is not in the hunk fires', () => {
    expect(allow('.claude/settings.local.json', ['       "Bash(ls)",', '+      "Bash(curl:*)",'])).toBeTruthy();
  });

  it('a deny, an ask, a removed allow, a comment, a test or a file outside guard code does not fire', () => {
    expect(allow('lib/grantDecision.js', ["+  return { decision: ASK, reason: 'x', rule: 'y' };"])).toBeUndefined();
    expect(allow('lib/grantDecision.js', ["+  return { decision: REFUSE, reason: 'x', rule: 'y' };"])).toBeUndefined();
    expect(allow('lib/grantDecision.js', ["-  return { decision: GRANT, reason: 'x', rule: 'y' };"])).toBeUndefined();
    expect(allow('lib/grantDecision.js', ['+  // decision: GRANT when the owner named it'])).toBeUndefined();
    expect(allow('lib/__tests__/grantDecision.test.js', ["+  expect(d).toEqual({ decision: 'grant' });"])).toBeUndefined();
    expect(allow('src/game/rules.js', ["+  return { decision: 'allow' };"])).toBeUndefined();
    expect(allow('docs/grant.md', ["+ decision: 'grant'"])).toBeUndefined();
  });

  it('review.signals["allow-rule"]: switched off, more paths and more words', () => {
    const rows = ["+  return { decision: 'allow' };"];
    expect(allow('lib/grantDecision.js', rows, { review: { signals: { 'allow-rule': { enabled: false } } } })).toBeUndefined();
    expect(allow('src/rules/a.js', rows, { review: { signals: { 'allow-rule': { paths: ['src/rules/**'] } } } })).toBeTruthy();
    expect(allow('lib/guard.js', ['+  letThrough(user);'])).toBeUndefined();
    expect(allow('lib/guard.js', ['+  letThrough(user);'], { review: { signals: { 'allow-rule': { words: ['\\bletThrough\\('] } } } })).toBeTruthy();
  });

  it('a class K task that adds a grant rule gets reviewer-security, and switching it off weakens', () => {
    const file = 'plugin/scripts/orchestrator/lib/grantDecision.js';
    const r = HELP.reviewersForTask({ id: 'A', class: 'K' }, { config: {}, changedPaths: [file], diff: diffRows(file, ["+  if (x) return { decision: GRANT, reason: 'r', rule: 'n' };"]) });
    const sec = r.find((x: { type: string }) => x.type === 'reviewer-security');
    expect(sec?.signal).toBe(true);
    expect(sec.reasons.join(' ')).toMatch(/signal allow-rule: /);
    expect(RS.BUILTIN_NAMES).toContain('allow-rule');
    expect(RS.weakens({ 'allow-rule': { enabled: false } })).toBe(true);
  });
});

describe('the setting', () => {
  it('review.signals is a registered setting, and switching a built-in off weakens it', () => {
    const row = REG.rowFor('review.signals');
    expect(row).toBeTruthy();
    expect(row.weakens({ auth: { enabled: false } }, {})).toBe(true);
    expect(row.weakens({ auth: { paths: ['x/'] } }, {})).toBeFalsy();
    expect(row.weakens({ mine: { enabled: false } }, {})).toBeFalsy();
  });
});

// REVIEW-PRE-1: pre-review facts. Reviewers spent turns finding callers and mechanical issues that code can list. The
// package gets a short facts section from code: exports added, removed or changed, their callers outside the diff, new
// spawn/exec calls without a timeout, new exports without a test, new eslint-disable lines. Facts, not findings.
describe('the pre-review facts (REVIEW-PRE-1)', () => {
  /** A whole-file diff: old text to new text (null = the file is new or deleted). */
  function fileDiff(file: string, before: string | null, after: string | null) {
    const o = before == null ? [] : before.split('\n');
    const n = after == null ? [] : after.split('\n');
    return [
      `diff --git a/${file} b/${file}`,
      `--- ${before == null ? '/dev/null' : `a/${file}`}`,
      `+++ ${after == null ? '/dev/null' : `b/${file}`}`,
      `@@ -1,${o.length} +1,${n.length} @@`,
      ...o.map((l) => `-${l}`),
      ...n.map((l) => `+${l}`),
      '',
    ].join('\n');
  }
  const oldA = "'use strict';\nfunction keep(a) { return a; }\nfunction gone() {}\nfunction shape(a) { return a; }\nmodule.exports = { keep, gone, shape };";
  const newA = "'use strict';\nfunction keep(a) { return a; }\nfunction shape(a, b) { return a + b; }\nfunction fresh() {}\nmodule.exports = { keep, shape, fresh };";
  const grepOut: Record<string, string> = {
    shape: ['TIP:lib/a.js:3:function shape(a, b) { return a + b; }', 'TIP:src/use.js:7:  shape(1);', 'TIP:src/other.ts:2:import { shape } from "../../../../plugin/scripts/orchestrator/lib/lib/a";'].join('\n'),
    gone: 'TIP:src/old.js:4:  gone();',
    fresh: 'TIP:lib/a.js:4:function fresh() {}',
    keep: 'TIP:lib/__tests__/a.test.ts:1:keep(1)',
  };
  const git = (args: string[]) => {
    if (args[0] === 'show') {
      const [rev, file] = args[1].split(/:(.*)/s);
      if (file !== 'lib/a.js') return null;
      return rev === 'BASE' ? oldA : newA;
    }
    if (args[0] === 'grep') return grepOut[args[args.indexOf('-e') + 1]] ?? null;
    return null;
  };

  it('lists exports added, removed and changed (signature line), from code', () => {
    const f = RS.preReviewFacts({ diff: fileDiff('lib/a.js', oldA, newA), git, base: 'BASE', tip: 'TIP' });
    expect(f.exports).toEqual([
      { file: 'lib/a.js', name: 'gone', kind: 'removed', line: null },
      { file: 'lib/a.js', name: 'shape', kind: 'changed', line: 3 },
      { file: 'lib/a.js', name: 'fresh', kind: 'added', line: 4 },
    ]);
  });

  it('names the callers outside the diff, never in the changed files', () => {
    const f = RS.preReviewFacts({ diff: fileDiff('lib/a.js', oldA, newA), git, base: 'BASE', tip: 'TIP' });
    expect(f.callers.shape).toEqual(['src/use.js:7', 'src/other.ts:2']);
    expect(f.callers.gone).toEqual(['src/old.js:4']);
    expect(f.callers.fresh).toEqual([]);
  });

  it('a new export no test file names is listed; one a test names is not', () => {
    const f = RS.preReviewFacts({ diff: fileDiff('lib/a.js', oldA, newA), git, base: 'BASE', tip: 'TIP' });
    expect(f.untested).toEqual([{ file: 'lib/a.js', name: 'fresh', line: 4 }]);
    const tested = (args: string[]) => (args[0] === 'grep' && args.includes('fresh') ? 'TIP:lib/__tests__/a.test.ts:9:fresh()' : git(args));
    expect(RS.preReviewFacts({ diff: fileDiff('lib/a.js', oldA, newA), git: tested, base: 'BASE', tip: 'TIP' }).untested).toEqual([]);
  });

  it('lists a new spawn or exec call without a timeout, not one with a timeout', () => {
    const d = diffAdding('lib/run.js', [
      "const r = spawnSync('git', ['status'], { encoding: 'utf8' });",
      "execFileSync('npm', ['test'], {",
      '  timeout: 60_000,',
      '});',
      "subprocess.run(['ls'])",
      "// spawnSync('x') in a comment",
    ]);
    const f = RS.preReviewFacts({ diff: d });
    expect(f.spawnNoTimeout).toEqual([
      { file: 'lib/run.js', line: 1, call: 'spawnSync' },
      { file: 'lib/run.js', line: 5, call: 'subprocess.run' },
    ]);
  });

  it('lists new eslint-disable lines (comments included), never in a removed line', () => {
    const d = diffAdding('src/x.ts', ['// eslint-disable-next-line no-console', 'console.log(1);', '/* eslint-disable */'], { removed: ['// eslint-disable-line'] });
    expect(RS.preReviewFacts({ diff: d }).eslintDisable).toEqual([
      { file: 'src/x.ts', line: 1, text: '// eslint-disable-next-line no-console' },
      { file: 'src/x.ts', line: 3, text: '/* eslint-disable */' },
    ]);
  });

  it('test files and docs give no facts', () => {
    const d = diffAdding('lib/__tests__/x.test.ts', ["spawnSync('a')", '// eslint-disable-next-line']) + diffAdding('docs/a.md', ["spawnSync('a')"]);
    const f = RS.preReviewFacts({ diff: d });
    expect(f.spawnNoTimeout).toEqual([]);
    expect(f.eslintDisable).toEqual([]);
  });

  it('a new file: every export is added; a deleted file: every export is removed', () => {
    const add = RS.preReviewFacts({ diff: fileDiff('lib/a.js', null, newA), git: (a: string[]) => (a[0] === 'show' && a[1].startsWith('TIP') ? newA : null), base: 'BASE', tip: 'TIP' });
    expect(add.exports.map((e: { name: string; kind: string }) => `${e.kind} ${e.name}`)).toEqual(['added keep', 'added shape', 'added fresh']);
    const del = RS.preReviewFacts({ diff: fileDiff('lib/a.js', oldA, null), git: (a: string[]) => (a[0] === 'show' && a[1].startsWith('BASE') ? oldA : null), base: 'BASE', tip: 'TIP' });
    expect(del.exports.map((e: { name: string; kind: string }) => `${e.kind} ${e.name}`)).toEqual(['removed keep', 'removed gone', 'removed shape']);
  });

  it('without git, the export part is empty and the diff facts still come', () => {
    const f = RS.preReviewFacts({ diff: diffAdding('lib/run.js', ["exec('x')"]) });
    expect(f.exports).toEqual([]);
    expect(f.spawnNoTimeout).toHaveLength(1);
  });

  it('the package section is marked as facts from code, not findings, and the reviewers still judge', () => {
    const f = RS.preReviewFacts({ diff: fileDiff('lib/a.js', oldA, newA) + diffAdding('lib/run.js', ["spawnSync('git', ['x']);", '// eslint-disable-next-line']), git, base: 'BASE', tip: 'TIP' });
    const text = RS.preReviewSection(f).join('\n');
    expect(text).toMatch(/^\n?## Pre-review facts \(from code, not findings\)/);
    expect(text).toMatch(/not findings/i);
    expect(text).toMatch(/you judge/i);
    expect(text).toContain('`shape` (lib/a.js:3) changed; callers outside the diff: src/use.js:7, src/other.ts:2');
    expect(text).toContain('`gone` (lib/a.js) removed; callers outside the diff: src/old.js:4');
    expect(text).toContain('`fresh` (lib/a.js:4) added; callers outside the diff: none');
    expect(text).toContain('lib/run.js:1 `spawnSync`');
    expect(text).toContain('lib/a.js:4 `fresh`');
    expect(text).toContain('lib/run.js:2');
  });

  it('nothing to say: no section at all (the package stays as before)', () => {
    expect(RS.preReviewSection(RS.preReviewFacts({ diff: diffAdding('src/x.ts', ['const a = 1;']) }))).toEqual([]);
    expect(RS.preReviewSection(null)).toEqual([]);
  });

  it('preReviewPackage reads the diff and git once, and never throws on a git failure', () => {
    const boom = () => {
      throw new Error('git broke');
    };
    expect(RS.preReviewPackage({ diff: fileDiff('lib/a.js', oldA, newA), git: boom, base: 'BASE', tip: 'TIP' })).toEqual([]);
    expect(RS.preReviewPackage({ diff: fileDiff('lib/a.js', oldA, newA), git, base: 'BASE', tip: 'TIP' }).join('\n')).toMatch(/Pre-review facts/);
  });
});

describe('WEEKEND-LOW-3: a list that is cut says how many are left out', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `helper${String(i + 1).padStart(2, '0')}`);
  const diffOf = (n: number) => diffAdding('src/a.js', names(n).map((x) => `function ${x}() {}`));
  /** `per` callers for each searched name that `has` lets through. */
  const git = (per: number, has = (_: string) => true) => (args: string[]) =>
    args
      .filter((_, i) => args[i - 1] === '-e' && has(args[i]))
      .flatMap((x) => Array.from({ length: per }, (_, i) => `TIP:src/use-${x}.js:${i + 1}:${x}();`))
      .join('\n');

  it('the callers summary names the functions it has no line for', () => {
    const text = RS.externalCallersOf({ diff: diffOf(8), git: git(3), tip: 'TIP' }).summaryLines.join('\n');
    expect(text).toContain('`helper05`');
    expect(text).not.toContain('`helper06`');
    expect(text).toContain('- ... and 3 more function(s) with callers in `callers.md`');
  });

  it('the changed functions past the search cap are counted, in the summary and in callers.md', () => {
    const pack = RS.externalCallersOf({ diff: diffOf(14), git: git(1), tip: 'TIP' });
    expect(pack.summaryLines.join('\n')).toContain('2 more changed function(s) not searched (cap 12)');
    expect(pack.markdown).toContain('2 more changed function(s) not searched (cap 12)');
    // No caller among the searched ones: the unsearched ones are still named, so silence never reads as "no callers".
    const none = RS.externalCallersOf({ diff: diffOf(14), git: git(1, () => false), tip: 'TIP' });
    expect(none.markdown).toBeNull();
    expect(none.summaryLines.join('\n')).toContain('2 more changed function(s) not searched (cap 12)');
  });

  it('the summary does not call callers.md the full list when that one is cut too', () => {
    const text = (per: number) => RS.externalCallersOf({ diff: diffOf(2), git: git(per), tip: 'TIP' }).summaryLines.join('\n');
    expect(text(60)).toContain('120 site(s); the first 100 in `callers.md`');
    expect(text(2)).toContain('4 site(s); full list in `callers.md`');
  });

  it('nothing cut: no such line', () => {
    const pack = RS.externalCallersOf({ diff: diffOf(3), git: git(1), tip: 'TIP' });
    expect(`${pack.summaryLines.join('\n')}\n${pack.markdown}`).not.toMatch(/more function|not searched/);
  });

  it('new exports past the search cap are counted under the untested ones', () => {
    const file = names(23).map((x) => `export function ${x}() {}`).join('\n');
    const f = RS.preReviewFacts({
      diff: ['diff --git a/src/a.js b/src/a.js', '--- /dev/null', '+++ b/src/a.js', '@@ -0,0 +1,1 @@', '+x', ''].join('\n'),
      git: (args: string[]) => (args[0] === 'show' ? file : 'TIP:tests/a.test.ts:1:x'),
      base: 'BASE',
      tip: 'TIP',
    });
    expect(f.untested).toEqual([]);
    expect(RS.preReviewSection(f).join('\n')).toContain('- 3 more new export(s) not searched (cap 20)');
  });
});

describe('REVIEW-RAISEPATHS-1: .sql in CODE_EXT and Codex/Antigravity settings files in allow-rule', () => {
  it('treats .sql files as product code so SQL/RLS signals scan migrations', () => {
    expect(RS.isCodePath('supabase/migrations/001_rls.sql')).toBe(true);
    expect(RS.isCodePath('db/migrations/20261220_init.SQL')).toBe(true);
  });

  it('flags new allow entries in .codex/hooks.json, .agents/hooks.json and .gemini/settings.json', () => {
    for (const file of ['.codex/hooks.json', '.agents/hooks.json', '.gemini/settings.json']) {
      const d = diffAdding(file, ['"allow": ["Bash(*)"]']);
      const hits = RS.signalHits({ config: {}, changedPaths: [file], diff: d });
      expect(hits.some((h: { name: string }) => h.name === 'allow-rule'), file).toBe(true);
    }
  });
});
