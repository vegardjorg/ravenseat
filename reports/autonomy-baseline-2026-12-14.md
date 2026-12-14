# Autonomy baseline: orchestrator wakes and hand steps per merged task (PL-AUTONOMY-1 step 1)

Date: 2026-12-14. Task: GATE-AUTO-BASE. Plan: PL-AUTONOMY-1 (deterministic middle layer), step 1.
Purpose: a measured "before" number, so steps 2-6 (#1 auto-receive, #3 auto-defer-all-L, #7 triage import, #6 auto-wire,
#4 auto-fix-prep) can be judged by the same count after they ship.

## Headline numbers

| Measure (window 2026-12-07T00:00Z to 2026-12-14T15:00Z) | Value |
|---|---|
| Orchestrator turns (wakes) in the window, all causes | 2,603 |
| Merged tasks in the window | 296 |
| **All turns divided by merged tasks** (no attribution, no double count) | **8.79 turns per merged task** |
| Wakes per merged task, attributed (turn names the task), median / p90 / mean | 10 / 43 / 18.05 |
| Wakes per merged task, fractional (shared turn split 1/k), median / p90 / mean | 2.87 / 18.57 / 6.28 |
| Hand steps per merged task (the transitions PL-AUTONOMY-1 targets), median / p90 / mean | 8 / 21 / 10.18 |
| Hours from first delivery to done, median / p90 | 1.7 / 16.4 |
| cache_read tokens in attributed turns, median per task | 41.3 M (shared turns counted for each task) |

The plan's figure "6-9 wakes per task" holds: 8.79 turns per merged task when every orchestrator turn of the week is
divided by the tasks merged in it. That number includes owner conversation and hotfix work; the cause split below shows
how much of it is mechanical.

## What is measured and what is estimated

- **Measured (exact counts from the transcript):** the number of orchestrator turns and their cause (the `turnOrigin`
  field Claude Code writes on the first prompt of a turn), and the number of hand commands of each kind (textual
  matches in the main session's Bash/PowerShell tool calls).
- **Estimated (rules that can be argued):**
  - which task a turn belongs to (the task id appears in the turn, see "Counting rule" 3);
  - the delivery moment (the first hand-back carrying the task's RESULT line);
  - the fractional split of a turn that names several tasks (equal shares);
  - "merged" (a `merge <ID>` command, or `commits>0` in the stored result line).
- **Not counted:** steps the queue code did by itself (receive started by `pulse-check`'s sweep, batch merges
  that do not name the id, Edit calls that applied WIRE lines: only the WIRE item close commands and `wire(<ID>)`
  commits count). The hand-step counts are therefore a lower bound.

## Wakes by cause (all 2,603 turns, no double count)

| Cause | Turns | Share | Told apart by |
|---|---|---|---|
| Background command notice (receive, gates, merge run finishing) | 739 | 28 % | `turnOrigin=task_notification` and `<summary>Background command ...` |
| Owner message | 641 | 25 % | `turnOrigin=human` (`origin.kind=human`) |
| Agent hand-back | 580 | 22 % | `turnOrigin=peer` and the text holds `[Subagent hand-back]` |
| Pulse cron | 516 | 20 % | `turnOrigin=scheduled` (`wakeupSource=schedule_wakeup`, `scheduledTaskId`) |
| Agent notice (agent finished, no hand-back in the same turn) | 112 | 4 % | `turnOrigin=task_notification` and `<summary>Agent "...` |
| Other peer message (SendMessage from an agent) | 11 | 0.4 % | `turnOrigin=peer` without the hand-back frame |
| Other notice | 4 | 0.2 % | `turnOrigin=task_notification`, neither summary form |

Finding on the "two wakes per finished agent" (plan section 1): in this week the agent's task notice mostly arrived
as a queued attachment inside the hand-back's own turn (about 1,790 queued task-notification attachments across the
transcripts, against 112 turns of their own). So the double wake is mostly one turn. The larger mechanical share is
the **background command notice (28 %)**, which is the receive / wait / receive-again loop that #1 auto-receive targets.

Per merged task (attributed, a shared turn counts for every task it names), median / p90 / mean:

| Cause | median | p90 | mean |
|---|---|---|---|
| hand-back | 3 | 10 | 4.27 |
| background command notice | 2 | 12 | 4.05 |
| pulse cron | 1 | 15 | 4.95 |
| owner message | 1 | 12 | 4.24 |
| agent notice | 0 | 2 | 0.51 |
| other peer message | 0 | 0 | 0.03 |

By class (attributed wakes, median / p90): K 9 / 40 (n=216), D 15.5 / 60 (n=58), D+ 20 / 47 (n=8), U 10 / 24 (n=3).
Fractional median: K 2.5, other classes 4.6.

## Hand steps per merged task (all 296 merged tasks)

| Step | PL-AUTONOMY-1 transition | median | p90 | mean | total |
|---|---|---|---|---|---|
| `receive <ID>` | #1 | 1 | 4 | 1.82 | 538 |
| `triage <ID> --verdict` (triage record) | #7 | 0 | 2 | 0.66 | 195 |
| `review-item <ID> --defer-all-L` | #3 | 0 | 1 | 0.55 | 164 |
| `review-item <ID>` other (close, reject, defer one item) | (#3 partly) | 1 | 6 | 2.51 | 743 |
| `wiring <ID> W<n>` + `wire(<ID>)` commits (WIRE apply) | #6 | 0 | 6 | 1.73 | 512 |
| `merge <ID> --resume` | (merge path) | 0 | 1 | 0.34 | 102 |
| `merge <ID>` other | (merge path) | 1 | 3 | 1.32 | 392 |
| `resume <ID>` (fix round) | #4 | 0 | 2 | 0.54 | 161 |
| `fill` that prepared this task (FILLED row names it) | (start path) | 1 | 1 | 0.70 | 207 |
| **total** | | **8** | **21** | **10.18** | **3,014** |

Eight merged tasks had no counted hand step and 41 had no counted `receive` (batch merges and sweep-started receives;
see "Not counted").

## The 5 worst tasks

By fractional wakes (shared turns split, the fairest per-task number):

| Task | Class | Fractional wakes | Attributed wakes | Hours delivery to done |
|---|---|---|---|---|
| EVIDENCE-LOCK-1 | D | 44.67 | 60 | 2.2 |
| GUARD-ARGV | D | 41.14 | 115 | 10.3 |
| BM-AUDIT-1 | D | 40.74 | 74 | 12.7 |
| GQ-1 | K | 36.68 | 84 | 12.7 |
| JAM-1 | K | 36.56 | 105 | 32.5 |

By attributed wakes: GUARD-ARGV 115 (pulse cron 72, hand-back 16, owner 15, background notice 11), JAM-1 105 (owner 52,
background notice 26, hand-back 19), AUTO-2 95 (hand-back 32, pulse cron 25, owner 20; 6 fix rounds), GUARD-MSG-1 93
(pulse cron 34, owner 30, hand-back 22), JAM-3 91 (owner 44, background notice 21, hand-back 16).

By hand steps: PERM-2 47 (31 review-item closes, 8 WIRE), EVIDENCE-LOCK-1 33 (24 review-item closes, 3 fix rounds),
REVIEW-HOLD-1 31 (22 WIRE items closed one call each), PRECHECK-GUARDS-1 30 (16 review-item closes), REVIEW-PRE-1 30
(22 review-item closes).

Reading: the worst tasks by wakes are long D tasks with several fix rounds that sat through night pulses; the worst
by hand steps are tasks with many review items or many WIRE lines, each closed by its own command.

## Transcript files

Claude Code project folder `C:\Users\vegar\.claude\projects\c--prosjekter-claude-cowie-qeue\`:

| File | Span | Role |
|---|---|---|
| `f5e1ce94-af39-4a6e-b567-32c0a04a108a.jsonl` | 2026-12-06T14:34Z to 2026-12-12T03:30Z | orchestrator (title "Ravenseat") |
| `cabab962-ee78-4d88-b8ba-c00313cbd914.jsonl` | 2026-12-12T04:12Z to live | orchestrator (title "Ravenseat") |

Left out: `57f915ed-b6b1-4dbb-9b7a-d80801795496.jsonl` (2026-12-10, 29 turns, an architecture review session, not the
orchestrator). Older files end before the window. Only main-chain entries (`isSidechain` false) are read; subagent
transcripts in the session folders are not.

Task data: `scripts/.queue/queue.json` and `scripts/.queue/queue-archive.json` in the main tree (status `done`, field
`done` inside the window; union of both files, since archiving moves tasks).

## Counting rule (so a second run gives the same numbers)

1. **Window:** entries with `timestamp` from 2026-12-07T00:00:00Z to 2026-12-14T15:00:00Z. Entries before the end
   bound do not change when the live transcript grows, so the bounds fix the result.
2. **Turn (wake):** a main-chain `user` entry that has `turnOrigin`, is not `isCompactSummary`, and has a
   `turnPromptId` different from the current turn. Everything after it (more prompts in the same turn, queued_command
   attachments, assistant text and tool calls) belongs to that turn until the next turn starts. Cause: from
   `turnOrigin`, split as in the table above.
3. **Attribution:** a turn belongs to a task when the task id appears as a whole token (a round suffix `-r<n>` counts,
   `<ID>b` or `<ID>-2` do not) in the turn's prompts, queued attachments, assistant text or tool inputs. Pattern
   arguments of `grep`/`rg` are removed first (the pulse-check filters list ids they hide). Tool results are not read.
4. **Delivery:** the first turn whose text holds `RESULT status=<x> branch=queue/<ID>`; else the first agent notice
   `<summary>Agent "Track <ID>`. Wakes are counted from that turn to the task's `done` time. 11 merged tasks had no
   delivery in the window and are left out of the wake numbers (CHANGELOG-FRAG-1, GATE-FASTLANE-1, DEFER-MERGE-1,
   BATCH-QUICK-1, HOOK-READ-1, WT-VITEST-1, TC-CONFIG-1, HEAVY-CI-1, GATE-RPC-1, LOG-FULL-1, EFF-0a).
5. **Fractional:** a turn attributed to k tasks inside their delivery-to-done windows gives each 1/k.
6. **Hand steps:** matches of `(ravenseat|queue.mjs) <sub> [args] <ID>` in the main session's Bash/PowerShell
   commands over the whole window (triage and fill happen before delivery). A shell loop
   `for v in A B C; do ... $v ...; done` is expanded once per listed id. `fill` counts a fill call whose output has the
   row `<ID>  subagent_type=...`. WIRE counts `wiring <ID> ...` calls plus `git commit` calls holding `wire(<ID>)`.
7. **Merged:** `done` in the window and (a `merge <ID>` command, or `result.commits > 0`). 363 tasks were done in the
   window, 296 counted as merged, 285 of them with a delivery seen.

Run (from the project folder above, read only):

```
node baseline.mjs 2026-12-07T00:00:00Z 2026-12-14T15:00:00Z C:/prosjekter/claude-cowie-qeue/scripts/.queue f5e1ce94-af39-4a6e-b567-32c0a04a108a.jsonl cabab962-ee78-4d88-b8ba-c00313cbd914.jsonl > out.json
node summary.mjs out.json
```

The after-measurement for steps 2-6 reruns the same two scripts with a later `from`/`to` and the then-current
orchestrator transcript(s); compare "all turns / merged tasks", the background-notice share, and the hand-step rows
of the transition that shipped.

### baseline.mjs

```js
// GATE-AUTO-BASE counting script (PL-AUTONOMY-1 step 1). Read only: transcripts + queue.json + queue-archive.json.
// Usage: node baseline.mjs <from-iso> <to-iso> <queueDir> <transcript.jsonl>...
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const [FROM, TO, QDIR, ...FILES] = process.argv.slice(2);

// ---- 1. Merged tasks: status done, done inside the window, from queue.json and queue-archive.json.
const tasksOf = (f) => {
  const j = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8'));
  return Array.isArray(j) ? j : j.tasks ?? [];
};
const byId = new Map();
for (const t of [...tasksOf('queue-archive.json'), ...tasksOf('queue.json')])
  if (t.status === 'done' && t.done >= FROM && t.done <= TO) byId.set(t.id, t);
const ids = [...byId.keys()].sort((a, b) => b.length - a.length);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// An id matches as a whole token; "<ID>-r1" (a round suffix) counts as the id, "<ID>b" or "<ID>-2" do not.
const idRe = new Map(ids.map((id) => [id, new RegExp(`(?<![A-Za-z0-9_-])${esc(id)}(?![A-Za-z0-9_]|-(?!r\\d))`)]));
const CLI = '(?:ravenseat|queue\\.mjs)\\s+';
const stepRe = (sub, id) => new RegExp(`${CLI}${sub}\\s+(?:[^;&|\\n]*\\s)?${esc(id)}(?![A-Za-z0-9_]|-(?!r\\d))`, 'g');

// ---- 2. Walk the main chain (isSidechain false) of every transcript in order and cut it into turns.
const turns = [];
let cur = null;
const fillCalls = new Map(); // tool_use id -> turn
const steps = []; // { kind, cmd, ts }
const textOf = (c) =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b.type === 'text' ? b.text : b.type === 'tool_use' ? JSON.stringify(b.input) : '')).join('\n') : '';
function cause(origin, text) {
  if (origin === 'task_notification')
    return /<summary>Agent "/.test(text) ? 'notice-agent' : /<summary>Background command/.test(text) ? 'notice-bgcmd' : 'notice-other';
  if (origin === 'peer') return /\[Subagent hand-back\]/.test(text) ? 'handback' : 'peer-message';
  if (origin === 'scheduled') return 'pulse-cron';
  if (origin === 'human') return 'owner';
  return 'other:' + origin;
}
for (const file of FILES) {
  const rl = readline.createInterface({ input: fs.createReadStream(file) });
  for await (const line of rl) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.isSidechain) continue;
    const ts = e.timestamp ?? '';
    if (ts < FROM || ts > TO) continue;
    if (e.type === 'user') {
      const c = e.message?.content;
      if (Array.isArray(c) && c[0]?.type === 'tool_result') {
        for (const b of c) if (b.type === 'tool_result' && fillCalls.has(b.tool_use_id)) fillCalls.get(b.tool_use_id).out = textOf(b.content);
        continue;
      }
      const text = textOf(c);
      if (e.turnOrigin && !e.isCompactSummary && (!cur || cur.promptId !== e.turnPromptId)) {
        cur = { file: path.basename(file), ts, promptId: e.turnPromptId, cause: cause(e.turnOrigin, text), text: text + '\n', cacheRead: 0, fills: [] };
        turns.push(cur);
      } else if (cur) cur.text += text + '\n';
    } else if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && cur) {
      cur.text += String(e.attachment.prompt ?? '') + '\n';
    } else if (e.type === 'assistant' && cur) {
      cur.cacheRead += Number(e.message?.usage?.cache_read_input_tokens ?? 0);
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') cur.text += b.text + '\n';
        if (b.type !== 'tool_use') continue;
        // Attribution text: the tool input without grep/rg pattern arguments (pulse-check filters list ids it hides).
        cur.text += JSON.stringify(b.input).replace(/\b(?:grep|rg)(?:\s+-[\w-]+)*\s+(?:\\?"(?:[^"\\]|\\.)*?\\?"|'[^']*')/g, 'grep <pattern>') + '\n';
        if (b.name !== 'Bash' && b.name !== 'PowerShell') continue;
        // A shell loop `for v in A B C; do ... ravenseat <sub> $v ...` counts once per listed id: expand it.
        let cmd = String(b.input?.command ?? '');
        for (const m of cmd.matchAll(/for\s+(\w+)\s+in\s+([^;\n]+?)\s*;\s*do\b([\s\S]*?)\bdone\b/g)) {
          const body = m[3];
          for (const v of m[2].split(/\s+/).filter(Boolean)) cmd += '\n' + body.replace(new RegExp(`\\$\\{?${m[1]}\\}?(?![\\w])`, 'g'), v);
        }
        steps.push({ cmd, ts, turn: cur });
        if (new RegExp(`${CLI}fill\\b`).test(cmd)) {
          const f = { cmd, out: '' };
          fillCalls.set(b.id, f);
          cur.fills.push(f);
        }
      }
    }
  }
}

// ---- 3. Per task: delivery, wakes, hand steps.
const rows = [];
for (const id of ids) {
  const t = byId.get(id);
  const re = idRe.get(id);
  // Delivery: the first turn whose wake text holds a RESULT line with branch=queue/<ID> (hand-back), else the first
  // agent notice whose summary names the id ("Track <ID>").
  const resRe = new RegExp(`RESULT status=\\S+ branch=queue/${esc(id)}(?![A-Za-z0-9_-])`);
  const ntRe = new RegExp(`<summary>Agent "Track ${esc(id)}(?![A-Za-z0-9_]|-(?!r\\d))`);
  const first = turns.find((x) => resRe.test(x.text)) ?? turns.find((x) => ntRe.test(x.text));
  const merged = steps.some((s) => stepRe('merge', id).test(s.cmd)) || Number(t.result?.commits ?? 0) > 0;
  const row = { id, class: t.class, done: t.done, merged, delivered: first?.ts ?? null, commits: t.result?.commits ?? null };
  if (first) {
    const win = turns.filter((x) => x.ts >= first.ts && x.ts <= t.done);
    const att = win.filter((x) => re.test(x.text));
    row.windowWakes = win.length;
    row.wakes = att.length;
    row.byCause = {};
    for (const x of att) row.byCause[x.cause] = (row.byCause[x.cause] ?? 0) + 1;
    row.cacheReadM = +(att.reduce((s, x) => s + x.cacheRead, 0) / 1e6).toFixed(2);
    row.hours = +((Date.parse(t.done) - Date.parse(first.ts)) / 3.6e6).toFixed(2);
  }
  const count = (sub, extra) => steps.reduce((n, s) => n + [...s.cmd.matchAll(stepRe(sub, id))].filter((m) => !extra || extra.test(s.cmd.slice(m.index, m.index + 300).split(/[;\n]|&&/)[0])).length, 0);
  row.steps = {
    receive: count('receive'),
    triage: count('triage', /--verdict/),
    reviewItemDeferAllL: count('review-item', /--defer-all-L/),
    reviewItemOther: count('review-item') - count('review-item', /--defer-all-L/),
    wiring: count('wiring') + steps.reduce((n, s) => n + (new RegExp(`wire\\(${esc(id)}\\)`).test(s.cmd) && /git commit/.test(s.cmd) ? 1 : 0), 0),
    mergeResume: count('merge', /--resume/),
    mergeOther: count('merge') - count('merge', /--resume/),
    resumeFix: count('resume'),
    // fill: a fill call whose output has the FILLED row "<ID>  subagent_type=..." (it prepared this task's round).
    fill: turns.reduce((n, x) => n + x.fills.filter((f) => new RegExp(`(^|\\n)\\s*${esc(id)}(-r\\d+)?\\s+subagent_type=`).test(f.out)).length, 0),
  };
  row.steps.total = Object.values(row.steps).reduce((a, b) => a + b, 0);
  rows.push(row);
}
// Fractional wakes (no double count): a turn named by k tasks inside their delivery->done window gives each 1/k.
const share = new Map();
for (const r of rows) if (r.delivered) for (const x of turns) if (x.ts >= r.delivered && x.ts <= r.done && idRe.get(r.id).test(x.text)) share.set(x, (share.get(x) ?? 0) + 1);
for (const r of rows) {
  if (!r.delivered) continue;
  let f = 0;
  for (const x of turns) if (x.ts >= r.delivered && x.ts <= r.done && idRe.get(r.id).test(x.text)) f += 1 / share.get(x);
  r.wakesFrac = +f.toFixed(2);
}
const totals = {};
for (const x of turns) totals[x.cause] = (totals[x.cause] ?? 0) + 1;
console.log(JSON.stringify({ from: FROM, to: TO, files: FILES.map((f) => path.basename(f)), turns: turns.length, turnsByCause: totals, rows }, null, 1));
```

### summary.mjs

```js
// Summary of out.json from baseline.mjs: medians, p90, worst 5, coverage.
import fs from 'node:fs';
const j = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const med = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)] : null; };
const sum = (a) => a.reduce((x, y) => x + y, 0);
const all = j.rows;
const merged = all.filter((r) => r.merged);
const seen = merged.filter((r) => r.delivered);
console.log('done in window', all.length, 'merged', merged.length, 'merged with delivery seen', seen.length);
console.log('not seen:', merged.filter((r) => !r.delivered).map((r) => r.id).join(' '));
const causes = ['handback', 'notice-agent', 'notice-bgcmd', 'notice-other', 'peer-message', 'pulse-cron', 'owner'];
const line = (name, a) => console.log(name.padEnd(22), 'median', med(a), 'p90', p90(a), 'mean', (sum(a) / a.length).toFixed(2), 'sum', +sum(a).toFixed(2));
line('wakes (attributed)', seen.map((r) => r.wakes));
line('wakes (fractional)', seen.map((r) => r.wakesFrac));
console.log('turns total', j.turns, JSON.stringify(j.turnsByCause), 'turns per merged task', (j.turns / merged.length).toFixed(2));
line('window wakes', seen.map((r) => r.windowWakes));
line('hours deliv->done', seen.map((r) => r.hours));
line('cacheRead M tokens', seen.map((r) => r.cacheReadM));
for (const c of causes) line('  wake ' + c, seen.map((r) => r.byCause[c] ?? 0));
const stepKeys = Object.keys(merged[0].steps);
for (const k of stepKeys) line('step ' + k, merged.map((r) => r.steps[k]));
const byClass = {};
for (const r of seen) (byClass[r.class] ??= []).push(r.wakes);
for (const [c, a] of Object.entries(byClass)) line('wakes class ' + c, a);
console.log('\nworst 5 by attributed wakes:');
for (const r of [...seen].sort((a, b) => b.wakes - a.wakes).slice(0, 5)) console.log(JSON.stringify({ id: r.id, cls: r.class, wakes: r.wakes, win: r.windowWakes, h: r.hours, by: r.byCause, steps: r.steps.total, s: r.steps }));
console.log('\nworst 5 by hand steps:');
for (const r of [...merged].sort((a, b) => b.steps.total - a.steps.total).slice(0, 5)) console.log(JSON.stringify({ id: r.id, cls: r.class, wakes: r.wakes, steps: r.steps }));
console.log('\nzero-step merged:', merged.filter((r) => r.steps.total === 0).length, ' zero-receive merged:', merged.filter((r) => r.steps.receive === 0).length);
```

The fractional-by-class medians and the fractional worst 5 were read from out.json (`rows[].wakesFrac`, sorted).

## Limits of this baseline

- The week was not a normal week: two hotfix modes (12.12 and 13.12), several owner-away nights with a 5-minute
  pulse cron, and a scope change. Pulse cron turns (20 %) are high because of the away nights.
- "Window wakes" (all turns between a task's delivery and done, median 32, p90 212) are in out.json but are not a
  per-task cost: tasks run in parallel, so the same turns fall in many windows.
- Attributed wakes double-count shared turns (sum 5,144 against 2,603 real turns); the fractional number does not.
- The hand-step counts are a lower bound (see "Not counted").
