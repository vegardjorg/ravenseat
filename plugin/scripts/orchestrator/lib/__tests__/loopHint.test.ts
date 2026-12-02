// =============================================================
// loopHint.test.ts: the loop line to a track (A1, lib/loopHint.js, hook-tool-trouble.mjs, hook-track-context.mjs).
//
// Locks: the same normalized failure counts again only after a file edit; at loopHint.repeats (default 3) the track gets
// one neutral additionalContext line naming the tool, the failure and the count, once per signature; a plain rerun
// without edits, another failure or the setting off gives no line; only the signature id is kept, never the error
// text; the hook always exits 0 and never denies; hook-track-context.mjs counts a track's successful edits.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LH = require('../loopHint.js');
const TT = require('../toolTrouble.js');
const HOOK = path.resolve(__dirname, '..', '..', 'hook-tool-trouble.mjs');
const TRACK_HOOK = path.resolve(__dirname, '..', '..', 'hook-track-context.mjs');

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

const failure = (agent: string, error: string, command = 'npx vitest run a.test.ts') => ({
  hook_event_name: 'PostToolUseFailure',
  agent_id: agent,
  agent_type: 'track',
  tool_name: 'Bash',
  tool_input: { command },
  error,
  is_interrupt: false,
});
const edit = (agent: string) => ({
  hook_event_name: 'PostToolUse',
  agent_id: agent,
  agent_type: 'track',
  tool_name: 'Edit',
  tool_input: { file_path: 'x.js' },
  tool_response: {},
});

describe('loopHint: the pure parts', () => {
  it('the signature ignores line numbers, times and paths, and keeps the tool and the error line apart', () => {
    const a = LH.signature({ tool: { name: 'Bash', input: { command: 'npx tsc' } }, error: 'src/a.ts(12,5): error TS2345: bad at 10:01:02' });
    const b = LH.signature({ tool: { name: 'Bash', input: { command: 'npx tsc' } }, error: 'src/a.ts(40,9): error TS2345: bad at 11:22:33' });
    const c = LH.signature({ tool: { name: 'Bash', input: { command: 'npx tsc' } }, error: 'src/a.ts(40,9): error TS2322: bad' });
    expect(a.id).toMatch(/^[0-9a-f]{12}$/);
    expect(a.id).toBe(b.id);
    expect(a.id).not.toBe(c.id);
    expect(LH.signature({ tool: { name: 'Bash' }, error: '' })).toBeNull();
  });

  it('step counts a repeat only after an edit, and sets hinted once at the threshold', () => {
    let e = LH.step(undefined, 0, 3, 't1');
    expect(e).toEqual({ n: 1, edits: 0, at: 't1', hinted: null });
    e = LH.step(e, 0, 3, 't2'); // a rerun with no edit
    expect(e.n).toBe(1);
    e = LH.step(e, 2, 3, 't3');
    e = LH.step(e, 3, 3, 't4');
    expect(e).toEqual({ n: 3, edits: 3, at: 't4', hinted: 't4' });
    e = LH.step(e, 5, 3, 't5');
    expect(e.hinted).toBe('t4');
  });

  it('the setting: on with 3 by default, off with enabled false, a bad repeats falls back to 3', () => {
    expect(LH.setting({})).toEqual({ on: true, repeats: 3 });
    expect(LH.setting({ loopHint: { enabled: false } }).on).toBe(false);
    expect(LH.setting({ loopHint: { repeats: 1 } }).repeats).toBe(3);
    expect(LH.setting({ loopHint: { repeats: 5 } }).repeats).toBe(5);
  });

  it('the line mirrors the tool, the failure and the count, with no stop word and no reviewer', () => {
    const line = LH.text({ tool: 'Bash', excerpt: 'error TS2345: bad' }, 3);
    expect(line).toMatch(/Bash/);
    expect(line).toMatch(/error TS2345: bad/);
    expect(line).toMatch(/3 times/);
    expect(line).not.toMatch(/stop|review|must|should/i);
  });
});

describe('the hooks', () => {
  function project(config: object = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-loop-hint-'));
    temporary.push(folder);
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', ...config }));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      LOOP_HINT_STATE: path.join(folder, 'loop-state'),
      TRACK_CONTEXT_STATE: path.join(folder, 'track-state'),
    } as NodeJS.ProcessEnv;
    const run = (script: string, input: unknown) =>
      spawnSync(process.execPath, [script], { input: JSON.stringify(input), encoding: 'utf8', env, cwd: folder });
    const fail = (agent: string, error: string) => run(HOOK, failure(agent, error));
    const edited = (agent: string) => run(TRACK_HOOK, edit(agent));
    const saved = () => JSON.parse(fs.readFileSync(path.join(folder, TT.FILE), 'utf8'));
    return { folder, fail, edited, saved };
  }
  const line = (stdout: string) => (stdout ? JSON.parse(stdout).hookSpecificOutput : null);

  it('the third time the same failure comes back after edits, the track gets one line; a fourth gets none', () => {
    const p = project();
    const err = (n: number) => `Exit code 1\nFAIL a.test.ts > adds\nAssertionError: expected ${n} to be 2 at a.test.ts:${10 + n}:5`;
    const outs: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const r = p.fail('ag1', err(i));
      expect(r.status).toBe(0);
      outs.push(r.stdout);
      expect(p.edited('ag1').status).toBe(0);
    }
    expect(outs[0] + outs[1]).toBe('');
    const h = line(outs[2]);
    expect(h.hookEventName).toBe('PostToolUseFailure');
    expect(h.additionalContext).toMatch(/same Bash failure .* 3 times, with file edits between/);
    expect(h.permissionDecision).toBeUndefined();
    expect(outs[3]).toBe('');
    // Only the id, the counts and the times: never the error text.
    const s = p.saved();
    expect(Object.keys(s.ag1.loop)).toHaveLength(1);
    expect(JSON.stringify(s)).not.toMatch(/AssertionError|a\.test\.ts/);
  }, 60_000);

  it('a rerun without edits, or the setting off, gives no line', () => {
    const p = project();
    for (let i = 0; i < 4; i++) expect(p.fail('ag2', 'Exit code 1\nError: same thing').stdout).toBe('');
    const off = project({ loopHint: { enabled: false } });
    for (let i = 0; i < 4; i++) {
      expect(off.fail('ag3', 'Exit code 1\nError: same thing').stdout).toBe('');
      off.edited('ag3');
    }
    expect(off.saved().ag3.loop).toBeUndefined();
  }, 60_000);
});
