# Ravenseat Event Log Schema (`schema_v: 1`)

This page is for a script that reads Ravenseat's time log. It says what each row means, which fields it has, and which
rows you may add together. Ravenseat appends one JSON object per line (JSONL / NDJSON) to `<dataFolder>/times.jsonl`
(`timeLog` sets another path).

To run a script when something happens in the queue, see [user hooks](queue/user-hooks.md) and
[plugins](queue/plugins.md). For cost figures that are already added up, see [costs](costs.md) or run `ravenseat cost`.

**Safety boundary:** The time log is for measurement, dashboards and audit trails only. Any agent can append to it, so a
row proves nothing. Every track producer (in-chat agent, manual client, external launcher or cloud session) passes
through `ravenseat receive`, the gate evidence store and `ravenseat merge`, which remain the binding safety boundary.

---

## Before you add rows together

| You want | Read | How to add it up |
|---|---|---|
| The cost of a main session | `session` rows with the same `session_id` | Each `usd` is the total so far, not a new purchase. Add only the growth |
| The cost of an agent | `done` rows with the same `agent_id` | With `cumulative: true` the row covers the agent's whole transcript so far. An agent that was continued has one per stop: use the last one |
| The runs of a gate | `gate` rows | One row per run. `attempt` over 1 is a rerun |

A made-up example, two readings of one session:

```json
{"schema_v":1,"time":"2026-01-15T09:00:00.000Z","event":"session","session_id":"S1","usd":1.5,"duration_s":600,"api_duration_s":300,"context_tokens":90000,"model":"m","five_hour_pct":10,"seven_day_pct":20,"orchestrator":true,"trigger":"statusline"}
{"schema_v":1,"time":"2026-01-15T09:10:00.000Z","event":"session","session_id":"S1","usd":2.25,"duration_s":1200,"api_duration_s":560,"context_tokens":120000,"model":"m","five_hour_pct":11,"seven_day_pct":20,"orchestrator":true,"trigger":"statusline"}
```

The session has cost 2.25, not 3.75. The second row adds 0.75.

Ravenseat's own rule (`counterStep` in `lib/eventStatistics.js`), per `session_id` in time order:

- A reading above the highest one so far adds the difference.
- A fall to 25 % of the highest or less means the counter started over: add the new value, and count on from there.
- A smaller dip adds nothing, and the highest reading stands.

`usd` is an estimate at list price, not an invoice. As far as is known, a session's total also includes the subagents it
started, so do not add it to the cost of their `done` rows.

**Older months.** With `history.rotateTimeLog` at `"monthly"` (the default), the first write of a new UTC month renames the
file to `times-YYYY-MM.jsonl` and starts a new one; a second archive for the same month is `times-YYYY-MM.2.jsonl`. Read
the archives first, oldest to newest, then the current file. A program that follows the file must handle the rename.
`"off"` keeps one file.

---

## Common Envelope

Every row written by Ravenseat carries these top-level fields:

| Field | Type | Description |
|---|---|---|
| `schema_v` | `1` (integer) | Event row schema version. Older rows written before SEAM-3 omit it; consumers should treat missing `schema_v` as `1`. |
| `time` | ISO 8601 UTC string | Timestamp when the event was recorded. |
| `event` | string | Event type identifier (see tables below). |

The order of the rows is their position in the file, not their `time`: a row can have an earlier `time` than the row before it.

Consumers should ignore unknown event names and unknown fields so newer Ravenseat versions remain backward-compatible.

Optional non-blocking sink: configure `events.onEventCommand` (argv `string[]`, off by default), `events.filter` (`string[]`) and `events.timeoutSec` (1 to 30, default 5) in `queue.config.json`. Matching rows are sent asynchronously as `ravenseat.event.v1` NDJSON on `stdin` with an allowlisted environment and bounded concurrency; failures never block or fail the queue.

---

## Event Types

The tables list the key fields, not every field a row can have. `?` marks one that is left out when there is no value.

### Track & Lifecycle Events

| `event` | Key fields | Emitted when |
|---|---|---|
| `start` | `wave`, `track`, `agent_id?`, `agent_type?`, `remark?` | A subagent starts (`hook-time.mjs`) or the CLI logs a start (`log-time.mjs`). |
| `done` | `wave`, `track`, `agent_id`, `agent_type`, `killed?`, `cumulative?`, `cost_usd?`, `tokens?`, `remark?` | A subagent finishes (`hook-time.mjs`) or a killed agent's usage is backfilled (`lib/timeLogRows.js killedDoneRow`). |
| `launched` | `track`, `mode`, `role`, `pid?`, `external_id?`, `note?` | `tracks.launch` starts an external track process (`lib/trackLauncher.js launchedRow`). |
| `fixRound` | `task`, `reason`, `round`, `from?` | `ravenseat resume` starts a fix round or continuation (`lib/eventRows.js fixRoundRow`). |
| `triage` | `task`, `verdict`, `by?` | `ravenseat triage <id> --verdict` records a verdict (`lib/eventRows.js triageRow`). |

### Merge, Gate & Push Events

| `event` | Key fields | Emitted when |
|---|---|---|
| `gate` | `track`, `branch`, `kind`, `gates`, `failed`, `duration_s`, `ok`, `exit`, `attempt`, `timed_out?`, `errors?`, `not_run?`, `flaky?`, `flaky_files?`, `durations?`, `rerun_durations?`, `sha?`, `clean?`, `tree?`, `setup_hash?`, `toolchain?`, `evidence?`, `wait_sec?`, `lock_wait_sec?`, `layers?`, `min_free_memory_pct?`, `start_free_memory_pct?` | `gates.mjs` finishes a quick, full or precheck run (`lib/timeLogRows.js gateRow`; `layers` lists the gate layers that acted, `lib/timeLogRows.js LAYER_IDS`). |
| `gateLayer` | `layer`, `source`, `track`, `sha?`, `reason?` | A gate layer acted where no `gates.mjs` run happens: receive's deferral, merge's reuse of receive's or the tip's green run, the push check's CI proof (`lib/timeLogRows.js gateLayerRow`; counted per layer by `ravenseat gates --health`). |
| `baseGate` | `tip`, `ok`, `skipped`, `duration_s`, `made_red_by`, `fix_task?`, `note?` | A base-branch health verdict is recorded (`lib/eventRows.js baseGateRow`). |
| `flakyGate` | `tip`, `commands`, `source`, `task?` | A red gate command passed on immediate rerun on the same commit (`lib/eventRows.js flakyGateRow`). |
| `mergeConflict` | `task`, `files`, `branch`, `guard?` | `ravenseat merge` stopped in the merge step (`lib/eventRows.js mergeConflictRow`). |
| `mergeHook` | `step`, `outcome`, `code`, `task?`, `tip?`, `note?` | A configured `merge.hooks` command completed (`lib/mergeHooks.js mergeHookRow`). |
| `push` | `remote`, `branch`, `from`, `tip`, `tasks`, `task_count`, `commits`, `base_health`, `verdict`, `detected_at` | `detectPushes` observes a new push on `<remote>/<baseBranch>` (`lib/eventRows.js pushRow`). |
| `ciWatch` | `sha`, `verdict`, `runs`, `red`, `task?`, `question?`, `failures?` | `push-check --watch-ci` records a CI verdict (`lib/eventRows.js ciWatchRow`). |

### Operations, Session, Load & Guard Events

| `event` | Key fields | Emitted when |
|---|---|---|
| `load` | `command`, `free_memory_pct`, `cpu_pct`, `slots`, `max_slots`, `running`, `limited_by`, `reason`, `stopped`, `stop_reason?`, `override?`, `full?` | `ravenseat fill` or `start` evaluates machine load (`lib/eventRows.js loadRow`). |
| `sleep` | `from`, `to` | The board or `ravenseat wait` found its timer late and the operating system's record says the machine slept from `from` to `to` (`lib/sleepSignal.js`). Statistics takes that stretch out of the task times. Two processes can log the same sleep: join rows that overlap. |
| `queue-start` | `command`, `running` | The queue transitions from idle to active (`lib/eventRows.js queueSessionStep`). |
| `queue-idle` | `since`, `duration_s` | The queue transitions from active to idle (`lib/eventRows.js queueSessionStep`). |
| `runTick` | `received`, `merged`, `filled`, `waiting_on_owner`, `exit_code` | `ravenseat run --once` finishes a stateless headless tick (`lib/supervisor.js runTickRow`). |
| `compact` | `scope`, `session_id?`, `orchestrator?`, `agent_id?`, `agent_type?`, `track?`, `compactions?` | Main session or track context compaction occurs (`lib/timeLogRows.js sessionCompactRow` / `trackCompactRows`). |
| `session` | `session_id`, `usd`, `duration_s`, `api_duration_s`, `context_tokens`, `model`, `five_hour_pct`, `seven_day_pct`, `orchestrator`, `trigger`, `tokens?`, `own_usd?`, `cost_by_kind?`, `model_turns?`, `cache_expiry?`, `cache_expiry_usd?`, `active_s?`, `cache_read_after_5m?`, `pulse?`, `usage_at?` | Cumulative main-session cost checkpoint (`lib/eventRows.js sessionRow`): when the cost grew by $0.50 or more, when it grew at all and the last row is 10 minutes old, when it fell, and at a compaction and the session's end. The optional fields come from the session's own transcript, without its subagents. See [Before you add rows together](#before-you-add-rows-together). |
| `guard-deny` | `wave`, `track`, `guard`, `rule`, `agent_type`, `agent_id?`, `package?`, `ms?` | A guard hook denies an action (`lib/guardLog.js row`; never logs raw commands or secrets). `ms`: the hook's run time in whole milliseconds. |
| `guard-ask` | `wave`, `track`, `guard`, `rule`, `agent_type`, `agent_id?`, `package?`, `ms?` | A guard hook asks the owner (`lib/guardLog.js row`). |
| `guard-log` | `wave`, `track`, `guard`, `rule`, `agent_type`, `agent_id?`, `ms?` | An allowed secret-read decision is logged (`lib/guardLog.js row`). |
| `guard-slow` | `wave`, `track`, `guard`, `rule`, `agent_type`, `agent_id?`, `ms` | A push or write guard run that decided nothing took 5 s or more (rule `pass`, `lib/guardLog.js recordSlow`); counted in doctor's decisions row. |
| `config-changed-outside-cli` | `key`, `to?`, `to_sha256?`, `where?` | A weakened or command-bearing setting changed outside `ravenseat settings` (`lib/guardLog.js outsideCliRow`). A command-bearing key keeps `to_sha256` (a hash of the value, which can hold a token), any other key the value as `to`. |
