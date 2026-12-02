// =============================================================
// skillPaths.test.ts: the skills name the queue's data folder and their section references the way an agent can follow.
//
// Why: an agent follows a skill word for word. A skill that writes `scripts/.queue/mission/<id>.md` sends it to the wrong
// folder in a project whose `dataFolder` (queue.config.json) is something else, so every skill writes `<dataFolder>` and
// explains it once near the top. The setup skill is left out here: it talks about choosing the folder itself.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SKILLS = path.resolve(__dirname, '..', '..', '..', '..', 'skills');
const skillNames = fs.readdirSync(SKILLS).filter((n) => fs.existsSync(path.join(SKILLS, n, 'SKILL.md')));
const skill = (name: string) => fs.readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8');

/** The one explanation line: "`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`". */
const EXPLAIN = /`<dataFolder>` is the `dataFolder` in `queue\.config\.json`, default `scripts\/\.queue`/;

describe('the data folder in the skills (#30)', () => {
  const checked = skillNames.filter((n) => n !== 'setup');

  it('no skill names scripts/.queue literally, except in the explanation line', () => {
    const bad: string[] = [];
    for (const name of checked) {
      skill(name).split(/\r?\n/).forEach((line, i) => {
        if (line.includes('scripts/.queue') && !EXPLAIN.test(line)) bad.push(`${name}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('a skill that writes <dataFolder> explains it once, near the top', () => {
    const bad: string[] = [];
    for (const name of checked) {
      const lines = skill(name).split(/\r?\n/);
      if (!lines.some((l) => l.includes('<dataFolder>'))) continue;
      const at = lines.map((l, i) => (EXPLAIN.test(l) ? i : -1)).filter((i) => i >= 0);
      if (at.length !== 1 || at[0] > 25) bad.push(`${name}: explanation at ${at.map((i) => i + 1).join(',') || 'none'}`);
    }
    expect(bad).toEqual([]);
  });
});
