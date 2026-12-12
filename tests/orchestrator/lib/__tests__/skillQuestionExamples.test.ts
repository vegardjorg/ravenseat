// =============================================================
// skillQuestionExamples.test.ts: the owner-question examples in the skills pass the card check.
//
// Why: `add` and `question` refuse a new plain question without the card fields (category, context, if_yes, if_no,
// recommendation among the choices), in lite and full mode alike. An agent copies the skill's example, so an example
// that lacks a field teaches a command that is refused. Each example is taken from the skill text as written and run
// through setQuestion with strict on, the same call `add` and `question` make.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  setQuestion: (queue: object, input: object, now?: string, o?: { strict?: boolean }) => { set: string[]; error: string[] };
};
/* eslint-enable @typescript-eslint/no-require-imports */

const SKILLS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'skills');
const skill = (name: string) => fs.readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8');
const strict = (input: object) => L.setQuestion({ tasks: [] }, input, undefined, { strict: true }).error;

/** The flags of one `ravenseat question <id> …` example: `--x "…"` pairs, each --choice kept, the type as question. */
function questionFlags(line: string) {
  const id = /ravenseat question (\S+)/.exec(line)![1];
  const field: Record<string, unknown> = { type: 'question' };
  const choices: string[] = [];
  for (const m of line.matchAll(/--([a-z-]+) "([^"]*)"/g)) {
    if (m[1] === 'choice') choices.push(m[2]);
    else field[m[1].replace('-', '_')] = m[2];
  }
  // --category takes a bare key.
  const cat = /--category ([a-z-]+)/.exec(line);
  if (cat) field.category = cat[1];
  if (choices.length) field.choices = choices;
  return { [id]: field };
}

describe('the owner-question examples in the skills', () => {
  it('add-to-queue, the lite one-liner: add --json with a question', () => {
    const json = /ravenseat add --json '(\{"tasks".*?\}\}\})'/s.exec(skill('add-to-queue'))![1];
    expect(strict(JSON.parse(json).question)).toEqual([]);
  });

  it('add-to-queue, the full JSON file in step 5', () => {
    const block = /```json\r?\n(\s*\{ "tasks"[\s\S]*?)```/.exec(skill('add-to-queue'))![1];
    expect(strict(JSON.parse(block).question)).toEqual([]);
  });

  it('review: the architecture decision', () => {
    const line = /`(ravenseat question Q-REV-[^`]+)`/.exec(skill('review'))![1];
    expect(strict(questionFlags(line.replace('<n>', '1')))).toEqual([]);
  });

  it('plans: the owner question', () => {
    const line = /`(ravenseat question <id>[^`]+)`/.exec(skill('plans'))![1].replace('<id>', 'Q-PL-1');
    expect(strict(questionFlags(line))).toEqual([]);
  });
});

// Audit gaps 8 and 9 (plans/owner-questions-audit-2026-12-05.md): the asks that are not registered questions still give
// the owner a recommendation (and, for the reviewer, the card fields), in the words of the skill or agent itself.
describe('the ad-hoc asks in skills and agents carry a recommendation', () => {
  const AGENTS = path.resolve(SKILLS, '..', 'agents');
  it('setup: the first ASK recommends yes to both, with why', () => {
    const s = skill('setup');
    const ask = s.slice(s.indexOf('Then ASK the user two things'), s.indexOf('Then run `ravenseat setup`'));
    expect(ask).toMatch(/Recommend(ation)?:? yes to both/i);
    expect(ask).not.toMatch(/the user's call\./);
  });

  it('pick: the external-accept ask names what was found and recommends one answer', () => {
    const s = skill('pick');
    const step = s.slice(s.indexOf('**Check work outside the queue first:**'), s.indexOf('1. **Pick:**'));
    expect(step).toMatch(/recommend/i);
    expect(step).toMatch(/sha/);
  });

  it('reviewer-area: an architecture decision names the card fields', () => {
    const a = fs.readFileSync(path.join(AGENTS, 'reviewer-area.md'), 'utf8');
    const arch = a.slice(a.indexOf('- **architecture:**'), a.indexOf('## Answer'));
    for (const field of ['context', 'if-yes', 'if-no', 'recommendation']) expect(arch, field).toContain(field);
  });
});
