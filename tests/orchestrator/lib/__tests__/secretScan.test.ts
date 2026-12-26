// =============================================================
// secretScan.test.ts: the secret precheck before a push (lib/secretScan.js) on real repos, and its wiring in
// hook-push-guard.mjs.
//
// Why: a key that reaches the remote stays in its history. The guard must name file:line on a hit, NEVER the value
// (the dialog and the transcript would copy it), stay quiet on placeholders and test files, ask on a diff over the cap
// and a first push, and fail open. Temporary git repos with a bare remote; the fake keys are built at run time so
// this file holds none of them literally. The pure rules (diff parsing, line rules, the question, the test-fake
// allowlist, the gitleaks findings filter) are in secretScanRules.test.ts, in the unit pool.
//
// Speed: the base repo (fixtures/gitTemplate.ts copyRepo) and its bare remotes are built once per worker and copied
// per test, so a test spends two git calls (add, commit) on setup instead of eight.
// Last describe: the fixture this file stands on, copyRepoWithOrigin with spec.extraBranch (TEST-HYGIENE-BUGS-1), here
// so the E2E ratchet (e2eFiles.baseline.json) gets no new file for two git checks.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DEADLINE_MS, isQuietFile, isTestFake, matchLine, question, safeTestPrefix, scanPush, scanRange, sortLines,
} from '../../../../plugin/scripts/orchestrator/lib/secretScan';
import { cleanGitEnv, copyRepo, copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';

// Fake keys in the providers' formats, joined at run time.
const AWS = ['AK', 'IA', 'QX7TFAKE', 'KEY4PUSH'].join('');
const GH = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const STRIPE = ['sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join('');
const PEM = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
const GENERIC_VALUE = 'q8Zr2Lm9Xw4Tb7Kd1Vn6';
const JWT = ['ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'Jyb2xlIjoic2VydmljZV9yb2xlIn0', '.', 'Q2hhbmdlTWVOb3RBUmVhbFNpZw'].join('');
const DB_URI = ['postgres://app', ':', 'Zq8rT2', 'wLm9vX', '@db.internal:5432/app'].join('');

const hasGitleaks = spawnSync('gitleaks', ['version'], { stdio: 'ignore', env: cleanGitEnv() }).status === 0;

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

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', env: cleanGitEnv() });

/**
 * Two bare remotes built once per worker with a real `git init --bare`: one with the base commit pushed to main, one
 * empty (for a first push). Each test copies one; a real bare remote keeps git's own rules for it (e.g. deleting a
 * branch that is not its HEAD), which a .git folder copied and marked bare does not.
 */
let remotes: { full: string; empty: string; sha: string } | undefined;
function bareRemotes() {
  if (!remotes) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secret-base-'));
    temporary.push(dir);
    const full = path.join(dir, 'full.git');
    const empty = path.join(dir, 'empty.git');
    const seed = path.join(dir, 'seed');
    g(dir, 'init', '-q', '--bare', full);
    g(dir, 'init', '-q', '--bare', empty);
    copyRepo(seed);
    g(seed, 'push', '-q', full, 'main');
    remotes = { full, empty, sha: g(seed, 'rev-parse', 'HEAD').toString().trim() };
  }
  return remotes;
}

/** A repo with a bare remote, one pushed commit, and `files` committed on top (not pushed). */
function repo(files: Record<string, string>, { push = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secret-'));
  temporary.push(dir);
  const remote = path.join(dir, 'remote.git');
  const work = path.join(dir, 'work');
  // The base commit holds README.md "start\n" (the template's default). With push, the remote has it and
  // origin/main points at it, as after `git push`; without, the remote is empty and origin is set but never fetched.
  // The remote section and the tracking ref are written as files (0 spawns), the same as `remote add` and a push write.
  const b = bareRemotes();
  copyRepo(work);
  fs.cpSync(push ? b.full : b.empty, remote, { recursive: true });
  fs.appendFileSync(
    path.join(work, '.git', 'config'),
    `[remote "origin"]\n\turl = "${remote.replace(/\\/g, '/')}"\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
  );
  if (push) {
    fs.mkdirSync(path.join(work, '.git', 'refs', 'remotes', 'origin'), { recursive: true });
    fs.writeFileSync(path.join(work, '.git', 'refs', 'remotes', 'origin', 'main'), `${b.sha}\n`);
  }
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), text);
  }
  g(work, 'add', '.');
  // The orchestrator's own commit: one without the trailer is external, and the hook asks about that too.
  g(work, 'commit', '-q', '-m', 'more', '-m', 'Queue: orchestrator');
  return { work, remote, g };
}

/** Gives an environment name back as it was: removed when it was unset (assigning undefined would store "undefined"). */
function restoreEnv(name: string, prev: string | undefined) {
  if (prev === undefined) delete process.env[name];
  else process.env[name] = prev;
}

// The built-in scanner for every test here, set before the tests and given back after the file, never at collect time
// (TEST-HYGIENE-BUGS-1, audit 18.12 1.3).
const SCANNER_BEFORE = process.env.QUEUE_SECRET_SCANNER;
beforeAll(() => {
  process.env.QUEUE_SECRET_SCANNER = 'builtin';
});
afterAll(() => restoreEnv('QUEUE_SECRET_SCANNER', SCANNER_BEFORE));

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
    const net = execFileSync('git', ['diff', 'origin/main..main'], { cwd: r.work, encoding: 'utf8', env: cleanGitEnv() });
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
  it('HF2-PUSH A1: a push from a source to a branch with no local ref scans the source (sha:refs/heads/batch/x)', () => {
    const r = repo({ 'src/config.ts': `key = "${AWS}"\n` });
    const sha = r.g(r.work, 'rev-parse', 'HEAD').toString().trim();
    // No local batch/x: without the source the scan cannot read what the push sends.
    expect(scanPush({ cwd: r.work, remote: 'origin', branch: 'batch/x' })?.incomplete).toMatch(/cannot read/);
    const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'batch/x', source: sha });
    expect(out?.hits.map((h) => h.file)).toEqual(['src/config.ts']);
    expect(out?.incomplete).toBeUndefined();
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
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', r.work, ...a], { encoding: 'utf8', env: cleanGitEnv() });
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
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', r.work, ...a], { encoding: 'utf8', env: cleanGitEnv() });
    fs.writeFileSync(path.join(r.work, 'big.ts'), `${'y'.repeat(5000)}\n`);
    git('add', 'big.ts');
    git('commit', '-qm', 'big');
    git('rm', '-q', 'big.ts');
    git('commit', '-qm', 'gone');
    const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main', setup: { maxBytes: 3000 } });
    expect(out?.incomplete).toMatch(/net result/);
    expect(question(out)).toMatch(/net result/);
  });
  it('PUSH-WORD-HOLD-1: a range over maxBytes goes to gitleaks as a whole; without gitleaks it is unfinished as before', () => {
    const r = repo({ 'src/config.ts': `${'x'.repeat(5000)}\nkey = "${AWS}"\n` });
    const asked: string[] = [];
    const scan = (found: { hits: object[]; testFakes: object[] } | null) =>
      scanPush({
        cwd: r.work,
        remote: 'origin',
        branch: 'main',
        setup: { maxBytes: 1000 },
        leaksOf: (_cwd: string, range: string) => {
          asked.push(range);
          return found;
        },
      });
    const hit = { file: 'src/config.ts', line: 2, rule: 'aws-access-token', commit: 'abc1234' };
    expect(scan({ hits: [hit], testFakes: [] })).toEqual({ scanner: 'gitleaks', hits: [hit] });
    expect(asked).toEqual([expect.stringMatching(/^\S*origin\/main\.\.\S*main$/)]);
    expect(question(scan({ hits: [], testFakes: [] }))).toBeNull();
    // Not on PATH, too slow or failed: null, and the check is unfinished as it was.
    expect(scan(null)).toMatchObject({ hits: [], incomplete: expect.stringMatching(/too large/) });
    expect(question(scan(null))).toMatch(/did not finish.*install gitleaks/);
  });
  // skip-ok: gitleaks is an optional tool, not on every machine
  it.skipIf(!hasGitleaks)('PUSH-WORD-HOLD-1: the real gitleaks reads every commit of a range over maxBytes, a deleted key too', () => {
    const r = repo({ 'deploy/id_key': `${PEM}\n${'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun'.repeat(4)}\n-----END RSA PRIVATE KEY-----\n`, 'big.ts': `${'y '.repeat(3000)}\n` });
    fs.rmSync(path.join(r.work, 'deploy/id_key'));
    r.g(r.work, 'commit', '-q', '-am', 'gone');
    const prev = process.env.QUEUE_SECRET_SCANNER;
    delete process.env.QUEUE_SECRET_SCANNER;
    try {
      const t0 = Date.now();
      const out = scanPush({ cwd: r.work, remote: 'origin', branch: 'main', setup: { maxBytes: 1000, timeoutMs: 15000 } });
      if (out?.scanner !== 'gitleaks') {
        // Only a machine so loaded that the whole deadline went by may end here, and never as a clean scan.
        expect(Date.now() - t0).toBeGreaterThanOrEqual(DEADLINE_MS - 500);
        expect(out?.incomplete).toBeTruthy();
        return;
      }
      expect(out.incomplete).toBeUndefined();
      expect(out.hits).toEqual([expect.objectContaining({ file: 'deploy/id_key', commit: expect.stringMatching(/^[0-9a-f]{7}$/) })]);
    } finally {
      restoreEnv('QUEUE_SECRET_SCANNER', prev);
    }
  }, 30_000);
  it('a folder that is not a repo gives the same question, not a silent pass', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secret-norepo-'));
    temporary.push(dir);
    expect(question(scanPush({ cwd: dir, remote: 'origin', branch: 'main' }))).toMatch(/did not finish/);
  });
  // skip-ok: gitleaks is an optional tool, not on every machine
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
      restoreEnv('QUEUE_SECRET_SCANNER', prev);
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
  // A 4000-char line of `token=a<<<<<<<` repeated, built at run time: every generic match is rejected (no digit) and
  // its value runs to the end of the line, where the old `<.*>` placeholder part was quadratic on the many `<`.
  const unit = `token=a${'<'.repeat(7)}`;
  const slowLine = unit.repeat(Math.ceil(4000 / unit.length)).slice(0, 4000);
  it('200 slow lines finish inside the deadline or are marked incomplete; sortLines checks it per line (round 6 M1)', () => {
    const r = repo({ 'src/many.ts': `${Array(200).fill(slowLine).join('\n')}\n` });
    const t0 = Date.now();
    const out = scanRange({ cwd: r.work, from: 'origin/main', to: 'main', testPrefix: 'fake-' });
    // TSTL-5: wall time on purpose, the claim is "does not wait past its own wall-clock deadline". It must catch a scan
    // that stops checking the deadline per line (the quadratic placeholder match then runs for minutes). Margin: about
    // 1.4 s on a calm machine (git repo included), the limit 7 s is over twice that.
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
  // skip-ok: gitleaks is an optional tool, not on every machine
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
      restoreEnv('QUEUE_SECRET_SCANNER', prev);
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
    // The controls and owner-mode questions have their own tests (controlsFlow, redteam/approvalAsk). Mode threshold with
    // minTasks 0 has no question of its own, so what asks here is the secret or the deploy command.
    fs.writeFileSync(configFile, JSON.stringify({ ...config, push: { controlsWarning: false, mode: 'threshold', ...(config as { push?: object }).push } }));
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
    // A subagent never pushes the base branch: it is denied before the scan, so no scan question for it. A subagent
    // sends agent_id with its agent_type (a main session started with --agent has only agent_type, and is asked as the main session).
    const sub = run(r.work, quiet, { agent_type: 'general-purpose', agent_id: 'a1', tool_input: { command: 'git push origin main' } });
    expect(sub?.decision).toBe('deny');
    expect(sub?.reason).toContain('does not push baseBranch');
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

// Moved from redteam/secretAtReceive-cli.test.ts (REDTEAM-SLIM-1), which built a whole project per permutation: the scan
// receive runs on a track's commits (cli/merge/receiveChecks.mjs receiveSecretScan: scanRange from the base to the branch,
// with secretScan.testPrefix) and the lines receive prints for it (secretScanLines). The end-to-end stop (receive opens
// secret-found, merge refuses) stays in that file.
describe('the scan at receive: the permutations and receive\'s lines (secretScan.atReceive)', () => {
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs');
  const atReceive = (work: string, extra: Record<string, unknown> = {}) =>
    scanRange({ cwd: work, from: 'origin/main', to: 'main', testPrefix: 'fake-', ...extra });

  it('a hit: file:line and the rule, never the value, in the scan and in the SECRET line', async () => {
    const { secretScanLines } = await load();
    const r = repo({ 'lib/client.ts': `export const token = '${GH}';\n` });
    const out = atReceive(r.work);
    expect(out?.hits).toMatchObject([{ file: 'lib/client.ts', line: 1, rule: 'github-token' }]);
    expect(JSON.stringify(out)).not.toContain(GH);
    const lines = secretScanLines('A', out);
    expect(lines.join('\n')).toMatch(/^SECRET: .*lib\/client\.ts:1 \(github-token\)/m);
    expect(lines.join('\n')).toContain('--allow-secret');
    expect(lines.join('\n')).not.toContain(GH);
  });

  it('a fix round that takes the key out of the branch history: the next scan finds nothing', async () => {
    const { secretScanLines } = await load();
    const r = repo({ 'lib/client.ts': `export const token = '${GH}';\n` });
    fs.writeFileSync(path.join(r.work, 'lib', 'client.ts'), 'export const token = process.env.API_TOKEN;\n');
    r.g(r.work, 'add', '--', 'lib/client.ts');
    r.g(r.work, 'commit', '-q', '--amend', '-m', 'more');
    const out = atReceive(r.work);
    expect(out?.hits).toEqual([]);
    expect(secretScanLines('A', out)).toEqual([]);
  });

  it('test and fixture files get the push check\'s exceptions: a generic name = value there is quiet, elsewhere a hit', () => {
    const line = `const API_KEY = '${GENERIC_VALUE}';\n`;
    expect(atReceive(repo({ 'lib/__tests__/client.test.ts': line }).work)?.hits).toEqual([]);
    expect(atReceive(repo({ 'lib/config.ts': line }).work)?.hits).toMatchObject([{ file: 'lib/config.ts', line: 1, rule: 'generic-secret' }]);
  });

  it('a fake- value in a test path passes, named, never silent; testPrefix "" turns that off (IN-11)', async () => {
    const { secretScanLines } = await load();
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const FAKE_JWT = [b64({ alg: 'HS256' }), b64({ sub: 'fake-user' }), 'c2lnLW5vdC1yZWFs__--'].join('.');
    const r = repo({ 'lib/__tests__/client.test.ts': `const token = 'fake-${FAKE_JWT}';\n` });
    const on = secretScanLines('A', atReceive(r.work)).join('\n');
    expect(on).toContain('SECRET (test fake, allowed): lib/__tests__/client.test.ts:1 (jwt)');
    expect(on).toMatch(/1 test fake\(s\) allowed/);
    expect(on).not.toMatch(/SECRET: /);
    expect(on).not.toContain(FAKE_JWT);
    const off = secretScanLines('A', atReceive(r.work, { testPrefix: '' })).join('\n');
    expect(off).toMatch(/^SECRET: .*lib\/__tests__\/client\.test\.ts:1 \(jwt\)/m);
    expect(off).not.toMatch(/test fake/);
  });

  it('an incomplete scan warns and blocks nothing; no scan (atReceive off) prints nothing', async () => {
    const { secretScanLines } = await load();
    const r = repo({ 'lib/client.ts': `export const token = '${GH}';\n` });
    const big = atReceive(r.work, { setup: { maxBytes: 10 } });
    expect(big?.incomplete).toBeTruthy();
    const lines = secretScanLines('A', big).join('\n');
    expect(lines).toMatch(/secret scan at receive did not finish/i);
    expect(lines).not.toMatch(/^SECRET: /m);
    expect(secretScanLines('A', null)).toEqual([]);
  });
});

// TEST-HYGIENE-BUGS-1 (audit 18.12 part 1.7): copyRepoWithOrigin took spec.extraBranch into its cache key but never
// made the branch, so a test that asked for it got a repo without it. Locks: the extra branch is in the copy with its
// own commit on top of the base branch, the base branch stays checked out with its own files, and origin has only the
// base branch (the extra one is local, not pushed).
describe('fixtures/gitTemplate copyRepoWithOrigin: spec.extraBranch', () => {
  const made: string[] = [];
  afterAll(() => {
    for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, windowsHide: true }).trim();
  const base = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-git-tpl-test-'));
    made.push(d);
    return d;
  };

  it('makes the extra branch in the copy with its own commit; the base branch stays checked out and origin has only the base', () => {
    const b = base();
    const repo = path.join(b, 'repo');
    const origin = path.join(b, 'origin');
    copyRepoWithOrigin(repo, origin, {
      branch: 'main',
      files: { 'README.md': 'start\n' },
      message: 'start',
      extraBranch: { name: 'queue/X', files: { 'x.txt': 'x\n' }, message: 'work on X' },
    });
    expect(git(repo, 'branch', '--list', '--format=%(refname:short)').split('\n').sort()).toEqual(['main', 'queue/X']);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(repo, 'log', '-1', '--format=%s', 'queue/X')).toBe('work on X');
    expect(git(repo, 'rev-parse', 'queue/X~1')).toBe(git(repo, 'rev-parse', 'main'));
    expect(git(repo, 'show', 'queue/X:x.txt')).toBe('x');
    expect(fs.existsSync(path.join(repo, 'x.txt')), 'the base branch is checked out, without the extra file').toBe(false);
    expect(git(origin, 'branch', '--list', '--format=%(refname:short)')).toBe('main');
  });

  it('without extraBranch the copy has only the base branch (unchanged)', () => {
    const b = base();
    const repo = path.join(b, 'repo');
    copyRepoWithOrigin(repo, path.join(b, 'origin'), { branch: 'main', files: { 'README.md': 'plain\n' }, message: 'start' });
    expect(git(repo, 'branch', '--list', '--format=%(refname:short)')).toBe('main');
  });
});
