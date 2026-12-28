// =============================================================
// codexDoctorProbe.test.ts: doctor and the kept answer about Codex's read-only sandbox (cicd-RV143).
//
// Locks: (1) doctor asks again when the kept answer is "down", so a remedy that keeps the version and the path is seen, and
// the next reviewer has the sandbox back; (2) an unclear second answer keeps the fault; (3) Codex as the host of the queue
// has the fault row with no task that names it. No process is started: `run` stands in for every start of codex.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const CX = require(`${LIB}/clients/codex/index.js`) as any;
const CP = require(`${LIB}/clientPresence.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports */

let tmp = '';
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-doctor-'));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const DOWN = { status: 1, stdout: '', stderr: 'windows sandbox failed: orchestrator_helper_launch_failed: error=not found (os error 3)\n' };
const WORKS = { status: 0, stdout: 'a.js\n', stderr: '' };
const UNCLEAR = { status: 1, stdout: '', stderr: 'busy' };

/** A codex on PATH in a folder of its own, whose sandbox answers what `say` was last given. */
function codex(first: object) {
  const bin = fs.mkdtempSync(path.join(tmp, 'b-'));
  fs.writeFileSync(path.join(bin, 'codex.exe'), '');
  fs.writeFileSync(path.join(bin, 'codex'), '', { mode: 0o755 });
  let sandbox = first;
  let backend = '';
  let probes = 0;
  const run = (_command: string, args: string[]) => {
    if (args.at(-1) === '--version') return { status: 0, stdout: 'codex-cli 0.179.0\n', stderr: '' };
    if (args.includes('doctor')) return { status: 1, stdout: backend ? JSON.stringify({ checks: { 'sandbox.helpers': { details: { 'sandbox backend': backend } } } }) : '', stderr: '' };
    probes += 1;
    return sandbox;
  };
  const env = { PATH: bin, PATHEXT: '.exe' } as unknown as NodeJS.ProcessEnv;
  const probe = { run, file: path.join(bin, 'sandbox.json'), platform: 'win32' };
  return {
    say: (next: object) => void (sandbox = next),
    /** Which sandbox is chosen in Codex, as its own doctor says it. */
    choose: (next: string) => void (backend = next),
    keep: (answer: string) => fs.writeFileSync(probe.file, JSON.stringify({ answers: { [`codex-cli 0.179.0 @ ${path.join(bin, 'codex.exe')}`]: answer } })),
    probes: () => probes,
    // Windows here too, so Linux finds codex.exe as well (.exe above, as the file is written), which the kept answers name.
    row: () => CP.doctorRow('codex', { env, platform: 'win32', probe }) as { status: string; message: string },
    rows: (host?: string) => CP.doctorRows([], {}, { env, platform: 'win32', probe,...(host ? { host } : {}) }) as { status: string; message: string }[],
    /** What a reviewer's start gets for the same program: {} is the sandbox. */
    reviewer: () => CX.helper.accessFor({ command: path.join(bin, 'codex.exe'), pre: [] }, { env, ...probe }) as object,
    kept: () => JSON.parse(fs.readFileSync(probe.file, 'utf8')).answers as Record<string, string>,
  };
}

describe('doctor asks again when the kept answer is "down"', () => {
  it('a sandbox that starts after another remedy: the row is OK and "works" is kept', () => {
    const c = codex(DOWN);
    expect(c.row().message).toContain('does not start here');
    c.say(WORKS);
    expect(c.row()).toMatchObject({ status: 'OK' });
    expect(Object.values(c.kept())).toEqual(['works']);
    const asked = c.probes();
    expect(c.row()).toMatchObject({ status: 'OK' });
    expect(c.probes()).toBe(asked); // "works" is not asked again
  });

  it('a second answer that is not clear keeps the fault, and the kept answer', () => {
    const c = codex(DOWN);
    c.row();
    c.say(UNCLEAR);
    expect(c.row().message).toContain('does not start here');
    expect(Object.values(c.kept())).toEqual(['down']);
  });

  it('the row says that doctor tests it again', () => {
    expect(codex(DOWN).row().message).toMatch(/What helps: .*shorter path.*doctor again/);
  });

  it('a reviewer start still takes the kept answer with no new probe', () => {
    const c = codex(DOWN);
    expect(c.reviewer()).toMatchObject({ access: 'danger-full-access' });
    c.say(WORKS);
    expect(c.reviewer()).toMatchObject({ access: 'danger-full-access' });
    expect(c.probes()).toBe(1);
  });
});

describe('CDX-NEWPC-1: no sandbox chosen in Codex', () => {
  it('the row says so with a kept "works" too, names the choice as what helps, and is OK once one is chosen', () => {
    const c = codex(WORKS);
    c.keep('works');
    c.choose('disabled');
    const { message } = c.row();
    expect(message).toMatch(/no sandbox has been chosen in Codex here.*What helps: .*choose one/);
    expect(message).not.toContain('path');
    c.choose('elevated');
    expect(c.row()).toMatchObject({ status: 'OK' });
  });

  it('a kept "rejected" is asked again only when Codex says which sandbox is chosen', () => {
    const c = codex(WORKS);
    c.keep('rejected');
    expect(c.row().message).toMatch(/Codex rejected every command.*What helps/);
    expect(Object.values(c.kept())).toEqual(['rejected']);
    c.choose('elevated');
    expect(c.row()).toMatchObject({ status: 'OK' });
    expect(Object.values(c.kept())).toEqual(['works']);
  });
});

describe('Codex leads the queue', () => {
  it('the fault row is there with no open task and no route that names Codex, after one probe', () => {
    const c = codex(DOWN);
    expect(c.rows('codex').map((r) => r.message)).toEqual([expect.stringContaining('does not start here')]);
    expect(c.probes()).toBe(1);
    expect(c.rows('claude')).toEqual([]);
    expect(codex(WORKS).rows('codex')).toEqual([]);
  });
});
