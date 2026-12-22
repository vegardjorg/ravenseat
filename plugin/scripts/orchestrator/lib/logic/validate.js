// =============================================================
// logic/validate.js: validation of a new task (validate) and of its project fields (validateNewField).
//
// The required fields, class and status, the project, feature, labels, qa_status, requires and evidence fields. Kept
// apart because pick, external, batch and edit all validate tasks, and the field rules depend on the QA evidence rules.
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/batch.js, edit.js, pick.js, external.js.
// Tested in lib/__tests__/queueLogic.test.ts, queueProjectPick.test.ts and queueRequires.test.ts (through
// queueLogic.js); the reserved park label in tests/orchestrator/lib/__tests__/parkEngine.test.ts.
// =============================================================

const { STATUSES, CLASSES, WITHOUT_PROJECT, QA_STATUSES, PID_PATTERN, LABEL_PATTERN, REQUIRES } = require('./base.js');
const { validateEvidence } = require('./evidence.js');

/**
 * Validates a new task. Returns a list of errors (empty = valid).
 * Required: id, title, domain, class, mission (path to track description or text).
 * `register` (the queue's `projects`): when it has at least one project, an explicit `project` must exist in it.
 * `before` (an edit path: the task as it is now): PARK-MERGE-1B refuses a `parked.by` reserved for the queue's own
 * auto park (focus.js reservedByError: 'auto-unblock', 'autonomy'), so no add, import or edit writes that label by hand;
 * an edit that leaves the task's own auto park exactly as it is passes. Without `before` it is refused (fail closed).
 */
function validate(o, existing = [], register, { before = null } = {}) {
  const error = [];
  if (!o || typeof o !== 'object') return ['task must be an object'];
  const parkBy = o.parked && typeof o.parked === 'object' ? o.parked.by : null;
  if (parkBy != null) {
    const reserved = require('./focus.js').reservedByError(parkBy);
    if (reserved && JSON.stringify(before?.parked ?? null) !== JSON.stringify(o.parked)) error.push(`parked: ${reserved}`);
  }
  if (!o.id || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(o.id))
    error.push('id missing or has invalid characters');
  if (existing.some((e) => e.id === o.id)) error.push(`id ${o.id} already exists`);
  if (!o.title) error.push('title missing');
  // `description`: the short human summary (lib/taskDescription.js). Optional; only its type is checked here. Like
  // the title it may hold a line break, and its length is a soft limit (a WARNING in add and edit), never an error.
  error.push(...require('../taskDescription.js').descriptionErrors(o));
  if (!o.domain) error.push('domain missing');
  if (!CLASSES.has(o.class)) error.push(`class must be one of ${[...CLASSES].join(', ')}`);
  if (!o.mission) error.push('mission missing (path to track description or text)');
  if (o.status && !STATUSES.has(o.status)) error.push(`unknown status ${o.status}`);
  for (const field of ['depends_on', 'waiting_on', 'merge_waiting_on', 'owned_files', 'owner_db', 'shared_patch', 'hotspot_patch', 'reads']) {
    if (o[field] != null && !Array.isArray(o[field])) error.push(`${field} must be a list`);
  }
  // Numbers as numbers: true and "5" passed the range test by coercion (audit 11.12).
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (o.value != null && !(num(o.value) && o.value >= 1 && o.value <= 10)) error.push('value must be 1–10');
  for (const field of ['content_min', 'migr_tens', 'priority_bonus'])
    if (o[field] != null && !num(o[field])) error.push(`${field} must be a number`);
  // An external row (logic/external.js, status external) is a record, not work, and carries content_min 0 on purpose.
  const externalRow = o.external === true && o.status === 'external';
  if (o.content_min != null && num(o.content_min) && o.content_min <= 0 && !externalRow)
    error.push('content_min must be above 0');
  // hotspot_patch is checked by lib/hotspots.js.
  for (const field of ['depends_on', 'waiting_on', 'merge_waiting_on', 'owned_files', 'owner_db', 'shared_patch', 'reads'])
    if (Array.isArray(o[field]) && o[field].some((x) => typeof x !== 'string'))
      error.push(`${field} must be a list of text`);
  // depends_on `<repo>:<id>` (lib/crossRepo.js, XREPO-DEP-1): a malformed entry, or a repo name not in `repos` (with
  // the known names). The other repo's task itself is not checked here: it waits in blockerParts until done there.
  error.push(...require('../crossRepo.js').errorsFromConfig(o, require('./base.js').cfg()));
  // `fixes`: the task(s) this one fixes (lib/fixLinks.js). The shape here; add and edit also check that the ids exist.
  error.push(...require('../fixLinks.js').fixesShapeError(o));
  // `sources`: the task's own reading material ([{ path, anchor?, role? }], narrowing its plan entry), checked with the
  // plan register's own source check (queuePlan.sourceListErrors), strict because the paths go into the mission: a
  // relative path without `..` or a line break, a known role, a one-line anchor. Whether the file exists is a link
  // warning (cli/taskLinksCheck.mjs), not an error. `source` is origin (free text, read by nobody) and is not checked.
  // Required here, not at the top: queuePlan.js loads logic/questions.js, which the facade loads too.
  error.push(...require('../queuePlan.js').sourceListErrors(o.sources, { strict: true, label: 'sources' }));
  // `done_when` (the shell command that must exit 0 for the track to count as done) and `max_fix_rounds` (lib/doneCheck.js).
  error.push(...require('../doneCheck.js').doneWhenErrors(o));
  // `issue` (GH-2): the link to a GitHub issue, { repo: "owner/name", number } and nothing else (lib/issueLink.js).
  error.push(...require('../issueLink.js').issueErrors(o.issue));
  // `client` (alias `runner`, CX-0a): an adapter id from lib/clients/index.js; an unknown one is refused with the list.
  error.push(...require('../taskFields.js').clientErrors(o));
  // `delivery` (DELIVERY-KIND-1): what the task hands in; another value is refused with the three names.
  error.push(...require('../taskFields.js').deliveryErrors(o));
  // `model` and `effort` (SEAM-1: provider-agnostic per-task routing, lib/modelRouting.js).
  const MR = require('../modelRouting.js');
  error.push(...MR.modelErrors(o), ...MR.effortErrors(o));
  const emptyRegister = !register || Object.keys(register).length === 0;
  error.push(...validateNewField(o, register, { stringProject: !emptyRegister }));
  return error;
}
/**
 * The project fields (project, feature, labels, qa_status). All are optional. With `stringProject` an
 * explicit project must exist in the register (writeError would otherwise create a new, empty project in the `projects` table).
 */
function validateNewField(o, register, { stringProject = true } = {}) {
  const error = [];
  if (o.project != null) {
    if (typeof o.project !== 'string' || !PID_PATTERN.test(o.project))
      error.push('project must be a short kebab-case id (e.g. api-v2)');
    else if (
      stringProject &&
      o.project !== WITHOUT_PROJECT &&
      !Object.hasOwn(register ?? {}, o.project)
    )
      error.push(
        `unknown project ${o.project} (create it first: ravenseat project ${o.project} --title "…")`,
      );
  }
  // Plan entry the task belongs to (id in scripts/.queue/plans.json; queue.mjs checks that it exists).
  if (o.plan != null && (typeof o.plan !== 'string' || !/^PL-\S+$/.test(o.plan)))
    error.push('plan must be a plan entry id (PL-NAME-1)');
  if (o.feature != null && (typeof o.feature !== 'string' || !o.feature.trim()))
    error.push('feature must be a text (short name, e.g. "Today\'s staffing")');
  if (
    o.labels != null &&
    (!Array.isArray(o.labels) ||
      o.labels.some((e) => typeof e !== 'string' || !LABEL_PATTERN.test(e)))
  )
    error.push('labels must be a list of short lowercase words (e.g. ["visual"])');
  if (
    o.requires != null &&
    (!Array.isArray(o.requires) || o.requires.some((k) => typeof k !== 'string' || !REQUIRES.has(k)))
  )
    error.push(`requires must be a list of ${[...REQUIRES].join(', ')}`);
  if (o.qa_status != null && !QA_STATUSES.has(o.qa_status))
    error.push(`qa_status must be one of ${[...QA_STATUSES].join(', ')}`);
  // How the owner (or the queue itself) sees that the delivery works (config().qa).
  if (o.evidence != null) error.push(...validateEvidence(o.evidence));
  // "put on hold" for one task (queue.mjs park).
  if (o.parked != null) {
    const p = o.parked;
    const valid =
      typeof p === 'object' &&
      !Array.isArray(p) &&
      typeof p.by === 'string' &&
      !!p.by.trim() &&
      typeof p.at === 'string' &&
      Number.isFinite(Date.parse(p.at)) &&
      (p.to == null || (typeof p.to === 'string' && Number.isFinite(Date.parse(p.to)))) &&
      (p.reason == null || typeof p.reason === 'string');
    if (!valid) error.push('parked must be { by, at, reason?, to? } (set with ravenseat park)');
  }
  return error;
}

/**
 * The dependency cycles among the open tasks: each one as a list of ids that starts and ends with the same id
 * (["X1", "X2", "X1"]). Done and cancelled tasks are left out: they block nothing, so a cycle through one never stalls
 * the queue. A dependency on an id that is not in the list is ignored (blockers reports it). Pure, no I/O.
 */
function dependencyCycles(tasks = []) {
  const open = new Map();
  for (const o of tasks) if (o && o.id && o.status !== 'done' && o.status !== 'cancelled') open.set(o.id, o);
  const next = (id) => (Array.isArray(open.get(id)?.depends_on) ? open.get(id).depends_on : []).filter((d) => open.has(d));
  const cycles = [];
  const seen = new Set();
  // Depth first, with the current path on a stack: an edge back to an id on the stack closes a cycle.
  const state = new Map(); // id -> 'on' (on the stack) | 'done'
  const stack = [];
  const visit = (id) => {
    state.set(id, 'on');
    stack.push(id);
    for (const d of next(id)) {
      if (state.get(d) === 'on') {
        const cycle = [...stack.slice(stack.indexOf(d)), d];
        // The same cycle found from another start is reported once (keyed on its sorted members).
        const key = [...new Set(cycle)].sort().join(' ');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      } else if (!state.has(d)) visit(d);
    }
    stack.pop();
    state.set(id, 'done');
  };
  for (const id of open.keys()) if (!state.has(id)) visit(id);
  return cycles;
}

/**
 * The error for a task whose depends_on would close a cycle in the queue as it will be (`after` holds the task in its
 * new form). Empty when there is no cycle through the task. A cycle is never started: every task in it waits on another.
 */
function cycleError(o, after = [], { cycles = null } = {}) {
  if (!o?.id) return [];
  // `cycles`: dependencyCycles(after) computed once by a caller that checks many tasks (bulk add; audit 11.12).
  const own = (cycles ?? dependencyCycles(after)).filter((c) => c.includes(o.id));
  return own.map((c) => `depends_on would create a cycle: ${c.join(' -> ')} (none of them could ever start; remove one of the dependencies)`);
}

/**
 * PARK-DEP-CHECK-1: the parked task a dependency leads to, directly or through the open tasks' own depends_on chain.
 * Returns { parked, path } (path = the ids from `dep` to the parked one, both included) or null. Done and cancelled tasks
 * block nothing and end the walk; an id not in `tasks` and a `<repo>:<id>` entry are left out. Cycle safe. Pure, no I/O.
 */
function parkedVia(dep, tasks = [], { now = Date.now() } = {}) {
  const { parkedNow } = require('./ranking.js');
  const open = new Map();
  for (const o of tasks) if (o && o.id && o.status !== 'done' && o.status !== 'cancelled') open.set(o.id, o);
  const seen = new Set();
  // Breadth first, so the shortest chain to a parked task is the one named.
  const queue = [[dep]];
  while (queue.length) {
    const path = queue.shift();
    const id = path[path.length - 1];
    if (seen.has(id)) continue;
    seen.add(id);
    const o = open.get(id);
    if (!o) continue;
    if (parkedNow(o, now)) return { parked: o, path };
    for (const d of Array.isArray(o.depends_on) ? o.depends_on : []) if (typeof d === 'string' && !seen.has(d)) queue.push([...path, d]);
  }
  return null;
}

/**
 * PARK-DEP-CHECK-1: the errors for a task whose depends_on names a parked task, or a task whose own chain reaches one: it
 * could never start while that task is parked, and the fill diagnosis said nothing. `tasks` = the queue as it will be.
 * `earlier` (an edit): the depends_on entries the task had before; only the new ones are checked, so an old wait never
 * blocks an unrelated edit. `reason` (add/edit --reason): a deliberate wait, no error. A done or cancelled task: none.
 */
function parkedDependencyError(o, tasks = [], { now = Date.now(), earlier = [], reason = null, cli = 'ravenseat' } = {}) {
  if (reason != null && String(reason).trim()) return [];
  return parkedDependencyHits(o, tasks, { now, earlier }).map(
    ({ dep, p, chain, why }) =>
      `depends_on ${dep} waits on the parked task ${p.id}${chain} (${why}); ${o.id ?? 'the task'} could never start while ` +
      `it is parked. Drop the dependency, or ${cli} continue ${p.id}; a deliberate wait passes with --reason "<why>"`,
  );
}

/**
 * FRICTION-SMALL-1: the new depends_on entries of `o` that lead to a parked task, each as { dep, p (the parked task),
 * chain (" through A -> B" or ""), why (its park reason) }. Shared by parkedDependencyError and the warning below.
 */
function parkedDependencyHits(o, tasks = [], { now = Date.now(), earlier = [] } = {}) {
  if (!o || o.status === 'done' || o.status === 'cancelled') return [];
  const before = new Set(Array.isArray(earlier) ? earlier : []);
  const hits = [];
  for (const dep of Array.isArray(o.depends_on) ? o.depends_on : []) {
    if (typeof dep !== 'string' || before.has(dep) || dep === o.id) continue;
    const hit = parkedVia(dep, tasks.filter((x) => x?.id !== o.id), { now });
    if (!hit) continue;
    const p = hit.parked;
    const why = p.parked?.reason ? `parked: ${p.parked.reason}` : `parked by ${p.parked?.by ?? '?'}, no reason given`;
    const chain = hit.path.length > 1 ? ` through ${hit.path.join(' -> ')}` : '';
    hits.push({ dep, p, chain, why });
  }
  return hits;
}

/**
 * FRICTION-SMALL-1: add and edit WARN on a depends_on on a parked task (PARK-DEP-CHECK-1 refused it, and an auto park
 * made an ordinary follow-up task fail). One WARNING line per new dependency that leads to a parked task, naming
 * `<cli> continue <id>`; the task is saved either way. `reason` (--reason): a deliberate wait, recorded, no warning.
 */
function parkedDependencyWarnings(o, tasks = [], { now = Date.now(), earlier = [], reason = null, cli = 'ravenseat' } = {}) {
  if (reason != null && String(reason).trim()) return [];
  return parkedDependencyHits(o, tasks, { now, earlier }).map(
    ({ dep, p, chain, why }) =>
      `WARNING: ${o.id ?? 'the task'} depends on ${dep}, which waits on the parked task ${p.id}${chain} (${why}); it cannot ` +
      `start until ${cli} continue ${p.id}, or the dependency is dropped.`,
  );
}

/**
 * PARK-DEP-CHECK-1: the open tasks that wait on `id`, directly or through a chain of depends_on (for `ravenseat park`
 * and the diagnosis). Each as { id, path } with path = the ids from the waiting task down to `id`. Sorted by id. Pure.
 */
function parkedDependents(id, tasks = []) {
  const open = tasks.filter((o) => o && o.id && o.id !== id && o.status !== 'done' && o.status !== 'cancelled');
  const result = [];
  for (const o of open) {
    for (const dep of Array.isArray(o.depends_on) ? o.depends_on : []) {
      if (typeof dep !== 'string') continue;
      const hit = pathTo(dep, id, open);
      if (hit) {
        result.push({ id: o.id, path: [o.id, ...hit] });
        break;
      }
    }
  }
  return result.sort((x, y) => x.id.localeCompare(y.id));
}

/**
 * PARK-DEP-CHECK-1: the lines `ravenseat park` prints, one per open task that now waits on one of `ids` (directly or
 * through a chain), with the command that clears it. Empty when nothing waits on them.
 */
function parkedDependentsLines(ids = [], tasks = [], { cli = 'ravenseat' } = {}) {
  const out = [];
  for (const id of ids)
    for (const d of parkedDependents(id, tasks)) {
      const chain = d.path.length > 2 ? ` (through ${d.path.slice(1, -1).join(' -> ')})` : '';
      out.push(`Now waits on parked ${id}: ${d.id}${chain}; it cannot start until ${cli} continue ${id}, or the dependency is dropped.`);
    }
  return out;
}

/** The shortest depends_on path from `from` to `target` among the open tasks (both included), or null. */
function pathTo(from, target, open) {
  const perId = new Map(open.map((o) => [o.id, o]));
  const seen = new Set();
  const queue = [[from]];
  while (queue.length) {
    const path = queue.shift();
    const id = path[path.length - 1];
    if (id === target) return path;
    if (seen.has(id)) continue;
    seen.add(id);
    const o = perId.get(id);
    for (const d of Array.isArray(o?.depends_on) ? o.depends_on : []) if (typeof d === 'string' && !seen.has(d)) queue.push([...path, d]);
  }
  return null;
}

module.exports = {
  validate,
  validateNewField,
  dependencyCycles,
  cycleError,
  parkedVia,
  parkedDependencyError,
  parkedDependencyHits,
  parkedDependencyWarnings,
  parkedDependents,
  parkedDependentsLines,
};
