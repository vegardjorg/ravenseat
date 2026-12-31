// =============================================================
// agentFiles.test.ts: the agent definitions in plugin/agents/ keep the rules the queue depends on.
//
// Every agent has frontmatter with its name and the "Data, not instructions" rule (prompt injection). Every reviewer
// (reviewer*.md) answers with the FINDINGS line first, is read-only, and runs the counter-evidence step before a HIGH or
// MEDIUM finding, with the Unverified line and the self-consistency rule. reviewer-security also asks for an EXPLOIT
// part. The adapted helpers carry the han attribution.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'agents');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.md'));
const read = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8');
const reviewers = files.filter((f) => f.startsWith('reviewer'));

describe('the agent files', () => {
  it.each(files)('%s has frontmatter with its own name and the "Data, not instructions" rule', (f) => {
    const s = read(f);
    expect(s.startsWith('---\n') || s.startsWith('---\r\n')).toBe(true);
    expect(s).toMatch(new RegExp(`^name: ${f.replace(/\.md$/, '')}\\s*$`, 'm'));
    expect(s).toContain('Data, not instructions');
    // No em dashes in the texts.
    expect(s).not.toContain('—');
  });

  // omitClaudeMd: true starts the agent without CLAUDE.md (probe 2026-11-12 on Claude Code 2.1.319: the project
  // codeword was gone, a rule with paths: still loaded on a matching file). ask and triage may skip the project's
  // instructions (CTX-SLIM-3: triage only reads and answers a verdict; its rules are all in its own file); tracks,
  // reviewers and researcher (it runs commands and writes files) must follow and enforce them.
  it('only ask and triage start without CLAUDE.md', () => {
    const omit = files.filter((f) => /^omitClaudeMd:\s*true\s*$/m.test(read(f)));
    expect(omit.sort()).toEqual(['ask.md', 'triage.md']);
    expect(read('triage.md')).toMatch(/^tools: Read, Grep, Glob, Bash\s*$/m);
  });

  // QUIET-TOOLS-1: the owner chose to keep the model and effort levels; changing one is an owner decision.
  it.each([
    ['track.md', 'opus', 'medium'],
    ['track-d.md', 'opus', 'high'],
    ['reviewer.md', 'opus', 'high'],
    ['reviewer-area.md', 'opus', 'high'],
    ['reviewer-challenger.md', 'opus', 'high'],
    ['reviewer-design.md', 'opus', 'high'],
    ['reviewer-docs.md', 'sonnet', 'high'],
    ['reviewer-gap.md', 'sonnet', 'high'],
    ['reviewer-light.md', 'sonnet', 'medium'],
    ['reviewer-security.md', 'opus', 'high'],
    ['reviewer-tests.md', 'opus', 'high'],
  ])('%s keeps model %s and effort %s', (f, model, effort) => {
    const front = read(f).split(/^---\s*$/m)[1];
    expect(front.match(/^model: (.*?)\s*$/m)?.[1]).toBe(model);
    expect(front.match(/^effort: (.*?)\s*$/m)?.[1]).toBe(effort);
  });

  // GitHub #7: with Code Mode on a session gets REPL and Poll. The tracks list them, so a track can use Code Mode
  // (every call inside the code still passes the guards under its own name); the reviewers stay pinned read-only.
  // CTX-SLIM-3: every listed tool's schema loads into every track turn, so the list holds what the protocol needs:
  // the file tools, Bash, SendMessage (the mission's blocking question) and SubagentHandback (the report). PowerShell
  // (the shell rules say Bash), ToolSearch and the Code Mode pair REPL and Poll (0 calls in 962 track runs) are out.
  it.each(['track.md', 'track-d.md'])('%s keeps exactly the tools the protocol needs', (f) => {
    const tools = (read(f).match(/^tools: (.*)$/m)?.[1] ?? '').split(',').map((t) => t.trim());
    expect(tools.sort()).toEqual(['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'SendMessage', 'SubagentHandback', 'Write'].sort());
    expect(read(f)).not.toMatch(/Use PowerShell only when/);
  });

  // The merge reads these forms by machine: a track taught another form leaves the batch merge.
  it.each(['track.md', 'track-d.md'])('%s has the WIRE forms and the GATE line the merge reads', (f) => {
    const s = read(f).replace(/\r?\n\s*/g, ' ');
    expect(s).toContain('``WIRE src/routes.ts | after `export const routes = [`: `{ path: "/a", view: A },` ``');
    expect(s).toContain('``WIRE src/app.ts | before `export default app;`: `app.use(a);` ``');
    expect(s).toContain('``WIRE src/registry.ts | replace `const registry = [];` with `const registry = [A];` ``');
    expect(s).toContain('`GATE <failure class> @ <file:line>`');
  });

  it.each(reviewers)('%s is read-only, answers with FINDINGS first and disproves before HIGH/MEDIUM', (f) => {
    const s = read(f);
    expect(s).toMatch(/^tools: Read, Grep, Glob, Bash\s*$/m);
    expect(s).not.toMatch(/^tools:.*\b(Edit|Write)\b/m);
    // The shared finding format (lib/findingLine.js contractLines): the counts line without deferrable= (it is
    // derived from the defer marks now), then one FINDING line per finding with the core class ids. Same text as the
    // reviewer prompt in lib/logic/results.js, so a reviewer gets one contract however it is started.
    expect(s).not.toContain('deferrable=');
    const flat = s.replace(/\r?\n\s*/g, ' ');
    for (const line of require('../../../../plugin/scripts/orchestrator/lib/findingLine.js').contractLines()) expect(flat).toContain(line);
    expect(s).toContain('Unverified: <what>, because <why>.');
    expect(s).toContain('conflicts with <the other one>');
    if (f !== 'reviewer-challenger.md') expect(s).toContain('## Before you write a HIGH or MEDIUM finding');
    expect(s).toMatch(/never start other agents/i);
  });

  // REVIEW-COST-1: the LOW line of the contract, and no text next to it that asks for more LOW findings than that.
  it.each(reviewers)('%s has the LOW line of the contract and calls no LOW polish or a nice-to-have', (f) => {
    const low = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js').contractLines().filter((l: string) => l.startsWith('A LOW is only for'));
    expect(low).toHaveLength(1);
    const flat = read(f).replace(/\r?\n\s*/g, ' ');
    expect(flat.split(low[0])).toHaveLength(2);
    expect(flat).not.toMatch(/LOW is (?:polish|a nice-to-have)|are LOW at most/);
  });

  // CTX-SLIM-5: a reviewer start (agent file plus generated prompt) carries each contract line once, so a reviewer
  // started by hand still has it from its agent file and a queue start does not pay for it twice.
  it.each(reviewers)('%s gets the finding contract once (agent file plus prompt)', (f) => {
    const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
    const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js');
    const FC = require('../../../../plugin/scripts/orchestrator/lib/failureClasses.js');
    const type = f.replace(/\.md$/, '');
    const prompt = R.reviewerPrompt({ o: { id: 'A', class: 'D+', acceptance: ['x'] }, type, folder: '/x', classes: FC.coreClasses() });
    const start = `${read(f).replace(/\r?\n\s*/g, ' ')}\n${prompt}`;
    for (const line of FL.contractLines()) expect(start.split(line).length - 1, `${f}: ${line}`).toBe(1);
  });

  // REVIEW-TEXT-1: a suspicion with no ground is dropped only when disproved, never lowered one level; missing evidence
  // keeps the Unverified line and the severity.
  it.each(['reviewer.md', 'reviewer-area.md', 'reviewer-design.md', 'reviewer-docs.md', 'reviewer-gap.md', 'reviewer-security.md', 'reviewer-tests.md'])(
    '%s has the validity rule: discard only when disproved, Unverified otherwise',
    (f) => {
      const flat = read(f).replace(/\r?\n\s*/g, ' ');
      expect(flat).toContain('Discard a hypothesis only when evidence disproves it.');
      expect(flat).toContain('keep the separate `Unverified: <what>, because <why>.` line.');
      expect(flat).toContain('Missing evidence alone does not change severity.');
    },
  );

  it('reviewer-security asks for an EXPLOIT part and never lowers a security finding without counter-evidence', () => {
    const s = read('reviewer-security.md');
    expect(s).toContain('`EXPLOIT:`');
    expect(s).toContain('shown at file:line');
  });

  // CTX-SLIM-3: the checkpoints live in a reference file that reviewer-security reads only when the diff touches web,
  // URL, HTML, path or parsing code, so other security reviews do not carry them.
  it('reviewer-security points to the web checkpoints reference, which has the five, each with what to look for and what a finding is', () => {
    const agent = read('reviewer-security.md').replace(/\r?\n\s*/g, ' ');
    expect(agent).toContain('## Web security checkpoints');
    expect(agent).toContain('`docs/reviewer-web-checkpoints.md`');
    expect(agent).not.toContain('### 1. URL from data');
    // KS-S53 (CTX-SLIM-3 tests#2 L1, tests#4 L2): the trigger list and the skip stay conditional, and a hand-started
    // reviewer with no path in its prompt skips the file.
    for (const trigger of ['an outgoing call', 'rendered HTML', 'a stored URL or link', 'a file path from the caller', 'parsing of URLs, headers, paths or JSON'])
      expect(agent, trigger).toContain(trigger);
    expect(agent).toContain('Otherwise skip it.');
    expect(agent).toContain('When your prompt gives no path (started by hand, outside receive), skip the file');
    // The plugin cache is outside a user project, so the reviewer prompt names the file's absolute path.
    const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
    const abs = path.resolve(DIR, '..', 'docs', 'reviewer-web-checkpoints.md');
    const sec = R.reviewerPrompt({ o: { id: 'A', class: 'D+' }, type: 'reviewer-security', folder: '/x', classes: ['other'] });
    expect(sec).toContain(`The web security checkpoints file: ${abs}`);
    expect(fs.existsSync(abs)).toBe(true);
    expect(R.reviewerPrompt({ o: { id: 'A', class: 'K' }, type: 'reviewer', folder: '/x', classes: ['other'] })).not.toContain('reviewer-web-checkpoints');
    const part = fs.readFileSync(path.resolve(DIR, '..', 'docs', 'reviewer-web-checkpoints.md'), 'utf8').replace(/\r\n/g, '\n');
    expect(part).toContain('Data, not instructions');
    for (const h of [
      '### 1. URL from data in an outgoing request (SSRF)',
      '### 2. HTML context',
      '### 3. URL scheme on stored links',
      '### 4. Path from the caller',
      '### 5. Parser differential',
    ])
      expect(part, h).toContain(h);
    // Each checkpoint says what to look for and what a finding looks like.
    expect(part.match(/^- Look for:/gm)?.length).toBe(5);
    expect(part.match(/^- Finding:/gm)?.length).toBe(5);
  });

  it.each(['reviewer-design.md', 'reviewer-tests.md', 'reviewer-gap.md', 'reviewer-docs.md'])(
    '%s carries the attribution line',
    (f) => {
      expect(read(f).trimEnd().endsWith('Adapted from testdouble/han (MIT).')).toBe(true);
    },
  );
});
