// =============================================================
// clientCodex.test.ts: the Codex adapter (lib/clients/codex/, CX-0b and SELF-CODEX-1). The shared contract is in
// clientContract.test.ts.
//
// Locks: (1) it is registered, so `client: "codex"` is a known value, and it is never an agent of the orchestrator; (2) a
// track is `codex exec` with full access and no approval prompts in its worktree, with the report file as
// --output-last-message; (3) the prompt is built from the descriptor and quotes the same in bash and PowerShell; (4) the
// printed line falls back to the argument list when an argument holds a single quote; (5) builder: the mission goes on
// stdin; helper: read-only, the role's own instructions first, and its last message is the answer; (6) no text for a
// builder says read-only, "run by hand" or names Claude Code; (7) only a finished turn with a final message is a success,
// and a missing sign-in and a used-up quota are named.
// Codex is never run. The whole-run tests start a small node program in its place, through runBuilder, startHelpers and
// runHelper; the others start no process. The failure streams are written by hand: none is recorded yet.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
const { makeQueueCommon, missionChecklist } = require('../../../../plugin/scripts/orchestrator/missionText.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const FIXTURES = path.join(__dirname, '..', '..', '..', 'fixtures', 'clients', 'codex');
const fixture = () => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'descriptor.json'), 'utf8'));
const recorded = () =>
  fs.readFileSync(path.join(FIXTURES, 'exec-json-0.179.0-ok.jsonl'), 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
const codex = CL.clientFor('codex');

/** Full access without approval prompts, as every track gets it. */
const FULL = ['--sandbox', 'danger-full-access', '-c', 'approval_policy=never'];

let tmp = '';
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-adapter-'));
  fs.writeFileSync(path.join(tmp, 'prompt-R7.md'), 'MISSION TEXT with "quotes", $HOME and `ticks`\n');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A start file as lib/trackLauncher.js buildLaunchPayload writes it (it has no `expects`). */
const start = (more = {}) => ({
  schema: 'ravenseat.launch.v1', mode: 'local', role: 'track', task_id: 'R7', track_id: 'R7', attempt_id: 'a2', client: 'codex', class: 'D',
  model: null, effort: 'high', branch: 'queue/R7', base_sha: 'abcdef1', root: path.join(tmp, 'main'), worktree: path.join(tmp, 'wt'),
  prompt_file: path.join(tmp, 'prompt-R7.md'), report_file: path.join(tmp, 'R7', 'track-result.md'), ...more,
});

describe('the Codex adapter', () => {
  it('is registered after the default client, and never runs as an agent of the orchestrator', () => {
    expect(CL.clientIds()).toContain('codex');
    expect(CL.clientIds()[0]).not.toBe('codex');
    expect(CL.runsAsAgent('codex')).toBe(false);
    expect(CL.runsAsAgent(undefined)).toBe(true);
    expect(codex.capabilities).toMatchObject({ sandbox: false, cloud: false, hooks: false });
  });

  it('takes writing work: it is no longer a read-only client', () => {
    expect(codex.readOnlyOnly).toBeUndefined();
    for (const delivery of ['code', 'report', 'code-and-report']) expect(CL.canDeliver('codex', delivery)).toBe(true);
  });

  it('dispatch: codex exec, full access, the worktree, the report file, the prompt last', () => {
    const x = codex.dispatch(fixture());
    expect(x.command).toBe('codex');
    expect(x.args.slice(0, -1)).toEqual([
      'exec', ...FULL, '--cd', '.claude/worktrees/queue-R7', '-c', 'model_reasoning_effort=medium', '--output-last-message', '/scratch/R7/track-result.md',
    ]);
    expect(x.sandbox).toBe('danger-full-access');
    expect(x.cwd).toBe('.claude/worktrees/queue-R7');
  });

  it('the report sits next to a Windows mission file with its separator, and a placeholder without one', () => {
    const d = { ...fixture(), prompt_file: 'C:\\s\\prompt-R7.md' };
    expect(codex.dispatch(d).report).toBe('C:\\s\\R7\\track-result.md');
    expect(codex.dispatch({ ...fixture(), prompt_file: null }).report).toBe('<scratch>/R7/track-result.md');
    expect(codex.dispatch({ ...fixture(), worktree: undefined }).cwd).toBe('.claude/worktrees/queue-R7');
  });

  it('the prompt names the track and the mission file, asks for the RESULT line, and quotes the same in both shells', () => {
    const d = fixture();
    const prompt: string = codex.dispatch(d).args.at(-1);
    expect(prompt).toContain('track R7');
    expect(prompt).toContain('/scratch/prompt-R7.md');
    expect(prompt).toMatch(/RESULT line/);
    expect(prompt).toMatch(/PARTIAL/);
    expect(prompt).not.toMatch(/['"`$\n]/);
    // Without "result" in expects, no RESULT sentence: the prompt follows the descriptor.
    expect(codex.missionPrompt({ ...d, expects: ['report'] }, { worktree: 'w', report: 'r' })).not.toMatch(/RESULT/);
  });

  it('the printed line: single quotes around an argument with spaces, the list when a single quote is in a path', () => {
    const d = fixture();
    const line: string = codex.startLine(d);
    expect(line).toContain('codex exec --sandbox danger-full-access -c approval_policy=never --cd .claude/worktrees/queue-R7 ');
    expect(line).toContain("--output-last-message /scratch/R7/track-result.md 'You are ");
    expect(line).not.toMatch(/\n/);
    const odd = codex.startLine({ ...d, worktree: "C:/it's/here" });
    expect(odd).toContain('codex with the arguments [');
    expect(codex.quoteArg('a b')).toBe("'a b'");
    expect(codex.quoteArg("it's")).toBeNull();
  });

  it('fix round 1 M1: a backslash path is quoted, so bash keeps the backslashes', () => {
    expect(codex.quoteArg('C:\\x\\y.md')).toBe("'C:\\x\\y.md'");
    const line: string = codex.startLine({ ...fixture(), prompt_file: 'C:\\s\\prompt-R7.md' });
    expect(line).toContain("--output-last-message 'C:\\s\\R7\\track-result.md'");
  });

  it('fix round 1 L1: the curly single quotes PowerShell ends a quote at are refused, and the line names the shells', () => {
    for (const q of ['\u2018', '\u2019', '\u201A', '\u201B']) expect(codex.quoteArg(`a${q}b`)).toBeNull();
    // Curly double quotes are plain text inside single quotes in both shells.
    expect(codex.quoteArg('a \u201Cb\u201D')).toBe("'a \u201Cb\u201D'");
    expect(codex.startLine(fixture())).toMatch(/\(bash or PowerShell, not cmd\)/);
    expect(codex.resumeLine(fixture())).toMatch(/\(bash or PowerShell, not cmd\)/);
  });

  it('the mission addendum fills the same placeholders as the default client, and names no AGENTS.md', () => {
    const own = codex.missionAddendum({});
    const def = CL.clientFor().missionAddendum({});
    expect(Object.keys(own.template).sort()).toEqual(Object.keys(def.template).sort());
    expect(JSON.stringify(own)).not.toMatch(/AGENTS\.md|SendMessage/);
    // The guards Claude Code has are said, since they hold here too.
    expect(own.template.GUARDS).toMatch(/git push/);
    expect(own.template.GUARDS).toMatch(/--by owner/);
    expect(own.template.GUARDS).toMatch(/queue\.json/);
  });
});

describe('SELF-CODEX-1: a builder', () => {
  it('acceptance 1: full access in its worktree, no approval prompts, the mission on stdin', () => {
    const p = start();
    const c = codex.builder.command(p);
    // No --output-last-message: a short last message would be written over the report draft-result made.
    expect(c.args).toEqual(['exec', '--json', ...FULL, '--cd', p.worktree, '-c', 'model_reasoning_effort=high', '-']);
    expect(c.input).toContain(p.report_file);
    expect(c.input).toContain('MISSION TEXT with "quotes", $HOME and `ticks`');
    expect(c.input.indexOf('You are ')).toBe(0);
    expect(c.input).toContain('attempt=a2');
    expect(c.args.join(' ')).not.toContain('MISSION TEXT');
    expect(codex.builder.program).toBe('codex');
    expect(codex.builder.envPass).toContain('CODEX_HOME');
  });

  it('a mission file that cannot be read stops the start, never an empty mission', () => {
    expect(() => codex.builder.command(start({ prompt_file: path.join(tmp, 'gone.md') }))).toThrow(/ENOENT/);
  });

  it('a Codex model is passed on; a Claude model name is not, so Codex uses its own default', () => {
    const model = (m: string | null) => {
      const { args } = codex.builder.command(start({ model: m }));
      return args.includes('--model') ? args[args.indexOf('--model') + 1] : null;
    };
    expect(model('gpt-5')).toBe('gpt-5');
    for (const m of ['opus', 'sonnet', 'claude-opus-5', 'bedrock/claude-sonnet-4', 'inherit', null]) expect(model(m), String(m)).toBeNull();
  });

  it('an effort Codex does not have is left out, and max is its highest', () => {
    const effort = (e: string | null) => codex.builder.command(start({ effort: e })).args.find((a: string) => a.startsWith('model_reasoning_effort=')) ?? null;
    expect(effort('medium')).toBe('model_reasoning_effort=medium');
    expect(effort('max')).toBe('model_reasoning_effort=xhigh');
    for (const e of ['silly', null]) expect(effort(e)).toBeNull();
  });

  it('acceptance 3: no text for a builder says read-only, "run by hand" or needs Claude Code', () => {
    const task = { id: 'R7', class: 'D', client: 'codex', owned_files: ['a.js'], acceptance: ['works'], done_when: 'node a.js' };
    const template = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'mission-template.md'), 'utf8');
    const d = fixture();
    const texts: Record<string, string> = {
      input: codex.builder.command(start()).input,
      prompt: codex.dispatch(d).args.at(-1),
      addendum: JSON.stringify(codex.missionAddendum({})),
      checklist: missionChecklist(task, { tests: 'npx vitest run {files}' }),
      protocol: makeQueueCommon(template, 'C:\\scratch', {}, codex.missionAddendum),
      start: codex.startLine(d),
      resume: codex.resumeLine(d),
      block: codex.sameTurnBlock([codex.dispatch(d)]).join('\n'),
      label: codex.agentLabel(d),
    };
    for (const [name, text] of Object.entries(texts)) {
      expect(text.length, name).toBeGreaterThan(10);
      // "run by hand" and "read-only git" in the shared template are about other things than the run itself.
      expect(text.replace(/read-only (?:git|settings)\b/g, ''), name).not.toMatch(/read-only (?:sandbox|track|run)|runs? read-only|by hand in Codex|run by hand|writes? no file/i);
      expect(text, name).not.toMatch(/Claude Code|CLAUDE\.md|SendMessage|subagent_type/);
    }
    for (const name of ['input', 'prompt', 'addendum', 'start', 'resume', 'block', 'label']) 
      // The one place left is the queue commands that read settings (`read-only settings/stats/...`).
      expect(texts[name].replace('read-only settings/', ''), name).not.toMatch(/read.only/i);
    // It is told to do the work: the commit and the gates are on its checklist, as for a Claude Code track.
    expect(texts.checklist).toMatch(/git commit -m/);
    expect(texts.checklist).toMatch(/gates --precheck/);
  });

  it('the common protocol made with it (make-queue-common.mjs --client codex) fills every client placeholder', () => {
    const template = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'mission-template.md'), 'utf8');
    const text: string = makeQueueCommon(template, 'C:\\scratch', {}, codex.missionAddendum);
    expect(text).not.toMatch(/<CLIENT_[A-Z_]+>/);
    expect(text).toContain('codex saves that message as the report');
  });
});

describe('SELF-CODEX-1: a helper (reviewer, triage)', () => {
  const root = path.resolve(__dirname, '..', '..', '..', '..');
  const settings = (more = {}) => codex.helper.settings({ role: 'reviewer', root, prompt: 'x.md', ...more });
  const run = (more = {}) => ({ role: 'reviewer', root: tmp, prompt_file: path.join(tmp, 'reviewer-reviewer.md'), input: 'REVIEW THIS\n', ...settings(), ...more });

  it('acceptance 2: it starts read-only in the main checkout, with the role instructions before its prompt', () => {
    const c = codex.helper.command(run());
    expect(c.args.slice(0, 8)).toEqual(['exec', '--json', '--sandbox', 'read-only', '-c', 'approval_policy=never', '--cd', tmp]);
    expect(c.args.at(-1)).toBe('-');
    expect(c.args.join(' ')).not.toMatch(/danger|workspace-write/);
    expect(c.input).toContain('You review ONE delivered track');
    expect(c.input).not.toMatch(/^---/);
    expect(c.input.indexOf('You review ONE delivered track')).toBeLessThan(c.input.indexOf('REVIEW THIS'));
  });

  it('acceptance 2: its last message is the answer, whole, that becomes the review file', () => {
    const p = run();
    const answer = 'FINDINGS H=0 M=0 L=0\nNothing found.\n';
    const seen = recorded().map((e) => codex.helper.readEvent(e.item ? { ...e, item: { ...e.item, text: answer } } : e, p));
    expect(seen.filter((e) => e.finished)).toHaveLength(1);
    expect(seen.at(-1)).toMatchObject({ finished: true, success: true, text: answer, session: '00000000-0000-7000-8000-000000000000' });
  });

  it('a role without an agent file starts nothing', () => {
    expect(() => settings({ role: 'no-such-role' })).toThrow(/no-such-role/);
  });

  it('a custom helper of the project is read from the project, and an agent file\'s Claude model is not used', () => {
    const own = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(own, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(own, '.claude', 'agents', 'my-helper.md'), '---\nname: my-helper\nmodel: opus\neffort: low\n---\n\nMY OWN RULES\n');
    const s = settings({ role: 'my-helper', root: own, bare: true });
    expect(s).toMatchObject({ agent: 'my-helper', model: null, effort: 'low' });
    expect(s.instructions).toContain('MY OWN RULES');
    expect(s.instructions).not.toContain('name: my-helper');
  });
});

describe('SELF-CODEX-1: a whole run through the runner, with a stand-in for codex', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const RUN = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js');
  const REV = require('../../../../plugin/scripts/orchestrator/lib/reviewerStart.js');
  /* eslint-enable @typescript-eslint/no-require-imports */

  /** A program that keeps its arguments and stdin in `seen`, prints these events and ends with `code`. */
  const standIn = (name: string, events: object[], code = 0) => {
    const file = path.join(tmp, `${name}.cjs`);
    const seen = path.join(tmp, `${name}.json`);
    fs.writeFileSync(
      file,
      `let s='';process.stdin.on('data',(d)=>{s+=d}).on('end',()=>{require('fs').writeFileSync(${JSON.stringify(seen)},JSON.stringify({args:process.argv.slice(2),input:s}));for(const l of ${JSON.stringify(events.map((e) => JSON.stringify(e)))})console.log(l);process.exitCode=${code}});`,
    );
    return { program: { command: process.execPath, pre: [file] }, seen: () => JSON.parse(fs.readFileSync(seen, 'utf8')) };
  };
  const turn = (text: string | null, end: object = { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 1 } }) => [
    { type: 'thread.started', thread_id: 't-1' },
    { type: 'turn.started' },
    ...(text === null ? [] : [{ type: 'item.completed', item: { type: 'agent_message', text } }]),
    end,
  ];
  const build = (name: string, events: object[], code = 0) => {
    const s = standIn(name, events, code);
    const worktree = path.join(tmp, `wt-${name}`);
    fs.mkdirSync(worktree, { recursive: true });
    const p = start({ worktree, report_file: path.join(tmp, name, 'track-result.md'), base_branch: 'main' });
    return RUN.runBuilder(p, { adapter: codex, program: s.program, tipOf: () => 'a', newCommits: () => 1, commitWork: () => null }).then((r: object) => ({ r, p, seen: s.seen }));
  };
  const DONE = 'RESULT status=DONE branch=queue/R7 head=abcdef1 commits=1 gates=TARGETED attempt=a2\n\nAll of it.';

  it('a builder: full access and the mission on stdin; its last message is the report when it wrote none', async () => {
    const { r, p, seen } = await build('ok', turn(DONE));
    expect(r).toMatchObject({ done: true, outcome: 'done' });
    expect(seen().args.slice(0, 6)).toEqual(['exec', '--json', ...FULL]);
    expect(seen().input).toContain('MISSION TEXT');
    expect(fs.readFileSync(p.report_file, 'utf8')).toContain('All of it.');
  });

  it('a builder that ends without a message, with a non-zero exit, signed out or without quota is never done', async () => {
    const failed = (message: string) => ({ type: 'turn.failed', error: { message } });
    const outcomes = [
      await build('silent', turn(null)),
      await build('exit', turn(DONE), 1),
      await build('signin', turn(DONE, failed('unexpected status 401 Unauthorized')), 1),
      await build('quota', turn(DONE, failed('Quota exceeded.')), 1),
      await build('partial', turn(DONE.replace('DONE', 'PARTIAL'))),
    ].map((x) => (x.r as { done: boolean; outcome: string }));
    expect(outcomes.map((o) => o.done)).toEqual([false, false, false, false, false]);
    expect(outcomes.map((o) => o.outcome)).toEqual(['no-final-message', 'crashed', 'not-signed-in', 'quota', 'partial']);
  });

  it('a reviewer: read-only, and its answer is the review file', async () => {
    const answer = 'FINDINGS H=0 M=0 L=0\nNothing found.';
    const s = standIn('review', turn(answer));
    const prompt = path.join(tmp, 'review-R7-reviewer.md');
    fs.writeFileSync(prompt, 'REVIEW THIS\n');
    const root = path.resolve(__dirname, '..', '..', '..', '..');
    let runFile = '';
    const clients = { ...CL, host: () => codex, runsAsAgent: () => false };
    const started = REV.startHelpers([{ role: 'reviewer', prompt }], { root }, {
      clients, findProgram: () => s.program, readyMs: 1,
      spawnRunner: (file: string) => {
        runFile = file;
        const p = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(p.state_file, JSON.stringify({ run: p.run }));
        return { pid: 0 };
      },
    });
    expect(started.runs[0].why).toBeNull();
    expect(await REV.runHelper(runFile, { program: s.program })).toMatchObject({ outcome: 'done' });
    expect(fs.readFileSync(started.runs[0].report, 'utf8')).toContain(answer);
    expect(seenArgs(s)).toEqual(['exec', '--json', '--sandbox', 'read-only']);
    expect(s.seen().input).toContain('You review ONE delivered track');
  });
  const seenArgs = (s: ReturnType<typeof standIn>) => s.seen().args.slice(0, 4);
});

describe('SELF-CODEX-1: how a run ended', () => {
  const fold = (events: object[], p: object = start()) => events.map((e) => codex.builder.readEvent(e, p));
  const opened = [{ type: 'thread.started', thread_id: 't-1' }, { type: 'turn.started' }];
  const said = (text: string) => ({ type: 'item.completed', item: { type: 'agent_message', text } });
  const usage = { input_tokens: 5, output_tokens: 1 };
  const last = (events: object[]) => fold(events).at(-1);

  it('the recorded run is a success, with its session and token use, and no text in the log', () => {
    const all = fold(recorded());
    expect(all[0]).toMatchObject({ session: '00000000-0000-7000-8000-000000000000' });
    expect(all[2]).toMatchObject({ work: true, log: { kind: 'item.completed', item: 'agent_message' } });
    expect(all[3]).toMatchObject({ finished: true, success: true, failure: null, usage: { input: 12647, output: 5, cached: 9728 } });
    expect(JSON.stringify(all.map((e) => e.log))).not.toContain('"ok"');
    // It proves nothing about an agent, a tool list or a sandbox, and says so instead of claiming it.
    for (const e of all) for (const k of ['guarded', 'agent', 'readOnly']) expect(e).not.toHaveProperty(k);
    expect(codex.builder.proves).toEqual([]);
    expect(codex.helper.proves).toEqual([]);
  });

  it('acceptance 4: a turn that ended without a final message is no success', () => {
    for (const events of [[...opened, { type: 'turn.completed', usage }], [...opened, said(' \n'), { type: 'turn.completed', usage }]])
      expect(last(events)).toMatchObject({ finished: true, success: false, failure: 'no-final-message' });
  });

  it('acceptance 4: a missing sign-in and a used-up quota are no success, and each is named', () => {
    const failed = (message: string) => last([...opened, said('half an answer'), { type: 'turn.failed', error: { message } }]);
    for (const m of [
      'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header',
      'Your access token could not be refreshed. Please log out and sign in again.',
      'Not logged in',
    ])
      expect(failed(m), m).toMatchObject({ finished: true, success: false, failure: 'not-signed-in' });
    for (const m of ["You've hit your usage limit.", 'Quota exceeded. Check your plan and billing details.', 'exceeded retry limit, last status: 429 Too Many Requests'])
      expect(failed(m), m).toMatchObject({ finished: true, success: false, failure: 'quota' });
    expect(failed('something else')).toMatchObject({ finished: true, success: false, failure: 'error' });
    expect(JSON.stringify(failed('something else').log)).not.toContain('something else');
  });

  it('acceptance 4: an error before a turn, a stream cut off and an event that cannot be read never finish the run', () => {
    expect(last([{ type: 'error', message: 'Not logged in' }])).toMatchObject({ log: { failure: 'not-signed-in' } });
    for (const events of [
      [{ type: 'error', message: 'Not logged in' }],
      [...opened, said('done')],
      [...opened, said('done'), { type: 'turn.completed', usage: { input_tokens: 'x' } }],
      [{ type: 'turn.completed', usage }],
    ])
      expect(fold(events).some((e) => e.finished || e.success), JSON.stringify(events)).toBe(false);
  });

  it('a reconnect error in between does not fail the run, and a late event changes nothing', () => {
    const p = start();
    const all = fold([...opened, { type: 'error', message: 'Reconnecting... 1/5' }, said('RESULT status=DONE'), { type: 'turn.completed', usage }], p);
    expect(all.at(-1)).toMatchObject({ finished: true, success: true });
    expect(codex.builder.readEvent({ type: 'turn.failed', error: { message: 'late' } }, p)).not.toHaveProperty('finished');
  });

  it('two runs at once do not share an answer', () => {
    const [a, b] = [start(), start({ attempt_id: 'a3' })];
    for (const e of [...opened, said('A')]) codex.builder.readEvent(e, a);
    for (const e of opened) codex.builder.readEvent(e, b);
    expect(codex.builder.readEvent({ type: 'turn.completed', usage }, b)).toMatchObject({ success: false });
    expect(codex.builder.readEvent({ type: 'turn.completed', usage }, a)).toMatchObject({ success: true, text: 'A' });
  });

  it('readOutput: a turn without a final message is a failure there too', () => {
    const text = [...opened, { type: 'turn.completed', usage }].map((e) => JSON.stringify(e)).join('\n');
    expect(codex.readOutput(text).failure).toMatch(/without a final message/);
    expect(codex.readOutput(recorded().map((e) => JSON.stringify(e)).join('\n')).failure).toBeNull();
  });
});
