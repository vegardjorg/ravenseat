// =============================================================
// secretScan.test.ts: the secret precheck before a push (lib/secretScan.js) and its wiring in hook-push-guard.mjs.
//
// Why: a key that reaches the remote stays in its history. The guard must name file:line on a hit, NEVER the value
// (the dialog and the transcript would copy it), stay quiet on placeholders and test files, ask on a diff over the cap
// and a first push, and fail open. Temporary git repos with a bare remote; the fake keys are built at run time so
// this file holds none of them literally.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  addedLines, DEADLINE_MS, gitleaksFindings, isEnvFile, isQuietFile, isTestFake, isTestPath, matchLine, question, safeTestPrefix, scanLines,
  scanPush, scanRange, sortLines,
} from '../../../../plugin/scripts/orchestrator/lib/secretScan';

// Fake keys in the providers' formats, joined at run time.
const AWS = ['AK', 'IA', 'QX7TFAKE', 'KEY4PUSH'].join('');
const GH = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const STRIPE = ['sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join('');
const PEM = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
const GENERIC_VALUE = 'q8Zr2Lm9Xw4Tb7Kd1Vn6';
const JWT = ['ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'Jyb2xlIjoic2VydmljZV9yb2xlIn0', '.', 'Q2hhbmdlTWVOb3RBUmVhbFNpZw'].join('');
const SB_SECRET = ['sb_', 'secret_', 'a1B2c3D4e5F6g7H8i9J0kL'].join('');
const DB_URI = ['postgres://app', ':', 'Zq8rT2', 'wLm9vX', '@db.internal:5432/app'].join('');

/**
 * True when the scan used gitleaks. Under full-suite load (RED-1213) gitleaks can run past the fixed whole-scan
 * deadline (DEADLINE_MS, not a setting on purpose); the scan then falls back by design and, out of time, says so. That
 * fallback is accepted only when the call really took the whole deadline and the answer is incomplete (never a silent
 * pass); a fallback before the deadline means gitleaks was not used at all, and stays red.
 */
function usedGitleaksOrRanOutOfTime(out: ReturnType<typeof scanRange>, ms: number): boolean {
  if (out?.scanner === 'gitleaks') return true;
  expect(out?.scanner).toBe('built-in');
  expect(ms, `fell back after ${ms} ms, before the ${DEADLINE_MS} ms deadline: gitleaks was not used`).toBeGreaterThanOrEqual(DEADLINE_MS - 500);
  expect(out?.incomplete).toMatch(/too long/);
  expect(question(out)).toMatch(/did not finish/);
  return false;
}

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

/** A repo with a bare remote, one pushed commit, and `files` committed on top (not pushed). */
function repo(files: Record<string, string>, { push = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secret-'));
  temporary.push(dir);
  const remote = path.join(dir, 'remote.git');
  const work = path.join(dir, 'work');
  const g = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });
  fs.mkdirSync(work);
  g(dir, 'init', '-q', '--bare', remote);
  g(work, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'README.md'), 'start\n');
  g(work, 'add', '.');
  g(work, 'commit', '-q', '-m', 'start');
  g(work, 'remote', 'add', 'origin', remote);
  if (push) g(work, 'push', '-q', 'origin', 'main');
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), text);
  }
  g(work, 'add', '.');
  g(work, 'commit', '-q', '-m', 'more');
  return { work, remote, g };
}

process.env.QUEUE_SECRET_SCANNER = 'builtin';

describe('addedLines', () => {
  it('reads files and new line numbers from a unified diff, only + lines', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3,0 +4,2 @@',
      '+one',
      '+two',
      '@@ -10 +12 @@',
      '-old',
      '+new',
      'diff --git a/gone.txt b/gone.txt',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
    ].join('\n');
    expect(addedLines(diff)).toEqual([
      { file: 'src/a.ts', line: 4, text: 'one' },
      { file: 'src/a.ts', line: 5, text: 'two' },
      { file: 'src/a.ts', line: 12, text: 'new' },
    ]);
  });
});

describe('scanLines', () => {
  const at = (text: string, file = 'src/config.ts') => scanLines([{ file, line: 7, text }]);
  it('finds the provider formats and a private key header', () => {
    expect(at(`const k = "${AWS}";`)).toEqual([{ file: 'src/config.ts', line: 7, rule: 'aws-access-key' }]);
    expect(at(`token: ${GH}`)[0].rule).toBe('github-token');
    expect(at(`STRIPE=${STRIPE}`)[0].rule).toBe('stripe-live-key');
    expect(at(PEM, 'deploy/key.txt')[0].rule).toBe('private-key');
  });
  it('the generic rule: a long mixed value hits, references and placeholders do not', () => {
    expect(at(`DB_PASSWORD=${GENERIC_VALUE}`)[0].rule).toBe('generic-secret');
    expect(at(`apiKey: "${GENERIC_VALUE}"`)[0].rule).toBe('generic-secret');
    expect(at('password = process.env.DB_PASSWORD_VALUE_123')).toEqual([]);
    expect(at('secret: ${{ secrets.DEPLOY_TOKEN_2024 }}')).toEqual([]);
    expect(at('password=your-password-here-123')).toEqual([]);
    expect(at('token = getToken(config123456789)')).toEqual([]);
    expect(at('password=short1')).toEqual([]);
    expect(at('the secret of the year is unknown')).toEqual([]);
  });
  it('skips the generic rule in test, fixture, example and docs files, but not the provider formats', () => {
    expect(at(`password=${GENERIC_VALUE}`, 'src/__tests__/login.test.ts')).toEqual([]);
    expect(at(`password=${GENERIC_VALUE}`, 'fixtures/users.json')).toEqual([]);
    expect(at(`password=${GENERIC_VALUE}`, 'README.md')).toEqual([]);
    expect(at(`password=${GENERIC_VALUE}`, '.env.example')).toEqual([]);
    expect(at(`k=${AWS}`, 'src/__tests__/aws.test.ts')[0].rule).toBe('aws-access-key');
    expect(isQuietFile('src/app.ts')).toBe(false);
    expect(isQuietFile('pkg/handler_test.go')).toBe(true);
  });
});

describe('scanLines: JWTs, cloud keys, URI credentials and .env files (M4)', () => {
  const at = (text: string, file = 'src/config.ts') => scanLines([{ file, line: 3, text }]);
  it('a JWT and a Supabase secret key are provider formats (they hit in any file)', () => {
    expect(at(`SUPABASE_SERVICE_ROLE_KEY=${JWT}`)[0].rule).toBe('jwt');
    expect(at(`const k = '${JWT}'`, 'src/__tests__/a.test.ts')[0].rule).toBe('jwt');
    expect(at(`key: ${SB_SECRET}`)[0].rule).toBe('supabase-secret-key');
  });
  it('a URI with a real-looking password hits; placeholders, local defaults and docs files do not', () => {
    expect(at(`DATABASE_URL=${DB_URI}`)[0].rule).toBe('uri-credentials');
    expect(at(`url: "mysql://root:${GENERIC_VALUE}@10.0.0.4/db"`)[0].rule).toBe('uri-credentials');
    expect(at('postgres://postgres:postgres@localhost:5432/dev')).toEqual([]);
    expect(at('postgres://user:password@host/db')).toEqual([]);
    expect(at('postgres://app:${DB_PASSWORD}@db/app')).toEqual([]);
    expect(at('https://example.com/path?x=1')).toEqual([]);
    expect(at(`DATABASE_URL=${DB_URI}`, 'docs/setup.md')).toEqual([]);
  });
  it('a value line in a .env file hits; .env.example, comments, empty values and references do not', () => {
    expect(at('API_URL=https://api.internal', '.env.staging')[0].rule).toBe('env-file');
    expect(at('export PORT=3000', 'apps/web/.env')[0].rule).toBe('env-file');
    expect(at('API_URL=https://api.internal', '.env.example')).toEqual([]);
    expect(at('# API_URL=https://api.internal', '.env')).toEqual([]);
    expect(at('API_KEY=', '.env.local')).toEqual([]);
    expect(at('API_KEY=${VAULT_KEY}', '.env.local')).toEqual([]);
    expect(isEnvFile('.env.production')).toBe(true);
    expect(isEnvFile('src/env.ts')).toBe(false);
    expect(isEnvFile('.env.sample')).toBe(false);
  });
  it('the generic rule knows cloud key names (SERVICE_ROLE_KEY, AWS_SECRET_ACCESS_KEY, CLIENT_SECRET)', () => {
    expect(at(`SERVICE_ROLE_KEY=${GENERIC_VALUE}`)[0].rule).toBe('generic-secret');
    expect(at(`aws_secret_access_key = ${GENERIC_VALUE}`)[0].rule).toBe('generic-secret');
    expect(at(`CLIENT_SECRET: "${GENERIC_VALUE}"`)[0].rule).toBe('generic-secret');
  });
});

describe('addedLines on git log -p output', () => {
  it('carries the short sha of the commit that added each line', () => {
    const sha1 = 'a'.repeat(40);
    const sha2 = 'b'.repeat(40);
    const log = [
      `commit ${sha1}`,
      '',
      'diff --git a/x b/x',
      '--- /dev/null',
      '+++ b/x',
      '@@ -0,0 +1 @@',
      '+one',
      `commit ${sha2}`,
      '',
      'diff --git a/x b/x',
      '--- a/x',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-one',
    ].join('\n');
    expect(addedLines(log)).toEqual([{ file: 'x', line: 1, text: 'one', commit: 'aaaaaaa' }]);
  });
});

describe('question', () => {
  it('names file:line and the rule, never the value; null without hits', () => {
    const q = question({ scanner: 'built-in', hits: [{ file: 'src/a.ts', line: 3, rule: 'aws-access-key' }] });
    expect(q).toMatch(/src\/a\.ts:3 \(aws-access-key\)/);
    expect(q).not.toContain(AWS);
    expect(question({ scanner: 'built-in', hits: [] })).toBeNull();
    const many = Array.from({ length: 7 }, (_, i) => ({ file: `f${i}.ts`, line: i, rule: 'generic-secret' }));
    expect(question({ scanner: 'built-in', hits: many })).toMatch(/and 2 more/);
  });
});

describe('scanPush (temporary repos)', () => {
  it('hit: the added line of the unpushed commit, with its line number', () => {
    const r = repo({ 'src/config.ts': `export const a = 1;\nexport const key = "${AWS}";\n` });
    const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main' });
    expect(out).toEqual({
      scanner: 'built-in',
      hits: [{ file: 'src/config.ts', line: 2, rule: 'aws-access-key', commit: expect.stringMatching(/^[0-9a-f]{7}$/) }],
    });
  });
  it('a secret added in one commit and deleted in the next is still found (M4: commits, not the net diff)', () => {
    const r = repo({ '.env.staging': `DB_URL=${DB_URI}\n`, 'src/keys.ts': `export const k = "${AWS}";\n` });
    fs.rmSync(path.join(r.work, '.env.staging'));
    fs.writeFileSync(path.join(r.work, 'src/keys.ts'), 'export const k = process.env.K;\n');
    r.g(r.work, 'add', '-A');
    r.g(r.work, 'commit', '-q', '-m', 'oops, remove');
    // The net diff holds nothing secret any more.
    const net = execFileSync('git', ['diff', 'origin/main..main'], { cwd: r.work, encoding: 'utf8' });
    expect(net).not.toContain(AWS);
    const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main' });
    expect(out?.hits.map((h) => `${h.file}:${h.rule}`).sort()).toEqual(['.env.staging:uri-credentials', 'src/keys.ts:aws-access-key']);
    const q = question(out);
    expect(q).toMatch(/src\/keys\.ts:1 \(aws-access-key\) in [0-9a-f]{7}/);
    expect(q).not.toContain(AWS);
    expect(q).not.toContain(DB_URI);
    // scanRange takes any range (e.g. a track branch against its base).
    expect(scanRange({ cwd: r.work, from: 'origin/main', to: 'main' })?.hits.length).toBe(2);
  });
  it('miss: clean changes give no hits', () => {
    const r = repo({ 'src/app.ts': 'export const port = 3000;\n' });
    expect(scanPush({ cwd: r.work, remote: 'origin', branch: 'main' })?.hits).toEqual([]);
  });
  it('a first push scans what it sends: the whole branch, every commit', () => {
    const first = repo({ 'src/config.ts': `key = "${AWS}"\n` }, { push: false });
    const out = scanPush({ cwd: first.work, remote: 'origin', branch: 'main' });
    expect(out?.hits.map((h) => h.file)).toEqual(['src/config.ts']);
    expect(out?.incomplete).toBeUndefined();
    expect(question(out)).toContain('src/config.ts:1');
    expect(question(out)).not.toContain(AWS);
  });
  it('a first push of a clean branch asks nothing', () => {
    const first = repo({ 'src/app.ts': 'export const port = 3000;\n' }, { push: false });
    expect(question(scanPush({ cwd: first.work, remote: 'origin', branch: 'main' }))).toBeNull();
  });
  it('a first push does not rescan what the remote already has on another branch', () => {
    // The branch with the key goes to the remote under another name, so the key is already out there.
    const r = repo({ 'src/config.ts': `key = "${AWS}"\n` });
    const git = (...a: string[]) =>
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', r.work, ...a], { encoding: 'utf8' });
    git('push', '-q', 'origin', 'main:other');
    git('push', '-q', 'origin', '--delete', 'main');
    git('update-ref', '-d', 'refs/remotes/origin/main');
    git('fetch', '-q', 'origin');
    fs.writeFileSync(path.join(r.work, 'new.ts'), 'export const a = 1;\n');
    git('add', 'new.ts');
    git('commit', '-qm', 'new');
    const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main' });
    expect(out?.hits).toEqual([]);
    expect(out?.incomplete).toBeUndefined();
  });
  it('an incomplete scan gives a question, never a silent pass, and says how to go on', () => {
    const r = repo({ 'src/config.ts': `${'x'.repeat(5000)}\nkey = "${AWS}"\n` });
    const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main', setup: { maxBytes: 1000 } });
    expect(out?.hits).toEqual([]);
    expect(out?.incomplete).toMatch(/too large/);
    const q = question(out);
    expect(q).toMatch(/did not finish/);
    expect(q).toMatch(/too large/);
    expect(q).toContain('secretScan.maxBytes');
  });
  it('a log over the cap with a net diff under it: scanned, and the question says only the net result was', () => {
    const r = repo({ 'a.ts': 'export const a = 1;\n' });
    const git = (...a: string[]) =>
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', r.work, ...a], { encoding: 'utf8' });
    fs.writeFileSync(path.join(r.work, 'big.ts'), `${'y'.repeat(5000)}\n`);
    git('add', 'big.ts');
    git('commit', '-qm', 'big');
    git('rm', '-q', 'big.ts');
    git('commit', '-qm', 'gone');
    const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main', setup: { maxBytes: 3000 } });
    expect(out?.incomplete).toMatch(/net result/);
    expect(question(out)).toMatch(/net result/);
  });
  it('a folder that is not a repo gives the same question, not a silent pass', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secret-norepo-'));
    temporary.push(dir);
    expect(question(scanPush({ cwd: dir, remote: 'origin', branch: 'main' }))).toMatch(/did not finish/);
  });
  const hasGitleaks = spawnSync('gitleaks', ['version'], { stdio: 'ignore' }).status === 0;
  it.skipIf(!hasGitleaks)('uses gitleaks when it is on PATH (and still never shows the value)', () => {
    const r = repo({ 'deploy/id_key': `${PEM}\n${'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun'.repeat(4)}\n-----END RSA PRIVATE KEY-----\n` });
    const prev = process.env.QUEUE_SECRET_SCANNER;
    delete process.env.QUEUE_SECRET_SCANNER;
    try {
      const t0 = Date.now();
      const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main', setup: { timeoutMs: 15000 } });
      if (usedGitleaksOrRanOutOfTime(out, Date.now() - t0)) expect(out?.hits.length).toBeGreaterThan(0);
      expect(question(out)).not.toContain('MIIEowIBAAKCAQEA');
    } finally {
      process.env.QUEUE_SECRET_SCANNER = prev;
    }
  }, 30_000);
});

describe('test fakes (IN-11): the fixed prefix under test paths is let through at receive, and named', () => {
  // A fake JWT carries the prefix in its payload too (review M2), e.g. a sub of fake-user. Built at run time.
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  // The signature is no readable text: gitleaks also reports a readable base64 part decoded, a value that is not on the
  // line, so that finding would stop (the safe side).
  const jwtFor = (sub: string) => [b64({ alg: 'HS256' }), b64({ sub }), 'c2lnLW5vdC1yZWFs__--'].join('.');
  const FAKE_JWT = jwtFor('fake-user');
  const FAKE = `fake-${FAKE_JWT}`;
  const line = (v: string) => `export const token = "${v}";\n`;
  const sorted = (xs: { file: string }[] | undefined) => (xs ?? []).map((h) => h.file).sort();
  it('test paths: __tests__/, tests/, test/, fixtures/ folders and *.test.* / *.spec.* files', () => {
    for (const f of ['a/__tests__/x.ts', 'tests/x.ts', 'test/x.py', 'lib/fixtures/x.json', 'src/x.test.ts', 'src/x.spec.js'])
      expect(isTestPath(f), f).toBe(true);
    for (const f of ['src/x.ts', 'testing/x.ts', 'src/contest/x.ts', 'docs/test.md', 'src/latest.ts']) expect(isTestPath(f), f).toBe(false);
  });
  it('a fake under __tests__/ passes; the same value in src/, a value without the prefix, and fake- before a provider key stop', () => {
    const r = repo({
      'lib/__tests__/token.test.ts': line(FAKE),
      'src/token.ts': line(FAKE),
      'tests/plain.ts': line(JWT),
      'tests/aws.ts': line(`fake-${AWS}`),
      'test/gh.ts': line(`fake-${GH}`),
      // A real key on the same line as a fake still stops.
      'fixtures/both.ts': `const a = "${FAKE}", b = "${JWT}";\n`,
    });
    const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
    expect(sorted(out?.testFakes)).toEqual(['lib/__tests__/token.test.ts']);
    expect(out?.testFakes?.[0]).toMatchObject({ line: 1, rule: 'jwt' });
    expect(sorted(out?.hits)).toEqual(['fixtures/both.ts', 'src/token.ts', 'test/gh.ts', 'tests/aws.ts', 'tests/plain.ts']);
    expect(JSON.stringify(out)).not.toContain(FAKE_JWT);
    // "" turns the allowlist off, and without the option (the push check) nothing changes.
    for (const testPrefix of ['', undefined]) {
      const off = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix });
      expect(off?.hits.length).toBe(6);
      expect(off?.testFakes ?? []).toEqual([]);
    }
  });
  it('isTestFake: the token must start with the prefix (not merely contain it), any configured prefix works', () => {
    expect(isTestFake('tests/a.ts', line(FAKE), FAKE_JWT, 'fake-')).toBe(true);
    expect(isTestFake('tests/a.ts', line(`notfake-${JWT}`), JWT, 'fake-')).toBe(false);
    expect(isTestFake('tests/a.ts', line(`dummy_${jwtFor('dummy_user')}`), jwtFor('dummy_user'), 'dummy_')).toBe(true);
    expect(isTestFake('tests/a.ts', line(FAKE), JWT, 'dummy_')).toBe(false);
    expect(isTestFake('tests/a.ts', line(FAKE), JWT, 42 as unknown as string)).toBe(false);
  });
  it('an unsafe prefix means off: "", " ", "e", "eyJhb" and "fake" (no separator) let nothing through; fake- and test_ work (M1)', () => {
    // Each unsafe prefix put right before the JWT, so only the prefix rule decides.
    for (const p of ['', ' ', 'e', 'eyJhb', 'fake']) {
      expect(safeTestPrefix(p), JSON.stringify(p)).toBe(false);
      expect(isTestFake('tests/a.ts', `t = ${p}${JWT}`, JWT, p), JSON.stringify(p)).toBe(false);
      // A bare JWT (the prefix is its own start) never passes either.
      expect(isTestFake('tests/a.ts', `t = ${JWT}`, JWT, p), JSON.stringify(p)).toBe(false);
    }
    for (const p of ['fake-', 'test_']) {
      expect(safeTestPrefix(p), p).toBe(true);
      expect(isTestFake('tests/a.ts', `t = ${p}${GENERIC_VALUE}`, `${p}${GENERIC_VALUE}`, p), p).toBe(true);
    }
    // scanRange with an unsafe prefix: every hit stops, as when off.
    const r = repo({ 'tests/plain.ts': line(JWT) });
    const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'eyJhb' });
    expect(out?.hits.length).toBe(1);
    expect(out?.testFakes ?? []).toEqual([]);
  });
  it('a prefixed JWT is a fake only when its payload holds the prefix too; one without it, or that does not decode, stops (M2)', () => {
    // The payload has the prefix: passes.
    expect(isTestFake('tests/a.ts', line(FAKE), FAKE_JWT, 'fake-')).toBe(true);
    // A real-looking JWT (payload { "role": "service_role" }) behind the prefix: stops.
    expect(isTestFake('tests/a.ts', line(`fake-${JWT}`), JWT, 'fake-')).toBe(false);
    // A payload with the prefix in it that is not JSON (the closing brace cut off): does not decode, stops.
    const cut = [b64({ alg: 'HS256' }), Buffer.from('{"sub":"fake-user"').toString('base64url'), 'Q2hhbmdlTWVOb3RBUmVhbFNpZw'].join('.');
    expect(isTestFake('tests/a.ts', line(`fake-${cut}`), cut, 'fake-')).toBe(false);
    // The same in the gitleaks path.
    const lines = [{ file: 'tests/j.ts', line: 1, text: line(`fake-${JWT}`) }];
    expect(gitleaksFindings([{ File: 'tests/j.ts', StartLine: 1, RuleID: 'jwt', Secret: JWT }], 'fake-', lines).hits.length).toBe(1);
  });
  it('several generic hits on one line: a real one after a fake stops, two fakes pass (M3, L1)', () => {
    // A *.test.* file the context rules still scan (not a quiet file), so the generic rule runs on it.
    const f = 'src/auth.test.config.js';
    expect(isQuietFile(f)).toBe(false);
    const real = GENERIC_VALUE.split('').reverse().join('');
    const fake = `fake-${GENERIC_VALUE}`;
    expect(isTestFake(f, `password="${fake}"; api_key="${real}"`, fake, 'fake-')).toBe(false);
    expect(isTestFake(f, `password="${fake}"; api_key="fake-${real}"`, fake, 'fake-')).toBe(true);
    const r = repo({ [f]: `password="${fake}"; api_key="${real}"\n` });
    const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
    expect(sorted(out?.hits)).toEqual([f]);
    expect(out?.testFakes).toEqual([]);
  });
  it('a real JWT glued straight after a fake one stops: the prefix must be followed by exactly one JWT (round 2 M1)', () => {
    // The fake JWT's signature part would swallow the real JWT's header, so the real one is not seen as its own JWT.
    const glued = `fake-${FAKE_JWT}${JWT}`;
    expect(isTestFake('tests/a.ts', line(glued), FAKE_JWT, 'fake-')).toBe(false);
    // Two fakes glued, or text glued after one, is no single JWT either: stops.
    expect(isTestFake('tests/a.ts', line(`fake-${FAKE_JWT}${FAKE_JWT}`), FAKE_JWT, 'fake-')).toBe(false);
    expect(isTestFake('tests/a.ts', line(`fake-${FAKE_JWT}.more`), FAKE_JWT, 'fake-')).toBe(false);
    // The plain fake still passes.
    expect(isTestFake('tests/a.ts', line(FAKE), FAKE_JWT, 'fake-')).toBe(true);
    const r = repo({ 'tests/glued.ts': line(glued) });
    const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
    expect(sorted(out?.hits)).toEqual(['tests/glued.ts']);
    expect(out?.testFakes).toEqual([]);
  });
  it('a provider-looking prefix (ghp_, xoxb-, glpat-, npm_) is unsafe, and the whole token is tested too (round 2 L1)', () => {
    // Real-format tokens built at run time from a filler, never written out in this file.
    const fill = (n: number) => 'a1B2c3D4e5'.repeat(10).slice(0, n);
    const tokens: Record<string, string> = {
      ghp_: `ghp_${fill(36)}`,
      'xoxb-': `xoxb-${fill(24)}`,
      'glpat-': `glpat-${fill(20)}`,
      npm_: `npm_${fill(36)}`,
    };
    for (const [p, tok] of Object.entries(tokens)) {
      expect(safeTestPrefix(p), p).toBe(false);
      expect(isTestFake('tests/a.ts', line(tok), tok, p), p).toBe(false);
    }
    // A prefix the probe does not catch: the whole token (prefix included) is still tested, so a real one stops.
    const doTok = `dop_v1_${'a0'.repeat(32)}`;
    expect(isTestFake('tests/a.ts', line(doTok), doTok, 'dop_')).toBe(false);
    // The ordinary prefixes stay safe.
    for (const p of ['fake-', 'test_', 'dummy_']) expect(safeTestPrefix(p), p).toBe(true);
  });
  it('the fake token ends at &, = and :, so a real value glued after them is seen by the rest-of-line check (round 2 L2)', () => {
    const f = 'src/auth.test.config.js';
    const real = GENERIC_VALUE.split('').reverse().join('');
    expect(isTestFake(f, `url = "fake-a1&api_key=${real}"`, real, 'fake-')).toBe(false);
    expect(isTestFake(f, `secret_token="fake-u:${real}"`, `fake-u:${real}`, 'fake-')).toBe(false);
    expect(isTestFake(f, `secret_token="fake-u=${real}"`, `fake-u=${real}`, 'fake-')).toBe(false);
    // A plain fake value still passes.
    expect(isTestFake(f, `secret_token="fake-${real}"`, `fake-${real}`, 'fake-')).toBe(true);
  });
  it('a real JWT or provider key glued after a word character stops: no word boundary is needed (round 3 M1)', () => {
    // A test path where the generic rule still runs (not a quiet file), so the generic hit is the whole fake token.
    const f = 'src/auth.test.config.js';
    // The last one has a word character glued on after the key too (no trailing boundary either).
    const glued = [`fake-x${JWT}`, `fake-_${JWT}`, `fake-x${GH}`, `fake-1${AWS}`, `fake-1${AWS}9`];
    for (const v of glued) {
      const text = `secret_token="${v}"`;
      expect(isTestFake(f, text, v, 'fake-'), v.slice(0, 8)).toBe(false);
      // And end to end at receive: a hit, never a test fake.
      const r = repo({ [f]: `${text}\n` });
      const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
      expect(sorted(out?.hits), v.slice(0, 8)).toEqual([f]);
      expect(out?.testFakes, v.slice(0, 8)).toEqual([]);
    }
    // The passing fakes still pass: a plain value, and a fake JWT that carries the prefix.
    expect(isTestFake(f, `secret_token="fake-${GENERIC_VALUE}"`, `fake-${GENERIC_VALUE}`, 'fake-')).toBe(true);
    expect(isTestFake('tests/a.ts', line(FAKE), FAKE_JWT, 'fake-')).toBe(true);
  });
  it('the rest of the line: a real JWT or key glued after a word character outside the fake token stops (round 4 M1)', () => {
    // The fake passes on its own; each real value sits OUTSIDE the token, with no word boundary before or after it.
    const rests = [`x${JWT}`, `x${GH}`, `${AWS}9`];
    for (const rest of rests) {
      const text = `t("${FAKE}", "${rest}");`;
      expect(isTestFake('tests/a.ts', text, FAKE_JWT, 'fake-'), rest.slice(0, 4)).toBe(false);
      const r = repo({ 'tests/rest.ts': `${text}\n` });
      const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
      expect(sorted(out?.hits), rest.slice(0, 4)).toEqual(['tests/rest.ts']);
      expect(out?.testFakes, rest.slice(0, 4)).toEqual([]);
    }
    // The passing fakes still pass: two approved fakes on one line, and a fake next to harmless text.
    expect(isTestFake('tests/a.ts', `t("${FAKE}", "${FAKE}");`, FAKE_JWT, 'fake-')).toBe(true);
    expect(isTestFake('tests/a.ts', `t("${FAKE}", "plain words 123");`, FAKE_JWT, 'fake-')).toBe(true);
    expect(isTestFake('src/auth.test.config.js', `secret_token="fake-${GENERIC_VALUE}"`, `fake-${GENERIC_VALUE}`, 'fake-')).toBe(true);
  });
  it('the rest of the line: every generic match is judged, not only the first one (round 5 M1)', () => {
    // A real 18-char password, built at run time. The blanked fake leaves a gap the generic rule's \s* skips, so its
    // first match lands on the next word (no digit, or a placeholder) and is rejected; the real one comes after it.
    const real = GENERIC_VALUE.split('').reverse().join('').slice(0, 18);
    const cases: [string, string][] = [
      ['src/__snapshots__/a.test.ts.snap', `token: fake-abcd1234efgh5678 descriptionofthevalue password: ${real}`],
      ['src/auth.test.config.js', `api_key=fake-a1b2c3d4e5f6g7h8 ${'$'}{process.env.X} password=${real}`],
    ];
    for (const [f, text] of cases) {
      expect(isTestFake(f, text, 'fake-abcd1234efgh5678', 'fake-') || isTestFake(f, text, 'fake-a1b2c3d4e5f6g7h8', 'fake-'), f).toBe(false);
      const r = repo({ [f]: `${text}\n` });
      const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
      expect(sorted(out?.hits), f).toEqual([f]);
      expect(out?.testFakes, f).toEqual([]);
    }
    // The fakes alone still pass, with harmless words or a reference after them.
    expect(isTestFake('src/__snapshots__/a.test.ts.snap', 'token: fake-abcd1234efgh5678 descriptionofthevalue', 'fake-abcd1234efgh5678', 'fake-')).toBe(true);
    expect(isTestFake('src/auth.test.config.js', `api_key=fake-a1b2c3d4e5f6g7h8 ${'$'}{process.env.X}`, 'fake-a1b2c3d4e5f6g7h8', 'fake-')).toBe(true);
    // The scan itself: a rejected first match no longer hides a real value later on the line.
    expect(matchLine(`token: descriptionofthevalue password: ${real}`, 'src/a.ts')).toBe('generic-secret');
  });
  it('a line over 4000 chars is never a fake and is judged fast (round 5 L1)', () => {
    // A long eyJeyJ... run, built at run time, after a fake JWT: the JWT search was quadratic on such a line.
    const text = `t("${FAKE}", "${'eyJ'.repeat(80_000)}");`;
    const t0 = Date.now();
    expect(isTestFake('tests/a.ts', text, FAKE_JWT, 'fake-')).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
    // A short line with the same fake still passes.
    expect(isTestFake('tests/a.ts', line(FAKE), FAKE_JWT, 'fake-')).toBe(true);
  });
  // A 4000-char line of `token=a<<<<<<<` repeated, built at run time: every generic match is rejected (no digit) and
  // its value runs to the end of the line, where the old `<.*>` placeholder part was quadratic on the many `<`.
  const unit = `token=a${'<'.repeat(7)}`;
  const slowLine = unit.repeat(Math.ceil(4000 / unit.length)).slice(0, 4000);
  it('many rejected generic matches on a line are judged fast and fail closed (round 6 M1)', () => {
    const t0 = Date.now();
    // Past the retry cap the line counts as a hit, never as clean.
    expect(matchLine(slowLine, 'src/a.ts')).toBe('generic-secret');
    expect(isTestFake('src/auth.test.config.js', `x=fake-abc ${slowLine.slice(0, 3980)}`, 'fake-abc', 'fake-')).toBe(false);
    expect(Date.now() - t0).toBeLessThan(50);
    // A few rejected words before a real value still find it, and a lone placeholder in angle brackets is still one.
    expect(matchLine(`token=<your-token-here> password=${GENERIC_VALUE}`, 'src/a.ts')).toBe('generic-secret');
    expect(matchLine('api_key=<insert-your-key1-here>', 'src/a.ts')).toBe(null);
  });
  it('200 slow lines finish inside the deadline or are marked incomplete; sortLines checks it per line (round 6 M1)', () => {
    const r = repo({ 'src/many.ts': `${Array(200).fill(slowLine).join('\n')}\n` });
    const t0 = Date.now();
    const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
    expect(Date.now() - t0).toBeLessThan(DEADLINE_MS + 1000);
    expect(out?.incomplete || out?.hits.length).toBeTruthy();
    // A deadline already passed: nothing judged, and the answer says the scan is incomplete.
    const lines = [{ file: 'src/a.ts', line: 1, text: `const s = "${STRIPE}";` }];
    const late = sortLines(lines, 'fake-', Date.now() - 1);
    expect(late.incomplete).toMatch(/too long/);
    expect(sortLines(lines, 'fake-').hits.length).toBe(1);
  }, 30_000);
  it('a key NAME that starts with the prefix is not blanked, so a real value after it stops (round 6 L1)', () => {
    const f = 'src/auth.test.config.js';
    const real = GENERIC_VALUE.split('').reverse().join('');
    const fake = 'fake-a1b2c3d4e5f6g7h8';
    // Long whitespace between the name and : or = (round 6 delta L1: the check read only the next 16 characters).
    const pad = (n: number, c = ' ') => c.repeat(n);
    const cases = [`{"token":"${fake}","fake-api-key":"${real}"}`, `token=${fake} # fake-x_api_key=${real}`, `token: ${fake} fake-api-key: ${real}`,
      `token = ${fake}; fake-api_key${pad(16)}= ${real}`, `token = ${fake}; fake-api_key${pad(17, '\t')}= ${real}`,
      `{"token":"${fake}","fake-api-key"${pad(40)}:"${real}"}`];
    for (const text of cases) {
      const v = fake;
      expect(isTestFake(f, text, v, 'fake-'), text.slice(0, 12)).toBe(false);
      const r = repo({ [f]: `${text}\n` });
      const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
      expect(sorted(out?.hits), text.slice(0, 12)).toEqual([f]);
      expect(out?.testFakes, text.slice(0, 12)).toEqual([]);
    }
    // The fakes still pass, also under a name with the prefix, and a fake JSON pair.
    expect(isTestFake(f, `{"token":"${fake}","fake-api-key":"fake-${real}"}`, fake, 'fake-')).toBe(true);
    expect(isTestFake(f, `{"fake-api-key":"${fake}"}`, fake, 'fake-')).toBe(true);
    expect(isTestFake(f, `secret_token="fake-${real}"`, `fake-${real}`, 'fake-')).toBe(true);
  });
  it('the gitleaks findings: same rule on the matched secret and its added line, never kept in the answer', () => {
    const secret = `fake-${GENERIC_VALUE}`;
    const c = 'c'.repeat(40);
    const report = [
      { File: 'lib/__tests__/a.test.ts', StartLine: 3, RuleID: 'generic-api-key', Secret: secret, Commit: c },
      { File: 'tests/j.ts', StartLine: 1, RuleID: 'jwt', Secret: FAKE_JWT },
      { File: 'src/a.ts', StartLine: 4, RuleID: 'generic-api-key', Secret: secret },
      { File: 'tests/b.ts', StartLine: 5, RuleID: 'generic-api-key', Secret: GENERIC_VALUE },
      { File: 'tests/c.ts', StartLine: 6, RuleID: 'github-pat', Secret: GH },
      { File: 'tests/d.ts', StartLine: 7, RuleID: 'generic-api-key', Secret: 'REDACTED' },
      // No added line found for it: never a fake.
      { File: 'tests/e.ts', StartLine: 9, RuleID: 'generic-api-key', Secret: secret },
    ];
    const lines = [
      { file: 'lib/__tests__/a.test.ts', line: 3, text: line(secret), commit: 'ccccccc' },
      { file: 'tests/j.ts', line: 1, text: line(FAKE) },
      { file: 'src/a.ts', line: 4, text: line(secret) },
      { file: 'tests/b.ts', line: 5, text: line(GENERIC_VALUE) },
      { file: 'tests/c.ts', line: 6, text: line(`fake-${GH}`) },
      { file: 'tests/d.ts', line: 7, text: line(secret) },
    ];
    const on = gitleaksFindings(report, 'fake-', lines);
    expect(on.testFakes).toEqual([
      { file: 'lib/__tests__/a.test.ts', line: 3, rule: 'generic-api-key' },
      { file: 'tests/j.ts', line: 1, rule: 'jwt' },
    ]);
    expect(on.hits.map((h) => h.file)).toEqual(['src/a.ts', 'tests/b.ts', 'tests/c.ts', 'tests/d.ts', 'tests/e.ts']);
    expect(JSON.stringify(on)).not.toContain(GENERIC_VALUE);
    expect(JSON.stringify(on)).not.toContain(GH);
    // Another commit's line at the same place does not count.
    expect(gitleaksFindings(report.slice(0, 1), 'fake-', [{ ...lines[0], commit: 'ddddddd' }]).hits.length).toBe(1);
    const off = gitleaksFindings(report, '', lines);
    expect(off.hits.length).toBe(7);
    expect(off.testFakes).toEqual([]);
  });
  const hasGitleaks = spawnSync('gitleaks', ['version'], { stdio: 'ignore' }).status === 0;
  it.skipIf(!hasGitleaks)('with gitleaks on PATH: the fake in a test passes, the same value in src/ stops, nothing shows the value', () => {
    const r = repo({ 'lib/__tests__/a.test.ts': line(FAKE), 'src/a.ts': line(FAKE) });
    const prev = process.env.QUEUE_SECRET_SCANNER;
    delete process.env.QUEUE_SECRET_SCANNER;
    try {
      const t0 = Date.now();
      const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-', setup: { timeoutMs: 15000 } });
      if (usedGitleaksOrRanOutOfTime(out, Date.now() - t0)) {
        expect(sorted(out?.hits)).toEqual(['src/a.ts']);
        expect(sorted(out?.testFakes)).toEqual(['lib/__tests__/a.test.ts']);
      }
      expect(JSON.stringify(out)).not.toContain(FAKE_JWT);
    } finally {
      process.env.QUEUE_SECRET_SCANNER = prev;
    }
  // Wall time: a cold gitleaks start can pass the 6 s whole-scan deadline (secretScan.DEADLINE_MS caps every caller),
  // and the scan then falls back to the built-in scanner. One retry covers a slow first start; a real fault fails all three.
  // Under full-suite load all three can run out of time (RED-1213): usedGitleaksOrRanOutOfTime accepts only that case.
  }, { timeout: 30_000, retry: 2 });
});

describe('hook-push-guard.mjs: secret check and deploy commands', () => {
  const hook = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
  /** Runs the hook in `cwd` with a config; returns { decision, reason } or null. */
  const run = (cwd: string, config: object, payload: object) => {
    const configFile = path.join(cwd, '..', 'queue.config.json');
    // The controls and owner-mode questions have their own tests (controlsFlow, redteam/approvalAsk).
    fs.writeFileSync(configFile, JSON.stringify({ ...config, push: { controlsWarning: false, ownerAsk: false, ...(config as { push?: object }).push } }));
    const folder = path.join(cwd, '..', 'q');
    fs.mkdirSync(folder, { recursive: true });
    const env = { ...process.env, QUEUE_ROOT: cwd, QUEUE_CONFIG: configFile, QUEUE_FOLDER: folder, QUEUE_SECRET_SCANNER: 'builtin' };
    const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ ...payload, cwd }), encoding: 'utf8', env });
    if (!r.stdout) return null;
    const o = JSON.parse(r.stdout).hookSpecificOutput;
    return { decision: o.permissionDecision, reason: o.permissionDecisionReason as string };
  };
  const quiet = { push: { minTasks: 0 } };

  it('asks on a plain push of the base branch with a secret in it, naming file:line, never the value', () => {
    const r = repo({ 'src/config.ts': `const k = "${AWS}";\n` });
    const a = run(r.work, quiet, { tool_input: { command: 'git push origin main' } });
    expect(a?.decision).toBe('ask');
    expect(a?.reason).toMatch(/src\/config\.ts:1 \(aws-access-key\)/);
    expect(a?.reason).not.toContain(AWS);
    // A queue agent never pushes the base branch through this path: no scan question for it.
    expect(run(r.work, quiet, { agent_type: 'general-purpose', tool_input: { command: 'git push origin main' } })).toBeNull();
    // Switched off: no question.
    expect(run(r.work, { ...quiet, secretScan: { enabled: false } }, { tool_input: { command: 'git push origin main' } })).toBeNull();
  }, 30_000);

  it('no question for a clean push; a force push is still denied', () => {
    const r = repo({ 'src/app.ts': 'export const port = 3000;\n' });
    expect(run(r.work, quiet, { tool_input: { command: 'git push origin main' } })).toBeNull();
    expect(run(r.work, quiet, { tool_input: { command: 'git push --force origin main' } })?.decision).toBe('deny');
  }, 30_000);

  it('deployCommands: asks for the main session and for an agent; nothing when the list is empty', () => {
    const r = repo({ 'src/app.ts': 'x\n' });
    const cfg = { deployCommands: ['vercel --prod', 'fly deploy'] };
    const a = run(r.work, cfg, { tool_input: { command: 'vercel --prod' } });
    expect(a?.decision).toBe('ask');
    expect(a?.reason).toMatch(/`vercel --prod` is a deploy command/);
    expect(run(r.work, cfg, { agent_type: 'track', tool_input: { command: 'npm test && fly deploy --remote-only' } })?.decision).toBe('ask');
    expect(run(r.work, cfg, { tool_input: { command: 'vercel dev' } })).toBeNull();
    expect(run(r.work, {}, { tool_input: { command: 'vercel --prod' } })).toBeNull();
  }, 30_000);
});
