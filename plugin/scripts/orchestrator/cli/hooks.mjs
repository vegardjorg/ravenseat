// =============================================================
// cli/hooks.mjs: `ravenseat hooks` and `ravenseat hooks test <event> [--task <id>]` (HOOKS-1, lib/userHooks.js).
//
//   ravenseat hooks                          what is set: one line per hook (event, command, timeout), config errors
//   ravenseat hooks test <event> [--task X]  runs the event's hooks now with a sample payload (or task X's real one)
//                                            and prints per hook: exit code, time, the note (quoted) and the stderr tail
//
// The test run is synchronous (the hook's own timeout bounds it) and writes no log row: it is the owner trying a hook.
// A note is shown quoted and never acted on. Exit codes: 0 all green (or nothing set), 1 a hook failed, 2 a usage error.
// Used by: queue.mjs (dispatch, a WIRE line). Tested in tests/orchestrator/lib/__tests__/userHooks.test.ts (hooksMain, stubbed runner).
// =============================================================

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const UH = require('../lib/userHooks.js');

const USE = 'Use: ravenseat hooks | ravenseat hooks test <event> [--task <id>]';
const ZERO_SHA = '0'.repeat(40);

/** The arguments: { mode: 'list' } | { mode: 'test', event, task } | { error }. */
export function parseHooksArgs(args) {
  if (!args.length || args[0] === 'list') return args.length > 1 ? { error: `unexpected argument "${args[1]}"` } : { mode: 'list' };
  if (args[0] !== 'test') return { error: `unknown subcommand "${args[0]}"` };
  const event = args[1];
  if (!event || event.startsWith('-')) return { error: 'hooks test needs an event' };
  if (!UH.EVENTS.includes(event)) return { error: `unknown event "${event}" (known: ${UH.EVENTS.join(', ')})` };
  let task = null;
  for (let i = 2; i < args.length; i += 1) {
    if (args[i] === '--task' && args[i + 1] && !args[i + 1].startsWith('-')) {
      task = args[i + 1];
      i += 1;
    } else return { error: args[i] === '--task' ? '--task needs an id' : `unexpected argument "${args[i]}"` };
  }
  return { mode: 'test', event, task };
}

/** The payload data for a test run: the task's real fields when --task names one, else a sample. */
export function sampleData(event, { baseBranch, task = null, prefix = 'queue/' } = {}) {
  const t = task
    ? { id: task.id, title: task.title, class: task.class, branch: task.branch ?? `${prefix}${task.id}`, mergeSha: task.merge_commit ?? null, files: task.owned_files ?? [] }
    : { id: 'SAMPLE-1', title: 'Sample task', class: 'K', branch: `${prefix}SAMPLE-1`, mergeSha: ZERO_SHA, files: ['src/example.js'] };
  if (['worktree.created', 'task.added', 'before.merge', 'after.merge'].includes(event)) return { task: t };
  if (event === 'after.push') return { push: { sha: ZERO_SHA, branch: baseBranch } };
  return { counts: { waitingOnOwner: event === 'owner.needed' ? 1 : 0, active: 0, startable: 0 } };
}

/**
 * The command, testable without the CLI context.
 * @param {string[]} args the arguments after `hooks`
 * @param {{ cfg: object, root: string, queue?: object|null, out?: (line: string) => void, run?: Function }} o
 * @returns {number} the exit code
 */
export function hooksMain(args, { cfg, root, queue = null, out = (l) => console.log(l), run = null }) {
  const p = parseHooksArgs(args);
  if (p.error) {
    out(`${p.error}. ${USE}`);
    return 2;
  }
  const { hooks, errors } = UH.readHooks(cfg);
  for (const e of errors) out(`CONFIG: ${e}`);
  if (p.mode === 'list') {
    const set = Object.entries(hooks);
    if (!set.length) out('No user hooks set (hooks in queue.config.json). The contract: plugin/docs/queue/user-hooks.md.');
    for (const [event, list] of set)
      for (const h of list) out(`${event}: ${h.cmd.join(' ')} (timeout ${h.timeoutSec} s${UH.ASYNC_EVENTS.includes(event) ? ', async' : ''})`);
    return errors.length ? 1 : 0;
  }
  const list = hooks[p.event] ?? [];
  if (!list.length) {
    out(`No hook set for ${p.event}. Add one under hooks.${p.event} in queue.config.json.`);
    return 0;
  }
  let task = null;
  if (p.task) {
    task = (queue?.tasks ?? []).find((t) => t.id === p.task) ?? null;
    if (!task) {
      out(`Unknown task ${p.task}.`);
      return 2;
    }
  }
  const payload = UH.buildPayload(p.event, {
    projectRoot: root,
    baseBranch: cfg.baseBranch,
    ...sampleData(p.event, { baseBranch: cfg.baseBranch, task, prefix: cfg.branchPrefix ?? 'queue/' }),
  });
  out(`Payload (${UH.SCHEMA}, ${task ? `task ${task.id}` : 'sample'}): ${JSON.stringify(payload)}`);
  let failed = 0;
  for (const r of UH.runAll(p.event, payload, { hooks, root, run })) {
    if (!r.ok) failed += 1;
    const state = r.refused ? 'REFUSED' : r.timedOut ? 'TIMEOUT' : r.junk ? 'JUNK OUTPUT (not one JSON object; ignored)' : `exit ${r.exit ?? '?'}`;
    out(`hook ${r.hook}: ${state} in ${r.durationSec} s`);
    if (r.refused) out(`  reason: ${r.refused}`);
    if (r.note) out(`  note: "${r.note}"`);
    if (r.ignored.length) out(`  ignored answer keys: ${r.ignored.join(', ')}`);
    for (const l of r.tail.slice(-10)) out(`  stderr | ${l}`);
  }
  return failed ? 1 : 0;
}

/** `ravenseat hooks ...` from queue.mjs. */
export async function cmdHooks() {
  const { a, CONFIG, MAIN_TREE, read } = await import('./context.mjs');
  const args = a.slice(1);
  let queue = null;
  if (args.includes('--task')) {
    try {
      queue = read();
    } catch {
      queue = null;
    }
  }
  process.exitCode = hooksMain(args, { cfg: CONFIG, root: path.resolve(MAIN_TREE), queue });
}
