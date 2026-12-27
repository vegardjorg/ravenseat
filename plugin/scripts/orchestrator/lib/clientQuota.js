// =============================================================
// clientQuota.js: how much of its quota each client has used, and whether it is almost empty (CLIENT-QUOTA-1).
//
// quotaOf(client) is the one answer per client: { windows, measured, state }.
//   low      a window is at 90 % or more and has not reset. The age of the reading does not matter: until the reset the
//            percentage only grows.
//   ok       every window is below 90 % and the reading is at most an hour old (lib/rateLimits.js MAX_AGE_MS).
//   unknown  all else: no reader, no reading, an unknown format, an old reading, a full window that has reset since.
// A reading comes from the adapter's own `quota` (Codex: its session files; Antigravity: its usage command), else from the
// status line's saved reading when that client wrote it (Claude), whichever client leads the queue. Nothing here reads a
// login, sends a prompt to a model or makes a network call of its own.
//
// quotaOf is async and may take 15 seconds (Antigravity): ask before the queue lock, never inside it.
//
// Used by: cli/cost.mjs (`ravenseat capacity`) and lib/routeTable.js startLook (the spare client, before fill and start). Tested in: lib/__tests__/clientQuota.test.ts.
// =============================================================
'use strict';

const RL = require('./rateLimits.js');

/** From this percentage a window is almost empty. A constant, not a setting. */
const LOW_PERCENT = 90;
/** How far ahead of this clock a reading may be and still be new. */
const CLOCK_SLACK_MS = 60_000;

const registry = () => require('./clients/index.js');

/** The status line's saved reading as { measured, windows }, when `client` wrote it; else null. */
function savedReading(client, folder) {
  const saved = folder ? RL.readObserved(folder, { anyClient: true }) : null;
  if (!saved || RL.writerOf(saved) !== client) return null;
  const windows = [[300, saved.five_hour], [10_080, saved.seven_day]]
    .filter(([, w]) => Number.isFinite(w?.used_percentage))
    .map(([minutes, w]) => ({ minutes, used: w.used_percentage, resetsAt: Number.isFinite(w.resets_at) ? w.resets_at * 1000 : null }));
  const measured = Date.parse(saved.time);
  return Number.isFinite(measured) && windows.length ? { measured, windows } : null;
}

const hasReset = (w, now) => w.resetsAt !== null && w.resetsAt <= now;

/** low, ok or unknown for a reading, by the rules above. A full window without a reset time counts while the reading is new. */
function stateOf({ windows, measured }, now) {
  const age = now - measured;
  const fresh = age >= -CLOCK_SLACK_MS && age <= RL.MAX_AGE_MS;
  const full = windows.filter((w) => w.used >= LOW_PERCENT);
  if (full.some((w) => (w.resetsAt === null ? fresh : !hasReset(w, now)))) return 'low';
  return fresh && !full.length ? 'ok' : 'unknown';
}

/**
 * What is known of one client's quota. Never throws.
 * @param {string} client
 * @param {{ folder?: string, now?: number, env?: NodeJS.ProcessEnv, clients?: object, run?: () => Promise<string> }} [o]
 *   folder: the data folder; clients: the registry and run: Antigravity's call (tests)
 * @returns {Promise<{ windows: { minutes: number, used: number, resetsAt: number|null }[], measured: number|null, state: 'low'|'ok'|'unknown' }>}
 *   used: percent; resetsAt and measured: ms
 */
async function quotaOf(client, { folder, now = Date.now(), env = process.env, clients = registry(), run } = {}) {
  let reading = null;
  try {
    const adapter = clients.clientFor(client);
    reading = adapter.quota ? await adapter.quota({ folder, now, env, run }) : savedReading(adapter.id, folder);
  } catch {
    reading = null; // error-ignored: a client that cannot be asked is unknown, and the caller goes on
  }
  if (!reading) return { windows: [], measured: null, state: 'unknown' };
  const windows = [...reading.windows].sort((a, b) => a.minutes - b.minutes);
  return { windows, measured: reading.measured, state: stateOf(reading, now) };
}

/**
 * The clients on this machine, in the registry's order: the one that leads the queue, and each whose program is found.
 * @param {{ host?: string, clients?: object, states?: () => Promise<object>, find?: Function }} [o]
 * @returns {Promise<string[]>}
 */
async function installedClients({
  clients = registry(),
  host = clients.currentHost(),
  states = () => require('./clientPresence.js').presenceStates(),
  find = (bin, o) => require('./advReview.js').findProgram(bin, o),
} = {}) {
  const seen = await states();
  const here = (id) => {
    if (id === host) return true;
    if (seen[id]) return ['installed', 'restart'].includes(seen[id].state);
    const { program, script } = clients.clientFor(id).helper ?? {};
    return Boolean(program && find(program, { script }));
  };
  return clients.clientIds().filter(here);
}

const WINDOW_NAMES = { 300: '5-hour window', 10080: 'week' };
const windowName = (w) => WINDOW_NAMES[w.minutes] ?? `${w.minutes}-minute window`;
const percentOf = (w) => `${Math.round(w.used * 10) / 10} %`;

/**
 * What makes a low reading low, its fullest window that has not reset: { percent: '93 %', text: '93 % of its 5-hour window (resets …)' }.
 * @param {{ windows: object[] }} q quotaOf's answer with state low @param {{ now: number, tz?: string }} o
 */
function lowText(q, { now, tz }) {
  const [w] = q.windows.filter((x) => x.used >= LOW_PERCENT && !hasReset(x, now)).sort((a, b) => b.used - a.used);
  const percent = percentOf(w);
  const reset = w.resetsAt === null ? '' : ` (resets ${require('./queueCapacity.js').timeText(w.resetsAt, tz)})`;
  return { percent, text: `${percent} of its ${windowName(w)}${reset}` };
}

/** One client's line. `tz`: the time zone of the reset times (default: the config's, else this machine's). */
function lineOf(name, q, { now, tz }) {
  if (!q.windows.length) return `${name}: its remaining quota cannot be read.`;
  const { timeText } = require('./queueCapacity.js');
  const reset = (w) => {
    if (w.resetsAt === null) return '';
    return hasReset(w, now) ? ', has reset since' : `, resets ${timeText(w.resetsAt, tz)}`;
  };
  const windows = q.windows.map((w) => `${windowName(w)} ${percentOf(w)} used${reset(w)}`);
  const age = `Read ${Math.max(0, Math.round((now - q.measured) / 60_000))} min ago`;
  const end = { low: `Almost empty. ${age}.`, ok: `${age}.`, unknown: `${age}, too old to tell what is left now.` }[q.state];
  return `${name}: ${windows.join('; ')}. ${end}`;
}

/** The lines `ravenseat capacity` prints, one per client on this machine. Takes quotaOf's options; `installed`: the client ids. */
async function quotaLines({ installed, tz, now = Date.now(), ...o } = {}) {
  const { nameOf } = require('./routeTable.js');
  const ids = installed ?? (await installedClients());
  return Promise.all(ids.map(async (id) => lineOf(nameOf(id), await quotaOf(id, { ...o, now }), { now, tz })));
}

module.exports = { LOW_PERCENT, quotaOf, installedClients, lowText, quotaLines };
