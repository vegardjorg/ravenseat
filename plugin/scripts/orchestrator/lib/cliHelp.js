// =============================================================
// cliHelp.js: the help text for `ravenseat help` and the "Did you mean" line for a mistyped command.
//
// Why: `ravenseat help` used to print about 200 lines regex-filtered from the comment at the top of queue.mjs, and an unknown
// command printed one line with every command. Now `ravenseat help` prints a short hand-written list in groups, `ravenseat help all`
// the full list, `ravenseat help <command>` the lines for one command, and a typo gets a suggestion.
//
// Everything here is pure (strings in, strings out); QUEUE_COMMANDS is checked in __tests__/queueDispatch.test.ts. ravenseat.mjs and
// queue.mjs do the reading of files and the printing.
// =============================================================
'use strict';

/**
 * The short help: a few key commands per group, one line each. `cmd` is the command word ravenseat dispatches on (a queue.mjs
 * command or a ravenseat script/alias); the test checks that every one really exists. Keep it between 10 and 15 commands (15 since `issues`, owner 21.11.2026).
 */
const GROUPS = [
  {
    title: 'Get started',
    commands: [
      { cmd: 'setup', usage: 'setup', text: 'set this project up for the queue (run once)' },
      { cmd: 'add', usage: 'add --file task.json', text: 'add one task or a list' },
      { cmd: 'board', usage: 'board [open]', text: 'start the board (a local web page with the queue; it opens in your browser), or open it again' },
      { cmd: 'issues', usage: 'issues list | import <n>', text: 'GitHub issues as proposals (your gh login; nothing starts until you approve)' },
    ],
  },
  {
    title: 'Daily',
    commands: [
      { cmd: 'show', usage: 'show [--full]', text: 'what runs, what can start, and the counts' },
      { cmd: 'next', usage: 'next', text: 'what can start now (changes nothing)' },
      { cmd: 'info', usage: 'info <id> [--history | --discussion]', text: 'a short view of one task (--history: what happened with it; --discussion: what was said and decided)' },
      { cmd: 'pick', usage: 'pick <id> --by "<who>"', text: 'do a task yourself, outside the agents (--area "src/auth/**" --until tomorrow: keep them out of files you work in)' },
    ],
  },
  {
    title: 'Owner',
    commands: [
      { cmd: 'decide', usage: 'decide', text: 'everything waiting on you, most impact first (in Claude Code also /ravenseat:decide)' },
      { cmd: 'resolve', usage: 'resolve <q> --answer "..." | --choice <n>', text: 'answer one; waiting tasks get the answer' },
      { cmd: 'approve', usage: 'approve <id>', text: 'approve a task an agent proposed' },
    ],
  },
  {
    title: 'Orchestrator',
    commands: [
      { cmd: 'takeover', usage: 'takeover', text: 'the status picture for a new orchestrator session' },
      { cmd: 'fill', usage: 'fill --scratchpad <dir>', text: 'start as many tracks as the limits allow' },
      { cmd: 'receive', usage: 'receive <id>', text: 'take in a finished track (ravenseat reruns the quick gates on its tip: gate_check) and build the review package' },
      { cmd: 'merge', usage: 'merge <id>', text: 'merge a reviewed track, run the gates, set it done' },
      { cmd: 'status', usage: 'status [--gates|--runs|--agents]', text: 'what runs, where it waits and why (gate slots, runs, tracks)' },
    ],
  },
];

/**
 * The short help in lite mode ("mode": "lite", lib/liteMode.js): only the core loop and the owner questions. The other
 * commands still work when typed; `ravenseat help all` lists them.
 */
const LITE_GROUPS = [
  {
    title: 'Get started',
    commands: [
      { cmd: 'init', usage: 'init --lite', text: 'create the queue (run once)' },
      { cmd: 'add', usage: 'add "<what to do>"', text: 'add a task; only a title is needed' },
      { cmd: 'show', usage: 'show', text: 'what runs, what can start, and the counts' },
    ],
  },
  {
    title: 'Run it (or let your agent do it; in Claude Code: /ravenseat:queue)',
    commands: [
      { cmd: 'fill', usage: 'fill --scratchpad <dir>', text: 'start the next tasks as agents' },
      { cmd: 'receive', usage: 'receive <id>', text: 'take in a finished task' },
      { cmd: 'merge', usage: 'merge <id>', text: 'merge it and mark it done' },
      // Friction review 22.11 (Q2): the lite user is the one who cannot `git revert`; undo asks y/N and never pushes.
      { cmd: 'undo', usage: 'undo <id>', text: 'take a merged task back out (asks first)' },
    ],
  },
  {
    title: 'Waiting on you',
    commands: [
      { cmd: 'decide', usage: 'decide', text: 'everything waiting on you (in Claude Code also /ravenseat:decide)' },
      { cmd: 'question', usage: 'question', text: 'the questions the agents have for you' },
      { cmd: 'resolve', usage: 'resolve <q> --answer "..."', text: 'answer one; the waiting tasks go on' },
      { cmd: 'since', usage: 'since [--mark]', text: 'what happened while you were away' },
      { cmd: 'away', usage: 'away [on|off|apply --by owner]', text: 'no dialogs while you are away; run the lines you said yes to' },
    ],
  },
];

/** The command words queue.mjs dispatches on (`command === '...'`); the test keeps this list in step with queue.mjs. */
const QUEUE_COMMANDS = [
  'activeOnes', 'add', 'approve', 'archive', 'area', 'areas', 'ask', 'attempt', 'audit', 'autonomy', 'away', 'backup', 'base', 'batch', 'bisect', 'block', 'blockers', 'calibrate', 'cancel', 'capacity', 'catalog', 'changelog', 'checks', 'classify', 'cloud', 'cloud-bundles',
  'cloud-package', 'compact', 'conflicts', 'continue', 'controls', 'cost', 'decide', 'deliver', 'deliveries', 'diagnose', 'direction', 'doctor', 'draft-result', 'edit', 'edit-many', 'explain', 'external',
  'fill', 'finding', 'focus', 'fold', 'follow', 'forecast', 'gate', 'guards', 'guidance', 'handover', 'heavy', 'helpers', 'hooks', 'idle-ok', 'info', 'init', 'inspection', 'issues', 'instructions', 'kickstart', 'limit', 'machine', 'merge', 'migr', 'mode', 'next', 'next-migr',
  'open-codex', 'orchestrator', 'owner-log', 'park', 'pause', 'pick', 'pickable', 'pin-local', 'plan', 'plugins', 'pr', 'private', 'project', 'projects', 'proposals', 'pulse-check', 'qa', 'question', 'rank', 'receive', 'relay',
  'release', 'release-notes', 'rescue', 'resolutions', 'resolve', 'resume', 'review-item', 'route', 'run', 'schedule', 'secrets', 'set', 'settings', 'share', 'show', 'since', 'start', 'state', 'stats', 'status', 'store', 'surface', 'sweep', 'sync', 'task-checks', 'test', 'tidy', 'trackFile', 'triage', 'types', 'unblock', 'undo', 'unlock', 'update', 'wait', 'wiring', 'xreview',
];

/** Short names ravenseat.mjs maps to a script file (ravenseat board = queue-board.mjs). */
const ALIASES = { queue: 'queue', board: 'queue-board', takeover: 'queue-takeover' };

/** Scripts the other scripts start by themselves (or Claude Code does): listed only under "Internal" in `ravenseat help all`. */
const INTERNAL_SCRIPTS = ['context-measure','make-mission', 'make-queue-common', 'statusline'];

/**
 * The short grouped help, as lines. `ravenseat` is the command to show (ravenseat, or node scripts/orchestrator/ravenseat.mjs).
 * `lite`: the core commands only (LITE_GROUPS) and one line on how to switch to full mode.
 * `plugins`: the plugins that are on and have commands (cli/pluginCommand.mjs), listed under Plugins.
 */
function shortHelp(ravenseat = 'ravenseat', { lite = false, plugins = [] } = {}) {
  const groups = lite ? LITE_GROUPS : GROUPS;
  const all = groups.flatMap((g) => g.commands);
  const width = Math.max(...all.map((c) => `${ravenseat} ${c.usage}`.length)) + 2;
  const out = [lite ? 'ravenseat: the work queue for coding agents (lite mode).' : 'ravenseat: the work queue for coding agents.', ''];
  for (const g of groups) {
    out.push(`${g.title}:`);
    for (const c of g.commands) out.push(`  ${`${ravenseat} ${c.usage}`.padEnd(width)}${c.text}`);
    out.push('');
  }
  if (plugins.length) out.push('Plugins:', ...pluginLines(plugins, ravenseat, width), '');
  if (lite) out.push(require('./liteMode.js').switchLine(ravenseat));
  else out.push(`More: ${ravenseat} help all (every command), ${ravenseat} help <command> (one command in full).`);
  return out;
}

/** One line per plugin command: `  ravenseat my-stats report  Prints ...` (PLUGIN-CMD-1). `width`: the first column's least width. */
function pluginLines(plugins, ravenseat = 'ravenseat', width = 0) {
  const rows = plugins.flatMap((p) => p.commands.map((c) => ({ usage: `${ravenseat} ${p.name} ${c.name}`, text: c.help })));
  const w = Math.max(width, ...rows.map((r) => r.usage.length + 2));
  return rows.map((r) => `  ${r.usage.padEnd(w)}${r.text}`.trimEnd());
}

const QUEUE_LINE =/^\/\/\s+node scripts\/orchestrator\/queue\.mjs\s+(\S+)/;

/**
 * The usage blocks in the comment at the top of queue.mjs: each `node scripts/orchestrator/queue.mjs <command> ...` line
 * with the indented continuation lines under it (the old filter dropped many of them, so descriptions stopped
 * mid-sentence). Returns [{ command, lines }] with `// ` removed and the long path replaced by `ravenseat`.
 */
function usageBlocks(source, ravenseat = 'ravenseat') {
  const blocks = [];
  let current = null;
  for (const l of String(source).split(/\r?\n/)) {
    const m = QUEUE_LINE.exec(l);
    if (m) {
      current = { command: m[1], lines: [] };
      blocks.push(current);
    } else if (!(current && /^\/\/\s{4,}\S/.test(l))) {
      // A blank comment line, prose (3 spaces) or code ends the block.
      current = null;
      continue;
    }
    current.lines.push(l.replace(/^\/\/ ?/, '').replace('node scripts/orchestrator/queue.mjs', ravenseat));
  }
  return blocks;
}

/** The header comment of a script (between the first two `// ====` lines), without `// `. */
function scriptHeader(source) {
  const lines = String(source).split(/\r?\n/);
  const start = lines.findIndex((l) => /^\/\/ =+/.test(l));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\/\/ =+/.test(l) || !l.startsWith('//')) break;
    out.push(l.replace(/^\/\/ ?/, ''));
  }
  return out;
}

/**
 * `ravenseat help all`: the scripts users run, the queue commands in full, and the internal scripts under their own heading.
 * `scripts` = the script names ravenseat.mjs finds (without hooks and ravenseat itself). `plugins`: as in shortHelp.
 */
function fullHelp(source, scripts, ravenseat = 'ravenseat', { plugins = [] } = {}) {
  const visible = scripts.filter((s) => !INTERNAL_SCRIPTS.includes(s) && s !== 'queue');
  const internal = scripts.filter((s) => INTERNAL_SCRIPTS.includes(s));
  return [
    'ravenseat: the work queue for coding agents. Every command (the short list: ravenseat help).',
    '',
    `Scripts: ${ravenseat} <script> [args], one of: ${visible.join(', ')}`,
    `  (${ravenseat} board = queue-board, ${ravenseat} takeover = queue-takeover; ${ravenseat} help <script> shows its header)`,
    '',
    'Queue commands (one file each in usage/<command>.txt):',
    ...usageBlocks(source, ravenseat).flatMap((b) => b.lines),
    '',
    ...(plugins.length ? ['Plugins:', ...pluginLines(plugins, ravenseat), ''] : []),
    `Internal (started by the other scripts or by Claude Code, not by hand): ${internal.join(', ')}`,
  ];
}

/** The lines of one queue command, or null when queue.mjs has no usage line for it. */
function commandHelp(source, command, ravenseat = 'ravenseat') {
  const lines = usageBlocks(source, ravenseat)
    .filter((b) => b.command === command)
    .flatMap((b) => b.lines);
  return lines.length ? lines : null;
}

/** Optimal string alignment distance (Levenshtein plus swapping two neighbors, so "shwo" -> "show" is 1). */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/**
 * The known commands closest to `word`, best first (at most `max`). A candidate counts when it is within edit
 * distance 2 (1 for words of 3 letters or less, so "ad" does not suggest half the list), or when `word` (2 letters or
 * more) is the start of it. Case is ignored. Nothing close gives [].
 */
function suggest(word, candidates, max = 3) {
  const w = String(word ?? '').toLowerCase();
  if (!w) return [];
  const limit = w.length <= 3 ? 1 : 2;
  const scored = [];
  for (const c of new Set(candidates)) {
    const k = c.toLowerCase();
    if (c === word) continue; // never the word that was typed (FR-12): it is known, just not here
    if (k === w) return [c];
    const dist = editDistance(w, k);
    const score = dist <= limit ? dist : w.length >= 2 && k.startsWith(w) ? limit + 0.5 : null;
    if (score !== null) scored.push({ c, score });
  }
  return scored
    .sort((x, y) => x.score - y.score || x.c.localeCompare(y.c))
    .slice(0, max)
    .map((x) => x.c);
}

/**
 * TOKEN-7: words people (and agents) guess that are no command, with what they mean. `read`: the exact command that
 * answers it. `explain`: the word could stop or change something, so the hint lists the real choices and runs nothing
 * (an error message only: no forwarding, no second dispatch path). `{r}` stands for the ravenseat command.
 */
const INTENTS = {
  runs: { kind: 'read', text: 'the wait-mode runs (receive, merge, gates) are listed by `{r} status --runs`; stop one with `{r} run stop <run-id>`.' },
  'gate-queue': { kind: 'read', text: 'the gate lanes (running and queued) are listed by `{r} status --gates`.' },
  gates: { kind: 'read', text: 'the gate lanes are listed by `{r} status --gates`; one task\'s gate evidence by `{r} gate <id>`.' },
  agents: { kind: 'read', text: 'the running agents are listed by `{r} status --agents`.' },
  version: { kind: 'read', text: 'the version is printed by `{r} --version`.' },
  config: { kind: 'read', text: 'the settings are listed by `{r} settings`; one in full by `{r} settings <key>`.' },
  find: { kind: 'read', text: 'search the catalog and the code exports with `{r} catalog find <word>`; one task with `{r} show <id>`.' },
  stop: {
    kind: 'explain',
    text:
      'Nothing was changed. Choose: `{r} pause --drain` (the queue starts nothing new, running work finishes; `{r} resume` lifts it), ' +
      '`{r} run stop <run-id>` (ends one wait-mode run; ids in `{r} status --runs`), or `{r} cancel <id>` (one task).',
  },
  hold: {
    kind: 'explain',
    text:
      'Nothing was changed. Choose: `{r} park <id> [--reason "..."]` (put one task on hold; `{r} continue <id>` lifts it) ' +
      'or `{r} pause --drain` (the whole queue starts nothing new; `{r} resume` lifts it).',
  },
  cleanup: {
    kind: 'explain',
    text: 'Nothing was changed. Choose: `{r} tidy` (lists merged worktrees and branches left behind; `--execute` removes them).',
  },
  review: {
    kind: 'explain',
    text: 'Nothing was changed. Choose: `{r} review-item <id>` (the findings of one task) or `{r} xreview` (the cross review).',
  },
};

/** The hint for a guessed word that has an intent, or null. Own keys only, so "constructor" is no intent. */
function intentHint(word, ravenseat = 'ravenseat') {
  const w = String(word ?? '').toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(INTENTS, w)) return null;
  const i = INTENTS[w];
  const text = i.text.split('{r}').join(ravenseat);
  return i.kind === 'read' ? `Unknown command "${word}": ${text}` : `Unknown command "${word}". ${text}`;
}

/**
 * `Unknown command "shwo". Did you mean "show"? See ravenseat help.` (without the middle part when nothing is close).
 * `scripts`: the words only ravenseat.mjs runs (its scripts and aliases). queue.mjs given one of them says so plainly
 * instead of suggesting the same word back (FR-12). It does not run it: forwarding would be a second, hidden dispatch
 * path for commands that can stop or write; one plain line costs nothing. No setting: an error message only.
 */
function unknownCommandMessage(word, candidates, ravenseat = 'ravenseat', { scripts = [] } = {}) {
  if (scripts.includes(word)) return `"${word}" is a ${ravenseat} command: run ${ravenseat} ${word}.`;
  const intent = intentHint(word, ravenseat);
  if (intent) return intent;
  const hits = suggest(word, candidates).map((h) => `"${h}"`);
  // "a", "a" or "b", "a", "b" or "c".
  const list = hits.length > 1 ? `${hits.slice(0, -1).join(', ')} or ${hits[hits.length - 1]}` : hits[0];
  const mean = hits.length ? ` Did you mean ${list}?` : '';
  return `Unknown command "${word}".${mean} See ${ravenseat} help.`;
}

/**
 * The first line of a bare `undo` (the changelog undo) in text form. The same word with an id takes a merged task back
 * out (cli/undo.mjs), so the bare form says which one it is and where the other lives. Not printed with --json.
 */
function undoHint(ravenseat = 'ravenseat') {
  return `Undo the last queue edit. To take a merged task back out: ${ravenseat} undo <id>.`;
}

/** The gates flags that take a value, so the value is no stray word (gates.mjs's usage block lists them). */
const GATES_VALUE_FLAGS = ['--track', '--log', '--timeout-sec', '--cwd', '--in', '--base', '--track-base', '--track-tip', '--class'];
const GATES_MODES = ['--quick', '--full', '--precheck', '--delta'];

/**
 * TOKEN-7: the first line of a wrong `gates` call (not one mode), naming the right form in one line; gates.mjs prints
 * its usage block below it. Two modes: give one. A stray word (most often a task id): it goes after --in. No mode: the
 * modes in one line, --precheck first (a track's check).
 */
function gatesUsageHint(args = [], ravenseat = 'ravenseat') {
  const modes = GATES_MODES.filter((m) => args.includes(m));
  if (modes.length > 1) return `gates: ${modes.join(' and ')} are ${modes.length} modes; give one, for example ${ravenseat} gates ${modes[0]}.`;
  const stray = args.find((x, i) => !String(x).startsWith('-') && !GATES_VALUE_FLAGS.includes(args[i - 1]));
  if (stray !== undefined) return `gates: "${stray}" is no flag; a task goes after --in: ${ravenseat} gates ${modes[0] ?? '--precheck'} --in ${stray}.`;
  return `gates: give one mode: ${ravenseat} gates --precheck (a track's cheap checks), --quick, --full, --delta or --health.`;
}

/** Every word ravenseat accepts as a command: the queue commands, the aliases, the scripts and help. */
function knownCommands(scripts = []) {
  return [...QUEUE_COMMANDS, ...Object.keys(ALIASES), ...scripts, 'help'];
}

module.exports = {
  GROUPS,
  LITE_GROUPS,
  QUEUE_COMMANDS,
  ALIASES,
  INTERNAL_SCRIPTS,
  shortHelp,
  pluginLines,
  usageBlocks,
  scriptHeader,
  fullHelp,
  commandHelp,
  editDistance,
  suggest,
  unknownCommandMessage,
  INTENTS,
  intentHint,
  undoHint,
  gatesUsageHint,
  knownCommands,
};
