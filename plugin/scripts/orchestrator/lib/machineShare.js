'use strict';
// =============================================================
// machineShare.js: many tasks to one or several other machines with one command (MACH-MANY-1),
// `ravenseat start <id> <id> ... --machine <name>[,<name>...]`.
//
// Each task is one plain `ravenseat start <id> --machine <name>`, so every check of a start holds for it. This file only picks the
// machine: the one with the fewest open tasks for each that it runs at once (MACH-MANY-2). The list each machine works through is its
// own (worker.mjs of the plugin `machines`). Different machines are sent to at the same time, each with one task at a time.
//
// The plugin says "<machine> takes no task now: why" or "<machine> takes no <client> task now: why" when nothing was sent
// (launch.mjs checkThere). Only then is the task tried on another machine, so no task can run on two.
// Tested in tests/orchestrator/lib/__tests__/machinesRun.test.ts and __tests__/queueAttempt-compat.test.ts.
// =============================================================
const fs = require('node:fs');
const path = require('node:path');

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The names in `--machine a,b`, each once, or null when one of them cannot be a machine's name. */
function namesOf(text) {
  const names = [...new Set(String(text ?? '').split(','))];
  return names.every((n) => NAME.test(n)) ? names : null;
}

/** How many tasks a machine runs at once, as its worker last said it (limit.json in the machine's folder here). 1 when that is not known. */
function placesOf(dir) {
  try {
    const n = require('./stateFile.js').parseJson(fs.readFileSync(path.join(dir, 'limit.json'), 'utf8'))?.at_once;
    return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 1;
  } catch {
    return 1; // error-ignored: the number a machine has until it is told another
  }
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
 * Shares the tasks out over the machines, and says one line for each.
 * @param {{ ids: string[], machines: string[], look: (id: string) => { status: string|null, machine: string|null }, open: (machine: string) => string[],
 *   places: (machine: string) => number, start: (id: string, machine: string) => Promise<{ ok: boolean, note?: string, error?: string }>,
 *   say: (line: string) => void }} o
 *   look: the task now; open: the open tasks on a machine now; places: how many it runs at once; start: the plain start
 * @returns {Promise<number>} the exit code: 0 when all tasks are there
 */
async function shareOut({ ids, machines, look, open, places, start, say }) {
  const all = [...new Set(ids)];
  const off = new Set();
  const sent = new Map(machines.map((m) => [m, 0]));
  const going = new Map(); // machine -> { id, end }: the start that is on its way there
  const unsent = [];
  let left = [];
  let failed = 0;
  const fail = (id, why) => {
    failed += 1;
    say(`${id}: NOT sent: ${why}`);
  };

  for (const id of all) {
    const now = look(id);
    if (now.status === 'running' && now.machine) say(`${id}: is on ${now.machine} already, so it was not sent again.`);
    else left.push({ id, tried: new Set(), why: null });
  }

  /** Shares out all that is left, and gives the first task of each machine that nothing is on its way to. */
  const next = () => {
    // A task on its way can be in the queue as running already: counted once.
    const load = new Map(machines.map((m) => [m, new Set([...open(m), ...(going.has(m) ? [going.get(m).id] : [])]).size]));
    const share = (m) => (load.get(m) + 1) / places(m);
    const first = new Map();
    left = left.filter((t) => {
      const free = machines.filter((m) => !off.has(m) && !t.tried.has(m));
      if (!free.length) {
        if (t.why) fail(t.id, t.why);
        else unsent.push(t.id);
        return false;
      }
      const machine = free.reduce((a, b) => (share(b) < share(a) ? b : a));
      load.set(machine, load.get(machine) + 1);
      if (going.has(machine) || first.has(machine)) return true;
      first.set(machine, t);
      return false;
    });
    return first;
  };

  const send = async (t, machine) => {
    const r = await start(t.id, machine);
    going.delete(machine);
    if (r.ok) {
      sent.set(machine, sent.get(machine) + 1);
      say(`${t.id}: sent to ${machine}${r.note ?? ''}.`);
      return;
    }
    const no = refusalOf(r.error);
    t.tried.add(machine);
    if (no?.all) {
      off.add(machine);
      say(`${machine} takes no task now: ${no.why}`);
    }
    if (no && look(t.id).status === 'waiting') {
      if (!no.all) t.why = no.why;
      left.unshift(t);
    } else fail(t.id, no?.why ?? reasonOf(r.error));
  };

  for (;;) {
    for (const [machine, t] of next()) going.set(machine, { id: t.id, end: send(t, machine) });
    if (!going.size) break;
    await Promise.race([...going.values()].map((g) => g.end));
  }

  if (unsent.length) say(`NOT sent, since no machine takes tasks now: ${all.filter((id) => unsent.includes(id)).join(', ')}. They wait in the queue: run the same command again later.`);
  const total = [...sent.values()].reduce((a, b) => a + b, 0);
  say(`Sent ${total}: ${machines.map((m) => `${m} ${sent.get(m)}`).join(', ')}. What runs and what waits there: ravenseat machines status`);
  return failed || unsent.length ? 1 : 0;
}

module.exports = { namesOf, placesOf, refusalOf, reasonOf, shareOut };
