// =============================================================
// skillHookRules.test.ts: the queue rules and the skills only teach lines the hooks accept (B8-3).
//
// Why: the orchestrator follows CLAUDE.queue.md and the skills word for word, and each line there that a hook refuses
// costs a round: AskUserQuestion is denied unless ownerQuestions.popup is on (hook-owner-first.mjs), an owner call
// without --owner-said is refused as stale or missing (lib/approvalAsk.js, OWNER-LINE-3), `$(...)` is denied by the
// prompt-shape hook, and `pulse-check` without --agent exits 13 on an ACTION line (a failed call for a model).
// Pure text checks over the shipped files; no process is started.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');

function mdFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mdFiles(f));
    else if (e.name.endsWith('.md')) out.push(f);
  }
  return out;
}

const FILES = [path.join(PLUGIN, 'CLAUDE.queue.md'), path.join(PLUGIN, 'docs', 'pulse-checklist.md'), ...mdFiles(path.join(PLUGIN, 'skills'))];
const rel = (f: string) => path.relative(PLUGIN, f).split(path.sep).join('/');
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

/** The inline code spans of a text (`...`, a span may wrap a line), fenced blocks excluded. */
function codeSpans(text: string): string[] {
  const body = text.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ');
  return [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}

/** The sentences of a text, line wraps joined. */
function sentences(text: string): string[] {
  return text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/);
}

/** A sentence that forbids the popup ("never AskUserQuestion", "no blocking dialog (AskUserQuestion)"). */
const FORBIDS_POPUP = /\b(?:never|no|not)\b[^.]{0,40}AskUserQuestion/i;

/**
 * Owner calls the owner's chat line never passes (lib/approvalAsk.js: CRITICAL, BULK_DECIDE, ASK_ID): they keep their
 * one dialog, so --owner-said would change nothing there.
 */
const KEEPS_DIALOG = /\baway apply\b|\bdecide --apply <|\bask-<n>|--i-understand/;
const OWNER_CALL = /--(?:set-)?by owner\b|--apply-recommended\b/;

describe('the queue rules and skills teach only lines the hooks accept', () => {
  it('finds the files', () => {
    expect(FILES.map(rel)).toEqual(expect.arrayContaining(['CLAUDE.queue.md', 'skills/decide/SKILL.md', 'skills/parallel-wave/references/fixed-rules-detail.md']));
  });

  it('(a) no `$(...)`: the prompt-shape hook denies a command substitution', () => {
    const bad = FILES.flatMap((f) => (read(f).includes('$(') ? [rel(f)] : []));
    expect(bad).toEqual([]);
  });

  it('(b) no instruction to ask with AskUserQuestion, except in a sentence that names ownerQuestions.popup', () => {
    const bad: string[] = [];
    for (const f of FILES) {
      for (const s of sentences(read(f))) {
        if (!s.includes('AskUserQuestion')) continue;
        if (s.includes('ownerQuestions.popup') || FORBIDS_POPUP.test(s)) continue;
        bad.push(`${rel(f)}: ${s.slice(0, 120)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('(c) every --by owner, --set-by owner and --apply-recommended example also shows --owner-said', () => {
    const bad: string[] = [];
    for (const f of FILES) {
      for (const span of codeSpans(read(f))) {
        if (!OWNER_CALL.test(span) || KEEPS_DIALOG.test(span)) continue;
        if (!span.includes('--owner-said')) bad.push(`${rel(f)}: ${span}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('(c) the files that show an owner call say once that one owner line passes one call', () => {
    const bad: string[] = [];
    for (const f of FILES) {
      const text = read(f);
      if (!codeSpans(text).some((s) => s.includes('--owner-said'))) continue;
      if (!/once per call|one call per (?:owner )?line|one owner line passes one call/i.test(text.replace(/\s+/g, ' '))) bad.push(rel(f));
    }
    expect(bad).toEqual([]);
  });

  it('(d) every `ravenseat pulse-check` a model runs carries --agent (without it an ACTION line exits 13)', () => {
    const bad: string[] = [];
    for (const f of FILES) {
      for (const span of codeSpans(read(f))) if (/^ravenseat pulse-check\b/.test(span) && !span.includes('--agent')) bad.push(`${rel(f)}: ${span}`);
    }
    expect(bad).toEqual([]);
  });

  it('worktree cleanup and the reminder rule are said one way', () => {
    const queue = read(path.join(PLUGIN, 'CLAUDE.queue.md'));
    expect(queue).not.toContain('cleanup-worktree');
    expect(queue).toContain('tidy --worktree');
    const bad = FILES.flatMap((f) => (/remind(?:er)?[^.]{0,30}every round|every round end/i.test(read(f).replace(/\s+/g, ' ')) ? [rel(f)] : []));
    expect(bad).toEqual([]);
  });

  it('CLAUDE.queue.md says an answer in the same message as the queue step is not seen yet', () => {
    expect(read(path.join(PLUGIN, 'CLAUDE.queue.md')).replace(/\s+/g, ' ')).toMatch(/same message/);
  });
});
