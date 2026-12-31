// taskTypeReviewName.test.ts: a review step with a name, so one role runs twice (TYPE-REVIEW-NAME-1). No process and no model
// call: the start of a run is a fake. That nothing changes without a type is taskTypesGolden.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const TT = require(`${LIB}/taskTypes.js`) as any;
const RI = require(`${LIB}/reviewItems.js`) as any;
const RS = require(`${LIB}/reviewerStart.js`) as any;
const CO = require(`${LIB}/cutOff.js`) as any;
const RH = require(`${LIB}/logic/reviewHold.js`) as any;
const QC = require(`${LIB}/queueConfig.js`) as any;
const CL = require(`${LIB}/clients/index.js`) as any;
const L = require(`${LIB}/queueLogic.js`) as any;
const HELP = require(`${LIB}/queueHelpers.js`) as any;
const record = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receiveRecord.mjs') as Promise<any>;

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const TIP = 'a'.repeat(40);
const CLIENTS = ['codex', 'antigravity', 'opencode'];
const CLEAN = 'FINDINGS H=0 M=0 L=0';
const HIGH = 'FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round other @ lib/a.ts:1 | the total is wrong';
/** The name holds a role and a client on purpose. */
const SECOND = 'second-reviewer-codex';
const TWICE = [{ role: 'reviewer' }, { role: 'reviewer', name: SECOND, client: 'codex', model: 'm-1' }];

const cfgOf = (reviews: unknown, more: object = {}) => QC.merge(QC.STANDARD, { taskTypes: { site: { base: 'D', reviews } }, ...more });
/** The reviewers of a delivery and the task as receive leaves it. */
function receive(reviews: unknown) {
  const [typed, notes]: [any, string[]] = [{}, []];
  const rows: any[] = HELP.reviewersForTask({ id: 'T-1', class: 'D', type: 'site' }, { config: cfgOf(reviews), queue: {}, changedPaths: ['src/a.ts'], round: 1, typed, notes });
  const o: any = {
    id: 'T-1', class: 'D', type: 'site', status: 'review', resumed: [], review_items: [], review_sha: TIP, review_at: '2026-12-15T10:00:00.000Z',
    review_package: '/rev', review_reviewers: rows.map(RI.reviewerName),
  };
  RI.noteSteps(o, 1, typed, rows, { sha: TIP });
  return { rows, notes, o };
}
const binding = (row: any) => RI.bindingLine({ sha: TIP, round: 1, ...(row.name ? { step: row.name, role: row.type } : {}) });
const NAMED = binding({ type: 'reviewer', name: SECOND });
const PLAIN = binding({ type: 'reviewer' });
const TIME = '2026-12-15T10:05:00.000Z';
const fromFile = (name: string, line: string, answer = CLEAN, chosen = ['reviewer', SECOND]) => RI.fileReportsOf([{ name, text: `${line}\n${answer}`, time: TIME }], chosen, L, { clients: CLIENTS });
const logic = { ...L, REVIEWER_TYPES: ['reviewer', 'reviewer-gap'], reportFindings: L.reportFindings, lastAnswer: (t: string) => t.split('||')[1], firstUserMessage: (t: string) => t.split('||')[0] };
const fromAgent = (type: string, line: string, answer = CLEAN) => RI.reportsOf([{ type, row: { time: TIME }, text: `${line}||${answer}` }], ['reviewer', SECOND], logic);
const gate = (o: object, reports: object[]) => RI.mergeGate(o, { tip: TIP, reports });

describe('one role twice, on two clients', () => {
  it('is two reviewers, each with its own client, and the merge waits for both', () => {
    const { rows, notes, o } = receive(TWICE);
    expect(notes).toEqual([]);
    expect(rows).toMatchObject([{ type: 'reviewer' }, { type: 'reviewer', name: SECOND, client: 'codex', model: 'm-1' }]);
    expect(rows[0]).not.toHaveProperty('name');
    expect(o.review_reviewers).toEqual(['reviewer', SECOND]);

    const first = fromAgent('reviewer', PLAIN);
    const second = fromFile(`review-${SECOND}-codex.md`, NAMED);
    expect(gate(o, []).missing).toEqual(['reviewer', SECOND]);
    expect(gate(o, first).missing).toEqual([SECOND]);
    expect(gate(o, second).missing).toEqual(['reviewer']);
    expect(gate(o, [...first, ...second])).toMatchObject({ missing: [], high: [], stale: null });
  });

  it('their findings have different ids, and a HIGH of either stops the merge', () => {
    const { o } = receive(TWICE);
    const reports = [...fromAgent('reviewer', PLAIN, HIGH), ...fromFile(`review-${SECOND}-codex.md`, NAMED, HIGH.replace('total', 'name'))];
    const items = reports.reduce((all, r) => RI.mergeItems(all, RI.reportItems(o, r), { now: TIME }).items, [] as any[]);
    const keys = items.flatMap((x: any) => [x.key, ...(x.also ?? [])]);
    expect(keys).toEqual(expect.arrayContaining(['reviewer#1:H1', `${SECOND}#1:codex-H1`]));
    expect(gate(o, reports).high.map((h: any) => h.type)).toEqual(['reviewer', SECOND]);
  });

  it('one that does not block is not waited for, and the other still is', () => {
    const { o } = receive([TWICE[0], { ...TWICE[1], blocks: false }]);
    expect(o.review_steps[0].quiet).toEqual([SECOND]);
    expect(gate(o, []).missing).toEqual(['reviewer']);
  });

  it("the light reviewer as a named step is waited for like any other", () => {
    const { o } = receive([{ role: 'reviewer-light', name: 'quick-look' }]);
    expect(gate(o, []).missing).toEqual(['quick-look']);
  });

  it('both on agents of the host: the first message tells whose answer it is, and no other role can give it', () => {
    const { o } = receive(TWICE);
    expect(fromAgent('reviewer', NAMED)).toMatchObject([{ type: SECOND, bound: { step: SECOND, role: 'reviewer' } }]);
    expect(gate(o, fromAgent('reviewer', NAMED)).missing).toEqual(['reviewer']);
    expect(gate(o, fromAgent('reviewer-gap', NAMED)).missing).toEqual(['reviewer', SECOND]);
  });
});

describe('a report without a name is read as before', () => {
  it('the binding, the file name and the row of a step without one have nothing new', () => {
    expect(PLAIN).toBe(`Review binding: commit ${TIP}, review round 1 (ravenseat counts your report for this commit and round only; nothing to do for you).`);
    expect(RI.bindingOf(PLAIN)).toStrictEqual({ sha: TIP, round: 1 });
    expect(fromFile('review-reviewer-security-codex.md', PLAIN, CLEAN, ['reviewer-security'])).toMatchObject([{ type: 'reviewer-security', client: 'codex', bound: { sha: TIP, round: 1 } }]);
    expect(fromAgent('reviewer', PLAIN)).toMatchObject([{ type: 'reviewer', bound: { sha: TIP, round: 1 } }]);
  });

  it.each([
    [`review-${SECOND}-opencode.md`, { type: SECOND, client: 'opencode' }],
    [`review-${SECOND}-codex.md`, { type: SECOND, client: 'codex' }],
    ['review-reviewer-codex-codex.md', { type: 'reviewer-codex', client: 'codex' }],
    ['review-reviewer-codex.md', { type: 'reviewer', client: 'codex' }],
    ['review-codex.md', null],
  ])('%s is read one way: the last word is the client', (name, read) => {
    expect(RI.fileReportName(name, CLIENTS)).toEqual(read);
  });

  it('a file with the binding of another step counts for nobody', () => {
    const { o } = receive(TWICE);
    expect(gate(o, fromFile('review-reviewer-codex.md', NAMED)).missing).toEqual(['reviewer', SECOND]);
    expect(RI.bindingOf(`${NAMED}\n${PLAIN}`)).toBeNull();
  });
});

describe('a name that cannot tell the steps apart', () => {
  const read = (reviews: unknown) => {
    const { types, problems } = TT.typesOf({ cfg: cfgOf(reviews) });
    return { steps: types.get('site').type.reviews, said: problems.map((p: any) => p.text) };
  };
  const A = { role: 'reviewer', name: 'look' };

  it.each<[string, object[], object[] | undefined, RegExp]>([
    ['twice the same', [A, { ...A, client: 'codex' }], [A], /two steps have the name look, so the later one is left out/],
    ['the same but for reviewer-', [A, { role: 'reviewer', name: 'reviewer-look' }], [A], /two steps have the name reviewer-look/],
    ['another reviewer, on the list or not', [{ role: 'reviewer' }, { role: 'reviewer', name: 'reviewer-security' }], [{ role: 'reviewer' }], /the name reviewer-security is also a reviewer/],
    ['the short form of one', [{ role: 'reviewer' }, { role: 'reviewer', name: 'security' }], [{ role: 'reviewer' }], /the name security is also a reviewer/],
    ['the role of another step', [{ role: 'reviewer', name: 'mine' }, { role: 'mine' }], [{ role: 'mine' }], /the name mine is also a reviewer/],
    ['nothing left', [{ role: 'reviewer', name: 'reviewer-gap' }], undefined, /the name reviewer-gap is also a reviewer/],
    ['no finding id can start with it', [{ role: 'reviewer', name: '2nd-look' }], [{ role: 'reviewer' }], /reviews\[0\]\.name must be/],
    ['no report file can carry it', [{ role: 'reviewer', name: 'a--b' }], [{ role: 'reviewer' }], /reviews\[0\]\.name must be/],
  ])('%s: one plain line, and the step or the name is left out', (_name, reviews, steps, line) => {
    const r = read(reviews);
    expect(r.steps).toEqual(steps);
    expect(r.said).toEqual([expect.stringMatching(line)]);
  });

  it("a step's own role is no name, and receive says what was left out", () => {
    expect(read([{ role: 'reviewer', name: 'reviewer' }, A])).toEqual({ steps: [{ role: 'reviewer' }, A], said: [] });
    expect(receive([A, A]).notes).toEqual([expect.stringMatching(/^reviews: two steps have the name look/)]);
    expect(receive([A, A]).o.review_reviewers).toEqual(['look']);
  });
});

describe('the start of a named step', () => {
  const settings = (x: any) => ({ model: x.model ?? 'codex-model', effort: 'high' });
  const codex = { id: 'codex', helper: { program: 'codex', script: 'x', proves: [], note: '', settings, command: () => ({ args: [], input: '' }), readEvent: () => ({}) } };
  const clients = { ...CL, currentHost: () => 'claude', host: () => CL.clientFor('claude'), adapters: [CL.clientFor('claude'), codex], clientFor: (x: unknown) => (x === 'codex' ? codex : CL.clientFor(x)) };

  async function start(reviews: unknown, routes: object | null = null) {
    const { rows } = receive(reviews);
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-name-')));
    temps.push(folder);
    const prompts = rows.map((x) => {
      const file = path.join(folder, `reviewer-${RI.reviewerName(x)}.md`);
      fs.writeFileSync(file, 'You review.\n');
      return { type: x.type, ...(x.name ? { name: x.name } : {}), file, binding: binding(x) };
    });
    const started: any[] = [];
    const spawnRunner = (file: string) => {
      const run = JSON.parse(fs.readFileSync(file, 'utf8'));
      started.push(run);
      fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run }));
      return { pid: 0 };
    };
    const R = await record();
    const cfg = cfgOf(reviews);
    const s = R.routedPrompts(prompts, rows, routes, { cfg, hostId: 'claude' });
    const lines: string[] = R.reviewerBlock('T-1', s.prompts, new Set(), { clients, spawnRunner, findProgram: () => ({ command: 'fake', pre: [] }), readyMs: 200 }, { routes: s.routes, cfg });
    return { folder, started, lines };
  }

  it('goes to its own client with the role of its agent, and its report has its name', async () => {
    const { folder, started, lines } = await start(TWICE);
    const report = path.join(folder, `review-${SECOND}-codex.md`);
    expect(started).toMatchObject([{ client: 'codex', role: 'reviewer', model: 'm-1', report_file: report, binding: NAMED }]);
    expect(lines).toContain(`  ${SECOND}: its report comes in ${report}`);
    // The other step stays with the host, as its own agent.
    expect(lines.at(-1)).toContain('reviewer-reviewer.md');
    expect(lines.at(-1)).toContain(PLAIN);
  });

  it('takes nothing from another step of its role', async () => {
    const { started } = await start([{ role: 'reviewer', client: 'codex', model: 'm-1' }, { role: 'reviewer', name: 'own-agent' }]);
    expect(started.map((x) => path.basename(x.prompt_file))).toEqual(['reviewer-reviewer.md']);
  });

  it("the task's own client_routes win over the client of a step, with a name or not", async () => {
    expect((await start([{ role: 'reviewer', client: 'codex', model: 'm-1' }], { reviewer: 'claude' })).started).toEqual([]);
    expect((await start(TWICE, { reviewer: 'claude' })).started).toEqual([]);
    expect((await start([{ role: 'reviewer' }], { reviewer: { client: 'codex', model: 'm-2' } })).started).toMatchObject([{ client: 'codex', model: 'm-2' }]);
  });

  it('when its client cannot run, the host starts the agent of its role with its binding', async () => {
    const { folder, started } = await start(TWICE);
    fs.writeFileSync(started[0].state_file, JSON.stringify({ run: started[0].run, outcome: 'not-signed-in' }));
    const [run] = RS.helperRuns({ tasks: [{ id: 'T-1', status: 'review', review_package: folder }] }, { clients });
    expect(run).toMatchObject({ role: SECOND, state: 'ended', takeOver: { host: 'claude' } });
    const as = (role: string) => CL.sameTurnLines([], [{ role, prompt: started[0].prompt_file, message: RI.reviewerMessage(started[0].prompt_file, NAMED) }])[1].trim();
    expect(run.takeOver.line).toBe(as('reviewer'));
  });
});

describe('after a cut-off session', () => {
  const now = Date.parse('2026-12-15T10:30:00.000Z');
  const running = [{ time: '2026-12-15T10:10:00.000Z', event: 'start', agent_id: 'r1', agent_type: 'reviewer' }];

  it('the missing step gets its own first message, and its running agent is known by the role', () => {
    const { o } = receive([{ role: 'reviewer', name: 'one' }, { role: 'reviewer', name: 'two' }]);
    const one = fromAgent('reviewer', binding({ type: 'reviewer', name: 'one' }));
    const missing = (rows: object[]) => CO.missingReviewers(o, { reports: one, rows, runsOf: () => [], tipOf: () => TIP, exists: () => true, now });
    expect(missing([]).missing).toEqual(['two']);
    expect(missing([]).line).toContain(`two (agent reviewer): "${RI.reviewerMessage(path.join('/rev', 'reviewer-two.md'), binding({ type: 'reviewer', name: 'two' }))}"`);
    expect(missing([]).line).not.toContain('may still work');
    expect(RH.reviewerRuns(o, running, { now }).running).toHaveLength(1);
    expect(missing(running).line).toContain('two started a short while ago and may still work');
  });

  it('reads the report of an agent whose role is not on the list of reviewers', () => {
    const { o } = receive([{ role: 'reviewer', name: 'one' }]);
    const rows = [{ time: TIME, event: 'done', agent_id: 'r1', agent_type: 'reviewer', track: 'T-1', tokens: { output: 1 } }];
    const digest = () =>
      [
        { type: 'user', message: { role: 'user', content: binding({ type: 'reviewer', name: 'one' }) } },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: CLEAN }] } },
      ].map((x) => JSON.stringify(x)).join('\n');
    const reports = CO.readReports(o, { rows, find: () => 'x.jsonl', digest });
    expect(gate(o, reports)).toMatchObject({ missing: [], high: [] });
  });
});
