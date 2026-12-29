#!/usr/bin/env node
// =============================================================
// scripts/gen-config-docs.mjs: writes the settings tables in plugin/docs/queue/configuration.md from the settings
// registry (lib/settingsRegistry.js) and the defaults in the code (STANDARD in lib/queueConfig.js).
//
// Why: the tables were typed by hand, so a default that changed in the code stayed wrong in the doc. Each table sits
// between two markers, one pair per category in the public and in the internal part:
//   <!-- settings-table:public-project:start --> ... <!-- settings-table:public-project:end -->
// From the code: which rows there are, their table, the values that start the Default cell, and the Marks cell.
// From the doc, kept as it is: the order of the rows, which keys share a row, the Used for text, and a note in brackets
// after the default values. A new setting gets a row last in its table with the explanation from the registry; make the
// text longer in the doc if it needs it. A setting that is gone loses its row, and the script prints the text it took out.
// Everything outside the markers is never changed. A marker that is missing or doubled, or a line in a table that is no
// settings row, stops the script and nothing is written.
//
// Usage: node scripts/gen-config-docs.mjs           (writes configuration.md)
//        node scripts/gen-config-docs.mjs --check   (writes nothing; exit 1 and the settings that are out of step)
// Tested in tests/orchestrator/lib/__tests__/settingsRegistry.test.ts, which also runs the check on the real doc.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startedAs } from '../plugin/scripts/orchestrator/lib/projectRoot.js';

const DOC_NAME = 'plugin/docs/queue/configuration.md';
const DOC = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ...DOC_NAME.split('/'));
const COMMAND = 'node scripts/gen-config-docs.mjs';
const HEADER = ['| Key | Default | Used for | Marks |', '|---|---|---|---|'];

/** One default value in a cell, with the lite value after it when lite has another; and the values that start a cell. */
const VALUE = '`[^`]*`(?: \\(Lite mode: `[^`]*`\\))?';
const HEAD = new RegExp(`^${VALUE}(?:, ${VALUE})*`);

/**
 * STANDARD has no value on macOS for these (lib/queueConfig.js loadGuard), and two limits follow them. The doc shows the
 * value of the other systems, so on macOS what the doc says is kept and not compared.
 */
const NOT_ON_MACOS = ['loadGuard.minFreeMemoryPct', 'loadGuard.allSlotsFreeMemoryPct', 'limits.minFreeMemoryPct', 'limits.allSlotsFreeMemoryPct'];

/** JSON with a space after each comma and colon, so a long default can wrap in the table. */
function json(v) {
  if (Array.isArray(v)) return `[${v.map(json).join(', ')}]`;
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  const fields = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${json(x)}`);
  return fields.length ? `{ ${fields.join(', ')} }` : '{}';
}

/** Text for a table cell: no bare pipe, no line break. */
const cell = (s) => String(s).replace(/(?<!\\)\|/g, '\\|').replace(/\s*[\r\n]\s*/g, ' ').trim();

function valueText(key, v) {
  if (v === undefined) throw new Error(`${key}: the code has no default for it`);
  const text = typeof v === 'string' && v !== '' ? v : json(v);
  if (text.includes('`')) throw new Error(`${key}: a default with a backtick cannot be written in the table`);
  return `\`${cell(text)}\``;
}

/**
 * What the tables are made from: the settings in registry order, each with its key, table, default text, marks and
 * explanation, and the tables that must be in the doc.
 * @param {{ R: any, QC: any, SV: any, platform?: string }} code the modules settingsRegistry, queueConfig and settingsView
 */
export function modelFrom({ R, QC, SV, platform = process.platform }) {
  const byKey = new Map();
  for (const r of R.SETTINGS) {
    // STANDARD decides. The limits and the queue.json keys it lacks have the default `ravenseat settings` shows.
    const own = SV.getPath(QC.STANDARD, SV.pathOf(r.key, QC.STANDARD));
    const inMode = (mode) =>
      r.defaultByMode && Object.hasOwn(r.defaultByMode, mode) ? r.defaultByMode[mode]
        : own !== undefined ? own : SV.standardOf(r, { config: QC.STANDARD, mode });
    let value = null;
    if (platform !== 'darwin' || !NOT_ON_MACOS.includes(r.key)) {
      const [full, lite] = ['full', 'lite'].map((mode) => valueText(r.key, inMode(mode)));
      value = lite === full ? full : `${full} (Lite mode: ${lite})`;
    }
    const queue = r.store === 'queue';
    const marks = [
      r.level === 'advanced' ? 'Advanced' : !queue && 'Basic',
      r.modes.length === 1 && r.modes[0] === 'full' && 'Full mode only',
      queue && 'queue.json',
    ].filter(Boolean).join(', ');
    byKey.set(r.key, { key: r.key, table: `${R.isPublic(r.key) ? 'public' : 'internal'}-${r.category}`, value, marks, explanation: cell(r.explanation ?? '') });
  }
  return { byKey, tables: new Set([...byKey.values()].map((s) => s.table)) };
}

/**
 * The generated blocks of the doc: [{ table, start, end }], the offsets of the text between the markers. Throws when a
 * marker is missing, doubled, out of order or for no table.
 */
function blocks(text, tables) {
  const found = [...text.matchAll(/<!-- settings-table:([^\s:]+):(start|end) -->/g)];
  for (const [mark, table] of found)
    if (!tables.has(table)) throw new Error(`the marker ${mark} is for a table with no settings; take out its heading and markers`);
  const out = [...tables].map((table) => {
    const at = (kind) => {
      const mark = `<!-- settings-table:${table}:${kind} -->`;
      const hits = found.filter((m) => m[0] === mark);
      if (hits.length !== 1) throw new Error(`the marker ${mark} is ${hits.length ? 'doubled' : 'missing'}`);
      return hits[0];
    };
    const [a, b] = [at('start'), at('end')];
    return { table, start: a.index + a[0].length, end: b.index };
  });
  out.sort((a, b) => a.start - b.start);
  for (const [i, b] of out.entries())
    if (b.end < b.start || (i && b.start < out[i - 1].end)) throw new Error(`the markers of ${b.table} are out of order`);
  return out;
}

/** The rows of one block as they stand: [{ keys, values, note, text, marks }]. `values` are the default values by place. */
function readRows(block, table) {
  const out = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line.trim() || HEADER.includes(line)) continue;
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim());
    const keys = [...(cells[1] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    if (cells.length !== 6 || cells[0] || cells[5] || !keys.length)
      throw new Error(`a line in the table ${table} is no settings row with four cells: ${line.slice(0, 80)}`);
    const [, , standard, text, marks] = cells;
    const head = HEAD.exec(standard)?.[0] ?? '';
    let note = standard.slice(head.length).trim();
    // Kept whatever its shape. In brackets, so the next run reads the same values and the same note.
    if (note && !/^\(.*\)$/.test(note)) note = `(${note.replace(/^[,;]\s*/, '')})`;
    out.push({ keys, values: head.match(new RegExp(VALUE, 'g')) ?? [], note, text, marks });
  }
  return out;
}

/** The doc's rows with the offsets of their blocks. Throws when a setting has two rows. */
function readDoc(text, model) {
  const seen = new Set();
  const list = blocks(text, model.tables).map((b) => ({ ...b, rows: readRows(text.slice(b.start, b.end), b.table) }));
  for (const key of list.flatMap((b) => b.rows.flatMap((r) => r.keys))) {
    if (seen.has(key)) throw new Error(`${key}: in the tables twice`);
    seen.add(key);
  }
  return list;
}

/**
 * The doc with its tables written fresh, and the text that was taken out with a setting that is gone. Pure.
 * @returns {{ text: string, removed: string[] }}
 */
export function updated(docText, model) {
  const doc = readDoc(docText, model);
  const lines = new Map([...model.tables].map((t) => [t, []]));
  const removed = [];
  const left = new Set(model.byKey.keys());
  const add = (settings, { note = '', text = '', valueOf = () => null } = {}) => {
    const used = text || settings.map((s) => s.explanation).filter(Boolean).join(' ');
    if (!used) throw new Error(`${settings.map((s) => s.key).join(', ')}: no description, in the table or in the registry`);
    const values = settings.map((s) => s.value ?? valueOf(s.key) ?? '`null`').join(', ');
    const { table, marks } = settings[0];
    lines.get(table).push(`| ${settings.map((s) => `\`${s.key}\``).join(', ')} | ${values}${note && ` ${note}`} | ${used} | ${marks} |`);
    for (const s of settings) left.delete(s.key);
  };
  for (const row of doc.flatMap((b) => b.rows)) {
    const gone = row.keys.filter((k) => !model.byKey.has(k));
    if (gone.length) removed.push(`${gone.join(', ')}: ${row.note && `${row.note} `}${row.text}`);
    // Keys that no longer share a table and marks get a row each way, with the same text.
    const groups = new Map();
    for (const s of row.keys.map((k) => model.byKey.get(k)).filter(Boolean)) {
      const id = `${s.table} ${s.marks}`;
      groups.set(id, [...(groups.get(id) ?? []), s]);
    }
    for (const settings of groups.values()) add(settings, { ...row, valueOf: (k) => row.values[row.keys.indexOf(k)] });
  }
  for (const key of [...left]) add([model.byKey.get(key)]);

  const eol = docText.includes('\r\n') ? '\r\n' : '\n';
  let text = '';
  let from = 0;
  for (const b of doc) {
    text += docText.slice(from, b.start) + ['', '', ...HEADER, ...lines.get(b.table), '', ''].join(eol);
    from = b.end;
  }
  return { text: text + docText.slice(from), removed };
}

/** What is out of step, one line per setting that names it (empty: the tables follow the code). Throws as updated does. */
export function problems(docText, model) {
  const out = [];
  const seen = new Set();
  for (const { table, rows } of readDoc(docText, model)) {
    for (const row of rows) {
      if (!row.text) out.push(`${row.keys.join(', ')}: no description in the table`);
      for (const [i, key] of row.keys.entries()) {
        const s = model.byKey.get(key);
        seen.add(key);
        if (!s) {
          out.push(`${key}: in the table, but no setting in the registry`);
          continue;
        }
        const has = row.values[i];
        if (s.value !== null && has !== s.value) out.push(`${key}: the default is ${s.value} in the code, ${has ?? 'not given'} in the table`);
        if (table !== s.table) out.push(`${key}: belongs in the table ${s.table}, is in ${table}`);
        if (row.marks !== s.marks) out.push(`${key}: the marks are "${s.marks}" in the registry, "${row.marks}" in the table`);
      }
    }
  }
  for (const s of model.byKey.values()) {
    if (seen.has(s.key)) continue;
    out.push(`${s.key}: no row in the table ${s.table}${s.explanation ? '' : ', and no description in the registry'}`);
  }
  const same = (t) => t.replace(/\r\n/g, '\n');
  if (!out.length && same(updated(docText, model).text) !== same(docText)) out.push('the tables are not written the way the script writes them');
  return out;
}

/** The code of this repo. Fixed relative strings, so scripts/test-changed.mjs can follow them. */
function repoModel() {
  const require = createRequire(import.meta.url);
  return modelFrom({
    R: require('../plugin/scripts/orchestrator/lib/settingsRegistry.js'),
    QC: require('../plugin/scripts/orchestrator/lib/queueConfig.js'),
    SV: require('../plugin/scripts/orchestrator/lib/settingsView.js'),
  });
}

/** The command. Returns the exit code; `io` is for a test. */
export function main(argv, { fsImpl = fs, model = repoModel, say = console.log, fail = console.error } = {}) {
  try {
    const odd = argv.filter((a) => a !== '--check');
    if (odd.length) throw new Error(`unknown argument ${odd[0]}; usage: ${COMMAND} [--check]`);
    const text = fsImpl.readFileSync(DOC, 'utf8');
    const m = model();
    const list = problems(text, m);
    if (argv.includes('--check')) {
      if (list.length) fail(`${DOC_NAME} is out of step with the settings registry:\n- ${list.join('\n- ')}\nRun: ${COMMAND}`);
      else say(`${DOC_NAME}: the settings tables follow the registry (${m.byKey.size} settings).`);
      return list.length ? 1 : 0;
    }
    const next = updated(text, m);
    if (next.text === text) {
      say(`${DOC_NAME} was already up to date.`);
      return 0;
    }
    fsImpl.writeFileSync(DOC, next.text);
    say([`${DOC_NAME}: the settings tables are written. What changed:`, ...list.map((l) => `- ${l}`), ...next.removed.map((l) => `- text taken out with ${l}`)].join('\n'));
    return 0;
  } catch (e) {
    fail(`gen-config-docs: ${e.message}. Nothing was written.`);
    return 1;
  }
}

if (startedAs(import.meta.url)) process.exitCode = main(process.argv.slice(2));
