// =============================================================
// cli/xreview.mjs: `ravenseat xreview`, a neutral change package for a review the owner runs by hand, and the way its
// findings come back in a fixed form (XR-1).
//
//   ravenseat xreview pack <id> [--out <dir>] [--max-bytes <n>]
//        writes <dir>/<id>-<sha12>.md (default <dataFolder>/xreview/): the track branch's diff against the base, bound
//        to the tip sha, without files under privatePaths, masked, capped; the locked criteria and a report excerpt;
//        the fixed answer format last (lib/xreview.js packText). Recorded on the task (`xreview.packs`).
//   ravenseat xreview import <id> --source <name> <file>
//        reads the answer (JSON lines or the markdown table) against the newest package's sha; one half row refuses the
//        call with one line per bad row and writes nothing (the XR-2 rule, lib/findingSources.js external); otherwise
//        appends review:external:<name> rows with stage review and that sha. The task records the run without the name.
//   ravenseat xreview list [<id>] [--json] [--fix-file <file>]
//        per task the packages and imports (source, date, sha, H/M/L) and the owner's verdict per finding. --fix-file
//        (with an id) writes the findings not judged false-positive or duplicate as plain file:line lines, with nothing
//        about where they came from, for `ravenseat resume <id> --reason fix --findings-file <file>`.
//   ravenseat xreview judge <F-id> accepted|false-positive|duplicate
//        the owner's verdict on an imported finding, a follow-up row in the finding log (lib/findingLog.js setVerdict).
//
// pack, import and judge refuse inside a track worktree: the package and the finding log are the owner's. list only
// reads. Friction note: all of it is manual, nothing runs on its own and nothing costs tokens, so there is no setting
// (a switch would turn off a command nobody runs unasked).
//
// Used by: queue.mjs (dispatch). Tested in: __tests__/xreviewFlow.test.ts, lib/__tests__/xreview.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, branchFor, CLI, CONFIG, die, edit, FOLDER, git, positional, read, require, val } from './context.mjs';
import { gitLarge, trackReport } from './tracks.mjs';
import { trackBranchHere } from './taskEdit.mjs';

const XR = require('./lib/xreview.js');
const FLOG = require('./lib/findingLog.js');

/** The owner's commands refuse inside a track worktree (as `finding log`, cli/finding.mjs). */
function refuseInTrack(what) {
  const branch = trackBranchHere();
  if (branch) die(`${what} cannot run from inside a track worktree (branch ${branch}); the owner runs it.`);
}

/** The task, or a refusal. */
function taskOf(id) {
  const o = (read().tasks ?? []).find((x) => x.id === id);
  if (!o) die(`Unknown task ${id}.`);
  return o;
}

/** Adds one entry to the task's xreview record (packs or imports). */
function record(id, kind, entry) {
  edit((queue) => {
    const t = (queue.tasks ?? []).find((x) => x.id === id);
    if (!t) return;
    t.xreview = { packs: [], imports: [], ...(t.xreview ?? {}) };
    t.xreview[kind] = [...(t.xreview[kind] ?? []), entry];
  });
}

/** `xreview pack <id> [--out <dir>] [--max-bytes <n>]`. */
function pack() {
  const id = positional(2, ['--out', '--max-bytes'])[0];
  if (!id) die(`Use: ${CLI} xreview pack <id> [--out <dir>] [--max-bytes <n>]`);
  const o = taskOf(id);
  const branch = o.branch ?? branchFor(id);
  const sha = git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]);
  if (!sha) die(`Branch ${branch} does not exist, so there is nothing to package.`);
  const diff = gitLarge(['diff', '--no-renames', `${BASE}...${sha}`]);
  if (diff == null) die(`git could not make the diff ${BASE}...${branch}.`);
  // The report as the track left it: the newest track-result.md in the task's scratchpad.
  const found = trackReport(o, [val('--scratchpad'), process.env.QUEUE_SCRATCHPAD, o.scratchpad].filter(Boolean));
  const reportFile = found.report?.path && fs.existsSync(found.report.path) ? found.report.path : null;
  // Agent text and code go through the shared redaction in lib/xreview.js packText (forStore).
  const p = XR.packText({
    id,
    sha,
    diff,
    acceptance: o.acceptance ?? null,
    doneWhen: o.done_when ?? null,
    report: reportFile ? fs.readFileSync(reportFile, 'utf8') : null,
    config: CONFIG,
    maxBytes: val('--max-bytes') ?? XR.DIFF_MAX_BYTES,
    forStore: require('./lib/storeText.js').forStore,
  });
  const dir = path.resolve(val('--out') ?? path.join(FOLDER, 'xreview'));
  const file = path.join(dir, `${id}-${sha.slice(0, 12)}.md`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, p.text);
  record(id, 'packs', { sha, time: new Date().toISOString(), bytes: Buffer.byteLength(p.text) });
  console.log(`Package for ${id} at ${sha.slice(0, 12)}: ${file}`);
  if (p.left) console.log(`${p.left} file(s) under privatePaths left out.`);
  if (p.cut) console.log('The diff was cut at the byte cap (--max-bytes raises it).');
  if (p.withheld) console.log('WARNING: the redaction failed, so the diff is withheld in the package.');
  console.log(`Bring the answer back with: ${CLI} xreview import ${id} --source <name> <file>`);
}

/** `xreview import <id> --source <name> <file>`. */
function importCmd() {
  const [id, file] = positional(2, ['--source']);
  const name = String(val('--source') ?? '').replace(/^external:/, '');
  if (!id || !file || !name) die(`Use: ${CLI} xreview import <id> --source <name> <file>`);
  if (!XR.NAME.test(name)) die('--source takes a short name: lower case letters, digits and dashes, at most 40.');
  const o = taskOf(id);
  const last = (o.xreview?.packs ?? []).at(-1);
  if (!last?.sha) die(`${id} has no package yet: make one with ${CLI} xreview pack ${id}, and import the answer to it.`);
  let text;
  try {
    text = fs.readFileSync(path.resolve(file), 'utf8');
  } catch (e) {
    die(`Cannot read ${file} (${e?.code ?? e?.message ?? e}).`);
  }
  const parsed = XR.parseFindings(text, { name, sha: last.sha, task: id });
  if (parsed.errors.length) {
    for (const e of parsed.errors) console.log(`REJECTED ${e}`);
    die(`Nothing written: ${parsed.errors.length} row(s) are not whole. Fix them and run the import again.`);
  }
  const ids = parsed.inputs.map((x) => FLOG.append(null, x).id);
  const catchable = Object.fromEntries(ids.map((x, i) => [x, parsed.catchable[i]]).filter(([, c]) => c));
  // The task gets the run (sha, time, ids), never the source name: that stays in the owner's finding log.
  record(id, 'imports', { sha: last.sha, time: new Date().toISOString(), ids, ...(Object.keys(catchable).length ? { catchable } : {}) });
  console.log(
    ids.length
      ? `${ids.length} finding(s) for ${id} at ${last.sha.slice(0, 12)}: ${ids.join(', ')}. Judge each with ${CLI} xreview judge <F-id> accepted|false-positive|duplicate.`
      : `No findings for ${id} at ${last.sha.slice(0, 12)}; the run is recorded.`,
  );
}

/** `xreview list [<id>] [--json] [--fix-file <file>]`. */
function list() {
  const id = positional(2, ['--fix-file'])[0];
  const tasks = (read().tasks ?? []).filter((o) => (id ? o.id === id : o.xreview));
  if (id && !tasks.length) die(`Unknown task ${id}.`);
  const rows = FLOG.read(null, { includeArchive: true }).rows;
  const data = XR.runs(tasks, rows);
  const fix = val('--fix-file');
  if (fix) {
    if (!id) die(`--fix-file needs a task: ${CLI} xreview list <id> --fix-file <file>`);
    const keep = new Set(data[0].findings.filter((f) => !['false-positive', 'duplicate'].includes(f.verdict)).map((f) => f.id));
    const lines = XR.plainLines(rows.filter((r) => keep.has(r.id)));
    fs.writeFileSync(path.resolve(fix), `${['# Findings to fix', '', ...(lines.length ? lines : ['(none)'])].join('\n')}\n`);
    console.log(`${lines.length} finding(s) in ${fix}: ${CLI} resume ${id} --reason fix --findings-file ${fix}`);
    return;
  }
  if (a.includes('--json')) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (!data.length) {
    console.log(`No packages yet (${CLI} xreview pack <id>).`);
    return;
  }
  for (const t of data) {
    console.log(`${t.task}: ${t.packs.length} package(s), ${t.imports.length} import(s)`);
    for (const p of t.packs) console.log(`  pack    ${p.time}  ${String(p.sha).slice(0, 12)}`);
    for (const i of t.imports)
      console.log(`  import  ${i.time}  ${String(i.sha).slice(0, 12)}  ${i.source ?? '?'}  H ${i.severity.H}, M ${i.severity.M}, L ${i.severity.L}`);
    for (const f of t.findings)
      console.log(`    ${f.id.padEnd(7)} ${f.severity} ${(f.verdict ?? 'open').padEnd(14)} ${f.file ?? '-'}${f.line ? `:${f.line}` : ''} ${f.excerpt}`);
  }
}

/** `xreview judge <F-id> accepted|false-positive|duplicate`. */
function judge() {
  const [fid, verdict] = positional(2, []);
  if (!fid || !FLOG.VERDICTS.includes(verdict)) die(`Use: ${CLI} xreview judge <F-id> ${FLOG.VERDICTS.join('|')}`);
  const row = FLOG.read(null, { includeArchive: true }).rows.find((r) => r.id === fid);
  if (!row) die(`Unknown finding ${fid}.`);
  if (!XR.sourceOf(row)) die(`${fid} was not imported with ${CLI} xreview import; judge only those.`);
  FLOG.setVerdict(null, fid, verdict);
  console.log(`${fid}: ${verdict}.`);
}

/** `ravenseat xreview` (the usage is at the top of queue.mjs). */
export function cmdXreview() {
  const sub = a[1];
  if (['pack', 'import', 'judge'].includes(sub)) refuseInTrack(`${CLI} xreview ${sub}`);
  if (sub === 'pack') return pack();
  if (sub === 'import') return importCmd();
  if (sub === 'list') return list();
  if (sub === 'judge') return judge();
  die(`Use: ${CLI} xreview pack|import|list|judge (${CLI} help xreview).`);
}
