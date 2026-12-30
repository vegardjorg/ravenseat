// =============================================================
// logic/external.js: rows for work outside the queue, and the track block.
//
// externalCollisions, collisionText, trackFileWarning, externalAdd, externalDone, externalAccept and missingProject
// (`queue.mjs external ...`), and trackBlock (the task block in the track file and the cloud package). The git side
// lives in logic/commits.js. The client-specific end of the ownership line in trackBlock comes from the client's
// mission addendum (lib/clients/<client>/mission.js, Claude Code by default).
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/cloud.js.
// Tested in lib/__tests__/queueExternal.test.ts (through queueLogic.js).
// =============================================================

const { baseBranch, ACTIVE, WITHOUT_PROJECT, estimate, isExternalRow, bonusBlock } = require('./base.js');
const { projectFor } = require('./projects.js');
const { validate } = require('./validate.js');
const { norm, fileOverlap, conflict } = require('./conflicts.js');
const { answerBlock } = require('./questions.js');
const { COLLISION_STATUSES } = require('./commits.js');
const { setStatus } = require('./pick.js');
const { workAddedAt } = require('./batch.js');

// The mission addendum for trackBlock is the TASK's client's (HN-4: lib/taskFields.js clientOf, never the host's): a task
// without a client is the default client (today's Claude text). An unknown client (validate names the error) falls
// back to the host's addendum (lib/hostSession.js hostClient, HN-10), so trackBlock never throws on it; with no host
// adapter either (an unknown host id) the addendum is empty and trackBlock uses neutral words. A caller may still
// pass its own.
function addendumFor(o) {
  let a;
  try {
    a = require('../clients/index.js').worker(require('../taskFields.js').clientOf(o));
  } catch {
    a = require('../hostSession.js').hostClient(); // error-ignored: an unknown client gets the host's text; validate reports it
  }
  return (ctx) => (typeof a?.missionAddendum === 'function' ? a.missionAddendum(ctx) : {}) ?? {};
}

/** The end of the ownership line when the addendum has none (no client and no host adapter). */
const REPORT_OUTSIDE = 'if you need to, say it in the report instead of editing it.';

/**
 * Collisions between work outside the queue and the owned files of tasks that are running, picked, in review or waiting.
 * @param {object[]} tasks the queue's tasks
 * @param {{ commits?: { sha: string, summary?: string, subject?: string, files: string[], date?: string }[],
 *           branches?: { name: string, files: string[] }[], uncommitted?: (string|{ path: string })[] }} sources
 *   commits = the external ones, with the date they landed on baseBranch; a commit counts only for tasks that were added
 *   BEFORE it landed. Branches (outside the queue branches, not merged) and uncommitted files always count.
 * @param {{ statuses?: string[], all?: object[] }} [opt] all = the whole queue when `tasks` is a selection: a pack counts
 *   from its oldest part (logic/batch.js workAddedAt), which is found there
 * @returns {{ id: string, status: string, file: string, owner: string, source: 'commit'|'branch'|'uncommitted',
 *             sha?: string, summary?: string, subject?: string, date?: string, branch?: string }[]}
 */
function externalCollisions(tasks, sources = {}, { statuses = COLLISION_STATUSES, all = tasks } = {}) {
  // Index path → sources, so each owned file is looked up instead of being compared with all changed files.
  const index = new Map();
  const addTo = (filePath, source) => {
    const s = norm(filePath ?? '');
    if (!s) return;
    if (!index.has(s)) index.set(s, []);
    index.get(s).push(source);
  };
  for (const c of sources.commits ?? []) {
    const summary = c.summary ?? String(c.sha).slice(0, 8);
    for (const f of c.files ?? [])
      addTo(f, { source: 'commit', sha: c.sha, summary, subject: c.subject ?? '', date: c.date });
  }
  for (const g of sources.branches ?? []) {
    for (const f of g.files ?? []) addTo(f, { source: 'branch', branch: g.name });
  }
  for (const u of sources.uncommitted ?? [])
    addTo(typeof u === 'string' ? u : u?.path, { source: 'uncommitted' });
  // Untracked folders ("?? new-folder/") own everything below them.
  const folders = [...index.keys()].filter((s) => s.endsWith('/'));

  const sequence = new Map(statuses.map((s, i) => [s, i]));
  const out = [];
  const set = new Set();
  for (const o of tasks ?? []) {
    if (isExternalRow(o) || !sequence.has(o.status)) continue;
    const addedAt = workAddedAt(o, all ?? []);
    const match = (filePath, list, owner) => {
      for (const k of list) {
        // A commit that landed before the task was added is already part of the basis for the mission.
        if (
          k.source === 'commit' &&
          Number.isFinite(addedAt) &&
          k.date &&
          !(Date.parse(k.date) > addedAt)
        )
          continue;
        const key = `${o.id}|${filePath}|${k.source}|${k.sha ?? k.branch ?? ''}`;
        if (set.has(key)) continue;
        set.add(key);
        out.push({ id: o.id, status: o.status, file: filePath, owner, ...k });
      }
    };
    for (const e of o.owned_files ?? []) {
      const f = norm(e);
      if (f.endsWith('/')) {
        for (const [filePath, list] of index) if (fileOverlap(f, filePath)) match(filePath, list, f);
      } else {
        if (index.has(f)) match(f, index.get(f), f);
        for (const m of folders) if (f.startsWith(m)) match(m, index.get(m), f);
      }
    }
  }
  return out.sort((x, y) => sequence.get(x.status) - sequence.get(y.status) || x.id.localeCompare(y.id));
}

/** "<id>: the file X was changed outside the queue in <sha> "subject"" / "… on branch <branch>" / "… is uncommitted in the main tree". */
function collisionText(k, { withId = true } = {}) {
  const file = k.file === k.owner ? k.file : `${k.file} (under ${k.owner})`;
  const where =
    k.source === 'commit'
      ? `was changed outside the queue in ${k.summary} "${String(k.subject ?? '').slice(0, 70)}"`
      : k.source === 'branch'
        ? `was changed outside the queue on branch ${k.branch} (not in ${baseBranch()})`
        : 'is uncommitted in the main tree (another session is working in it)';
  return `${withId ? `${k.id}: ` : ''}the file ${file} ${where}`;
}

/**
 * The warning `trackFile` writes into the track block when the owned files have changed outside the queue since the task was added,
 * so the track reads the diff before it builds on an outdated mission. null when there is nothing to warn about.
 * @param {object} o the task
 * @param {object[]} collisions externalCollisions for this task
 * @param {{ summary: string, subject?: string }[]} mentioned external commits that mention the id
 * @param {number} [addedAt] when the work was added (ms, logic/batch.js workAddedAt); earlier than added_at for a pack
 */
function trackFileWarning(o, collisions = [], mentioned = [], addedAt = NaN) {
  if (!collisions.length && !mentioned.length) return null;
  const MAX = 12;
  const since =
    Number.isFinite(addedAt) && addedAt !== Date.parse(o.added_at ?? '')
      ? `its oldest part was added (${new Date(addedAt).toISOString()})`
      : `the task was added (${o.added_at ?? 'unknown time'})`;
  const lines = [
    `**WARNING from the queue (work outside the queue): your owned files have changed outside the queue since ${since}.** The mission may be outdated. Read the diff before you build on, and write in ` +
      'the report what no longer holds:',
  ];
  for (const k of collisions.slice(0, MAX)) {
    if (k.source === 'commit')
      lines.push(
        `- \`${k.file}\` in ${k.summary} "${String(k.subject ?? '').slice(0, 70)}": \`git show ${k.summary} -- ${k.file}\``,
      );
    else if (k.source === 'branch')
      lines.push(
        `- \`${k.file}\` on branch ${k.branch} (not merged to ${baseBranch()}): ` +
          `\`git diff ${baseBranch()}...${k.branch} -- ${k.file}\``,
      );
    else
      lines.push(
        `- \`${k.file}\` is uncommitted in the main tree: another session is working in the file. Do not touch it; report to the orchestrator.`,
      );
  }
  if (collisions.length > MAX)
    lines.push(`- … and ${collisions.length - MAX} more (ravenseat external)`);
  if (mentioned.length)
    lines.push(
      `Commits outside the queue that mention ${o.id} (is something already done?): ` +
        mentioned
          .slice(0, 5)
          .map((c) => `${c.summary} "${String(c.subject ?? '').slice(0, 60)}"`)
          .join(', '),
    );
  return lines.join('\n');
}

/** Id for a new record outside the queue: external-<name as kebab-case>, with -2, -3 … when it already exists. */
function externalId(name, tasks = []) {
  const slug =
    String(name ?? '')
      .toLowerCase()
      .replace(/\u00E6/g, 'ae')
      .replace(/\u00F8/g, 'o')
      .replace(/\u00E5/g, 'a')
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28)
      .replace(/-+$/, '') || 'session';
  const ids = new Set(tasks.map((o) => o.id));
  let id = `external-${slug}`;
  for (let n = 2; ids.has(id); n++) id = `external-${slug}-${n}`;
  return id;
}

/**
 * Registers work in progress outside the queue (`queue.mjs external add`): a row with status `external` that owns the files (and
 * the DB functions, if any) like a picked task, until `external done <name>`. The same name again while the row is active
 * adds the files (and sets the branch when given). Changes `queue` (the caller writes the file under lock).
 * @returns {{ error: string } | { row: object, new: boolean, warnings: string[] }}
 */
function externalAdd(
  queue,
  { name, files = [], db = [], branch = null, now = new Date().toISOString() } = {},
) {
  const who = String(name ?? '').trim();
  if (!who) return { error: 'external add requires --name "<session or person>"' };
  const newFiles = [...new Set((files ?? []).map((f) => norm(f).trim()).filter(Boolean))];
  const newDb = [...new Set((db ?? []).map((d) => String(d).trim()).filter(Boolean))];
  if (!newFiles.length && !newDb.length)
    return {
      error: 'external add requires --files <path …> (folder with "/" at the end), or --db <function …>',
    };
  queue.tasks = queue.tasks ?? [];
  let row = queue.tasks.find(
    (o) => isExternalRow(o) && o.status === 'external' && o.external_name === who,
  );
  const fresh = !row;
  if (row) {
    row.owned_files = [...new Set([...(row.owned_files ?? []), ...newFiles])];
    row.owner_db = [...new Set([...(row.owner_db ?? []), ...newDb])];
    if (branch) row.branch = branch;
    row.updated = now;
  } else {
    row = {
      id: externalId(who, queue.tasks),
      title: `Work outside the queue: ${who}`,
      domain: 'external',
      class: 'K',
      mission:
        'Registered with ravenseat external add. Not a task: the row owns the files until external done.',
      value: 5,
      content_min: 0,
      migr_tens: 0,
      depends_on: [],
      waiting_on: [],
      owned_files: newFiles,
      owner_db: newDb,
      shared_patch: [],
      status: 'external',
      external: true,
      external_name: who,
      ...(branch ? { branch } : {}),
      added_at: now,
      added_by: who,
    };
    const f = validate(row, queue.tasks);
    if (f.length) return { error: `the record is invalid: ${f.join('; ')}` };
    queue.tasks.push(row);
  }
  // Warnings: tasks in the queue that already own the same thing (they must talk), and pending ones that are now held back.
  const warnings = [];
  const held = [];
  for (const o of queue.tasks) {
    if (o === row || isExternalRow(o)) continue;
    const k = conflict(o, row);
    if (!k) continue;
    if (ACTIVE.has(o.status))
      warnings.push(
        `${o.id} (${o.status}) owns the same thing: ${k.replace(/ is owned by .*$/, '')}; tell the orchestrator`,
      );
    else if (o.status === 'waiting') held.push(o.id);
  }
  if (held.length)
    warnings.push(
      `${held.length} pending task(s) are not started before external done: ${held.slice(0, 8).join(', ')}${held.length > 8 ? ' …' : ''}`,
    );
  return { row, new: fresh, warnings };
}

/** Ends a record outside the queue (by name or id): status done, and the files are free again. */
function externalDone(queue, nameOrId, now = new Date().toISOString()) {
  const x = String(nameOrId ?? '').trim();
  if (!x) return { error: 'external done <name>' };
  const row = (queue.tasks ?? []).find(
    (o) => isExternalRow(o) && o.status === 'external' && (o.external_name === x || o.id === x),
  );
  if (!row)
    return { error: `no active record outside the queue with the name ${x} (see ravenseat external)` };
  row.status = 'done';
  row.done = now;
  return { row };
}

/**
 * The owner or the orchestrator accepts that a pending task was done outside the queue (`queue.mjs external accept <id> <sha>`):
 * status done with the remark "done outside the queue in <sha>". Never automatic. `mentioned` = the commit message mentions the id
 * (otherwise the remark says so). A visual task lands in the QA list as with `set done`.
 * @returns {{ error: string } | { task: object, qa: boolean }}
 */
function externalAccept(queue, id, sha, { mentioned = true, now = new Date().toISOString() } = {}) {
  const o = (queue.tasks ?? []).find((x) => x.id === id);
  if (!o) return { error: `unknown task ${id}` };
  if (isExternalRow(o))
    return { error: `${id} is a record outside the queue (ravenseat external done)` };
  if (!sha) return { error: 'external accept <id> <sha>' };
  if (o.status !== 'waiting' && o.status !== 'proposed') {
    const why =
      o.status === 'picked' ? `picked by ${o.picked_by ?? '?'}` : `status ${o.status}`;
    return { error: `${id} cannot be accepted as done outside the queue: ${why}` };
  }
  const s = setStatus(o, 'done', now);
  if (s.error) return s;
  o.done_outside_queue = sha;
  o.remarks = [
    ...(o.remarks ?? []),
    `${now} done outside the queue in ${String(sha).slice(0, 8)}${mentioned ? '' : ' (the commit message does not mention the id)'}`,
  ];
  return { task: o, qa: s.qa };
}

/** `git log --format` for commitAuthors. The name is last: it is free text. */
const AUTHOR_FORMAT = '%H%x1f%ae%x1f%an';

/**
 * Who made each commit: `mine` when the author's email is the local git user's, and the author's name. Words only, never
 * a permission: anyone can write any author. What git could not say (null) gives mine false, never a guess.
 * @param {{ sha: string }[]} commits
 * @param {{ log: string|null, ident: string|null }} git `git log --format=AUTHOR_FORMAT` and `git var GIT_AUTHOR_IDENT`
 */
function commitAuthors(commits, { log, ident }) {
  const me = /<([^<>]+)>/.exec(ident ?? '')?.[1].trim().toLowerCase() ?? '';
  const bySha = new Map();
  for (const line of String(log ?? '').split('\n')) {
    const [sha, email = '', ...name] = line.split(String.fromCharCode(0x1f));
    // A name comes from the commit: no control or invisible characters in the terminal, and not the whole line.
    bySha.set(sha.trim(), { email: email.trim().toLowerCase(), author: name.join(' ').replace(/\p{C}/gu, '').trim().slice(0, 60) });
  }
  return commits.map((c) => {
    const by = bySha.get(c.sha);
    // The subject is the commit's text too, and stands on the same line.
    const subject = typeof c.subject === 'string' ? { subject: c.subject.replace(/\p{C}/gu, '') } : {};
    return { ...c, ...subject, author: by?.author || null, mine: Boolean(me) && by?.email === me };
  });
}

/**
 * The words for the commits of a push that no task made (from commitAuthors): "your" only when the local git user made
 * all of them. `who` starts a sentence, `they` is inside one, `tag` says who made one commit of a mixed list.
 * @param {{ mine?: boolean, author?: string|null }[]} commits
 */
function commitWords(commits) {
  const n = commits.length;
  const mine = commits.filter((c) => c.mine).length;
  if (mine === n)
    return { count: `${n} of your own`, who: n === 1 ? 'Your commit' : `Your ${n} commits`, they: 'your own commits', tag: () => '' };
  const by = commits[0].author;
  return {
    count: `${n} not from the queue${mine ? ` (${mine} of your own)` : ''}`,
    who: n > 1 ? `${n} commits not from the queue` : by ? `Commit by ${by}, not from the queue,` : 'Commit not from the queue',
    they: 'the commits not from the queue',
    tag: (c) => (c.mine ? ' (yours)' : c.author ? ` (by ${c.author})` : ''),
  };
}

/**
 * The commits of a push that no task made (push-check): one commit on the line itself, more as a list, oldest first.
 * `does`: what they do, in the singular and the plural.
 * @param {{ sha: string, subject?: string, mine?: boolean, author?: string|null }[]} commits from commitAuthors
 * @param {{ one: string, more: string }} does
 * @returns {string[]}
 */
function ownCommitLines(commits, { one, more }, { max = 10 } = {}) {
  const named = (c) => `${String(c.sha).slice(0, 8)} ${String(c.subject ?? '').slice(0, 100)}`;
  if (!commits.length) return [];
  const { who, tag } = commitWords(commits);
  if (commits.length === 1) return [`${who} ${one}: ${named(commits[0])}`];
  return [
    `${who} ${more}:`,
    ...commits.slice(0, max).map((c) => `  ${named(c)}${tag(c)}`),
    ...(commits.length > max ? [`  ... and ${commits.length - max} more (ravenseat external lists them)`] : []),
  ];
}

/**
 * Tasks in work (proposed, waiting, running, picked, review) that are missing a project (land in without-project, only
 * when the register has projects) or feature. New tasks should have both (add-to-queue); another session that adds
 * without them becomes visible here and in `add`.
 */
function missingProject(tasks, register) {
  const inWork = new Set(['proposed', 'waiting', 'running', 'picked', 'review']);
  const withRegister = Object.keys(register ?? {}).length > 0;
  const withoutProject = [];
  const withoutFeature = [];
  for (const o of tasks ?? []) {
    if (isExternalRow(o) || !inWork.has(o.status)) continue;
    if (withRegister && projectFor(o, register) === WITHOUT_PROJECT) withoutProject.push(o.id);
    if (typeof o.feature !== 'string' || !o.feature.trim()) withoutFeature.push(o.id);
  }
  return { withoutProject, withoutFeature };
}

// ---- The track block (trackFile and cloud-package) ------------------------------------------------------------------------

/**
 * The track block from the heading "## TRACK …" down: the ownership, a warning about changes outside the queue if any, owner answers
 * and the mission text. `queue.mjs trackFile` puts TITLE/BLOCK/BRANCH in front; `cloud-package` puts it under "## The mission".
 * @param {object} o the task
 * @param {object} queue the queue (for answerBlock)
 * @param {{ text: string, warning?: string|null, cloud?: boolean,
 *   addendum?: (ctx: { cloud: boolean }) => { reportOutside: string } }} v `cloud`: the track runs as a cloud session.
 *   `addendum`: the client's missionAddendum (lib/clients/<client>/mission.js; default the task's own client, addendumFor), which says how the
 *   track reports a path someone else owns (Claude: SendMessage, or "stop" in the cloud).
 *   `catalog`: the excerpt of the project catalog as lines (lib/catalogExcerpt.js); left out, it is read from the main
 *   tree's docs/queue/catalog/ (always on); null or [] = none (a fix round's short mission).
 */
/** The mission lines for `reads`: the list, and each read file an active task is changing now (empty without reads). */
function readsLines(o, queue) {
  const reads = Array.isArray(o.reads) ? o.reads.filter(Boolean) : [];
  if (!reads.length) return [];
  const out = [
    '',
    `**Reads (not owned):** ${reads.join(', ')}. You build on these; do not change them (they are not yours). If the mission needs a change there, report it instead.`,
  ];
  const changing = require('./conflicts.js')
    .readsOverlaps(o, queue?.tasks ?? [])
    .filter((r) => r.text.startsWith('reads '));
  for (const r of changing)
    out.push(
      `**Note:** ${r.name} is being changed by ${r.with} right now. Read it from the base branch again before you rely on it, and say in the report what you assumed about it.`,
    );
  return out;
}

/**
 * The riskiest-assumption block (lib/riskFirst.js, DR-2). `rf` left out: only when the task has no own value, the
 * accepted zones read from the catalog (none: nothing more is read).
 */
function riskLines(o, rf) {
  const RF = require('../riskFirst.js');
  let v = rf;
  if (v === undefined) {
    const own = typeof o?.risk_first === 'string' && o.risk_first.trim();
    // The mission text for a keyword zone is the task's own (a file mission is matched on its title and files).
    const zones = !own ? require('../catalogZones.js').zonesOnDisk()(o) : [];
    v = { zones };
  }
  const b = RF.riskFirstBlock(o, v ?? {});
  return b ? [b, ''] : [];
}

// `mark`: the owner mark for this mission (lib/ownerMark.js, roadmap 0æ N4); null = none, the block as before.
// `riskFirst`: { zones } for the riskiest-assumption block; left out, read from the catalog.
// `briefs`: the category briefs section as lines (lib/briefs.js); left out, read from the main tree's docs/queue/briefs/
// when the catalog is too (a full mission), none when catalog is null or [] (a fix round's short mission); null or [] = none.
function trackBlock(o, queue, { text, warning = null, cloud = false, addendum = addendumFor(o), catalog, mark = null, riskFirst, briefs } = {}) {
  const list = (x) => (Array.isArray(x) && x.length ? x.join(', ') : 'none');
  // The part of the project catalog that meets the task's files (bolk B4 of the scope drift plan): empty and free
  // without a catalog, capped with a catalog, and the same text for every client.
  const excerpt = catalog === undefined ? (require('../catalogExcerpt.js').forTask(o, { which: 'mission' })?.lines ?? []) : catalog || [];
  const reportFrom = addendum({ cloud })?.reportOutside || REPORT_OUTSIDE;
  const answer = answerBlock(o, queue, { mark });
  const bonus = bonusBlock(o, { mark });
  // The done command (lib/doneCheck.js): the track runs it itself before it reports, the orchestrator runs it again.
  const done = require('../doneCheck.js').doneWhenBlock(o);
  // The acceptance criteria (fixed before the start; the mission states them as requirements, not who checks them).
  const accept = require('../doneCheck.js').acceptanceBlock(o);
  // The category briefs (BR-1): chosen from the task's fields only, capped; none without a briefs folder.
  const brief =
    briefs === undefined
      ? catalog === undefined
        ? (require('../briefs.js').forTask(o, { register: queue?.projects ?? null })?.lines ?? [])
        : []
      : briefs || [];
  // The text of the task's own type (lib/taskTypes.js), also in a fix round's short mission.
  const typeText = require('../taskTypes.js').missionOf(o);
  return [
    `## TRACK ${o.id} (${o.title}; source: ${o.source ?? 'see the mission'}; class ${o.class}, estimate ${estimate(o)} min)`,
    '',
    ...require('../ownerMark.js').frameLines(mark),
    `**Ownership in the queue:** files ${list(o.owned_files)}; DB ${list(o.owner_db)}; shared patch ${list(o.shared_patch)}. Do not touch anything other tasks in the queue own; ${reportFrom}`,
    // Read ownership (logic/conflicts.js): what the task builds on but does not change. In "warn" mode an active task
    // can be changing one of them right now, and the track should know before it relies on the old version.
    ...readsLines(o, queue),
    // A proposal may have no file list. Here and not in the template: a project keeps its own copy of the template.
    ...(list(o.owned_files) === 'none' && list(o.shared_patch) === 'none'
      ? [
          '',
          '**No files are listed for this task**, so "what you own" means what the mission names: change only that, and list the files you changed in the report. Protected paths (hooks, settings, scripts, dependency and check configs) and migrations still stop the merge: report a need for one instead of changing it.',
        ]
      : []),
    ...(excerpt.length ? ['', ...excerpt] : []),
    '',
    ...(done ? [done, ''] : []),
    ...(accept ? [accept, ''] : []),
    ...(brief.length ? [...brief, ''] : []),
    ...require('./foldParts.js').partsMissionLines(o, queue),
    // The riskiest assumption first (DR-2): only with a risk_first value or a zone hit (always on since SETTINGS-CUT-B2).
    ...riskLines(o, riskFirst),
    ...(warning ? [warning, ''] : []),
    ...(answer ? [answer, ''] : []),
    ...(typeText ? [`**For every task of the type ${o.type}:**`, typeText, ''] : []),
    String(text ?? '').trim(),
    // `queue.mjs edit <id> --bonus "…"` (instead of node -e against queue.json).
    ...(bonus ? ['', bonus] : []),
    '',
  ].join('\n');
}

module.exports = {
  externalCollisions,
  collisionText,
  trackFileWarning,
  externalId,
  externalAdd,
  externalDone,
  externalAccept,
  AUTHOR_FORMAT,
  commitAuthors,
  commitWords,
  ownCommitLines,
  missingProject,
  trackBlock,
};
