// =============================================================
// costContext.js: the context-carry view behind `ravenseat cost --context` (COST-CTX-1, owner 15.12).
//
// Why: the orchestrator's cost is mostly cache reads at a large average context. What a tool result really costs is
// its size times the number of later model calls that carry it before the next compaction. This reads one Claude Code
// session transcript (an iterable of JSONL lines, streamed once, O(n)) and gives:
//   periods    per compaction period (split at each compact_boundary row): model calls, median input (input + cache
//              read + cache write of a call), the input and the cache write of the period's first call
//   sources    per tool or ravenseat subcommand: results, characters, tokens estimated at chars / CHARS_PER_TOKEN
//              (marked as estimated) and carry = estimated tokens x the later model calls in the same period
//   avoidable  the same file Read twice in one period, the same call with the same output twice in one period, hook
//              blocks (OWNER ACK / OWNER FIRST denies, which the model then retries) and pulse-checks that printed
//              only SILENT
//   buckets    cost per model call against its context size (TOKEN-11 bonus 13.12 21:58), priced with timeCost.costUsd
// A model call is one request: the assistant rows that share message.id (the last usage seen counts). Rows of a
// subagent in the parent file (isSidechain) are left out. Only counts, sizes, tool names and file paths are kept,
// never a command line or the text of a message or a result.
//
// Pure (no file I/O): the caller (cli/cost.mjs cmdCostContext) finds the transcript and streams its lines.
// Tested in tests/orchestrator/lib/__tests__/costContext.test.ts.
// =============================================================
const crypto = require('node:crypto');

/** The token estimate: characters per token (a rough mean for English text and code). */
const CHARS_PER_TOKEN = 3.5;
/** The top sources printed (the JSON has them all). */
const TOP = 8;
/** The periods printed at most (the newest); the JSON has them all. */
const PERIOD_LINES = 6;
/** The ravenseat subcommands that get their own source; any other is "ravenseat other". */
const SUBCOMMANDS = ['receive', 'merge', 'review-item', 'show', 'fill', 'decide', 'pulse-check'];
/** Context size buckets (thousands of tokens, upper bound exclusive). */
const BUCKETS_K = [50, 100, 150, 200];

const OWNER_BLOCK = /OWNER (?:ACK|FIRST)/;
const RAVENSEAT = /(?:^|[\s;&|(])(?:ravenseat|\S*queue\.mjs)\s+(?:--?\S+\s+)*([a-z][\w-]*)/i;

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const commandOf = (input) => (typeof input?.command === 'string' ? input.command : '');

/** The source a tool call counts under: `ravenseat <sub>`, `ravenseat other`, `other Bash`, or the tool name. */
function sourceOf(name, input) {
  if (name !== 'Bash' && name !== 'PowerShell') return name || 'unknown';
  const m = RAVENSEAT.exec(commandOf(input));
  if (!m) return `other ${name}`;
  const sub = m[1].toLowerCase();
  return SUBCOMMANDS.includes(sub) ? `ravenseat ${sub}` : 'ravenseat other';
}

/** The context size of one call: input + cache read + cache write. */
const contextOf = (u) => num(u?.input) + num(u?.cacheRead) + num(u?.cacheWritten);

/** Only SILENT: every non-empty line of the output is SILENT. */
const onlySilent = (text) => {
  const ls = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return ls.length > 0 && ls.every((l) => l === 'SILENT');
};

/**
 * One streaming pass over a session transcript.
 * @param {Iterable<string|object>} lines  JSONL lines (or parsed rows)
 * @param {{ since?: number|null, costUsd?: Function }} [opts]  since: epoch ms, rows before it are skipped
 * @returns {{ periods: object[], sources: object[], avoidable: object, buckets: object[], totals: object }}
 */
function analyzeContext(lines, { since = null, costUsd = null } = {}) {
  const E = require('./clients/claude/entries.js');
  const price = costUsd ?? require('./timeCost.js').costUsd;
  const periods = [];
  const calls = new Map(); // message id -> { period, usage, model }
  const toolCalls = new Map(); // tool id -> { name, input, source }
  const sources = new Map();
  const avoidable = { repeatedReads: 0, repeatedOutputs: 0, hookBlocks: 0, silentPulses: 0, files: {} };
  let p = null;
  const open = () => {
    p = { calls: 0, inputs: [], firstId: null, results: [], reads: new Set(), outputs: new Set() };
    periods.push(p);
  };
  const close = () => {
    if (!p) return;
    for (const r of p.results) {
      const s = sources.get(r.source) ?? { source: r.source, results: 0, chars: 0, tokens: 0, carry: 0 };
      s.results++;
      s.chars += r.chars;
      s.tokens += r.chars / CHARS_PER_TOKEN;
      s.carry += (r.chars / CHARS_PER_TOKEN) * (p.calls - r.callsAt);
      sources.set(r.source, s);
    }
    p.results = null;
    p.reads = null;
    p.outputs = null;
  };
  open();
  for (const line of lines ?? []) {
    const raw = typeof line === 'string' ? E.parse(line) : line;
    if (!raw || typeof raw !== 'object') continue;
    const e = E.entry(raw);
    if (e.sidechain) continue;
    if (since != null && e.at != null && e.at < since) continue;
    if (e.compaction) {
      if (p.calls || p.results.length) {
        close();
        open();
      }
      p.compacted = true;
      continue;
    }
    if (e.kind === 'assistant' && e.hasMessage && !e.synthetic && e.messageId) {
      let c = calls.get(e.messageId);
      if (!c) {
        c = { period: p, usage: null, model: e.model };
        calls.set(e.messageId, c);
        p.calls++;
        if (!p.firstId) p.firstId = e.messageId;
      }
      if (e.usage) c.usage = e.usage;
      for (const t of e.tools ?? [])
        if (t.id && !toolCalls.has(t.id)) toolCalls.set(t.id, { name: t.name, input: t.input, source: sourceOf(t.name, t.input) });
    } else if (e.kind === 'user') {
      for (const r of (e.parts ?? []).filter((x) => x.kind === 'result')) {
        const call = toolCalls.get(r.id);
        const text = E.resultText(r.content);
        p.results.push({ source: call?.source ?? 'unknown', chars: text.length, callsAt: p.calls });
        if (!call) continue;
        if (r.isError === true && OWNER_BLOCK.test(text)) avoidable.hookBlocks++;
        if (/pulse-check\b/.test(commandOf(call.input)) && onlySilent(text)) avoidable.silentPulses++;
        if (call.name === 'Read' && typeof call.input?.file_path === 'string') {
          const f = call.input.file_path;
          if (p.reads.has(f)) {
            avoidable.repeatedReads++;
            avoidable.files[f] = (avoidable.files[f] ?? 1) + 1;
          } else p.reads.add(f);
        } else if (r.isError !== true) {
          const k = hash(`${call.name}\u0000${JSON.stringify(call.input ?? null)}\u0000${text}`);
          if (p.outputs.has(k)) avoidable.repeatedOutputs++;
          else p.outputs.add(k);
        }
      }
    }
  }
  close();

  // The final usage of each call: period input sizes, first-call numbers and cost per context bucket.
  const buckets = [...BUCKETS_K, Infinity].map((k, i) => ({ fromK: i ? BUCKETS_K[i - 1] : 0, toK: k === Infinity ? null : k, calls: 0, usd: 0 }));
  let usdTotal = 0;
  for (const [id, c] of calls) {
    const ctx = contextOf(c.usage);
    c.period.inputs.push(ctx);
    if (c.period.firstId === id) {
      c.period.firstInput = ctx;
      c.period.firstCacheWrite = num(c.usage?.cacheWritten);
    }
    const tokens = {
      input: num(c.usage?.input),
      output: num(c.usage?.output),
      cache_read: num(c.usage?.cacheRead),
      cache_written: num(c.usage?.cacheWritten),
      cache_written_5m: c.usage?.cache5m,
      cache_written_1h: c.usage?.cache1h,
    };
    const usd = num(price(tokens, c.model));
    usdTotal += usd;
    const b = buckets.find((x) => x.toK == null || ctx < x.toK * 1000);
    b.calls++;
    b.usd += usd;
  }
  const outPeriods = periods
    .filter((x) => x.calls || x.inputs.length)
    .map((x, i) => ({
      period: i + 1,
      afterCompaction: x.compacted === true,
      calls: x.calls,
      medianInput: median(x.inputs),
      firstInput: x.firstInput ?? null,
      firstCacheWrite: x.firstCacheWrite ?? null,
    }));
  const list = [...sources.values()].map((s) => ({ ...s, tokens: Math.round(s.tokens), carry: Math.round(s.carry) }));
  const carryTotal = list.reduce((s, x) => s + x.carry, 0);
  for (const s of list) s.share = carryTotal ? Math.round((s.carry / carryTotal) * 1000) / 10 : 0;
  list.sort((a, b) => b.carry - a.carry || b.chars - a.chars || a.source.localeCompare(b.source));
  for (const b of buckets) b.usdPerCall = b.calls ? Math.round((b.usd / b.calls) * 10000) / 10000 : null;
  return {
    estimated: { charsPerToken: CHARS_PER_TOKEN },
    periods: outPeriods,
    sources: list,
    avoidable,
    buckets,
    totals: {
      periods: outPeriods.length,
      compactions: outPeriods.filter((x) => x.afterCompaction).length,
      calls: calls.size,
      results: list.reduce((s, x) => s + x.results, 0),
      carry: carryTotal,
      usd: Math.round(usdTotal * 100) / 100,
    },
  };
}

const k = (x) => (x == null ? '-' : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1000 ? `${Math.round(x / 1000)}k` : String(Math.round(x)));

/** The short report (about 2,500 characters at most): totals, the newest periods, the top 8 sources, avoidable counts. */
function contextLines(r, { label = '' } = {}) {
  const t = r.totals;
  const out = [
    `Context carry${label ? ` (${label})` : ''}: ${t.periods} period(s), ${t.compactions} compaction(s), ${t.calls} model calls, ${t.results} tool results, $${t.usd.toFixed(2)}`,
    `  tokens estimated at chars/${CHARS_PER_TOKEN}; carry = est. tokens x later model calls in the same period`,
  ];
  if (r.periods.length) {
    out.push('  period  calls  median input  first input  first cache write');
    const shown = r.periods.slice(-PERIOD_LINES);
    if (r.periods.length > shown.length) out.push(`  (${r.periods.length - shown.length} earlier period(s) in --json)`);
    for (const p of shown)
      out.push(`  ${String(p.period).padEnd(6)}  ${String(p.calls).padStart(5)}  ${k(p.medianInput).padStart(12)}  ${k(p.firstInput).padStart(11)}  ${k(p.firstCacheWrite).padStart(17)}`);
  }
  const top = r.sources.slice(0, TOP);
  if (top.length) {
    out.push(`Top ${top.length} sources by carry (est.):`);
    for (const s of top)
      out.push(`  ${s.source.slice(0, 22).padEnd(22)} ${String(s.results).padStart(4)} results ${k(s.chars).padStart(6)} chars ~${k(s.tokens).padStart(5)} tok  carry ${k(s.carry).padStart(6)} (${s.share} %)`);
    const share = Math.round(top.reduce((s, x) => s + x.share, 0) * 10) / 10;
    out.push(`  top ${top.length}: ${share} % of all carry (${k(t.carry)} est. tokens)`);
  }
  const a = r.avoidable;
  out.push(
    `Avoidable: same file Read twice in a period ${a.repeatedReads}, same call and output twice ${a.repeatedOutputs},`,
    `  hook blocks (OWNER ACK/FIRST) ${a.hookBlocks}, pulse-checks with only SILENT ${a.silentPulses}`,
  );
  const used = r.buckets.filter((b) => b.calls);
  if (used.length)
    out.push(
      `Cost per call by context: ${used
        .map((b) => `${b.toK == null ? `>=${b.fromK}k` : `${b.fromK}-${b.toK}k`} ${b.calls}x $${b.usdPerCall.toFixed(3)}`)
        .join(', ')}`,
    );
  return out;
}

module.exports = { CHARS_PER_TOKEN, TOP, SUBCOMMANDS, sourceOf, analyzeContext, contextLines };
