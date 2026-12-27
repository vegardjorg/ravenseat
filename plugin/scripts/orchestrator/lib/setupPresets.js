// =============================================================
// setupPresets.js: the three setup presets (B7-SETUP-PRESETS). A first setup asks many separate questions, but most
// projects fall into one of three shapes: one developer at the keyboard (solo), a team sharing the repo (team), or runs
// while the owner is away (unattended). A preset is one answer that fills existing registry keys for that shape. It adds
// no setting and stores nothing of its own: `ravenseat setup --preset <name>` writes each key through `settings set`,
// the same path (queue lock, setting-weakened log row, permissions sync) a hand change takes.
//
//   PRESETS       preset -> { about, values: [{ key, value }], next: [command or hint] }. `value` is the text
//                 `settings set` takes; { key, add } instead adds one entry to a list and keeps the rest. `next` lines are printed, never run (the CI template and `share on` explain
//                 and ask first on their own).
//   missingKeys   the preset keys with no registry row (the test pins it empty, so a renamed key fails the test).
//   planPreset    per key: old value, new value and the action: write, same (already so), weakens (skipped: it weakens
//                 a guard and the owner confirm was not given) or error (the value does not parse).
//   presetLines   the printed lines: one per key (key, old -> new), the skip line, the next commands.
//   applyPreset   runs the plan: writes nothing with dry; else calls write(key, value, { weak }) per write row.
//
// A value that weakens a guard (row.weakens, settingsView.needsConfirm: weaker than the default and than the value now)
// is written only with --i-understand --by owner, passed on to `settings set`; without it that key is skipped with one
// line and the rest is written. None of today's values weakens a guard; the rule keeps a later preset value honest.
// Also here (PUSH-AUTO-SETUP-1): the setup question "how do you push?" (pushHistory, suggestPush, pushQuestion) and the
// owner line `settings set push.mode` needs towards automatic (pushModeRefusal).
// Pure: the caller (setup.mjs, cli/settings.mjs) reads git, the configuration and queue.json and does the writing.
// Tested in: tests/orchestrator/lib/__tests__/setupPresets.test.ts and setupPush.test.ts.
// =============================================================
'use strict';

const R = require('./settingsRegistry.js');
const SV = require('./settingsView.js');
const { allowedBranch } = require('./pushGuard.js');

/** The presets. solo keeps every default, so it writes nothing. */
const PRESETS = Object.freeze({
  solo: Object.freeze({
    about: 'one developer at the keyboard: the defaults (every guard asks you in the chat)',
    values: Object.freeze([]),
    next: Object.freeze([]),
  }),
  team: Object.freeze({
    about: 'a team sharing the repo: CI is watched after a push and a batch can open a draft pull request',
    values: Object.freeze([
      Object.freeze({ key: 'push.ciWatch', value: 'github' }),
      Object.freeze({ key: 'push.pr', value: 'draft' }),
      Object.freeze({ key: 'push.allowBranches', add: 'ravenseat/batch-*' }), // the branch `ravenseat pr` pushes
    ]),
    next: Object.freeze([
      'ravenseat setup --ci   (the GitHub Actions template that runs your quick gate on every push)',
      'ravenseat share on   (keeps queue.json and the plan register in git; it explains first)',
    ]),
  }),
  unattended: Object.freeze({
    about: 'runs while you are away: guard questions queue at night instead of a dialog, and a daily cost quota',
    values: Object.freeze([
      Object.freeze({ key: 'approvals.mode', value: 'night' }),
      Object.freeze({ key: 'limits.dailyBudget', value: '20' }),
    ]),
    next: Object.freeze([
      'ravenseat settings advise   (suggests a daily quota from your own usage once there are three days of it)',
      'notify.command in queue.config.json, e.g. ["ntfy", "publish", "my-topic"]: a waiting dialog also reaches your phone',
    ]),
  }),
});

/** The preset names, in the order the setup question offers them. */
const NAMES = Object.freeze(Object.keys(PRESETS));

/** The keys a preset table names that have no registry row (empty when all exist). */
function missingKeys(presets = PRESETS, rowFor = R.rowFor) {
  const out = [];
  for (const [name, p] of Object.entries(presets)) for (const v of p.values) if (!rowFor(v.key)) out.push(`${name}: ${v.key}`);
  return out;
}

/**
 * The plan for one preset. `config` is the resolved configuration, `queue` the queue.json object (limits live there).
 * `confirmed` is true when the owner confirm (--i-understand --by owner) was given.
 * Returns { error } for an unknown preset, else { name, rows, next } with rows
 * { key, raw, old, new, action: 'write'|'same'|'weakens'|'error', weak, protects?, error? }.
 */
function planPreset(name, { config = {}, queue = {}, confirmed = false, presets = PRESETS, rowFor = R.rowFor, view = SV } = {}) {
  const p = Object.hasOwn(presets, name) ? presets[name] : null;
  if (!p) return { error: `unknown preset ${name}; use one of ${Object.keys(presets).join(', ')}` };
  const mode = config?.mode === 'lite' ? 'lite' : 'full';
  const rows = p.values.map(({ key, value: fixed, add }) => {
    const row = rowFor(key);
    if (!row) return { key, raw: fixed ?? add, old: null, new: fixed ?? add, action: 'error', weak: false, error: 'no such setting' };
    const now = view.valueOf(row, { config, queue });
    const old = view.valueText(row, now);
    if (add && now != null && !Array.isArray(now))
      return { key, raw: add, old, new: add, action: 'error', weak: false, error: `the value now is not a list; correct it in queue.config.json and add ${add}` };
    // A pattern that already covers the entry ("ravenseat/*") is enough: nothing to add.
    if (add && allowedBranch(add, now)) return { key, raw: add, old, new: old, action: 'same', weak: false };
    // An added entry goes to `settings set` alone; the row's parser puts it beside the entries now.
    const value = add ?? fixed;
    const parsed = view.parseValue(row, value, { limits: queue?.limits, now: now ?? null });
    if ('error' in parsed) return { key, raw: value, old, new: value, action: 'error', weak: false, error: parsed.error };
    const text = add ? [...(now?.length ? [old] : []), add].join(' + ') : view.valueText(row, parsed.value);
    if (JSON.stringify(now) === JSON.stringify(parsed.value)) return { key, raw: value, old, new: text, action: 'same', weak: false };
    const standard = view.standardOf(row, { config, mode, queue });
    const weak = view.needsConfirm(row, parsed.value, { now, standard }) === true;
    const protects = String(row.protects ?? '').replace(/\s+/g, ' ').trim();
    return { key, raw: value, old, new: text, action: weak && !confirmed ? 'weakens' : 'write', weak, protects };
  });
  return { name, rows, next: [...p.next] };
}

/** The printed lines of a plan: a head, one line per key, then the next commands. */
function presetLines(plan, { dry = false, cli = 'ravenseat' } = {}) {
  if (plan.error) return [plan.error];
  const lines = [`${dry ? '[DRY] ' : ''}Preset ${plan.name}: ${PRESETS[plan.name]?.about ?? ''}`.trimEnd()];
  if (!plan.rows.length) lines.push('  nothing to change: the defaults stay.');
  for (const r of plan.rows) {
    const change = `${r.key}: ${r.old} -> ${r.new}`;
    if (r.action === 'same') lines.push(`  ${r.key}: ${r.new} already (nothing to change)`);
    else if (r.action === 'error') lines.push(`  ${r.key}: skipped (${r.error})`);
    else if (r.action === 'weakens')
      lines.push(`  ${change}: skipped, it weakens a guard${r.protects ? ` (it protects against: ${r.protects})` : ''}; to write it run ${cli} setup --preset ${plan.name} --i-understand --by owner`);
    else lines.push(`  ${change}${dry ? ' (would write)' : ''}${r.weak ? ' (weakens a guard, owner confirmed)' : ''}`);
  }
  if (plan.next.length) {
    lines.push('  Next (not run; each asks first):');
    for (const n of plan.next) lines.push(`    ${n}`);
  }
  return lines;
}

/**
 * Runs a plan. With dry nothing is written. Else write(key, raw, { weak }) is called for each write row, in order;
 * it returns { ok, text }. Returns { lines, failed }: the printed lines (presetLines, then one per failed write).
 */
function applyPreset(plan, { dry = false, write, cli = 'ravenseat' } = {}) {
  const lines = presetLines(plan, { dry, cli });
  if (plan.error || dry) return { lines, failed: plan.error ? 1 : 0 };
  let failed = 0;
  for (const r of plan.rows) {
    if (r.action !== 'write') continue;
    const out = write(r.key, r.raw, { weak: r.weak });
    if (!out?.ok) {
      failed++;
      lines.push(`  ${r.key}: not written (${String(out?.text ?? 'settings set failed').trim().split('\n')[0]})`);
    }
  }
  return { lines, failed };
}

// ---- PUSH-AUTO-SETUP-1: how the user pushes (setup --push) and the owner line a mode change needs ----

const P = require('./settings/push.js');

/** The push modes in the order the question numbers them, from safest to loosest (push.mode PUSH_MODE_RANK). */
const PUSH_MODES = P.PUSH_MODE_RANK;
/** Fewer pushes than this say nothing about a habit, so they give no suggestion. */
const MIN_PUSHES = 3;
/** A median of at most this many commits per push reads as "pushes every merge". A guess (push friction report, section 5). */
const PER_MERGE_MAX = 2;
/** The newest pushes read: one git call each, and older habits say less. */
const PUSHES_READ = 30;
/** A push of more commits than this is very large. One is an exception; two or more are a habit of saving work up. */
const LARGE_PUSH = 20;

/**
 * The newest pushes of this clone and the commits each sent on top of the push before it, from the local reflog of the
 * remote base. git(args) returns the output, or null when git failed (no such ref, no repo). sizes: first parent, so a
 * merged task counts once; a push that sent nothing new is left out. Null when there is nothing to measure or one count
 * failed.
 * @returns {{ pushes: number, sizes: number[] }|null}
 */
function pushHistory({ git, remote = 'origin', base = 'main' }) {
  const text = git(['reflog', 'show', '-n', '200', '--format=%H%x09%gs', `refs/remotes/${remote}/${base}`, '--']);
  const tips = String(text ?? '').split(/\r?\n/).map((l) => l.split('\t')).filter(([, what]) => what === 'update by push').map(([sha]) => sha).slice(0, PUSHES_READ);
  if (tips.length < MIN_PUSHES) return null;
  const sizes = [];
  for (let i = 0; i + 1 < tips.length; i++) {
    const n = String(git(['rev-list', '--count', '--first-parent', `${tips[i + 1]}..${tips[i]}`, '--']) ?? '').trim();
    if (!/^\d+$/.test(n)) return null;
    if (Number(n) > 0) sizes.push(Number(n));
  }
  return sizes.length ? { pushes: tips.length, sizes } : null;
}

/** The suggested mode for a pushHistory, or null without one: { mode, why }. The median, so one huge push hides no habit. */
function suggestPush(history) {
  if (!history) return null;
  const sorted = [...history.sizes].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const why = `the last ${history.pushes} pushes from this clone typically sent ${median} commit${median === 1 ? '' : 's'} each (the median)`;
  if (median > PER_MERGE_MAX) return { mode: 'owner', why };
  const large = sorted.filter((n) => n > LARGE_PUSH);
  if (large.length > 1) return { mode: 'owner', why: `${why}, but ${large.length} of them sent more than ${LARGE_PUSH}, so you also save work up for one push` };
  return { mode: 'per-merge', why: large.length ? `${why}; one push of ${large[0]} is left out as an exception` : why };
}

/** The question as setup prints it, plain words first and the technical name on the next line; the model asks it in chat. */
function pushQuestion({ suggestion = null, remote = 'origin', base = 'main', production = false, cli = 'ravenseat' } = {}) {
  const labels = R.rowFor('push.mode').choiceLabels;
  const what = {
    owner: `${base} stays on this machine until you write "push"`,
    threshold: `${base} to ${remote}/${base} when enough tasks are merged (push.minTasks)`,
    'per-merge': `${base} to ${remote}/${base} after every merge`,
  };
  return [
    `PUSH: ask the owner once: should finished work go to your remote (${remote}) by itself?`,
    ...PUSH_MODES.flatMap((m, i) => [`  ${i + 1}. ${labels[m]}`, `     push.mode ${m}: ${what[m]}`]),
    ...(suggestion ? [`  Suggested: ${PUSH_MODES.indexOf(suggestion.mode) + 1}, because ${suggestion.why}.`] : []),
    ...(production ? [`  ${base} is also the production branch: 2 and 3 send merged work straight to production.`] : []),
    `  No answer: 1, and nothing is written. Else: ${cli} setup --push <${PUSH_MODES.join('|')}> --by owner --owner-said "<their line, word for word>"`,
  ];
}

/** Does a push.mode change go towards automatic, so that it needs the owner's line? An unknown mode now counts as owner. */
const pushModeNeedsLine = (from, to) => PUSH_MODES.indexOf(to) > Math.max(0, PUSH_MODES.indexOf(from));

/**
 * The one owner line a push.mode change towards automatic needs: it stands in for a word per push. Returns the refusal
 * text, or null when the change may be written. said: the --owner-said of this very call. It is recorded in the
 * setting-weakened row, not proven: no hook compares it with the chat (owner 26.12). Towards owner, and no change, need none.
 */
function pushModeRefusal({ from, to, by = null, said = null, cli = 'ravenseat' }) {
  if (!pushModeNeedsLine(from, to)) return null;
  if (by === 'owner' && said) return null;
  return (
    `push.mode ${to} pushes without a word from the owner each time, so the change itself needs one chat line where they ask for it. Nothing was changed. ` +
    `With their line: ${cli} settings set push.mode ${to} --by owner --owner-said "<their line, word for word>"`
  );
}

module.exports = { PRESETS, NAMES, missingKeys, planPreset, presetLines, applyPreset, PUSH_MODES, pushHistory, suggestPush, pushQuestion, pushModeNeedsLine, pushModeRefusal };
