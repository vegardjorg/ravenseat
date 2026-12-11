#!/usr/bin/env node
// =============================================================
// hook-owner-first.mjs: PreToolUse hook (Bash, PowerShell, Agent) for the main session. A queue step (fill, start,
// merge, receive, resume, approve, triage, batch pack, wait) or the start of a track, reviewer or triage agent is
// denied while a message from the owner has no answer (lib/ownerPending.js reads the transcript tail). Owner 11.12:
// the queue ran on for 20 minutes while the owner's questions waited; a rule in the instructions was not enough.
//
// Only the main session (no agent_id in the payload) and only in a project with queue.config.json. Fails OPEN: a
// missing or unreadable transcript, a bad payload or any error gives no decision. Off with
// RAVENSEAT_OWNER_FIRST=off. Reads at most the last 3 MB of the transcript.
// OWNER-ACK (owner 11.12): every tool call (matcher "*") is denied while an owner message that has come in has had no
// line of text since, so the owner always gets a receipt first. Off with RAVENSEAT_OWNER_ACK=off.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TAIL = 3 * 1024 * 1024;

function projectHasQueue(dir) {
  let d = path.resolve(dir || '.');
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(d, 'queue.config.json')) || fs.existsSync(path.join(d, '.ravenseat', 'queue.config.json'))) return true;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
  return false;
}

function readTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function main(raw) {
  if (process.env.RAVENSEAT_OWNER_FIRST === 'off') return;
  // The payload and the transcript through the Claude Code adapter (lib/clients/claude: hookInput.js, ownerPending.js).
  const H = require('./lib/clients/claude/hookInput.js');
  const p = H.read(JSON.parse(String(raw || '{}').replace(/^\uFEFF/, '')));
  if (!p || p.agent.id || p.agent.type) return; // a subagent: the owner talks to the main session
  if (!p.transcript || !projectHasQueue(p.cwd)) return;
  const { ownerPending, isQueueStep, isQueueAgent, denyReason, ackReason } = require('./lib/clients/claude/ownerPending.js');
  const input = p.tool.input || {};
  let step = null;
  if (p.tool.name === 'Agent' || p.tool.name === 'Task') step = isQueueAgent(input.subagent_type) ? `Starting ${input.subagent_type}` : null;
  else if (p.tool.name === 'Bash' || p.tool.name === 'PowerShell') step = isQueueStep(input.command);
  const ack = process.env.RAVENSEAT_OWNER_ACK !== 'off';
  if (!step && !ack) return;
  let state = ownerPending(readTail(p.transcript));
  if (!state.pending) return;
  // The receipt is often written in the same assistant message as this tool call, and Claude Code may not have flushed
  // that text line to the transcript yet when the hook runs (seen 11.12: text 17:36:54.5, hook denied, next call
  // passed). One 600 ms wait was not enough (11.12 17:54: text 10.8, tool 11.8, still denied at 12.6): read again every
  // 250 ms for up to 2 s before denying. Only the first call after an owner message pays it.
  if (!state.waiting) {
    const nap = new Int32Array(new SharedArrayBuffer(4));
    for (let waited = 0; waited < 2000 && state.pending; waited += 250) {
      Atomics.wait(nap, 0, 0, 250);
      state = ownerPending(readTail(p.transcript));
    }
    if (!state.pending) return;
  }
  // A queue step waits for the answer (OWNER-FIRST). Any other tool call waits only for a receipt (OWNER-ACK), and only
  // for a message that has come in: one still waiting in the input queue arrives after this tool call.
  if (step) process.stdout.write(JSON.stringify(H.deny('PreToolUse', denyReason(state, step))));
  else if (!state.waiting) process.stdout.write(JSON.stringify(H.deny('PreToolUse', ackReason(state, p.tool.name))));
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    main(raw);
  } catch (e) {
    process.stderr.write(`hook-owner-first: ${e && e.message} (no decision)\n`);
  }
  // exitCode, not exit(): a piped stdout on Windows is written asynchronously, and exit() can cut the decision off.
  process.exitCode = 0;
});
