// =============================================================
// compactRestore.test.ts: the U5 blocks hook-after-compact.mjs adds back (lib/compactRestore.js): the shell and git
// bullets, the owner's last messages (excerpts, the cut marked, bounded, redacted, no tool or hook text), the track block, the
// PreCompact snapshot and its per-session file. The hook's own run: __tests__/hookAfterCompactOnce.test.ts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

import * as CR from '../../../../plugin/scripts/orchestrator/lib/compactRestore';

const row = (o: object) => JSON.stringify(o);
const user = (content: unknown, extra: object = {}) => row({ type: 'user', message: { role: 'user', content }, ...extra });

describe('SHELL_GIT_BLOCK', () => {
  it('names the shell shape and git rules in six lines, about 120 tokens', () => {
    const t = CR.SHELL_GIT_BLOCK;
    expect(t.split('\n')).toHaveLength(6);
    for (const w of ['One command per call', '&&', 'cd', 'heredoc', 'node -e', 'git commit -m', '-- <paths>', 'push']) expect(t, w).toContain(w);
    expect(CR.tokensOf(t)).toBeLessThanOrEqual(140);
  });
});

describe('ownerMessages', () => {
  const transcript = [
    user('first owner message'),
    user([{ type: 'tool_result', tool_use_id: 't1', content: 'TOOL OUTPUT' }]),
    user('<system-reminder>hook text</system-reminder>'),
    user('<task-notification>done</task-notification>'),
    user('meta thing', { isMeta: true }),
    user('This session is being continued from a previous conversation', { isCompactSummary: true }),
    row({ type: 'assistant', message: { content: [{ type: 'text', text: 'assistant words' }] } }),
    user('second: use the key AKIAIOSFODNN7EXAMPLE now'),
    user([{ type: 'text', text: 'third ' + 'x'.repeat(400) }]),
    user('fourth'),
    user('fifth'),
    user('sixth'),
  ].join('\n');

  it('keeps the last five real owner messages, oldest first, and skips tool, hook, meta and summary rows', () => {
    const m = CR.ownerMessages(transcript, { fromStart: true });
    expect(m).toHaveLength(5);
    expect(m[0]).toMatch(/^second/);
    expect(m[4]).toBe('sixth');
    const all = m.join('\n');
    for (const bad of ['TOOL OUTPUT', 'hook text', 'notification', 'meta thing', 'continued', 'assistant words', 'first owner']) expect(all).not.toContain(bad);
  });

  it('cuts each message at 150 characters and redacts secrets', () => {
    const m = CR.ownerMessages(transcript, { fromStart: true });
    expect(m.every((x) => x.length <= CR.OWNER_EACH)).toBe(true);
    expect(m.join('\n')).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(m.join('\n')).toContain('[REDACTED');
  });

  it('a long message keeps its start and the condition at its end, with the cut marked; a short one is whole', () => {
    const m = CR.ownerMessages([user(`Merge the board work ${'and more '.repeat(60)}but wait with the push until I say so`), user('short')].join('\n'), { fromStart: true });
    expect(m[0]).toMatch(/^Merge the board work .* \[…\] .*but wait with the push until I say so$/);
    expect(m[0].length).toBe(CR.OWNER_EACH);
    expect(m[1]).toBe('short');
    const block = CR.ownerBlock(m);
    expect(block).toContain('excerpts');
    expect(block).toContain('[…] marks a cut');
    expect(block).not.toContain('verbatim');
  });

  it('takes the text beside an image; never an image alone, a tool result or another block', () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aaaa' } };
    const text = (t: string) => ({ type: 'text', text: t });
    const rows = [
      user([image, text('this button is wrong')]),
      user([text('and this one'), image]),
      user([image]),
      user([{ type: 'tool_result', tool_use_id: 't1', content: [image, text('TOOL TEXT')] }]),
      user([{ type: 'tool_result', tool_use_id: 't2', content: 'x' }, image, text('BESIDE A RESULT')]),
      user([image, text('<system-reminder>hook text</system-reminder>')]),
      user([text('a third'), image, text('<system-reminder>LATE HOOK</system-reminder>')]),
      user([text('<system-reminder>hook text</system-reminder>'), text('Another session sent a message: UNTAGGED')]),
      user([image, text('<system-reminder>hook text</system-reminder>'), text('UNTAGGED AFTER AN IMAGE')]),
      user([image, text('META')], { isMeta: true }),
      user([{ type: 'unknown_block' }, text('OTHER')]),
    ].join('\n');
    expect(CR.ownerMessages(rows, { fromStart: true, max: 20 })).toEqual(['this button is wrong', 'and this one', 'a third']);
  });

  it("a row that starts with an IDE tag keeps the owner's own text after it", () => {
    const text = (t: string) => ({ type: 'text', text: t });
    const rows = [
      user([text('<ide_opened_file>The user opened a.ts</ide_opened_file>'), text('fix this file')]),
      user([text('<ide_selection>line 3</ide_selection>'), text('and this line'), text('<system-reminder>LATE HOOK</system-reminder>')]),
      user([text('<ide_opened_file>The user opened b.ts</ide_opened_file>')]),
    ].join('\n');
    expect(CR.ownerMessages(rows, { fromStart: true })).toEqual(['fix this file', 'and this line']);
  });

  // SMALL-2512-6 reviewer-security#2:M1: the row's origin decides who wrote it; the tags only when it has none.
  describe('the origin of a row', () => {
    const text = (t: string) => ({ type: 'text', text: t });
    const reminder = '<system-reminder>hook text</system-reminder>';
    const read = (rows: string[]) => CR.ownerMessages(rows.join('\n'), { fromStart: true, max: 20 });

    it("a human row that starts with a system-reminder keeps the owner's text, in its own block or the same one", () => {
      const human = { origin: { kind: 'human' } };
      expect(
        read([
          user([text(reminder), text('own block')], human),
          user(`${reminder}\nsame block`, human),
          user([text('<ide_opened_file>a.ts</ide_opened_file>'), text('after an IDE tag')], human),
          user('why does <system-reminder> show up here', human),
          user(reminder, human),
          user('<system-reminder>never closed', human),
        ]),
      ).toEqual(['own block', 'same block', 'after an IDE tag', 'why does <system-reminder> show up here']);
    });

    it.each(['ide_opened_file', 'teammate-message', 'command-name', 'system-reminder'])("a peer row that starts with <%s> is never the owner's", (tag) => {
      expect(read([user([text(`<${tag}>x</${tag}>`), text('PEER TEXT')], { origin: { kind: 'peer' } })])).toEqual([]);
    });

    it("an untagged peer row, or an origin without a kind, is never the owner's", () => {
      expect(read([user('PEER TEXT', { origin: { kind: 'peer' } }), user('NO KIND', { origin: {} })])).toEqual([]);
    });

    it('a row with no origin follows the tag rule', () => {
      expect(read([user('plain'), user([text('<ide_selection>x</ide_selection>'), text('after a tag')]), user([text(reminder), text('UNTAGGED')])])).toEqual(['plain', 'after a tag']);
    });

    // COMPACT-SCHED-1: the rule of approval/transcript.js (ownerWords, HANDBACK_TEXT), also in a row marked human.
    it('a scheduled row marked human is left out, and an older real owner message takes its place', () => {
      const human = { origin: { kind: 'human' } };
      const scheduled = Array.from({ length: 5 }, (_, i) => user(`loop prompt ${i}`, { ...human, turnOrigin: 'scheduled' }));
      const rows = [user('older owner words', human), ...scheduled, user('newest', human)].join('\n');
      expect(CR.ownerMessages(rows, { fromStart: true })).toEqual(['older owner words', 'newest']);
      expect(read([user('no origin', { turnOrigin: 'scheduled' })])).toEqual([]);
    });

    // REVIEW-2612-REST-1: the rule of approval/transcript.js (isLoopRow): a loop prompt known by its text, with no turnOrigin.
    it("a loop prompt's own text is left out; an owner message that quotes one is kept", () => {
      const human = { origin: { kind: 'human' } };
      const { prompt } = require('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js').loopLines({ now: 0, hours: 1, cli: 'ravenseat', checklist: 'docs/pulse-checklist.md', scratch: 'C:/s' });
      const call = 'Run `ravenseat pulse-check --include-owner --until 2026-12-11T20:00Z`.';
      const quoted = 'why does pulse-check --until 07:00 not stop';
      expect(read([user('older owner words', human), user(call, human), user(prompt, human), user([text(reminder), text(call)], human), user(call), user(quoted, human)])).toEqual(['older owner words', quoted]);
    });

    it.each(['[Subagent hand-back]', 'Another Claude session sent a message'])('a row that opens as a plain hand-back (%s) is left out', (open) => {
      const human = { origin: { kind: 'human' } };
      expect(
        read([
          user('older owner words', human),
          user(`${open}: REPORT`, human),
          user(`${open}: REPORT`),
          user([text(reminder), text(`\n${open}: REPORT`)], human),
          user(`${reminder}\n${open}: REPORT`, human),
        ]),
      ).toEqual(['older owner words']);
    });

    it('a real owner message is still listed: after a system-reminder, with a hand-back named later in it, with no turnOrigin', () => {
      const human = { origin: { kind: 'human' } };
      expect(
        read([
          user([text(reminder), text('after a reminder')], { ...human, turnOrigin: 'human' }),
          user('what does [Subagent hand-back] mean', human),
          user('no turnOrigin'),
        ]),
      ).toEqual(['after a reminder', 'what does [Subagent hand-back] mean', 'no turnOrigin']);
    });
  });

  it('keeps the total under the cap (newest kept first) and the block about 250 tokens at most', () => {
    const many = Array.from({ length: 8 }, (_, i) => user(`${i} ${'y'.repeat(300)}`)).join('\n');
    const m = CR.ownerMessages(many, { fromStart: true });
    expect(m.join('').length).toBeLessThanOrEqual(CR.OWNER_TOTAL);
    expect(m[m.length - 1]).toMatch(/^7 /);
    expect(CR.tokensOf(CR.ownerBlock(m))).toBeLessThanOrEqual(300);
  });

  it('drops the partial first line of a tail, and gives no block without messages', () => {
    expect(CR.ownerMessages(`{"type":"user","mess\n${user('whole')}`)).toEqual(['whole']);
    expect(CR.ownerBlock([])).toBe('');
  });

  // HOST-AUDIT-FIX-1 reviewer-security#1:L1: the Claude hook reads its own transcript, whatever host is recorded.
  it("a hook's own client reads the transcript also with another host recorded; a client without entries gives nothing", () => {
    const claude = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor('claude');
    const host = { env: { RAVENSEAT_HOST: 'codex' }, cursor: null };
    const text = user('merge it when green');
    expect(CR.ownerMessages(text, { fromStart: true, host })).toEqual([]);
    expect(CR.ownerMessages(text, { fromStart: true, host, client: claude })).toEqual(['merge it when green']);
    const dir = mkdtempSync(join(tmpdir(), 'rs-owner-'));
    try {
      const file = join(dir, 's.jsonl');
      writeFileSync(file, text);
      expect(CR.ownerBlockFromFile(file, { client: claude })).toContain('merge it when green');
      expect(CR.ownerBlockFromFile(file, { client: { id: 'x' } })).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('trackTaskFor and trackBlock', () => {
  const queue = {
    tasks: [
      { id: 'A-1', branch: 'queue/A-1', status: 'done' },
      { id: 'A-2', title: 'the second', branch: 'queue/A-2', status: 'running', owned_files: ['lib/a.js', 'lib/b.js'], acceptance: ['a works', 'b works'], done_when: 'npx vitest run tests/a.test.ts' },
    ],
  };

  it('finds the task by RAVENSEAT_TASK_ID first, else by the checked-out branch (not a done one)', () => {
    expect(CR.trackTaskFor(queue, { branch: 'queue/A-2', env: {} })?.id).toBe('A-2');
    expect(CR.trackTaskFor(queue, { branch: 'queue/A-1', env: {} })).toBeNull();
    expect(CR.trackTaskFor(queue, { branch: 'other', env: { RAVENSEAT_TASK_ID: 'A-2' } })?.id).toBe('A-2');
    expect(CR.trackTaskFor(queue, { branch: 'HEAD', env: {} })).toBeNull();
    expect(CR.trackTaskFor(null, { branch: 'queue/A-2', env: {} })).toBeNull();
  });

  it('names id, owned files, acceptance, done command, a bounded git status and the last commits, about 200 tokens', () => {
    const status = Array.from({ length: 20 }, (_, i) => ` M lib/f${i}.js`);
    const t = CR.trackBlock(queue.tasks[1], { branch: 'queue/A-2', status, commits: ['abc123 one', 'def456 two', '789abc three'] });
    for (const w of ['A-2', 'lib/a.js, lib/b.js', '1. a works', '2. b works', 'npx vitest run tests/a.test.ts', 'lib/f0.js', '12 more', 'abc123 one', '789abc three']) expect(t, w).toContain(w);
    expect(t).not.toContain('lib/f19.js');
    expect(CR.tokensOf(t)).toBeLessThanOrEqual(230);
  });
});

// M3 (review 18.12): the track restore swaps the owned line by position and stays under 9,500 characters, keeping the tail.
describe('trackRestoreText', () => {
  const task = { id: 'A-3', title: 'dollars', branch: 'queue/A-3', acceptance: ['a works'], done_when: 'npx vitest run tests/a.test.ts' };
  const block = CR.trackBlock({ ...task, owned_files: [] }, { branch: 'queue/A-3', status: [' M x.js'], commits: ['abc123 one'] });

  it('keeps $ patterns in paths as written', () => {
    const files = "- Owned files (3): routes/$id.tsx, a/$$b.ts, c/$&-$'-$`.ts";
    const t = CR.trackRestoreText({ block, files });
    expect(t).toContain(files);
    expect(t).not.toContain(CR.OWNED_NONE);
    expect(t.startsWith('[hook-after-compact] Your queue track after the compaction')).toBe(true);
    expect(t.endsWith(CR.SHELL_GIT_BLOCK)).toBe(true);
  });

  it('caps the total at 9,500 characters by cutting only the file lines; the tail and the shell block stay', () => {
    const owned = Array.from({ length: 600 }, (_, i) => `src/a/very/long/folder/name/owned-${i}.tsx`);
    const files = `- Owned files (${owned.length}): ${owned.join(', ')}\n- Mission: prompt-A-3.md`;
    expect(files.length).toBeGreaterThan(CR.TRACK_RESTORE_MAX);
    const t = CR.trackRestoreText({ block, files });
    expect(t.length).toBeLessThanOrEqual(CR.TRACK_RESTORE_MAX);
    for (const w of ['- Acceptance: 1. a works', '- Done command: `npx vitest run tests/a.test.ts`', '- git status --short:', ' M x.js', 'abc123 one'])
      expect(t, w).toContain(w);
    expect(t.endsWith(CR.SHELL_GIT_BLOCK)).toBe(true);
    expect(t).toContain('owned-0.tsx');
    expect(t).toContain('the full list is in your mission');
    // A short list is not cut.
    expect(CR.trackRestoreText({ block, files: '- Owned files (1): a.ts' })).not.toContain('cut here');
  });
});

describe('snapshot', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'compact-restore-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('is 10-15 lines at most and deterministic for the same facts', () => {
    const facts = { branch: 'main', status: [' M a.js', '?? b.js'], commits: ['abc one', 'def two', 'ghi three'], runs: [{ id: 'gates-1', what: 'gates --quick', at: '' }], at: '2026-12-12T10:00:00Z' };
    const a = CR.snapshotLines(facts);
    expect(a).toEqual(CR.snapshotLines(facts));
    expect(a.length).toBeLessThanOrEqual(CR.SNAPSHOT_MAX_LINES);
    expect(a.join('\n')).toContain('gates-1 gates --quick');
    const big = CR.snapshotLines({ ...facts, status: Array.from({ length: 50 }, (_, i) => `?? f${i}`) });
    expect(big.length).toBeLessThanOrEqual(CR.SNAPSHOT_MAX_LINES);
  });

  it('lists only the active runs in runs/ (no .done.json)', () => {
    mkdirSync(join(folder, 'runs'));
    writeFileSync(join(folder, 'runs', 'gates-aaa.json'), JSON.stringify({ what: 'gates --quick', startedAt: '2026-12-12T10:00:00Z' }));
    writeFileSync(join(folder, 'runs', 'merge-bbb.json'), JSON.stringify({ what: 'merge X', startedAt: '2026-12-12T09:00:00Z' }));
    writeFileSync(join(folder, 'runs', 'merge-bbb.done.json'), JSON.stringify({ exit: 0 }));
    expect(CR.activeRuns(folder).map((r: { id: string }) => r.id)).toEqual(['gates-aaa']);
  });

  it('is written per session, read back for that session only, and keeps the newest ten sessions', () => {
    expect(CR.writeSnapshot(folder, 's1', ['line one', 'line two'], { now: 1_000 })).toBe(true);
    expect(CR.readSnapshot(folder, 's1')).toBe('line one\nline two');
    expect(CR.readSnapshot(folder, 'other')).toBe('');
    for (let i = 0; i < 12; i++) CR.writeSnapshot(folder, `n${i}`, [`n${i}`], { now: 2_000 + i });
    const doc = JSON.parse(readFileSync(join(folder, 'compact-snapshot.json'), 'utf8'));
    expect(Object.keys(doc.sessions)).toHaveLength(CR.SNAPSHOT_KEEP);
    expect(CR.readSnapshot(folder, 's1')).toBe('');
    expect(CR.readSnapshot(folder, 'n11')).toBe('n11');
  });

  it('V3 P0-6: a subagent (same session_id, own agent id) never overwrites the session snapshot', () => {
    CR.writeSnapshot(folder, 'orch', ['ORCH-LINE'], { now: 1_000 });
    CR.takeSnapshot({ folder, sessionId: 'orch', agentId: 'agent-7', cwd: folder, now: 2_000 });
    expect(CR.readSnapshot(folder, 'orch')).toBe('ORCH-LINE');
    expect(CR.readSnapshot(folder, 'orch', { agentId: 'agent-7' })).toMatch(/branch unknown/);
  });

  it('V3 P1-12: writes through the store\'s locked update, never an unlocked read + write', () => {
    require('../../../../plugin/scripts/orchestrator/lib/store/index.js');
    // Patch every loaded copy of the store module: the module cache is keyed by path, and on Windows the same file can
    // sit in it twice (drive-letter case differs by who loaded it first in a shared worker), so a patch on one copy
    // alone was order-dependent (PL-FINDING-168).
    const copies = Object.keys(require.cache)
      .filter((k) => /lib[\\/]store[\\/]index\.js$/i.test(k))
      .map((k) => require.cache[k]!.exports as { openStore: (o: object) => any });
    const reals = copies.map((m) => m.openStore);
    const calls: string[] = [];
    copies.forEach((m, i) => {
      m.openStore = (o: object) => {
        const st = reals[i](o);
        return {
          ...st,
          readJson: (...a: unknown[]) => (calls.push('readJson'), st.readJson(...a)),
          writeJson: (...a: unknown[]) => (calls.push('writeJson'), st.writeJson(...a)),
          update: (fam: string, fn: (v: unknown) => unknown) => (calls.push('update'), st.update(fam, fn)),
        };
      };
    });
    try {
      expect(CR.writeSnapshot(folder, 's1', ['one'], { now: 1_000 })).toBe(true);
    } finally {
      copies.forEach((m, i) => { m.openStore = reals[i]; });
    }
    expect(calls).toEqual(['update']);
    expect(CR.readSnapshot(folder, 's1')).toBe('one');
  });

  it('takeSnapshot never throws, also outside a git repo', () => {
    expect(() => CR.takeSnapshot({ folder, sessionId: 'x', cwd: folder })).not.toThrow();
    expect(CR.readSnapshot(folder, 'x')).toMatch(/branch unknown/);
  });
});
