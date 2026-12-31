// =============================================================
// clientTable.test.ts: lib/clients/table.js, the one list of what each client is (ACP-LISTS-1).
//   - a made-up third client in the table is known by every module that reads it. The modules are loaded anew with that table and
//     with a registry that has an adapter for it, and put back afterwards
//   - the protected paths, the files a reader of issues never gets and the order reviewers are chosen in are what they were when
//     each module had a list of its own
// That a hook loads the table and no adapter is in hookWeight.test.ts; the page with a made-up agent is in boardAdvReview.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// The two board modules are loaded here with the real table, so that what they import has it too; the case below loads only the
// two themselves anew (?acme), and nothing with the made-up client is left for the next test file in this thread.
import '../../../../plugin/scripts/orchestrator/queue-board/data/advReview.mjs';
import '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = (file: string) => require(path.join(ORCH, 'lib', file)) as any;
const { CLIENTS } = load('clients/table.js');
const REGISTRY = load('clients/index.js');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'client-table-'));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const ACME = {
  name: 'Acme',
  company: 'Acme Inc',
  program: { bin: 'acme', folder: ['APPDATA', 'acme'] },
  signIn: { command: 'acme login', args: ['whoami'], keys: ['ACME_KEY'] },
  models: () => ['acme-1'],
  settingsPaths: ['ACME.md', '.acme/'],
};

/** The files of the plugin in node's module cache, whatever the case of the drive letter (an .mjs file can have the other). */
const ours = () => Object.keys(require.cache).filter((f) => f.toLowerCase().startsWith(ORCH.toLowerCase() + path.sep));

/** Every module of the plugin loaded anew with `acme` in the table and in the registry; returns what puts the real ones back. */
function withAcme(acme: object) {
  const saved = ours().map((f) => [f, require.cache[f]] as const);
  for (const [f] of saved) delete require.cache[f];
  for (const root of new Set([ORCH, ORCH[0].toLowerCase() + ORCH.slice(1), ORCH[0].toUpperCase() + ORCH.slice(1)])) {
    const [table, index] = ['table.js', 'index.js'].map((f) => path.join(root, 'lib', 'clients', f));
    require(table);
    require.cache[table]!.exports = { CLIENTS: Object.freeze({ ...CLIENTS, acme }) };
    const real = require(index) as any;
    const codex = real.clientFor('codex');
    const adapter = {
      id: 'acme',
      capabilities: { resume: true, usage: true },
      readiness: {},
      helper: { program: 'acme', script: null },
      reviewReady: () => ({ ok: true, reason: null }),
      reviewRun: () => ({}),
      readOutput: (...a: unknown[]) => ({ ...codex.readOutput(...a), client: 'acme' }),
      events: { ...codex.events, agentRow: (state: object, o: object) => ({ ...codex.events.agentRow(state, o), client: 'acme' }) },
      hooksSetUp: () => true,
    };
    // What the registry says of its execution is what it says of Codex.
    const of = Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? (id: unknown, ...rest: unknown[]) => v(id === 'acme' ? 'codex' : id, ...rest) : v]));
    require.cache[index]!.exports = {
      ...of,
      clientIds: () => [...real.clientIds(), 'acme'],
      clientFor: (id: unknown) => (id === 'acme' ? adapter : real.clientFor(id)),
    };
  }
  return () => {
    for (const f of ours()) delete require.cache[f];
    for (const [f, m] of saved) require.cache[f] = m;
  };
}

const row = (file: string) => `100644 blob ${'b'.repeat(40)} ${'10'.padStart(7)}\t${file}\0`;
/** An attempt of this client with an output file of a run that ended. */
function ranBy(client: string, name = `${client}.jsonl`) {
  const out = path.join(home, name);
  fs.writeFileSync(out, [{ type: 'thread.started', thread_id: 't-1' }, { type: 'turn.started' }, { type: 'item.completed', item: { type: 'agent_message', text: 'RESULT status=DONE' } }, { type: 'turn.completed', usage: { input_tokens: 9, cached_input_tokens: 0, output_tokens: 3 } }].map((e) => JSON.stringify(e)).join('\n'));
  const at = new Date(Date.now() - 60_000).toISOString();
  return { id: 'T', status: 'running', attempts: [{ id: 'a1', client, state: 'running', round: 0, reserved: at, started: at, launched: { at, pid: 5, mode: 'local', output_file: out } }] };
}
/** What decides who reads the code: these clients can run here, and `host` leads and built it. */
const reviewDeps = (AR: any, host: string, there: string[], folder = home) => ({
  folder,
  config: {},
  now: () => 0,
  git: () => null,
  clients: {
    currentHost: () => host,
    runsAsAgent: (n: string) => n === 'claude' && host === 'claude',
    clientFor: (n: string) => ({ reviewReady: () => ({ ok: true, reason: null }), reviewRun: () => ({}), helper: { program: n, script: null } }),
  },
  resolve: (bin: string) => (there.includes(bin) ? { command: bin, pre: [] } : null),
});

describe('acceptance 1: a made-up client in the table is known in every place that reads it', () => {
  let back: () => void;
  beforeAll(() => {
    back = withAcme(ACME);
  });
  afterAll(() => back());

  it('advReview.js: it can be chosen, is tried last without a place of its own, and its company is said', () => {
    const AR = load('advReview.js');
    expect(AR.AGENTS).toEqual(['claude', 'codex', 'antigravity', 'opencode', 'grok', 'acme']);
    expect(AR.chooseAgents(['acme'])).toMatchObject({ agents: ['acme'], refused: [] });
    expect(AR.whoReads(reviewDeps(AR, 'claude', ['acme'])).recommended).toMatchObject({ name: 'acme', company: 'Acme Inc' });
    expect(AR.whoReads(reviewDeps(AR, 'claude', ['acme', 'antigravity'])).recommended.name).toBe('antigravity');
    expect(AR.goesWhere()).toMatch(/; acme sends it to Acme Inc$/); // cli/advReview.mjs prints it
  });

  it('clientPresence.js: it is looked for, has a row on the board and a sign-in row, and init and setup name it', async () => {
    const CP = load('clientPresence.js');
    const dir = path.join(home, 'acme');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'acme.cmd'), '');
    expect(CP.presence('acme', { env: { APPDATA: home, PATH: '', PATHEXT: '.cmd' }, platform: 'win32', savedPath: () => null })).toEqual({ bin: 'acme', where: 'folder', dir });
    const tasks = [{ id: 'A-1', status: 'waiting', client: 'acme' }];
    const rows = CP.clientRows({ tasks, config: {}, projectRoot: home, home, env: {}, cli: 'ravenseat', configFile: 'c' });
    expect(rows.map((r: any) => r.id)).toEqual(['codex', 'antigravity', 'opencode', 'grok', 'acme']);
    expect(rows[4]).toMatchObject({ name: 'Acme', provider: 'Acme Inc', bin: 'acme', hooks: true, openTasks: 1, used: true });
    const signIn = await CP.signInRows(tasks, {}, { host: 'claude', find: () => ({ command: 'x', pre: [] }), signedIn: async () => false });
    expect(signIn.map((r: any) => [r.status, r.message, r.fix])).toContainEqual(['WARN', 'Acme is not signed in, so work it is given stops at once', 'run this in your own terminal: acme login']);
    expect(CP.setupNext('acme', { data: home })).toMatch(/start Acme and ask it to take over the queue\.$/);
  });

  it('routeTable.js: its name, company, models and own sign-in command', async () => {
    const RT = load('routeTable.js');
    expect(RT.companies()).toContainEqual({ id: 'acme', name: 'Acme', company: 'Acme Inc' });
    const asked: string[][] = [];
    const runFile = (_c: string, args: string[], _o: object, done: (e: null, out: string, err: string) => void) => (asked.push(args), done(null, 'ok', ''));
    expect(await RT.askSignedIn('acme', { command: 'acme', pre: [] }, { env: {}, runFile })).toBe(true);
    expect(await RT.askSignedIn('acme', { command: 'acme', pre: [] }, { env: { ACME_KEY: 'fake-key' }, runFile })).toBeNull();
    expect(asked).toEqual([['whoami']]);
    const looks = await RT.clientLooks({ ids: ['acme'], host: 'claude', states: async () => ({ acme: { state: 'installed', dir: null } }), find: () => ({ command: 'acme', pre: [] }), signedIn: async () => true });
    expect(looks.acme).toMatchObject({ name: 'Acme', company: 'Acme Inc', why: null, models: ['acme-1'] });
  });

  it('trackActivity.js: the output of its runs is read with the reader of its adapter', () => {
    const TA = load('trackActivity.js');
    const t = ranBy('acme');
    expect(TA.launchedRows([t], []).map((r: any) => [r.event, r.client])).toEqual([['start', 'acme'], ['done', 'acme'], ['session', 'acme']]);
    expect(TA.launchedOutput(t.attempts[0])).toMatchObject({ client: 'acme' });
    expect(TA.launchedOutput(t.attempts[0])).not.toHaveProperty('unread');
  });

  it('queueConfig.js and the schema: its settings have a standard, and its folders are protected by default', () => {
    const { STANDARD } = load('queueConfig.js');
    expect(STANDARD.clients.acme).toEqual({ autoLaunch: false, launch: null });
    expect(STANDARD.protectedPaths).toEqual(expect.arrayContaining(ACME.settingsPaths));
    const { properties } = load('configSchema.js').buildSchema();
    expect(JSON.stringify(properties.protectedPaths)).toContain('".acme/"');
    expect(JSON.stringify(properties.clients)).toContain('acme');
  });

  it('mergeGuard.js and issueCheck.js: its folders stop a merge, and a reader of issues gets none of its files', () => {
    const MG = load('mergeGuard.js');
    expect(MG.AGENT_STEER).toEqual(expect.arrayContaining(ACME.settingsPaths));
    expect(MG.CORE_PROTECTED).not.toContain('.acme/');
    expect(load('issueCheck.js').readableFiles(['src/a.js', '.acme/x.json', 'sub/.acme/y', 'sub/ACME.md', 'acme/z.js'].map(row).join(''), {})).toEqual(['src/a.js', 'acme/z.js']);
  });

  it('the board: the agents that can be chosen, the demo rows and the words of the search', async () => {
    const { agentChoices } = (await import('../../../../plugin/scripts/orchestrator/queue-board/data/advReview.mjs?acme' as string)) as any;
    expect(agentChoices().at(-1)).toEqual({ name: 'acme', ok: true, reason: null, title: 'Acme', where: 'The code is sent to Acme Inc.', builtIn: false });

    const { settingRoutes } = (await import('../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs?acme' as string)) as any;
    const FILE = path.join(home, 'queue.json');
    fs.writeFileSync(FILE, JSON.stringify({ limits: {}, tasks: [], projects: {} }));
    const ctx = { FILE, CONFIG: {}, MAIN_TREE: home, demoOn: true, DEMO_PATHS: load('demoMode.js').paths(home), setup: () => ({ rules: [] }), json: (_r: unknown, status: number, body: any) => ({ status, body }) };
    const { body } = await settingRoutes(ctx).getSettings({}, {}, new URL('http://localhost/api/settings?part=clients'));
    expect(body.clients.list.map((r: any) => [r.id, r.state])).toEqual([['codex', 'installed'], ['antigravity', 'missing'], ['opencode', 'missing'], ['grok', 'missing'], ['acme', 'missing']]);

    const src = /^function clientWords\([\s\S]*?^\}/m.exec(fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'settings.js'), 'utf8'))![0];
    const words = new Function(`${src}\nreturn clientWords;`)(); // eslint-disable-line @typescript-eslint/no-implied-eval
    expect(words(body)).toMatchObject({ what: expect.stringMatching(/^Codex, Antigravity, OpenCode, Grok and Acme: installed or not/), keywords: expect.arrayContaining(['acme', 'acme inc']) });
    expect(words({ clients: { list: body.clients.list.slice(0, 2) } })).toEqual({
      what: 'Codex and Antigravity: installed or not, what they can do and how to set them up.',
      keywords: ['codex', 'antigravity', 'openai', 'google', 'client', 'runner'],
    });
    expect(words({ clients: {} }).what).toMatch(/^Other coding clients: installed or not/);
  });

  it('one that is on the floor is protected whatever the list of a project says', () => {
    const undo = withAcme({ ...ACME, onFloor: true });
    try {
      const MG = load('mergeGuard.js');
      expect(MG.CORE_PROTECTED).toEqual(expect.arrayContaining(ACME.settingsPaths));
      expect(MG.AGENT_STEER).not.toContain('.acme/');
    } finally {
      undo();
    }
  });
});

describe('the table and the registry', () => {
  it('have the same clients, and the programs the adapters start', () => {
    expect(Object.keys(CLIENTS)).toEqual(REGISTRY.clientIds());
    for (const id of Object.keys(CLIENTS)) for (const field of ['name', 'company']) expect(CLIENTS[id][field], `${id} ${field}`).toBeTruthy();
    // One that cannot say if it is signed in has only the command that signs it in, so it is never called signed in.
    for (const id of Object.keys(CLIENTS)) expect([CLIENTS[id].signIn, CLIENTS[id].signInWith].filter(Boolean), id).toHaveLength(1);
    expect(CLIENTS.codex.program.bin).toBe(load('clients/codex/facts.js').FLAGS.bin);
    expect(CLIENTS.antigravity.program.bin).toBe(load('clients/antigravity/facts.js').CLI_FLAGS.bin);
  });

  it('failure path: a run of a client that is not known is named with its file; without a file there is nothing to name', () => {
    const TA = load('trackActivity.js');
    const t = ranBy('nosuch');
    const file = t.attempts[0].launched.output_file;
    expect(TA.launchedOutput(t.attempts[0])).toEqual({ client: 'nosuch', attempt: 'a1', file, unread: 'this version of Ravenseat does not know that client' });
    const lines: string[] = [];
    const DONE = { line: 'RESULT status=DONE branch=queue/T', status: 'DONE', branch: 'queue/T', extra: {} };
    expect(TA.outputResult(t, DONE, { log: (l: string) => lines.push(l) })).toBe(DONE);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^NOTE T: the launched nosuch run .*does not know that client/);
    expect(TA.launchedRows([t], [])).toEqual([]);
    fs.rmSync(file);
    expect(TA.launchedOutput(t.attempts[0])).toBeNull();
  });
});

describe('acceptance 2: what is protected is what it was before the lists read the table', () => {
  const MG = load('mergeGuard.js');
  const { STANDARD } = load('queueConfig.js');

  it('the floor, and the files of other agent tools', () => {
    expect(MG.CORE_PROTECTED).toEqual([
      '.claude/', '**/.claude/', '.claude-plugin/', '.githooks/', '.husky/', 'lefthook.yml', '.lefthook.yml', 'lefthook-local.yml', 'CLAUDE.md', 'CLAUDE.local.md',
      'CLAUDE.queue.md', 'queue.config.json', 'settings.queue.json', 'scripts/orchestrator/', 'GEMINI.md', '.gemini/', '**/.gemini/', '.ravenseat/',
    ]);
    expect(MG.AGENT_STEER).toEqual(['AGENTS.md', '.agents/', '**/.agents/', '.cursor/', '**/.cursor/', '.codex/', 'opencode.json', 'opencode.jsonc', '.opencode/', '.grok/', '.github/copilot-instructions.md', '.mcp.json']);
  });

  it('the standard list, in the same order', () => {
    const from = STANDARD.protectedPaths.indexOf('AGENTS.md');
    expect(STANDARD.protectedPaths.slice(0, from)).toEqual([
      '.claude/', '**/.claude/', '.claude-plugin/', '.githooks/', '.husky/', 'lefthook.yml', '.lefthook.yml', 'lefthook-local.yml', '.github/', '.vscode/', '.mcp.json', '.ravenseat/', 'CLAUDE.md', 'CLAUDE.local.md',
    ]);
    expect(STANDARD.protectedPaths.slice(from, from + 15)).toEqual([
      'AGENTS.md', '.agents/', '**/.agents/', '.cursor/', '**/.cursor/', '.codex/', 'GEMINI.md', '.gemini/', '**/.gemini/', 'opencode.json', 'opencode.jsonc', '.opencode/', '.grok/', '.github/copilot-instructions.md', '.npmrc',
    ]);
    // The rest is not from the table. The schema file is made from the whole list, so it would show a lost one.
    const schema = JSON.parse(fs.readFileSync(load('configSchema.js').SCHEMA_FILE, 'utf8'));
    expect(schema.properties.protectedPaths.default).toEqual(STANDARD.protectedPaths);
  });

  it('the files a reader of issues never gets', () => {
    const BEFORE = /(^|\/)(\.claude|\.claude-plugin|\.agents?|\.codex|\.gemini|\.cursor|\.ravenseat)\/|(^|\/)(claude(\.local)?\.md|agents(\.override)?\.md|gemini\.md|\.mcp\.json|\.cursorrules|copilot-instructions\.md)$/i;
    const names = ['.claude', '.claude-plugin', '.agent', '.agents', '.codex', '.gemini', '.cursor', '.ravenseat', 'codex', 'gemini', 'xgemini', '.codexx', 'claude.md', 'CLAUDE.local.md', 'AGENTS.md', 'agents.override.md', 'GEMINI.md', 'geminixmd',
      '.mcp.json', '.cursorrules', 'copilot-instructions.md', 'README.md'];
    const files = names.flatMap((n) => [n, `${n}/a.js`, `sub/${n}`, `sub/${n}/a.js`, `sub/${n.toUpperCase()}/a.js`, `x${n}/a.js`]);
    const kept = load('issueCheck.js').readableFiles(files.map(row).join(''), {});
    expect(kept).toEqual(files.filter((f) => !BEFORE.test(f)));
    expect(kept.length).toBeGreaterThan(20);
  });
});

describe('acceptance 3: the reviewer that is chosen is the one that was', () => {
  it('for each client that leads and each set of clients that can run: codex, then antigravity, then claude', () => {
    const AR = load('advReview.js');
    const ALL = ['claude', 'codex', 'antigravity'];
    for (const host of ALL)
      for (let n = 0; n < 8; n += 1) {
        const there = ALL.filter((_, i) => n & (1 << i));
        const want = ['codex', 'antigravity', 'claude'].find((c) => c !== host && there.includes(c)) ?? null;
        expect(AR.whoReads(reviewDeps(AR, host, there)).recommended?.name ?? null, `${host} leads, ${there.join(' and ') || 'none'} can run`).toBe(want);
      }
  });

  it('the names, and what is said of each company before one is named', () => {
    const AR = load('advReview.js');
    expect(AR.AGENTS).toEqual(['claude', 'codex', 'antigravity', 'opencode', 'grok']);
    expect(Object.isFrozen(AR.AGENTS)).toBe(true);
    const said = AR.goesWhere();
    const open = 'has no sandbox: it can reach this machine, .env files and privatePaths too, and is told to change nothing';
    expect(said.slice(said.indexOf('; opencode'))).toBe(`; opencode sends it to the provider of the model you choose, and ${open}; grok sends it to xAI, and ${open}`);
    expect(said.slice(0, said.indexOf('; opencode'))).toBe(
      'codex sends the code to OpenAI, and its read-only sandbox can also read other files on this machine, .env files and privatePaths too (where that sandbox does not start, it runs without it and is told to change nothing); antigravity sends it to Google, and runs with full access and is told to change nothing',
    );
  });
});
