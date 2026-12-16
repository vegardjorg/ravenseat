// =============================================================
// clientAttemptRule.test.ts: CLW-1-RV1 review rest. (1) Codex and Antigravity share one rule for the attempt id: none
// gives no attempt text, a plain word is printed, anything else throws (no run starts without the attempt= its RESULT
// line needs). (2) The Antigravity read check takes git --ext-diff and --textconv, and rg --search-zip, as no read.
// Unit level: no child process.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const CLIENTS = '../../../../plugin/scripts/orchestrator/lib/clients';
const codex = require(`${CLIENTS}/codex/index.js`);
const antigravity = require(`${CLIENTS}/antigravity/index.js`);
const hooks = require(`${CLIENTS}/antigravity/hooks.js`);
const { createPolicy } = require(`${CLIENTS}/antigravity/policy.js`);
const QB = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients');
const fixture = (id: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, id, 'descriptor.json'), 'utf8'));

describe('the attempt id: one rule for Codex and Antigravity (CLW-1 review L3)', () => {
  it('Codex prints a plain attempt id, prints none without one, and throws on one that is not a plain word', () => {
    const d = fixture('codex');
    delete d.attempt_id;
    expect(codex.startLine(d)).not.toMatch(/attempt=/);
    expect(codex.startLine({ ...d, attempt_id: 'a2' })).toContain('attempt=a2');
    for (const bad of ['a 2', 'a2;rm', '-a2', '', 7]) {
      expect(() => codex.dispatch({ ...d, attempt_id: bad }), String(bad)).toThrow(/Invalid attempt_id/);
      expect(() => antigravity.dispatch({ ...fixture('antigravity'), attempt_id: bad }), String(bad)).toThrow(/attempt_id/);
    }
  });
});

describe('the board cost of a client that reports no token use (CLW-4 review L1)', () => {
  it('a stale stored $0 on a Codex task shows no cost; a Claude task keeps its cost', () => {
    const queue = {
      tasks: [
        { id: 'CX-1', status: 'waiting', client: 'codex', cost: { usd: 0 } },
        { id: 'CL-1', status: 'waiting', cost: { usd: 2.5 } },
      ],
    };
    const cards = QB.board(queue).columns.queue as { id: string; cost_usd: number | null }[];
    expect(cards.find((c) => c.id === 'CX-1')?.cost_usd).toBeNull();
    expect(cards.find((c) => c.id === 'CL-1')?.cost_usd).toBe(2.5);
  });
});

describe('the Antigravity read check: flags that run a configured program are no read (CLW-1 review L1)', () => {
  const cwd = path.resolve('/repo/fake-worktree');
  const home = path.resolve('/home/fake-user');
  const track = { client: 'antigravity', session: 'conv-worker-1', role: 'track' };
  const pass = () => ({ kind: 'pass' });
  const mod = createPolicy({ lookupRun: () => track, assessWrite: pass, assessShell: pass, assessOtherTool: pass, home });
  const shell = (CommandLine: string) =>
    hooks.evaluate(
      { hookEventName: 'PreToolUse', conversationId: track.session, cwd, toolCall: { id: 't', name: 'run_command', args: { CommandLine } } },
      { policy: mod.decide, runContext: track },
    );

  it('denies them on a line that names AGENTS.md, and still lets the plain read through', async () => {
    for (const line of ['git diff --ext-diff AGENTS.md', 'git log -p --textconv -- AGENTS.md', 'rg --search-zip x AGENTS.md']) {
      expect((await shell(line)).decision, line).toBe('deny');
    }
    expect(await shell('git diff AGENTS.md')).toEqual({});
  });
});
