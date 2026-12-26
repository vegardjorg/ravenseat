// OWNER-YES-RUN-1 (owner 18.12): the owner is never asked to type a "!" command. A refusal that needs the owner prints
// one question naming the change and the command to run after a yes. Unit level: no process is started.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { noBangAdvice, NO_BANG_LINE } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');
const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');
const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/hookInput.js');

const SCRIPTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts');
const BANG = '!';
const PROT = ['plugin/hooks/', 'package.json'];

/** A text line that shows the owner a "!" queue command. Comment lines are for the reader of the code, not the owner. */
function asksForBang(line: string): boolean {
  const s = line.trim();
  if (/^(?:\/\/|\/?\*)/.test(s) || s.includes('Never ask the owner to type')) return false;
  return (
    /(?:^|[\s"'`(])!\s?(?:ravenseat\b|\$\{\s*(?:cli|CLI|NAMES\.CLI_NAME)\b[^}]*\})/.test(s) ||
    /\b(?:type|run|enter|paste|start)\b[^.]{0,60}["'`]!["'`]/i.test(s) ||
    /\btype (?:a|the) ! /i.test(s)
  );
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.queue' ? [] : sources(p);
    return /\.(?:m?js|json|md|html)$/.test(e.name) ? [p] : [];
  });
}

describe('acceptance 1: a refusal that needs the owner', () => {
  const task = { id: 'A-1', status: 'running', owned_files: [] };

  it('a refused protected-file grant names the task, the files and why in ONE question, and the command carries the owner line', () => {
    const files = ['plugin/hooks/h.mjs', 'package.json', '../x.js'];
    const plan = OFA.addFilesPlan(task, files, { protectedPaths: PROT });
    const text = plan.refused.map((r: { reason: string }) => r.reason).join('\n');
    expect(text.match(/Ask the owner in chat/g)).toHaveLength(1);
    expect(text).toContain('Ask the owner in chat: "May A-1 own plugin/hooks/h.mjs, package.json?');
    expect(text).not.toContain('the owner adds');
    const command = OFA.ownerAddCommand('A-1', files.slice(0, 2));
    expect(command).toBe(`ravenseat edit A-1 --add-files plugin/hooks/h.mjs,package.json --by owner --owner-said "<the owner's line, word for word>"`);
    expect(`${text}\n${command}`).not.toContain(BANG);
  });

  it('no owner question when no refused path is the owner\'s to give', () => {
    const plan = OFA.addFilesPlan(task, ['../x.js'], { protectedPaths: PROT });
    expect(plan.refused[0].reason).not.toContain('Ask the owner');
  });

  it('receive asks the same question with the same command', () => {
    const line = OFA.receiveLines(task, ['package.json'], { protectedPaths: PROT }).find((l: string) => l.startsWith('OWNER:'));
    expect(line).toContain('Ask the owner in chat: "May A-1 own package.json?');
    expect(line).toContain(OFA.ownerAddCommand('A-1', ['package.json']));
  });

  it('grantDecision asks for a yes and never says the owner adds it', () => {
    for (const p of ['plugin/hooks/h.mjs', 'src/', 'changelog.d/B-1.md']) {
      const d = GD.grantDecision(task, p, { protectedPaths: PROT, config: {} });
      expect(d.decision, p).toBe('ask');
      expect(d.reason, p).toContain("needs the owner's yes");
      expect(d.reason, p).not.toContain('the owner adds');
    }
  });

  it('a guard change in the wiring gives the question and the command for its form', () => {
    const exact = WA.guardAsk('A-1', { id: 'W1', file: '.ravenseat/guards.json', text: 'after `a`: `b`' }, 'it adds a guard rule');
    expect(exact).toContain('Ask the owner in chat: "May I make wiring guard change W1 of A-1 in .ravenseat/guards.json (after `a`: `b`)?');
    expect(exact).toContain('it adds a guard rule');
    expect(exact).toContain(`ravenseat wiring A-1 W1 --apply --by owner ${OFA.OWNER_SAID}`);
    const free = WA.guardAsk('A-1', { id: 'W2', file: '.ravenseat/guards.json', text: 'add a rule' }, 'x');
    expect(free).not.toContain('--apply');
    expect(free).toContain(`ravenseat wiring A-1 W2 --commit <sha> --by owner ${OFA.OWNER_SAID}`);
    expect(exact + free).not.toContain(BANG);
    // A long wiring text is cut at 300 characters in the question.
    const long = WA.guardAsk('A-1', { id: 'W3', file: 'g.json', text: 'x'.repeat(301) }, 'y');
    expect(long).toContain(`(${'x'.repeat(300)}...)`);
  });

  it.each([
    ['setting-off', 'plugin/scripts/a.js', {}, { merge: { autoAgreed: false } }],
    ['not-agreed', 'plugin/scripts/a.js', { status: 'proposed' }, {}],
    ['baseline', 'plugin/scripts/x.baseline.json', {}, {}],
    ['never-auto', 'plugin/scripts/auth/session.js', {}, {}],
    ['not-plausible', 'src/core/a.js', {}, {}],
    ['other-changelog', 'changelog.d/B-1.md', {}, {}],
  ])("the %s reason says it needs the owner's yes", (rule, file, extra, config) => {
    const d = GD.grantDecision({ ...task, ...extra }, file, { protectedPaths: ['plugin/scripts/', 'src/core/'], config });
    expect(d).toMatchObject({ decision: 'ask', rule });
    expect(d.reason).toContain("needs the owner's yes");
  });

  // `merge` after a guard stop (cli/merge/afterMerge.mjs prints this text).
  it('a merge guard stop: the question merge-track printed is used once, else the general one', () => {
    const asked = `Ask the owner in chat: "May A-1 own package.json? ..." After a yes, run the command: ${OFA.ownerAddCommand('A-1', ['package.json'])}`;
    const out = `GUARD: x\n${asked}\nNothing was merged.`;
    expect(OFA.guardStopAsk('A-1', { out, excerpt: out.split('\n') })).toBe('ask the owner the question above.');
    expect(OFA.guardStopAsk('A-1', { out, excerpt: ['Nothing was merged.'] })).toBe(asked);
    // --allow-guard gets past a protected-path stop too (mergeGuard.test.ts runs it), so the general command helps there.
    expect(OFA.guardStopAsk('A-1', { out: 'GUARD: x', excerpt: ['GUARD: x'] })).toBe(
      'Ask the owner in chat: "May A-1 merge with --allow-guard and its change to the paths above? The merge guard stopped on them. Recommend: yes, because I read the diff and it holds only what the task needs." ' +
        `After a yes, run the command: ravenseat merge A-1 --allow-guard ${OFA.OWNER_SAID}`,
    );
  });
});

describe('acceptance 2: the line for every owner message (hook-owner-first.mjs noBangAdvice)', () => {
  const read = (prompt: string, extra: object = {}) =>
    HK.read({ hook_event_name: 'UserPromptSubmit', cwd: os.tmpdir(), session_id: 's', transcript_path: 't.jsonl', prompt, ...extra });

  it('every owner message gets the line, after any other advice', () => {
    expect(NO_BANG_LINE).toBe('Never ask the owner to type a ! command; ask one question naming the change, run it with --by owner --owner-said on yes.');
    for (const prompt of ['Hvorfor?', 'yes', `${BANG}ravenseat show`]) expect(noBangAdvice(read(prompt))).toEqual({ additionalContext: NO_BANG_LINE });
    expect(noBangAdvice(read('yes'), { additionalContext: 'first' })).toEqual({ additionalContext: `first\n${NO_BANG_LINE}` });
  });

  it('a system message, an empty prompt and a track get none; the other advice stays', () => {
    const first = { additionalContext: 'first' };
    expect(noBangAdvice(read('<task-notification>done</task-notification>'))).toBeNull();
    expect(noBangAdvice(read('  '))).toBeNull();
    expect(noBangAdvice(read('yes', { agent_id: 'a1', agent_type: 'ravenseat:track' }), first)).toBe(first);
    expect(noBangAdvice(null, first)).toBe(first);
  });

  // The real UserPromptSubmit entry (hook-context.mjs main, imported as a library) with a small transcript.
  it('hook-context.mjs gives the line on two owner messages in a row, and none on a system message', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-yes-run-'));
    const env: Record<string, string> = { QUEUE_FOLDER: dir, CONTEXT_WARN_STATE: dir, RAVENSEAT_CLAUDE_DIR: path.join(dir, 'claude'), RAVENSEAT_MANAGED_CLAUDE_MD: '', RAVENSEAT_INSTRUCTIONS_TOP: dir };
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    const realWrite = process.stdout.write;
    try {
      Object.assign(process.env, env);
      (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
      const { main } = await import('../../../../plugin/scripts/orchestrator/hook-context.mjs');
      const transcript = path.join(dir, 't.jsonl');
      const row = { type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1 } } };
      fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
      const say = async (prompt: string) => {
        let out = '';
        process.stdout.write = ((s: string | Uint8Array) => ((out += String(s)), true)) as typeof process.stdout.write;
        try {
          await main({ hook_event_name: 'UserPromptSubmit', session_id: 's1', transcript_path: transcript, prompt, cwd: dir });
        } finally {
          process.stdout.write = realWrite;
        }
        return out;
      };
      for (const prompt of ['Hvorfor?', 'yes']) expect(JSON.parse(await say(prompt)).hookSpecificOutput.additionalContext).toContain(NO_BANG_LINE);
      expect(await say('<task-notification>done</task-notification>')).not.toContain(NO_BANG_LINE);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('acceptance 3: no text under plugin/scripts asks the owner to type a "!" command', () => {
  it('the check finds the forms it is for', () => {
    for (const s of [`'Ask the owner to type ${BANG} ravenseat edit A-1'`, `\`run ${BANG}\${CLI} approve\``, `'run it with "${BANG}" in front'`, `'type a ${BANG} command'`])
      expect(asksForBang(s), s).toBe(true);
    for (const s of ["if (!cli || !ravenseatHome) return;", '// typed as "!ravenseat resolve"', `'${NO_BANG_LINE}'`]) expect(asksForBang(s), s).toBe(false);
  });

  it('no source line has one', () => {
    const files = sources(SCRIPTS);
    expect(files.length).toBeGreaterThan(100);
    const hits = files.flatMap((f) =>
      fs
        .readFileSync(f, 'utf8')
        .split(/\r?\n/)
        .flatMap((l, i) => (asksForBang(l) ? [`${path.relative(SCRIPTS, f)}:${i + 1}: ${l.trim().slice(0, 160)}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
