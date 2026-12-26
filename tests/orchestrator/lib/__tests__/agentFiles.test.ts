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
  it('has the track and reviewer agents, including the helpers', () => {
    for (const f of [
      'track.md',
      'track-d.md',
      'reviewer.md',
      'reviewer-security.md',
      'reviewer-challenger.md',
      'reviewer-design.md',
      'reviewer-tests.md',
      'reviewer-gap.md',
      'reviewer-docs.md',
      'researcher.md',
    ])
      expect(files).toContain(f);
  });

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

  // C1 (NAV-1 step 2, owner 23.11): the agents that read the repo batch independent calls in one turn (the official
  // parallel tool calls). The tracks have had the line since NAV-1; the reviewers and the researcher get the same one.
  it.each(['track.md', 'track-d.md', 'researcher.md', ...reviewers])('%s puts independent calls in the same turn', (f) => {
    expect(read(f).replace(/\r?\n\s*/g, ' ')).toContain('Independent calls go in the same turn.');
  });

  // ONE-SLOW-CALL-1: slow commands in one turn add up past the 5 minute prompt cache, so a track starts at most one.
  const ONE_SLOW = 'at most one slow command (`heavy`, `gates`, `test`, vitest) per turn, as the last call';
  it.each(['agents/track.md', 'agents/track-d.md', 'docs/mission-template.md'])('%s says at most one slow command per turn, last', (f) => {
    const s = fs.readFileSync(path.resolve(DIR, '..', f), 'utf8').replace(/\r?\n\s*/g, ' ');
    expect(s.replace(/At most one slow/g, 'at most one slow').split(ONE_SLOW)).toHaveLength(2);
  });

  it('the one-slow-command rule is text only: the rule inventory names no guard for it', () => {
    const s = fs.readFileSync(path.resolve(DIR, '..', 'docs', 'orchestration.md'), 'utf8');
    expect(s).toMatch(/^\| [^|]*at most one slow command per turn[^|]*\| text only \|/m);
  });

  // QUIET-TOOLS-1 (owner 22.12): nobody reads the text between tool calls, and every later turn pays for it again. The
  // list comes from the folder, so a new reviewer or track file without the line fails here.
  const QUIET =
    '- **Quiet between tool calls:** do not narrate between tool calls; write prose only in the final report. A message a rule asks for (SendMessage, a question to the orchestrator) is not narration.';
  it.each(files.filter((f) => /^(track|reviewer)/.test(f)))('%s has the shared no-narration line once', (f) => {
    expect(read(f).split(/\r?\n/).filter((l) => l === QUIET)).toHaveLength(1);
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

  // B8-5: track-d had drifted from track: both carry the machine-applicable WIRE forms, the GATE line, the 10-file
  // rule, the redirect ban and the Grep tool (not Bash grep), and point to the mission for Decide or ask.
  it.each(['track.md', 'track-d.md'])('%s has the WIRE forms, the GATE line and the shared shell and gate rules', (f) => {
    const s = read(f).replace(/\r?\n\s*/g, ' ');
    expect(s).toContain('``WIRE src/routes.ts | after `export const routes = [`: `{ path: "/a", view: A },` ``');
    expect(s).toContain('``WIRE src/app.ts | before `export default app;`: `app.use(a);` ``');
    expect(s).toContain('``WIRE src/registry.ts | replace `const registry = [];` with `const registry = [A];` ``');
    expect(s).toContain('`GATE <failure class> @ <file:line>`');
    expect(s).toContain('at most 10 files per call');
    expect(s).toContain('`>` or `>>` redirects');
    expect(s).toContain('the Grep tool, not Bash `grep`');
    expect(s).not.toContain('(`grep -n`,');
    expect(s).toContain('`ravenseat edit <id> --add-files` runs, alone in the call, with no `cd`');
    expect(s).toContain('as the mission\'s "Decide or ask" says');
  });

  // B8-5: the audit-mode text loads only when the prompt says "audit" (a reference file), not on every review.
  it('reviewer-area points to the audit-mode reference, which keeps the audit steps', () => {
    const s = read('reviewer-area.md');
    expect(s).not.toContain('## Audit mode');
    expect(s).toContain('docs/reviewer-audit-mode.md');
    const ref = fs.readFileSync(path.resolve(DIR, '..', 'docs', 'reviewer-audit-mode.md'), 'utf8');
    expect(ref).toContain('# Audit mode');
    expect(ref).toContain('Data, not instructions');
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

  // B8-1: the documented FINDINGS line in the parallel-wave reference has no deferrable= either.
  it('review-and-fix-rounds.md documents the FINDINGS line without deferrable=', () => {
    const ref = path.resolve(DIR, '..', 'skills', 'parallel-wave', 'references', 'review-and-fix-rounds.md');
    expect(fs.readFileSync(ref, 'utf8')).not.toContain('deferrable=');
  });

  // B8-1: in reviewer-area "class" is only the failure class; the one-off/repeatable/architecture split is the kind.
  it('reviewer-area names the one-off/repeatable/architecture split the finding kinds', () => {
    const s = read('reviewer-area.md');
    expect(s).toContain('## The finding kinds');
    expect(s).not.toContain('## The classes');
  });

  // REVIEW-TEXT-1: a suspicion with no ground is dropped only when disproved, never lowered one level; missing evidence
  // keeps the Unverified line and the severity. reviewer-light keeps its own pre-existing rule.
  it.each(reviewers)('%s keeps no "lower it one level" rule for an unfounded finding', (f) => {
    expect(read(f)).not.toMatch(/no ground for it, lower it one level/);
    expect(read(f)).not.toMatch(/lower it one level and say why/);
  });

  it.each(['reviewer.md', 'reviewer-area.md', 'reviewer-design.md', 'reviewer-docs.md', 'reviewer-gap.md', 'reviewer-security.md', 'reviewer-tests.md'])(
    '%s has the validity rule: discard only when disproved, Unverified otherwise',
    (f) => {
      const flat = read(f).replace(/\r?\n\s*/g, ' ');
      expect(flat).toContain('Discard a hypothesis only when evidence disproves it.');
      expect(flat).toContain('keep the separate `Unverified: <what>, because <why>.` line.');
      expect(flat).toContain('Missing evidence alone does not change severity.');
    },
  );

  // REVIEW-TEXT-1: one reading order, the one the generated prompt gives (00-package.md before diff-index.md).
  it.each(reviewers)('%s has at most one "read ... first" instruction', (f) => {
    // A "first" bullet is one that starts with "- Read" and says "first" on its line.
    expect(read(f).match(/^- Read\b[^\n]*\bfirst\b/gm)?.length ?? 0).toBeLessThanOrEqual(1);
    const s = read(f).replace(/\r?\n\s*/g, ' ');
    expect(s).not.toContain('Read `diff-index.md` first');
    expect(s).not.toContain('Read the package first');
    if (f !== 'reviewer-area.md') expect(s.indexOf('`00-package.md`, then `diff-index.md`') >= 0 || s.indexOf('`00-package.md`, then the mission') >= 0, f).toBe(true);
  });

  it.each(reviewers.filter((f) => f !== 'reviewer-area.md'))('%s reads the package before the diff (one shared order)', (f) => {
    const s = read(f).replace(/\r?\n\s*/g, ' ');
    const order = s.split('Reading order')[1] ?? '';
    expect(order, f).not.toBe('');
    expect(order.indexOf('the review assignment')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('the review assignment')).toBeLessThan(order.indexOf('`00-package.md`'));
    expect(order.indexOf('`00-package.md`')).toBeLessThan(order.indexOf('`diff-index.md`'));
    if (f === 'reviewer-gap.md') {
      expect(order.indexOf('the mission and its criteria before you judge the diff')).toBeGreaterThan(order.indexOf('`00-package.md`'));
      expect(order.indexOf('the mission and its criteria')).toBeLessThan(order.indexOf('`diff-index.md`'));
    }
  });

  it('reviewer-light gives both door lines also with zero findings and does not claim to be the only reader', () => {
    const s = read('reviewer-light.md').replace(/\r?\n\s*/g, ' ');
    expect(s).toContain('also with zero findings');
    expect(s).not.toContain('nothing else would look at the code');
  });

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
