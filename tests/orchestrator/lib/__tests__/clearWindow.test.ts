// =============================================================
// clearWindow.test.ts (CLEAR-WINDOW-1): the clear window after a push. Pure logic and the state file in a temp folder;
// no process is started. The hook run end to end is in tests/orchestrator/__tests__/afterCompactSessions-e2e.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const CW = require('../../../../plugin/scripts/orchestrator/lib/clearWindow.js');
const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');

const MB = 1024 * 1024;
const temp: string[] = [];
afterAll(() => {
  for (const d of temp) fs.rmSync(d, { recursive: true, force: true });
});

describe('offerClear', () => {
  it('the threshold is a 150 MB constant', () => {
    expect(CW.CLEAR_WINDOW_BYTES).toBe(150 * MB);
  });

  it('over 150 MB with nothing active or in review: one line offering /clear', () => {
    const line = CW.offerClear({ transcriptBytes: 151 * MB, active: 0, review: 0 });
    expect(line).toBe(
      'Clear window: the session log is 151 MB and the queue is empty; type /clear now if you want a fresh context. The queue resumes from handover.json.',
    );
    expect(line.split('\n')).toHaveLength(1);
  });

  it('under or at 150 MB: no line', () => {
    expect(CW.offerClear({ transcriptBytes: 149 * MB, active: 0, review: 0 })).toBeNull();
    expect(CW.offerClear({ transcriptBytes: 150 * MB, active: 0, review: 0 })).toBeNull();
  });

  it('work active or in review: no line (counts or lists)', () => {
    expect(CW.offerClear({ transcriptBytes: 400 * MB, active: 1, review: 0 })).toBeNull();
    expect(CW.offerClear({ transcriptBytes: 400 * MB, active: 0, review: 2 })).toBeNull();
    expect(CW.offerClear({ transcriptBytes: 400 * MB, active: [{ id: 'A' }], review: [] })).toBeNull();
  });

  it('an unknown size or an unknown work count fails closed: no line', () => {
    expect(CW.offerClear({ transcriptBytes: null, active: 0, review: 0 })).toBeNull();
    expect(CW.offerClear({ transcriptBytes: 400 * MB, active: undefined, review: 0 })).toBeNull();
    expect(CW.offerClear({ transcriptBytes: Number.NaN, active: 0, review: 0 })).toBeNull();
  });
});

describe('workCounts', () => {
  it('running and picked are active, review is review; other statuses do not count', () => {
    const q = { tasks: [{ status: 'running' }, { status: 'picked' }, { status: 'review' }, { status: 'done' }, { status: 'waiting' }] };
    expect(CW.workCounts(q)).toEqual({ active: 2, review: 1 });
    expect(CW.workCounts({ tasks: [{ status: 'done' }] })).toEqual({ active: 0, review: 0 });
  });

  it('an unreadable queue gives unknown counts (no offer)', () => {
    expect(CW.workCounts(null)).toEqual({ active: null, review: null });
    expect(CW.workCounts({})).toEqual({ active: null, review: null });
  });
});

describe('isBasePush', () => {
  const ok = 'To github.com:o/r.git\n   1a2b3c4..5d6e7f8  main -> main\n';
  it('a git push whose output updated the base branch', () => {
    expect(CW.isBasePush({ command: 'git push origin main', output: ok, base: 'main' })).toBe(true);
    expect(CW.isBasePush({ command: 'git -c x=y push', output: ok, base: 'main' })).toBe(true);
  });

  it('not a push, a dry run, another branch, nothing to push or a rejected push: false', () => {
    expect(CW.isBasePush({ command: 'git status', output: ok, base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'echo push', output: ok, base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'git push --dry-run origin main', output: ok, base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'git push -n origin main', output: ok, base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'git push origin HEAD:batch/x', output: ' * [new branch]  HEAD -> batch/x\n', base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'git push', output: 'Everything up-to-date\n', base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'git push', output: ' ! [rejected]  main -> main (fetch first)\nerror: failed to push', base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'git push', output: '   1..2  main -> mainline\n', base: 'main' })).toBe(false);
  });

  it('non-string input: false', () => {
    expect(CW.isBasePush({ command: null, output: ok, base: 'main' })).toBe(false);
    expect(CW.isBasePush({ command: 'git push', output: null, base: 'main' })).toBe(false);
  });
});

describe('outputText', () => {
  it('reads a string, stdout and stderr, or an output field', () => {
    expect(CW.outputText('a')).toBe('a');
    expect(CW.outputText({ stdout: 'a', stderr: 'b' })).toBe('a\nb');
    expect(CW.outputText({ output: 'c' })).toBe('c');
    expect(CW.outputText(null)).toBe('');
  });
});

describe('clearResume', () => {
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  const H = 3_600_000;
  const CWD = path.resolve('/work/repo');
  const OLD = path.resolve('/t/old.jsonl');
  const rec = (over = {}) => ({ session: 's-old', transcript: OLD, cwd: CWD, pushAt: NOW - 10 * 60_000, offeredAt: null, usedAt: null, ...over });
  const cursor = { session_id: 's-old' };
  // The fresh session after /clear: a new id, a new transcript in the same folder, the same cwd.
  const fresh = { cwd: CWD, session: 's-new', transcript: path.resolve('/t/new.jsonl') };
  const at = (record: object, over = {}) => CW.clearResume({ record, cursor, now: NOW, ...fresh, ...over });

  it('a push under 1 h ago: resume, bound when the cursor holds the pushing session', () => {
    expect(at(rec())).toEqual({ bound: true, session: 's-old', transcript: OLD });
    expect(at(rec(), { cursor: { session_id: 'other' } })).toEqual({ bound: false, session: 's-old', transcript: OLD });
  });

  it('a push over 1 h ago without an offer: nothing', () => {
    expect(at(rec({ pushAt: NOW - H - 1 }))).toBeNull();
  });

  it('an offered window resumes after the hour too; a stale offer does not', () => {
    expect(at(rec({ pushAt: NOW - 3 * H, offeredAt: NOW - 3 * H }))?.bound).toBe(true);
    expect(at(rec({ pushAt: NOW - 30 * H, offeredAt: NOW - 30 * H }))).toBeNull();
  });

  it('used once: a used window gives nothing, for the push window and the offer window', () => {
    expect(at(rec({ usedAt: NOW - 60_000 }))).toBeNull();
    expect(at(rec({ offeredAt: NOW - 60_000, usedAt: NOW - 30_000 }))).toBeNull();
  });

  it('a foreign session gets nothing: another cwd, another transcripts folder, or no cwd', () => {
    expect(at(rec(), { cwd: path.resolve('/work/other') })).toBeNull();
    expect(at(rec(), { transcript: path.resolve('/elsewhere/new.jsonl') })).toBeNull();
    expect(at(rec(), { cwd: null })).toBeNull();
    expect(at(rec({ cwd: null }))).toBeNull();
    // The same session id is enough when the transcript is unknown.
    expect(at(rec({ transcript: null }), { session: 's-old', transcript: null })?.bound).toBe(true);
    expect(at(rec({ transcript: null }), { transcript: null })).toBeNull();
  });

  it('no record, a broken record or a push time in the future: nothing', () => {
    expect(at(null as unknown as object)).toBeNull();
    expect(at({ pushAt: NOW })).toBeNull();
    expect(at(rec({ pushAt: NOW + H }))).toBeNull();
  });
});

describe('idleClearResume (FIXROUND-5M-CLAMP-1)', () => {
  const cursor = { session_id: 's-old' };
  const holderOk = { allow: true, holder: 's-old' };
  const emptyQueue = { tasks: [{ status: 'done' }, { status: 'waiting' }] };

  it('allows the bound orchestrator to rebind on /clear when 0 tasks are active or in review', () => {
    expect(CW.idleClearResume({ cursor, holder: holderOk, queue: emptyQueue })).toEqual({
      bound: true,
      session: 's-old',
      transcript: null,
      idle: true,
    });
  });

  it('refuses when work is running or in review, when queue is unreadable, or when holder does not match', () => {
    expect(CW.idleClearResume({ cursor, holder: holderOk, queue: { tasks: [{ status: 'running' }] } })).toBeNull();
    expect(CW.idleClearResume({ cursor, holder: holderOk, queue: { tasks: [{ status: 'review' }] } })).toBeNull();
    expect(CW.idleClearResume({ cursor, holder: holderOk, queue: null })).toBeNull();
    expect(CW.idleClearResume({ cursor, holder: { allow: false, holder: 's-old' }, queue: emptyQueue })).toBeNull();
    expect(CW.idleClearResume({ cursor: null, holder: { allow: true, holder: null }, queue: emptyQueue })).toBeNull();
  });
});

describe('the state file', () => {
  it('records a push, the offer, and a used clear; reads back what it wrote', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-window-'));
    temp.push(dir);
    expect(CW.readState(dir)).toBeNull();
    CW.recordPush(dir, { session: 's1', transcript: '/t/a.jsonl', cwd: '/w', now: 1000, offered: false });
    expect(CW.readState(dir)).toEqual({ session: 's1', transcript: '/t/a.jsonl', cwd: '/w', pushAt: 1000, offeredAt: null, usedAt: null });
    CW.recordPush(dir, { session: 's1', transcript: '/t/a.jsonl', now: 2000, offered: true });
    expect(CW.readState(dir)).toMatchObject({ pushAt: 2000, offeredAt: 2000, usedAt: null });
    CW.markUsed(dir, 3000);
    expect(CW.readState(dir)).toMatchObject({ pushAt: 2000, offeredAt: 2000, usedAt: 3000 });
    expect(fs.existsSync(path.join(dir, CW.STATE_FILE))).toBe(true);
  });
});

describe('afterPushClearWindow (CLEAR-WINDOW-2: every push form records, the offer reaches the owner)', () => {
  const KV = require('../../../../plugin/scripts/orchestrator/lib/contextGuard.js');
  const out = { stdout: '', stderr: 'To github.com:o/r.git\n   1a2b3c4..5d6e7f8  main -> main\n' };
  const empty = { tasks: [{ status: 'done' }] };
  const folder = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-window-push-'));
    temp.push(d);
    return d;
  };

  for (const command of ['git push', 'git push origin main', 'git -C /work/repo push origin main', 'git -C "C:/a b" push']) {
    it(`${command}: writes the clear window record`, () => {
      const dir = folder();
      const answer = KV.afterPushClearWindow({ command, output: out, base: 'main', session: 's1', transcript: '/t/a.jsonl', cwd: '/w', bytes: 1, queue: empty, folder: dir, now: 5000 });
      expect(answer).toBeNull();
      expect(CW.readState(dir)).toEqual({ session: 's1', transcript: '/t/a.jsonl', cwd: '/w', pushAt: 5000, offeredAt: null, usedAt: null });
    });
  }

  it('over 150 MB with an empty queue: the offer is a visible systemMessage line for the owner (and context for the model)', () => {
    const dir = folder();
    const answer = KV.afterPushClearWindow({ command: 'git -C /work/repo push', output: out, base: 'main', session: 's1', bytes: 151 * MB, queue: empty, folder: dir, now: 7000 });
    const line = CW.offerClear({ transcriptBytes: 151 * MB, active: 0, review: 0 });
    expect(answer.systemMessage).toBe(line);
    expect(answer.systemMessage.split('\n')).toHaveLength(1);
    expect(answer.hookSpecificOutput).toEqual({ hookEventName: 'PostToolUse', additionalContext: line });
    expect(CW.readState(dir)).toMatchObject({ pushAt: 7000, offeredAt: 7000 });
  });

  it('no base push, a subagent or a missing folder: nothing written', () => {
    const dir = folder();
    expect(KV.afterPushClearWindow({ command: 'git status', output: out, base: 'main', folder: dir })).toBeNull();
    expect(KV.afterPushClearWindow({ command: 'git push --dry-run', output: out, base: 'main', folder: dir })).toBeNull();
    expect(KV.afterPushClearWindow({ command: 'git push', output: out, base: 'main', agentId: 'a1', folder: dir })).toBeNull();
    expect(KV.afterPushClearWindow({ command: 'git push', output: out, base: 'main', folder: '' })).toBeNull();
    expect(CW.readState(dir)).toBeNull();
  });
});

describe('the hook registration (nothing runs /clear by itself)', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const script = (g: { hooks: { args?: string[] }[] }) => g.hooks.map((h) => path.basename(h.args?.[0] ?? ''));

  it('SessionStart runs hook-after-compact.mjs on compact and on clear, not on startup or resume', () => {
    const groups = hooks.SessionStart.filter((g: any) => script(g).includes('hook-after-compact.mjs'));
    expect(groups).toHaveLength(1);
    const re = new RegExp(`^(?:${groups[0].matcher})$`);
    for (const s of ['compact', 'clear']) expect(re.test(s), s).toBe(true);
    for (const s of ['startup', 'resume']) expect(re.test(s), s).toBe(false);
  });

  // CLEAR-WINDOW-2 (H1): the `if` rule is a permission glob on the command. `git push*` missed `git -C <path> push`.
  // CLEAR-WINDOW-3: the hooks.json filter is `Bash(*)`/`PowerShell(*)` now, so a push inside a compound line
  // (`cd x && git push`), `GIT_DIR=x git push` and `/usr/bin/git push` reach the hook too; the hook itself returns at
  // once when the command has no `push` (the early exit below) and decides with clearWindow.isBasePush.
  const ruleMatches = (rule: string, tool: string, command: string) => {
    const m = /^(\w+)\((.*)\)$/.exec(rule);
    if (!m || m[1] !== tool) return false;
    const re = new RegExp(`^${m[2].split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');
    return re.test(command);
  };
  const PUSHES = ['git push', 'git push origin main', 'git -C /work/repo push origin main', 'git -c core.x=y push', 'git --no-pager push'];
  // Push forms only the wide filter lets through (CLEAR-WINDOW-3's reason for widening it).
  const WIDE_PUSHES = ['cd /work/repo && git push origin main', 'GIT_DIR=/r/.git git push', '/usr/bin/git push', 'npm run lint; git push'];
  const afterCompactGroup = (file: string) => {
    const all = JSON.parse(fs.readFileSync(file, 'utf8')).hooks;
    const groups = all.PostToolUse.filter((g: any) => script(g).includes('hook-after-compact.mjs'));
    expect(groups).toHaveLength(1);
    expect(groups[0].matcher).toBe('Bash|PowerShell');
    for (const h of groups[0].hooks) expect(h.timeout).toBe(10);
    return groups[0];
  };

  it('hooks.json: PostToolUse runs hook-after-compact.mjs on every shell call (Bash(*)/PowerShell(*)), as a 10 s notice hook', () => {
    const group = afterCompactGroup(path.join(PLUGIN, 'hooks', 'hooks.json'));
    const ifs: string[] = group.hooks.map((h: any) => h.if);
    expect(ifs).toEqual(['Bash(*)', 'PowerShell(*)']);
    for (const tool of ['Bash', 'PowerShell'])
      for (const c of [...PUSHES, ...WIDE_PUSHES]) expect(ifs.some((r) => ruleMatches(r, tool, c)), `${tool} ${c}`).toBe(true);
    // Each tool's rule is its own: the Bash rule does not fire for another tool.
    expect(ruleMatches('Bash(*)', 'Read', 'git push')).toBe(false);
  });

  // settings.queue.json (the self-hosted project's copy) may still carry the narrower `git *` filter until its WIRE
  // line lands; either filter must let every plain git push form through.
  it('settings.queue.json: PostToolUse runs hook-after-compact.mjs on every plain git push form, as a 10 s notice hook', () => {
    const group = afterCompactGroup(path.join(PLUGIN, 'settings.queue.json'));
    const ifs: string[] = group.hooks.map((h: any) => h.if);
    expect([['Bash(*)', 'PowerShell(*)'], ['Bash(git *)', 'PowerShell(git *)']]).toContainEqual(ifs);
    for (const tool of ['Bash', 'PowerShell'])
      for (const c of PUSHES) expect(ifs.some((r) => ruleMatches(r, tool, c)), `${tool} ${c}`).toBe(true);
  });

  it('the hook returns before loading config or clients when a shell call has no push', () => {
    const src = fs.readFileSync(path.join(PLUGIN, 'scripts', 'orchestrator', 'hook-after-compact.mjs'), 'utf8');
    const early = src.indexOf("hook_event_name === 'PostToolUse'");
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(src.indexOf("require('./lib/projectRoot.js')"));
    expect(early).toBeLessThan(src.indexOf("require('./lib/queueConfig.js')"));
    expect(early).toBeLessThan(src.indexOf("require('./lib/contextGuard.js')"));
    // The early-exit line tests the command for a whole word `push` and exits: the wide filter stays one cheap process.
    const line = src.slice(src.lastIndexOf('\n', early) + 1, src.indexOf('\n', early));
    expect(line).toContain('process.exit(0)');
    const m = /!(\/.+?\/)\.test\(String\(RAW\?\.tool_input\?\.command/.exec(line);
    expect(m, line).not.toBeNull();
    const word = new RegExp(m![1].slice(1, -1));
    for (const c of ['npm test', 'git status', 'ls -la', 'git pushd', 'Get-ChildItem']) expect(word.test(c), c).toBe(false);
    for (const c of [...PUSHES, ...WIDE_PUSHES]) expect(word.test(c), c).toBe(true);
    // cicd-RV115 (reviewer-tests#1:L2): the line itself runs in-process (no hook process): it exits for a PostToolUse
    // call with no push, and never for a push, another event or a call without the event name.
    // eslint-disable-next-line no-new-func
    const run = new Function('RAW', 'process', line);
    const exits = (raw: unknown) => {
      let code: number | null = null;
      run(raw, { exit: (c: number) => { code = c; } });
      return code;
    };
    for (const c of ['npm test', 'git status', 'git pushd', '']) expect(exits({ hook_event_name: 'PostToolUse', tool_input: { command: c } }), c).toBe(0);
    expect(exits({ hook_event_name: 'PostToolUse', tool_input: {} })).toBe(0);
    for (const c of [...PUSHES, ...WIDE_PUSHES]) expect(exits({ hook_event_name: 'PostToolUse', tool_input: { command: c } }), c).toBeNull();
    expect(exits({ hook_event_name: 'SessionStart', tool_input: { command: 'npm test' } })).toBeNull();
    expect(exits({ hook_event_name: 'PreCompact' })).toBeNull();
    expect(exits({})).toBeNull();
  });

  it('the plugin only offers: no hook or the module sends /clear', () => {
    const src = fs.readFileSync(path.join(PLUGIN, 'scripts', 'orchestrator', 'lib', 'clearWindow.js'), 'utf8');
    expect(src).not.toMatch(/initialUserMessage|execFile|spawn/);
  });
});
