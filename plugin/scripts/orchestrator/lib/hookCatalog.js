// =============================================================
// hookCatalog.js: the fixed list of sample user hooks and `ravenseat hooks enable|disable <name>` (HOOKS-4), for a sample
// and for a plugin folder (PLUGIN-FORMAT-1, lib/pluginManifest.js).
//
// A sample is a readable script in plugin/docs/queue/hooks-examples/. enable copies it to .ravenseat/hooks/<name>.mjs
// in the project root (never over a copy that differs from the sample: that copy is the user's own) and adds one entry
// { "cmd": ["node", ".ravenseat/hooks/<name>.mjs"], "required": false } under hooks.<event> in queue.config.json, written
// the way `settings set` writes it (lib/settingsView.js setJsonText, an atomic tmp-and-rename write). disable removes
// that entry and keeps the file. Nothing runs at enable. A second run changes nothing.
//
// A plugin folder .ravenseat/hooks/<name>/ is wired the same way from its ravenseat-plugin.json: one entry per event with
// the program and the script's path. The entry never gets a `may`: what the file `wants` is shown to the user, who adds a
// power by hand. disable finds the entries by the folder, so a plugin with a broken or missing file can still be turned off.
// A watched event ("*", "gate.*", PLUGIN-EVENTS-1) is wired the same way under its own name; enable then also writes where
// the plugin starts in the time log (now), and the list shows why the reader paused a plugin (lib/pluginPump.js).
// A plugin with only commands, panels or pages has no event to be wired on: its one entry is under "no-event"
// (lib/userHooks.js NO_EVENT), which says that it is on and holds its powers.
//
// The list is a constant on purpose, not a setting: a sample is shipped code the user reads before it runs. Each sample
// is described with the plugin fields (title, category, env, wants); sampleManifest gives it in the plugin format.
// A SHIPPED FOLDER (PLUGIN-POLL-1): a plugin that needs more than one file ships as a folder in the same place, with its own
// ravenseat-plugin.json (folderSamples). enable copies the whole folder to .ravenseat/hooks/<name>/, never over one that is
// there, and from then on it is a plugin folder as any other.
// Used by: cli/hooks.mjs, queue-board/api/hooks.mjs. Tested in tests/orchestrator/lib/__tests__/hookCatalog.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PM = require('./pluginManifest.js');
const { EVENTS, NO_EVENT, scriptArg } = require('./userHooks.js');
const { isWatch } = require('./pluginEvents.js');
const { parseJson, renameWithRetry } = require('./stateFile.js');

/** Where the samples ship: <plugin>/docs/queue/hooks-examples/. */
const SAMPLE_DIR = path.join(__dirname, '..', '..', '..', 'docs', 'queue', 'hooks-examples');

/** The hooks folder in the project root, as written in the config (forward slashes on every OS). */
const HOOK_DIR = PM.PLUGIN_DIR;

/** The version of a sample whose first line names none. */
const FIRST_VERSION = '1.0.0';

/** One env row of a sample, in the plugin format. */
const need = (name, help) => ({ name, required: true, help });
const maybe = (name, help) => ({ name, required: false, help });

/** A sample with the defaults of what it leaves out, frozen. */
const filledIn = (s) =>
  Object.freeze({
    ...s,
    version: s.version ?? FIRST_VERSION,
    events: Object.freeze(s.events ?? [s.event]),
    env: Object.freeze((s.env ?? []).map((e) => Object.freeze(e))),
    wants: Object.freeze(s.wants ?? []),
    timeoutSec: s.timeoutSec ?? null,
  });

/**
 * The samples. blockable: the sample reads `--block` and then answers { block } instead of { note }. events: every event
 * enable wires the sample on (default [event]; notify-sound rides two). title, category, env and wants: as in
 * ravenseat-plugin.json (env and wants default to none). timeoutSec: what enable writes on a new entry; null is the hook default.
 * version: raised when the script changes, here and in the script's first line, so an older copy can be told (olderCopy).
 * @type {ReadonlyArray<{ name: string, version: string, title: string, category: string, event: string, events: ReadonlyArray<string>, file: string, purpose: string, blockable: boolean, timeoutSec: number|null, env: ReadonlyArray<{ name: string, required: boolean, help: string }>, wants: ReadonlyArray<string> }>}
 */
const SAMPLES = Object.freeze(
  [
    {
      name: 'diff-hygiene',
      version: '1.1.0',
      title: 'Leftovers in the diff',
      category: 'checks',
      event: 'before.merge',
      file: 'diff-hygiene.mjs',
      purpose: 'notes added DO NOT MERGE, conflict marks, focused tests (.only) and debug lines in JavaScript, Python, PHP and Ruby, with file:line',
      blockable: true,
      env: [maybe('DIFF_HYGIENE_IGNORE', 'files and folders to leave out, with commas between, such as docs/git.md,**/fixtures/**')],
    },
    {
      name: 'migration-safety',
      version: '1.2.0',
      title: 'Destructive migration check',
      category: 'checks',
      event: 'before.merge',
      file: 'migration-safety.mjs',
      purpose: 'notes added lines in SQL, Knex, Rails, Alembic, Django and Laravel migrations that drop a table or a column, and TRUNCATE and DELETE without WHERE',
      blockable: true,
    },
    {
      name: 'bootstrap-codegen',
      version: '1.2.0',
      title: 'Code generation in new worktrees',
      category: 'setup',
      event: 'worktree.created',
      file: 'bootstrap-codegen.mjs',
      purpose: 'runs prisma generate, graphql-codegen and an openapi, codegen or generate script made only of known generators in a new worktree, when the project has them',
      blockable: false,
      timeoutSec: 300,
    },
    {
      name: 'auto-approve-rules',
      title: 'Approve small docs and test changes',
      category: 'checks',
      event: 'before.merge',
      file: 'auto-approve-rules.mjs',
      purpose: 'approves small class K tasks that change only docs or tests (needs the power approve, which you give when you turn it on)',
      blockable: false,
      wants: ['approve'],
    },
    {
      name: 'standup-note',
      title: 'Daily note of merged tasks',
      category: 'other',
      event: 'after.merge',
      file: 'standup-note.mjs',
      purpose: "appends each merged task's id and title to a daily Markdown note (folder from STANDUP_DIR)",
      blockable: false,
      env: [maybe('STANDUP_DIR', 'the folder for the notes (default .ravenseat/standup/)')],
    },
    {
      name: 'notify-sound',
      version: '1.1.0', title: 'Sound when you are needed',
      category: 'notify',
      event: 'owner.needed',
      events: ['owner.needed', 'queue.idle'],
      file: 'notify-sound.mjs',
      purpose: 'a short beep or system sound when questions wait or the queue is idle; no network',
      blockable: false,
    },
    {
      name: 'direnv-allow',
      version: '1.1.0',
      title: 'Allow direnv in new worktrees',
      category: 'setup',
      event: 'worktree.created',
      file: 'direnv-allow.mjs',
      purpose: 'runs direnv allow in a new worktree that has an .envrc, when direnv is installed',
      blockable: false,
    },
    {
      name: 'sqlite-test-clone',
      title: 'SQLite test database per worktree',
      category: 'setup',
      event: 'worktree.created',
      file: 'sqlite-test-clone.mjs',
      purpose: 'copies a SQLite test database (the path from SQLITE_TEST_DB) into a new worktree',
      blockable: false,
      env: [need('SQLITE_TEST_DB', 'the database path, relative to the project root')],
    },
    {
      name: 'commitlint',
      version: '1.1.0',
      title: 'Commit message check',
      category: 'checks',
      event: 'before.merge',
      file: 'commitlint.mjs',
      purpose: 'notes commit subjects on the branch that do not follow Conventional Commits',
      blockable: true,
    },
    {
      name: 'bundle-size',
      version: '1.1.0',
      title: 'Bundle size limit', ...{ version: '1.2.0', timeoutSec: 600 },
      category: 'checks',
      event: 'before.merge',
      file: 'bundle-size.mjs',
      purpose: "notes when the bundle built in the task's worktree, or committed, is over its size limit (BUNDLE_PATH, BUNDLE_MAX_KB) or grew past BUNDLE_MAX_GROWTH_PCT; builds it only when BUNDLE_BUILD is set",
      blockable: true,
      env: [
        maybe('BUNDLE_PATH', 'the bundle: a file, a folder or a pattern such as dist/**/*.js (default dist/index.js)'),
        maybe('BUNDLE_MAX_KB', 'the size limit in KB (default 250)'),
        maybe('BUNDLE_MAX_GROWTH_PCT', 'the growth limit in percent (default 10)'),
        maybe('BUNDLE_BUILD', 'the command that builds the bundle, such as npm run build (not set: nothing is built)'),
      ],
    },
    {
      name: 'playwright-check',
      version: '1.1.0', title: 'Playwright tests before the merge',
      category: 'checks',
      event: 'before.merge',
      file: 'playwright-check.mjs',
      purpose: "runs the project's own Playwright tests in the task's worktree and notes the failed ones with the first line of each error; the merge waits for the run",
      blockable: true,
      timeoutSec: 600,
      env: [
        maybe('PLAYWRIGHT_CHECK_SEC', 'the time limit of the run in seconds (default 300, at most 570)'),
        maybe('PLAYWRIGHT_CHECK_ENV', 'names of variables your tests need although they look like secrets, with commas between'),
      ],
    },
    {
      name: 'page-shots',
      version: '1.1.0', title: 'Before and after pictures of your pages',
      category: 'checks',
      event: 'before.merge',
      file: 'page-shots.mjs',
      purpose: "takes a picture of the pages you name before and after a task that changed UI files, and puts them side by side on one page in the task's report folder; the merge waits for the run",
      blockable: false,
      timeoutSec: 600,
      env: [
        need('PAGE_SHOTS_PAGES', 'the addresses of the pages, such as http://localhost:3000/cart, with commas between'),
        need('PAGE_SHOTS_START', 'the command that starts your app, such as npm run dev'),
        maybe('PAGE_SHOTS_WIDTHS', 'the widths in pixels, with commas between (default 1440)'),
        maybe('PAGE_SHOTS_FILES', 'which changed files count as UI, such as web/,*.twig (default: style and template files)'),
        maybe('PAGE_SHOTS_SEC', 'the time limit of the run in seconds (default 300, at most 570)'),
        maybe('PAGE_SHOTS_ENV', 'names of variables your app needs although they look like secrets, with commas between'),
      ],
    },
  ].map(filledIn),
);

/**
 * Samples that no longer ship, with the plugin that took over (`use`) and what that one takes beyond the old address (`setup`),
 * or the variable that makes it do what the sample did (`create`).
 * Not in the catalog, but still known by name: a copy in a project runs on, is listed and can be turned off.
 */
const RETIRED = Object.freeze(
  [
    {
      name: 'ntfy-owner-needed',
      use: 'ntfy',
      version: '1.1.0',
      title: 'Phone ping when you are needed',
      category: 'notify',
      event: 'owner.needed',
      file: 'ntfy-owner-needed.mjs',
      purpose: 'a phone ping through ntfy when owner questions wait (the topic from NTFY_TOPIC)',
      blockable: false,
      env: [need('NTFY_TOPIC', 'an ntfy topic name, or the https URL of a topic on your own server')],
    },
    {
      name: 'slack-queue-idle',
      use: 'slack',
      setup: 'your own Slack app, and pairing',
      version: '1.1.0',
      title: 'Slack message when the queue is idle or needs you',
      category: 'notify',
      event: 'queue.idle',
      events: ['queue.idle', 'owner.needed'],
      file: 'slack-queue-idle.mjs',
      purpose: 'a Slack message when the queue has nothing left to do or owner questions wait (the URL from SLACK_WEBHOOK_URL)',
      blockable: false,
      env: [need('SLACK_WEBHOOK_URL', 'a Slack incoming webhook URL (https)')],
    },
    {
      name: 'notify-discord',
      use: 'discord',
      setup: 'your own Discord bot, and pairing',
      version: '1.1.0',
      title: 'Discord message when you are needed or the queue is idle',
      category: 'notify',
      event: 'owner.needed',
      events: ['owner.needed', 'queue.idle'],
      file: 'notify-discord.mjs',
      purpose: 'a Discord message when owner questions wait or the queue has nothing left to do (the URL from DISCORD_WEBHOOK_URL)',
      blockable: false,
      env: [need('DISCORD_WEBHOOK_URL', 'a Discord webhook URL (https)')],
    },
    {
      name: 'linear-sync',
      use: 'linear',
      create: 'LINEAR_CREATE',
      version: '1.3.0',
      title: 'Linear issue per task',
      category: 'issues',
      event: 'task.added',
      events: ['task.added', 'after.merge', 'after.push'],
      file: 'linear-sync.mjs',
      purpose: 'creates or links a Linear issue per task, moves it to done on merge and comments the pushed sha (key from LINEAR_API_KEY)',
      blockable: false,
      env: [need('LINEAR_API_KEY', 'a personal Linear API key'), maybe('LINEAR_TEAM_ID', 'the team, when the key sees more than one')],
    },
    {
      name: 'jira-sync',
      use: 'jira',
      create: 'JIRA_CREATE',
      version: '1.3.0',
      title: 'Jira issue per task',
      category: 'issues',
      event: 'task.added',
      events: ['task.added', 'after.merge', 'after.push'],
      file: 'jira-sync.mjs',
      purpose: 'creates or links a Jira issue per task, moves it to done on merge and comments the pushed sha (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT)',
      blockable: false,
      env: [
        need('JIRA_BASE_URL', 'the URL of your Jira Cloud site (https), or https://api.atlassian.com/ex/jira/<cloudId> for a token with scopes'),
        need('JIRA_EMAIL', 'the email of the account the token belongs to'),
        need('JIRA_API_TOKEN', 'a Jira API token (it lasts at most a year)'),
        need('JIRA_PROJECT', 'the project key, such as ENG'),
        maybe('JIRA_ISSUE_TYPE', 'the issue type (default Task)'),
      ],
    },
  ].map(filledIn),
);

/** What the plugin that took over does. */
const takesOver = (s) =>
  s.create
    ? `${s.use} makes the issues too when ${s.create}=on is set where the queue runs, and uses the links ${s.name} stored. It comments the merge, but not the push. While ${s.name} is on, ${s.use} makes none.`
    : `${s.use} does the same and more.`;

/** The line about a retired sample: what to use instead, what that takes, and that a copy goes on. */
const retiredLine = (s) =>
  `${s.name} no longer ships with Ravenseat: ${takesOver(s)}${s.setup ? ` It needs more setup than a webhook address: ${s.setup}.` : ''} Turn that on with: ravenseat plugins enable ${s.use}. A copy of ${s.name} that is on goes on working until you turn it off with: ravenseat plugins disable ${s.name}`;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The names in hooks a plugin gets an entry under: its events, or NO_EVENT when its file names none at all. */
const entryNames = (p) => (p.events.length || p.laterEvents.length ? p.events : [NO_EVENT]);

/** The events of a plugin or sample in a line. */
const eventsText = (p) => p.events.join(', ') || 'no event';

/** How to try a plugin that no event runs, as a sentence. */
const tryText = (p) => (p.commands.length ? `Try it with: ravenseat ${p.name} ${p.commands[0].name}` : p.types && !p.panels.length && !p.pages.length ? 'Its task types are in: ravenseat types' : 'Its panels and pages are on the board');

/** The sample by name, also a retired one, or null. */
function sampleFor(name) {
  return [...SAMPLES, ...RETIRED].find((s) => s.name === name) ?? null;
}

/** The plugin that ships as the folder <sampleDir>/<name>/, as checkManifest gives it, or null. */
function folderSample(name, sampleDir = SAMPLE_DIR) {
  if (sampleFor(name)) return null;
  try {
    const { plugin } = PM.checkManifest(parseJson(fs.readFileSync(path.join(sampleDir, name, PM.MANIFEST_FILE), 'utf8')));
    return plugin?.name === name ? plugin : null;
  } catch {
    return null; // error-ignored: no such folder, or no plugin in it
  }
}

/** Every plugin that ships as a folder, in name order. */
function folderSamples(sampleDir = SAMPLE_DIR) {
  let names;
  try {
    names = fs.readdirSync(sampleDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return []; // error-ignored: enable says which sample is missing
  }
  return names.sort().map((name) => folderSample(name, sampleDir)).filter(Boolean);
}

/** The files of a shipped folder: [{ rel, data }], rel with "/". */
function filesIn(dir, at = '') {
  return fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((d) => {
    const rel = `${at}${d.name}`;
    return d.isDirectory() ? filesIn(dir, `${rel}/`) : [{ rel, data: fs.readFileSync(path.join(dir, rel)) }];
  });
}

/** The project's copy of a shipped folder: 'none', 'same' (every shipped file is as it ships; more files do not count) or 'edited'. */
function folderCopy(root, name, sampleDir = SAMPLE_DIR) {
  const dest = path.join(root, ...HOOK_DIR.split('/'), name);
  if (!fs.lstatSync(dest, { throwIfNoEntry: false })) return 'none';
  try {
    return filesIn(path.join(sampleDir, name)).every((f) => fs.readFileSync(path.join(dest, f.rel)).equals(f.data)) ? 'same' : 'edited';
  } catch {
    return 'edited'; // error-ignored: a file is gone or cannot be read, so it is not as it ships
  }
}

/** Copies a shipped folder into the project, whole or not at all. Throws when it cannot. */
function copyFolder(root, name, sampleDir) {
  const base = path.join(root, ...HOOK_DIR.split('/'));
  const tmp = path.join(base, `.${name}.copy-${process.pid}.tmp`); // a name with a dot first is never read as a plugin
  try {
    for (const { rel, data } of filesIn(path.join(sampleDir, name))) {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), data);
    }
    renameWithRetry(tmp, path.join(base, name));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The line about an installed copy of a shipped folder that is older than the one that ships, or null. added: it came from a link. */
function olderFolder(p, added, sampleDir = SAMPLE_DIR) {
  const now = added ? null : folderSample(p.name, sampleDir)?.version;
  if (!now || p.version.localeCompare(now, 'en', { numeric: true }) >= 0) return null;
  return `Your copy ${HOOK_DIR}/${p.name}/ is older than the one that ships (${p.version}, now ${now}) and is kept. To update: move it out of ${HOOK_DIR}/, then run ravenseat plugins enable ${p.name}`;
}

/** A sample as a ravenseat-plugin.json object (format 1). */
function sampleManifest(s) {
  return {
    format: PM.FORMAT,
    name: s.name,
    version: s.version,
    title: s.title,
    description: s.purpose,
    category: s.category,
    run: ['node', s.file],
    events: [...s.events],
    env: s.env.map((e) => ({ ...e })),
    canBlock: s.blockable,
    wants: [...s.wants],
    ...(s.timeoutSec === null ? {} : { timeoutSec: s.timeoutSec }),
  };
}

/** The script path as the config names it: .ravenseat/hooks/<name>.mjs. */
function scriptRel(name) {
  return `${HOOK_DIR}/${name}.mjs`;
}

/**
 * The line about a copied sample that is retired, or older than the one that ships by the version in its first line, or null.
 * @param {string|null} text the copy's text
 * @param {boolean} block is it turned on with --block (enable without it would take that away)
 */
function olderCopy(s, text, block) {
  if (s.use) return retiredLine(s);
  if (text === null) return null;
  const have = /^\uFEFF?\/\/ [a-z-]+ (\d+\.\d+\.\d+):/.exec(text)?.[1] ?? FIRST_VERSION;
  if (have.localeCompare(s.version, 'en', { numeric: true }) >= 0) return null;
  return `Your copy ${scriptRel(s.name)} is older than the sample (${have}, now ${s.version}) and is kept. To update: rename it, then run ravenseat plugins enable ${s.name}${block ? ' --block' : ''}`;
}

/** A copied sample's text, or null when there is none or it cannot be read. */
function copyOf(root, name) {
  try {
    return fs.readFileSync(path.join(root, ...scriptRel(name).split('/')), 'utf8');
  } catch {
    return null;
  }
}

/** The catalog as lines, for a usage error and `ravenseat hooks enable` without a name. */
function catalogLines(sampleDir = SAMPLE_DIR) {
  const folders = folderSamples(sampleDir).map((p) => ({ name: p.name, events: p.events, blockable: p.canBlock, purpose: p.description || p.title }));
  return [...SAMPLES, ...folders].map((s) => `  ${s.name} (${eventsText(s)}${s.blockable ? ', note by default, --block to block' : ''}): ${s.purpose}`);
}

/** True when the disk the project is on reads "A" and "a" as the same name. */
function ignoresCase(root) {
  const stat = (p) => fs.statSync(p, { throwIfNoEntry: false, bigint: true });
  for (const p of [path.join(root, '.ravenseat'), path.join(root, 'queue.config.json'), path.resolve(root)]) {
    const { dir, base } = path.parse(p);
    const swapped = base.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    const a = swapped === base ? undefined : stat(p);
    if (!a) continue;
    const b = stat(path.join(dir, swapped));
    return Boolean(b && a.ino === b.ino && a.dev === b.dev);
  }
  return false;
}

/** The real path: links followed, and on Windows short names and case as they are on the disk. A part that is missing stays as written. */
function realOf(p) {
  const rest = [];
  for (let at = p; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest);
    } catch {
      if (path.dirname(at) === at) return p; // error-ignored: nothing of it is there, so the plain path is all there is
      rest.unshift(path.basename(at));
    }
  }
}

/**
 * The one rule for "this path in an entry is that file, or is in that folder" (rel ends with "/"), in every spelling this
 * disk takes: relative, the full path, another case where case does not count, or through a link.
 * @returns {(arg: unknown) => boolean}
 */
function leadsTo(root, rel) {
  const inFolder = rel.endsWith('/');
  const key = ignoresCase(root) ? (p) => p.toLowerCase() : (p) => p;
  const under = (base) => key(path.join(base, ...rel.split('/').filter(Boolean)) + (inFolder ? path.sep : ''));
  const [plain, real] = [under(path.resolve(root)), under(realOf(path.resolve(root)))];
  const hit = (p, to) => (inFolder ? key(p).startsWith(to) : key(p) === to);
  return (arg) => {
    if (typeof arg !== 'string' || !arg) return false;
    const full = path.resolve(root, arg.replace(/\\/g, '/'));
    return hit(full, plain) || hit(full, real) || hit(realOf(full), real);
  };
}

/** The test for a config entry: does it run this sample's script? */
function runsSample(root, name) {
  const is = leadsTo(root, scriptRel(name));
  return (entry) => isObject(entry) && Array.isArray(entry.cmd) && entry.cmd.some(is);
}

/** The test for a config entry: is its script in the plugin folder of this name? */
function runsPlugin(root, name) {
  const is = leadsTo(root, `${HOOK_DIR}/${name}/`);
  return (entry) => isObject(entry) && is(scriptArg(entry.cmd));
}

const lowerCase = (s) => s.normalize('NFC').toLowerCase();

/**
 * Is a name, letter for letter, a plugin here: a folder, a record under `plugins` or an entry's folder? The disk itself also
 * takes another case or a dot at the end, and the config then does not know the plugin that is found.
 * @param {object} obj the config
 * @returns {{ known: boolean, near: string|null }} near: the plugin that is spelled in another way
 */
function findName(name, root, obj) {
  const base = path.join(root, ...HOOK_DIR.split('/'));
  const there = (p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
  const onDisk = there(base) ? fs.readdirSync(base) : [];
  const isFolder = (f) => {
    try {
      return !f.startsWith('.') && f !== 'node_modules' && fs.statSync(path.join(base, f)).isDirectory();
    } catch {
      return false; // error-ignored: a link that leads nowhere is no plugin folder
    }
  };
  const inEntries = Object.values(isObject(obj.hooks) ? obj.hooks : {})
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .map((e) => (isObject(e) ? scriptArg(e.cmd) : null))
    .filter(Boolean)
    .map((script) => path.relative(root, path.resolve(root, script.replace(/\\/g, '/'))).split(path.sep).join('/'))
    .filter((rel) => rel.startsWith(`${HOOK_DIR}/`))
    .map((rel) => rel.slice(HOOK_DIR.length + 1).split('/'))
    .filter((parts) => parts.length > 1)
    .map(([folder]) => folder);
  const records = isObject(obj.plugins) ? Object.keys(obj.plugins) : [];
  const known = [...new Set([...onDisk.filter(isFolder), ...records, ...inEntries])];
  const lower = lowerCase(name);
  // A plugin that was added keeps its name, always in lower case, when its folder is renamed to another case.
  const added = records.includes(lower);
  if (added && name !== lower && !onDisk.includes(lower)) return { known: false, near: lower };
  const otherOnDisk = !(added && name === lower) && !onDisk.includes(name) && known.includes(name) && there(path.join(base, name));
  if (known.includes(name) && !otherOnDisk) return { known: true, near: null };
  return { known: false, near: known.find((k) => k !== name && lowerCase(k) === lower) ?? null };
}

/**
 * True when enable wrote the entry: the plugin's name and "required": false. An entry the user wrote by hand gets the name
 * at enable, but not that field, and one where the user changed it is the user's own. The exception: one written by hand
 * with "required": false looks the same once it has the name, so it goes when the plugin drops the event.
 */
function writtenByEnable(entry, name) {
  return entry.plugin === name && entry.required === false;
}

/** The events whose list in a config's hooks object has an entry that `runs` accepts. */
function eventsOn(hooks, runs) {
  return isObject(hooks) ? Object.keys(hooks).filter((ev) => Array.isArray(hooks[ev]) && hooks[ev].some(runs)) : [];
}

const powerWords = (may) => require('./userHookPowers.js').MAY_WORDS.filter((w) => Array.isArray(may) && may.includes(w));

/** Every power an entry that `runs` accepts has. On a watched event only some count (lib/userHookPowers.js wordsOn). */
function powersOn(hooks, runs) {
  const { wordsOn } = require('./userHookPowers.js');
  return powerWords(eventsOn(hooks, runs).flatMap((ev) => hooks[ev].filter(runs).flatMap((e) => wordsOn(e.may, isWatch(ev)))));
}

/** The plugin folders of a project; a sample's name is taken. */
function readPlugins(root) {
  return PM.readPlugins(root, { taken: [...SAMPLES, ...RETIRED].map((s) => s.name) });
}

/**
 * What is installed in a project: every plugin folder, and every sample that is turned on or copied.
 * @param {{ root: string, hooks?: object, records?: object, env?: object }} o hooks and records: the config's `hooks` and
 *   `plugins` objects
 * @returns {{ plugins: object[], problems: { folder: string, line: string, missing: boolean }[] }} plugin: the fields of
 *   pluginManifest.checkManifest plus source ('folder' or 'sample'), on, missingEnv, paused, may and stored. on: the events it
 *   is turned on for; missingEnv: the names of the required env variables that are not set (never a value); paused: why it
 *   gets no watched events and its commands are refused, else null; older: the line that the copy is older than what ships (olderCopy, olderFolder), or null; may: the powers it has; stored: the ones kept for it while it is off
 */
function installedPlugins({ root, hooks = {}, records = {}, env = process.env, sampleDir = SAMPLE_DIR }) {
  const row = (p, source, runs) => {
    const on = eventsOn(hooks, runs);
    const added = source === 'folder' && isObject(records) && Object.hasOwn(records, p.name);
    const stored = !on.length && added ? powerWords(records[p.name]?.may) : [];
    const older = source === 'folder' ? olderFolder(p, added, sampleDir) : null;
    return { ...p, source, on, clash: on.length ? clashOf(root, p.name, hooks) : null, missingEnv: missingEnv(p, env), paused: on.length ? pausedWhy(root, p.name) : null, may: powersOn(hooks, runs), stored, older };
  };
  const read = readPlugins(root);
  const sampleRow = (s) => {
    const runs = runsSample(root, s.name);
    const p = row(PM.checkManifest(sampleManifest(s)).plugin, 'sample', runs);
    return { ...p, older: olderCopy(s, copyOf(root, s.name), p.on.some((ev) => hooks[ev].some((e) => runs(e) && e.cmd.includes('--block')))) };
  };
  const samples = [...SAMPLES, ...RETIRED].map(sampleRow).filter(
    (p) => p.on.length || fs.existsSync(path.join(root, ...scriptRel(p.name).split('/'))),
  );
  return { plugins: [...read.plugins.map((p) => row(p, 'folder', runsPlugin(root, p.name))), ...samples], problems: read.problems };
}

/** Two that write to the same service: only one of them should be on. */
const CLASHES = Object.freeze({
  linear: { other: 'linear-sync', service: 'Linear' },
  'linear-sync': { other: 'linear', service: 'Linear' },
  slack: { other: 'slack-queue-idle', service: 'Slack' },
  'slack-queue-idle': { other: 'slack', service: 'Slack' },
  jira: { other: 'jira-sync', service: 'Jira' },
  'jira-sync': { other: 'jira', service: 'Jira' },
  discord: { other: 'notify-discord', service: 'Discord' },
  'notify-discord': { other: 'discord', service: 'Discord' },
  ntfy: { other: 'ntfy-owner-needed', service: 'ntfy' },
  'ntfy-owner-needed': { other: 'ntfy', service: 'ntfy' },
});

/** The one that is on and clashes with this name: { other, service }, or null. */
function clashOf(root, name, hooks) {
  const c = Object.hasOwn(CLASHES, name) ? CLASHES[name] : null;
  return c && eventsOn(hooks, (sampleFor(c.other) ? runsSample : runsPlugin)(root, c.other)).length ? c : null;
}

/** The line for a clash, as a list. */
const clashLines = (name, clash) =>
  clash ? [`Clashes with ${clash.other}, which is on too: both write to ${clash.service}. Keep one of them: ravenseat plugins disable ${clash.other}, or ravenseat plugins disable ${name}.`] : [];

/** Why the reader or the limit on commands paused a plugin, or null. Never throws: the list is shown without it. */
function pausedWhy(root, name) {
  try {
    const PP = require('./pluginPump.js');
    return PP.pausedBy(PP.placesOf(root).folder, name)?.reason ?? null;
  } catch {
    return null; // error-ignored: a note in the list only
  }
}

/**
 * Writes where a plugin that watches starts in the time log: now. Only when it is newly on for watched events, or paused.
 * One that cannot be written is no error: the reader then starts the plugin at its first look.
 */
function startWatching(root, name, wasOn) {
  try {
    const PP = require('./pluginPump.js');
    const { folder, log } = PP.placesOf(root);
    if (log && (!wasOn || !PP.readState(folder, name) || PP.pausedBy(folder, name))) PP.startFromNow({ folder, log, name });
  } catch {
    // error-ignored: see above
  }
}

/** Lifts the pause of the limit on commands (lib/pluginActions.js): the user turned the plugin on. */
function liftPause(root, name) {
  try {
    require('./pluginActions.js').clearPause(require('./pluginPump.js').placesOf(root).folder, name);
  } catch {
    // error-ignored: it stays paused, and the list says so
  }
}

/** Forgets where a plugin was in the time log, so it starts from now when it is turned on again. Never throws. */
function stopWatching(root, name) {
  try {
    const PP = require('./pluginPump.js');
    PP.dropState(PP.placesOf(root).folder, name);
  } catch {
    // error-ignored: the reader or the next queue command forgets it (lib/pluginPump.js)
  }
}

/** The events where a `block` answer stops the step (lib/lifecycle.js), whatever the plugin's file says in canBlock. */
const STOPPING_EVENTS = Object.freeze(['before.merge', 'worktree.created']);

/** One line per event where this plugin can stop the step: the events in its file and those it is on for (they can differ). */
function stopLines(p) {
  return STOPPING_EVENTS.filter((e) => p.events.includes(e) || p.on?.includes(e)).map((e) => `Can stop a step: ${e} waits for this plugin, and its answer can stop it, with or without --block.`);
}

/**
 * What the user has to know about a plugin, one line each: the steps it can stop (a plugin folder only: the samples' own
 * code is known), a copy that is older than the sample, unset env names, the powers it has, the ones it asks for and does not have, parts that need a newer
 * Ravenseat.
 */
function noticeLines(p) {
  const { MAY_WORDS } = require('./userHookPowers.js');
  const newer = [...p.unknownNeeds, ...p.laterEvents.map((e) => `event ${e}`), ...p.wants.filter((w) => !MAY_WORDS.includes(w.power)).map((w) => `power ${w.power}`)];
  if (p.boardParts) newer.push('board parts');
  const [has, stored] = [p.may ?? [], p.stored ?? []];
  const lines = p.source === 'sample' ? [] : stopLines(p);
  const watches = p.on?.some(isWatch) ?? true;
  if (p.paused) lines.push(`Paused, ${watches ? 'gets no events' : 'its commands are refused'}: ${p.paused}. Start it again with: ravenseat plugins enable ${p.name}`);
  if (p.poll) lines.push(`On a timer: it is run every ${p.poll} seconds while it is on, also when the queue is quiet, so the background reader stays running.`);
  if (p.issues) lines.push(`An issue source: while it is on, ${p.issues.run.join(' ')} is run to fetch issues for the board's Issues page (ravenseat issues every ${p.name} <time> sets how often).`);
  for (const [name, t] of Object.entries(p.types ?? {}))
    lines.push([`Task type it brings while it is on: ${name}, on top of ${PM.clean(t.base)}`, ...require('./taskTypes.js').changeLines(t)].join('. '));
  // Turning a plugin on is no yes to its agent files: only the add dialog, which names them, and helpers approve are.
  for (const r of p.reviewers ?? []) lines.push(`Brings the reviewer ${r.name}, which runs only when you have approved it. See ravenseat helpers; when it is not there: ravenseat helpers add ${HOOK_DIR}/${p.name}/${r.file}, then ravenseat helpers approve ${r.name}`);
  if (p.older) lines.push(p.older);
  lines.push(...clashLines(p.name, p.clash), ...unsetLines(p.missingEnv));
  lines.push(...powerNotes({ ...p, may: has, stored }));
  if (newer.length) lines.push(`Needs a newer Ravenseat (not used by this one): ${newer.join(', ')}`);
  return lines;
}

/** The powers a plugin has, gets back, and asks for without having them, with the command that gives those. */
function powerNotes({ name, wants, may = [], stored = [] }) {
  const { MAY_WORDS, hasPower } = require('./userHookPowers.js');
  const asks = wants.filter((w) => MAY_WORDS.includes(w.power) && !hasPower([...may, ...stored], w.power));
  const lines = [];
  if (may.length) lines.push(`Has these powers, from you: ${may.join(', ')}.`);
  if (stored.length) lines.push(`Gets these powers back when you turn it on, if its files are as they were added: ${stored.join(', ')}.`);
  if (asks.length) {
    const words = [...new Set(asks.map((w) => w.power))].join(',');
    // The push guard's own reading of that command: the powers Claude has to ask the owner about.
    const owners = require('./approval/calls.js').pluginPowerOf(['plugins', 'enable', name, '--may', words])?.powers ?? [];
    lines.push(`Asks for: ${asks.map((w) => (w.why ? `${w.power} (${w.why})` : w.power)).join(', ')}. The plugin cannot turn that on. To give it: ravenseat plugins enable ${name} --may ${words}${owners.length ? ` (only you can give ${owners.join(', ')})` : ''}`);
  }
  return lines;
}

/** The line that names the required env variables that are not set: names only, never a value. */
const unsetLines = (names) => (names.length ? [`Not set in your environment: ${names.join(', ')}`] : []);

/** The names of the required env variables that are not set. */
function missingEnv(p, env) {
  return p.env.filter((e) => e.required && !env[e.name]).map((e) => e.name);
}

/** The config file's text (null when it does not exist yet) and its object; throws with a readable reason. */
function readConfigText(configFile) {
  let text = null;
  try {
    text = fs.readFileSync(configFile, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') throw new Error(`could not read ${configFile} (${e.message})`);
  }
  const src = String(text ?? '').replace(new RegExp('^\\uFEFF'), '');
  let obj = {};
  if (src.trim()) {
    try {
      obj = JSON.parse(src);
    } catch (e) {
      throw new Error(`${configFile} is not valid JSON (${e.message})`);
    }
  }
  if (!isObject(obj)) throw new Error(`${configFile} is not a JSON object`);
  return { text, obj };
}

/** The default writer: the same atomic write `settings set` uses (lib/store/fileBackend.js writeText). */
function writeAtomic(file, text) {
  require('./store/fileBackend.js').writeText(file, text, { mkdir: false });
}

const SV = () => require('./settingsView.js');

/**
 * Wires one script on its events: one entry per event, one write for all of them (none when nothing changes).
 * @param {{ text: string|null, obj: object }} cfg readConfigText's answer
 * @param {{ configFile: string, write: Function, events: ReadonlyArray<string>, cmd: string[], rel: string, runs: (entry: unknown) => boolean,
 *   id?: { plugin?: string }, timeoutSec?: number|null }} o runs: does an entry already run this hook; id: the plugin's name on
 *   its entry (its entries on an event no longer in `events` are taken away); timeoutSec: set on a new entry only (the
 *   user's own number stays); more: `write` has something to add, so it is called also when no entry changes
 * @returns {{ code: number, lines: string[] }}
 */
function wire(cfg, { configFile, write, events, cmd, rel, runs, id = {}, timeoutSec = null, more = false }) {
  const same = more ? '' : ' (queue.config.json not changed)';
  // One the user wrote by hand stays, also after enable put the plugin's name on it (the exception: writtenByEnable).
  const stale = (e) => runs(e) && Boolean(id.plugin) && writtenByEnable(e, id.plugin);
  const lines = [];
  const hooks = isObject(cfg.obj.hooks) ? cfg.obj.hooks : {};
  let text = cfg.text;
  const changed = [];
  const dropped = eventsOn(hooks, stale).filter((ev) => !events.includes(ev));
  try {
    for (const ev of events) {
      const list = Array.isArray(hooks[ev]) ? hooks[ev] : [];
      const at = list.findIndex(runs);
      let next = list;
      if (at < 0) next = [...list, { ...id, cmd, ...(timeoutSec === null ? {} : { timeoutSec }), required: false }];
      else if (JSON.stringify(list[at].cmd) !== JSON.stringify(cmd) || (id.plugin && list[at].plugin !== id.plugin))
        next = list.map((e, i) => (i === at ? { ...e, ...id, cmd } : e));
      if (next === list && ev === NO_EVENT) lines.push(`${id.plugin} is on already${same}.`);
      else if (next === list) lines.push(`hooks.${ev} already runs ${rel}${cmd.includes('--block') ? ' with --block' : ''}${same}.`);
      else {
        text = SV().setJsonText(text, ['hooks', ev], next);
        changed.push(ev);
      }
    }
    for (const ev of dropped) {
      const next = hooks[ev].filter((e) => !stale(e));
      text = next.length ? SV().setJsonText(text, ['hooks', ev], next) : SV().removeJsonText(text, ['hooks', ev]);
    }
    if (changed.length || dropped.length || more) write(configFile, text);
  } catch (e) {
    return { code: 1, lines: [...lines, `hooks enable: could not write ${configFile} (${e.message}).`] };
  }
  for (const ev of changed)
    lines.push(
      ev === NO_EVENT
        ? `${id.plugin} is on. It runs on no event: only its commands, panels, pages and issues are used (hooks.${NO_EVENT} in queue.config.json updated).`
        : `hooks.${ev} now runs ${cmd.join(' ')} (required false; queue.config.json updated).`,
    );
  for (const ev of dropped)
    lines.push(
      ev === NO_EVENT
        ? `hooks.${NO_EVENT} no longer names ${id.plugin}: its file names an event now (queue.config.json updated).`
        : `hooks.${ev} no longer runs ${rel}: the plugin's file does not name that event now (queue.config.json updated).`,
    );
  return { code: 0, lines };
}

/** The default `after` of enable and disable: the config is written, so what follows runs now. */
const atOnce = (fn) => fn();

/**
 * `enable` for a plugin that ships as a folder: copies it when the project has none, then turns it on as any plugin folder. What
 * would refuse it is looked at first, so a refusal leaves no copy.
 */
function enableFolder(p, sampleDir, o) {
  const rel = `${HOOK_DIR}/${p.name}/`;
  const lines = [];
  const copy = folderCopy(o.root, p.name, sampleDir);
  if (copy === 'none') {
    if (o.block && !p.canBlock) return { code: 2, lines: [`${p.name} never blocks, so --block does not apply (it runs on ${eventsText(p)}).`] };
    try {
      readConfigText(o.configFile);
      copyFolder(o.root, p.name, sampleDir);
    } catch (e) {
      return { code: 1, lines: [`hooks enable: ${e.message}. Nothing was changed.`] };
    }
    lines.push(`Copied the plugin to ${rel}.`);
  } else lines.push(copy === 'same' ? `${rel} is already there (the same as the one that ships).` : `${rel} differs from the one that ships: your copy is kept (never overwritten).`);
  const r = enablePlugin(p.name, o);
  return { ...r, lines: [...lines, ...r.lines] };
}

/** What `enable <name>` would turn on: the sample, the plugin's folder here, or the one that ships. Null when there is none. */
function toEnable(name, root, sampleDir = SAMPLE_DIR) {
  const s = sampleFor(name);
  if (s) return PM.checkManifest(sampleManifest(s)).plugin;
  const shipped = folderSample(name, sampleDir);
  if (shipped && folderCopy(root, name, sampleDir) === 'none') return shipped;
  return readPlugins(root).plugins.find((p) => p.name === name) ?? null;
}

/** The answer to a name that is no sample and no plugin folder. near: findName's. */
function unknownName(name, plugins, near = null) {
  const own = plugins.length ? [`Your plugins: ${plugins.map((p) => p.name).join(', ')}`] : [];
  return { code: 2, lines: [`Unknown sample "${name}".${near ? ` Did you mean ${near}?` : ''} The samples:`, ...catalogLines(), ...own] };
}

/** The powers after the write: the caller's `write` may have given back stored ones (lib/pluginFetch.js switchWriter). */
function powersNow(configFile, before, runs) {
  try {
    return powersOn(readConfigText(configFile).obj.hooks, runs);
  } catch {
    return powersOn(before.hooks, runs); // error-ignored: the write itself went well, so this is a file that is being saved again
  }
}

/** `enable` for a plugin folder: wires its script on its events. Nothing is copied and nothing runs. */
function enablePlugin(name, { root, configFile, block, write, after, env, more }) {
  const { plugins, problems } = readPlugins(root);
  const p = plugins.find((x) => x.name === name);
  if (!p) {
    const bad = problems.find((x) => x.folder === name);
    return bad ? { code: 1, lines: [`${bad.line}. Nothing was changed.`] } : unknownName(name, plugins);
  }
  if (p.unknownNeeds.length) return { code: 1, lines: [`${name} needs a newer Ravenseat (it needs ${p.unknownNeeds.join(', ')}). Nothing was changed.`] };
  const names = entryNames(p);
  if (!names.length) return { code: 1, lines: [`${name} needs a newer Ravenseat: this one does not send it ${p.laterEvents.join(', ')}. Nothing was changed.`] };
  if (block && !p.canBlock) return { code: 2, lines: [`${name} does not read --block (no "canBlock" in its file), so --block does not apply. It runs on ${eventsText(p)}. Nothing was changed.`, ...stopLines(p)] };
  let cfg;
  try {
    cfg = readConfigText(configFile);
  } catch (e) {
    return { code: 1, lines: [`hooks enable: ${e.message}. Nothing was changed.`] };
  }
  const cmd = [p.run[0], p.rel, ...p.run.slice(2), ...(block ? ['--block'] : [])];
  const runs = runsPlugin(root, name);
  const watches = p.events.some(isWatch);
  const r = wire(cfg, { configFile, write, events: names, cmd, rel: p.rel, runs, id: { plugin: name }, timeoutSec: p.timeoutSec, more });
  if (r.code !== 0) return r;
  // After the config: a write that failed leaves the position and the pause as they were (after: see enableSample).
  after(() => {
    if (watches) startWatching(root, name, eventsOn(cfg.obj.hooks, runs).some(isWatch));
    liftPause(root, name); // last: startWatching looks at it
  });
  const lines = [...r.lines, `The file: ${path.join(root, ...p.rel.split('/'))} (read it before you run it).`];
  const byHand = eventsOn(cfg.obj.hooks, (e) => runs(e) && !writtenByEnable(e, name));
  const kept = byHand.filter((ev) => ev !== NO_EVENT && !p.events.includes(ev) && !p.laterEvents.includes(ev));
  lines.push(...kept.map((ev) => `hooks.${ev} keeps the entry you wrote, so ${name} still runs there: the plugin's file does not name that event.`));
  lines.push(...noticeLines({ ...p, on: byHand, clash: clashOf(root, name, cfg.obj.hooks), missingEnv: missingEnv(p, env), may: powersNow(configFile, cfg.obj, runs) }));
  if (watches)
    lines.push(
      'It gets every new event it watches from now on, in batches. Nothing older is sent.',
      'It gets whole rows of the time log, also owner decisions, setting values and reasons.',
      '"*" and the task, question, review and plan events also send task titles, question texts, the owner\'s answers and review findings.',
    );
  const direct = p.events.find((e) => EVENTS.includes(e));
  if (names.includes(NO_EVENT)) lines.push(`Nothing ran. ${tryText(p)}`);
  else lines.push(direct ? `Nothing ran. Try it with: ravenseat hooks test ${direct}` : 'Nothing ran.');
  return { code: 0, lines };
}

/**
 * `ravenseat hooks enable <name> [--block]`: copies the sample (a file or a folder) and wires it, or wires a plugin folder. Nothing runs.
 * @param {string} name a catalog name or a plugin folder's name
 * @param {{ root: string, configFile: string, block?: boolean, sampleDir?: string, write?: (file: string, text: string) => void,
 *   after?: (fn: () => void) => void, env?: object, more?: boolean }} o env: where the required keys are looked for (only their
 *   names are shown); more: see wire; after: gets what must wait for the config write (where a plugin that watches
 *   starts). A caller whose `write` only takes the text runs it when its own write is done (lib/pluginFetch.js saveConfig)
 * @returns {{ code: number, lines: string[] }} code 0 done (or nothing to do), 1 a file problem, 2 a usage error
 */
function enableSample(name, { root, configFile, block = false, sampleDir = SAMPLE_DIR, write = writeAtomic, after = atOnce, env = process.env, more = false }) {
  const s = sampleFor(name);
  if (!s) {
    const o = { root, configFile, block, write, after, env, more };
    const shipped = folderSample(name, sampleDir);
    return shipped ? enableFolder(shipped, sampleDir, o) : enablePlugin(name, o);
  }
  if (s.use) return { code: 1, lines: [retiredLine(s)] };
  if (block && !s.blockable) return { code: 2, lines: [`${name} never blocks, so --block does not apply (it runs on ${s.event}).`] };
  const source = path.join(sampleDir, s.file);
  let sample;
  try {
    sample = fs.readFileSync(source, 'utf8');
  } catch {
    return { code: 1, lines: [`The sample ${name} is not shipped in this version (${source} is missing). Nothing was changed.`] };
  }
  let cfg;
  try {
    cfg = readConfigText(configFile);
  } catch (e) {
    return { code: 1, lines: [`hooks enable: ${e.message}. Nothing was changed.`] };
  }
  const lines = [];
  const rel = scriptRel(name);
  const dest = path.join(root, ...rel.split('/'));
  let own = null;
  try {
    own = fs.readFileSync(dest, 'utf8');
  } catch {
    own = null;
  }
  if (own === null) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, sample);
    lines.push(`Copied the sample to ${rel}.`);
  } else if (own === sample) lines.push(`${rel} is already there (the same as the sample).`);
  else lines.push(olderCopy(s, own, block) ?? `${rel} differs from the sample: your copy is kept (never overwritten).`);

  const cmd = ['node', rel, ...(block ? ['--block'] : [])];
  const runs = runsSample(root, name);
  const r = wire(cfg, { configFile, write, events: s.events, cmd, rel, runs, timeoutSec: s.timeoutSec, more });
  lines.push(...r.lines);
  if (r.code !== 0) return { code: r.code, lines };
  lines.push(...powerNotes({ ...PM.checkManifest(sampleManifest(s)).plugin, may: powersNow(configFile, cfg.obj, runs) }));
  lines.push(`The file: ${dest} (read it before you run it).`, ...clashLines(name, clashOf(root, name, cfg.obj.hooks)), ...unsetLines(missingEnv(s, env)));
  lines.push(`Nothing ran. Try it with: ravenseat hooks test ${s.event}`);
  return { code: 0, lines };
}

/**
 * `ravenseat hooks disable <name>`: removes the entries of the sample or plugin folder from hooks.<event>; the files stay.
 * @param {string} name a catalog name or a plugin folder's name
 * @param {{ root: string, configFile: string, write?: (file: string, text: string) => void, after?: (fn: () => void) => void }} o
 *   after: see enableSample
 * @returns {{ code: number, lines: string[] }}
 */
function disableSample(name, { root, configFile, write = writeAtomic, after = atOnce }) {
  const s = sampleFor(name);
  let cfg;
  try {
    cfg = readConfigText(configFile);
  } catch (e) {
    return { code: 1, lines: [`hooks disable: ${e.message}. Nothing was changed.`] };
  }
  if (!s) {
    // "slack/lib" and "Slack" are no plugin either: they would match the entries of slack.
    const found = findName(name, root, cfg.obj);
    if (!found.known) return unknownName(name, readPlugins(root).plugins, found.near);
  }
  const rel = s ? scriptRel(name) : `${HOOK_DIR}/${name}/`;
  const runs = s ? runsSample(root, name) : runsPlugin(root, name);
  const on = eventsOn(cfg.obj.hooks, runs);
  const removed = s ? s.events.filter((ev) => on.includes(ev)) : on;
  // The place enable gives (lib/pluginDecide.js): it says nothing for a plugin that is off, and comes back only on a yes.
  const PD = require('./pluginDecide.js');
  const places = s ? [] : PD.QUEUE_POINTS.filter((point) => PD.pickOf(cfg.obj, point) === name);
  const placeLines = places.map((point) => `${name} no longer decides the ${PD.WHAT[point]} (pluginDecides.${point} taken out of queue.config.json).`);
  const notOn = `${name} is not enabled (no ${s ? `hooks.${s.events.join('/')}` : 'hooks'} entry runs ${rel}).`;
  if (!removed.length && !places.length) return { code: 0, lines: [notOn] };
  let text = cfg.text;
  try {
    for (const ev of removed) {
      const next = cfg.obj.hooks[ev].filter((e) => !runs(e));
      text = next.length ? SV().setJsonText(text, ['hooks', ev], next) : SV().removeJsonText(text, ['hooks', ev]);
    }
    for (const point of places) text = SV().removeJsonText(text, ['pluginDecides', point]);
    write(configFile, text);
  } catch (e) {
    return { code: 1, lines: [`hooks disable: could not write ${configFile} (${e.message}).`] };
  }
  if (!s && removed.some(isWatch)) after(() => stopWatching(root, name));
  const kept = fs.existsSync(path.join(root, ...rel.split('/')));
  return {
    code: 0,
    lines: [
      removed.length ? `Removed ${rel} from ${removed.map((ev) => `hooks.${ev}`).join(' and ')} (queue.config.json updated).${kept ? ` The ${s ? 'file' : 'folder'} ${rel} is kept.` : ''}` : notOn,
      ...placeLines,
    ],
  };
}

module.exports = { SAMPLES, RETIRED, SAMPLE_DIR, HOOK_DIR, sampleFor, folderSample, folderSamples, folderCopy, sampleManifest, scriptRel, catalogLines, installedPlugins, noticeLines, runsSample, runsPlugin, writtenByEnable, entryNames, tryText, findName, toEnable, enableSample, disableSample };
