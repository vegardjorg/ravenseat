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
 * nothing to do.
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

module.exports = { nextCommand, summaryLines };
