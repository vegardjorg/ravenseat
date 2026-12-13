// =============================================================
// limitHint.js: how to change a ceiling, said where the ceiling holds work back (LG-1).
//
// Why: the queue has three ceilings that hold work back on a normal machine, and the lines that said so did not say how
// to move them, so an owner ran with fewer slots than the machine could take without knowing the knob:
//   - memory: the adaptive slots (lib/loadSlots.js) open fewer than maxConcurrent while free memory is below
//     loadGuard.allSlotsFreeMemoryPct; below minFreeMemoryPct the hard stop starts nothing;
//   - maxConcurrent: every slot is taken (a review task holds one only while work runs for it: a receive or merge run
//     or gate, a reviewer that has not answered, a live fix round; one that waits is set aside and holds none,
//     SLOT-FREE-1 and SLOT-FREE-2; a running merge --batch holds one slot, not one per task);
//   - gateSlots: a gate run waits for a free slot in the machine's gate queue (lib/gateQueue.js, gateQueue.slots).
//
// The one message helper for all of them (pure, tested in lib/__tests__/limitHint.test.ts):
//   - ceilingLines(kind): the exact commands for one ceiling, printed once per round.
//   - limitedLines({ reason, kind }): "limited: <reason>." plus the commands. The gate queue's memory check (LH-T2)
//     and the gate queue's wait line call this too.
//   - overTimeHint(rows): when a ceiling held work back in at least K of the last N rounds within the window (the time
//     log: `load` rows from fill and pulse, `gate` rows' wait_sec), or the hard stop stopped a round: one hint per
//     ceiling with the share of rounds and the same commands, with a neutral note on the trade-off. Fill and pulse print
//     it; the board shows its short form in the status line.
//   - doctorRows: a WARN when allSlotsFreeMemoryPct is at or below the hard limit (no range where fewer slots open).
// No new limit and no automatic change: it only reads rows and says what can be set.
// =============================================================
'use strict';

/** The project setting for the memory ceiling, and the queue's own override of it (`ravenseat limit`). */
const SETTING = 'loadGuard.allSlotsFreeMemoryPct';
const QUEUE_SETTING = 'allSlotsFreeMemoryPct';
/** The shipped all-slots line (owner 07.12: 40 was too strict on a normal dev machine; off on macOS). */
const DEFAULT_ALL_SLOTS_PCT = 15;
/** K of the last N rounds within the window (minutes) before the over-time hint shows. */
const DEFAULTS = Object.freeze({ k: 3, n: 6, windowMin: 60 });
/** The commands whose load rows count as a round (start is one task, a sample is the board's own reading). */
const ROUND_COMMANDS = Object.freeze(['fill', 'pulse']);
/** A gate run that waited at least this long for a gate slot counts as held back (seconds). */
const GATE_WAIT_S = 30;
/** The start of a command line; callers use it to see whether a text already carries the commands. */
const CHANGE_MARK = 'Change: ';
/** The ceilings this module knows. */
const KINDS = Object.freeze(['memory', 'maxConcurrent', 'gateSlots']);

const num = (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const round1 = (x) => Math.round(x * 10) / 10;

/** The command that changes one ceiling, as a phrase. */
function command(kind, { cli = 'ravenseat', queueOwn = false } = {}) {
  if (kind === 'maxConcurrent') return `${cli} limit maxConcurrent <n>`;
  if (kind === 'gateSlots') return `${cli} settings set gateQueue.slots <n>`;
  return queueOwn ? `${cli} limit ${QUEUE_SETTING} <n>` : `${cli} settings set ${SETTING} <n>`;
}

/**
 * The commands that change one ceiling, as short lines (each fits the 110 characters `show` cuts at, with two spaces
 * of indent).
 * @param {'memory'|'maxConcurrent'|'gateSlots'} [kind]
 * @param {{ cli?: string, queueOwn?: boolean }} [o] queueOwn: the queue sets its own allSlotsFreeMemoryPct
 *   (`ravenseat limit`), which wins over the project setting, so the command for that one is named instead
 */
function ceilingLines(kind = 'memory', { cli = 'ravenseat', queueOwn = false } = {}) {
  const set = command(kind, { cli, queueOwn });
  if (kind === 'maxConcurrent')
    return [
      `${CHANGE_MARK}${set} (higher = more tracks at once).`,
      // SLOT-FREE-1/2/3 (owner 12.12, 13.12): a review task with no merge or fix round running for it (it is being
      // received, waits for a reviewer, the owner, a base conflict, review items or the merge) holds none.
      'Review tasks being merged hold a slot; ones being received or that wait (SET ASIDE lines) do not.',
    ];
  if (kind === 'gateSlots') return [`${CHANGE_MARK}${set} (more = gates side by side; each needs memory and CPU).`];
  return [
    `${CHANGE_MARK}${set} (lower = more slots at low free memory).`,
    `Hard stop: ${cli} limit minFreeMemoryPct <n> (no new starts below it).`,
  ];
}

/** The memory commands (ceilingLines('memory')). */
const changeLines = (o = {}) => ceilingLines('memory', o);

/** Does this text already carry commands (so a second message in the same round leaves them out)? */
const hasChangeLines = (text) => typeof text === 'string' && text.includes(CHANGE_MARK);

/**
 * The message for a place a ceiling holds something back: "limited: <reason>." and the commands.
 * @param {{ reason: string, kind?: string, cli?: string, queueOwn?: boolean }} x reason e.g. "2 of 4 slots: free
 *   memory 12 % (all slots from 15 %)" (lib/loadSlots.js loadSlots().reason) or the gate queue's own wording
 * @returns {string[]}
 */
function limitedLines({ reason, kind = 'memory', cli = 'ravenseat', queueOwn = false }) {
  return [`limited: ${String(reason ?? '').replace(/\.$/, '')}.`, ...ceilingLines(kind, { cli, queueOwn })];
}

/** The middle value (the mean of the two middle ones for an even count), or null for an empty list. */
function median(list) {
  const v = list.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** The last N rows that pass `keep`, within the window, oldest first. */
function lastInWindow(rows, keep, { now, n, windowMin }) {
  const from = now - windowMin * 60_000;
  return (rows ?? [])
    .filter((r) => r && keep(r))
    .map((r) => ({ r, t: Date.parse(r.time) }))
    .filter((x) => Number.isFinite(x.t) && x.t >= from && x.t <= now)
    .sort((a, b) => a.t - b.t)
    .map((x) => x.r)
    .slice(-n);
}

/** A fill or pulse round (a `load` row; --over-load rows measured nothing and are no round). */
const isRound = (r) => r.event === 'load' && ROUND_COMMANDS.includes(r.command) && !r.override;

/** The last N fill/pulse rounds within the window, oldest first. */
function recentRounds(rows, { now = Date.now(), n = DEFAULTS.n, windowMin = DEFAULTS.windowMin } = {}) {
  return lastInWindow(rows, isRound, { now, n, windowMin });
}

const TRADE_OFF = {
  memory:
    'A lower limit gives more parallel tracks at low free memory; the machine can then run short of memory ' +
    '(slow or red gates). Nothing is changed automatically.',
  maxConcurrent:
    'More slots start more tracks at once; each costs tokens and machine load, and merges queue up. ' +
    'Nothing is changed automatically.',
  gateSlots:
    'More gate slots run gates side by side; each run needs memory and CPU, so a loaded machine can time out. ' +
    'Nothing is changed automatically.',
};

/**
 * The over-time hint, or null. Per ceiling, shown when it held work back in at least K of the last N rounds within
 * the window: memory (a fill/pulse round with limited_by "memory", or one the hard stop stopped, which shows it at
 * once), maxConcurrent (a round with `full`: every slot taken while a ready task waited), gate slots (a gate run that
 * waited GATE_WAIT_S or more for a slot).
 * @param {object[]} rows time log rows (only `load` rows from fill and pulse and `gate` rows are read)
 * @param {{ now?: number, k?: number, n?: number, windowMin?: number, cli?: string, queueOwn?: boolean,
 *   printed?: string[], withCommands?: boolean }} [o] printed: the ceilings whose commands this round already printed
 *   (once per round); withCommands false leaves out every command
 * @returns {{ parts: object[], rounds: number, limited: number, stopped: number, sharePct: number,
 *   typicalFreePct: number|null, lines: string[], text: string, board: string } | null}
 *   rounds, limited, stopped, sharePct and typicalFreePct are the memory part's (0/null when it has none)
 */
function overTimeHint(rows, o = {}) {
  const k = Math.max(1, Math.floor(num(o.k) ?? DEFAULTS.k));
  const n = Math.max(k, Math.floor(num(o.n) ?? DEFAULTS.n));
  const windowMin = num(o.windowMin) ?? DEFAULTS.windowMin;
  const now = o.now ?? Date.now();
  const cli = o.cli ?? 'ravenseat';
  const queueOwn = o.queueOwn === true;
  const printed = new Set(o.withCommands === false ? KINDS : (o.printed ?? []));
  const parts = [];

  const rounds = recentRounds(rows, { now, n, windowMin });
  const cut = rounds.filter((r) => r.limited_by === 'memory' || r.stopped === true);
  const stopped = rounds.filter((r) => r.stopped === true).length;
  if (cut.length >= k || stopped > 0) {
    const typical = median(cut.map((r) => num(r.free_memory_pct)));
    const typicalFreePct = typical == null ? null : round1(typical);
    const sharePct = Math.round((cut.length / rounds.length) * 100);
    const free = typicalFreePct == null ? '' : `; typical free memory ${typicalFreePct} %`;
    const stop = stopped ? ` The hard stop (minFreeMemoryPct) stopped new starts in ${stopped} of them.` : '';
    parts.push({
      kind: 'memory',
      rounds: rounds.length,
      limited: cut.length,
      stopped,
      sharePct,
      typicalFreePct,
      head: `Memory limit over time: slots were cut in ${cut.length} of the last ${rounds.length} rounds (${sharePct} %, last ${windowMin} min)${free}.${stop}`,
      board:
        `Memory: slots cut in ${cut.length} of the last ${rounds.length} rounds` +
        `${typicalFreePct == null ? '' : `, typical free ${typicalFreePct} %`}${stopped ? `, hard stop ${stopped}` : ''}`,
    });
  }

  const full = rounds.filter((r) => r.full === true);
  if (full.length >= k)
    parts.push({
      kind: 'maxConcurrent',
      rounds: rounds.length,
      limited: full.length,
      sharePct: Math.round((full.length / rounds.length) * 100),
      head: `Slot limit over time: every slot was taken (limit maxConcurrent) in ${full.length} of the last ${rounds.length} rounds while a ready task waited.`,
      board: `Slots: all taken in ${full.length} of the last ${rounds.length} rounds`,
    });

  const gates = lastInWindow(rows, (r) => r.event === 'gate', { now, n, windowMin });
  const waited = gates.filter((r) => (num(r.wait_sec) ?? 0) >= GATE_WAIT_S);
  if (waited.length >= k) {
    const typicalWait = median(waited.map((r) => num(r.wait_sec)));
    parts.push({
      kind: 'gateSlots',
      rounds: gates.length,
      limited: waited.length,
      sharePct: Math.round((waited.length / gates.length) * 100),
      head:
        `Gate slots over time: ${waited.length} of the last ${gates.length} gate runs waited for a free gate slot` +
        `${typicalWait == null ? '' : ` (typically ${Math.round(typicalWait)} s)`}.`,
      board: `Gate slots: ${waited.length} of the last ${gates.length} gate runs waited`,
    });
  }

  if (!parts.length) return null;
  const lines = [];
  for (const p of parts) {
    lines.push(p.head, `  ${TRADE_OFF[p.kind]}`);
    if (!printed.has(p.kind)) lines.push(...ceilingLines(p.kind, { cli, queueOwn }).map((l) => `  ${l}`));
  }
  const mem = parts.find((p) => p.kind === 'memory');
  return {
    parts: parts.map(({ kind, rounds: r, limited, sharePct }) => ({ kind, rounds: r, limited, sharePct })),
    rounds: mem?.rounds ?? 0,
    limited: mem?.limited ?? 0,
    stopped: mem?.stopped ?? 0,
    sharePct: mem?.sharePct ?? 0,
    typicalFreePct: mem?.typicalFreePct ?? null,
    lines,
    text: lines.join('\n'),
    board: parts.map((p) => `${p.board} (${command(p.kind, { cli, queueOwn })})`).join(' · '),
  };
}

/**
 * Is every slot taken while a ready task waits (the maxConcurrent ceiling holds work back)? Pure.
 * @param {{ available: number }} use queueLogic.spaceUse(queue)
 * @param {object} queue
 * @param {(o: object) => string[]} blockers queueLogic.blockers for one task (empty = ready)
 */
function slotsFull(use, queue, blockers) {
  if (!(Number(use?.available) <= 0)) return false;
  return (queue?.tasks ?? []).some((o) => o?.status === 'waiting' && !(blockers(o) ?? []).length);
}

/**
 * The lines for a round where every slot is taken while a ready task waits: the reason and the commands.
 * @param {number} max maxConcurrent
 */
function fullLines(max, { cli = 'ravenseat' } = {}) {
  return [`All ${max} slots are taken (limit maxConcurrent).`, ...ceilingLines('maxConcurrent', { cli }).map((l) => `  ${l}`)];
}

/**
 * The doctor's warning when the all-slots line is at or below the hard limit, or null: then the ramp between them is
 * empty, and the slots go from all straight to the hard stop.
 * @param {{ allSlotsPct: number|null|undefined, hardPct: number|null|undefined }} x
 */
function lowAllSlotsProblem({ allSlotsPct, hardPct }) {
  const all = num(allSlotsPct);
  const hard = num(hardPct);
  if (all == null || hard == null || hard <= 0 || all > hard) return null;
  return {
    message:
      `allSlotsFreeMemoryPct ${all} % is at or below the hard limit minFreeMemoryPct ${hard} %: there is no range where ` +
      'fewer slots open, so the queue goes from all slots straight to the hard stop',
    fix: `set allSlotsFreeMemoryPct above ${hard} (ravenseat settings set ${SETTING} <n>), or lower the hard limit (ravenseat limit minFreeMemoryPct <n>)`,
  };
}

/**
 * The doctor rows for the memory ceilings: a WARN from lowAllSlotsProblem, nothing when the values are fine. The values
 * in effect: the queue's own (`ravenseat limit`) win over the config's loadGuard.
 * @param {{ config?: object, queue?: object }} x config = queueConfig.config() (STANDARD merged)
 * @returns {Array<{ status: 'WARN', name: string, message: string, fix: string }>}
 */
function doctorRows({ config, queue } = {}) {
  const lim = queue?.limits ?? {};
  const lg = config?.loadGuard ?? {};
  const pick = (k) => (Object.hasOwn(lim, k) ? lim[k] : lg[k]);
  const p = lowAllSlotsProblem({ allSlotsPct: pick('allSlotsFreeMemoryPct'), hardPct: pick('minFreeMemoryPct') });
  return p ? [{ status: 'WARN', name: 'memoryLimit', message: p.message, fix: p.fix }] : [];
}

module.exports = {
  SETTING,
  DEFAULT_ALL_SLOTS_PCT,
  DEFAULTS,
  ROUND_COMMANDS,
  GATE_WAIT_S,
  CHANGE_MARK,
  KINDS,
  ceilingLines,
  changeLines,
  hasChangeLines,
  limitedLines,
  recentRounds,
  overTimeHint,
  slotsFull,
  fullLines,
  lowAllSlotsProblem,
  doctorRows,
};
