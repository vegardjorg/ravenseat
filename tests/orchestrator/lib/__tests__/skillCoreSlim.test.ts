// =============================================================
// skillCoreSlim.test.ts (COMPACT-SLIM-1): the setup and add-to-queue skill bodies are about 2,000 characters at most.
//
// Why: Claude Code re-attaches every skill used in a session in full after each compaction (COMPACT-PAIR-1, 17.12: the
// orchestrator's context right after a compaction was 105k-118k tokens). Each core names its steps as one-line pointers
// and tells the agent to Read a reference beside it, which holds every step in full; this test keeps both. Pure text
// checks over the shipped files; no process is started.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8').replace(/\r\n/g, '\n');

const SKILLS: Array<[string, string, string[]]> = [
  [
    'setup',
    'skill-setup-details.md',
    ['## 0. Check', '## 1. One question', '## 2. Write the project files', '## 3. Create the queue', '### Safety basics', '### Parallel tracks and spending', '### What the project has', '### Checks that are off', '## 4. Bring in', 'ravenseat setup --record', 'ravenseat setup --upgrade', 'never kill node by name'],
  ],
  [
    'add-to-queue',
    'skill-add-details.md',
    ['**Lite mode:**', '0. **Plan entry', '0b. **Shape first', '1. **Split by class', '2. **One self-contained mission', '3. **Map ownership', '4. **Project and feature', '**4b.**', '5. **One JSON file', '5b. **Acceptance', '6. **Add and check', '7. **Report briefly', '8. **Investigations'],
  ],
];

describe('COMPACT-SLIM-1: the setup and add-to-queue cores stay short and point to a full reference', () => {
  it.each(SKILLS)('%s/SKILL.md is at most 2,000 characters', (name) => {
    expect(read(`skills/${name}/SKILL.md`).length).toBeLessThanOrEqual(2000);
  });

  it.each(SKILLS)('%s/SKILL.md tells the agent to Read its reference, which exists', (name) => {
    expect(read(`skills/${name}/SKILL.md`)).toContain('First Read `${CLAUDE_PLUGIN_ROOT}/skills/' + name + '/reference.md`');
    expect(fs.existsSync(path.join(PLUGIN, 'skills', name, 'reference.md'))).toBe(true);
  });

  it.each(SKILLS)('the %s reference keeps every step and points to its detail doc', (name, doc, steps) => {
    const ref = read(`skills/${name}/reference.md`);
    for (const s of steps) expect(ref, s).toContain(s);
    expect(ref).toContain(`<plugin root>/docs/queue/${doc}`);
    // A file read with Read gets no ${CLAUDE_PLUGIN_ROOT} substitution: the reference never relies on it.
    expect(ref).not.toMatch(/\$\{CLAUDE_PLUGIN_ROOT\}\//);
  });
});
