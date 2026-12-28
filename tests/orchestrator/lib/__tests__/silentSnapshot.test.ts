// =============================================================
// silentSnapshot.test.ts: the evidence snapshot written when a track turns SILENT (lib/silentSnapshot.js, roadmap 0y Y4).
//
// Why: a SILENT track is looked at long after it hung, and by then the evidence (what the agent did last, the
// background job it waited on, the process that hung) is gone. The snapshot keeps it in one local, capped file. The
// rules tested here: redaction BEFORE writing (key/token/password arguments, env assignments, URL credentials, inline
// scripts dropped when unsure), the transcript tail, the background jobs that never reported back, the process filter,
// the size cap, one file per silence and the retention. Then queue.mjs show end to end against a temporary repo.
// All values are harmless fakes.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const S = require('../../../../plugin/scripts/orchestrator/lib/silentSnapshot');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
  // The real path, as git gives the worktree (macOS: /private/var, not the link /var).
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temporary.push(d);
  return d;
};

const R = '[redacted]';

describe('redaction before writing (harmless fake values)', () => {
  it('a flag named like a key, token, secret or password loses its value, joined or as the next argument', () => {
    expect(S.redactCommand('node tool.mjs --token=FAKE_VALUE_123 --out dist')).toBe(`node tool.mjs --token=${R} --out dist`);
    expect(S.redactCommand('cli login --password not-a-real-pass --user tester')).toBe(`cli login --password ${R} --user tester`);
    expect(S.redactCommand('cli --api-key FAKEKEY --client-secret=FAKE2')).toBe(`cli --api-key ${R} --client-secret=${R}`);
  });

  it('an env assignment keeps its name and loses its value', () => {
    expect(S.redactCommand('MY_SETTING=fake-value node run.mjs')).toBe(`MY_SETTING=${R} node run.mjs`);
    expect(S.redactCommand('env A=1 B=two node x.js')).toBe(`env A=${R} B=${R} node x.js`);
  });

  it('a URL loses its user info and its query string, the host and path stay', () => {
    expect(S.redactCommand('git clone https://someone:fakepass@example.invalid/repo.git')).toBe(
      `git clone https://${R}@example.invalid/repo.git`,
    );
    expect(S.redactCommand('curl https://example.invalid/api?k=fake&x=1')).toBe(`curl https://example.invalid/api?${R}`);
  });

  it('an inline script (-e, -c, -Command, --eval) is dropped whole: unsure means drop', () => {
    expect(S.redactCommand('node -e "console.log(1)"')).toBe(`node -e ${R}`);
    expect(S.redactCommand('bash -c "echo hello"')).toBe(`bash -c ${R}`);
    expect(S.redactCommand('powershell -NoProfile -Command "Get-Date"')).toBe(`powershell -NoProfile -Command ${R}`);
  });

  it('a long token-like argument is dropped; paths, words and short ids stay', () => {
    const fake = 'fake1fake2fake3fake4fake5fake6fake7';
    expect(S.redactCommand(`tool ${fake}`)).toBe(`tool ${R}`);
    expect(S.redactCommand('node C:/work/tree/plugin/scripts/orchestrator/queue.mjs show --full')).toBe(
      'node C:/work/tree/plugin/scripts/orchestrator/queue.mjs show --full',
    );
    expect(S.redactCommand('git log -1 --format=%ct refs/heads/queue/A')).toBe('git log -1 --format=%ct refs/heads/queue/A');
  });

  it('the short password flags of the tools that take one lose their value too (lib/commandSecrets.js, shared)', () => {
    expect(S.redactCommand('sshpass -p fakepw7 ssh host')).toBe(`sshpass -p ${R} ssh host`);
    expect(S.redactCommand('mysql -u tester -pfakepw7 db')).toBe(`mysql -u tester -p${R} db`);
    expect(S.redactCommand('redis-cli -a fakepw7 ping')).toBe(`redis-cli -a ${R} ping`);
    expect(S.redactCommand('mkdir -p build')).toBe('mkdir -p build');
  });

  it('a secret in a JSON body is gone, in a command, attached to its flag and in free text', () => {
    for (const c of [
      `curl -d '{"password":"fake-value-1"}' https://example.invalid`,
      `curl -d'{"password": "fake-value-1"}' https://example.invalid`,
      `curl --data='{"user":"a","api_key":"fake-value-1"}' https://example.invalid`,
      'curl -d "{\\"password\\":\\"fake-value-1\\"}" https://example.invalid',
    ]) {
      expect(S.redactCommand(c), c).not.toContain('fake-value-1');
      expect(S.redactText(c), c).not.toContain('fake-value-1');
    }
    expect(S.redactText(JSON.stringify({ body: JSON.stringify({ token: 'fake-value-1 x' }), a: 'kept' }))).not.toContain('fake-value-1');
    expect(S.redactText('{"password":"fake \\" fake-value-1","a":"kept"}')).toBe(`{"password":${R},"a":"kept"}`);
  });

  it('the password of a user pair is gone behind every form of the option', () => {
    for (const c of ['curl -su t:fake-value-1 x', 'curl -sSu t:fake-value-1 x', 'curl -sut:fake-value-1 x', 'curl -U t:fake-value-1 x', 'curl --proxy-user t:fake-value-1 x', 'curl --proxy-user=t:fake-value-1 x'])
      expect(S.redactCommand(c), c).toMatch(/t:\[redacted\] x$/);
    // A name with a space, as a Windows domain login has.
    for (const c of ['curl -u "DOM t:fake-value-1" x', 'curl -u"DOM t:fake-value-1" x', "curl --user='DOM t:fake-value-1' x"]) {
      expect(S.redactCommand(c), c).toMatch(/DOM t:\[redacted\] x$/);
    }
    // An option with a u before a colon loses its value too (it only hides more); another option keeps it.
    expect(S.redactCommand('tool -output:dist -format:json')).toBe(`tool -output:${R} -format:json`);
  });

  it('an unquoted pair with a secret name loses its value, also with a dotted name or behind an option', () => {
    expect(S.redactCommand('helm upgrade x --set db.password=fake-value-1 -f a.yaml')).toBe(`helm upgrade x --set db.password=${R} -f a.yaml`);
    expect(S.redactCommand('helm upgrade x --set=a.b=1,db.password=fake-value-1')).toBe(`helm upgrade x --set=a.b=1,db.password=${R}`);
    expect(S.redactCommand('helm upgrade x --set image.tag=v2')).toBe('helm upgrade x --set image.tag=v2');
  });

  it('a key that goes on after its secret name, has an index or uses a colon loses its value too', () => {
    for (const key of ['auth.token.value', 'password.main', 'secrets[0]', 'secrets[0].value', 'a.secrets[0]', 'secrets["a"]'])
      for (const c of [`tool ${key}=fake-value-1 x`, `tool --set ${key}=fake-value-1 x`, `tool --set=${key}=fake-value-1 x`, `tool --set a=1,${key}=fake-value-1 x`]) {
        expect(S.redactCommand(c), c).not.toContain('fake-value-1');
        expect(S.redactCommand(c), c).toMatch(/ x$/);
        expect(S.redactText(c), c).not.toContain('fake-value-1');
      }
    for (const c of ['tool password:fake-value-1 x', 'tool db.password:fake-value-1 x', 'tool secrets[0]:fake-value-1 x']) expect(S.redactCommand(c), c).toMatch(/:\[redacted\] x$/);
    expect(S.redactText('{"token.value": "fake-value-1", "a": "kept"}')).toBe(`{"token.value": ${R}, "a": "kept"}`);
    // No pair with a secret name: kept.
    for (const c of ['tool image.tag=v2 image:v2', 'tool C:\\keys\\a.pem src/auth.ts:12 auth.example.com:443', 'curl https://example.invalid/auth/a']) expect(S.redactCommand(c), c).toBe(c);
    for (const t of ['see src/token.ts:12 for it', 'It read the token. Then: done']) expect(S.redactText(t), t).toBe(t);
  });

  it.each([
    // [the command, what is left of it]; null: only that the value is gone and the last word stays.
    ['helm x --set "secrets[0].value=fake-value-1" x', `helm x --set ${R} x`],
    ["helm x --set 'secrets[0].value=fake-value-1' x", `helm x --set ${R} x`],
    ['helm x --set secrets[0].value=fake-value-1 x', `helm x --set secrets[0].value=${R} x`],
    ['helm x --set="a.token.value=fake-value-1" x', `helm x --set=${R} x`],
    ['helm x --set=a.token.value=fake-value-1 x', `helm x --set=a.token.value=${R} x`],
    [`curl -d '{"auth.token.value":"fake-value-1"}' x`, `curl -d ${R} x`],
    [`curl -d'{"auth.token.value": "fake-value-1"}' x`, `curl -d${R} x`],
    ['curl -d "{\\"auth.token.value\\":\\"fake-value-1\\"}" x', null],
    ['tool "secrets[a b].value=fake-value-1" x', `tool ${R} x`],
    [`tool 'secrets["a b"]=fake-value-1' x`, `tool ${R} x`],
    ['tool secrets["a b"]=fake-value-1 x', `tool ${R} x`],
    ['tool secrets[a b]=fake-value-1 x', `tool secrets[a b]=${R} x`],
    ['tool "token/main=fake-value-1" x', `tool ${R} x`],
    ['tool token/main=fake-value-1 x', `tool token/main=${R} x`],
    ['tool --secrets[0]=fake-value-1 x', `tool --secrets[0]=${R} x`],
    ['tool "--secrets[0]=fake-value-1" x', `tool ${R} x`],
    ['tool --secrets["a b"]=fake-value-1 x', `tool --secrets["a b"]=${R} x`],
    ['tool --token/main=fake-value-1 x', `tool --token/main=${R} x`],
    ['java -Dapp.secrets[0]=fake-value-1 x', `java -Dapp.secrets[0]=${R} x`],
    ['java "-Dapp.secrets[0]=fake-value-1" x', `java ${R} x`],
    ['Connect-It -Password:fake-value-1 x', `Connect-It -Password:${R} x`],
    ['Connect-It -Password:"fake-value-1 b" x', `Connect-It -Password:${R} x`],
    ['Connect-It "-Password:fake-value-1" x', `Connect-It ${R} x`],
    ['Connect-It -Password: fake-value-1 x', `Connect-It -Password: ${R} x`],
  ])('every shape of a key with a secret name loses its value: %s', (c, left) => {
    if (left) expect(S.redactCommand(c)).toBe(left);
    expect(S.redactCommand(c)).not.toContain('fake-value-1');
    expect(S.redactCommand(c)).toMatch(/ x$/);
    expect(S.redactText(c)).not.toContain('fake-value-1');
  });

  it.each([
    // The value is the next argument, also behind a lone sign or a scheme word.
    ['curl -H X-Api-Key: fake-value-1 x', `curl -H X-Api-Key: ${R} x`],
    ['curl -H Authorization: Basic fake-value-1 x', `curl -H Authorization: ${R} ${R} x`],
    ['curl -H Authorization: Custom fake-value-1 x', `curl -H Authorization: ${R} ${R} x`],
    ['curl -H Authorization:Basic fake-value-1 x', `curl -H Authorization:${R} ${R} x`],
    ['curl -H Authorization:Custom fake-value-1 x', `curl -H Authorization:${R} ${R} x`],
    ['curl -HAuthorization: Basic fake-value-1 x', `curl -HAuthorization: ${R} ${R} x`],
    ['curl -HAuthorization:Basic fake-value-1 x', `curl -HAuthorization:${R} ${R} x`],
    ['curl -H "Authorization: Basic" fake-value-1 x', `curl -H ${R} ${R} x`],
    ['tool --authorization=Basic fake-value-1 x', `tool --authorization=${R} ${R} x`],
    ['tool password: fake-value-1 x', `tool password: ${R} x`],
    ['tool "password:" fake-value-1 x', null],
    ['tool token= fake-value-1 x', `tool token=${R} ${R} x`],
    ['tool a.token= fake-value-1 x', `tool a.token= ${R} x`],
    ['tool token =fake-value-1 x', `tool token ${R} x`],
    ['tool --token = fake-value-1 x', `tool --token = ${R} x`],
    ['$password = "fake-value-1" x', `$password = ${R} x`],
    ['$password="fake-value-1" x', `${R} x`],
    ['$h["token"] = "fake-value-1" x', `$h["token"] = ${R} x`],
    ['$h["token"]="fake-value-1" x', `${R} x`],
    ['irm -Headers @{Authorization = "Basic fake-value-1"} x', `irm -Headers @{Authorization = ${R} x`],
    ['irm -Headers @{ "X-Api-Key" = "fake-value-1" } x', `irm -Headers @{ "X-Api-Key" = ${R} } x`],
    // An option with an attached value that is no plain pair.
    ['curl -xhttp://u:fake-value-1@proxy:8080 x', `curl -xhttp://${R}@proxy:8080 x`],
    ['tool --set=a=https://u:fake-value-1@h.invalid x', `tool --set=a=https://${R}@h.invalid x`],
    ['tool a.url=https://u:fake-value-1@h.invalid x', `tool a.url=https://${R}@h.invalid x`],
    ['tool --set=url=https://u:fake-value-1@h.invalid,token=fake-value-1 x', `tool --set=url=https://${R}@h.invalid,token=${R} x`],
    ['cc -Wl,token=fake-value-1 x', `cc -Wl,token=${R} x`],
  ])('a value in the next argument, or attached to an option, is gone: %s', (c, left) => {
    if (left) expect(S.redactCommand(c)).toBe(left);
    expect(S.redactCommand(c)).not.toContain('fake-value-1');
    expect(S.redactCommand(c)).toMatch(/ x$/);
  });

  it('an inline script right after a name with no value is dropped whole', () => {
    expect(S.redactCommand('TOKEN= bash --token -c "echo fake-value-1"')).toBe(`TOKEN=${R} ${R} --token -c ${R}`);
  });

  it('free text hides the value of an indexed PowerShell name too', () => {
    for (const t of ['$h["token"] = "fake-value-1"', '$password = "fake-value-1"', 'X-Api-Key: fake-value-1']) expect(S.redactText(t), t).not.toContain('fake-value-1');
  });

  it.each(['ssh auth.example.com:443', 'ssh "auth.example.com:443"', 'code -g src/auth.ts:12', 'code "src/auth.ts:12"', 'tool -format:json --list[0]=a -p8080:80', 'curl "https://example.invalid/auth/a"'])(
    'a host, a place in a file and other options stay readable: %s',
    (c) => expect(S.redactCommand(c)).toBe(c),
  );

  it('free text (the transcript tail) gets the same treatment', () => {
    const t = S.redactText('set password=not-a-real-pass then Authorization: Bearer FAKE_BEARER and https://u:p@example.invalid/x');
    expect(t).not.toContain('not-a-real-pass');
    expect(t).not.toContain('FAKE_BEARER');
    expect(t).not.toContain('u:p@');
    expect(t).toContain('example.invalid/x');
  });
});

/** A transcript row as JSON text. */
const row = (o: object) => JSON.stringify({ timestamp: '2026-11-20T03:00:00.000Z', ...o });
const use = (id: string, name: string, input: object) =>
  row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, text: string) =>
  row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const said = (text: string) => row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const user = (text: string) => row({ type: 'user', message: { role: 'user', content: text } });

const TRANSCRIPT = [
  user('the mission'),
  said('Starting the tests in the background.'),
  use('tu1', 'Bash', { command: 'npm test', run_in_background: true }),
  result('tu1', 'Command running in background with ID: job1. Output is being written to: out1'),
  use('tu2', 'Bash', { command: 'node build.mjs --token=FAKE_VALUE_123', run_in_background: true }),
  result('tu2', 'Command running in background with ID: job2. Output is being written to: out2'),
  use('tu3', 'Read', { file_path: 'lib/a.js' }),
  result('tu3', 'file text'),
  user('<task-notification>\n<task-id>job1</task-id>\n<status>completed</status>\n</task-notification>'),
  said('Waiting for the build.'),
].join('\n');

describe('the transcript: tail and background jobs', () => {
  it('lists the background jobs that never reported back, with the command redacted', () => {
    const jobs = S.openBackgroundJobs(TRANSCRIPT);
    expect(jobs.map((j: { id: string }) => j.id)).toEqual(['job2']);
    expect(jobs[0].command).toBe(`node build.mjs --token=${R}`);
    expect(jobs[0].tool).toBe('Bash');
  });

  it('the tail keeps the newest rows, one short redacted line each', () => {
    const tail = S.transcriptTail(TRANSCRIPT, { maxRows: 4 });
    expect(tail).toHaveLength(4);
    expect(tail[tail.length - 1]).toMatch(/assistant: Waiting for the build\./);
    expect(tail.join('\n')).toContain('Read lib/a.js');
    expect(S.transcriptTail(TRANSCRIPT, { maxRows: 50 }).join('\n')).not.toContain('FAKE_VALUE_123');
  });

  it('a broken row or an empty transcript gives no crash', () => {
    expect(S.transcriptTail('{not json\n')).toEqual([]);
    expect(S.openBackgroundJobs('')).toEqual([]);
  });
});

describe('TRACK-NO-KILL-1: the tool call that got no answer', () => {
  const kill = use('tu9', 'Bash', { command: 'taskkill /PID 4242 /F' });
  it('names the last call with no result: the tool, the command and since when', () => {
    expect(S.unansweredCall(`${TRANSCRIPT}\n${kill}\n`)).toEqual({ tool: 'Bash', command: 'taskkill /PID … /F', since: '2026-11-20T03:00:00.000Z' });
  });
  it('the last call has a result: no call is named', () => {
    expect(S.unansweredCall(TRANSCRIPT)).toBeNull();
    expect(S.unansweredCall(`${kill}\n${result('tu9', 'ok')}`)).toBeNull();
  });
  it('a new prompt or a later model turn ends an old call; a hand-back is never one', () => {
    expect(S.unansweredCall(`${kill}\n${user('go on')}`)).toBeNull();
    const turn = (id: string, content: object) => row({ type: 'assistant', message: { id, role: 'assistant', content: [content] } });
    const call = { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'x' } };
    expect(S.unansweredCall(`${turn('m1', call)}\n${turn('m2', { type: 'text', text: 'next' })}`)).toBeNull();
    expect(S.unansweredCall(`${turn('m1', call)}\n${turn('m1', { ...call, id: 'b' })}\n${result('b', 'ok')}`)?.command).toBe('x');
    expect(S.unansweredCall(use('h', 'SubagentHandback', { message: 'done' }))).toBeNull();
  });
  it('a missing or cut off transcript, one of another client, or a call with no time: null', () => {
    for (const t of [null, '', '{not json\n', `${kill}\n{"type":"user","mess`]) expect(S.unansweredCall(t)).toBeNull();
    expect(S.unansweredCall(kill, { client: 'other', sourceOf: () => null })).toBeNull();
    expect(S.unansweredCall(kill.replace('2026-11-20T03:00:00.000Z', 'x'))).toBeNull();
  });
  it('a secret in the command is gone, also past the cut; one line of at most 100 signs', () => {
    const of = (name: string, input: object) => S.unansweredCall(use('s', name, input))?.command as string;
    for (const c of [
      'node a.mjs --token=fake-value-1',
      'MY_SETTING=fake-value-1 node a.mjs',
      'curl -u tester:fake-value-1 https://example.invalid/x',
      'curl -utester:fake-value-1 https://example.invalid/x',
      'curl --user=tester:fake-value-1 https://example.invalid/x',
      'curl -H "Authorization: Bearer fake-value-1" https://t:fake-value-1@example.invalid/?k=fake-value-1',
      `node ${'a'.repeat(80)}.mjs --password "fake-value-1 and more"`,
      `curl -d '{"password":"fake-value-1"}' https://example.invalid`,
      'curl -d "{\\"note\\":\\"a; fake-value-1\\"}" https://example.invalid',
      'curl https://example.invalid/?a=1&fake-value-1',
      'login fake-value-1',
      'mysql -pfake-value-1 db',
      'sshpass -p fake-value-1 ssh host',
      '$p = "x"; fake-value-1 | clip',
      "PW=$'it\\'s fake-value-1 x' cmd",
      "PW='x' fake-value-1",
      "psql <<'EOF'\nfake-value-1\nEOF",
      "Set-Content a @'\nfake-value-1\n'@",
    ]) {
      expect(of('Bash', { command: c }), c).toBeTruthy();
      expect(of('Bash', { command: c }), c).not.toContain('fake-v');
    }
    const long = of('Bash', { command: 'git status --short\n'.repeat(20) });
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long).not.toContain('\n');
    // A tool without a command: its file, never its other input.
    expect(of('Write', { file_path: 'a.txt', content: 'fake-value-1' })).toBe('a.txt');
    expect(of('mcp__x__login', { password: 'fake-value-1' })).toBe('');
    expect(of('Grep', { pattern: 'fake-value-1' })).toBe('');
    expect(of('WebFetch', { url: 'https://t:fake-value-1@example.invalid/fake-value-1?k=fake-value-1' })).toBe('example.invalid');
  });
  it.each([
    ['npm test && \\\n  taskkill //PID 4242 //F', 'npm test && taskkill //PID … //F'],
    ['git commit -m "x; taskkill y" -- a.js', 'git commit -m …'],
    ['npm run fake-script', 'npm run …'],
    ['cd "C:/a b" && node scripts/x.mjs --out=dist --verbose', 'cd … && node … --out=… --verbose'],
    ['A=1 timeout -k 5 10 npx vitest run a.test.ts', '… timeout -k … npx vitest run …'],
    ['& "C:\\Windows\\System32\\taskkill.exe" /PID 1', 'taskkill.exe /PID …'],
    ['Stop-Process -Id 4242 -Force', 'Stop-Process -Id … -Force'],
    ['./deploy.sh prod', 'deploy.sh …'],
    // ANSI-C quotes hold a quote sign: nothing in them is read as a program.
    ["PW=$'it\\'s hunter2 x' cmd", '… cmd'],
    ["$'it\\'s hunter2 x' cmd", '…'],
    ['cli --password test --user git', 'cli --password … --user …'],
  ])('shows only names of %j', (command, shown) => {
    expect(S.unansweredCall(use('s', 'Bash', { command }))?.command).toBe(shown);
  });
  it('the waited time leaves out the time the machine slept', async () => {
    const { nameUnanswered } = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    const SG = require('../../../../plugin/scripts/orchestrator/lib/sleepGap');
    const memory = { sleep_gaps: [{ start: '2026-11-20T03:10:00.000Z', end: '2026-11-20T03:50:00.000Z' }] };
    const silent: { snapshot?: string; unanswered?: { waited_ms: number } }[] = [{ snapshot: 'f' }, {}];
    nameUnanswered(silent, {
      read: () => ({ tool: 'Bash', command: 'x', since: '2026-11-20T03:00:00.000Z' }),
      slept: (from: number, to: number) => SG.sleptIn(memory, from, to),
      now: Date.parse('2026-11-20T04:00:00.000Z'),
    });
    expect(silent[0].unanswered?.waited_ms).toBe(20 * 60_000);
    expect(silent[1].unanswered).toBeUndefined();
  });
  it('the snapshot keeps it for the next pulse; a missing file or one without a call gives null', () => {
    const dir = tmp('snap-call-');
    const transcript = path.join(dir, 't.jsonl');
    fs.writeFileSync(transcript, `${kill}\n`);
    const take = (id: string, t: string | null) =>
      S.capture({
        dataFolder: dir, transcript: t, processes: () => ({ list: [], note: null }),
        hit: { id, branch: `queue/${id}`, last_activity: '2026-11-20T03:00:00.000Z', silent_ms: 1_800_000 },
      });
    expect(S.unansweredIn(take('A', transcript))).toEqual({ tool: 'Bash', command: 'taskkill /PID … /F', since: '2026-11-20T03:00:00.000Z' });
    expect(S.unansweredIn(take('B', null))).toBeNull();
    expect(S.unansweredIn(path.join(dir, 'missing.txt'))).toBeNull();
  });
});

describe('the worktree path in every form a command line can use (Windows short names)', () => {
  // On a CI runner the temp folder is C:\Users\RUNNER~1\... in a command line, while git reports the worktree as
  // C:/Users/runneradmin/...: the filter must treat both as the same folder.
  it('pathForms adds the 8.3 short form the platform reports, without duplicates', () => {
    const long = 'C:/Users/runneradmin/AppData/Local/Temp/q/wt-A';
    const forms = S.pathForms(long, { platform: 'win32', short: () => 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\q\\wt-A', real: (p: string) => p });
    expect(forms).toContain(long);
    expect(forms).toContain('C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\q\\wt-A');
    expect(S.pathForms(long, { platform: 'linux', short: () => 'x', real: (p: string) => p })).toEqual([long]);
    expect(S.pathForms(null)).toEqual([]);
  });

  it('a process that names the short form is found', () => {
    const list = [{ pid: 10, ppid: 1, name: 'node', cmd: 'node C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\q\\wt-A\\run.mjs' }];
    const needles = S.pathForms('C:/Users/runneradmin/AppData/Local/Temp/q/wt-A', {
      platform: 'win32',
      short: () => 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\q\\wt-A',
      real: (p: string) => p,
    });
    expect(S.relevantProcesses(list, { needles }).map((p: any) => p.pid)).toEqual([10]);
  });

  it('a command line that mixes short and long folder names is found (short parent, long child folder)', () => {
    // mkdtemp under a short TEMP gives C:\Users\RUNNER~1\...\Temp\queue-snap-x\wt-A: neither the long form git reports
    // nor the fully shortened form (QUEUE-~1) appears as is, so the short names in the command line are expanded.
    const long = 'C:/Users/runneradmin/AppData/Local/Temp/queue-snap-x/wt-A';
    const mixed = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\queue-snap-x\\wt-A';
    const list = [
      { pid: 10, ppid: 1, name: 'node', cmd: `node ${mixed}\\run.mjs --flag` },
      { pid: 20, ppid: 1, name: 'node', cmd: 'node C:\\Users\\RUNNER~1\\other\\run.mjs' },
    ];
    // The fake resolver knows only the worktree folder; run.mjs does not exist, so the existing prefix is expanded.
    const real = (p: string) => {
      if (p.toLowerCase() === mixed.toLowerCase()) return long.replace(/\//g, '\\');
      if (p.toLowerCase() === 'c:\\users\\runner~1\\other') return 'C:\\Users\\runneradmin\\other';
      throw new Error('ENOENT');
    };
    const got = S.relevantProcesses(list, { needles: [long], real });
    expect(got.map((p: any) => p.pid)).toEqual([10]);
    expect(got[0].cmd).toBe(`node ${mixed}\\run.mjs --flag`); // the shown line stays as the process wrote it
  });
});

describe('the processes: only those that name the worktree or the branch, and their children', () => {
  const list = [
    { pid: 10, ppid: 1, name: 'node', cmd: 'node C:\\work\\wt-A\\run.mjs --api-key FAKEKEY' },
    { pid: 11, ppid: 10, name: 'git', cmd: 'git status' },
    { pid: 12, ppid: 11, name: 'cat', cmd: 'cat x' },
    { pid: 20, ppid: 1, name: 'editor', cmd: 'editor C:\\other\\file.txt' },
    { pid: 30, ppid: 1, name: 'git', cmd: 'git log refs/heads/queue/A' },
  ];
  it('matches the worktree path in either slash direction, the branch, and their descendants; redacts each', () => {
    const got = S.relevantProcesses(list, { needles: ['C:/work/wt-A', 'queue/A'] });
    expect(got.map((p: { pid: number }) => p.pid)).toEqual([10, 11, 12, 30]);
    expect(got[0].cmd).toBe(`node C:\\work\\wt-A\\run.mjs --api-key ${R}`);
  });
  it('caps the count', () => {
    expect(S.relevantProcesses(list, { needles: ['C:/work/wt-A'], max: 2 })).toHaveLength(2);
  });
});

describe('writing: cap, one file per silence, retention, gitignored folder', () => {
  const base = {
    id: 'A',
    branch: 'queue/A',
    last_activity: '2026-11-20T02:00:00.000Z',
    silent_ms: 3_600_000,
    worktree: 'C:/work/wt-A',
    agent: 'agent1',
    tail: ['03:00:00 assistant: hello'],
    jobs: [{ id: 'job2', tool: 'Bash', time: '2026-11-20T03:00:00.000Z', command: 'node build.mjs' }],
    processes: [{ pid: 10, ppid: 1, name: 'node', cmd: 'node run.mjs' }],
    processNote: null,
    now: Date.parse('2026-11-20T03:00:00.000Z'),
  };

  it('the text has the three parts and stays under the cap, the oldest tail rows left out first', () => {
    const text = S.snapshotText(base, { maxKB: 64 });
    expect(text).toContain('SILENT');
    expect(text).toMatch(/Transcript tail/);
    expect(text).toMatch(/Background jobs that never reported back \(1\)/);
    expect(text).toMatch(/Processes .*\(1/);
    const many = Array.from({ length: 2000 }, (_, i) => `03:00:00 assistant: row ${i} ${'x'.repeat(80)}`);
    const capped = S.snapshotText({ ...base, tail: many }, { maxKB: 8 });
    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(8 * 1024);
    expect(capped).toContain('row 1999');
    expect(capped).not.toContain('row 0 ');
    expect(capped).toMatch(/older rows left out/);
  });

  it('writes one file per silence (the same silence again reuses it) and keeps the newest N', () => {
    const dir = path.join(tmp('snap-'), 'silent-snapshots');
    const p1 = S.writeSnapshot(dir, base, { keep: 2, maxKB: 64 });
    expect(fs.existsSync(p1)).toBe(true);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toMatch(/^\*/);
    expect(S.writeSnapshot(dir, base, { keep: 2, maxKB: 64 })).toBe(p1);
    const later = (h: number) => ({ ...base, last_activity: `2026-11-20T0${h}:30:00.000Z` });
    const p2 = S.writeSnapshot(dir, later(3), { keep: 2, maxKB: 64 });
    fs.utimesSync(p1, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    const p3 = S.writeSnapshot(dir, later(4), { keep: 2, maxKB: 64 });
    const left = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort();
    expect(left).toEqual([path.basename(p2), path.basename(p3)].sort());
  });

  it('AUD-B5-1: two newly silent tracks in one findSilent call list the processes once (cli/tracks.mjs snapshotSilent)', async () => {
    const { snapshotSilent } = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    const dataFolder = tmp('snap-once-');
    let reads = 0;
    const listProcesses = () => {
      reads++;
      return { list: [{ pid: 10, ppid: 1, name: 'node', cmd: 'node run.mjs queue/A' }], note: null };
    };
    const hit = (id: string) => ({ id, branch: `queue/${id}`, last_activity: '2026-11-20T02:00:00.000Z', silent_ms: 3_600_000 });
    const detailsFor = () => ({ dataFolder, worktree: null, transcript: null, agent: null, config: {}, now: base.now });
    const silent = [hit('A'), hit('B')];
    snapshotSilent(silent, { capture: S.capture, listProcesses, detailsFor });
    expect(reads).toBe(1);
    expect(silent.every((x: { snapshot?: string }) => x.snapshot && fs.existsSync(x.snapshot))).toBe(true);
    // The same silences again: the files exist, so the process list is not read at all.
    reads = 0;
    snapshotSilent([hit('A'), hit('B')], { capture: S.capture, listProcesses, detailsFor });
    expect(reads).toBe(0);
  });

  it('settings: on by default, keep and maxKB with sane fallbacks', () => {
    expect(S.settingsFrom({})).toEqual({ enabled: true, keep: 20, maxKB: 64 });
    expect(S.settingsFrom({ silentSnapshot: { enabled: false } }).enabled).toBe(false);
    expect(S.settingsFrom({ silentSnapshot: { keep: -1, maxKB: 'x' } })).toEqual({ enabled: true, keep: 20, maxKB: 64 });
  });
});

describe('queue.mjs show writes the snapshot and names it on the SILENT line (against a temporary repo)', () => {
  const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
  it('one snapshot per silence, redacted, and none with silentSnapshot.enabled false', () => {
    const folder = tmp('queue-snap-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const oldMs = Date.now() - 3 * 3600_000;
    const oldIso = new Date(oldMs).toISOString();
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_COMMITTER_DATE: oldIso, GIT_AUTHOR_DATE: oldIso },
      }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    const wt = path.join(folder, 'wt-A');
    g(['worktree', 'add', '-q', '-b', 'queue/A', wt]);
    const age = (p: string) => {
      for (const e of fs.readdirSync(p, { withFileTypes: true })) {
        const q = path.join(p, e.name);
        if (e.isDirectory()) age(q);
        fs.utimesSync(q, oldMs / 1000, oldMs / 1000);
      }
      fs.utimesSync(p, oldMs / 1000, oldMs / 1000);
    };
    age(wt);
    // The agent's transcript and its time log rows (old, like the rest).
    const transcripts = path.join(folder, 'transcripts');
    const sub = path.join(transcripts, 'session1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    const tfile = path.join(sub, 'agent-agentA.jsonl');
    fs.writeFileSync(tfile, `${TRANSCRIPT}\n`);
    fs.utimesSync(tfile, oldMs / 1000, oldMs / 1000);
    fs.writeFileSync(
      path.join(folder, 'times.jsonl'),
      `${JSON.stringify({ time: oldIso, event: 'start', agent_id: 'agentA', track: 'A', agent_type: 'track' })}\n`,
    );
    // A fake process list (the seam QUEUE_SNAPSHOT_PROCESSES), so the test never lists the machine's processes.
    const procs = path.join(folder, 'procs.json');
    fs.writeFileSync(
      procs,
      JSON.stringify([
        { pid: 10, ppid: 1, name: 'node', cmd: `node ${wt}${path.sep}run.mjs --password not-a-real-pass` },
        { pid: 20, ppid: 1, name: 'editor', cmd: 'editor elsewhere.txt' },
      ]),
    );
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        created: oldIso,
        limits: {},
        next_migr: 3600,
        resolved: [],
        tasks: [
          {
            id: 'A', title: 'Task A', domain: 'dom-a', class: 'K', status: 'running', branch: 'queue/A', started: oldIso,
            value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: ['lib/A.ts'],
          },
        ],
      }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    // The stuck sweep (JAM-9) would resume the silent track on the pulse, which ends the silence; this test is about the
    // snapshot, so the sweep only names it (its STUCK line carries the evidence, as the SILENT line does).
    fs.writeFileSync(configFile, JSON.stringify({ stuck: { silent: false } }));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: transcripts,
      QUEUE_SNAPSHOT_PROCESSES: procs,
    };
    const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env,
      });
      return { out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const snapDir = path.join(folder, 'silent-snapshots');
    const files = () => (fs.existsSync(snapDir) ? fs.readdirSync(snapDir).filter((f) => f.endsWith('.txt')) : []);

    const show = run('show');
    expect(show.error).toBe('');
    expect(show.out.split('\n')[0]).toMatch(/^SILENT \(1\)/);
    expect(files()).toHaveLength(1);
    const file = path.join(snapDir, files()[0]);
    expect(show.out).toContain(`evidence: ${file}`);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('job2');
    expect(text).not.toContain('job1 ');
    expect(text).toContain('Waiting for the build.');
    expect(text).toContain('run.mjs --password [redacted]');
    expect(text).not.toContain('not-a-real-pass');
    expect(text).not.toContain('FAKE_VALUE_123');
    expect(text).not.toContain('elsewhere.txt');
    // The pulse names it too, and the same silence writes no second file.
    expect(run('pulse-check', '--session', 'test', '--scratchpad', folder).out).toContain(`Evidence: ${file}`);
    expect((JSON.parse(run('state').out) as { silent: { snapshot?: string }[] }).silent[0].snapshot).toBe(file);
    expect(files()).toHaveLength(1);

    // Every call had a result, so no call is named.
    expect(show.out).not.toContain('permission dialog');

    // TRACK-NO-KILL-1: a call with no result is named by show and by the pulse, also when the snapshot is there already.
    fs.rmSync(snapDir, { recursive: true, force: true });
    fs.writeFileSync(tfile, `${TRANSCRIPT}\n${use('tu9', 'Bash', { command: 'taskkill /PID 4242 --token=FAKE_VALUE_123' }).replace('2026-11-20T03:00:00.000Z', oldIso)}\n`);
    fs.utimesSync(tfile, oldMs / 1000, oldMs / 1000);
    const named = 'Bash call "taskkill /PID … --token=…" has no result after 3 h 0 min, may be waiting for a permission dialog';
    expect(run('show').out).toContain(named);
    const pulse = run('pulse-check', '--session', 'test', '--scratchpad', folder).out;
    expect(pulse.split('\n').find((l) => l.startsWith('SILENT A:'))).toContain(`; ${named}. Next: `);
    expect(pulse).not.toContain('FAKE_VALUE_123');

    // Off: nothing written and no evidence line.
    fs.rmSync(snapDir, { recursive: true, force: true });
    fs.writeFileSync(configFile, JSON.stringify({ stuck: { silent: false }, silentSnapshot: { enabled: false } }));
    const off = run('show');
    expect(off.out.split('\n')[0]).toMatch(/^SILENT \(1\)/);
    expect(off.out).not.toContain('evidence:');
    expect(off.out).not.toContain('has no result');
    expect(files()).toHaveLength(0);
  });
});
