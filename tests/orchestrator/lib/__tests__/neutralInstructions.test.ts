// =============================================================
// neutralInstructions.test.ts: the texts a track or a fix round reads state requirements, not who checks them or
// social pressure (NEU-1).
//
// Why: a line like "the gap reviewer checks them one by one" or "be extra careful" makes an agent write for the
// reviewer instead of the requirement, and it costs tokens on every track. The requirement itself stays binary (test
// red then green, an exit code, file:line). Reviewer prompts (agents/reviewer*.md, the gap reviewer's criteria block)
// may name their own role and are not scanned. The phrase list is short on purpose: add a phrase when one shows up.
// Friction: none at run time (a test in this repo only); a new phrase in an agent-facing text turns this test red.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const FR = require('../../../../plugin/scripts/orchestrator/lib/fixRound.js') as any;
const RS = require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js') as any;
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ORCH = path.join(PLUGIN, 'scripts', 'orchestrator');

// Reviewer framing (who checks the work) and pressure phrases. Matched on whitespace-collapsed text, so a phrase
// broken over two lines is still found.
const PHRASES: RegExp[] = [
  /\b(the|a|your|our|gap|main) reviewers? (will|would|checks?|reads?|looks? at|verif(y|ies))\b/i,
  /\bbe (extra|very|especially|really|super) careful\b/i,
  /\b(very|extremely|really|critically) important\b/i,
  /\b(make sure to |to )?impress\b/i,
  /\byou will be (judged|graded|reviewed|checked|evaluated|scored)\b/i,
];

/** The phrases found in a text, each with a short excerpt around it. */
function hits(text: string): string[] {
  const flat = text.replace(/\s+/g, ' ');
  const out: string[] = [];
  for (const re of PHRASES) {
    const m = re.exec(flat);
    if (m) out.push(flat.slice(Math.max(0, m.index - 40), m.index + m[0].length + 20));
  }
  return out;
}

const readFile = (p: string) => fs.readFileSync(p, 'utf8');

// The agent-facing files: the mission template, the non-reviewer agent definitions, the skills, the client mission
// addendum and the hook scripts (their messages and deny texts reach the agent).
const agents = fs
  .readdirSync(path.join(PLUGIN, 'agents'))
  .filter((f) => f.endsWith('.md') && !f.startsWith('reviewer'))
  .map((f) => path.join(PLUGIN, 'agents', f));
const skills = fs
  .readdirSync(path.join(PLUGIN, 'skills'))
  .map((d) => path.join(PLUGIN, 'skills', d, 'SKILL.md'))
  .filter((p) => fs.existsSync(p));
const hooks = fs
  .readdirSync(ORCH)
  .filter((f) => /^hook-.*\.mjs$/.test(f))
  .map((f) => path.join(ORCH, f));
const FILES = [
  path.join(PLUGIN, 'docs', 'mission-template.md'),
  path.join(ORCH, 'lib', 'clients', 'claude', 'mission.js'),
  ...agents,
  ...skills,
  ...hooks,
];

describe('agent-facing texts are neutral (NEU-1)', () => {
  it('the phrase list catches the forms it is meant for', () => {
    expect(hits('say how each is met; the gap reviewer\nchecks them one by one')).toHaveLength(1);
    expect(hits('Be extra careful here.')).toHaveLength(1);
    expect(hits('This is very important.')).toHaveLength(1);
    expect(hits('Fix at the file:line the findings point to.')).toEqual([]);
  });

  it.each(FILES.map((f) => [path.relative(PLUGIN, f), f]))('%s has no reviewer framing or pressure phrase', (_n, f) => {
    expect(hits(readFile(f))).toEqual([]);
  });

  it('the acceptance block in a mission states the requirement without naming the reviewer', () => {
    const block = DC.acceptanceBlock({ id: 'A', acceptance: ['the report has a RESULT line'] });
    expect(block).toContain('file:line');
    expect(hits(block)).toEqual([]);
  });

  it('a fix round (new agent or continued agent) gets neutral file:line findings', () => {
    const o = { id: 'A', title: 'T', class: 'K', branch: 'queue/A' };
    const work = RS.fixWorkLines({ o, reviewFiles: ['notes.md'], base: 'main', branch: 'queue/A' });
    expect(work.join('\n')).toContain('file:line');
    const block = RS.resumeBlock({
      o,
      round: 1,
      reason: 'fix',
      reviewFolder: 'scratch/rev-A',
      reviewFiles: ['notes.md'],
      findingsFile: 'scratch/findings.md',
      original: 'original block',
    });
    const brief = FR.continueBrief({
      id: 'A',
      round: 1,
      branch: 'queue/A',
      worktree: 'wt',
      reportFolder: 'scratch/A-r1',
      findingsFile: 'scratch/findings.md',
      work,
      gates: { quick: ['npm test'] },
    });
    const message = FR.continueMessage({ id: 'A', round: 1, briefFile: 'scratch/fix-A-r1.md' });
    for (const t of [work.join('\n'), block, brief, message]) expect(hits(t)).toEqual([]);
  });
});
