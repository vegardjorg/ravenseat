// =============================================================
// pushWordOnly.test.ts: PUSH-WORD-ONLY-1 (owner 17.12, "No push. Only push on push. Dont recommend push.").
//
// Locks, as pure logic (lib/pushBatch.js; no process is started here): push-check's texts (nextStep, the verdict, the
// full gate hint) and the held-push line after a merge and in the pulse print no git push command and no push
// suggestion without the owner's word; with it the CI proof steps are as before. The push guard's batch/ check
// (proofWordCheck) refuses without the word in one text line, and reuses PUSH-CHAT-1's CI-fix cover: after the word,
// re-pushes (batch/ and the base) go on until CI is green on the base, then the next push needs the word again.
// The files are temporary (os.tmpdir()), never the real transcripts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as PB from '../../../../plugin/scripts/orchestrator/lib/pushBatch';

// A pre-push run is required here, so a missing full gate blocks outside push mode owner (PUSH-HOLDS-CUT-2, PUSH-DOCS-1).
const SETUP = PB.pushSetup({ push: { minTasks: 10, prepush: 'npm t' } });
const batch = { taskCount: 1, commits: 3, firstParent: 1, tip: 'a'.repeat(40), tasks: ['A-1'], oldestAt: null } as never;
const tip = 'c'.repeat(40);
const now = Date.parse('2026-12-17T09:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

/** Anything that suggests or names a push to run: a git push command, a "Next: push" step, "push now", "recommended". */
const SUGGESTS = /git push|Next: push|push now|push recommended|say "push"|when ready/i;

function v(x: Record<string, unknown>) {
  return PB.batchVerdict({ batch, setup: SETUP, ...x } as never);
}

// Every temporary folder chat() makes is removed after the file (TEST-LEAKS-1).
const roots: string[] = [];
afterAll(() => {
  for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A temporary data folder and transcript with these owner lines (text, minutes ago). */
function chat(lines: Array<[string, number]>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwo-'));
  roots.push(root);
  const folder = path.join(root, 'data');
  fs.mkdirSync(folder);
  const transcript = path.join(root, 'session.jsonl');
  const row = ([text, min]: [string, number]) =>
    JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: `u-${text}-${min}`, timestamp: ago(min), message: { role: 'user', content: text } });
  fs.writeFileSync(transcript, `${lines.map(row).join('\n')}\n`);
  const add = (text: string, min: number) => fs.appendFileSync(transcript, `${row([text, min])}\n`);
  return { root, folder, transcript, add, timeLog: path.join(root, 'times.jsonl') };
}

describe('acceptance 1: no push command or push suggestion without the owner\'s word', () => {
  it('nextStep: the CI proof push is left out (BLOCKED keeps only the other blocks), NOT YET has no line', () => {
    const ci = (x: Record<string, unknown>) =>
      PB.nextStep({ verdict: v({ ...x, ciProof: true }), batch, setup: SETUP, ciProof: true, now, tip, batchName: 'batch/2026-12-17-4', ...x } as never);
    expect(ci({ fullGate: 'missing' })).toBeNull();
    expect(ci({ fullGate: 'red' })).toBeNull();
    expect(ci({ fullGate: 'missing', health: 'red' })).toBe('Next: clear the 1 block(s) the verdict names (it says how for each), then ravenseat push-check again.');
    expect(PB.nextStep({ verdict: v({}), batch, setup: SETUP })).toBeNull();
    const th = { ...SETUP, mode: 'threshold' };
    expect(PB.nextStep({ verdict: PB.batchVerdict({ batch, setup: th }), batch, setup: th })).toBeNull();
    // KS-S41 (PUSH-WORD-ONLY-1 review tests L2): push-check passes pushWord true in threshold mode (the real caller), and
    // then the line says the orchestrator does not push by itself; the owner's word is what overrides minTasks.
    expect(PB.nextStep({ verdict: PB.batchVerdict({ batch, setup: th }), batch, setup: th, pushWord: true })).toMatch(
      /^Next: the orchestrator does not push by itself below minTasks .*When the owner has said "push"/,
    );
    // A step that pushes nothing still prints, where a missing proof holds the push (PUSH-DOCS-1: not in push mode owner).
    const step = (setup: object, x: object) => PB.nextStep({ verdict: PB.batchVerdict({ batch, setup, fullGate: 'missing', ...x } as never), batch, setup, fullGate: 'missing', ...x } as never);
    expect(step(th, { deltaBase: 'd'.repeat(40), ciProof: true })).toContain('ravenseat gates --delta');
    expect(step(th, {})).toContain('ravenseat gates --full');
    expect(step(SETUP, {})).toBeNull();
  });
  it('the verdict and the full gate hint state the proof, never suggest a push', () => {
    for (const fullGate of ['missing', 'red'])
      expect(PB.batchVerdict({ batch, setup: SETUP, fullGate, ciProof: true } as never).reason).not.toMatch(SUGGESTS);
    expect(PB.fullGateText('missing', tip, null, null, true)).not.toMatch(/push it/);
    expect(PB.fullGateText('red', tip, null, null, true)).not.toMatch(/push it/);
    const large = { ...SETUP, minTasks: 1, warnTasks: 2 };
    const big = PB.batchVerdict({ batch: { ...(batch as object), taskCount: 3 } as never, setup: large });
    expect(big.verdict).toBe('LARGE');
    expect(big.reason).not.toMatch(SUGGESTS);
  });
  it('the held-push line after a merge and in the pulse is the state only', () => {
    expect(PB.heldLine({ commits: 3, base: 'main', cfg: {} })).toBe('3 commits held on main, not pushed');
    expect(PB.heldLine({ commits: 1, base: 'main', cfg: {} })).not.toMatch(SUGGESTS);
  });
  it('ownerSaidPush: false without a transcript or with no "push" line, true on the word, always true in mode threshold', () => {
    const c = chat([['As recommend', 2]]);
    expect(PB.ownerSaidPush({ cfg: {}, dir: path.join(c.root, 'none'), folder: c.folder, now })).toBe(false);
    expect(PB.ownerSaidPush({ cfg: {}, dir: c.root, folder: c.folder, now })).toBe(false);
    c.add('push', 1);
    expect(PB.ownerSaidPush({ cfg: {}, dir: c.root, folder: c.folder, now })).toBe(true);
    expect(PB.ownerSaidPush({ cfg: { push: { mode: 'threshold' } }, dir: null, now })).toBe(true);
    // Display only: nothing was recorded.
    expect(fs.existsSync(path.join(c.folder, PB.CHAT_WORD_MARK_DIR))).toBe(false);
  });
  it('newestMainTranscript: the newest .jsonl directly in the folder, never a subagent file', () => {
    const c = chat([['push', 1]]);
    const sub = path.join(c.root, 'session', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-x.jsonl'), '{}\n');
    expect(PB.newestMainTranscript(c.root)).toBe(c.transcript);
    expect(PB.newestMainTranscript(path.join(c.root, 'missing'))).toBeNull();
  });
  it('newestMainTranscript: of two main .jsonl files the one with the newer mtime wins, in either order', () => {
    const c = chat([['As recommend', 2]]);
    const other = path.join(c.root, 'other.jsonl');
    fs.writeFileSync(other, '{}\n');
    const t = Date.now() / 1000;
    fs.utimesSync(c.transcript, t - 600, t - 600);
    fs.utimesSync(other, t - 60, t - 60);
    expect(PB.newestMainTranscript(c.root)).toBe(other);
    fs.utimesSync(c.transcript, t - 10, t - 10);
    expect(PB.newestMainTranscript(c.root)).toBe(c.transcript);
    // ownerSaidPush reads the newest one only: the word in an older session does not count.
    c.add('push', 1);
    fs.utimesSync(c.transcript, t - 600, t - 600);
    expect(PB.ownerSaidPush({ cfg: {}, dir: c.root, folder: c.folder, now })).toBe(false);
    fs.utimesSync(other, t - 900, t - 900);
    expect(PB.ownerSaidPush({ cfg: {}, dir: c.root, folder: c.folder, now })).toBe(true);
  });
  it('ownerSaidPush: a "push" older than 24 h does not count', () => {
    const c = chat([['push', 24 * 60 + 5]]);
    expect(PB.ownerSaidPush({ cfg: {}, dir: c.root, folder: c.folder, now })).toBe(false);
    const fresh = chat([['push', 24 * 60 - 5]]);
    expect(PB.ownerSaidPush({ cfg: {}, dir: fresh.root, folder: fresh.folder, now })).toBe(true);
  });
  it('wordNeeded: true in push mode owner (the default and an unknown mode), false in threshold', () => {
    expect(PB.wordNeeded({})).toBe(true);
    expect(PB.wordNeeded(null)).toBe(true);
    expect(PB.wordNeeded({ push: { mode: 'owner' } })).toBe(true);
    expect(PB.wordNeeded({ push: { mode: 'bogus' } })).toBe(true);
    expect(PB.wordNeeded({ push: { mode: 'threshold' } })).toBe(false);
  });
  it('proofWordDenyText: one line with the reason, no question, no push suggestion', () => {
    const t = PB.proofWordDenyText('no chat transcript to read');
    expect(t).toBe('a push to a batch/ branch is a push, and only the owner\'s "push" starts one (no chat transcript to read). Nothing was pushed. Do not ask the owner about a push; wait for their word.');
    expect(t).not.toMatch(/[\r\n?]/);
    expect(t).not.toMatch(SUGGESTS);
    // TAG-YES-1: where a yes can count, it says which one question may be asked instead.
    expect(PB.proofWordDenyText('no word', { ask: true })).toMatch(/Nothing was pushed\. Only when the owner clearly meant a push .*Never suggest a push otherwise/);
    expect(PB.proofWordDenyText('no word', { ask: true })).not.toMatch(/[\r\n?]|Do not ask/);
  });
});

describe('acceptance 2: a batch/ push without the owner\'s word is refused in one text line', () => {
  it('no transcript, no "push" line, or a newer line after it: deny, one line, no question', () => {
    const c = chat([['As recommend', 2]]);
    for (const x of [{ transcript: null }, { transcript: c.transcript }]) {
      const r = PB.proofWordCheck({ cfg: {}, folder: c.folder, timeLog: c.timeLog, now, ...x });
      expect(r.deny).toMatch(/^a push to a batch\/ branch is a push, and only the owner's "push" starts one/);
      expect(r.deny).not.toMatch(/\n/);
      expect(r.deny).not.toMatch(/\?/);
    }
    const n = chat([['push', 5], ['wait', 1]]);
    expect(PB.proofWordCheck({ cfg: {}, transcript: n.transcript, folder: n.folder, now }).deny).toMatch(/a newer message of yours came after it/);
  });
  it('mode threshold: the mode is the standing word, no deny', () => {
    expect(PB.proofWordCheck({ cfg: { push: { mode: 'threshold' } }, now })).toEqual({ deny: null });
  });
  it('push.chatWord off still reads the word for the batch/ rule', () => {
    const c = chat([['push', 1]]);
    expect(PB.proofWordCheck({ cfg: { push: { chatWord: false } }, transcript: c.transcript, folder: c.folder, now }).deny).toBeNull();
  });
});

describe('acceptance 3: after the owner\'s word, the CI proof steps and the main push as before', () => {
  it('nextStep with the word prints the proof push command, the watch and the NOT YET override', () => {
    // A red full run: in push mode owner a missing one holds nothing and has no step (PUSH-DOCS-1).
    const step = PB.nextStep({ verdict: v({ fullGate: 'red', ciProof: true }), batch, setup: SETUP, fullGate: 'red', ciProof: true, now, tip, batchName: 'batch/2026-12-17-4', pushWord: true } as never);
    expect(step).toBe(
      `Next: push the tip to a new batch/2026-12-17-4 branch for the CI proof (git push origin ${tip}:refs/heads/batch/2026-12-17-4; main itself is not pushed; it needs the owner's push word), then watch CI there: ravenseat push-check --watch-ci ${tip} (run_in_background), then ravenseat push-check again.`,
    );
    expect(PB.nextStep({ verdict: v({}), batch, setup: SETUP, pushWord: true })).toContain('their word overrides minTasks (1 of 10): push now');
  });
  it('proofWordCheck on the word: no deny, the chat line and the commit that records the use', () => {
    const c = chat([['push', 1]]);
    const r = PB.proofWordCheck({ cfg: {}, transcript: c.transcript, folder: c.folder, timeLog: c.timeLog, now });
    expect(r.deny).toBeNull();
    expect(r.line).toContain('I pushed on your chat word "push"');
    expect(typeof r.commit).toBe('function');
  });
});

describe('the CI-fix window (orchestrator addition 17.12): reuses PUSH-CHAT-1\'s cover', () => {
  it('word, batch/ push, red CI, a newer owner line, fix re-pushes of batch/ and main go on; green on main spends it; no word stays refused', () => {
    const c = chat([['push', 30]]);
    const cfg = {};
    // The proof push on the word: recorded with no tip (a green batch/ run must not spend the word before main).
    const first = PB.proofWordCheck({ cfg, transcript: c.transcript, folder: c.folder, timeLog: c.timeLog, now: now - 25 * 60_000 });
    expect(first.deny).toBeNull();
    expect(first.commit?.()).toBe(true);
    // CI on the batch/ tip went red; the owner wrote something else; the fix commit's batch/ re-push still goes on.
    fs.appendFileSync(c.timeLog, `${JSON.stringify({ event: 'ciWatch', sha: tip, verdict: 'red', time: ago(22) })}\n`);
    c.add('looks slow', 20);
    const fix = 'f'.repeat(40);
    const again = PB.proofWordCheck({ cfg, transcript: c.transcript, folder: c.folder, timeLog: c.timeLog, now: now - 15 * 60_000 });
    expect(again.deny).toBeNull();
    expect(again.commit?.()).toBe(true);
    // CI green on the fixed batch/ tip (the CI watch records it as a base run): the word is not spent by it, so the
    // main push of the round (the push guard's PUSH-CHAT-1 path) goes on and records its tip.
    fs.appendFileSync(c.timeLog, `${JSON.stringify({ event: 'ciWatch', sha: fix, verdict: 'green', time: ago(10) })}\n`);
    const main = PB.chatWordCheck({ cfg, transcript: c.transcript, folder: c.folder, tip: fix, timeLog: c.timeLog, now: now - 5 * 60_000 });
    expect(main.skip).toBe(true);
    if (main.skip) expect(main.commit()).toBe(true);
    // CI is green on a tip the word pushed to main: the word is spent; the next batch/ push needs a new word.
    const after = PB.proofWordCheck({ cfg, transcript: c.transcript, folder: c.folder, timeLog: c.timeLog, now });
    expect(after.deny).toMatch(/spent/);
    // A new word opens the next round.
    c.add('push', 1);
    expect(PB.proofWordCheck({ cfg, transcript: c.transcript, folder: c.folder, timeLog: c.timeLog, now }).deny).toBeNull();
  });
  it('a red CI on main after the word: the fix re-push of main and of a batch/ branch go on until main is green', () => {
    const c = chat([['push', 30]]);
    const main = PB.chatWordCheck({ cfg: {}, transcript: c.transcript, folder: c.folder, tip, timeLog: c.timeLog, now: now - 25 * 60_000 });
    expect(main.skip && main.commit()).toBe(true);
    fs.appendFileSync(c.timeLog, `${JSON.stringify({ event: 'ciWatch', sha: tip, verdict: 'red', time: ago(20) })}\n`);
    c.add('ugh', 15);
    const fix = 'f'.repeat(40);
    expect(PB.proofWordCheck({ cfg: {}, transcript: c.transcript, folder: c.folder, timeLog: c.timeLog, now: now - 10 * 60_000 }).deny).toBeNull();
    const re = PB.chatWordCheck({ cfg: {}, transcript: c.transcript, folder: c.folder, tip: fix, timeLog: c.timeLog, now: now - 8 * 60_000 });
    expect(re.skip && re.commit()).toBe(true);
    fs.appendFileSync(c.timeLog, `${JSON.stringify({ event: 'ciWatch', sha: fix, verdict: 'green', time: ago(3) })}\n`);
    expect(PB.chatWordCheck({ cfg: {}, transcript: c.transcript, folder: c.folder, tip: fix, timeLog: c.timeLog, now }).skip).toBe(false);
  });
  it('without the word there is no window: a red CI and a fix commit change nothing', () => {
    const c = chat([['As recommend', 30]]);
    fs.writeFileSync(c.timeLog, `${JSON.stringify({ event: 'ciWatch', sha: tip, verdict: 'red', time: ago(10) })}\n`);
    expect(PB.proofWordCheck({ cfg: {}, transcript: c.transcript, folder: c.folder, timeLog: c.timeLog, now }).deny).toMatch(/^a push to a batch\/ branch is a push/);
  });
});
