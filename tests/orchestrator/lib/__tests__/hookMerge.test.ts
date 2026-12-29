// =============================================================
// hookMerge.test.ts: HOOK-MERGE-1 (GUARD-INVENTORY 4.3). The push guard runs the DIALOG-1 shape check and OWNER-FIRST /
// OWNER-ACK in its own process. These cases prove the folded checks give the same decision and the same message as each
// old hook did on its fixtures (the old hooks' message formulas, rebuilt here from their libraries), and that the push
// guard's answer and the folded denials combine as Claude Code combined the separate hooks (a deny wins).
// In process only: the hooks are imported as libraries, no process is started.
// =============================================================
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
(globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
const { foldedDenies, withFolded } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
const { promptShapeDeny } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');
const { ownerFirstDeny, ownerFirstNote } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
const { mergeSettings } = await import('../../../../plugin/scripts/orchestrator/setup.mjs');
const { shapeOf } = require('../../../../plugin/scripts/orchestrator/lib/promptShape.js');
const { ruleWord } = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js');
const OP = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');
const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/hookInput.js');

const J = (o: object) => JSON.stringify(o);
const owner = (at: string, text: string) => J({ type: 'user', origin: { kind: 'human' }, timestamp: at, message: { role: 'user', content: text } });
const said = (at: string, text: string) => J({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const shapeOpts = { shape: { hasQueue: () => true, shapeOn: () => true, env: {} } };
const { OFF_LINE } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');

/** The hook-prompt-shape.mjs message for one command, from lib/promptShape.js (DIALOG-SHAPE-2: OFF_LINE last). */
const oldShapeReason = (command: string, o: object = {}) => {
  const s = shapeOf(command, o);
  return `DIALOG GUARD: a ${s.kind} makes Claude Code ask the owner for approval, which stops the work until they answer. Instead: ${s.fix}.\n${OFF_LINE}`;
};

describe('HOOK-MERGE-1: the prompt-shape check inside the push guard', () => {
  const fixtures = [
    'git commit -m "x" -- $(git ls-files)',
    'echo "$(date)"',
    "cat <<'EOF' > f\nx\nEOF",
    "node -e \"require('fs').writeFileSync('f','x')\"",
    'git worktree remove c:/p/.claude/worktrees/agent-1',
  ];
  it.each(fixtures)('denies %j with the old hook message', (command) => {
    const p = HK.read({ tool_name: 'Bash', tool_input: { command } });
    const got = foldedDenies(p, shapeOpts);
    expect(got).toEqual([{ decision: 'deny', reason: oldShapeReason(command), rule: ruleWord(shapeOf(command).kind), guard: 'prompt-shape' }]);
    expect(promptShapeDeny(p, shapeOpts.shape)?.reason).toBe(oldShapeReason(command));
  });

  it('no decision where the old hook gave none: a plain line, another tool, the off switch, no queue', () => {
    expect(foldedDenies(HK.read({ tool_name: 'Bash', tool_input: { command: 'git status' } }), shapeOpts)).toEqual([]);
    expect(foldedDenies(HK.read({ tool_name: 'PowerShell', tool_input: { command: 'echo $(date)' } }), shapeOpts)).toEqual([]);
    const p = HK.read({ tool_name: 'Bash', tool_input: { command: 'echo $(date)' } });
    expect(promptShapeDeny(p, { hasQueue: () => true, env: { QUEUE_PROMPT_SHAPE: 'off' } })).toBeNull();
    expect(promptShapeDeny(p, { hasQueue: () => false, env: {} })).toBeNull();
  });

  // DIALOG-SHAPE-2: shipped installs get the shape check from plugin/hooks/hooks.json, in PowerShell too.
  it('plugin/hooks.json runs the push guard (and so the shape check) for Bash and PowerShell', () => {
    const hooks = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../plugin/hooks/hooks.json'), 'utf8'));
    const runsGuard = (tool: string) =>
      hooks.hooks.PreToolUse.some(
        (e: { matcher: string; hooks: { args?: string[] }[] }) =>
          new RegExp(`^(?:${e.matcher})$`).test(tool) && e.hooks.some((h) => (h.args ?? []).some((a) => a.endsWith('/hook-push-guard.mjs'))),
      );
    expect(runsGuard('Bash')).toBe(true);
    expect(runsGuard('PowerShell')).toBe(true);
    const src = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/hook-push-guard.mjs'), 'utf8');
    expect(src).toContain("import('./hook-prompt-shape.mjs')");
  });

  it.each([
    ['PowerShell', 'Stop-Process -Id 4242', 'process kill by hand'],
    ['PowerShell', 'echo x >> file', 'file write by redirect'],
    ['Bash', 'taskkill /PID 4242 /F', 'process kill by hand'],
    ['Bash', 'cmd > file', 'file write by redirect'],
  ])('the push guard denies a %s %j as a %s, the off line last', (tool, command, kind) => {
    const p = HK.read({ tool_name: tool, tool_input: { command } });
    const shell = tool === 'PowerShell' ? 'powershell' : 'bash';
    expect(foldedDenies(p, shapeOpts)).toEqual([
      { decision: 'deny', reason: oldShapeReason(command, { shell, main: true }), rule: ruleWord(kind), guard: 'prompt-shape' },
    ]);
  });
});

describe('HOOK-MERGE-1: OWNER-FIRST / OWNER-ACK inside the push guard', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  /** A project with a queue and a transcript whose last line is an owner message with no answer. */
  const project = (config: object, text: string, at: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'queue.config.json'), JSON.stringify(config));
    fs.mkdirSync(path.join(dir, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(tr, [said('2026-12-14T10:00:00Z', 'ok'), owner(at, text)].join('\n') + '\n');
    return { dir, tr };
  };

  it('only a push waits for the answer with the old message; approve, fill, a subagent and a plain line pass (LOCK-GUARD-1)', () => {
    const { dir, tr } = project({}, 'Hvorfor?', '2026-12-14T10:01:00Z');
    // LOCK-GUARD-1 (owner 17.12): only a push waits; approve and fill run with a note.
    const command = 'git push origin main';
    const p = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command } });
    const base = OP.denyReason(OP.ownerPending(fs.readFileSync(tr, 'utf8')), 'push');
    // OWNERFIRST-NAME-1: the waiting message's line goes before the default line, which stays last.
    const cut = base.length - OP.OWNER_FIRST_LINE.length;
    const want = `${base.slice(0, cut)}Waiting owner message (2026-12-14T10:01:00Z): "Hvorfor?"; answer it in text first, then rerun. ${OP.OWNER_FIRST_LINE}`;
    expect(foldedDenies(p, shapeOpts)).toEqual([{ decision: 'deny', reason: want, rule: 'push', guard: 'owner-first' }]);
    const approve = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'ravenseat approve A-1' } });
    expect(foldedDenies(approve, shapeOpts)).toEqual([]);
    expect(ownerFirstNote(approve)).toMatch(/^OWNER FIRST \(note\)/);
    const fill = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'ravenseat fill --scratchpad s' } });
    expect(foldedDenies(fill, shapeOpts)).toEqual([]);
    // OWNER-FIRST-SOFT-1 (review H1): the fold path leaves the note for this payload, read by the helper the push
    // guard's WIRE line calls (fold.ownerFirstNote, the same module instance the push guard imported).
    expect(ownerFirstNote(fill)).toMatch(/^OWNER FIRST \(note\): the owner wrote at 2026-12-14T10:01:00Z and has no answer yet \("Hvorfor\?"\)\. fill runs/);
    expect(ownerFirstNote(p)).toBeNull();
    expect(ownerFirstDeny(p)?.reason).toBe(want);
    expect(foldedDenies(HK.read({ cwd: dir, transcript_path: tr, agent_id: 'a1', agent_type: 'ravenseat:track', tool_name: 'Bash', tool_input: { command } }), shapeOpts)).toEqual([]);
    expect(foldedDenies(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'git status' } }), shapeOpts)).toEqual([]);
  });

  // LOCK-GUARD-1 (owner 17.12): the OWNER-ACK receipt is a note once per owner message, never a deny the next call retries.
  it('OWNER-ACK (on): the first call without a command (Monitor) runs with the receipt note once per owner message', () => {
    const { dir, tr } = project({ ownerQuestions: { ack: true } }, 'Ser du dette?', '2026-12-14T10:02:00Z');
    const p = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Monitor', tool_input: {} });
    expect(foldedDenies(p, shapeOpts)).toEqual([]);
    expect(ownerFirstNote(p)).toMatch(/^OWNER ACK \(note, this call runs\):/);
    const again = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Monitor', tool_input: {} });
    expect(foldedDenies(again, shapeOpts)).toEqual([]);
    expect(ownerFirstNote(again)).toBeNull();
  });

  it('OWNER-ACK (on), review M1: an Edit call gets the receipt note while an owner message has come in, none while it is still queued', () => {
    // Times relative to now: a queued entry older than QUEUED_MAX_MS (10 min) no longer holds, so fixed dates went red.
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const { dir, tr } = project({ ownerQuestions: { ack: true } }, 'Hva med Edit?', ago(3));
    const p = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Edit', tool_input: { file_path: 'a.txt', old_string: 'a', new_string: 'b' } });
    expect(ownerFirstDeny(p)).toBeNull();
    expect(ownerFirstNote(p)).toMatch(/^OWNER ACK \(note, this call runs\):/);
    // A message still waiting in the input queue arrives after this call: no receipt can be asked for yet.
    const q = project({ ownerQuestions: { ack: true } }, 'eldre', ago(2));
    fs.appendFileSync(q.tr, J({ type: 'queue-operation', operation: 'enqueue', timestamp: ago(1), content: 'Ny melding' }) + '\n');
    const state = OP.ownerPending(fs.readFileSync(q.tr, 'utf8'));
    expect(state.waiting).toBe(true);
    expect(ownerFirstDeny(HK.read({ cwd: q.dir, transcript_path: q.tr, tool_name: 'Edit', tool_input: { file_path: 'a.txt' } }))).toBeNull();
  });
});

describe('HOOK-MERGE-1: the push guard answer with the folded denials', () => {
  const shape = { decision: 'deny', reason: 'DIALOG GUARD: x', rule: 'prompt-shape', guard: 'prompt-shape' };
  const ownerD = { decision: 'deny', reason: 'OWNER FIRST: y', rule: 'owner-first', guard: 'owner-first' };
  it('nothing folded: the push guard answer as it was', () => {
    const r = { decision: 'ask', reason: 'push-guard: z', rule: 'r', guard: 'push', pkg: null, note: null, guarded: false };
    expect(withFolded(r, [])).toBe(r);
  });
  it('a folded deny wins over an ask, a context line and no answer, with its own rule and guard', () => {
    for (const r of [
      { decision: 'ask', reason: 'push-guard: z', rule: 'r', guard: 'push', pkg: 'p', note: null, guarded: false },
      { decision: null, note: 'heavy', guarded: true },
      { decision: null, note: null, guarded: false, plain: true },
    ]) {
      const got = withFolded(r, [shape, ownerD]);
      expect(got).toMatchObject({ decision: 'deny', reason: 'DIALOG GUARD: x\nOWNER FIRST: y', rule: 'prompt-shape', guard: 'prompt-shape', pkg: null, plain: false });
      expect(got.note).toBe(r.note);
    }
  });
  it('a push guard deny keeps its rule and puts the folded reasons after its own', () => {
    const r = { decision: 'deny', reason: 'push-guard: no', rule: 'force-push', guard: 'push', pkg: null, note: null, guarded: true };
    expect(withFolded(r, [ownerD])).toEqual({ ...r, reason: 'push-guard: no\nOWNER FIRST: y' });
  });
});

// Round 2: the thinking level runs inside the context hook and the approval wait inside the dialog alert, and the
// settings list one process where there were two.
const { recordEffort } = await import('../../../../plugin/scripts/orchestrator/hook-effort.mjs');
const { recordApprovalWait } = await import('../../../../plugin/scripts/orchestrator/hook-approval-wait.mjs');
const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');

describe('HOOK-MERGE-1: the thinking level as a library (run by the context hook)', () => {
  const dirs: string[] = [];
  const before = process.env.QUEUE_FOLDER;
  afterAll(() => {
    if (before === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = before;
    dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  });
  const folder = (withQueue: boolean) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-effort-'));
    dirs.push(d);
    if (withQueue) fs.writeFileSync(path.join(d, 'queue.json'), '{"tasks":[]}');
    process.env.QUEUE_FOLDER = d;
    return d;
  };
  it('writes effort.json with the level and the session, as the old hook did', () => {
    const d = folder(true);
    recordEffort({ effort: { level: 'medium' }, session_id: 's1' }, {});
    const got = JSON.parse(fs.readFileSync(path.join(d, 'effort.json'), 'utf8'));
    expect(got).toMatchObject({ level: 'medium', session: 's1' });
  });
  it('falls back to CLAUDE_EFFORT, and writes nothing without a queue.json or a level', () => {
    const d = folder(true);
    recordEffort({}, { CLAUDE_EFFORT: 'high' });
    expect(JSON.parse(fs.readFileSync(path.join(d, 'effort.json'), 'utf8')).level).toBe('high');
    const e = folder(false);
    recordEffort({ effort: { level: 'medium' } }, {});
    expect(fs.existsSync(path.join(e, 'effort.json'))).toBe(false);
    const f = folder(true);
    recordEffort({}, {});
    expect(fs.existsSync(path.join(f, 'effort.json'))).toBe(false);
  });
  it('never throws on a bad payload', () => {
    folder(true);
    expect(() => recordEffort(null as unknown as object, {})).not.toThrow();
  });
});

describe('HOOK-MERGE-1: the approval wait as a library (run by the dialog alert)', () => {
  it('acts only on a permission prompt: another notification or no payload is no work', () => {
    expect(recordApprovalWait(null)).toBeUndefined();
    expect(recordApprovalWait({ notification: 'idle_prompt', transcript: '/nowhere/x.jsonl' })).toBeUndefined();
  });
});

describe('HOOK-MERGE-1: one process per event where there were two', () => {
  const scripts = (file: string) => {
    const s = JSON.parse(fs.readFileSync(path.join(PLUGIN, file), 'utf8'));
    const out: { event: string; matcher?: string; script: string }[] = [];
    for (const [event, groups] of Object.entries(s.hooks) as [string, { matcher?: string; hooks: { args?: string[] }[] }[]][])
      for (const g of groups) for (const h of g.hooks) out.push({ event, matcher: g.matcher, script: path.basename(h.args?.[0] ?? '') });
    return out;
  };
  it.each(['hooks/hooks.json', 'settings.queue.json'])('%s: the folded hooks are not listed, owner-first starts for the tools it answers, never for the shell ones', (file) => {
    const all = scripts(file);
    const names = all.map((x) => x.script);
    for (const gone of ['hook-prompt-shape.mjs', 'hook-effort.mjs', 'hook-approval-wait.mjs']) expect(names).not.toContain(gone);
    const of = all.filter((x) => x.script === 'hook-owner-first.mjs');
    expect(of).toHaveLength(1);
    expect(of[0].event).toBe('PreToolUse');
    // The three shell tools are the push guard's (a shell call starts one process for both). Read both ways a reader may
    // take the regex: anchored and as a search.
    const anchored = new RegExp(`^(?:${of[0].matcher})$`);
    const search = new RegExp(String(of[0].matcher));
    for (const tool of ['AskUserQuestion', 'Agent', 'Task']) {
      expect(anchored.test(tool), tool).toBe(true);
      expect(search.test(tool), tool).toBe(true);
    }
    // No process starts for a tool the hook has no answer to.
    expect(of[0].matcher).toBe('AskUserQuestion|Agent|Task');
    for (const tool of ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'NotebookEdit', 'WebFetch', 'mcp__x__y', 'BashOutput']) expect(anchored.test(tool), tool).toBe(false);
    for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
      expect(anchored.test(tool), tool).toBe(false);
      expect(search.test(tool), tool).toBe(false);
    }
    expect(all.filter((x) => x.event === 'UserPromptSubmit').map((x) => x.script)).toEqual(['hook-context.mjs']);
    expect(all.filter((x) => x.event === 'Notification').map((x) => x.script)).toEqual(['hook-dialog-alert.mjs']);
    expect(all.find((x) => x.script === 'hook-push-guard.mjs')?.matcher).toBe('Bash|PowerShell|Monitor');
  });
  // SCAN-HOOK-1: an update of a copied-in install must not leave owner-first on the old, wide matcher.
  it.each([
    ['alone in its group', []],
    ['in a group with a hook of the project', [{ type: 'command', command: 'node tools/mine.mjs' }]],
  ])('an update moves owner-first off every non-shell tool: %s', (_name, mine) => {
    const OLD = '^(?!(?:Bash|PowerShell|Monitor)$).*';
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-update-'));
    try {
      const file = path.join(target, '.claude', 'settings.json');
      fs.mkdirSync(path.dirname(file));
      const hook = { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/scripts/orchestrator/hook-owner-first.mjs'], timeout: 10 };
      fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: OLD, hooks: [hook, ...mine] }] } }));
      mergeSettings(target, { hooks: true });
      const groups: { matcher: string; hooks: { args?: string[] }[] }[] = JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PreToolUse;
      const on = groups.filter((g) => g.hooks.some((h) => h.args?.[0]?.endsWith('/hook-owner-first.mjs')));
      expect(on.map((g) => g.matcher)).toEqual(['AskUserQuestion|Agent|Task']);
      expect(groups.find((g) => g.matcher === OLD)?.hooks ?? []).toEqual(mine);
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  });
  it('the hosts call the folded work', () => {
    const src = (f: string) => fs.readFileSync(path.join(PLUGIN, 'scripts', 'orchestrator', f), 'utf8');
    expect(src('hook-context.mjs')).toMatch(/import\('\.\/hook-effort\.mjs'\)\)\.recordEffort\(raw\)/);
    expect(src('hook-dialog-alert.mjs')).toMatch(/import\('\.\/hook-approval-wait\.mjs'\)\)\.recordApprovalWait\(input\)/);
  });
});

// AUD-B5-3 (audit Bolk 5, 9b): the context hook read and parsed queue.json up to three times per run (the owner reminder,
// the pause advice and the compact mode above the limits), about 20 ms each on a 2 MB queue. Now once. The hook runs in
// process as a library (RAVENSEAT_HOOK_LIBRARY, set at the top of this file) against a temporary data folder.
describe('AUD-B5-3: the context hook reads queue.json once per run', () => {
  const ENV_KEYS = [
    'QUEUE_FOLDER',
    'CONTEXT_WARN_STATE',
    'CONTEXT_WARNING',
    'CONTEXT_STOP',
    'CONTEXT_WIND_DOWN',
    'CONTEXT_STOP_ORCHESTRATOR',
    'CONTEXT_COMPACT',
    'CONTEXT_PAUSE',
    'RAVENSEAT_CLAUDE_DIR',
    'RAVENSEAT_MANAGED_CLAUDE_MD',
    'RAVENSEAT_INSTRUCTIONS_TOP',
  ];
  const saved: Record<string, string | undefined> = {};
  let dir = '';
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-queue-once-'));
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    Object.assign(process.env, {
      QUEUE_FOLDER: dir,
      CONTEXT_WARN_STATE: dir,
      CONTEXT_WARNING: '',
      CONTEXT_STOP: '',
      CONTEXT_WIND_DOWN: '',
      CONTEXT_STOP_ORCHESTRATOR: '',
      CONTEXT_COMPACT: '',
      CONTEXT_PAUSE: '',
      RAVENSEAT_CLAUDE_DIR: path.join(dir, 'claude'),
      RAVENSEAT_MANAGED_CLAUDE_MD: '',
      RAVENSEAT_INSTRUCTIONS_TOP: dir,
    });
  });
  afterAll(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a pause message from the bound orchestrator above the limits: one read, for the reminder, the pause tip and the mode', async () => {
    const now = new Date().toISOString();
    const queueFile = path.join(dir, 'queue.json');
    fs.writeFileSync(
      queueFile,
      J({ tasks: [{ id: 'T1', title: 'T1', status: 'waiting', waiting_on: ['Q-1'] }], question: { 'Q-1': { text: 'Pick?', added_at: now } } }),
    );
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), J({ session: 'q', updated: now, event: 'pulse', session_id: 's1' }));
    const tr = path.join(dir, 't.jsonl');
    const usage = { type: 'assistant', timestamp: now, message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, cache_read_input_tokens: 359_999 } } };
    fs.writeFileSync(tr, J(usage) + '\n');
    const { main } = await import('../../../../plugin/scripts/orchestrator/hook-context.mjs');
    // Count the queue file's reads and keep the hook's answer by wrapping the two functions for the run only.
    const realRead = fs.readFileSync;
    const realWrite = process.stdout.write;
    let reads = 0;
    let out = '';
    const counting = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (typeof file === 'string' && path.resolve(file) === path.resolve(queueFile)) reads++;
      return (realRead as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync;
    fs.readFileSync = counting;
    process.stdout.write = ((s: string | Uint8Array) => ((out += String(s)), true)) as typeof process.stdout.write;
    try {
      await main({ session_id: 's1', transcript_path: tr, prompt: 'good night, back tomorrow', cwd: dir });
    } finally {
      fs.readFileSync = realRead;
      process.stdout.write = realWrite;
    }
    expect(reads).toBe(1);
    // The run reached the limit path (the orchestrator above the limits gets the wind-down text).
    expect(out).toMatch(/WIND_DOWN|compact/i);
    // and the reminder path (it needs the queue) ran in the same run.
    expect(out).toMatch(/1 waiting on you: Q-1/);
  });
});

// cicd-RV55 (KS-S32 review tests L1): the waiting-message line's branches (hook-owner-first.mjs stepReason, redacted).
describe('OWNERFIRST-NAME-1: the waiting-message line', () => {
  const LAST = 'LAST LINE.';
  const deny = (s: { text: string }) => `Held: ${s.text}. ${LAST}`;

  it('a redaction that throws shows a placeholder, never the raw text', async () => {
    const { redacted, stepReason } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
    const boom = () => {
      throw new Error('no redactor');
    };
    expect(redacted('my token fake-abc', boom)).toBe('[message not shown]');
    const r = stepReason({ text: 'my token fake-abc', at: '2026-12-17T01:00:00Z' }, 'fill', { redact: boom, denyReason: deny, ownerFirstLine: LAST });
    expect(r).not.toContain('fake-abc');
    expect(r).toContain('"[message not shown]"');
  });

  it('no time says "time unknown"; a short message has no "..."; a long one is cut at 80 with "..."', async () => {
    const { stepReason } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
    const same = (t: string) => t;
    const short = stepReason({ text: 'Why?' }, 'fill', { redact: same, denyReason: deny, ownerFirstLine: LAST });
    expect(short).toBe(`Held: Why?. Waiting owner message (time unknown): "Why?"; answer it in text first, then rerun. ${LAST}`);
    const long = stepReason({ text: 'x'.repeat(100), at: '2026-12-17T01:00:00Z' }, 'fill', { redact: same, denyReason: deny, ownerFirstLine: LAST });
    expect(long).toContain(`"${'x'.repeat(80)}..."`);
  });

  it('a reason that does not end with the default line gets the waiting line at its end', async () => {
    const { stepReason } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
    const r = stepReason({ text: 'Why?', at: 'T' }, 'fill', { redact: (t: string) => t, denyReason: () => 'Held.', ownerFirstLine: LAST });
    expect(r).toBe('Held. Waiting owner message (T): "Why?"; answer it in text first, then rerun.');
  });
});
