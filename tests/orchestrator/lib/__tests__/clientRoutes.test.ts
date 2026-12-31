// =============================================================
// clientRoutes.test.ts: ROUTE-HELPERS-1, which client and model runs a reviewer or the triage helper (lib/clientRoutes.js):
// the task's client_routes, then the setting clientRoutes, then the host; and what is refused when one of them is written.
// The starts themselves: reviewerStart.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const CR = require(`${LIB}/clientRoutes.js`) as any;
const F = require(`${LIB}/taskFields.js`) as any;
const L = require(`${LIB}/queueLogic.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const route = (role: string, setting: unknown, routes?: unknown, kind = 'review') => CR.routeFor(role, { kind, routes, cfg: { clientRoutes: setting } });

describe('routeFor: the task, then the setting, then the host', () => {
  it('nothing set is the host (null), whatever the empty form', () => {
    for (const empty of [undefined, null, {}]) {
      expect(route('reviewer', empty, empty)).toBeNull();
      expect(route('triage', empty, empty, 'triage')).toBeNull();
    }
    expect(CR.routeFor('reviewer', { cfg: undefined })).toBeNull();
  });

  it('a reviewer type comes before `review` for all of them, and triage has its own name only', () => {
    const setting = { review: 'codex', 'reviewer-docs': 'claude' };
    expect(route('reviewer', setting)).toEqual({ client: 'codex', model: null, problem: null });
    expect(route('reviewer-docs', setting)).toMatchObject({ client: 'claude' });
    expect(route('triage', setting, null, 'triage')).toBeNull();
    expect(route('triage', { triage: 'codex' }, null, 'triage')).toMatchObject({ client: 'codex' });
    expect(route('reviewer', { triage: 'codex' })).toBeNull();
  });

  it('ADV-TRIGGERS-1: the adversarial review has its own name only, so a route for the other reviews sends it nowhere', () => {
    const own = (setting: unknown) => CR.routeFor(null, { kind: 'adversarial', cfg: { clientRoutes: setting } });
    expect(own({ adversarial: { client: 'codex', model: 'gpt-x' }, review: 'claude' })).toEqual({ client: 'codex', model: 'gpt-x', problem: null });
    expect(own({ review: 'codex', triage: 'codex' })).toBeNull();
    expect(CR.routeProblems({ adversarial: 'codex' }, 'clientRoutes')).toEqual([]);
  });

  it('acceptance 3: the task comes before the setting, also when it names all reviewers and the setting names the type', () => {
    expect(route('reviewer', { reviewer: 'codex' }, { review: 'claude' })).toMatchObject({ client: 'claude' });
    expect(route('reviewer', { reviewer: 'codex' }, { 'reviewer-docs': 'claude' })).toMatchObject({ client: 'codex' });
  });

  it('takes a client with a model, and the name in any case', () => {
    expect(route('reviewer', { reviewer: { client: ' Codex ', model: 'gpt-5' } })).toEqual({ client: 'codex', model: 'gpt-5', problem: null });
  });

  it('a value that is wrong names no client, so nothing is sent anywhere; it says why', () => {
    expect(route('reviewer', { reviewer: 'codexx' })).toMatchObject({ client: null, problem: expect.stringMatching(/^clientRoutes\.reviewer names the unknown client "codexx" \(known: claude, codex/) });
    expect(route('reviewer', { review: 'claude' }, { reviewer: 'codexx' })).toMatchObject({ client: null, problem: expect.stringContaining('client_routes.reviewer') });
    // What an object inherits is no role.
    expect(route('constructor', { reviewer: 'codex' })).toBeNull();
  });
});

describe('clientChoice: which client builds a task (ROUTE-BUILD-CLIENT-1)', () => {
  const hostId = 'claude';
  const cfg = (clientRoutes: unknown, more: object = {}) => ({ clientRoutes, ...more });
  const choice = (task: object, routes: unknown, more: object = {}, o: object = {}) => F.clientChoice(task, { cfg: cfg(routes, more), hostId, ...o });
  const routed = (model: string | null = null) => ({ started: 'x', attempts: [{ id: 'a1', client: 'codex', routed: { model } }] });

  it('the client on the task comes first, then the choice for its kind of work, then the client that leads (null)', () => {
    const both = { build: 'codex', investigate: { client: 'antigravity', model: 'pro' } };
    expect(choice({ class: 'D', client: 'claude' }, both)).toMatchObject({ client: 'claude', by: 'task' });
    for (const cls of ['K', 'D', 'D+']) expect(choice({ class: cls, status: 'waiting' }, both), cls).toMatchObject({ client: 'codex', by: 'route', model: null });
    expect(choice({ class: 'U' }, both)).toMatchObject({ client: 'antigravity', by: 'route', model: 'pro' });
    expect(choice({ class: 'U' }, { build: 'codex' })).toMatchObject({ client: null, by: null });
    // A choice for the reviews is no yes to building there.
    for (const none of [undefined, null, {}, { review: 'codex', triage: 'codex' }]) expect(choice({ class: 'D' }, none)).toEqual({ client: null, by: null, model: null, problem: null, away: null });
  });

  it('a task that has started keeps its client when the setting changes, in both directions', () => {
    expect(choice({ class: 'D', status: 'running', ...routed('gpt-5') }, {})).toMatchObject({ client: 'codex', by: 'start', model: 'gpt-5' });
    expect(choice({ class: 'D', status: 'review', started: 'x', attempts: [{ id: 'a1', client: 'claude' }] }, { build: 'codex' })).toMatchObject({ client: null, by: null });
    // Back in the queue after a park it goes on with the client it had; after a failed launch (no `started`) the setting is read again.
    expect(choice({ class: 'D', status: 'waiting', ...routed() }, {})).toMatchObject({ client: 'codex', by: 'start' });
    expect(choice({ class: 'D', status: 'waiting', ...routed(), started: undefined }, {})).toMatchObject({ client: null });
  });

  it('a task a person picked is theirs, also when an earlier attempt went to the chosen client', () => {
    expect(choice({ class: 'D', status: 'picked', ...routed() }, { build: 'codex' }).client).toBeNull();
    expect(choice({ class: 'D', status: 'review', picked_by: 'me', ...routed() }, { build: 'codex' }).client).toBeNull();
  });

  it('a choice that cannot work leaves the task to the client that leads and says why', () => {
    expect(choice({ class: 'D' }, { build: 'codexx' })).toMatchObject({ client: null, problem: expect.stringContaining('clientRoutes.build names the unknown client "codexx"') });
    expect(choice({ class: 'D' }, { build: 'codex' }, { clients: { codex: { launch: 'codex exec' } } })).toMatchObject({ client: null, problem: expect.stringMatching(/^codex cannot be started here: .*clients\.codex\.launch/) });
    const reads = { ...require(`${LIB}/clients/index.js`), canDeliver: () => false }; // eslint-disable-line @typescript-eslint/no-require-imports
    expect(choice({ class: 'D' }, { build: 'codex' }, {}, { clients: reads })).toMatchObject({ client: null, problem: 'codex only writes reports here, so it cannot build' });
    expect(choice({ class: 'D' }, { build: 'codex' }, {}, { out: { codex: 'it is not signed in' } })).toMatchObject({ client: null, away: 'codex', problem: 'it is not signed in' });
  });

  it('with the host and the config given, neither the choice nor fillWait looks the host up again (a file read per waiting task)', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const [CLN, CL] = [require(`${LIB}/clientLaunch.js`), require(`${LIB}/clients/index.js`)] as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    let reads = 0;
    const clients = { ...CL, currentHost: () => ((reads += 1), hostId) };
    const o = { cfg: cfg({ build: 'codex' }), clients, hostId };
    expect(F.clientOf({ class: 'D', status: 'waiting' }, o)).toBe('codex');
    expect(CLN.fillWait({ class: 'D', status: 'waiting' }, o.cfg, () => 'waiting for codex', { clients, hostId })).toBeNull();
    expect(reads).toBe(0);
    F.clientOf({ class: 'D', status: 'waiting' }, { ...o, hostId: null });
    expect(reads).toBeGreaterThan(0);
  });

  it('the choice is never written on the task, and one task cannot make it for others', () => {
    expect(F.normalizeClient({ id: 'A', class: 'D' })).toEqual({ id: 'A', class: 'D' });
    expect(CR.setupProblems({ build: 'codex', investigate: { client: 'codex', model: 'gpt-5' } })).toEqual([]);
    expect(CR.routeProblems({ build: 'codex' }, 'client_routes').join()).toMatch(/read by nothing: name the client .* in its field client/);
  });

  // SPARE-CLIENT-1: `out` holds { spare } for a client that is low (lib/routeTable.js startLook).
  describe('the spare of a client that is low', () => {
    const lowWith = (id: string, spare: object | null = { client: 'codex', model: null }) => ({ out: { [id]: { spare } } });

    it('a task that names no client goes to the spare as a routed one, and so does a build choice that is low', () => {
      expect(choice({ class: 'D' }, {}, {}, lowWith('claude'))).toEqual({ client: 'codex', by: 'route', model: null, problem: null, away: null, low: 'claude' });
      expect(choice({ class: 'U' }, {}, {}, lowWith('claude', { client: 'codex', model: 'gpt-5' }))).toMatchObject({ client: 'codex', model: 'gpt-5' });
      expect(choice({ class: 'D' }, { build: 'codex' }, {}, lowWith('codex', { client: 'claude', model: null }))).toMatchObject({ client: 'claude', by: 'route', low: 'codex' });
      // Only the one that is low: the other kind of work stays where it was.
      expect(choice({ class: 'U' }, { build: 'codex' }, {}, lowWith('codex', { client: 'antigravity', model: null }))).toEqual({ client: null, by: null, model: null, problem: null, away: null });
    });

    it('acceptance 4: a task with its own client, and one that has started, keep their client', () => {
      expect(choice({ class: 'D', client: 'claude' }, {}, {}, lowWith('claude'))).toEqual({ client: 'claude', by: 'task', model: null, problem: null, away: null });
      expect(choice({ class: 'D', status: 'running', started: 'x', attempts: [{ id: 'a1', client: 'claude' }] }, {}, {}, lowWith('claude'))).toMatchObject({ client: null, by: null });
      expect(choice({ class: 'D', status: 'waiting', ...routed() }, {}, {}, lowWith('codex', { client: 'claude', model: null }))).toMatchObject({ client: 'codex', by: 'start' });
    });

    it('no spare to use, or one that cannot do this task: the answer is the one without it, and says who is low', () => {
      expect(choice({ class: 'D' }, {}, {}, lowWith('claude', null))).toMatchObject({ client: null, by: null, low: 'claude' });
      const reads = { ...require(`${LIB}/clients/index.js`), canDeliver: (_id: string, what: string) => what === 'report' }; // eslint-disable-line @typescript-eslint/no-require-imports
      expect(choice({ class: 'D' }, {}, {}, { ...lowWith('claude'), clients: reads })).toMatchObject({ client: null, low: 'claude' });
      expect(choice({ class: 'U' }, {}, {}, { ...lowWith('claude'), clients: reads })).toMatchObject({ client: 'codex', low: 'claude' });
    });

    it('a chosen client that is signed out leaves the task to the leader, whose spare then takes it; the reason stays', () => {
      const out = { codex: 'it is not signed in', claude: { spare: { client: 'antigravity', model: null } } };
      expect(choice({ class: 'D' }, { build: 'codex' }, {}, { out })).toMatchObject({ client: 'antigravity', low: 'claude', away: 'codex', problem: 'it is not signed in' });
    });

    it('the name is for the setting only, and with a spare set a task keeps the name of the client that leads', () => {
      expect(CR.setupProblems({ spare: 'codex' })).toEqual([]);
      expect(CR.setupProblems({ spare: 'codexx' }).join()).toContain('clientRoutes.spare names the unknown client');
      expect(CR.routeProblems({ spare: 'codex' }, 'client_routes').join()).toMatch(/read by nothing/);
      expect(CR.choosesTasks({ clientRoutes: { spare: 'codex' } })).toBe(true);
      expect(CR.routeFor(null, { kind: 'spare', cfg: { clientRoutes: { review: 'codex' } } })).toBeNull();
    });
  });

  it('a pack does not get the choice written on it, and one that names the client that leads keeps that name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-pack-'));
    const was = process.env.QUEUE_CONFIG;
    const part = (id: string, client?: string) => ({ id, title: id, domain: 'd', class: 'K', mission: 'm', status: 'waiting', batched: true, value: 5, content_min: 5, owned_files: [`${id}.js`], ...(client ? { client } : {}) });
    const pack = (...clients: (string | undefined)[]) => L.batchPack({ tasks: clients.map((c, i) => part(`A${i}`, c)), projects: {} }, clients.map((_c, i) => `A${i}`), { newId: 'P1', mission: 'm' });
    try {
      process.env.QUEUE_CONFIG = path.join(dir, 'queue.config.json');
      fs.writeFileSync(process.env.QUEUE_CONFIG, JSON.stringify({ clientRoutes: { build: 'codex' } }));
      const free = pack(undefined, undefined);
      expect(free.error).toEqual([]);
      expect(free.new.client).toBeUndefined();
      expect(pack('claude', 'claude').new.client).toBe('claude');
      expect(String(pack('claude', undefined).error)).toContain('different clients (A0: claude, A1: codex)');
    } finally {
      if (was === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = was;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CLIENT-SIGNIN-1: is Antigravity signed in (lib/routeTable.js askSignedIn)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const RT = require(`${LIB}/routeTable.js`) as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const PERSON = 'fake-person@example.invalid';
  const calls: unknown[] = [];
  const ask = (e: object | null, out = '', env = {}, client = 'antigravity') =>
    RT.askSignedIn(client, { command: 'agy', pre: [] }, {
      env,
      runFile: (cmd: string, args: string[], _o: object, done: (...a: unknown[]) => void) => {
        calls.push([cmd, ...args]);
        done(e, out, '');
      },
    });

  it('the exit code is the answer: 0 is yes, 1 is no, and a timeout or another end is cannot tell', async () => {
    expect(await ask(null, `Signed in as ${PERSON} (Google OAuth).`)).toBe(true);
    expect(calls).toEqual([['agy', 'login', '--status']]);
    expect(await ask({ code: 1 }, 'a text nobody knows')).toBe(false);
    for (const e of [{ code: null, killed: true, signal: 'SIGTERM' }, { code: 1, killed: true }, { code: 2 }, { code: 'ENOENT' }]) expect(await ask(e), JSON.stringify(e)).toBeNull();
  });

  it('a key in a variable is never a yes on its own, and with one a no is cannot tell', async () => {
    for (const env of [{ GEMINI_API_KEY: 'fake-key' }, { AGY_ADC_AUTH: 'true' }]) {
      expect(await ask({ code: 1 }, '', env)).toBeNull();
      expect(await ask(null, '', env)).toBe(true);
    }
  });

  it('exit 1 without a known text is still cannot tell for Claude and Codex', async () => {
    for (const client of ['claude', 'codex']) expect(await ask({ code: 1 }, 'something else', {}, client)).toBeNull();
  });

  it('what the client answered is in no result of the look', async () => {
    const looks = await RT.clientLooks({
      host: 'claude',
      states: async () => ({ antigravity: { state: 'installed' } }),
      find: () => ({ command: 'agy', pre: [] }),
      signedIn: () => ask({ code: 1 }, `Signed out, was ${PERSON}`),
      ids: ['antigravity'],
    });
    expect(looks.antigravity).toMatchObject({ why: 'it is not signed in', out: true });
    expect(JSON.stringify(looks)).not.toContain(PERSON);
  });
});

describe('ROUTE-RESTART-1: a client that was installed after this session started', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const [RT, AR, CP] = ['routeTable.js', 'advReview.js', 'clientPresence.js'].map((f) => require(`${LIB}/${f}`)) as any[];
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const host = 'claude';
  const cfg = { adversarialReview: { agents: [] }, clientRoutes: {}, models: {} };

  /** The look on Windows with these files in the saved PATH's folder, and agy in its own folder when `agy`. None is on this PATH. */
  async function look(files: string[], { agy = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'route-found-'));
    try {
      const put = (...p: string[]) => {
        fs.mkdirSync(path.dirname(path.join(root, ...p)), { recursive: true });
        fs.writeFileSync(path.join(root, ...p), '');
      };
      for (const f of files) put('saved', f);
      if (agy) put('local', 'agy', 'bin', 'agy.exe');
      // PATHEXT in the case of the files here: Windows ignores the case of a file name, the disk of a Linux CI machine does not.
      const env = { PATHEXT: '.exe;.cmd', PATH: path.join(root, 'empty'), APPDATA: path.join(root, 'none'), LOCALAPPDATA: path.join(root, 'local') };
      const saved = path.join(root, 'saved');
      const programs: Record<string, string> = {};
      const looks = await RT.clientLooks({
        host,
        ids: ['codex', 'antigravity'],
        states: () => CP.presenceStates({ env, platform: 'win32', readSaved: async () => saved }),
        // The adapter of agy looks on the real machine for its own path, so only the name is used here.
        find: (bin: string, o: object) => AR.findProgram(/agy/.test(bin) ? 'agy' : bin, { savedPath: () => null, ...o, env, platform: 'win32' }),
        signedIn: async (id: string, p: { command: string; pre: string[] } | null) => {
          if (p) programs[id] = path.relative(root, p.pre[0] ?? p.command).replace(/\\/g, '/');
          return true;
        },
      });
      const refusals = RT.refusalsOf(looks, { host });
      const choose = (kind: string, client: string) => {
        const r = RT.changeText('{}', { kind, client }, { cfg, host, refusals });
        return r.error ?? JSON.parse(r.text);
      };
      return { looks, refusals, choose, programs };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  const NPM = ['codex.cmd', 'node_modules/@openai/codex/bin/codex.js'];

  it('acceptance 1: found on the saved PATH or in its own folder, it can be chosen for build and review, and the found program is asked', async () => {
    const { looks, choose, programs } = await look(NPM, { agy: true });
    for (const client of ['codex', 'antigravity']) {
      expect(looks[client], client).toMatchObject({ why: null, out: false, found: true, restart: false });
      expect(choose('build', client)).toEqual({ clientRoutes: { build: client } });
      expect(choose('review', client)).toEqual({ clientRoutes: { review: client } });
      expect(choose('adversarial', client)).toEqual({ adversarialReview: { agents: [client] } });
    }
    expect(programs).toEqual({ codex: `saved/${NPM[1]}`, antigravity: 'local/agy/bin/agy.exe' });
  });

  it('acceptance 3: not installed, it is refused with the same text as before', async () => {
    const { looks, choose } = await look([]);
    for (const [client, name] of [['codex', 'Codex'], ['antigravity', 'Antigravity']]) {
      expect(looks[client]).toMatchObject({ why: 'it is not installed', out: true, found: false });
      expect(choose('review', client)).toBe(`${name} cannot be chosen for Review: it is not installed`);
    }
  });

  it('there, but not as a program that can be started from here: the choice is saved, and one line says that a restart is needed', async () => {
    const { looks, refusals, choose } = await look(['codex.cmd']);
    expect(choose('review', 'codex')).toEqual({ clientRoutes: { review: 'codex' } });
    const row = (own: object) => RT.rowsOf({ cfg: { ...cfg, clientRoutes: own }, host }).find((r: { kind: string }) => r.kind === 'review');
    const lines = (own: object) => RT.rowLines(row(own), refusals, host, RT.outOf(looks), looks);
    expect(lines({ review: 'codex' })).toEqual([
      'Review (review): Codex, its usual model. Code goes to OpenAI.',
      '  Codex is saved, but it can start only after Claude Code, its terminal and the board are restarted.',
    ]);
    expect(lines({})).toHaveLength(1);
    const deps = { host, find: () => null, states: async () => ({ codex: { state: 'restart', dir: 'x' } }) };
    expect(await RT.awayNow(['codex'], deps)).toEqual({ codex: 'it can start only after Claude Code, its terminal and the board are restarted' });
  });

  it('a look in a given environment stays there: the saved PATH of this machine is read only for this process', () => {
    expect(AR.findProgram('codex', { env: { PATH: '' }, platform: 'win32' })).toBeNull();
  });
});

describe('what is refused when a route is written', () => {
  const BAD: [string, unknown, RegExp][] = [
    ['an unknown client', { reviewer: 'codexx' }, /unknown client "codexx" \(known: claude, codex/],
    ['an unknown client in the long form', { review: { client: 'other' } }, /unknown client "other"/],
    ['no client', { review: { model: 'opus' } }, /needs a client/],
    ['a value of another type', { triage: 7 }, /needs a client/],
    ['an empty value', { triage: null }, /needs a client/],
    ['a model that is no name', { review: { client: 'codex', model: 'a b' } }, /model must be/],
    ['a field nobody reads', { review: { client: 'codex', speed: 'high' } }, /only client, model and effort/],
    ['an effort that is no level', { review: { client: 'codex', effort: 'huge' } }, /review: effort must be one of low, medium, high, max/],
    ['a role that is no name', { 'Re view': 'codex' }, /"Re view" is no reviewer type/],
    ['a list', ['codex'], /must be an object/],
    ['a text', 'codex', /must be an object/],
  ];

  it.each(BAD)('%s, in the setting (doctor) and in a task (add and edit)', (_name, value, why) => {
    expect(CR.setupProblems(value).join('\n')).toMatch(why);
    const task = { id: 'A', title: 'x', domain: 'd', class: 'K', mission: 'm', client_routes: value };
    expect(L.validate(task).join('\n')).toMatch(why);
    expect(L.validate(task).join('\n')).toContain('client_routes');
  });

  it('a good one is taken by both, and none is none', () => {
    const good = { review: 'codex', 'reviewer-security': { client: 'claude', model: 'opus' }, triage: 'claude', 'my-helper': 'codex' };
    for (const value of [good, {}, null, undefined]) {
      expect(CR.setupProblems(value)).toEqual([]);
      expect(L.validate({ id: 'A', title: 'x', domain: 'd', class: 'K', mission: 'm', client_routes: value })).toEqual([]);
    }
  });

  it('doctor checks the setting, and receive gives the task\'s own choice to the start of its reviewers', () => {
    const cli = (file: string) => fs.readFileSync(path.join(__dirname, '../../../../plugin/scripts/orchestrator/cli', file), 'utf8');
    expect(cli('doctor.mjs')).toContain("require('./lib/clientRoutes.js').setupProblems(own.clientRoutes)");
    // What they do with it: taskTypeReviewName.test.ts, "the task's own client_routes win".
    expect(cli('merge/receiveRecord.mjs')).toMatch(/routedPrompts\([^)]*\.client_routes\)/);
  });

  it('a task with a choice of its own is never folded into another, nor another into it', () => {
    const { foldBlockers } = require(`${LIB}/logic/fold.js`) as any; // eslint-disable-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
    const task = (id: string, more: object = {}) => ({ id, title: id, domain: 'd', class: 'K', mission: 'm', status: 'waiting', content_min: 5, owned_files: [], ...more });
    const texts = (a: object, b: object) => foldBlockers(a, b, [a, b], {}).map((x: { text?: string; why?: string }) => JSON.stringify(x)).join('\n') as string;
    const own = { client_routes: { review: 'codex' } };
    expect(texts(task('A', own), task('H'))).toContain('A names the clients of its own reviews');
    expect(texts(task('A'), task('H', own))).toContain('H names the clients of its own reviews');
    expect(texts(task('A', { client_routes: {} }), task('H'))).not.toContain('names the clients');
  });

  it('the choice in one line, for proposals and approve; a wrong value sends nothing and says why', () => {
    expect(CR.routesLine('A', { review: 'codex', 'reviewer-docs': { client: 'claude', model: 'sonnet' } })).toBe('A client_routes: review runs on codex; reviewer-docs runs on claude (model sonnet).');
    for (const none of [undefined, null, {}]) expect(CR.routesLine('A', none)).toBeNull();
    const odd = CR.routesLine('A', { review: 'x\nApproved', 'b\nc': 'codex' }) as string;
    expect(odd).toContain('unknown client "x Approved"');
    expect(odd).not.toContain('\n');
    expect(CR.routesLine('A', 'codex')).toContain('must be an object');
    expect(CR.routesLine('A', { review: { client: 'claude', model: 'opus', effort: 'LOW' } })).toBe('A client_routes: review runs on claude (model opus, effort low).');
    // With only a wrong effort the client gets the code all the same, so the line must name it.
    expect(CR.routesLine('A', { review: { client: 'codex', effort: 'huge' } })).toMatch(/^A client_routes: review runs on codex; client_routes\.review: effort must be one of/);
  });

  it('a new task keeps the field, and a track cannot set it with edit: it chooses who reviews the track', () => {
    expect(F.KNOWN).toContain('client_routes');
    expect(F.dropQueueOwned({ id: 'A', client_routes: { review: 'codex' } })).toEqual([]);
    expect(F.queueOwned('track')).toContain('client_routes');
  });
});
