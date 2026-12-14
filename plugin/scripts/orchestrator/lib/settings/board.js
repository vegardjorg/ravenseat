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
    'A Timeline tab: what ran in the last day and what runs now, then the plan played forward as rough bars per focus ' +
    'step (or per project), with a now line, a table view, and the tasks that cannot start with the reason. Read only. ' +
    'On in full mode, off in lite.', { defaultByMode: { lite: false, full: true } }),
  row('limits.autocompact', 'board', 'onoff', 'Automatic compaction',
    'On: Claude Code compacts the orchestrator session itself and the queue continues. Off: a ready /compact line; ' +
    'then also turn off auto-compaction in Claude Code ("autoCompactEnabled": false), or it compacts anyway.',
    QUEUE),
  // Compaction focus (owner decision 02.12.2026). Friction: none; the PreCompact hook always exits 0 and never blocks a
  // compaction. It costs about 175 tokens once per compaction and should make the summary shorter and keep what is
  // lost most often (the user's own words, done versus verified on which sha, unpushed work). On, since it pays for
  // itself on the first compaction; a typed /compact <focus> already replaces it. Advice, not a guard: off weakens nothing.
  row('compact.focus', 'board', 'onoff', 'Compaction focus',
    'Every compaction, in every session, gets one short fixed focus: keep the user\'s own words, running work, what ' +
    'was verified on which sha and what is not committed or pushed. About 175 tokens once per compaction. A typed ' +
    '/compact <focus> is used instead. Off: Claude Code\'s own summary alone.'),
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
  // Owner requirement 2026-12-02 (IN-17 #3b). Friction: none; it only shapes the text of ravenseat decide and adds a few
  // lines per question. brief by default, since the owner answers the list in bulk and each number must map to an id.
  row('ownerQuestions.format', 'board', 'choice', 'Owner question format',
    'brief: ravenseat decide numbers each item as "<n>. [<id>] <context>" with Question: and Recommendation: lines, ' +
    'and ends with how to answer in bulk ("as recommended", "all except 2; 2: ..."). plain: the list as before.',
    { choices: ['brief', 'plain'] }),
  // IN-20 FL-1. Friction: none of the three stops work. ladder (default) shows a question in full once and then one
  // reminder line, so it saves tokens and owner reading every round; full repeats the whole question; off drops the line.
  row('ownerQuestions.reminder', 'board', 'choice', 'Owner question reminders',
    'ladder: a question is shown in full once (again after compaction, on new facts or when you ask); later rounds give ' +
    'one line, "N waiting on you: <ids>, I recommend ...". full: in full every round. off: no reminder line.',
    { choices: ['ladder', 'full', 'off'] }),
  // Q-U1 (owner 12.12). Friction: on, the first tool call after each owner message is denied once with a reminder to
  // write a one-line receipt (Claude Code writes the text to the transcript only after the call), so every owner
  // message costs one extra model round. Off by default for that cost; a project that wants the receipt turns it on.
  // Advice, not a guard: off weakens nothing (OWNER-FIRST still holds queue steps). RAVENSEAT_OWNER_ACK=on|off overrides.
  row('ownerQuestions.ack', 'board', 'onoff', 'Receipt line for each owner message',
    'On: after each message from you, the main session writes one line saying it was received and what happens with ' +
    'it before any other tool call (OWNER-ACK). Costs one extra model round per message. Off: no forced receipt; queue ' +
    'steps still wait until your message has an answer.'),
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
  // FL-5. Friction: none; it only sets the end time the offer names. 10 hours covers a night away.
  row('awayLoop.maxHours', 'limits', 'integer', 'Away loop hours',
    'How long an offered away loop runs before it ends itself (10 by default, one night).'),
  row('rescue.offer', 'limits', 'onoff', 'Offer a rescue pulse', 'When the queue looks stalled (the stuck sweep meets the same item twice, a gate slot holder makes no progress, or a delivery waits unreceived), pulse-check and the text after a compaction carry one line, once per stall, offering ravenseat rescue on. Off: no offer.'),
  row('rescue.everyMin', 'limits', 'integer', 'Rescue pulse minutes', 'How often the rescue pulse from ravenseat rescue on runs (5 by default; 1 to 59 minutes, or whole hours).'),
  row('rescue.maxHours', 'limits', 'integer', 'Rescue pulse hours', 'How long the rescue pulse runs before pulse-check --until ends it (10 by default).'),
  // FL-3. Friction: none; it stops nothing and replaces a longer catch-up with a few grouped lines, so it is on.
  row('report.groupQuestions', 'board', 'onoff', 'Group what waits on return',
    'ravenseat since groups what waits on you (Decide before build, You must do yourself, Before release, Small ' +
    'findings to batch, Operations) and numbers it once, so you can answer "1, 3 as recommended". Off: one count line.'),
  row('board.port', 'board', 'integer', 'Board port',
    'The local port the board listens on (2000 by default). Change it when another program already uses that port.'),
  row('board.title', 'board', 'text', 'Board title', 'The title in the board\'s header and browser tab.'),
  row('board.hideKey', 'board', 'onoff', 'Keep the board key from Claude',
    'The board opens itself in your browser with its key and prints the link without it; ravenseat board open opens ' +
    'it again. A write without the Origin of the board (a script, not the browser) is refused.', {
      weakens: offWeakens,
      protects: 'Claude reading the key from the start line and then doing owner actions on the board with curl or fetch.',
      whyNot: 'The key is in the output Claude reads when it starts the board, and the board takes a script call as yours.',
      changes: 'The start line prints the link with the key, and a write with the key but no Origin is let through.',
    }),
  // Friction: none. It never stops or slows work (show only reads the cache, the refresh runs detached, doctor waits
  // at most 3 s) and costs zero tokens; agents, CI, hooks and --json never see the line. So on by default. The same in
  // lite and full (both modes, no defaultByMode): a new user is the one who most needs to hear about a fix (roadmap 0u3).
  row('updates.check', 'board', 'onoff', 'Update check',
    'Ravenseat looks for a newer version on GitHub at most once a day (a plain GET that sends nothing about you): the ' +
    'board shows a banner, and ravenseat show and doctor one line. It never stops any work. The old name ' +
    'board.updateCheck still works; DISABLE_UPDATES and CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC also turn it off.'),
  row('features.statistics', 'board', 'onoff', 'Statistics tab',
    'The Statistics tab on the board. On by default; off only hides the tab, and the time log is written as before.'),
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
  // The client format canary (lib/clientCanary.js, roadmap 0w W4). On by default in both modes: it only shows (one
  // doctor row, one medium card that never lights the red marker) and stops nothing, so off weakens no guard. The shape
  // log is off by default: it writes a file in the data folder that is only of use when someone reports a form.
  row('client.canary', 'board', 'onoff', 'Notice when Claude Code changes its log format',
    'Doctor reads the tail of the newest Claude Code transcript and says when the version is newer than the formats ' +
    'Ravenseat was tested on, or rows read differently (new row types, turns without usage, unknown API errors); the ' +
    'Checks tab shows one card while such rows are seen. Type names and counts only, never content. It stops nothing. ' +
    'On by default, so a change that could make the cost and time numbers wrong is seen early. Off: no row and no card.'),
  row('client.shapeLog', 'board', 'onoff', 'Log new API error forms',
    '`ravenseat checks` writes the shape of each new API error form (keys and value types, short codes, no text) to ' +
    'client-shapes.jsonl in the data folder, so the form can be confirmed and reported. Off by default.'),
  // CX-0a. Friction: none, one line per waiting task for another client in next and fill; it stops nothing and the
  // tokens are a line the orchestrator reads anyway. On by default: without it such a task waits without a word. Off
  // only hides the lines; the task still never starts as an agent here (no setting turns that off).
  row('client.waitingLine', 'board', 'onoff', 'Say which tasks wait for another client',
    '`ravenseat next` and `fill` print one WAITING FOR CLIENT line per waiting task whose `client` is not the ' +
    'orchestrator\'s (for example codex), with the command that runs it by hand (`ravenseat pick <id>`). Such a task ' +
    'never starts as an agent here either way. On by default; off hides the lines, and `show --full` still gives the reason.'),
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
