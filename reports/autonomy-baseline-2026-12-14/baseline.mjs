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
    // Read-only calls (--list, --map, --help, --json views) are not hand steps and are left out.
    reviewItemOther: count('review-item', /^(?![\s\S]*--(?:list|map|help|json)\b)/) - count('review-item', /^(?![\s\S]*--(?:list|map|help|json)\b)[\s\S]*--defer-all-L/),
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
// Mechanical turns (M1): hand-back, agent notice and background command notice; owner and pulse cron are not.
const MECH = new Set(['handback', 'notice-agent', 'notice-bgcmd']);
for (const r of rows) if (r.delivered) r.mechWakes = Object.entries(r.byCause).reduce((n, [k, v]) => n + (MECH.has(k) ? v : 0), 0);
const totals = {};
for (const x of turns) totals[x.cause] = (totals[x.cause] ?? 0) + 1;
const mechTurns = turns.filter((x) => MECH.has(x.cause)).length;
const hours = (Date.parse(TO) - Date.parse(FROM)) / 3.6e6;
console.log(JSON.stringify({ from: FROM, to: TO, files: FILES.map((f) => path.basename(f)), turns: turns.length, mechTurns, hours, turnsByCause: totals, rows }, null, 1));
