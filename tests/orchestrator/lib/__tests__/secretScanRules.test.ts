// =============================================================
// secretScanRules.test.ts: the pure rules of the secret precheck (lib/secretScan.js), no git and no process.
//
// Why: diff parsing, the line rules, the question text, the test-fake allowlist and the gitleaks findings filter are
// all decisions on in-memory input. They run here in the unit pool; secretScan.test.ts keeps the tests that need a
// temporary repo, gitleaks or the push hook. The fake keys are built at run time so this file holds none of them
// literally.
// =============================================================
import { describe, expect, it } from 'vitest';

import {
  addedLines, gitleaksFindings, isEnvFile, isQuietFile, isTestFake, isTestPath, matchLine, question, safeTestPrefix, sortLines,
} from '../../../../plugin/scripts/orchestrator/lib/secretScan';

// TSTL-5: the speed caps below are on pure computation, so they count the CPU time of this thread, not wall time (a busy
// machine stretched wall time past 50 ms without any code change). Node 20 has no threadCpuUsage: the smaller of the
// process CPU time and the wall time is still an upper bound of this thread's time, so the cap never gets looser.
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

// Fake keys in the providers' formats, joined at run time.
const AWS = ['AK', 'IA', 'QX7TFAKE', 'KEY4PUSH'].join('');
const GH = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const STRIPE = ['sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join('');
const XAI = ['xa', 'i-', 'a1B2c3D4e5F6g7H8i9J0'.repeat(4)].join('');
const PEM = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
const GENERIC_VALUE = 'q8Zr2Lm9Xw4Tb7Kd1Vn6';
const JWT = ['ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'Jyb2xlIjoic2VydmljZV9yb2xlIn0', '.', 'Q2hhbmdlTWVOb3RBUmVhbFNpZw'].join('');
const SB_SECRET = ['sb_', 'secret_', 'a1B2c3D4e5F6g7H8i9J0kL'].join('');
const DB_URI = ['postgres://app', ':', 'Zq8rT2', 'wLm9vX', '@db.internal:5432/app'].join('');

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

describe('sortLines', () => {
  const at = (text: string, file = 'src/config.ts') => sortLines([{ file, line: 7, text }]).hits;
  it('finds the provider formats and a private key header', () => {
    expect(at(`const k = "${AWS}";`)).toEqual([{ file: 'src/config.ts', line: 7, rule: 'aws-access-key' }]);
    expect(at(`token: ${GH}`)[0].rule).toBe('github-token');
    expect(at(`STRIPE=${STRIPE}`)[0].rule).toBe('stripe-live-key');
    expect(at(`run failed: ${XAI} was refused`)[0].rule).toBe('xai-key');
    expect(at('the xai-security team and @xai-official/grok')).toEqual([]);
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

describe('sortLines: JWTs, cloud keys, URI credentials and .env files (M4)', () => {
  const at = (text: string, file = 'src/config.ts') => sortLines([{ file, line: 3, text }]).hits;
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

describe('test fakes (IN-11): the fixed prefix under test paths is let through at receive, and named', () => {
  // A fake JWT carries the prefix in its payload too (review M2), e.g. a sub of fake-user. Built at run time.
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  // The signature is no readable text: gitleaks also reports a readable base64 part decoded, a value that is not on the
  // line, so that finding would stop (the safe side).
  const jwtFor = (sub: string) => [b64({ alg: 'HS256' }), b64({ sub }), 'c2lnLW5vdC1yZWFs__--'].join('.');
  const FAKE_JWT = jwtFor('fake-user');
  const FAKE = `fake-${FAKE_JWT}`;
  const line = (v: string) => `export const token = "${v}";\n`;
  it('test paths: __tests__/, tests/, test/, fixtures/ folders and *.test.* / *.spec.* files', () => {
    for (const f of ['a/__tests__/x.ts', 'tests/x.ts', 'test/x.py', 'lib/fixtures/x.json', 'src/x.test.ts', 'src/x.spec.js'])
      expect(isTestPath(f), f).toBe(true);
    for (const f of ['src/x.ts', 'testing/x.ts', 'src/contest/x.ts', 'docs/test.md', 'src/latest.ts']) expect(isTestPath(f), f).toBe(false);
  });
  it('isTestFake: the token must start with the prefix (not merely contain it), any configured prefix works', () => {
    expect(isTestFake('tests/a.ts', line(FAKE), FAKE_JWT, 'fake-')).toBe(true);
    expect(isTestFake('tests/a.ts', line(`notfake-${JWT}`), JWT, 'fake-')).toBe(false);
    expect(isTestFake('tests/a.ts', line(`dummy_${jwtFor('dummy_user')}`), jwtFor('dummy_user'), 'dummy_')).toBe(true);
    expect(isTestFake('tests/a.ts', line(FAKE), JWT, 'dummy_')).toBe(false);
    expect(isTestFake('tests/a.ts', line(FAKE), JWT, 42 as unknown as string)).toBe(false);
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
  it('a line over 4000 chars is never a fake and is judged fast (round 5 L1)', () => {
    // A long eyJeyJ... run, built at run time, after a fake JWT: the JWT search was quadratic on such a line.
    const text = `t("${FAKE}", "${'eyJ'.repeat(80_000)}");`;
    const ms = cpuMs(() => expect(isTestFake('tests/a.ts', text, FAKE_JWT, 'fake-')).toBe(false));
    expect(ms).toBeLessThan(1000);
    // A short line with the same fake still passes.
    expect(isTestFake('tests/a.ts', line(FAKE), FAKE_JWT, 'fake-')).toBe(true);
  });
  // A 4000-char line of `token=a<<<<<<<` repeated, built at run time: every generic match is rejected (no digit) and
  // its value runs to the end of the line, where the old `<.*>` placeholder part was quadratic on the many `<`.
  const unit = `token=a${'<'.repeat(7)}`;
  const slowLine = unit.repeat(Math.ceil(4000 / unit.length)).slice(0, 4000);
  it('many rejected generic matches on a line are judged fast and fail closed (round 6 M1)', () => {
    const ms = cpuMs(() => {
      // Past the retry cap the line counts as a hit, never as clean.
      expect(matchLine(slowLine, 'src/a.ts')).toBe('generic-secret');
      expect(isTestFake('src/auth.test.config.js', `x=fake-abc ${slowLine.slice(0, 3980)}`, 'fake-abc', 'fake-')).toBe(false);
    });
    expect(ms).toBeLessThan(50);
    // A few rejected words before a real value still find it, and a lone placeholder in angle brackets is still one.
    expect(matchLine(`token=<your-token-here> password=${GENERIC_VALUE}`, 'src/a.ts')).toBe('generic-secret');
    expect(matchLine('api_key=<insert-your-key1-here>', 'src/a.ts')).toBe(null);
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
});
