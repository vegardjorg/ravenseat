// =============================================================
// reviewerStartReport.test.ts: what lib/reviewerStart.js writes when the answer quotes another review binding, and what it
// says when no helper started. No process and no model call: the client's transport is a fake (as in reviewerStart.test.ts).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const RS = require(`${LIB}/reviewerStart.js`) as any;
const CL = require(`${LIB}/clients/index.js`) as any;
const RI = require(`${LIB}/reviewItems.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-report-')));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

const clients = { ...CL, currentHost: () => 'codex', host: (id: string) => CL.clientFor(id), runsAsAgent: () => false };
const bound = { sha: 'a'.repeat(40), round: 2 };

/** One reviewer run whose client answers `result`; gives the report it wrote. */
async function reportOf(result: string) {
  const prompt = path.join(folder, 'reviewer-reviewer.md');
  fs.writeFileSync(prompt, 'x\n');
  let file = '';
  const spawnRunner = (runFile: string) => {
    file = runFile;
    const run = JSON.parse(fs.readFileSync(runFile, 'utf8'));
    fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run }));
    return { pid: 0 };
  };
  const program = { command: 'fake', pre: [] };
  const r = RS.startHelpers([{ role: 'reviewer', prompt, message: `Review. ${RI.bindingLine(bound)}` }], { root: folder }, { clients, spawnRunner, findProgram: () => program, readyMs: 200 });
  const { agent } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const events = [
    { type: 'system', subtype: 'init', session_id: 's-1', agents: [agent], tools: ['Read', 'Grep', 'Glob'] },
    { type: 'result', subtype: 'success', is_error: false, result },
  ];
  const transport = ({ onEvent }: { onEvent: (e: object) => void }) => ({ start: async () => events.forEach(onEvent), stop: () => {}, finish: async () => ({ code: 0 }) });
  expect((await RS.runHelper(file, { transport, program })).outcome).toBe('done');
  return fs.readFileSync(r.runs[0].report, 'utf8');
}

describe('the report of a run', () => {
  it('is bound to the commit and round of its prompt, also when the answer quotes another binding', async () => {
    const other = RI.bindingLine({ sha: 'b'.repeat(40), round: 1 });
    const text = await reportOf(`FINDINGS H=0 M=0 L=0\nThe old report says "${other}".\n${other}`);
    expect(RI.bindingOf(text)).toEqual(bound);
    expect(text).toContain('b'.repeat(40)); // what the reviewer wrote is still there to read
  });
});

describe('when no helper started', () => {
  const agents = [{ id: 'T-1', role: 'reviewer', prompt: path.join(folder, 'none.md') }];
  const deps = { clients, findProgram: () => null };
  it('the header says so, for the reviewers and for the triage helper', () => {
    const lines = RS.reviewerLines(agents, { id: 'T-1', root: folder }, deps) as string[];
    expect(lines[0]).toBe('REVIEWERS NOT STARTED by Ravenseat (claude, read only). No report comes until they are started again:');
    expect(RS.startedBlock(['x', ...lines])).toEqual(lines);
    expect(RS.triageLines(agents, { root: folder }, deps)[0]).toBe('TRIAGE NOT STARTED by Ravenseat (claude, read only). No answer comes until it is started again:');
  });
});
