// =============================================================
// pollGuard.js: agents that keep checking a running test's output (TOKEN-POLL-MEASURE, owner 15.12; plan
// plans/polling-og-vente-gjennomgang-2026-12-15.md A1). Behind `ravenseat cost --polls`; hook-track-context.mjs
// (TOKEN-POLL-HINT, A2) shares pollTarget and the window through pollStep.
//
// Why: on 13.12 a track-d agent started vitest in the background with its output redirected to a file and then read
// that file 87 times in 3 min 43 s (86 grep, 1 tail): 87 model requests and about 16.7M cache read tokens, although the
// completion notice came. COST-CTX-1 (same call, same output) does not see it: the grep pattern changed each time.
//
// What counts:
//   run      a background start (Bash or PowerShell with run_in_background: true). Its files are the redirect targets of
//            the command (`> f`, `>> f`, `*> f`, `| tee f`, `Tee-Object f`, `Out-File f`) and the client's own output
//            file (`.../tasks/<id>.output`, from the result text). Its id is the background task id when the result
//            names it. A new start that writes the same file is a new run.
//   check    a tool call that reads exactly one known run and nothing else: Read (file_path), Grep (path), TaskOutput or
//            BashOutput (the task id), or a Bash/PowerShell line whose every segment is a reader (grep, tail, head, wc,
//            cat, Get-Content, Select-String, ...) and whose path words name that one run. The file word is found by
//            matching every word against the known files, never by assuming the last argument. Several targets, an
//            unknown file next to the known one, `$`, a glob, a command substitution or a write: no check (stay out).
//            The orchestrator's own `ravenseat pulse-check|status|state` is never a check: it counts on its own line.
//   episode  the checks of one session, agent and run. It ends at the run's completion notice, a new run of the same
//            file, or 60 s with no check. Other tools (an unrelated Edit) do not end it, and a changed filter is no
//            progress. Checks after the completion notice are counted apart (afterDone), never as polling.
//   request  one model request (the assistant rows that share message.id); parallel calls in one response are one
//            request. A request is poll-only when every tool call in it is a check, else mixed; a check without a
//            message id is an unknown request.
//   reported an episode with at least REPORT_MIN checks inside some REPORT_WINDOW_MS; the whole series then counts,
//            the first checks too. The length distribution covers every episode, so a later hint at 4 stays measurable.
// Only counts, times, ids, agent types and track labels are kept, never a command line, a pattern or file content.
//
// Pure (no I/O): the caller (cli/cost.mjs cmdCostPolls) lists and streams the transcripts.
// Tested in tests/orchestrator/lib/__tests__/pollGuard.test.ts.
// =============================================================

/** No check for this long ends an episode; also the window of the report threshold. */
const REPORT_WINDOW_MS = 60_000;
/** Checks inside REPORT_WINDOW_MS for an episode to be reported. */
const REPORT_MIN = 5;
/** The series length buckets (every episode). */
const LENGTH_BUCKETS = ['1-2', '3', '4', '5-9', '10+'];
/** The request and cache read totals of a transcript, each message id counted once. */
const TOTAL_FIELDS = ['requests', 'pollOnlyRequests', 'mixedRequests', 'unknownRequests', 'cacheRead', 'pollOnlyCacheRead'];

/** Commands that only read or filter (the first word of every segment of a check, lower case, no .exe). */
const READERS = new Set([
  'grep', 'egrep', 'fgrep', 'rg', 'tail', 'head', 'wc', 'cat', 'type', 'less', 'more', 'sort', 'uniq', 'cut', 'tr',
  'get-content', 'gc', 'select-string', 'sls', 'findstr', 'measure-object', 'select-object', 'sleep', 'start-sleep',
]);
/** The background output tools of the client, with the input field that names the task. */
const OUTPUT_TOOLS = { TaskOutput: 'task_id', BashOutput: 'bash_id' };
/** A word that is no file: a PowerShell parameter name before a path. */
const PATH_PARAMS = new Set(['-path', '-literalpath', '-filepath']);
/** Redirect targets that write nothing. */
const NULL_SINKS = new Set(['/dev/null', '$null', 'nul', 'null']);
// One way to match each option word (`-\S*\s+`), so a long run of `--a` words cannot backtrack exponentially; the
// text tested is also cut to MATCH_MAX characters (here, in startResult and in noticeOf).
const ORCHESTRATOR_CHECK = /(?:^|[\s;&|(])(?:ravenseat|\S*queue\.mjs)\s+(?:-\S*\s+)*(pulse-check|status|state)\b/i;
const MATCH_MAX = 2000;
const head = (s) => String(s ?? '').slice(0, MATCH_MAX);
// cicd-RV27 (review TOKEN-POLL-MEASURE security L2): a check past character MATCH_MAX is still found. Each later
// `ravenseat` or `queue.mjs` word (at most PAST_MAX of them) is tested with the same pattern anchored at its own start,
// on a MATCH_MAX slice, so the work stays linear in the text length.
const ORCHESTRATOR_AT = /^(?:ravenseat|\S*queue\.mjs)\s+(?:-\S*\s+)*(pulse-check|status|state)\b/i;
const SEPARATOR = /[\s;&|(]/;
const PAST_MAX = 64;
const PATH_BACK = 300;
function orchestratorCheckPast(s) {
  const words = /ravenseat|queue\.mjs/gi;
  words.lastIndex = MATCH_MAX - PATH_BACK;
  for (let n = 0, m = words.exec(s); m && n < PAST_MAX; m = words.exec(s), n++) {
    const i = m.index;
    let st = i;
    if (/^queue/i.test(m[0])) while (st > 0 && i - st < PATH_BACK && !SEPARATOR.test(s[st - 1])) st--;
    if (st > 0 && !SEPARATOR.test(s[st - 1])) continue;
    if (ORCHESTRATOR_AT.test(s.slice(st, i + MATCH_MAX))) return true;
  }
  return false;
}
const isOrchestratorCommand = (command) => {
  const s = String(command ?? '');
  return ORCHESTRATOR_CHECK.test(head(s)) || (s.length > MATCH_MAX && orchestratorCheckPast(s));
};
const TASK_FILE = /[\\/]tasks[\\/]([A-Za-z0-9_-]+)\.output$/;

/**
 * Splits a shell line into segments of words (quotes kept out, operators split). unsafe: a command substitution, a
 * variable or a glob outside single quotes, so the words do not tell what is read. Never throws.
 * @returns {{ segments: string[][], redirects: { op: string, target: string|null }[], unsafe: boolean }}
 */
function tokenize(command) {
  const s = String(command ?? '');
  const segments = [[]];
  const redirects = [];
  let unsafe = false;
  let word = null;
  let pendingRedirect = null;
  const seg = () => segments[segments.length - 1];
  const end = () => {
    if (word == null) return;
    if (pendingRedirect) {
      redirects.push({ op: pendingRedirect, target: word });
      pendingRedirect = null;
    } else seg().push(word);
    word = null;
  };
  const split = () => {
    end();
    if (pendingRedirect) {
      redirects.push({ op: pendingRedirect, target: null });
      pendingRedirect = null;
    }
    if (seg().length) segments.push([]);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return { segments, redirects, unsafe: true };
      word = (word ?? '') + s.slice(i + 1, j);
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      let out = '';
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === '\\' && s[j + 1] === '"') {
          out += '"';
          j++;
        } else {
          if (s[j] === '`' || (s[j] === '$' && /[({A-Za-z_]/.test(s[j + 1] ?? ''))) unsafe = true;
          out += s[j];
        }
      }
      if (j >= s.length) return { segments, redirects, unsafe: true };
      word = (word ?? '') + out;
      i = j;
    } else if (c === ' ' || c === '\t') end();
    else if (c === '\n' || c === '\r' || c === ';' || c === '|' || c === '&') {
      // `&> f` (stdout and stderr to a file); `2>&1` is handled at the `>`.
      if (c === '&' && s[i + 1] === '>') {
        end();
        pendingRedirect = '&>';
        i++;
        continue;
      }
      split();
      if ((c === '|' || c === '&') && s[i + 1] === c) i++;
    } else if (c === '>' || (c === '<' && s[i + 1] !== '(')) {
      // An optional stream number or * before it: `2>`, `*>`, `1>>`.
      if (word != null && /^(?:\d|\*)$/.test(word)) word = null;
      else end();
      let op = c;
      if (s[i + 1] === '>') {
        op += '>';
        i++;
      }
      if (s[i + 1] === '&') {
        redirects.push({ op: `${op}&`, target: null });
        i++;
        while (/\d/.test(s[i + 1] ?? '')) i++;
        continue;
      }
      pendingRedirect = op;
    } else if (c === '`' || (c === '<' && s[i + 1] === '(')) {
      unsafe = true;
      word = (word ?? '') + c;
    } else if (c === '$' && /^\$null\b/i.test(s.slice(i))) {
      // PowerShell's null sink (`2>$null`), no variable.
      word = (word ?? '') + s.slice(i, i + 5);
      i += 4;
    } else {
      // `*>` is PowerShell's all-streams redirect, no glob.
      if (c === '$' || c === '?' || c === '{' || (c === '*' && s[i + 1] !== '>')) unsafe = true;
      word = (word ?? '') + c;
    }
  }
  split();
  if (!seg().length) segments.pop();
  return { segments, redirects, unsafe };
}

/**
 * A path as a key: forward slashes, `.` and `..` folded, a relative path joined to cwd, Git Bash `/c/...` as `c:/...`,
 * lower case for a drive path. null for an empty value.
 */
function normalizePath(p, cwd = null) {
  let s = String(p ?? '').trim().replace(/\\/g, '/');
  if (!s) return null;
  const gitBash = /^\/([a-zA-Z])(\/.*)?$/.exec(s);
  if (gitBash) s = `${gitBash[1]}:${gitBash[2] ?? '/'}`;
  const abs = /^[a-zA-Z]:\//.test(s) || s.startsWith('/');
  if (!abs && cwd) s = `${normalizePath(cwd) ?? ''}/${s}`;
  const drive = /^([a-zA-Z]:)\//.exec(s);
  const head = drive ? drive[1] : s.startsWith('/') ? '' : null;
  const rest = drive ? s.slice(3) : s.startsWith('/') ? s.slice(1) : s;
  const parts = [];
  for (const x of rest.split('/')) {
    if (!x || x === '.') continue;
    if (x === '..') parts.pop();
    else parts.push(x);
  }
  const out = head == null ? parts.join('/') : `${head}/${parts.join('/')}`;
  return drive ? out.toLowerCase() : out;
}

const bareCommand = (w) => String(w ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.exe$/, '');

/** The files a background start writes: its redirect targets and tee/Tee-Object/Out-File files (normalized). */
function startFiles(command, cwd = null) {
  const t = tokenize(command);
  const out = new Set();
  for (const r of t.redirects)
    if (r.target && /^(?:>|>>|&>)$/.test(r.op) && !NULL_SINKS.has(r.target.toLowerCase())) out.add(normalizePath(r.target, cwd));
  for (const words of t.segments) {
    const cmd = bareCommand(words[0]);
    if (cmd !== 'tee' && cmd !== 'tee-object' && cmd !== 'out-file') continue;
    const files = words.slice(1).filter((w) => !w.startsWith('-') || PATH_PARAMS.has(w.toLowerCase()));
    for (const w of files) if (!PATH_PARAMS.has(w.toLowerCase())) out.add(normalizePath(w, cwd));
  }
  out.delete(null);
  return [...out];
}

/** Is this call the orchestrator's own pulse-check, status or state? */
const isOrchestratorCheck = (name, input) =>
  (name === 'Bash' || name === 'PowerShell') && isOrchestratorCommand(typeof input?.command === 'string' ? input.command : '');

/** A word that names a file (a slash, a backslash or a drive), as opposed to a pattern or a number. */
const pathLike = (w) => /[\\/]/.test(w) || /^[a-zA-Z]:/.test(w);

/**
 * The poll target of one tool call, or null (stay out). `known(key)` tells whether a normalized file is a known run
 * file; a client output file `.../tasks/<id>.output` and TaskOutput/BashOutput name the task directly.
 * @returns {{ file: string } | { task: string } | null}
 */
function pollTarget(name, input, { cwd = null, known = () => false } = {}) {
  if (!name || !input || typeof input !== 'object') return null;
  const asFile = (raw) => {
    const f = normalizePath(raw, cwd);
    if (!f) return null;
    const m = TASK_FILE.exec(f);
    if (m) return { task: m[1], file: f };
    return known(f) ? { file: f } : null;
  };
  if (OUTPUT_TOOLS[name]) {
    const id = input[OUTPUT_TOOLS[name]];
    return typeof id === 'string' && id ? { task: id } : null;
  }
  if (name === 'Read') return typeof input.file_path === 'string' ? asFile(input.file_path) : null;
  if (name === 'Grep') return typeof input.path === 'string' ? asFile(input.path) : null;
  if (name !== 'Bash' && name !== 'PowerShell') return null;
  if (input.run_in_background === true) return null;
  const command = typeof input.command === 'string' ? input.command : '';
  if (!command || isOrchestratorCommand(command)) return null;
  const t = tokenize(command);
  if (t.unsafe || !t.segments.length) return null;
  if (t.redirects.some((r) => r.target && !NULL_SINKS.has(r.target.toLowerCase()))) return null;
  let target = null;
  for (const words of t.segments) {
    if (!READERS.has(bareCommand(words[0]))) return null;
    for (const w of words.slice(1)) {
      if (w.startsWith('-') && !pathLike(w)) continue;
      const hit = asFile(w);
      if (!hit) {
        if (pathLike(w)) return null; // an unknown file next to the known one: ambiguous
        continue;
      }
      const key = hit.task ? `task:${hit.task}` : `file:${hit.file}`;
      const prev = target && (target.task ? `task:${target.task}` : `file:${target.file}`);
      if (prev && prev !== key) return null; // several targets
      target = hit;
    }
  }
  return target;
}

/** The task id and output file a background start's result names, or null. */
function startResult(text) {
  // cicd-RV27: each phrase is matched on a MATCH_MAX slice from where it occurs, so a long result still gives its file.
  const full = String(text ?? '');
  const from = (phrase) => {
    const at = phrase.exec(full)?.index ?? -1;
    return at < 0 ? '' : full.slice(at, at + MATCH_MAX);
  };
  const id = /running in background with ID:\s*([A-Za-z0-9_-]+)/i.exec(from(/running in background with ID:/i))?.[1] ?? null;
  const file = /Output is being written to:\s*(.+?\.output)\b/i.exec(from(/Output is being written to:/i))?.[1] ?? null;
  return id || file ? { id, file } : null;
}

/** The task id and tool use id of a completion notice in a row, or null. */
function noticeOf(raw, e) {
  const texts = [e?.text, raw?.attachment?.prompt, typeof raw?.content === 'string' ? raw.content : null];
  for (const full of texts) {
    const at = typeof full === 'string' ? full.indexOf('<task-notification>') : -1;
    if (at < 0) continue;
    const t = head(full.slice(at));
    const task = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(t)?.[1] ?? null;
    const tool = /<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/.exec(t)?.[1] ?? null;
    if (task || tool) return { task, tool };
  }
  return null;
}

// ---- The hook's hint (TOKEN-POLL-HINT, hook-track-context.mjs) ----
// One call at a time, no transcript: the hook keeps `poll` in the agent's state file and passes it back here.
//   start    a background Bash/PowerShell call of a known test command with a redirect (or tee) to a file: the file
//            joins `jobs` (the last HINT_JOBS only) and becomes the target with no window yet.
//   check    pollTarget against those jobs (or the client's own task output). The first check starts a fixed
//            HINT_WINDOW_MS window; the HINT_AT-th check inside it gives the one hint of the episode. A check less than
//            PARALLEL_GAP_MS after the previous counted one is a parallel call of the same request and is not counted.
//   anything else: null, so the hook writes nothing for it.

/** The hook's episode window, fixed from the first check. */
const HINT_WINDOW_MS = REPORT_WINDOW_MS;
/** The check inside the window that gives the hint. */
const HINT_AT = 4;
/** A check this soon after the previous counted one belongs to the same request (parallel calls). */
const PARALLEL_GAP_MS = 2000;
/** Background test jobs remembered for their redirected logs. */
const HINT_JOBS = 2;
const HINT_AGENTS = new Set(['track', 'track-d']);
const HINT_TOOLS = new Set(['Read', 'Grep', 'Bash', 'PowerShell', 'TaskOutput', 'BashOutput']);
/** Words that make a line a test run (bare command or argument, lower case). */
const TEST_WORDS = new Set(['vitest', 'jest', 'mocha', 'pytest', 'playwright', 'test', 'redteam', 'gates']);

/** Does this line run tests? (a test runner word, `test:*`, or a test script or test file name) */
function isTestCommand(command) {
  for (const words of tokenize(command).segments)
    for (const w of words) {
      const b = bareCommand(w);
      if (TEST_WORDS.has(b) || /^test[-_.:]/.test(b) || /[-_.]test\.[cm]?[jt]sx?$/.test(b)) return true;
    }
  return false;
}

const hintText = (ms) =>
  `Four checks of the same test log in ${Math.max(1, Math.round(ms / 1000))} seconds. Wait for the completion notice or continue independent work.`;

/** The stored poll state, checked field by field; anything broken reads as empty. */
function cleanPoll(p) {
  const empty = { target: null, startedAt: null, lastAt: null, count: 0, hinted: false, jobs: [] };
  if (!p || typeof p !== 'object' || Array.isArray(p)) return empty;
  const num = (x) => (Number.isFinite(x) ? x : null);
  return {
    target: typeof p.target === 'string' && p.target ? p.target : null,
    startedAt: num(p.startedAt),
    lastAt: num(p.lastAt),
    count: Number.isInteger(p.count) && p.count >= 0 ? p.count : 0,
    hinted: p.hinted === true,
    jobs: Array.isArray(p.jobs) ? p.jobs.filter((j) => typeof j === 'string' && j).slice(-HINT_JOBS) : [],
  };
}

/**
 * One PostToolUse call of a track. Pure; the hook passes its stored `poll` and the clock.
 * @param {{ agentType: string, name: string, input: object, cwd?: string|null, poll?: unknown, now: number }} a
 * @returns {{ poll: object, hint: string|null } | null} null: nothing to store (every ordinary call).
 */
function pollStep({ agentType, name, input, cwd = null, poll = null, now } = {}) {
  if (!HINT_TOOLS.has(name) || !HINT_AGENTS.has(agentType) || !input || typeof input !== 'object') return null;
  if (!Number.isFinite(now)) return null;
  const p = cleanPoll(poll);
  if ((name === 'Bash' || name === 'PowerShell') && input.run_in_background === true) {
    const command = typeof input.command === 'string' ? input.command : '';
    if (!isTestCommand(command)) return null;
    const files = startFiles(command, cwd);
    if (!files.length) return null;
    const jobs = [...p.jobs.filter((j) => !files.includes(j)), ...files].slice(-HINT_JOBS);
    const target = `file:${jobs[jobs.length - 1]}`;
    return { poll: { target, startedAt: null, lastAt: null, count: 0, hinted: false, jobs }, hint: null };
  }
  const hit = pollTarget(name, input, { cwd, known: (f) => p.jobs.includes(f) });
  if (!hit) return null;
  const target = hit.task ? `task:${hit.task}` : `file:${hit.file}`;
  const open = p.target === target && p.startedAt != null && now >= p.startedAt && now - p.startedAt <= HINT_WINDOW_MS;
  if (!open) return { poll: { ...p, target, startedAt: now, lastAt: now, count: 1, hinted: false }, hint: null };
  if (p.hinted) return null; // said once: later checks in the episode cost nothing
  if (p.lastAt != null && now >= p.lastAt && now - p.lastAt < PARALLEL_GAP_MS) return null;
  const count = p.count + 1;
  const hint = count >= HINT_AT ? hintText(now - p.startedAt) : null;
  return { poll: { ...p, lastAt: now, count, hinted: Boolean(hint) }, hint };
}

const bucketOf = (n) => (n <= 2 ? '1-2' : n === 3 ? '3' : n === 4 ? '4' : n < 10 ? '5-9' : '10+');

/** Do some REPORT_MIN checks fall inside REPORT_WINDOW_MS? (checks without a time do not count toward it) */
function passes(ats) {
  const xs = ats.filter((x) => x != null).sort((a, b) => a - b);
  for (let i = 0; i + REPORT_MIN - 1 < xs.length; i++) if (xs[i + REPORT_MIN - 1] - xs[i] <= REPORT_WINDOW_MS) return true;
  return false;
}

/**
 * One streaming pass over one transcript (an iterable of JSONL lines or parsed rows).
 * @param {Iterable<string|object>} lines
 * @param {{ session?: string|null, agent?: string|null, type?: string|null, track?: string|null, main?: boolean, since?: number|null }} [meta]
 *   main: a main session: only the orchestrator checks count, never an episode.
 * @returns {object} { session, agent, type, track, main, checks, afterDone, starts, orchestrator: { calls, requests },
 *   episodes: reported episode summaries, lengths: per bucket over every episode }
 */
function analyzePolls(lines, meta = {}) {
  const E = require('./clients/claude/entries.js');
  const main = meta.main === true;
  const since = meta.since ?? null;
  const out = {
    session: meta.session ?? null,
    agent: meta.agent ?? null,
    type: meta.type || 'unknown',
    track: meta.track ?? null,
    main,
    checks: 0,
    afterDone: 0,
    starts: 0,
    orchestrator: { calls: 0, requests: 0 },
    episodes: [],
    lengths: Object.fromEntries(LENGTH_BUCKETS.map((b) => [b, 0])),
    totals: Object.fromEntries(TOTAL_FIELDS.map((f) => [f, 0])),
  };
  const runs = new Map(); // run key -> { key, task, done }
  const fileRun = new Map(); // normalized file -> run key
  const taskRun = new Map(); // task id -> run key
  const startTool = new Map(); // tool use id of the start -> run key
  const messages = new Map(); // message id -> { tools: Set, checks: Set, cacheRead }
  const orchestratorRequests = new Set();
  const open = new Map(); // agent + run key -> episode
  const closed = [];
  const seenTools = new Set();
  let trackText = !out.track && !main;
  const close = (k) => {
    const ep = open.get(k);
    if (!ep) return;
    open.delete(k);
    closed.push(ep);
  };
  const closeRun = (runKey) => {
    for (const k of [...open.keys()]) if (open.get(k).run === runKey) close(k);
  };
  // A file belongs to the agent that started the run (two agents may write the same file name).
  const fk = (agent, f) => `${agent}\u0000${f}`;
  const newRun = (key, files, agent) => {
    for (const f of files) {
      const old = fileRun.get(fk(agent, f));
      if (old && old !== key) closeRun(old); // a new run of the same file ends the old episode
      fileRun.set(fk(agent, f), key);
    }
    if (!runs.has(key)) runs.set(key, { key, task: null, done: false });
  };
  for (const line of lines ?? []) {
    const raw = typeof line === 'string' ? E.parse(line) : line;
    if (!raw || typeof raw !== 'object') continue;
    const e = E.entry(raw);
    // Before the window: still read for the jobs (starts, their results, completion notices), so a test started
    // earlier and checked inside the window is known; checks, requests and cache read count only from `since`.
    const before = since != null && e.at != null && e.at < since;
    const agent = (typeof raw.agentId === 'string' && raw.agentId) || out.agent || '-';
    const notice = noticeOf(raw, e);
    if (notice) {
      const key = (notice.task && taskRun.get(notice.task)) || (notice.tool && startTool.get(notice.tool)) || null;
      const run = key ? runs.get(key) : null;
      if (run) {
        run.done = true;
        closeRun(key);
      } else if (notice.task) {
        // A notice for a task this transcript never saw start (an earlier window): it is done all the same.
        runs.set(`task:${notice.task}`, { key: `task:${notice.task}`, task: notice.task, done: true });
        taskRun.set(notice.task, `task:${notice.task}`);
      }
      continue;
    }
    if (trackText && e.kind === 'user' && !e.meta && e.text) {
      out.track = require('./timeCost.js').trackFromText(e.text);
      trackText = false;
    }
    if (e.kind === 'user') {
      for (const r of (e.parts ?? []).filter((x) => x.kind === 'result')) {
        const key = startTool.get(r.id);
        if (!key) continue;
        const res = startResult(E.resultText(r.content));
        if (!res) continue;
        const run = runs.get(key);
        if (res.id) {
          run.task = res.id;
          taskRun.set(res.id, key);
        }
        if (res.file) newRun(key, [normalizePath(res.file, e.cwd)], agent);
      }
      continue;
    }
    if (e.kind !== 'assistant' || !e.hasMessage || e.synthetic) continue;
    if (before) {
      if (main) continue;
      for (const t of e.tools ?? []) {
        if (!t.id || seenTools.has(t.id)) continue;
        if ((t.name === 'Bash' || t.name === 'PowerShell') && t.input?.run_in_background === true) {
          seenTools.add(t.id);
          startTool.set(t.id, `start:${t.id}`);
          newRun(`start:${t.id}`, startFiles(t.input.command, e.cwd), agent);
        }
      }
      continue;
    }
    const mid = e.messageId || null;
    let m = mid ? messages.get(mid) : null;
    if (mid && !m) {
      m = { tools: new Set(), checks: new Set(), cacheRead: 0 };
      messages.set(mid, m);
    }
    if (m && e.usage && Number.isFinite(Number(e.usage.cacheRead))) m.cacheRead = Number(e.usage.cacheRead);
    for (const t of e.tools ?? []) {
      if (!t.id || seenTools.has(t.id)) continue;
      seenTools.add(t.id);
      if (m) m.tools.add(t.id);
      if (isOrchestratorCheck(t.name, t.input)) {
        out.orchestrator.calls++;
        if (mid) orchestratorRequests.add(mid);
        continue;
      }
      if (main) continue;
      if ((t.name === 'Bash' || t.name === 'PowerShell') && t.input?.run_in_background === true) {
        const key = `start:${t.id}`;
        startTool.set(t.id, key);
        newRun(key, startFiles(t.input.command, e.cwd), agent);
        out.starts++;
        continue;
      }
      const hit = pollTarget(t.name, t.input, { cwd: e.cwd, known: (f) => fileRun.has(fk(agent, f)) });
      if (!hit) continue;
      let key = hit.task ? taskRun.get(hit.task) : null;
      if (!key && hit.file) key = fileRun.get(fk(agent, hit.file)) ?? null;
      if (!key && hit.task) {
        // The client's output of a task whose start this transcript does not show: the task id is the run.
        key = `task:${hit.task}`;
        runs.set(key, { key, task: hit.task, done: false });
        taskRun.set(hit.task, key);
      }
      const run = key ? runs.get(key) : null;
      if (!run) continue;
      if (run.done) {
        out.afterDone++;
        continue;
      }
      out.checks++;
      if (m) m.checks.add(t.id);
      const k = `${agent}\u0000${key}`;
      let ep = open.get(k);
      if (ep && e.at != null && ep.last != null && e.at - ep.last > REPORT_WINDOW_MS) {
        close(k);
        ep = null;
      }
      if (!ep) {
        ep = { agent, run: key, task: run.task, ats: [], msgs: new Set(), unknownRequests: 0, first: e.at, last: e.at };
        open.set(k, ep);
      }
      ep.task = run.task ?? ep.task;
      ep.ats.push(e.at);
      if (mid) ep.msgs.add(mid);
      else ep.unknownRequests++;
      if (e.at != null) {
        ep.first = ep.first ?? e.at;
        ep.last = e.at;
      }
    }
  }
  for (const k of [...open.keys()]) close(k);
  out.orchestrator.requests = orchestratorRequests.size;
  const pollOnlyMsg = (m) => m.tools.size > 0 && [...m.tools].every((x) => m.checks.has(x));
  const reportedMsgs = new Set();
  for (const ep of closed) {
    out.lengths[bucketOf(ep.ats.length)]++;
    if (!passes(ep.ats)) continue;
    let pollOnly = 0;
    let mixed = 0;
    let cacheRead = 0;
    let pollOnlyCacheRead = 0;
    for (const id of ep.msgs) {
      reportedMsgs.add(id);
      const m = messages.get(id);
      cacheRead += m.cacheRead;
      if (pollOnlyMsg(m)) {
        pollOnly++;
        pollOnlyCacheRead += m.cacheRead;
      } else mixed++;
    }
    out.totals.unknownRequests += ep.unknownRequests;
    out.episodes.push({
      agent: ep.agent,
      task: ep.task,
      checks: ep.ats.length,
      requests: ep.msgs.size + ep.unknownRequests,
      pollOnlyRequests: pollOnly,
      mixedRequests: mixed,
      unknownRequests: ep.unknownRequests,
      cacheRead,
      pollOnlyCacheRead,
      seconds: ep.first != null && ep.last != null ? Math.round((ep.last - ep.first) / 1000) : null,
    });
  }
  // The transcript's totals: each message id once, however many episodes it is in.
  const tt = out.totals;
  for (const id of reportedMsgs) {
    const m = messages.get(id);
    tt.cacheRead += m.cacheRead;
    if (pollOnlyMsg(m)) {
      tt.pollOnlyRequests++;
      tt.pollOnlyCacheRead += m.cacheRead;
    } else tt.mixedRequests++;
  }
  tt.requests = reportedMsgs.size + tt.unknownRequests;
  return out;
}

/**
 * Adds up the per-transcript results. scan: { files, bytes, skipped } of the subagent transcripts (and mainScan of
 * the main sessions); budgetCut: the read budget or the file cap left files out.
 */
function sumPolls(parts, { scan = null, mainScan = null } = {}) {
  const t = {
    episodes: 0,
    checks: 0,
    requests: 0,
    pollOnlyRequests: 0,
    mixedRequests: 0,
    unknownRequests: 0,
    cacheRead: 0,
    pollOnlyCacheRead: 0,
    allChecks: 0,
    afterDone: 0,
    starts: 0,
  };
  const lengths = Object.fromEntries(LENGTH_BUCKETS.map((b) => [b, 0]));
  const types = new Map();
  const tracks = new Map();
  const agents = new Map();
  const orchestrator = { calls: 0, requests: 0, agentCalls: 0 };
  let longest = null;
  for (const p of parts ?? []) {
    if (p.main) {
      orchestrator.calls += p.orchestrator.calls;
      orchestrator.requests += p.orchestrator.requests;
      continue;
    }
    orchestrator.agentCalls += p.orchestrator.calls;
    t.allChecks += p.checks;
    t.afterDone += p.afterDone;
    t.starts += p.starts;
    for (const b of LENGTH_BUCKETS) lengths[b] += p.lengths[b];
    const type = p.type || 'unknown';
    const ty = types.get(type) ?? { type, transcripts: 0, episodes: 0, checks: 0, pollOnlyCacheRead: 0 };
    ty.transcripts++;
    types.set(type, ty);
    // Requests and cache read once per message id of the transcript (p.totals), even when one request checked two
    // jobs and so sits in two episodes; the per-episode figures may show it twice.
    const pt = p.totals ?? {};
    for (const f of TOTAL_FIELDS) t[f] += pt[f] ?? 0;
    ty.pollOnlyCacheRead += pt.pollOnlyCacheRead ?? 0;
    const label = p.track ?? `agent:${p.agent ?? '-'}`;
    if (p.episodes.length) {
      const tr = tracks.get(label) ?? { track: label, episodes: 0, checks: 0, pollOnlyCacheRead: 0 };
      tr.pollOnlyCacheRead += pt.pollOnlyCacheRead ?? 0;
      tracks.set(label, tr);
      // cicd-RV27 (review TOKEN-POLL-MEASURE gap L2, point 4): the top agents, one row per agent id beside its track.
      const id = p.agent ?? '-';
      const ag = agents.get(id) ?? { agent: id, type, track: p.track ?? null, episodes: 0, checks: 0, pollOnlyCacheRead: 0 };
      ag.episodes += p.episodes.length;
      ag.checks += p.episodes.reduce((s, ep) => s + ep.checks, 0);
      ag.pollOnlyCacheRead += pt.pollOnlyCacheRead ?? 0;
      agents.set(id, ag);
    }
    for (const ep of p.episodes) {
      t.episodes++;
      t.checks += ep.checks;
      ty.episodes++;
      ty.checks += ep.checks;
      const tr = tracks.get(label);
      tr.episodes++;
      tr.checks += ep.checks;
      if (!longest || ep.checks > longest.checks)
        longest = { checks: ep.checks, seconds: ep.seconds, requests: ep.requests, type, track: label, session: p.session, agent: ep.agent };
    }
  }
  const byCost = (a, b) => b.pollOnlyCacheRead - a.pollOnlyCacheRead || b.checks - a.checks;
  const cut = (s) => Boolean(s && s.skipped > 0);
  return {
    threshold: { checks: REPORT_MIN, windowMs: REPORT_WINDOW_MS },
    totals: t,
    lengths,
    longest,
    types: [...types.values()].sort((a, b) => byCost(a, b) || a.type.localeCompare(b.type)),
    tracks: [...tracks.values()].sort((a, b) => byCost(a, b) || a.track.localeCompare(b.track)),
    agents: [...agents.values()].sort((a, b) => byCost(a, b) || a.agent.localeCompare(b.agent)),
    orchestrator,
    scan,
    mainScan,
    budgetCut: cut(scan) || cut(mainScan),
  };
}

const k = (x) => (x == null ? '-' : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1000 ? `${Math.round(x / 1000)}k` : String(Math.round(x)));

/** The short report (about 2,000 characters at most). */
function pollLines(r, { label = '' } = {}) {
  const t = r.totals;
  const out = [
    `Polling of running tests${label ? ` (${label})` : ''}: ${t.episodes} episode(s) of >=${r.threshold.checks} checks in ${r.threshold.windowMs / 1000} s, ${t.checks} checks, ${t.requests} requests`,
    `  poll-only requests ${t.pollOnlyRequests} (cache read ${k(t.pollOnlyCacheRead)}), mixed ${t.mixedRequests}, unknown ${t.unknownRequests}; all requests in episodes read ${k(t.cacheRead)}`,
    `  series lengths (all episodes): ${LENGTH_BUCKETS.map((b) => `${b}: ${r.lengths[b]}`).join(', ')}; checks after the completion notice ${t.afterDone}; background starts ${t.starts}`,
  ];
  if (r.longest)
    out.push(`  longest: ${r.longest.checks} checks, ${r.longest.requests} requests in ${r.longest.seconds ?? '-'} s (${r.longest.type}, ${String(r.longest.track).slice(0, 30)})`);
  if (r.types.length)
    out.push(`Agent types: ${r.types.slice(0, 10).map((x) => `${x.type} ${x.episodes} ep/${x.transcripts} files`).join(', ')}${r.types.length > 10 ? ` (+${r.types.length - 10} in --json)` : ''}`);
  const tops = r.tracks.slice(0, 5);
  if (tops.length) out.push(`Top tracks: ${tops.map((x) => `${String(x.track).slice(0, 28)} ${x.episodes} ep ${x.checks} checks ${k(x.pollOnlyCacheRead)}`).join('; ')}`);
  const topAgents = (r.agents ?? []).slice(0, 5);
  if (topAgents.length)
    out.push(
      `Top agents: ${topAgents.map((x) => `${String(x.agent).slice(0, 18)} (${String(x.type).slice(0, 16)}${x.track ? `, ${String(x.track).slice(0, 16)}` : ''}) ${x.episodes} ep ${x.checks} checks ${k(x.pollOnlyCacheRead)}`).join('; ')}`,
    );
  const o = r.orchestrator;
  out.push(`Orchestrator pulse-check/status/state (planned, not agent polling): ${o.calls} calls in ${o.requests} requests; by subagents ${o.agentCalls}`);
  const s = r.scan ?? { files: 0, bytes: 0, skipped: 0 };
  const ms = r.mainScan;
  out.push(
    `Read: ${s.files} subagent transcript(s), ${k(s.bytes)} bytes, ${s.skipped} skipped${ms ? `; main sessions ${ms.files} read, ${ms.skipped} skipped` : ''}`,
  );
  if (r.budgetCut) out.push('  COVERAGE INCOMPLETE: the read budget or the file cap left transcripts out (see skipped); use a shorter --since.');
  return out;
}

module.exports = {
  REPORT_WINDOW_MS,
  REPORT_MIN,
  LENGTH_BUCKETS,
  tokenize,
  normalizePath,
  startFiles,
  pollTarget,
  isOrchestratorCheck,
  startResult,
  HINT_WINDOW_MS,
  HINT_AT,
  PARALLEL_GAP_MS,
  isTestCommand,
  cleanPoll,
  pollStep,
  analyzePolls,
  sumPolls,
  pollLines,
};
