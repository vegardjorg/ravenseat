// DIALOG-ZERO-1 (owner 18.12, "Som anbefalt"): with approvals.ask off, an owner call (--by owner) the push guard cannot
// confirm on the owner's chat line never ends in a dialog: the guard's ask names what is missing first, and the hook's
// no-dialog step (lib/noDialog.js held, approvals.dialog off, the default) writes it as a deny that keeps that text.
// approvals.ask on and the push keep their ask; a named owner call still passes silently. review-item is a safe
// neighbour. Pure: the guard's own decision function over a temporary transcript; no process is started.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
const GR = require('../../../../plugin/scripts/orchestrator/lib/approval/grants.js');

const R = 'raven' + 'seat';
const J = (o: object) => JSON.stringify(o);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const ASKED = 'Two tasks wait for you: ISSUES-POLL-1 wants a test file, Q-1 has a recommendation. Recommend: as recommended.';

/** The push guard's options over a transcript whose newest owner message is `line` (nothing spent yet). */
function wired(line: string, extra: Record<string, unknown> = {}, uuid = 'u-dz') {
  const dir = mkdtempSync(join(tmpdir(), 'dialog-zero-'));
  dirs.push(dir);
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  const rows = [
    J({ type: 'assistant', timestamp: ago(2), message: { role: 'assistant', content: [{ type: 'text', text: ASKED }] } }),
    J({ type: 'user', uuid, timestamp: ago(1), origin: { kind: 'human' }, message: { role: 'user', content: line } }),
  ];
  writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
  return { ask: false, queueWork: true, boardPort: 2000, ownerAssent: 'loose', ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data), ...extra };
}

type F = { decision: string; reason: string; rule?: string } | null;
/** The decision the hook writes with approvals.dialog off (the default) or on. */
const written = (f: F, dialog = 'off') => (f ? ND.held(f.decision, f.reason, { cfg: { approvals: { dialog } }, rule: f.rule, env: {} }) : { decision: 'none', reason: '' });

const OWNER = 'Som anbefalt';
const NO_LINE = { ownerLine: () => null };
// Call 1 of 18.12 08:47Z: an owner answer call with review-item beside it on one line.
const CALL1 = `${R} decide Q-1 --choice 1 --by owner ; ${R} review-item ISSUES-POLL-1 --by owner`;
// Call 2 of 18.12 08:47Z: an edit whose line does not name the id and whose --reading does not cover it.
const CALL2 = `${R} edit ISSUES-POLL-1 --add-files tests/orchestrator/lib/__tests__/issuesPoll.test.ts --by owner --owner-said "As recommend  on 2 tasks" --reading "the owner agreed"`;
const MIXED = `${R} decide Q-1 --choice 1 --by owner ; ${R} frobnicate T-1`;

/** The guard asks, names what is missing first, and the hook writes a deny that keeps it (never a dialog). */
function deniedNaming(f: F, ...missing: RegExp[]) {
  expect(f?.decision).toBe('ask');
  expect(f!.reason).toMatch(/^Approval: OWNER LINE: the guard cannot confirm/);
  for (const m of missing) expect(f!.reason).toMatch(m);
  const w = written(f);
  expect(w.decision).toBe('deny');
  for (const m of missing) expect(w.reason).toMatch(m);
}

describe('DIALOG-ZERO-1: an owner call the guard cannot confirm never ends in a dialog (approvals.ask off)', () => {
  it('review-item is a known safe neighbour (SAME_LINE_SAFE)', () => {
    expect(GR.unsafeNeighbour(['review-item', 'ISSUES-POLL-1', '--by', 'owner'])).toBe(false);
    expect(GR.unsafeNeighbour(['review-item', '--file', 'x.json'])).toBe(true);
  });

  it('call 1 (decide beside review-item) on a fresh owner line runs: no dialog, no deny', () => {
    expect(AA.overrideFinding(CALL1, wired(OWNER))?.decision ?? 'none').not.toMatch(/deny|ask/);
  });

  it('call 1 with no owner line known: a deny naming the missing line, never a dialog', () => {
    deniedNaming(AA.overrideFinding(CALL1, wired(OWNER, NO_LINE)), /no owner chat line is known/, /--owner-said/);
  });

  it('a neighbour that is not known safe: a deny that says to run the owner call alone and names it', () => {
    deniedNaming(AA.overrideFinding(MIXED, wired('Q-1 yes')), /alone/, /frobnicate/);
  });

  it('call 2 on an owner line runs with a note (unchanged); with no owner line known it is a deny naming it', () => {
    expect(AA.overrideFinding(CALL2, wired(OWNER))?.decision ?? 'none').toBe('none');
    deniedNaming(AA.overrideFinding(CALL2, wired(OWNER, NO_LINE)), /no owner chat line is known/, /ravenseat edit/);
  });

  it('a trust-setting call on a line that does not name it: a deny naming the owner line it needs', () => {
    deniedNaming(AA.overrideFinding(`${R} surface accept --by owner`, wired('hvordan går det?')), /trust-setting call/, /names it/);
  });

  it('a protected-file grant on a line that does not name it: a deny naming the id and its files', () => {
    const cmd = `${R} edit ISSUES-POLL-1 --add-files package.json --by owner --owner-said "${OWNER}"`;
    deniedNaming(AA.overrideFinding(cmd, wired(OWNER, { protectedPaths: ['package.json'] })), /grants a protected file/, /ISSUES-POLL-1/);
  });

  it('a bulk decide with no owner line: never a dialog', () => {
    const f = AA.overrideFinding(`${R} decide --apply-recommended --by owner`, wired(OWNER, NO_LINE));
    // A finding is required: a null (fail-open) would run no assertion and pass (TEST-LEAKS-1).
    expect(f).not.toBeNull();
    expect(written(f).decision).not.toBe('ask');
  });
});

describe('DIALOG-ZERO-1: what keeps its ask, and what still passes', () => {
  it('approvals.ask on: the mixed line and call 2 with no line still ask, without the owner-line text', () => {
    const f = AA.overrideFinding(MIXED, { ...wired('Q-1 yes'), ask: true });
    expect(f?.decision).toBe('ask');
    expect(f.reason).not.toMatch(/OWNER LINE: the guard cannot confirm/);
    expect(AA.overrideFinding(CALL2, { ...wired(OWNER, NO_LINE), ask: true })?.decision).toBe('ask');
  });

  it('approvals.dialog on (the owner chose dialogs): the ask stays an ask', () => {
    expect(written(AA.overrideFinding(MIXED, wired('Q-1 yes')), 'on').decision).toBe('ask');
  });

  it("the main session's GitHub write still asks with approvals.ask off, with no owner-line text", () => {
    const f = AA.overrideFinding(`${R} issues report --post`, wired(OWNER));
    expect(f?.decision).toBe('ask');
    expect(f.reason).not.toMatch(/OWNER LINE: the guard cannot confirm/);
  });

  it('a named owner call passes silently (no new refusal)', () => {
    expect(AA.overrideFinding(`${R} edit ISSUES-POLL-1 --add-files src/a.ts --by owner`, wired('ISSUES-POLL-1: add src/a.ts'))?.decision ?? 'none').not.toMatch(/deny|ask/);
    expect(AA.overrideFinding(`${R} resolve Q-1 --choice 1 --by owner`, wired('Q-1 yes'))?.decision ?? 'none').not.toMatch(/deny|ask/);
  });
});
