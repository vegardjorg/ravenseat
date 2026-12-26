// =============================================================
// afterCompactBudget.test.ts (TOKEN-17): the after-compact text reserves room for its core first (the stop or drain
// state, the active tasks, the next decision, the owner's last messages, the resume instruction), and the rules, the
// other questions and the queue view each have their own cap, so a long question list or a long rule
// block never cuts the core. Questions are shown whole (never cut inside a choice); the rest by count and id. The quiet
// reminder state is forgotten per session after a compaction, so another session's records survive. Pure logic and
// small temp files only; the hooks as processes are in tests/orchestrator/__tests__/afterCompactSessions-e2e.test.ts.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Q = { sp: string; text?: string | null; recommendation?: string | null; choices?: string[] };
type Active = { id: string; status: string; title: string };
/* eslint-disable @typescript-eslint/no-require-imports */
const KV = require('../../../../plugin/scripts/orchestrator/lib/contextGuard.js') as {
  STANDARD: object;
  AFTER_COMPACT_MAX_DRAW: number;
  AFTER_COMPACT_CAPS: Record<string, number>;
  CHAT_FORMAT_LINE: string;
  activeTasks: (queue: unknown) => Active[];
  afterCompactText: (input: Record<string, unknown>) => string;
};
const W = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js') as {
  quietFile: (folder: string) => string | null;
  quietSays: (ids: string[], o: Record<string, unknown>) => boolean;
  quietForget: (state: unknown, sid: string) => { write: boolean; state: { lines: Record<string, { ids: string[] }> } };
  forgetQuiet: (folder: string | null, o?: { file?: string | null; session?: string | null }) => boolean;
  hookQuietSession: (sid: string | null | undefined) => string | null;
  decideLine: (queue: unknown, o?: Record<string, unknown>) => string | null;
};
/* eslint-enable @typescript-eslint/no-require-imports */

const g = KV.STANDARD;
const MAX = KV.AFTER_COMPACT_MAX_DRAW;
const DRAIN = 'Queue drained since 2026-12-14 08:00 UTC (owner break); `ravenseat resume` to start new tracks.';
const ACTIVE: Active[] = [
  { id: 'TOKEN-17', status: 'running', title: 'After-compact budget' },
  { id: 'TOKEN-9', status: 'review', title: 'Test command' },
  { id: 'HOTFIX-142', status: 'picked', title: 'Mission files' },
];
const DECIDE = '3 waiting on you: Q-1, Q-2, Q-3, I recommend: Option A';
const OWNER = 'The owner\'s last messages (verbatim, redacted):\n  - "stopp køen, ikke start noe nytt før jeg sier fra"';
/** n questions with a long text and three choices each. */
const manyQuestions = (n: number, textLen = 300): Q[] =>
  Array.from({ length: n }, (_, i) => ({
    sp: `Q-${i + 1}`,
    text: `Question ${i + 1} ${'t'.repeat(textLen)}`,
    recommendation: 'choice 1',
    choices: [`choice 1 of Q-${i + 1}: keep it`, `choice 2 of Q-${i + 1}: drop it`, `choice 3 of Q-${i + 1}: later`],
  }));
const full = (extra: Record<string, unknown> = {}) =>
  KV.afterCompactText({
    show: 'ACTIVE (3):\n' + 'x'.repeat(50_000),
    question: manyQuestions(60),
    unpushed: 2,
    base: 'main',
    compactions: 3,
    g,
    rules: '## Orchestrator rules\n' + Array.from({ length: 200 }, (_, i) => `- rule ${i} ${'r'.repeat(60)}`).join('\n'),
    drain: DRAIN,
    active: ACTIVE,
    decide: DECIDE,
    owner: OWNER,
    away: 'Away mode: on until 18:00.',
    restore: 'Shell and git:\n- one\n- two',
    ...extra,
  });

describe('afterCompactText: the core is reserved first (TOKEN-17)', () => {
  it('a long question list, a long rule block and a long queue never cut the stop state or the active tasks', () => {
    const t = full();
    expect(t.length).toBeLessThanOrEqual(MAX);
    expect(t).toContain(DRAIN);
    for (const a of ACTIVE) expect(t).toContain(`${a.id} (${a.status})`);
    expect(t).toContain('Active tasks (3): ');
    expect(t).toContain(`Next decision: ${DECIDE}`);
    expect(t).toContain('RESUME NOW');
    expect(t).toMatch(/Full state: .*show.*decide/);
    expect(t).toContain('Away mode: on until 18:00.');
    // The core comes before every capped part.
    const coreEnd = t.indexOf('Full state:');
    for (const later of ['## Orchestrator rules', 'Open owner questions', 'The queue (ravenseat show):'])
      expect(t.indexOf(later)).toBeGreaterThan(coreEnd);
  });

  // COMMS-FORMAT-1: the chat format reminder is one line in the core, inside its cap, also when everything else is long.
  it('the core carries one chat format reminder line, within its cap, before the capped parts', () => {
    const line = KV.CHAT_FORMAT_LINE;
    expect(line).toMatch(/silent on routine substeps; no tables; number questions 1\.\.N/i);
    expect(line).not.toMatch(/\n/);
    expect(line.length).toBeLessThanOrEqual(KV.AFTER_COMPACT_CAPS.chat);
    for (const t of [full(), KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 1, g })]) {
      expect(t.length).toBeLessThanOrEqual(MAX);
      expect(t.split(line).length - 1).toBe(1);
      expect(t.indexOf(line)).toBeLessThan(t.indexOf('Full state:'));
    }
  });

  it('a stop message from the owner survives everything long around it', () => {
    const t = full();
    expect(t).toContain('stopp køen, ikke start noe nytt før jeg sier fra');
    expect(t.indexOf('stopp køen')).toBeLessThan(t.indexOf('## Orchestrator rules'));
  });

  it('a long project rule block is cut at its own cap with a marker, and the core and the questions head stay', () => {
    const t = full({ rules: '## Orchestrator rules\n' + 'rule line\n'.repeat(5_000) });
    expect(t.length).toBeLessThanOrEqual(MAX);
    expect(t).toContain('rules truncated; read "## Orchestrator rules"');
    const rules = t.slice(t.indexOf('## Orchestrator rules'), t.indexOf('rules truncated'));
    expect(rules.length).toBeLessThanOrEqual(KV.AFTER_COMPACT_CAPS.rules);
    expect(t).toContain(DRAIN);
    expect(t).toContain('Active tasks (3): ');
    expect(t).toMatch(/Open owner questions \(60\):/);
  });

  it('questions are whole entries: every shown one has all its choices; the rest are named by count and id', () => {
    const qs = manyQuestions(60);
    const t = full({ question: qs });
    const shown = qs.filter((q) => t.includes(`  ${q.sp}: `));
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(qs.length);
    for (const q of shown) for (const c of q.choices ?? []) expect(t).toContain(c);
    // No choice of a question that is not shown is in the text (no entry is cut in half).
    for (const q of qs.filter((x) => !shown.includes(x))) expect(t).not.toContain(`choice 1 of ${q.sp}:`);
    const over = t.split('\n').find((l) => l.includes('more not shown here')) ?? '';
    expect(over).toContain(`${qs.length - shown.length} more not shown here: Q-${shown.length + 1}`);
    expect(over).toMatch(/ravenseat decide/);
  });

  it('a question too big for the room is never cut: it goes to the count and id line', () => {
    const huge: Q = { sp: 'Q-BIG', text: 'short', choices: Array.from({ length: 40 }, (_, i) => `option ${i} ${'o'.repeat(150)}`) };
    const t = full({ question: [huge] });
    expect(t).not.toContain('option 0 ');
    expect(t).toContain('1 more not shown here: Q-BIG');
  });

  it('a short input keeps every part whole, as before', () => {
    const t = KV.afterCompactText({
      show: 'ACTIVE (1):\n  X  running  queue/X',
      question: [{ sp: 'Q1', text: 'Should we?', recommendation: 'yes', choices: ['yes', 'no'] }],
      unpushed: 0,
      compactions: 1,
      g,
      rules: '## Orchestrator rules\n- one',
      active: [],
    });
    expect(t).toContain('Active tasks: none.');
    expect(t).toContain('Q1: Should we? (recommendation: yes)\n    1. yes\n    2. no');
    expect(t).toContain('## Orchestrator rules\n- one');
    expect(t).toContain('ACTIVE (1):\n  X  running  queue/X');
    expect(t).not.toContain('truncated');
    expect(t).not.toContain('Next decision');
  });

  it('a decide line longer than its cap is left out whole (so the hook never acknowledges a cut line)', () => {
    const long = `1 waiting on you: Q-1, I recommend: ${'z'.repeat(KV.AFTER_COMPACT_CAPS.decide)}`;
    expect(full({ decide: long })).not.toContain('Next decision');
  });

  it('cicd-RV15: a long drain reason is cut in the middle; the resume hint at the end stays', () => {
    const drain = `Queue drained since 2026-12-14 08:00 UTC (${'r'.repeat(600)}); \`ravenseat resume\` to start new tracks.`;
    const line = full({ drain }).split('\n').find((l) => l.startsWith('Queue drained since')) ?? '';
    // Main's code cut from the end at the cap, so the hint was gone.
    expect(line.length).toBeLessThanOrEqual(KV.AFTER_COMPACT_CAPS.drain);
    expect(line).toMatch(/…; `ravenseat resume` to start new tracks\.$/);
  });

  it('cicd-RV15: the queue view has its own cap, also when the other parts leave more room', () => {
    const t = full({ question: [], rules: '', restore: '' });
    const view = t.slice(t.indexOf('The queue (ravenseat show):\n') + 'The queue (ravenseat show):\n'.length);
    expect(view.length).toBeLessThanOrEqual(KV.AFTER_COMPACT_CAPS.show);
    expect(view).toMatch(/truncated; run ravenseat show\)$/);
  });

  it('many active tasks: whole entries within the cap and +k more', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `T-${i}`, status: 'running', title: 'a title' }));
    const line = full({ active: many }).split('\n').find((l) => l.startsWith('Active tasks (50): ')) ?? '';
    expect(line.length).toBeLessThanOrEqual(KV.AFTER_COMPACT_CAPS.active);
    expect(line).toMatch(/; \+\d+ more \(ravenseat show\)$/);
  });

  it('activeTasks: running, picked and review, in queue order; nothing for a broken queue', () => {
    const queue = {
      tasks: [
        { id: 'A', status: 'waiting', title: 'a' },
        { id: 'B', status: 'running', title: 'b' },
        { id: 'C', status: 'done' },
        { id: 'D', status: 'review' },
        { id: 'E', status: 'picked', title: 'e' },
        null,
      ],
    };
    expect(KV.activeTasks(queue)).toEqual([
      { id: 'B', status: 'running', title: 'b' },
      { id: 'D', status: 'review', title: '' },
      { id: 'E', status: 'picked', title: 'e' },
    ]);
    expect(KV.activeTasks({ tasks: 'x' })).toEqual([]);
    expect(KV.activeTasks(null)).toEqual([]);
  });
});

// HANDOVER-PRUNE-1: the handover block (lib/queueHandover.js handoverBlock) is at most 1,500 characters, reserved in the
// core right after the resume instruction, says the age of handover.json and warns when a merge or an owner decision is
// newer; the last round is built from queue.json; an unbound session still gets the rules and notes.
/* eslint-disable @typescript-eslint/no-require-imports */
const HO = require('../../../../plugin/scripts/orchestrator/lib/queueHandover.js') as {
  BLOCK_MAX: number;
  handoverBlock: (o: Record<string, unknown>) => string;
  lastRound: (q: unknown) => { active: Active[]; merge: { id: string; at: number } | null };
};
/* eslint-enable @typescript-eslint/no-require-imports */
describe('the handover block (HANDOVER-PRUNE-1)', () => {
  const T = Date.parse('2026-12-17T12:00:00.000Z');
  const H = 60 * 60 * 1000;
  const item = (i: number, kind: string) => ({ date: '2026-12-10', text: `${kind} ${i} ${'w'.repeat(180)}` });
  const bigData = { version: 1, rules: Array.from({ length: 12 }, (_, i) => item(i, 'rule')), notes: Array.from({ length: 8 }, (_, i) => item(i, 'note')) };
  const queue = {
    tasks: [
      ...ACTIVE.map((a) => ({ ...a })),
      { id: 'MERGED-1', status: 'done', done: new Date(T - 2 * H).toISOString() },
    ],
  };
  const block = (o: Record<string, unknown> = {}) =>
    HO.handoverBlock({
      data: { version: 1, rules: [{ date: '2026-12-17', text: 'push only on «push»' }], notes: [{ date: '2026-12-17', text: 'scratchpad C:/s', until: '2026-12-20' }] },
      updatedMs: T - 3 * H,
      round: { ...HO.lastRound(queue), questions: ['Q-1', 'Q-2'], unpushed: 4 },
      now: T,
      ...o,
    });

  it('shows the age and the last round from queue.json; warns once when the newest merge is newer than the file', () => {
    const b = block();
    expect(b).toMatch(/^Handover \(handover\.json, updated 3 h ago;/);
    expect(b).toContain('WARNING: handover.json is older than the last merge (MERGED-1, 2 h ago)');
    expect(b.match(/WARNING/g)).toHaveLength(1);
    expect(b).toContain('Active tasks (3): TOKEN-17 (running) After-compact budget; TOKEN-9 (review) Test command; HOTFIX-142 (picked) Mission files');
    expect(b).toContain('Open owner questions (2): Q-1, Q-2');
    expect(b).toContain('Unpushed: 4; last merge: MERGED-1, 2 h ago');
    expect(b).toContain('1. [rule 2026-12-17] push only on «push»');
    expect(b).toContain('2. [note 2026-12-17, until 2026-12-20] scratchpad C:/s');
  });

  it('warns for a newer owner decision too; no warning when the file is newer than both', () => {
    expect(block({ ownerAt: T - H })).toContain('and the last owner decision (1 h ago)');
    const fresh = block({ updatedMs: T - H / 2 });
    expect(fresh).toMatch(/updated 30 min ago/);
    expect(fresh).not.toContain('WARNING');
  });

  it('at most 1,500 characters with 12 long rules and 8 long notes; the rest named by count', () => {
    const b = block({ data: bigData });
    expect(b.length).toBeLessThanOrEqual(HO.BLOCK_MAX);
    expect(b).toContain('Last round (from queue.json):');
    expect(b).toMatch(/\+\d+ more \(ravenseat handover show\)/);
  });

  it('survives a full budget: right after the resume instruction, whole, and the text stays under the cap', () => {
    const b = block({ data: bigData });
    const t = full({ handover: b });
    expect(t.length).toBeLessThanOrEqual(MAX);
    expect(t).toContain(b);
    expect(t.indexOf(b)).toBeGreaterThan(t.indexOf('RESUME NOW'));
    expect(t.indexOf(b)).toBeLessThan(t.indexOf('Full state:'));
    // The block carries the active tasks and the unpushed count, so their own lines are not repeated.
    expect(t.split('Active tasks (3): ')).toHaveLength(2);
    expect(t).not.toContain('Unpushed commits on main');
    // Handover mode: no free-text note to read or keep updated.
    expect(t).not.toContain('Keep the note updated');
    expect(t).toContain('handover rule "<text>"');
    expect(t).toContain('`ravenseat handover show` (the rules and notes).');
  });

  // HANDOVER-LOG-RETIRE-1: the old note has no mode any more; a stray `now` input changes nothing.
  it('a stray `now` (the retired note) is ignored: handover mode, handover show in Full state, no note text', () => {
    const b = block();
    const t = full({ handover: b, now: '## Now\n- active: OLD-NOTE' });
    expect(t).toContain(b);
    expect(t).toContain('`ravenseat handover show` (the rules and notes).');
    expect(t).not.toContain('OLD-NOTE');
    expect(t).not.toMatch(/handover (now|archive|write)|handover-ongoing/);
  });

  it('many long active tasks never push out the questions and unpushed lines (fix round 2, M1)', () => {
    const active = Array.from({ length: 10 }, (_, i) => ({ id: `LONG-TASK-${i}`, status: 'running', title: `a long title ${'t'.repeat(60)}` }));
    const qs = ['Q-1', 'Q-2', 'Q-3', 'Q-4', 'Q-5', 'Q-6'];
    const b = block({ round: { active, merge: null, questions: qs, unpushed: 7 } });
    expect(b.length).toBeLessThanOrEqual(HO.BLOCK_MAX);
    expect(b).toContain('Open owner questions (6): Q-1, Q-2, Q-3, Q-4, Q-5, Q-6');
    expect(b).toContain('Unpushed: 7; last merge: none');
    const line = b.split('\n').find((l) => l.startsWith('  Active tasks (10): ')) ?? '';
    expect(line).toMatch(/; \+\d+ more \(ravenseat show\)$/);
    expect(line).toContain('LONG-TASK-0 (running)');
  });

  it('unbound (no round): the rules and notes still show, no queue state; no handover.json says so', () => {
    const b = block({ round: null });
    expect(b).toContain('push only on «push»');
    expect(b).not.toContain('Last round');
    expect(HO.handoverBlock({ data: null, round: null, now: T })).toMatch(/no handover\.json yet .*handover migrate/);
  });
});

describe('the quiet reminder is forgotten per session after a compaction (TOKEN-17)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const folder = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'token17-quiet-'));
    dirs.push(d);
    return d;
  };
  const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8')) as { lines: Record<string, unknown> };

  it('quietForget (pure): only the records of the given session id go, the hook key and the cursor key alike', () => {
    const state = {
      lines: {
        'decide hook|s1': { ids: ['Q-1'] },
        'waiting queue A|s1': { ids: ['Q-1'] },
        'decide hook|s2': { ids: ['Q-1'] },
        'waiting queue B|s2': { ids: ['Q-2'] },
        'waiting -': { ids: [] },
        'waiting queue C|-': { ids: ['Q-3'] },
      },
    };
    const r = W.quietForget(state, 's1');
    expect(r.write).toBe(true);
    // cicd-RV15: the records no session id is bound to ('-', a cursor not bound yet) go too, as the whole-file delete did.
    expect(Object.keys(r.state.lines).sort()).toEqual(['decide hook|s2', 'waiting queue B|s2']);
    // A session id that is only a part of another one is not matched.
    expect(W.quietForget({ lines: { 'decide hook|s10': { ids: [] } } }, 's1').write).toBe(false);
    expect(W.quietForget(null, 's1')).toEqual({ write: false, state: { lines: {} } });
  });

  it('two sessions, two compactions: the other session keeps its record both times', () => {
    const dir = folder();
    const file = W.quietFile(dir) as string;
    expect(file).toBeTruthy(); // the waiting-line family row (lib/store/families.js)
    const s1 = { folder: dir, kind: 'decide', session: W.hookQuietSession('s1') };
    const s2 = { folder: dir, kind: 'decide', session: W.hookQuietSession('s2') };
    expect(W.quietSays(['Q-1'], s1)).toBe(true);
    expect(W.quietSays(['Q-1'], s2)).toBe(true);
    for (let round = 0; round < 2; round++) {
      expect(W.forgetQuiet(dir, { session: 's1' })).toBe(true);
      expect(Object.keys(read(file).lines)).toEqual(['decide hook|s2']);
      // s2 is not reminded again by s1's compaction; s1 is.
      expect(W.quietSays(['Q-1'], s2)).toBe(false);
      expect(W.quietSays(['Q-1'], s1)).toBe(true);
      expect(W.quietSays(['Q-1'], s1)).toBe(false);
    }
  });

  it('backward compatible: without a session the whole file goes; a missing or old file is handled', () => {
    const dir = folder();
    const file = W.quietFile(dir) as string;
    expect(file).toBeTruthy();
    // An entry written before TOKEN-17 (same format, keyed by kind and session) still reads and is forgotten per session.
    fs.writeFileSync(file, JSON.stringify({ lines: { 'waiting queue A|s1': { ids: ['Q-1'], at: '2026-12-01T00:00:00.000Z' }, 'decide hook|s2': { ids: ['Q-1'], at: '2026-12-01T00:00:00.000Z' } } }));
    expect(W.quietSays(['Q-1'], { folder: dir, kind: 'decide', session: 'hook|s2' })).toBe(false);
    expect(W.forgetQuiet(dir, { session: 's1' })).toBe(true);
    expect(Object.keys(read(file).lines)).toEqual(['decide hook|s2']);
    expect(W.forgetQuiet(dir)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    // Nothing on file: nothing to forget, never throws.
    expect(W.forgetQuiet(dir, { session: 's1' })).toBe(true);
    fs.writeFileSync(file, '{broken');
    expect(W.forgetQuiet(dir, { session: 's1' })).toBe(true);
    expect(W.forgetQuiet(null)).toBe(false);
  });

  it('hookQuietSession: one key for giving and acknowledging the reminder; null without a session id', () => {
    expect(W.hookQuietSession('abc')).toBe('hook|abc');
    expect(W.hookQuietSession(null)).toBeNull();
    expect(W.hookQuietSession('')).toBeNull();
  });
});

describe('decideLine: a changed recommendation gives the line again with the same ids (TOKEN-17)', () => {
  const NOW = Date.parse('2026-12-14T12:00:00.000Z');
  const queueWith = (recommendation: string) => ({
    tasks: [{ id: 'T1', title: 'T1', domain: 'client', class: 'K', status: 'waiting', mission: 'x', waiting_on: ['Q-1'] }],
    question: { 'Q-1': { text: 'Pick?', recommendation, added_at: new Date(NOW - 60_000).toISOString() } },
  });
  let dir = '';
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('same ids and recommendation: quiet; a new recommendation: the line; reminder full: every time', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'token17-rec-'));
    expect(W.quietFile(dir)).toBeTruthy();
    const quiet = { folder: dir, session: 'hook|s1' };
    expect(W.decideLine(queueWith('Option A'), { now: NOW, quiet })).toBe(
      '1 waiting on you: Q-1, I recommend "as recommended", or answer by id\n  - Q-1: Recommend: Option A',
    );
    expect(W.decideLine(queueWith('Option A'), { now: NOW, quiet })).toBeNull();
    expect(W.decideLine(queueWith('Option B'), { now: NOW, quiet })).toMatch(/Q-1: Recommend: Option B$/);
    expect(W.decideLine(queueWith('Option B'), { now: NOW, quiet })).toBeNull();
    expect(W.decideLine(queueWith('Option B'), { now: NOW, quiet, reminder: 'full' })).toMatch(/Option B$/);
  });

  it('SLOT-COUNT-1: a full reminder (many long ids and recommendations) still fits the after-compact cap', () => {
    const ids = Array.from({ length: 9 }, (_, i) => `Q-A-RATHER-LONG-QUESTION-ID-${i}`);
    const q = {
      tasks: ids.map((id, i) => ({ id: `T${i}`, title: 't', domain: 'client', class: 'K', status: 'waiting', mission: 'x', waiting_on: [id] })),
      question: Object.fromEntries(ids.map((id) => [id, { text: 'Pick?', recommendation: 'word '.repeat(40), added_at: new Date(NOW - 60_000).toISOString() }])),
    };
    const text = W.decideLine(q, { now: NOW }) ?? '';
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(KV.AFTER_COMPACT_CAPS.decide);
    const [head, ...items] = text.split('\n');
    const named = head.replace(/ \+\d+ more.*$/, '').replace('9 waiting on you: ', '').split(', ');
    expect(items).toHaveLength(named.length);
    named.forEach((id, i) => expect(items[i]).toMatch(new RegExp(`^ {2}- ${id}: Recommend: word`)));
  });
});
