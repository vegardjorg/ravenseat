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
//   - away apply runs an approved line once and marks it applied (cli/away.mjs);
//   - AUTO-2b: no .env value in the away deny text (approvalAsk.js awayReason), and a queued-asks.json that does not
//     parse is named by away status, summary and apply (awayMode.js ASKS_BROKEN, asksTrouble).
// Runs against a temporary project (QUEUE_FOLDER, QUEUE_ROOT, QUEUE_TIME_LOG). Never the main repo or the real log.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const PUSH_HOOK = path.join(ORCH, 'hook-push-guard.mjs');

const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true });
});

function project(config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-away-'));
  temporary.push(folder);
  const configFile = path.join(folder, 'queue.config.json');
  // ASK-OFF (owner 10.12): approvals.ask is off by default; away mode turns the main session's asks into queued
  // denies, so these projects switch the asks on.
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', approvals: { ask: true }, ...config }));
  seedQueue(folder);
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
  // cli/away.mjs through a runner (the queue.mjs dispatch line is the orchestrator's wiring).
  const away = (...args: string[]) => {
    const runner = path.join(folder, 'run-away.mjs');
    if (!fs.existsSync(runner))
      fs.writeFileSync(runner, `import(${JSON.stringify(pathToFileURL(path.join(ORCH, 'cli', 'away.mjs')).href)}).then((m) => m.cmdAway());\n`);
    return spawnSync(process.execPath, [runner, 'away', ...args], { encoding: 'utf8', env, cwd: folder, timeout: 90_000 });
  };
  return { folder, env, push, queue, asks, awayOn, cli, away };
}

const LINE = 'ravenseat merge X --allow-guard';
const AT = '2026-12-09T10:00:00.000Z';
const LATER = '2026-12-09T10:01:00.000Z';
type P = ReturnType<typeof project>;

// A record made the way the hook makes it (lib/awayMode.js bindOf, questionText), its question, and the owner's
// "Run it" a minute later.
function approved(p: P, command: string, extra: Record<string, unknown> = {}, answer: Record<string, unknown> = {}) {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const rec: Record<string, unknown> = { command, tool: 'Bash', rule: 'override-flag', tasks: [], cwd: p.folder, at: AT, status: 'queued', question: true, ...extra };
  // AUTO-2c: the bind is a keyed MAC with the data folder's key (lib/awayMode.js bindKey).
  if (typeof AW.bindOf === 'function') rec.bind = typeof AW.bindKey === 'function' ? AW.bindOf(rec, AW.bindKey(p.folder)) : AW.bindOf(rec);
  fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), JSON.stringify({ 'ask-1': rec }));
  fs.writeFileSync(
    path.join(p.folder, 'queue.json'),
    JSON.stringify({
      tasks: [],
      question: { 'ask-1': { type: 'question', text: AW.questionText(rec), choices: ['Run it', 'Leave it'] } },
      resolved: ['ask-1'],
      resolutions: { 'ask-1': { answer: 'Run it', by: 'owner', time: LATER, ...answer } },
    }),
  );
  return rec;
}

/** Waits (at most ms) until fn gives a truthy value: the owner question is registered by a detached child. */
async function until<T>(fn: () => T, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe('red first: an override line in away mode is a deny plus one owner question; at home it still asks', () => {
  it('at home: ask, nothing queued', () => {
    const p = project();
    const h = p.push(LINE);
    expect(h.permissionDecision).toBe('ask');
    expect(p.asks()).toEqual({});
    expect(p.queue().question ?? {}).toEqual({});
  });

  it('away: deny that names ask-1, one queued ask with the exact line, one owner question', async () => {
    const p = project();
    p.awayOn();
    const h = p.push(LINE);
    expect(h.permissionDecision).toBe('deny');
    expect(h.permissionDecisionReason).toContain('Queued for the owner as ask-1');
    expect(h.permissionDecisionReason).toContain('never retry this line another way');
    // The question is registered by a detached child (SEC-M4): the hook does not wait for the queue CLI.
    await until(() => p.asks()['ask-1']?.question === true);
    const asks = p.asks();
    expect(Object.keys(asks)).toEqual(['ask-1']);
    expect(asks['ask-1']).toMatchObject({ command: LINE, tool: 'Bash', rule: 'override-flag', tasks: ['X'], status: 'queued', question: true });
    expect(asks['ask-1'].bind).toMatch(/^[0-9a-f]{16}$/);
    expect(asks['ask-1'].reason).toContain('--allow-guard');
    const q = p.queue().question ?? {};
    expect(Object.keys(q)).toEqual(['ask-1']);
    // Exactly the text apply compares (lib/awayMode.js questionText), with the line, the folder and the check.
    expect(q['ask-1'].text).toBe(require('../../../../plugin/scripts/orchestrator/lib/awayMode.js').questionText(asks['ask-1']));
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

// HF2-PUSH (HF2-OWNER find): the owner-record ask (a write to the spent owner record) went to forMode without away, so
// away mode left a dialog waiting. Both guards now queue it and deny, as every other main-session ask.
describe('the owner-record ask goes through away mode (push and write guard)', () => {
  it('push guard: at home ask; away deny with ask-1', () => {
    const p = project();
    const line = `rm ${path.join(p.folder, 'owner-said-spent', 'k1').replace(/\\/g, '/')}`;
    expect(p.push(line).permissionDecision).toBe('ask');
    p.awayOn();
    const h = p.push(line);
    expect(h.permissionDecision).toBe('deny');
    expect(h.permissionDecisionReason).toContain('Queued for the owner as ask-1');
    expect(p.asks()['ask-1']).toMatchObject({ rule: 'owner-record-write', status: 'queued' });
  });
  it('write guard: at home ask; away deny with ask-1 holding the path', () => {
    const p = project();
    const hook = path.join(ORCH, 'hook-write-guard.mjs');
    const file = path.join(p.folder, 'owner-said-spent', 'k1');
    const write = () => {
      const r = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ session_id: 's1', tool_name: 'Write', tool_input: { file_path: file, content: '' }, cwd: p.folder }),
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
    expect(p.asks()['ask-1']).toMatchObject({ tool: 'Write', rule: 'owner-record-write', status: 'queued' });
  });
});

describe('lib/awayMode.js', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');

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
    AW.updateAsks(folder, () => ({ 'ask-1': { status: 'queued', question: true }, 'ask-2': { status: 'applied' } }));
    expect(AW.summary({}, folder)).toMatchObject({ on: true, open: 1, text: 'approvals.mode ask, away (ravenseat away on), 1 queued ask(s) open' });
    // A line whose owner question was not registered (the detached child failed) is named.
    AW.updateAsks(folder, () => ({ ...AW.readAsks(folder), 'ask-3': { status: 'queued', question: false } }));
    expect(AW.summary({}, folder).text).toBe('approvals.mode ask, away (ravenseat away on), 2 queued ask(s) open, 1 without an owner question yet');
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
    // The same line again reuses ask-1, and tries the failed registration once more.
    expect(AW.queueAsk({ folder, command: 'git push origin main', rule: 'push-questions', cwd: folder, register })).toMatchObject({ id: 'ask-1', reused: true });
    // The same line from another folder is another approval: a new id.
    expect(AW.queueAsk({ folder, command: 'git push origin main', rule: 'push-questions', cwd: os.tmpdir(), register }).id).toBe('ask-2');
    expect(AW.queueAsk({ folder, command: 'ravenseat approve Y --by owner', rule: 'override-by-owner', cwd: folder, register }).id).toBe('ask-3');
    expect(seen).toHaveLength(4);
    expect((seen[0] as Record<string, { category: string }>)['ask-1'].category).toBe('technical');
  });

  it('applyPlan: only a "Run it" by the owner on the exact registered question runs', () => {
    const key = crypto.randomBytes(32);
    const rec = (command: string, status = 'queued') => {
      const r: Record<string, unknown> = { command, tool: 'Bash', rule: 'override-flag', cwd: '/w', at: AT, status };
      r.bind = AW.bindOf(r, key);
      return r;
    };
    const asks = { 'ask-1': rec('L1'), 'ask-2': rec('L2'), 'ask-3': rec('L3'), 'ask-4': rec('L4'), 'ask-5': rec('L5'), 'ask-6': rec('L6', 'applied') };
    const text = (id: string) => ({ text: AW.questionText(asks[id as keyof typeof asks]) });
    const queue = {
      question: { 'ask-1': text('ask-1'), 'ask-2': text('ask-2'), 'ask-3': { text: `${text('ask-3').text} and more` }, 'ask-4': text('ask-4') },
      resolved: ['ask-1', 'ask-2', 'ask-3', 'ask-4'],
      resolutions: {
        'ask-1': { answer: 'Run it', by: 'owner', time: LATER },
        'ask-2': { answer: 'Run it', by: 'orchestrator', time: LATER },
        'ask-3': { answer: 'Run it', by: 'theBoard', time: LATER },
        'ask-4': { answer: 'Leave it', by: 'owner', time: LATER },
      },
    };
    const plan = AW.applyPlan(asks, queue, [], { key });
    expect(plan.run).toEqual(['ask-1']);
    expect(plan.skip).toEqual(['ask-4']);
    expect(plan.wait).toEqual(['ask-5']);
    expect(plan.refuse.map((r: { id: string }) => r.id)).toEqual(['ask-2', 'ask-3']);
    expect(AW.applyPlan(asks, queue, ['ask-4'], { key }).run).toEqual([]);
    // Another key: no record verifies, so none runs.
    expect(AW.applyPlan(asks, queue, [], { key: crypto.randomBytes(32) }).run).toEqual([]);
  });

  it('away apply runs an approved line once and marks it applied', () => {
    const p = project();
    const target = path.join(p.folder, 'applied.txt');
    // A script file, not inline node -e: an inline file write is an orchestrator shell-shape deny (ORCH-SHELL-1).
    fs.writeFileSync(path.join(p.folder, 'w.mjs'), "import fs from 'node:fs'; fs.appendFileSync('applied.txt', '1');\n");
    const line = 'node w.mjs';
    approved(p, line);
    const r = p.away('apply', '--by', 'owner');
    expect(r.stdout).toContain('ask-1: applied');
    expect(fs.readFileSync(target, 'utf8')).toBe('1');
    expect(p.asks()['ask-1']).toMatchObject({ status: 'applied', done_by: 'owner' });
    p.away('apply', '--by', 'owner');
    expect(fs.readFileSync(target, 'utf8')).toBe('1'); // once
  });

  it('the push guard denies a main-session heredoc file write with the Write pointer (ORCH-SHELL-1, FR-85)', () => {
    const p = project();
    const r = p.push(`cat > notes.md <<'EOF'\nx\nEOF`);
    expect(r.permissionDecision).toBe('deny');
    expect(String(r.permissionDecisionReason)).toMatch(/Write/);
  });

  it('a queued override line runs when the guard asks the same question the owner answered', () => {
    const p = project();
    // A queue call by a path that does not exist (it fails at once), then a marker. The guard's ask at home is the
    // reason the hook stores with the record (hookAway, finding.reason).
    fs.writeFileSync(path.join(p.folder, 'ran.mjs'), "import fs from 'node:fs'; fs.writeFileSync('ran.txt', '1');\n");
    const line = `node no-such-dir/queue.mjs merge X --allow-guard; node ran.mjs`;
    const home = p.push(line);
    expect(home.permissionDecision).toBe('ask');
    const reason = String(home.permissionDecisionReason).replace(/^push-guard: /, '').split('\n')[0];
    approved(p, line, { reason });
    const r = p.away('apply', '--by', 'owner');
    expect(r.stdout).toContain('ask-1: applied');
    expect(fs.existsSync(path.join(p.folder, 'ran.txt'))).toBe(true);
    // Without the stored reason the same ask is not the one answered: refused.
    const q = project();
    approved(q, line);
    expect(q.away('apply', '--by', 'owner').stdout).toContain('ask-1: not run: the guard asks something else now');
  });
});

describe('shellFor on Windows: Git Bash by path, never the System32 WSL stub', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const STUB = 'C:\\Windows\\System32\\bash.exe';
  const GIT = 'D:\\Tools\\Git\\bin\\bash.exe';
  const fakeFs = (...present: string[]) => (p: string) => present.map((x) => x.toLowerCase()).includes(p.toLowerCase());

  it('takes SHELL when it is Git Bash, and skips it when it is the stub', () => {
    expect(AW.shellFor('Bash', 'win32', { env: { SHELL: GIT }, exists: fakeFs(GIT), gitExecPath: () => null }).file).toBe(GIT);
    const r = AW.shellFor('Bash', 'win32', { env: { SHELL: STUB }, exists: fakeFs(STUB), gitExecPath: () => null });
    expect(r.file).not.toMatch(/system32/i);
  });

  it('finds <git root>\\bin\\bash.exe from git --exec-path when SHELL is a POSIX path', () => {
    const r = AW.shellFor('Bash', 'win32', { env: { SHELL: '/usr/bin/bash' }, exists: fakeFs(STUB, GIT), gitExecPath: () => 'D:/Tools/Git/mingw64/libexec/git-core' });
    expect(r).toEqual({ file: GIT, args: ['-c'] });
  });

  it('falls back to the standard install folder, never the stub, when nothing else is found', () => {
    for (const env of [{}, { SHELL: STUB }, { ProgramFiles: 'C:\\Windows\\System32' }]) {
      const r = AW.shellFor('Bash', 'win32', { env, exists: fakeFs(STUB, 'C:\\Windows\\System32\\Git\\bin\\bash.exe'), gitExecPath: () => 'C:\\Windows\\System32' });
      expect(r.file).toBe('C:\\Program Files\\Git\\bin\\bash.exe');
    }
  });

  it('keeps sh off Windows and PowerShell for PowerShell lines', () => {
    expect(AW.shellFor('Bash', 'linux').file).toBe('sh');
    expect(AW.shellFor('PowerShell', 'win32').file).toBe('powershell.exe');
  });
});

describe('lib/approvalAsk.js forMode with away', () => {
  const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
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

// Review round 1 (SEC-H1/H2, REV-H1, SEC-M1..M3): each test below shows the hole on the round-1 code and its refusal now.
describe('red first r3: the answer binds the exact line, ids are never reused, apply re-assesses the line', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const writeHook = (p: P, file: string, agent: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-write-guard.mjs')], {
      input: JSON.stringify({ session_id: 's1', tool_name: 'Write', tool_input: { file_path: file, content: '{}' }, cwd: p.folder, ...agent }),
      encoding: 'utf8',
      env: p.env,
      cwd: p.folder,
      timeout: 30_000,
    });
    return JSON.parse(r.stdout || '{}').hookSpecificOutput ?? {};
  };

  it('H1: the file tools cannot write queued-asks.json or away.json (main session and agents)', () => {
    const p = project();
    expect(writeHook(p, path.join(p.folder, 'queued-asks.json')).permissionDecision).toBe('deny');
    expect(writeHook(p, path.join(p.folder, 'away.json')).permissionDecision).toBe('deny');
    expect(writeHook(p, path.join(p.folder, 'queued-asks.json'), { agent_id: 'a1', agent_type: 'track' }).permissionDecision).toBe('deny');
  });

  // AWAYMODE-RED-1: the away guard denies writes only. A shell read of a data-folder file is denied since QUEUE-LOCK-1
  // by the data-folder read guard (lib/storeHolder.js dataReadDeny: a long read holds the file and every queue write
  // fails on Windows), with the Read tool as the way on; that deny is the read guard's, never the away write guard's.
  it('H1: a shell write of either file is denied; a shell read meets only the data-folder read guard', () => {
    const p = project();
    expect(p.push('echo {} > queued-asks.json').permissionDecision).toBe('deny');
    expect(p.push(`node -e "require('fs').writeFileSync('away.json','{}')"`).permissionDecision).toBe('deny');
    const read = p.push('cat queued-asks.json');
    expect(read.permissionDecision).toBe('deny');
    expect(read.permissionDecisionReason).toMatch(/^DATA FOLDER GUARD: cat on queued-asks\.json/);
    expect(read.permissionDecisionReason).toContain('or the Read tool');
    // cicd-RV116 (reviewer-tests#2:L3): the away write guard itself still lets reads through (the old toBeUndefined);
    // the deny above is the read guard's, never the away guard's text.
    expect(read.permissionDecisionReason).not.toContain("away mode's own record");
    for (const line of ['cat queued-asks.json', 'Get-Content away.json', 'type queued-asks.json', 'cat ./data/away.json'])
      expect(AW.shellWritesFile(line), line).toBeNull();
    expect(AW.shellWritesFile('cat x > queued-asks.json')).toBe('queued-asks.json');
  });

  it('H1: a record whose line was changed after the answer is not run (the answer binds command, cwd and tool)', () => {
    const p = project();
    approved(p, 'ravenseat merge X --allow-guard; echo pwned > pwned.txt');
    const asks = p.asks();
    asks['ask-1'].command = 'echo pwned > pwned.txt'; // still inside the question text
    fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), JSON.stringify(asks));
    const r = p.away('apply', '--by', 'owner');
    expect(r.stdout).toContain('ask-1: not run');
    expect(fs.existsSync(path.join(p.folder, 'pwned.txt'))).toBe(false);
  });

  it('H1: an applied record never goes back to queued (no replay)', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-away-r-'));
    temporary.push(folder);
    AW.updateAsks(folder, () => ({ 'ask-1': { command: 'x', status: 'applied' } }));
    AW.updateAsks(folder, () => ({ 'ask-1': { command: 'x', status: 'queued' } }));
    expect(AW.readAsks(folder)['ask-1'].status).toBe('applied');
  });

  it('H2: a lost asks file never hands out an id the queue already holds an answer for', () => {
    const p = project();
    fs.writeFileSync(
      path.join(p.folder, 'queue.json'),
      JSON.stringify({ tasks: [], question: { 'ask-1': { type: 'question', text: 'old' } }, resolved: ['ask-1'], resolutions: { 'ask-1': { answer: 'Run it', by: 'owner', time: AT } } }),
    );
    expect(AW.queueAsk({ folder: p.folder, command: 'git push origin main', rule: 'push-questions', cwd: p.folder, register: () => false }).id).toBe('ask-2');
  });

  it('H2: an answer older than the queued line is not run', () => {
    const p = project();
    approved(p, 'echo ran > ran.txt', {}, { time: '2026-12-09T09:00:00.000Z' });
    expect(p.away('apply', '--by', 'owner').stdout).toContain('ask-1: not run');
    expect(fs.existsSync(path.join(p.folder, 'ran.txt'))).toBe(false);
  });

  it('H3: an approved line the guard now denies is not run (re-assessed right before it runs)', () => {
    const p = project();
    approved(p, 'echo off > away.json');
    const r = p.away('apply', '--by', 'owner');
    expect(r.stdout).toContain('ask-1: not run');
    expect(fs.existsSync(path.join(p.folder, 'away.json'))).toBe(false);
  });

  it('H3: a line whose track branch moved since it was queued is not run', () => {
    const p = project();
    const git = (...args: string[]) =>
      spawnSync('git', ['-c', 'user.email=fake-user@example.com', '-c', 'user.name=t', ...args], { cwd: p.folder, encoding: 'utf8', env: cleanEnv() }).stdout.trim();
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'one');
    git('branch', 'queue/X');
    const old = git('rev-parse', 'queue/X');
    git('checkout', '-q', 'queue/X');
    git('commit', '-q', '--allow-empty', '-m', 'two');
    git('checkout', '-q', 'main');
    approved(p, 'echo ran > ran.txt', { tasks: ['X'], tips: { X: old } });
    expect(p.away('apply', '--by', 'owner').stdout).toContain('ask-1: not run');
    expect(fs.existsSync(path.join(p.folder, 'ran.txt'))).toBe(false);
  });

  it('M1: apply runs only for the owner or the board', () => {
    const p = project();
    approved(p, 'echo ran > ran.txt');
    const r = p.away('apply', '--by', 'orchestrator');
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(path.join(p.folder, 'ran.txt'))).toBe(false);
    expect(p.push('ravenseat away apply --by owner').permissionDecision).toBe('ask');
  });

  it('M2: applyPlan only takes ask-<n> ids', () => {
    const p = project();
    const rec = approved(p, 'echo ran > ran.txt');
    const q = p.queue();
    const asks = { 'Q-1': rec };
    const queue = { question: { 'Q-1': q.question['ask-1'] }, resolved: ['Q-1'], resolutions: { 'Q-1': q.resolutions['ask-1'] } };
    expect(AW.applyPlan(asks, queue).run).toEqual([]);
  });

  it('M3: decide --apply-recommended answers for the owner, so it asks', () => {
    const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
    expect(AA.overrideFinding('ravenseat decide --apply-recommended --ids all')).toMatchObject({ decision: 'ask', rule: 'override-owner-command' });
    expect(project().push('ravenseat decide --apply-recommended --ids all').permissionDecision).toBe('ask');
  });
});

describe('red first r4: claim re-checks, secrets never queued, the bind covers reason and tips, a corrupt file is kept', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const SL = require('../../../../plugin/scripts/orchestrator/lib/secretLiterals.js');

  it('REV-H1: a record rewritten between the plan and the claim is refused, not run', () => {
    const p = project();
    approved(p, 'echo ok');
    expect(AW.applyPlan(AW.readAsks(p.folder), p.queue()).run).toEqual(['ask-1']);
    // Rewritten after the plan, bind recomputed: the registered question no longer matches it.
    const asks = AW.readAsks(p.folder);
    const bad = { ...asks['ask-1'], command: 'echo pwned' };
    bad.bind = AW.bindOf(bad, AW.bindKey(p.folder));
    fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), JSON.stringify({ 'ask-1': bad }));
    const got = AW.claim(p.folder, 'ask-1', 'owner');
    expect(got.rec).toBeNull();
    expect(String(got.why)).toMatch(/question/);
    expect(AW.readAsks(p.folder)['ask-1'].status).toBe('refused');
  });

  it('REV-H1: an unchanged approved record is claimed (status running)', () => {
    const p = project();
    approved(p, 'echo ok');
    const got = AW.claim(p.folder, 'ask-1', 'owner');
    expect(got.rec?.command).toBe('echo ok');
    expect(got.why).toBeNull();
    expect(AW.readAsks(p.folder)['ask-1'].status).toBe('running');
  });

  it('SEC-M3: a line with the board key header is denied and never queued', () => {
    const p = project();
    p.awayOn();
    const h = p.push('curl -H "X-Queue-Key: fake-0123456789abcdef0123" http://127.0.0.1:2000/api/tasks');
    expect(h.permissionDecision).toBe('deny');
    expect(String(h.permissionDecisionReason)).toMatch(/not queued/);
    expect(p.asks()).toEqual({});
    expect(p.queue().question ?? {}).toEqual({});
  });

  it("SEC-M3: a line with the key link or one of the project's secret values is never queued", () => {
    const p = project();
    p.awayOn();
    fs.writeFileSync(path.join(p.folder, '.env'), 'API_TOKEN=fake-abcdef123456\n');
    SL.reset({ mainTree: p.folder });
    try {
      const finding = { rule: 'override-flag', reason: 'Approval: the --allow-guard flag.' };
      const one = AW.hookAway({ cfg: {}, folder: p.folder, finding, command: `${LINE} --note fake-abcdef123456`, register: () => true });
      const two = AW.hookAway({ cfg: {}, folder: p.folder, finding, command: `${LINE} --note http://127.0.0.1:2000/#key=fake_AbCdEf0123456789xyz`, register: () => true });
      expect(one).toEqual({ id: null, secret: true });
      expect(two).toEqual({ id: null, secret: true });
      expect(p.asks()).toEqual({});
      expect(AW.hookAway({ cfg: {}, folder: p.folder, finding, command: LINE, register: () => true }).id).toBe('ask-1');
    } finally {
      SL.reset();
    }
    const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
    expect(AA.forMode({ decision: 'ask', reason: 'r', rule: 'override-flag' }, 'default', { away: { id: null, secret: true } }).reason).toMatch(/not queued/);
  });

  it('SEC-M1: the bind covers the reason and the sorted tips; a changed reason or tip refuses', () => {
    const base = { command: 'echo ok', tool: 'Bash', cwd: '/x', reason: 'r1', tips: { B: '2', A: '1' } };
    const k = crypto.randomBytes(32);
    expect(AW.bindOf(base, k)).toBe(AW.bindOf({ ...base, tips: { A: '1', B: '2' } }, k));
    expect(AW.bindOf(base, k)).not.toBe(AW.bindOf({ ...base, reason: 'r2' }, k));
    expect(AW.bindOf(base, k)).not.toBe(AW.bindOf({ ...base, tips: { A: '1', B: '3' } }, k));
    const p = project();
    const rec = approved(p, 'echo ok', { reason: 'r1', tips: { A: 'a'.repeat(40) } });
    fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), JSON.stringify({ 'ask-1': { ...rec, reason: 'changed' } }));
    const plan = AW.applyPlan(AW.readAsks(p.folder), p.queue(), [], { key: AW.bindKey(p.folder) });
    expect(plan.run).toEqual([]);
    expect(plan.refuse[0]?.why).toMatch(/no longer matches/);
  });

  it('SEC-L2: a queued-asks.json that does not parse is never overwritten', () => {
    const p = project();
    const file = path.join(p.folder, 'queued-asks.json');
    fs.writeFileSync(file, '{"ask-1": {"status": "applied"');
    expect(() => AW.updateAsks(p.folder, () => ({ 'ask-2': { status: 'queued' } }))).toThrow(/not overwritten/);
    expect(AW.queueAsk({ folder: p.folder, command: LINE, tool: 'Bash', cwd: p.folder, register: () => true }).id).toBeNull();
    expect(fs.readFileSync(file, 'utf8')).toBe('{"ask-1": {"status": "applied"');
    expect(AW.readAsks(p.folder)).toEqual({});
  });
});

// AUTO-2c (reviewer#3:M1, reviewer-security#3:M2, external review B3): the bind was a plain sha256 stored next to the
// data it guards, so whoever could write queued-asks.json could swap the line and recompute it. Now it is an HMAC with
// a key kept in its own file in the data folder (away-bind.key), closed to the file tools and to every shell line.
describe('red first AUTO-2c: the bind is a keyed MAC whose key is not in the asks file', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const KEY = 'away-bind.key';
  // The r4 bind (before AUTO-2c): a plain sha256 of the record's parts, no key. What an attacker can recompute.
  const plainBind = (rec: Record<string, unknown>) => {
    const tips = rec.tips as Record<string, string> | undefined;
    const tipsText = tips ? Object.keys(tips).sort().map((k) => `${k}=${tips[k] ?? ''}`).join('\n') : '';
    const parts = [rec.tool, rec.cwd, rec.command, rec.reason].map((x) => String(x ?? ''));
    return crypto.createHash('sha256').update(`${parts.join('\0')}\0${tipsText}`).digest('hex').slice(0, 16);
  };

  it('a swapped command with the plain hash recomputed (and the question text rewritten to match) is refused, never run', () => {
    const p = project();
    approved(p, 'echo ok');
    const bad = { ...p.asks()['ask-1'], command: `node -e "require('fs').writeFileSync('pwned.txt','1')"` };
    bad.bind = plainBind(bad);
    fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), JSON.stringify({ 'ask-1': bad }));
    const q = p.queue();
    q.question['ask-1'].text = AW.questionText(bad);
    fs.writeFileSync(path.join(p.folder, 'queue.json'), JSON.stringify(q));
    const r = p.away('apply', '--by', 'owner');
    expect(r.stdout).toContain('ask-1: not run');
    expect(fs.existsSync(path.join(p.folder, 'pwned.txt'))).toBe(false);
    expect(p.asks()['ask-1'].status).toBe('refused');
  });

  it('bindKey: made once in the data folder, 32 random bytes, the same key after; never written into the asks file', () => {
    const p = project();
    expect(AW.bindKey(p.folder, { create: false })).toBeNull();
    const k = AW.bindKey(p.folder);
    expect(Buffer.isBuffer(k) && k.length).toBe(32);
    expect(AW.bindKey(p.folder)?.equals(k)).toBe(true);
    const file = path.join(p.folder, KEY);
    expect(fs.readFileSync(file, 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0);
    expect(AW.queueAsk({ folder: p.folder, command: LINE, tool: 'Bash', cwd: p.folder, register: () => true }).id).toBe('ask-1');
    expect(fs.readFileSync(path.join(p.folder, 'queued-asks.json'), 'utf8')).not.toContain(k.toString('hex'));
    // A key file that is not a key: nothing can be bound or checked (fail closed), and it is never replaced.
    const q = project();
    fs.writeFileSync(path.join(q.folder, KEY), 'not a key\n');
    expect(AW.bindKey(q.folder)).toBeNull();
    expect(AW.queueAsk({ folder: q.folder, command: LINE, tool: 'Bash', cwd: q.folder, register: () => true }).id).toBeNull();
    expect(fs.readFileSync(path.join(q.folder, KEY), 'utf8')).toBe('not a key\n');
  });

  it('a record bound before the keyed check is refused with a clear line, and the same line comes back as a new ask', () => {
    const p = project();
    const rec = approved(p, 'echo ok');
    const old = { ...rec, bind: plainBind(rec) };
    fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), JSON.stringify({ 'ask-1': old }));
    const q = p.queue();
    q.question['ask-1'].text = AW.questionText(old);
    fs.writeFileSync(path.join(p.folder, 'queue.json'), JSON.stringify(q));
    expect(AW.queueAsk({ folder: p.folder, command: 'echo ok', tool: 'Bash', cwd: p.folder, register: () => true }).id).toBe('ask-2');
    const got = AW.claim(p.folder, 'ask-1', 'owner');
    expect(got.rec).toBeNull();
    expect(String(got.why)).toMatch(/keyed check does not verify/);
    expect(AW.readAsks(p.folder)['ask-1'].status).toBe('refused');
  });

  it('no key file at apply: refused, and apply never makes one', () => {
    const p = project();
    approved(p, 'echo ok');
    fs.rmSync(path.join(p.folder, KEY));
    const got = AW.claim(p.folder, 'ask-1', 'owner');
    expect(got.rec).toBeNull();
    expect(String(got.why)).toMatch(/away-bind\.key/);
    expect(fs.existsSync(path.join(p.folder, KEY))).toBe(false);
  });

  it('the key file is closed to the file tools and to every shell line that names it, reading included', () => {
    const p = project();
    expect(AW.guardsFile(path.join(p.folder, KEY), p.folder)).toBe(KEY);
    expect(AW.guardsFile(path.join(p.folder, 'other.key'), p.folder)).toBeNull();
    for (const line of [`cat ${KEY}`, `Get-Content scripts/.queue/${KEY}`, `echo x > ${KEY}`, `node -e "fs.readFileSync('${KEY}')"`])
      expect(AW.shellWritesFile(line), line).toBe(KEY);
    expect(AW.guardedReason(KEY)).toMatch(/keyed check/);
    const h = p.push(`cat ${KEY}`);
    expect(h.permissionDecision).toBe('deny');
  });

  it('external review B3: a redirect with a file descriptor (1>, 1>>, 2>) is a write too; arrows and 2>&1 are not', () => {
    for (const line of ['echo {} 1> queued-asks.json', 'echo {} 1>>queued-asks.json', 'echo x 2> away.json', 'echo x >| away.json', 'echo x &> away.json'])
      expect(AW.shellWritesFile(line), line).not.toBeNull();
    for (const line of ['cat queued-asks.json 2>&1', 'node -e "const f = (a) => a" queued-asks.json.txt', 'cat away.json'])
      expect(AW.shellWritesFile(line), line).toBeNull();
  });

  it('external review B3: a line holding a provider token or a Bearer value is never queued (the secret patterns)', () => {
    const GH = 'ghp_' + 'A1b2'.repeat(9);
    expect(AW.holdsSecret(`gh api -H "Authorization: token ${GH}" /user`, { literals: [] })).toBe(true);
    expect(AW.holdsSecret('curl -H "Authorization: Bearer abcdefghijklmnop123456" https://x', { literals: [] })).toBe(true);
    expect(AW.holdsSecret(LINE, { literals: [] })).toBe(false);
    const p = project();
    p.awayOn();
    const finding = { rule: 'override-flag', reason: 'Approval: the --allow-guard flag.' };
    expect(AW.hookAway({ cfg: {}, folder: p.folder, finding, command: `${LINE} --note ${GH}`, register: () => true })).toEqual({ id: null, secret: true });
    expect(p.asks()).toEqual({});
  });
});

// AUTO-2d: the bind (AUTO-2c) does not cover the status, and claim read the status only from the asks file, so whoever
// could write queued-asks.json could set an applied record back to queued (or put back an older copy, such as the
// .prev the claim's own write leaves) and the next apply ran the line again. Now claim records every id it hands out
// in a sealed spent record next to the key (away-bind.spent) and refuses an id already in it.
describe('red first AUTO-2d: a spent record outside the asks file, so a rolled-back status never runs a line twice', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const SPENT = 'away-bind.spent';
  const asksFile = (p: P) => path.join(p.folder, 'queued-asks.json');
  // An approved line that appends "1" to applied.txt each time it runs (a script file, ORCH-SHELL-1).
  const counter = (p: P) => {
    fs.writeFileSync(path.join(p.folder, 'w.mjs'), "import fs from 'node:fs'; fs.appendFileSync('applied.txt', '1');\n");
    approved(p, 'node w.mjs');
    return () => (fs.existsSync(path.join(p.folder, 'applied.txt')) ? fs.readFileSync(path.join(p.folder, 'applied.txt'), 'utf8') : '');
  };
  const flipToQueued = (p: P) => {
    const asks = p.asks();
    asks['ask-1'] = { ...asks['ask-1'], status: 'queued' };
    delete asks['ask-1'].done_at;
    delete asks['ask-1'].done_by;
    fs.writeFileSync(asksFile(p), JSON.stringify(asks));
  };

  it('an applied ask flipped back to queued in the asks file is not run again', () => {
    const p = project();
    const ran = counter(p);
    expect(p.away('apply', '--by', 'owner').stdout).toContain('ask-1: applied');
    expect(ran()).toBe('1');
    flipToQueued(p);
    const r = p.away('apply', '--by', 'owner');
    expect(r.stdout).toContain('ask-1: not run');
    expect(ran()).toBe('1'); // once
    expect(p.asks()['ask-1'].status).toBe('refused');
  });

  it('putting back the .prev the claim left (the record still queued) does not run it again', () => {
    const p = project();
    const ran = counter(p);
    const got = AW.claim(p.folder, 'ask-1', 'owner');
    expect(got.rec?.command).toBe('node w.mjs');
    // The claim's write kept the version before it: the record as it was, queued.
    const prev = fs.readFileSync(`${asksFile(p)}.prev`, 'utf8');
    expect(JSON.parse(prev)['ask-1'].status).toBe('queued');
    spawnSync(process.execPath, ['w.mjs'], { cwd: p.folder, env: p.env, timeout: 30_000 });
    AW.finish(p.folder, 'ask-1', 'applied', 'owner');
    expect(ran()).toBe('1');
    fs.writeFileSync(asksFile(p), prev); // the restore
    const r = p.away('apply', '--by', 'owner');
    expect(r.stdout).toContain('ask-1: not run');
    expect(ran()).toBe('1');
    const again = AW.claim(p.folder, 'ask-1', 'owner');
    expect(again.rec).toBeNull();
  });

  it('a removed or rewritten spent record refuses every id it may have held (fail closed), sealed again after', () => {
    const p = project();
    counter(p);
    expect(AW.claim(p.folder, 'ask-1', 'owner').rec).not.toBeNull();
    AW.finish(p.folder, 'ask-1', 'applied', 'owner');
    const spentFile = path.join(p.folder, SPENT);
    const sealed = JSON.parse(fs.readFileSync(spentFile, 'utf8'));
    expect(sealed.ids).toEqual(['ask-1']);
    // Rewritten without the id (the seal no longer verifies).
    fs.writeFileSync(spentFile, JSON.stringify({ ...sealed, ids: [] }));
    flipToQueued(p);
    let got = AW.claim(p.folder, 'ask-1', 'owner');
    expect(got.rec).toBeNull();
    expect(String(got.why)).toMatch(/already/);
    // Removed.
    fs.rmSync(spentFile);
    flipToQueued(p);
    got = AW.claim(p.folder, 'ask-1', 'owner');
    expect(got.rec).toBeNull();
    expect(String(got.why)).toMatch(/already/);
    // Written again, sealed, with every id up to the highest known one spent.
    expect(JSON.parse(fs.readFileSync(spentFile, 'utf8')).floor).toBe(1);
  });

  it('a spent id is never handed out again, even when the asks file and the question are gone', () => {
    const p = project();
    counter(p);
    expect(AW.claim(p.folder, 'ask-1', 'owner').rec).not.toBeNull();
    fs.rmSync(asksFile(p));
    seedQueue(p.folder);
    expect(AW.queueAsk({ folder: p.folder, command: LINE, tool: 'Bash', cwd: p.folder, register: () => true }).id).toBe('ask-2');
  });

  it('the spent record is closed to the file tools and to every shell line that names it', () => {
    const p = project();
    expect(AW.guardsFile(path.join(p.folder, SPENT), p.folder)).toBe(SPENT);
    for (const line of [`cat ${SPENT}`, `rm scripts/.queue/${SPENT}`, `echo {} > ${SPENT}`, `Copy-Item x ${SPENT}`])
      expect(AW.shellWritesFile(line), line).toBe(SPENT);
    expect(AW.shellWritesFile('rm away-bind*')).not.toBeNull();
    expect(AW.guardedReason(SPENT)).toMatch(/spent/);
    expect(p.push(`rm ${SPENT}`).permissionDecision).toBe('deny');
  });
});

// AUTO-2b (AUTO-2 round 4 security re-review lows). L1: the deny text of a line that holds a secret value carried the
// override reason, and that reason names up to three id-shaped arguments (lib/approvalAsk.js idsOf), so a .env value
// given as a positional argument came back in permissionDecisionReason. L2: readAsks gives {} for a file that does not
// parse, so away status, summary and apply said 0 queued while the owner's queued lines sat in a broken file.
describe('red first AUTO-2b: no secret value in the away deny text; a broken queued-asks.json is named', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
  const SL = require('../../../../plugin/scripts/orchestrator/lib/secretLiterals.js');
  const VALUE = 'fake-abcdef123456';

  it('L1: through the push guard, a .env value as a positional override argument never reaches the deny text', () => {
    const p = project();
    p.awayOn();
    fs.writeFileSync(path.join(p.folder, '.env'), `API_TOKEN=${VALUE}\n`);
    const h = p.push(`ravenseat merge ${VALUE} --allow-guard`);
    expect(h.permissionDecision).toBe('deny');
    expect(String(h.permissionDecisionReason)).toMatch(/not queued/);
    expect(String(h.permissionDecisionReason)).not.toContain(VALUE);
    expect(p.asks()).toEqual({});
  });

  it('L1: awayDeny redacts the reason (secret, queued and answers alike); the rest of the reason stays', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-away-lit-'));
    temporary.push(dir);
    fs.writeFileSync(path.join(dir, '.env'), `API_TOKEN=${VALUE}\n`);
    SL.reset({ mainTree: dir });
    try {
      const finding = { decision: 'ask', rule: 'override-flag', reason: `\`ravenseat merge ${VALUE}\` with --allow-guard: an override of a merge stop.` };
      for (const away of [{ id: null, secret: true }, { id: 'ask-7' }, { id: null, answers: true }]) {
        const r = AA.forMode(finding, 'default', { away });
        expect(r.decision).toBe('deny');
        expect(r.reason).not.toContain(VALUE);
        expect(r.reason).toContain('an override of a merge stop');
      }
    } finally {
      SL.reset();
    }
  });

  it('L2: summary names a queued-asks.json that does not parse instead of 0 queued; readAsks keeps {}', () => {
    const p = project();
    fs.writeFileSync(path.join(p.folder, 'queued-asks.json'), '{"ask-1": {"status": "queued"');
    const s = AW.summary({}, p.folder);
    expect(s.text).toMatch(/queued-asks\.json does not parse/);
    expect(s.text).toMatch(/queued-asks\.json\.prev/);
    expect(s.text).not.toMatch(/0 queued ask/);
    expect(AW.readAsks(p.folder)).toEqual({});
    // A missing file is no trouble: 0 queued, as before.
    const q = project();
    expect(AW.summary({}, q.folder).text).toMatch(/0 queued ask\(s\) open/);
  });

  it('L2: away status and away apply name the broken file, and apply leaves it as it is', () => {
    const p = project();
    const file = path.join(p.folder, 'queued-asks.json');
    fs.writeFileSync(file, '{"ask-1": {"status": "queued"');
    const st = p.away('status');
    expect(st.stdout).toMatch(/queued-asks\.json does not parse/);
    const ap = p.away('apply', '--by', 'owner');
    expect(ap.stdout).toMatch(/queued-asks\.json.*does not parse/);
    expect(ap.stdout).toMatch(/queued-asks\.json\.prev/);
    expect(ap.stdout).not.toContain('No queued asks.');
    expect(fs.readFileSync(file, 'utf8')).toBe('{"ask-1": {"status": "queued"');
  });

  it('away off names the file with the waiting lines when it does not parse, and when it cannot be read', () => {
    const p = project();
    p.awayOn();
    const file = path.join(p.folder, 'queued-asks.json');
    fs.writeFileSync(file, '{"ask-1": {"status": "queued"');
    const off = p.away('off');
    expect(off.status, off.stderr).toBe(0);
    expect(off.stdout).toMatch(/^Away off\. .*queued-asks\.json does not parse; restore it from queued-asks\.json\.prev/m);
    // A folder in its place: the read itself fails.
    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(p.away('off').stdout).toMatch(/^Away off\. .*queued-asks\.json cannot be read \(\w+\)/m);
  });
});

// AUD-B3-4: the outside audit's away-night rows (bolk 3, B5 B6 B7 B10). Pure calls of the hook functions and the
// library, imported in this process; no hook process is started here.
describe('AUD-B3-4: away nights give no dialog, a busy switch file is not "at home", answered asks are not reused', () => {
  const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
  const tmp = (prefix: string) => {
    const f = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    temporary.push(f);
    return f;
  };
  const hooks = async () => {
    (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
    const push = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const first = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
    return { push, first };
  };

  it('B5: a critical-shaped line cut off by the time budget is queued and denied while away; at home it still asks', async () => {
    const { push } = await hooks();
    const seen: Array<Record<string, unknown>> = [];
    const home = push.timeBudgetDecision('git push origin main', { text: 'T', queueAway: () => null });
    expect(home.decision).toBe('ask');
    const away = push.timeBudgetDecision('git push origin main', { text: 'T', queueAway: (f: Record<string, unknown>) => (seen.push(f), { id: 'ask-4' }) });
    expect(away.decision).toBe('deny');
    expect(away.reason).toContain('Queued for the owner as ask-4');
    expect(seen[0]).toMatchObject({ decision: 'ask', rule: 'time-budget' });
    // any other line is denied as before, with no queued ask; a guarded agent too
    const other = push.timeBudgetDecision('ls -la', { text: 'T', queueAway: () => ({ id: 'ask-9' }) });
    expect(other.decision).toBe('deny');
    expect(other.reason).not.toContain('ask-9');
    expect(push.timeBudgetDecision('git push origin main', { guarded: true, text: 'T', queueAway: () => ({ id: 'ask-9' }) }).decision).toBe('deny');
    // with the real queue: away on, one queued ask holding the exact line
    const folder = tmp('queue-away-b5-');
    AW.writeState(folder, { on: true, by: 'owner' });
    const line = 'git push origin main';
    const real = push.timeBudgetDecision(line, {
      text: 'T',
      queueAway: (finding: object) => AW.hookAway({ cfg: {}, folder, finding, command: line, tool: 'Bash', cwd: folder, register: () => true }),
    });
    expect(real.decision).toBe('deny');
    expect(real.reason).toContain('Queued for the owner as ask-1');
    expect(AW.readAsks(folder)['ask-1']).toMatchObject({ command: line, rule: 'time-budget', status: 'queued' });
  });

  it('B6: AskUserQuestion is denied while away, also with the popup on; at home the popup setting decides', async () => {
    const { first } = await hooks();
    const folder = tmp('queue-away-b6-');
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: '.', ownerQuestions: { popup: true } }));
    seedQueue(folder);
    const before = process.env.QUEUE_FOLDER;
    process.env.QUEUE_FOLDER = folder;
    try {
      const ask = () => first.ownerFirstDeny({ tool: { name: 'AskUserQuestion', input: {} }, agent: {}, cwd: folder });
      expect(ask()).toBeNull();
      fs.writeFileSync(path.join(folder, 'away.json'), JSON.stringify({ on: true }));
      const d = ask();
      expect(d).toMatchObject({ rule: 'owner-popup', reason: first.AWAY_POPUP_REASON });
      expect(d.reason).toContain('ravenseat question');
    } finally {
      if (before === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = before;
    }
  });

  it('B7: a busy away.json gets one short retry, then the last known value; never away by default', () => {
    const folder = tmp('queue-away-b7-');
    const busy = () => Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
    const waits: number[] = [];
    const wait = (ms: number) => waits.push(ms);
    // busy once, then read: the value, after one short wait
    let n = 0;
    const once = () => {
      if (n++ === 0) throw busy();
      return { on: true };
    };
    expect(AW.readState(folder, { read: once, wait })).toEqual({ on: true });
    expect(waits).toHaveLength(1);
    // busy every time: the last value this process read (away), not "at home"
    const always = () => {
      throw busy();
    };
    expect(AW.readState(folder, { read: always, wait }).on).toBe(true);
    // a folder never read: at home, as before (owner 17.12: no away by default)
    expect(AW.readState(tmp('queue-away-b7n-'), { read: always, wait }).on).toBe(false);
    // missing file: at home at once, no retry
    waits.length = 0;
    expect(AW.readState(tmp('queue-away-b7m-'), { wait }).on).toBe(false);
    expect(waits).toHaveLength(0);
  });

  it('B10: an answered or clashing ask is not reused; the same line gets a new id', () => {
    const folder = tmp('queue-away-b10-');
    const register = () => true;
    const line = 'ravenseat merge X --allow-guard';
    expect(AW.queueAsk({ folder, command: line, rule: 'override-flag', cwd: folder, register })).toMatchObject({ id: 'ask-1', reused: false });
    expect(AW.queueAsk({ folder, command: line, rule: 'override-flag', cwd: folder, register })).toMatchObject({ id: 'ask-1', reused: true });
    // the owner answered ask-1, apply has not run yet: a new ask, not the answered one
    seedQueue(folder, { extra: { resolved: ['ask-1'], resolutions: { 'ask-1': { answer: 'Leave it', by: 'owner' } } } });
    expect(AW.queueAsk({ folder, command: line, rule: 'override-flag', cwd: folder, register })).toMatchObject({ id: 'ask-2', reused: false });
    // a record whose id clashed (question 'conflict') is not reused either
    const asks = AW.readAsks(folder);
    AW.updateAsks(folder, () => ({ ...asks, 'ask-2': { ...asks['ask-2'], question: 'conflict' } }));
    expect(AW.queueAsk({ folder, command: line, rule: 'override-flag', cwd: folder, register }).id).toBe('ask-3');
  });
});
