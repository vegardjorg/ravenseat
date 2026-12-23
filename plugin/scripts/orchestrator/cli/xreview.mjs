// =============================================================
// cli/xreview.mjs: `ravenseat xreview`, a neutral change package for a review the owner runs by hand, and the way its
// findings come back in a fixed form (XR-1), and the adversarial review of the base branch (ADV-REVIEW-1).
//
//   ravenseat xreview pack <id> [--out <dir>] [--max-bytes <n>] [--scratchpad <dir>]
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
//   ravenseat xreview judge <F-id> accepted|false-positive|duplicate [--reason "<why>"]
//        the verdict on an imported finding or one from an adversarial review, a follow-up row in the finding log
//        (lib/findingLog.js setVerdict). --reason goes with the two that reject it, and is kept as its outcome `left`.
//   ravenseat xreview list --sources [--json]
//        per review source: H/M findings, unique, overlap with other sources, false positives and duplicates from the
//        verdicts, and the time and cost entered by hand (lib/xreview.js sourceStats). For the owner only.
//   ravenseat xreview cost <source> --minutes N [--usd X]
//        appends the owner's time (and money) for a run to <dataFolder>/xreview/costs.jsonl, never to the queue.
//
// The adversarial review of the base branch (ADV-REVIEW-1; cli/advReview.mjs, rules in lib/advReview.js):
//   ravenseat xreview now [--agents <a>[,<b>]] [--from <commit>]
//        starts one at once with claude, codex or antigravity, one or two of them. With adversarialReview.enabled off,
//        --agents is required. --from: the commit it starts after (default the last reviewed one).
//   ravenseat xreview status
//        the count of commits, the running review and the last result. Only reads.
//   ravenseat xreview run <id> <agent>
//        the background process of an agent outside this session; the review starts it, not for people.
//
// pack, import, judge, cost, now and run refuse inside a track worktree: the packages, the finding log and the review
// are the main session's. list and status only read. Friction note: pack, import, list, judge and cost are manual and
// cost no tokens, so they have no setting. The adversarial review costs agent runs: `now` runs only when typed, and what
// starts by itself is off until adversarialReview.enabled is on.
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

/** `xreview pack <id> [--out <dir>] [--max-bytes <n>] [--scratchpad <dir>]`. */
function pack() {
  // Every flag that takes a value is named here, so its value is never read as the id (`--scratchpad <dir> <id>`).
  const id = positional(2, ['--out', '--max-bytes', '--scratchpad'])[0];
  if (!id) die(`Use: ${CLI} xreview pack <id> [--out <dir>] [--max-bytes <n>] [--scratchpad <dir>]`);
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

/** The owner's hand-entered time and cost per source (data folder, never the queue, so no agent reads it). */
const costFile = () => path.join(FOLDER, 'xreview', 'costs.jsonl');

function readCosts() {
  try {
    return fs
      .readFileSync(costFile(), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null; // a broken line is skipped, the rest still counts
        }
      })
      .filter(Boolean);
  } catch {
    return []; // no costs entered yet
  }
}

/** `xreview cost <source> --minutes N [--usd X]`: the owner's time (and money) for one review run, appended. */
function cost() {
  const name = String(positional(2, ['--minutes', '--usd'])[0] ?? '').replace(/^external:/, '');
  const minutes = Number(val('--minutes'));
  const usdRaw = val('--usd');
  const usd = usdRaw == null ? null : Number(usdRaw);
  if (!name || !XR.NAME.test(name)) die(`Use: ${CLI} xreview cost <source> --minutes <n> [--usd <x>] (a short name: lower case letters, digits and dashes).`);
  if (!Number.isFinite(minutes) || minutes <= 0) die('--minutes takes a number over 0.');
  if (usd != null && !(Number.isFinite(usd) && usd >= 0)) die('--usd takes a number of 0 or more.');
  fs.mkdirSync(path.dirname(costFile()), { recursive: true });
  fs.appendFileSync(costFile(), `${JSON.stringify({ source: name, minutes, usd, time: new Date().toISOString() })}\n`);
  console.log(`${name}: ${minutes} min${usd != null ? `, $${usd.toFixed(2)}` : ''} recorded.`);
}

/** `xreview list --sources [--json]`: the statistics per source, for the owner only. */
function listSources() {
  const stats = XR.sourceStats(FLOG.read(null, { includeArchive: true }).rows, readCosts());
  if (a.includes('--json')) {
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  if (!stats.length) {
    console.log('No review findings yet.');
    return;
  }
  for (const s of stats) {
    const spent = s.minutes == null ? 'no time entered' : `${s.minutes} min${s.usd != null ? `, $${s.usd.toFixed(2)}` : ''}`;
    console.log(
      `${s.source.padEnd(22)} H/M ${s.hm}: unique ${s.unique}, overlap ${s.overlap}, false-positive ${s.falsePositive}, duplicate ${s.duplicate}  (${spent})`,
    );
  }
  console.log(`Overlap: the same file and class within ${XR.NEAR_LINES} lines from another source. Time: ${CLI} xreview cost <source> --minutes <n>.`);
}

/** `xreview list [<id>] [--json] [--fix-file <file>]`. */
function list() {
  if (a.includes('--sources')) return listSources();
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

/** The value of a flag, undefined without the flag; a flag with no value is refused. */
function valueOf(flag) {
  const v = val(flag);
  if (a.includes(flag) && (!String(v ?? '').trim() || v.startsWith('--'))) die(`${flag} needs a value.`);
  return v;
}

/** `xreview judge <F-id> accepted|false-positive|duplicate [--reason "<why>"]`. */
function judge() {
  const [fid, verdict] = positional(2, ['--reason']);
  if (!fid || !FLOG.VERDICTS.includes(verdict)) die(`Use: ${CLI} xreview judge <F-id> ${FLOG.VERDICTS.join('|')} [--reason "<why>"]`);
  const reason = valueOf('--reason');
  if (reason && verdict === 'accepted') die('--reason goes with false-positive and duplicate; an accepted finding becomes a task.');
  const row = FLOG.read(null, { includeArchive: true }).rows.find((r) => r.id === fid);
  if (!row) die(`Unknown finding ${fid}.`);
  if (!XR.sourceOf(row)) die(`${fid} is not from ${CLI} xreview import or an adversarial review; judge only those.`);
  // The reason first: one that cannot be stored throws before the verdict is written.
  if (reason) FLOG.setOutcome(null, fid, 'left', reason);
  FLOG.setVerdict(null, fid, verdict);
  console.log(`${fid}: ${verdict}.`);
}

/** `ravenseat xreview` (the usage is at the top of queue.mjs). */
export async function cmdXreview() {
  const sub = a[1];
  if (['pack', 'import', 'judge', 'cost', 'now', 'run'].includes(sub)) refuseInTrack(`${CLI} xreview ${sub}`);
  if (['now', 'status', 'run'].includes(sub)) {
    const AV = await import('./advReview.mjs'); // only here: it brings the pulse's modules
    if (sub === 'now') return AV.xreviewNow({ agents: valueOf('--agents'), from: valueOf('--from') });
    if (sub === 'status') return AV.xreviewStatus();
    return AV.xreviewRun(...positional(2));
  }
  if (sub === 'pack') return pack();
  if (sub === 'import') return importCmd();
  if (sub === 'list') return list();
  if (sub === 'judge') return judge();
  if (sub === 'cost') return cost();
  die(`Use: ${CLI} xreview pack|import|list|judge|cost|now|status (${CLI} help xreview).`);
}
