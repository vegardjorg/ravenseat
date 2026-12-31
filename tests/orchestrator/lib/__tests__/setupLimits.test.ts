// =============================================================
// setupLimits.test.ts: /ravenseat:setup shows the machine's suggestion and sets maxConcurrent only on the owner's yes.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
// A Windows checkout may have CRLF line endings (core.autocrlf), so the text is read with LF.
// COMPACT-SLIM-1: the skill is its short core plus the reference beside it, which the core tells the agent to Read
// first; the steps are in the reference.
const read = (name: string) => fs.readFileSync(path.join(PLUGIN, 'skills', 'setup', name), 'utf8').replace(/\r\n/g, '\n');
const SKILL = `${read('SKILL.md')}\n${read('reference.md')}`;

/** The text of the section that starts with this heading, up to the next heading of level 2 or 3. */
function section(heading: string): string {
  const start = SKILL.indexOf(heading);
  if (start < 0) return '';
  const rest = SKILL.slice(start + heading.length);
  const end = rest.search(/\n#{2,3} /);
  return end < 0 ? rest : rest.slice(0, end);
}

describe('/ravenseat:setup: parallel tracks', () => {
  const text = section('### Parallel tracks and spending (one question)');

  it('shows the machine suggestion and sets maxConcurrent only on a yes', () => {
    expect(text).toContain('ravenseat machine');
    expect(text).toContain('ravenseat limit maxConcurrent');
    expect(text).toMatch(/ASK/);
  });
});
