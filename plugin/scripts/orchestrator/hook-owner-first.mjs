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
  const state = ownerPending(readTail(p.transcript));
  if (!state.pending) return;
  // A queue step waits for the answer (OWNER-FIRST). Any other tool call waits only for a receipt (OWNER-ACK), and only
  // for a message that has come in: one still waiting in the input queue arrives after this tool call.
  if (step) return void process.stdout.write(JSON.stringify(H.deny('PreToolUse', denyReason(state, step))));
  if (state.waiting) return;
  // The receipt is written in the same assistant message as this tool call, and Claude Code flushes that text line to
  // the transcript only after PreToolUse (11.12: a 600 ms wait and a 2 s poll both still denied, FR-86). So the
  // transcript cannot show the receipt yet, and waiting cannot fix it: OWNER-ACK denies once per owner message (the
  // reminder), and the next call for the same message passes. The mark is per transcript, in the temp folder.
  const mark = ackMark(p.transcript);
  if (readMark(mark) === String(state.at)) return;
  writeMark(mark, String(state.at));
  process.stdout.write(JSON.stringify(H.deny('PreToolUse', ackReason(state, p.tool.name))));
}

/** The mark file of one transcript: which owner message OWNER-ACK has denied once already. */
function ackMark(transcript) {
  const id = require('node:crypto').createHash('sha1').update(path.resolve(transcript).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(require('node:os').tmpdir(), `ravenseat-owner-ack-${id}`);
}

function readMark(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    // error-ignored: no mark yet
    return null;
  }
}

function writeMark(file, value) {
  try {
    fs.writeFileSync(file, value);
  } catch {
    // error-ignored: without a mark the next call is denied once more, as before
  }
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
