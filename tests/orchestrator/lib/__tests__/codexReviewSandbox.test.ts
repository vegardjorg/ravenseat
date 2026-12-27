// =============================================================
// codexReviewSandbox.test.ts: a Codex reviewer where Codex's own read-only sandbox does not start (CDX-REVIEW-SANDBOX-1).
//
// Locks: (1) when the probe says so, the reviewer runs with full access and the start lines, its note and its report say it;
// (2) when the sandbox works, or the probe gives no clear answer, the arguments are what they were; (3) one probe per Codex
// version and path; (4) doctor has the fault and what helps in one line; (5) CDX-XREVIEW-SANDBOX-1: `ravenseat xreview` with
// Codex does the same (through the CLI, for a user who has only Codex: ../../__tests__/xreviewFlow.test.ts).
// No process is started: `codex` below stands in for every start of the program, and the reviewer's run is a fake transport.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const CL = require(`${LIB}/clients/index.js`) as any;
const REV = require(`${LIB}/reviewerStart.js`) as any;
const CP = require(`${LIB}/clientPresence.js`) as any;
const L = require(`${LIB}/queueLogic.js`) as any;
const AR = require(`${LIB}/advReview.js`) as any;
const { blockedReason } = require(`${LIB}/findingLine.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const root = path.resolve(__dirname, '..', '..', '..', '..');
const codexClient = CL.clientFor('codex');
/** Codex leads the queue and has no agents of its own. */
const clients = { ...CL, host: () => codexClient, runsAsAgent: () => false };

let tmp = '';
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-access-'));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const folder = () => fs.mkdtempSync(path.join(tmp, 'r-'));

/** What codex-cli 0.179.0 wrote on the PC where this was measured (27.12.2026), with the paths shortened. */
const DOWN = {
  status: 1,
  stdout: '',
  stderr:
    'windows sandbox failed: orchestrator_helper_launch_failed: setup refresh failed to launch helper: helper=C:\\long\\codex-windows-sandbox-setup.exe, ' +
    'cwd=C:\\p, log=C:\\l.log, error=Systemet finner ikke angitt bane. (os error 3)\n',
};
const WORKS = { status: 0, stdout: 'a.js\n', stderr: '' };

/** The probe's parts with a stand-in codex: `sandbox` is what `codex sandbox` ends with, `calls` every start of the program. */
function standIn(sandbox: object, { version = 'codex-cli 0.179.0', file = path.join(folder(), 'sandbox.json'), platform = 'win32' } = {}) {
  const calls: string[][] = [];
  const run = (_command: string, args: string[]) => {
    calls.push(args);
    return args.at(-1) === '--version' ? { status: 0, stdout: `${version}\n`, stderr: '' } : sandbox;
  };
  return { probe: { run, file, platform }, file, calls, probes: () => calls.filter((a) => a.includes('sandbox')) };
}

/** One path per test: an unclear answer is kept for the process, by path. */
let programs = 0;
const newProgram = () => ({ command: `C:\\codex-${++programs}\\codex.exe`, pre: [] as string[] });

/** Starts these reviewers as receive does, and gives the run files and the lines it prints. */
function receive(probe: object, { roles = ['reviewer'], program = newProgram(), deps = {} } = {}) {
  const at = folder();
  const agents = roles.map((role) => {
    const prompt = path.join(at, `reviewer-${role}.md`);
    fs.writeFileSync(prompt, 'REVIEW THIS\n');
    return { role, prompt };
  });
  const files: string[] = [];
  const lines: string[] = REV.reviewerLines(agents, { id: 'T1', root }, {
    clients, findProgram: () => program, readyMs: 1, probe,
    spawnRunner: (f: string) => {
      files.push(f);
      const p = JSON.parse(fs.readFileSync(f, 'utf8'));
      fs.writeFileSync(p.state_file, JSON.stringify({ run: p.run }));
      return { pid: 0 };
    },
    ...deps,
  });
  return { lines, files, program, run: (i = 0) => JSON.parse(fs.readFileSync(files[i], 'utf8')) };
}

/** Runs one started reviewer to its end; Codex says these last messages, one per run. */
async function finish(file: string, said: string[], over: object = {}) {
  const calls: { args: string[]; input: string }[] = [];
  const transport = (t: any) => ({
    start: async ({ input }: { input: string }) => {
      const text = said[calls.length];
      calls.push({ args: t.args, input });
      for (const e of [
        { type: 'thread.started', thread_id: 't-1' },
        { type: 'turn.started' },
        { type: 'item.completed', item: { type: 'agent_message', text } },
        { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 1 } },
      ]) t.onEvent(e);
    },
    stop: () => {},
    finish: async () => ({ code: 0 }),
  });
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  const state = await REV.runHelper(file, { transport, program: { command: 'codex', pre: [] }, clients, ...over });
  return { state, calls, text: fs.readFileSync((state.fell_back ? p.fallback : p).report_file, 'utf8') };
}
const mode = (args: string[]) => args[args.indexOf('--sandbox') + 1];
const CLEAN = 'FINDINGS H=0 M=0 L=0\nNothing found.';
const SAID = /without Codex's read-only sandbox, since that sandbox does not start here/;

describe('acceptance 1: the sandbox does not start', () => {
  it('the reviewer runs with full access and is told to change nothing; the start lines and its report say it', async () => {
    const { lines, files } = receive(standIn(DOWN).probe);
    const said = lines.filter((l) => SAID.test(l));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^ {2}NO SANDBOX codex: /);
    expect(said[0]).toContain('install path of Codex is too long');
    expect(lines.join('\n')).not.toContain('read only)');

    const { state, calls, text } = await finish(files[0], [CLEAN]);
    expect(state.outcome).toBe('done');
    expect(mode(calls[0].args)).toBe('danger-full-access');
    expect(calls[0].input).toContain('change nothing');
    expect(calls[0].input).not.toContain('in a read-only sandbox');
    expect(text.split('\n')[0]).toBe('FINDINGS H=0 M=0 L=0');
    expect(text.split('\n')[1]).toMatch(SAID);
    expect(L.reportFindings(text)).toMatchObject({ counts: { H: 0, M: 0, L: 0 } });
  });

  it('nothing else in the arguments changes', () => {
    const args = (sandbox: object) => {
      const p = receive(standIn(sandbox).probe).run();
      return codexClient.helper.command(p).args as string[];
    };
    expect(args(DOWN).map((a) => (a === 'danger-full-access' ? 'read-only' : a))).toEqual(args(WORKS));
  });

  it('the second run for the right form has the same access and note, and a blocked answer is still read as one', async () => {
    const { files } = receive(standIn(DOWN).probe);
    const again = await finish(files[0], ['No findings.', CLEAN]);
    expect(again.calls.map((c) => mode(c.args))).toEqual(['danger-full-access', 'danger-full-access']);
    expect(again.calls[1].input).not.toContain('in a read-only sandbox');

    const blocked = await finish(receive(standIn(DOWN).probe).files[0], ['REVIEW BLOCKED: no file opened', 'REVIEW BLOCKED: no file opened']);
    expect(blocked.text).toMatch(SAID);
    expect(blockedReason(blocked.text)).toBe('no file opened');
  });

  it('an automatic receive still finds the block, with the line in it', () => {
    const { lines } = receive(standIn(DOWN).probe);
    const block: string[] = REV.startedBlock(['Received.', ...lines]);
    expect(block).toEqual(lines);
    expect(block.some((l) => SAID.test(l))).toBe(true);
  });

  it('a triage helper runs the same way, and its start lines say it', () => {
    const prompt = path.join(folder(), 'triage-T1.md');
    fs.writeFileSync(prompt, 'TRIAGE\n');
    let p: any;
    const lines: string[] = REV.triageLines([{ id: 'T1', role: 'triage', prompt }], { root }, {
      clients, findProgram: newProgram, readyMs: 1, probe: standIn(DOWN).probe,
      spawnRunner: (f: string) => {
        p = JSON.parse(fs.readFileSync(f, 'utf8'));
        fs.writeFileSync(p.state_file, JSON.stringify({ run: p.run }));
        return { pid: 0 };
      },
    });
    expect(lines.filter((l) => SAID.test(l))).toHaveLength(1);
    expect(mode(codexClient.helper.command(p).args)).toBe('danger-full-access');
  });

  it('the check of an adversarial review runs the same way, and its notes say it', () => {
    const prompt = path.join(folder(), 'check.md');
    fs.writeFileSync(prompt, 'CHECK\n');
    const check = (sandbox: object) =>
      REV.startCheck({ role: 'reviewer', prompt, message: 'CHECK' }, { root }, {
        clients, findProgram: newProgram, readyMs: 1, probe: standIn(sandbox).probe,
        spawnRunner: (f: string) => {
          const p = JSON.parse(fs.readFileSync(f, 'utf8'));
          fs.writeFileSync(p.state_file, JSON.stringify({ run: p.run }));
          return { pid: 0 };
        },
      });
    expect(check(DOWN)).toMatchObject({ client: 'codex', notes: [expect.stringMatching(SAID)] });
    expect(check(WORKS).notes).toEqual([]);
  });

  it('Codex takes over from another client: its run and its report follow the probe, and the start says it could', async () => {
    const claude = CL.clientFor('claude');
    const two = { ...clients, clientFor: (id: string) => (id === 'claude' ? claude : codexClient) };
    const at = folder();
    const prompt = path.join(at, 'reviewer-reviewer.md');
    fs.writeFileSync(prompt, 'REVIEW THIS\n');
    let file = '';
    const lines: string[] = REV.reviewerLines([{ role: 'reviewer', prompt, routes: { review: 'claude' } }], { id: 'T1', root }, {
      clients: two, findProgram: newProgram, readyMs: 1, probe: standIn(DOWN).probe,
      spawnRunner: (f: string) => {
        file = f;
        const p = JSON.parse(fs.readFileSync(f, 'utf8'));
        fs.writeFileSync(p.state_file, JSON.stringify({ run: p.run }));
        return { pid: 0 };
      },
    });
    expect(lines.filter((l) => SAID.test(l))).toHaveLength(1);
    const p = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(p.client).toBe('claude');
    expect(p.unsandboxed).toBeUndefined();
    expect(p.fallback).toMatchObject({ client: 'codex', access: 'danger-full-access' });
    expect(p.fallback.input).not.toContain('in a read-only sandbox');
  });
});

describe('acceptance 2: the sandbox is never dropped without a clear answer', () => {
  const asBefore = (r: ReturnType<typeof receive>) => {
    const p = r.run();
    expect(mode(codexClient.helper.command(p).args)).toBe('read-only');
    for (const k of ['access', 'note', 'unsandboxed']) expect(p).not.toHaveProperty(k);
    expect(p.input).toContain('in a read-only sandbox');
    expect(r.lines[0]).toContain('(codex, read only)');
    expect(r.lines.join('\n')).not.toMatch(/sandbox/i);
  };

  it.each([
    ['it works', WORKS],
    ['it timed out', { ...DOWN, status: null, signal: 'SIGTERM', error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }],
    ['another error of the same helper', { ...DOWN, stderr: DOWN.stderr.replace('os error 3', 'os error 5') }],
    ['the command in it failed', { status: 1, stdout: '', stderr: 'windows sandbox failed: runner failed during SpawnChild: CreateProcessAsUserW failed: 2 (os error 3)' }],
    ['no text', { status: 1, stdout: '', stderr: '' }],
    ['nothing readable', { status: 1, stdout: null, stderr: null }],
    ['the text, but it ended well', { ...DOWN, status: 0 }],
  ])('%s', (_name, sandbox) => asBefore(receive(standIn(sandbox).probe)));

  it('a start that throws, a version that cannot be read, a broken cache, and a system that is not Windows', () => {
    const s = standIn(DOWN);
    asBefore(receive({ ...s.probe, run: () => { throw new Error('EPERM'); } }));
    asBefore(receive(standIn(DOWN, { version: '' }).probe));
    const other = standIn(DOWN, { platform: 'linux' });
    asBefore(receive(other.probe));
    expect(other.calls).toEqual([]);
    const file = path.join(folder(), 'sandbox.json');
    fs.writeFileSync(file, '{ "answers": ');
    asBefore(receive(standIn(WORKS, { file }).probe));
  });

  it('Codex is not installed: nothing is probed', () => {
    const s = standIn(DOWN);
    const { lines } = receive(s.probe, { deps: { findProgram: () => null } });
    expect(lines[1]).toContain('codex is not installed');
    expect(s.calls).toEqual([]);
  });
});

describe('acceptance 3: one probe per Codex version and path', () => {
  it.each([['down', DOWN], ['works', WORKS]])('three reviewers and a second receive share one answer (%s)', (_name, sandbox) => {
    const s = standIn(sandbox);
    const program = newProgram();
    receive(s.probe, { roles: ['reviewer', 'reviewer-security', 'reviewer-tests'], program });
    receive(s.probe, { program });
    expect(s.probes()).toHaveLength(1);
    expect(s.probes()[0].slice(0, 4)).toEqual(['sandbox', '-c', 'sandbox_mode="read-only"', '--']);
  });

  it('a new version, and another path, are probed again', () => {
    const file = path.join(folder(), 'sandbox.json');
    const program = newProgram();
    const old = standIn(DOWN, { file });
    receive(old.probe, { program });
    const next = standIn(WORKS, { file, version: 'codex-cli 0.180.0' });
    expect(receive(next.probe, { program }).run()).not.toHaveProperty('unsandboxed');
    expect(next.probes()).toHaveLength(1);
    const moved = standIn(WORKS, { file });
    expect(receive(moved.probe).run()).not.toHaveProperty('unsandboxed');
    expect(moved.probes()).toHaveLength(1);
  });

  it('no clear answer: asked once for all reviewers of one command, and not kept for the next command', () => {
    const s = standIn({ status: 1, stdout: '', stderr: 'busy' });
    receive(s.probe, { roles: ['reviewer', 'reviewer-security'] });
    expect(s.probes()).toHaveLength(1);
    expect(fs.existsSync(s.file)).toBe(false);
  });
});

describe('CDX-XREVIEW-SANDBOX-1: the outside review by Codex', () => {
  /** One run of codex in a review that is under way. `ends`: how the program ends, with `text` as its answer. */
  async function review(sandbox: object, { ends = {}, text = 'an answer' as string | null, found = true, over = {} } = {}) {
    const at = folder();
    fs.mkdirSync(path.join(at, 'adv-review', 'AR-1'), { recursive: true });
    fs.writeFileSync(path.join(at, 'adv-review.json'), JSON.stringify({ seq: 1, running: { id: 'AR-1', status: 'running', agents: { codex: { state: 'waiting' } } } }));
    const s = standIn(sandbox);
    const program = newProgram();
    let args: string[] = [];
    const d = {
      folder: at, base: 'main', now: () => Date.now(), clients, probe: { ...s.probe, ...over }, resolve: () => (found ? program : null),
      exec: async (_command: string, a: string[]) => {
        args = a;
        if (text !== null) fs.writeFileSync(a[a.indexOf('--output-last-message') + 1], text);
        return { code: 0, tail: '', timedOut: false, ...ends };
      },
    };
    const note = AR.noteOf(d, 'codex') as string;
    await AR.runAgent(d, 'AR-1', 'codex');
    return { args, note, calls: s.calls, agent: AR.readState(at).running.agents.codex };
  }
  /** The arguments without what differs between two folders. */
  const plain = (args: string[]) => args.map((a, i) => (['--cd', '--output-last-message'].includes(args[i - 1]) || i === args.length - 1 ? '*' : a));

  it('down: full access, the prompt says to change nothing, and the note and the stored answer say how it ran', async () => {
    const r = await review(DOWN);
    expect(mode(r.args)).toBe('danger-full-access');
    const [message, , told] = r.args.at(-1)!.split('\n');
    expect(message).toMatch(/assignment-codex\.md and follow it\. Adversarial review AR-1 of main, read-only\.$/);
    expect(told).toMatch(/full access and no sandbox.*change nothing/);
    expect(r.note).toMatch(SAID);
    expect(r.note).toMatch(/sent to OpenAI.*told to change nothing, but nothing stops it.*other files on this machine, \.env files and privatePaths/);
    expect(r.agent).toMatchObject({ state: 'answered', unsandboxed: expect.stringMatching(SAID) });
  });

  it('down: a run that failed says it in its reason; one that sent nothing does not', async () => {
    expect((await review(DOWN, { ends: { code: 1 }, text: null })).agent.reason).toMatch(/^it ended with exit code 1; it ran without Codex's read-only sandbox/);
    expect((await review(DOWN, { text: null })).agent.reason).toMatch(/^it ended with no answer; it ran without/);
    expect((await review(DOWN, { ends: { code: 1, tail: 'Not logged in' }, text: null })).agent.reason).toBe('codex is not signed in; sign in with codex login');
  });

  it('a sandbox that works, or no clear answer: the arguments, the note and the answer are as before', async () => {
    const works = await review(WORKS);
    expect(plain((await review(DOWN)).args).map((a) => (a === 'danger-full-access' ? 'read-only' : a))).toEqual(plain(works.args));
    for (const r of [works, await review({ status: 1, stdout: '', stderr: 'busy' }), await review(DOWN, { over: { platform: 'linux' } })]) {
      expect(mode(r.args)).toBe('read-only');
      expect(r.args.at(-1)).toMatch(/read-only\.$/);
      expect(r.note).toBe(codexClient.reviewNote);
      expect(r.agent).not.toHaveProperty('unsandboxed');
    }
  });

  it('Codex is not installed: nothing is probed, and the reason is the old one', async () => {
    const r = await review(DOWN, { found: false });
    expect(r.calls).toEqual([]);
    expect(r.agent.reason).toMatch(/^codex is not installed \(no codex to start on PATH\)$/);
  });
});

describe('acceptance 4: doctor', () => {
  /** A folder with a codex on PATH, as presence and the adapter look for it. */
  const onPath = () => {
    const bin = folder();
    fs.writeFileSync(path.join(bin, 'codex.exe'), '');
    fs.writeFileSync(path.join(bin, 'codex'), '', { mode: 0o755 });
    return { env: { PATH: bin, PATHEXT: '.EXE' } as unknown as NodeJS.ProcessEnv };
  };
  const row = (sandbox: object) => CP.doctorRow('codex', { ...onPath(), probe: standIn(sandbox).probe });

  it('one line has the fault and what helps, and it is no error', () => {
    const r = row(DOWN);
    expect(r).toMatchObject({ status: 'INFO', name: 'clients', fix: null });
    expect(r.message).toMatch(/^codex is on PATH \(client codex\), but its read-only sandbox does not start here .*, so a Codex reviewer runs without it\. What helps: .*shorter path/);
    expect(r.message).not.toContain('\n');
  });

  it('a sandbox that works, or no clear answer: the row as before', () => {
    for (const x of [WORKS, { status: 1, stdout: '', stderr: '' }]) expect(row(x)).toEqual({ status: 'OK', name: 'clients', message: 'codex is on PATH (client codex)', fix: null });
  });

  it('Codex chosen only for reviews has the line too, and no other row', () => {
    const rows = (sandbox: object, tasks: object[], config: object) => CP.doctorRows(tasks, config, { ...onPath(), probe: standIn(sandbox).probe });
    const review = { clientRoutes: { review: 'codex' } };
    expect(rows(DOWN, [], review).map((r: any) => r.message)).toEqual([expect.stringContaining('What helps')]);
    expect(rows(DOWN, [{ id: 'A', status: 'review', client: 'claude', client_routes: { reviewer: { client: 'codex' } } }], {})).toHaveLength(1);
    expect(rows(WORKS, [], review)).toEqual([]);
    expect(rows(DOWN, [], {})).toEqual([]);
    expect(rows(WORKS, [{ id: 'A', status: 'waiting', client: 'codex' }], review)).toHaveLength(1);
  });
});
