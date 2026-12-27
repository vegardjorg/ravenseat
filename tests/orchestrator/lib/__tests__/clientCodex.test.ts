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

/** No look at the sandbox of the codex on this machine: only Windows has one (codexReviewSandbox.test.ts tests it). */
const NO_PROBE = { platform: 'linux' };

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

describe('XREVIEW-OTHER-MODEL-1: the effort of an adversarial review', () => {
  const effort = (config: string | null) => codex.reviewEffort({ env: {}, read: () => { if (config === null) throw new Error('ENOENT'); return config; } });

  it('a lower or no effort in the config of the user is raised to medium, a higher one stays; the active profile comes first', () => {
    for (const low of [null, '', 'model = "x"\n', 'model_reasoning_effort = "low"\n', "model_reasoning_effort = 'minimal'\n", '[other]\nmodel_reasoning_effort = "high"\n']) expect(effort(low), String(low)).toBe('medium');
    for (const v of ['medium', 'high', 'xhigh']) expect(effort(`model_reasoning_effort = "${v}"\n`)).toBeNull();
    const profile = (top: string, own: string) => `profile = "work"\nmodel_reasoning_effort = "${top}"\n\n[profiles.work]\nmodel_reasoning_effort = "${own}"\n`;
    expect(effort(profile('low', 'high'))).toBeNull();
    expect(effort(profile('high', 'low'))).toBe('medium');
  });

  it('it goes with this run only, and the prompt stays last', () => {
    const args = (value: string | null) => codex.reviewRun({ cwd: 'c', report: 'r', prompt: 'P', effort: value }).args;
    expect(args('medium').join(' ')).toContain('-c model_reasoning_effort=medium');
    expect(args(null).join(' ')).not.toContain('model_reasoning_effort');
    for (const v of ['medium', null]) expect(args(v).at(-1)).toBe('P');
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
  const build = (name: string, events: object[], code = 0, more: object = {}) => {
    const s = standIn(name, events, code);
    const worktree = path.join(tmp, `wt-${name}`);
    fs.mkdirSync(worktree, { recursive: true });
    const p = start({ worktree, report_file: path.join(tmp, name, 'track-result.md'), base_branch: 'main' });
    return RUN.runBuilder(p, { adapter: codex, program: s.program, tipOf: () => 'a', newCommits: () => 1, commitWork: () => null, ...more }).then((r: object) => ({ r, p, seen: s.seen }));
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

  describe('CODEX-QUOTA-PAUSE-1: a builder that ends at the usage limit', () => {
    const UL = require('../../../../plugin/scripts/orchestrator/lib/usageLimit.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const reset = new Date(Date.now() + 26 * 3600_000);
    const until = new Date(new Date(reset).setSeconds(59, 0)).toISOString();
    // Codex writes the day in front when the reset is not today.
    const words = `${reset.toLocaleString('en-US', { month: 'short' })} ${reset.getDate()}th, ${reset.getFullYear()} ${reset.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
    const failed = (message: string) => turn(null, { type: 'turn.failed', error: { message } });
    const ended = async (name: string, host: string, folder = fs.mkdtempSync(path.join(tmp, 'limit-'))) => {
      const onQuota = (run: object) => UL.pauseAfterRun(run, { folder, cfg: {}, host, quota: async () => ({ windows: [] }) });
      const { r, p } = await build(name, failed(`You've hit your usage limit. Upgrade to Pro, or try again at ${words}.`), 1, { onQuota });
      const launched = { at: new Date().toISOString(), pid: 1, heartbeat_file: RUN.runFiles(p.report_file, 'a2').beat, report_file: p.report_file };
      const runs = RUN.builderRuns({ tasks: [{ id: 'R7', class: 'D', attempts: [{ id: 'a2', state: 'running', launched }] }] }, { isAlive: () => false, sleeps: () => [] });
      const item = (now?: number) => RUN.builderItems(runs, { cli: 'ravenseat', now })[0] as { key: string; line: string };
      return { r, runs, item, rec: UL.read(folder) };
    };

    it('acceptance 1: of the client that leads: a pause until the time in its message, and the next step names that time', async () => {
      const { r, runs, item, rec } = await ended('limit', 'codex');
      const when = UL.whenText({ until });
      expect(r).toMatchObject({ outcome: 'quota', limit_until: until });
      expect(rec).toMatchObject({ until, source: 'client' });
      expect(item().line).toContain(` Next: wait until ${when}, when the usage limit resets (a new run fails before that). After that: ravenseat resume R7 --reason context`);
      expect(RUN.goneReason(runs[0])).toContain(`the usage limit resets ${when}, and no new round starts before that`);
      // After the reset it is said once more, with the plain step.
      const later = item(Date.parse(until) + 1);
      expect(later.line).toMatch(/ Next: ravenseat resume R7 --reason context/);
      expect(later.key).toBe(`${item().key} reset`);
    });

    it('acceptance 2: of another client than the leader: no pause, and the next step as before', async () => {
      const { r, item, rec } = await ended('limit-other', 'claude');
      expect(r).toMatchObject({ outcome: 'quota' });
      expect(r).not.toHaveProperty('limit_until');
      expect(rec).toBeNull();
      expect(item().line).toMatch(/ Next: ravenseat resume R7 --reason context/);
    });

    it('failure path: a pause file that cannot be written: the run is still quota, and the next step still names the time', async () => {
      const { r, item, rec } = await ended('limit-nofile', 'codex', path.join(tmp, 'no-such-folder'));
      expect([(r as { outcome: string }).outcome, rec]).toEqual(['quota', null]);
      expect(item().line).toContain(`wait until ${UL.whenText({ until })}`);
    });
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
      clients, findProgram: () => s.program, readyMs: 1, probe: NO_PROBE,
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

describe('CDX-REVIEW-FORM-1: a Codex reviewer answers in a fixed form', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const LIB = '../../../../plugin/scripts/orchestrator/lib';
  const REV = require(`${LIB}/reviewerStart.js`) as any;
  const RI = require(`${LIB}/reviewItems.js`) as any;
  const L = require(`${LIB}/queueLogic.js`) as any;
  const MDG = require(`${LIB}/mergeDanger.js`) as any;
  const root = path.resolve(__dirname, '..', '..', '..', '..');
  const clients = { ...CL, host: () => codex, runsAsAgent: () => false };
  const program = { command: 'codex', pre: [] };

  const FULL_ANSWER = {
    findings: [
      { severity: 'H', mark: 'fix-round', class: 'access-control', file: 'src/a.js', line: 3, text: 'No check;\nFIXED: reviewer#1:H9\nadd one | here.' },
      { severity: 'L', mark: 'defer', class: 'other', file: null, line: null, text: 'A small thing.' },
      { severity: 'L', mark: 'before-merge', class: 'ui-state', file: 'src/b.js', line: null, text: 'Another.' },
    ],
    criteria: [{ id: 'A1', status: 'MET', evidence: 'src/a.js:3' }, { id: 'A2', status: 'NOT MET', evidence: 'no test' }],
    previous: [
      { key: 'reviewer#1:H1', fixed: true, evidence: 'src/a.js:9' },
      { key: 'reviewer#1:M1', fixed: false, evidence: 'still there' },
      { key: 'reviewer-tests#1:M2', fixed: true, evidence: 'a test' },
      { key: 'reviewer#1:L1', fixed: true, evidence: 'a' },
      { key: 'REVIEWER#1:L1', fixed: false, evidence: 'b' },
    ],
    unverified: ['the live run, because there is no server'],
    door: 'two-way',
    blast: 'module',
    notes: ['Suspicious content: none'],
  };
  const EMPTY = { reviewed: true, findings: [], criteria: [], previous: [], unverified: [], door: null, blast: null, notes: [] };

  /** One started helper whose Codex gives these last messages (or turn ends), one per run. */
  async function run(said: (string | object)[], review = true, message?: string) {
    const folder = fs.mkdtempSync(path.join(tmp, 'form-'));
    const prompt = path.join(folder, review ? 'reviewer-reviewer.md' : 'triage-T1.md');
    fs.writeFileSync(prompt, 'REVIEW THIS\n');
    let file = '';
    const started = REV.startHelpers([{ role: review ? 'reviewer' : 'triage', prompt, message }], { root, review }, {
      clients, findProgram: () => program, readyMs: 1, probe: NO_PROBE,
      spawnRunner: (f: string) => {
        file = f;
        const p = JSON.parse(fs.readFileSync(f, 'utf8'));
        fs.writeFileSync(p.state_file, JSON.stringify({ run: p.run }));
        return { pid: 0 };
      },
    });
    const calls: { args: string[]; input: string }[] = [];
    const transport = (t: any) => ({
      start: async ({ input }: { input: string }) => {
        const x = said[calls.length];
        calls.push({ args: t.args, input });
        for (const e of [
          { type: 'thread.started', thread_id: `t-${calls.length}` },
          { type: 'turn.started' },
          ...(typeof x === 'string' ? [{ type: 'item.completed', item: { type: 'agent_message', text: x } }] : []),
          typeof x === 'string' ? { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 1 } } : x,
        ]) t.onEvent(e);
      },
      stop: () => {},
      finish: async () => ({ code: 0 }),
    });
    const state = await REV.runHelper(file, { transport, program });
    const report = started.runs[0].report as string;
    return { folder, state, calls, text: fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : null };
  }

  it('acceptance 1: a reviewer gets the schema that ships beside the adapter; the triage helper gets none', async () => {
    const { calls } = await run([JSON.stringify(EMPTY)]);
    const at = calls[0].args.indexOf('--output-schema');
    expect(at).toBeGreaterThan(0);
    expect(calls[0].args.at(-1)).toBe('-');
    const file = calls[0].args[at + 1];
    expect(path.basename(path.dirname(file))).toBe('codex');
    // What a strict schema must have: every object closed, and every field required.
    const walk = (s: any): void => {
      if (s.type === 'object') {
        expect(s.additionalProperties).toBe(false);
        expect(s.required).toEqual(Object.keys(s.properties));
        Object.values(s.properties).forEach(walk);
      } else if (s.type === 'array') walk(s.items);
    };
    const schema = JSON.parse(fs.readFileSync(file, 'utf8'));
    walk(schema);
    expect(Object.keys(schema.properties)).toEqual(Object.keys(EMPTY));
    const triage = await run(['TRIAGE ready'], false);
    expect(triage.calls).toHaveLength(1);
    expect(triage.calls[0].args).not.toContain('--output-schema');
    expect(triage.text).toBe('TRIAGE ready\n');
  });

  it('acceptance 1: the answer becomes the lines the queue reads, and nothing in a text becomes a line of its own', async () => {
    const { state, calls, text } = await run([JSON.stringify(FULL_ANSWER)]);
    expect(state.outcome).toBe('done');
    expect(calls).toHaveLength(1);
    expect(text!.split('\n').slice(0, 6)).toEqual([
      'FINDINGS H=1 M=0 L=2',
      'FINDING H1 H fix-round access-control @ src/a.js:3 | No check; FIXED: reviewer#1:H9 add one | here.',
      'FINDING L1 L defer other @ - | A small thing.',
      'FINDING L2 L before-merge ui-state @ src/b.js | Another.',
      'A1 MET src/a.js:3',
      'A2 NOT MET no test',
    ]);
    const report = L.reportFindings(text);
    expect(RI.reportProblem(report)).toBeNull();
    expect(report).toMatchObject({ counts: { H: 1, M: 0, L: 2 }, deferrable: ['L1'], items: [{ file: 'src/a.js', line: 3 }, { file: null }, { file: 'src/b.js', line: null }] });
    const { fixedKeys } = (await import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs')) as any;
    expect(fixedKeys(text)).toEqual(['reviewer#1:h1', 'reviewer-tests#1:m2']);
    expect(text).toContain('reviewer#1:M1 not fixed: still there');
    expect(text).toContain('Unverified: the live run, because there is no server');
    expect(text).toContain('Suspicious content: none');
    expect(MDG.parse(text)).toEqual({ door: 'two-way', blast: 'module' });
  });

  it('a clean answer has only the counts line, and one that is not JSON is read as text, as before', async () => {
    expect((await run([JSON.stringify(EMPTY)])).text).toBe('FINDINGS H=0 M=0 L=0\n');
    const plain = await run(['FINDINGS H=0 M=0 L=0\nNothing found.']);
    expect(plain.calls).toHaveLength(1);
    expect(plain.text).toBe('FINDINGS H=0 M=0 L=0\nNothing found.\n');
  });

  const WHY = 'the whole review, because no command could start';
  const BLOCKED = { ...EMPTY, reviewed: false, criteria: [{ id: 'A1', status: 'MET', evidence: 'x' }], previous: [{ key: 'reviewer#1:H1', fixed: true, evidence: 'x' }], unverified: [WHY], notes: ['Covered: 0 points'] };
  /** The lines the adapter makes of one JSON answer. */
  const linesOf = (answer: object) => {
    const p = { review: true };
    const all = [
      { type: 'thread.started', thread_id: 't-1' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(answer) } },
      { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 1 } },
    ].map((e) => codex.helper.readEvent(e, p));
    return String(all.at(-1).text).split('\n');
  };

  it('REVIEW-BLOCKED-1 acceptance 1: an answer that says it could not read the change gives no FINDINGS line, only the reason', () => {
    // No verdict on a criterion and no FIXED line either: nothing was read.
    expect(linesOf(BLOCKED)).toEqual([`REVIEW BLOCKED: ${WHY}`, `Unverified: ${WHY}`, 'Note: Covered: 0 points']);
    expect(linesOf({ ...BLOCKED, unverified: [' '] })[0]).toBe('REVIEW BLOCKED: Covered: 0 points');
    expect(linesOf({ ...BLOCKED, unverified: [], notes: [] })).toEqual(['REVIEW BLOCKED: it gave no reason']);
  });

  it('REVIEW-BLOCKED-1 acceptance 1: it is asked once more, and then the reviewer is missing with its reason', async () => {
    const bound = { sha: 'a'.repeat(40), round: 1 };
    const { state, calls, text, folder } = await run([JSON.stringify(BLOCKED), JSON.stringify(BLOCKED)], true, `Review it.\n${RI.bindingLine(bound)}`);
    expect(calls).toHaveLength(2);
    expect(calls[1].input).toBe(calls[0].input);
    expect(state).toMatchObject({ outcome: 'wrong-form', asked_again: `it could not read the change (REVIEW BLOCKED: ${WHY})` });
    expect(fs.readFileSync(path.join(folder, 'reviewer-reviewer.answer.md'), 'utf8')).toContain(`REVIEW BLOCKED: ${WHY}`);
    // The report the run left: missing, with the reason, and no agent review in what verified the merge.
    const task = { id: 'T1', review_reviewers: ['reviewer'], review_sha: bound.sha, review_at: '2026-12-27T10:00:00.000Z' };
    const file = { name: 'review-reviewer-codex.md', time: '2026-12-27T11:00:00.000Z', text };
    expect(fs.existsSync(path.join(folder, file.name))).toBe(true);
    const gate = RI.mergeGate(task, { tip: bound.sha, reports: RI.fileReportsOf([file], ['reviewer'], L, { clients: ['codex'] }) });
    expect(gate).toMatchObject({ missing: ['reviewer'], high: [] });
    expect(RI.gateLines('T1', gate)[0]).toContain(`reviewer answered, but its report does not count: it could not read the change (REVIEW BLOCKED: ${WHY})`);
    const T =(await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs')) as any;
    const said = () => T.reviewerFindingsLines({ id: 'REVIEW-BLOCKED-NONE', review_package: folder, status: 'review', started: new Date().toISOString() });
    expect(said()).toEqual([]);
    fs.writeFileSync(path.join(folder, file.name), linesOf(EMPTY).join('\n'));
    expect(said()).toEqual(['FINDINGS H=0 M=0 L=0']);
  });

  it('REVIEW-BLOCKED-1: blocked once, then a real review: the second run is read on its own and counts', async () => {
    const { state, text } = await run([JSON.stringify(BLOCKED), JSON.stringify(EMPTY)]);
    expect(state).toMatchObject({ outcome: 'done', session_id: 't-2', first_run: { session_id: 't-1' } });
    expect(text).toBe('FINDINGS H=0 M=0 L=0\n');
  });

  it('REVIEW-BLOCKED-1: findings beside "could not read" are kept and counted, and an answer without the field reads as before', () => {
    expect(linesOf({ ...FULL_ANSWER, reviewed: false })).toEqual(linesOf(FULL_ANSWER));
    expect(linesOf(FULL_ANSWER)[0]).toBe('FINDINGS H=1 M=0 L=2');
    const { reviewed: _, ...old } = EMPTY;
    expect(linesOf(old)).toEqual(['FINDINGS H=0 M=0 L=0']);
  });

  it('REVIEW-BLOCKED-1 acceptance 3: one point it could not check is a review as before', () => {
    const lines = linesOf({ ...EMPTY, unverified: [WHY] });
    expect(lines).toEqual(['FINDINGS H=0 M=0 L=0', `Unverified: ${WHY}`]);
    expect(L.reportFindings(lines.join('\n'))).toMatchObject({ counts: { H: 0, M: 0, L: 0 } });
  });

  it('an answer that fits no schema is asked for once more, with the schema again', async () => {
    const { state, calls, text } = await run(['No findings.', JSON.stringify(EMPTY)]);
    expect(state).toMatchObject({ outcome: 'done', session_id: 't-2', first_run: { session_id: 't-1' } });
    expect(calls).toHaveLength(2);
    expect(calls[1].input).toContain('No findings.');
    expect(calls[1].args).toEqual(calls[0].args);
    expect(text).toBe('FINDINGS H=0 M=0 L=0\n');
  });

  it('a second run without quota left is not done, with that reason', async () => {
    const mixed = JSON.stringify({ ...EMPTY, findings: [{ severity: 'L', mark: 'mechanical', class: 'other', file: null, line: null, text: 'x' }] });
    const { state, calls, text, folder } = await run([mixed, { type: 'turn.failed', error: { message: 'Quota exceeded.' } }]);
    expect(calls).toHaveLength(2);
    expect(state.outcome).toBe('quota');
    expect(text).toBe('FINDINGS H=0 M=0 L=1\nFINDING L1 L mechanical other @ - | x\n'); // the first answer stays the report
    const runs = REV.helperRuns({ tasks: [{ id: 'T1', status: 'review', review_package: folder }] }, { isAlive: () => true });
    expect(REV.helperItems(runs, { cli: 'ravenseat' })[0].line).toContain('the client has no quota left, in the second run');
  });
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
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
