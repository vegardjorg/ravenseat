// =============================================================
// skillSize.test.ts: the queue, setup and add-to-queue skill bodies stay a short core (CTX-TRIM-1).
//
// Why: Claude Code puts the full body of every skill used in a session back after each compaction, so a long skill
// costs its size again after every compaction. Each of the three keeps a short core (at most 5,500 bytes) and points
// to a detail doc in plugin/docs/queue/ for the long text; the doc must exist and keep the sections the core names.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8').replace(/\r\n/g, '\n');

const SKILLS: Array<[string, string, string[]]> = [
  [
    'queue',
    'skill-queue-details.md',
    ['## Lite mode first', '## Phase 1: Get the picture', '## Phase 2', '## Phase 3', '## Phase 4', '## Follow-up entries', '## Shell shape', '## Fewer turns per task'],
  ],
  [
    'setup',
    'skill-setup-details.md',
    ['## 0. Check', '## 1. Write', '## 2. Configure', '### Safety basics', '### How much guidance', '## 3. Create the queue', '### Parallel tracks and spending', '### What the project has', '### Checks that are off', '## 4. Bring in', '## 5. Commit', '## 7. Tell the user how to start'],
  ],
  [
    'add-to-queue',
    'skill-add-details.md',
    ['**Lite mode:**', '0. **Plan entry', '0b. **Shape first', '1. **Split', '2. **Write one', '3. **Map ownership', '4. **Project and feature', '4b. **Cloud or local', '5. **Make one JSON', '5b. **Acceptance', '8. **Investigations'],
  ],
];

describe('the skills Claude Code re-injects after compaction keep a short core', () => {
  it.each(SKILLS)('%s/SKILL.md is at most 5,500 bytes', (name) => {
    expect(Buffer.byteLength(read(`skills/${name}/SKILL.md`))).toBeLessThanOrEqual(5500);
  });

  it.each(SKILLS)('%s/SKILL.md points to its detail doc, which exists', (name, doc) => {
    expect(read(`skills/${name}/SKILL.md`)).toContain('${CLAUDE_PLUGIN_ROOT}/docs/queue/' + doc);
    expect(fs.existsSync(path.join(PLUGIN, 'docs', 'queue', doc))).toBe(true);
  });

  it.each(SKILLS)('the %s detail doc keeps every section the core names', (_name, doc, headings) => {
    const text = read(`docs/queue/${doc}`);
    for (const h of headings) expect(text, h).toContain(h);
  });

  it('the queue core says the orchestrator does not invoke setup-type skills itself', () => {
    const core = read('skills/queue/SKILL.md');
    expect(core).toMatch(/does not invoke setup, kickstart, tune or add-helper/);
    expect(core).toContain('## Shell shape');
  });

  // KS-S28 (review CTX-TRIM-1 gap#1 L1, L2): rules and pointers the trim must not lose.
  it('the cores keep the proposal rules and the parallel-wave background pointer', () => {
    const queue = read('skills/queue/SKILL.md');
    expect(queue).toMatch(/never accept a catalog proposal yourself/);
    expect(queue).toMatch(/`ravenseat external` matches[\s\S]*are proposals for the owner, never something you do yourself/);
    expect(read('skills/add-to-queue/SKILL.md')).toContain('Background: `${CLAUDE_PLUGIN_ROOT}/skills/parallel-wave/SKILL.md`');
  });

  // COMMS-FORMAT-1 (owner 17.12): the chat format for CLI, desktop and phone ships in the instructions; the core keeps
  // the three hard rules and points to the details section, which holds the full rules and the templates.
  it('the queue core and its details teach the chat format: silent routine, no tables, numbered questions with Rec', () => {
    const core = read('skills/queue/SKILL.md');
    expect(core).toContain('## Chat format');
    expect(core).toMatch(/never use Markdown tables in chat/i);
    expect(core).toMatch(/silent on routine substeps/i);
    expect(core).toMatch(/line 1 is the verdict, result or action/i);
    const details = read('docs/queue/skill-queue-details.md');
    const at = details.indexOf('## Chat format (CLI, desktop and phone)');
    expect(at).toBeGreaterThan(-1);
    const sec = details.slice(at, details.indexOf('\n## ', at + 5) === -1 ? undefined : details.indexOf('\n## ', at + 5));
    expect(sec).toMatch(/never use Markdown tables in chat/i);
    expect(sec).toMatch(/pulse ticks/);
    expect(sec).toMatch(/Need your OK \(2\):/);
    expect(sec).toMatch(/\n1\. .+ - .+\n {3}Rec: /);
    expect(sec).toMatch(/Reply: "yes all"/);
    expect(sec).toMatch(/On it\./);
    expect(sec).not.toMatch(/—/);
    expect(read('skills/decide/SKILL.md')).toMatch(/Rec: /);
    expect(read('CLAUDE.queue.md')).toMatch(/no tables in chat/i);
  });

  // COMMS-FORMAT-1 review (tests L1): the no-em-dash rule holds for every text the chat format ships in, not only the
  // details section.
  it.each(['skills/queue/SKILL.md', 'skills/decide/SKILL.md', 'CLAUDE.queue.md', 'skills/parallel-wave/SKILL.md'])('%s has no em dash', (rel) => {
    expect(read(rel)).not.toMatch(/—/);
  });

  // B8-5 review (tests L2): CLAUDE.queue.md points at a heading in parallel-wave/SKILL.md, which must exist.
  it('CLAUDE.queue.md points at "Plain language first", a heading parallel-wave/SKILL.md has', () => {
    expect(read('CLAUDE.queue.md')).toMatch(/"Plain language first" in\s+`?\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/parallel-wave\/SKILL\.md/);
    expect(read('skills/parallel-wave/SKILL.md')).toMatch(/^## Plain language first$/m);
  });

  // COMMS-FORMAT-1 review (gap L3): the hard rule keeps the pointer to the follow-up details.
  it('the queue core points at the "Follow-up entries" details', () => {
    expect(read('skills/queue/SKILL.md')).toContain('(details "Follow-up entries")');
  });

  it('every skill description is at most 400 characters', () => {
    for (const d of fs.readdirSync(path.join(PLUGIN, 'skills'))) {
      const f = path.join(PLUGIN, 'skills', d, 'SKILL.md');
      if (!fs.existsSync(f)) continue;
      const line = /^description:\s*(.*)$/m.exec(fs.readFileSync(f, 'utf8'))?.[1] ?? '';
      expect(line.length, d).toBeLessThanOrEqual(400);
    }
  });
});

// TEST-CONSOLIDATE-2 (merged in, COMPACT-SLIM-1): the setup and add-to-queue skill bodies are about
// 2,000 characters at most. Why: Claude Code re-attaches every skill used in a session in full after each compaction
// (COMPACT-PAIR-1, 17.12: the orchestrator's context right after a compaction was 105k-118k tokens). Each core names its
// steps as one-line pointers and tells the agent to Read a reference beside it, which holds every step in full; these
// tests keep both.
const SLIM: Array<[string, string, string[]]> = [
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
  it.each(SLIM)('%s/SKILL.md is at most 2,000 characters', (name) => {
    expect(read(`skills/${name}/SKILL.md`).length).toBeLessThanOrEqual(2000);
  });

  it.each(SLIM)('%s/SKILL.md tells the agent to Read its reference, which exists', (name) => {
    expect(read(`skills/${name}/SKILL.md`)).toContain('First Read `${CLAUDE_PLUGIN_ROOT}/skills/' + name + '/reference.md`');
    expect(fs.existsSync(path.join(PLUGIN, 'skills', name, 'reference.md'))).toBe(true);
  });

  it.each(SLIM)('the %s reference keeps every step and points to its detail doc', (name, doc, steps) => {
    const ref = read(`skills/${name}/reference.md`);
    for (const s of steps) expect(ref, s).toContain(s);
    expect(ref).toContain(`<plugin root>/docs/queue/${doc}`);
    // A file read with Read gets no ${CLAUDE_PLUGIN_ROOT} substitution: the reference never relies on it.
    expect(ref).not.toMatch(/\$\{CLAUDE_PLUGIN_ROOT\}\//);
  });
});
