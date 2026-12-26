// =============================================================
// cli/external.mjs: `ravenseat external`, the work outside the queue.
//
// external scans the base branch for changes made outside the queue (and accept/add/done for them). Read-only except
// for add, done and accept, which change the queue under its lock.
//
// Why a module of its own (PICK-GATEWAY-2): it lived in cli/cloud.mjs, whose collect step starts `queue.mjs receive`
// (a test-pick edge to cli/merge.mjs), so every file that names the word 'external' picked the merge tests too.
// The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch; cli/cloud.mjs re-exports cmdExternal until that line points here).
// Tested in: lib/__tests__/queueExternal.test.ts.
// =============================================================

import { a, BASE, cut, die, edit, G, gitRead, L, positional, PREFIX, read, REMOTE, require, val, values, WIDTH } from './context.mjs';

// ---- queue.mjs external: scanning (read-only) ---------------------------------------------------------------------
function externalWindow(queue) {
  if (a.includes('--all')) {
    const times = queue.tasks
      .filter((o) => !L.isExternalRow(o) && L.COLLISION_STATUSES.includes(o.status))
      .map((o) => require('./lib/logic/batch.js').workAddedAt(o, queue.tasks))
      .filter(Number.isFinite);
    const ms = times.length ? Math.min(...times) : Date.now() - 86_400_000;
    return {
      window: { since: new Date(ms).toISOString() },
      text: 'since the oldest task in progress was added',
    };
  }
  const s = val('--since');
  if (s) {
    const m = /^(\d+)\s*([hd])$/i.exec(s);
    if (m) {
      const ms = Number(m[1]) * (m[2].toLowerCase() === 'h' ? 3_600_000 : 86_400_000);
      return { window: { since: new Date(Date.now() - ms).toISOString() }, text: `last ${s}` };
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(s) && Number.isFinite(Date.parse(s)))
      return { window: { since: new Date(Date.parse(s)).toISOString() }, text: `since ${s}` };
    return { window: { from: s }, text: `${s}..${BASE}` };
  }
  if (gitRead(['rev-parse', '-q', '--verify', `refs/remotes/${REMOTE}/${BASE}`]) != null)
    return {
      window: { from: `${REMOTE}/${BASE}` },
      text: `not pushed (${REMOTE}/${BASE}..${BASE})`,
    };
  // IN-12 #2: a new repo with no remote at all is normal, not a lookup that failed.
  return {
    window: { since: new Date(Date.now() - 86_400_000).toISOString() },
    text: G.hasRemote(gitRead, REMOTE) ? `last 24 h (could not find ${REMOTE}/${BASE})` : 'last 24 h (no remote yet)',
  };
}
function externalScan() {
  const queue = read();
  // --id <id>: only that one task, with the window from when it was added (the same check start/pick/trackFile do).
  const onlyId = val('--id');
  if (onlyId) {
    const o = queue.tasks.find((x) => x.id === onlyId);
    if (!o) die(`Unknown task ${onlyId}`);
    const v = G.externalForTasks(gitRead, [{ ...o, status: 'waiting' }], { all: queue.tasks }).get(onlyId);
    for (const f of v.error) console.log(`WARNING: ${f}`);
    console.log(
      `${onlyId} (${o.status}), added ${o.added_at ?? '?'}: ${v.collisions.length} collision(s), ` +
        `${v.mentioned.length} commit(s) outside the queue that mention the id.`,
    );
    for (const k of v.collisions) console.log(`  ${L.collisionText(k, { withId: false })}`);
    for (const c of v.mentioned)
      console.log(
        `  mentioned in ${c.summary} "${c.subject}"${o.status === 'waiting' ? ` -> completed? ravenseat external accept ${onlyId} ${c.summary}` : ''}`,
      );
    if (!v.collisions.length && !v.mentioned.length)
      console.log('  Nothing outside the queue affects it.');
    return;
  }
  const { window, text } = externalWindow(queue);
  const b = G.externalImage(gitRead, queue, { window });
  if (a.includes('--json')) {
    // Without the message texts (long); subject, files and source are enough.
    const without = (c) => ({
      ...c,
      message: undefined,
      side: (c.side ?? []).map((s) => ({ sha: s.sha, subject: s.subject, source: s.source })),
    });
    console.log(
      JSON.stringify(
        { window: text, ...b, commits: b.commits.map(without), externalOnes: b.externalOnes.map(without) },
        null,
        2,
      ),
    );
    return;
  }
  const max = Number(val('--max') ?? 20) || 20;
  const date = (d) =>
    String(d ?? '')
      .slice(0, 16)
      .replace('T', ' ');
  const fileText = (files, n = 6) =>
    files.length
      ? `${files.slice(0, n).join(', ')}${files.length > n ? ` (+${files.length - n})` : ''}`
      : '(no files)';
  const out = [`Work outside the queue (window: ${text}):`];
  for (const f of b.error) out.push(`WARNING: ${f}`);

  // (a) Commits on baseBranch that do not come from the queue.
  const countOf = (k) => b.commits.filter((c) => c.source === k).length;
  out.push('');
  out.push(
    `(a) Commits on ${BASE} that do not come from the queue: ${b.externalOnes.length} ` +
      `(of ${b.commits.length} on the first-parent line; ${countOf('queue')} from the queue, ${countOf('orchestrator')} from the orchestrator)`,
  );
  const perSha = new Map();
  for (const s of b.consistency) perSha.set(s.sha, [...(perSha.get(s.sha) ?? []), s]);
  for (const c of b.externalOnes.slice(0, max)) {
    out.push(`  ${c.summary}  ${date(c.date)}  ${cut(c.subject, WIDTH - 30)}`);
    out.push(`            files: ${cut(fileText(c.files), WIDTH - 19)}`);
    const side = (c.side ?? []).filter((s) => s.source === 'external');
    if (side.length) out.push(`            merge that brings in ${side.length} commit(s) outside the queue`);
    const mentions = perSha.get(c.sha) ?? [];
    if (mentions.length)
      out.push(`            mentions: ${mentions.map((s) => `${s.id} (${s.status})`).join(', ')}`);
  }
  if (b.externalOnes.length > max) out.push(`  ... and ${b.externalOnes.length - max} older (--max N)`);
  if (b.baseline) out.push(`  ${b.baseline} commit(s) from before the queue was set up count as the baseline, not as external work`);

  // (b) Branches and worktrees outside the queue branches.
  out.push('');
  out.push(
    `(b) Branches and worktrees outside ${PREFIX}* with commits that are not in ${BASE}: ${b.branches.length}`,
  );
  for (const g of b.branches) {
    out.push(
      `  ${g.name}  ${g.count == null ? 'commits not counted' : `${g.count} commit(s)`}${g.last ? `, last ${date(g.last)}` : ''}${g.worktree ? `  worktree ${g.worktree}` : ''}`,
    );
    out.push(`            files: ${cut(fileText(g.files), WIDTH - 19)}`);
  }

  // (c) Uncommitted in the main tree.
  const theTrack = b.uncommitted.filter((u) => !u.untracked);
  const untracked = b.uncommitted.filter((u) => u.untracked);
  out.push('');
  out.push(
    `(c) Uncommitted in the main tree: ${theTrack.length} changed, ${untracked.length} untracked${untracked.length && !a.includes('--untracked') ? ' (--untracked shows them)' : ''}`,
  );
  for (const u of [...theTrack, ...(a.includes('--untracked') ? untracked : [])].slice(0, 40))
    out.push(`  ${u.xy.trim().padEnd(2)} ${u.path}`);

  // Registered outside the queue, and tasks without a project or feature.
  out.push('');
  out.push(`Registered outside the queue (external add): ${b.registered.length || 'none'}`);
  for (const o of b.registered)
    out.push(
      cut(
        `  ${o.id}  "${o.external_name}"  ${[...(o.owned_files ?? []), ...(o.owner_db ?? [])].join(', ')}${o.branch ? `  branch ${o.branch}` : ''}`,
        WIDTH,
      ),
    );
  const { withoutProject, withoutFeature } = b.missing;
  // Tasks added without a project or feature (e.g. by another session without /add-to-queue).
  const idText = (ids) => `${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ' ...' : ''}`;
  const missing = [
    withoutProject.length ? `without project ${withoutProject.length} (${idText(withoutProject)})` : null,
    withoutFeature.length ? `without feature ${withoutFeature.length} (${idText(withoutFeature)})` : null,
  ].filter(Boolean);
  if (missing.length) {
    out.push(cut(`Tasks in progress ${missing.join('; ')}.`, WIDTH));
    out.push('  Fix with ravenseat edit-many --file <json> ([{ "id", "project", "feature" }]).');
  }

  // Collisions and consistency.
  out.push('');
  out.push(
    `Collisions with the owned files (running, picked, in review, pending): ${b.collisions.length}`,
  );
  for (const k of b.collisions.slice(0, 30))
    out.push(
      cut(`  ${L.collisionText(k).replace(`${k.id}: `, `${k.id} (${k.status}): `)}`, WIDTH),
    );
  if (b.collisions.length > 30) out.push(`  ... and ${b.collisions.length - 30} more (--json)`);
  const proposed = b.consistency.filter((s) => s.proposed);
  if (proposed.length) {
    out.push('');
    out.push(
      'Consistency: external commits mention pending tasks. Are they completed? Accept only after looking at the commit:',
    );
    for (const s of proposed) out.push(cut(`  ${s.proposed}   "${s.subject}"`, WIDTH));
  }
  console.log(out.join('\n'));
}

/** `ravenseat external` (the usage is at the top of queue.mjs). */
export function cmdExternal() {
  // ---- Work outside the queue ----
  const under = a[1] && !a[1].startsWith('--') ? a[1] : null;
  if (!under) externalScan();
  else if (under === 'add') {
    const name = val('--name');
    const r = edit((queue) => {
      const s = L.externalAdd(queue, {
        name,
        files: values('--files'),
        db: values('--db'),
        branch: val('--branch') ?? null,
      });
      if (s.error) die(s.error);
      return s;
    });
    const owner = [...r.row.owned_files, ...r.row.owner_db].join(', ');
    console.log(
      `${r.new ? 'Registered' : 'Updated'} ${r.row.id} ("${r.row.external_name}"${r.row.branch ? `, branch ${r.row.branch}` : ''}): ` +
        `owns ${owner}. The queue starts nothing that collides until: ravenseat external done "${r.row.external_name}"`,
    );
    for (const x of r.warnings) console.log(`WARNING: ${x}`);
  } else if (under === 'done') {
    const [name] = positional(2);
    const r = edit((queue) => {
      const s = L.externalDone(queue, name);
      if (s.error) die(s.error);
      return s;
    });
    console.log(
      `${r.row.id} ("${r.row.external_name}"): done. The files are free for the queue again. If the work is committed on ${BASE}, ` +
        'ravenseat external shows whether it mentions pending tasks.',
    );
  } else if (under === 'accept') {
    const [id, ref] = positional(2);
    if (!id || !ref) die('external accept <id> <sha>');
    const full = String(gitRead(['rev-parse', '-q', '--verify', `${ref}^{commit}`]) ?? '').trim();
    if (!full) die(`Could not find commit ${ref}.`);
    // Only what is on baseBranch can count as completed (a branch outside the queue is not delivered yet).
    if (gitRead(['merge-base', '--is-ancestor', full, BASE]) == null)
      die(`${ref} is not on ${BASE} (merge it first, or wait).`);
    const message = gitRead(['log', '-1', '--format=%B', full]) ?? '';
    const mentioned = L.mentionedIds(message, [id]).length > 0;
    const r = edit((queue) => {
      const s = L.externalAccept(queue, id, full, { mentioned });
      if (s.error) die(s.error);
      return s;
    });
    console.log(
      `${id}: done (completed outside the queue in ${full.slice(0, 8)})` +
        `${r.qa ? ' · label visual: now in the owner QA list (ravenseat qa)' : ''}` +
        `${mentioned ? '' : ' · NB: the commit message does not mention the id (noted in the remark)'}`,
    );
  } else {
    die(
      'external [--since ...] [--all] | external accept <id> <sha> | external add --name "<session>" --files <...> [--branch <g>] | ' +
        'external done "<name>"',
    );
  }
}
