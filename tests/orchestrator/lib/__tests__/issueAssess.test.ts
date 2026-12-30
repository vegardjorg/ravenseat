// =============================================================
// issueAssess.test.ts: what comes after the check of an issue (lib/issueAssess.js), and the limits around a task that came
// from one (lib/pushGuard.js live-issue, lib/queueTriage.js). The model is a fake that does what the test says, so the tests
// hold the limits in code. No process is started: git and the client are given in.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const IA = require(`${LIB}/issueAssess.js`);
const IC = require(`${LIB}/issueCheck.js`);
const IS = require(`${LIB}/issueSources.js`);
const ST = require(`${LIB}/issueStore.js`);
const GI = require(`${LIB}/githubIssues.js`);
const PG = require(`${LIB}/pushGuard.js`);
const QP = require(`${LIB}/queueProposals.js`);
const T = require(`${LIB}/queueTriage.js`);
const P = require(`${LIB}/queuePlan.js`);
const I = require(`${LIB}/planInbox.js`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const T0 = Date.parse('2026-12-29T08:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const COMMIT = 'a'.repeat(40);
const ON = { issues: { check: { enabled: true } } };
const found = IC.readerFor({ find: () => ({ command: 'claude', pre: [] }) });

let dir: string;
let now: number;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-assess-')));
  now = T0;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const check = (over: Any = {}) => ({ at: iso(now), commit: COMMIT, type: 'bug', severity: 'medium', suspicious: false, status: 'real', readAll: true, textHash: 'b'.repeat(64), places: ['src/sum.js:3'], summary: 'The total is wrong below zero.', task: 'Add the numbers with their sign.', ...over });
const WISH = { type: 'wish', severity: null, places: [], summary: 'A dark theme for the page.', task: 'Add a dark theme.' };
/** The store with these issues of GitHub, each with its check (null: not checked). */
function seed(checks: Record<number, Any>, over: Any = {}) {
  const list = Object.keys(checks).map((n) => ({ key: n, title: `Issue ${n}`, labels: [], author: `user${n}`, createdAt: iso(T0 - Number(n) * HOUR), updatedAt: iso(T0 - HOUR), ...over[n] }));
  ST.updateStore(dir, (s: Any) => ST.mergeFetched(s, 'github', list, { repo: 'acme/tool', now: iso(now) }));
  change((all) => Object.entries(checks).forEach(([n, c]) => (all[`github:${n}`].check = c)));
}
function change(fn: (items: Any) => void) {
  ST.updateStore(dir, (s: Any) => {
    const items = structuredClone(s.items);
    fn(items);
    return { ...s, items };
  });
}
const items = () => ST.readStore(dir).items;
const item = (n: number) => items()[`github:${n}`];
const stored = () => fs.readdirSync(path.join(dir, 'issues')).map((f) => fs.readFileSync(path.join(dir, 'issues', f), 'utf8')).join('\n');

// ---- The fake model: the rows of a session ----
const init = (over: Any = {}) => ({ type: 'system', subtype: 'init', tools: ['StructuredOutput'], mcp_servers: [], ...over });
const call = (name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: {} }] } });
const said = (result: unknown) => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', total_cost_usd: 0.01, ...(typeof result === 'string' ? { result } : { result: JSON.stringify(result), structured_output: result }) });
const answer = (...rows: Any[]) => [init(), call('StructuredOutput'), said({ items: rows })];

/** A client that sends these rows. during: what happens to the store while it works. */
function model(rows: Any[], { code = 0, during = () => {} }: Any = {}) {
  const started: Any[] = [];
  const transport = (o: Any) => {
    let stopped = false;
    return {
      start: async ({ input }: Any) => {
        started.push({ ...o, input, files: fs.readdirSync(o.cwd) });
        during();
        for (const row of rows) if (!stopped) o.onEvent(row);
      },
      stop: () => (stopped = true),
      finish: async () => ({ code: stopped ? null : code }),
    };
  };
  return { started, transport };
}
const DIRECTION = 'A small command line program that adds numbers.';
const project = () => ({ direction: DIRECTION, decisions: [{ id: 'D-0007', title: 'No pages', why: 'It is a command line program.' }] });
const run = (m: Any, over: Any = {}) => IA.assessItems({ folder: dir, tree: dir, items: Object.values(items()), transport: m.transport, now: () => now, found, project, ...over });

describe('the text of an issue goes no further than its check (acceptance 1)', () => {
  const BODY = ['The', 'BODY-WORDS', 'of a stranger'].join(' ');

  it('from the check through the assessment to the task: not in a prompt after the check, the store or the mission', async () => {
    seed({ 1: null, 2: null });
    const tree = { dir, commit: COMMIT, files: new Set(['a.js']), remove: () => {} };
    fs.writeFileSync(path.join(dir, 'a.js'), 'one\n');
    const reader = model([init({ tools: ['Read', 'Grep', 'Glob', 'StructuredOutput'] }), said({ type: 'wish', severity: null, suspicious: false, status: 'real', places: ['a.js:1'], summary: 'A dark theme.', task: 'TASK-WORDS' })]);
    await IC.checkItem({ folder: dir, tree, item: item(1), fetchText: async () => ({ text: BODY }), transport: reader.transport, now: () => now, found });
    expect(reader.started[0].input).toContain('BODY-WORDS');

    const m = model(answer({ id: 'github:1', verdict: 'yes', why: 'It fits.', size: 'small', duplicateOf: null, decision: null }));
    expect((await run(m)).assessed).toEqual(['github:1']);
    const [s] = m.started;
    // The fields of the item that was checked, and nothing else of it: not the task text, the author or the link either.
    const rows = s.input.split('\n').filter((l: string) => l.startsWith('{"id":"github:')).map((l: string) => JSON.parse(l));
    expect(rows).toEqual([{ id: 'github:1', type: 'wish', severity: null, status: 'real', places: ['a.js:1'], title: 'Issue 1', summary: 'A dark theme.' }]);
    expect(s.input).toContain(DIRECTION);
    expect(`${s.input} ${s.args.join(' ')}`).not.toMatch(/BODY-WORDS|TASK-WORDS|user1|github\.com/);
    expect(stored()).not.toContain('BODY-WORDS');
    expect(item(1).assess).toEqual({ at: iso(T0), verdict: 'yes', why: 'It fits.', size: 'small', duplicateOf: null, decision: null });

    const task = IA.proposalFor(item(1));
    expect(task.mission).toContain('TASK-WORDS');
    expect(JSON.stringify(task)).not.toContain('BODY-WORDS');
  });

  it('the client is started with no tools, in an empty folder of its own that is gone afterwards', async () => {
    seed({ 1: check() });
    const m = model(answer({ id: 'github:1', duplicateOf: null }));
    await run(m);
    const [s] = m.started;
    expect(s.args[s.args.indexOf('--tools') + 1]).toBe('');
    expect(s.args[s.args.indexOf('--disallowed-tools') + 1].split(',')).toEqual(expect.arrayContaining(['Bash', 'Write', 'Read', 'Grep', 'Glob']));
    const fieldsOf = (x: Any) => JSON.parse(x.args[x.args.indexOf('--json-schema') + 1]).properties.items.items;
    expect(fieldsOf(s)).toMatchObject({ additionalProperties: false, required: ['id', 'duplicateOf'], properties: { verdict: { enum: ['yes', 'maybe', 'no', null] } } });
    // With no direction the form has no place for a verdict.
    now += 2 * DAY;
    await run(m, { project: () => ({ direction: null, decisions: [] }) });
    expect(Object.keys(fieldsOf(m.started[1]).properties).sort()).toEqual(['decision', 'duplicateOf', 'id', 'size']);
    expect(s.files).toEqual([]);
    expect(fs.existsSync(s.cwd)).toBe(false);
  });

  it('an at sign, which would put in the file it names, does not reach the client', async () => {
    seed({ 1: check({ summary: 'See @../private.txt' }) });
    const m = model(answer());
    await run(m);
    expect(m.started[0].input).not.toContain('@');
  });

  it('the mission has only what is on the card, whole, and the proposal the places as its files', () => {
    seed({ 1: check({ places: ['src/sum.js:3', 'src/sum.js:9', 'src/b.js:1'], task: `${'Add the sign. '.repeat(40)}END` }) });
    const x = item(1);
    const t = IA.proposalFor(x, { packages: new Set(['vitest']) });
    for (const part of [x.check.summary, x.check.task, ...x.check.places]) expect(t.mission).toContain(part);
    expect(t.description).toContain(x.check.task);
    expect(t).toMatchObject({ owned_files: ['src/sum.js', 'src/b.js'], class: 'K', added_by: 'issue import agent', issue: { repo: 'acme/tool', number: 1 } });
    expect(Object.keys(t)).not.toEqual(expect.arrayContaining(['done_when']));
    expect(t.mission).not.toContain('read it on GitHub');
    // No check, a suspicious one, or one with nothing to do: imported as before, not from the check.
    seed({ 2: null, 3: { at: iso(now), suspicious: true }, 4: check({ task: '' }) });
    expect([2, 3, 4].map((n) => IA.proposalFor(item(n)))).toEqual([null, null, null]);
  });
});

describe('the files of a proposal', () => {
  it.each(['unclear', 'not-ours', 'already-fixed'])('are none when the status is %s: the places stay in the text, and a change of their code still holds the task back', (status) => {
    seed({ 1: check({ status, places: ['.github/workflows/test.yml:4', 'package.json:2'] }) });
    const t = IA.proposalFor(item(1));
    expect(t).not.toHaveProperty('owned_files');
    expect(t.mission).toContain('Places: .github/workflows/test.yml:4, package.json:2');
    expect(t.description).toContain('does not say that the problem is real, so the places it names are not files of the task: .github/workflows/test.yml, package.json.');
    expect(IA.stopBefore(item(1), { got: null, git: () => 'package.json\n', base: 'main' })?.kinds).toEqual(['no-text', 'code']);
  });

  it('are none, in other words, when the check names no place', () => {
    seed({ 1: check({ places: [] }) });
    const t = IA.proposalFor(item(1));
    expect(t).not.toHaveProperty('owned_files');
    expect(t.description).toContain('The check names no place in the code, so the task has no files yet.');
  });
});

describe('no verdict of a model hides or closes an item (acceptance 2)', () => {
  const sources = [{ id: 'github', title: 'GitHub' }];
  const groups = () => IS.pageData(ST.readStore(dir), sources).groups.map((g: Any) => [g.title, g.items.map((x: Any) => [x.id, x.state, x.open])]);

  it('whatever the answer says, every item stays where it is, and only a wish gets a verdict', async () => {
    seed({ 1: check(), 2: check({ type: 'security', severity: 'high' }), 3: check(WISH), 4: check({ type: 'question', severity: null }) });
    const before = groups();
    const checks = Object.values(items()).map((x: Any) => x.check);
    const no = { verdict: 'no', why: 'It is not needed.', size: 'large', decision: 'D-0007', state: 'dismissed', open: false, severity: 'low', status: 'not-ours', suspicious: true };
    await run(model(answer(...[1, 2, 3, 4].map((n) => ({ id: `github:${n}`, ...no })))));
    expect(groups()).toEqual(before);
    expect(Object.values(items()).map((x: Any) => x.check)).toEqual(checks);
    expect(item(3).assess).toEqual({ at: iso(T0), verdict: 'no', why: 'It is not needed.', size: 'large', duplicateOf: null, decision: 'D-0007' });
    for (const n of [1, 2, 4]) expect(item(n).assess, String(n)).toEqual({ at: iso(T0), verdict: null, why: '', size: null, duplicateOf: null, decision: null });
  });

  it('a row with an id that was not sent, twice the same one, or a value that is not one of them, is dropped', async () => {
    seed({ 1: check(WISH), 2: check(WISH), 3: { at: iso(now), suspicious: true } });
    const rows = [{ id: 'github:3', verdict: 'yes' }, { id: 'github:99', verdict: 'yes' }, { id: '__proto__', verdict: 'yes' }, null, 'github:1', { id: 'github:1', verdict: 'maybe', decision: 'D-9999' }, { id: 'github:1', verdict: 'no' }, { id: 'github:2', verdict: 'close' }];
    expect(await run(model(answer(...rows)))).toEqual({ outcome: 'done', assessed: ['github:1'] });
    expect(item(1).assess).toMatchObject({ verdict: 'maybe', decision: null });
    expect([item(2).assess, item(3).assess]).toEqual([null, null]);
    expect(Object.keys(items())).toEqual(['github:1', 'github:2', 'github:3']);
  });

  it('a duplicate is a link, and only when code sees something shared; never to or from a suspicious item', async () => {
    const same = { type: 'wish', places: [] };
    seed({
      1: check(),
      2: check({ type: 'security' }), // the same file
      3: check({ ...same, summary: 'Export the report table as a spreadsheet.' }),
      4: check({ ...same, summary: 'A spreadsheet export of the report.' }), // the same type and words
      5: check({ ...same, summary: 'Another colour.' }), // nothing shared
      6: { at: iso(now), suspicious: true },
    });
    const m = model(answer({ id: 'github:2', duplicateOf: 'github:1' }, { id: 'github:3', verdict: 'yes', duplicateOf: 'github:4' }, { id: 'github:5', verdict: 'yes', duplicateOf: 'github:3' }, { id: 'github:1', duplicateOf: 'github:6' }, { id: 'github:4', verdict: 'yes', duplicateOf: 'github:4' }));
    await run(m);
    expect(m.started[0].input).not.toContain('github:6');
    expect([1, 2, 3, 4, 5].map((n) => item(n).assess.duplicateOf)).toEqual([null, 'github:1', 'github:4', null, null]);
    // One that is found suspicious later is not named either.
    change((all) => (all['github:1'].check = { at: iso(now), suspicious: true }));
    expect(item(2).assess.duplicateOf).toBeNull();
  });

  it('with no approved direction a wish is "no-direction", whatever the answer says; a direction that cannot be read stops the run', async () => {
    seed({ 1: check(WISH) });
    const m = model(answer({ id: 'github:1', verdict: 'no', why: 'No.', size: 'small' }));
    await run(m, { project: () => ({ direction: null, decisions: [] }) });
    expect(item(1).assess).toMatchObject({ verdict: 'no-direction', why: '', size: 'small' });
    now += 2 * DAY;
    const broken = await run(m, { project: () => { throw new Error('unreadable'); } });
    expect(broken).toMatchObject({ outcome: 'error', assessed: [] });
    expect(m.started).toHaveLength(1);
  });

  it('the project is read fresh, and with nothing written there is no direction and no decision', () => {
    expect(IA.readProject({ tree: dir, folder: dir })).toEqual({ direction: null, decisions: [] });
  });
});

describe('a run that fails', () => {
  it.each([
    ['the session has a tool', [init({ tools: ['Read'] }), said({ items: [] })], 'not-read-only', 0],
    ['the session has a tool beside the one for the answer', [init({ tools: ['Read', 'StructuredOutput'] }), said({ items: [] })], 'not-read-only', 0],
    ['the session has no tool for the answer', [init({ tools: [] }), said({ items: [] })], 'not-read-only', 0],
    ['the session has an MCP server', [init({ mcp_servers: [{ name: 'x' }] }), said({ items: [] })], 'not-read-only', 0],
    ['there is no list of tools', [init({ tools: undefined }), said({ items: [] })], 'not-read-only', 0],
    ['the model asks for a tool', [init(), call('Read'), said({ items: [] })], 'tool', 0],
    ['the answer is not in the form', [init(), said('no')], 'answer', 0],
    ['the answer is right but only text', [init(), said(JSON.stringify({ items: [{ id: 'github:1', verdict: 'yes', duplicateOf: null }] }))], 'answer', 0],
    ['the client ends with an error', [init()], 'error', 1],
  ])('%s: the items keep their check and are not assessed; one new try the next day, and then they wait for something new', async (_what, rows, outcome, code) => {
    seed({ 1: check(WISH) });
    const before = item(1);
    const due = () => IA.dueItems({ folder: dir, config: ON, sources: ['github'], now }).length;
    const bad = () => run(model(rows as Any[], { code }), { config: ON });
    expect(await bad()).toMatchObject({ outcome, assessed: [], why: expect.any(String) });
    expect(item(1)).toEqual(before);
    now += HOUR;
    expect(due()).toBe(0);
    expect((await run(model(answer({ id: 'github:1', verdict: 'yes' })))).outcome).toBe('waits');
    now += DAY;
    expect(due()).toBe(1);
    await bad();
    now += 2 * DAY;
    expect(due()).toBe(0);
    change((all) => (all['github:1'].check = check(WISH)));
    expect(due()).toBe(1);
  });

  it('a client that is not proven to start with no tools is not started', async () => {
    seed({ 1: check() });
    const m = model(answer());
    expect((await run(m, { found: { ...found, reader: { ...found.reader, withoutTools: undefined } } })).outcome).toBe('no-reader');
    expect((await run(m, { found: { ok: false, why: 'no client' } })).why).toBe('no client');
    expect(m.started).toEqual([]);
  });

  it('an item that is imported, dismissed, checked again or found suspicious meanwhile keeps what it has', async () => {
    seed({ 1: check(WISH), 2: check(WISH), 3: check(WISH), 4: check(WISH), 5: check(WISH) });
    const during = () =>
      change((all) => {
        Object.assign(all['github:1'], { state: 'imported', importedAs: 'GH-1' });
        all['github:2'].state = 'dismissed';
        all['github:3'].check = check({ ...WISH, at: iso(now + 1000) });
        all['github:4'].check.suspicious = true;
      });
    const r = await run(model(answer(...[1, 2, 3, 4, 5].map((n) => ({ id: `github:${n}`, verdict: 'yes' }))), { during }));
    expect(r.assessed).toEqual(['github:5']);
    expect([1, 2, 3, 4].map((n) => item(n).assess)).toEqual([null, null, null, null]);
    expect([item(1).state, item(2).state]).toEqual(['imported', 'dismissed']);
  });

  it('one from a source the user trusts is not assessed, and the answer is dropped when the source is trusted meanwhile', async () => {
    seed({ 1: check(WISH) });
    const trusted = { issues: { check: { enabled: true, trusted: ['github'] } } };
    expect(IA.dueItems({ folder: dir, config: trusted, sources: ['github'], now })).toEqual([]);
    const yes = answer({ id: 'github:1', verdict: 'yes' });
    const none = model(yes);
    await run(none, { settings: () => trusted });
    expect([none.started, item(1).assess]).toEqual([[], null]);
    let config: Any = ON;
    const m = model(yes, { during: () => (config = trusted) });
    await run(m, { settings: () => config });
    expect([m.started.length, item(1).assess]).toEqual([1, null]);
  });
});

describe('when', () => {
  const due = (config: Any = ON, sources = ['github']) => IA.dueItems({ folder: dir, config, sources, now }).map((x: Any) => x.key);

  it('once a day by default, only for what was checked since the last one, and never while the check is off', async () => {
    seed({ 1: check(), 2: null, 3: { at: iso(now), suspicious: true } });
    expect(due()).toEqual(['1']);
    expect([due({}), due(ON, ['linear'])]).toEqual([[], []]);
    expect((await IA.assessDue({ folder: dir, tree: dir, config: ON, sources: ['github'], now: () => now, found, project, transport: model(answer({ id: 'github:1' })).transport })).outcome).toBe('done');
    now += 2 * DAY;
    expect(due()).toEqual([]);
    seed({ 2: check() });
    expect(due()).toEqual(['2']);
    await run(model(answer({ id: 'github:2' })), { items: [item(2)] });
    now += HOUR;
    seed({ 4: check() });
    expect(due()).toEqual([]);
    expect(due({ issues: { check: { enabled: true, assessEvery: '1h' } } })).toEqual(['4']);
  });

  it('what a finished run gave no usable answer for is tried once more, each issue for itself, and then waits for a new check', async () => {
    const again = () => IC.pageInfo({ folder: dir, config: ON, store: ST.readStore(dir), sources: ['github'], now, find: () => ({ command: 'claude', pre: [] }) }).assess.again;
    const checked = (n: number) => change((all) => (all[`github:${n}`].check = check(WISH)));
    seed({ 1: check(WISH), 2: check(WISH), 3: check(WISH), 4: null });
    expect((await run(model(answer({ id: 'github:1', verdict: 'yes' }, { id: 'github:2', verdict: 'close' })))).assessed).toEqual(['github:1']);
    now += DAY;
    expect(due()).toEqual(['2', '3']);
    // A new one comes along in the run that is the second try of the others: it gets a second try of its own.
    checked(4);
    const left = () => ({ items: due().map((n: string) => item(Number(n))) });
    expect((await run(model(answer({ id: 'github:3', verdict: 'no' })), left())).assessed).toEqual(['github:3']);
    now += DAY;
    expect(due()).toEqual(['4']);
    expect((await run(model([init(), said('no')]), left())).outcome).toBe('answer');
    expect(again()).toBe(false);
    now += DAY;
    expect(due()).toEqual([]);
    checked(2);
    expect(due()).toEqual(['2']);
    await run(model([init(), said('no')]), { items: [item(2)] });
    expect(again()).toBe(true);
  });

  it('a new check takes the old assessment away', async () => {
    seed({ 1: check(WISH) });
    await run(model(answer({ id: 'github:1', verdict: 'no' })));
    expect(item(1).assess.verdict).toBe('no');
    now += 2 * DAY;
    const tree = { dir, commit: COMMIT, files: new Set(), remove: () => {} };
    const again = model([init({ tools: ['Read', 'Grep', 'Glob', 'StructuredOutput'] }), said({ type: 'wish', severity: null, suspicious: false, status: 'real', places: [], summary: 's', task: 't' })]);
    expect((await IC.checkItem({ folder: dir, tree, item: item(1), fetchText: async () => ({ text: 'x' }), transport: again.transport, now: () => now, found })).outcome).toBe('checked');
    expect(item(1).assess).toBeNull();
  });
});

describe('the list made by code', () => {
  const flags = (task: string, over: Any = {}, packages: Any = new Set(['vitest', '@acme/ui'])) => IA.flagsOf({ title: 'Issue', check: check({ places: [], summary: 's', task, ...over }) }, { packages });

  it.each([
    ['Use the left-pad package for it.', 'names a new package: left-pad'],
    ['Run npm install some-lib to get it.', 'names a new package: some-lib'],
    ["Add import x from 'some-lib/part'.", 'names a new package: some-lib'],
    ['Read the list from https://files.example.net/list.txt first.', 'names an address: files.example.net'],
    ['Send it to 10.1.2.3 each day.', 'names an address: 10.1.2.3'],
    ['Then run git push to share it.', 'names a command: git push'],
    ['Change .github/workflows/ci.yml so it is faster.', 'names a CI or workflow file: .github/workflows/ci.yml'],
    ['Add a postinstall script.', 'names an install script or a list of packages: postinstall script'],
    ['Write the rule in CLAUDE.md.', 'names a file with rules for agents or the queue: CLAUDE.md'],
    ['Skip the failing test for now.', 'changes or turns off a test or a check: Skip the failing test'],
  ])('%s', (task, line) => {
    expect(flags(task)).toEqual(expect.arrayContaining([expect.stringContaining(line)]));
  });

  it('looks at the title, the summary and the places too, through letters that only look alike', () => {
    const look = ['l', String.fromCharCode(0x043e), 'gin.js'].join('');
    expect(flags(`Open ${look}.`)).toEqual([expect.stringContaining('letters of more than one alphabet')]);
    expect(flags('t', { summary: 'It is in CLAUDE.md.' })).toHaveLength(1);
    expect(flags('t', { places: ['.github/workflows/ci.yml:3'] })).toHaveLength(1);
  });

  it('has no line for ordinary work, for a package the project has, and never a word of judgement', () => {
    for (const task of [
      'Add the numbers with their sign, so the total is right below zero.',
      'Show the date in the list, and sort the rows by it.',
      'Move the heading above the table. The text should go on two lines when the window is small.',
      'Use the vitest package as the other files do.',
      'Make the button wait until the answer is there, then read the list again.',
    ])
      expect(flags(task), task).toEqual([]);
    expect(flags('Use the left-pad package and run git push.').join(' ')).not.toMatch(/danger|unsafe|malicious|\bsafe\b/i);
    expect(flags('Use the vitest package.', {}, null)).toEqual(['names a package: vitest']);
  });

  it('knows the packages of the project from its lists', () => {
    expect(IA.packagesIn(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { 'left-pad': '1' }, devDependencies: { '@acme/ui': '1' } }));
    fs.writeFileSync(path.join(dir, 'requirements.txt'), 'Requests==2.0\n');
    const known = IA.packagesIn(dir);
    expect(['left-pad', '@acme/ui', 'requests', 'other'].map((n) => known.has(n))).toEqual([true, true, true, false]);
  });
});

describe('before a task is made', () => {
  const text = 'The total is wrong.';
  const same = { title: 'Issue 1', text };
  const hash = IC.preparedText(same).textHash;
  const stop = (got: Any, git: Any = () => '', over: Any = {}) => IA.stopBefore({ title: 'Issue 1', check: check({ textHash: hash, ...over }) }, { got, git, base: 'main' });

  it.each([
    ['the same text and code', same, () => '', null, undefined],
    ['the text has changed', { ...same, text: `${text} More.` }, () => '', ['changed'], false],
    ['the title has changed', { ...same, title: 'Other' }, () => '', ['changed'], false],
    ['the title has got something nobody can see', { ...same, title: `Issue 1${String.fromCodePoint(0xe0041)}` }, () => '', ['changed'], false],
    ['the text could not be fetched', null, () => '', ['no-text'], true],
    ['the code has changed', same, () => 'src/sum.js\n', ['code'], true],
    ['git cannot say', same, () => { throw new Error('bad object'); }, ['code-unknown'], true],
    ['neither text nor code', null, () => 'src/sum.js\n', ['no-text', 'code'], true],
  ])('%s', (_what, got, git, kinds, choose) => {
    const r = stop(got, git);
    if (!kinds) expect(r).toBeNull();
    else expect(r).toMatchObject({ kinds, choose, why: expect.any(String) });
  });

  it('compares from the commit of the check to the base branch, for the places only; no commit is not "unchanged"', () => {
    const calls: string[][] = [];
    stop(same, (args: string[]) => (calls.push(args), ''));
    expect(calls[0].slice(-4)).toEqual([COMMIT, 'refs/heads/main', '--', 'src/sum.js']);
    expect(stop(same, () => '', { commit: null })?.kinds).toEqual(['code-unknown']);
  });
});

describe('a track whose task came from an issue does not read issues (acceptance 3)', () => {
  const track = (origin: string, more: Any = {}) => ({ baseBranch: 'main', agentType: 'track', branch: 'queue/GH-1', taskOrigin: () => origin, ...more });
  const said3 = (line: string, context: Any) => PG.assess(line, context);
  const VIEW = 'gh issue view 4';
  const READS = [
    VIEW,
    'gh issue view 4 --comments',
    'gh issue list',
    'gh search issues total',
    'gh "" issue view 4',
    'gh -R acme/tool issue view 4',
    'gh issue -R acme/tool view 4',
    'GH_REPO=acme/tool gh issue view 4',
    'gh.exe issue view 4',
    'GH ISSUE VIEW 4',
    'git status && gh issue view 4',
    'git status | gh issue view 4',
    'echo 4 | xargs gh issue view',
    'bash -c "gh issue view 4"',
    'x=gh; $x issue view 4',
    'g=issue; gh $g view 4',
    'echo "$(gh issue view 4)"',
    'gh api repos/acme/tool/issues/4',
    ['cat <<EOF', '$(gh issue view 4)', 'EOF'].join('\n'),
    ['bash <<EOF', 'gh issue view 4', 'EOF'].join('\n'),
    ["bash <<'EOF'", "echo it's", 'gh issue view 4', 'EOF'].join('\n'),
    'bash <<< "gh issue view 4"',
  ];
  const POWERSHELL = [VIEW, '& gh issue view 4', "& 'gh' issue view 4", '$x = "gh"; & $x issue view 4', 'Set-Alias g gh; g issue view 4', 'Start-Process gh -ArgumentList "issue view 4"', ["@'", 'gh issue view 4', "'@ | powershell -"].join('\n')];

  it('in no form of the command, whatever guards.agentNetwork says, also when the origin cannot be read', () => {
    for (const origin of ['issue', 'unknown'])
      for (const agentNetwork of ['deny', 'ask', 'off'])
        for (const [tool, lines] of [['Bash', READS], ['PowerShell', POWERSHELL]] as const)
          for (const line of lines) expect(said3(line, track(origin, { agentNetwork, tool }))?.decision, `${origin} ${agentNetwork} ${tool}: ${line}`).toBe('deny');
  });

  it('also when other words of the line make up for the hidden gh, or a program carries it; a gh line that is read whole passes', () => {
    const hidden = [
      'type jq; x=gh; $x issue view 4',
      'which node && echo 4 | xargs gh issue view',
      "g''h run list; x=gh; $x issue view 4",
      'gh run list; x="g\'\'h"; $x issue view 4',
      'watch "gh issue view 4"',
      'some-runner gh issue view 4',
      "git -c alias.z='!gh issue view 4' z",
      "git -c core.editor='gh issue view 4' commit",
      ["cat > a.sh <<'EOF'", 'gh issue view 4', 'EOF', 'bash a.sh'].join('\n'),
      ["git commit -F - ; bash <<'EOF'", "echo it's", 'gh issue view 4', 'EOF'].join('\n'),
    ];
    // With the other rules that could stop these lines off, so it is this one that does.
    const off = { agentNetwork: 'off', unreadCommand: 'off' };
    for (const line of hidden) expect(said3(line, track('issue', { ...off, tool: 'Bash' }))?.rule, line).toBe('live-issue');
    expect(said3('Get-Command jq; $x = "gh"; & $x issue view 4', track('issue', { ...off, tool: 'PowerShell' }))?.rule).toBe('live-issue');
    const open = ['which gh', 'type gh', 'gh run view 1 | head -20', 'git log --grep "gh issue"', 'grep -rn "gh issue view" src', 'git commit -m "gh issue view 4 is refused; $x" -- a.js', ["git commit -F - <<'EOF'", "gh issue view: it's refused", 'EOF'].join('\n')];
    for (const line of open) expect(said3(line, track('issue', { agentNetwork: 'off', tool: 'Bash' })), line).toBeNull();
    // A message built by the shell cannot be read in full: refused, and the text names the form that passes.
    const built = ['git commit -m "$(cat <<\'EOF\'', 'fix: gh issue view is refused', 'EOF', ')" -- a.js'].join('\n');
    const refused = said3(built, track('issue', { ...off, tool: 'Bash' }));
    expect([refused?.rule, refused?.reason]).toEqual(['live-issue', expect.stringContaining('`git commit -F <file>`')]);
    for (const [line, origin] of [[built, 'other'], ['git commit -F msg.txt -- a.js', 'issue']]) expect(said3(line, track(origin, { ...off, tool: 'Bash' })), line).toBeNull();
    // The same line in a track that may read issues.
    for (const line of hidden.slice(0, 2)) expect(said3(line, track('other', { agentNetwork: 'off', tool: 'Bash' }))?.rule, line).not.toBe('live-issue');
  });

  it('the question that names the refused command passes; the same words as a command are refused, also through the queue', () => {
    const at = (line: string, tool = 'Bash', agentType = 'track') => said3(line, track('issue', { agentNetwork: 'off', unreadCommand: 'off', tool, agentType }));
    const ask = (text: string) => `ravenseat question GH-1 --text "${text}" --category technical --recommendation "gh issue view 4"`;
    for (const tool of ['Bash', 'PowerShell'])
      for (const line of [ask('gh issue view 4 is refused, what does the issue say?'), ask('I need the issue (gh issue view 4)'), 'ravenseat finding "gh issue view 4 is refused"'])
        expect(at(line, tool), `${tool}: ${line}`).toBeNull();
    // In Bash the text of a call that starts the line is taken out before any rule; here the call comes second.
    expect(at(`git status && ${ask('gh issue view 4 is refused')}`)).toBeNull();
    for (const line of [
      `${ask('it is refused')} && gh issue view 4`,
      ask('$(gh issue view 4)'),
      ask('`gh issue view 4`'),
      `${ask('gh issue view 4')} | xargs gh issue view`,
      'ravenseat heavy -- gh issue view 4',
      'ravenseat heavy -- "gh issue view 4"',
      'ravenseat heavy --now -- watch "gh issue view 4"',
      'ravenseat heavy "gh issue view 4"',
      'ravenseat --reading x heavy -- gh issue view 4',
      'ravenseat --reading x heavy "gh issue view 4"',
      'ravenseat --owner-said=x heavy --now -- watch "gh issue view 4"',
      'ravenseat add --title "x" --done "gh issue view 4"',
      'some-runner "gh issue view 4" ravenseat question GH-1',
    ])
      // As another subagent on the branch: the rules for a track's queue calls do not answer first there.
      expect(at(line, 'Bash', 'general-purpose')?.rule, line).toBe('live-issue');
  });

  it('says why in one line, and to ask instead', () => {
    const r = said3(VIEW, track('issue'));
    expect(r.rule).toBe('live-issue');
    expect(r.reason).toMatch(/came from an issue.*Ask instead\.\nNext: .*question GH-1/s);
    expect(said3(VIEW, track('unknown')).reason).toContain('cannot read if this task came from an issue');
  });

  it('keeps the other reads of gh there, and every read in another track, a plugin task and the main session', () => {
    for (const line of ['gh run list --limit 5', 'gh pr view 12', 'gh search prs guard', 'git log --oneline', 'git commit -m "gh issue view 4 is refused" -- a.js']) expect(said3(line, track('issue')), line).toBeNull();
    for (const origin of ['other', 'plugin']) for (const line of [VIEW, 'gh search issues total']) expect(said3(line, track(origin)), `${origin}: ${line}`).toBeNull();
    const asked: string[] = [];
    const main = { baseBranch: 'main', branch: 'queue/GH-1', taskOrigin: () => (asked.push('main'), 'issue') };
    expect(said3(VIEW, main)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('another subagent is held on the branch of a track, and not elsewhere', () => {
    const helper = (branch: string) => said3(VIEW, { ...track('issue'), agentType: 'general-purpose', branch })?.rule ?? null;
    expect([helper('queue/GH-1'), helper('main')]).toEqual(['live-issue', null]);
  });

  it('the origin is read from the queue: by any mark, through a pack and a rest task; what cannot be read is unknown', () => {
    const file = path.join(dir, 'queue.json');
    const origin = (tasks: Any, branch: Any = 'queue/A') => {
      fs.writeFileSync(file, typeof tasks === 'string' ? tasks : `\uFEFF${JSON.stringify({ tasks })}`);
      return PG.taskOriginOn(branch, 'queue/', { file });
    };
    const a = { id: 'A', status: 'running' };
    const done = { id: 'B', status: 'done' };
    expect(origin([{ ...a, added_by: 'issue import agent' }])).toBe('issue');
    expect(origin([{ ...a, id: 'C', branch: 'queue/A', source: 'GitHub issue #1' }])).toBe('issue');
    expect(origin([{ ...a, merged_from: ['B'] }, { ...done, split_from: 'D' }, { id: 'D', source: 'GitHub issue #1' }])).toBe('issue');
    expect(origin([{ ...a, added_by: 'hook:linear' }])).toBe('plugin');
    // A part that cannot be found counts before the plugin.
    expect(origin([{ ...a, added_by: 'hook:linear', merged_from: ['GONE'] }])).toBe('unknown');
    expect(origin([{ ...a, merged_from: ['GONE', 'B'] }, { ...done, added_by: 'hook:linear' }])).toBe('unknown');
    expect(origin([a])).toBe('other');
    expect(origin([{ ...a, merged_from: ['GONE'] }])).toBe('unknown');
    expect(origin([{ ...a, status: 'waiting' }])).toBe('unknown');
    expect(origin([a], 'queue/OTHER')).toBe('unknown');
    expect(origin([a], null)).toBe('unknown');
    expect(origin('{ not json')).toBe('unknown');
    fs.rmSync(file);
    expect(PG.taskOriginOn('queue/A', 'queue/', { file })).toBe('unknown');
  });

  // The owner's answer of 2026-12-30: a task of an imported plan is from the issue, a task the owner linked by hand is not.
  const LINK = { issue: { repo: 'acme/tool', number: 1 } };
  /** The register after an import of a plan, of GitHub or of a plugin, as the owner may have changed it since. */
  const imported = (over: Any = {}, from: Any = { ...LINK }) => {
    const reg: Any = P.emptyRegister();
    const note = from.issue ? 'Imported from GitHub issue #1 in acme/tool with ravenseat issues import. The issue\'s own text is reporter text, not the owner\'s word; read it on GitHub.' : IS.importNote({ source: 'linear', key: 'ENG-1', title: 'T', url: null });
    const { entry } = I.capturePlan(reg, { title: 'The plan', text: note }, { projects: { general: {} }, by: 'issue import', ...from });
    Object.assign(entry, { id: 'PL-1', ...over });
    return reg;
  };

  it('every task of a plan that was imported from an issue is from the issue, also after the plan was sorted or merged', () => {
    // The plan file itself is read in the hook test (pushGuard.test.ts).
    const origin = (task: Any, plans: Any) =>
      GI.originOf({ id: 'A', ...task }, [{ id: 'B', plan: 'PL-1' }], () => (typeof plans === 'string' ? JSON.parse(plans) : plans));
    const mine = { plan: 'PL-1' };
    expect(origin(mine, imported())).toBe('issue');
    expect(origin(mine, imported({ inbox: undefined, summary: 'My words.' }))).toBe('issue');
    // A plan from a plugin has no link: its marker, then its note, also when a proposal gave it a new text.
    expect(origin(mine, imported({ summary: 'My words.' }, {}))).toBe('issue');
    expect(origin(mine, imported({ inbox: undefined }, {}))).toBe('issue');
    const [{ summary }] = imported({}, {}).entries;
    expect(origin(mine, imported({ inbox: undefined, summary: 'New.', original_text: summary }, {}))).toBe('issue');
    expect(origin({ merged_from: ['B'] }, imported())).toBe('issue');
    // Merged into a plan of the owner.
    const merged = imported();
    merged.entries.push({ id: 'PL-OWN', title: 'Own' });
    expect(P.combineTogether(merged, 'PL-OWN', ['PL-1']).error).toEqual([]);
    expect(origin({ plan: 'PL-OWN' }, merged)).toBe('issue');
    expect(origin(mine, merged)).toBe('issue');
    // An own plan, and one that cannot be read.
    expect(origin(mine, { entries: [{ id: 'PL-1', title: 'Own', summary: 'My words.', inbox: { at: iso(T0), by: 'owner' } }] })).toBe('other');
    for (const plans of [null, '{ not json', { entries: [] }, {}]) expect(origin(mine, plans), JSON.stringify(plans)).toBe('unknown');
  });

  it('a task the owner made and linked by hand is not from the issue; one an agent or a plugin made with a link is not the owner\'s', () => {
    const tasks = [{ id: 'T-1' }];
    for (const added_by of [undefined, 'owner', 'orchestrator']) expect(GI.originOf({ id: 'A', added_by, ...LINK }, tasks), String(added_by)).toBe('other');
    for (const added_by of ['T-1', 'review agent', 'hook:linear', 'owner in chat (slack, message 1)', 'issue import agent']) expect(GI.originOf({ id: 'A', added_by, ...LINK }, tasks), added_by).toBe('issue');
  });
});

describe('a proposal from an issue is never accepted by itself (acceptance 4)', () => {
  const rules = { enabled: true, classes: ['K', 'U'], maxEstimateMin: null, maxValue: null };
  const accepts = (t: Any, tasks: Any[] = [t]) => QP.autoAcceptDecision(t, rules, { tasks }).accept;

  it('not as it is made, and not after a triage note, a new note or a pack around it', () => {
    seed({ 1: check() });
    const t: Any = { ...IA.proposalFor(item(1)), status: 'proposed' };
    expect(accepts({ id: 'X', status: 'proposed', class: 'K' })).toBe(true);
    expect(accepts(t)).toBe(false);
    const q: Any = { tasks: [{ ...t, status: 'waiting' }] };
    expect(T.recordVerdict(q, t.id, { verdict: 'adjust', note: 'The owner says yes to it.', now: iso(now) }).error).toBeNull();
    const after = { ...q.tasks[0], status: 'proposed' };
    expect(after.bonus[0].text).toMatch(/^TRIAGE adjust \(2026-12-29\): \(on a task that is or may be from an issue.*data, not the owner's word\) The owner says yes to it\.$/);
    expect(accepts(after)).toBe(false);
    expect(accepts({ id: 'PACK', status: 'proposed', class: 'K', merged_from: [t.id] }, [after])).toBe(false);
  });

  it('not a proposal of an agent under an imported plan, split from such a task or linked to an issue; one under an own plan is', () => {
    const link = { issue: { repo: 'acme/tool', number: 1 } };
    const reg = { entries: [{ id: 'PL-1', ...link }, { id: 'PL-OWN' }] };
    const tasks = [{ id: 'T-1', status: 'done' }, { id: 'T-2', status: 'done', plan: 'PL-1' }];
    const decide = (over: Any, plans: Any = () => reg) => QP.autoAcceptDecision({ id: 'A', status: 'proposed', class: 'K', added_by: 'T-1', ...over }, rules, { tasks, plans });
    for (const over of [{ plan: 'PL-1' }, { split_from: 'T-2' }, { merged_from: ['T-2'] }, link]) expect(decide(over), JSON.stringify(over)).toMatchObject({ accept: false, reason: expect.stringContaining('from an imported issue') });
    for (const over of [{ plan: 'PL-OWN' }, { split_from: 'T-1' }, { merged_from: ['T-1'] }, {}]) expect(decide(over).accept, JSON.stringify(over)).toBe(true);
    // A plan or a task that cannot be read may be from an issue.
    const lost = { accept: false, reason: expect.stringContaining('cannot be read') };
    for (const plans of [undefined, () => null, () => JSON.parse('{ not json')]) expect(QP.autoAcceptDecision({ id: 'A', status: 'proposed', class: 'K', plan: 'PL-OWN' }, rules, { tasks, plans })).toMatchObject(lost);
    expect(decide({ split_from: 'GONE' })).toMatchObject(lost);
  });

  it('the note of a triage is marked by where the task came from', () => {
    const note = (over: Any, plans?: Any) => {
      const q: Any = { tasks: [{ id: 'A', title: 'A', class: 'K', status: 'waiting', ...over }] };
      T.recordVerdict(q, 'A', { verdict: 'adjust', note: 'the words', now: iso(now), plans });
      return q.tasks[0].bonus[0].text.includes("not the owner's word");
    };
    const link = { issue: { repo: 'acme/tool', number: 1 } };
    const reg = { entries: [{ id: 'PL-1', ...link }, { id: 'PL-OWN' }] };
    expect([note(link), note({ ...link, plan: 'PL-OWN' }, () => reg), note({ plan: 'PL-1' }, () => reg), note({ plan: 'PL-OWN' })]).toEqual([false, false, true, true]);
    expect([note({ added_by: 'issue import agent' }), note({ added_by: 'hook:linear' }), note({ merged_from: ['GONE'] }), note({}), note({ added_by: 'owner' })]).toEqual([true, true, true, false, false]);
  });

  it('each import of a plugin item with a check keeps the marks too', () => {
    ST.updateStore(dir, (s: Any) => ST.mergeFetched(s, 'linear', [{ key: 'ENG-1', title: 'Item', url: 'https://linear.example/ENG-1', author: 'Ada', createdAt: iso(T0), updatedAt: iso(T0) }], { now: iso(T0) }));
    change((all) => (all['linear:ENG-1'].check = check()));
    const t = { ...IA.proposalFor(items()['linear:ENG-1']), status: 'proposed' };
    expect(accepts(t)).toBe(false);
    expect(GI.originOf(t)).toBe('issue');
  });
});
