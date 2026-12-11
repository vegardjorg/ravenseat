// =============================================================
// logic/foldParts.js: folded parts as first-class rows: fold an item into a waiting host, the mission generated from
// the parts, the per-part check at receive (a part not done unfolds back into a waiting task, the rest merges), and the
// parts' close when the host is done or cancelled.
//
// Design: plans/token-and-load-review-2026-12-10.md section 11.3 (FOLD-2, step 2 of 3). FOLD-1 (lib/logic/fold.js)
// decides whether an item may fold (foldBlockers); this module carries the fold out. FOLD-3 calls foldPart at add and
// at fill.
//
// The shape (owner question FOLD-2-SHAPE, answered 11.12 [owner mark om-187f0567b78c]: "a folded part is the item's own
// row, status cancelled with folded_into"): a part is the item's OWN row, not prose in the host's mission and not a
// list nested in the host. The row keeps its id, title, source, acceptance, done_when and mission, and gets
//   status       cancelled (select, conflicts, counts and the migration block already skip it, so a folded item can
//                never start on its own or hold files)
//   folded_into  the host id
//   fold         { part: "HOST.n", origin, source, at, by, from_status, content_min, cost_share, band, score,
//                  redirected: [{ id, added }], added: { <field>: [values the fold put on the host] }, host_waited,
//                  unfolded?: { at, reason, into_status }, cost_usd? }
// and the host gets the item in `merged_from` (as batch pack does), its minutes, owned files and predecessors. Part
// numbers start at 2: the host's own mission is HOST.1 (the design's example "HOST.2"), and a number is never reused,
// also not after an unfold. Tasks that waited on the item wait on the host instead (`fold.redirected` keeps who, so an
// unfold puts them back).
//
// At receive the track's track-result.md has one line per part, `PART <part id> DONE` or `PART <part id> NOT DONE
// <why>` (the origin id works too). On a finished delivery (not PARTIAL), a part that is not done, or not reported,
// is unfolded: back to its status before the fold (waiting), out of the host, its dependents back on it. A PARTIAL
// delivery changes no part: the next round may still finish it. When the host is set done, its parts become done with
// their cost share of the host's measured cost; when the host is cancelled, its parts unfold.
//
// Pure: works on the queue object the caller holds inside its write (edit); no I/O. Not wired by itself: the WIRE lines
// in FOLD-2's track-result.md (taskFields WRITTEN, the track block, receive, set) connect it.
// Tested in lib/__tests__/foldParts.test.ts.
// =============================================================
'use strict';

const { foldBlockers, foldedFiles } = require('./fold.js');

/** The field on a part row that names its host. */
const FOLDED_INTO = 'folded_into';
/** The host's own mission is part 1, so folded parts start here (design 11.3: "for example HOST.2"). */
const FIRST_PART = 2;
/** The statuses a part goes back to on unfold; anything else goes back to waiting. */
const BACK_STATUSES = new Set(['waiting', 'proposed']);
/** The list fields the host takes over from a part (besides owned files); `fold.added` records what each fold added. */
const TAKEN_FIELDS = ['owner_db', 'shared_patch', 'reads', 'labels', 'requires', 'depends_on'];

const contentMin = (o) => Number(o?.content_min ?? 30) || 0;
const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);
const union = (a, b) => [...new Set([...list(a), ...list(b)])];
const remark = (o, now, text) => {
  o.remarks = [...(o.remarks ?? []), `${now} ${text}`];
};
const round2 = (x) => Math.round(x * 100) / 100;

/** Is the row a part of a host: folded in now (cancelled), or done with its host (still a part for the statistics)? */
function isPart(o) {
  return !!o && typeof o[FOLDED_INTO] === 'string' && !!o[FOLDED_INTO] && (o.status === 'cancelled' || o.status === 'done');
}

/** The number n of a part id "HOST.n", or null. */
function partNumber(partId, hostId) {
  const s = String(partId ?? '');
  const prefix = `${hostId}.`;
  if (!s.startsWith(prefix)) return null;
  const n = Number(s.slice(prefix.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** The parts of `hostId` now (folded in, or done with it), in part-number order. */
function partsOf(queue, hostId) {
  const num = (o) => partNumber(o.fold?.part, hostId) ?? Number.MAX_SAFE_INTEGER;
  return (queue?.tasks ?? [])
    .filter((o) => isPart(o) && o[FOLDED_INTO] === hostId)
    .sort((a, b) => num(a) - num(b) || String(a.id).localeCompare(String(b.id)));
}

/** The next free part id for `hostId`: one above every number ever given (unfolded parts keep theirs). */
function nextPartId(queue, hostId) {
  let max = FIRST_PART - 1;
  for (const o of queue?.tasks ?? []) {
    const n = partNumber(o?.fold?.part, hostId);
    if (n != null && n > max) max = n;
  }
  return `${hostId}.${max + 1}`;
}

/**
 * The cost share of each part and of the host's own work, by content minutes: { host, parts: { <id>: share } }. The
 * shares sum to 1 (rounded to two decimals each). The host's own minutes are its content_min minus the parts' minutes.
 */
function costShares(host, parts) {
  const partMin = parts.map((p) => Number(p.fold?.content_min ?? contentMin(p)) || 0);
  const total = Math.max(contentMin(host), partMin.reduce((s, m) => s + m, 0));
  const out = { host: 1, parts: {} };
  if (total <= 0) return out;
  parts.forEach((p, i) => {
    out.parts[p.id] = round2(partMin[i] / total);
  });
  out.host = round2(1 - Object.values(out.parts).reduce((s, x) => s + x, 0));
  return out;
}

/** Writes the current cost shares onto the parts of `host` (after a fold or an unfold changed them). */
function refreshShares(queue, host) {
  const parts = partsOf(queue, host.id).filter((p) => p.status !== 'done');
  const shares = costShares(host, parts);
  for (const p of parts) p.fold.cost_share = shares.parts[p.id];
  return shares;
}

/** The task for a part reference: the part id ("HOST.2") or the row's own id, among the rows folded anywhere. */
function findPart(queue, ref) {
  const r = String(ref ?? '').trim();
  if (!r) return null;
  return (queue?.tasks ?? []).find((o) => o?.[FOLDED_INTO] && (o.id === r || o.fold?.part === r)) ?? null;
}

/**
 * Folds the item `itemId` into the waiting host `hostId` (all or nothing: on error the queue is untouched). The
 * FOLD-1 blockers apply (opts.resolved, opts.scoreOf, opts.defaultClient are passed on), and an item that is a host
 * with parts of its own never folds (its parts would be lost). opts.band and opts.score (from foldScore) are kept on
 * the part for the measurement in section 11.4.
 * @returns {{ error: string[] } | { error: [], part: string, item: object, host: object, redirected: string[], shares: object }}
 */
function foldPart(queue, itemId, hostId, opts = {}) {
  const { now = new Date().toISOString(), by = null, band = null, score = null } = opts;
  const tasks = queue?.tasks ?? [];
  const item = tasks.find((o) => o?.id === itemId);
  const host = tasks.find((o) => o?.id === hostId);
  if (!item) return { error: [`unknown task ${itemId}`] };
  if (!host) return { error: [`unknown host ${hostId}`] };
  const error = foldBlockers(item, host, tasks, {
    resolved: opts.resolved ?? queue.resolved ?? [],
    scoreOf: opts.scoreOf ?? null,
    defaultClient: opts.defaultClient ?? null,
  }).map((b) => `${b.code}: ${b.text}`);
  if (host[FOLDED_INTO]) error.push(`host ${hostId} is itself a part of ${host[FOLDED_INTO]}`);
  if (partsOf(queue, itemId).length) error.push(`${itemId} has parts of its own; unfold them first`);
  if (error.length) return { error };

  const part = nextPartId(queue, hostId);
  const minutes = contentMin(item);
  // Tasks that waited on the item wait on the host now; `added` says whether the host was new in their list.
  const redirected = [];
  for (const o of tasks) {
    if (o === item || o === host || o.status === 'done' || o.status === 'cancelled') continue;
    if (!list(o.depends_on).includes(itemId)) continue;
    const added = !list(o.depends_on).includes(hostId);
    o.depends_on = union(list(o.depends_on).map((d) => (d === itemId ? hostId : d)), []);
    redirected.push({ id: o.id, added });
  }
  const from = item.status;
  item.status = 'cancelled';
  item[FOLDED_INTO] = hostId;
  item.fold = {
    part,
    origin: item.id,
    source: item.source ?? null,
    at: now,
    by,
    from_status: from,
    content_min: minutes,
    cost_share: 0,
    band,
    score,
    redirected,
  };
  remark(item, now, `folded into ${hostId} as part ${part}`);

  host.content_min = contentMin(host) + minutes;
  // FOLD-1's foldedFiles: the item's files a host folder entry already covers are not added, so the host gets exactly
  // the file count the `files` blocker checked.
  host.owned_files = foldedFiles(item, host);
  // What this fold adds to each list field is kept on the part (fold.added), so an unfold can take exactly that back.
  // The host's own wait on the item ends with the fold (the item is inside it now); host_waited lets an unfold restore
  // it. Waits on the host's other folded parts are left out the same way (they are inside the host too).
  const hostWaited = list(host.depends_on).includes(itemId);
  const inside = new Set(partsOf(queue, hostId).map((p) => p.id));
  const addedFields = {};
  for (const f of TAKEN_FIELDS) {
    const before = list(host[f]);
    let u = union(host[f], item[f]);
    if (f === 'depends_on') u = u.filter((d) => d !== hostId && d !== itemId && !inside.has(d));
    const fresh = u.filter((v) => !before.includes(v));
    if (fresh.length) addedFields[f] = fresh;
    if (u.length || (f === 'depends_on' && host.depends_on)) host[f] = u;
  }
  item.fold.added = addedFields;
  item.fold.host_waited = hostWaited;
  host.merged_from = union(host.merged_from, [itemId]);
  remark(host, now, `part ${part} folded in: ${itemId} (${minutes} min)`);
  const shares = refreshShares(queue, host);
  return { error: [], part, item, host, redirected: redirected.map((r) => r.id), shares };
}

/**
 * Unfolds a part (`ref`: its part id or its own id) back into a task of its own: the status before the fold (waiting,
 * or proposed for an item that was never approved), out of the host's merged_from and minutes, the list fields it added
 * taken back from the host (fold.added; a value another folded part also brings stays), its dependents back on it
 * (a dependent that also waits on another folded part keeps waiting on the host). The fold record stays with `unfolded`, so the part number is never given again and the statistics see it.
 * @returns {{ error: string[] } | { error: [], id: string, part: string, host: string, status: string }}
 */
function unfoldPart(queue, ref, { now = new Date().toISOString(), reason = 'unfolded' } = {}) {
  const o = findPart(queue, ref);
  if (!o) return { error: [`${ref} is not a folded part`] };
  if (o.status === 'done') return { error: [`${o.id} is done with its host ${o[FOLDED_INTO]}; it cannot be unfolded`] };
  const tasks = queue.tasks ?? [];
  const hostId = o[FOLDED_INTO];
  const host = tasks.find((x) => x?.id === hostId) ?? null;
  const back = BACK_STATUSES.has(o.fold?.from_status) ? o.fold.from_status : 'waiting';
  // The host's other parts that are still folded in: they still hold the dependents and fields they share with this one.
  const others = partsOf(queue, hostId).filter((p) => p.id !== o.id && p.status === 'cancelled');
  for (const r of o.fold?.redirected ?? []) {
    const x = tasks.find((t) => t?.id === r?.id);
    // A dependent that has since been folded in itself (cancelled with folded_into) gets its wait back too: its row is
    // what its own unfold, and the host-wait check below, read.
    if (!x || x.status === 'done' || (x.status === 'cancelled' && !x[FOLDED_INTO])) continue;
    let deps = list(x.depends_on);
    if (r.added) {
      // X also waited on another part still folded in: X keeps waiting on the host, and that part takes over the
      // `added` flag, so its own unfold later removes the host from X.
      const holder = others.map((p) => (p.fold?.redirected ?? []).find((q) => q?.id === x.id)).find(Boolean);
      if (holder) holder.added = true;
      else deps = deps.filter((d) => d !== hostId);
    }
    x.depends_on = union(deps, [o.id]);
  }
  o.status = back;
  delete o[FOLDED_INTO];
  o.fold = { ...o.fold, host: hostId, cost_share: 0, unfolded: { at: now, reason, into_status: back } };
  remark(o, now, `unfolded from ${hostId} (part ${o.fold.part}): ${reason}`);
  if (host) {
    host.merged_from = list(host.merged_from).filter((x) => x !== o.id);
    if (!host.merged_from.length) delete host.merged_from;
    host.content_min = Math.max(0, contentMin(host) - Number(o.fold.content_min ?? 0));
    // Take back what this fold added, except a value another part still folded in brings too: that part takes it over
    // in its own fold.added, so its unfold later takes it back.
    for (const [f, values] of Object.entries(o.fold.added ?? {})) {
      if (!TAKEN_FIELDS.includes(f)) continue;
      const drop = new Set();
      for (const v of list(values)) {
        const holder = others.find((p) => list(p[f]).includes(v));
        if (!holder) {
          drop.add(v);
          continue;
        }
        holder.fold.added = holder.fold.added ?? {};
        holder.fold.added[f] = union(holder.fold.added[f], [v]);
      }
      const left = list(host[f]).filter((v) => !drop.has(v));
      if (left.length || f === 'depends_on') host[f] = left;
      else delete host[f];
    }
    // The host waits on the unfolded item again when it did before the fold, or when a part still folded in waits on
    // it (that part takes the wait over in its fold.added, so its own unfold takes it back).
    const waiter = others.find((p) => list(p.depends_on).includes(o.id));
    if (o.fold.host_waited || waiter) {
      host.depends_on = union(host.depends_on, [o.id]);
      if (waiter && !o.fold.host_waited) {
        waiter.fold.added = waiter.fold.added ?? {};
        waiter.fold.added.depends_on = union(waiter.fold.added.depends_on, [o.id]);
      }
    }
    remark(host, now, `part ${o.fold.part} unfolded into ${o.id} (${back}): ${reason}`);
    refreshShares(queue, host);
  }
  return { error: [], id: o.id, part: o.fold.part, host: hostId, status: back };
}

/** One PART line: `PART HOST.2 DONE`, `- PART: HOST.2 = NOT DONE: why`, backticks allowed. */
const PART_LINE =
  /^\s*(?:[-*]\s*)?`?PART\b`?\s*:?\s*`?([A-Za-z0-9][A-Za-z0-9._-]*)`?\s*[:=]?\s*(NOT[\s_-]+DONE|NOT[\s_-]+MET|DONE|MET|PARTIAL|UNCLEAR|OPEN)\b`?\s*[:\-–]?\s*(.*)$/i;

/**
 * The PART lines of a report: Map id -> { done, status, note }. The last line for an id wins (a fix round appends).
 * Only DONE and MET count as done.
 */
function readPartLines(text) {
  const out = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = PART_LINE.exec(line);
    if (!m) continue;
    const status = m[2].toUpperCase().replace(/[\s_-]+/g, ' ');
    out.set(m[1], { done: status === 'DONE' || status === 'MET', status, note: m[3].trim() });
  }
  return out;
}

/**
 * The per-part check at receive, inside the caller's write. `status` is the delivery's RESULT status: on PARTIAL
 * nothing changes (the next round may finish a part). Without a report text nothing changes either (nothing was
 * read). Otherwise each part with a done line stays in; a part marked not done, or not reported, is unfolded into a
 * waiting task, and the rest of the host merges as usual.
 * @returns {{ done: string[], unfolded: { id: string, part: string, reason: string }[], skipped: string|null, lines: string[] }}
 */
function receiveParts(queue, host, reportText, { status = null, now = new Date().toISOString() } = {}) {
  const parts = host ? partsOf(queue, host.id).filter((p) => p.status !== 'done') : [];
  const res = { done: [], unfolded: [], skipped: null, lines: [] };
  if (!parts.length) return res;
  if (String(status ?? '').toUpperCase() === 'PARTIAL') res.skipped = 'PARTIAL delivery: the parts stay folded';
  else if (!String(reportText ?? '').trim()) res.skipped = 'no report read: the parts stay folded';
  if (res.skipped) {
    res.lines.push(`Parts of ${host.id}: ${res.skipped}.`);
    return res;
  }
  const seen = readPartLines(reportText);
  for (const p of parts) {
    const hit = seen.get(p.fold.part) ?? seen.get(p.id) ?? null;
    if (hit?.done) {
      res.done.push(p.fold.part);
      continue;
    }
    const reason = hit
      ? `reported ${hit.status}${hit.note ? `: ${hit.note}` : ''}`
      : `not reported in track-result.md (no PART ${p.fold.part} line)`;
    const u = unfoldPart(queue, p.id, { now, reason: `at receive of ${host.id}, ${reason}` });
    if (!u.error.length) res.unfolded.push({ id: p.id, part: p.fold.part, reason });
  }
  if (res.done.length) res.lines.push(`Parts of ${host.id} done: ${res.done.join(', ')}.`);
  for (const u of res.unfolded)
    res.lines.push(`UNFOLDED: part ${u.part} is a waiting task again (${u.id}): ${u.reason}. The rest of ${host.id} merges.`);
  if (res.unfolded.length) remark(host, now, res.lines.filter((l) => l.startsWith('UNFOLDED')).join(' '));
  return res;
}

/**
 * The host was set done or cancelled (inside the caller's write, after its measurement is saved). Done: every part
 * still folded is done too, with its cost share of the host's measured cost (fold.cost_usd) when there is one.
 * Cancelled: every part unfolds (its work was never delivered). Any other status: nothing.
 * @returns {{ done: string[], unfolded: string[] }}
 */
function hostClosed(queue, host, { now = new Date().toISOString() } = {}) {
  const out = { done: [], unfolded: [] };
  if (!host) return out;
  const parts = partsOf(queue, host.id).filter((p) => p.status !== 'done');
  if (!parts.length) return out;
  if (host.status === 'cancelled') {
    for (const p of parts) {
      const u = unfoldPart(queue, p.id, { now, reason: `host ${host.id} was cancelled` });
      if (!u.error.length) out.unfolded.push(p.id);
    }
    return out;
  }
  if (host.status !== 'done') return out;
  const shares = costShares(host, parts);
  const usd = Number(host.cost?.usd);
  const { setStatus } = require('./pick.js');
  for (const p of parts) {
    // setStatus refuses no 'done' today (pick.js); should it refuse one later, the part stays as it was: no share, no
    // remark, not counted done.
    if (setStatus(p, 'done', now)?.error) continue;
    p.fold.cost_share = shares.parts[p.id];
    if (Number.isFinite(usd)) p.fold.cost_usd = round2(usd * shares.parts[p.id]);
    remark(p, now, `done with its host ${host.id} (part ${p.fold.part})`);
    out.done.push(p.id);
  }
  return out;
}

/**
 * The generated part of the mission: one section per part (its id, origin, class, minutes and cost share, files,
 * acceptance, done command and its own mission text), and how to report each. [] for a task without parts, so the
 * track block is unchanged for every other task.
 * @returns {string[]}
 */
function partsMissionLines(host, queue) {
  const parts = host ? partsOf(queue, host.id).filter((p) => p.status !== 'done') : [];
  if (!parts.length) return [];
  const shares = costShares(host, parts);
  const out = [
    `**Folded parts (generated from the parts):** besides its own mission (part ${host.id}.1), this task carries ${parts.length} folded part(s), each its own unit with its own acceptance. In track-result.md write one line per part: \`PART <part id> DONE\` or \`PART <part id> NOT DONE <why>\`. A part not done, or not reported, is unfolded by \`ravenseat receive\` into a waiting task of its own and the rest merges, so leave the changes of a part not done out of the branch.`,
    '',
  ];
  for (const p of parts) {
    const share = Math.round((shares.parts[p.id] ?? 0) * 100);
    out.push(
      `### Part ${p.fold.part} (origin ${p.id}: ${p.title ?? p.id}; class ${p.class ?? '?'}; about ${p.fold.content_min ?? contentMin(p)} min, cost share ${share}%)`,
    );
    if (p.source) out.push(`Source: ${p.source}`);
    const files = list(p.owned_files);
    if (files.length) out.push(`Files: ${files.join(', ')}`);
    const accept = list(p.acceptance).map((c) => c.trim()).filter(Boolean);
    if (accept.length) {
      out.push(`**Acceptance for ${p.fold.part}:**`);
      accept.forEach((c, i) => out.push(`${i + 1}. ${c}`));
    }
    if (typeof p.done_when === 'string' && p.done_when.trim()) out.push(`Done command for ${p.fold.part}: \`${p.done_when.trim()}\``);
    const text = typeof p.mission === 'string' ? p.mission.trim() : '';
    out.push('', text || `(no mission text: the title is the task)`, '');
  }
  return out;
}

module.exports = {
  FOLDED_INTO,
  FIRST_PART,
  isPart,
  partNumber,
  partsOf,
  nextPartId,
  costShares,
  findPart,
  foldPart,
  unfoldPart,
  readPartLines,
  receiveParts,
  hostClosed,
  partsMissionLines,
};
