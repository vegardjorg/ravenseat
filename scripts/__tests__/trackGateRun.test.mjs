// =============================================================
// trackGateRun.test.mjs: one gate-line run per delivery (GQ-2).
//
// Why: a K or U track used to run `ravenseat gates --quick` in its own worktree before it delivered, and `ravenseat
// receive` then ran the same quick gate again on the delivered tip, because a track's own run is never evidence. Two
// runs in the machine's gate line per delivery, with quick gates of up to an hour each, filled the line and made receive
// gates hit their time cap while waiting. The fix: a K or U track runs only the precheck and its targeted tests, reports
// gates=TARGETED, and receive is the single gate run.
//
// Locks: the track protocol a K or U track gets (the mission template filtered for the class, and agents/track.md) never
// tells it to run `ravenseat gates --quick`, names the precheck, the targeted tests and gates=TARGETED, and no protocol
// text says a track's own run counts as evidence. D and D+ keep their own full gate (a different gate, not the quick one).
// Red first: the check is also run on a fixture with the old protocol lines (OLD_K below, copied from the template and
// agents/track.md before GQ-2), where it must find the problems.
// The file lives here and not under plugin/scripts/orchestrator/ because that folder is a protected path.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const MT = require('../../plugin/scripts/orchestrator/missionText.js');
const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin');
const read = (rel) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8').replace(/\r\n/g, '\n');

/** The common protocol part of the template (what is copied into every mission), filtered for one class. */
const protocolFor = (text, cls) => {
  const at = text.indexOf('## Common protocol');
  return MT.filterClass(at >= 0 ? text.slice(at) : text, cls);
};

/** What is wrong with a K or U track protocol text: a list of reasons, empty when it is right. */
function problems(text) {
  const out = [];
  if (/ravenseat gates --quick/.test(text)) out.push('tells the track to run gates --quick');
  if (!/ravenseat gates --precheck/.test(text)) out.push('does not name the precheck');
  if (!/gates=TARGETED/.test(text)) out.push('does not name gates=TARGETED');
  if (/(track's own|your own) (gate )?runs? (counts?|is|are) (as )?evidence/i.test(text))
    out.push('says a track run counts as evidence');
  return out;
}

// The old K/U lines (before GQ-2), verbatim from plugin/docs/mission-template.md and plugin/agents/track.md.
const OLD_K = [
  '## Common protocol (copied into every mission)',
  '- Precheck first, every time: `ravenseat gates --precheck` (the cheapest checks on your changed files, stops at the first red',
  '- While working: `ravenseat gates --quick`; commit as soon as the quick gates are green, before any clean-up, so a',
  '<!-- class: K U -->',
  '- Before delivery, K and U: `ravenseat gates --quick --log "<folder>\\gates.log"`. The orchestrator runs',
  '<!-- /class -->',
  '`RESULT status=DONE|PARTIAL branch=<branch> commits=<n> migr=<first-last|-> gates=OK|RED probe=<before→after|-> ownerQuestions=<n> edge=<functions|->`,',
].join('\n');

describe('red first: the check finds the old protocol', () => {
  it('the old K protocol lines tell the track to run gates --quick and have no gates=TARGETED', () => {
    const p = problems(protocolFor(OLD_K, 'K'));
    expect(p).toContain('tells the track to run gates --quick');
    expect(p).toContain('does not name gates=TARGETED');
  });
});

describe('a K or U track does not run the quick gate itself (receive is the single gate run)', () => {
  const template = read('docs/mission-template.md');
  for (const cls of ['K', 'U']) {
    it(`the mission protocol for class ${cls} names the precheck, targeted tests and gates=TARGETED, never gates --quick`, () => {
      const p = protocolFor(template, cls);
      expect(problems(p)).toEqual([]);
      expect(p).toMatch(/single gate run/);
      expect(p).toMatch(/targeted tests/i);
    });
  }

  it('agents/track.md (K and U) tells the track to run the precheck and targeted tests, not the quick gate', () => {
    expect(problems(read('agents/track.md'))).toEqual([]);
  });

  // TPL-1 (11.12): D and D+ deliver like K and U (precheck, done command, targeted tests, gates=TARGETED); the full
  // suite runs at merge and before a push, never in a track.
  it('agents/track-d.md and the D protocol run neither the quick nor the full gate; they name the precheck and gates=TARGETED', () => {
    const t = read('agents/track-d.md');
    expect(problems(t)).toEqual([]);
    expect(t).not.toMatch(/run[^.]*`ravenseat gates --full`, must be green/);
    const d = protocolFor(template, 'D');
    expect(d).not.toMatch(/ravenseat gates --quick/);
    expect(d).not.toMatch(/ravenseat gates --full --log/);
    expect(d).toMatch(/ravenseat gates --precheck/);
  });

  it('no protocol text says a track run counts as evidence', () => {
    for (const t of [template, read('agents/track.md'), read('agents/track-d.md')])
      expect(problems(t)).not.toContain('says a track run counts as evidence');
  });
});
