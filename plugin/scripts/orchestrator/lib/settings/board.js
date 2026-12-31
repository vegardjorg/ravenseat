// =============================================================
// settings/board.js: the rows of Board and advice, and Cloud (sections 12 and 13).
//
// Part of the settings registry (SPLIT-1): lib/settingsRegistry.js puts the area files together, in the order of
// AREAS there, into SETTINGS. A new row goes into the area file of its category, inside the section of that category,
// with its "Friction:" comment, as row(key, category, type, title, explanation, options) from ./rowKit.js; its default
// goes into lib/queueConfig.js STANDARD and its table row into plugin/docs/queue.md. A `requires` goes into
// ./requires.js. The row's place in this list is its place on the board and in `ravenseat settings`.
//
// Used by: lib/settingsRegistry.js.
// Tested in: lib/__tests__/settingsRegistry.test.ts (coverage, complete rows).
// =============================================================
'use strict';

const { row, BASIC, QUEUE, offWeakens } = require('./rowKit.js');

/** The sources a value of issues.check.trusted trusts, as every reader of it sees them. Loaded when asked: a cycle otherwise. */
const trustedIn = (trusted) => require('../issueStore.js').trustedSources({ issues: { check: { trusted } } });

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 12. Board and advice ----
  row('guidance', 'board', 'choice', 'Guidance',
    'guided: advice about CI, gates and checks. quiet: no advice; guards and facts stay. Only for you.',
    { ...BASIC, ...QUEUE, choices: ['guided', 'quiet'] }),
  // Roadmap TIDSLINJE T-A (gantt investigation 18.11, section 6). Friction: none for the work; it is one more tab that
  // only reads the schedule (the same simulation as ravenseat schedule) and never changes the queue, costs no tokens.
  // On in full since it answers "when is this step done"; off in lite, where there are no focus steps to show.
  row('board.timeline', 'board', 'onoff', 'Timeline tab',
    'A Timeline tab: what finished in the last 6 hours (one button shows the whole last day) and what runs now, then the ' +
    'plan played forward as rough bars per focus step (or per project), with a now line, a table view, and the tasks that ' +
    'cannot start with the reason. Read only. On in full mode, off in lite.', { defaultByMode: { lite: false, full: true } }),
  row('limits.autocompact', 'board', 'onoff', 'Automatic compaction',
    'On: Claude Code compacts the orchestrator session itself and the queue continues. Off: a ready /compact line; ' +
    'then also turn off auto-compaction in Claude Code ("autoCompactEnabled": false), or it compacts anyway.',
    QUEUE),
  // Owner questions (IN-17). Friction: remind stops nothing (the questions wait in the chat, on the board and in the
  // "N waiting on you" line while other work runs) and costs no tokens, so it is the default. dialog asks at once with a
  // blocking dialog, so the round waits on the owner: only for owners who want that. Advice, not a guard.
  row('ownerQuestions.mode', 'board', 'choice', 'Owner questions',
    'remind: the orchestrator lists each owner question in the chat and ends each round with "N waiting on you", ' +
    'never a blocking dialog while anything can run. dialog: it asks with a dialog as soon as a question appears.',
    {
      ...BASIC,
      choices: ['remind', 'dialog'],
      choiceLabels: { remind: 'A reminder line in the chat', dialog: 'A dialog as soon as a question appears' },
    }),
  // IN-20 FL-1. Friction: none of the three stops work. ladder (default) shows a question in full once and then one
  // reminder line, so it saves tokens and owner reading every round; full repeats the whole question; off drops the line.
  row('ownerQuestions.reminder', 'board', 'choice', 'Owner question reminders',
    'ladder: a question is shown in full once (again after compaction, on new facts or when you ask); later rounds give ' +
    'one line, "N waiting on you: <ids>, I recommend ...". full: in full every round. off: no reminder line.',
    { choices: ['ladder', 'full', 'off'] }),
  // Q-U1 (owner 12.12), TOKEN-2 (token review 13.12). Friction: strict denies the first tool call after each owner
  // message once with a reminder to write a one-line receipt (Claude Code writes the text to the transcript only after
  // the call), so every owner message costs one extra model round. remind puts the same reminder into the context of
  // your message and never denies: about 50 tokens per message, no extra round. Off by default; true in an old config
  // is strict. Advice, not a guard: off weakens nothing (OWNER-FIRST still holds queue steps).
  // receipt (OWNER-RECEIPT-1): the context hook writes the receipt itself, one context line per confirmed message.
  // RAVENSEAT_OWNER_ACK=off|remind|strict|receipt (on = strict) overrides.
  row('ownerQuestions.ack', 'board', 'choice', 'Receipt line for each owner message',
    'off: no receipt rule; queue steps still wait until your message has an answer. remind: each message from you ' +
    'comes with a reminder to start the answer with one line saying it was received and what happens with it; no ' +
    'tool call is denied. strict: the first tool call after your message is denied once until that line is written ' +
    '(OWNER-ACK), one extra model round per message. true in an old config means strict. receipt: when a message you ' +
    'sent while the session was working comes in, code shows you a check mark and the time. The session then gives one ' +
    'short reply and ends its turn, while agents and merges go on. No tool call is denied.',
    {
      choices: ['off', 'remind', 'strict', 'receipt'],
      choiceLabels: { off: 'No receipt rule', remind: 'A reminder with each message', strict: 'Deny the first tool call once', receipt: 'A check mark and the time' },
    }),
  // OWNER-FIRST-SETTINGS-1 (owner 16.12): the env-only switch RAVENSEAT_OWNER_FIRST=off as a hidden row (it still
  // works). Friction: each queue step tried while an owner message has no answer is denied once (519+ denies
  // 10.12-16.12, each retried after the answer). On by default: the owner gets an answer before the queue moves on.
  row('ownerFirst.enabled', 'board', 'onoff', 'Hold queue steps until the owner has an answer',
    'On: a queue step (fill, start, merge, receive ...) or a track start in the main session is denied while a message ' +
    'from you has no answer yet; the deny names the one next step. Off: queue steps run on. RAVENSEAT_OWNER_FIRST=off ' +
    'also turns it off.'),
  // OWNER-FIRST-SETTINGS-1 (owner 09.12: questions go in chat; a popup only after a yes there). Friction: an
  // AskUserQuestion popup in a queue project's main session is denied once and asked in chat instead, one extra model
  // round per popup tried. Off by default, whatever ownerQuestions.mode says; ownerFirst.enabled off lets it through.
  row('ownerQuestions.popup', 'board', 'onoff', 'Owner questions as a popup',
    'Off: an AskUserQuestion popup in the main session of a queue project is denied, and the question is asked in the ' +
    'chat with "Recommend: X" instead. On (or ownerFirst.enabled off): the popup runs.'),
  // EM-2. Friction: some owners find any voice noise, and a short answer reads curt to a new user; engineer and default
  // are one setting away. coworker is the default by owner decision (2026-12-04), an exception to "costs tokens means
  // off" (about 150 always-loaded tokens). Advice, not a guard: no value weakens anything.
  row('communication.mode', 'board', 'choice', 'Writing style',
    'How the orchestrator writes to you (the style lines in your CLAUDE.queue.md). coworker: answer first, short, plain ' +
    'words, plus a calm coworker\'s voice used sparingly. engineer: the same rules, all technical. default: no style lines.',
    {
      ...BASIC,
      choices: ['default', 'coworker', 'engineer'],
      choiceLabels: { default: 'No style lines', coworker: 'Plain words, a calm coworker voice', engineer: 'Plain words, all technical' },
    }),
  // FL-5. Friction: the offer is one line and one question to the owner when they say they are leaving; a yes starts a
  // loop that costs a turn per tick. Off by default for that cost. Advice, not a guard: off weakens nothing.
  row('awayLoop.offer', 'limits', 'onoff', 'Offer an away loop',
    'When you say you are leaving, the orchestrator asks once whether to keep the queue moving with a recurring check ' +
    '(ravenseat pulse-check --until <now + hours>). It ends itself then, or when you write again. Off: no offer.'),
  // awayLoop.maxHours is fixed at 10 hours (one night) since SETTINGS-CUT-B1R (RETIRED_SETTINGS).
  row('rescue.everyMin', 'limits', 'integer', 'Rescue pulse minutes', 'How often the rescue pulse from ravenseat rescue on runs (5 by default; 1 to 59 minutes, or whole hours).'),
  row('rescue.maxHours', 'limits', 'integer', 'Rescue pulse hours', 'How long the rescue pulse runs before pulse-check --until ends it (10 by default).'),
  row('board.port', 'board', 'integer', 'Board port',
    'The local port the board listens on (2000 by default). Change it when another program already uses that port.'),
  row('board.title', 'board', 'text', 'Board title', 'The title in the board\'s header and browser tab.'),
  row('board.editor', 'board', 'choice', 'Open files in an editor', 'Off (the default) keeps file paths on the board plain text. vscode, cursor or zed makes a file:line in a review finding, a merge conflict file and an owned file in the detail panel a link that opens it in that editor.', { choices: ['off', 'vscode', 'cursor', 'zed'] }),
  row('board.hideKey', 'board', 'onoff', 'Keep the board key from Claude',
    'The board opens itself in your browser with its key and prints the link without it; ravenseat board open opens ' +
    'it again. A write without the Origin of the board (a script, not the browser) is refused.', {
      weakens: offWeakens,
      protects: 'Claude reading the key from the start line and then doing owner actions on the board with curl or fetch.',
      whyNot: 'The key is in the output Claude reads when it starts the board, and the board takes a script call as yours.',
      changes: 'The start line prints the link with the key, and a write with the key but no Origin is let through.',
    }),
  // BOARD-KEY-1 (owner 12.12: persistent by default). Friction: session breaks every open tab on each board restart
  // (paste the link again); persistent keeps them working. The board checks Host and Origin in every mode, so the key
  // only guards against local processes (agents) acting as the owner: off weakens that, the other two do not.
  row('board.key', 'board', 'choice', 'Board key',
    'persistent: the board keeps its key in the data folder (the guards stop agents from reading or writing it), so ' +
    'open tabs keep working after a restart. session: a new key on every start. off: no key; Host and Origin checks ' +
    'stay on. Restart the board after a change.', {
      choices: ['persistent', 'session', 'off'],
      choiceLabels: { persistent: 'Kept across restarts', session: 'New on every start', off: 'No key' },
      weakens: (v, std) => v === 'off' && std !== 'off',
      protects: 'A local process, such as an agent, acting as the owner on the board.',
      whyNot: 'Without a key the board takes any call from this machine with the right Host and Origin as yours.',
      changes: 'The board takes calls without a key. Host and Origin checks stay on. Doctor will report it.',
    }),
  // Friction: none. It never stops or slows work (show only reads the cache, the refresh runs detached, doctor waits
  // at most 3 s) and costs zero tokens; agents, CI, hooks and --json never see the line. So on by default. The same in
  // lite and full (both modes, no defaultByMode): a new user is the one who most needs to hear about a fix (roadmap 0u3).
  row('updates.check', 'board', 'onoff', 'Update check',
    'Ravenseat looks for a newer version on GitHub at most every 12 hours (a plain GET that sends nothing about you): the ' +
    'board shows a banner, and ravenseat show and doctor one line. It never stops any work. The old name ' +
    'board.updateCheck still works; DISABLE_UPDATES and CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC also turn it off.'),
  // ISSUES-POLL-1 (owner 18.12). Friction: none while off (the default: no gh call at all). On: a background, read-only
  // `gh issue list` once per interval on your own login (prompts off, short timeout), never a dialog and never a stop;
  // the pulse and decide get one informational line while issues are new. Advice, not a guard: off weakens nothing.
  row('issues.poll.enabled', 'board', 'onoff', 'Fetch GitHub issues on a timer',
    'On: the orchestrator pulse fetches the repo\'s open GitHub issues in the background once per interval (read only, ' +
    'your own gh login) into a local file, and says "You have N new issues on GitHub: ravenseat issues review" next to ' +
    'Waiting on you. Off (the default): nothing is fetched; ravenseat issues list still works by hand.'),
  row('issues.poll.interval', 'board', 'choice', 'How often to fetch GitHub issues',
    'The time between two fetches while issues.poll.enabled is on: from every 15 minutes to once a day.',
    {
      choices: ['15m', '30m', '1h', '3h', '6h', '12h', '24h'],
      choiceLabels: { '15m': 'Every 15 minutes', '30m': 'Every 30 minutes', '1h': 'Every hour', '3h': 'Every 3 hours', '6h': 'Every 6 hours', '12h': 'Every 12 hours', '24h': 'Once a day' },
    }),
  row('issues.check.enabled', 'board', 'onoff', 'Check each issue against the code', 'On: after a fetch, a model reads each new issue against the code and says on the Issues page what it is and where. It can only read, in a copy of the tracked files, at most 20 issues a day. It uses your own Claude quota. Off (the default): no model reads an issue.'),
  // Friction: one yes per source, in the board's dialog or as the owner's one chat line; on again asks nothing. Set with
  // `ravenseat issues security-check <source> on|off` or the switch on the Issues page, since `settings set` takes no list.
  row('issues.check.trusted', 'board', 'list', 'Issue sources read directly',
    'The issue sources (github, or a plugin\'s name) you turned the security check off for on the Issues page: their issues are ' +
    'not checked or marked, and a task from one gets the issue\'s whole text. Empty (the default): every source is checked.', {
      weakens: (v, std) => trustedIn(v).some((id) => !trustedIn(std).includes(id)),
      protects: 'The text of a stranger\'s issue reaching an agent as the description of its work.',
      whyNot: 'Anyone who can write in the source can write hidden instructions, and nothing looks for them first.',
      changes: 'No check runs on the issues of the source, none is marked suspicious, and Make task puts the whole text in the ' +
        'proposed task. The task still waits for your yes. Doctor will report it.',
    }),
  row('features.statistics', 'board', 'onoff', 'Statistics tab',
    'The Statistics tab on the board. On by default; off only hides the tab, and the time log is written as before.'),
  row('features.plugins', 'board', 'onoff', 'Plugins tab',
    'The Plugins tab on the board: installed plugins, the catalog, add from a link and make your own. On by default; off ' +
    'only hides the tab: plugins that are on still run, and ravenseat plugins works either way.'),
  row('features.follow', 'board', 'onoff', 'Follow-up entries',
    'The follow-up page, the follow commands and their lines in show and pulse.'),
  // Advice about the size of Claude's instructions (lib/instructionSize.js). Not a guard, so off never weakens; owner
  // decision 2026-11-12 puts all three under Advanced.
  row('instructionSize.mode', 'board', 'choice', 'Instruction size advice',
    'warn: doctor, the Checks tab and one chat message say when the instructions Claude loads in every session grow ' +
    'past the limits below. off: none of it. Quiet guidance hides the advice either way.', { choices: ['warn', 'off'] }),
  row('instructionSize.maxLines', 'board', 'integer', 'Lines per instruction file',
    'Advice when a file loaded in every session (CLAUDE.md, a rule without paths:, an import) has more lines than this. ' +
    '200 is the target in the Claude Code docs.'),
  row('instructionSize.maxChars', 'board', 'integer', 'Instruction characters in all',
    'Advice when everything loaded at the start of a session has more characters than this. 40,000 is where Claude ' +
    'Code itself warns.'),
  // Friction: none. One INFO row in doctor while Code Mode is on; it never stops anything and costs no tokens, so warn
  // is the default (C3, owner 23.11; not the 16.11 deny). No deny value: the stance is to support the official feature.
  // The REPL counts in `ravenseat cost` (lib/turnTools.js) get no row: pure measurement, like the other turn figures.
  row('codeMode.policy', 'board', 'choice', 'Say when Claude Code\'s Code Mode is on',
    'Doctor shows one INFO row while Code Mode is on (CLAUDE_CODE_EXPERIMENTAL_CODE_MODE in the environment or in ' +
    '~/.claude/settings.json; Ravenseat only reads it, never sets it): what it means for the guards and the cost ' +
    'figures. warn shows the row, off hides it.', {
      choices: ['warn', 'off'],
    }),

  // ---- 13. Cloud ----
  row('features.cloud', 'cloud', 'onoff', 'Cloud sessions',
    'Tracks in cloud sessions: the Cloud tab, the cloud filter and the cloud commands.'),
  row('cloud.maxSessions', 'cloud', 'integer', 'Sessions at once',
    'Cloud sessions at once. They all count against your plan\'s usage limits.'),
  row('cloud.offerOnLeave', 'cloud', 'onoff', 'Offer sessions when I leave',
    'The orchestrator offers cloud-go once when you say you are leaving.'),
  row('cloud.collect', 'cloud', 'choice', 'When a session has finished',
    'off: you run the steps. ask: the orchestrator asks. auto: it fetches and runs the local gates without asking.', {
      choices: ['off', 'ask', 'auto'],
      // Owner decision 2026-11-12: auto brings cloud work home without you looking first. off and ask never weaken.
      weakens: (v, std) => v === 'auto' && std !== 'auto',
      protects: 'Work from a cloud session being fetched and run on your machine before you have looked at it.',
      whyNot: 'A cloud session ran out of your sight; its branch runs its own code here (the gates and the done command) ' +
        'as soon as it is fetched.',
      changes: 'The orchestrator fetches each finished session and runs the local gates on it without asking. The merge ' +
        'still follows the usual rules. Doctor will report it.',
    }),
  // GitHub #8. Friction: auto dispatches suitable tasks to cloud routines during fill without asking each time, using
  // plan quota on claude.ai; off (default) keeps every send explicit. Weakened guard, same pattern as cloud.collect auto.
  row('cloud.send', 'cloud', 'choice', 'Send suitable tasks automatically',
    'off: you start cloud sessions yourself (cloud-start or cloud send). auto: ravenseat fill sends suitable tasks ' +
    'to your cloud routine automatically up to cloud.maxSessions when cloud.start is routine, the base is pushed ' +
    'and fireUrl and RAVENSEAT_CLOUD_TOKEN are set (--local-only skips it for one fill).', {
      choices: ['off', 'auto'],
      weakens: (v, std) => v === 'auto' && std !== 'auto',
      protects: 'Sending tasks to a remote cloud session and spending plan quota without choosing each send yourself.',
      whyNot: 'Every fill can fire your cloud routine automatically on eligible tasks, and an unclear HTTP response ' +
        'never retries or falls back locally because a remote session may already have started.',
      changes: 'ravenseat fill automatically dispatches eligible tasks (matching cloud.sendClasses) to the cloud ' +
        'routine before filling local slots. Doctor will report it.',
    }),
  // GitHub #8. Friction: none; narrows which cloud-eligible classes (K, U) auto-send may dispatch. Never widens beyond K and U.
  row('cloud.sendClasses', 'cloud', 'list', 'Classes for automatic cloud send',
    'Which task classes cloud.send auto may send to a cloud routine (K and U by default; cloudSuitable never allows ' +
    'D or D+ regardless of this list).'),
  row('cloud.deleteBranch', 'cloud', 'onoff', 'Remove the branch after the merge',
    'The session\'s branch is removed from the remote after the merge.'),
  row('cloud.bundleMax', 'cloud', 'integer', 'Tasks per session',
    'At most this many tasks in one cloud session, run one after another (4 by default).'),
  row('cloud.start', 'cloud', 'choice', 'How a session starts',
    'terminal: cloud-start in your terminal. routine: a scheduled task (see `ravenseat cloud setup`).',
    { choices: ['terminal', 'routine'] }),
  row('cloud.fireUrl', 'cloud', 'text', 'Routine URL',
    'The scheduled task `cloud send` fires with start routine. The token is only ever in the environment.',
    { edit: 'file' }),
  row('cloudHidden', 'cloud', 'list', 'Paths hidden from the cloud',
    'Paths a cloud session cannot see (for example gitignored folders); a mission that points there is stopped.'),
]);

module.exports = { ROWS };
