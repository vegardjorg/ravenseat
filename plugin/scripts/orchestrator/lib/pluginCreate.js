// =============================================================
// pluginCreate.js: makes a Ravenseat plugin from a template, runs one by name with a sample, and reads its files for
// showing (PLUGIN-CREATE-1). The user-facing reference is plugin/docs/queue/plugins.md.
//
// CREATE writes .ravenseat/hooks/<name>/ with a manifest and one short Node script that works as it is, and answers a text
// to give Claude. The files are the user's after that: nothing here writes to a plugin that is there. The plugin is off, and
// it gets no powers. What the user wants goes only into the text for Claude, never into the script.
//
// TEST runs the plugin for real, once, with a sample of one of its events (testWarning says so; a caller shows it BEFORE the
// run). It is stopped at the plugin's own time limit. No log row is written, no power is used and the answer is only shown.
//
// READ gives the text of one file in the plugin's folder. The only paths it takes are the ones its own walk of that folder
// found, so a path that leads out, a link or a short name can never match. Private files are listed and not read.
//
// ENV VALUES never leave here: the ones the plugin names, and any whose name looks like a secret, are masked (masker).
// Every exported async function answers { ok: true, ... } or { ok: false, line }, as in lib/pluginFetch.js.
// Used by: cli/hooks.mjs, queue-board/api/hooks.mjs. Tested in tests/orchestrator/lib/__tests__/pluginCreate.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const HC = require('./hookCatalog.js');
const PE = require('./pluginEvents.js');
const PF = require('./pluginFetch.js');
const PM = require('./pluginManifest.js');
const UH = require('./userHooks.js');

const { refuse, step, shown } = PF;
const DOCS = path.join(__dirname, '..', '..', '..', 'docs', 'queue');
const SCRIPT = 'index.mjs';
const WANT_MAX = 2000;
/** The most the read shows of one file, and the most files it lists. */
const READ_MAX_BYTES = 256 * 1024;
const LIST_MAX = 500;
const ZERO_SHA = '0'.repeat(40);

// ---- The samples of the events -----------------------------------------------------------------------------------------

/** The payload data of a direct event for a test run: the task's real fields when one is given, else a sample. */
function sampleData(event, { baseBranch, task = null, prefix = 'queue/' } = {}) {
  const t = task
    ? { id: task.id, title: task.title, class: task.class, branch: task.branch ?? `${prefix}${task.id}`, mergeSha: task.merge_commit ?? null, files: task.owned_files ?? [] }
    : { id: 'SAMPLE-1', title: 'Sample task', class: 'K', branch: `${prefix}SAMPLE-1`, mergeSha: ZERO_SHA, files: ['src/example.js'] };
  if (['worktree.created', 'task.added', 'before.merge', 'after.merge'].includes(event)) return { task: t };
  if (event === 'after.push') return { push: { sha: ZERO_SHA, branch: baseBranch } };
  return { counts: { waitingOnOwner: event === 'owner.needed' ? 1 : 0, active: 0, startable: 0 } };
}

/** A batch with one event that the watched name takes. */
function sampleBatch(plugin, watched, { task = null, now = Date.now() } = {}) {
  const names = [...new Set(Object.values(PE.PUBLIC)), ...PE.QUEUE_NAMES, 'log.sample'];
  const name = watched === '*' ? 'gate.finished' : (names.find((n) => PE.takes([watched], n)) ?? watched);
  const id = task?.id ?? 'SAMPLE-1';
  const at = { id: 'sample-1', time: new Date(now).toISOString() };
  if (PE.QUEUE_NAMES.includes(name)) return PE.buildBatch(plugin, [PE.queueEventOf({ ...at, name, task: id, data: { title: task?.title ?? 'Sample task' } })]);
  const word = Object.keys(PE.PUBLIC).find((w) => PE.PUBLIC[w] === name) ?? name.slice('log.'.length);
  return PE.buildBatch(plugin, [PE.eventOf({ time: at.time, event: word, track: id }, at.id)]);
}

// ---- Create ------------------------------------------------------------------------------------------------------------

/** What the script of a direct event says about its payload `e`, as code. */
const LINES = Object.freeze({
  'worktree.created': '`New worktree for ${e.task.id}: ${e.task.title}`',
  'task.added': '`New task ${e.task.id}: ${e.task.title}`',
  'before.merge': '`${e.task.id} is about to merge ${e.task.files.length} file(s)`',
  'after.merge': '`Merged ${e.task.id}: ${e.task.title}`',
  'after.push': '`Pushed ${e.push.sha.slice(0, 7)} to ${e.push.branch}`',
  'owner.needed': '`${e.counts.waitingOnOwner} question(s) wait for you`',
  'queue.idle': "'The queue has nothing to do'",
});

const READ_INPUT = ["let input = '';", "process.stdin.on('data', (part) => (input += part));"];

function directScript(name, event) {
  const canStop = ['before.merge', 'worktree.created'].includes(event);
  return [
    `// ${name}: Ravenseat runs this on ${event}, with one JSON object on stdin.`,
    `// Try it: ravenseat plugins test ${name}`,
    ...READ_INPUT,
    "process.stdin.on('end', () => {",
    '  const e = JSON.parse(input);',
    `  const text = ${LINES[event]};`,
    '',
    '  // Your own work goes here, such as sending the text somewhere. Read a secret from process.env, never from this file.',
    '',
    '  // The answer: one JSON object on stdout. The note is shown in the log and in the test.',
    ...(canStop ? ["  // To stop the step instead: console.log(JSON.stringify({ block: 'why' }));"] : []),
    '  console.log(JSON.stringify({ note: text }));',
    '});',
    '',
  ].join('\n');
}

function watchScript(name, event) {
  return [
    `// ${name}: Ravenseat runs this with a batch of events (${event}), one JSON object on stdin.`,
    `// Try it: ravenseat plugins test ${name}`,
    ...READ_INPUT,
    "process.stdin.on('end', () => {",
    '  const batch = JSON.parse(input);',
    '  for (const e of batch.events) {',
    "    const text = `${e.time} ${e.name} ${e.task ?? ''}`;",
    '',
    '    // Your own work goes here. Read a secret from process.env, never from this file.',
    '',
    '    console.error(text); // shown in the test; the answer on stdout is not read for a batch',
    '  }',
    '  // Exit code 0 says that you got the batch. With another one, the same events come again.',
    '});',
    '',
  ].join('\n');
}

/** The files of a new plugin: [{ rel, data }]. */
function templateFiles(name, event) {
  const watch = PE.isWatch(event);
  const words = name.replace(/-+/g, ' ').trim();
  const manifest = {
    format: PM.FORMAT,
    name,
    version: '0.1.0',
    title: `${words[0].toUpperCase()}${words.slice(1)}`,
    description: '',
    category: 'other',
    run: ['node', SCRIPT],
    events: [event],
    ...(watch ? { needs: ['events.all'] } : {}),
    env: [],
  };
  const { error } = PM.checkManifest(manifest);
  if (error) refuse(`${shown(name)} cannot be a plugin: ${error}`);
  return [
    { rel: PM.MANIFEST_FILE, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) },
    { rel: SCRIPT, data: Buffer.from(watch ? watchScript(name, event) : directScript(name, event)) },
  ];
}

/** The text to give Claude: what to write, where, and the pages that say how. */
function claudeText({ name, event, want, folder, cli }) {
  const asked = shownLines(want.trim()) || '(write here what the plugin should do)';
  return [
    `Write the Ravenseat plugin "${name}" in ${folder}. It runs on the event ${event}.`,
    '',
    'What I want it to do:',
    asked,
    '',
    'Read these first:',
    `- ${path.join(DOCS, 'plugins.md')} (${PM.MANIFEST_FILE}, and the events that come in batches)`,
    `- ${path.join(DOCS, 'user-hooks.md')} (what the script gets on stdin and may answer)`,
    '',
    `Change only the files in that folder. A key or an address that is secret comes from an environment variable: name it under "env" in ${PM.MANIFEST_FILE}, and never write its value in a file. No npm install is run, so use only what Node has built in.`,
    `Do not turn the plugin on. When it is done, tell me to try it with: ${cli} plugins test ${name}`,
  ].join('\n');
}

const shownLines = (text) => String(text).split(/\r?\n/).map(shown).join('\n');

/**
 * Writes a new plugin that works as it is, and leaves it off.
 * @param {{ name: string, event: string, want?: string }} what want: what the user wants, for the text to Claude only
 * @param {{ root: string, configFile: string, io?: object, cli?: string }} o
 * @returns {Promise<{ ok: true, name: string, folder: string, files: string[], claude: string } | { ok: false, line: string }>}
 */
const createPlugin = step(async ({ name, event, want = '' }, { root, configFile, io = {}, cli = 'ravenseat' }) => {
  if (typeof name !== 'string' || !name) refuse('A new plugin needs a name');
  if (typeof event !== 'string' || !(UH.EVENTS.includes(event) || PE.isWatch(event)))
    refuse(`${event ? `Unknown event ${shown(event)}` : 'A new plugin needs an event'}. Use one of ${UH.EVENTS.join(', ')}, or one to watch, such as gate.finished, gate.* or *`);
  if (typeof want !== 'string' || want.length > WANT_MAX) refuse(`What you want must be a text of at most ${WANT_MAX} characters`);
  const files = templateFiles(name, event); // checks the name too
  if (HC.sampleFor(name)) refuse(`${name} is the name of a sample that ships with Ravenseat`);
  if (PM.builtInNames().has(name)) refuse(`${name} is a ravenseat command, so a plugin cannot have that name`);
  const problem = PF.nameProblem(name);
  if (problem) refuse(`The name ${name} ${problem}`);
  PF.checkFree(name, { root, configFile });
  const folder = path.join(PF.hooksDir(root), name);
  if (fs.lstatSync(folder, { throwIfNoEntry: false })) refuse(`${PM.PLUGIN_DIR}/${name} is already there, and it is never overwritten`);
  PF.place(name, root, files, io, () => {});
  return { name, event, folder, files: files.map((f) => f.rel), claude: claudeText({ name, event, want, folder, cli }) };
});

// ---- Test --------------------------------------------------------------------------------------------------------------

const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|WEBHOOK|CREDENTIAL|DSN|AUTH|COOKIE/i;

/** A value that says nothing (a JSON word), and one that only can be a secret (a number). */
const JSON_WORD = /^\s*(?:true|false|null)\s*$/i;
const NUMBER = /^\s*-?\d+(?:\.\d+)?\s*$/;

/** The shortest value that is masked, and the shortest line of a value with more lines, or part of one that was cut. */
const VALUE_MIN = 4;
const PART_MIN = 8;

/** How a value can stand in a text: as it is, trimmed, each longer line of it, with control characters as spaces (a log note), and in JSON. */
function formsOf(value) {
  const parts = [value, value.trim(), ...value.split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l.length >= PART_MIN)].filter((p) => p.length >= VALUE_MIN);
  return [...new Set(parts.flatMap((p) => [p, p.replace(/[\u0000-\u001f\u007f]+/g, ' '), JSON.stringify(p).slice(1, -1)]))]; // eslint-disable-line no-control-regex
}

/**
 * A function that takes env values out of a text: those of the names given and of every name that looks like a secret. Also
 * the part that is left of a value where the text was cut, at its start or its end. Give it the whole text, before that is
 * split or cut. A value under 4 characters is left: it would hide half the text and says nothing.
 * A JSON word (true) under a name that only looks like a secret is left too: masked, it breaks an answer in JSON. So does a
 * number, but that can be a password: only `numbers: false` leaves it, for a text that is read and not shown.
 * Accepted limit: a value that the plugin itself changed, such as in base64 or URL encoding, is not found. The board is
 * local, and the plugin is the owner's own choice.
 */
function masker(names, env, { platform = process.platform, numbers = true } = {}) {
  const same = (k) => (platform === 'win32' ? k.toUpperCase() : k); // Windows reads an env name in any case
  const wanted = new Set(names.map(same));
  const secret = (k, v) => SECRET_NAME.test(k) && !JSON_WORD.test(v) && (numbers || !NUMBER.test(v));
  const marks = new Map();
  for (const [k, v] of Object.entries(env))
    if (typeof v === 'string' && v.length >= VALUE_MIN && (wanted.has(same(k)) || secret(k, v))) for (const f of formsOf(v)) if (!marks.has(f)) marks.set(f, `[the value of ${k}]`);
  if (!marks.size) return (text) => String(text);
  const values = [...marks.keys()].sort((a, b) => b.length - a.length);
  const any = new RegExp(values.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  /** The longest part of a value, of min characters or more, that `at` finds at an edge of the text: { n, mark }, or null. */
  const partAt = (length, min, at) => {
    let found = null;
    for (const v of values) for (let n = Math.min(v.length - 1, length); n >= Math.max(min, (found?.n ?? 0) + 1); n -= 1) if (at(v, n)) found = { n, mark: marks.get(v) };
    return found;
  };
  return (text) => {
    let [, open, body, end] = /^("?)([\s\S]*?)(…?"?)$/.exec(String(text).replace(any, (v) => marks.get(v)));
    const last = partAt(body.length, end.startsWith('…') ? VALUE_MIN : PART_MIN, (v, n) => body.endsWith(v.slice(0, n)));
    if (last) body = `${body.slice(0, -last.n)}${last.mark}`;
    const first = partAt(body.length, PART_MIN, (v, n) => body.startsWith(v.slice(-n)));
    if (first) body = `${first.mark}${body.slice(first.n)}`;
    return `${open}${body}${end}`;
  };
}

/** What the user has to know before a test run. */
const testWarning = (name) => `This runs ${name} for real, once, with a sample. If it sends messages or changes something elsewhere, it does that now.`;

/** The plugin or installed sample of this name, with the command that runs it; a refusal when there is none. */
function installedAs(name, { root, hooks = {}, env }) {
  const { plugins, problems } = HC.installedPlugins({ root, hooks, env });
  const plugin = plugins.find((p) => p.name === name);
  if (plugin) return { plugin, cmd: plugin.source === 'sample' ? ['node', HC.scriptRel(name)] : [plugin.run[0], plugin.rel, ...plugin.run.slice(2)] };
  const bad = problems.find((p) => p.folder === name);
  if (bad) refuse(bad.line);
  if (HC.sampleFor(name)) refuse(`The sample ${name} is not installed: ravenseat plugins enable ${name} copies it and turns it on`);
  return refuse(`There is no plugin named ${shown(name)}`);
}

/** What a test would run: { name, event, warning, limitSec }. Runs nothing. */
const planTest = step(async (name, { event = null }, o) => {
  const { plugin, cmd } = installedAs(name, { env: process.env, ...o });
  const { events } = plugin;
  if (!events.length && !plugin.laterEvents.length) refuse(`${name} runs on no event, so there is no sample to test it with. ${HC.tryText(plugin)}`);
  if (!events.length) refuse(`${name} needs a newer Ravenseat: this one does not send it ${plugin.laterEvents.join(', ')}`);
  if (event !== null && !events.includes(event)) refuse(`${name} does not run on ${shown(event)}. It runs on ${events.join(', ')}`);
  return { name, event: event ?? events[0], warning: testWarning(name), limitSec: plugin.timeoutSec ?? UH.DEFAULT_TIMEOUT_SEC, plugin, cmd };
});

/**
 * Runs the plugin once with a sample of one of its events (the first, unless named), also when it is off. Its answer is shown
 * and never acted on.
 * @param {string} name
 * @param {{ event?: string|null, task?: object|null }} what task: a queue task whose real fields go in the sample
 * @param {{ root: string, cfg?: object, env?: object, run?: Function }} o cfg: the configuration; run: pluginPump.js runProgram
 * @returns {Promise<{ ok: true, green: boolean, name: string, event: string, exit: number|null, timedOut: boolean, limitSec: number,
 *   durationSec: number, note: string|null, junk: boolean, ignored: string[], refused: string|null, stderr: string[] } |
 *   { ok: false, line: string }>}
 */
const testPlugin = step(async (name, { event = null, task = null }, { root, cfg = {}, env = process.env, run = require('./pluginPump.js').runProgram }) => {
  const plan = await planTest(name, { event }, { root, hooks: cfg.hooks, env });
  if (!plan.ok) refuse(plan.line.replace(/ Nothing was changed\.$/, ''));
  const { plugin, cmd, limitSec } = plan;
  const base = { name, event: plan.event, limitSec, exit: null, timedOut: false, durationSec: 0, note: null, junk: false, ignored: [], refused: null, stderr: [] };
  const script = UH.scriptArg(cmd);
  if (!require('./clients/trust.cjs').trustedProjectPath(script, root)) return { ...base, green: false, refused: `the script ${script} is not a file inside the project` };
  const watch = PE.isWatch(plan.event);
  const baseBranch = cfg.baseBranch ?? 'main';
  const input = watch
    ? sampleBatch(name, plan.event, { task })
    : UH.buildPayload(plan.event, { projectRoot: root, baseBranch, ...sampleData(plan.event, { baseBranch, task, prefix: cfg.branchPrefix ?? 'queue/' }) });
  const entry = plugin.source === 'sample' ? {} : { plugin: name };
  const r = await run({
    argv: cmd,
    input: `${JSON.stringify(input)}\n`,
    cwd: root,
    env: { ...UH.chainEnv(entry, env, root), RAVENSEAT_HOOK_EVENT: watch ? 'events' : plan.event },
    timeoutMs: limitSec * 1000,
    keepOut: UH.ANSWER_MAX_BYTES + 1,
  });
  const listed = plugin.env.map((e) => e.name);
  const mask = masker(listed, env);
  const { storeText } = require('./storeText.js');
  // The answer to a batch is not read, so it can be anything. Masked before it is read, as the note is cut to its length, and
  // after, as JSON can write a character in more than one way. stderr is masked before it is split in lines.
  const answer = watch || r.timedOut ? {} : UH.parseAnswer(masker(listed, env, { numbers: false })(r.stdout ?? ''));
  const stderr = mask(r.stderr ?? '').split(/\r?\n/).filter(Boolean).slice(-10).map((l) => shown(storeText(l)));
  const done = { ...base, exit: r.exit, timedOut: r.timedOut, durationSec: r.durationSec, ...answer, refused: r.refused === null ? null : mask(r.refused), stderr };
  if (done.note) done.note = shown(mask(done.note));
  done.ignored = done.ignored.map(mask);
  return { ...done, green: r.exit === 0 && !r.timedOut && r.refused === null && !done.junk };
});

/** A test's result as lines, as `ravenseat hooks test` prints them. */
function testLines(r) {
  const state = r.refused
    ? 'could not run'
    : r.timedOut
      ? `STOPPED at its time limit (${r.limitSec} s): it did not end by itself`
      : r.junk
        ? 'JUNK OUTPUT (not one JSON object, so the answer is not read)'
        : `exit ${r.exit ?? '?'}`;
  const lines = [`${r.name} on ${r.event}: ${state} in ${r.durationSec} s`];
  if (r.refused) lines.push(`  reason: ${r.refused}`);
  if (r.note) lines.push(`  note: "${r.note}"`);
  if (r.ignored.length) lines.push(`  answer keys that a test does not use: ${r.ignored.map(shown).join(', ')}`);
  for (const l of r.stderr) lines.push(`  stderr | ${l}`);
  return lines;
}

// ---- Read --------------------------------------------------------------------------------------------------------------

/** The plugin's folder, by its exact name and with no link on the way. */
function folderOf(name, root) {
  const base = PF.hooksDir(root);
  const found = typeof name === 'string' && !name.startsWith('.') && fs.existsSync(base) && fs.readdirSync(base, { withFileTypes: true }).find((d) => d.name === name);
  if (!found || !found.isDirectory()) refuse(`There is no plugin folder named ${shown(name)}`);
  return path.join(base, name);
}

/** Every plain file in the folder: [{ file, size, hidden }]. A link is never followed. hidden: a private file, not read. */
function filesIn(folder) {
  const files = [];
  const walk = (dir, at) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (files.length >= LIST_MAX) return;
      const file = at ? `${at}/${d.name}` : d.name;
      if (d.isDirectory() && d.name !== 'node_modules' && d.name.toLowerCase() !== '.git') walk(path.join(dir, d.name), file);
      else if (d.isFile()) files.push({ file, size: fs.statSync(path.join(dir, d.name)).size, hidden: PF.isPrivate(file) });
    }
  };
  walk(folder, '');
  return files;
}

/** The files of a plugin's folder. */
const listPluginFiles = step(async (name, { root }) => ({ name, files: filesIn(folderOf(name, root)) }));

/**
 * The text of one file in a plugin's folder, for showing. Env values are masked, and a hidden character is written out.
 * @returns {Promise<{ ok: true, name: string, file: string, text: string } | { ok: false, line: string }>}
 */
const readPluginFile = step(async (name, file, { root, env = process.env }) => {
  const folder = folderOf(name, root);
  const found = filesIn(folder).find((f) => f.file === file);
  if (!found) refuse(`${shown(file)} is not a file in the folder of ${name}`);
  if (found.hidden) refuse(`${shown(file)} is not shown: such files often hold secrets`);
  if (found.size > READ_MAX_BYTES) refuse(`${shown(file)} is more than ${READ_MAX_BYTES / 1024} KB, the most that is shown`);
  const data = fs.readFileSync(path.join(folder, ...file.split('/')));
  if (data.includes(0) || !PF.isText(data)) refuse(`${shown(file)} is not a text file`);
  let names = [];
  try {
    names = PM.checkManifest(require('./stateFile.js').parseJson(fs.readFileSync(path.join(folder, PM.MANIFEST_FILE), 'utf8'))).plugin?.env.map((e) => e.name) ?? [];
  } catch {
    names = []; // error-ignored: a plugin whose file is broken can still be read
  }
  return { name, file, text: shownLines(masker(names, env)(data.toString('utf8'))) };
});

module.exports = { createPlugin, planTest, testPlugin, testLines, listPluginFiles, readPluginFile, sampleData, sampleBatch, masker, READ_MAX_BYTES };
