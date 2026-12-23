// =============================================================
// cli/hooks.mjs: `ravenseat hooks`, also named `ravenseat plugins` (HOOKS-1, lib/userHooks.js; PLUGIN-FORMAT-1).
//
//   ravenseat hooks                          what is set: one line per hook (event, command, timeout), config errors, and
//                                            the installed plugins (title, version, events, env names not set)
//   ravenseat hooks test <event> [--task X]  runs the event's hooks now with a sample payload (or task X's real one)
//                                            and prints per hook: exit code, time, the note (quoted) and the stderr tail
//   ravenseat hooks enable <name> [--block]  copies a sample hook to .ravenseat/hooks/ and wires it, or wires a plugin
//   ravenseat hooks disable <name>           folder (lib/hookCatalog.js); disable removes the entry and keeps the files.
//                                            Both are refused from a track worktree; nothing runs at enable.
//   ravenseat hooks help | --help            usage/hooks.txt (usage/plugins.txt is the same text)
//
// The test run is synchronous (the hook's own timeout bounds it) and writes no log row: it is the owner trying a hook.
// A note is shown quoted and never acted on. Exit codes: 0 all green (or nothing set), 1 a hook failed, 2 a usage error.
// Used by: queue.mjs (dispatch, a WIRE line). Tested in tests/orchestrator/lib/__tests__/userHooks.test.ts (hooksMain, stubbed runner).
// =============================================================

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const UH = require('../lib/userHooks.js');

const HC = require('../lib/hookCatalog.js');

const USE =
  'Use: ravenseat hooks | ravenseat hooks test <event> [--task <id>] | ravenseat hooks enable <name> [--block] | ravenseat hooks disable <name> (ravenseat plugins is the same command)';
const ZERO_SHA = '0'.repeat(40);

/** enable|disable <name> [--block]: { mode, name, block } | { error }. --block only on enable. */
function parseSampleArgs(args) {
  const mode = args[0];
  const name = args[1];
  if (!name || name.startsWith('-')) return { error: `hooks ${mode} needs the name of a plugin or a sample (${HC.SAMPLES.map((s) => s.name).join(', ')})` };
  let block = false;
  for (const x of args.slice(2)) {
    if (x === '--block' && mode === 'enable' && !block) block = true;
    else return { error: `unexpected argument "${x}"` };
  }
  return { mode, name, block };
}

/** One installed plugin as lines: what it is, then what the user has to know. Never an env value. */
function pluginLines(p) {
  const events = [...p.events, ...p.laterEvents].join(', ');
  const state = p.on.length ? `on for ${p.on.join(', ')}` : 'off';
  return [`  ${p.name} ${p.version}: ${p.title} (${p.source === 'sample' ? 'sample; ' : ''}events ${events}; ${state})`, ...HC.noticeLines(p).map((l) => `    ${l}`)];
}

/**
 * The arguments: { mode: 'help' } | { mode: 'list' } | { mode: 'test', event, task } |
 * { mode: 'enable'|'disable', name, block } | { error }.
 */
export function parseHooksArgs(args) {
  if (args[0] === 'help' || args.includes('--help') || args.includes('-h')) return { mode: 'help' };
  if (!args.length || args[0] === 'list') return args.length > 1 ? { error: `unexpected argument "${args[1]}"` } : { mode: 'list' };
  if (args[0] === 'enable' || args[0] === 'disable') return parseSampleArgs(args);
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
 * @param {{ cfg: object, root: string, queue?: object|null, out?: (line: string) => void, run?: Function,
 *   configFile?: string, trackHere?: string|null, env?: object }} o configFile and trackHere (the track branch the cwd
 *   is on) are read by enable and disable only; env by the list only (which names are set)
 * @returns {number} the exit code
 */
export function hooksMain(args, { cfg, root, queue = null, out = (l) => console.log(l), run = null, configFile = null, trackHere = null, env = process.env }) {
  const p = parseHooksArgs(args);
  if (p.error) {
    out(`${p.error}. ${USE}`);
    return 2;
  }
  if (p.mode === 'help') {
    for (const l of require('../usage/index.js').commandLines('hooks') ?? [USE]) out(l);
    return 0;
  }
  if (p.mode === 'enable' || p.mode === 'disable') {
    // HOOKS-4: an agent never wires its own hooks; the owner does, from the main tree.
    if (trackHere) {
      out(`ravenseat hooks ${p.mode} cannot be run from inside a track worktree (branch ${trackHere}); ask the owner (ravenseat question). Nothing was changed.`);
      return 1;
    }
    const file = configFile ?? path.join(root, 'queue.config.json');
    const r = p.mode === 'enable' ? HC.enableSample(p.name, { root, configFile: file, block: p.block }) : HC.disableSample(p.name, { root, configFile: file });
    for (const l of r.lines) out(l);
    return r.code;
  }
  const { hooks, errors } = UH.readHooks(cfg);
  for (const e of errors) out(`CONFIG: ${e}`);
  if (p.mode === 'list') {
    const set = Object.entries(hooks);
    if (!set.length) out('No user hooks set (hooks in queue.config.json). The contract: plugin/docs/queue/user-hooks.md.');
    for (const [event, list] of set)
      for (const h of list) out(`${event}: ${h.cmd.join(' ')} (timeout ${h.timeoutSec} s${UH.ASYNC_EVENTS.includes(event) ? ', async' : ''})`);
    const { plugins, problems } = HC.installedPlugins({ root, hooks: cfg.hooks, env });
    if (plugins.length) out('Installed plugins:');
    for (const x of plugins) for (const l of pluginLines(x)) out(l);
    for (const x of problems) out(`PLUGIN: ${x.line}`);
    // A folder without a manifest is no error: a hook set up by hand may keep its files in one.
    return errors.length || problems.some((x) => !x.missing) ? 1 : 0;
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
  const { a, CONFIG, KK, MAIN_TREE, read } = await import('./context.mjs');
  const args = a.slice(1);
  if (args[0] === 'enable' || args[0] === 'disable') {
    const { trackBranchHere } = await import('./settings.mjs');
    process.exitCode = hooksMain(args, { cfg: CONFIG, root: path.resolve(MAIN_TREE), configFile: KK.configFile(), trackHere: trackBranchHere() });
    return;
  }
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
