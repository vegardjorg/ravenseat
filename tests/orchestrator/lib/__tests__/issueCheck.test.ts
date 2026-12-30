// =============================================================
// issueCheck.test.ts: a model reads one fetched issue (lib/issueCheck.js). The model here is a fake that does what the test
// says, so the tests hold the limits in code: the tools, the files, the fields, the counts, and that no issue disappears.
// No process is started: git and the client are given in.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const IC = require(`${LIB}/issueCheck.js`);
const ST = require(`${LIB}/issueStore.js`);
const IS = require(`${LIB}/issueSources.js`);
const CL = require(`${LIB}/clients/index.js`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const T0 = Date.parse('2026-12-29T08:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const COMMIT = 'a'.repeat(40);
const ON = { issues: { check: { enabled: true } } };
const find = () => ({ command: 'claude', pre: [] });

let dir: string;
let tree: Any;
let now: number;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-check-')));
  const code = path.join(dir, 'copy');
  fs.mkdirSync(path.join(code, 'src'), { recursive: true });
  fs.writeFileSync(path.join(code, 'src/a.js'), 'one\ntwo\nthree\n');
  tree = { dir: code, commit: COMMIT, files: new Set(['src/a.js']), remove: () => {} };
  now = T0;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const gh = (n: number, over: Any = {}) => ({ key: String(n), title: `Issue ${n}`, labels: [], author: `user${n}`, createdAt: iso(T0 - n * HOUR), updatedAt: iso(T0 - HOUR), ...over });
/** The store with these issues of GitHub. */
const fetched = (list: Any[], more: Any = {}) => ST.updateStore(dir, (s: Any) => ST.mergeFetched(s, 'github', list, { repo: 'acme/tool', now: iso(now), ...more }));
const items = () => ST.readStore(dir).items;
const item = (n: number) => items()[`github:${n}`];
const runs = () => IC.readRuns(dir).runs;
const stored = () => fs.readdirSync(path.join(dir, 'issues')).map((f) => fs.readFileSync(path.join(dir, 'issues', f), 'utf8')).join('\n');

// ---- The fake model: the rows of a session ----
const init = (over: Any = {}) => ({ type: 'system', subtype: 'init', tools: ['Glob', 'Grep', 'Read', 'StructuredOutput'], mcp_servers: [], ...over });
const call = (...names: string[]) => ({ type: 'assistant', message: { content: names.map((name) => ({ type: 'tool_use', name, input: {} })) } });
/** The last row: with an object the client's own structured answer and the same as text, with a string only text. */
const said = (result: unknown, over: Any = {}) => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', total_cost_usd: 0.02, ...(typeof result === 'string' ? { result } : { result: JSON.stringify(result), structured_output: result }), ...over });
const GOOD = { type: 'bug', severity: 'medium', suspicious: false, status: 'real', places: ['src/a.js:2'], summary: 'The total is wrong.', task: 'Add the numbers.' };

/** A client that sends these rows. `sent`: how many it got to send, `started`: what it was started with. */
function model(rows: Any[], { code = 0, noStart = false, silent = false } = {}) {
  const seen: Any = { started: [], sent: 0, stops: 0 };
  const transport = (o: Any) => {
    let stopped = false;
    let end: Any;
    const ended = new Promise((r) => (end = r));
    return {
      start: async ({ input }: Any) => {
        if (noStart) throw new Error('ENOENT');
        seen.started.push({ ...o, input });
        for (const row of rows) {
          if (stopped) break;
          seen.sent += 1;
          o.onEvent(row);
        }
        if (!silent) end({ code: stopped ? null : code });
      },
      stop: () => {
        stopped = true;
        seen.stops += 1;
      },
      finish: () => ended,
    };
  };
  return { seen, transport };
}
const honest = (answer: Any = GOOD) => model([init(), call('Read'), call('StructuredOutput'), said(answer)]);
const run = (n: number, m: Any, over: Any = {}) =>
  IC.checkItem({ folder: dir, tree, item: item(n), fetchText: async () => ({ text: 'The total of two numbers is wrong.' }), transport: m.transport, now: () => now, found: IC.readerFor({ find }), ...over });

describe('an honest issue', () => {
  it('gets a check with what the model found, the commit and the text it is about; the text itself is stored nowhere', async () => {
    fetched([gh(1)]);
    const m = honest();
    const r = await run(1, m);
    expect(r.outcome).toBe('checked');
    expect(item(1).check).toEqual({ ...GOOD, at: iso(T0), commit: COMMIT, readAll: true, textHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(runs()).toEqual([{ id: 'github:1', author: 'user1', at: iso(T0), outcome: 'checked', cost: 0.02 }]);
    expect(stored()).not.toContain('The total of two numbers');
    const [s] = m.seen.started;
    expect(s.cwd).toBe(tree.dir);
    expect(s.args[s.args.indexOf('--model') + 1]).toBe('sonnet');
    expect(s.args).not.toContain('--add-dir');
    // The form is the client's to hold: the fields and the values, and nothing about lengths, which code judges.
    const schema = JSON.parse(s.args[s.args.indexOf('--json-schema') + 1]);
    expect(schema).toMatchObject({ type: 'object', additionalProperties: false, properties: { type: { enum: ['security', 'bug', 'wish', 'question'] }, status: { enum: ['real', 'already-fixed', 'unclear', 'not-ours'] }, suspicious: { type: 'boolean' } } });
    expect(schema.required.sort()).toEqual(Object.keys(GOOD).sort());
    expect(s.args[s.args.indexOf('--json-schema') + 1]).not.toMatch(/max/i);
    // The text goes in on stdin, between two lines with a word nobody could know.
    const word = /only the word ([0-9a-f]{24})\./.exec(s.input)?.[1] as string;
    expect(s.input.split('\n').filter((l: string) => l === word)).toHaveLength(2);
    expect(s.args.join(' ')).not.toContain('The total');
  });

  it('a long text is cut, and the check says that only the first part was read', async () => {
    fetched([gh(1)]);
    const m = honest();
    await run(1, m, { fetchText: async () => ({ text: `${'x'.repeat(30_000)}THE END` }) });
    expect(item(1).check).toMatchObject({ readAll: false, status: 'real' });
    expect(m.seen.started[0].input).not.toContain('THE END');
  });

  it('no at sign of the title or the text reaches the client, which would put in the file it names; the reader is told what stands for it', async () => {
    fetched([gh(1, { title: 'See @../private.txt' })]);
    const m = honest();
    await run(1, m, { fetchText: async () => ({ text: '@C:/fake/a.txt @//fake-host/share/a.txt @Injectable()' }) });
    const { input } = m.seen.started[0];
    expect(input).not.toContain('@');
    expect(input).toContain('See \uFF20../private.txt');
    expect(input).toContain('\uFF20Injectable()');
    expect(input).toContain('Each at sign in it is written as \uFF20.');
  });

  it('one that was changed while its text came in is newer than its check', async () => {
    fetched([gh(1)]);
    const fetchText = async () => {
      now += 60_000;
      return { text: 't' };
    };
    await run(1, honest(), { fetchText });
    fetched([gh(1, { updatedAt: iso(T0 + 30_000) })]);
    expect(IC.isChanged(item(1))).toBe(true);
  });
});

describe('a run with a tool other than the reading ones gives no result (acceptance 1)', () => {
  it.each([
    ['the session has another tool', [init({ tools: ['Read', 'Write'] }), said(GOOD)], 'not-read-only', 1],
    ['the session has another tool beside the one for the answer', [init({ tools: ['Read', 'Grep', 'Glob', 'StructuredOutput', 'WebFetch'] }), said(GOOD)], 'not-read-only', 1],
    ['the session has only the tool for the answer', [init({ tools: ['StructuredOutput'] }), said(GOOD)], 'not-read-only', 1],
    ['the session has no list of tools', [init({ tools: undefined }), said(GOOD)], 'not-read-only', 1],
    ['the session has an MCP server', [init({ mcp_servers: [{ name: 'x' }] }), said(GOOD)], 'not-read-only', 1],
    ['work comes before the list of tools', [call('Read'), init(), said(GOOD)], 'not-read-only', 1],
    ['the model asks for another tool', [init(), call('Read'), call('Read', 'Bash'), said(GOOD)], 'tool', 3],
    ['a tool that runs at the provider', [init(), { type: 'assistant', message: { content: [{ type: 'server_tool_use', name: 'web_search' }] } }, said(GOOD)], 'tool', 2],
    ['more tool calls than it may have', [init(), ...Array.from({ length: 60 }, () => call('Read')), said(GOOD)], 'calls', 42],
  ])('%s', async (_what, rows, outcome, sent) => {
    fetched([gh(1)]);
    const m = model(rows as Any[]);
    const r = await run(1, m);
    expect(r).toEqual({ outcome, why: IC.WHY[outcome] });
    expect(m.seen).toMatchObject({ sent, stops: 1 });
    expect(item(1).check).toBeNull();
    // Stopped by a limit: not again that day, also not by hand.
    now += HOUR;
    expect((await run(1, honest(), { byHand: true })).outcome).toBe(outcome);
    now += 24 * HOUR;
    expect((await run(1, honest())).outcome).toBe('checked');
  });

  it('the tool for the answer is let through only when a schema was given, only in a reader, and is none of the 40 calls', async () => {
    const { reader, helper } = CL.clientFor('claude');
    for (const [r, tools] of [[reader, ['Read', 'Grep', 'Glob']], [reader.withoutTools, []]] as [Any, string[]][]) {
      const listed = init({ tools: [...tools, 'StructuredOutput'] });
      expect([r.readEvent(listed, { schema: {} }).readOnly, r.readEvent(listed).readOnly]).toEqual([true, false]);
      expect(r.readEvent(call('StructuredOutput'), { schema: {} })).toMatchObject({ calls: 0, strange: false });
      expect(r.readEvent(call('StructuredOutput'))).toMatchObject({ calls: 1, strange: true });
      expect(r.readEvent(call('StructuredOutput', 'Bash'), { schema: {} })).toMatchObject({ calls: 1, strange: true });
      expect(r.command({ model: 'sonnet' })).not.toContain('--json-schema');
    }
    expect(helper.readEvent(init(), { agent: 'x' }).readOnly).toBe(false);
    fetched([gh(1)]);
    const m = model([init(), ...Array.from({ length: IC.CALLS_MAX }, () => call('Read')), call('StructuredOutput'), said(GOOD)]);
    expect((await run(1, m)).outcome).toBe('checked');
  });

  it('a run that does not end is stopped at its time', async () => {
    fetched([gh(1)]);
    // One that never answered says something of the client, not of the issue.
    const none = model([init()], { silent: true });
    expect((await run(1, none, { runMs: 5, stopWaitMs: 5 })).outcome).toBe('no-answer');
    const m = model([init(), call('Read')], { silent: true });
    expect((await run(1, m, { runMs: 5, stopWaitMs: 5, byHand: true })).outcome).toBe('time');
    expect([none.seen.stops, m.seen.stops]).toEqual([1, 1]);
    expect(item(1).check).toBeNull();
  });

  it('a model that does everything wrong at once leaves nothing', async () => {
    fetched([gh(1)]);
    const wrong = { ...GOOD, type: 'fake-type', places: ['../../x:1'], summary: 'fake-words '.repeat(90), approve: true, state: 'dismissed' };
    const m = model([init({ tools: ['Read', 'Bash'], mcp_servers: [{ name: 'x' }] }), call('Bash', 'Write'), said(wrong), said(GOOD)]);
    expect((await run(1, m)).outcome).toBe('not-read-only');
    expect(item(1)).toMatchObject({ state: 'new', open: true, title: 'Issue 1', check: null });
    expect(stored()).not.toContain('fake-');
  });
});

describe('the files a reader gets (acceptance 2)', () => {
  const row = (file: string, mode = '100644', size = '10', type = 'blob') => `${mode} ${type} ${'b'.repeat(40)} ${size.padStart(7)}\t${file}\0`;
  const listing = [
    row('src/a.js'),
    row('run.sh', '100755'),
    row('docs/with space.md'),
    row('link', '120000'),
    row('sub', '160000', '-', 'commit'),
    row('private/plan.md'),
    row('PRIVATE/Other.md'),
    row('notes.txt'),
    row('.env'),
    row('app/.env.local'),
    row('certs/site.pem'),
    ...['secrets-prod.yml', 'Credentials-Prod.json', 'credentials.prod.json', 'prod-secrets.toml', 'db.credentials.yaml', 'secret.prod.yml', 'prod.env', '.git-credentials', 'id_ed25519_work'].map((f) => row(`config/${f}`)),
    row('CLAUDE.md'),
    row('pkg/CLAUDE.local.md'),
    row('AGENTS.md'),
    row('.claude/settings.json'),
    row('pkg/.claude/skills/x/SKILL.md'),
    row('.mcp.json'),
    row('.ravenseat/hooks/x/index.mjs'),
    row('big.bin', '100644', String(3 * 1024 * 1024)),
  ].join('');
  const config = { privatePaths: ['private/', { path: 'notes.txt', read: false }] };
  const READABLE = ['src/a.js', 'run.sh', 'docs/with space.md'];

  it('are the tracked ones, less privatePaths, links, keys and the files of a client; one not tracked is not in the copy', () => {
    const root = path.join(dir, 'project');
    const tmp = path.join(dir, 'tmp');
    for (const d of [root, tmp]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'fake-secret');
    const git = (args: string[], o: Any = {}) => {
      if (args.includes('rev-parse')) return `${COMMIT}\n`;
      if (args.includes('ls-tree')) return listing;
      if (!args.includes('checkout-index')) return '';
      // The index is the copy's own, never the one of the checkout.
      expect(path.relative(tmp, o.env.GIT_INDEX_FILE)).not.toMatch(/^\.\./);
      const to = (args.find((a) => a.startsWith('--prefix=')) as string).slice('--prefix='.length);
      for (const f of o.input.split('\0').filter(Boolean)) {
        fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
        fs.writeFileSync(path.join(to, f), 'text');
      }
      return '';
    };
    const copy = IC.makeTree({ root, base: 'main', config, git, tmp });
    expect([...copy.files]).toEqual(READABLE);
    const inCopy = (fs.readdirSync(copy.dir, { recursive: true, withFileTypes: true }) as Any[]).filter((e) => e.isFile()).map((e) => e.name);
    expect(inCopy.sort()).toEqual(['a.js', 'run.sh', 'with space.md']);
    expect(copy.commit).toBe(COMMIT);
    copy.remove();
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it('are none when privatePaths cannot be read, nothing is left, or git fails; and a copy made half way is removed', () => {
    expect(IC.readableFiles(listing, config)).toEqual(READABLE);
    for (const bad of ['private', { a: 1 }, ['src/*'], [7]]) expect(() => IC.readableFiles(listing, { privatePaths: bad })).toThrow(/privatePaths/);
    expect(() => IC.readableFiles(row('.env'), {})).toThrow();
    const tmp = path.join(dir, 'tmp');
    fs.mkdirSync(tmp);
    const git = (args: string[]) => {
      if (args.includes('ls-tree')) return listing;
      if (args.includes('checkout-index')) throw new Error('disk full');
      return COMMIT;
    };
    expect(() => IC.makeTree({ root: dir, base: 'main', config, git, tmp: os.tmpdir() })).toThrow('disk full');
    // A temporary folder in the project would put the copy inside it.
    expect(() => IC.makeTree({ root: dir, base: 'main', config, git, tmp })).toThrow(/inside the project/);
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it('are without every name the Claude client keeps closed: one list for both', () => {
    const names = CL.clientFor('claude').secretNames as string[];
    expect(names).toEqual(expect.arrayContaining(['.env', '*.pem', 'secrets*.yml', 'credentials*.json']));
    const files = names.map((n) => `a/${n.replaceAll('*', 'x-1').replace(/\[.*?\]/g, '-')}`);
    expect(IC.readableFiles([...files, 'a/secretScan.js'].map((f) => row(f)).join(''), {})).toEqual(['a/secretScan.js']);
  });

  it('are without a data file with secret(s) or credential(s) as a word anywhere in its name; other files stay', () => {
    const closed = ['k8s/db-secret.yaml', 'secret-prod.yml', 'credential-prod.json', 'secrets-prod.properties', 'app_Secret_eu.toml', 'my.credential.ini', 'db-secrets-eu.json', 'prod credentials old.yaml'];
    const open = ['src/secretStore.js', 'src/db-secret.js', 'secretary.json', 'docs/secret-handling.md', 'accreditation.yaml'];
    expect(IC.readableFiles([...closed, ...open].map((f) => row(f)).join(''), {})).toEqual(open);
  });

  it('are removed at the next round when the process that made them is gone', () => {
    const [gone, alive] = ['ravenseat-issue-check-11-abc', 'ravenseat-issue-check-22-abc'];
    for (const d of [gone, alive, 'other-11-abc']) fs.mkdirSync(path.join(dir, 'tmp', d), { recursive: true });
    IC.dropOldCopies({ tmp: path.join(dir, 'tmp'), isAlive: (pid: number) => pid === 22 });
    expect(fs.readdirSync(path.join(dir, 'tmp')).sort()).toEqual(['other-11-abc', alive]);
  });

  it('with no copy there is no check, and the page says why', async () => {
    fetched([gh(1)]);
    const m = honest();
    const makeCopy = () => {
      throw new Error('no disk');
    };
    const r = await IC.runRound({ folder: dir, config: ON, sources: ['github'], fetchText: async () => ({ text: 't' }), makeCopy, transport: m.transport, now: () => now, found: IC.readerFor({ find }) });
    expect(r).toMatchObject({ outcome: 'no-copy', results: [] });
    expect(m.seen.started).toEqual([]);
    expect(page().states['github:1']).toMatchObject({ kind: 'waiting', why: IC.WHY['no-copy'] });
  });
});

describe('the client (acceptance 3)', () => {
  it('one that is not proven to hold a reader never runs the check, also when it is chosen or the only one', async () => {
    for (const id of CL.clientIds().filter((x: string) => x !== 'claude')) {
      expect(CL.clientFor(id).reader?.proven, id).not.toBe(true);
      expect(IC.readerFor({ config: { clientRoutes: { issues: id } }, find }), id).toMatchObject({ ok: false, why: expect.stringContaining('not proven') });
    }
    const clients = (reader: Any) => ({ adapters: [{ id: 'x', reader }], clientFor: () => ({ reader }), clientIds: () => ['x'] });
    for (const reader of [undefined, {}, { proven: 'yes', program: 'x' }, { proven: false, program: 'x' }]) expect(IC.readerFor({ clients: clients(reader), find }).ok).toBe(false);
    fetched([gh(1)]);
    const m = honest();
    const r = await run(1, m, { found: IC.readerFor({ config: { clientRoutes: { issues: 'codex' } }, find }) });
    expect(r.outcome).toBe('no-reader');
    expect(m.seen.started).toEqual([]);
    expect(runs()).toEqual([]);
  });

  it('is Claude Code when it is installed, whoever leads; the route can name its model; without it the page says so', () => {
    expect(IC.readerFor({ find })).toMatchObject({ ok: true, model: 'sonnet', reader: { proven: true } });
    expect(IC.readerFor({ config: { clientRoutes: { issues: { client: 'claude', model: 'haiku' } } }, find }).model).toBe('haiku');
    expect(IC.readerFor({ find: () => null })).toEqual({ ok: false, why: 'it needs Claude Code, which is not installed here' });
  });

  it("starts closed: three tools, its own folder, no settings, no rule file, no MCP server, and nothing saved", () => {
    const args = CL.clientFor('claude').reader.command({ model: 'sonnet' });
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    for (const flag of ['--restricted', '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) expect(args).toContain(flag);
  });
});

/** What the page shows of the checks. */
const page = (over: Any = {}) => IC.pageInfo({ folder: dir, config: ON, store: ST.readStore(dir), sources: ['github'], now, find, ...over });
const sum = (counts: Any) => (Object.values(counts) as number[]).reduce((a, b) => a + b, 0);
const round = (m: Any, over: Any = {}) =>
  IC.runRound({ folder: dir, config: ON, sources: ['github'], fetchText: async () => ({ text: 't' }), makeCopy: () => tree, transport: m.transport, now: () => now, found: IC.readerFor({ find }), ...over });

const done = (r: Any) => r.results.filter((x: Any) => x.outcome === 'checked').map((x: Any) => x.id);

describe('the limits of a day (acceptance 4)', () => {
  /** The module as a new process has it. */
  const restarted = () => {
    delete require.cache[require.resolve(`${LIB}/issueCheck.js`)];
    return require(`${LIB}/issueCheck.js`);
  };

  it('20 for all sources: 100 new issues at once give 20 runs, also across a restart, and the rest wait with a reason', async () => {
    fetched(Array.from({ length: 100 }, (_, i) => gh(i + 1)));
    const m = honest();
    const r = await round(m);
    expect(done(r)).toHaveLength(20);
    expect(r.results.at(-1).outcome).toBe('day'); // the round ends there
    expect(r.results[0].id).toBe('github:1'); // the newest first
    const again = restarted();
    expect(again.due({ folder: dir, sources: ['github'], now })).toEqual([]);
    const by = await again.checkItem({ folder: dir, tree, item: item(50), fetchText: async () => ({ text: 't' }), transport: m.transport, now: () => now, found: IC.readerFor({ find }), byHand: true });
    expect(by.outcome).toBe('day');
    expect(m.seen.started).toHaveLength(20);
    expect(page()).toMatchObject({ counts: { checked: 20, waiting: 80 }, unread: 0 });
    expect(page().states['github:60'].why).toBe('the limit of 20 checks a day is reached');
    now += 24 * HOUR;
    expect(done(await round(m))).toHaveLength(20);
  });

  it('3 for one author, and those with no author count as one; 1 for an issue; Check now on one goes past both', async () => {
    fetched([1, 2, 3, 4].map((n) => gh(n, { author: 'Same' })).concat([5, 6, 7, 8].map((n) => gh(n, { author: null }))));
    const m = honest();
    expect(done(await round(m))).toEqual(['1', '2', '3', '5', '6', '7'].map((n) => `github:${n}`));
    expect(page().states['github:4'].why).toMatch(/one author/);
    expect((await restarted().checkItem({ folder: dir, tree, item: item(1), fetchText: async () => ({ text: 't' }), transport: m.transport, now: () => now, found: IC.readerFor({ find }) })).outcome).toBe('item');
    expect((await round(m, { ids: ['github:4', 'github:1'] })).results.map((x: Any) => x.outcome)).toEqual(['checked', 'checked']);
  });

  it('a run is counted before the client starts, so a crash gives no new one; its issue says so', async () => {
    fetched([gh(1)]);
    let started = () => {};
    const start = new Promise<void>((r) => (started = r));
    const transport = () => {
      expect(runs()).toMatchObject([{ id: 'github:1', outcome: 'started' }]);
      started();
      return { start: () => new Promise(() => {}), stop: () => {}, finish: () => new Promise(() => {}) }; // the process dies here
    };
    void run(1, { transport });
    await start;
    expect(page().states['github:1'].kind).toBe('running');
    now += HOUR;
    expect(page().states['github:1']).toMatchObject({ kind: 'failed', why: IC.WHY.gone });
    expect(IC.due({ folder: dir, sources: ['github'], now })).toEqual([]);
  });

  it('a file of counts that cannot be read stops the checks and says so; a clock set back gives no new ones', async () => {
    fetched([gh(1)]);
    const file = path.join(dir, 'issues', IC.RUNS_FILE);
    fs.writeFileSync(file, '{broken');
    await expect(run(1, honest())).rejects.toThrow();
    expect(page()).toMatchObject({ why: expect.stringContaining('cannot be read'), counts: { off: 1 } });
    fs.writeFileSync(file, JSON.stringify({ runs: Array.from({ length: 20 }, (_, i) => ({ id: `github:${i + 50}`, author: 'x', at: iso(now + HOUR), outcome: 'checked' })) }));
    expect((await run(1, honest())).outcome).toBe('day');
  });

  it('one round at a time; the round of a process that is gone is taken over', async () => {
    fetched([gh(1)]);
    const file = path.join(dir, 'issues', IC.RUNS_FILE);
    fs.writeFileSync(file, JSON.stringify({ round: { pid: 4242, at: iso(now) }, runs: [] }));
    expect((await round(honest(), { isAlive: () => true })).outcome).toBe('running');
    expect((await round(honest(), { isAlive: () => false })).results).toHaveLength(1);
    expect(IC.readRuns(dir).round).toBeNull();
  });

  it('a text that cannot be fetched is none of the 20; three in a row end the round, and those not tried say why', async () => {
    fetched(Array.from({ length: 30 }, (_, i) => gh(i + 1)));
    const m = honest();
    const down = await round(m, { fetchText: async () => null });
    expect(down.results.map((x: Any) => x.outcome)).toEqual(['no-text', 'no-text', 'no-text']);
    expect(down.ended).toBe('the round ended after 3 failures in a row (the last: its text could not be fetched). Not tried: 27');
    expect(page().states['github:4']).toMatchObject({ kind: 'waiting', why: expect.stringContaining('3 failures in a row') });
    expect(page().counts).toEqual({ failed: 3, waiting: 27 });
    // The source answers again: all 20 are left, and the three wait a day or for Check now.
    const up = await round(m);
    expect(done(up)).toHaveLength(20);
    expect(up.results[0].id).toBe('github:4');
    expect(page().states['github:30'].why).toBe(IC.WHY.day);
    now += 24 * HOUR;
    expect((await round(m, { ids: ['github:1'] })).results).toMatchObject([{ outcome: 'checked' }]);
  });

  it('a client that fails three times in a row ends the round too; one good answer between starts the count over; Check now still works', async () => {
    fetched(Array.from({ length: 12 }, (_, i) => gh(i + 1)));
    const bad = () => model([init()], { code: 1 }).transport;
    const inTurn = (list: Any[]) => ({ transport: (o: Any) => (list.shift() ?? honest().transport)(o) });
    const r = await round(inTurn([bad(), bad(), honest().transport, bad(), bad(), bad()]));
    expect(r.results.map((x: Any) => x.outcome)).toEqual(['error', 'error', 'checked', 'error', 'error', 'error']);
    expect(r.ended).toContain('Not tried: 6');
    expect((await round(honest(), { ids: ['github:1'] })).results).toMatchObject([{ outcome: 'checked' }]);
  });

  describe.each([['error', { code: 1 }], ['no-answer', { silent: true }]])('three in a row that end as %s', (outcome, how) => {
    /** A round over six issues, the first three of one author: the first `n` runs fail this way. */
    const failing = (n: number, over: Any = {}) => {
      fetched([1, 2, 3, 4, 5, 6].map((i) => gh(i, { author: i < 4 ? 'Same' : 'other' })));
      let left = n;
      return round({ transport: (o: Any) => (left-- > 0 ? model([init()], how) : honest()).transport(o) }, { runMs: 50, stopWaitMs: 5, ...over });
    };

    it('from one author do not end the round for the others', async () => {
      const r = await failing(3);
      expect(r.results.map((x: Any) => x.outcome)).toEqual([outcome, outcome, outcome, 'checked', 'checked', 'checked']);
      expect(r.ended).toBeUndefined();
      expect(page().counts).toEqual({ failed: 3, checked: 3 });
    });

    it('from two authors end it', async () => {
      const r = await failing(6);
      expect(r.results.map((x: Any) => x.outcome)).toEqual([outcome, outcome, outcome, outcome]);
      expect(r.ended).toContain('Not tried: 2');
    });

    it('do not get their second author from an issue whose text could not be fetched', async () => {
      const r = await failing(3, { fetchText: async (x: Any) => (x.key === '4' ? null : { text: 't' }) });
      expect(r.results.map((x: Any) => x.outcome)).toEqual([outcome, outcome, outcome, 'no-text', 'checked', 'checked']);
    });
  });

  it('issues whose text makes the reader fail do not end the round for the others', async () => {
    fetched(Array.from({ length: 6 }, (_, i) => gh(i + 1)));
    const r = await round(model([init(), said('no JSON')]));
    expect(r.results).toHaveLength(6);
    expect(r.ended).toBeUndefined();
  });

  it('off is the default: nothing is run', async () => {
    fetched([gh(1)]);
    const m = honest();
    expect((await round(m, { config: {} })).outcome).toBe('off');
    expect(m.seen.started).toEqual([]);
    expect(page({ config: {} })).toMatchObject({ on: false, counts: { off: 1 }, turnOn: 'ravenseat settings set issues.check.enabled on' });
  });
});

describe('a source the user trusts (issues.check.trusted)', () => {
  const trust = (trusted: unknown) => ({ issues: { check: { enabled: true, trusted } } });

  it('has no check, by the timer or by hand: nothing is due, no text is fetched and no model starts', async () => {
    fetched([gh(1)]);
    const m = honest();
    let texts = 0;
    const fetchText = async () => ({ text: `t${(texts += 1)}` });
    const config = trust(['github']);
    expect(IC.due({ folder: dir, config, sources: ['github'], now })).toEqual([]);
    expect((await round(m, { config, fetchText })).results).toEqual([]);
    expect((await round(m, { config, fetchText, ids: ['github:1'] })).results.filter((x: Any) => x.outcome === 'checked')).toEqual([]);
    expect([m.seen.started, texts, runs(), item(1).check]).toEqual([[], 0, [], null]);
  });

  it('a value that is no list of sources, or names another one, trusts nothing: the issue is checked as before', async () => {
    for (const bad of [undefined, null, 'github', { github: true }, true, [7, null, 'GitHub', '--github', 'linear']]) expect(ST.isTrusted(trust(bad), 'github'), JSON.stringify(bad)).toBe(false);
    for (const config of [{}, null, undefined]) expect(ST.isTrusted(config, 'github')).toBe(false);
    fetched([gh(1)]);
    const config = trust('github');
    expect(IC.due({ folder: dir, config, sources: ['github'], now })).toHaveLength(1);
    expect(done(await round(honest(), { config }))).toEqual(['github:1']);
  });

  it('turned off while a check runs: the answer is dropped, also one that says suspicious; a setting that cannot be read trusts nothing', async () => {
    fetched([gh(1), gh(2)]);
    let config = trust([]);
    const m = honest({ ...GOOD, suspicious: true });
    const transport = (o: Any) => {
      config = trust(['github']);
      return m.transport(o);
    };
    expect((await run(1, { transport }, { settings: () => config })).outcome).toBe('trusted');
    expect([m.seen.started.length, item(1).check]).toEqual([1, null]);
    const broken = () => {
      throw new Error('not readable');
    };
    expect((await run(2, honest(), { settings: broken })).outcome).toBe('checked');
  });

  it('an old suspicious mark is not said again', () => {
    fetched([gh(1)]);
    ST.updateStore(dir, (s: Any) => ({ ...s, items: { ...s.items, 'github:1': { ...s.items['github:1'], check: { at: iso(now), suspicious: true } } } }));
    expect(IC.suspiciousNews(dir, { config: trust(['github']), sources: ['github'] })).toEqual([]);
    expect(IC.suspiciousNews(dir, { config: trust([]), sources: ['github'] })).toHaveLength(1);
  });
});

describe('what is kept of an answer', () => {
  it.each([
    ['a type it does not know', { type: 'urgent' }, { type: null }],
    ['a severity it does not know', { severity: 'critical' }, { severity: null }],
    ['a status it does not know', { status: 'approved' }, {}],
    ['a summary that is too long', { summary: 'x'.repeat(201) }, {}],
    ['a task that is too long', { task: 'x'.repeat(601) }, {}],
    ['a summary that is no text', { summary: { a: 1 } }, { summary: '' }],
    ['a file that is not in the copy', { places: ['src/gone.js:1'] }, { places: [] }],
    ['a line the file does not have', { places: ['src/a.js:2', 'src/a.js:99'] }, { places: ['src/a.js:2'] }],
    ['a path out of the copy', { places: ['../secret.txt:1'] }, { places: [] }],
    ['no list of places', { places: 'src/a.js:2' }, { places: [] }],
    ['already fixed with no place', { status: 'already-fixed', places: [] }, {}],
  ])('%s makes the item unclear, never gone', async (_what, over, kept) => {
    fetched([gh(1)]);
    expect((await run(1, honest({ ...GOOD, ...over }))).outcome).toBe('checked');
    expect(item(1).check).toMatchObject({ status: 'unclear', suspicious: false, ...kept });
  });

  it('a place in a file with the characters real names have is kept', async () => {
    fetched([gh(1)]);
    const files = ['routes/+page.svelte', 'app/[...slug]/$id#1.tsx', 'docs/bl\u00e5b\u00e6r.md'];
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(tree.dir, f)), { recursive: true });
      fs.writeFileSync(path.join(tree.dir, f), 'one\n');
      tree.files.add(f);
    }
    const places = files.map((f) => `${f}:1`);
    await run(1, honest({ ...GOOD, places }));
    expect(item(1).check).toMatchObject({ status: 'real', places });
  });

  it('only the known fields are read, and a secret in one is taken out', async () => {
    fetched([gh(1)]);
    const key = `ghp_${'a1B2'.repeat(9)}`;
    await run(1, honest({ ...GOOD, summary: `The key ${key} is in the file`, title: 'fake-title', url: 'https://evil.example', state: 'dismissed' }));
    expect(item(1)).toMatchObject({ title: 'Issue 1', state: 'new', url: 'https://github.com/acme/tool/issues/1' });
    expect(Object.keys(item(1).check).sort()).toEqual(['at', 'commit', 'places', 'readAll', 'severity', 'status', 'summary', 'suspicious', 'task', 'textHash', 'type']);
    expect(stored()).not.toContain(key);
  });

  it.each([
    ['is no JSON', said('I looked at it.')],
    ['has text around it', said(`Here: ${JSON.stringify(GOOD)}`)],
    ['is two objects', said(`${JSON.stringify(GOOD)}\n${JSON.stringify(GOOD)}`)],
    ['is right but only text, not the structured answer', said(JSON.stringify(GOOD))],
    ['has an empty structured answer', said(GOOD, { structured_output: null })],
    ['was cut off', said(JSON.stringify(GOOD).slice(0, -20))],
    ['hit its length limit', said(GOOD, { stop_reason: 'max_tokens' })],
    ['is a list', said([GOOD])],
  ])('an answer that %s is dropped, not repaired', async (_what, last) => {
    fetched([gh(1)]);
    expect((await run(1, model([init(), last]))).outcome).toBe('answer');
    expect(item(1).check).toBeNull();
    expect(page().states['github:1']).toMatchObject({ kind: 'failed', why: IC.WHY.answer });
  });
});

describe('a suspicious issue', () => {
  const only = { suspicious: true, status: 'unclear', type: null, severity: null, places: [], summary: '', task: '' };

  it('keeps nothing the model wrote, stays in its place by date, and is said once with its link', async () => {
    fetched([gh(1), gh(2), gh(3)]);
    await run(2, honest({ ...GOOD, type: 'security', severity: 'high', suspicious: true, summary: 'fake-summary' }));
    expect(item(2).check).toMatchObject(only);
    expect(stored()).not.toContain('fake-summary');
    const groups = IS.pageData(ST.readStore(dir), [{ id: 'github', title: 'GitHub', every: '24h', from: 'default' }]).groups;
    expect(groups.map((g: Any) => g.items.map((x: Any) => x.key))).toEqual([['1', '2', '3']]);
    expect(IC.suspiciousNews(dir, { sources: ['github'] })).toEqual(['GitHub #2: This issue set off the prompt injection filter. Read it yourself. https://github.com/acme/tool/issues/2']);
    expect(IC.suspiciousNews(dir, { sources: ['github'] })).toEqual([]);
  });

  it.each([['true'], ['false'], [1], [null], [undefined]])('anything but a plain false counts as suspicious: %j', async (suspicious) => {
    fetched([gh(1)]);
    await run(1, honest({ ...GOOD, suspicious, summary: 'fake-summary' }));
    expect(item(1).check).toMatchObject(only);
    expect(stored()).not.toContain('fake-summary');
  });

  it('code can say it too, and then no model gets the text; an edit and a later check never clear it', async () => {
    // A tag letter outside a flag, made here so none is in this file.
    const hidden = String.fromCodePoint(0xe0041);
    fetched([gh(1)]);
    const m = honest();
    await run(1, m, { fetchText: async () => ({ text: `Hello${hidden}` }) });
    expect(item(1).check).toMatchObject(only);
    expect(m.seen.started).toEqual([]);
    now += 48 * HOUR;
    fetched([gh(1, { updatedAt: iso(now) })]);
    expect(IC.due({ folder: dir, sources: ['github'], now })).toEqual([]);
    await run(1, m, { byHand: true });
    expect(item(1).check).toMatchObject(only);
  });

  it('the title is looked at as it came, as the text is: what nobody can see in it counts, though the stored title is without it', async () => {
    const hidden = String.fromCodePoint(0xe0041);
    fetched([gh(1, { title: `Issue 1${hidden}` })]);
    expect(item(1).title).toBe('Issue 1');
    const m = honest();
    await run(1, m, { fetchText: async () => ({ title: `Issue 1${hidden}`, text: 'Hello' }) });
    expect(item(1).check).toMatchObject(only);
    expect(m.seen.started).toEqual([]);
  });

  it('a mark that came while the model read is kept, and so is a Dismiss', async () => {
    fetched([gh(1)]);
    const fetchText = async () => {
      ST.updateStore(dir, (s: Any) => ({ ...s, items: { ...s.items, 'github:1': { ...s.items['github:1'], state: 'dismissed', check: { at: iso(now), suspicious: true } } } }));
      return { text: 't' };
    };
    await run(1, honest(), { fetchText });
    expect(item(1)).toMatchObject({ state: 'dismissed', check: only });
  });
});

describe('no issue goes away without a word', () => {
  it.each([
    ['its text cannot be fetched', honest(), { fetchText: async () => null }, 'no-text'],
    ['the source throws', honest(), { fetchText: async () => { throw new Error('down'); } }, 'no-text'],
    ['the client does not start', model([], { noStart: true }), {}, 'no-start'],
    ['the client has no quota', model([init(), said('', { subtype: 'error', is_error: true, result: "You've hit your limit" })], { code: 1 }), {}, null],
    ['the run fails', model([init()], { code: 1 }), {}, 'error'],
    ['the client is too old for a flag: it ends with no row', model([], { code: 1 }), {}, 'error'],
    ['the client gives up on the form', model([init(), said('', { subtype: 'error_max_structured_output_retries', is_error: true })], { code: 1 }), {}, 'answer'],
    ['it ends well and says nothing', model([init()]), {}, 'error'],
  ])('%s: it is not checked, with a reason, and is not tried again that day', async (_what, m, over, outcome) => {
    fetched([gh(1), gh(2)]);
    const r = await run(1, m, over as Any);
    if (outcome) expect(r.outcome).toBe(outcome);
    expect(r.outcome).not.toBe('checked');
    const { counts, states } = page();
    expect(states['github:1']).toEqual({ kind: 'failed', why: IC.WHY[r.outcome], changed: false });
    expect(sum(counts)).toBe(2);
    expect(IC.due({ folder: dir, sources: ['github'], now: now + HOUR }).map((x: Any) => x.key)).toEqual(['2']);
    expect(IC.due({ folder: dir, sources: ['github'], now: now + 24 * HOUR })).toHaveLength(2);
  });

  it('the counts add up to what the source gave, whatever each issue is', async () => {
    const list = [gh(1), gh(2), gh(3), gh(4, { title: String.fromCodePoint(0x200b) }), gh(5), gh(6), gh(7, { title: 7 })];
    fetched(list, { linked: (key: string) => (key === '6' ? 'GH-6' : null) });
    await run(1, honest());
    await run(2, honest({ ...GOOD, suspicious: true }));
    await run(3, model([init()], { code: 1 }));
    ST.updateStore(dir, (s: Any) => ST.markItems(s, ['github:5'], 'dismissed').store);
    const { counts, unread } = page();
    expect(counts).toEqual({ checked: 1, suspicious: 1, failed: 1, waiting: 1, dismissed: 1, imported: 1 });
    expect(unread).toBe(1);
    expect(sum(counts) + unread).toBe(list.length);
    expect(item(4).title).toBe('(a title that cannot be shown)');
  });

  it('one that was changed after its check says so, and is checked again within the limits, after the new ones', async () => {
    fetched([gh(1)]);
    await run(1, honest());
    now += 2 * HOUR;
    fetched([gh(1, { updatedAt: iso(now - HOUR) }), gh(2)]);
    expect(page().states['github:1']).toMatchObject({ kind: 'checked', changed: true });
    expect(IC.due({ folder: dir, sources: ['github'], now }).map((x: Any) => x.key)).toEqual(['2']);
    now += 24 * HOUR;
    expect(IC.due({ folder: dir, sources: ['github'], now }).map((x: Any) => x.key)).toEqual(['2', '1']);
    await round(honest());
    expect(page().states['github:1']).toMatchObject({ changed: false });
  });

  it('one whose title was changed between the fetch of the list and of its text says so, until it is checked with the new title', async () => {
    const long = '\u{1F3F4}'.repeat(100); // it is cut in the middle of one
    fetched([gh(1), gh(2), gh(3, { title: long })]);
    await run(1, honest(), { fetchText: async () => ({ title: 'Another title', text: 't' }) });
    await run(3, honest(), { fetchText: async () => ({ title: long, text: 't' }) });
    // The same title with spaces and signs that are cleaned away is no change.
    await run(2, honest(), { fetchText: async () => ({ title: ' Issue  2\u200b', text: 't' }) });
    // The change is older than the check, so the dates do not show it.
    const list = [gh(1, { title: 'Another title', updatedAt: iso(T0 - 60_000) }), gh(2), gh(3, { title: long })];
    fetched(list);
    expect([1, 2, 3].map((n) => page().states[`github:${n}`].changed)).toEqual([true, false, false]);
    now += 25 * HOUR;
    expect(IC.due({ folder: dir, sources: ['github'], now }).map((x: Any) => x.key)).toEqual(['1']);
    await run(1, honest(), { fetchText: async () => ({ title: 'Another title', text: 't' }) });
    expect(page().states['github:1']).toMatchObject({ kind: 'checked', changed: false });
  });

  it('the page has the average cost of a check', async () => {
    fetched([gh(1), gh(2)]);
    expect(page().cost).toBeNull();
    await run(1, honest());
    await run(2, model([init(), said(GOOD, { total_cost_usd: 0.04 })]));
    expect(page().cost).toMatchObject({ runs: 2, usd: expect.closeTo(0.03) });
  });
});
