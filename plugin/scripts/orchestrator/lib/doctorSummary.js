// =============================================================
// lib/doctorSummary.js: the closing block of `ravenseat doctor`: only the FAIL and WARN rows, FAIL first, each with
// one next command (B7-UPGRADE-SIMPLIFY, audit bolk 7 section 4.2 point 4).
//
//   nextCommand(fix, { cli })      the one command in a row's fix text (or its first clause when it names none)
//   summaryLines(checks, { cli })  the block's lines; [] when no row is FAIL or WARN
//
// Why: doctor prints 40 or more rows in the order the checks run, and a fix text often names several commands in prose
// ("a, then b; or c"). The owner had to read every row to find the two that matter. The block repeats only the rows
// that need action, each with the first command its fix names, so the next step is one copy away.
// Friction: none; a few lines at the end, only when something is FAIL or WARN. Read only, 0 tokens, stops nothing. No
// setting: it repeats rows doctor already prints.
//
// Used by: cli/doctor.mjs (after the totals line). Tested in: tests/orchestrator/lib/__tests__/doctorSummary.test.ts.
// =============================================================
'use strict';

/**
 * The words a command starts with, each with the pattern its next word must match, so prose such as "git is on PATH"
 * or "node is found" is not taken for a command.
 */
const PROGRAMS = {
  ravenseat: /^[a-z][\w:-]*$/,
  claude: /^(plugin|--continue|mcp|config|update)$/,
  git: /^(add|branch|checkout|commit|config|fetch|init|log|merge|pull|push|reset|rm|stash|status|switch|worktree|-C)$/,
  node: /^("|--|\S+\.(mjs|cjs|js)$)/,
  npm: /^(install|i|ci|run|exec|uninstall|update)$/,
  npx: /^\S+$/,
  pnpm: /^(install|i|add|run|exec|store)$/,
  yarn: /^(install|add|run)?$/,
  gh: /^(auth|issue|pr|run|api|repo)$/,
};

/** Text after which a command ends: the next clause, an aside in brackets, or the end of a sentence. */
const ENDS = [';', ', ', ' (', '. ', ' or ', ' then ', ' and ', ' to ', ' if ', ' when ', ' until ', ' so ', ' which '];

/** The command that starts at `start` in `text`, cut at the first end outside quotes (or a bracket it did not open). */
function cutAt(text, start, quotes = true) {
  let quote = null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    // A double quote or backtick wraps a path or a command; an apostrophe in prose (the plugin's) is no quote.
    if (quotes && (ch === '"' || ch === '`')) {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')' && depth-- === 0) return text.slice(start, i);
    if (ENDS.some((e) => text.startsWith(e, i))) return text.slice(start, i);
  }
  // A quote that never closes was no quote: cut again without them.
  return quote && quotes ? cutAt(text, start, false) : text.slice(start);
}

/** Trailing punctuation a sentence left on the command. */
const trim = (s) => s.trim().replace(/[.,:]+$/, '').trim();

/**
 * The first command in a fix text, as one line. A command is a known program (ravenseat or the cli name, claude, git,
 * node, npm, npx, pnpm, yarn, gh) followed by a word that fits it, or a Claude Code slash command (/reload-plugins,
 * /ravenseat:...). Text in backticks is preferred when it holds one. Without a command, the fix's first clause (an action
 * in words); without a fix, a pointer to the row.
 * @param {string|null|undefined} fix
 * @param {{ cli?: string, name?: string }} [o]
 * @returns {string}
 */
function nextCommand(fix, { cli = 'ravenseat', name = '' } = {}) {
  const text = String(fix ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return `${cli} doctor --json (the ${name || 'row'} row in full)`;
  const programs = { ...PROGRAMS };
  // A vendored install's cli is a node command line; a plain other name counts as ravenseat does.
  if (cli && !cli.includes(' ') && !programs[cli]) programs[cli] = PROGRAMS.ravenseat;
  const isCommand = (s) => {
    if (/^\/(reload-plugins|ravenseat:[\w-]+)/.test(s)) return true;
    if (cli && cli.includes(' ') && s.startsWith(cli)) return true;
    const [first, second = ''] = s.split(' ');
    const next = programs[first];
    return !!next && next.test(second);
  };
  // Backticks first: the fix text marks the command itself.
  for (const m of text.matchAll(/`([^`]+)`/g)) if (isCommand(m[1].trim())) return trim(m[1]);
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && !/[\s(:"']/.test(text[i - 1])) continue;
    const rest = text.slice(i);
    if (!isCommand(rest)) continue;
    const cmd = trim(cutAt(text, i));
    if (cmd) return cmd;
  }
  return trim(cutAt(text, 0)) || text;
}

/** The row's message, shortened for the block. */
const short = (s, max = 80) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
};

/**
 * The closing block: a heading, then one line per FAIL and WARN row (FAIL first, doctor's order kept within each),
 * `  FAIL <name>: <message, short> -> <one command>`. The same name and command twice are said once. [] when there is
 * nothing to do. One next step per row, by design (RV74, kept): a row whose fix names no command (a manual step such as
 * rotating a key at the provider) gets the fix's first clause instead, since an invented command would be wrong; a row
 * with no fix points at its full doctor row (nextCommand).
 * @param {{ status: string, name: string, message?: string, fix?: string|null }[]} checks
 * @param {{ cli?: string }} [o]
 * @returns {string[]}
 */
function summaryLines(checks, { cli = 'ravenseat' } = {}) {
  const rows = (Array.isArray(checks) ? checks : []).filter((c) => c && (c.status === 'FAIL' || c.status === 'WARN'));
  if (!rows.length) return [];
  const ordered = [...rows.filter((c) => c.status === 'FAIL'), ...rows.filter((c) => c.status === 'WARN')];
  const seen = new Set();
  const out = [];
  for (const c of ordered) {
    const command = nextCommand(c.fix, { cli, name: c.name });
    const key = `${c.status}\u0000${c.name}\u0000${command}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`  ${c.status} ${c.name}: ${short(c.message)} -> ${command}`);
  }
  return ['', `Next steps (${out.length}, FAIL and WARN only, one command each):`, ...out];
}

// -------------------------------------------------------------
// CTX-DOCTOR-MCP-1: the MCP servers and plugins enabled in the user and project settings that recent sessions never
// used, with their rough share of the start context, so the owner can turn them off (follow-up to CTX-BASELINE-1).
//
//   contextUsage(text)                 what one transcript (JSONL text) used and which instruction blocks it loaded
//   unusedContext({ settings, used, sizes })   the enabled servers and plugins no usage mark points to
//   unusedContextRows(facts, { cli })  [] or one INFO row for doctor and the tune advice list
//   readContextFacts({ root, ... })    reads the settings files and the newest transcripts (read only)
//
// Friction: none; one INFO line, read only, never changes a setting and never WARN or FAIL. No line without a session
// to judge from, so a fresh machine is never told everything is unused.
// -------------------------------------------------------------

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

/** Claude Code's tool-name form of a server or plugin name: anything outside [A-Za-z0-9_-] becomes _. */
const toolForm = (s) => String(s ?? '').replace(/[^A-Za-z0-9_-]/g, '_');

/** 12345 as "12,345". */
const thousands = (x) => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * What one transcript used: tool names (mcp__server__tool), skills and agents by their "plugin:name", and slash
 * commands; plus the size in characters of each MCP instruction block it loaded (mcp_instructions_delta rows). Names
 * and sizes only, never the text. A line that is no JSON (cut by a read limit) is skipped.
 * @param {string} text
 * @returns {{ used: string[], sizes: Record<string, number> }}
 */
function contextUsage(text) {
  const used = new Set();
  const sizes = {};
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('tool_use') && !line.includes('mcp_instructions_delta') && !line.includes('<command-name>')) continue;
    for (const m of line.matchAll(/<command-name>\/?([^<\s]+)<\/command-name>/g)) used.add(m[1]);
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // error-ignored: a line cut by the read limit; the rest still counts
    }
    const att = row?.attachment;
    if (row?.type === 'attachment' && att?.type === 'mcp_instructions_delta') {
      const names = Array.isArray(att.addedNames) ? att.addedNames : [];
      const blocks = Array.isArray(att.addedBlocks) ? att.addedBlocks : [];
      names.forEach((name, i) => {
        sizes[String(name)] = typeof blocks[i] === 'string' ? blocks[i].length : (sizes[String(name)] ?? 0);
      });
    }
    const content = row?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b?.type !== 'tool_use') continue;
      if (typeof b.name === 'string') used.add(b.name);
      for (const k of ['skill', 'subagent_type']) if (typeof b.input?.[k] === 'string') used.add(b.input[k]);
    }
  }
  return { used: [...used], sizes };
}

/** The enabled servers and plugins in a merged settings object: mcpServers (object or name list) minus the disabled ones,
 * and the enabledPlugins keys set to true. */
function enabledIn(settings) {
  const s = isObj(settings) ? settings : {};
  const off = new Set((Array.isArray(s.disabledMcpjsonServers) ? s.disabledMcpjsonServers : []).map(String));
  const servers = Array.isArray(s.mcpServers) ? s.mcpServers.map(String) : isObj(s.mcpServers) ? Object.keys(s.mcpServers) : [];
  const plugins = isObj(s.enabledPlugins) ? Object.keys(s.enabledPlugins).filter((k) => s.enabledPlugins[k] === true) : [];
  return { servers: [...new Set(servers.filter((n) => n && !off.has(n)))], plugins: [...new Set(plugins)] };
}

/**
 * The enabled MCP servers and plugins that no usage mark points to. A server counts as used by any mcp__<server>__ tool;
 * a plugin by an mcp__plugin_<plugin>_ tool or a "<plugin>:" skill, agent or command. The plugin named `own` (Ravenseat
 * itself, which runs this) is never listed. tokens: the measured instruction blocks / 4, or null when none was measured.
 * @param {{ settings?: object, used?: string[], sizes?: Record<string, number>, own?: string }} [o]
 * @returns {{ kind: 'MCP server'|'plugin', name: string, tokens: number|null }[]}
 */
function unusedContext({ settings, used = [], sizes = {}, own = 'ravenseat' } = {}) {
  const { servers, plugins } = enabledIn(settings);
  const marks = (Array.isArray(used) ? used : []).map(String);
  const sz = isObj(sizes) ? sizes : {};
  const tokens = (names) =>
    names.length ? Math.round(names.reduce((s, n) => s + (Number(sz[n]) || 0), 0) / 4) : null;
  const out = [];
  for (const name of servers) {
    const prefix = `mcp__${toolForm(name)}__`;
    if (marks.some((u) => u.startsWith(prefix))) continue;
    out.push({ kind: 'MCP server', name, tokens: tokens(name in sz ? [name] : []) });
  }
  for (const key of plugins) {
    const name = key.split('@')[0];
    if (!name || name === own) continue;
    const tool = `mcp__plugin_${toolForm(name)}_`;
    if (marks.some((u) => u.startsWith(tool) || u.startsWith(`${name}:`))) continue;
    out.push({ kind: 'plugin', name: key, tokens: tokens(Object.keys(sz).filter((n) => n.startsWith(`plugin:${name}:`))) });
  }
  return out;
}

/**
 * One INFO row (doctor row shape) naming the unused servers and plugins with their rough token cost, or [] when all are
 * used, none is enabled, or no session was read (`facts.sessions` 0: nothing to judge from).
 * @param {{ settings?: object, used?: string[], sizes?: Record<string, number>, sessions?: number }} facts
 * @param {{ cli?: string }} [o]
 * @returns {{ status: 'INFO', name: string, message: string, fix: string }[]}
 */
function unusedContextRows(facts, { cli = 'ravenseat' } = {}) {
  const f = isObj(facts) ? facts : {};
  const sessions = Number(f.sessions) || 0;
  if (sessions < 1) return [];
  const unused = unusedContext(f);
  if (!unused.length) return [];
  const cost = (u) => (u.tokens == null ? 'size not measured' : `about ${thousands(u.tokens)} tokens`);
  const total = unused.reduce((s, u) => s + (u.tokens ?? 0), 0);
  const list = unused.map((u) => `${u.kind} ${u.name} (${cost(u)})`).join(', ');
  return [
    {
      status: 'INFO',
      name: 'unused-context',
      message: `${unused.length} enabled MCP server(s) or plugin(s) not used in the last ${sessions} session(s): ${list}${total ? `; together about ${thousands(total)} tokens in every start context` : ''}. Recommend: turn them off, because each one loads into every session and agent whether it is used or not`,
      fix: `a plugin: claude plugin disable <name>; a server: /mcp in Claude Code, or list it in disabledMcpjsonServers in .claude/settings.json; nothing is changed here (${cli} doctor --json lists the row)`,
    },
  ];
}

const MB = 1024 * 1024;

/**
 * A transcript's text within `budget` bytes: the whole file when it fits, else its first and last half budget joined
 * by a newline (the head holds the start context, the tail the latest use; a line cut at either edge fails to parse
 * and is skipped by contextUsage). Null when the file cannot be read or the budget is 0.
 */
function readWithin(fs, file, budget) {
  const max = Math.floor(Number(budget) || 0);
  if (max <= 0) return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const read = (len, pos) => {
      const buf = Buffer.alloc(len);
      return buf.subarray(0, fs.readSync(fd, buf, 0, len, pos)).toString('utf8');
    };
    if (size <= max) return read(size, 0);
    const head = Math.ceil(max / 2);
    const tail = max - head;
    return `${read(head, 0)}\n${tail > 0 ? read(tail, size - tail) : ''}`;
  } catch {
    return null; // error-ignored: an unreadable transcript is skipped
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

/**
 * The facts unusedContextRows needs, read only: the settings (user ~/.claude/settings.json, then the project's
 * .claude/settings.json and .claude/settings.local.json, later wins for enabledPlugins; mcpServers from .mcp.json and
 * ~/.claude.json, top level and this project's entry) and the usage in the newest `maxFiles` main session transcripts
 * and their subagents (each whole up to `bytes`, a larger one its head and tail; all together at most `totalBytes`).
 * `sessions` counts main session transcripts only. A missing or broken file counts as empty. Paths can be given
 * (tests); the defaults are Claude Code's.
 * `host` is currentHost's { env, cursor } (HN-3b): without transcriptsDir the host session's adapter lists the files.
 * @param {{ root: string, claudeDir?: string, userConfigFile?: string, transcriptsDir?: string, maxFiles?: number, bytes?: number, totalBytes?: number, host?: object }} o
 * @returns {{ settings: object, used: string[], sizes: Record<string, number>, sessions: number }}
 */
function readContextFacts({ root, claudeDir, userConfigFile, transcriptsDir, maxFiles = 12, bytes = 8 * MB, totalBytes = 48 * MB, host } = {}) {
  const fs = require('fs');
  const path = require('path');
  const readJson = (p) => {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return null; // error-ignored: a missing or broken settings file counts as empty
    }
  };
  const dir = claudeDir ?? require('./clients/claude/folder.js').claudeDir();
  const moved = Boolean(process.env.RAVENSEAT_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR);
  const userFile = userConfigFile ?? path.join(moved ? dir : path.dirname(dir), '.claude.json');
  const layers = [path.join(dir, 'settings.json'), path.join(root, '.claude', 'settings.json'), path.join(root, '.claude', 'settings.local.json')].map(readJson);
  const enabledPlugins = {};
  const disabled = [];
  for (const l of layers) {
    if (!isObj(l)) continue;
    if (isObj(l.enabledPlugins)) Object.assign(enabledPlugins, l.enabledPlugins);
    if (Array.isArray(l.disabledMcpjsonServers)) disabled.push(...l.disabledMcpjsonServers);
  }
  const names = (o) => (isObj(o) && isObj(o.mcpServers) ? Object.keys(o.mcpServers) : []);
  const user = readJson(userFile);
  const servers = [...names(readJson(path.join(root, '.mcp.json'))), ...names(user)];
  if (isObj(user) && isObj(user.projects)) {
    const norm = (x) => path.resolve(String(x)).replace(/[\\/]+$/, '');
    const same = (p) => (process.platform === 'win32' ? norm(p).toLowerCase() === norm(root).toLowerCase() : norm(p) === norm(root));
    for (const [p, entry] of Object.entries(user.projects)) {
      if (!same(p)) continue;
      servers.push(...names(entry));
      if (Array.isArray(entry?.disabledMcpjsonServers)) disabled.push(...entry.disabledMcpjsonServers);
    }
  }
  let files = [];
  try {
    // The host session's adapter (lib/hostSession.js, HN-3b); a host without transcripts gives no files (not measured).
    const T = transcriptsDir ? require('./clients/claude/transcript.js') : require('./hostSession.js').hostPart('transcripts', host);
    files = T ? T.listTranscripts(transcriptsDir ?? T.transcriptsDir(root)) : [];
  } catch {
    files = []; // error-ignored: no transcripts, so no session to judge from and no row
  }
  const mtime = (f) => {
    try {
      return fs.statSync(f).mtimeMs;
    } catch {
      return -Infinity; // error-ignored: a file that went away sorts last
    }
  };
  // Only main session transcripts pick the newest sessions and count as sessions; a busy session writes many subagent
  // files, which would push older sessions out. The subagents of the picked sessions still count as use, after the
  // main files, within the same total budget.
  const newest = files
    .filter((t) => t.main !== false)
    .map((t) => ({ ...t, ms: mtime(t.file) }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, maxFiles);
  const picked = new Set(newest.map((t) => t.session));
  const subs = files.filter((t) => t.main === false && picked.has(t.session));
  const used = new Set();
  const sizes = {};
  const sessions = new Set();
  let left = Math.max(0, Number(totalBytes) || 0);
  for (const t of [...newest, ...subs]) {
    if (left <= 0) break;
    const text = readWithin(fs, t.file, Math.min(bytes, left));
    if (text == null) continue;
    left -= Buffer.byteLength(text);
    if (t.main !== false) sessions.add(t.session);
    const u = contextUsage(text);
    for (const n of u.used) used.add(n);
    for (const [n, c] of Object.entries(u.sizes)) sizes[n] = Math.max(sizes[n] ?? 0, c);
  }
  return {
    settings: { mcpServers: [...new Set(servers)], enabledPlugins, disabledMcpjsonServers: disabled },
    used: [...used],
    sizes,
    sessions: sessions.size,
  };
}

module.exports = { nextCommand, summaryLines, contextUsage, unusedContext, unusedContextRows, readContextFacts };
