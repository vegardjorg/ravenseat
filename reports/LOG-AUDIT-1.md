# LOG-AUDIT-1: what Ravenseat logs, what it costs, and how to keep it small

Investigation, 16.12.2026, on this machine's data folder (`C:\prosjekter\claude-cowie-qeue\scripts\.queue`, 41 MB on disk) at
main `448a816e`. Nothing was changed, deleted or rotated. Every number is marked **M** (measured, with the command) or
**E** (estimated, with the basis). The timings come from a machine that was running other queue tracks at the same
time, so they are noisy. Each one is the median of 5 runs, and both samples are given.

**Units (fix round 2): decimal everywhere, KB = 1,000 bytes and MB = 1,000,000 bytes.** File sizes come from byte
counts (`ls -la`). The scripts below print KiB (`bytes / 1024`); every figure taken from them (event kinds, growth per
day, the changelog and queue.json composition, the rollup) was converted to decimal in fix round 2 (×1.024 for KB,
×1.049 for MB) and rounded. Folder sizes marked **on disk** are `du -sh` disk usage (binary units, 4 KB clusters) and
only give an order of magnitude.

**Owner answers (16.12, recorded in the decision log, owner mark om-825fbd931b0f):** Q1: one `history.keepDays` row
(default 90, `none` = keep forever) replaces `history.rotateTimeLog`, net 0 rows. Q2: `changelog-archive.jsonl` rows are
never deleted; keep all, compacted and split by month. Sections 0, 3, 4 and 6 follow these answers.

Measurement scripts (read only; the readers that write a sidecar ran on copies in the scratchpad), all under
`C:\Users\vegar\AppData\Local\Temp\claude\s\480938015085\scratchpad\LOG-AUDIT-1\`:
- `logstats.mjs <dataFolder>`: rows, first and last time, KB/day and rows/day, and the top kinds by bytes for every `*.jsonl`
- `events.mjs <times.jsonl>`: every time log event kind with its rows and KB
- `clstats.mjs <changelog-archive.jsonl>`: which changelog actions and fields hold the bytes
- `rollup.mjs <times.jsonl>`: the bytes a rollup would keep (the last `done` row per agent, the last `session` row per session and hour)
- `queuecomp.mjs <queue.json>`: bytes per top-level key and per task status
- `unregistered.mjs <orchDir> <dataFolder>`: the data folder entries `lib/store/families.js classify` does not know
- `timing.mjs <orchDir> <dataFolder> <scratch>/data`: the hot-path readers, 5 runs each, median
- sizes: `ls -la`, `du -sh` and `find -printf` on the data folder

## 0. The five findings that matter most

1. **The hot quota read parses 9.2 MB per pulse, and only an index makes it cheap (restated in fix rounds 1 and 2).**
   The pulse quota line, run fill and schedule each read 8 days of the time log, which is the current file (5.8 MB) plus
   the archive `times-2026-12.jsonl` (3.4 MB), and run `usageEvents`: 157-216 ms (**M** timing.mjs). The archive is
   **read for real, not for nothing**: it holds 5,881 rows (2.2 MB) from 08.12 14:27 to 11.12 10:04 inside the 8-day
   window, 1,215 of them `done` rows (**M**: `node window.mjs times-2026-12.jsonl 8`, at 16.12 ≈15:20; the review counted
   5,516 rows from 09.12 for a 7-day window, the same conclusion). A read of the current file only (5.8 MB, 77-111 ms in
   section 2) would drop about 3 days of quota usage, so those figures are not a fix and not a saving. The real fix is a usage index (LOG-USAGE-IDX-1, task 1
   below) that reads only new bytes.
   A smaller side issue: the CATCH-UP rotation (lib/timeLogArchive.js:15-23) named the archive after its mtime month,
   December, although its rows end on 11.12. That makes `endMs` 1 Jan 2027 (timeLogArchive.js:229 keeps archives with
   `endMs + 7 d >= from`). With a correct end (11.12 + the 7-day margin = 18.12) an 8-day read would still need the
   archive until about 26.12, and a 7-day read until about 25.12 (**E**: 18.12 + window). So the misnaming costs reads only
   in a short window at each month end where a catch-up happened, and LOG-ARCH-END-1's gain is small. There is no
   `times.jsonl.pulse.idx` on disk (**M** `ls`). With a correct end it would be missing as well while the window reaches
   into the archive, so the missing file is expected and does not prove the misnaming.
2. **`changelog-archive.jsonl` is the largest file (14.2 MB) and grows 3.4 MB/day. No code reads it, but it is the only
   record of queue changes older than the last 20** (**M**: logstats; the writer is cli/context.mjs:553. lib/logic/edit.js:468
   sends users to it, and families.js:120 says "kept for later measurement"). One row averages 8.9 KB, because the
   `review-item` rows store the whole `review_items` array before and after each change: **8.5 MB of the 14.2 MB (60 %)**
   (582 rows, whole-row bytes, **M** `node clstats.mjs changelog-archive.jsonl` at 16.12 ≈15:20, printed as 8.1 MiB and
   converted; this is the one figure used in this report. A rerun at ≈17:40 gives 612 rows, 8,600 KB of 14.6 MB, 59 %).
   It has no cap and no rotation. **Owner answer Q2: no row is ever deleted; keep all, compacted and split by month.**
3. **The `session` rows are 42 % of the time log** (2.5 MB of 5.8 MB over 5.2 days, 770 rows/day, **M** events.mjs). The
   status line writes one every 10 min or $0.50 per session (lib/eventRows.js:222-224, statusline.mjs:169). The rows are
   cumulative, so keeping the last row per session and hour keeps every total: on the current file that cuts 3,976 rows
   to 122, and the whole file from 5,786 KB to 3,025 KB (−48 %, **M** rollup.mjs).
4. **Every guard hook parses the whole `queue.json` (1.7 MB): 17-25 ms per Bash, Read or Write call** (**M** timing E). This is
   the most frequent read. 197 KB of it is the `question` map, where 189 entries are resolved, and 112 KB is 20 changelog
   entries (**M** queuecomp). It is not a log, but it grows with the same history.
5. **24 kinds of data folder entries are not in the families register** (**M** unregistered.mjs, 54 entries), among them
   all the newer logs (cleanup-log, gate-budget-runs, test-file-times, ci-*.md, merge-batch-gates-*.log). Two orphans have
   no writer at all (cost-guard-log.jsonl, costGuard.json), and a third has none that we could find (arch-1.json).

## 1. Inventory

Size and dates **M** (`ls -la`, logstats, `find -printf`). Growth = size / (last − first row time) for logs; for folders,
files and bytes since the oldest file. Read frequency: **hook** = every hook call of that kind, **pulse** = every pulse
check, **cmd** = on that command, **demand** = a report or board view.

### 1a. Append-only logs (data folder)

| File | Writer | Readers (frequency) | Size | Growth/day | Keep today |
|---|---|---|---|---|---|
| `changelog-archive.jsonl` | cli/context.mjs:553 (each queue write that drops changelog entries past 20, lib/logic/edit.js:229) | **none in code**; lib/logic/edit.js:468 sends users to it (the only record of changes past the last 20) | 14.2 MB, 1,588 rows | **3.4 MB**, 370 rows (M) | none; owner Q2: keep all, never delete |
| `times.jsonl` | hook-time.mjs (start/done), statusline.mjs:169 (session), lib/timeLogRows.js appendRows (gate, load, guard, ...) via timeLogArchive.appendText | pulseCheck.mjs:586 quota (pulse, 8 d), pulseCheck.mjs:1649 pulseLog (pulse), run.mjs:631 fill (cmd, 8 d), schedule.mjs:41 (cmd, 8 d), hook-time.mjs:119/128 (hook SubagentStop), cost.mjs (demand, mostly whole), queue-board statistics.mjs:128 (board refresh, whole), tracks.mjs:232 (cmd), receive.mjs:397, merge.mjs:452 (30 d), doctor.mjs:1063/1090 | 5.77 MB, 11,671 rows since 11.12 | **1.14 MB**, 2,261 rows (M) | monthly archive (lib/timeLogArchive.js), never deleted |
| `times-2026-12.jsonl` | rotation (timeLogArchive.js) | the same readers, through `readText` | 3.39 MB, 8,935 rows, 31.10-11.12 | (archive) | never deleted |
| `findings.jsonl` | lib/findingLog.js:573/594 (rotate monthly) | statistics.mjs:209 (board), finding list (cmd), lastid sidecar (each append) | 1.56 MB, 2,184 rows | 141 KB, 198 rows (M) | monthly archive, never deleted |
| `cleanup-log.jsonl` | cli/cleanupSweep.mjs:509-516 | none in code (a person reads it) | 515 KB | 172 KB (M); 86 % are `run-keys` rows | cut to 2,000 rows past 1 MB |
| `test-file-times.jsonl` | scripts/test-runs.mjs:300 | scripts/test-changed.mjs:221/294 (each `test-changed`, i.e. each quick gate) | 507 KB, **15 rows, 33.8 KB each** | 165 KB (M) | newest 30 rows (≈1 MB, E: 30 × 33.8 KB) |
| `test-runs.jsonl` | scripts/test-runs.mjs:67 | merge.mjs:433, gates.mjs:1998 (cmd) | 406 KB | 15 KB (M) | cut to 1,000 lines past 512 KB |
| `gate-budget-runs.jsonl` | lib/gateBudget.js:210 (gates.mjs) | gateBudget history (each gate run) | 36 KB | 9 KB (M) | **none** (≈3.4 MB/year, E: 9.2 KB × 365) |
| `auto-transitions.log.jsonl` | lib/autonomyLog.js:90 | autonomyLog.js:76/127 (pulse, when autonomy is on), cli/autonomy.mjs | not on disk yet | n/a | 2 MB, then renamed to `.1` (one older file) |
| `stall-idle-ok.log.jsonl` | cli/idleOk.mjs, lib/stallFingerprint.js:27 | stallFingerprint (pulse) | not on disk yet | low (one row per `idle-ok`, E) | **none** |
| `cost-guard-log.jsonl` | **no writer** (orphan) | none | 2.5 KB, last row 10.12 | 0 | none |

### 1b. Sidecars, documents and caches that grow with history

| File | Writer | Readers | Size | Growth | Keep today |
|---|---|---|---|---|---|
| `queue.json` + `.prev` | cli/context.mjs write (each queue change) | every command; guard hooks via lib/hookQueueRead.js (each Bash/Read/Write call) | 1.70 MB × 2 | follows the open and recent tasks | done tasks are archived after `history.archiveDoneAfterDays` (1 here) |
| `snapshots/` | lib/stateSnapshots.js | restore | 6.2 MB, 4 files | bounded | tiers |
| `queue-archive.json` + `.prev` | lib/queueArchive.js (the whole file is rewritten when a task moves) | QA.load / withArchive: plan, schedule, view, cost, decide, run, tidy (cmd) | 4.27 MB × 2, 654 tasks | ≈6.5 KB per archived task (E: 4.27 MB / 654) | **none** |
| `times.jsonl.starts.idx` | lib/store/logBackend.js:227 | hook-time.mjs:119 (SubagentStop) | 164 KB | bounded (8 days of starts) | 8 days |
| `findings.jsonl.lastid.idx` | logBackend.js:211 | findingLog (each append) | 109 B | bounded | n/a |
| `owner-log.json` | lib/ownerLog.js | queue writes | 80 KB | slow | none |
| `plans.json` + `.prev` | cli/context.mjs | plan commands | 271 KB × 2 | slow | none |
| `gate-evidence.json` | lib/gateEvidence.js | gates, receive, merge | 187 KB | bounded by the open tasks (E) | own pruning |
| `claim-cache.json` | lib/logic/conflicts.js | claim readers (hooks and commands) | 168 KB | bounded (cache) | cache |
| `handover-ongoing.md` + `handover-archive/` | lib/queueHandover.js | handover read | 59 KB + 136 KB | monthly | monthly archive |
| `inspection.json`, `conflict-predict.json`, `checks-report.json` | inspection, conflict predict, checks | pulse / cmd | 100 KB, 101 KB, 67 KB | bounded (rewritten) | rewritten |

### 1c. Folders and per-run files

Folder sizes here and in 1b (`snapshots/`, `handover-archive/`) and in section 5 (`missions/`) are **on disk** (`du -sh`,
see Units); `runs/` also gives its content bytes.

| Entry | Writer | Size, files, oldest | Keep today |
|---|---|---|---|
| `runs/` | lib/waitMode.js, pulse auto-batch (pulseCheck.mjs:954) | 1,285 files, 0.6 MB content but 5.2 MB on disk (4 KB clusters), from 06.12 | 12 h sweep (cleanupSweep.mjs:229); **5 `eff0a-*` files from 06.12 are never swept** (the name does not match RUN_NAME, cleanupSweep.mjs:66) |
| `mission/` | cli/context.mjs:251, cli/batch.mjs:92 | 159 files, 996 KB, from 07.12 (≈110 KB/day, E) | **none** |
| `missions/` (legacy name) | no writer found (`git grep` on the folder name) | 83 files, 346 KB, from 07.11 | none |
| `gate-logs/` | gates.mjs | 58 files, 1.6 MB | lib/gateLogKeep.js: 20 runs, 7 days |
| `merge-batch-gates-<n>.log` (+ `.stdout.log`) | cli/merge.mjs:718 | 12 files, 2.0 MB | overwritten per gate number (bounded by the batch size) |
| `ci-<sha7>.md` | cli/ciWatch.mjs:274 | 19 files, 150 KB, from 05.12 | **none** (≈1.5 files/day, E) |
| `merge-state-<id>.json` | lib/mergeLock.js | 21 files, 12 KB, from 07.12 | `ravenseat tidy` (lib/tidy.js:455, done or cancelled tasks) |
| `silent-snapshots/` | lib/silentSnapshot.js | 21 files, 210 KB | newest 20 |
| `audit/`, `setup-base/`, `owner-said-spent/`, `gate-evidence.d/` | cli/audit.mjs, setup.mjs, lib/approvalAsk.js:1383, gate evidence | 117 KB, 980 KB, 15 files, 26 KB | audit: none; setup-base: by design; spent: none (small) |
| `processes/`, `receive-claims/`, `dialog-waits/`, `.journal/` | their owners | a few files | removed by their owners |

### 1d. Outside the data folder

- **The session scratchpad** (Claude Code's, per session). Ravenseat writes: `prompt-*.md` 293 files 6.3 MB, `track-result.md` 284 files
  1.7 MB, `context-pack.md` 254 files 1.0 MB, `gates.log` 281 files 0.6 MB, `merge*.log` 196 files 0.6 MB, `judgement.json`
  82 files 0.3 MB. That is ≈10.6 MB and ≈1,400 files since 12.12, ≈2.6 MB/day (**M** `find -maxdepth 2`, E for the rate).
  The whole scratchpad is 508 MB (**M** `du -sh`). Most of that is the agents' own files (tar copies of 12-21 MB each,
  `rows.json` 36 MB), not Ravenseat's. The sweep never deletes there, by design (cleanupSweep.mjs:389-401).
- **`.ravenseat/guards.json`** (git-tracked): 47 KB. A register, not a log.
- **The user's home**: Ravenseat writes nothing there. The `os.homedir()` references only read paths (doctor, instructionSize,
  permissionRules; `git grep`).

## 2. Hot paths: the top 5 by cost

Command: `node timing.mjs <orchDir> <dataFolder> <scratch>/data` (5 runs each, median). Two samples, about 10 min apart, while other tracks ran.

| # | Reader | When | Bytes read | Median ms (sample 1 / 2) | Frequency (E) |
|---|---|---|---|---|---|
| 1 | Quota line, `readText(8 d) + readRows + usageEvents` (pulseCheck.mjs:586; also run.mjs:631, schedule.mjs:41) | every pulse, fill, schedule | 9.17 MB (the archive holds 2.2 MB of in-window rows, finding 1) | **216 / 157** | pulse every few minutes while the queue runs |
| 1b | pulseLog `timeLogRowsFrom` → fallback `readText(from)` (pulseCheck.mjs:1649, 1553) | every pulse | 9.17 MB | ≈ row 5 (the same read with a window; not timed apart) | same; together with #1, ≈2 × 9 MB per pulse |
| 2 | queue.json parse in the guard hooks (lib/hookQueueRead.js) and every command | every Bash/PowerShell/Monitor, Read, Write/Edit call | 1.70 MB | **17 / 25** | hundreds to thousands per day (E) |
| 3 | hook-time SubagentStop: `LB.byId(AGENT_STARTS)` (hook-time.mjs:119) | each agent stop | 164 KB sidecar + new bytes | **1.3 / 13.8** warm; **1,611 ms** on a rebuild (first run, sidecar not trusted) | each agent; ≈300/day (E: 1,537 start rows / 5.2 d) |
| 3b | the same, fallback scan `readText(7 d)` (hook-time.mjs:128) | when the index has no entry | 9.17 MB | 73 / 86 | rare |
| 4 | `queue-archive.json` load (QA.load, withArchive) | plan, schedule, view, cost, decide, run, tidy | 4.27 MB | **38 / 65** | per command |
| 5 | Whole time log `readText() + readRows` (cost.mjs, queue-board statistics.mjs:128, queue-takeover.mjs:123/227, doctor.mjs:1090) | board refresh, cost, takeover | 9.17 MB, growing with every archive | **108 / 133** | board refresh and on demand |

Other readers, for comparison (median, sample 1 / 2): findings full parse 43 / 16 ms (1.56 MB); test-file-times parse
48 / 6 ms (507 KB, each `test-changed`); claim-cache 1.0 / 1.6 ms; plans.json 1.5 / 2.7 ms; owner-log 0.6 / 0.7 ms;
inspection.json 43 / 0.7 ms (noise in sample 1); conflict-predict 17 / 0.8 ms; findings lastid sidecar 141 / 4 ms (the
first runs rebuilt the sidecar of the copy); `LB.last(times.jsonl, 500)` tail read 39 / 14 ms.

What a fix would give (**M**, same script). Fix rounds 1 and 2: the "current file only" row (A2, 5.8 MB, 111 / 77 ms) is
**not** a valid fix and not a saving to count. It drops the 2.2 MB of in-window rows the archive still holds (finding 1), and it is kept here only as a lower bound
for a plain file read. Parsing only the last day still parses the whole file first (78 / 70 ms). So the gain needs an index
(LOG-USAGE-IDX-1) or a tail read (row O, 14-39 ms for 500 rows), not a filter and not a skipped archive.

## 3. Policy per family

Rule of thumb: keep the raw rows for as long as a person debugs with them; before raw rows go, fold them into a rollup
that keeps every total the reports and the calibration use; split by month so the hot readers touch only the current
file; give each hot reader an index or a bounded tail read.

| Family | Keep raw | Roll up before delete (must survive) | Split | Cheaper hot read |
|---|---|---|---|---|
| time log `session` rows | current month raw; in an archive, thin to the last row per session and hour | the last cumulative row per session and hour (usd, tokens), **plus every `trigger: 'end'` row**. The consumers: cli/cost.mjs:599 (orchestrator session ids), the main-session cost in lib/costMeasures.js (eventStatistics orchestration overhead, "main sessions from the status line"), and lib/trackActivity.js:212 (sessions that ended, `trigger === 'end'`). No code outside lib/eventRows.js reads `five_hour_pct` or `seven_day_pct` (**M** `Grep`), so they are not calibration inputs today | monthly (exists) | a usage index (below) |
| time log `done` rows | keepDays (default 90) | the last cumulative row per agent (cost per task and day, tokens per model, turns, cache expiry). Already 1.2 rows per agent, so the rollup is close to raw | monthly | a usage sidecar `times.jsonl.usage.idx`: per agent the highest cumulative values, plus the usage events of the last 8 days. Pulse, fill and schedule read new bytes only, as AGENT_STARTS does |
| time log `gate`, `ciWatch`, `flakyGate`, `gateLayer` | keepDays | per day and gate kind: runs, red, median and p90 duration, flaky ids. gateHealth, flakyObserved and inspection read "every gate row across the archives" (lib/gateHealth.js:7), so they need this rollup or must accept a window | monthly | gate reuse already reads by sha |
| time log `start`, `decision`, `fixRound`, `triage`, `guard-*`, `load` | keepDays | `decision`: keep all (small, 74 KB / 5 d; calibration and the follow rate). `start`: the agent → track map (cost.mjs:720 reads all for trackOf), folded into the agent rollup. Guard and load rows: counts per day and rule | monthly | n/a |
| `changelog-archive.jsonl` | **all, for ever (owner answer Q2)**; never covered by keepDays (it is the only record of queue changes past the last 20; lib/logic/edit.js:468 sends users there) | n/a (nothing is deleted). Store a **delta** for array fields (added and removed items, not before and after), est. −50 to −80 % (E: 8.5 MB of the 14.2 MB are `review-item` rows that repeat the whole array, **M** clstats) | monthly through `logBackend.append({ rotate: 'monthly' })` | n/a (no code reader) |
| `findings.jsonl` | keepDays × 2 (findings feed recurring-failure inspection) | per signature: first and last seen, count, last task (what inspection and stats use) | monthly (exists) | lastid sidecar (exists) |
| `cleanup-log.jsonl` | as now (2,000 rows) | none | n/a | n/a; drop the `run-keys` rows to one summary row per sweep (86 % of the bytes) |
| `test-file-times.jsonl` | newest 10 runs, not 30 | per file the median of the kept runs (what test-changed reads) | n/a | store per-file medians in one small JSON, rewritten per run, instead of 34 KB rows |
| `test-runs.jsonl`, `gate-budget-runs.jsonl` | test-runs as now; gate-budget-runs newest 1,000 rows (add the same cut as test-runs) | none (history() uses recent rows) | n/a | n/a |
| `auto-transitions.log.jsonl`, `stall-idle-ok.log.jsonl` | autonomy as now (2 MB + `.1`); idle-ok newest 500 rows (E: enough for fingerprint lookups) | none | n/a | n/a |
| `queue-archive.json` | all tasks (they are the history) | n/a | per month (`queue-archive-YYYY-MM.json`), so a task move rewrites one month, not 4.3 MB + `.prev`. **A file-format change: owner** | an id → month index for `lookup` |
| `queue.json` (hook read) | n/a | n/a | move resolved questions to the archive (197 KB). **A data model change: owner** | a small hook view sidecar (ids, statuses, branches, owned files) keyed by queue.json's mtime and size, like `queue-counts.json`. The guard hooks parse it instead of 1.7 MB |
| `mission/` | until the task is archived + keepDays | none (the archived task keeps its fields) | n/a | n/a |
| `ci-<sha>.md` | 30 days or newest 20 | none (the verdict is in `ci-health.json` and the `ciWatch` rows) | n/a | n/a |
| gate logs, merge-batch logs, runs, snapshots, silent snapshots | as now | none | n/a | n/a |

What is lost when raw rows expire, with the rollups above: per-turn detail of old sessions (only hourly cumulative
points stay), intermediate cumulative `done` rows (no report reads them), the exact text of old gate errors (the
per-day counts and the flaky ids stay). The changelog archive loses nothing under this policy: it is only compacted
(deltas) and split by month, and no row is ever deleted (owner answer Q2).

## 4. Settings (decided by the owner: LOG-AUDIT-1-Q1 and LOG-AUDIT-1-Q2)

The settings list is at its cap (ROWS_MAX 403, tests/orchestrator/lib/__tests__/settingsRegistry.test.ts:820) and the
14.12 freeze allows no cosmetic rows. Smallest shape:

- **One row: `history.keepDays`** (integer, or `none` = never delete raw rows; default 90; group `history`, advanced).
  The per-family windows are multipliers in code, not rows: time log and mission files 1×, findings 2×, rollups kept
  for ever (they are small: est. < 1 MB/year from the rollup.mjs ratio). The changelog archive is **not** covered by
  keepDays. **Owner answer Q2:** keep all its rows, compacted to deltas and split by month (est. ≤1.7 MB/day, E: 3.4 MB/day − 50 to 80 %), and
  delete nothing. **Owner answer Q1:** this one row, default 90, `none` = keep forever.
- **Replace `history.rotateTimeLog`** (owner answer Q1) (lib/settings/plans.js:194). Its `off` mode keeps one ever-growing file, which is
  against this goal, and keepDays needs the monthly split. Rotation becomes always on. Net rows: 0 (403 stays 403).
- Doctor keeps its INFO row (lib/settingsView.js:798-820), reworded for keepDays `none`.
- Unchanged: `history.archiveDoneAfterDays`, `stateSnapshots.*`, and the gate log keep (env `QUEUE_GATE_LOG_KEEP_RUNS` only).

## 5. Orphans and register gaps

**Orphans** (no writer in code, `git grep`): `cost-guard-log.jsonl` (2.5 KB, last 10.12, PL-FINDING-180), `costGuard.json`
(68 B), `arch-1.json` (693 B, 07.11), `missions/` (the legacy folder: 83 files, 346 KB; still a family,
`missions-legacy`), `runs/eff0a-*` (5 files from 06.12; the sweep's RUN_NAME never matches them).
**One-time tidy**: a `ravenseat tidy` step (dry run first, as tidy works today). It moves these into
`<dataFolder>/retired-<date>/` rather than deleting them, so the owner can delete that folder. `missions/` goes only
after a check that no archived task names a path in it.

**Not in the register** (lib/store/families.js; doctor shows each as INFO; the never-share list does not cover them):
`cleanup-log.jsonl`, `cleanup-sweep.json`, `gate-budget-runs.jsonl`, `test-file-times.jsonl`, `merge-batch-gates-*.log`,
`ci-*.md`, `auto-batch.json`, `auto-transitions.json`, `decide-seen.json`, `decide-last-list.json`, `session-usage.json`,
`stuck-sweep.json`, `tidy-auto.json`, `pulse-check-shown.json`, `permissions-managed.json`, `permissions-deny-managed.json`,
`gate-logs/`, `gate-evidence.d/`, `owner-said-spent/`, `audit/`, `setup-base/`, plus the three orphans. The not-yet-written
`auto-transitions.log.jsonl` and `stall-idle-ok.log.jsonl` (and `times.jsonl.pulse.idx`, which matches log-index) should be registered too.

## 6. Build tasks (class K, ordered by gain)

| # | Id (proposal) | What | Owned files | Est. | Gain |
|---|---|---|---|---|---|
| 1 | LOG-USAGE-IDX-1 | A usage sidecar index (`times.jsonl.usage.idx`, logBackend spec like AGENT_STARTS: per agent the highest cumulative values, plus the events of the last 8 days, seeded from the archives on a rebuild); quotaLine, run fill and schedule read it. **The real fix for the hottest read** | plugin/scripts/orchestrator/lib/store/logBackend.js, cli/pulseCheck.mjs (quotaLine), cli/run.mjs:631, cli/schedule.mjs:41, tests/orchestrator/lib/__tests__/logBackend.test.ts | 120 min | per pulse/fill/schedule 157-216 ms (M) → est. 2-15 ms (E, from the AGENT_STARTS sidecar timing 1-14 ms), with no rows dropped |
| 2 | LOG-CHANGELOG-1 | changelog-archive: write array fields as `{ added, removed }`, rotate monthly through logBackend.append. **Deletes nothing, ever** (owner answer Q2: keep all, compacted, split by month) | plugin/scripts/orchestrator/cli/context.mjs (lines 549-558 only), new plugin/scripts/orchestrator/lib/changelogArchive.js, its unit test | 60-90 min | 3.4 MB/day → est. 0.7-1.7 MB/day (E: −50 to −80 %) |
| 3 | LOG-HOOK-VIEW-1 | A small hook view of queue.json (only what the guard hooks read) as a cache keyed by mtime and size, like queue-counts.json; lib/hookQueueRead.js reads it first | plugin/scripts/orchestrator/lib/hookQueueRead.js, lib/store/families.js (one cache row), test | 90-120 min (raises to D+: lib/hookQueueRead.js is in raisePaths) | 17-25 ms → est. 1-2 ms per tool call (E, from the claim-cache parse of 168 KB at 1-1.6 ms) |
| 4 | LOG-ARCH-END-1 | An archive's `endMs` = min(month end, its last row's time or its mtime), so a catch-up archive ends when its rows end; test with a catch-up archive named after a later month. **Not the fix for the hot read** (that is #1) | plugin/scripts/orchestrator/lib/timeLogArchive.js, tests/orchestrator/lib/__tests__/timeLogArchive.test.ts | 30-60 min | small: correct `readText({ from })` skipping and a working pulse sidecar only in the days after the archive's rows leave the window (here from about 26.12 to 31.12, E); no gain for 8-day reads before that |
| 5 | LOG-ROLLUP-1 | At rotation, thin an archive: the last `session` row per session and hour **plus every `trigger: 'end'` session row** (lib/trackActivity.js:212 reads them), the last `done` row per agent and every `start` row's agent → track pair (cost.mjs:720); the gate day rollup into `times-rollup.jsonl`. Thin only rows older than the 8-day usage window, so a rebuild of the #1 index from the archives sees the same usage events | plugin/scripts/orchestrator/lib/timeLogArchive.js (after #4, the same file), new plugin/scripts/orchestrator/lib/timeLogRollup.js, tests/orchestrator/lib/__tests__/timeLogRollup.test.ts, tests/orchestrator/lib/__tests__/timeLogArchive.test.ts | 90-120 min | archives −48 % (M on the current file); stats keep their totals |
| 6 | LOG-KEEP-1 | `history.keepDays` (owner answer Q1: one row, default 90, `none` = keep forever, replaces `history.rotateTimeLog`, net 0 rows), and a cleanup-sweep rule that deletes raw time log archives past the window after #5 rolled them up (never `changelog-archive*.jsonl`, owner answer Q2); mission/ files of archived tasks; ci-*.md past 30 days; cuts for gate-budget-runs (1,000 rows) and stall-idle-ok (500 rows); a storage section in plugin/docs/queue/limits-and-safety.md | cli/cleanupSweep.mjs, lib/settings/plans.js, lib/queueConfig.js (raisePaths: D+), lib/gateBudget.js, lib/stallFingerprint.js, docs, tests | 120 min (or split into the sweep rules and the setting) | bounded data folder |
| 7 | LOG-REGISTER-1 | Register the 24 unknown entries in families.js (share never where they hold local state); a one-time `tidy` step that moves the orphans to `retired-<date>/`; make RUN_NAME cover the old `eff0a-*` names | lib/store/families.js, lib/tidy.js, cli/cleanupSweep.mjs:66, tests storeRegister.test.ts and tidy tests | 60-90 min | doctor INFO noise gone; correct share list; orphans gone |
| 8 | LOG-TESTTIMES-1 | test-file-times: keep 10 runs, or one medians JSON per file | scripts/test-runs.mjs, scripts/test-changed.mjs (protected `scripts/`: D+) | 60 min | 1 MB cap → est. 0.3 MB; 6-48 ms → est. <5 ms per quick gate |
| 9 | (owner) LOG-ARCHIVE-SPLIT-1 | queue-archive.json by month, and resolved questions out of queue.json | lib/queueArchive.js, cli/context.mjs | 120 min, class D (file format) | 4.3 MB + .prev rewrite per archive move → one month; queue.json −197 KB |

Order (fix round 2: the row numbers are the order): 1 first, because the usage index is the only change that makes the
hottest read cheap without dropping in-window rows. Then 2 (the largest growth; compaction only, no deletion), then 3
(the most frequent read). 4 is small and correct but gains little (see finding 1). Then 5 → 6 (rollup before any delete;
LOG-ROLLUP-1 keeps every `trigger: 'end'` session row), then 7 and 8. 9 waits for an owner decision on the file format.
Q1 and Q2 are answered (see the top), so no task above waits on them.
