// =============================================================
// shellShapeRules.test.ts: the "Shell shape" block for the orchestrator (PERM-0).
//
// Why: of 1020 main-session shell calls in three transcripts, 0 matched the allow rules: 945 were compound, 761
// started with `cd` (678 into the folder the session already stands in), 66 used `node -e`, 51 heredocs and 213
// file redirects. Each such call is an owner click, and in auto mode the guard cannot read it either. The habit
// lives in text (CLAUDE.queue.md, loaded in every session, and the queue skill), so this test keeps it from eroding:
// each rule stands in both, on one bullet with its reason ("Why: ..."). The FAQ names the owner's own choices.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8').replace(/\r\n/g, '\n');
const flat = (s: string) => s.replace(/\s+/g, ' ');

/** The section from "## Shell shape" to the next "## " heading (or the end), empty without it. */
const block = (text: string) => /^## Shell shape[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? '';
/** The bullets of a block, each joined over its wrapped lines. */
const bullets = (b: string) =>
  b
    .split(/\n(?=- )/)
    .filter((x) => x.startsWith('- '))
    .map(flat);

// [name, the phrase that finds the bullet, phrases the same bullet must hold]
const RULES: [string, RegExp, string[]][] = [
  ['one command per call, pipes only into head/tail/grep/wc', /One command per (?:Bash or PowerShell )?call/, ['`&&`', '`;`', '`head`', '`tail`', '`grep`', '`wc`']],
  ['no cd into the project or a worktree', /No `cd` into the project/, ['worktree', 'absolute paths']],
  ['files written with Write or Edit, never heredoc or a redirect', /Write or Edit for files/, ['heredoc', '`cat >`', '`>>`', '`tee`', '`Set-Content`', '`Out-File`']],
  ['files read with Read, not cat or tail', /Read for /, ['`cat`', '`tail`', '`Get-Content`']],
  ['queue data through the CLI, no node -e', /no `node -e`/, ['`ravenseat info <id> --json`', '`ravenseat state`']],
  ['ravenseat merge, never a hand git merge; commit alone', /`ravenseat merge`, never a hand `git merge`/, ['`git commit -m "..." -- <paths>`', 'alone']],
  ['ravenseat, never node queue.mjs', /never `node [^`]*queue\.mjs`/, []],
];

describe.each([
  ['CLAUDE.queue.md', 'CLAUDE.queue.md'],
  ['the queue skill', 'skills/queue/SKILL.md'],
])('the "Shell shape" block in %s', (_name, rel) => {
  const b = block(read(rel));

  it('exists and says once why: another shape is an owner click the guard cannot read', () => {
    expect(b.trim().length).toBeGreaterThan(0);
    expect(flat(b)).toMatch(/match(?:es)? no allow rule.*owner click.*guard cannot read/);
  });

  it.each(RULES)('holds the rule "%s" on one bullet, with its why', (_rule, key, phrases) => {
    const hit = bullets(b).filter((x) => key.test(x));
    expect(hit.length, `one bullet matches ${key}`).toBe(1);
    for (const p of phrases) expect(hit[0]).toContain(p);
    expect(hit[0]).toMatch(/ Why: \S/);
  });

  it('every bullet in the block carries a why', () => {
    const all = bullets(b);
    expect(all.length).toBe(RULES.length);
    for (const x of all) expect(x).toMatch(/ Why: \S/);
  });
});

describe('the other skills point to the block, and the heredoc line is moved, not repeated', () => {
  it('parallel-wave and add-to-queue name the "Shell shape" block', () => {
    for (const rel of ['skills/parallel-wave/SKILL.md', 'skills/add-to-queue/SKILL.md']) expect(read(rel), rel).toContain('"Shell shape"');
  });

  it('the heredoc pitfall stands in the queue skill block, no longer in parallel-wave', () => {
    expect(read('skills/parallel-wave/SKILL.md')).not.toContain('Bash heredocs can halve backslashes');
    expect(flat(block(read('skills/queue/SKILL.md')))).toMatch(/halve backslashes/);
  });
});

describe('the docs', () => {
  it('orchestration.md has the same rules with the numbers behind them', () => {
    const t = flat(block(read('docs/orchestration.md')));
    for (const n of ['1020', '945', '761', '678', '66', '51', '213']) expect(t).toContain(n);
    for (const [, key] of RULES) expect(t).toMatch(key);
  });

  it('faq.md names auto mode and /fewer-permission-prompts as the owner\'s choices, and that guards still ask', () => {
    const f = flat(read('docs/faq.md'));
    const q = /### Why do I get permission prompts\?([\s\S]*?)(?=### |$)/.exec(f)?.[1] ?? '';
    expect(q).toMatch(/auto mode/i);
    expect(q).toMatch(/owner's choice|your choice/);
    expect(q).toContain('/fewer-permission-prompts');
    expect(q).toContain('.claude/settings.json');
    expect(q).toMatch(/review .*before .*commit/i);
    expect(q).toMatch(/ask rules/);
    expect(q).toMatch(/guards still ask/);
  });
});
