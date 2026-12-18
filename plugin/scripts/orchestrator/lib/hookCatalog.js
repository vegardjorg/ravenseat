// =============================================================
// hookCatalog.js: the fixed list of sample user hooks and `ravenseat hooks enable|disable <name>` (HOOKS-4).
//
// A sample is a readable script in plugin/docs/queue/hooks-examples/. enable copies it to .ravenseat/hooks/<name>.mjs
// in the project root (never over a copy that differs from the sample: that copy is the user's own) and adds one entry
// { "cmd": ["node", ".ravenseat/hooks/<name>.mjs"], "required": false } under hooks.<event> in queue.config.json, written
// the way `settings set` writes it (lib/settingsView.js setJsonText, an atomic tmp-and-rename write). disable removes
// that entry and keeps the file. Nothing runs at enable. A second run changes nothing.
//
// The list is a constant on purpose, not a setting: a sample is shipped code the user reads before it runs.
// Used by: cli/hooks.mjs. Tested in tests/orchestrator/lib/__tests__/hookCatalog.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Where the samples ship: <plugin>/docs/queue/hooks-examples/. */
const SAMPLE_DIR = path.join(__dirname, '..', '..', '..', 'docs', 'queue', 'hooks-examples');

/** The hooks folder in the project root, as written in the config (forward slashes on every OS). */
const HOOK_DIR = '.ravenseat/hooks';

/**
 * The samples. blockable: the sample reads `--block` and then answers { block } instead of { note }. events: every event
 * enable wires the sample on (default [event]; notify-sound rides two).
 * @type {ReadonlyArray<{ name: string, event: string, events: ReadonlyArray<string>, file: string, purpose: string, blockable: boolean }>}
 */
const SAMPLES = Object.freeze(
  [
    {
      name: 'diff-hygiene',
      event: 'before.merge',
      file: 'diff-hygiene.mjs',
      purpose: 'notes added DO NOT MERGE, debugger, focused tests (.only) and console.log outside tests, with file:line',
      blockable: true,
    },
    {
      name: 'migration-safety',
      event: 'before.merge',
      file: 'migration-safety.mjs',
      purpose: 'notes added DROP TABLE, DROP COLUMN, TRUNCATE and ALTER ... DROP in .sql files and migration folders',
      blockable: true,
    },
    {
      name: 'bootstrap-codegen',
      event: 'worktree.created',
      file: 'bootstrap-codegen.mjs',
      purpose: 'runs prisma, drizzle-kit, graphql-codegen or an openapi script in a new worktree when the project uses it',
      blockable: false,
    },
    {
      name: 'ntfy-owner-needed',
      event: 'owner.needed',
      file: 'ntfy-owner-needed.mjs',
      purpose: 'a phone ping through ntfy when owner questions wait (the topic from NTFY_TOPIC)',
      blockable: false,
    },
    {
      name: 'slack-queue-idle',
      event: 'queue.idle',
      file: 'slack-queue-idle.mjs',
      purpose: 'a Slack message when the queue has nothing left to do (the URL from SLACK_WEBHOOK_URL)',
      blockable: false,
    },
    {
      name: 'auto-approve-rules',
      event: 'before.merge',
      file: 'auto-approve-rules.mjs',
      purpose: 'approves small class K tasks that change only docs or tests (needs "may": ["approve"], which you add yourself)',
      blockable: false,
    },
    {
      name: 'standup-note',
      event: 'after.merge',
      file: 'standup-note.mjs',
      purpose: "appends each merged task's id and title to a daily Markdown note (folder from STANDUP_DIR)",
      blockable: false,
    },
    {
      name: 'notify-sound',
      event: 'owner.needed',
      events: ['owner.needed', 'queue.idle'],
      file: 'notify-sound.mjs',
      purpose: 'a short beep or system sound when questions wait or the queue is idle; no network',
      blockable: false,
    },
    {
      name: 'notify-discord',
      event: 'owner.needed',
      file: 'notify-discord.mjs',
      purpose: 'a Discord message when owner questions wait (the URL from DISCORD_WEBHOOK_URL)',
      blockable: false,
    },
    {
      name: 'direnv-allow',
      event: 'worktree.created',
      file: 'direnv-allow.mjs',
      purpose: 'runs direnv allow in a new worktree that has an .envrc, when direnv is installed',
      blockable: false,
    },
    {
      name: 'sqlite-test-clone',
      event: 'worktree.created',
      file: 'sqlite-test-clone.mjs',
      purpose: 'copies a SQLite test database (the path from SQLITE_TEST_DB) into a new worktree',
      blockable: false,
    },
    {
      name: 'commitlint',
      event: 'before.merge',
      file: 'commitlint.mjs',
      purpose: 'notes commit subjects on the branch that do not follow Conventional Commits',
      blockable: true,
    },
    {
      name: 'bundle-size',
      event: 'before.merge',
      file: 'bundle-size.mjs',
      purpose: 'notes when a built bundle (BUNDLE_PATH, BUNDLE_MAX_KB) is over its size limit or grew past BUNDLE_MAX_GROWTH_PCT',
      blockable: true,
    },
    {
      name: 'linear-sync',
      event: 'task.added',
      events: ['task.added', 'after.merge', 'after.push'],
      file: 'linear-sync.mjs',
      purpose: 'creates or links a Linear issue per task, moves it to done on merge and comments the pushed sha (key from LINEAR_API_KEY)',
      blockable: false,
    },
    {
      name: 'jira-sync',
      event: 'task.added',
      events: ['task.added', 'after.merge', 'after.push'],
      file: 'jira-sync.mjs',
      purpose: 'creates or links a Jira issue per task, moves it to done on merge and comments the pushed sha (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT)',
      blockable: false,
    },
  ].map((s) => Object.freeze({ ...s, events: Object.freeze(s.events ?? [s.event]) })),
);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The sample by name, or null. */
function sampleFor(name) {
  return SAMPLES.find((s) => s.name === name) ?? null;
}

/** The script path as the config names it: .ravenseat/hooks/<name>.mjs. */
function scriptRel(name) {
  return `${HOOK_DIR}/${name}.mjs`;
}

/** The catalog as lines, for a usage error and `ravenseat hooks enable` without a name. */
function catalogLines() {
  return SAMPLES.map((s) => `  ${s.name} (${s.events.join(', ')}${s.blockable ? ', note by default, --block to block' : ''}): ${s.purpose}`);
}

/** True when a config entry runs this script (a "./" prefix and backslashes count as the same path). */
function entryRuns(entry, rel) {
  if (!isObject(entry) || !Array.isArray(entry.cmd)) return false;
  return entry.cmd.some((arg) => typeof arg === 'string' && arg.replace(/\\/g, '/').replace(/^\.\//, '') === rel);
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
 * `ravenseat hooks enable <name> [--block]`: copies the sample and wires it. Nothing runs.
 * @param {string} name a catalog name
 * @param {{ root: string, configFile: string, block?: boolean, sampleDir?: string, write?: (file: string, text: string) => void }} o
 * @returns {{ code: number, lines: string[] }} code 0 done (or nothing to do), 1 a file problem, 2 a usage error
 */
function enableSample(name, { root, configFile, block = false, sampleDir = SAMPLE_DIR, write = writeAtomic }) {
  const s = sampleFor(name);
  if (!s) return { code: 2, lines: [`Unknown sample "${name}". The samples:`, ...catalogLines()] };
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
  else lines.push(`${rel} differs from the sample: your copy is kept (never overwritten).`);

  const cmd = ['node', rel, ...(block ? ['--block'] : [])];
  const hooks = isObject(cfg.obj.hooks) ? cfg.obj.hooks : {};
  // Each event the sample rides on, in one text: one write for all of them (none when nothing changes).
  let text = cfg.text;
  const changed = [];
  try {
    for (const ev of s.events) {
      const list = Array.isArray(hooks[ev]) ? hooks[ev] : [];
      const at = list.findIndex((e) => entryRuns(e, rel));
      let next = list;
      if (at < 0) next = [...list, { cmd, required: false }];
      else if (JSON.stringify(list[at].cmd) !== JSON.stringify(cmd)) next = list.map((e, i) => (i === at ? { ...e, cmd } : e));
      if (next === list) lines.push(`hooks.${ev} already runs ${rel}${block ? ' with --block' : ''} (queue.config.json not changed).`);
      else {
        text = SV().setJsonText(text, ['hooks', ev], next);
        changed.push(ev);
      }
    }
    if (changed.length) write(configFile, text);
  } catch (e) {
    return { code: 1, lines: [...lines, `hooks enable: could not write ${configFile} (${e.message}).`] };
  }
  for (const ev of changed) lines.push(`hooks.${ev} now runs ${cmd.join(' ')} (required false; queue.config.json updated).`);
  lines.push(`The file: ${dest} (read it before you run it).`);
  lines.push(`Nothing ran. Try it with: ravenseat hooks test ${s.event}`);
  return { code: 0, lines };
}

/**
 * `ravenseat hooks disable <name>`: removes the sample's entry from hooks.<event>; the file stays.
 * @param {string} name a catalog name
 * @param {{ root: string, configFile: string, write?: (file: string, text: string) => void }} o
 * @returns {{ code: number, lines: string[] }}
 */
function disableSample(name, { root, configFile, write = writeAtomic }) {
  const s = sampleFor(name);
  if (!s) return { code: 2, lines: [`Unknown sample "${name}". The samples:`, ...catalogLines()] };
  let cfg;
  try {
    cfg = readConfigText(configFile);
  } catch (e) {
    return { code: 1, lines: [`hooks disable: ${e.message}. Nothing was changed.`] };
  }
  const rel = scriptRel(name);
  let text = cfg.text;
  const removed = [];
  try {
    for (const ev of s.events) {
      const list = isObject(cfg.obj.hooks) && Array.isArray(cfg.obj.hooks[ev]) ? cfg.obj.hooks[ev] : [];
      const next = list.filter((e) => !entryRuns(e, rel));
      if (next.length === list.length) continue;
      text = next.length ? SV().setJsonText(text, ['hooks', ev], next) : SV().removeJsonText(text, ['hooks', ev]);
      removed.push(ev);
    }
    if (!removed.length) return { code: 0, lines: [`${name} is not enabled (no hooks.${s.events.join('/')} entry runs ${rel}).`] };
    write(configFile, text);
  } catch (e) {
    return { code: 1, lines: [`hooks disable: could not write ${configFile} (${e.message}).`] };
  }
  const kept = fs.existsSync(path.join(root, ...rel.split('/')));
  return {
    code: 0,
    lines: [`Removed ${rel} from ${removed.map((ev) => `hooks.${ev}`).join(' and ')} (queue.config.json updated).${kept ? ` The file ${rel} is kept.` : ''}`],
  };
}

module.exports = { SAMPLES, SAMPLE_DIR, HOOK_DIR, sampleFor, scriptRel, catalogLines, enableSample, disableSample };
