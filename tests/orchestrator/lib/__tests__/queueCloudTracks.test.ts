// =============================================================
// queueCloudTracks.test.ts: cloud tracks on a normal subscription.
//
// What this file proves, where it is enforced:
//   - the limit on sessions comes from the config, and the package needs nothing from the plugin (lib/logic/cloud.js),
//   - the finish marker on a pushed branch is what `cloud check` reads (one read, no loop),
//   - a routine fire is never retried and says whether a session may exist (lib/cloudFire.js),
//   - cloud starts obey the usage limit pause, and receive records the evidence at home (queue.mjs, cloud-start.mjs).
//
// Everything outward is a fake: a temporary bare origin, a local HTTP server for the routine endpoint and a small script
// for `claude`. No real session starts here. What the real service does is not proven by this file.
//
// Split by theme (TEST-SPLIT-1): the pure rules, cloud start and cloud-go here; cloud check, cloud done, cloud send and
// cloud on in queueCloudTracks-check; settings, cloud off, cloud collect, cost and merge in -collect. The repo and
// endpoint harness is helpers/queueCloudTracksProject.ts.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NOW, Task, Queue, cleanup, o, pause, project, registerCleanup, tmp } from './helpers/queueCloudTracksProject';

const CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-cloudtracks-config-'));
const CONFIG_FILE = path.join(CONFIG_DIR, 'queue.config.json');
fs.writeFileSync(
  CONFIG_FILE,
  JSON.stringify({ features: { cloud: true }, cloud: { maxSessions: 2 }, gates: { quick: ['npm run lint', 'npm test'] } }),
);
process.env.QUEUE_CONFIG = CONFIG_FILE;
cleanup.push(CONFIG_DIR);
registerCleanup();

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  resetConfig: () => void;
  CLOUD_MAX: number;
  cloudMax: () => number;
  cloudMarker: (message: string, id: string) => { kind: 'done' | 'stop'; reason: string | null } | null;
  cloudBranches: (id: string) => string[];
  cloudPackage: (o: Task, queue: Queue, v: { text: string }) => string;
  cloudBundlePackage: (parts: { o: Task; text: string }[], queue: Queue) => string;
  cloudStart: (queue: Queue, ids: string | string[], v?: object) => { error?: string };
};
const KC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig') as { config: (o?: { fresh?: boolean }) => object };
const F = require('../../../../plugin/scripts/orchestrator/lib/cloudFire') as {
  FIRE_TEXT_MAX: number;
  validFireUrl: (url: unknown, v?: { allowLoopback?: boolean }) => boolean;
  fireRoutine: (v: {
    url: string;
    token: string;
    text: string;
    fetchImpl: (url: string, init: { headers: Record<string, string>; body: string }) => Promise<unknown>;
  }) => Promise<{ ok: boolean; created?: boolean | null; sessionUrl?: string; retryAfter?: string | null; message?: string }>;
};
const S = require('../../../../plugin/scripts/orchestrator/lib/cloudSetup') as {
  ROUTINE_PROMPT: string;
  cloudSetupRows: (facts: object) => { status: string; name: string; message: string; fix: string | null }[];
};
/* eslint-enable @typescript-eslint/no-require-imports */

describe('the session limit', () => {
  it('comes from cloud.maxSessions, and the default stays 3', () => {
    L.resetConfig();
    expect(L.CLOUD_MAX).toBe(3);
    expect(L.cloudMax()).toBe(2);
    const running = (id: string) => o(id, { status: 'picked', picked_by: 'cloud', cloud: { started: NOW } });
    const q = { tasks: [running('A'), running('B'), o('C')] };
    expect(L.cloudStart(q, 'C').error).toMatch(/2 cloud sessions are already running \(at most 2\)/);
  });

  it('falls back to the default on a value that is not a whole number above 0', () => {
    for (const bad of [0, -1, 1.5, 'many']) {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify({ cloud: { maxSessions: bad } }));
      KC.config({ fresh: true });
      L.resetConfig();
      expect(L.cloudMax()).toBe(3);
    }
    fs.writeFileSync(
      CONFIG_FILE,
      JSON.stringify({ features: { cloud: true }, cloud: { maxSessions: 2 }, gates: { quick: ['npm run lint', 'npm test'] } }),
    );
    KC.config({ fresh: true });
    L.resetConfig();
  });
});

describe('the package is self-contained', () => {
  const a = o('A');
  const single = () => L.cloudPackage(a, { tasks: [a] }, { text: 'Do A.' });
  const bundle = () => {
    const b = o('B');
    return L.cloudBundlePackage([{ o: a, text: 'Do A.' }, { o: b, text: 'Do B.' }], { tasks: [a, b] });
  };

  it('names the literal gate commands, because the plugin is not installed in a cloud session', () => {
    L.resetConfig();
    for (const p of [single(), bundle()]) {
      expect(p).not.toMatch(/ravenseat gates|gates --quick/);
      expect(p).toContain('`npm run lint`');
      expect(p).toContain('`npm test`');
      expect(p).toMatch(/not installed/);
      expect(p).toMatch(/evidence/);
    }
  });

  it('tells the session how to mark the end on the branch, since nothing at home can read its transcript', () => {
    const p = single();
    expect(p).toContain('git commit --allow-empty -m "CLOUD-DONE A"');
    expect(p).toContain('git commit --allow-empty -m "CLOUD-STOP A <reason>"');
    const b = bundle();
    expect(b).toContain('git commit --allow-empty -m "CLOUD-DONE <id>"');
  });

  it('gives one fixed fallback branch, and warns about what the GitHub proxy rejects', () => {
    expect(L.cloudBranches('A')).toEqual(['queue/A', 'claude/A']);
    const p = single();
    expect(p).toContain('claude/A');
    expect(p).not.toContain('for example claude/...');
    expect(p).toMatch(/gh pr/);
    expect(p).toMatch(/tag/);
  });
});

describe('cloudMarker', () => {
  it('reads the marker for this id only', () => {
    expect(L.cloudMarker('CLOUD-DONE A', 'A')).toEqual({ kind: 'done', reason: null });
    expect(L.cloudMarker('feat: x\n\nCLOUD-DONE A abc123\n', 'A')).toEqual({ kind: 'done', reason: null });
    expect(L.cloudMarker('CLOUD-STOP A needs the database', 'A')).toEqual({ kind: 'stop', reason: 'needs the database' });
    expect(L.cloudMarker('CLOUD-DONE A-2', 'A')).toBeNull();
    expect(L.cloudMarker('CLOUD-DONE B', 'A')).toBeNull();
    expect(L.cloudMarker('feat: mention of CLOUD-DONE A in a sentence', 'A')).toBeNull();
  });

  it('cleans the reason, since it comes from outside and is printed at home', () => {
    const r = L.cloudMarker(`CLOUD-STOP A bad\u001b[31mcolour ${'x'.repeat(500)}`, 'A');
    expect(r?.reason).not.toContain('\u001b');
    expect(String(r?.reason).length).toBeLessThanOrEqual(200);
  });

  it('a stop outranks a done in the same message, so a stopped task is never merged by accident', () => {
    expect(L.cloudMarker('CLOUD-DONE A\nCLOUD-STOP A second thoughts', 'A')?.kind).toBe('stop');
  });

  it('accepts Conventional Commit prefixes and body lines without matching free prose', () => {
    expect(L.cloudMarker('chore: CLOUD-DONE A', 'A')).toEqual({ kind: 'done', reason: null });
    expect(L.cloudMarker('chore(cloud): CLOUD-DONE A', 'A')).toEqual({ kind: 'done', reason: null });
    expect(L.cloudMarker('chore!: CLOUD-DONE A abc123', 'A')).toEqual({ kind: 'done', reason: null });
    expect(L.cloudMarker('fix(queue): CLOUD-STOP A needs db', 'A')).toEqual({ kind: 'stop', reason: 'needs db' });
    expect(L.cloudMarker('chore: finish A\n\nCLOUD-DONE A\n', 'A')).toEqual({ kind: 'done', reason: null });
    expect(L.cloudMarker('feat: mention of CLOUD-DONE A in a sentence', 'A')).toBeNull();
  });

  it('routine prompt and finish line handle two-message delivery and Conventional Commit hooks', () => {
    expect(S.ROUTINE_PROMPT).toContain('<routine-fire-payload>');
    expect(S.ROUTINE_PROMPT).toMatch(/second message.*wait/i);
    const p = L.cloudPackage(o('A'), { tasks: [o('A')] }, { text: 'Do A.' });
    expect(p).toContain('Conventional Commits');
    expect(p).toContain('chore: CLOUD-DONE A');
  });
});

describe('validFireUrl', () => {
  const GOOD = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABC-x/fire';
  it('takes the documented endpoint only, so the token never goes anywhere else', () => {
    expect(F.validFireUrl(GOOD)).toBe(true);
    for (const bad of [
      null,
      'http://api.anthropic.com/v1/claude_code/routines/trig_1/fire',
      'https://api.anthropic.com.evil.test/v1/claude_code/routines/trig_1/fire',
      'https://evil.test/https://api.anthropic.com/v1/claude_code/routines/trig_1/fire',
      'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire?x=1',
      'http://127.0.0.1:9/fire',
    ])
      expect(F.validFireUrl(bad)).toBe(false);
    expect(F.validFireUrl('http://127.0.0.1:9/fire', { allowLoopback: true })).toBe(true);
  });
});

describe('fireRoutine', () => {
  const URL_ = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';
  const reply = (status: number, body: unknown, retry: string | null = null) => ({
    status,
    headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? retry : null) },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const fire = (fetchImpl: Parameters<typeof F.fireRoutine>[0]['fetchImpl']) =>
    F.fireRoutine({ url: URL_, token: 'sk-ant-oat01-SECRET', text: 'the package', fetchImpl });

  it('sends the documented request and returns the session link', async () => {
    let seen: { url: string; headers: Record<string, string>; body: string } | null = null;
    const r = await fire(async (url, init) => {
      seen = { url, headers: init.headers, body: init.body };
      return reply(200, {
        type: 'routine_fire',
        claude_code_session_id: 'session_1',
        claude_code_session_url: 'https://claude.ai/code/session_1',
      });
    });
    expect(r).toMatchObject({ ok: true, sessionUrl: 'https://claude.ai/code/session_1' });
    expect(seen!.url).toBe(URL_);
    expect(seen!.headers.Authorization).toBe('Bearer sk-ant-oat01-SECRET');
    expect(seen!.headers['anthropic-version']).toBeTruthy();
    expect(JSON.parse(seen!.body)).toEqual({ text: 'the package' });
  });

  it('a refusal means no session: created false, with the wait the service asks for', async () => {
    for (const status of [400, 401, 403, 404])
      expect(await fire(async () => reply(status, { error: { message: 'no' } }))).toMatchObject({ ok: false, created: false });
    expect(await fire(async () => reply(429, {}, '120'))).toMatchObject({ ok: false, created: false, retryAfter: '120' });
  });

  it('anything uncertain means a session may exist: created null, and no second call', async () => {
    let calls = 0;
    const count = (x: unknown) => async () => {
      calls += 1;
      if (x instanceof Error) throw x;
      return x;
    };
    expect(await fire(count(reply(500, 'oops')))).toMatchObject({ ok: false, created: null });
    expect(await fire(count(reply(503, 'oops')))).toMatchObject({ ok: false, created: null });
    expect(await fire(count(reply(200, 'not json')))).toMatchObject({ ok: false, created: null });
    expect(await fire(count(new Error('socket hang up')))).toMatchObject({ ok: false, created: null });
    expect(calls).toBe(4);
  });

  it('never repeats the token in what it returns', async () => {
    const r = await fire(async () => {
      throw new Error('failed with Bearer sk-ant-oat01-SECRET');
    });
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });
});

describe('cloudSetupRows', () => {
  const facts = {
    remote: 'origin',
    base: 'main',
    remoteUrl: 'git@github.com:me/repo.git',
    pushed: true,
    unpushed: 0,
    start: 'terminal',
    fireUrlValid: false,
    tokenSet: false,
    maxSessions: 3,
    paused: null,
    ravenseat: 'ravenseat',
  };
  const row = (over: object, name: string) => S.cloudSetupRows({ ...facts, ...over }).find((r) => r.name === name);

  it('shows a setup script row only when there is something to suggest', () => {
    expect(row({ setupScript: 'npm ci' }, 'setup')?.message).toContain('npm ci');
    expect(row({}, 'setup')).toBeUndefined();
  });

  it('passes a GitHub remote and warns about the upload otherwise', () => {
    expect(row({}, 'remote')?.status).toBe('OK');
    expect(row({ remoteUrl: 'https://github.com/me/repo' }, 'remote')?.status).toBe('OK');
    for (const url of [null, 'https://gitlab.com/me/repo.git', 'https://github.com.evil.test/me/repo.git']) {
      const r = row({ remoteUrl: url }, 'remote');
      expect(r?.status).toBe('WARN');
      expect(`${r?.message} ${r?.fix}`).toMatch(/upload/);
    }
  });

  it('says what cannot be checked from here: the GitHub App and the plan', () => {
    const app = row({}, 'github app');
    expect(app?.status).toBe('INFO');
    expect(`${app?.message} ${app?.fix}`).toMatch(/github\.com\/apps\/claude/);
    expect(`${app?.message} ${app?.fix}`).toMatch(/uncommitted/);
    expect(row({}, 'plan')?.message).toMatch(/usage limits/);
    expect(row({}, 'plan')?.message).not.toMatch(/credit/i);
  });

  it('reports the base branch, and what a cloud session does not get', () => {
    expect(row({ pushed: false }, 'base')?.status).toBe('WARN');
    expect(row({ unpushed: 4 }, 'base')?.status).toBe('WARN');
    expect(row({}, 'base')?.status).toBe('OK');
    expect(row({}, 'branches')?.status).toBe('INFO');
    expect(row({}, 'branches')?.message).toMatch(/proxy does not stop it/);
    expect(row({}, 'session')?.message).toMatch(/plugin/);
    expect(row({}, 'session')?.message).toMatch(/\/remote-env/);
  });

  it('the routine way needs a valid URL and a token, and never shows the token', () => {
    expect(row({}, 'start')?.status).toBe('OK');
    expect(row({ start: 'routine' }, 'start')?.status).toBe('WARN');
    expect(row({ start: 'routine', fireUrlValid: true }, 'start')?.status).toBe('WARN');
    expect(row({ start: 'routine', fireUrlValid: true, tokenSet: true }, 'start')?.status).toBe('OK');
    expect(row({ start: 'teleport' }, 'start')?.status).toBe('WARN');
    expect(row({ start: 'routine' }, 'start')?.fix).toMatch(/RAVENSEAT_CLOUD_TOKEN/);
  });

  it('shows the login only when it was read, and warns about an API key', () => {
    expect(row({}, 'login')).toBeUndefined();
    expect(row({ auth: 'claude.ai' }, 'login')?.status).toBe('OK');
    expect(row({ auth: 'api_key' }, 'login')?.status).toBe('WARN');
    expect(row({ auth: null }, 'login')?.status).toBe('INFO');
  });

  it('a pause at the usage limit is shown', () => {
    expect(row({ paused: 'until Sat 14:00' }, 'usage')?.status).toBe('WARN');
    expect(row({}, 'usage')).toBeUndefined();
  });
});

describe('cloud starts obey the usage limit pause', () => {
  it('cloud start refuses with exit 12, --force overrides, and setting the run on a started task still works', () => {
    const p = project([o('A'), o('B')]);
    expect(p.run('cloud', 'start', 'A').code).toBe(0);
    pause(p.folder);
    const r = p.run('cloud', 'start', 'B');
    expect(r.code).toBe(12);
    expect(`${r.out}${r.error}`).toMatch(/usage limit/i);
    expect(p.task('B').status).toBe('waiting');
    expect(p.run('cloud', 'start', 'A', '--run', 'cse_1').code).toBe(0);
    expect(p.task('A').cloud?.execution).toBe('cse_1');
    expect(p.run('cloud', 'start', 'B', '--force').code).toBe(0);
    expect(p.task('B').status).toBe('picked');
  }, 60_000);
});

describe('cloud-go.mjs: several sessions in one go', () => {
  /** A fake claude that appends the package of every call to a log, and fails on the call number in failOn. */
  const logging = (dir: string, failOn = 0) => {
    const file = path.join(dir, 'fake-claude.cjs');
    const log = path.join(dir, 'calls.json');
    fs.writeFileSync(
      file,
      `const fs = require('node:fs'); const f = ${JSON.stringify(log)}; const c = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; ` +
        `c.push(process.argv[3]); fs.writeFileSync(f, JSON.stringify(c)); process.exit(c.length === ${failOn} ? 7 : 0);`,
    );
    return { env: { QUEUE_CLOUD_FAKE_CLAUDE: file }, calls: (): string[] => (fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : []) };
  };
  const SINGLE = ['--single', '--allow-upload'];

  it('--dry-run lists what would start and starts nothing', () => {
    const p = project([o('A'), o('B')]);
    const f = logging(tmp('queue-ct-go-'));
    const r = p.script('cloud-go.mjs', ['2', '--dry-run', ...SINGLE], f.env);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Would start 2 cloud session/);
    expect(f.calls()).toEqual([]);
    expect(p.task('A').status).toBe('waiting');
  }, 60_000);

  it('starts as many sessions as asked, one task each with --single', () => {
    const p = project([o('A'), o('B'), o('C')]);
    const f = logging(tmp('queue-ct-go-'));
    const r = p.script('cloud-go.mjs', ['2', ...SINGLE], f.env);
    expect(r.code).toBe(0);
    expect(f.calls().length).toBe(2);
    expect(['A', 'B', 'C'].map((id) => p.task(id).status).sort()).toEqual(['picked', 'picked', 'waiting']);
    expect(r.out).toMatch(/2 session\(s\) started/);
  }, 120_000);

  it('without --single related tasks share one session', () => {
    const p = project([o('A'), o('B')]);
    const f = logging(tmp('queue-ct-go-'));
    const r = p.script('cloud-go.mjs', ['--allow-upload'], f.env);
    expect(r.code).toBe(0);
    expect(f.calls().length).toBe(1);
    expect(f.calls()[0]).toContain('Mission for A.');
    expect(f.calls()[0]).toContain('Mission for B.');
  }, 60_000);

  it('never goes past cloud.maxSessions, and says so', () => {
    const p = project([o('A'), o('B'), o('C')], { cloud: { maxSessions: 1 } });
    const f = logging(tmp('queue-ct-go-'));
    const r = p.script('cloud-go.mjs', ['3', ...SINGLE], f.env);
    expect(r.code).toBe(0);
    expect(f.calls().length).toBe(1);
    expect(r.out).toMatch(/You asked for 3, but cloud.maxSessions leaves room for 1/);
    const again = p.script('cloud-go.mjs', ['3', ...SINGLE], f.env);
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/Nothing started/);
    expect(f.calls().length).toBe(1);
  }, 120_000);

  it('a failed start stops the rest', () => {
    const p = project([o('A'), o('B'), o('C')]);
    const f = logging(tmp('queue-ct-go-'), 1);
    const r = p.script('cloud-go.mjs', ['3', ...SINGLE], f.env);
    expect(r.code).toBe(7);
    expect(f.calls().length).toBe(1);
    expect(r.error).toMatch(/0 session\(s\) had started/);
  }, 60_000);

  it('--offer shows the proposal, and is silent when the owner has turned it off or there is nothing to offer', () => {
    const f = logging(tmp('queue-ct-go-'));
    const on = project([o('A')]).script('cloud-go.mjs', ['--offer'], f.env);
    expect(on.out).toMatch(/Would start 1 cloud session/);
    const off = project([o('A')], { cloud: { offerOnLeave: false } }).script('cloud-go.mjs', ['--offer'], f.env);
    expect(off.code).toBe(0);
    expect(off.out.trim()).toBe('');
    const nothing = project([]).script('cloud-go.mjs', ['--offer'], f.env);
    expect(nothing.code).toBe(0);
    expect(nothing.out.trim()).toBe('');
    expect(f.calls()).toEqual([]);
  }, 60_000);

  it('the setting only silences the offer: a plain cloud-go still starts', () => {
    const p = project([o('A')], { cloud: { offerOnLeave: false } });
    const f = logging(tmp('queue-ct-go-'));
    expect(p.script('cloud-go.mjs', ['1', '--allow-upload'], f.env).code).toBe(0);
    expect(f.calls().length).toBe(1);
  }, 60_000);

  it('refuses anything but a whole number of sessions', () => {
    const p = project([o('A')]);
    const f = logging(tmp('queue-ct-go-'));
    for (const bad of ['0', 'two', '1.5']) expect(p.script('cloud-go.mjs', [bad], f.env).code, bad).toBe(1);
    expect(f.calls()).toEqual([]);
  }, 60_000);
});

describe('cloud-start.mjs with a fake claude', () => {
  /** A script that records its arguments; `exit` is what it exits with. */
  const fakeClaude = (dir: string, exit = 0) => {
    const file = path.join(dir, 'fake-claude.cjs');
    fs.writeFileSync(
      file,
      `require('node:fs').writeFileSync(${JSON.stringify(path.join(dir, 'args.json'))}, JSON.stringify(process.argv.slice(2))); process.exit(${exit});`,
    );
    return file;
  };
  const args = (dir: string): string[] | null => {
    const f = path.join(dir, 'args.json');
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  };

  it('marks the task, passes the package to --cloud and says nothing about credits', () => {
    const p = project([o('A')]);
    const dir = tmp('queue-ct-claude-');
    const r = p.script('cloud-start.mjs', ['A', '--allow-upload'], { QUEUE_CLOUD_FAKE_CLAUDE: fakeClaude(dir) });
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/credit/i);
    const seen = args(dir)!;
    expect(seen[0]).toBe('--cloud');
    expect(seen[1]).toContain('Mission for A.');
    expect(p.task('A').status).toBe('picked');
  }, 60_000);

  it('refuses at the pause and at the session limit without opening claude', () => {
    const p = project([o('A'), o('B')], { cloud: { maxSessions: 1 } });
    const dir = tmp('queue-ct-claude-');
    const env = { QUEUE_CLOUD_FAKE_CLAUDE: fakeClaude(dir) };
    expect(p.run('cloud', 'start', 'A').code).toBe(0);
    const full = p.script('cloud-start.mjs', ['B', '--allow-upload'], env);
    expect(full.code).not.toBe(0);
    expect(`${full.out}${full.error}`).toMatch(/1 cloud sessions are already running \(at most 1\)/);
    expect(args(dir)).toBeNull();
    expect(p.task('B').status).toBe('waiting');
    p.run('cloud', 'cancel', 'A');
    pause(p.folder);
    const paused = p.script('cloud-start.mjs', ['B', '--allow-upload'], env);
    expect(paused.code).toBe(12);
    expect(args(dir)).toBeNull();
  }, 60_000);

  it('refuses a remote that is not on GitHub, because claude --cloud would then upload the local repo', () => {
    const p = project([o('A')]);
    const dir = tmp('queue-ct-claude-');
    const r = p.script('cloud-start.mjs', ['A'], { QUEUE_CLOUD_FAKE_CLAUDE: fakeClaude(dir) });
    expect(r.code).toBe(1);
    expect(`${r.out}${r.error}`).toMatch(/upload/);
    expect(args(dir)).toBeNull();
    expect(p.task('A').status).toBe('waiting');
  }, 60_000);

  it.runIf(process.platform === 'win32')('refuses a package too long for a Windows command line, before anything is marked', () => {
    const p = project([o('A', { mission: 'x'.repeat(40_000) })]);
    const dir = tmp('queue-ct-claude-');
    const r = p.script('cloud-start.mjs', ['A', '--allow-upload'], { QUEUE_CLOUD_FAKE_CLAUDE: fakeClaude(dir) });
    expect(r.code).toBe(1);
    expect(`${r.out}${r.error}`).toMatch(/too long/);
    expect(args(dir)).toBeNull();
    expect(p.task('A').status).toBe('waiting');
  }, 60_000);

  it('puts the task back when claude cannot be started at all', () => {
    const p = project([o('A')]);
    const r = p.script('cloud-start.mjs', ['A', '--allow-upload'], { QUEUE_CLOUD_FAKE_CLAUDE: path.join(p.folder, 'missing.cjs') });
    expect(r.code).not.toBe(0);
    expect(p.task('A').status).toBe('waiting');
  }, 60_000);
});
