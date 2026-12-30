// =============================================================
// reviewerStart.test.ts: HOST-REV-1, the reviewers Ravenseat starts itself for an orchestrator that is not Claude Code
// (lib/reviewerStart.js), through receive's own block (cli/merge/receiveRecord.mjs reviewerBlock). No process and no model
// call: the runner's start and the client's transport are fakes. As real processes: __tests__/clientRunner.e2e.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const RS = require(`${LIB}/reviewerStart.js`) as any;
const CL = require(`${LIB}/clients/index.js`) as any;
const RI = require(`${LIB}/reviewItems.js`) as any;
const L = require(`${LIB}/queueLogic.js`) as any;
const DR = require(`${LIB}/deltaReview.js`) as any;
const OW = require(`${LIB}/ownerWait.js`) as any;
const { agentRef } = require(`${LIB}/projectRoot.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports */
const record = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receiveRecord.mjs') as Promise<any>;
const tracks = () => import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs') as Promise<any>;
const checks = () => import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs') as Promise<any>;

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.RAVENSEAT_HOST;
  process.env.RAVENSEAT_HOST = 'claude';
});
afterEach(() => {
  if (saved === undefined) delete process.env.RAVENSEAT_HOST;
  else process.env.RAVENSEAT_HOST = saved;
});

const SHA = 'a'.repeat(40);
const BINDING = RI.bindingLine({ sha: SHA, round: 1 });
/** A host with no agents of its own. Its client is the Claude Code adapter, so a real command and real events are tested. */
const plainHost = { ...CL, currentHost: () => 'claude', host: () => CL.clientFor('claude'), runsAsAgent: () => false, execution: (id: string) => ({ ...CL.execution(id), agentOf: [] }) };
const PROGRAM = { command: 'fake', pre: [] };

/** A review folder with a prompt per reviewer, as receive writes it. */
function review(types = ['reviewer', 'reviewer-security']) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rev-')));
  temps.push(folder);
  const prompts = types.map((type) => {
    const file = path.join(folder, `reviewer-${type}.md`);
    fs.writeFileSync(file, `You are ${type}.\n${BINDING}\n`);
    return { type, file, binding: BINDING };
  });
  return { folder, prompts };
}

/** The fake start: notes the run and says at once that it runs, as the real process does. */
function starter(says: (run: any) => boolean = () => true) {
  const started: any[] = [];
  const spawnRunner = (file: string, o: any) => {
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    started.push({ file, run, ...o });
    if (says(run)) fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run }));
    return { pid: 0 };
  };
  return { started, deps: { clients: plainHost, spawnRunner, findProgram: () => PROGRAM, readyMs: 200 } };
}

async function start(types?: string[], says?: (run: any) => boolean) {
  const r = review(types);
  const s = starter(says);
  const { reviewerBlock } = await record();
  return { ...r, started: s.started, lines: reviewerBlock('T1', r.prompts, new Set(['my-helper']), s.deps) as string[] };
}

const init = (agent: string, extra: object = {}) => ({ type: 'system', subtype: 'init', session_id: 's-1', agents: ['general-purpose', agent], tools: ['Read', 'Grep', 'Glob'], ...extra });
const OK = { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.5, result: 'FINDINGS H=0 M=0 L=0' };
type Script = { events: object[]; code?: number | null; error?: boolean; hang?: boolean; during?: () => void };

/** Plays the detached half with a fake client. A list has one script per run of the client, and the last one repeats. */
async function play(started: any, scripts: Script | Script[], limitMs = 60_000, o: object = {}, runs: (file: string, o: object) => Promise<any> = RS.runHelper) {
  const seen = { stops: 0, args: [] as string[], input: '', inputs: [] as string[], cwd: '', env: {} as Record<string, string> };
  const left = [scripts].flat();
  let end: (r: object) => void = () => {};
  const transport = (t: any) => {
    const s = left.length > 1 ? left.shift()! : left[0];
    Object.assign(seen, { args: t.args, cwd: t.cwd, env: t.env });
    return {
      async start({ input }: { input: string }) {
        seen.inputs.push(input);
        if (s.error) throw new Error('ENOENT');
        seen.input = input;
        for (const e of s.events) t.onEvent(e);
        s.during?.();
      },
      stop() {
        seen.stops += 1;
        end({ code: null });
      },
      finish: () => (s.hang && !seen.stops ?new Promise((r) => (end = r)) : Promise.resolve({ code: s.code === undefined ? 0 : s.code })),
    };
  };
  const state = await runs(started.file, { transport, program: PROGRAM, limitMs, pollMs: 5, ...o });
  return { state, ...seen };
}

/** The merge gate over the files in the review folder, read as cli/tracks.mjs reviewReportsFor reads them. */
async function gate(folder: string, chosen: string[], registry: object = plainHost) {
  const clients = (await tracks()).fileReportClients(registry);
  const files = fs.readdirSync(folder).map((name) => ({ name, text: fs.readFileSync(path.join(folder, name), 'utf8'), time: new Date().toISOString() }));
  const reports = RI.fileReportsOf(files, chosen, L, { clients });
  const task = { id: 'T1', review_reviewers: chosen, review_at: '2026-01-01T00:00:00.000Z', review_sha: SHA };
  const stop = (config: object) => checks().then((m) => m.reviewGateStop(task, { tip: SHA, reports, config }));
  return { reports, result: RI.mergeGate(task, { tip: SHA, reports }), stop };
}

describe('with a host that is not Claude Code, receive starts one run per reviewer', () => {
  it('each with its own prompt, role, model and effort, in the main checkout', async () => {
    const { prompts, started, lines, folder } = await start();
    expect(started.map((s) => s.run.role)).toEqual(['reviewer', 'reviewer-security']);
    for (const [i, s] of started.entries()) {
      expect(s.run).toMatchObject({ client: 'claude', agent: agentRef(prompts[i].type), prompt_file: prompts[i].file, effort: 'high', binding: BINDING });
      expect(s.run.model).toBeTruthy();
      expect(s.run.input).toContain(RI.reviewerMessage(prompts[i].file, BINDING));
      const { args, input, cwd } = await play(s, { events: [init(s.run.agent), OK] });
      expect(args[args.indexOf('--agent') + 1]).toBe(s.run.agent);
      expect(args[args.indexOf('--model') + 1]).toBe(s.run.model);
      expect(args[args.indexOf('--effort') + 1]).toBe('high');
      expect(input).toBe(s.run.input);
      expect(cwd).toBe(s.root);
    }
    expect(lines[0]).toMatch(/^REVIEWERS STARTED by Ravenseat \(claude, read only\)/);
    expect(lines[1]).toBe(`  reviewer: its report comes in ${path.join(folder, 'review-reviewer-claude.md')}`);
    expect(lines.join('\n')).not.toContain('subagent_type=');
    expect(lines.at(-1)).toContain('never an approval');
  });

  it('the model of a reviewer is its agent file\'s, a set one comes first, and a custom helper keeps its bare name', () => {
    const helper = CL.clientFor('claude').helper;
    expect(helper.settings({ role: 'reviewer-docs', root: '/none', model: null })).toEqual({ agent: agentRef('reviewer-docs'), model: 'sonnet', effort: 'high' });
    expect(helper.settings({ role: 'reviewer-docs', root: '/none', model: 'opus' }).model).toBe('opus');
    const { folder } = review([]);
    fs.mkdirSync(path.join(folder, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(folder, '.claude', 'agents', 'my-helper.md'), '---\nname: my-helper\nmodel: inherit\neffort: low\n---\nx\n');
    expect(helper.settings({ role: 'my-helper', bare: true, root: folder })).toEqual({ agent: 'my-helper', model: null, effort: 'low' });
  });

  it('the environment of a run is the allowlist, without the queue\'s own variables, and the client gets the helper mark', async () => {
    const { started } = await start(['reviewer']);
    const { env } = await play(started[0], { events: [init(started[0].run.agent), OK] });
    expect(OW.isHelperRun(env)).toBe(true);
    expect(OW.isHelperRun(process.env)).toBe(false);
    expect(Object.keys(started[0].env).filter((k) => /^(QUEUE_|RAVENSEAT_HOST)/.test(k))).toEqual([]);
  });

  it('a reviewer that does not start is said as NOT STARTED, and the others still run', async () => {
    const { lines, started } = await start(['reviewer', 'reviewer-security'], (run) => run.role !== 'reviewer');
    expect(lines[1]).toBe('  reviewer: NOT STARTED: its process did not start');
    expect(lines[2]).toContain('reviewer-security: its report comes in');
    // One that comes late finds nothing to run.
    await expect(RS.runHelper(started[0].file, { program: PROGRAM })).rejects.toThrow('not a run file');
  });

  it('a client that is not installed, and a name no report file can carry, are said too', async () => {
    const { reviewerBlock } = await record();
    const { prompts } = review(['reviewer', 'My_Helper']);
    const { deps } = starter();
    expect(reviewerBlock('T1', prompts.slice(0, 1), new Set(), { ...deps, findProgram: () => null })[1]).toContain('NOT STARTED: claude is not installed');
    expect(reviewerBlock('T1', prompts.slice(1), new Set(['My_Helper']), deps)[1]).toContain('NOT STARTED: a report file cannot carry');
  });

  it('the text about merge follows review.missingStop', () => {
    const { folder, prompts } = review(['reviewer']);
    const agents = [{ role: 'reviewer', prompt: prompts[0].file }];
    const say = (cfg: object) => RS.reviewerLines(agents, { id: 'T1', root: folder, cfg }, starter().deps).at(-1);
    expect(say({})).toContain('merge T1 only warns about it');
    expect(say({ review: { missingStop: true } })).toContain('merge T1 stops on it');
  });
});

describe('the report', () => {
  it('is recorded as that reviewer\'s review, bound to the commit and round of its prompt', async () => {
    const { folder, started } = await start(['reviewer-security']);
    const { state } = await play(started[0], { events: [init(started[0].run.agent), { ...OK, result: 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ src/a.js:3 | No check; add one.' }] });
    expect(state).toMatchObject({ outcome: 'done', exit_code: 0, cost_usd: 0.5, session_id: 's-1' });
    const g = await gate(folder, ['reviewer-security']);
    expect(g.reports).toHaveLength(1);
    expect(g.reports[0]).toMatchObject({ type: 'reviewer-security', client: 'claude', bound: { sha: SHA, round: 1 }, report: { counts: { H: 1 } } });
    expect(g.result).toMatchObject({ missing: [], high: [{ type: 'reviewer-security', H: 1 }] });
  });

  it('a clean one passes the gate; the run\'s own files are not taken for reviewer output', async () => {
    const { folder, started } = await start(['reviewer']);
    await play(started[0], { events: [init(started[0].run.agent), OK] });
    const g = await gate(folder, ['reviewer']);
    expect(g.result).toMatchObject({ missing: [], high: [] });
    expect(await g.stop({ review: { missingStop: true } })).toBeNull();
    expect(DR.reviewerOutputFiles(fs.readdirSync(folder))).toEqual(['review-reviewer-claude.md']);
  });

  it('one from an earlier run is gone when a new run starts, and the replaced run writes none', async () => {
    const { folder, prompts, started } = await start(['reviewer']);
    const report = path.join(folder, 'review-reviewer-claude.md');
    fs.writeFileSync(report, 'FINDINGS H=0 M=0 L=0\n');
    const again = starter();
    const { reviewerBlock } = await record();
    const { state } = await play(started[0], {
      events: [init(started[0].run.agent), OK], hang: true,
      during: () => reviewerBlock('T1', prompts, new Set(), again.deps),
    });
    expect(state.outcome).toBe('replaced');
    expect(fs.existsSync(report)).toBe(false);
    expect(JSON.parse(fs.readFileSync(started[0].run.state_file, 'utf8')).run).toBe(again.started[0].run.run);
  });

  it('a review folder that is removed ends the run', async () => {
    const { folder, started } = await start(['reviewer']);
    const { state, stops } = await play(started[0], { events: [init(started[0].run.agent)], hang: true, during: () => fs.rmSync(folder, { recursive: true }) });
    expect(state.outcome).toBe('replaced');
    expect(stops).toBe(1);
    expect(fs.existsSync(folder)).toBe(false);
  });
});

describe('a run that fails leaves the review missing and stops the merge', () => {
  const agent = agentRef('reviewer');
  it.each<[string, Script, string]>([
    ['a crash after a good answer', { events: [init(agent), OK], code: 3 }, 'crashed'],
    ['a time-out after a good answer', { events: [init(agent), OK], hang: true }, 'timed-out'],
    ['an empty answer', { events: [init(agent), { ...OK, result: ' \n' }] }, 'no-report'],
    ['an answer that is no text', { events: [init(agent), { ...OK, result: null }] }, 'no-report'],
    ['a client that says it failed', { events: [init(agent), { ...OK, is_error: true }] }, 'client-error'],
    ['no result at all', { events: [init(agent)] }, 'client-error'],
    ['a program that does not start', { events: [], error: true }, 'failed-start'],
    ['a session without this agent', { events: [init('ravenseat:other'), OK], hang: true }, 'no-agent'],
    ['a session that shows nothing first', { events: [OK], hang: true }, 'no-agent'],
  ])('%s', async (_name, script, outcome) => {
    const { folder, started } = await start(['reviewer']);
    const { state } = await play(started[0], script, script.hang ? 50 : undefined);
    expect(state.outcome).toBe(outcome);
    expect(JSON.parse(fs.readFileSync(started[0].run.state_file, 'utf8'))).toMatchObject({ outcome, detail: RS.OUTCOMES[outcome] });
    expect(fs.existsSync(path.join(folder, 'review-reviewer-claude.md'))).toBe(false);
    const g = await gate(folder, ['reviewer']);
    expect(g.result.missing).toEqual(['reviewer']);
    expect(RI.gateLines('T1', g.result)).not.toBeNull();
    expect(await g.stop({ review: { missingStop: true } })).toMatch(/^the review gate is not met/);
  });
});

describe('CDX-REVIEW-FORM-1: a review answer in the wrong form is asked for once more', () => {
  const agent = agentRef('reviewer');
  const says = (result: string): Script => ({ events: [init(agent), { ...OK, result }] });
  const FIXED_FORM = 'FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round contract-drift @ src/a.js:3 | It drops the error; return it.';
  const wait = (folder: string) =>
    RS.helperItems(RS.helperRuns({ tasks: [{ id: 'T1', status: 'review', review_package: folder }] }, { isAlive: () => true }), { cli: 'ravenseat' })[0].line as string;
  const names = (folder: string) => fs.readdirSync(folder).filter((n) => /answer|^review-/.test(n));

  it.each([
    ['no FINDINGS line', 'No findings.'],
    ['counts without a FINDING line', 'FINDINGS H=0 M=1 L=0\nThe check is missing.'],
  ])('%s: the second run gets the contract and the earlier answer, and its answer is the one saved', async (_name, wrong) => {
    const { folder, started } = await start(['reviewer']);
    const { state, inputs, args } = await play(started[0], [says(wrong), says(FIXED_FORM)]);
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toContain(wrong);
    for (const line of require(`${LIB}/findingLine.js`).contractLines()) expect(inputs[1]).toContain(line); // eslint-disable-line @typescript-eslint/no-require-imports
    expect(inputs[1]).toContain(started[0].run.prompt_file);
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(state).toMatchObject({ outcome: 'done', asked_again: expect.any(String), first_run: { cost_usd: 0.5, session_id: 's-1' } });
    expect(fs.readFileSync(path.join(folder, 'review-reviewer-claude.md'), 'utf8')).toBe(`${FIXED_FORM}\n\n${BINDING}\n`);
    // The first answer stays to compare with, and the wait line names it.
    const kept = path.join(folder, 'reviewer-reviewer.answer.md');
    expect(names(folder)).toEqual(['review-reviewer-claude.md', 'reviewer-reviewer.answer.md']);
    expect(fs.readFileSync(kept, 'utf8')).toBe(`${wrong}\n`);
    expect(wait(folder)).toBe(
      `REVIEWER DONE T1 reviewer: it answered. Next: read ${path.join(folder, 'review-reviewer-claude.md')} (no other reviewers of T1 still running); its first answer was in the wrong form, compare it: ${kept}`,
    );
    expect((await gate(folder, ['reviewer'])).result.missing).toEqual([]);
  });

  const H_LINE = 'FINDING H1 H fix-round access-control @ src/a.js:3 | No check; add one.';
  const M_LINE = 'FINDING M1 M fix-round contract-drift @ src/a.js:3 | It drops the error; return it.';
  const report = (folder: string) => path.join(folder, 'review-reviewer-claude.md');
  const L_LINE = 'FINDING L1 L defer other @ - | A small thing.';
  const lows = (n: number) => Array.from({ length: n }, (_, i) => `FINDING L${i + 1} L defer other @ - | Point ${i + 1}.`).join('\n');
  const high = [{ type: 'reviewer', H: 1 }];
  /** First answers in the wrong form that hold something the gate reads, and what it says of each: the same as for a single run. */
  const FIRSTS: [string, string, object][] = [
    ['a HIGH in the counts and no line', 'FINDINGS H=1 M=0 L=0\nThe check is missing.', { missing: [], high }],
    ['a HIGH line and a wrong L count', `FINDINGS H=1 M=0 L=2\n${H_LINE}`, { missing: [], high }],
    ['a HIGH line and no FINDINGS line', H_LINE, { missing: ['reviewer'], high }],
    ['a HIGH in the counts that no line has', `FINDINGS H=1 M=1 L=0\n${M_LINE}`, { missing: [], high }],
    ['a MEDIUM line and a wrong L count', `FINDINGS H=0 M=1 L=2\n${M_LINE}\n${L_LINE}`, { missing: [], high: [] }],
    ['a line whose severity is a word', 'FINDING high src/a.js | No check.', { missing: ['reviewer'], high: [] }],
  ];
  const SECONDS: [string, Script, string][] = [
    ['is still wrong', says('No findings.'), 'wrong-form'],
    ['crashes', { ...says(FIXED_FORM), code: 3 }, 'crashed'],
    ['has no findings', says('FINDINGS H=0 M=0 L=0'), 'fewer-findings'],
  ];
  // What the gate reads follows the first answer and the outcome the second, so each is paired once or twice, not all with all.
  it.each(FIRSTS.map(([a, first, result], i) => [a, SECONDS[i % 3][0], first, SECONDS[i % 3][1], SECONDS[i % 3][2], result] as const))(
    'a first answer with %s stays the report when the second run %s',
    async (_a, _b, first, second, outcome, result) => {
      const { folder, started } = await start(['reviewer']);
      const { state } = await play(started[0], [says(first), second]);
      expect(state.outcome).toBe(outcome);
      expect(fs.readFileSync(report(folder), 'utf8')).toBe(`${first}\n\n${BINDING}\n`);
      const g = await gate(folder, ['reviewer']);
      expect(g.result).toMatchObject(result);
      expect(g.reports[0].report.items.length).toBeGreaterThan(0); // they become review items
      if (g.result.high.length) expect(await g.stop({})).toMatch(/^the review gate is not met/);
      const kept = path.join(folder, 'reviewer-reviewer.answer.md');
      expect(fs.readFileSync(kept, 'utf8')).toContain(first);
      expect(wait(folder)).toMatch(/^REVIEWER NOT DONE T1 reviewer: /);
      expect(wait(folder)).toContain(`Next: read ${report(folder)}: an answer in the wrong form, of which the merge reads only what it can (all it answered: ${kept}); ravenseat receive T1 starts them all again`);
    },
  );

  it.each([
    ['a HIGH lowered to a MEDIUM', FIRSTS[0][1], FIXED_FORM],
    ['a MEDIUM less', 'FINDINGS H=0 M=2 L=0', FIXED_FORM],
    ['a MEDIUM lowered to a LOW', 'FINDINGS H=0 M=1 L=0', `FINDINGS H=0 M=0 L=1\n${L_LINE}`],
    ['a LOW less', 'FINDINGS H=0 M=0 L=2', `FINDINGS H=0 M=0 L=1\n${L_LINE}`],
    ['a finding only the counts have', FIRSTS[3][1], FIXED_FORM],
    ['the severity word high, now MEDIUM', FIRSTS[5][1], FIXED_FORM],
    ['the severity word low dropped', 'FINDING low src/a.js', 'FINDINGS H=0 M=0 L=0'],
    ['the letter H in the code and a severity word in the prose, now LOW', 'FINDING H1: low entropy in src/a.js | No check.', `FINDINGS H=0 M=0 L=1\n${L_LINE}`],
    ['a severity word only in the prose, now LOW', 'FINDING src/a.js low timeout', `FINDINGS H=0 M=0 L=1\n${L_LINE}`],
    ['one LOW less than a wrong count over the 20 lines that are read', `FINDINGS H=0 M=0 L=22\n${lows(21)}`, `FINDINGS H=0 M=0 L=21\n${lows(21)}`],
  ])('a second answer with %s is not done: the first stays the report, and both are kept', async (_name, first, second) => {
    const { folder, started } = await start(['reviewer']);
    expect((await play(started[0], [says(first), says(second)])).state.outcome).toBe('fewer-findings');
    expect(fs.readFileSync(report(folder), 'utf8')).toBe(`${first}\n\n${BINDING}\n`);
    expect(fs.readFileSync(path.join(folder, 'reviewer-reviewer.answer.md'), 'utf8')).toBe(`${first}\n\n--- The second answer ---\n\n${second}\n`);
  });

  it.each([
    ['the HIGH only the counts had', FIRSTS[3][1], `FINDINGS H=1 M=1 L=0\n${H_LINE}\n${M_LINE}`],
    ['a MEDIUM raised to a HIGH', 'FINDINGS H=0 M=1 L=0', `FINDINGS H=1 M=0 L=0\n${H_LINE}`],
  ])('a second answer in the right form with %s takes the place of the first, which was the report until then', async (_name, first, second) => {
    const { folder, started } = await start(['reviewer']);
    let during = '';
    const { state } = await play(started[0], [says(first), { ...says(second), during: () => (during = fs.readFileSync(report(folder), 'utf8')) }]);
    expect(during).toBe(`${first}\n\n${BINDING}\n`);
    expect(state.outcome).toBe('done');
    expect(fs.readFileSync(report(folder), 'utf8')).toBe(`${second}\n\n${BINDING}\n`);
    expect(wait(folder)).toMatch(/^REVIEWER DONE T1 reviewer: /);
    expect((await gate(folder, ['reviewer'])).result).toMatchObject({ missing: [], high });
  });

  it.each([
    ['a HIGH too many in the counts', `FINDINGS H=2 M=0 L=0\n${H_LINE}`, `FINDINGS H=1 M=0 L=0\n${H_LINE}`],
    ['a LOW in the counts that no line has', `FINDINGS H=0 M=1 L=1\n${M_LINE}`, FIXED_FORM],
    ['the severity word low in bold after a code', 'FINDING 1 **Low:** src/a.js the load is high', `FINDINGS H=0 M=0 L=1\n${L_LINE}`],
    ['the letter L in the code and a severity word in the prose', 'FINDING L1: high load in src/a.js | A small thing.', `FINDINGS H=0 M=0 L=1\n${L_LINE}`],
    ['a MEDIUM line counted as a HIGH', `FINDINGS H=1 M=0 L=0\n${M_LINE}`, FIXED_FORM],
    ['one finding left out and another counted wrong', `FINDINGS H=1 M=1 L=0\n${L_LINE}`, `FINDINGS H=1 M=0 L=1\n${H_LINE}\n${L_LINE}`],
  ])('REVIEW-COUNT-1: a first answer with %s is corrected by the second, and no reviewer is started again', async (_name, first, second) => {
    const { folder, started } = await start(['reviewer']);
    expect((await play(started[0], [says(first), says(second)])).state.outcome).toBe('done');
    expect(fs.readFileSync(report(folder), 'utf8')).toBe(`${second}\n\n${BINDING}\n`);
    expect(wait(folder)).toMatch(/^REVIEWER DONE T1 reviewer: /);
  });

  /** The gate over one saved answer, with the items it becomes on the task. */
  const single = async (text: string) => {
    const { folder } = review(['reviewer']);
    fs.writeFileSync(report(folder), `${text}\n\n${BINDING}\n`);
    return gate(folder, ['reviewer']);
  };

  it('REVIEW-COUNT-1: a HIGH that only the counts have stops the merge until its item is closed', async () => {
    for (const [text, H] of [[`FINDINGS H=1 M=1 L=0\n${M_LINE}`, 1], [`FINDINGS H=2 M=0 L=0\n${H_LINE}`, 2], [`FINDINGS H=1 M=1 L=0\n${M_LINE}\nFINDING src/b.js | No check.`, 1]] as const) {
      const g = await single(text);
      expect(g.result.high).toEqual([{ type: 'reviewer', H }]);
      expect(await g.stop({})).toMatch(/^the review gate is not met/);
      const task = { id: 'T1', review_reviewers: ['reviewer'], review_at: '2026-01-01T00:00:00.000Z', review_sha: SHA };
      const items = RI.mergeItems([], RI.reportItems(task, g.reports[0])).items;
      expect(items).toHaveLength(2);
      const unlisted = items.find((x: any) => x.severity === 'H' && x.invalid);
      expect(unlisted).toBeTruthy();
      const closed = (which: (x: any) => boolean) => ({ ...task, review_items: items.map((x: any) => (which(x) ? { ...x, status: 'closed', disposition: { kind: 'rejected', ref: 'x' } } : x)) });
      expect(RI.mergeGate(closed((x) => x !== unlisted), { tip: SHA, reports: g.reports }).high).toHaveLength(1);
      expect(RI.mergeGate(closed(() => true), { tip: SHA, reports: g.reports }).high).toEqual([]);
    }
  });

  it.each([
    ['too many', `FINDINGS H=0 M=2 L=3\n${M_LINE}\n${L_LINE}`],
    ['too few', `FINDINGS H=0 M=0 L=0\n${M_LINE}\n${L_LINE}`],
  ])('REVIEW-COUNT-1: a MEDIUM and a LOW counted %s stop nothing and become no extra item', async (_name, text) => {
    const g = await single(text);
    expect(g.result).toMatchObject({ missing: [], high: [] });
    expect(g.reports[0].report.items.map((x: any) => x.code)).toEqual(['M1', 'L1']);
    expect(await g.stop({ review: { missingStop: true } })).toBeNull();
  });

  it('REVIEW-COUNT-1: the first answer is no final report while the second run goes: no items, but its HIGH still stops', async () => {
    const T = await tracks();
    const clients = T.fileReportClients(plainHost);
    const { folder, started } = await start(['reviewer']);
    const task = { id: 'T1', status: 'review', review_reviewers: ['reviewer'], review_at: '2026-01-01T00:00:00.000Z', review_sha: SHA, review_package: folder };
    const read = () => RI.fileReportsOf(T.reviewFiles(task, { clients }), ['reviewer'], L, { clients });
    let mid: any[] = [];
    let unread: any[] = [];
    const during = () => {
      mid = read();
      const state = fs.readFileSync(started[0].run.state_file, 'utf8');
      fs.writeFileSync(started[0].run.state_file, '{ half');
      unread = read();
      fs.writeFileSync(started[0].run.state_file, state);
    };
    await play(started[0], [says(H_LINE), { ...says(`FINDINGS H=1 M=0 L=0\n${H_LINE}`), during }]);
    expect(mid).toHaveLength(1);
    expect(mid[0]).toMatchObject({ incomplete: true, running: true, report: { items: [{ code: 'H1' }], counts: { H: 1 } } });
    // No review item, except for a step that will not read the report again.
    expect(RI.reportItems(task, mid[0])).toEqual([]);
    expect(RI.reportItems(task, mid[0], { last: true })).toMatchObject([{ code: 'H1', severity: 'H' }]);
    expect(mid[0].report.note).toContain('second run is still going');
    const g = RI.mergeGate(task, { tip: SHA, reports: mid });
    expect(g).toMatchObject({ missing: ['reviewer'], high });
    expect(RI.gateLines('T1', g)[0]).toContain('second run is still going');
    // A closed HIGH of the same round says nothing about the one that is being written again.
    const old = { ...RI.reportItems(task, read()[0])[0], status: 'closed' };
    expect(RI.mergeGate({ ...task, review_items: [old] }, { tip: SHA, reports: mid }).high).toEqual(high);
    // A state that cannot be read: the report is read as before.
    expect(unread[0].running).toBeUndefined();
    expect(unread[0].report.items).toHaveLength(1);
    expect(read()[0]).toMatchObject({ report: { items: [{ code: 'H1' }] } });
    expect(read()[0].running).toBeUndefined();
  });

  it('REVIEW-COUNT-1: the recorded findings of a task leave out an answer that is being written again', async () => {
    const T = await tracks();
    const { folder } = review(['reviewer']);
    const put = (name: string, value: object) => fs.writeFileSync(path.join(folder, `reviewer-reviewer.${name}.json`), JSON.stringify(value));
    put('run', { schema: 'ravenseat.helper.v1', run: 'r-1', client: 'codex' });
    fs.writeFileSync(path.join(folder, 'review-reviewer-codex.md'), `FINDINGS H=0 M=0 L=1\n${L_LINE}\n`);
    const said = (outcome: string) => {
      put('state', { run: 'r-1', pid: process.pid, outcome, started_at: new Date().toISOString() });
      return T.reviewerFindingsLines({ id: 'REVIEW-COUNT-NONE', review_package: folder, status: 'review', started: new Date().toISOString() });
    };
    expect(said('running')).toEqual([]);
    expect(said('done')).toEqual(['FINDINGS H=0 M=0 L=1 deferrable=reviewer:L1']);
  });

  it('a second answer in the wrong form is the report when the first had nothing to read', async () => {
    const { folder, started } = await start(['reviewer']);
    expect((await play(started[0], [says('No findings.'), says(FIRSTS[1][1])])).state.outcome).toBe('wrong-form');
    expect((await gate(folder, ['reviewer'])).result).toMatchObject({ high });
  });

  it('acceptance 3: a second answer that is still wrong is not done, wait says so, and the answer is kept to read', async () => {
    const { folder, started } = await start(['reviewer']);
    const { state, inputs } = await play(started[0], [says('No findings.'), says('Still no findings.')]);
    expect(inputs).toHaveLength(2);
    expect(state.outcome).toBe('wrong-form');
    expect(names(folder)).toEqual(['reviewer-reviewer.answer.md']);
    const kept = path.join(folder, 'reviewer-reviewer.answer.md');
    expect(fs.readFileSync(kept, 'utf8')).toBe('No findings.\n\n--- The second answer ---\n\nStill no findings.\n');
    expect(wait(folder)).toBe(
      `REVIEWER NOT DONE T1 reviewer: it was asked twice, and its answer is still in the wrong form. Next: its review is missing (the answer that does not count: ${kept}); ravenseat receive T1 starts them all again`,
    );
    const g = await gate(folder, ['reviewer']);
    expect(g.result.missing).toEqual(['reviewer']);
    expect(await g.stop({ review: { missingStop: true } })).toMatch(/^the review gate is not met/);
    expect(DR.reviewerOutputFiles(fs.readdirSync(folder))).toEqual([]);
  });

  it.each([
    ['a finding', FIXED_FORM],
    ['more findings than are read', `FINDINGS H=0 M=0 L=21\n${lows(21)}`],
  ])('%s in the right form never costs a second run', async (_name, answer) => {
    const { folder, started } = await start(['reviewer']);
    const { state, inputs } = await play(started[0], says(answer));
    expect(inputs).toHaveLength(1);
    expect(state.outcome).toBe('done');
    expect(state).not.toHaveProperty('asked_again');
    expect(names(folder)).toEqual(['review-reviewer-claude.md']);
  });

  it.each<[string, Script, string]>([
    ['answers nothing', says(' '), 'no-report'],
    ['shows a writing tool', { events: [init(agent, { tools: ['Bash'] }), { ...OK, result: FIXED_FORM }], hang: true }, 'not-read-only'],
    ['takes the rest of the time', { events: [init(agent)], hang: true }, 'timed-out'],
  ])('a second run that %s is not done, with the reason', async (_name, second, outcome) => {
    const { folder, started } = await start(['reviewer']);
    const { state } = await play(started[0], [says('No findings.'), second], outcome === 'timed-out' ? 200 : undefined);
    expect(state.outcome).toBe(outcome);
    expect(wait(folder)).toContain(`REVIEWER NOT DONE T1 reviewer: ${RS.OUTCOMES[outcome]}, in the second run (its first answer was in the wrong form). Next: `);
    expect(names(folder)).toEqual(['reviewer-reviewer.answer.md']);
  });

  it('a run that is stopped or replaced while it is asked again leaves no report', async () => {
    for (const outcome of ['stopped', 'replaced']) {
      const { folder, started } = await start(['reviewer']);
      let stop = () => {};
      const during = () => (outcome === 'stopped' ? stop() : fs.writeFileSync(started[0].file, JSON.stringify({ run: 'a newer one' })));
      const { state } = await play(started[0], [says('No findings.'), { ...says(FIXED_FORM), hang: true, during }], undefined, { onStop: (f: () => void) => (stop = f) });
      expect(state.outcome).toBe(outcome);
      expect(fs.existsSync(path.join(folder, 'review-reviewer-claude.md'))).toBe(false);
    }
  });

  const BLOCK = 'REVIEW BLOCKED: no command could start';
  it.each<[string, Script, string, string]>([
    ['is blocked too', says('REVIEW BLOCKED: still no shell'), 'wrong-form', 'REVIEW BLOCKED: still no shell'],
    ['crashes', { ...says('FINDINGS H=0 M=0 L=0'), code: 3 }, 'crashed', BLOCK],
  ])('REVIEW-BLOCKED-1: a blocked reviewer whose second run %s is missing, and the merge says the reason', async (_name, second, outcome, reason) => {
    const { folder, started } = await start(['reviewer']);
    let during = '';
    const { state, inputs } = await play(started[0], [says(BLOCK), { ...second, during: () => (during = fs.readFileSync(report(folder), 'utf8')) }]);
    // The review itself once more, not the answer in another form.
    expect(inputs).toEqual([started[0].run.input, started[0].run.input]);
    expect(during).toBe(`${BLOCK}\n\n${BINDING}\n`);
    expect(state).toMatchObject({ outcome, asked_again: `it could not read the change (${BLOCK})` });
    const g = await gate(folder, ['reviewer']);
    expect(g.result).toMatchObject({ missing: ['reviewer'], high: [] });
    expect(RI.gateLines('T1', g.result)[0]).toContain(`reviewer answered, but its report does not count: it could not read the change (${reason})`);
    expect(await g.stop({ review: { missingStop: true } })).toMatch(/^the review gate is not met/);
    // The wake line has the reason too, and says nothing of a wrong form.
    const why = outcome === 'wrong-form' ? `it was asked twice, and it could not read the change (${reason})` : `${RS.OUTCOMES[outcome]}, in the second run (at first it could not read the change (${BLOCK}))`;
    expect(wait(folder)).toBe(
      `REVIEWER NOT DONE T1 reviewer: ${why}. Next: its review is missing (the answer that does not count: ${path.join(folder, 'reviewer-reviewer.answer.md')}); ravenseat receive T1 starts them all again`,
    );
  });

  it('REVIEW-BLOCKED-1: a blocked answer under a copied binding line, with zero counts, is missing', async () => {
    const { folder, started } = await start(['reviewer']);
    await play(started[0], says(`${BINDING}\n${BLOCK}\nFINDINGS H=0 M=0 L=0`));
    expect(fs.readFileSync(report(folder), 'utf8')).toMatch(/^Review binding \(quoted\): /);
    const g = await gate(folder, ['reviewer']);
    expect(g.result).toMatchObject({ missing: ['reviewer'], high: [] });
    expect(RI.gateLines('T1', g.result)[0]).toContain(`it could not read the change (${BLOCK})`);
    expect(await g.stop({ review: { missingStop: true } })).toMatch(/^the review gate is not met/);
  });

  it('REVIEW-BLOCKED-1: a blocked reviewer whose second run is a real review has reviewed', async () => {
    const { folder, started } = await start(['reviewer']);
    const { state, inputs } = await play(started[0], [says(BLOCK), says(FIXED_FORM)]);
    expect(inputs[1]).toBe(started[0].run.input);
    expect(state.outcome).toBe('done');
    expect(fs.readFileSync(report(folder), 'utf8')).toBe(`${FIXED_FORM}\n\n${BINDING}\n`);
    expect((await gate(folder, ['reviewer'])).result).toMatchObject({ missing: [], high: [] });
    expect(wait(folder)).toContain(`; at first it could not read the change (${BLOCK}): ${path.join(folder, 'reviewer-reviewer.answer.md')}`);
    expect(wait(folder)).not.toContain('wrong form');
  });

  it('REVIEW-BLOCKED-1: a reviewer that says only when asked again that it was blocked is missing with that reason', async () => {
    const { folder, started } = await start(['reviewer']);
    expect((await play(started[0], [says('No findings.'), says(BLOCK)])).state.outcome).toBe('wrong-form');
    expect(RI.gateLines('T1', (await gate(folder, ['reviewer'])).result)[0]).toContain(`it could not read the change (${BLOCK})`);
    expect(wait(folder)).toContain(`REVIEWER NOT DONE T1 reviewer: it was asked twice, and it could not read the change (${BLOCK}). Next: its review is missing`);
  });

  it('what an earlier run kept is gone when a new one starts', async () => {
    const { folder, prompts, started } = await start(['reviewer']);
    await play(started[0], says('No findings.'));
    expect(names(folder)).toHaveLength(1);
    (await record()).reviewerBlock('T1', prompts, new Set(), starter().deps);
    expect(names(folder)).toEqual([]);
  });
});

describe('the runs are read only', () => {
  it('the session gets three reading tools, no MCP server and no yes to anything else', async () => {
    const { started } = await start(['reviewer']);
    const { args } = await play(started[0], { events: [init(started[0].run.agent), OK] });
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(args).toContain('--strict-mcp-config');
    const denied = args[args.indexOf('--disallowed-tools') + 1].split(',');
    expect(denied).toEqual(expect.arrayContaining(['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'Agent']));
    expect(args.join(' ')).not.toMatch(/acceptEdits|bypass|skip-permissions/);
  });

  it.each<[string, unknown]>([
    ['Bash', ['Read', 'Bash']],
    ['a tool nobody has listed here', ['Read', 'SomethingNew']],
    ['no list of tools', undefined],
  ])('a session that shows %s is stopped, and its answer is no report', async (_name, tools) => {
    const { folder, started } = await start(['reviewer']);
    const { state, stops } = await play(started[0], { events: [init(started[0].run.agent, { tools }), OK], hang: true });
    expect(state.outcome).toBe('not-read-only');
    expect(stops).toBe(1);
    expect(fs.existsSync(path.join(folder, 'review-reviewer-claude.md'))).toBe(false);
  });
});

describe('SELF-CORE-1: a host that is not Claude Code starts its reviewers and triage with its own client', () => {
  const id = 'codex';
  const readEvent = (raw: any) => ({ log: {}, work: true, ...raw });
  const own = (extra: object = {}) => ({
    id, helper: { program: id, script: 'x', proves: [], note: 'You have a read-only shell.', settings: () => ({ model: 'm-1', effort: 'high' }), command: (p: any) => ({ args: ['read'], input: p.input }), readEvent, ...extra },
  });
  const registry = (adapter: any) => ({ ...plainHost, currentHost: () => id, host: () => adapter, adapters: [CL.clientFor('claude'), adapter], clientFor: (x: unknown) => (x === id ? adapter : CL.clientFor(x)) });
  const transport = (row: object) => (t: any) => ({ start: async () => t.onEvent(row), stop: () => {}, finish: async () => ({ code: 0 }) });
  const good = { finished: true, success: true, text: 'FINDINGS H=0 M=0 L=0' };

  it('no Claude Code program is looked for, and the review files are counted', async () => {
    const { folder, prompts } = review();
    const looked: string[] = [];
    const s = starter();
    const clients = registry(own());
    const deps = { ...s.deps, clients, findProgram: (p: string) => (looked.push(p), p === id ? PROGRAM : null) };
    const lines = (await record()).reviewerBlock('T1', prompts, new Set(), deps) as string[];
    expect(lines[0]).toContain(`REVIEWERS STARTED by Ravenseat (${id}, read only)`);
    expect(RS.startedBlock(lines)).toEqual(lines);
    expect(new Set(looked)).toEqual(new Set([id]));
    expect(s.started[0].run.input).toMatch(/You have a read-only shell\.$/);
    for (const x of s.started) expect((await RS.runHelper(x.file, { clients, transport: transport(good), program: PROGRAM })).outcome).toBe('done');
    expect((await gate(folder, ['reviewer', 'reviewer-security'])).result).toMatchObject({ missing: [], high: [] });
  });

  it('triage too', () => {
    const { folder } = review([]);
    const prompt = path.join(folder, 'triage-TK-1.md');
    fs.writeFileSync(prompt, 'the triage task\n');
    const s = starter();
    const lines = RS.triageLines([{ id: 'TK-1', role: 'triage', prompt }], { root: folder }, { ...s.deps, clients: registry(own()) }) as string[];
    expect(lines[0]).toContain(`(${id}, read only)`);
    expect(s.started[0].run.client).toBe(id);
  });

  it('without a reviewer of its own it says so, and starts no other client, though Claude Code is first in the registry', async () => {
    const { folder, prompts } = review(['reviewer']);
    const s = starter();
    const deps = { ...s.deps, clients: registry({ id }) };
    const lines = (await record()).reviewerBlock('T1', prompts, new Set(), deps) as string[];
    expect(lines[0]).toBe(`REVIEWERS NOT STARTED by Ravenseat (${id}, read only). No report comes until they are started again:`);
    expect(lines[1]).toBe(`  reviewer: NOT STARTED: ${id} has no reviewer that Ravenseat can start, and no other client is started in its place`);
    expect(RS.startedBlock(lines)).toEqual(lines);
    const triage = RS.triageLines([{ id: 'TK-1', role: 'triage', prompt: prompts[0].file }], { root: folder }, deps) as string[];
    expect(triage[1]).toBe(`  TK-1: NOT STARTED: ${id} has no triage helper that Ravenseat can start, and no other client is started in its place`);
    expect(s.started).toEqual([]);
    expect((await gate(folder, ['reviewer'])).result.missing).toHaveLength(1);
    // A report somebody saved by hand is kept: no run comes that would write a new one.
    const byHand = path.join(folder, `review-reviewer-${id}.md`);
    fs.writeFileSync(byHand, good.text);
    (await record()).reviewerBlock('T1', prompts, new Set(), deps);
    expect(fs.existsSync(byHand)).toBe(true);
  });

  it('an adapter that names no proofs is held to all of them, and its own reason is the outcome', async () => {
    const play1 = async (adapter: any, row: object) => {
      const { prompts } = review(['reviewer']);
      const s = starter();
      const clients = registry(adapter);
      (await record()).reviewerBlock('T1', prompts, new Set(), { ...s.deps, clients });
      return (await RS.runHelper(s.started[0].file, { clients, transport: transport(row), program: PROGRAM })).outcome;
    };
    expect(await play1(own({ proves: undefined }), good)).toBe('no-agent');
    expect(await play1(own({ proves: ['agent'] }), { ...good, agent: true })).toBe('done');
    expect(await play1(own(), { ...good, readOnly: false })).toBe('not-read-only');
    expect(await play1(own(), { finished: true, success: false, failure: 'not-signed-in' })).toBe('not-signed-in');
  });
});

describe('AGY-REVIEW-REST-1: reviewers on the real Antigravity adapter (no agy is started)', () => {
  const AGY = CL.clientFor('antigravity');
  const leads = { ...plainHost, currentHost: () => 'antigravity', host: () => AGY };
  const TOLD = '(antigravity, told to change nothing)';
  const LONG = `No FINDINGS line here. ${'x'.repeat(25_000)}`;
  const GOOD = 'FINDINGS H=0 M=0 L=0';
  const agyRows = (response: string) => [{ event: 'init', conversation_id: 'c-1', init: {} }, { event: 'result', result: { conversation_id: 'c-1', status: 'SUCCESS', response } }];
  const claudeRows = (row: object) => [init(agentRef('reviewer')), { ...OK, ...row }];

  async function receive(setting: object = {}, more: object = {}) {
    const r = review(['reviewer']);
    const lines = (await record()).reviewerBlock('T1', r.prompts, new Set(), { ...starter().deps, clients: leads, ...more }, { cfg: { clientRoutes: setting } }) as string[];
    return { ...r, lines, file: path.join(r.folder, 'reviewer-reviewer.run.json') };
  }
  /** Runs it with these rows per start of a client, and notes the prompt and the run file as each start saw them. */
  async function run(file: string, rows: object[][], more: object = {}) {
    const calls: { args: string; run: any }[] = [];
    const transport = (t: any) => ({
      start: async () => {
        calls.push({ args: t.args.join('\n'), run: JSON.parse(fs.readFileSync(file, 'utf8')) });
        for (const e of rows[calls.length - 1]) t.onEvent(e);
      },
      stop: () => {},
      finish: async () => ({ code: 0 }),
    });
    return { state: await RS.runHelper(file, { clients: leads, transport, program: PROGRAM, ...more }), calls };
  }

  it('acceptance 1: a second run over 24,000 characters gets the new input, in the run file its prompt names', async () => {
    const { file } = await receive();
    const { state, calls } = await run(file, [agyRows(LONG), agyRows(GOOD)]);
    expect(state.outcome).toBe('done');
    const [first, second] = calls;
    expect(second.args).toContain(`are in the JSON file ${file}`);
    expect(second.args).not.toContain(LONG);
    expect(second.run.input).toContain(LONG);
    expect(second.run.input).toContain('Do not review again');
    expect(first.run.instructions).toBeTruthy();
    expect({ ...second.run, input: '' }).toEqual({ ...first.run, input: '' }); // every other field stays
  });

  it('after a takeover the run file has the instructions and input of the client that runs, and the rest stays', async () => {
    const { file } = await receive({ review: 'claude' });
    const { state, calls } = await run(file, [claudeRows({ is_error: true, result: 'Not logged in' }), agyRows(GOOD)]);
    expect(state).toMatchObject({ outcome: 'done', client: 'antigravity', fell_back: 'not-signed-in' });
    const [first, second] = calls.map((c) => c.run);
    expect(first.instructions).toBeUndefined();
    expect(second).toEqual({ ...first, instructions: first.fallback.instructions, input: first.fallback.input });
    expect(second.input).toContain(AGY.helper.note);
  });

  it.each<[string, object, object[][], object]>([
    ['a second run', {}, [agyRows('FINDINGS H=1 M=0 L=0')], { kept: true }],
    ['a takeover', { review: 'claude' }, [claudeRows({ is_error: true, result: 'Not logged in' })], { kept: false }],
  ])('failure path: the run file cannot be written before %s: that run does not start, and the line says so', async (_name, setting, rows, { kept }: any) => {
    const { file, folder } = await receive(setting);
    const saveRun = () => {
      throw new Error('EPERM');
    };
    const { state, calls } = await run(file, rows, { saveRun });
    expect([state.outcome, calls.length]).toEqual(['no-new-task', 1]);
    const [item] = RS.helperItems(RS.helperRuns({ tasks: [{ id: 'T1', status: 'review', review_package: folder }] }, { clients: leads }), { cli: 'ravenseat' });
    expect(item.line).toContain('REVIEWER NOT DONE T1 reviewer: its next run was not started, since the new task could not be written to its run file');
    expect(fs.existsSync(path.join(folder, 'review-reviewer-antigravity.md'))).toBe(kept); // a first answer the queue can read stays
  });

  it('acceptance 2: the start line never says read only: prepared, not started, triage, routed there, or as the one that takes over', async () => {
    const prepared = (await receive()).lines;
    expect(prepared[0]).toContain(`REVIEWERS PREPARED by Ravenseat ${TOLD}`);
    const none = (await receive({}, { findProgram: () => null })).lines;
    expect(none[0]).toContain(`REVIEWERS NOT STARTED by Ravenseat ${TOLD}`);
    const { folder, prompts } = review(['reviewer']);
    const triage = RS.triageLines([{ id: 'TK-1', role: 'triage', prompt: prompts[0].file }], { root: folder }, { ...starter().deps, clients: leads }) as string[];
    expect(triage[0]).toContain(TOLD);
    const over = (await receive({ review: 'claude' })).lines;
    expect(over[0]).toContain('(claude, told to change nothing)');
    const routed = RS.reviewerLines([{ role: 'reviewer', prompt: prompts[0].file }], { id: 'T1', root: folder, cfg: { clientRoutes: { review: 'antigravity' } } }, { ...starter().deps, clients: CL }) as string[];
    expect(routed[0]).toContain(`REVIEWERS STARTED by Ravenseat ${TOLD}`);
    expect(RS.startedBlock(routed)).toEqual(routed);
    for (const lines of [prepared, none, triage, over, routed]) expect(lines.join('\n')).not.toMatch(/read only|NO SANDBOX/);
  });
});

describe('AGY-FOREGROUND-1: a host that ends all a command started when the command ends', () => {
  const host = { ...plainHost, host: () => ({ ...CL.clientFor('claude'), runsEndWithCommand: true }) };
  /** The runner's start in the command: the process says that it runs, with its own pid. */
  const comesUp = (started: any[], pid = 77) => (file: string, o: any) => {
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    started.push({ file, run, ...o });
    fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run, pid, outcome: 'running', started_at: new Date().toISOString() }));
    return { pid };
  };
  async function prepared(types = ['reviewer', 'reviewer-security']) {
    const r = review(types);
    const s = starter();
    const lines = (await record()).reviewerBlock('T1', r.prompts, new Set(), { ...s.deps, clients: host }) as string[];
    const task = { id: 'T1', status: 'review', review_package: r.folder };
    return { ...r, started: s.started, lines, task };
  }
  const run = (prompt: string, deps: object) => RS.runPrepared(prompt, { id: 'T1', kind: 'review' }, { clients: host, readyMs: 200, pollMs: 5, onStop: () => {}, ...deps });

  it('acceptance 2: receive starts nothing and prints one command per reviewer', async () => {
    const { lines, started, folder, task } = await prepared();
    expect(started).toEqual([]);
    expect(lines[0]).toMatch(/^REVIEWERS PREPARED by Ravenseat \(claude, read only\)\. Start every line below in the SAME turn, each as its own background command, then end your turn\./);
    expect(lines.slice(1, 3)).toEqual(['reviewer', 'reviewer-security'].map((x) => expect.stringMatching(new RegExp(`^ {2}\\S.* start T1 --run ${x} {2}# its report comes in `))));
    expect(lines.at(-1)).toContain('never an approval');
    // None of them counts as a review under way until its command runs.
    expect(RS.reviewRuns(task).map((x: any) => x.state)).toEqual(['prepared', 'prepared']);
    expect(RS.reviewStarted(task)).toBe(false);
    expect(fs.readdirSync(folder).some((f) => f.endsWith('.state.json'))).toBe(false);
  });

  it('acceptance 3: the command runs one reviewer to its end, and the same command again starts none', async () => {
    const { prompts, task } = await prepared(['reviewer']);
    const started: any[] = [];
    let polls = 0;
    const deps = {
      spawnRunner: comesUp(started),
      // The process lives for two looks, then has written its answer.
      isAlive: ({ pid }: any) => {
        if (pid !== 77) return true;
        polls += 1;
        if (polls === 3) fs.writeFileSync(started[0].run.state_file, JSON.stringify({ run: started[0].run.run, pid, outcome: 'done' }));
        return polls < 3;
      },
    };
    const first = await run(prompts[0].file, deps);
    expect(first).toEqual({ ok: true, line: 'REVIEWER DONE T1 reviewer: it answered.' });
    expect(started[0]).toMatchObject({ commandPid: process.pid, root: expect.any(String) });
    expect(RS.reviewStarted(task)).toBe(true);
    expect(await run(prompts[0].file, deps)).toEqual({ ok: true, line: 'T1 reviewer was started before, and has ended (it answered). Nothing new was started.' });
    expect(started).toHaveLength(1);
  });

  it('REVIEW-BLOCKED-1: the command says why a blocked reviewer did not review, not that the form was wrong', async () => {
    const { prompts, folder } = await prepared(['reviewer']);
    const started: any[] = [];
    const deps = {
      spawnRunner: comesUp(started),
      isAlive: ({ pid }: any) => {
        if (pid !== 77) return true;
        fs.writeFileSync(path.join(folder, 'review-reviewer-claude.md'), `REVIEW BLOCKED: no shell\n\n${BINDING}\n`);
        fs.writeFileSync(started[0].run.state_file, JSON.stringify({ run: started[0].run.run, pid, outcome: 'wrong-form', asked_again: 'x' }));
        return false;
      },
    };
    const why = 'it was asked twice, and it could not read the change (REVIEW BLOCKED: no shell)';
    expect(await run(prompts[0].file, deps)).toEqual({ ok: false, line: `REVIEWER NOT DONE T1 reviewer: ${why}.` });
    expect((await run(prompts[0].file, deps)).line).toContain(`has ended (${why})`);
  });

  it('the command told to end asks the run to stop in its stop file, waits for its end and says it is not done', async () => {
    const { prompts, folder } = await prepared(['reviewer']);
    const started: any[] = [];
    const stopFile = path.join(folder, 'reviewer-reviewer.stop.json');
    const r = await run(prompts[0].file, {
      spawnRunner: comesUp(started),
      onStop: (ask: () => void) => ask(),
      // The process ends when it sees the request.
      isAlive: ({ pid }: any) => {
        if (pid === 77 && fs.existsSync(stopFile)) fs.writeFileSync(started[0].run.state_file, JSON.stringify({ run: started[0].run.run, pid, outcome: 'stopped' }));
        return true;
      },
    });
    expect(r).toEqual({ ok: false, line: 'REVIEWER NOT DONE T1 reviewer: it was stopped.' });
    expect(fs.existsSync(stopFile)).toBe(true);
  });

  it('one whose process does not come up is said, and can be started again by a new receive', async () => {
    const { prompts, task } = await prepared(['reviewer']);
    const r = await run(prompts[0].file, { spawnRunner: () => ({ pid: 0 }), isAlive: () => true });
    expect(r).toEqual({ ok: false, line: 'REVIEWER NOT DONE T1 reviewer: its process did not start.' });
    expect(RS.reviewRuns(task)).toMatchObject([{ state: 'ended', outcome: 'runner-error' }]);
  });

  it('one that does not come up is ended while it runs; one that has exited is not, its number can be another program\'s', async () => {
    for (const [state, ended] of [
      [{ exitCode: null, signalCode: null }, [4242]],
      [{ exitCode: 1, signalCode: null }, []],
      [{ exitCode: null, signalCode: 'SIGTERM' }, []],
    ]) {
      const killed: number[] = [];
      const deps = { spawnRunner: () => ({ pid: 4242, ...(state as object) }), kill: (pid: number) => killed.push(pid) };
      const { prompts } = await prepared(['reviewer']);
      expect((await run(prompts[0].file, { ...deps, isAlive: () => true })).line).toContain('its process did not start');
      expect(killed, `the command, ${JSON.stringify(state)}`).toEqual(ended);

      killed.length = 0;
      const r = review(['reviewer']);
      const lines = (await record()).reviewerBlock('T1', r.prompts, new Set(), { ...starter().deps, ...deps }) as string[];
      expect(lines[1]).toBe('  reviewer: NOT STARTED: its process did not start');
      expect(killed, `receive, ${JSON.stringify(state)}`).toEqual(ended);
    }
  });

  it('nothing prepared: it says so', async () => {
    const { prompts } = review(['reviewer']);
    await expect(run(prompts[0].file, {})).rejects.toThrow('no reviewer or triage helper is prepared');
  });

  it('a stopped command stops the client: asked to in a file, and when the command itself is gone', async () => {
    for (const how of ['file', 'gone']) {
      const { prompts, folder } = await prepared(['reviewer']);
      const file = path.join(folder, 'reviewer-reviewer.run.json');
      if (how === 'file') fs.writeFileSync(path.join(folder, 'reviewer-reviewer.stop.json'), '{}');
      const more = how === 'gone' ? { commandPid: 78, isAlive: () => false } : {};
      const r = await play({ file }, { events: [init(agentRef('reviewer'))], hang: true }, 60_000, more);
      expect([r.state.outcome, r.stops]).toEqual(['stopped', 1]);
      expect(fs.existsSync(prompts[0].file.replace('reviewer-reviewer.md', 'review-reviewer-claude.md'))).toBe(false);
    }
  });

  it('the process gets the pid of its command as an argument, and stops when that command is gone', async () => {
    const { prompts, folder } = await prepared(['reviewer']);
    const file = path.join(folder, 'reviewer-reviewer.run.json');
    let argv: string[] = [];
    const spawn = (_program: string, args: string[]) => {
      argv = args;
      const p = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(p.state_file, JSON.stringify({ run: p.run, pid: 77, outcome: 'done' }));
      return { pid: 77, on() {}, unref() {} };
    };
    expect(await run(prompts[0].file, { spawn, isAlive: () => true })).toMatchObject({ ok: true });
    expect(argv.slice(1)).toEqual(['--run', file, String(process.pid)]);
    // What the process does with those arguments. Without the pid it would go on to its time limit.
    const main = (_file: string, o: object) => RS.main(argv.slice(1), o);
    const r = await play({ file }, { events: [init(agentRef('reviewer'))], hang: true }, 1500, { isAlive: ({ pid }: any) => pid !== process.pid }, main);
    expect([r.state.outcome, r.stops]).toEqual(['stopped', 1]);
    await expect(RS.main(['--other'])).rejects.toThrow('use --run <run file>');
  });

  it('triage: one command per helper, with the folder its prompt is in', () => {
    const { folder } = review([]);
    const prompt = path.join(folder, 'triage-TK-1.md');
    fs.writeFileSync(prompt, 'the triage task\n');
    const s = starter();
    const lines = RS.triageLines([{ id: 'TK-1', role: 'triage', prompt }], { root: folder }, { ...s.deps, clients: host }) as string[];
    expect(lines[0]).toMatch(/^TRIAGE PREPARED by Ravenseat /);
    expect(lines[1]).toContain(`start TK-1 --run triage --scratchpad "${folder}"  # its answer comes in `);
    expect(s.started).toEqual([]);
  });
});

describe('with a Claude Code host nothing changes', () => {
  it('receive prints the lines it always did, starts nothing and writes no file', async () => {
    const { reviewerBlock } = await record();
    const { folder, prompts } = review(['reviewer', 'my-helper']);
    const before = fs.readdirSync(folder);
    const { started, deps } = starter();
    const lines = reviewerBlock('T1', prompts, new Set(['my-helper']), { ...deps, clients: CL });
    expect(lines).toEqual([
      'Start these in the SAME turn:',
      expect.stringMatching(new RegExp(`^  subagent_type=${agentRef('reviewer')}( · model=\\w+)? · message: `)),
      expect.stringMatching(/^ {2}subagent_type=my-helper( · model=\w+)? · message: /),
    ]);
    for (const [i, p] of prompts.entries()) expect(lines[i + 1].endsWith(` · message: ${RI.reviewerMessage(p.file, BINDING)}`)).toBe(true);
    expect(started).toEqual([]);
    expect(fs.readdirSync(folder)).toEqual(before);
  });

  it('a host that cannot be one is refused as before', async () => {
    process.env.RAVENSEAT_HOST = 'no-such-client';
    const { reviewerBlock } = await record();
    expect(() => reviewerBlock('T1', review().prompts, new Set())).toThrow(/Unknown client "no-such-client"/);
  });
});

describe('ROUTE-HELPERS-1: a review or triage can run on another client than the host', () => {
  type Row = { finished: true; success: boolean; text?: string; failure?: string };
  const good = (text = 'FINDINGS H=0 M=0 L=0'): Row => ({ finished: true, success: true, text });
  const failed = (failure: string): Row => ({ finished: true, success: false, failure });
  /** A client whose settings, note and environment names are its own, so a mix of two shows. */
  const fake = (id: string) => ({
    id,
    helper: {
      program: id, script: 'x', proves: [], envPass: [`FAKE_${id}`], note: `The note of ${id}.`,
      settings: (x: any) => ({ model: x.model ?? `${id}-model`, effort: 'high', [`only_${id}`]: true }),
      command: (p: any) => ({ args: [id, p.model, ...Object.keys(p).filter((k) => k.startsWith('only_'))], input: p.input }),
      readEvent: (raw: any) => ({ log: {}, work: true, ...raw }),
    },
  });
  const codex = fake('codex');
  const other = fake('claude');
  const codexSeen = { adapters: [CL.clientFor('claude'), codex], clientFor: (x: unknown) => (x === 'codex' ? codex : CL.clientFor(x)) };
  /** Claude Code leads and starts its own agents; Codex leads and starts none. */
  const claudeLeads = { ...CL, ...codexSeen };
  const codexLeads = { ...plainHost, currentHost: () => 'codex', host: () => codex, adapters: [other, codex], clientFor: (x: unknown) => (x === 'codex' ? codex : other) };

  async function receive(clients: any, { types, setting, routes, installed = () => true }: { types?: string[]; setting?: object; routes?: object; installed?: (p: string) => boolean }) {
    const r = review(types);
    const s = starter();
    const deps = { ...s.deps, clients, findProgram: (p: string) => (installed(p) ? PROGRAM : null) };
    const lines = (await record()).reviewerBlock('T1', r.prompts, new Set(), deps, { routes, cfg: { clientRoutes: setting } }) as string[];
    return { ...r, started: s.started, lines };
  }
  /** The detached half: each client answers with its own row. */
  async function run(x: any, clients: any, rows: Record<string, Row | Row[]>, more: object = {}) {
    const calls: { args: string[]; input: string; env: Record<string, string> }[] = [];
    const next = (id: string) => (Array.isArray(rows[id]) ? (rows[id] as Row[]).shift() : rows[id]);
    const transport = (t: any) => ({
      start: async ({ input }: any) => {
        calls.push({ args: t.args, input, env: t.env });
        const row = next(t.args[0]);
        if (row?.failure === 'failed-start') throw new Error('ENOENT'); // a program that does not start sends no row
        t.onEvent(row);
      },
      stop: () => {},
      finish: async () => ({ code: 0 }),
    });
    return { state: await RS.runHelper(x.file, { clients, transport, program: PROGRAM, ...more }), calls };
  }
  const wait = (folder: string, clients: any) =>
    RS.helperItems(RS.helperRuns({ tasks: [{ id: 'T1', status: 'review', review_package: folder }] }, { isAlive: () => true, clients }), { cli: 'ravenseat' }).map((x: any) => x.line) as string[];
  const hostLine = (r: { prompts: any[] }, i = 0) => CL.sameTurnLines([], [{ role: r.prompts[i].type, prompt: r.prompts[i].file, message: RI.reviewerMessage(r.prompts[i].file, BINDING) }])[1] as string;
  const lift = (lines: string[]) =>
    (require(`${LIB}/autonomy.js`) as any).liftReceiveLines([...lines, 'Merge (after an approved review, from Bash): ravenseat merge T1  (by hand: x)'].join('\n'), 'T1'); // eslint-disable-line @typescript-eslint/no-require-imports

  it('acceptance 1: with Claude Code leading, one reviewer type runs on Codex, and its answer counts in receive and merge', async () => {
    const r = await receive(claudeLeads, { setting: { 'reviewer-security': 'codex' } });
    const report = path.join(r.folder, 'review-reviewer-security-codex.md');
    expect(r.started.map((s) => [s.run.client, s.run.role])).toEqual([['codex', 'reviewer-security']]);
    expect(r.lines).toEqual([
      expect.stringMatching(/^REVIEWERS STARTED by Ravenseat \(codex, read only\)\. /),
      `  reviewer-security: its report comes in ${report}`,
      expect.stringMatching(/^A reviewer without its report file has NOT reviewed: /),
      'Start these in the SAME turn:',
      hostLine(r),
    ]);
    // An automatic receive shows the whole block, not only the agents the host starts.
    expect(lift(r.lines).reviewers).toEqual(r.lines);
    await run(r.started[0], claudeLeads, { codex: good('FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ src/a.js:3 | No check; add one.') });
    const g = await gate(r.folder, ['reviewer', 'reviewer-security'], claudeLeads);
    expect(g.reports).toMatchObject([{ type: 'reviewer-security', client: 'codex', bound: { sha: SHA, round: 1 } }]);
    expect(g.result).toMatchObject({ missing: ['reviewer'], high: [{ type: 'reviewer-security', H: 1 }] });
    expect(await g.stop({})).toMatch(/^the review gate is not met/);
  });

  it('acceptance 2: with Codex leading, one reviewer type runs on Claude Code as a command, and its answer counts', async () => {
    const r = await receive(codexLeads, { setting: { reviewer: { client: 'claude', model: 'opus' } } });
    expect(r.started.map((s) => [s.run.client, s.run.role, s.run.model])).toEqual([['claude', 'reviewer', 'opus'], ['codex', 'reviewer-security', 'codex-model']]);
    expect(r.lines[0]).toMatch(/^REVIEWERS STARTED by Ravenseat \(claude, codex, read only\)\. /);
    expect(RS.startedBlock(r.lines)).toEqual(r.lines);
    expect(lift(r.lines)).toMatchObject({ reviewers: r.lines, started: true });
    for (const x of r.started) await run(x, codexLeads, { claude: good(), codex: good() });
    const g = await gate(r.folder, ['reviewer', 'reviewer-security'], codexLeads);
    expect(g.reports.map((x: any) => x.client).sort()).toEqual(['claude', 'codex']);
    expect(g.result).toMatchObject({ missing: [], high: [] });
  });

  describe('ACP-CORE-1: a client that names its own transport, here one for an agent that speaks ACP', () => {
    const FIX = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients', 'acp');
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { acpLines } = require(`${LIB}/clients/acp/transport.js`) as any;
    const { readEvent } = require(`${LIB}/clients/acp/events.js`) as any;
    const { fakeChild } = require(path.join(FIX, 'fakeAgent.cjs')) as any;
    /* eslint-enable @typescript-eslint/no-require-imports */
    const say = (text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    const config = [{ id: 'model', type: 'select', category: 'model', currentValue: 'a/small', options: [{ value: 'a/small' }, { value: 'a/big' }] }];

    /** One review with Codex leading, on the client "claude" of these tests, which speaks ACP here. */
    async function acp(script: object | (() => object), session: object = {}, more: object = {}) {
      let child: any;
      const transport = (o: any) => acpLines({ ...o, platform: 'linux', closeMs: 5, spawn: () => (child = fakeChild(typeof script === 'function' ? script() : script)), killTree: () => child.die(null, 'SIGKILL') });
      const agent = { ...other, helper: { ...other.helper, transport, readEvent, command: (p: any) => ({ args: ['acp'], input: p.input, ...session }), ...more } };
      const clients = { ...codexLeads, adapters: [agent, codex], clientFor: (x: unknown) => (x === 'codex' ? codex : agent) };
      const r = await receive(clients, { types: ['reviewer'], setting: { review: 'claude' } });
      return { r, clients, state: await RS.runHelper(r.started[0].file, { clients, program: PROGRAM }), child };
    }

    it('acceptance 1 and 3: it ends as done with the review from its last message, and an edit it asked for is refused', async () => {
      const ask = { toolCall: { toolCallId: 't1', kind: 'edit' }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] };
      const { r, clients, state, child } = await acp({ config, turn: [say('FINDINGS H=9 M=0 L=0'), { ask }, { update: { sessionUpdate: 'tool_call', toolCallId: 't2' } }, say('FINDINGS H=0 M=0 L=0')] }, { model: 'a/big' });
      expect(state).toMatchObject({ outcome: 'done', model: 'a/big', session_id: 'fake-session' });
      expect(state).not.toHaveProperty('error_tail');
      expect(child.seen.at(-1).result).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
      expect((await gate(r.folder, ['reviewer'], clients)).result).toMatchObject({ missing: [], high: [] });
    });

    it('acceptance 2: a model it does not have: no prompt, and the wait line says where the reason is, never the reason', async () => {
      const { r, clients, state, child } = await acp({ config }, { model: 'a/none' });
      expect(state).toMatchObject({ outcome: 'unfinished', error_tail: expect.stringContaining('does not offer the model a/none') });
      expect(child.seen.map((m: any) => m.method)).not.toContain('session/prompt');
      const [line] = wait(r.folder, clients);
      expect(line).toContain(`${RS.OUTCOMES.unfinished} (its error text: error_tail in ${r.prompts[0].file.replace(/\.md$/, '.state.json')})`);
      expect(line).not.toContain('a/none');
    });

    it('the agent changes its model or effort in the middle: the review counts, and the state file and the wait line say so', async () => {
      const both = [...config, { id: 'effort', type: 'select', category: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] }];
      const update = { sessionUpdate: 'config_option_update', configOptions: [both[0], both[1]] };
      const { r, clients, state } = await acp({ config: both, turn: [{ update }, say('FINDINGS H=0 M=0 L=0')] }, { model: 'a/big', effort: 'high' });
      expect(state).toMatchObject({ outcome: 'done', model: 'a/small', effort: 'low', changed: [{ what: 'model', from: 'a/big', to: 'a/small' }, { what: 'effort', from: 'high', to: 'low' }] });
      expect(wait(r.folder, clients)[0]).toMatch(/^REVIEWER DONE T1 reviewer: .*\(the agent changed its model from a\/big to a\/small and its effort from high to low during the work\)\. Next: /);
    });

    it('a change in the first run is still said when only the form was asked for again', async () => {
      let turns = 0;
      const update = { sessionUpdate: 'config_option_update', configOptions: config };
      const first = { config, turn: [{ update }, say('No findings.')] };
      const { r, clients, state } = await acp(() => ((turns += 1) === 1 ? first : { config, turn: [say('FINDINGS H=0 M=0 L=0')] }), { model: 'a/big' });
      expect(turns).toBe(2);
      expect(state).toMatchObject({ outcome: 'done', model: 'a/big', first_run: { changed: [{ what: 'model', from: 'a/big', to: 'a/small' }] } });
      expect(state).not.toHaveProperty('changed');
      expect(wait(r.folder, clients)[0]).toContain('the agent changed its model from a/big to a/small during the work');
    });

    it('after a takeover the host runs with its own transport', async () => {
      const rows: string[] = [];
      const own = (t: any) => ({ start: async () => (rows.push(t.args[0]), t.onEvent(good())), stop: () => {}, finish: async () => ({ code: 0 }) });
      const before = (codex.helper as any).transport;
      (codex.helper as any).transport = own;
      try {
        const { state } = await acp({ needsAuth: true });
        expect(state).toMatchObject({ outcome: 'done', client: 'codex', fell_back: 'not-signed-in' });
        expect(rows).toEqual(['codex']);
      } finally {
        (codex.helper as any).transport = before;
      }
    });
  });

  it('acceptance 3: one task names another client for its reviews than the setting does, also the host itself', async () => {
    const away = await receive(claudeLeads, { types: ['reviewer'], setting: { review: 'claude' }, routes: { review: { client: 'codex', model: 'm-9' } } });
    expect(away.started.map((s) => [s.run.client, s.run.model])).toEqual([['codex', 'm-9']]);
    const home = await receive(claudeLeads, { types: ['reviewer'], setting: { review: 'codex' }, routes: { reviewer: 'claude' } });
    expect(home.started).toEqual([]);
    expect(home.lines).toEqual(['Start these in the SAME turn:', hostLine(home)]);
  });

  it('acceptance 4: with nothing set, every host starts its helpers as before', async () => {
    for (const setting of [undefined, {}]) {
      const own = await receive(claudeLeads, { setting });
      expect(own.started).toEqual([]);
      expect(own.lines).toEqual(['Start these in the SAME turn:', hostLine(own, 0), hostLine(own, 1)]);
      const plain = await receive(codexLeads, { setting });
      expect(plain.started.map((s) => s.run.client)).toEqual(['codex', 'codex']);
      expect(plain.started[0].run).not.toHaveProperty('fallback');
      expect(plain.lines[0]).toContain('(codex, read only)');
      // Out of quota, the host's own run is not done, and nobody else gets the code.
      const { state, calls } = await run(plain.started[0], codexLeads, { codex: failed('quota'), claude: good() });
      expect(state.outcome).toBe('quota');
      expect(calls).toHaveLength(1);
    }
  });

  const MISSING = 'codex is not installed (no codex to start on PATH), so it runs on claude instead';
  it('acceptance 5: a client that is not installed gives one plain line, and the review runs on the host', async () => {
    const own = await receive(claudeLeads, { types: ['reviewer'], setting: { review: 'codex' }, installed: () => false });
    expect(own.lines).toEqual([`ROUTE reviewer: ${MISSING}.`, 'Start these in the SAME turn:', hostLine(own)]);
    expect(own.started).toEqual([]);
    expect(lift(own.lines).reviewers).toEqual(own.lines);
    const plain = await receive(codexLeads, { types: ['reviewer'], setting: { review: 'claude' }, installed: (p) => p === 'codex' });
    expect(plain.started.map((s) => s.run.client)).toEqual(['codex']);
    expect(plain.lines[1]).toBe(`  reviewer: its report comes in ${path.join(plain.folder, 'review-reviewer-codex.md')} (claude is not installed (no claude to start on PATH), so it runs on codex instead)`);
    expect(RS.startedBlock(plain.lines)).toEqual(plain.lines);
  });

  it('a client whose process does not come up, or that has no reviewer, is the host\'s too', async () => {
    const r = review(['reviewer']);
    const go = (clients: any, says: () => boolean) =>
      RS.reviewerLines([{ role: 'reviewer', prompt: r.prompts[0].file }], { id: 'T1', root: r.folder, cfg: { clientRoutes: { review: 'codex' } } }, { ...starter(says).deps, clients }) as string[];
    expect(go(claudeLeads, () => false)[0]).toBe('ROUTE reviewer: the run on codex did not start, so it runs on claude instead.');
    const bare = { ...claudeLeads, clientFor: (x: unknown) => (x === 'codex' ? { id: 'codex' } : CL.clientFor(x)) };
    expect(go(bare, () => true)[0]).toBe('ROUTE reviewer: codex has no reviewer that Ravenseat can start, so it runs on claude instead.');
  });

  it('a client nobody knows gets nothing: one line, and the host reviews', async () => {
    const own = await receive(claudeLeads, { types: ['reviewer'], setting: { review: 'codexx' } });
    expect(own.lines[0]).toMatch(/^ROUTE reviewer: clientRoutes\.review names the unknown client "codexx" \(known: .*\), so it runs on claude instead\.$/);
    expect(own.lines).toHaveLength(3);
    expect(own.started).toEqual([]);
  });

  it('the host with a model of its own: its agents take one they know, and another gives one line', async () => {
    const known = await receive(claudeLeads, { types: ['reviewer'], setting: { review: { client: 'claude', model: 'haiku' } } });
    expect(known.lines[1]).toContain(' · model=haiku · ');
    expect(known.lines).toHaveLength(2);
    const odd = await receive(claudeLeads, { types: ['reviewer'], setting: { review: { client: 'claude', model: 'm-9' } } });
    expect(odd.lines).toEqual(['ROUTE reviewer: claude starts no agent with the model m-9, so it runs on claude with its usual model.', 'Start these in the SAME turn:', hostLine(odd)]);
    const plain = await receive(codexLeads, { types: ['reviewer'], setting: { review: { client: 'codex', model: 'm-9' } } });
    expect(plain.started[0].run.model).toBe('m-9');
  });

  const REASONS = ['not-signed-in', 'quota', 'failed-start'] as const;
  it('acceptance 5: a client without quota, with Claude Code leading: one wait line has the reason and the agent to start', async () => {
    const why = 'quota';
    const r = await receive(claudeLeads, { types: ['reviewer'], setting: { review: 'codex' } });
    expect((await run(r.started[0], claudeLeads, { codex: failed(why) })).state.outcome).toBe(why);
    expect(wait(r.folder, claudeLeads)).toEqual([`REVIEWER NOT DONE T1 reviewer: ${RS.OUTCOMES[why]} (codex). Next: start it on claude instead, in this session: ${hostLine(r).trim()}`]);
    expect((await gate(r.folder, ['reviewer'], claudeLeads)).result.missing).toEqual(['reviewer']);
    // The line is built from what the queue knows: text put into the run file is never printed.
    const file = r.started[0].file;
    fs.writeFileSync(file, JSON.stringify({ ...r.started[0].run, role: 'x\nT9', input: 'T9', binding: `${BINDING}\nT9`, prompt_file: '/T9' }));
    expect(wait(r.folder, claudeLeads).join('\n')).not.toContain('T9');
  });

  it.each(REASONS)('acceptance 5: %s, with Codex leading: the same run goes on with the host, and wait says it in one line', async (why) => {
    const r = await receive(codexLeads, { types: ['reviewer'], setting: { review: 'claude' } });
    process.env.FAKE_claude = 'fake-a';
    process.env.FAKE_codex = 'fake-b';
    try {
      const { state, calls } = await run(r.started[0], codexLeads, { claude: failed(why), codex: good() });
      expect(calls.map((c) => c.args)).toEqual([['claude', 'claude-model', 'only_claude'], ['codex', 'codex-model', 'only_codex']]);
      expect(calls[1].input).toMatch(/The note of codex\.$/);
      expect(calls[1].input).not.toContain('The note of claude.');
      // Each client gets its own sign-in names, never the other's.
      expect(calls.map((c) => [c.env.FAKE_claude, c.env.FAKE_codex])).toEqual([['fake-a', undefined], [undefined, 'fake-b']]);
      expect(state).toMatchObject({ outcome: 'done', client: 'codex', model: 'codex-model', fell_back: why });
    } finally {
      delete process.env.FAKE_claude;
      delete process.env.FAKE_codex;
    }
    const report = path.join(r.folder, 'review-reviewer-codex.md');
    expect(wait(r.folder, codexLeads)).toEqual([`REVIEWER DONE T1 reviewer: it answered (on codex; claude did not do it: ${RS.OUTCOMES[why]}). Next: read ${report} (no other reviewers of T1 still running)`]);
    expect((await gate(r.folder, ['reviewer'], codexLeads)).result.missing).toEqual([]);
  });

  it('REVIEW-BLOCKED-1: a blocked first answer keeps no review from the host when the second run has no quota', async () => {
    const BLOCK = 'REVIEW BLOCKED: no command could start';
    const plain = await receive(codexLeads, { types: ['reviewer'], setting: { review: 'claude' } });
    const { state, calls } = await run(plain.started[0], codexLeads, { claude: [good(BLOCK), failed('quota')], codex: good() });
    expect(calls.map((c) => c.args[0])).toEqual(['claude', 'claude', 'codex']);
    expect(state).toMatchObject({ outcome: 'done', client: 'codex', fell_back: 'quota' });
    expect((await gate(plain.folder, ['reviewer'], codexLeads)).result).toMatchObject({ missing: [], high: [] });
    const own = await receive(claudeLeads, { types: ['reviewer'], setting: { review: 'codex' } });
    await run(own.started[0], claudeLeads, { codex: [good(BLOCK), failed('quota')] });
    expect(wait(own.folder, claudeLeads)[0]).toContain(`Next: start it on claude instead, in this session: ${hostLine(own).trim()}`);
  });

  // The rows of a run of the real adapter that failed. The words are from the program (see clients/claude/index.js), not
  // from a recorded run.
  const SAID: [string, object, string][] = [
    ['not signed in', { result: 'Not logged in \u00b7 Please run /login' }, 'not-signed-in'],
    ['a sign-in that ended', { result: 'Login expired \u00b7 Please run /login' }, 'not-signed-in'],
    ['a sign-in that could not be renewed', { result: 'Failed to authenticate: OAuth session expired and could not be refreshed' }, 'not-signed-in'],
    ['a wrong key', { result: 'Invalid API key \u00b7 Fix external API key' }, 'not-signed-in'],
    ['the status only', { result: 'API Error', api_error_status: 401 }, 'not-signed-in'],
    ['the limit', { result: "You've hit your limit \u00b7 resets 3pm" }, 'quota'],
    ['the spend limit', { result: "You've hit your monthly spend limit \u00b7 /usage-credits to raise it" }, 'quota'],
    ['no credit', { result: 'Credit balance is too low' }, 'quota'],
    ['no credits, in errors', { result: undefined, subtype: 'error_during_execution', errors: ["You're out of usage credits. /model to switch models."] }, 'quota'],
  ];
  /** Codex leads, and the client the review is sent to is the real Claude Code adapter. */
  const realClaude = { ...codexLeads, adapters: [CL.clientFor('claude'), codex], clientFor: (x: unknown) => (x === 'codex' ? codex : CL.clientFor('claude')) };
  async function realRun(row: object, code = 1) {
    const r = await receive(realClaude, { types: ['reviewer'], setting: { review: 'claude' } });
    const calls: string[] = [];
    const transport = (t: any) => {
      const host = t.args[0] === 'codex';
      return {
        start: async () => {
          calls.push(host ? 'codex' : 'claude');
          for (const e of host ? [good()] : [init(agentRef('reviewer')), { type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } }, { ...OK, is_error: true, ...row }]) t.onEvent(e);
        },
        stop: () => {},
        finish: async () => ({ code: host ? 0 : code }),
      };
    };
    return { state: await RS.runHelper(r.started[0].file, { clients: realClaude, transport, program: PROGRAM }), calls };
  }

  it.each(SAID)('acceptance 5: Claude Code that says %s hands the review to the leading client, through its real adapter', async (_name, row, why) => {
    const { state, calls } = await realRun(row);
    expect(state).toMatchObject({ outcome: 'done', client: 'codex', fell_back: why });
    expect(calls).toEqual(['claude', 'codex']);
  });

  it.each([
    ['a busy API', { result: 'API Error: Server is temporarily limiting requests (not your usage limit)', api_error_status: 429 }],
    ['a full context', { result: 'Context limit reached \u00b7 /compact to continue' }],
    ['a budget', { result: undefined, subtype: 'error_max_budget_usd', errors: ['Budget limit reached ($5)'] }],
  ])('%s is neither, so it stays with its client', async (_name, row) => {
    const { state, calls } = await realRun(row);
    expect([state.outcome, calls]).toEqual(['crashed', ['claude']]);
  });

  it('a good answer that only writes about sign-in and limits is a good answer', async () => {
    const { state, calls } = await realRun({ is_error: false, result: "The text says Not logged in and You've hit your limit.\nFINDINGS H=0 M=0 L=0" }, 0);
    expect([state.outcome, state.client, calls]).toEqual(['done', 'claude', ['claude']]);
  });

  it('a run on another client is a started reviewer for the pulse, live or ended, though it has no time log row', async () => {
    const { pulseWake } = require(`${LIB}/pulseWake.js`) as any; // eslint-disable-line @typescript-eslint/no-require-imports
    const CO = require(`${LIB}/cutOff.js`) as any; // eslint-disable-line @typescript-eslint/no-require-imports
    const r = await receive(claudeLeads, { types: ['reviewer'], setting: { review: 'codex' } });
    const now = Date.now();
    const at = new Date(now - 30 * 60_000).toISOString();
    const task = (folder: string) => ({ id: 'T1', status: 'review', review_package: folder, review_reviewers: ['reviewer'], review_at: at, review_sha: SHA });
    const pulse = (folder: string) => pulseWake({ now, reviews: [{ id: 'T1', at, started: RS.reviewStarted(task(folder)) }] }).fresh.map((x: any) => x.line.split(':')[0]);
    const missing = (folder: string) => CO.cutOffItems({ tasks: [task(folder)] }, { mergeOf: () => null, reportsOf: () => [], rows: () => [], tipOf: () => SHA, exists: () => true, now });
    const state = (more: object) => fs.writeFileSync(r.started[0].run.state_file, JSON.stringify({ run: r.started[0].run.run, pid: process.pid, started_at: new Date().toISOString(), ...more }));
    state({ outcome: 'running' });
    expect(pulse(r.folder)).toEqual([]);
    expect(missing(r.folder)).toEqual([]);
    state({ outcome: 'crashed' });
    expect(pulse(r.folder)).toEqual([]);
    expect(missing(r.folder)).toHaveLength(1);
    const none = review(['reviewer']).folder; // no run was started here
    expect(pulse(none)).toEqual(['REVIEWERS T1']);
    expect(missing(none)).toHaveLength(1);
  });

  describe('ADV-VERIFY-1: the one helper that checks the findings of an adversarial review (startCheck, checkRun)', () => {
    const VERDICT = 'VERDICT 1 | false | L | none | src/a.js:3 | The caller checks it | None | drop: it is wrong';
    /** `usual`: the model otherModel names for a client. */
    function check(clients: any, { routes, onHost, usual = {}, installed = () => true, says }: { routes?: object; onHost?: boolean; usual?: Record<string, string>; installed?: (p: string) => boolean; says?: () => boolean } = {}) {
      const { folder } = review([]);
      const prompt = path.join(folder, 'findings-check.md');
      fs.writeFileSync(prompt, 'Check these.\n');
      const s = starter(says);
      const x = { role: 'reviewer-challenger', prompt, message: `Read ${prompt} and follow it.` };
      const r = RS.startCheck(x, { root: folder, cfg: { clientRoutes: routes }, onHost, otherModel: (c: string) => usual[c] ?? null }, { ...s.deps, clients, findProgram: (p: string) => (installed(p) ? PROGRAM : null) });
      const state = (o: object = {}) => RS.checkRun(prompt, { clients, isAlive: () => true, ...o });
      return { r, prompt, started: s.started, state };
    }

    it('with no route the leading client starts it as its own agent, read only, with another model when one is asked for', () => {
      const own = check(claudeLeads);
      expect(own.r).toEqual({ client: 'claude', line: expect.stringContaining(`subagent_type=${agentRef('reviewer-challenger')}`), notes: [] });
      expect(own.r.line).toContain(`Read ${own.prompt} and follow it.`);
      expect(own.r.line).not.toMatch(/\n/);
      expect(check(claudeLeads, { usual: { claude: 'sonnet' } }).r.line).toContain('model=sonnet');
      expect([own.started, own.state()]).toEqual([[], null]);
    });

    it('the route findings moves it, and only that route: a review route leaves it where it was', () => {
      const away = check(claudeLeads, { routes: { findings: 'codex' }, usual: { claude: 'sonnet' } });
      expect(away.r).toEqual({ client: 'codex', notes: [] });
      expect(away.started.map((s) => [s.run.client, s.run.role, s.run.model, s.run.review])).toEqual([['codex', 'reviewer-challenger', 'codex-model', false]]);
      expect(check(claudeLeads, { routes: { findings: 'codex' }, usual: { codex: 'm-2' } }).started[0].run.model).toBe('m-2');
      // A model the owner chose stands.
      expect(check(claudeLeads, { routes: { findings: { client: 'codex', model: 'm-9' } }, usual: { codex: 'm-2' } }).started[0].run.model).toBe('m-9');
      const other = check(claudeLeads, { routes: { review: 'codex', triage: 'codex' } });
      expect([other.r.client, other.started]).toEqual(['claude', []]);
    });

    it('a client that is not installed gives one line and the leader checks, with its own other model', () => {
      const { r, started } = check(claudeLeads, { routes: { findings: 'codex' }, usual: { claude: 'sonnet' }, installed: () => false });
      expect(started).toEqual([]);
      expect(r).toMatchObject({ client: 'claude', line: expect.stringContaining('model=sonnet') });
      expect(r.notes).toEqual([`ROUTE reviewer-challenger: ${MISSING}.`]);
      const back = check(claudeLeads, { routes: { findings: 'codex' }, onHost: true });
      expect([back.r.client, back.started, back.r.notes]).toEqual(['claude', [], []]);
    });

    it('with a leader that starts no agents Ravenseat runs it there; what cannot run says why', () => {
      const plain = check(codexLeads);
      expect(plain.r).toEqual({ client: 'codex', notes: [] });
      expect(plain.started).toHaveLength(1);
      expect(check(codexLeads, { installed: () => false }).r.why).toMatch(/^codex: codex is not installed/);
      expect(check(codexLeads, { says: () => false }).r.why).toBe('codex: its process did not start');
      const ends = { ...codexLeads, host: () => ({ ...codex, runsEndWithCommand: true }) };
      const inCommand = check(ends);
      expect([inCommand.r, inCommand.started]).toEqual([{ why: 'codex cannot leave a helper running' }, []]);
      const nobody = { ...claudeLeads, host: () => { throw new Error('none'); } };
      expect(check(nobody).r).toEqual({ why: 'no client leads the queue here' });
    });

    it('its run is live, then its answer is read; one that is gone or crashed has none', async () => {
      const c = check(claudeLeads, { routes: { findings: 'codex' } });
      expect(c.state()).toMatchObject({ state: 'live', client: 'codex', text: null, hostTakesOver: false });
      expect(c.state({ isAlive: () => false })).toMatchObject({ state: 'ended', text: null, hostTakesOver: false });
      await run(c.started[0], claudeLeads, { codex: good(VERDICT) });
      const done = c.state();
      expect(done).toMatchObject({ state: 'ended', client: 'codex', hostTakesOver: false });
      expect(done.text.trim()).toBe(VERDICT);
      const crashed = check(claudeLeads, { routes: { findings: 'codex' } });
      await run(crashed.started[0], claudeLeads, { codex: failed('other') });
      expect(crashed.state()).toMatchObject({ state: 'ended', text: null, hostTakesOver: false });
    });

    it('a client without quota: a leader with agents of its own takes over, one without has gone on in the same run', async () => {
      const why = 'quota';
      const c = check(claudeLeads, { routes: { findings: 'codex' } });
      await run(c.started[0], claudeLeads, { codex: failed(why) });
      expect(c.state()).toMatchObject({ state: 'ended', client: 'codex', why: RS.OUTCOMES[why], text: null, hostTakesOver: true });
      const plain = check(codexLeads, { routes: { findings: 'claude' } });
      await run(plain.started[0], codexLeads, { claude: failed(why), codex: good(VERDICT) });
      expect(plain.state()).toMatchObject({ state: 'ended', client: 'codex', text: expect.stringContaining(VERDICT), hostTakesOver: false });
    });
  });

  it('when the host cannot either it ends there, and a run that fails for another reason stays with its client', async () => {
    const both = await receive(codexLeads, { types: ['reviewer'], setting: { review: 'claude' } });
    const { state, calls } = await run(both.started[0], codexLeads, { claude: failed('quota'), codex: failed('not-signed-in') });
    expect([state.outcome, calls.length]).toEqual(['not-signed-in', 2]);
    expect(wait(both.folder, codexLeads)[0]).toContain('ravenseat receive T1 starts them all again');
    const one = await receive(codexLeads, { types: ['reviewer'], setting: { review: 'claude' } });
    const r = await run(one.started[0], codexLeads, { claude: good(' '), codex: good() });
    expect([r.state.outcome, r.calls.length]).toEqual(['no-report', 1]);
  });

  it('CODEX-QUOTA-PAUSE-1 acceptance 1 and 2: a reviewer at the usage limit pauses the queue only when it ran on the client that leads', async () => {
    const UL = require(`${LIB}/usageLimit.js`) as any; // eslint-disable-line @typescript-eslint/no-require-imports
    const reset = Date.now() + 5 * 3600_000;
    const until = new Date(reset).toISOString();
    const limit = { ...failed('quota'), error: "You've hit your usage limit." };
    const go = async (leads: any, setting: object, rows: Record<string, Row>) => {
      const r = await receive(leads, { types: ['reviewer'], setting });
      const asked: string[] = [];
      const quota = async (client: string) => (asked.push(client), { windows: [{ minutes: 300, used: 100, resetsAt: reset }] });
      const onQuota = (x: object) => UL.pauseAfterRun(x, { folder: r.folder, cfg: {}, host: leads.currentHost(), quota });
      const { state } = await run(r.started[0], leads, rows, { onQuota });
      const items = (now?: number) => RS.helperItems(RS.helperRuns({ tasks: [{ id: 'T1', status: 'review', review_package: r.folder }] }, { clients: leads }), { cli: 'ravenseat', now });
      return { state, asked, items, rec: UL.read(r.folder) };
    };
    // Claude's run fails first and hands over to the host, whose own limit is the one that counts.
    const led = await go(codexLeads, { review: 'claude' }, { claude: limit as Row, codex: limit as Row });
    expect(led.asked).toEqual(['codex']);
    expect(led.state).toMatchObject({ outcome: 'quota', client: 'codex', limit_until: until });
    expect(led.rec).toMatchObject({ until, type: 'five_hour', source: 'client' });
    expect(led.items()[0].line).toContain(` Next: wait until ${UL.whenText({ until })}, when the usage limit resets`);
    const later = led.items(reset + 1)[0];
    expect([later.key, later.line.includes('wait until')]).toEqual([`${led.items()[0].key} reset`, false]);

    const worker = await go({ ...claudeLeads, currentHost: () => 'claude' }, { reviewer: 'codex' }, { codex: limit as Row });
    expect([worker.state.outcome, worker.asked, worker.rec]).toEqual(['quota', [], null]);
    expect(worker.items()[0].line).toContain('start it on claude instead');
  });

  it.each([
    ['nothing in its first answer can be read: the host reviews', 'No findings.', 'done', 3, ['review-reviewer-codex.md']],
    ['its first answer has a finding: that one stays the report', 'FINDINGS H=1 M=0 L=0', 'quota', 2, ['review-reviewer-claude.md']],
  ])('quota that ends between the two answers of a client, and %s', async (_name, first, outcome, calls, reports) => {
    const r = await receive(codexLeads, { types: ['reviewer'], setting: { review: 'claude' } });
    const x = await run(r.started[0], codexLeads, { claude: [good(first), failed('quota')], codex: good() });
    expect([x.state.outcome, x.calls.length]).toEqual([outcome, calls]);
    expect(fs.readdirSync(r.folder).filter((n) => n.startsWith('review-'))).toEqual(reports);
  });

  it('a run that is replaced while the first client fails is not handed over', async () => {
    const r = await receive(codexLeads, { types: ['reviewer'], setting: { review: 'claude' } });
    fs.rmSync(r.started[0].run.state_file);
    const calls: string[] = [];
    const transport = (t: any) => ({
      start: async () => (calls.push(t.args[0]), fs.writeFileSync(r.started[0].file, JSON.stringify({ run: 'a newer one' })), t.onEvent(failed('quota'))),
      stop: () => {},
      finish: async () => ({ code: 0 }),
    });
    await RS.runHelper(r.started[0].file, { clients: codexLeads, transport, program: PROGRAM });
    expect(calls).toEqual(['claude']);
  });

  it('triage: the setting and the task route it, and a client without quota gives the host\'s own start line with the same request', async () => {
    const { writeTriageSteps } = (await import('../../../../plugin/scripts/orchestrator/cli/triage.mjs')) as any;
    const { folder } = review([]);
    const task = { id: 'TK-1', title: 'A task', status: 'waiting', mission: 'Change it.', added_at: '2026-12-24T10:00:00.000Z', triage_asked: '2026-12-24T10:00:00.000Z', client_routes: { triage: 'codex' } };
    const { agents } = writeTriageSteps({ tasks: [task] }, [{ id: 'TK-1', reason: 'new', zones: [] }], { scratch: folder, head: SHA });
    const s = starter();
    const go = (list: object[], cfg: object) => RS.triageLines(list, { root: folder, cfg }, { ...s.deps, clients: claudeLeads }) as string[] | null;
    expect(go([{ ...agents[0], routes: undefined }], {})).toBeNull();
    expect(go([{ ...agents[0], routes: undefined }], { clientRoutes: { triage: 'codex' } })![0]).toContain('(codex, read only)');
    expect(go(agents, { clientRoutes: { triage: 'claude' } })![0]).toContain('(codex, read only)');
    await run(s.started.at(-1), claudeLeads, { codex: failed('quota') });
    const items = RS.helperItems(RS.helperRuns({ tasks: [task] }, { scratch: folder, clients: claudeLeads }), { cli: 'ravenseat', scratch: folder });
    expect(items.map((x: any) => x.line)).toEqual([`TRIAGE NOT DONE TK-1: ${RS.OUTCOMES.quota} (codex). Next: start it on claude instead, in this session: ${CL.sameTurnLines([], agents)[1].trim()}`]);
  });
});

describe('the triage helper of `ravenseat triage <id> --prompt`', () => {
  it('is started too; its answer goes in a file, and an empty one leaves none', async () => {
    const { folder } = review([]);
    const prompt = path.join(folder, 'triage-TK-1.md');
    fs.writeFileSync(prompt, 'the triage task\n');
    const agents = [{ id: 'TK-1', role: 'triage', prompt, message: 'You are the triage helper.' }];
    const go = () => {
      const s = starter();
      return { lines: RS.triageLines(agents, { root: folder }, s.deps) as string[], run: s.started[0] };
    };
    const answer = path.join(folder, 'triage-TK-1.answer.md');
    const first = go();
    expect(first.lines[1]).toBe(`  TK-1: its answer comes in ${answer}`);
    await play(first.run, { events: [init(agentRef('triage')), { ...OK, result: 'TRIAGE ready' }] });
    expect(fs.readFileSync(answer, 'utf8')).toBe('TRIAGE ready\n');
    await play(go().run, { events: [init(agentRef('triage')), { ...OK, result: '' }] });
    expect(fs.existsSync(answer)).toBe(false);
    expect(RS.triageLines(agents, { root: folder }, { clients: CL })).toBeNull();
  });

  it('HOST-REV-2: fill starts them too, also when no track starts; a Claude Code host gets the lines it always did', async () => {
    const { fillStartLines, staggeredStartLines } = await import('../../../../plugin/scripts/orchestrator/cli/run.mjs') as any;
    const { folder } = review([]);
    const agents = ['TK-1', 'TK-2', 'TK-3', 'TK-4', 'TK-5'].map((id) => {
      const prompt = path.join(folder, `triage-${id}.md`);
      fs.writeFileSync(prompt, 'the triage task\n');
      return { id, role: 'triage', prompt, message: `You are the triage helper for ${id}.` };
    });
    const two = agents.slice(0, 2);
    for (const size of [undefined, Infinity]) {
      const s = starter();
      const lines = fillStartLines([], two, { size, deps: s.deps }) as string[];
      expect(s.started.map((x) => x.run.input)).toEqual([expect.stringContaining('helper for TK-1'), expect.stringContaining('helper for TK-2')]);
      expect(lines[0]).toMatch(/^TRIAGE STARTED by Ravenseat \(claude, read only\)/);
      expect(lines.join('\n')).not.toMatch(/subagent_type=|SAME turn/);
    }
    const s = starter();
    const deps = { ...s.deps, clients: CL };
    expect(fillStartLines([], agents, { deps })).toEqual(staggeredStartLines([], agents));
    expect(fillStartLines([], agents, { size: Infinity, deps })).toEqual(CL.sameTurnLines([], agents));
    expect(fillStartLines([], [], { deps: s.deps })).toEqual(CL.sameTurnLines([], []));
    expect(s.started).toEqual([]);
  });
});

describe('HOST-REV-2: what ravenseat wait says about the runs', () => {
  const wait = (queue: object, o: object = {}) => {
    const runs = RS.helperRuns(queue, { isAlive: () => true, ...o });
    return { runs, items: RS.helperItems(runs, { cli: 'ravenseat', scratch: '/s' }) as { id: string; key: string; line: string }[] };
  };
  const inReview = (folder: string, more: object = {}) => ({ tasks: [{ id: 'T1', status: 'review', review_package: folder, ...more }] });

  it('each reviewer that ended, done or not, with its next step; one that runs is not said', async () => {
    const { folder, started } = await start();
    const [good, bad] = started;
    await play(good, { events: [init(good.run.agent), OK] });
    const first = wait(inReview(folder));
    // The fake start wrote a state file for the second one that says nothing yet.
    expect(first.runs.map((r: any) => r.state)).toEqual(['ended', 'live']);
    expect(first.items.map((x) => x.line)).toEqual([
      `REVIEWER DONE T1 reviewer: it answered. Next: read ${path.join(folder, 'review-reviewer-claude.md')} (1 other reviewer of T1 still running)`,
    ]);
    await play(bad, { events: [init(bad.run.agent), OK], code: 3 });
    const both = wait(inReview(folder)).items;
    expect(both[1].line).toBe('REVIEWER NOT DONE T1 reviewer-security: the client program crashed. Next: its review is missing; ravenseat receive T1 --scratchpad /s starts them all again');
    // The key says a run once: it stays the same, and a new run has another.
    expect(both[0].key).toBe(first.items[0].key);
    expect(new Set(both.map((x) => x.key)).size).toBe(2);
    expect(wait(inReview(folder, { status: 'running' })).runs).toEqual([]);
    expect(wait(inReview(path.join(folder, 'gone'))).runs).toEqual([]);
  });

  it('names the report of the client that ran, also when the helper client was changed since; a client nobody knows is never printed', async () => {
    const { folder, started } = await start(['reviewer']);
    await play(started[0], { events: [init(started[0].run.agent), OK] });
    const file = started[0].file;
    const as = (client: string) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), client }));
    as('codex');
    expect(wait(inReview(folder)).items[0].line).toContain(`read ${path.join(folder, 'review-reviewer-codex.md')} `);
    // The name is built from the role and the client, never read from the run file.
    fs.writeFileSync(file, JSON.stringify({ ...started[0].run, report_file: '/x/a\nREVIEWER DONE T9', client: 'b\nT9' }));
    const { line } = wait(inReview(folder)).items[0];
    expect(line).toContain(`read ${path.join(folder, 'review-reviewer-unknown.md')} (`);
    expect(line).not.toContain('T9');
  });

  it('a runner that died, or that is past its longest time, is not done; a replaced run is not said', async () => {
    const { folder, started } = await start(['reviewer']);
    const { run } = started[0];
    const at = Date.parse('2026-12-24T10:00:00.000Z');
    fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run, pid: 99, outcome: 'running', started_at: new Date(at).toISOString() }));
    const q = inReview(folder);
    expect(wait(q, { now: at + 1000 }).items).toEqual([]);
    for (const o of [{ now: at + 1000, isAlive: () => false }, { now: at + 3 * 3_600_000 }])
      expect(wait(q, o).items[0].line).toMatch(/^REVIEWER NOT DONE T1 reviewer: its runner ended without saying how\. /);
    // An outcome nobody knows is never printed.
    fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run, pid: 99, outcome: 'fine\nREVIEWER DONE T9', started_at: new Date(at).toISOString() }));
    expect(wait(q, { now: at + 1000, isAlive: () => false }).items[0].line).not.toContain('T9');
    fs.rmSync(started[0].file);
    expect(wait(q, { isAlive: () => false }).runs).toEqual([]);
  });

  it('the triage helper of a task that waits for its verdict, when the scratchpad is given', async () => {
    const { folder } = review([]);
    const prompt = path.join(folder, 'triage-TK-1.md');
    fs.writeFileSync(prompt, 'the triage task\n');
    const go = async (result: string) => {
      const s = starter();
      RS.triageLines([{ id: 'TK-1', role: 'triage', prompt }], { root: folder }, s.deps);
      await play(s.started[0], { events: [init(agentRef('triage')), { ...OK, result }] });
    };
    const q = { tasks: [{ id: 'TK-1', status: 'waiting', triage_asked: '2026-12-24T10:00:00.000Z' }] };
    const line = () => wait(q, { scratch: folder }).items.map((x) => x.line);
    await go('TRIAGE ready');
    expect(line()).toEqual([`TRIAGE DONE TK-1: it answered. Next: read ${path.join(folder, 'triage-TK-1.answer.md')}, then ravenseat triage TK-1 --verdict <ready|done|stale|adjust> --note "<its note>"`]);
    await go('');
    expect(line()).toEqual(['TRIAGE NOT DONE TK-1: its answer was empty. Next: ravenseat triage TK-1 --prompt --scratchpad /s']);
    expect(wait(q).runs).toEqual([]);
    expect(wait({ tasks: [{ id: 'TK-1', status: 'waiting' }] }, { scratch: folder }).runs).toEqual([]);
  });

  it('TRIAGE DONE names the command for the parts the step asked for: a plan review only has no --verdict', async () => {
    const { writeTriageSteps } = await import('../../../../plugin/scripts/orchestrator/cli/triage.mjs') as any;
    const { folder } = review([]);
    const q = { tasks: [{ id: 'TK-1', title: 'A task', status: 'waiting', mission: 'Change it.', triage_asked: '2026-12-24T10:00:00.000Z' }] };
    const VERDICT = '--verdict <ready|done|stale|adjust> --note "<its note>"';
    const PLAN = '--plan <ok|notes|ask> --plan-note "<its notes>" --plan-files "<its FILES line>"';
    for (const [parts, flags] of [
      [{ triage: false, plan: true }, PLAN],
      [{ triage: true, plan: true }, `${VERDICT} ${PLAN}`],
      [{ triage: true, plan: false }, VERDICT],
      [{ plan: false }, VERDICT], // `triage <id> --prompt` gives no triage field
    ] as const) {
      const s = starter();
      const { agents } = writeTriageSteps(q, [{ id: 'TK-1', reason: 'new', zones: [], ...parts }], { scratch: folder, head: SHA });
      RS.triageLines(agents, { root: folder }, s.deps);
      await play(s.started[0], { events: [init(agentRef('triage')), { ...OK, result: 'the answer' }] });
      expect(wait(q, { scratch: folder }).items[0].line.split(', then ')[1], JSON.stringify(parts)).toBe(`ravenseat triage TK-1 ${flags}`);
    }
  });
});
