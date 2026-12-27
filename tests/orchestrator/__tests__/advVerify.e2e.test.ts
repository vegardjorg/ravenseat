// =============================================================
// advVerify.e2e.test.ts: the check of the findings of an adversarial review through the real CLI (ADV-VERIFY-1).
//
// Locks what lib/__tests__/advVerify.test.ts fakes: `xreview now` with a stand-in Codex program on PATH, the start line in the
// pulse, the helper's answer from the time log and its transcript, the verdicts in the finding log, the tasks through
// `ravenseat add`, and `decide --apply-recommended` on the ids the pulse prints. Once with propose, once with auto.
// Runs queue.mjs against a temporary queue and a temporary git repo, never the real one.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

const FINDINGS = [
  { severity: 'H', class: 'unchecked-error', file: 'src/a.ts', line: 1, summary: 'The save result is not checked.' },
  { severity: 'M', class: 'unchecked-error', file: 'src/a.ts', line: 20, summary: 'Two stores hold the same value.' },
  { severity: 'L', class: 'unchecked-error', file: 'src/a.ts', line: 40, summary: 'The loop never ends.' },
];
const ANSWER = [
  'VERDICT 1 | confirmed | L | none | src/a.ts:1 | A failed save is silent | The text is lost | build: it is a small fix',
  'VERDICT 2 | confirmed | M | design | src/a.ts:20 | Two stores can disagree | A wrong value is shown | build: choose one store',
  'VERDICT 3 | false | L | none | src/a.ts:40 | The loop has an end | None | drop: it is wrong',
].join('\n');

/** A project with one commit on main, and a Codex program that reports FINDINGS. */
function setup(confirmed?: string, answer = ANSWER) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-adv-verify-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  copyRepo(repo, { extraBranch: { name: 'next', files: { 'src/a.ts': 'export const a = 1;\n'.repeat(50), 'package.json': '{}\n' }, message: 'feat: a' } });
  const env = cleanGitEnv();
  expect(spawnSync('git', ['-C', repo, 'merge', '-q', '--ff-only', 'next'], { env, windowsHide: true }).status).toBe(0);
  const bin = path.join(folder, 'bin');
  const script = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  const body = `#!/usr/bin/env node
const args = process.argv.slice(2);
require('fs').writeFileSync(args[args.indexOf('--output-last-message') + 1], ${JSON.stringify(FINDINGS.map((x) => JSON.stringify(x)).join('\n'))});
`;
  fs.writeFileSync(script, body);
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '');
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'codex'), body, { mode: 0o755 });
  const config = path.join(folder, 'queue.config.json');
  fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', ...(confirmed ? { adversarialReview: { confirmed } } : {}) }));
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks: [] }));
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  Object.assign(env, {
    PATH: [bin, process.env.PATH ?? process.env.Path].join(path.delimiter), RAVENSEAT_HOST: 'claude',
    QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  });
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: repo, windowsHide: true });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const json = (name: string) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
  const log = () => fs.readFileSync(path.join(folder, 'findings.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { folder, run, json, log, answer };
}

/** The helper the start line asked for: its rows in the time log and its transcript, as the client writes them. */
function helperAnswers(folder: string, message: string, answer: string) {
  const time = new Date(Date.now() + 1000).toISOString();
  const row = (event: string) => JSON.stringify({ time, wave: 'queue', event, agent_id: 'a1', agent_type: 'reviewer-challenger' });
  fs.appendFileSync(path.join(folder, 'times.jsonl'), `${row('start')}\n${row('done')}\n`);
  const dir = path.join(folder, 'transcripts', 'sess-1', 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  const said = [
    { type: 'user', timestamp: time, message: { role: 'user', content: message } },
    { type: 'assistant', timestamp: time, message: { id: 'm-a1', role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text: answer }], usage: { input_tokens: 1, output_tokens: 1 } } },
  ];
  fs.writeFileSync(path.join(dir, 'agent-a1.jsonl'), `${said.map((x) => JSON.stringify(x)).join('\n')}\n`);
}

/** From `xreview now` to the pulse that brings the checked list; returns what that pulse printed. */
async function checked(p: ReturnType<typeof setup>) {
  const now = p.run('xreview', 'now', '--agents', 'codex');
  expect(now.code, now.error + now.out).toBe(0);
  await vi.waitFor(() => expect(p.json('adv-review.json').running.agents.codex.state).toBe('answered'), { timeout: 40_000, interval: 250 });
  const start = p.run('pulse-check').out;
  expect(start).toMatch(/^XREVIEW CHECK AR-1: start this agent now, .*reviewer-challenger/m);
  expect(start).not.toMatch(/XREVIEW IN/);
  const message = /Read \S+findings-check\.md and follow it\. Check of the findings of AR-1, read-only\./.exec(start)?.[0];
  expect(message, start).toBeTruthy();
  helperAnswers(p.folder, message!, p.answer);
  return p.run('pulse-check').out;
}

describe('the findings of an adversarial review are checked by one helper, through the CLI', () => {
  it('the confirmed ones are proposed tasks, the false one is closed, and one answer approves the list', async () => {
    const p = setup();
    const out = await checked(p);
    expect(out).toMatch(/^XREVIEW IN AR-1: 3 finding\(s\) .* from codex, checked by claude: 2 confirmed, 0 exaggerated, 1 false, 0 known\./m);
    const tasks = () => p.json('queue.json').tasks.map((t: Record<string, unknown>) => [t.id, t.status, t.class]);
    expect(tasks()).toEqual([['ADV-F-1', 'proposed', 'K'], ['ADV-F-2', 'proposed', 'D']]);
    expect(p.log().filter((r) => r.update).map((r) => [r.item, r.update,r.verdict ?? r.evidence])).toEqual([
      ['F-1', 'verdict', 'accepted'],
      ['F-2', 'verdict', 'accepted'],
      ['F-3', 'outcome', 'false: The loop has an end (src/a.ts:40)'],
      ['F-3', 'verdict', 'false-positive'],
    ]);
    const list = fs.readFileSync(path.join(p.folder, 'adv-review', 'AR-1-owner.md'), 'utf8');
    expect(list).toMatch(/^1\. \[LOW\] A failed save is silent$/m);
    expect(list).toMatch(/^2\. \[MEDIUM\] Two stores can disagree$/m);
    const ids = /decide --apply-recommended --ids "([^"]+)"/.exec(out)?.[1];
    expect(ids).toBe('ADV-F-1,ADV-F-2');
    const yes = p.run('decide', '--apply-recommended', '--ids', ids!);
    expect(yes.code, yes.error + yes.out).toBe(0);
    expect(tasks().map((t: unknown[]) => t[1])).not.toContain('proposed');
  }, 120_000);

  it('with auto the plain fix is approved with the severity of the helper; the design choice and a protected file still wait for the owner', async () => {
    const p = setup('auto', ANSWER.replace(/^VERDICT 3 .*$/m, 'VERDICT 3 | confirmed | L | none | package.json:1 | A script is wrong | None | build: fix it'));
    const out = await checked(p);
    expect(out).toMatch(/Approved by the setting auto: ADV-F-1\..*--ids "ADV-F-2,ADV-F-3"/);
    const [plain, choice, guarded] = p.json('queue.json').tasks;
    expect(guarded).toMatchObject({ id: 'ADV-F-3', status: 'proposed', class: 'K' });
    expect(plain).toMatchObject({ id: 'ADV-F-1', status: 'waiting', labels: expect.arrayContaining(['severity-low']) });
    expect(choice).toMatchObject({ id: 'ADV-F-2', status: 'proposed', labels: expect.arrayContaining(['owner-decision']) });
  }, 120_000);
});
