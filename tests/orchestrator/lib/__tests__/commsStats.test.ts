// =============================================================
// commsStats.test.ts: the communication measurement (lib/commsStats.js, EM-1) behind `ravenseat stats comms`.
//
// Locks: per day, the closing message of each turn (the last assistant text before the next real prompt) gives the
// length median, p90 and the count over 1000 characters; the recommendation position counts only closings with a
// marker, early = the first marker in the first 20 %; re-asks count only typed owner prompts (never tool results,
// isMeta rows, system reminders or notifications), in English and Norwegian; an idle closing is a short "nothing
// changed" text after a notification; the "as recommended" share comes from the decision rows; and no message text
// ever reaches the result or the printed lines. A fixture transcript built here, synthetic rows only.
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CS = require('../../../../plugin/scripts/orchestrator/lib/commsStats.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const TZ = 'UTC';
let n = 0;
/** A typed owner prompt (a string content, as Claude Code writes one). */
const user = (ts: string, text: string, extra: object = {}) => ({ type: 'user', timestamp: ts, message: { role: 'user', content: text }, ...extra });
/** A row with only a tool result (never a prompt). */
const result = (ts: string, text: string) => ({
  type: 'user',
  timestamp: ts,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: text }] },
});
/** An assistant text (one message id per call unless given). */
const say = (ts: string, text: string, id = `m${++n}`) => ({
  type: 'assistant',
  timestamp: ts,
  message: { id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } },
});
/** An assistant tool call (no text). */
const call = (ts: string) => ({
  type: 'assistant',
  timestamp: ts,
  message: { id: `m${++n}`, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command: 'ls' } }] },
});

const SECRET = 'Zebrafinch';
const long = (k: number) => `${SECRET} `.repeat(Math.ceil(k / 11)).slice(0, k);

/** Three days: 2026-12-01 (2 turns), 2026-12-02 (3 turns, a notification, a Norwegian re-ask), 2026-12-03 (1 turn). */
function fixture() {
  const rows = [
    // Day 1, turn 1: a typed prompt, a tool call and result (the result text has re-ask words: never counted), then a
    // 1200-char closing with "I recommend" at about 90 % (late).
    user('2026-12-01T09:00:00Z', `Run the gates on ${SECRET}`),
    call('2026-12-01T09:00:05Z'),
    result('2026-12-01T09:00:06Z', 'explain what is the full path, shorter'),
    say('2026-12-01T09:00:07Z', 'Working on it.'),
    say('2026-12-01T09:00:30Z', `${long(1080)} I recommend merging.${long(100)}`),
    // A system reminder row (isMeta) with re-ask words: never a prompt, never a re-ask.
    user('2026-12-01T09:01:00Z', 'forklar hva er full sti', { isMeta: true }),
    // Day 1, turn 2: a re-ask in English ("explain"), closing 200 chars starting with "Recommendation:" (early).
    user('2026-12-01T10:00:00Z', 'explain point 2 please'),
    say('2026-12-01T10:00:10Z', `Recommendation: keep it. ${long(175)}`),
    // Day 2, turn 1: a re-ask with a system reminder block appended (the block's words do not count twice).
    user('2026-12-02T08:00:00Z', 'what is the plugin?\n<system-reminder>explain shorter full path</system-reminder>'),
    say('2026-12-02T08:00:20Z', long(300)),
    // Day 2, turn 2: a background task notification, then a short "nothing changed" closing: idle.
    user('2026-12-02T09:00:00Z', '<task-notification>agent done</task-notification>'),
    say('2026-12-02T09:00:02Z', 'Still waiting; nothing changed.'),
    // Day 2, turn 3: a Norwegian re-ask ("kortere"), a closing with no marker of 50 chars.
    user('2026-12-02T10:00:00Z', 'Kan du skrive kortere?'),
    say('2026-12-02T10:00:05Z', long(50)),
    // Day 3: a notification followed by a short closing that is not idle (it reports a change), plus a hook text.
    user('2026-12-03T07:00:00Z', '<task-notification>agent done</task-notification>'),
    say('2026-12-03T07:00:03Z', 'Merged A-1; gates green.'),
    user('2026-12-03T07:30:00Z', '<command-name>/clear</command-name> explain'),
    // Out of window (older than the days asked for): never counted.
    user('2026-11-20T07:00:00Z', 'explain'),
    say('2026-11-20T07:00:03Z', long(5000)),
  ];
  // The old day first in the file, as a transcript grows.
  const old = rows.splice(rows.length - 2, 2);
  return [...old, ...rows].map((r) => JSON.stringify(r)).join('\n') + '\n{"half line';
}

const NOW = Date.parse('2026-12-03T12:00:00Z');
const decisions = [
  { time: '2026-12-01T10:05:00Z', event: 'decision', verb: 'decide', followed: true, bulk: false },
  { time: '2026-12-01T10:06:00Z', event: 'decision', verb: 'decide', followed: false, bulk: false },
  { time: '2026-12-01T10:07:00Z', event: 'decision', verb: 'decide', followed: true, bulk: false },
  { time: '2026-12-02T10:07:00Z', event: 'decision', verb: 'decide', followed: null, bulk: true },
  { time: '2026-12-02T10:08:00Z', event: 'decision', verb: 'approve', followed: null, bulk: false },
  { time: '2026-12-02T10:09:00Z', event: 'done' },
];

describe('commsStats.analyze', () => {
  const r = CS.analyze(fixture(), { now: NOW, days: 7, tz: TZ, decisionRows: decisions });
  const day = (d: string) => r.days.find((x: any) => x.day === d);

  it('one row per day with data, oldest first, the out-of-window day left out', () => {
    expect(r.days.map((x: any) => x.day)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
  });

  it('closing lengths: the last assistant text of each turn, median, p90 and over 1000', () => {
    const d1 = day('2026-12-01');
    expect(d1.closings).toBe(2);
    expect(d1.over1000).toBe(1);
    // 1080 + " I recommend merging." (21) + 100 = 1201; "Recommendation: keep it. " (25) + 175 = 200.
    expect(d1.median).toBe(Math.round((1201 + 200) / 2));
    expect(d1.p90).toBe(1201);
    const d2 = day('2026-12-02');
    expect(d2.closings).toBe(3);
    expect(d2.median).toBe(50);
    expect(d2.over1000).toBe(0);
  });

  it('recommendation position: only closings with a marker count, early = first marker in the first 20 %', () => {
    expect(day('2026-12-01').recommended).toBe(2);
    expect(day('2026-12-01').recommendedEarly).toBe(1);
    expect(day('2026-12-02').recommended).toBe(0);
    expect(r.total.recommendedEarly).toBe(1);
  });

  it('re-asks: typed prompts only (no tool results, isMeta, reminders, notifications or commands), EN and NO', () => {
    expect(day('2026-12-01').reasks).toBe(1);
    expect(day('2026-12-02').reasks).toBe(2);
    expect(day('2026-12-03').reasks).toBe(0);
    expect(r.total.reasks).toBe(3);
  });

  it('idle closings: short, after a notification, and saying nothing changed', () => {
    expect(day('2026-12-02').idle).toBe(1);
    expect(day('2026-12-03').idle).toBe(0);
  });

  it('"as recommended": the decision rows with followed true or false, bulk counted apart', () => {
    expect(day('2026-12-01').decided).toBe(2 + 1);
    expect(day('2026-12-01').followed).toBe(2);
    expect(day('2026-12-02').decided).toBe(0);
    expect(day('2026-12-02').bulk).toBe(1);
    expect(r.total.followed).toBe(2);
  });

  it('non-technical share: per closing the share of sentences without a technical marker, median and over 30 %', () => {
    // Day 3's only closing ("Merged A-1; gates green.") carries a task id: 0 %. Day 2's are prose only: 100 %.
    expect(day('2026-12-03')).toMatchObject({ nonTechMedian: 0, nonTechOver30: 0 });
    expect(day('2026-12-02')).toMatchObject({ nonTechMedian: 100, nonTechOver30: 3 });
    const mixed = [
      user('2026-12-01T09:00:00Z', 'go'),
      // 1 of 3 sentences is prose (the id, the sha and the backtick command mark the other two): 33 %.
      say('2026-12-01T09:00:05Z', 'Merged EM-1 at 2110b06a. The gates ran in `npx vitest`. Good work today.'),
      user('2026-12-01T10:00:00Z', 'go'),
      // A path with file:line and a number: 0 %.
      say('2026-12-01T10:00:05Z', 'Fixed plugin/lib/a.js:12.\nRan twelve tests in lib/x.'),
      user('2026-12-01T11:00:00Z', 'go'),
      // A command word and an ABC-12 id: 0 %.
      say('2026-12-01T11:00:05Z', 'Run ravenseat show next. Then ABC-12 starts.'),
    ];
    const m = CS.analyze(mixed.map((x) => JSON.stringify(x)).join('\n'), { now: NOW, days: 7, tz: TZ });
    expect(m.days[0]).toMatchObject({ nonTechMedian: 0, nonTechOver30: 1 });
    expect(m.total.nonTechOver30).toBe(1);
    expect(CS.nonTechShare('Merged EM-1 at 2110b06a. The gates ran in `npx vitest`. Good work today.')).toBe(33);
  });

  it('the compaction summary (the first user row after a compact boundary) is no owner prompt and no re-ask', () => {
    const rows = [
      user('2026-12-01T09:00:00Z', 'go'),
      say('2026-12-01T09:00:05Z', 'Before the compaction.'),
      { type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-01T09:10:00Z', content: 'Conversation compacted' },
      // Claude Code writes the summary as a user row with string content; its words must not count as a re-ask.
      user('2026-12-01T09:10:01Z', 'The session is continued from a summary: explain the full path, shorter.', { isCompactSummary: true }),
      say('2026-12-01T09:10:05Z', 'After the compaction.'),
      user('2026-12-01T10:00:00Z', 'ok'),
      say('2026-12-01T10:00:05Z', 'Done.'),
    ];
    const c = CS.analyze(rows.map((x) => JSON.stringify(x)).join('\n'), { now: NOW, days: 7, tz: TZ });
    // One turn across the compaction (its closing is the text after it), then one more turn.
    expect(c.total).toMatchObject({ closings: 2, reasks: 0 });
  });

  it('a shorter window drops the older days', () => {
    const one = CS.analyze(fixture(), { now: NOW, days: 1, tz: TZ, decisionRows: decisions });
    expect(one.days.map((x: any) => x.day)).toEqual(['2026-12-03']);
  });

  it('never keeps or prints message text: counts and lengths only', () => {
    const out = JSON.stringify(r) + CS.report(r, { days: 7 }).join('\n');
    expect(out).not.toContain(SECRET);
    expect(out).not.toMatch(/nothing changed|plugin|kortere|Merged A-1/i);
  });
});

describe('commsStats.analyzeFile (streams the file)', () => {
  it('reads a file larger than one chunk line by line, never as one string, with the same numbers as analyze', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comms-stream-'));
    try {
      // Multibyte characters so a chunk edge falls inside a character as well as inside a line.
      const text = fixture().replace(/Still waiting/, 'Still waiting æøå') + '\n';
      const file = path.join(dir, 't.jsonl');
      fs.writeFileSync(file, text);
      const read = vi.spyOn(fs, 'readFileSync');
      const o = { now: NOW, days: 7, tz: TZ, decisionRows: decisions };
      const streamed = CS.analyzeFile(file, { ...o, chunkBytes: 7 });
      expect(read).not.toHaveBeenCalledWith(file, expect.anything());
      read.mockRestore();
      expect(fs.statSync(file).size).toBeGreaterThan(7);
      expect(streamed).toEqual(CS.analyze(text, o));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('commsStats.report', () => {
  it('the verdict line first, then one row per day', () => {
    const r = CS.analyze(fixture(), { now: NOW, days: 7, tz: TZ, decisionRows: decisions });
    const lines = CS.report(r, { days: 7 });
    expect(lines[0]).toMatch(/^Communication, last 7 days \(transcript 2026-11-27 to 2026-12-03\): /);
    expect(lines[0]).toMatch(/median closing \d+ chars/);
    expect(lines.filter((l: string) => /^\s*2026-12-0\d\b/.test(l))).toHaveLength(3);
  });

  it('the verdict names the days the transcript covers, so a short transcript is not read as the whole window', () => {
    const rows = [user('2026-12-01T09:00:00Z', 'go'), say('2026-12-01T09:00:05Z', 'Done.')];
    const r = CS.analyze(rows.map((x) => JSON.stringify(x)).join('\n'), { now: NOW, days: 7, tz: TZ, decisionRows: decisions });
    expect(r.span).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    expect(CS.report(r, { days: 7 })[0]).toMatch(/^Communication, last 7 days \(transcript 2026-12-01 to 2026-12-01\): /);
    // A transcript older than the window is cut at the window's first day.
    const full = CS.analyze(fixture(), { now: NOW, days: 3, tz: TZ });
    expect(full.span).toEqual({ from: '2026-12-01', to: '2026-12-03' });
  });

  it('an empty transcript says so in the verdict line', () => {
    const lines = CS.report(CS.analyze('', { now: NOW, days: 7, tz: TZ }), { days: 7 });
    expect(lines[0]).toMatch(/no closing messages/i);
  });
});

describe('ravenseat stats comms (CLI)', () => {
  const temporary: string[] = [];
  afterAll(() => {
    for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
  });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'comms-stats-'));
  temporary.push(folder);
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ limits: {}, resolved: [], projects: {}, tasks: [] }));
  const hour = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const lines = [user(hour(3), 'forklar dette'), say(hour(3), 'Recommendation: yes.'), user(hour(2), 'ok'), say(hour(2), long(1500))];
  const transcripts = path.join(folder, 'transcripts');
  fs.mkdirSync(transcripts);
  fs.writeFileSync(path.join(transcripts, 'old.jsonl'), '');
  const newest = path.join(transcripts, 'newest.jsonl');
  fs.writeFileSync(newest, lines.map((r) => JSON.stringify(r)).join('\n'));
  fs.utimesSync(path.join(transcripts, 'old.jsonl'), new Date(Date.now() - 86_400_000), new Date(Date.now() - 86_400_000));
  fs.writeFileSync(
    path.join(folder, 'times.jsonl'),
    JSON.stringify({ time: hour(1), event: 'decision', verb: 'decide', followed: true, bulk: false }),
  );
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_ROOT: folder,
    QUEUE_GIT: folder,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: transcripts,
  };
  const runWith = (over: object, ...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), 'stats', ...args], {
      encoding: 'utf8',
      env: { ...env, ...over },
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const run = (...args: string[]) => runWith({}, ...args);

  it('when the newest file is a subagent transcript, its main session transcript is read', () => {
    const dir = path.join(folder, 'with-subagent');
    const main = path.join(dir, 'sess1.jsonl');
    const sub = path.join(dir, 'sess1', 'subagents', 'agent-x1.jsonl');
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.writeFileSync(main, lines.map((r) => JSON.stringify(r)).join('\n'));
    fs.writeFileSync(sub, [user(hour(1), 'go'), say(hour(1), 'sub')].map((r) => JSON.stringify(r)).join('\n'));
    fs.utimesSync(main, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    const r = runWith({ QUEUE_TRANSCRIPTS: dir }, 'comms', '--json');
    expect(r.code, r.error).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.transcript).toBe(main);
    expect(j.total.closings).toBe(2);
  });

  it('a missing transcripts folder and --transcript with no value give clear errors', () => {
    const none = runWith({ QUEUE_TRANSCRIPTS: path.join(folder, 'no-such-folder') }, 'comms');
    expect(none.code).toBe(1);
    expect(none.error).toMatch(/No transcript found in .*no-such-folder.*--transcript <path>/);
    for (const args of [['--transcript'], ['--transcript', '--json']]) {
      const r = run('comms', ...args);
      expect(r.code).toBe(1);
      expect(r.error).toMatch(/--transcript needs a path/);
    }
  });

  it('reads the newest transcript by default, the verdict first, counts only', () => {
    const r = run('comms');
    expect(r.code, r.error).toBe(0);
    const first = r.out.split('\n')[0];
    expect(first).toMatch(/^Communication, last 7 days \(transcript [\d-]+ to [\d-]+\): median closing \d+ chars/);
    expect(first).toMatch(/1 over 1000/);
    expect(first).toMatch(/1 re-ask/);
    expect(first).toMatch(/as recommended 100 % \(1 of 1\)/);
    expect(r.out).not.toContain(SECRET);
  });

  it('--json and --transcript <path>; --days is checked', () => {
    const j = JSON.parse(run('comms', '--json', '--transcript', newest, '--days', '2').out);
    expect(j.total).toMatchObject({ closings: 2, over1000: 1, reasks: 1, recommendedEarly: 1, decided: 1, followed: 1 });
    expect(j.transcript).toBe(newest);
    expect(JSON.stringify(j)).not.toContain(SECRET);
    expect(run('comms', '--days', '0').code).toBe(1);
    expect(run('comms', '--transcript', path.join(folder, 'missing.jsonl')).code).toBe(1);
    expect(run('other').code).toBe(1);
  });

  it('a transcript larger than one read chunk is read end to end (streamed, never one string)', () => {
    const big = path.join(folder, 'big.jsonl');
    const rows: string[] = [];
    // 2 closings of 2000 chars per turn pair, enough turns to pass CHUNK_BYTES.
    const turns = Math.ceil(CS.CHUNK_BYTES / 2000) + 50;
    for (let i = 0; i < turns; i++) rows.push(JSON.stringify(user(hour(4), 'go')), JSON.stringify(say(hour(4), long(2000))));
    fs.writeFileSync(big, rows.join('\n'));
    expect(fs.statSync(big).size).toBeGreaterThan(CS.CHUNK_BYTES);
    const r = run('comms', '--json', '--transcript', big);
    expect(r.code, r.error).toBe(0);
    expect(JSON.parse(r.out).total).toMatchObject({ closings: turns, over1000: turns });
  });
});
