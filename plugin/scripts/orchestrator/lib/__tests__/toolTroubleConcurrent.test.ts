// =============================================================
// toolTroubleConcurrent.test.ts: two writers of tool-trouble.json at the same time keep every row (A4, rest4 item 4).
//
// Why: the hook read the file, added its event and wrote it whole. Two agents whose tools failed at the same moment
// each wrote what they read plus their own event, and the last rename won: the other agent's row was gone, and the
// board missed a looping track. lib/toolTrouble.js update now does the read, add and write under the store lock.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TT_PATH = path.resolve(__dirname, '..', 'toolTrouble.js');
const N = 15;

/** A child that records N failures for its own agent as fast as it can. */
function writer(folder: string, agent: string) {
  const code = `
    const TT = require(${JSON.stringify(TT_PATH)});
    for (let i = 0; i < ${N}; i++)
      TT.update(${JSON.stringify(folder)}, { hook_event_name: 'PostToolUseFailure', agent_id: ${JSON.stringify(agent)}, tool_name: 'Bash' });
  `;
  return new Promise<number | null>((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += String(d)));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve(c) : reject(new Error(`writer ${agent} exited ${c}: ${err.slice(-400)}`))));
  });
}

describe('tool-trouble.json with two writers at once', () => {
  it('keeps every row of both agents', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tooltrouble-'));
    try {
      await Promise.all([writer(folder, 'agentA'), writer(folder, 'agentB')]);
      const state = JSON.parse(fs.readFileSync(path.join(folder, 'tool-trouble.json'), 'utf8'));
      expect(state.agentA?.failed?.length).toBe(N);
      expect(state.agentB?.failed?.length).toBe(N);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 60_000);
});
