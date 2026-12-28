'use strict';
// =============================================================
// machineShare.js: many tasks to one or several other machines with one command (MACH-MANY-1),
// `ravenseat start <id> <id> ... --machine <name>[,<name>...]`.
//
// Each task is one plain `ravenseat start <id> --machine <name>`, so every check of a start holds for it. This file only picks the
// machine: the one with the fewest open tasks. The list each machine works through is its own (worker.mjs of the plugin `machines`).
//
// The plugin says "<machine> takes no task now: why" or "<machine> takes no <client> task now: why" when nothing was sent
// (launch.mjs checkThere). Only then is the task tried on another machine, so no task can run on two.
// Tested in tests/orchestrator/lib/__tests__/machinesRun.test.ts and __tests__/queueAttempt-compat.test.ts.
// =============================================================

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The names in `--machine a,b`, each once, or null when one of them cannot be a machine's name. */
function namesOf(text) {
  const names = [...new Set(String(text ?? '').split(','))];
  return names.every((n) => NAME.test(n)) ? names : null;
}

/** Why a start that failed sent nothing, by the machine: { all, why } (all: it takes no task of any client), or null. */
function refusalOf(text) {
  const m = /[a-z0-9-]+ takes no (task|\S+ task) now: ([^\n]*)/.exec(text ?? '');
  return m && { all: m[1] === 'task', why: m[2].trim() };
}

/** The one line that says why a start stopped. */
const reasonOf = (text) =>
  (String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? 'no reason was given').replace(/^LAUNCH FAILED \S+: /, '');

/**
 * Sends each task to the machine with the fewest, and says one line for each.
 * @param {{ ids: string[], machines: string[], look: (id: string) => { status: string|null, machine: string|null }, load: (machine: string) => number,
 *   start: (id: string, machine: string) => { ok: boolean, note?: string, error?: string }, say: (line: string) => void }} o
 *   look: the task now; load: open tasks on a machine now; start: the plain start
 * @returns {number} the exit code: 0 when all tasks are there
 */
function shareOut({ ids, machines, look, load, start, say }) {
  const off = new Map(); // machine -> why
  const sent = new Map(machines.map((m) => [m, 0]));
  const unsent = [];
  let failed = 0;
  for (const id of new Set(ids)) {
    const now = look(id);
    if (now.status === 'running' && now.machine) {
      say(`${id}: is on ${now.machine} already, so it was not sent again.`);
      continue;
    }
    const tried = new Set();
    let why = null;
    for (;;) {
      const free = machines.filter((m) => !off.has(m) && !tried.has(m));
      if (!free.length) break;
      const machine = free.reduce((a, b) => (load(b) < load(a) ? b : a));
      const r = start(id, machine);
      if (r.ok) {
        sent.set(machine, sent.get(machine) + 1);
        say(`${id}: sent to ${machine}${r.note ?? ''}.`);
        why = null;
        tried.clear();
        break;
      }
      const no = refusalOf(r.error);
      tried.add(machine);
      if (no?.all) {
        off.set(machine, no.why);
        say(`${machine} takes no task now: ${no.why}`);
      }
      if (no && look(id).status === 'waiting') {
        why = no.all ? why : no.why;
        continue;
      }
      why = no?.why ?? reasonOf(r.error);
      break;
    }
    if (why) {
      failed += 1;
      say(`${id}: NOT sent: ${why}`);
    } else if (tried.size || off.size === machines.length) unsent.push(id);
  }
  if (unsent.length) say(`NOT sent, since no machine takes tasks now: ${unsent.join(', ')}. They wait in the queue: run the same command again later.`);
  const total = [...sent.values()].reduce((a, b) => a + b, 0);
  say(`Sent ${total}: ${machines.map((m) => `${m} ${sent.get(m)}`).join(', ')}. What runs and what waits there: ravenseat machines status`);
  return failed || unsent.length ? 1 : 0;
}

module.exports = { namesOf, refusalOf, reasonOf, shareOut };
