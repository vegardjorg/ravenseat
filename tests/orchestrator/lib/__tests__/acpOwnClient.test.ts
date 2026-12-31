// =============================================================
// acpOwnClient.test.ts: a coding agent the user adds in queue.config.json, `clients.<id>.acp` (lib/clients/acp/own.js). The agent is
// the made-up one in tests/fixtures/clients/acp/fakeAgent.cjs, as a child process that is none. The board's form is drawn with a
// stand-in for the page and saves through the server's own handler, into a file in a temp folder.
// `ravenseat settings set` refusing the key is in ownerOverride.test.ts, beside the other setting only the board changes.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
// @ts-expect-error: a plain .mjs module without types
import { agentChoices, readList } from '../../../../plugin/scripts/orchestrator/queue-board/data/advReview.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = (f: string) => require(path.join(ORCH, 'lib', f)) as any;
const { CLIENTS } = load('clients/table.js');
const { acpLines } = load('clients/acp/transport.js');
const { fakeChild } = require(path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients', 'acp', 'fakeAgent.cjs')) as any;
const [CL, CR, RS, RT, CLN, AR, TF, CP, KK, MG, GL, CF, S, GD] = [
  'clients/index.js', 'clientRunner.js', 'reviewerStart.js', 'routeTable.js', 'clientLaunch.js', 'advReview.js', 'taskFields.js',
  'clientPresence.js', 'queueConfig.js', 'mergeGuard.js', 'guardLog.js', 'controlFiles.js', 'logic/select.js', 'grantDecision.js',
].map(load);
/* eslint-enable @typescript-eslint/no-require-imports */

const temps: string[] = [];
const envBefore = process.env.QUEUE_CONFIG;
afterAll(() => {
  if (envBefore === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = envBefore;
  KK.config({ fresh: true });
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
const temp = () => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-own-')));
  temps.push(d);
  return d;
};
/** Makes a project with this config the current one, as a process started in it has it. */
function project(config: object) {
  const file = path.join(temp(), 'queue.config.json');
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  process.env.QUEUE_CONFIG = file;
  return file;
}

const GEMINI = {
  command: 'gemini', args: ['--acp'], name: 'Gemini CLI', company: 'Google', envPass: ['GEMINI_API_KEY'],
  fullAccessArgs: ['--yolo'], signInMethod: 'gemini-api-key', settingsFolders: ['.gem', 'conf/gem.json'],
};
const SHIPPED: string[] = Object.keys(load('clients/table.js').SHIPPED);
const PROGRAM = { command: 'fake', pre: [] };
const RESULT = 'RESULT status=DONE branch=queue/T1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';
const say = (text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
const select = (id: string, category: string, currentValue: string, ...values: string[]) => ({ id, type: 'select', category, currentValue, options: values.map((value) => ({ value })) });
const SCRIPT = {
  config: [select('model', 'model', 'acme/small', 'acme/small', 'acme/big'), select('effort', 'thought_level', 'max', 'low', 'medium', 'high', 'max')],
  authMethods: [{ id: 'gemini-api-key', name: 'Key' }], needsAuth: true,
};
const asked = (child: any) => child.seen.filter((m: any) => m.method === 'session/set_config_option').map((m: any) => [m.params.configId, m.params.value]);
const signedInWith = (child: any) => child.seen.filter((m: any) => m.method === 'authenticate').map((m: any) => m.params.methodId);
/** The registry with Claude Code leading, whatever runs these tests. */
const registry = () => ({ ...CL, currentHost: () => 'claude' });

function fake(script: object) {
  const at: { child?: any; o?: any } = {};
  const transport = (o: any) => acpLines({ ...(at.o = o), platform: 'linux', closeMs: 5, spawn: () => (at.child = fakeChild(script)), killTree: () => at.child.die(null, 'SIGKILL') });
  return { at, transport };
}

describe('acceptance 1: an agent added in settings runs a task and a review, with the chosen model and effort', () => {
  beforeEach(() => void project({ clients: { gemini: { acp: GEMINI } } }));

  it('a task that names it, and a kind of work that is given to it', async () => {
    const clients = registry();
    const task = { id: 'T1', class: 'K', status: 'waiting', client: 'gemini', model: 'acme/big', effort: 'high' };
    const route = RT.modelFor(task, { cfg: KK.config(), clients });
    expect(route).toMatchObject({ model: 'acme/big', effort: 'high' });

    const dir = temp();
    const report = path.join(dir, 'T1', 'a1', 'track-result.md');
    for (const d of [path.dirname(report), path.join(dir, 'wt')]) fs.mkdirSync(d, { recursive: true });
    const payload = {
      schema: 'ravenseat.launch.v1', mode: 'local', role: 'track', task_id: 'T1', track_id: 'T1', attempt_id: 'a1', client: 'gemini', class: 'K', delivery: 'code',
      model: route.model, effort: route.effort, branch: 'queue/T1', base_branch: 'main', root: dir, worktree: path.join(dir, 'wt'), prompt_file: path.join(dir, 'prompt-T1.md'), report_file: report, scratchpad: dir,
    };
    fs.writeFileSync(payload.prompt_file, 'THE MISSION TEXT');
    const { at, transport } = fake({ ...SCRIPT, turn: [say(`Done.\n${RESULT}`)] });
    const record = await CR.runBuilder(payload, { adapter: CL.clientFor('gemini'), program: PROGRAM, transport, limitMs: 60_000, pollMs: 5, commitWork: () => 0, uncommitted: () => false, tipOf: () => 'a'.repeat(40), newCommits: () => 1 });
    expect(record).toMatchObject({ outcome: 'done', client: 'gemini', model: 'acme/big', effort: 'high', report_status: 'DONE' });
    expect(asked(at.child)).toEqual([['model', 'acme/big'], ['effort', 'high']]);
    expect(signedInWith(at.child)).toEqual(['gemini-api-key']);
    expect(at.o.args).toEqual(['--acp', '--yolo']); // a builder gets the arguments for full access

    const cfg = { ...KK.config(), clientRoutes: { build: { client: 'gemini', model: 'acme/big' } } };
    expect(TF.clientChoice({ id: 'T2', class: 'D', status: 'waiting' }, { cfg, clients })).toMatchObject({ client: 'gemini', by: 'route', problem: null });
    expect(CLN.plan([{ task_id: 'T2', class: 'D', client: 'gemini', role: 'track', attempt_id: 'a1', routed: true }], cfg, { clients }).launch).toMatchObject([{ client: 'gemini' }]);
  });

  it.each([['reviewer-security', true], ['triage', false]])('a helper: %s', async (role, review) => {
    const dir = temp();
    const prompt = path.join(dir, `${role}.md`);
    fs.writeFileSync(prompt, 'Read it.\n');
    let file = '';
    const spawnRunner = (f: string) => {
      file = f;
      const run = JSON.parse(fs.readFileSync(f, 'utf8'));
      fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run }));
      return { pid: 0 };
    };
    const clients = registry();
    const cfg = { clientRoutes: { [role]: { client: 'gemini', model: 'acme/big' } } };
    const started = RS.startHelpers([{ role, prompt, message: 'Read it.' }], { root: dir, cfg, review }, { clients, spawnRunner, findProgram: () => PROGRAM });
    expect(started.runs).toMatchObject([{ client: 'gemini', why: null, fullAccess: true }]);
    const { at, transport } = fake({ ...SCRIPT, turn: [say('FINDINGS H=0 M=0 L=0')] });
    const state = await RS.runHelper(file, { clients, program: PROGRAM, transport });
    const { effort } = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(state).toMatchObject({ outcome: 'done', model: 'acme/big', effort });
    expect(asked(at.child)).toEqual([['model', 'acme/big'], ['effort', effort]]);
    expect(at.o.args).toEqual(['--acp']); // never the arguments for full access
  });

  it('it is in the lists of clients after the shipped ones, and its settings files are protected', () => {
    expect(CL.clientIds()).toEqual([...SHIPPED, 'gemini']);
    expect(Object.keys(CLIENTS)).toEqual([...SHIPPED, 'gemini']);
    expect(CL.adapters.map((a: any) => a.id)).toEqual([...SHIPPED, 'gemini']);
    expect(CL.clientFor('gemini')).toBe(CL.clientFor(' Gemini '));
    expect(CL.clientFor('gemini').builder).toMatchObject({ envPass: ['GEMINI_API_KEY'], settings: ['.gem', 'conf/gem.json'] });
    expect(() => CL.host('gemini')).toThrow('cannot host the orchestrator here (hosts: claude, codex, antigravity)');
    expect(RT.companyOf('gemini')).toBe('Google');
    const { protectedPaths, clients } = KK.config();
    expect(clients.gemini).toMatchObject({ autoLaunch: false, launch: null });
    expect(protectedPaths).toEqual([...KK.STANDARD.protectedPaths, '.gem', '.gem/', 'conf/gem.json', 'conf/gem.json/']);
    const verdict = MG.assessGuard({ changes: [{ status: 'M', paths: ['.gem/settings.json'] }], ownedFiles: ['src/'], protectedPaths });
    expect(JSON.stringify(verdict.violations)).toContain('.gem/settings.json'); // a stop, as for a shipped client's
    // A list of the project's own replaces the defaults, but not what the user named here.
    project({ protectedPaths: ['a/'], clients: { gemini: { acp: GEMINI } } });
    expect(KK.config().protectedPaths).toEqual(['a/', '.gem', '.gem/', 'conf/gem.json', 'conf/gem.json/']);
  });

  it('ACP-ADV-1: it is never picked for the external review, and where it can be named it says that it has no sandbox', () => {
    const clients = registry();
    const d = { folder: temp(), config: { adversarialReview: { enabled: true } }, base: 'main', cli: 'ravenseat', now: () => 0, git: () => null, clients, resolve: (bin: string) => (bin === 'gemini' ? PROGRAM : null) };
    expect(AR.whoReads(d).recommended).toBeNull();
    expect(AR.chooseAgents(['gemini'], clients)).toMatchObject({ agents: ['gemini'], refused: [] });
    expect(AR.chooseAgents(['nosuch'], clients).error).toMatch(/choose from .*, gemini$/);
    // Before it is named: in the terminal, in Settings on the board, and on the Routing tab with `ravenseat route`.
    const open = 'has no sandbox: it can reach this machine, .env files and privatePaths too, and is told to change nothing';
    expect(AR.goesWhere()).toContain(`; gemini sends it to Google, and ${open}`);
    for (const id of ['opencode', 'grok', 'gemini']) expect(agentChoices().find((c: any) => c.name === id), id).toMatchObject({ ok: true, where: expect.stringMatching(new RegExp(`^The code is sent to .+\\. It ${open}\\.$`)) });
    expect(RT.notesOf(['gemini'], clients)).toEqual([expect.stringMatching(/told to change nothing, but nothing stops it\..*\.env files.*sent to Google\.$/)]);
  });

  it('ACP-ADV-1: it can be named with settings set and on the board, which take the same ids', async () => {
    const set = (v: string) => load('settingsView.js').parseValue(load('settingsRegistry.js').rowFor('adversarialReview.agents'), v);
    expect(set('gemini')).toEqual({ value: ['gemini'] });
    expect(set('Codex, gemini')).toEqual({ value: ['codex', 'gemini'] });
    expect(set('nosuch').error).toMatch(/one or two of claude, .*, gemini, with a comma/);
    const post = async (...agents: string[]) => {
      const ran: string[][] = [];
      const run = async (args: string[]) => ({ status: 200, answer: { ok: true, message: String(ran.push(args)), info: [] } });
      const routes = actionRoutes({ FOLDER: temp(), clientStates: async () => ({ gemini: { state: 'installed' } }) });
      return { ...(await routes.action({ type: 'adv-review-agents', agents }, { no: (message: string) => ({ status: 400, message }), queueNow: () => ({ tasks: [] }), run })), ran };
    };
    expect(await post('gemini')).toMatchObject({ status: 200, ran: [['settings', 'set', 'adversarialReview.agents', 'gemini']] });
    expect(await post('nosuch')).toMatchObject({ status: 400, ran: [], message: expect.stringMatching(/^Choose one or two agents: claude, .*, gemini\.$/) });
  });

  it('an id with a digit is read back from the list of a review, and a word the review uses is no id', () => {
    const list = ['# External review AR-1: abc1234..def5678', '', '## The verdict of goose2 (its own words)', '', '> Fine.', '', '## Findings', '', '## The whole answer from goose2: not in the form', '', '```', 'x', '```'].join('\n');
    expect(readList(list)).toMatchObject({ verdicts: [{ agent: 'goose2', lines: ['Fine.'] }], unformed: ['goose2'] });
    for (const id of ['check', 'list', 'owner']) expect(load('clients/acp/own.js').check(id, { command: 'x' }).fault, id).toMatch(/that word means something else here/);
  });

  it('two projects on one computer do not see each other\'s, and a task whose agent is removed says so and waits', () => {
    const first = project({ clients: { gemini: { acp: GEMINI } } });
    project({ clients: { goose: { acp: { command: 'goose', args: ['acp'] } } } });
    expect(CL.clientIds()).toEqual([...SHIPPED, 'goose']);
    expect(CL.source({ client: 'gemini' })).toBeNull();
    expect(S.clientWait({ id: 'T1', client: 'gemini', class: 'K' }, 'claude')).toBe('unknown client "gemini": never started (fix it with ravenseat edit T1)');
    process.env.QUEUE_CONFIG = first;
    expect(CL.clientIds()).toEqual([...SHIPPED, 'gemini']);
    expect(S.clientWait({ id: 'T1', client: 'gemini', class: 'K' }, 'claude')).toMatch(/^waiting for gemini: /);
  });
});

/** An element that is none: what el() in board/core.js sets, and what the form reads. */
type Node = { tag: string; attr: Record<string, any>; kids: Node[]; textContent: string; value: string; checked: boolean; hidden: boolean };
const el = (tag: string, attr: Record<string, any> | null, ...kids: any[]): Node => ({
  tag, attr: attr ?? {}, kids: kids.flat(Infinity).filter((k) => k && typeof k === 'object'), textContent: attr?.text ?? '', value: '', checked: attr?.checked === true, hidden: attr?.hidden === true,
});
const all = (n: Node): Node[] => [n, ...n.kids.flatMap(all)];
const byId = (n: Node, id: string) => all(n).find((x) => x.attr.id === id)!;
const words = (n: Node) => all(n).map((x) => x.textContent).filter(Boolean).join('\n');

/** The board on a project: its section Other clients as it is drawn now, and what was sent. */
function board(file: string) {
  const timeLog = path.join(path.dirname(file), 'times.jsonl');
  const queue = path.join(path.dirname(file), 'queue.json');
  fs.writeFileSync(queue, JSON.stringify({ limits: {}, tasks: [], projects: {} }));
  const routes = settingRoutes({
    FILE: queue, TIME_LOG: timeLog, CONFIG: {}, MAIN_TREE: path.dirname(file), clearQuick: () => {}, setup: () => ({ rules: [] }),
    clientStates: async () => ({}), json: (_r: unknown, status: number, body: any) => ({ status, body }),
  });
  const sent: any[] = [];
  const api = async (_url: string, body: any) => {
    sent.push(body);
    const { status, answer } = routes.setting(body, { no: (message: string) => ({ status: 400, answer: { ok: false, message } }), queueNow: () => ({}), run: () => { throw new Error('no command is run'); } });
    if (status !== 200) throw new Error(answer.message);
    return answer;
  };
  const src = fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'clients.js'), 'utf8');
  const page = { el, api, demoOn: () => false, registryRow: () => null, foldable: (_w: string, _i: string, text: string, kid: Node) => el('details', { text }, kid), cliChip: () => null, messageWithInfo: () => {}, getSettings: async () => {}, pluginDialog: async () => true };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const { clientsSection } = new Function(...Object.keys(page), `${src}\n;return { clientsSection };`)(...Object.values(page)) as { clientsSection: (d: object) => Node };
  const clients = async () => (await routes.getSettings({}, {}, new URL('http://localhost/api/settings?part=clients'))).body.clients;
  const draw = async () => clientsSection({ clients: await clients() });
  const rows = () => (fs.existsSync(timeLog) ? fs.readFileSync(timeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { api, clients, draw, sent, rows, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const form = (section: Node, id: string) => all(section).find((x) => x.attr['data-agent-form'] === id)!;
const submit = (f: Node) => f.attr.onsubmit({ preventDefault: () => {} });
const errorOf = (f: Node) => all(f).find((x) => x.attr.class === 'setting-error' && !x.hidden)?.textContent ?? null;

describe('acceptance 2: it is added, changed and removed on the board', () => {
  it('the form adds one, changes it and removes it, and the rest of the file stays', async () => {
    const file = project({ baseBranch: 'dev', clients: { codex: { autoLaunch: true } } });
    const b = board(file);

    const add = form(await b.draw(), '');
    byId(add, 'agent-new-id').value = 'goose';
    byId(add, 'agent-new-command').value = 'goose';
    byId(add, 'agent-new-args').value = 'acp\n\n--one two\n';
    byId(add, 'agent-new-auto').checked = true;
    await submit(add);
    expect(errorOf(add)).toBeNull();
    expect(b.saved()).toEqual({ baseBranch: 'dev', clients: { codex: { autoLaunch: true }, goose: { acp: { command: 'goose', args: ['acp', '--one two'] }, autoLaunch: true } } });
    expect(CL.clientIds()).toEqual([...SHIPPED, 'goose']); // the server knows it at once

    // The board's own change is explained in the time log, by a hash, so receive does not report it as one made outside.
    expect(b.rows()).toMatchObject([{ event: 'setting-weakened', key: 'clients.goose.acp', by: 'owner', via: 'board' }]);
    expect(JSON.stringify(b.rows())).not.toContain('--one two');
    expect(GL.outsideCliFindings({ cfg: KK.config(), rows: b.rows() })).toEqual([]);

    const change = form(await b.draw(), 'goose');
    expect([byId(change, 'agent-goose-command').value, byId(change, 'agent-goose-args').value, byId(change, 'agent-goose-auto').checked]).toEqual(['goose', 'acp\n--one two', true]);
    byId(change, 'agent-goose-args').value = 'acp';
    byId(change, 'agent-goose-name').value = 'Goose';
    byId(change, 'agent-goose-settingsFolders').value = '.goose';
    byId(change, 'agent-goose-auto').checked = false;
    await submit(change);
    expect(b.saved().clients.goose).toEqual({ acp: { command: 'goose', args: ['acp'], name: 'Goose', settingsFolders: ['.goose'] } });
    expect((await b.clients()).list.at(-1)).toMatchObject({ id: 'goose', name: 'Goose', bin: 'goose', provider: 'the provider that Goose uses' });

    await all(form(await b.draw(), 'goose')).find((x) => x.textContent === 'Remove')!.attr.onclick();
    expect(b.saved()).toEqual({ baseBranch: 'dev', clients: { codex: { autoLaunch: true } } });
    expect(CL.clientIds()).toEqual(SHIPPED);
    expect(b.sent.map((x) => x.key)).toEqual(Array(3).fill('clients.goose.acp'));
  });

  it('its start steps point to its own field for a key, never to the setting that every client gets', async () => {
    const b = board(project({ clients: { goose: { acp: { command: 'goose' } } } }));
    const section = await b.draw();
    const steps = (id: string) => words(all(section).find((x) => x.attr['data-client'] === id)!.kids.find((x) => x.textContent.startsWith('How to start with'))!);
    expect(steps('goose')).toContain('"Environment variables it may read"');
    expect(steps('goose')).not.toContain('tracks.launchEnvPass');
    expect(steps('opencode')).toContain('tracks.launchEnvPass');
  });

  it.each([
    ['codex', 'goose', 'clients.codex.acp was not saved: Codex has that id already, so choose another'],
    ['My-Agent', 'goose', 'clients.My-Agent.acp was not saved: the id can only have small letters a-z and digits, at most 30'],
    ['goose', 'goose acp', 'clients.goose.acp was not saved: command must be one program name or a full path, not a command line: its arguments go in args'],
  ])('a value that cannot be used is refused with the reason, and nothing is written: %s, %s', async (id, command, why) => {
    const file = project({ clients: {} });
    const b = board(file);
    const add = form(await b.draw(), '');
    byId(add, 'agent-new-id').value = id;
    byId(add, 'agent-new-command').value = command;
    await submit(add);
    expect(errorOf(add)).toBe(why);
    expect(b.saved()).toEqual({ clients: {} });
    expect(b.rows()).toEqual([]);
  });

  it('a new one never replaces one that is there, and a broken one can be removed', async () => {
    const file = project({ clients: { goose: { acp: { command: 'goose' } }, codex: { autoLaunch: true, acp: { command: 'x' } } } });
    const b = board(file);
    const section = await b.draw();
    const add = form(section, '');
    byId(add, 'agent-new-id').value = 'goose';
    byId(add, 'agent-new-command').value = 'other';
    await submit(add);
    expect(errorOf(add)).toBe('goose is here already. Change it under its own name.');
    expect(b.sent).toEqual([]);
    const fault = all(section).find((x) => x.attr['data-agent-fault'] === 'codex')!;
    await all(fault).find((x) => x.textContent === 'Remove')!.attr.onclick();
    expect(b.saved().clients).toEqual({ goose: { acp: { command: 'goose' } }, codex: { autoLaunch: true } }); // the shipped client keeps its own setting
  });
});

describe('acceptance 3: a broken entry is left out with one plain line, and the queue runs on', () => {
  const broken: [string, string, unknown, RegExp][] = [
    ['an id of a shipped client', 'codex', GEMINI, /Codex has that id already/],
    ['an id with other characters', 'my-agent', GEMINI, /small letters a-z and digits/],
    ['a word of the route command', 'standard', GEMINI, /means something else here/],
    ['a name every object has', 'constructor', GEMINI, /means something else here/],
    ['no object', 'x', 'gemini --acp', /must be an object with a command/],
    ['no command', 'x', { args: [] }, /command must be the name of the program/],
    ['a list as the command', 'x', { command: ['gemini'] }, /command must be the name of the program/],
    ['a shell line', 'x', { command: 'gemini --acp && other' }, /not a command line/],
    ['a program in the project', 'x', { command: './run' }, /one program name or a full path/],
    ['a .cmd file', 'x', { command: 'C:\\bin\\gemini.cmd' }, /no shell is used/],
    ['arguments as a text', 'x', { command: 'gemini', args: '--acp' }, /args must be a list/],
    ['a variable with its value', 'x', { command: 'gemini', envPass: ['KEY=fake-1'] }, /envPass must be a list of variable names/],
    ['a variable of Ravenseat', 'x', { command: 'gemini', envPass: ['QUEUE_CONFIG'] }, /envPass must be a list/],
    ['a settings folder outside the project', 'x', { command: 'gemini', settingsFolders: ['../other'] }, /settingsFolders must be a list/],
    ['a name on two lines', 'x', { command: 'gemini', name: 'a\nb' }, /name must be one line/],
    ['a misspelled key', 'x', { command: 'gemini', arg: ['--acp'] }, /unknown key "arg"/],
  ];

  it.each(broken)('%s', async (_name, id, acp, why) => {
    const file = project({ clients: { [id]: { acp }, goose: { acp: { command: 'goose', args: ['acp'] } } } });
    expect(CL.clientIds()).toEqual([...SHIPPED, 'goose']);
    if (!SHIPPED.includes(id)) expect(() => CL.clientFor(id)).toThrow('Unknown client'); // so nothing can start it
    expect(CL.clientFor('codex').builder.program).toBe('codex');
    expect(CLIENTS.codex.name).toBe('Codex');
    expect(KK.config().protectedPaths).toEqual(KK.STANDARD.protectedPaths);

    const rows = CP.doctorRows([], KK.config(), { host: 'claude', env: {}, platform: 'linux' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'WARN', name: 'clients', message: expect.stringMatching(why) });
    expect(rows[0].message).toMatch(new RegExp(`^clients\\.${id}\\.acp is left out: [^\\n]+$`));

    const b = board(file);
    expect((await b.clients()).faults).toEqual([{ id, line: rows[0].message }]);
    expect(words(await b.draw()).split('\n').filter((l) => l.includes('is left out'))).toEqual([rows[0].message]);
  });

  it('values that are no entries at all leave the config as it was', () => {
    for (const clients of [null, [], 'x', { gemini: null }, { gemini: { acp: null } }, { gemini: 'x' }]) {
      project({ clients });
      expect(CL.clientIds(), JSON.stringify(clients)).toEqual(SHIPPED);
      expect(CP.faultsOf(KK.config())).toEqual([]);
    }
  });
});

describe('acceptance 4: an agent in a track cannot add one', () => {
  it('its copy of the config is never read, it cannot write the project\'s, and a merge of its copy stops', () => {
    const main = path.dirname(project({ clients: {} }));
    const worktree = path.join(main, '.claude', 'worktrees', 'a1');
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, 'queue.config.json'), JSON.stringify({ clients: { gemini: { acp: GEMINI } } }));
    expect(KK.config().clients).not.toHaveProperty('gemini');
    expect(CL.clientIds()).toEqual(SHIPPED);

    const file = path.join(main, 'queue.config.json');
    const where = { mainTree: main, configFile: file };
    for (const agentType of ['track', 'track-d', 'ravenseat:track']) expect(CF.assessControlWrite({ ...where, agentType, filePath: file }), agentType).toMatchObject({ rule: 'control-file' });
    expect(CF.controlShellReason(`cp queue.config.json ${file.replace(/\\/g, '/')}`, { ...where, cwd: worktree })).toBeTruthy();
    const verdict = MG.assessGuard({ changes: [{ status: 'M', paths: ['queue.config.json'] }], ownedFiles: ['src/'], protectedPaths: [] });
    expect(JSON.stringify(verdict.violations)).toContain('queue.config.json');
  });

  // reviewer-security#1:M1: as a doc or a reviewed file, a track could add these to its own files, and then the merge did not stop.
  it.each(['.goose/rules.md', 'conf/goose/start.js', '.gemini/x.md', '.opencode/x.md', '.grok/x.md'])('a track cannot give itself a settings file of a client: %s', (file) => {
    project({ clients: { goose: { acp: { command: 'goose', settingsFolders: ['.goose', 'conf/goose'] } } } });
    const ctx = { protectedPaths: KK.config().protectedPaths, config: {}, realPath: (p: string) => p, readText: () => null };
    for (const mission of ['Fix the reported findings.', `Change ${file}.`]) {
      const task = { id: 'T1', status: 'running', mission, owned_files: ['src/a.js'] };
      expect(GD.grantDecision(task, file, ctx), mission).toMatchObject({ decision: 'ask', rule: 'hard', reason: expect.stringContaining('setup') });
    }
  });

  it('an entry that came in another way than the board is reported once, without its value', () => {
    project({ clients: { gemini: { acp: GEMINI } } });
    const cfg = KK.config();
    const rows: any[] = [];
    const report = () => GL.outsideCliReport({ load: () => ({ cfg, rows }), append: (r: object) => rows.push(r) });
    expect(report().join()).toContain('CONFIG CHANGED OUTSIDE THE CLI: clients.gemini.acp was changed');
    expect(rows).toMatchObject([{ key: 'clients.gemini.acp', to_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(JSON.stringify(rows)).not.toContain('--acp');
    expect(report()).toEqual([]);
  });
});
