// =============================================================
// cli/doctorBundle.mjs: `ravenseat doctor --bundle [--out <file>] [--json]` (DX-2).
//
// One redacted diagnostics file the owner reads and attaches to a GitHub issue by hand, so a bug report carries the
// versions, the config and what failed in one go. Nothing is sent: bug reporting stays a link to GitHub issues.
//
// What goes in:
//   - versions: plugin, node, git, OS and Claude Code (the cc_version of the newest time-log row that has one);
//   - the doctor rows (name, status, message, fix), the same rows `doctor --json` prints;
//   - queue.config.json as the owner wrote it, with every string that looks like a key, a URL with credentials, an
//     e-mail or an absolute home path masked;
//   - the number of tasks per status;
//   - the last 50 time-log rows reduced to kind, event, duration, exit and model, and the call and turn counts;
//   - per user hook (HOOKS-1, <dataFolder>/hooks.log): runs, failed runs and the latency in ms.
// What never goes in: a task title, mission, prompt, remark, file name or file content. Every string also passes a scrub
// that cuts the titles and missions of the queue's tasks out (a doctor row may name a task), and, as the last step before
// the write, the secret patterns (lib/secretScan.js matchLine): a hit masks the value and names the field in one line.
//
// buildBundle and writeBundle are pure apart from the one write; cmdDoctorBundle gathers the inputs. Called from
// cli/doctor.mjs cmdDoctor after the rows are made (`--bundle`). Tested in: tests/orchestrator/lib/__tests__/doctorBundle.test.ts.
// =============================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SS = require('../lib/secretScan.js');
const { orNull } = require('../lib/smallHelpers.js');

/** The time-log rows the bundle keeps. */
export const TIME_ROWS = 50;
/** A task title or mission shorter than this is not scrubbed out of free text (a short word would cut normal text). */
const MIN_SCRUB = 8;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{1,30}:\/\/)[^\s:@/"'`]+:[^\s@/"'`]+@/gi;
// A home folder of any user on any OS: C:\Users\<name>, /Users/<name>, /home/<name>, /root.
const ANY_HOME = /(?:\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`]+|(?<![\w.])\/(?:Users|home)\/[^/\s"'`]+|(?<![\w.])\/root(?=[\\/]|$))/g;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The home folder as a pattern that matches it with either slash and any case (Windows paths come in both forms). */
function homePattern(home) {
  if (!home || home.length < 3) return null;
  const parts = String(home).split(/[\\/]+/).filter(Boolean).map(escapeRe);
  const lead = /^[\\/]/.test(home) ? '[\\\\/]+' : '';
  // ends where the name ends (no word character or - after it), so /home/me never eats the start of /home/meow, while
  // punctuation after it (. , : ; ) or a quote) still masks
  return new RegExp(`${lead}${parts.join('[\\\\/]+')}(?![\\w-])`, 'gi');
}

/**
 * The scrubber for one bundle: (text) => masked text. Masks credential URLs, e-mails, the home folder (any user's), and
 * cuts out the task texts given (titles, missions). Never throws.
 */
export function scrubber({ home = null, texts = [] } = {}) {
  const homeRe = homePattern(home);
  const cut = [...new Set(texts.filter((t) => typeof t === 'string' && t.trim().length >= MIN_SCRUB).map((t) => t.trim()))].sort(
    (p, q) => q.length - p.length,
  );
  return (value) => {
    let s = String(value);
    for (const t of cut) if (s.includes(t)) s = s.split(t).join('<task text>');
    s = s.replace(URL_CREDENTIALS, '$1<masked>@');
    s = s.replace(EMAIL, '<email>');
    if (homeRe) s = s.replace(homeRe, '<home>');
    s = s.replace(ANY_HOME, '<home>');
    return s;
  };
}

/** Every string leaf of a JSON value, scrubbed (keys stay). */
function scrubTree(value, scrub) {
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map((v) => scrubTree(v, scrub));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubTree(v, scrub)]));
  return value;
}

/**
 * The secret pass: every string leaf through the secret patterns, judged with its key (the generic rule reads a name such
 * as token or apiKey). A hit replaces the value with <masked: rule> and adds `field (rule)` to `hits`. Mutates nothing.
 */
function secretPass(value, at, hits) {
  if (typeof value === 'string') {
    // An array leaf is judged under its list's name: `apiKeys[0]` (or `keys[0][1]`) reads as `apiKeys`, since the
    // generic rule wants a quote or = right after the name and the index hid a secret in a list of keys.
    const key = (at.split('.').pop() ?? '').replace(/(?:\[\d+\])+$/, '');
    const rule = SS.matchLine(`"${key}": "${value}"`) ?? SS.matchLine(value);
    if (!rule) return value;
    hits.push({ field: at, rule });
    return `<masked: ${rule}>`;
  }
  if (Array.isArray(value)) return value.map((v, k) => secretPass(v, `${at}[${k}]`, hits));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, secretPass(v, at ? `${at}.${k}` : k, hits)]));
  return value;
}

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** One time-log row as counts and durations: no track, agent id, prompt, remark or tool names. */
function timeRow(r) {
  const event = typeof r?.event === 'string' ? r.event : null;
  return {
    kind: typeof r?.agent_type === 'string' ? r.agent_type.replace(/^.*:/, '') : null,
    event,
    duration_s: num(r?.duration_s),
    active_s: num(r?.active_s),
    exit: r?.killed ? 'killed' : event,
    model: typeof r?.model === 'string' ? r.model : null,
    calls: num(r?.toolCall),
    turns: num(r?.modelTurns),
  };
}

/**
 * The user hooks per name and event: runs, failed runs, average and highest latency (ms). No note, stderr or reason.
 * One look of a plugin writes a row per line, all with the same time: those rows are one run. A row without a time is its own.
 */
function hookStats(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const by = new Map();
  const seen = new Map(); // a run -> did it fail
  for (const r of rows) {
    if (!r || typeof r.hook !== 'string') continue;
    const key = `${r.hook}\u0000${r.event ?? ''}`;
    const x = by.get(key) ?? { hook: r.hook, event: typeof r.event === 'string' ? r.event : null, runs: 0, failed: 0, total: 0, maxMs: 0 };
    const failed = Boolean(r.result && r.result !== 'ok');
    const at = Date.parse(r.time);
    if (Number.isFinite(at)) {
      const run = `${key}\u0000${at}`;
      const before = seen.get(run);
      seen.set(run, failed || before === true);
      if (before !== undefined) {
        if (failed && !before) x.failed += 1;
        continue;
      }
    }
    const ms = num(r.ms) ?? 0;
    x.runs += 1;
    if (failed) x.failed += 1;
    x.total += ms;
    x.maxMs = Math.max(x.maxMs, ms);
    by.set(key, x);
  }
  return [...by.values()].map(({ total, ...x }) => ({ hook: x.hook, event: x.event, runs: x.runs, failed: x.failed, avgMs: Math.round(total / x.runs), maxMs: x.maxMs }));
}

/** The newest Claude Code version in the time log, or null. */
function ccVersion(rows) {
  for (let k = rows.length - 1; k >= 0; k--) if (typeof rows[k]?.cc_version === 'string' && rows[k].cc_version) return rows[k].cc_version;
  return null;
}

/**
 * The bundle from its inputs. Pure.
 * @param {{ versions?: object, checks?: object[], config?: object|null, configError?: string|null, queue?: object|null,
 *   timeRows?: object[], hookRows?: object[]|null, home?: string|null, now?: Date }} o
 * @returns {{ bundle: object, lines: string[] }} lines: one per value the secret pass masked
 */
export function buildBundle(o) {
  const tasks = Array.isArray(o.queue?.tasks) ? o.queue.tasks : [];
  const texts = tasks.flatMap((t) => [t?.title, t?.mission, t?.description, t?.remark, ...(Array.isArray(t?.owned_files) ? t.owned_files : [])]);
  const scrub = scrubber({ home: o.home ?? os.homedir(), texts });
  const timeRows = Array.isArray(o.timeRows) ? o.timeRows : [];
  const byStatus = {};
  for (const t of tasks) {
    const s = typeof t?.status === 'string' ? t.status : 'unknown';
    byStatus[s] = (byStatus[s] ?? 0) + 1;
  }
  const raw = {
    kind: 'ravenseat-diagnostics',
    schema: 1,
    created: (o.now ?? new Date()).toISOString(),
    note: 'Made by ravenseat doctor --bundle. Read it before you attach it to an issue; nothing was sent.',
    versions: { claudeCode: ccVersion(timeRows), ...(o.versions ?? {}) },
    doctor: (o.checks ?? []).map((c) => ({ name: c?.name ?? null, status: c?.status ?? null, message: c?.message ?? null, ...(c?.fix ? { fix: c.fix } : {}) })),
    config: o.config ?? { error: o.configError ?? 'no queue.config.json' },
    tasks: { total: tasks.length, byStatus },
    timeLog: { total: timeRows.length, rows: timeRows.slice(-TIME_ROWS).map(timeRow) },
    hooks: hookStats(o.hookRows),
  };
  const hits = [];
  const bundle = secretPass(scrubTree(raw, scrub), '', hits);
  bundle.masked = hits.map((h) => `${h.field} (${h.rule})`);
  return { bundle, lines: hits.map((h) => `masked ${h.field}: it matched the secret rule ${h.rule}`) };
}

/** <folder>/diagnostics-<YYYY-MM-DD>.json, or the --out file. */
export function bundleFile({ folder, out = null, now = new Date() }) {
  return path.resolve(out ?? path.join(folder, `diagnostics-${now.toISOString().slice(0, 10)}.json`));
}

/**
 * Writes the bundle and says where: { file, bytes, lines } with lines[0] the path and lines[1] the size and what to do.
 */
export function writeBundle(bundle, { folder, out = null, now = new Date() }) {
  const file = bundleFile({ folder, out, now });
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const bytes = Buffer.byteLength(text);
  const masked = Array.isArray(bundle?.masked) ? bundle.masked.length : 0;
  return {
    file,
    bytes,
    lines: [
      file,
      `(${(bytes / 1024).toFixed(1)} KB, ${masked} value(s) masked by the secret pass.) Read it, then attach it to an issue yourself: https://github.com/vegardjorg/ravenseat/issues. Nothing was sent. Claude: do not post this for the owner.`,
    ],
  };
}

/** A JSON file's value, or null: a missing or broken file is reported as such in the bundle. */
const readJson = (file) => orNull(() => JSON.parse(fs.readFileSync(file, 'utf8'))); // node-safety-ok: a file with a BOM reads as null

/** The rows of a JSONL file (the last `max`), skipping lines that do not parse. */
function readJsonl(file, max) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // error-ignored: no log yet
  }
  const out = [];
  for (const l of text.split('\n').filter(Boolean).slice(-max)) {
    try {
      out.push(JSON.parse(l));
    } catch {
      /* error-ignored: a torn line */
    }
  }
  return out;
}

/** `git --version`, or null. */
function gitVersion(execFileSync) {
  try {
    return execFileSync('git', ['--version'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null; // error-ignored: no git on PATH
  }
}

/**
 * `ravenseat doctor --bundle`: called by cmdDoctor with the rows it made. Writes the file and prints its path and size
 * (--json: { ok, path, bytes, masked }).
 * @param {object[]} checks the doctor rows
 */
export async function cmdDoctorBundle(checks) {
  const { a, FILE, FOLDER, HERE, MAIN_TREE, val } = await import('./context.mjs');
  const { readTimeLog } = await import('./tracks.mjs');
  const { execFileSync } = await import('node:child_process');
  const home = require('../lib/projectRoot.js').configHome(MAIN_TREE);
  const config = home.exists ? readJson(home.configFile) : null;
  const plugin = readJson(path.join(HERE, '..', '..', '.claude-plugin', 'plugin.json'));
  const now = new Date();
  const { bundle, lines } = buildBundle({
    versions: {
      plugin: typeof plugin?.version === 'string' ? plugin.version : null,
      node: process.version,
      git: gitVersion(execFileSync),
      os: `${os.platform()} ${os.release()} ${os.arch()}`,
    },
    checks,
    config,
    configError: home.exists ? 'queue.config.json does not parse' : 'no queue.config.json',
    queue: readJson(FILE),
    timeRows: readTimeLog(),
    hookRows: readJsonl(path.join(FOLDER, require('../lib/userHooks.js').LOG_FILE), 500),
    home: os.homedir(),
    now,
  });
  const out = writeBundle(bundle, { folder: FOLDER, out: val('--out'), now });
  if (a.includes('--json')) {
    console.log(JSON.stringify({ ok: true, path: out.file, bytes: out.bytes, masked: bundle.masked }));
    return;
  }
  for (const l of lines) console.log(l);
  for (const l of out.lines) console.log(l);
}
