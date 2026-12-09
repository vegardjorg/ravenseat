// =============================================================
// awayMode.test.ts: while the owner is away no guard asks; the line is queued as owner question ask-<n> (AUTO-2).
//
// Why (plans/reports/auto-1-dialog-inventory.md): main-session guard asks sat 12 h 10 min in 7 days in dialogs no one
// saw, and the orchestrator and every track behind it stood still. Away mode turns each such ask into a deny that says
// the exact line was queued, and the owner applies the approved ones in one round.
//
// Locks, where each rule is enforced:
//   - RED FIRST, through the real push guard hook: `ravenseat merge X --allow-guard` with away on gives deny plus exactly
//     one queued ask and one owner question; the same line at home still asks (hook-push-guard.mjs, lib/awayMode.js);
//   - the same line twice reuses its ask: no second question (lib/awayMode.js queueAsk);
//   - a line that applies or answers queued asks is denied with no new entry (answersAsks);
//   - awayNow: the switch, approvals.mode queue, and night only inside the window (lib/awayMode.js);
//   - forMode with away: every ask (approval or not) is a deny that names the ask; an unread rule says rewrite it
//     readable (lib/approvalAsk.js awayDeny);
//   - applyPlan: runs only a "Run it" answered by the owner whose question still holds the line (lib/awayMode.js);
//   - away apply runs an approved line once and marks it applied (cli/away.mjs).
// Runs against a temporary project (QUEUE_FOLDER, QUEUE_ROOT, QUEUE_TIME_LOG). Never the main repo or the real log.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..');
const PUSH_HOOK = path.join(ORCH, 'hook-push-guard.mjs');

const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true });
});

function project(config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-away-'));
  temporary.push(folder);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...config }));
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
  const env = cleanEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
  const push = (command: string) => {
    const r = spawnSync(process.execPath, [PUSH_HOOK], {
      input: JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_input: { command, description: 'Merge X past the stop' }, cwd: folder }),
      encoding: 'utf8',
      env,
      cwd: folder,
      timeout: 30_000,
    });
    return JSON.parse(r.stdout || '{}').hookSpecificOutput ?? {};
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
  const asks = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, 'queued-asks.json'), 'utf8'));
    } catch {
      return {};
    }
  };
  const awayOn = () => fs.writeFileSync(path.join(folder, 'away.json'), JSON.stringify({ on: true }));
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: folder, timeout: 30_000 });
  return { folder, env, push, queue, asks, awayOn, cli };
}

const LINE = 'ravenseat merge X --allow-guard';

describe('red first: an override line in away mode is a deny plus one owner question; at home it still asks', () => {
  it('at home: ask, nothing queued', () => {
    const p = project();
    const h = p.push(LINE);
    expect(h.permissionDecision).toBe('ask');
    expect(p.asks()).toEqual({});
    expect(p.queue().question ?? {}).toEqual({});
  });

  it('away: deny that names ask-1, one queued ask with the exact line, one owner question', () => {
    const p = project();
    p.awayOn();
    const h = p.push(LINE);
    expect(h.permissionDecision).toBe('deny');
    expect(h.permissionDecisionReason).toContain('Queued for the owner as ask-1');
    expect(h.permissionDecisionReason).toContain('never retry this line another way');
    const asks = p.asks();
    expect(Object.keys(asks)).toEqual(['ask-1']);
    expect(asks['ask-1']).toMatchObject({ command: LINE, tool: 'Bash', rule: 'override-flag', tasks: ['X'], status: 'queued', question: true });
    const q = p.queue().question ?? {};
    expect(Object.keys(q)).toEqual(['ask-1']);
    expect(q['ask-1'].text).toContain(LINE);
    expect(q['ask-1']).toMatchObject({ category: 'security', recommendation: 'Run it', choices: ['Run it', 'Leave it'] });
    expect(q['ask-1'].context).toContain('Merge X past the stop');
    // The same line again: the same ask, no second question.
    expect(p.push(LINE).permissionDecisionReason).toContain('ask-1');
    expect(Object.keys(p.asks())).toEqual(['ask-1']);
    expect(Object.keys(p.queue().question)).toEqual(['ask-1']);
  });
});

describe('the write guard: a control file write away is a deny plus a queued "proposed write", never the content', () => {
  it('at home ask; away deny with ask-1 holding the path', () => {
    const p = project();
    const hook = path.join(ORCH, 'hook-write-guard.mjs');
    const file = path.join(p.folder, 'CLAUDE.md');
    const write = () => {
      const r = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ session_id: 's1', tool_name: 'Write', tool_input: { file_path: file, content: 'fake-secret-body' }, cwd: p.folder }),
        encoding: 'utf8',
        env: p.env,
        cwd: p.folder,
        timeout: 30_000,
      });
      return JSON.parse(r.stdout || '{}').hookSpecificOutput ?? {};
    };
    expect(write().permissionDecision).toBe('ask');
    p.awayOn();
    const h = write();
    expect(h.permissionDecision).toBe('deny');
    expect(h.permissionDecisionReason).toContain('Queued for the owner as ask-1');
    const rec = p.asks()['ask-1'];
    expect(rec).toMatchObject({ tool: 'Write', rule: 'override-control-file', status: 'queued' });
    expect(rec.command).toContain('CLAUDE.md (proposed write)');
    expect(JSON.stringify(p.asks())).not.toContain('fake-secret-body');
  });
});

describe('lib/awayMode.js', () => {
  const AW = require('../awayMode.js');

  it('awayNow: the switch, approvals.mode queue, and night only inside the window', () => {
    const at = (h: number) => new Date(2026, 11, 9, h, 30).getTime();
    expect(AW.awayNow({}, { on: false }, { now: at(3) })).toMatchObject({ on: false, mode: 'ask' });
    expect(AW.awayNow({}, { on: true }, { now: at(12) })).toMatchObject({ on: true, why: 'switch' });
    expect(AW.awayNow({ approvals: { mode: 'queue' } }, { on: false }, { now: at(12) })).toMatchObject({ on: true, why: 'mode' });
    const night = { approvals: { mode: 'night' } };
    expect(AW.awayNow(night, {}, { now: at(3), nightWindow: '23-06' })).toMatchObject({ on: true, why: 'night' });
    expect(AW.awayNow(night, {}, { now: at(12), nightWindow: '23-06' }).on).toBe(false);
    expect(AW.awayNow(night, {}, { now: at(3), nightWindow: 'nonsense' }).on).toBe(true); // the default 23-06
    expect(AW.modeOf({ approvals: { mode: 'sometimes' } })).toBe('ask');
  });

  it('summary: the mode, the switch and the open asks in one line (doctor row away-mode)', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-away-s-'));
    temporary.push(folder);
    expect(AW.summary({}, folder).text).toBe('approvals.mode ask, at home, 0 queued ask(s) open');
    AW.writeState(folder, { on: true, by: 'owner' });
    AW.writeAsks(folder, { 'ask-1': { status: 'queued' }, 'ask-2': { status: 'applied' } });
    expect(AW.summary({}, folder)).toMatchObject({ on: true, open: 1, text: 'approvals.mode ask, away (ravenseat away on), 1 queued ask(s) open' });
    AW.writeState(folder, { on: false });
    expect(AW.summary({ approvals: { mode: 'queue' } }, folder).text).toContain('away (approvals.mode queue)');
  });

  it('a line that applies or answers queued asks is denied with no new entry', () => {
    const p = project();
    p.awayOn();
    expect(AW.answersAsks('ravenseat away apply --by owner')).toBe(true);
    expect(AW.answersAsks('ravenseat resolve ask-3 --choice 1 --by owner')).toBe(true);
    expect(AW.answersAsks(LINE)).toBe(false);
    const h = p.push('ravenseat resolve ask-3 --choice 1 --by owner');
    expect(h.permissionDecision).toBe('deny');
    expect(h.permissionDecisionReason).toContain('it is not queued again');
    expect(p.asks()).toEqual({});
  });

  it('queueAsk: next id, reuse of the open line, and a failed registration still queues', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-away-u-'));
    temporary.push(folder);
    const seen: unknown[] = [];
    const register = (q: unknown) => (seen.push(q), false);
    const a = AW.queueAsk({ folder, command: 'git push origin main', tool: 'Bash', rule: 'push-questions', cwd: folder, register });
    expect(a).toEqual({ id: 'ask-1', reused: false, registered: false });
    expect(AW.queueAsk({ folder, command: 'git push origin main', rule: 'push-questions', cwd: folder, register })).toMatchObject({ id: 'ask-1', reused: true });
    expect(AW.queueAsk({ folder, command: 'ravenseat approve Y --by owner', rule: 'override-by-owner', cwd: folder, register }).id).toBe('ask-2');
    expect(seen).toHaveLength(2);
    expect((seen[0] as Record<string, { category: string }>)['ask-1'].category).toBe('technical');
  });

  it('applyPlan: only a "Run it" by the owner whose question still holds the line runs', () => {
    const asks = {
      'ask-1': { command: 'L1', status: 'queued' },
      'ask-2': { command: 'L2', status: 'queued' },
      'ask-3': { command: 'L3', status: 'queued' },
      'ask-4': { command: 'L4', status: 'queued' },
      'ask-5': { command: 'L5', status: 'queued' },
      'ask-6': { command: 'L6', status: 'applied' },
    };
    const queue = {
      question: { 'ask-1': { text: 'Run? L1' }, 'ask-2': { text: 'Run? L2' }, 'ask-3': { text: 'Run? changed' }, 'ask-4': { text: 'Run? L4' } },
      resolved: ['ask-1', 'ask-2', 'ask-3', 'ask-4'],
      resolutions: {
        'ask-1': { answer: 'Run it', by: 'owner' },
        'ask-2': { answer: 'Run it', by: 'orchestrator' },
        'ask-3': { answer: 'Run it', by: 'theBoard' },
        'ask-4': { answer: 'Leave it', by: 'owner' },
      },
    };
    const plan = AW.applyPlan(asks, queue);
    expect(plan.run).toEqual(['ask-1']);
    expect(plan.skip).toEqual(['ask-4']);
    expect(plan.wait).toEqual(['ask-5']);
    expect(plan.refuse.map((r: { id: string }) => r.id)).toEqual(['ask-2', 'ask-3']);
    expect(AW.applyPlan(asks, queue, ['ask-4']).run).toEqual([]);
  });

  it('away apply runs an approved line once and marks it applied', () => {
    const p = project();
    const target = path.join(p.folder, 'applied.txt');
    const line = `node -e "require('fs').appendFileSync('applied.txt','1')"`;
    fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), JSON.stringify({ 'ask-1': { command: line, tool: 'Bash', rule: 'override-flag', cwd: p.folder, status: 'queued' } }));
    fs.writeFileSync(
      path.join(p.folder, 'queue.json'),
      JSON.stringify({
        tasks: [],
        question: { 'ask-1': { type: 'question', text: `Run this? ${line}`, choices: ['Run it', 'Leave it'] } },
        resolved: ['ask-1'],
        resolutions: { 'ask-1': { answer: 'Run it', by: 'owner' } },
      }),
    );
    // cli/away.mjs through a runner (the queue.mjs dispatch line is the orchestrator's wiring).
    const runner = path.join(p.folder, 'run-away.mjs');
    fs.writeFileSync(runner, `import(${JSON.stringify(pathToFileURL(path.join(ORCH, 'cli', 'away.mjs')).href)}).then((m) => m.cmdAway());\n`);
    const run = () => spawnSync(process.execPath, [runner, 'away', 'apply', '--by', 'owner'], { encoding: 'utf8', env: p.env, cwd: p.folder, timeout: 60_000 });
    const r = run();
    expect(r.stdout).toContain('ask-1: applied');
    expect(fs.readFileSync(target, 'utf8')).toBe('1');
    expect(p.asks()['ask-1']).toMatchObject({ status: 'applied', done_by: 'owner' });
    run();
    expect(fs.readFileSync(target, 'utf8')).toBe('1'); // once
  });
});

describe('lib/approvalAsk.js forMode with away', () => {
  const AA = require('../approvalAsk.js');
  it('every ask, approval or not, is a deny that names the ask; unread says rewrite it readable; a deny stays', () => {
    const push = AA.forMode({ decision: 'ask', rule: 'push-questions', reason: 'Push?' }, 'default', { away: { id: 'ask-2' } });
    expect(push).toMatchObject({ decision: 'deny', away: 'ask-2' });
    expect(push.reason).toMatch(/^Push\? Queued for the owner as ask-2/);
    const unread = AA.forMode({ decision: 'ask', rule: 'override-unread', approval: true, reason: 'Approval: x.' }, 'auto', { away: { id: 'ask-3' } });
    expect(unread.reason).toContain('rewrite it readable');
    const deny = { decision: 'deny', rule: 'network-call', reason: 'No.' };
    expect(AA.forMode(deny, 'default', { away: { id: 'ask-4' } })).toBe(deny);
    expect(AA.forMode({ decision: 'ask', approval: true, reason: 'r' }, 'default', { away: null }).decision).toBe('ask');
  });
});
