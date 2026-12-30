// =============================================================
// clientQuota.test.ts: how much quota each client has left (CLIENT-QUOTA-1).
//
// Proves: lib/clientQuota.js quotaOf (low, ok or unknown, and the age rules), the Codex reader (lib/clients/codex/quota.js),
// the Antigravity reader and its saved answer (lib/clients/antigravity/quota.js), and the lines `ravenseat capacity` prints.
// Unit level: temporary folders only, no process (agy is a function passed in). The command itself is in
// tests/orchestrator/__tests__/queueAttempt.test.ts.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const Q = require(`${LIB}/clientQuota.js`) as any;
const AG = require(`${LIB}/clients/antigravity/quota.js`) as any;
const RL = require(`${LIB}/rateLimits.js`) as any;

const NOW = Date.parse('2026-12-27T17:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

const dirs: string[] = [];
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-quota-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

// ---- Codex ---------------------------------------------------------------------------------------------------------------

const limits = (five: number, week: number, { reset5 = NOW + 2 * HOUR, resetWeek = NOW + 90 * HOUR } = {}) => ({
  limit_id: 'codex',
  primary: { used_percent: five, window_minutes: 300, resets_at: reset5 / 1000 },
  secondary: { used_percent: week, window_minutes: 10080, resets_at: resetWeek / 1000 },
});
const row = (rate_limits: unknown, at = NOW - 5 * MIN) =>
  JSON.stringify({ timestamp: iso(at), ordinal: 22, type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits } });

/** A Codex home with these session files ({ name: text }) in one day folder, the later ones changed later. */
function codexHome(files: Record<string, string>) {
  const home = tmp();
  const day = path.join(home, 'sessions', '2026', '12', '27');
  fs.mkdirSync(day, { recursive: true });
  Object.entries(files).forEach(([name, text], i) => {
    const file = path.join(day, `rollout-${name}.jsonl`);
    fs.writeFileSync(file, text);
    fs.utimesSync(file, (NOW - HOUR) / 1000 + i, (NOW - HOUR) / 1000 + i);
  });
  return home;
}
const codex = (home: string, now = NOW) => Q.quotaOf('codex', { now, folder: tmp(), env: { CODEX_HOME: home } });

describe('Codex: the reading in its session files', () => {
  it('92 % in the 5-hour window with the reset ahead is low, with that percentage and reset', async () => {
    const q = await codex(codexHome({ a: `${row(limits(92, 40))}\n` }));
    expect(q).toEqual({
      state: 'low',
      measured: NOW - 5 * MIN,
      windows: [
        { minutes: 300, used: 92, resetsAt: NOW + 2 * HOUR },
        { minutes: 10080, used: 40, resetsAt: NOW + 90 * HOUR },
      ],
    });
  });

  it('goes by window_minutes, not by the names primary and secondary', async () => {
    const l = limits(10, 95);
    const q = await codex(codexHome({ a: `${row({ ...l, primary: l.secondary, secondary: l.primary })}\n` }));
    expect(q.windows.map((w: any) => [w.minutes, w.used])).toEqual([[300, 10], [10080, 95]]);
    expect(q.state).toBe('low');
  });

  it('a low window stays low three hours later, and is not low after its reset', async () => {
    const text = `${row(limits(92, 40, { reset5: NOW + 4 * HOUR }), NOW)}\n`;
    expect((await codex(codexHome({ a: text }), NOW + 3 * HOUR)).state).toBe('low');
    expect((await codex(codexHome({ a: text }), NOW + 4 * HOUR)).state).toBe('unknown');
    expect((await codex(codexHome({ a: text }), NOW + 5 * HOUR)).state).toBe('unknown');
  });

  it('90 % is low and 89.9 % is ok', async () => {
    expect((await codex(codexHome({ a: row(limits(90, 1)) }))).state).toBe('low');
    expect((await codex(codexHome({ a: row(limits(89.9, 1)) }))).state).toBe('ok');
  });

  it('an ok reading counts for 60 minutes, then it is unknown', async () => {
    const home = codexHome({ a: row(limits(20, 30), NOW) });
    expect((await codex(home, NOW + 60 * MIN)).state).toBe('ok');
    expect((await codex(home, NOW + 61 * MIN)).state).toBe('unknown');
  });

  it('no folder, an empty file, a half-written row or an unknown shape is unknown, never 0 %', async () => {
    const none = { windows: [], measured: null, state: 'unknown' };
    expect(await codex(path.join(tmp(), 'gone'))).toEqual(none);
    expect(await codex('relative/home')).toEqual(none);
    expect(await codex(codexHome({ a: '' }))).toEqual(none);
    expect(await codex(codexHome({ a: row(limits(92, 40)).slice(0, -30) }))).toEqual(none);
    const l = limits(1, 1);
    for (const shape of [
      null,
      'full',
      [],
      { limit_id: 'codex' },
      { limit_id: 'codex', five_hour: l.primary },
      { ...l, primary: { percent_used: 92, window_minutes: 300 } },
      { ...l, primary: { ...l.primary, used_percent: '92' } },
      { ...l, primary: { ...l.primary, used_percent: -1 } },
      { ...l, primary: { ...l.primary, window_minutes: null } },
      { ...l, primary: { ...l.primary, resets_at: 'soon' } },
    ])
      expect(await codex(codexHome({ a: row(shape) })), JSON.stringify(shape)).toEqual(none);
  });

  it('takes the newest reading of the newest files, also before a half-written last row', async () => {
    const old = row(limits(10, 10), NOW - 40 * MIN);
    const newest = row(limits(55, 20), NOW - 2 * MIN);
    // The file that changed last has the older reading.
    const q = await codex(codexHome({ a: `${old}\n${newest}\n${newest.slice(0, 60)}`, b: `${old}\n` }));
    expect(q).toMatchObject({ state: 'ok', measured: NOW - 2 * MIN });
    expect(q.windows[0].used).toBe(55);
  });

  it('finds the reading in the end of a long file, and leaves out a limit that is not the plan\'s own', async () => {
    const long = `${JSON.stringify({ type: 'x', text: 'å'.repeat(700_000) })}\n${row(limits(33, 20))}\n`;
    const other = row({ ...limits(99, 99), limit_id: 'codex_one_model' }, NOW - MIN);
    const q = await codex(codexHome({ a: `${long}${other}\n` }));
    expect(q.windows.map((w: any) => w.used)).toEqual([33, 20]);
  });

  it('nothing but percentages, window lengths and times leaves the reader, whatever the session says', async () => {
    const secret = 'fake-session-text';
    const said = JSON.stringify({ timestamp: iso(NOW), type: 'event_msg', payload: { type: 'user_message', message: `"rate_limits" ${secret}`, rate_limits: limits(99, 99) } });
    const l = { ...limits(92, 40), plan_type: secret, note: secret };
    const beside = JSON.stringify({
      timestamp: iso(NOW - MIN), type: 'event_msg', payload: { type: 'token_count', text: secret, rate_limits: { ...l, primary: { ...l.primary, note: secret } } },
    });
    const home = codexHome({ a: `${said}\n${beside}\n` });
    const q = await codex(home);
    expect(Object.keys(q).sort()).toEqual(['measured', 'state', 'windows']);
    for (const w of q.windows) expect(Object.keys(w).sort()).toEqual(['minutes', 'resetsAt', 'used']);
    expect(q.windows[0].used).toBe(92);
    const lines = await Q.quotaLines({ now: NOW, folder: tmp(), env: { CODEX_HOME: home }, installed: ['codex'] });
    expect(lines.join('\n')).toContain('92 %');
    expect(JSON.stringify(q) + lines.join('\n')).not.toContain(secret);
  });
});

// ---- Claude --------------------------------------------------------------------------------------------------------------

describe('Claude: the reading its status line saved', () => {
  const saved = (extra: object = {}) => {
    const dir = tmp();
    const reading = {
      time: iso(NOW - 5 * MIN),
      five_hour: { used_percentage: 93, resets_at: (NOW + HOUR) / 1000 },
      seven_day: { used_percentage: 74, resets_at: (NOW + 40 * HOUR) / 1000 },
      ...extra,
    };
    fs.writeFileSync(path.join(dir, RL.FILE), JSON.stringify(reading));
    return dir;
  };

  it('counts for Claude also when Codex leads the queue, and never for another client', async () => {
    const env = { RAVENSEAT_HOST: 'codex', CODEX_HOME: path.join(tmp(), 'gone') };
    const folder = saved({ client: 'claude' });
    const q = await Q.quotaOf('claude', { now: NOW, folder, env });
    expect(q).toMatchObject({ state: 'low', measured: NOW - 5 * MIN });
    expect(q.windows).toEqual([{ minutes: 300, used: 93, resetsAt: NOW + HOUR }, { minutes: 10080, used: 74, resetsAt: NOW + 40 * HOUR }]);
    expect(await Q.quotaOf('codex', { now: NOW, folder, env })).toMatchObject({ state: 'unknown', windows: [] });
    const agy = await Q.quotaOf('antigravity', { now: NOW, folder, env, run: () => Promise.reject(new Error('missing')) });
    expect(agy).toMatchObject({ state: 'unknown', windows: [] });
  });

  it('a reading another client wrote is not Claude\'s, and a broken or missing one is unknown', async () => {
    const ask = (folder: string) => Q.quotaOf('claude', { now: NOW, folder, env: {} });
    expect(await ask(saved({ client: 'codex' }))).toMatchObject({ state: 'unknown', windows: [] });
    expect((await ask(saved({ time: 'yesterday' }))).state).toBe('unknown');
    expect((await ask(saved({ five_hour: null, seven_day: null }))).state).toBe('unknown');
    expect((await ask(tmp())).state).toBe('unknown');
  });

  it('a client the queue does not know, or one without a reader, is unknown', async () => {
    expect((await Q.quotaOf('nobody', { now: NOW, folder: tmp(), env: {} })).state).toBe('unknown');
    const clients = { clientFor: () => ({ id: 'plain' }) };
    expect((await Q.quotaOf('plain', { now: NOW, folder: saved(), env: {}, clients })).state).toBe('unknown');
  });
});

// ---- Antigravity ---------------------------------------------------------------------------------------------------------

/** The answer of `agy usage --json` (recorded 27.12.2026 with agy 1.6.4, texts shortened). */
const agyAnswer = (week: number, five = 1) => ({
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: week, reset_time: '2027-01-01T19:16:07Z' },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: five, reset_time: '2026-12-27T21:24:25Z' },
          ] as any[],
        },
        { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 0 }, { id: '3p-5h', window: '5h', remaining_fraction: 0 }] },
      ],
    },
  },
});
const agy = (run: () => Promise<string>, { folder = tmp(), now = NOW } = {}) => Q.quotaOf('antigravity', { now, folder, env: {}, run });
const says = (answer: unknown) => () => Promise.resolve(JSON.stringify(answer));

describe('Antigravity: its own usage command', () => {
  it('5 % left in the Gemini week is low, with 95 % used and its reset', async () => {
    expect(await agy(says(agyAnswer(0.05)))).toEqual({
      state: 'low',
      measured: NOW,
      windows: [
        { minutes: 300, used: 0, resetsAt: Date.parse('2026-12-27T21:24:25Z') },
        { minutes: 10080, used: 95, resetsAt: Date.parse('2027-01-01T19:16:07Z') },
      ],
    });
  });

  it('takes a bucket without a reset time', async () => {
    const answer = agyAnswer(1);
    delete answer.command.data.groups[0].buckets[0].reset_time;
    const q = await agy(says(answer));
    expect(q.state).toBe('ok');
    expect(q.windows[1]).toEqual({ minutes: 10080, used: 0, resetsAt: null });
  });

  it('a failed or slow call, or an answer in another shape, is unknown', async () => {
    expect((await agy(() => Promise.reject(new Error('spawn agy ENOENT')))).state).toBe('unknown');
    expect((await agy(() => Promise.resolve('Please sign in'))).state).toBe('unknown');
    const change = (f: (x: any) => void) => {
      const x = agyAnswer(0.5) as any;
      f(x);
      return x;
    };
    for (const answer of [
      null,
      {},
      change((x) => (x.status = 'ERROR')),
      change((x) => (x.command.data.groups = {})),
      change((x) => x.command.data.groups.shift()),
      change((x) => (x.command.data.groups[0].buckets = [])),
      change((x) => (x.command.data.groups[0].buckets[0].remaining_fraction = '0.5')),
      change((x) => (x.command.data.groups[0].buckets[0].remaining_fraction = 50)),
      change((x) => (x.command.data.groups[0].buckets[0].window = 'monthly')),
      change((x) => (x.command.data.groups[0].buckets[0].reset_time = 'soon')),
    ])
      expect(await agy(says(answer)), JSON.stringify(answer)).toEqual({ windows: [], measured: null, state: 'unknown' });
  });

  it('starts agy without a shell, with a hard limit of 15 seconds, and an ended call is a failed one', async () => {
    const seen: any[] = [];
    const execFile = (command: string, args: string[], o: any, done: (e: Error | null, out: string) => void) => {
      seen.push({ command, args, o });
      done(Object.assign(new Error('killed'), { killed: true }), JSON.stringify(agyAnswer(0.5)));
    };
    const find = () => ({ command: '/x/agy', pre: [] });
    await expect(AG.runUsage({ env: {}, execFile, find, program: () => 'agy' })).rejects.toThrow('killed');
    expect(seen).toMatchObject([{ command: '/x/agy', args: ['usage', '--json'], o: { timeout: 15_000, killSignal: 'SIGKILL', windowsHide: true } }]);
    expect(seen[0].o.shell).toBeUndefined();
    await expect(AG.runUsage({ env: {}, execFile, find: () => null, program: () => 'agy' })).rejects.toThrow('not found');
    expect(seen).toHaveLength(1);
  });

  it('keeps the answer for 10 minutes, as percentages and times only', async () => {
    const folder = tmp();
    let calls = 0;
    const run = () => {
      calls += 1;
      return Promise.resolve(JSON.stringify(agyAnswer(0.5)));
    };
    const first = await agy(run, { folder });
    expect(await agy(run, { folder, now: NOW + 9 * MIN })).toEqual(first);
    expect(calls).toBe(1);
    const kept = JSON.parse(fs.readFileSync(path.join(folder, AG.FILE), 'utf8'));
    expect(kept).toEqual({ measured: NOW, windows: [...first.windows].reverse() });
    expect((await agy(run, { folder, now: NOW + 11 * MIN })).measured).toBe(NOW + 11 * MIN);
    expect(calls).toBe(2);
  });

  it('SPARE-CLIENT-1: a call that failed is not made again for 5 minutes, so fill never waits for it again and again', async () => {
    for (const fails of [() => Promise.reject(new Error('killed')), () => Promise.resolve('Please sign in')]) {
      const folder = tmp();
      let calls = 0;
      const run = () => ((calls += 1), fails());
      for (const now of [NOW, NOW + MIN, NOW + 4 * MIN]) expect((await agy(run, { folder, now })).state).toBe('unknown');
      expect(calls).toBe(1);
      expect((await agy(says(agyAnswer(0.05)), { folder, now: NOW + 5 * MIN })).state).toBe('low');
      expect((await agy(run, { folder, now: NOW + 6 * MIN })).state).toBe('low'); // the good answer took its place
      expect(calls).toBe(1);
    }
  });

  it('asks again when the kept answer is broken or from the future', async () => {
    for (const text of ['{"measured":', '{"measured":"x","windows":[]}', JSON.stringify({ measured: NOW, windows: [{ minutes: 300, used: 'x' }] }), JSON.stringify({ measured: NOW + HOUR, windows: [{ minutes: 300, used: 1, resetsAt: null }] })]) {
      const folder = tmp();
      fs.writeFileSync(path.join(folder, AG.FILE), text);
      expect((await agy(says(agyAnswer(0.05)), { folder })).state, text).toBe('low');
    }
  });
});

// ---- The lines of `ravenseat capacity` ---------------------------------------------------------------------------------

describe('one line per installed client', () => {
  it('gives the percentages with the age of the reading, or that the quota cannot be read', async () => {
    const home = codexHome({ a: row(limits(92, 40)) });
    const o = { now: NOW, folder: tmp(), env: { CODEX_HOME: home }, installed: ['claude', 'codex', 'antigravity'], tz: 'UTC' };
    const lines = await Q.quotaLines({ ...o, run: says(agyAnswer(0.25)) });
    expect(lines).toEqual([
      'Claude: its remaining quota cannot be read.',
      'Codex: 5-hour window 92 % used, resets sunday 27.12 at 19.00; week 40 % used, resets thursday 31.12 at 11.00. Almost empty. Read 5 min ago.',
      'Antigravity: 5-hour window 0 % used, resets sunday 27.12 at 21.24; week 75 % used, resets friday 01.01 at 19.16. Read 0 min ago.',
    ]);
  });

  it('says when a reading is too old, and when a window has reset since', async () => {
    const home = codexHome({ a: row(limits(92, 40, { reset5: NOW + HOUR }), NOW) });
    const [line] = await Q.quotaLines({ now: NOW + 3 * HOUR, folder: tmp(), env: { CODEX_HOME: home }, installed: ['codex'], tz: 'UTC' });
    expect(line).toBe('Codex: 5-hour window 92 % used, has reset since; week 40 % used, resets thursday 31.12 at 11.00. Read 180 min ago, too old to tell what is left now.');
  });

  it('lists the client that leads and the ones whose program is found, in the order of the registry', async () => {
    const look = (states: Record<string, string>, host: string, claude: boolean) =>
      Q.installedClients({
        host,
        states: () => Promise.resolve(Object.fromEntries(Object.entries(states).map(([k, state]) => [k, { state }]))),
        find: () => (claude ? { command: '/x/claude', pre: [] } : null),
      });
    expect(await look({ codex: 'installed', antigravity: 'restart' }, 'claude', false)).toEqual(['claude', 'codex', 'antigravity']);
    expect(await look({ codex: 'missing', antigravity: 'unknown' }, 'codex', false)).toEqual(['codex']);
    expect(await look({ codex: 'missing', antigravity: 'missing', opencode: 'missing', grok: 'missing' }, 'codex', true)).toEqual(['claude', 'codex']);
  });
});
