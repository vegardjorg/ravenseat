// =============================================================
// queueUsageLimit.test.ts: the pause when the subscription's usage limit is reached (lib/usageLimit.js).
//
// Locks: (1) what counts as a limit: only a transcript entry that says the quota rejected the call (the shape is copied
// from real entries), or a rate_limit stop with a status line window at 100 %. A plain 429 never pauses; (2) the hook
// (hook-usage-limit.mjs) writes the pause from the StopFailure input, and it can be turned off; (3) during the pause
// next, start, fill and resume refuse with exit 12 and start nothing, start --force and `limit usageLimit clear` lift
// it; (4) after the reset everything runs again, the pulse names the tracks that were running once, and a context
// round is not a fix round.
// Runs against a temporary queue (QUEUE_FOLDER, QUEUE_GIT). Never the main repo or the real queue.
// =============================================================
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveRateLimits } from '../../../plugin/scripts/orchestrator/statusline.mjs';

const require = createRequire(import.meta.url);
const UL = require('../../../plugin/scripts/orchestrator/lib/usageLimit.js');
const L = require('../../../plugin/scripts/orchestrator/lib/queueLogic.js');

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const QUEUE = path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs');
const HOOK = path.join(ROOT, 'scripts', 'orchestrator', 'hook-usage-limit.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const NOW = Date.parse('2026-11-07T12:00:00.000Z');
const RESET = Math.floor(NOW / 1000) + 3 * 3600;

/** The limit entry as Claude Code writes it, reduced to the fields that matter. */
const limitEntry = (over: Record<string, unknown> = {}) => ({
  type: 'assistant',
  isApiErrorMessage: true,
  apiErrorStatus: 429,
  error: 'rate_limit',
  apiError: 'usage_limit_reached',
  quotaLimits: { status: 'rejected', resetsAt: RESET, rateLimitType: 'seven_day', overageStatus: 'rejected', isUsingOverage: false },
  apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: RESET, rateLimitType: 'seven_day' } },
  message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your weekly limit" }] },
  ...over,
});
/** A plain 429: the API was busy for a moment, no quota was rejected. */
const plain429 = { type: 'assistant', isApiErrorMessage: true, apiErrorStatus: 429, error: 'rate_limit', message: { content: [] } };
const tail = (...entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';

describe('what counts as a usage limit', () => {
  it('a rejected quota entry gives its reset and type', () => {
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(limitEntry()), now: NOW })).toMatchObject({
      until: new Date(RESET * 1000).toISOString(),
      type: 'seven_day',
      source: 'transcript',
    });
  });

  it('the older shape with only apiError counts, with a short default pause', () => {
    const r = UL.decide({ error: 'rate_limit' }, { tail: tail(limitEntry({ quotaLimits: undefined, apiErrorParams: undefined })), now: NOW });
    expect(r).toMatchObject({ source: 'default', type: null });
    expect(Date.parse(r.until) - NOW).toBe(UL.DEFAULT_PAUSE_MS);
  });

  it('a reset already in the past falls back to the default pause', () => {
    const past = Math.floor(NOW / 1000) - 60;
    const r = UL.decide({}, { tail: tail(limitEntry({ quotaLimits: { status: 'rejected', resetsAt: past }, apiErrorParams: undefined })), now: NOW });
    expect(Date.parse(r.until) - NOW).toBe(UL.DEFAULT_PAUSE_MS);
  });

  it('a plain 429 does not pause', () => {
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(plain429), now: NOW })).toBeNull();
  });

  it('a quota that only warns does not pause', () => {
    const warn = limitEntry({ apiError: undefined, apiErrorParams: undefined, quotaLimits: { status: 'allowed_warning', resetsAt: RESET } });
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(warn), now: NOW })).toBeNull();
  });

  it('an old limit followed by a normal answer does not pause', () => {
    const ok = { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } };
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(limitEntry(), ok), now: NOW })).toBeNull();
  });

  it('a broken last line and later user rows do not hide the entry', () => {
    const t = tail(limitEntry(), { type: 'user', message: { content: 'hello' } }) + '{"type":"assis';
    expect(UL.decide({ error: 'rate_limit' }, { tail: t, now: NOW })?.source).toBe('transcript');
  });

  // F1: Claude Code 2.1.317+ writes an API error as a system row. The rows here are invented; where the new form carries
  // the quota is not confirmed (W3 fixtures), so the same fields as the old entry are read on it.
  const sysError = (over: Record<string, unknown> = {}) => ({
    type: 'system',
    subtype: 'api_error',
    error: 'rate_limit',
    retryInMs: 0,
    retryAttempt: 10,
    maxRetries: 10,
    ...over,
  });

  it('F1: a rejected quota on a system api_error row pauses, like the old entry', () => {
    const q = { quotaLimits: { status: 'rejected', resetsAt: RESET, rateLimitType: 'five_hour' } };
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(sysError(q)), now: NOW })).toMatchObject({
      until: new Date(RESET * 1000).toISOString(),
      type: 'five_hour',
      source: 'transcript',
    });
    // The usage limit code on the new row counts too (default pause, no reset known).
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(sysError({ error: 'usage_limit_reached' })), now: NOW })?.source).toBe('default');
  });

  it('F1: a plain 429 in the new form after an old limit is what stopped the turn, so it does not pause', () => {
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(limitEntry(), sysError()), now: NOW })).toBeNull();
    // Other system rows still do not decide.
    expect(UL.decide({ error: 'rate_limit' }, { tail: tail(limitEntry(), { type: 'system', subtype: 'compact_boundary' }), now: NOW })?.source).toBe('transcript');
  });

  it('with no entry yet, a rate_limit stop and a status line window at 100 % count', () => {
    const observed = {
      five_hour: { used_percentage: 100, resets_at: RESET },
      seven_day: { used_percentage: 40, resets_at: RESET + 86400 },
    };
    expect(UL.decide({ error: 'rate_limit' }, { tail: '', observed, now: NOW })).toMatchObject({
      type: 'five_hour',
      source: 'statusline',
      until: new Date(RESET * 1000).toISOString(),
    });
    // Another kind of stop never reads the status line, and neither does a window that has reset.
    expect(UL.decide({ error: 'overloaded' }, { tail: '', observed, now: NOW })).toBeNull();
    const reset = { five_hour: { used_percentage: 100, resets_at: Math.floor(NOW / 1000) - 1 } };
    expect(UL.decide({ error: 'rate_limit' }, { tail: '', observed: reset, now: NOW })).toBeNull();
  });

  it('merge keeps the later reset; an expired one is replaced', () => {
    const a = { until: new Date(NOW + 1000).toISOString(), at: new Date(NOW - 5000).toISOString(), type: 'five_hour', source: 'transcript' };
    const b = { until: new Date(NOW + 9000).toISOString(), at: new Date(NOW).toISOString(), type: 'seven_day', source: 'transcript' };
    expect(UL.merge(a, b, NOW)).toMatchObject({ until: b.until, type: 'seven_day', at: a.at });
    expect(UL.merge(b, a, NOW)).toMatchObject({ until: b.until, type: 'seven_day', at: b.at });
    const old = { ...a, until: new Date(NOW - 1).toISOString() };
    expect(UL.merge(old, b, NOW)).toEqual(b);
  });

  it('startGuard stops with exit 12 first of all, and --force goes past it', () => {
    const usageLimit = { until: new Date(NOW + 3600_000).toISOString(), at: new Date(NOW).toISOString(), type: 'seven_day', source: 'transcript' };
    const queue = { tasks: [], limits: {} };
    const g = L.startGuard(queue, {}, { now: NOW, usageLimit });
    expect(g).toMatchObject({ code: 12, stop: 'usageLimit' });
    expect(g.message).toMatch(/USAGE LIMIT/);
    expect(g.message).toContain('limit usageLimit clear');
    expect(L.startGuard(queue, {}, { now: NOW, usageLimit, force: true })).toBeNull();
    expect(L.startGuard(queue, {}, { now: NOW + 3600_001, usageLimit })).toBeNull();
  });
});

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

describe('CODEX-QUOTA-PAUSE-1: a run Ravenseat started ends at the usage limit', () => {
  // Local times, as Codex writes them: 27 December 2026, 20:15 on this machine.
  const now = new Date(2026, 11, 27, 20, 15).getTime();
  const at = (h: number, m: number, day = 27) => new Date(2026, 11, day, h, m, 59).toISOString();
  const LIMIT = "You've hit your usage limit. Upgrade to Pro, or try again at";
  const saved = async (o: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => {
    const folder = (more.folder as string) ?? fs.mkdtempSync(path.join(os.tmpdir(), 'queue-runlimit-'));
    temporary.push(folder);
    const until = await UL.pauseAfterRun({ client: 'codex', text: `${LIMIT} 10:53 PM.`, ...o }, { cfg: {}, host: 'codex', quota: async () => ({ windows: [] }), now, ...more, folder });
    return { folder, until, rec: UL.read(folder) };
  };

  it('acceptance 1: the time in the message is the end of the pause, in the record as it was', async () => {
    const { until, rec } = await saved();
    expect(until).toBe(at(22, 53));
    expect(rec).toEqual({ until: at(22, 53), at: new Date(now).toISOString(), type: null, source: 'client' });
    expect(UL.guard(rec, now)).toMatchObject({ code: 12, until: at(22, 53) });
  });

  it.each([
    ['11:05 PM', at(23, 5)],
    ['22:53', at(22, 53)],
    ['Dec 30th, 2026 12:07 AM', at(0, 7, 30)],
  ])('reads "%s"', (words, until) => expect(UL.fromRunText(`${LIMIT} ${words}.`, { now })?.until).toBe(until));

  it('the client\'s own reading wins: the full window that resets last', async () => {
    const reset = now + 3 * 86_400_000;
    const windows = [{ minutes: 300, used: 100, resetsAt: now + 3600_000 }, { minutes: 10080, used: 100, resetsAt: reset }, { minutes: 43200, used: 40, resetsAt: reset + 1 }];
    expect((await saved({}, { quota: async () => ({ windows }) })).rec).toMatchObject({ until: new Date(reset).toISOString(), type: 'seven_day', source: 'client' });
  });

  it('acceptance 2: another client than the leader, a run on another machine and usageLimit.pause false save nothing', async () => {
    for (const [o, more] of [[{ client: 'antigravity' }, {}], [{}, { host: 'claude' }], [{ machine: 'pc-2' }, {}], [{}, { cfg: { usageLimit: { pause: false } } }]])
      expect(await saved(o, more)).toMatchObject({ until: null, rec: null });
  });

  it('failure path: no time in the message and nothing from the reader gives the default pause, but adds nothing to one that is on', async () => {
    for (const quota of [async () => ({ windows: [] }), async () => { throw new Error('no reader'); }]) {
      const { rec } = await saved({ text: 'Quota exceeded. Check your plan and billing details.' }, { quota });
      expect(rec).toMatchObject({ until: new Date(now + UL.DEFAULT_PAUSE_MS).toISOString(), source: 'default' });
    }
    const first = await saved({ text: `${LIMIT} 8:20 PM.` });
    expect(await saved({ text: "You've hit your usage limit." }, { folder: first.folder })).toMatchObject({ until: at(20, 20), rec: first.rec });
  });

  it('failure path: a reset that has passed gives no pause', async () => {
    expect(await saved({ text: `${LIMIT} 8:10 PM.` })).toMatchObject({ until: null, rec: null });
  });

  it.each(['exceeded retry limit, last status: 429 Too Many Requests', 'RESOURCE_EXHAUSTED', 'Server is limiting requests (not your usage limit)', 'Quota exceeded: 10 requests per minute', null])(
    'failure path: "%s" is a busy API and gives no pause',
    async (text) => expect(await saved({ text })).toMatchObject({ until: null, rec: null }),
  );

  describe('Antigravity leads (its runs are marked quota by wider words)', () => {
    const agy = (text: string | null, windows: object[] = []) => saved({ client: 'antigravity', text }, { host: 'antigravity', quota: async () => ({ windows }) });
    const reset = now + 2 * 3600_000;
    const full = { minutes: 300, used: 100, resetsAt: reset };

    it.each(['You exceeded your current quota, please check your plan.', 'RESOURCE_EXHAUSTED', '429 Too Many Requests', 'Quota exceeded: 10 requests per minute', null])(
      '"%s" with a full window pauses until that window resets',
      async (text) => {
        const until = new Date(reset).toISOString();
        expect(await agy(text, [full])).toMatchObject({ until, rec: { until, type: 'five_hour', source: 'client' } });
      },
    );

    it('a busy API without a full window that is still on gives no pause', async () => {
      for (const windows of [[], [{ ...full, used: 99 }], [{ ...full, resetsAt: now - 1 }], [{ ...full, resetsAt: null }]])
        expect(await agy('429 RESOURCE_EXHAUSTED', windows)).toMatchObject({ until: null, rec: null });
    });

    it('its real reader is asked anew: an answer kept from before the run does not hide the full window', async () => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-runlimit-'));
      const kept = { measured: now - 9 * 60_000, windows: [{ ...full, used: 95 }] };
      fs.writeFileSync(path.join(folder, 'antigravity-quota.json'), JSON.stringify(kept));
      const buckets = [{ id: 'a', window: '5h', remaining_fraction: 0, reset_time: new Date(reset).toISOString() }];
      const run = async () => JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [{ name: 'Gemini Models', buckets }] } } });
      const quota = (client: string, o: object) => require('../../../plugin/scripts/orchestrator/lib/clientQuota.js').quotaOf(client, { ...o, run });
      expect(await saved({ client: 'antigravity', text: 'RESOURCE_EXHAUSTED' }, { host: 'antigravity', quota, folder })).toMatchObject({ until: new Date(reset).toISOString() });
    });

    it('the words alone pause when the reader gives nothing: the time they name, else the default', async () => {
      const after = (ms: number) => new Date(now + ms).toISOString();
      expect((await agy('You exceeded your current quota, please check your plan.')).rec).toMatchObject({ until: after(UL.DEFAULT_PAUSE_MS), source: 'default' });
      expect((await agy('Your quota will reset after 2h.')).rec).toMatchObject({ until: after(2 * 3600_000), source: 'client' });
      expect((await agy('Your quota will reset after 1h15m30s.')).rec).toMatchObject({ until: after(4530_000), source: 'client' });
      expect((await agy('You exceeded your current quota. Please retry in 34.5s.')).rec).toMatchObject({ until: after(34_500), source: 'client' });
    });
  });

  it('failure path: a pause that cannot be written still gives its time', async () => {
    const folder = path.join(os.tmpdir(), `queue-runlimit-gone-${process.pid}`);
    expect(await saved({}, { folder })).toMatchObject({ until: at(22, 53), rec: null });
  });
});

/** A temporary project with one waiting task and one running on a branch. */
function project(config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-usagelimit-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'develop');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  g('add', '--', 'a.txt');
  g('commit', '-q', '-m', 'start');
  g('branch', 'queue/RUN');
  const base = { domain: 'dom', class: 'K', value: 5, content_min: 30, depends_on: [], waiting_on: [] };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({
      created: '2026-01-01T00:00:00.000Z',
      limits: {},
      next_migr: 3600,
      resolved: [],
      tasks: [
        { ...base, id: 'WAIT', title: 'Waiting', status: 'waiting', mission: 'Do it.', owned_files: ['w.txt'] },
        { ...base, id: 'RUN', title: 'Running', status: 'running', mission: 'Run it.', owned_files: ['r.txt'], started: '2026-01-01T00:00:00.000Z', branch: 'queue/RUN' },
      ],
    }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...config }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5',
    QUEUE_SCRATCHPAD: path.join(folder, 'pad'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SESSION;
  delete env.RAVENSEAT_HOST; // the leader comes from the project's own orchestrator.json
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const hook = (input: unknown) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env, cwd: folder });
  const file = path.join(folder, 'usage-limit.json');
  const pause = (ms: number, at = Date.now() - 60_000) =>
    fs.writeFileSync(file, JSON.stringify({ until: new Date(Date.now() + ms).toISOString(), at: new Date(at).toISOString(), type: 'seven_day', source: 'transcript' }));
  const task = (id: string) => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks.find((t: { id: string }) => t.id === id);
  return { folder, run, hook, file, pause, task };
}

describe('the hook', () => {
  it('writes the pause from a real limit entry, and nothing else from the transcript', () => {
    const p = project();
    const transcript = path.join(p.folder, 'session.jsonl');
    const future = Math.floor(Date.now() / 1000) + 3600;
    fs.writeFileSync(transcript, tail(limitEntry({ quotaLimits: { status: 'rejected', resetsAt: future, rateLimitType: 'five_hour' }, apiErrorParams: undefined })));
    const r = p.hook({ hook_event_name: 'StopFailure', error: 'rate_limit', transcript_path: transcript });
    expect(r.status).toBe(0);
    const saved = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    expect(saved).toMatchObject({ until: new Date(future * 1000).toISOString(), type: 'five_hour', source: 'transcript' });
    expect(Object.keys(saved).sort()).toEqual(['at', 'source', 'type', 'until']);
  });

  it('a plain 429 and a missing transcript write nothing and still exit 0', () => {
    const p = project();
    const transcript = path.join(p.folder, 'session.jsonl');
    fs.writeFileSync(transcript, tail(plain429));
    expect(p.hook({ hook_event_name: 'StopFailure', error: 'rate_limit', transcript_path: transcript }).status).toBe(0);
    expect(p.hook({ hook_event_name: 'StopFailure', error: 'rate_limit', transcript_path: path.join(p.folder, 'none.jsonl') }).status).toBe(0);
    expect(fs.existsSync(p.file)).toBe(false);
  });

  it('GitHub #5 comment #5: ignores StopFailure from an unrelated session or when no orchestrator is active, and pauses for the bound session', () => {
    const p = project();
    const transcript = path.join(p.folder, 'other-profile-session.jsonl');
    const future = Math.floor(Date.now() / 1000) + 3600;
    fs.writeFileSync(transcript, tail(limitEntry({ quotaLimits: { status: 'rejected', resetsAt: future, rateLimitType: 'seven_day' }, apiErrorParams: undefined })));

    // 1. No active orchestrator cursor: a standalone claude -p session must not pause the queue.
    expect(p.hook({ hook_event_name: 'StopFailure', session_id: 'other-2', error: 'rate_limit', transcript_path: transcript }).status).toBe(0);
    expect(fs.existsSync(p.file)).toBe(false);

    // 2. Active orchestrator cursor bound to orch-1: StopFailure from other-2 is ignored.
    fs.writeFileSync(
      path.join(p.folder, 'orchestrator.json'),
      JSON.stringify({ session: 'orchestrator', session_id: 'orch-1', updated: new Date().toISOString(), event: 'pulse' }),
    );
    expect(p.hook({ hook_event_name: 'StopFailure', session_id: 'other-2', error: 'rate_limit', transcript_path: transcript }).status).toBe(0);
    expect(fs.existsSync(p.file)).toBe(false);

    // 3. Expired cursor: even matching session_id does not pause when the orchestrator session has expired.
    fs.writeFileSync(
      path.join(p.folder, 'orchestrator.json'),
      JSON.stringify({ session: 'orchestrator', session_id: 'orch-1', updated: new Date(Date.now() - 3 * 3_600_000).toISOString(), event: 'pulse' }),
    );
    expect(p.hook({ hook_event_name: 'StopFailure', session_id: 'orch-1', error: 'rate_limit', transcript_path: transcript }).status).toBe(0);
    expect(fs.existsSync(p.file)).toBe(false);

    // 4. Active orchestrator cursor matching session_id: writes usage-limit.json as before.
    fs.writeFileSync(
      path.join(p.folder, 'orchestrator.json'),
      JSON.stringify({ session: 'orchestrator', session_id: 'orch-1', updated: new Date().toISOString(), event: 'pulse' }),
    );
    expect(p.hook({ hook_event_name: 'StopFailure', session_id: 'orch-1', error: 'rate_limit', transcript_path: transcript }).status).toBe(0);
    expect(fs.existsSync(p.file)).toBe(true);
  });

  it.each([['codex', false], ['antigravity', false], ['claude', true]])('QUOTA-PAUSE-REST-1: with %s leading, a Claude Code track at its limit pauses the queue: %s', (host, pauses) => {
    const p = project();
    const transcript = path.join(p.folder, 'track.jsonl');
    fs.writeFileSync(transcript, tail(limitEntry({ quotaLimits: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' }, apiErrorParams: undefined })));
    fs.writeFileSync(path.join(p.folder, 'orchestrator.json'), JSON.stringify({ session_id: 'orch-1', host, updated: new Date().toISOString(), event: 'pulse' }));
    const cwd = path.join(p.folder, '.claude', 'worktrees', 'queue-RUN');
    expect(p.hook({ hook_event_name: 'StopFailure', session_id: 'track-1', cwd, error: 'rate_limit', transcript_path: transcript }).status).toBe(0);
    expect(fs.existsSync(p.file)).toBe(pauses);
  });

  it('usageLimit.pause false turns it off', () => {
    const p = project({ usageLimit: { pause: false } });
    const transcript = path.join(p.folder, 'session.jsonl');
    fs.writeFileSync(transcript, tail(limitEntry({ quotaLimits: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600 }, apiErrorParams: undefined })));
    expect(p.hook({ hook_event_name: 'StopFailure', error: 'rate_limit', transcript_path: transcript }).status).toBe(0);
    expect(fs.existsSync(p.file)).toBe(false);
    // A file left from before the setting was changed does not stop anything either.
    p.pause(3600_000);
    expect(p.run('next').code).toBe(0);
  });
});

describe('during the pause', () => {
  it('next, start, fill and resume refuse with exit 12 and change nothing', () => {
    const p = project();
    p.pause(3600_000);
    const before = fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8');
    const next = p.run('next');
    expect(next.code).toBe(12);
    expect(next.error).toMatch(/USAGE LIMIT/);
    expect(p.run('start', 'WAIT').code).toBe(12);
    expect(p.run('fill').code).toBe(12);
    expect(p.run('fill', '--ids', 'WAIT').code).toBe(12);
    const fix = p.run('resume', 'RUN', '--reason', 'fix');
    expect(fix.code).toBe(12);
    expect(fix.error).toMatch(/USAGE LIMIT/);
    expect(p.task('WAIT').status).toBe('waiting');
    expect(p.task('RUN').resumed).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).tasks).toEqual(JSON.parse(before).tasks);
  });

  it('show says so; the pulse names the running tracks and keeps the pause', () => {
    const p = project();
    p.pause(3600_000);
    expect(p.run('show').out).toMatch(/USAGE LIMIT/);
    const pulse = p.run('orchestrator', 'pulse');
    expect(pulse.out).toMatch(/USAGE LIMIT/);
    expect(pulse.out).toMatch(/Running when it hit: RUN/);
    expect(fs.existsSync(p.file)).toBe(true);
    // CODEX-QUOTA-PAUSE-1 acceptance 3: the check a host runs while it waits says the same.
    const check = p.run('pulse-check').out;
    expect(check).toContain(`the weekly limit is reached until ${UL.whenText(JSON.parse(fs.readFileSync(p.file, 'utf8')))}`);
    expect(check).toMatch(/Running when it hit: RUN/);
    expect(fs.existsSync(p.file)).toBe(true);
  });

  it('start --force goes past it, one task on the owner\'s word', () => {
    const p = project();
    p.pause(3600_000);
    expect(p.run('start', 'WAIT', '--force').code).toBe(0);
    expect(p.task('WAIT').status).toBe('running');
  });

  it('limit usageLimit clear lifts it', () => {
    const p = project();
    p.pause(3600_000);
    const c = p.run('limit', 'usageLimit', 'clear');
    expect(c.code).toBe(0);
    expect(c.out).toMatch(/usage limit pause is lifted/i);
    expect(fs.existsSync(p.file)).toBe(false);
    expect(p.run('next').code).toBe(0);
  });
});

describe('a newer measurement (LIMIT-MARK-MEASURED-1)', () => {
  it('lifts the pause for next, and the pulse says so once and removes only the queue-wide record', () => {
    const p = project({ usageLimit: { scope: 'account' } });
    p.pause(3600_000);
    const account = { until: new Date(Date.now() + 7200_000).toISOString(), at: new Date().toISOString(), type: 'seven_day', source: 'transcript' };
    fs.writeFileSync(p.file, JSON.stringify({ ...JSON.parse(fs.readFileSync(p.file, 'utf8')), accounts: { 'work-2': account } }));
    fs.writeFileSync(
      path.join(p.folder, 'orchestrator.json'),
      JSON.stringify({ session: 'orchestrator', session_id: 'orch-1', updated: new Date().toISOString(), event: 'pulse' }),
    );
    const reading = (client: string, session = 'orch-1') => {
      const time = new Date().toISOString();
      const week = { used_percentage: 1, resets_at: null };
      const bound = { session, seen: time, five_hour: null, seven_day: { ...week, measured: time } };
      fs.writeFileSync(path.join(p.folder, 'rate-limits.json'), JSON.stringify({ time, five_hour: null, seven_day: week, client, bound }));
    };
    // Another client's reading, or another session's, says nothing about this queue.
    reading('codex');
    expect(p.run('next').code).toBe(12);
    reading('claude', 'other');
    expect(p.run('next').code).toBe(12);
    reading('claude');
    expect(p.run('next').code).toBe(0);
    const pulse = p.run('orchestrator', 'pulse').out;
    expect(pulse.split('\n').filter((l) => /pause is lifted/.test(l))).toHaveLength(1);
    expect(pulse).toMatch(/weekly window at 1 %.*RUN/);
    expect(pulse).not.toMatch(/USAGE LIMIT/);
    expect(JSON.parse(fs.readFileSync(p.file, 'utf8'))).toEqual({ accounts: { 'work-2': account } });
    expect(p.run('orchestrator', 'pulse').out).not.toMatch(/pause is lifted/);
  });
});

describe('from the status line to the lift, in one data folder (LIMIT-MARK-MEASURED-1)', () => {
  const MIN = 60_000;
  const LATER = NOW + 30 * MIN;
  const WEEK_RESET = Math.floor(NOW / 1000) + 30 * 3600; // the same as the pause: an early reset does not move it
  const weekly = (hitAt: number) => ({ until: new Date(WEEK_RESET * 1000).toISOString(), at: new Date(hitAt).toISOString(), type: 'seven_day', source: 'transcript' });
  beforeEach(() => {
    vi.stubEnv('RAVENSEAT_HOST', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  /** A data folder with the bound session orch-1 and a weekly pause hit at NOW. */
  function dataFolder(cursor: object = { session_id: 'orch-1' }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-mark-'));
    temporary.push(dir);
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), JSON.stringify(cursor));
    UL.write(dir, weekly(NOW));
    return dir;
  }
  /** The status line painted `min` minutes after the hit (session null: the payload names none). */
  const paint = (dir: string, min: number, week: number, session: string | null = 'orch-1') =>
    saveRateLimits(dir, { session_id: session ?? undefined, rate_limits: { seven_day: { used_percentage: week, resets_at: WEEK_RESET } } }, { now: NOW + min * MIN });

  it('the real case: the same reset time, and the orchestrator session then measures 1 %', () => {
    const dir = dataFolder();
    paint(dir, -60, 100);
    expect(UL.dropLifted(dir, NOW + MIN)).toBeNull();
    paint(dir, 20, 1);
    expect(UL.dropLifted(dir, LATER)).toMatchObject({ windows: [{ name: 'weekly window', percent: 1 }] });
    expect(UL.read(dir)).toBeNull();
  });

  it('another session at 1 % never lifts it, and neither does a missing session id', () => {
    const dir = dataFolder();
    paint(dir, -60, 100);
    paint(dir, 10, 40, 'other');
    paint(dir, 11, 1, 'other');
    paint(dir, 12, 2, null);
    expect(UL.dropLifted(dir, LATER)).toBeNull();
    // The other session's saves do not hide the orchestrator's own change.
    paint(dir, 20, 1);
    paint(dir, 21, 40, 'other');
    expect(UL.dropLifted(dir, LATER)).not.toBeNull();
    const unbound = dataFolder({ session: 'orchestrator' });
    paint(unbound, -60, 100);
    paint(unbound, 20, 1);
    expect(UL.dropLifted(unbound, LATER)).toBeNull();
    // Bound to another session after the reading: that reading is not its own.
    const moved = dataFolder();
    paint(moved, -60, 100);
    paint(moved, 20, 1);
    fs.writeFileSync(path.join(moved, 'orchestrator.json'), JSON.stringify({ session_id: 'orch-2' }));
    expect(UL.dropLifted(moved, LATER)).toBeNull();
  });

  it('an old percentage painted again after the hit never lifts it', () => {
    const dir = dataFolder();
    paint(dir, -60, 97);
    paint(dir, 1, 97);
    paint(dir, 20, 97);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'rate-limits.json'), 'utf8')).time).toBe(new Date(NOW + 20 * MIN).toISOString());
    expect(UL.dropLifted(dir, LATER)).toBeNull();
    // A rise first painted after the hit may have been measured before it.
    const rise = dataFolder();
    paint(rise, -5, 97);
    paint(rise, 1, 99);
    expect(UL.dropLifted(rise, LATER)).toBeNull();
  });

  it('a new orchestrator session lifts it at its first change, not at its first paint', () => {
    const dir = dataFolder();
    paint(dir, 5, 1);
    expect(UL.dropLifted(dir, LATER)).toBeNull();
    paint(dir, 25, 2);
    expect(UL.dropLifted(dir, LATER)).not.toBeNull();
  });

  it('a hit saved between the check and the removal is kept', () => {
    const dir = dataFolder();
    paint(dir, -60, 100);
    paint(dir, 20, 1);
    const again = UL.recordFor(weekly(NOW), weekly(NOW + 29 * MIN), null, LATER);
    const real = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string, ...rest: []) => {
      const text = real(file, ...rest);
      if (String(file).endsWith('rate-limits.json')) UL.write(dir, again);
      return text;
    }) as typeof fs.readFileSync);
    expect(UL.dropLifted(dir, LATER)).toBeNull();
    expect(UL.read(dir)).toEqual(again);
  });
});

describe('after the reset', () => {
  it('everything runs again; the pulse says once which tracks were running; a context round is no fix round', () => {
    const p = project();
    p.pause(-1000);
    expect(p.run('next').code).toBe(0);
    const pulse = p.run('orchestrator', 'pulse');
    expect(pulse.out).toMatch(/usage limit has reset/i);
    expect(pulse.out).toContain('RUN');
    expect(pulse.out).toContain('resume <id> --reason context');
    expect(fs.existsSync(p.file)).toBe(false);
    expect(p.run('orchestrator', 'pulse').out).not.toMatch(/usage limit has reset/i);
    const r = p.run('resume', 'RUN', '--reason', 'context');
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    expect(p.task('RUN').resumed.at(-1).reason).toBe('context');
  });
});
