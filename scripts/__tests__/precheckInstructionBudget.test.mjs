// precheckInstructionBudget.test.mjs: scripts/precheck-guards.mjs checkInstructionBudgets (LINT-PACK-PROD-1 G3), the
// skillSize and ownInstructionBudget limits caught in the precheck, on a throw-away repo. No process is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { INSTRUCTION_BUDGETS as B, checkFiles, checkInstructionBudgets } from '../precheck-guards.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let repo;
const put = (rel, text) => {
  const f = path.join(repo, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const skill = (body, description = 'A short description.') => `---\nname: x\ndescription: ${description}\n---\n${body}`;
const MT = 'plugin/scripts/orchestrator/missionText.js';
/** A stand-in missionText.js: the common text is the template, each class sees all of it. */
const missionText = "module.exports = { CLASSES: ['K'], toolCatalog: () => ({}), makeQueueCommon: (t) => t, filterClass: (t) => t };\n";

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pib-'));
  put('package.json', '{"name":"pib-test","private":true}\n');
  for (const s of ['queue', 'setup', 'add-to-queue', 'other']) put(`plugin/skills/${s}/SKILL.md`, skill('Body.\n'));
  put('plugin/CLAUDE.queue.md', '# Rules\n');
  put('plugin/docs/mission-template.md', 'Template.\n');
  put(MT, missionText);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('checkInstructionBudgets (G3)', () => {
  it('green: files under budget, and nothing is read when no measured file changed', () => {
    expect(checkInstructionBudgets(['plugin/skills/queue/SKILL.md', 'plugin/CLAUDE.queue.md', 'plugin/docs/mission-template.md'], repo)).toEqual([]);
    put('plugin/CLAUDE.queue.md', 'x'.repeat(B.claudeQueueChars));
    expect(checkInstructionBudgets(['package.json'], repo)).toEqual([]);
  });

  it('red: a core SKILL.md over its bytes (skillSize), only for the three core skills', () => {
    put('plugin/skills/setup/SKILL.md', skill('x'.repeat(B.coreSkillBytes)));
    const out = checkInstructionBudgets(['plugin/skills/setup/SKILL.md'], repo);
    expect(out[0]).toMatch(/^skillSize: plugin\/skills\/setup\/SKILL\.md is \d+ bytes, at most 5500$/);
    expect(out.at(-1)).toContain('Fix: shorten the text');
    put('plugin/skills/setup/SKILL.md', skill('Body.\n'));
    put('plugin/skills/other/SKILL.md', skill('x'.repeat(B.coreSkillBytes)));
    expect(checkInstructionBudgets(['plugin/skills/other/SKILL.md'], repo)).toEqual([]);
  });

  it('red: a SKILL.md with too many lines, and descriptions too long together', () => {
    put('plugin/skills/other/SKILL.md', skill('l\n'.repeat(B.skillLines)));
    expect(checkInstructionBudgets(['plugin/skills/other/SKILL.md'], repo)[0]).toMatch(/^ownInstructionBudget: plugin\/skills\/other\/SKILL\.md has \d+ lines, under 500$/);
    put('plugin/skills/other/SKILL.md', skill('Body.\n', 'd'.repeat(B.descriptionChars)));
    expect(checkInstructionBudgets(['plugin/skills/queue/SKILL.md'], repo)[0]).toMatch(/^ownInstructionBudget: the skill descriptions are \d+ chars together, under 6500$/);
  });

  it('red: a setup or add-to-queue SKILL.md over 2,000 characters (skillSize), not the queue one', () => {
    const long = skill('x'.repeat(B.slimSkillChars));
    for (const s of ['setup', 'add-to-queue']) {
      put(`plugin/skills/${s}/SKILL.md`, long);
      expect(checkInstructionBudgets([`plugin/skills/${s}/SKILL.md`], repo)[0]).toBe(`skillSize: plugin/skills/${s}/SKILL.md is ${long.length} characters, at most 2000`);
      put(`plugin/skills/${s}/SKILL.md`, long.slice(0, B.slimSkillChars));
      expect(checkInstructionBudgets([`plugin/skills/${s}/SKILL.md`], repo)).toEqual([]);
    }
    put('plugin/skills/queue/SKILL.md', long);
    expect(checkInstructionBudgets(['plugin/skills/queue/SKILL.md'], repo)).toEqual([]);
  });

  it('red: one skill description over 400 characters (skillSize), green at 400', () => {
    put('plugin/skills/other/SKILL.md', skill('Body.\n', 'd'.repeat(B.oneDescriptionChars)));
    expect(checkInstructionBudgets(['plugin/skills/other/SKILL.md'], repo)).toEqual([]);
    put('plugin/skills/other/SKILL.md', skill('Body.\n', 'd'.repeat(B.oneDescriptionChars + 1)));
    expect(checkInstructionBudgets(['plugin/skills/other/SKILL.md'], repo)[0]).toBe('skillSize: the description of plugin/skills/other/SKILL.md is 401 characters, at most 400');
  });

  it('red: a folded description counts with its continuation lines', () => {
    const line = 'd'.repeat(100);
    const folded = `>-\n${Array.from({ length: Math.ceil(B.descriptionChars / 100) }, () => `  ${line}`).join('\n')}`;
    put('plugin/skills/other/SKILL.md', skill('Body.\n', folded));
    expect(checkInstructionBudgets(['plugin/skills/other/SKILL.md'], repo)[0]).toMatch(/^ownInstructionBudget: the skill descriptions are \d+ chars together, under 6500$/);
  });

  it('red: CLAUDE.queue.md at its char budget (CRLF counts as one), green one under', () => {
    put('plugin/CLAUDE.queue.md', 'x'.repeat(B.claudeQueueChars - 2) + '\r\n');
    expect(checkInstructionBudgets(['plugin/CLAUDE.queue.md'], repo)).toEqual([]);
    put('plugin/CLAUDE.queue.md', 'x'.repeat(B.claudeQueueChars));
    expect(checkInstructionBudgets(['plugin/CLAUDE.queue.md'], repo)[0]).toBe(`ownInstructionBudget: plugin/CLAUDE.queue.md is ${B.claudeQueueChars} chars, under ${B.claudeQueueChars}`);
  });

  it('red: the common track text over budget on a changed template', () => {
    put('plugin/docs/mission-template.md', 'x'.repeat(B.trackTextChars));
    expect(checkInstructionBudgets(['plugin/docs/mission-template.md'], repo)[0]).toBe(`ownInstructionBudget: the common track text is ${B.trackTextChars} chars, under ${B.trackTextChars}`);
  });

  it('red: a missionText.js that cannot build the text fails closed', () => {
    put(MT, 'module.exports = {};\n'); // before any load: require caches the module per path
    expect(checkInstructionBudgets([MT], repo)[0]).toMatch(/^instruction budget: cannot build the track text: /);
  });

  it('checkFiles runs it', () => {
    put('plugin/CLAUDE.queue.md', 'x'.repeat(B.claudeQueueChars));
    expect(checkFiles(['plugin/CLAUDE.queue.md'], repo).join('\n')).toContain('ownInstructionBudget: plugin/CLAUDE.queue.md');
  });

  it("the budgets are the guard tests' own numbers (a raise there without one here fails)", () => {
    const lib = (f) => fs.readFileSync(path.join(REPO, 'tests', 'orchestrator', 'lib', '__tests__', f), 'utf8');
    for (const n of [B.coreSkillBytes, B.slimSkillChars, B.oneDescriptionChars]) expect(lib('skillSize.test.ts')).toContain(`toBeLessThanOrEqual(${n})`);
    const own = lib('ownInstructionBudget.test.ts');
    for (const n of [B.claudeQueueChars, B.skillLines, B.descriptionChars, B.trackTextChars]) expect(own).toContain(`toBeLessThan(${n})`);
  });

  it('the real repo is under every budget', () => {
    const files = ['plugin/CLAUDE.queue.md', 'plugin/skills/queue/SKILL.md', 'plugin/docs/mission-template.md'];
    expect(checkInstructionBudgets(files, REPO)).toEqual([]);
  });
});
