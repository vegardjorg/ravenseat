// =============================================================
// cli/audit.mjs: `ravenseat audit`, the periodic and reproducible audit (AU-2). Everything deterministic is code here
// (0 tokens); reading code and answering checklist items stays with the review agent (AU-3, /ravenseat:review audit).
// Every rule about units, states, verdicts, findings, the diff and SARIF is in lib/auditLedger.js; this module owns the
// files and calls that module. Design: plans/ext-review-security-audit-skill-2026-12-06.md sections 3.2 to 3.6.
//
//   ravenseat audit init [<lens>] [<path>...] [--max-files N] [--max-lines N] [--exclude <glob>]... [--json]
//        a new run: `git ls-tree -r HEAD` under the scope minus non-code files (DEFAULTS.excludeExtensions: style
//        sheets, images, fonts, .md, .lock, .map) and every --exclude glob (repeatable; recorded in run.json
//        `excluded` so a re-run is comparable), files grouped by folder into parts (a folder whose whole
//        subtree fits the cap, about 40 files or 4,000 lines, is one part; a bigger folder keeps its own files and
//        splits into its subfolders), one unit per part x checklist section. Each part gets a `tree` hash of its blob
//        ids. A re-run of the same lens carries a unit whose tree and checklist items are unchanged (`carried`, listed),
//        and plans the rest again. Lens default: security (audit-checklists/<lens>.json).
//   ravenseat audit next [--n N] [--tokens T] [--unit <id>] [--run <id>] [--json]
//        hands out planned units, riskiest section first (the checklist order), and marks them in_progress. Stops
//        cleanly at the unit cap (--n, config audit.unitsPerRun, default 3) or the approximate token budget (--tokens,
//        config audit.tokenBudget, default 150000; a unit costs about 2,000 + bytes/4). The first unit is always given,
//        flagged when it alone is over the budget.
//   ravenseat audit record <file> [--run <id>] [--json]
//        the agent's answers (one JSON object, a list, or { answers: [...] }; JSON lines also read). Validated as a whole
//        first: one half answer refuses the call and nothing is written. A covered answer that is all ok/n-a after
//        fewer than audit.minSteps (default 3) agent steps, or with valid file:line evidence on fewer than half of its
//        items, is recorded as shallow (state deferred, shallow: true), never covered. A confirmed finding is also
//        appended to the finding log (findings.jsonl, caught_by review:audit, stage audit) once per fingerprint.
//   ravenseat audit resume [--shallow] [--run <id>]
//        every unit handed out but not answered goes back to planned (a session that ended); --shallow re-plans the
//        shallow units too.
//   ravenseat audit diff [<old> <new>] [--json]      by fingerprint: new, still open, fixed (only after a re-check),
//                                                     not re-checked, dismissed. Default: the latest run and its prior.
//   ravenseat audit report [--run <id>]               writes report.md: scope, checklist, coverage (partial when
//                                                     scoped, a file was left out with --exclude or a unit is not
//                                                     done), findings, shallow units.
//   ravenseat audit sarif [--run <id>] [--out <file>] writes report.sarif (SARIF 2.1.0, an export, never the store).
//
// FILES: <dataFolder>/audit/<run id>/ (gitignored with the data folder; findings never in tracked files):
//   run.json (id, lens, scope, checklist version and hash, base sha, dirty flag, prior run, parts with tree hashes,
//   status, `unchecked`: the open findings no run since has checked again (auditLedger.js openUnchecked), and `cost`
//   { tokens, usd }: optional, no command writes it yet, the board shows it when it is there), units.json (the coverage map, written only here), log.jsonl (append-only events), findings.json (one
//   record per fingerprint, sorted), report.md and report.sarif (derived). The checklist is shipped in
//   audit-checklists/<lens>.json; a project adds items in docs/queue/audit-checklists/<lens>.json, never reusing a
//   shipped id. A run refuses to go on when the merged checklist's hash changed since init (start a new run).
// Writes take a lock folder in the run folder (lib/queueLock.js), so two sessions never interleave a write.
//
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/auditFlow.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const A = require('../lib/auditLedger.js');
const FL = require('../lib/findingLog.js');
const QL = require('../lib/queueLock.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(HERE, '..', 'audit-checklists');
const PROJECT_CHECKLISTS = path.join('docs', 'queue', 'audit-checklists');

export const DEFAULTS = Object.freeze({
  lens: 'security',
  maxFiles: 40,
  maxLines: 4000,
  unitsPerRun: 3,
  tokenBudget: 150_000,
  minSteps: 3,
  unitTokens: 2000,
  // Files no audit lens reads as code (style sheets, images, fonts, docs, lock files, source maps): left out of the
  // parts, so one large style sheet never makes a part oversized or inflates the token estimate (AU-5).
  excludeExtensions: Object.freeze(['css', 'scss', 'less', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'ico', 'webp', 'woff', 'woff2', 'ttf', 'md', 'lock', 'map']),
});

/**
 * A regular expression for one --exclude glob: `*` within a segment, `**` across folders, `?` one character. A
 * pattern without a slash matches the file or folder name anywhere (`*.css`, `vendor`); one with a slash matches
 * from the repo root (`docs/**`, `plugin/x`); a matched folder takes its whole subtree.
 */
export function excludeRegex(glob) {
  const g = String(glob || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!g) throw fail('--exclude needs a glob such as "*.css" or "docs/**"');
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        i++;
        r += '(?:.*/)?';
      } else r += '.*';
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${g.includes('/') ? '^' : '(?:^|/)'}${r}(?:/.*)?$`, 'i');
}

/** Splits tracked paths into kept and excluded (by the default extension list and the --exclude globs). */
export function excludeFiles(paths, { extensions = DEFAULTS.excludeExtensions, globs = [] } = {}) {
  const ext = new Set(extensions.map((e) => String(e).toLowerCase().replace(/^\./, '')));
  const res = globs.map(excludeRegex);
  const kept = [];
  const excluded = [];
  for (const p of paths) {
    const base = p.slice(p.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    const e = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
    if ((e && ext.has(e)) || res.some((re) => re.test(p))) excluded.push(p);
    else kept.push(p);
  }
  return { kept, excluded };
}

const LENS_NAME_RE = /^[a-z][a-z0-9-]{1,30}$/;
const ITEM_ID_RE = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const CWE_RE = /^CWE-[1-9][0-9]*$/;
// A leading byte order mark (Windows editors write one; JSON.parse refuses it). Built from its code, so the source stays ASCII.
const BOM_RE = new RegExp(`^${String.fromCharCode(0xfeff)}`);
const ANSWER_KEYS = new Set(['unit', 'status', 'reviewed', 'items', 'fingerprints', 'reason', 'agent', 'steps', 'findings']);
const RECORD_STATES = ['covered', 'finding', 'blocked', 'not_applicable', 'deferred'];
/** The shape of one answer, for an error that lists what was wrong (AUDIT-UX-1). */
const ANSWER_SHAPE =
  '{ "unit": "<lens>:<part>:<SECTION>", "status": "covered|finding|blocked|not_applicable|deferred", "reviewed": ["<path>"], ' +
  '"items": { "<item id>": "ok@<file>:<line> | finding | n/a:<reason> | blocked:<what>" }, "fingerprints": ["..."], ' +
  '"findings": [<finding>], "steps": <n>, "reason": "..." (blocked, not_applicable, deferred) }; ' +
  'blockers and validation_plan only on a needs_validation finding, severity only on a confirmed one';
// Set by the CLI from the run, never taken from the agent's answer.
const CLI_FINDING_FIELDS = ['first_seen', 'last_seen', 'finding_log', 'tasks', 'baseline', 'trace_tree'];
const LOCK_WAIT_MS = 15_000;

function fail(why) {
  return new Error(`audit: ${why}`);
}

function oneLine(s, max = 300) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const iso = (now) => new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(BOM_RE, ''));
}

/** Write via a temporary file and a rename, so a reader never sees half a file. */
function writeJson(file, value) {
  writeText(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** lib/store/fileBackend.js writeText: a unique tmp name, renameWithRetry, the tmp removed on a failure (GL-3). */
function writeText(file, text) {
  require('../lib/store/fileBackend.js').writeText(file, text, { mkdir: false });
}

// ---------------------------------------------------------------- checklist

function checkItem(item, where) {
  if (!item || typeof item !== 'object') throw fail(`checklist ${where}: an item must be an object`);
  if (!ITEM_ID_RE.test(String(item.id ?? ''))) throw fail(`checklist ${where}: item id ${item.id} is not like SEC-AUTHZ-01`);
  if (!oneLine(item.text)) throw fail(`checklist ${item.id}: text is required`);
  if (!Array.isArray(item.cwe) || !item.cwe.length || !item.cwe.every((c) => CWE_RE.test(String(c)))) {
    throw fail(`checklist ${item.id}: cwe must be a non-empty list of CWE-<n>`);
  }
  if (!oneLine(item.asvs)) throw fail(`checklist ${item.id}: asvs is required`);
  return { ...item };
}

function checkSection(s, where) {
  if (!s || !/^[A-Z][A-Z0-9_]{1,31}$/.test(String(s.id ?? ''))) throw fail(`checklist ${where}: section id ${s && s.id} is not like AUTHZ`);
  if (!Array.isArray(s.items)) throw fail(`checklist ${s.id}: items must be a list`);
}

/**
 * The merged checklist of a lens: the shipped file plus the project's additions. Throws on a malformed file or a
 * project item that reuses an id. `hash` covers the version and every item's id, text, CWE and ASVS ref.
 */
export function loadChecklist({ root, lens = DEFAULTS.lens } = {}) {
  if (!LENS_NAME_RE.test(String(lens))) throw fail(`lens ${lens} must be a lowercase name such as security`);
  const shippedFile = path.join(SHIPPED, `${lens}.json`);
  if (!fs.existsSync(shippedFile)) throw fail(`no checklist for the lens ${lens} (${shippedFile})`);
  const base = readJson(shippedFile);
  const short = String(base.short ?? lens);
  if (!/^[a-z][a-z0-9]{1,11}$/.test(short)) throw fail(`checklist ${lens}: short must be 2 to 12 lowercase letters`);
  if (!/^\d+\.\d+\.\d+$/.test(String(base.version ?? ''))) throw fail(`checklist ${lens}: version must be like 1.0.0`);
  const seen = new Set();
  const sections = (Array.isArray(base.sections) ? base.sections : []).map((s, i) => {
    checkSection(s, `sections[${i}]`);
    return {
      ...s,
      items: s.items.map((it, j) => {
        const x = checkItem(it, `${s.id}.items[${j}]`);
        if (seen.has(x.id)) throw fail(`checklist ${lens}: item ${x.id} twice`);
        seen.add(x.id);
        return x;
      }),
    };
  });
  if (!sections.length) throw fail(`checklist ${lens}: no sections`);
  let project = false;
  const extraFile = root ? path.join(root, PROJECT_CHECKLISTS, `${lens}.json`) : null;
  if (extraFile && fs.existsSync(extraFile)) {
    project = true;
    const extra = readJson(extraFile);
    for (const [i, s] of (Array.isArray(extra.sections) ? extra.sections : []).entries()) {
      checkSection(s, `project sections[${i}]`);
      let target = sections.find((x) => x.id === s.id);
      if (!target) {
        target = { id: s.id, title: oneLine(s.title) || s.id, class: s.class, items: [] };
        sections.push(target);
      }
      for (const [j, it] of s.items.entries()) {
        const x = checkItem(it, `project ${s.id}.items[${j}]`);
        if (seen.has(x.id)) throw fail(`checklist ${lens}: item ${x.id} is already in the checklist; a project adds new ids only`);
        seen.add(x.id);
        target.items.push({ ...x, source: 'project' });
      }
    }
  }
  const canonical = JSON.stringify({
    version: base.version,
    sections: sections.map((s) => ({ id: s.id, items: s.items.map((it) => [it.id, it.text, it.cwe, it.asvs]) })),
  });
  return {
    lens,
    short,
    version: base.version,
    asvs_version: base.asvs_version ?? null,
    hash: crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16),
    severity_anchors: base.severity_anchors ?? null,
    sections,
    project,
  };
}

const itemIdsOf = (cl) => Object.fromEntries(cl.sections.map((s) => [s.id, s.items.map((it) => it.id)]));
const sectionIndex = (cl) => new Map(cl.sections.map((s, i) => [s.id, i]));
const rulesOf = (cl) => cl.sections.flatMap((s) => s.items.map((it) => ({ id: it.id, text: it.text, cwe: it.cwe })));

// ---------------------------------------------------------------- git and parts

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, windowsHide: true });
  if (r.error) throw fail(`git ${args[0]} could not run: ${r.error.message}`);
  if (r.status !== 0) throw fail(`git ${args[0]} failed: ${oneLine(String(r.stderr).split('\n')[0])}`);
  return r.stdout;
}

/** Lines and bytes of a working tree file (0 when it cannot be read). */
function sizeOf(root, rel) {
  try {
    const buf = fs.readFileSync(path.join(root, rel));
    let lines = 0;
    for (const b of buf) if (b === 10) lines += 1;
    if (buf.length && buf[buf.length - 1] !== 10) lines += 1;
    return { lines, bytes: buf.length };
  } catch {
    return { lines: 0, bytes: 0 };
  }
}

/**
 * Files ({ path, lines, bytes }) grouped into parts: a folder whose subtree fits maxFiles and maxLines is one part;
 * a bigger one keeps its direct files as a part (flagged oversized when they alone break the cap) and recurses.
 */
export function partition(files, { maxFiles = DEFAULTS.maxFiles, maxLines = DEFAULTS.maxLines } = {}) {
  const top = { dir: '', files: [], children: new Map() };
  for (const f of files) {
    let node = top;
    for (const seg of f.path.split('/').slice(0, -1)) {
      if (!node.children.has(seg)) node.children.set(seg, { dir: node.dir ? `${node.dir}/${seg}` : seg, files: [], children: new Map() });
      node = node.children.get(seg);
    }
    node.files.push(f);
  }
  const totals = new Map();
  const total = (n) => {
    if (totals.has(n)) return totals.get(n);
    const t = { count: n.files.length, lines: n.files.reduce((s, f) => s + f.lines, 0) };
    for (const ch of n.children.values()) {
      const c = total(ch);
      t.count += c.count;
      t.lines += c.lines;
    }
    totals.set(n, t);
    return t;
  };
  const all = (n) => [...n.files, ...[...n.children.values()].flatMap(all)];
  const make = (dir, list) => {
    const lines = list.reduce((s, f) => s + f.lines, 0);
    return {
      part: dir || '.',
      files: list.map((f) => f.path).sort(),
      lines,
      bytes: list.reduce((s, f) => s + f.bytes, 0),
      oversized: list.length > maxFiles || lines > maxLines,
    };
  };
  const out = [];
  const visit = (n) => {
    const t = total(n);
    if (t.count <= maxFiles && t.lines <= maxLines) {
      if (t.count) out.push(make(n.dir, all(n)));
      return;
    }
    if (n.files.length) out.push(make(n.dir, n.files));
    for (const k of [...n.children.keys()].sort()) visit(n.children.get(k));
  };
  visit(top);
  return out.sort((x, y) => (x.part < y.part ? -1 : x.part > y.part ? 1 : 0));
}

// ---------------------------------------------------------------- runs on disk

const auditDir = (dataDir) => path.join(dataDir, 'audit');
const runDirOf = (dataDir, id) => path.join(auditDir(dataDir), id);

function runsOf(dataDir, short) {
  const dir = auditDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  const prefix = `AU-${short.toUpperCase()}-`;
  return fs
    .readdirSync(dir)
    .filter((d) => A.isRunId(d) && d.startsWith(prefix) && fs.existsSync(path.join(dir, d, 'run.json')))
    .map((d) => readJson(path.join(dir, d, 'run.json')))
    .sort((x, y) => (x.created < y.created ? -1 : x.created > y.created ? 1 : x.id < y.id ? -1 : 1));
}

/** The findings of the run in `dir`; none when it has no file yet. */
function findingsIn(dir) {
  const file = path.join(dir, 'findings.json');
  return fs.existsSync(file) ? readJson(file) : [];
}

function loadRun(dataDir, id) {
  if (!A.isRunId(id)) throw fail(`${id} is not a run id such as AU-SEC-20261206`);
  const dir = runDirOf(dataDir, id);
  if (!fs.existsSync(path.join(dir, 'run.json'))) throw fail(`no run ${id} in ${auditDir(dataDir)}`);
  return {
    dir,
    run: readJson(path.join(dir, 'run.json')),
    units: readJson(path.join(dir, 'units.json')),
    findings: findingsIn(dir),
  };
}

/** The run named by `runId`, or the latest run of the lens. */
function resolveRun({ root, dataDir, runId, lens = DEFAULTS.lens }) {
  if (runId) return loadRun(dataDir, runId);
  const short = loadChecklist({ root, lens }).short;
  const list = runsOf(dataDir, short);
  if (!list.length) throw fail(`no ${lens} run yet: start one with audit init`);
  return loadRun(dataDir, list[list.length - 1].id);
}

function withRunLock(dir, fn) {
  const lock = path.join(dir, '.lock');
  const got = QL.acquire(lock, { waitMs: LOCK_WAIT_MS });
  if (!got.ok) throw fail(`another session is writing this run (${lock}); try again`);
  try {
    return fn();
  } finally {
    QL.release(lock, got.me);
  }
}

function appendLog(dir, events) {
  if (!events.length) return;
  fs.appendFileSync(path.join(dir, 'log.jsonl'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
}

const byFp = (a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0);

function checklistFor(root, run) {
  const cl = loadChecklist({ root, lens: run.lens });
  if (cl.hash !== run.checklist.hash) {
    throw fail(`the ${run.lens} checklist changed since ${run.id} began (hash ${run.checklist.hash} -> ${cl.hash}): start a new run with audit init`);
  }
  return cl;
}

// ---------------------------------------------------------------- init

export function auditInit({ root, dataDir, lens = DEFAULTS.lens, paths = [], exclude = [], now = Date.now(), maxFiles, maxLines, config = {} } = {}) {
  const cl = loadChecklist({ root, lens });
  const limits = {
    maxFiles: Number(maxFiles ?? config.maxFiles ?? DEFAULTS.maxFiles),
    maxLines: Number(maxLines ?? config.maxLines ?? DEFAULTS.maxLines),
  };
  if (!(limits.maxFiles >= 1) || !(limits.maxLines >= 1)) throw fail('--max-files and --max-lines must be whole numbers from 1');
  const scope = [];
  for (const p of paths) {
    if (p === '.' || p === './') continue;
    const n = A.normalizePath(p);
    if (!n) throw fail(`${p} is not a repo-relative path`);
    scope.push(n);
  }
  const base = git(root, ['rev-parse', 'HEAD']).trim();
  const tracked = A.parseLsTree(git(root, ['ls-tree', '-r', '-z', 'HEAD', '--', ...scope]));
  if (!tracked.length) throw fail(`no tracked files under ${scope.join(', ') || 'the repo'} at HEAD`);
  const globs = [...new Set(exclude.map((g) => String(g).trim()).filter(Boolean))];
  const split = excludeFiles(
    tracked.map((e) => e.path),
    { globs },
  );
  const keep = new Set(split.kept);
  const entries = tracked.filter((e) => keep.has(e.path));
  if (!entries.length) throw fail(`every tracked file under ${scope.join(', ') || 'the repo'} is excluded (${split.excluded.length} files); narrow --exclude`);
  const dirty = git(root, ['status', '--porcelain', '--untracked-files=no', '--', ...scope]).trim() !== '';
  const blob = new Map(entries.map((e) => [e.path, e.blob]));
  const parts = partition(
    entries.map((e) => ({ path: e.path, ...sizeOf(root, e.path) })),
    limits,
  );
  const partInfo = {};
  for (const p of parts) {
    partInfo[p.part] = {
      tree: A.treeHash(p.files.map((f) => ({ path: f, blob: blob.get(f) }))),
      files: p.files.length,
      lines: p.lines,
      bytes: p.bytes,
      ...(p.oversized ? { oversized: true } : {}),
    };
  }
  const itemIds = itemIdsOf(cl);
  let units = [];
  for (const s of cl.sections) {
    for (const p of parts) units.push(A.makeUnit({ lens: cl.short, section: s.id, part: p.part, files: p.files }));
  }

  // A re-run: carry what is unchanged, plan the rest again; carry the findings of carried units and every dismissal.
  const prior = runsOf(dataDir, cl.short).pop() ?? null;
  let findings = [];
  let unchecked = [];
  let carried = 0;
  if (prior) {
    const old = loadRun(dataDir, prior.id);
    const oldUnits = new Map(old.units.map((u) => [u.id, u]));
    units = units.map((u) => {
      const p = oldUnits.get(u.id);
      if (!p) return u;
      const c = A.carryUnit(p, { tree: partInfo[u.part].tree, itemIds: itemIds[u.section] });
      if (c.why !== 'unchanged') return u;
      carried += 1;
      return { ...c.unit, files: u.files };
    });
    const carriedIds = new Set(units.filter((u) => u.carried).map((u) => u.id));
    findings = old.findings.filter((f) => carriedIds.has(f.unit) || f.status !== 'open' || f.verdict === 'rejected');
    // Only the findings of the run before it: its other files are not needed, so a damaged one does not stop this run.
    const older = A.isRunId(old.run.prior) ? findingsIn(runDirOf(dataDir, old.run.prior)) : [];
    unchecked = A.openUnchecked(A.priorFindings(old.run, older), old);
  }
  A.validateUnits(units, { itemIds });

  const day = A.runId(cl.short, now);
  let id = day;
  for (let n = 2; fs.existsSync(runDirOf(dataDir, id)); n++) id = A.runId(cl.short, now, n);
  const dir = runDirOf(dataDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const run = {
    id,
    lens: cl.lens,
    short: cl.short,
    scope: scope.length ? scope : ['.'],
    partial_scope: scope.length > 0,
    checklist: { version: cl.version, hash: cl.hash, asvs_version: cl.asvs_version, project: cl.project },
    base,
    dirty,
    prior: prior ? prior.id : null,
    created: iso(now),
    status: 'open',
    limits,
    // What init left out, so a re-run is comparable: the extension list, the --exclude globs and the files.
    excluded: { extensions: [...DEFAULTS.excludeExtensions], globs, files: [...split.excluded].sort() },
    parts: partInfo,
    ...(unchecked.length ? { unchecked } : {}),
  };
  writeJson(path.join(dir, 'run.json'), run);
  writeJson(path.join(dir, 'units.json'), units);
  writeJson(path.join(dir, 'findings.json'), [...findings].sort(byFp));
  appendLog(dir, [
    { t: iso(now), run: id, event: 'run-start', base, dirty, prior: run.prior, units: units.length, carried, parts: parts.length },
  ]);
  return { run, units, carried, oversized: parts.filter((p) => p.oversized).map((p) => p.part), excluded: split.excluded.length, dir };
}

// ---------------------------------------------------------------- next

function estimate(run, unit) {
  const p = run.parts[unit.part] || { bytes: 0 };
  return DEFAULTS.unitTokens + Math.ceil(p.bytes / 4);
}

export function auditNext({ root, dataDir, runId, lens, n, tokens, only, now = Date.now(), config = {} } = {}) {
  const r = resolveRun({ root, dataDir, runId, lens });
  return withRunLock(r.dir, () => {
    const { run } = r;
    const units = readJson(path.join(r.dir, 'units.json'));
    const cl = checklistFor(root, run);
    const order = sectionIndex(cl);
    const cap = Number(n ?? config.unitsPerRun ?? DEFAULTS.unitsPerRun);
    const budget = Number(tokens ?? config.tokenBudget ?? DEFAULTS.tokenBudget);
    if (!Number.isInteger(cap) || cap < 1) throw fail('--n must be a whole number from 1');
    if (!(budget > 0)) throw fail('--tokens must be a positive number');
    const planned = units
      .filter((u) => u.state === 'planned' && (!only || u.id === only))
      .sort((x, y) => order.get(x.section) - order.get(y.section) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    if (only && !planned.length) throw fail(`${only} is not a planned unit of ${run.id}`);
    const picked = [];
    let used = 0;
    let stop = 'none-left';
    let overBudget = false;
    for (const u of planned) {
      if (picked.length >= cap) {
        stop = 'cap';
        break;
      }
      const est = estimate(run, u);
      if (picked.length && used + est > budget) {
        stop = 'budget';
        break;
      }
      if (!picked.length && est > budget) overBudget = true;
      picked.push(u);
      used += est;
    }
    const ids = new Set(picked.map((u) => u.id));
    const next = units.map((u) => (ids.has(u.id) ? { ...A.transition(u, 'in_progress'), assigned: iso(now) } : u));
    writeJson(path.join(r.dir, 'units.json'), next);
    appendLog(
      r.dir,
      picked.map((u) => ({ t: iso(now), run: run.id, event: 'unit-assigned', unit: u.id })),
    );
    const sections = new Map(cl.sections.map((s) => [s.id, s]));
    return {
      run: run.id,
      units: picked.map((u) => ({
        id: u.id,
        part: u.part,
        section: u.section,
        title: sections.get(u.section).title,
        files: u.files,
        items: sections.get(u.section).items.map((it) => ({ id: it.id, text: it.text, cwe: it.cwe, asvs: it.asvs })),
      })),
      stop,
      estTokens: used,
      overBudget,
      left: planned.length - picked.length,
    };
  });
}

// ---------------------------------------------------------------- record

/** The answers from a file's text: one object, a list, { answers: [...] }, or JSON lines. */
export function parseAnswers(text) {
  let s = String(text ?? '').replace(BOM_RE, '').trim();
  if (!s) throw fail('the answer file is empty');
  // A reviewer has no Write tool, so its answer text is saved as is: take the fenced json block out of it.
  if (!/^[[{]/.test(s)) {
    const fenced = /```json[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```/.exec(s);
    if (fenced) s = fenced[1].trim();
  }
  let v;
  try {
    v = JSON.parse(s);
  } catch {
    try {
      v = s
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
    } catch {
      throw fail('the answer file is neither JSON nor JSON lines');
    }
  }
  return normalizeAnswers(v);
}

function normalizeAnswers(v) {
  const list = Array.isArray(v) ? v : v && Array.isArray(v.answers) ? v.answers : [v];
  if (!list.length || list.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) {
    throw fail('each answer must be one JSON object per unit');
  }
  return list;
}

function lineCount(root, rel, cache) {
  if (!cache.has(rel)) cache.set(rel, sizeOf(root, rel).lines);
  return cache.get(rel);
}

/** Why a covered answer is shallow, or null. */
function shallowWhy(root, unit, steps, minSteps, cache) {
  const ids = Object.keys(unit.items || {});
  const verdicts = ids.map((id) => A.parseItemVerdict(unit.items[id]));
  if (!verdicts.every((v) => v && (v.verdict === 'ok' || v.verdict === 'n/a'))) return null;
  if (steps !== undefined && steps < minSteps) {
    return (
      `answered all ok after ${steps} agent step(s), fewer than ${minSteps}. ` +
      `What counts: at least ${minSteps} agent steps (reads, searches) for the unit, and ok@<file>:<line> inside its files on at least half of the items`
    );
  }
  const evidence = verdicts.filter(
    (v) => v.verdict === 'ok' && unit.files.includes(v.file) && v.line <= lineCount(root, v.file, cache),
  ).length;
  if (evidence * 2 < ids.length) {
    const allNa = verdicts.every((v) => v.verdict === 'n/a');
    return (
      `file:line evidence inside the unit on ${evidence} of ${ids.length} items. ` +
      `What counts: ok@<file>:<line> on a line of the unit's own files (${unit.files.slice(0, 3).join(', ')}${unit.files.length > 3 ? ', ...' : ''}) ` +
      `on at least ${Math.ceil(ids.length / 2)} of the ${ids.length} items; n/a and evidence in other files do not count` +
      (allNa ? '. Every item is n/a: if the section does not apply to these files, answer status not_applicable with the reason' : '')
    );
  }
  return null;
}

function cleanAgent(v) {
  const s = String(v ?? '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40);
  return s || undefined;
}

export function auditRecord({ root, dataDir, runId, lens, answers, now = Date.now(), flogRoot, config = {} } = {}) {
  const list = normalizeAnswers(answers);
  const r = resolveRun({ root, dataDir, runId, lens });
  return withRunLock(r.dir, () => {
    const { run } = r;
    const units = readJson(path.join(r.dir, 'units.json'));
    const findingsFile = path.join(r.dir, 'findings.json');
    const existing = fs.existsSync(findingsFile) ? readJson(findingsFile) : [];
    const cl = checklistFor(root, run);
    const itemIds = itemIdsOf(cl);
    const minSteps = Number(config.minSteps ?? DEFAULTS.minSteps);
    const priorFile = run.prior ? path.join(runDirOf(dataDir, run.prior), 'findings.json') : null;
    const priorFindings = new Map(A.priorFindings(run, priorFile && fs.existsSync(priorFile) ? readJson(priorFile) : []).map((f) => [f.fingerprint, f]));
    const byId = new Map(units.map((u) => [u.id, u]));
    const records = new Map(existing.map((f) => [f.fingerprint, f]));
    const fresh = [];
    const results = [];
    const events = [];
    const seen = new Set();
    const cache = new Map();
    const recordErrors = [];
    const shallowReasons = {};
    let unitShape = false;
    let findingShape = false;

    list.forEach((ans, i) => {
      try {
        const unknown = Object.keys(ans).find((k) => !ANSWER_KEYS.has(k));
        if (unknown) throw fail(`${unknown} is not a field of an answer (${[...ANSWER_KEYS].join(', ')})`);
        const u = byId.get(ans.unit);
        if (!u) throw fail(`unknown unit`);
        if (seen.has(u.id)) throw fail('answered twice in one file');
        seen.add(u.id);
        if (u.state !== 'in_progress') throw fail(`is ${u.state}, not in progress: hand it out with audit next first`);
        if (!RECORD_STATES.includes(ans.status)) throw fail(`status must be one of ${RECORD_STATES.join(', ')}`);
        if (ans.steps !== undefined && (!Number.isInteger(ans.steps) || ans.steps < 0)) throw fail('steps must be a whole number');
        const ids = itemIds[u.section];
        const next = { id: u.id, lens: u.lens, part: u.part, section: u.section, state: ans.status, files: u.files };
        if (ans.status === 'covered' || ans.status === 'finding') {
          next.tree = run.parts[u.part].tree;
          next.reviewed = ans.reviewed;
          next.items = ans.items;
          next.fingerprints = ans.fingerprints ?? [];
        } else {
          if (ans.items !== undefined) next.items = ans.items;
          if (ans.fingerprints !== undefined) next.fingerprints = ans.fingerprints;
        }
        if (ans.reason !== undefined) next.reason = oneLine(ans.reason);
        const agent = cleanAgent(ans.agent);
        if (agent) next.agent = agent;
        if (ans.steps !== undefined) next.steps = ans.steps;
        next.answered = iso(now);
        // Every error of this answer in one pass: the unit's shape, then each finding record.
        const answerErrors = [];
        const plain = (e) => String(e && e.message ? e.message : e).replace(/^audit( [a-z]+)?: /, '');
        try {
          A.validateUnit(next, { itemIds: ids });
        } catch (e) {
          answerErrors.push(plain(e));
          unitShape = true;
        }

        const recs = (Array.isArray(ans.findings) ? ans.findings : ans.findings === undefined ? null : 'bad') ?? [];
        if (recs === 'bad') throw fail([...answerErrors, 'findings must be a list of finding records'].join('; '));
        const makeOne = (f, j) => {
          if (!f || typeof f !== 'object' || Array.isArray(f)) throw fail(`findings[${j}] must be an object`);
          if (f.unit !== undefined && f.unit !== u.id) throw fail(`findings[${j}].unit must be ${u.id}`);
          const input = { ...f, unit: u.id };
          for (const k of CLI_FINDING_FIELDS) delete input[k];
          const before = records.get(f.fingerprint) ?? priorFindings.get(f.fingerprint);
          const rec = A.makeFinding({
            ...input,
            first_seen: before && before.first_seen ? before.first_seen : run.id,
            last_seen: run.id,
            trace_tree: run.parts[u.part].tree,
            ...(before && before.finding_log && before.verdict === 'confirmed' ? { finding_log: before.finding_log } : {}),
          });
          if (!ids.includes(rec.checklist_item)) throw fail(`findings[${j}].checklist_item ${rec.checklist_item} is not an item of ${u.section}`);
          const open = rec.status === 'open' && rec.verdict !== 'rejected';
          if (open) {
            if (next.state !== 'finding') throw fail(`findings[${j}] is an open ${rec.verdict} finding: the unit status must be finding`);
            if ((next.items || {})[rec.checklist_item] !== 'finding') throw fail(`findings[${j}]: item ${rec.checklist_item} must answer finding`);
            if (!next.fingerprints.includes(rec.fingerprint)) throw fail(`findings[${j}]: ${rec.fingerprint} is not in the unit's fingerprints`);
          }
          return rec;
        };
        const made = recs.map((f, j) => {
          try {
            return makeOne(f, j);
          } catch (e) {
            const why = plain(e);
            answerErrors.push(why.startsWith(`findings[${j}]`) ? why : `findings[${j}]: ${why}`);
            findingShape = true;
            return null;
          }
        });
        if (answerErrors.length) throw fail(answerErrors.join('; '));
        const madeFps = new Set(made.map((f) => f.fingerprint));
        if (madeFps.size !== made.length) throw fail('a fingerprint twice in one answer');
        for (const fp of next.fingerprints || []) {
          const known = madeFps.has(fp) || (records.has(fp) && records.get(fp).unit === u.id);
          if (!known) throw fail(`fingerprint ${fp} has no finding record`);
        }

        let final = next;
        if (next.state === 'covered') {
          const why = shallowWhy(root, next, ans.steps, minSteps, cache);
          if (why) {
            final = { ...next, state: 'deferred', shallow: true, reason: `shallow: ${why}` };
            A.validateUnit(final, { itemIds: ids });
          }
        }
        byId.set(u.id, final);
        for (const rec of made) {
          records.set(rec.fingerprint, rec);
          fresh.push(rec.fingerprint);
        }
        results.push({ unit: u.id, state: final.state, shallow: final.shallow === true });
        if (final.shallow) shallowReasons[u.id] = final.reason;
        events.push({
          t: iso(now),
          run: run.id,
          event: final.shallow ? 'unit-shallow' : 'unit-done',
          unit: u.id,
          status: final.state,
          ...(final.agent ? { agent: final.agent } : {}),
          ...(final.tree ? { tree: final.tree } : {}),
          ...(final.reviewed ? { reviewed: final.reviewed } : {}),
          ...(final.items ? { items: final.items } : {}),
          ...(final.fingerprints && final.fingerprints.length ? { fingerprints: final.fingerprints } : {}),
          ...(final.reason ? { reason: final.reason } : {}),
        });
      } catch (e) {
        if (/not a field of an answer|status must be|steps must be/.test(String(e.message))) unitShape = true;
        recordErrors.push(`answers[${i}] (${oneLine(ans && ans.unit, 160) || 'no unit'}): ${String(e.message).replace(/^audit: /, '')}`);
      }
    });
    if (recordErrors.length) {
      throw fail(
        [
          `record refused ${recordErrors.length} of ${list.length} answer(s). Nothing was written.`,
          ...recordErrors.map((x) => `  ${x}`),
          ...(unitShape ? [`Expected answer shape: ${ANSWER_SHAPE}`] : []),
          ...(findingShape ? [`Expected finding shape: ${A.FINDING_SHAPE}`] : []),
        ].join('\n'),
      );
    }

    const nextUnits = units.map((u) => byId.get(u.id));
    try {
      A.validateUnits(nextUnits, { itemIds });
    } catch (e) {
      throw fail(`record: ${e.message}. Nothing was written.`);
    }
    writeJson(path.join(r.dir, 'units.json'), nextUnits);
    writeJson(findingsFile, [...records.values()].sort(byFp));
    appendLog(r.dir, events);

    // The bridge: each confirmed open finding once in the finding log (stage audit), so repeats and gates see it.
    const bridged = [];
    const warnings = [];
    for (const fp of fresh) {
      const rec = records.get(fp);
      if (rec.verdict !== 'confirmed' || rec.status !== 'open' || rec.finding_log) continue;
      const last = rec.trace[rec.trace.length - 1];
      const fpPath = A.parseFingerprint(rec.fingerprint).path;
      try {
        const row = FL.append(flogRoot ?? root, {
          caught_by: 'review:audit',
          stage: 'audit',
          severity: rec.severity,
          class: rec.class || (cl.sections.find((s) => s.id === byId.get(rec.unit).section) || {}).class || '-',
          files: [fpPath],
          line: last.file === fpPath ? last.line : null,
          excerpt: `${rec.checklist_item} ${rec.cwe}: ${rec.title}`,
          ...(rec.fingerprint.length <= 120 ? { item: rec.fingerprint } : {}),
        });
        records.set(fp, { ...rec, finding_log: row.id });
        bridged.push(row.id);
      } catch (e) {
        warnings.push(`finding log: ${fp} not logged (${oneLine(e.message)})`);
      }
    }
    if (bridged.length) {
      writeJson(findingsFile, [...records.values()].sort(byFp));
      appendLog(r.dir, bridged.map((id) => ({ t: iso(now), run: run.id, event: 'finding-logged', finding_log: id })));
    }
    if (!nextUnits.some((u) => u.state === 'planned' || u.state === 'in_progress') && run.status !== 'complete') {
      writeJson(path.join(r.dir, 'run.json'), { ...run, status: 'complete', completed: iso(now) });
      appendLog(r.dir, [{ t: iso(now), run: run.id, event: 'run-end' }]);
    }
    return { run: run.id, recorded: results, shallowReasons, bridged, warnings };
  });
}

// ---------------------------------------------------------------- resume

export function auditResume({ root, dataDir, runId, lens, shallow = false, now = Date.now() } = {}) {
  const r = resolveRun({ root, dataDir, runId, lens });
  return withRunLock(r.dir, () => {
    const units = readJson(path.join(r.dir, 'units.json'));
    const reset = [];
    const next = units.map((u) => {
      if (u.state === 'in_progress' || (shallow && u.state === 'deferred' && u.shallow === true)) {
        reset.push(u.id);
        return A.transition(u, 'planned');
      }
      return u;
    });
    if (reset.length) {
      writeJson(path.join(r.dir, 'units.json'), next);
      appendLog(r.dir, reset.map((id) => ({ t: iso(now), run: r.run.id, event: 'unit-reset', unit: id })));
      if (r.run.status === 'complete') writeJson(path.join(r.dir, 'run.json'), { ...r.run, status: 'open' });
    }
    return { run: r.run.id, reset: reset.sort() };
  });
}

// ---------------------------------------------------------------- diff, report, sarif

export function auditDiff({ root, dataDir, lens, oldId, newId } = {}) {
  const after = resolveRun({ root, dataDir, runId: newId, lens });
  const priorId = oldId ?? after.run.prior;
  if (!priorId) throw fail(`${after.run.id} has no prior run to compare with`);
  const before = loadRun(dataDir, priorId);
  const findings = priorId === after.run.prior ? A.priorFindings(after.run, before.findings) : before.findings;
  const d = A.diffRuns({ units: before.units, findings }, { units: after.units, findings: after.findings });
  // `new` is a bucket of the diff (the new findings), so the run ids are `from` and `to`; `old` stays for older readers.
  return { ...d, old: before.run.id, from: before.run.id, to: after.run.id };
}

/** The text form of an auditDiff result. */
export function diffText(r) {
  return [
    `${r.from} -> ${r.to}: new ${r.counts.new}, still open ${r.counts.still_open}, fixed ${r.counts.fixed}, not re-checked ${r.counts.not_rechecked}, dismissed ${r.counts.dismissed}`,
    ...A.DIFF_BUCKETS.flatMap((b) => r[b].map((e) => `  ${b}: ${e.fingerprint}`)),
  ].join('\n');
}

const cell = (s) => oneLine(s, 200).replace(/\|/g, '\\|');

export function auditReport({ root, dataDir, runId, lens } = {}) {
  const r = resolveRun({ root, dataDir, runId, lens });
  const { run, units, findings } = r;
  const c = A.coverageOf(units);
  const complete = A.isComplete(run, units);
  const leftOut = A.leftOutOf(run) ?? ['not known'];
  const lines = [];
  lines.push(`# Audit report ${run.id} (${run.lens})`, '');
  lines.push(`- Scope: ${run.scope.join(', ')}${run.partial_scope ? ' (scoped run: partial by definition)' : ''}`);
  if (leftOut.length) lines.push(`- Left out with --exclude (partial by definition): ${leftOut.join(', ')}`);
  lines.push(`- Checklist: ${run.lens} ${run.checklist.version} (hash ${run.checklist.hash}${run.checklist.asvs_version ? `, ASVS ${run.checklist.asvs_version}` : ''})`);
  lines.push(`- Base: ${String(run.base).slice(0, 12)}${run.dirty ? ' (working tree had uncommitted changes)' : ''}; prior run: ${run.prior ?? 'none'}`);
  lines.push(
    `- Coverage: ${complete ? 'complete' : 'PARTIAL'}. ${units.length} units: covered ${c.covered} (carried ${c.carried}), finding ${c.finding}, ` +
      `shallow ${c.shallow}, blocked ${c.blocked}, deferred ${c.deferred}, not applicable ${c.not_applicable}, ` +
      `out of scope ${c.out_of_scope}, in progress ${c.in_progress}, planned ${c.planned}.`,
  );
  lines.push('- One run never claims the repo is clean: it covers only the units and checklist items above.', '');
  const open = findings.filter((f) => f.verdict !== 'rejected');
  lines.push(`## Findings (${open.length})`, '');
  if (open.length) {
    lines.push('| Severity | Verdict | Status | Item | Fingerprint | Title |', '|---|---|---|---|---|---|');
    const rank = { H: 0, M: 1, L: 2 };
    for (const f of [...open].sort((x, y) => (rank[x.severity] ?? 3) - (rank[y.severity] ?? 3) || byFp(x, y))) {
      lines.push(`| ${f.severity ?? '-'} | ${f.verdict} | ${f.status} | ${f.checklist_item} | ${cell(f.fingerprint)} | ${cell(f.title)} |`);
    }
  } else lines.push('None recorded. A clean run may have zero findings.');
  lines.push('');
  const shallowUnits = units.filter((u) => u.shallow);
  lines.push(`## Shallow units (${shallowUnits.length}): answered without enough evidence, not counted as covered`, '');
  for (const u of shallowUnits) lines.push(`- ${u.id}: ${cell(u.reason)}`);
  if (!shallowUnits.length) lines.push('None.');
  lines.push('');
  const stuck = units.filter((u) => u.state === 'blocked' || (u.state === 'deferred' && !u.shallow));
  lines.push(`## Blocked and deferred (${stuck.length})`, '');
  for (const u of stuck) lines.push(`- ${u.id} (${u.state}): ${cell(u.reason)}`);
  if (!stuck.length) lines.push('None.');
  if (run.prior) {
    try {
      const d = auditDiff({ root, dataDir, oldId: run.prior, newId: run.id });
      lines.push('', `## Diff against ${run.prior}`, '');
      lines.push(
        `new ${d.counts.new}, still open ${d.counts.still_open}, fixed ${d.counts.fixed}, not re-checked ${d.counts.not_rechecked}, dismissed ${d.counts.dismissed}`,
      );
      for (const b of A.DIFF_BUCKETS) for (const e of d[b]) lines.push(`- ${b.replace('_', ' ')}: ${cell(e.fingerprint)}`);
    } catch (e) {
      lines.push('', `Diff against ${run.prior} not made: ${oneLine(e.message)}`);
    }
  }
  const text = `${lines.join('\n')}\n`;
  const file = path.join(r.dir, 'report.md');
  withRunLock(r.dir, () => writeText(file, text));
  return { run: run.id, file, text, complete };
}

export function auditSarif({ root, dataDir, runId, lens, out } = {}) {
  const r = resolveRun({ root, dataDir, runId, lens });
  const cl = loadChecklist({ root, lens: r.run.lens });
  let diff = null;
  if (r.run.prior) {
    const before = loadRun(dataDir, r.run.prior);
    diff = A.diffRuns({ units: before.units, findings: A.priorFindings(r.run, before.findings) }, { units: r.units, findings: r.findings });
  }
  const doc = A.toSarif({ runId: r.run.id, lens: r.run.short, findings: r.findings, rules: rulesOf(cl), diff, toolVersion: r.run.checklist.version });
  const errors = A.validateSarif(doc);
  const file = out ? path.resolve(out) : path.join(r.dir, 'report.sarif');
  if (!errors.length) writeText(file, `${JSON.stringify(doc, null, 2)}\n`);
  return { run: r.run.id, file: errors.length ? null : file, doc, errors };
}

// ---------------------------------------------------------------- the command

const HELP_TEXT = [
  'Use: ravenseat audit <init|next|record|resume|diff|report|sarif> ...',
  '  init [<lens>] [<path>...] [--max-files N] [--max-lines N] [--exclude <glob>]...',
  '                                                              a new run (default lens: security; style sheets, images,',
  '                                                              fonts, .md, .lock and .map files are always left out)',
  '  next [--n N] [--tokens T] [--unit <id>]                     hand out planned units (cap and token budget)',
  '  record <file>                                               record the agent answers (whole or nothing)',
  '  resume [--shallow]                                          units handed out but not answered back to planned',
  '  diff [<old> <new>]   report   sarif [--out <file>]          compare runs, write report.md, write report.sarif',
  '  Every command but init takes --run <id> (default: the latest run of --lens) and --json.',
].join('\n');

export async function cmdAudit() {
  const C = await import('./context.mjs');
  const { a, val, positional, die } = C;
  const sub = a[1];
  const json = a.includes('--json');
  const lens = val('--lens') ?? DEFAULTS.lens;
  const config = (C.CONFIG && C.CONFIG.audit) || {};
  const base = { root: C.ROOT, dataDir: C.FOLDER, runId: val('--run'), lens, config };
  const num = (flag) => {
    const v = val(flag);
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) die(`audit: ${flag} needs a number`, 1);
    return n;
  };
  const print = (obj, text) => console.log(json ? JSON.stringify(obj, null, 2) : text);
  const withValue = ['--run', '--lens', '--n', '--tokens', '--unit', '--out', '--max-files', '--max-lines', '--exclude'];
  try {
    if (sub === 'init') {
      const args = positional(2, withValue);
      const hasLens = args.length && LENS_NAME_RE.test(args[0]) && fs.existsSync(path.join(SHIPPED, `${args[0]}.json`));
      // Only the value right after each --exclude: a scope path after it stays a scope path. A trailing --exclude or
      // one followed by another flag is a usage error, never dropped silently.
      const exclude = [];
      a.forEach((x, i) => {
        if (x !== '--exclude') return;
        const v = a[i + 1];
        if (v === undefined || String(v).startsWith('--')) die('audit init: --exclude needs a glob, e.g. --exclude "*.css" or --exclude "docs/**"', 1);
        exclude.push(v);
      });
      const r = auditInit({
        ...base,
        lens: hasLens ? args[0] : lens,
        paths: hasLens ? args.slice(1) : args,
        maxFiles: num('--max-files'),
        maxLines: num('--max-lines'),
        exclude,
      });
      print(
        { run: r.run.id, units: r.units.length, carried: r.carried, parts: Object.keys(r.run.parts).length, oversized: r.oversized, excluded: r.excluded, dir: r.dir },
        [
          `${r.run.id}: ${r.units.length} units (${Object.keys(r.run.parts).length} parts x ${r.units.length / Object.keys(r.run.parts).length} sections), carried ${r.carried}` +
            `${r.run.prior ? ` from ${r.run.prior}` : ''}; ${r.excluded} files left out (non-code or --exclude); checklist ${r.run.checklist.version}${r.run.dirty ? '; NOTE: uncommitted changes, units hash HEAD' : ''}.`,
          ...(r.oversized.length ? [`Over the part cap (one folder's own files): ${r.oversized.join(', ')}`] : []),
          `Next: ${C.CLI} audit next`,
        ].join('\n'),
      );
    } else if (sub === 'next') {
      const r = auditNext({ ...base, n: num('--n'), tokens: num('--tokens'), only: val('--unit') });
      const text = [
        `${r.run}: ${r.units.length} unit(s), about ${r.estTokens} tokens; stopped: ${r.stop}; ${r.left} planned left.${r.overBudget ? ' The unit alone is over the token budget.' : ''}`,
        ...r.units.map((u) => `- ${u.id} (${u.title}): ${u.files.length} file(s); items ${u.items.map((i) => i.id).join(', ')}`),
        r.units.length
          ? `Answer every item of each unit (ok@file:line, finding, n/a:<reason>, blocked:<what>), one JSON block per unit. The reviewer has no Write tool: it puts the block in its answer, and the main session saves that answer (the whole text or the block) as a file, then: ${C.CLI} audit record <file>`
          : `Nothing planned. ${C.CLI} audit report`,
      ].join('\n');
      print(r, text);
    } else if (sub === 'record') {
      const file = positional(2, withValue)[0];
      if (!file) die(`Use: ${C.CLI} audit record <file>`, 1);
      const r = auditRecord({ ...base, answers: parseAnswers(fs.readFileSync(file, 'utf8')), flogRoot: C.MAIN_TREE });
      print(
        r,
        [
          ...r.recorded.map((x) => `${x.unit}: ${x.shallow ? `shallow (not covered; resume --shallow re-plans it): ${r.shallowReasons[x.unit]}` : x.state}`),
          ...(r.bridged.length ? [`Finding log: ${r.bridged.join(', ')} (stage audit)`] : []),
          ...r.warnings,
        ].join('\n'),
      );
    } else if (sub === 'resume') {
      const r = auditResume({ ...base, shallow: a.includes('--shallow') });
      print(r, r.reset.length ? `${r.run}: ${r.reset.length} unit(s) back to planned. Next: ${C.CLI} audit next` : `${r.run}: nothing to resume.`);
    } else if (sub === 'diff') {
      const [oldId, newId] = positional(2, withValue);
      const r = auditDiff({ ...base, oldId, newId: newId ?? base.runId });
      print(r, diffText(r));
    } else if (sub === 'report') {
      const r = auditReport(base);
      print({ run: r.run, file: r.file, complete: r.complete }, `${r.run}: ${r.file}${r.complete ? '' : ' (partial coverage)'}`);
    } else if (sub === 'sarif') {
      const r = auditSarif({ ...base, out: val('--out') });
      if (r.errors.length) die(`audit sarif: the export is not valid SARIF 2.1.0, nothing written:\n  ${r.errors.join('\n  ')}`, 1);
      print({ run: r.run, file: r.file, results: r.doc.runs[0].results.length }, `${r.run}: ${r.file} (${r.doc.runs[0].results.length} result(s))`);
    } else {
      die(HELP_TEXT, sub && sub !== 'help' ? 1 : 0);
    }
  } catch (e) {
    die(String(e && e.message ? e.message : e), 1);
  }
}
