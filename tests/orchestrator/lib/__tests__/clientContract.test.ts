/* e2e-ok: imports cli/context.mjs, which keeps its paths from its import, so it needs a module graph of its own (no process is started) */
// =============================================================
// clientContract.test.ts:the shared contract every client adapter in lib/clients/index.js must keep.
//
// Each adapter has an id, its capabilities as data (the six boolean keys), the interface functions, and dispatches
// its own sample descriptor (tests/fixtures/clients/<id>/descriptor.json) into its format. A new client is done when it
// passes here. The registry gives the default client for a missing id and a clear error for an unknown one. B1: each
// client declares its execution facts, and host(), worker(id) and source(row) name the three roles apart.
// =============================================================
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const HP = require('../../../../plugin/scripts/orchestrator/lib/hostProcess.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AT = require('../../../../plugin/scripts/orchestrator/lib/logic/attempt.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RS = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { clientWait } = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');

type Adapter = {
  id: string;
  capabilities: Record<string, unknown>;
  dispatch: (d: object) => Record<string, unknown>;
  fillEntry: (d: object) => Record<string, unknown>;
  agentLabel: (d: object) => string;
  startLine: (d: object) => string;
  resumeLine: (d: object) => string;
  sameTurnBlock: (agents: object[]) => string[];
};

const CLIENTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients');
const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients');
const CAPABILITIES = ['cloud', 'hooks', 'resume', 'sandbox', 'structuredOutput', 'usage'];
const FUNCTIONS = ['dispatch', 'fillEntry', 'agentLabel', 'startLine', 'resumeLine', 'sameTurnBlock', 'missionAddendum'];
const adapters: Adapter[] = CL.adapters;
const fixture = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(FIXTURES, id, 'descriptor.json'), 'utf8'));

describe('client adapters: the shared contract', () => {
  it('the registry has at least one adapter, each id once', () => {
    expect(adapters.length).toBeGreaterThan(0);
    expect(new Set(CL.clientIds()).size).toBe(adapters.length);
  });

  describe.each(adapters.map((a) => [a.id, a] as const))('%s', (id, adapter) => {
    it('continueLine, when it has one, names the agent and carries the message as given', () => {
      const line = (adapter as unknown as { continueLine?: (x: object) => string }).continueLine;
      if (!line) return;
      const out = line({ agent: 'agent-x1', message: 'Fix round 1 for A: read brief.md' });
      expect(out).toContain('agent-x1');
      expect(out).toContain('Fix round 1 for A: read brief.md');
      expect(out).not.toMatch(/\n/);
    });

    it('has a lowercase id that matches its folder', () => {
      expect(id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(fs.existsSync(path.join(CLIENTS, id, 'index.js'))).toBe(true);
    });

    it('has the six capabilities as booleans, and only those', () => {
      expect(Object.keys(adapter.capabilities).sort()).toEqual(CAPABILITIES);
      for (const k of CAPABILITIES) expect(typeof adapter.capabilities[k]).toBe('boolean');
    });

    it('declares its execution facts (B1): host, agentOf (known host ids) and legacySource', () => {
      const x = CL.execution(id);
      expect(Object.keys(x).sort()).toEqual(['agentOf', 'host', 'legacySource']);
      expect(typeof x.host).toBe('boolean');
      expect(typeof x.legacySource).toBe('boolean');
      expect(Array.isArray(x.agentOf)).toBe(true);
      for (const h of x.agentOf) expect(CL.hostIds()).toContain(h);
      expect(Object.isFrozen(x) && Object.isFrozen(x.agentOf)).toBe(true);
    });

    it('has the interface functions', () => {
      for (const f of FUNCTIONS) expect(typeof (adapter as unknown as Record<string, unknown>)[f]).toBe('function');
    });

    it('its fixture is a descriptor for this client with the neutral fields', () => {
      const d = fixture(id);
      expect(d.client).toBe(id);
      expect(d.expects).toEqual([...MD.EXPECTS]);
      for (const k of ['task_id', 'track_id', 'role', 'branch', 'base_sha', 'prompt_file', 'effort'])
        expect(d).toHaveProperty(k);
    });

    it('dispatches the fixture and derives the lines and the fill entry from it', () => {
      const d = fixture(id);
      const x = adapter.dispatch(d);
      expect(x && typeof x).toBe('object');
      // The fill entry keeps every neutral queue-fill.json field from the descriptor.
      expect(adapter.fillEntry(d)).toMatchObject(MD.fillRecord(d));
      for (const line of [adapter.agentLabel(d), adapter.startLine(d), adapter.resumeLine(d)]) {
        expect(typeof line).toBe('string');
        expect(line.length).toBeGreaterThan(0);
      }
      expect(adapter.resumeLine(d)).toContain(d.track_id);
      expect(adapter.sameTurnBlock([])).toEqual([]);
      expect(adapter.sameTurnBlock([x]).length).toBeGreaterThan(0);
      // The mission addendum fills the template's client placeholders with non-empty text.
      const a = adapter.missionAddendum({});
      expect(Object.keys(a.template).length).toBeGreaterThan(0);
      expect(typeof a.reportOutside).toBe('string');
    });
  });

  it('clientFor: a missing id is the default (first) client, an unknown one throws a clear error', () => {
    for (const none of [undefined, null, '']) expect(CL.clientFor(none)).toBe(adapters[0]);
    for (const a of adapters) expect(CL.clientFor(a.id)).toBe(a);
    expect(() => CL.clientFor('no-such-client')).toThrow(/Unknown client "no-such-client" \(known: /);
  });

  it('sameTurnLines: one block per client, helpers join the default client', () => {
    const d = fixture(adapters[0].id);
    expect(CL.sameTurnLines([], [])).toEqual([]);
    const lines: string[] = CL.sameTurnLines([d], []);
    expect(lines).toEqual(adapters[0].sameTurnBlock([adapters[0].dispatch(d)]));
  });
});

describe('host, worker and source (B1)', () => {
  it('host(): the default client hosts; a named host must declare host, an unknown one throws', () => {
    expect(CL.host()).toBe(adapters[0]);
    expect(CL.hostIds().length).toBeGreaterThan(0);
    for (const a of adapters) {
      if (CL.execution(a.id).host) expect(CL.host(a.id)).toBe(a);
      else expect(() => CL.host(a.id)).toThrow(new RegExp(`Client "${a.id}" cannot host the orchestrator here \\(hosts: `));
    }
    expect(() => CL.host('no-such-client')).toThrow(/Unknown client "no-such-client"/);
  });

  it('worker(): the task client, the default for none, a clear error for an unknown one', () => {
    for (const none of [undefined, null, '']) expect(CL.worker(none)).toBe(adapters[0]);
    for (const a of adapters) expect(CL.worker(a.id)).toBe(a);
    expect(CL.worker(' Claude ')).toBe(CL.clientFor('claude'));
    expect(() => CL.worker('no-such-client')).toThrow(/Unknown client "no-such-client" \(known: /);
  });

  it('source(): mixed history reads each row through its own adapter; rows without client stay claude', () => {
    const legacy = adapters.filter((a) => CL.execution(a.id).legacySource);
    expect(legacy.map((a) => a.id)).toEqual(['claude']);
    const rows = [
      { at: '2026-11-01', tokens: 1 }, // written before the client field existed
      { at: '2026-12-01', client: null },
      { at: '2026-12-02', client: '' },
      { at: '2026-12-03', client: 'claude' },
      { at: '2026-12-04', client: 'codex' },
      { at: '2026-12-05', client: 'CODEX ' },
      { at: '2026-12-06', client: 'zz-not-installed' },
    ];
    expect(rows.map((r) => CL.source(r)?.id ?? null)).toEqual([
      'claude', 'claude', 'claude', 'claude', 'codex', 'codex', null,
    ]);
    // The same through the id itself (an attempt's client).
    expect(CL.source(undefined)).toBe(CL.clientFor('claude'));
    expect(CL.source('codex')).toBe(CL.clientFor('codex'));
    expect(CL.source('zz-not-installed')).toBeNull();
    // Old rows follow legacySource, not the registry order or the host.
    for (const a of adapters) expect(CL.source({}) === a).toBe(CL.execution(a.id).legacySource);
  });

  it('runsAsAgent reads the explicit agentOf of the worker, for every worker and host pair', () => {
    for (const w of adapters)
      for (const h of adapters) {
        const want = CL.execution(h.id).host && CL.execution(w.id).agentOf.includes(h.id);
        expect(CL.runsAsAgent(w.id, h.id)).toBe(want);
      }
    expect(CL.runsAsAgent('no-such-client')).toBe(false);
    expect(CL.runsAsAgent('claude', 'no-such-client')).toBe(false);
  });

  it('no behavior change for today\'s tasks: Claude (and none) start as agents, Codex runs by hand', () => {
    for (const none of [undefined, null, '']) expect(CL.runsAsAgent(none)).toBe(true);
    expect(CL.runsAsAgent('claude')).toBe(true);
    expect(CL.runsAsAgent('codex')).toBe(false);
    expect(CL.execution('codex')).toEqual({ host: false, agentOf: [], legacySource: false });
    expect(CL.commonArgs('codex')).toEqual(['--client', 'codex']);
    expect(CL.commonArgs(undefined)).toEqual([]);
  });
});

// HN-1 (owner 18.12): the running host is RAVENSEAT_HOST, else the host the takeover recorded in orchestrator.json,
// else the default; host(currentHost()) still refuses a client without host: true.
describe('currentHost and the takeover host (HN-1)', () => {
  const nonHosts = adapters.filter((a) => !CL.execution(a.id).host);
  const defaultId = adapters[0].id;
  const saved = { host: process.env.RAVENSEAT_HOST, folder: process.env.QUEUE_FOLDER };
  let dir = '';
  const writeCursor = (cursor: object) =>
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), JSON.stringify(cursor), 'utf8');
  const restore = (k: string, v: string | undefined) => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn1-'));
    delete process.env.RAVENSEAT_HOST;
    process.env.QUEUE_FOLDER = dir;
  });
  afterEach(() => {
    restore('RAVENSEAT_HOST', saved.host);
    restore('QUEUE_FOLDER', saved.folder);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('there is a client that cannot host, to check the refusal with', () => {
    expect(nonHosts.length).toBeGreaterThan(0);
  });

  it('reads the host in orchestrator.json; RAVENSEAT_HOST wins; the default otherwise', () => {
    // No cursor, a cursor without host, a broken cursor: the default.
    expect(CL.currentHost()).toBe(defaultId);
    writeCursor({ session: 's', updated: new Date().toISOString() });
    expect(CL.currentHost()).toBe(defaultId);
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), '{ not json', 'utf8');
    expect(CL.currentHost()).toBe(defaultId);
    // The recorded host, read from the data folder (QUEUE_FOLDER), trimmed and lowercased.
    writeCursor({ session: 's', host: ' Codex ' });
    expect(CL.currentHost()).toBe('codex');
    // RAVENSEAT_HOST overrides the cursor; an empty one does not count.
    process.env.RAVENSEAT_HOST = 'antigravity';
    expect(CL.currentHost()).toBe('antigravity');
    process.env.RAVENSEAT_HOST = '  ';
    expect(CL.currentHost()).toBe('codex');
    // The same through the parameters (no file, no process env).
    expect(CL.currentHost({ env: {}, cursor: null })).toBe(defaultId);
    expect(CL.currentHost({ env: {}, cursor: { host: 'claude' } })).toBe('claude');
    expect(CL.currentHost({ env: { RAVENSEAT_HOST: 'codex' }, cursor: { host: 'claude' } })).toBe('codex');
    expect(CL.currentHost({ env: {}, cursor: { host: 42 } })).toBe(defaultId);
    expect(CL.currentHost({ env: {}, folder: path.join(dir, 'missing') })).toBe(defaultId);
  });

  it('the takeover records the host: --host, else RAVENSEAT_HOST, else the same session\'s, else the default', () => {
    // The programs above the command, as a real Claude Code session has them (HOST-ID-1; the refusals are below).
    const above = () => ({ clients: ['claude'], complete: true });
    expect(CL.cursorHost({ env: {}, above })).toBe(defaultId);
    expect(CL.cursorHost({ flag: ' CLAUDE ', env: {}, above })).toBe('claude');
    expect(CL.cursorHost({ env: { RAVENSEAT_HOST: 'claude' }, above })).toBe('claude');
    // The same session keeps the recorded host; a new session (or an expired cursor) is the default again.
    expect(CL.cursorHost({ env: {}, previous: { host: 'claude' }, sameSession: true, above })).toBe('claude');
    expect(CL.cursorHost({ env: {}, previous: { host: 'antigravity' }, sameSession: false, above })).toBe(defaultId);
    // What the takeover writes is what currentHost reads back.
    writeCursor({ session: 's', host: CL.cursorHost({ flag: defaultId, env: {}, above }) });
    expect(CL.currentHost()).toBe(defaultId);
    expect(CL.host(CL.currentHost())).toBe(adapters[0]);
  });

  it('never: a client without host: true is accepted as host, from the flag, the variable, the cursor or a hand edit', () => {
    for (const a of nonHosts) {
      const refused = new RegExp(`Client "${a.id}" cannot host the orchestrator here`);
      // The takeover refuses to record it, whichever way it comes.
      expect(() => CL.cursorHost({ flag: a.id, env: {} })).toThrow(refused);
      expect(() => CL.cursorHost({ env: { RAVENSEAT_HOST: a.id } })).toThrow(refused);
      expect(() => CL.cursorHost({ env: {}, previous: { host: a.id }, sameSession: true })).toThrow(refused);
      // A cursor or a variable that names it anyway: host() refuses, nothing starts as an agent, helpers are refused.
      for (const set of [() => writeCursor({ session: 's', host: a.id }), () => { process.env.RAVENSEAT_HOST = a.id; }]) {
        delete process.env.RAVENSEAT_HOST;
        writeCursor({ session: 's' });
        set();
        expect(CL.currentHost()).toBe(a.id);
        expect(() => CL.host(CL.currentHost())).toThrow(refused);
        for (const w of adapters) expect(CL.runsAsAgent(w.id)).toBe(false);
        expect(CL.runsAsAgent(undefined)).toBe(false);
        expect(() => CL.sameTurnLines([], [{ subagent_type: 'x', message: 'm' }])).toThrow(refused);
      }
    }
    // An unknown id is refused the same way (the clientFor error).
    expect(() => CL.cursorHost({ flag: 'no-such-client', env: {} })).toThrow(/Unknown client "no-such-client"/);
    process.env.RAVENSEAT_HOST = 'no-such-client';
    expect(CL.runsAsAgent('claude')).toBe(false);
  });

  it('the default host keeps today\'s flow: helpers join the default client, its tasks start as agents', () => {
    writeCursor({ session: 's', host: defaultId });
    const d = fixture(defaultId);
    const helper = adapters[0].dispatch(d);
    expect(CL.sameTurnLines([d], [helper])).toEqual(adapters[0].sameTurnBlock([adapters[0].dispatch(d), helper]));
    expect(CL.runsAsAgent(undefined)).toBe(true);
    expect(CL.runsAsAgent('codex')).toBe(false);
  });
});

// HOST-ID-1 (owner decision om-901cafd0f9ea): the default client is a claim whichever way it comes, and the programs
// above the command must fit it. The lists go through lib/hostProcess.js programsAbove (its own rules: hostProcess.test.ts).
describe('a claim to be Claude Code (HOST-ID-1)', () => {
  const up = (...names: string[]) => () =>
    HP.programsAbove(names.map((name, i) => ({ pid: 10 + i, ppid: i === names.length - 1 ? 1 : 11 + i, name, cmd: name })), { pid: 10 });
  const DESK = ['WindowsTerminal.exe', 'explorer.exe'];
  const CLAUDE_CODE = up('bash.exe', 'claude.exe', ...DESK);
  const OWN_TERMINAL = up('powershell.exe', ...DESK);
  const ORPHAN = up('bash.exe');
  const UNREADABLE = () => HP.programsAbove(null);
  /** Every way to claim: the flag, the variable, and neither (a pulse under a new session name falls back to it). */
  const CLAIMS = [
    ['--host claude', { flag: 'claude', env: {} }],
    ['RAVENSEAT_HOST=claude', { env: { RAVENSEAT_HOST: 'claude' } }],
    ['a new session name', { env: {} }],
  ] as const;
  const RECORDS = [null, { session: 'old', host: 'claude' }, { session: 'old', host: 'codex' }, { session: 'old', host: 'antigravity' }];

  it.each(CLAIMS)('%s is refused with codex or agy above, also with a Claude Code process in between', (_, claim) => {
    for (const previous of RECORDS)
      for (const [client, exe] of [['codex', 'codex.exe'], ['antigravity', 'agy.exe']])
        for (const above of [up('powershell.exe', exe, ...DESK), up('bash.exe', 'claude.exe', 'bash.exe', exe, ...DESK), up('bash.exe', exe)])
          expect(() => CL.cursorHost({ ...claim, previous, above })).toThrow(`runs under "${client}"`);
  });

  it.each(CLAIMS)('%s changes a recorded non-Claude host from Claude Code or the owner\'s terminal, not from an unclear chain', (_, claim) => {
    for (const host of ['codex', 'antigravity']) {
      const o = { ...claim, previous: { session: 'old', host } };
      expect(CL.cursorHost({ ...o, above: CLAUDE_CODE })).toBe('claude');
      expect(CL.cursorHost({ ...o, above: OWN_TERMINAL })).toBe('claude');
      for (const above of [ORPHAN, UNREADABLE, up('bash.exe', 'claude.exe')])
        expect(() => CL.cursorHost({ ...o, above })).toThrow(`The recorded host is "${host}"`);
    }
  });

  it('RAVENSEAT_HOST=claude does not override a recorded non-Claude host', () => {
    const env = { RAVENSEAT_HOST: 'claude' };
    expect(CL.currentHost({ env, cursor: { host: 'codex' } })).toBe('codex');
    expect(CL.currentHost({ env, cursor: { host: 'antigravity' } })).toBe('antigravity');
    expect(CL.currentHost({ env, cursor: null })).toBe('claude');
    // The same session keeps codex, which cannot host, so nothing is recorded; not even from Claude Code itself.
    expect(() => CL.cursorHost({ env, previous: { session: 's', host: 'codex' }, sameSession: true, above: CLAUDE_CODE })).toThrow(
      /Client "codex" cannot host/,
    );
  });

  it('never: a changed result for a Claude Code session, also when its chain cannot be read', () => {
    for (const [, claim] of CLAIMS)
      for (const previous of [null, { session: 'old' }, { session: 'old', host: 'claude' }])
        for (const above of [CLAUDE_CODE, OWN_TERMINAL, ORPHAN, UNREADABLE])
          expect(CL.cursorHost({ ...claim, previous, above })).toBe('claude');
  });

  it('never: a process walk when the host and the session name are the same as in the record', () => {
    let walks = 0;
    const above = () => {
      walks++;
      return CLAUDE_CODE();
    };
    const previous = { session: 's', host: 'claude' };
    for (const [, claim] of CLAIMS) CL.cursorHost({ ...claim, previous, sameSession: true, above });
    expect(walks).toBe(0);
    // A new name, an expired record under its old name (both sameSession false), and a record without a host are checked.
    CL.cursorHost({ env: {}, previous, above });
    CL.cursorHost({ env: {}, previous: { session: 's' }, sameSession: true, above });
    expect(walks).toBe(2);
  });

  it('a refusal on an unclear chain names the way on for the owner, and that way works', () => {
    const o = { flag: 'claude', env: {}, above: UNREADABLE };
    expect(() => CL.cursorHost({ ...o, previous: { session: 'old', host: 'codex' } })).toThrow('ravenseat orchestrator stop');
    expect(CL.cursorHost({ ...o, previous: null })).toBe('claude'); // the marker is gone after the stop
    expect(() => CL.cursorHost({ ...o, previous: null, above: up('bash.exe', 'codex.exe') })).toThrow('runs under "codex"');
    // The reason no task starts names it too, since RAVENSEAT_HOST=claude does not override a recorded host.
    expect(clientWait({ id: 'A' }, 'codex')).toMatch(/^no task starts: Client "codex" cannot host .*run "ravenseat orchestrator stop"/);
  });
});

// The real pulseCursor (cli/context.mjs) and marker file, with the programs above passed in. The CLI on top, with the
// machine's own list too: stallWatch.e2e.test.ts.
describe('the marker under a claim (HOST-ID-1)', () => {
  const UNDER_CODEX = () => ({ clients: ['codex'], complete: true });
  const KEYS = ['RAVENSEAT_HOST', 'QUEUE_FOLDER', 'QUEUE_SESSION', 'QUEUE_TICK'];
  const saved = KEYS.map((k) => [k, process.env[k]] as const);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-id-'));
  const file = path.join(dir, 'orchestrator.json');
  const marker = () => fs.readFileSync(file, 'utf8');
  const record = (host: string, minAgo = 5) => {
    fs.writeFileSync(file, JSON.stringify({ session: 'orch', updated: new Date(Date.now() - minAgo * 60_000).toISOString(), event: 'pulse', host }));
    return marker();
  };
  let pulseCursor: (event: string, o: { strict?: boolean; above: () => object }) => { session: string; host: string } | null;

  beforeAll(async () => {
    process.env.QUEUE_FOLDER = dir; // context.mjs keeps its paths from its import
    ({ pulseCursor } = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs'));
  });
  beforeEach(() => {
    for (const k of KEYS) if (k !== 'QUEUE_FOLDER') delete process.env[k];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(() => {
    for (const [k, v] of saved)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a command that is not the pulse goes on: nothing thrown, the marker unchanged, and one line however often it pulses', () => {
    const before = record('claude');
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.QUEUE_SESSION = 'orch 2';
    for (const event of ['fill', 'start A', 'receive A']) expect(pulseCursor(event, { above: UNDER_CODEX })).toBeNull();
    expect(said.mock.calls).toEqual([[expect.stringMatching(/^NOTE: the orchestrator marker is unchanged \(host claude\): This command runs under "codex"/)]]);
    expect(marker()).toBe(before);
  });

  it('an expired marker is checked under its old name too, and a live one is not', () => {
    const expired = record('claude', 150);
    expect(() => pulseCursor('pulse', { strict: true, above: UNDER_CODEX })).toThrow('This command runs under "codex"');
    expect(marker()).toBe(expired);
    record('claude');
    const walk = vi.fn(UNDER_CODEX);
    expect(pulseCursor('pulse', { strict: true, above: walk })).toMatchObject({ session: 'orch', host: 'claude' });
    expect(walk).not.toHaveBeenCalled();
  });

  it('from a recorded codex a new session takes over in the owner\'s terminal, and not on an unclear chain', () => {
    const before = record('codex');
    process.env.QUEUE_SESSION = 'orch 2';
    expect(() => pulseCursor('pulse', { strict: true, above: () => ({ clients: [], complete: false }) })).toThrow('The recorded host is "codex"');
    expect(marker()).toBe(before);
    pulseCursor('pulse', { strict: true, above: () => ({ clients: [], complete: true }) });
    expect(JSON.parse(marker())).toMatchObject({ session: 'orch 2', host: 'claude' });
  });

  it('a client that cannot host is refused from RAVENSEAT_HOST and from the same session\'s record', () => {
    const above = () => ({ clients: ['claude'], complete: true });
    let before = record('claude');
    process.env.RAVENSEAT_HOST = 'codex';
    expect(() => pulseCursor('pulse', { strict: true, above })).toThrow('Client "codex" cannot host');
    expect(marker()).toBe(before);
    delete process.env.RAVENSEAT_HOST;
    before = record('codex');
    expect(() => pulseCursor('pulse', { strict: true, above })).toThrow('Client "codex" cannot host');
    expect(marker()).toBe(before);
  });
});

// CLW-1: pick reserves an attempt for a hand-run client; its line carries the attempt id, the base commit and the
// attempt's own report path; receive refuses a RESULT line that names another attempt and still reads one with none.
describe('hand-run attempts (CLW-1)', () => {
  const handRun = adapters.filter((x) => !CL.runsAsAgent(x.id));
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  const T0 = '2026-12-13T10:00:00.000Z';
  const reserveFor = (adapter: Adapter, list: object[] = [], over: Record<string, unknown> = {}) =>
    AT.reserve(list, {
      client: adapter.id, capabilities: adapter.capabilities, round: 0, baseSha: SHA, now: T0, scratch: '/scratch',
      taskId: 'R7', fresh: true, attemptFolder: true, ...over,
    });
  const descriptorFor = (id: string, attempt: { id: string, base_sha: string, artifacts: { report: string } } | null) => {
    const fx = fixture(id);
    return MD.missionDescriptor({ id: fx.task_id, class: fx.class, branch: fx.branch, migr_block: null }, {
      client: id, worktree: fx.worktree, promptFile: fx.prompt_file, sandbox: fx.sandbox ?? null,
      baseSha: attempt?.base_sha ?? null, attemptId: attempt?.id ?? null, reportFile: attempt?.artifacts.report ?? null,
    });
  };
  // A path in a printed line: as it is (Codex quotes it), or escaped once more inside JSON (Antigravity's intent).
  const shows = (line: string, p: string) => line.includes(p) || line.includes(JSON.stringify(p).slice(1, -1));

  it('there is a hand-run client to check', () => {
    expect(handRun.map((x) => x.id)).toContain('codex');
  });

  describe.each(handRun.map((x) => [x.id, x] as const))('%s', (id, adapter) => {
    it('pick reserves a fresh attempt with its own report folder and the base commit', () => {
      const first = reserveFor(adapter);
      expect(first.attempt.id).toBe('a1');
      expect(first.attempt.client).toBe(id);
      expect(first.attempt.base_sha).toBe(SHA);
      expect(first.attempt.artifacts.report).toBe(path.join('/scratch', 'R7', 'a1', 'track-result.md'));
      // A second pick is a new run: a new attempt, and the earlier reservation is closed, so its report is not this one's.
      const again = reserveFor(adapter, first.attempts, { now: '2026-12-13T10:05:00.000Z' });
      expect(again.attempt.id).toBe('a2');
      expect(again.attempts[0]).toMatchObject({ id: 'a1', state: 'ended', outcome: 'superseded' });
      // Without fresh, a live reservation stays the same attempt (start and fill, unchanged).
      expect(reserveFor(adapter, first.attempts, { fresh: false }).attempt.id).toBe('a1');
      // Without attemptFolder (and no capability), no report path: the old newest-file rule.
      expect(reserveFor(adapter, [], { attemptFolder: false }).attempt.artifacts).toEqual({ report: null, handover: null });
    });

    it('the hand-run line carries attempt_id, base_sha and the attempt report path', () => {
      const { attempt } = reserveFor(adapter);
      const d = descriptorFor(id, attempt);
      expect(d).toMatchObject({ attempt_id: 'a1', base_sha: SHA, report_file: attempt.artifacts.report });
      expect(adapter.dispatch(d).report).toBe(attempt.artifacts.report);
      for (const line of [adapter.startLine(d), adapter.resumeLine(d)]) {
        expect(line).toContain('attempt=a1');
        expect(line).toContain(SHA);
        expect(shows(line, attempt.artifacts.report)).toBe(true);
        expect(line).not.toMatch(/\n/);
      }
    });

    it('without an attempt the line is as before: no attempt, the report next to the mission file', () => {
      const d = descriptorFor(id, null);
      expect(d).not.toHaveProperty('attempt_id');
      expect(d).not.toHaveProperty('report_file');
      expect(adapter.startLine(d)).not.toMatch(/attempt=/);
      expect(shows(adapter.startLine(d), adapter.dispatch(fixture(id)).report as string)).toBe(true);
    });
  });

  it('receive refuses a RESULT line from another attempt and still reads one that names none', () => {
    const { attempt } = reserveFor(handRun[0]);
    const said = (tail: string) =>
      RS.parseResult(`RESULT status=DONE branch=queue/R7 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-${tail}`);
    expect(AT.resultAttempt(said(' attempt=A1'))).toBe('a1');
    expect(AT.resultAttempt(said(''))).toBeNull();
    for (const result of [said(' attempt=a1'), said(' attempt=A1'), said(''), null])
      expect(AT.foreignReports(attempt, [{ from: 'track-result.md', result }])).toEqual([]);
    const foreign = AT.foreignReports(attempt, [
      { from: '--result', result: said('') },
      { from: "the track's answer", result: null },
      { from: 'track-result.md', result: said(' attempt=a0') },
    ]);
    expect(foreign).toEqual([{ from: 'track-result.md', named: 'a0' }]);
    const msg: string = AT.foreignReportMessage('R7', attempt, foreign, 'ravenseat');
    expect(msg).toContain('track-result.md names attempt a0');
    expect(msg).toContain('not from the current attempt a1');
    expect(msg).toContain(attempt.artifacts.report);
    expect(msg).toContain('Nothing was received');
    // A task without attempts (old, or a Claude pick) has nothing to compare with: nothing is foreign.
    expect(AT.foreignReports(null, [{ from: 'x', result: said(' attempt=a9') }])).toEqual([]);
  });
});

describe('the Claude adapter', () => {
  const claude: Adapter = CL.clientFor('claude');
  it('dispatches by effort: high on track-d, medium on track, with the agent message', () => {
    const d = fixture('claude');
    const x = claude.dispatch(d);
    expect(x.subagent_type).toMatch(/^(ravenseat:)?track-d$/);
    expect(x.message).toContain(`You are track ${d.track_id} in the work queue`);
    expect(x.message).toContain(d.prompt_file);
    expect(claude.dispatch({ ...d, effort: 'medium' }).subagent_type).toMatch(/^(ravenseat:)?track$/);
    expect(claude.startLine(d)).toMatch(/^Agent: subagent_type (ravenseat:)?track-d.* \(thinkingLevel high\)\.$/);
  });

  it('the queue-fill.json entry keeps the field order skills read', () => {
    expect(Object.keys(claude.fillEntry(fixture('claude')))).toEqual([
      'id', 'class', 'subagent_type', 'model', 'prompt', 'message', 'branch', 'migr_block', 'new', 'warning',
    ]);
  });

  it('a descriptor model the Agent tool takes wins, an unknown one is ignored', () => {
    const d = fixture('claude');
    expect(claude.dispatch({ ...d, model: 'sonnet' }).model).toBe('sonnet');
    expect(claude.dispatch({ ...d, model: 'gpt-5' }).model).toBe(claude.dispatch(d).model);
  });
});
