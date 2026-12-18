// =============================================================
// setupPresets.js: the three setup presets (B7-SETUP-PRESETS). A first setup asks many separate questions, but most
// projects fall into one of three shapes: one developer at the keyboard (solo), a team sharing the repo (team), or runs
// while the owner is away (unattended). A preset is one answer that fills existing registry keys for that shape. It adds
// no setting and stores nothing of its own: `ravenseat setup --preset <name>` writes each key through `settings set`,
// the same path (queue lock, setting-weakened log row, permissions sync) a hand change takes.
//
//   PRESETS       preset -> { about, values: [{ key, value }], next: [command or hint] }. `value` is the text
//                 `settings set` takes. `next` lines are printed, never run (the CI template and `share on` explain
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
// Pure: the caller (setup.mjs) reads the configuration and queue.json and does the writing.
// Tested in: tests/orchestrator/lib/__tests__/setupPresets.test.ts.
// =============================================================
'use strict';

const R = require('./settingsRegistry.js');
const SV = require('./settingsView.js');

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
  const rows = p.values.map(({ key, value }) => {
    const row = rowFor(key);
    if (!row) return { key, raw: value, old: null, new: value, action: 'error', weak: false, error: 'no such setting' };
    const now = view.valueOf(row, { config, queue });
    const old = view.valueText(row, now);
    const parsed = view.parseValue(row, value, { limits: queue?.limits });
    if ('error' in parsed) return { key, raw: value, old, new: value, action: 'error', weak: false, error: parsed.error };
    const text = view.valueText(row, parsed.value);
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

module.exports = { PRESETS, NAMES, missingKeys, planPreset, presetLines, applyPreset };
