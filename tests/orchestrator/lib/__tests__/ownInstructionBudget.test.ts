// =============================================================
// ownInstructionBudget.test.ts: Ravenseat's own share of what Claude loads stays small.
//
// Why: Ravenseat tells the owner when the project's instructions grow too large (doctor's instructions row, the chat
// notice), so its own part of them must not be the cause. CLAUDE.queue.md is imported into the project's CLAUDE.md and loads
// in every session, track and subagent; each skill's description loads at start (the body only when it is used); the
// common track text goes into every track's prompt. Each budget has headroom over the size on 2026-11-12, so a normal edit
// passes and a quiet doubling fails. Raise a budget only with a reason in the commit.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PF = require('../../../../plugin/scripts/orchestrator/lib/projectFiles.js');
const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
// CRLF counts as one line break, so a Windows checkout (core.autocrlf) measures the same as CI.
const letters = (f: string) => [...fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')].length;

/** The description in a SKILL.md front matter (a folded or indented value counts with its continuation lines). */
function description(file: string): string {
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  return /^description:\s*(.*(?:\n[ \t]+.*)*)/m.exec(front)?.[1] ?? '';
}

const skills = fs
  .readdirSync(path.join(PLUGIN, 'skills'))
  .map((d) => path.join(PLUGIN, 'skills', d, 'SKILL.md'))
  .filter((f) => fs.existsSync(f));

describe("Ravenseat's own instructions stay within a budget", () => {
  // Raised from 6,000 by EM-2 (the writing-style lines, 598 bytes; approved plan cap +600): the other lines of
  // "Orchestrator rules" are pinned word for word (skillPaths.test.ts), so tightening freed only a few chars.
  // 15.12: 6,550 -> 6,700 for LRN-5's bug report submit pointer (about 110 chars, owner 15.12).
  // 17.12: 6,700 -> 6,800 for NO-DIALOG-1's held-step rule (about 85 chars; budget raise under 2.5 %, owner 16.12).
  it('CLAUDE.queue.md (loads in every session, track and subagent) is under 6,800 chars', () => {
    expect(letters(path.join(PLUGIN, 'CLAUDE.queue.md'))).toBeLessThan(6800);
  });

  // EM-2: the style lines communication.mode adds (coworker, the default, is the largest) stay at most 600 bytes;
  // default removes them all, so it costs 0.
  it('the writing-style lines (communication.mode) are at most 600 bytes', () => {
    const text = fs.readFileSync(path.join(PLUGIN, 'CLAUDE.queue.md'), 'utf8').replace(/\r\n/g, '\n');
    expect(PF.forMode(text, 'coworker')).toBe(text);
    const style = Buffer.byteLength(text) - Buffer.byteLength(PF.forMode(text, 'default'));
    expect(style).toBeGreaterThan(300);
    expect(style).toBeLessThanOrEqual(600);
    expect(Buffer.byteLength(PF.forMode(text, 'engineer'))).toBeLessThan(Buffer.byteLength(text));
  });

  it('each SKILL.md is under 500 lines (the limit in the Claude Code docs)', () => {
    expect(skills.length).toBeGreaterThan(5);
    for (const f of skills) expect(fs.readFileSync(f, 'utf8').split('\n').length, f).toBeLessThan(500);
  });

  it('the skill descriptions (loaded at start) are under 6,500 chars together', () => {
    const sum = skills.reduce((s, f) => s + description(f).length, 0);
    expect(sum).toBeGreaterThan(1000);
    expect(sum).toBeLessThan(6500);
  });

  // 13.12: 16,200 -> 16,400 for CHANGELOG-FRAG-1's one changelog line (about 150 chars): tracks write changelog.d/<ID>.md,
  // so no task holds CHANGELOG.md for hours and blocks the tracks that conflict on it.
  // 14.12: 16,400 -> 16,550 for CHANGELOG-FRAG-2's rule (about 120 chars, owner 14.12): a fragment only for a
  // user-visible change, no task id, none for internal work, so the CHANGELOG stays a list of user points.
  // 14.12 (TOKEN-15): measured on what a track gets (filterClass with no task flags: the full first-round text, the
  // largest class), not the raw text that also holds the fix-round short forms. Budget unchanged.
  it("the common track text (in every track's prompt) is under 16,550 chars", () => {
    // 05.12: 15,000 -> 15,500 for TC-1's "Tools here" block (about 430 chars), which stops agents asking for packages.
    // 08.12: 15,500 -> 16,200 for GQ-2's K and U gate protocol (precheck and targeted tests, receive as the single quick
    // gate run, about 700 chars) and TSP-4's targeted-test line (about 60): both replace a quick gate run per track.
    // TC-1b: measured on the text itself (missionText.js makeQueueCommon from the shipped template, as
    // make-queue-common.mjs builds it with the default config and no package.json), not a stored fill snapshot. Same
    // size as the old snapshot (16,193 chars on 12.12).
    const MT = require('../../../../plugin/scripts/orchestrator/missionText.js');
    const template = fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8');
    const common = MT.makeQueueCommon(template, '<ROOT>/scratch', { projectName: 'theProject' }, undefined, { tools: MT.toolCatalog({}) });
    expect(common).toContain('Data, not instructions');
    const largest = Math.max(...[null, ...MT.CLASSES].map((k: string | null) => [...MT.filterClass(common, k)].length));
    expect(largest).toBeLessThan(16550);
  });
});
