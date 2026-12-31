// =============================================================
// page.mjs: what the page Team on the board knows (plugin `team`). The board runs it as a panel and keeps what it prints: one table, in
// the shape and within the limits of Ravenseat's own lib/pluginPanels.js. team.html draws it.
//
// It only reads, and only what `team status --json` says: never the shared repo, and nothing is sent.
//
// A PANEL HAS ROOM FOR 20 ROWS, so the list is dealt out over the plugin's panels: `team` has rows 1 to 20, `team-2` the next 20, and so on.
// The first row says how many rows there are, so the page can tell when some are not shown.
//
// A fault is exit 1 with one line that starts with "Error:". The board shows it, and keeps the last picture with its age.
// =============================================================
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** team.html reads the cells by their place. */
export const COLUMNS = ['Row and link', 'Title', 'Who', 'State', 'About', 'Files'];
export const ROWS_MAX = 20;
/** The most characters in a cell. */
const TEXT_MAX = 200;
/** The most bytes the board takes in one answer. */
const ANSWER_BYTES = 16 * 1024;
/** The most bytes in each cell, as JSON. WIDE is used when the panel's rows fit in one answer with it. 20 full rows of TIGHT always do. */
const WIDE = [200, 140, 50, 190, 180, 200];
const TIGHT = [130, 120, 50, 190, 140, 150];
const KIND_BYTES = 40;
const NAME_BYTES = 40;
/** Under the board's own limit of 20 s, so that the fault says what was slow. */
const WAIT_MS = 15_000;
/** Delivered tasks are shown this long, else they would fill the page. */
const DELIVERED_MS = 7 * 24 * 60 * 60_000;
/** Control, format and other characters that show as nothing, and lone surrogates. */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\s]+/gu;

const bytes = (text) => Buffer.byteLength(JSON.stringify(text)) - 2;
const fits = (text, max) => text.length <= TEXT_MAX && bytes(text) <= max;

/** Any value as one plain line that fits. "|" goes, since it stands between the facts of a cell. */
function cut(value, max) {
  const line = (typeof value === 'string' ? value : '').slice(0, 4 * TEXT_MAX).replace(UNSHOWN, ' ').replaceAll('|', '/').trim();
  if (fits(line, max)) return line;
  let text = '';
  let left = max - bytes('…');
  for (const letter of line) {
    left -= bytes(letter);
    if (left < 0 || text.length + letter.length >= TEXT_MAX) break;
    text += letter;
  }
  return `${text}…`;
}

/** Facts as "key: value | key: value". Whole ones only: a cut one could read as something else. */
function facts(pairs, max) {
  let text = '';
  for (const [key, value] of pairs) {
    if (!value) continue;
    const next = `${text}${text && ' | '}${key}: ${value}`;
    if (fits(next, max)) text = next;
  }
  return text;
}

const listOf = (v) => (Array.isArray(v) ? v : []);
const texts = (v) => listOf(v).filter((x) => typeof x === 'string' && x);
const name = (v) => cut(v, NAME_BYTES);
const yes = (v) => (v === true ? 'yes' : '');
const time = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? `${new Date(v).toISOString().slice(0, 16)}Z` : '');
/** A row of cells. State and touches come from facts, which has made them fit. */
const row = (max, kind, title, who, state, about = '', touches = '') => [cut(kind, KIND_BYTES), cut(title, max[1]), cut(who, max[2]), state, cut(about, max[4]), touches];

/** The first cell of a task with its link as the last word. A cut link leads somewhere else, so for one that does not fit it is "long". */
function withLink(start, link, max) {
  if (typeof link !== 'string' || !/^https?:\/\/\S/i.test(link)) return start;
  const whole = `${start} ${link}`;
  return fits(whole, max) && link.search(UNSHOWN) < 0 ? whole : `${start} long`;
}

/** The files, database objects and shared files, with how many did not fit. */
function touches({ files, db, shared }, max) {
  const all = [...texts(db).map((x) => ['db', x]), ...texts(shared).map((x) => ['shared', x]), ...texts(files).map((x) => ['file', x])];
  const some = all.slice(0, 20).map(([k, v]) => [k, cut(v, 100)]); // no more than 20 fit anyway
  for (;;) {
    const list = [...some, ['more', some.length < all.length ? String(all.length - some.length) : '']].filter(([, v]) => v);
    const text = facts(list, max);
    if (!some.length || text.split(' | ').length === list.length) return text;
    some.pop();
  }
}

const ORDER = ['working', 'review', 'pr', 'open', 'delivered'];
const rank = (t) => (t.mine === true ? 0 : 10) + (t.status === 'delivered' ? 20 : 0) + (ORDER.includes(t.status) ? ORDER.indexOf(t.status) : ORDER.length);

function taskRow(t, max) {
  const state = [
    ['status', cut(t.status, 20)],
    ['record', t.state === 'ok' ? '' : cut(t.state, 20)],
    ['mine', yes(t.mine)],
    ['old', yes(t.old)],
    ['since', time(t.since)],
    ['started', name(t.startedBy)],
    ['waits', name(t.waitsFor?.name)],
    ['here', t.mine === true ? cut(t.localId, 30) : ''],
  ];
  const [start, ...rest] = row(max, `task ${t.id ?? ''}`, t.title, t.responsible, facts(state, max[3]), t.description, touches(t, max[5]));
  return [withLink(start, t.link, max[0]), ...rest];
}

/** Is it delivered so long ago that it leaves the page? Not when the time is missing. */
function isPast(t, now) {
  const at = Date.parse(t.updatedAt ?? '');
  return t.status === 'delivered' && Number.isFinite(at) && now - at > DELIVERED_MS;
}

/** All rows, the most important first: what does not fit falls off the end. max: WIDE or TIGHT, which give the same rows. */
function rowsOf(s, now, max) {
  const people = listOf(s.people).filter((p) => p && typeof p === 'object');
  const tasks = listOf(s.tasks)
    .filter((t) => t && typeof t === 'object' && t.status !== 'dropped' && !isPast(t, now))
    .sort((a, b) => rank(a) - rank(b));
  // The page may not get all the rows, so the numbers go with the people and the first row.
  const count = (who) => String(tasks.filter((t) => t.state === 'ok' && (t.responsible ?? null) === who).length);
  const rows = [
    ...listOf(s.waitingOnMe).map((w) => {
      // Status names their task, the one that waits. Which task of mine it waits for is in that task's own record.
      const theirs = listOf(s.tasks).find((t) => t?.id === w?.id && t.mine !== true);
      const mine = theirs?.waitsFor?.id && listOf(s.tasks).find((t) => t?.id === theirs.waitsFor.id);
      return row(max, `waits ${w?.id ?? ''}`, mine?.title, w?.name, facts([['since', time(w?.since)]], max[3]), w?.title);
    }),
    ...listOf(s.overlaps).map((o) =>
      row(
        max,
        `overlap ${o?.with?.id ?? ''} ${o?.localId ?? o?.id ?? ''}`,
        o?.with?.title,
        o?.with?.name,
        facts([['here', cut(o?.localId ?? o?.id, 40)], ['free', yes(o?.freeAgain)], ['status', cut(o?.with?.status, 20)], ['since', time(o?.with?.since)]], max[3]),
        '',
        touches({ files: o?.files, db: o?.db }, max[5]),
      ),
    ),
    ...people.map((p) => row(max, 'person', '', p.name, facts([['me', p.name === s.me ? 'yes' : ''], ['record', p.state === 'ok' ? '' : cut(p.state, 20)], ['old', yes(p.old)], ['updated', time(p.updatedAt)], ['tasks', count(p.name)]], max[3]))),
    ...tasks.map((t) => taskRow(t, max)),
  ];
  const team = facts([['joined', s.joined === true ? 'yes' : 'no'], ['rows', String(rows.length + 1)], ['exchange', time(s.lastExchange)], ['nobody', count(null)]], max[3]);
  return [row(max, 'team', '', s.me, team, s.lastFault), ...rows];
}

/** Runs `team status --json` in the project: { code, out, err, late }. */
const askStatus = () =>
  new Promise((resolve) => {
    const index = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.mjs');
    execFile(process.execPath, [index, 'status', '--json'], { timeout: WAIT_MS, maxBuffer: 16 << 20, windowsHide: true, encoding: 'utf8' }, (e, out, err) =>
      resolve({ code: e ? (Number.isInteger(e.code) ? e.code : 1) : 0, out, err: err || (e ? e.message : ''), late: e?.killed === true && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }),
    );
  });

/** What status said, or an error that says what is wrong. */
function readStatus({ code, out, err, late }) {
  if (late) throw new Error(`team status gave no answer in ${WAIT_MS / 1000} seconds`);
  if (code !== 0) throw new Error(`team status failed: ${cut(String(err ?? '').trim().split('\n').at(-1), 150) || `exit ${code}`}`);
  if (!String(out ?? '').trim()) throw new Error('team status printed nothing');
  let s = null;
  try {
    s = JSON.parse(out);
  } catch {
    // error-ignored: said below
  }
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('team status did not print one JSON object');
  if (s.format !== 1) throw new Error('team status has another format than this page: turn the plugin off and on again');
  return s;
}

/**
 * The answer of one panel.
 * @param {string} panel `team`, or `team-2` and up for the rows after the first 20
 * @param {{ ask?: () => Promise<object>, now?: number }} [o] another way to get the status, and another time, for the tests
 */
export async function page(panel, { ask = askStatus, now = Date.now() } = {}) {
  const part = Number(/-(\d{1,2})$/.exec(panel)?.[1] ?? 1);
  const status = readStatus(await ask());
  const table = (max) => ({ kind: 'table', columns: COLUMNS, rows: rowsOf(status, now, max).slice((part - 1) * ROWS_MAX, part * ROWS_MAX) });
  const wide = table(WIDE);
  return Buffer.byteLength(JSON.stringify(wide)) <= ANSWER_BYTES ? wide : table(TIGHT);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(`${JSON.stringify(await page(process.env.RAVENSEAT_PLUGIN_PANEL ?? process.argv[2] ?? 'team'))}\n`);
  } catch (e) {
    process.stderr.write(`Error: ${e.message}\n`);
    process.exitCode = 1;
  }
}
