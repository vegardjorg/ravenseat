// =============================================================
// turnTools.test.ts: the "Turns and tools" measurements in `ravenseat cost` (lib/turnTools.js on top of the one
// transcript reader, lib/timeCost.js analyzeTranscript with { detail: true }):
//   1. tool calls per turn (median, p90) and the share of turns with more than one call,
//   2. serial single reads (runs of 3 or more turns that each make exactly one read call),
//   3. tool result size per tool (characters), top 5 by volume,
//   4. cost above and below the context threshold (cost.contextThresholdK),
//   5. turns that start from a background task notification, and their cost share,
//   6. a main session that worked in another repo (conservative heuristic), kept out of this project's totals.
// The fixtures are synthetic transcripts in Claude Code's JSONL shape (one line per content block, the same message
// id across the lines of one turn), with neutral paths.
// =============================================================
import { describe, it, expect } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { cleanEnv } from '../../__tests__/helpers/runNode';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/timeCost');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TT = require('../../../../plugin/scripts/orchestrator/lib/turnTools');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const REG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry');

const T0 = Date.parse('2026-11-12T08:00:00Z');
const ts = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const ROOT = '/work/app';

type Block = Record<string, unknown>;
type Usage = Record<string, unknown>;

/** A normal turn's usage: about 51k context, so below a 200k threshold. */
const SMALL: Usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 1_000 };
/** A turn with about 300k context. */
const LARGE: Usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 299_000, cache_creation_input_tokens: 1_000 };

/** One assistant turn, streamed as Claude Code writes it: one line per content block, the same message id. */
function turn(id: string, sec: number, blocks: Block[], usage: Usage = SMALL, cwd = ROOT): string[] {
  return blocks.map((b) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: ts(sec),
      cwd,
      version: '2.1.320',
      message: { id, role: 'assistant', model: 'claude-opus-5-5', usage, content: [b] },
    }),
  );
}
const use = (id: string, name: string, input: Record<string, unknown>): Block => ({ type: 'tool_use', id, name, input });
const text = (t: string): Block => ({ type: 'text', text: t });
/** The tool results for a turn, in one user entry (as Claude Code writes them). */
const results = (sec: number, list: [string, string][], cwd = ROOT) =>
  JSON.stringify({
    type: 'user',
    timestamp: ts(sec),
    cwd,
    message: {
      role: 'user',
      content: list.map(([id, out]) => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: out }] })),
    },
  });
const prompt = (sec: number, t: string, cwd = ROOT) =>
  JSON.stringify({ type: 'user', timestamp: ts(sec), cwd, message: { role: 'user', content: t } });
/** A background task notification as the main session gets it (origin and turnOrigin, plus the tag in the text). */
const notification = (sec: number) =>
  JSON.stringify({
    type: 'user',
    timestamp: ts(sec),
    cwd: ROOT,
    origin: { kind: 'task-notification', producer: 'session-task' },
    promptSource: 'system',
    turnOrigin: 'task_notification',
    message: {
      role: 'user',
      content: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>',
    },
  });
/** A system reminder entry (isMeta): never a new prompt. */
const meta = (sec: number) =>
  JSON.stringify({ type: 'user', isMeta: true, timestamp: ts(sec), cwd: ROOT, message: { role: 'user', content: '<system-reminder>x</system-reminder>' } });

const read = (id: string, file: string) => use(id, 'Read', { file_path: file });
const bash = (id: string, command: string) => use(id, 'Bash', { command });

/** The fixture session used by most tests (times in seconds from T0). */
function session(): string {
  const lines: string[] = [];
  lines.push(prompt(0, 'Fix the failing parser test in src/parse.js.'));
  // t1: two reads in one turn (parallel).
  lines.push(...turn('m1', 1, [text('Looking.'), read('u1', `${ROOT}/src/parse.js`), read('u2', `${ROOT}/src/lex.js`)]));
  lines.push(results(2, [['u1', 'a'.repeat(4000)], ['u2', 'b'.repeat(1000)]]));
  // t2..t4: three single reads in a row (one run of 3).
  lines.push(...turn('m2', 3, [use('u3', 'Grep', { pattern: 'tokenize', path: `${ROOT}/src` })]));
  lines.push(results(4, [['u3', 'c'.repeat(300)]]));
  lines.push(...turn('m3', 5, [bash('u4', `sed -n 1,40p ${ROOT}/src/util.js`)]));
  lines.push(results(6, [['u4', 'd'.repeat(2000)]]));
  lines.push(meta(6));
  lines.push(...turn('m4', 7, [use('u5', 'Glob', { pattern: 'src/**/*.test.js' })]));
  lines.push(results(8, [['u5', 'e'.repeat(100)]]));
  // t5: an edit (not a read: ends the run).
  lines.push(...turn('m5', 9, [use('u6', 'Edit', { file_path: `${ROOT}/src/parse.js`, old_string: 'x', new_string: 'y' })]));
  lines.push(results(10, [['u6', 'ok']]));
  // t6: a background test run, then the text that ends the reply.
  lines.push(...turn('m6', 11, [bash('u7', 'npm test')], LARGE));
  lines.push(results(12, [['u7', 'Command running in background with ID: b1']]));
  lines.push(...turn('m7', 13, [text('Waiting for the tests.')], LARGE));
  // The notification wakes the session: two turns from it (a read, then the closing text).
  lines.push(notification(600));
  lines.push(...turn('m8', 601, [bash('u8', 'cat /tmp/out.txt')], LARGE));
  lines.push(results(602, [['u8', 'f'.repeat(500)]]));
  lines.push(...turn('m9', 603, [text('Tests pass.')], LARGE));
  return lines.join('\n') + '\n';
}

const detailOf = (t: string) => T.analyzeTranscript(t, { detail: true }).detail;
const summaryOf = (t: string, thresholdK = 200) =>
  TT.summarize(TT.transcriptStats(detailOf(t), { thresholdTokens: thresholdK * 1000 }));

describe('the one transcript reader gives the turns in detail (no second parser)', () => {
  it('detail groups the streamed lines of a turn by message id, with calls, origin and the result sizes', () => {
    const d = detailOf(session());
    expect(d.turns).toHaveLength(9);
    expect(d.turns[0].calls.map((c: { name: string }) => c.name)).toEqual(['Read', 'Read']);
    expect(d.turns[0].origin).toBe('user');
    expect(d.turns[7].origin).toBe('notification');
    expect(d.resultChars.u1).toBe(4000);
    expect(d.cwd).toBe(ROOT);
  });

  it('without the option the result is unchanged (no detail field)', () => {
    expect(T.analyzeTranscript(session())).not.toHaveProperty('detail');
  });
});

describe('1. tool calls per turn', () => {
  it('median and p90 over all turns, and the share of tool turns with more than one call', () => {
    const s = summaryOf(session());
    // Calls per turn: 2,1,1,1,1,1,0,1,0 -> median 1, p90 2.
    expect(s.turns).toBe(9);
    expect(s.calls_per_turn).toEqual({ median: 1, p90: 2 });
    // 7 turns with a call, 1 of them with more than one.
    expect(s.tool_turns).toBe(7);
    expect(s.parallel_pct).toBe(14.3);
  });
});

describe('2. serial single reads', () => {
  it('a run of 3 single-read turns counts; a two-call turn and an edit break it', () => {
    const s = summaryOf(session());
    // Read turns: m1 (two reads), m2, m3, m4, m8 = 5; single-read turns in runs of 3+: m2..m4.
    expect(s.serial).toEqual({ runs: 1, turns_in_runs: 3, read_turns: 5, pct: 60 });
  });

  it('read-only Bash is a read; writing or running is not', () => {
    for (const c of [
      'cat a.txt | head -n 5',
      'sed -n 1,20p src/x.js',
      'grep -rn "foo" src 2>/dev/null',
      'ls -la',
      'cd /work/app && cat README.md',
      'git log --oneline -5',
      'wc -l src/*.js',
      'rg tokenize src',
    ])
      expect(TT.readOnlyBash(c), c).toBe(true);
    for (const c of [
      'sed -i s/a/b/ x.js',
      'cat a > b',
      'rm -rf build',
      'npm test',
      'find . -name "*.tmp" -delete',
      'git commit -m x',
      'cat <<EOF > out.txt\nx\nEOF',
      'node -e "console.log(1)"',
      'cd /work/app',
    ])
      expect(TT.readOnlyBash(c), c).toBe(false);
    expect(TT.isReadCall({ name: 'Read', input: {} })).toBe(true);
    expect(TT.isReadCall({ name: 'Write', input: {} })).toBe(false);
  });
});

describe('3. tool result size per tool', () => {
  it('total and median characters per tool, top 5 by volume, with approximate tokens (chars / 4)', () => {
    const s = summaryOf(session());
    expect(s.tool_output.unit).toBe('chars');
    const top = s.tool_output.top;
    expect(top.length).toBeLessThanOrEqual(5);
    expect(top[0]).toMatchObject({ name: 'Read', results: 2, chars: 5000, median_chars: 2500, approx_tokens: 1250 });
    expect(top[1]).toMatchObject({ name: 'Bash', results: 3, chars: 2000 + 41 + 500 });
    expect(top.map((t: { name: string }) => t.name)).toEqual(['Read', 'Bash', 'Grep', 'Glob', 'Edit']);
  });
});

describe('4. cost above and below the context threshold', () => {
  it('the turns whose context is above the threshold, as a share of cost', () => {
    const s = summaryOf(session());
    expect(s.context.threshold_k).toBe(200);
    expect(s.context.above_turns).toBe(4);
    expect(s.context.below_turns).toBe(5);
    expect(s.context.above_usd + s.context.below_usd).toBeCloseTo(s.usd, 6);
    expect(s.context.above_pct).toBeGreaterThan(70);
    // A higher threshold puts everything below.
    expect(summaryOf(session(), 400).context.above_turns).toBe(0);
  });

  it('the setting: cost.contextThresholdK, default 200, an Advanced row', () => {
    expect(KK.STANDARD.cost.contextThresholdK).toBe(200);
    const row = REG.rowFor('cost.contextThresholdK');
    expect(row).toMatchObject({ level: 'advanced', type: 'integer' });
  });
});

describe('5. turns after a background task notification', () => {
  it('counts the notifications (episodes), their turns and their cost share; a system reminder is no prompt', () => {
    const s = summaryOf(session());
    expect(s.notifications.episodes).toBe(1);
    expect(s.notifications.turns).toBe(2);
    expect(s.notifications.pct).toBeGreaterThan(0);
    expect(s.notifications.usd).toBeLessThan(s.usd);
  });

  it('a "Background command ... completed" text without origin counts too', () => {
    const lines = [
      prompt(0, 'go'),
      ...turn('a1', 1, [text('started')]),
      prompt(500, 'Background command "build" completed (exit code 0)'),
      ...turn('a2', 501, [text('done')]),
    ];
    expect(summaryOf(lines.join('\n')).notifications).toMatchObject({ episodes: 1, turns: 1 });
  });
});

describe('the window', () => {
  it('only the turns with a timestamp in [from, to) count', () => {
    const d = detailOf(session());
    const s = TT.summarize(TT.transcriptStats(d, { from: T0 + 500_000, to: T0 + 700_000, thresholdTokens: 200_000 }));
    expect(s.turns).toBe(2);
    expect(s.notifications.turns).toBe(2);
  });
});

describe('6. a main session that worked in another repo', () => {
  /** A session in ROOT whose tool calls point at `n` paths in `other` and `k` paths in ROOT. */
  function elsewhere(n: number, k: number, other = '/work/other-lib') {
    const lines = [prompt(0, 'Work on the library.')];
    for (let i = 0; i < n; i++) {
      lines.push(...turn(`o${i}`, 10 + i * 2, [read(`r${i}`, `${other}/src/f${i}.js`)]));
      lines.push(results(11 + i * 2, [[`r${i}`, 'x']]));
    }
    for (let i = 0; i < k; i++) {
      lines.push(...turn(`h${i}`, 500 + i * 2, [bash(`b${i}`, `cat ${ROOT}/notes/n${i}.md`)]));
      lines.push(results(501 + i * 2, [[`b${i}`, 'y']]));
    }
    return detailOf(lines.join('\n'));
  }
  const opts = { roots: [ROOT], neutral: ['/tmp'] };

  it('most path calls outside the project root, into one other root: another repo', () => {
    const r = TT.otherRepoCheck(elsewhere(12, 2), opts);
    expect(r).toMatchObject({ other: true, outside: 12, inside: 2, root: '/work/other-lib' });
  });

  it('conservative: too few path calls, or about half outside, is not another repo', () => {
    expect(TT.otherRepoCheck(elsewhere(6, 0), opts).other).toBe(false);
    expect(TT.otherRepoCheck(elsewhere(10, 10), opts).other).toBe(false);
  });

  it('temp and neutral paths do not count; Windows paths compare without case', () => {
    expect(TT.otherRepoCheck(elsewhere(12, 0, '/tmp/scratch'), opts)).toMatchObject({ other: false, outside: 0 });
    const win = (p: string) => p.replace(/^\/work/, 'C:\\Work').replace(/\//g, '\\');
    const lines = [prompt(0, 'x', 'C:\\work\\app')];
    for (let i = 0; i < 12; i++) {
      lines.push(...turn(`w${i}`, 10 + i, [read(`w${i}`, win(`/work/other-lib/f${i}.js`))], SMALL, 'C:\\work\\app'));
      lines.push(...turn(`v${i}`, 100 + i, [read(`v${i}`, win(`/work/app/g${i}.js`))], SMALL, 'C:\\work\\app'));
    }
    const r = TT.otherRepoCheck(detailOf(lines.join('\n')), { roots: ['C:\\work\\app'], neutral: [] });
    expect(r).toMatchObject({ other: false, outside: 12, inside: 12 });
  });

  it('the report keeps such a session out of the groups and lists its cost apart', () => {
    const rep = TT.turnsAndTools({
      transcripts: [
        { group: 'orchestrator', session: 's-orch', main: true, detail: detailOf(session()) },
        { group: 'main session', session: 's-lib', main: true, detail: elsewhere(12, 0) },
        { group: 'track', session: 's-orch', main: false, detail: detailOf(session()) },
      ],
      roots: [ROOT],
      neutral: ['/tmp'],
      thresholdK: 200,
      sessionUsd: new Map([['s-lib', 3.5]]),
    });
    expect(rep.groups.map((g: { group: string }) => g.group)).toEqual(['orchestrator', 'track']);
    expect(rep.otherRepo).toHaveLength(1);
    expect(rep.otherRepo[0]).toMatchObject({ session: 's-lib', root: '/work/other-lib', usd: 3.5, outside: 12 });
    const lines = TT.turnsToolsLines(rep, 'last 28 days');
    expect(lines[0]).toMatch(/^Turns and tools/);
    expect(lines.join('\n')).toMatch(/orchestrator/);
    expect(lines.join('\n')).toMatch(/worked in another repo/);
    expect(lines.join('\n')).not.toMatch(/[\u2013\u2014]/);
  });
});

// ---- Process: `ravenseat cost` reads the transcripts of the window and prints the block (and --json) ----
describe('queue.mjs cost: the Turns and tools block from real files', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { spawnSync } = require('node:child_process');
  const ORCHESTRATOR = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

  it('groups by orchestrator and agent type, and keeps a session that worked in another repo out of the totals', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-turns-'));
    try {
      const root = path.join(folder, 'app');
      const sibling = path.join(folder, 'other-lib');
      fs.mkdirSync(root);
      seedQueue(folder, { projects: {} });
      const configFile = path.join(folder, 'queue.config.json');
      fs.writeFileSync(configFile, JSON.stringify({ cost: { contextThresholdK: 100 } }));
      const now = Date.now();
      const iso = (min: number) => new Date(now - min * 60_000).toISOString();
      // Transcript lines dated within the last hour (the fixture helpers use T0; shift each timestamp).
      const shift = (text: string) =>
        text
          .split('\n')
          .filter(Boolean)
          .map((l) => {
            const r = JSON.parse(l);
            if (r.timestamp) r.timestamp = new Date(Date.parse(r.timestamp) - T0 + now - 3_600_000).toISOString();
            return JSON.stringify(r).split(ROOT).join(root.replace(/\\/g, '/'));
          })
          .join('\n') + '\n';
      const tr = path.join(folder, 'transcripts');
      fs.mkdirSync(path.join(tr, 's-orch', 'subagents'), { recursive: true });
      fs.writeFileSync(path.join(tr, 's-orch.jsonl'), shift(session()));
      fs.writeFileSync(path.join(tr, 's-orch', 'subagents', 'agent-ab12.jsonl'), shift(session()));
      // The session that worked in the sibling folder: 12 reads there.
      const away = [prompt(0, 'Work on the library.')];
      for (let i = 0; i < 12; i++) {
        away.push(...turn(`o${i}`, 10 + i * 2, [read(`r${i}`, `${sibling.replace(/\\/g, '/')}/src/f${i}.js`)]));
        away.push(results(11 + i * 2, [[`r${i}`, 'x']]));
      }
      fs.writeFileSync(path.join(tr, 's-away.jsonl'), shift(away.join('\n')));
      const log = path.join(folder, 'times.jsonl');
      fs.writeFileSync(
        log,
        [
          { time: iso(50), event: 'session', session_id: 's-orch', usd: 2, orchestrator: true },
          { time: iso(40), event: 'session', session_id: 's-away', usd: 7 },
          { time: iso(30), event: 'start', agent_id: 'ab12', agent_type: 'track', track: 'ab12' },
        ]
          .map((r) => JSON.stringify(r))
          .join('\n') + '\n',
      );
      const env = cleanEnv({
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_ROOT: root,
        QUEUE_GIT: root,
        QUEUE_TIME_LOG: log,
        QUEUE_TRANSCRIPTS: tr,
      });
      const run = (...args: string[]) => {
        const r = spawnSync(process.execPath, [path.join(ORCHESTRATOR, 'queue.mjs'), ...args], { encoding: 'utf8', env });
        return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
      };
      const j = run('cost', '--json');
      expect(j.code, j.error).toBe(0);
      const data = JSON.parse(j.out);
      const tt = data.turnsAndTools;
      expect(tt.threshold_k).toBe(100);
      expect(tt.groups.map((g: { group: string }) => g.group)).toEqual(['orchestrator', 'track']);
      expect(tt.groups[0].turns).toBe(9);
      expect(tt.otherRepo).toHaveLength(1);
      expect(tt.otherRepo[0]).toMatchObject({ session: 's-away', usd: 7, usd_source: 'status line' });
      // The other-repo session's $7 is not among the main sessions in the orchestration figures.
      expect(data.orchestration.other.gross_usd).toBe(0);
      expect(data.orchestration.gross_usd).toBe(2);
      const text = run('cost');
      expect(text.code, text.error).toBe(0);
      expect(text.out).toMatch(/Turns and tools/);
      expect(text.out).toMatch(/worked in another repo/);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

// ---- C3 (Code Mode, owner 23.11): REPL calls and their toolsUsed, measurement only ----
// The documented shape is the PostToolUse tool_response of REPL: { code, result, stdout, stderr, toolsUsed }
// (code.claude.com/docs/en/code-mode). Where Claude Code writes it in the transcript is NOT documented: this reads the
// result row's toolUseResult (the field Claude Code uses for a tool's structured result) and counts nothing when it is
// missing. Inner calls by id (repl_ / toolu_cc_, the documented OpenTelemetry prefixes) are counted only when such a
// tool_use row appears; that is undocumented too.
describe('C3: REPL calls (Code Mode) in the Turns and tools block', () => {
  const repl = (id: string, code: string) => use(id, 'REPL', { code });
  /** A tool result row with Claude Code's structured result next to it. */
  const replResult = (sec: number, id: string, toolUseResult: unknown) =>
    JSON.stringify({
      type: 'user',
      timestamp: ts(sec),
      cwd: ROOT,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'done' }] }] },
      toolUseResult,
    });
  function codeSession(): string {
    const lines: string[] = [];
    lines.push(prompt(0, 'Rename the helper everywhere.'));
    // A REPL call whose result lists the tools the code used.
    lines.push(...turn('c1', 1, [repl('r1', 'await $`rg -l helper`')]));
    lines.push(replResult(2, 'r1', { code: 'x', result: 'ok', stdout: '', stderr: '', toolsUsed: ['Bash', 'Read', 'Bash'] }));
    // A REPL call next to a Read, with no toolsUsed in the transcript (absent: counted as a call, nothing inner).
    lines.push(...turn('c2', 3, [repl('r2', '1 + 1'), read('u1', `${ROOT}/a.js`)]));
    lines.push(results(4, [['r2', '2'], ['u1', 'abc']]));
    // A call that carries the documented id prefix of a call from code.
    lines.push(...turn('c3', 5, [use('toolu_cc_1', 'Bash', { command: 'ls' })]));
    lines.push(results(6, [['toolu_cc_1', 'a.js']]));
    // A malformed toolUseResult on a non-REPL call is ignored.
    lines.push(...turn('c4', 7, [read('u2', `${ROOT}/b.js`)]));
    lines.push(replResult(8, 'u2', { toolsUsed: 'Bash' }));
    lines.push(...turn('c5', 9, [text('Renamed.')]));
    return lines.join('\n') + '\n';
  }

  it('the detail keeps toolsUsed per REPL call, only when it is a list of names', () => {
    expect(detailOf(codeSession()).replTools).toEqual({ r1: ['Bash', 'Read', 'Bash'] });
    expect(detailOf(session()).replTools).toEqual({});
  });

  it('counts REPL calls, their turns and cost, the inner calls toolsUsed lists, and calls by code id', () => {
    const s = summaryOf(codeSession());
    expect(s.repl).toMatchObject({
      calls: 2,
      turns: 2,
      listed: 1,
      inner_calls: 3,
      inner_tools: { Bash: 2, Read: 1 },
      by_id: 1,
    });
    expect(s.repl.usd).toBeGreaterThan(0);
    expect(s.repl.pct).toBeGreaterThan(0);
    expect(s.repl.pct).toBeLessThan(100);
    // The REPL call is still one call in its turn, as before: the existing figures do not change meaning.
    expect(s.calls_per_turn).toEqual({ median: 1, p90: 2 });
  });

  it('a session without REPL has no repl figures and no REPL line', () => {
    expect(summaryOf(session()).repl).toBeUndefined();
    const rep = TT.turnsAndTools({ transcripts: [{ group: 'track', session: null, main: false, detail: detailOf(session()) }], roots: [ROOT] });
    expect(TT.turnsToolsLines(rep, 'x').join('\n')).not.toMatch(/REPL/);
  });

  it('merges across transcripts and shows one REPL line for the group', () => {
    const rep = TT.turnsAndTools({
      transcripts: [
        { group: 'track', session: null, main: false, detail: detailOf(codeSession()) },
        { group: 'track', session: null, main: false, detail: detailOf(codeSession()) },
        { group: 'reviewer', session: null, main: false, detail: detailOf(session()) },
      ],
      roots: [ROOT],
    });
    const track = rep.groups.find((g: { group: string }) => g.group === 'track');
    expect(track.repl).toMatchObject({ calls: 4, turns: 4, listed: 2, inner_calls: 6, inner_tools: { Bash: 4, Read: 2 }, by_id: 2 });
    // The output line may name REPL among the top tools by size; the Code Mode line is the one with the counts.
    const lines = TT.turnsToolsLines(rep, 'x').filter((l: string) => /REPL \(Code Mode\)/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/REPL \(Code Mode\) 4 call\(s\) in 4 turn\(s\)/);
    expect(lines[0]).toMatch(/toolsUsed in 2 of 4: 6 inner call\(s\) \(Bash 4, Read 2\)/);
    expect(lines[0]).toMatch(/2 call\(s\) with a code id/);
    expect(lines[0]).not.toMatch(/[–—]/);
  });
});

// ---- TOK-1 (owner 05.12): the context each agent type starts with, so later token ideas have a measuring point ----
// The first model turn of each transcript (the first turn with usage in the one reader's detail): its context (input +
// cache read + cache written). Per group: the agents counted, median and max; a first turn without usable usage is
// skipped and counted as skipped. Display only.
describe('TOK-1: first-turn context per agent type', () => {
  /** A short agent transcript whose first turn starts with `k` thousand tokens of context, then a larger second turn. */
  const agent = (id: string, k: number, start = 0) =>
    [
      prompt(start, 'Your mission is in the prompt file.'),
      ...turn(`${id}-1`, start + 1, [read(`${id}-u1`, `${ROOT}/a.js`)], {
        input_tokens: 3,
        output_tokens: 50,
        cache_read_input_tokens: k * 1000 - 1003,
        cache_creation_input_tokens: 1000,
      }),
      results(start + 2, [[`${id}-u1`, 'x']]),
      ...turn(`${id}-2`, start + 3, [text('Done.')], LARGE),
    ].join('\n') + '\n';
  /** An agent whose first assistant turn carries a usage without any input figures. */
  const noInput = (id: string) =>
    [prompt(0, 'go'), ...turn(`${id}-1`, 1, [text('x')], { output_tokens: 5 }), ...turn(`${id}-2`, 3, [text('y')], SMALL)].join('\n') + '\n';
  /** An agent transcript without any usage (the assistant lines carry none). */
  const noUsage = () =>
    [
      prompt(0, 'go'),
      JSON.stringify({ type: 'assistant', timestamp: ts(1), cwd: ROOT, message: { id: 'n1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'x' }] } }),
    ].join('\n') + '\n';

  it('one transcript: the first turn context, not a later one', () => {
    const s = summaryOf(agent('a', 40));
    expect(s.first_turn).toEqual({ agents: 1, median: 40_000, max: 40_000, skipped: 0 });
  });

  it('two agent types give the right median and max first-turn input, with the count of agents', () => {
    const rep = TT.turnsAndTools({
      transcripts: [
        { group: 'track', session: null, main: false, detail: detailOf(agent('t1', 10)) },
        { group: 'track', session: null, main: false, detail: detailOf(agent('t2', 30)) },
        { group: 'track', session: null, main: false, detail: detailOf(agent('t3', 20)) },
        { group: 'reviewer', session: null, main: false, detail: detailOf(agent('r1', 60)) },
        { group: 'reviewer', session: null, main: false, detail: detailOf(agent('r2', 40)) },
      ],
      roots: [ROOT],
    });
    const by = (g: string) => rep.groups.find((x: { group: string }) => x.group === g).first_turn;
    expect(by('track')).toEqual({ agents: 3, median: 20_000, max: 30_000, skipped: 0 });
    expect(by('reviewer')).toEqual({ agents: 2, median: 50_000, max: 60_000, skipped: 0 });
    const lines = TT.turnsToolsLines(rep, 'x').join('\n');
    expect(lines).toMatch(/first turn context median 20k, max 30k over 3 agent\(s\)/);
    expect(lines).toMatch(/first turn context median 50k, max 60k over 2 agent\(s\)/);
    expect(lines).not.toMatch(/[–—]/);
  });

  it('a first turn without usage is skipped and counted as skipped, never as 0', () => {
    const rep = TT.turnsAndTools({
      transcripts: [
        { group: 'track', session: null, main: false, detail: detailOf(agent('t1', 10)) },
        { group: 'track', session: null, main: false, detail: detailOf(noInput('t2')) },
        { group: 'track', session: null, main: false, detail: detailOf(noUsage()) },
      ],
      roots: [ROOT],
    });
    expect(rep.groups[0].first_turn).toEqual({ agents: 1, median: 10_000, max: 10_000, skipped: 2 });
    expect(TT.turnsToolsLines(rep, 'x').join('\n')).toMatch(/over 1 agent\(s\), 2 skipped without usage/);
  });

  it('a transcript whose first turn is before the window does not count (the agent started earlier)', () => {
    const d = detailOf(agent('a', 40));
    const s = TT.summarize(TT.transcriptStats(d, { from: T0 + 2_000, thresholdTokens: 200_000 }));
    expect(s.turns).toBe(1);
    expect(s.first_turn).toEqual({ agents: 0, median: null, max: null, skipped: 0 });
  });
});

// TOK-3 step 1: a whole Read (no offset, no limit) of a saved tool output (<session>/tool-results/<id>.txt) is counted
// per group, with the characters it brought back. Measurement only: the owner decides on a deny rule with the numbers.
describe('TOK-3: whole Reads of saved tool outputs', () => {
  const SAVED = '/home/u/.claude/projects/p/sess-1/tool-results/toolu_01abc.txt';
  const WIN_SAVED = 'C:\\Users\\u\\.claude\\projects\\p\\sess-1\\tool-results\\b2.txt';
  const agent = () =>
    [
      prompt(0, 'go'),
      ...turn('k1', 1, [read('k-u1', SAVED)]),
      results(2, [['k-u1', 'x'.repeat(20_000)]]),
      ...turn('k2', 3, [use('k-u2', 'Read', { file_path: SAVED, offset: 1, limit: 100 })]),
      results(4, [['k-u2', 'y'.repeat(3_000)]]),
      ...turn('k3', 5, [read('k-u3', WIN_SAVED), read('k-u4', `${ROOT}/tool-results/a.txt`)]),
      results(6, [['k-u3', 'z'.repeat(8_000)], ['k-u4', 'w'.repeat(9_000)]]),
      ...turn('k4', 7, [use('k-u5', 'Read', { file_path: SAVED, limit: 50 })]),
      results(8, [['k-u5', 'v'.repeat(500)]]),
    ].join('\n') + '\n';

  it('counts only whole Reads under tool-results/, with their characters; offset or limit, or another file, do not count', () => {
    expect(summaryOf(agent()).tool_output_reads).toEqual({ count: 2, chars: 28_000, approx_tokens: 7_000 });
  });

  it('the group line says the count and the size; none gives no line', () => {
    const rep = TT.turnsAndTools({
      transcripts: [
        { group: 'track', session: null, main: false, detail: detailOf(agent()) },
        { group: 'track', session: null, main: false, detail: detailOf(agent()) },
      ],
      roots: [ROOT],
    });
    expect(rep.groups[0].tool_output_reads).toEqual({ count: 4, chars: 56_000, approx_tokens: 14_000 });
    const lines = TT.turnsToolsLines(rep, 'x').join('\n');
    expect(lines).toMatch(/whole reads of saved tool outputs 4, 56k chars \(~14k tokens\)/);
    expect(lines).not.toMatch(/[–—]/);
    const none = TT.turnsAndTools({ transcripts: [{ group: 'track', session: null, main: false, detail: detailOf(session()) }], roots: [ROOT] });
    expect(none.groups[0].tool_output_reads).toEqual({ count: 0, chars: 0, approx_tokens: 0 });
    expect(TT.turnsToolsLines(none, 'x').join('\n')).not.toMatch(/saved tool outputs/);
  });
});

// ---- COST-BIGFILE-1 (KS-S39 r2): the cli/cost.mjs wiring around lib/transcriptWindow.js, through the command ----
// Small limits through RAVENSEAT_COST_MAX_FILE and RAVENSEAT_COST_READ_BUDGET (a test seam). A transcript over the cap is
// read from the window start: in-window turns at the head of the file (which a read from byte 0 would count) must not
// reach Turns and tools or Waste, and `cost --polls` must share one read budget between the subagent and main scans.
describe('queue.mjs cost: a transcript over the cap is read from the window start (COST-BIGFILE-1 wiring)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { spawnSync } = require('node:child_process');
  const ORCHESTRATOR = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

  /** One prompt and one assistant turn at `at` (epoch ms). */
  const bigTurn = (id: string, at: number, cwd: string): string[] => {
    const t = new Date(at).toISOString();
    return [
      JSON.stringify({ type: 'user', timestamp: t, cwd, message: { role: 'user', content: `go ${id}` } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: t,
        cwd,
        version: '2.1.320',
        message: { id, role: 'assistant', model: 'claude-opus-5-5', usage: SMALL, content: [{ type: 'text', text: `done ${id}` }] },
      }),
    ];
  };

  function setup() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bigfile-'));
    const root = path.join(folder, 'app');
    fs.mkdirSync(root);
    seedQueue(folder, { projects: {} });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const tr = path.join(folder, 'transcripts');
    fs.mkdirSync(tr, { recursive: true });
    const log = path.join(folder, 'times.jsonl');
    const now = Date.now();
    fs.writeFileSync(
      log,
      `${[
        { time: new Date(now - 50 * 60_000).toISOString(), event: 'session', session_id: 's-orch', usd: 2, orchestrator: true },
        { time: new Date(now - 30 * 60_000).toISOString(), event: 'start', agent_id: 'ab12', agent_type: 'track', track: 'ab12' },
      ]
        .map((r) => JSON.stringify(r))
        .join('\n')}\n`,
    );
    const run = (extra: Record<string, string>, ...args: string[]) => {
      const env = cleanEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: root, QUEUE_GIT: root, QUEUE_TIME_LOG: log, QUEUE_TRANSCRIPTS: tr, ...extra });
      const r = spawnSync(process.execPath, [path.join(ORCHESTRATOR, 'queue.mjs'), ...args], { encoding: 'utf8', env });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    return { folder, tr, now, run, cwd: root.replace(/\\/g, '/') };
  }

  it('Turns and tools and Waste count only the rows from the start byte; the file is named as read in part', () => {
    const s = setup();
    try {
      const old = s.now - 400 * 86_400_000;
      // Head: 3 turns inside the window (a read from byte 0 would count them), then old filler, then the 2 tail turns.
      const head = [0, 1, 2].flatMap((i) => bigTurn(`head${i}`, s.now - 40 * 60_000 + i * 1000, s.cwd));
      const filler = Array.from({ length: 300 }, (_, i) => JSON.stringify({ type: 'system', timestamp: new Date(old + i).toISOString(), pad: 'f'.repeat(150) }));
      const tail = [0, 1].flatMap((i) => bigTurn(`tail${i}`, s.now - 10 * 60_000 + i * 1000, s.cwd));
      const body = `${[...head, ...filler, ...tail].join('\n')}\n`;
      fs.writeFileSync(path.join(s.tr, 's-orch.jsonl'), body);
      const tailBytes = Buffer.byteLength(`${tail.join('\n')}\n`);
      // The cap ends inside the filler: the read starts at an old row there, after the head.
      const cap = String(tailBytes + 20_000);
      expect(Buffer.byteLength(body)).toBeGreaterThan(tailBytes + 40_000);
      const j = s.run({ RAVENSEAT_COST_MAX_FILE: cap }, 'cost', '--json');
      expect(j.code, j.error).toBe(0);
      const data = JSON.parse(j.out);
      const orch = data.turnsAndTools.groups.find((g: { group: string }) => g.group === 'orchestrator');
      expect(orch.turns).toBe(2);
      expect(data.turnsAndTools.partial).toHaveLength(1);
      expect(data.turnsAndTools.oversized).toEqual([]);
      // Waste's counted rounds in the window: the 2 tail turns only (the 3 head turns sit before the start byte).
      expect(data.waste.rounds).toBe(2);
      expect(data.waste.skipped.files).toBe(0);
      const t = s.run({ RAVENSEAT_COST_MAX_FILE: cap }, 'cost');
      expect(t.code, t.error).toBe(0);
      expect(t.out).toMatch(/Read in part \(over 0 MiB, from the window start on\): 1 transcript\(s\)/);
      expect(t.out).toMatch(/s-orch\.jsonl: .* MiB read/);
    } finally {
      fs.rmSync(s.folder, { recursive: true, force: true });
    }
  });

  it('cost --polls shares one budget between the subagent scan and the main scan', () => {
    const s = setup();
    try {
      const at = s.now - 20 * 60_000;
      const agent = `${[0, 1, 2].flatMap((i) => bigTurn(`a${i}`, at + i * 1000, s.cwd)).join('\n')}\n`;
      const main = `${[0, 1, 2].flatMap((i) => bigTurn(`m${i}`, at + i * 1000, s.cwd)).join('\n')}\n`;
      fs.mkdirSync(path.join(s.tr, 's-orch', 'subagents'), { recursive: true });
      fs.writeFileSync(path.join(s.tr, 's-orch', 'subagents', 'agent-ab12.jsonl'), agent);
      fs.writeFileSync(path.join(s.tr, 's-orch.jsonl'), main);
      const a = Buffer.byteLength(agent);
      const m = Buffer.byteLength(main);
      // Each fits alone, both do not: the main scan (read second) must see what the subagent scan spent.
      const budget = String(Math.max(a, m) + Math.floor(Math.min(a, m) / 2));
      const j = s.run({ RAVENSEAT_COST_READ_BUDGET: budget }, 'cost', '--polls', '--json');
      expect(j.code, j.error).toBe(0);
      const rep = JSON.parse(j.out);
      expect(rep.scan).toMatchObject({ files: 1, skipped: 0, bytes: a });
      expect(rep.mainScan).toMatchObject({ files: 0, skipped: 1, bytes: 0 });
      expect(rep.budgetCut).toBe(true);
    } finally {
      fs.rmSync(s.folder, { recursive: true, force: true });
    }
  });
});
