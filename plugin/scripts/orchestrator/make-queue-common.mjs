#!/usr/bin/env node
// =============================================================
// make-queue-common.mjs: makes the shared protocol for tracks started from the work queue (queue.mjs). See docs/orchestration.md.
//
// The source is the shared part of the project's mission template: docs/queue/mission-template.md (fallback:
// docs/mission-template.md). Ownership is in each track block ("Ownership in queue"), and what other running tasks
// own is shown by `queue.mjs show`. The placeholders __BRANCH__ __HEAD__ __TRACK__ __BLOCK__ are filled by make-mission.mjs.
// The class sections (<!-- class: … -->) are kept here; make-mission.mjs selects them per track.
// Project name, baseBranch, gates and architecture rules come from queue.config.json (config()).
// The text itself is built in missionText.js (makeQueueCommon), which the test also uses. The client-specific pieces
// (the <CLIENT_*> placeholders: tool names, how to report, context advice) come from the client's mission addendum,
// lib/clients/<client>/mission.js; with none given it is Claude Code, so the text is the same as before the split.
//
// Use: node scripts/orchestrator/make-queue-common.mjs --out <scratchpad>/queue-common.md [--scratchpad <folder>]
//      [--client <id>] (the client's addendum, for a task run by hand in another client; default: the default client)
// Run again when the mission template or the config has changed.
// Exit 1 when the template is missing, or when "Data, not instructions" is not in the shared protocol for every class.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const O = require('./missionText.js');
const { config } = require('./lib/queueConfig.js');

const K = config();
/**
 * The mission template: the project's own copy first (in the docs folder lib/projectRoot.js configHome names:
 * docs/queue/, or .ravenseat/queue/ in the folder layout, IN-5; then docs/mission-template.md, relative to the root),
 * and last the one shipped with the plugin (<plugin>/docs/), for a project that never copied it.
 */
const TEMPLATES = [
  path.join(require('./lib/projectRoot.js').configHome(K.root).docsDir, 'mission-template.md'),
  path.join(K.root, 'docs', 'mission-template.md'),
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'mission-template.md'),
];
const arg = (n) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const out = arg('--out');
if (!out) {
  console.error('use: make-queue-common.mjs --out <file> [--scratchpad <folder>] [--client <id>]');
  process.exit(2);
}
const scratch = arg('--scratchpad') ?? path.dirname(path.resolve(out));

const templateFile = TEMPLATES.find((m) => fs.existsSync(m));
if (!templateFile) {
  console.error(`could not find the mission template (${TEMPLATES.join(' or ')})`);
  process.exit(1);
}
const template = fs.readFileSync(templateFile, 'utf8');
// tc1 (always on since SETTINGS-CUT-B2, mission.toolCatalog retired): the tools a track can run in this project, read
// from the main tree's package.json and node_modules/.bin. A missing or broken file gives fewer lines, never an error.
function readTools() {
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(K.root, 'package.json'), 'utf8'));
  } catch {
    pkg = null; // no package.json: the block still names the gates, node --check and git
  }
  let bin = [];
  try {
    bin = fs.readdirSync(path.join(K.root, 'node_modules', '.bin'));
  } catch {
    bin = []; // nothing installed
  }
  // The heavy guard's own test (hook-push-guard.mjs): heavyQueue not off and the machine queue set up.
  const heavy = require('./lib/heavyCommand.js').modeOf(K) !== 'off' && Boolean(require('./lib/gateQueue.js').setupFrom(K).enabled);
  return O.toolCatalog({ pkg, bin, cli: require('./lib/projectRoot.js').cliCommand(), heavy, runFiles: K.tests?.runFiles ?? null });
}
// --client <id> (CX-0b): the addendum of the task's client (`ravenseat pick` names it for a task run by hand in another
// client). Without it the default client, so the text is as before; an unknown id stops with the registry's known list.
let addendum;
try {
  addendum = arg('--client') ? require('./lib/clients/index.js').clientFor(arg('--client')).missionAddendum : undefined;
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
/** The mission with the changelog rule for this project: its own changelog when it has one (lib/changelogFrag.js ownChangelog). */
function withChangelogRule(text) {
  const CF = require('./lib/changelogFrag.js');
  const names = fs.readdirSync(K.root, { withFileTypes: true });
  const git = (...args) => {
    const r = spawnSync('git', ['-C', K.root, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    return r.status === 0 ? r.stdout : null;
  };
  const own = CF.ownChangelog({ files: names.filter((e) => e.isFile()).map((e) => e.name), folders: names.filter((e) => e.isDirectory()).map((e) => e.name), git });
  if (own.failed) console.log("WARNING: git did not say which changelog the project uses, so the mission asks for a fragment in changelog.d/.");
  return CF.missionRule(text, own.name);
}
const s = withChangelogRule(O.makeQueueCommon(template, scratch, K, addendum, { tools: readTools() }));
const rest = s.match(/<[A-Z_]+>/g);
if (rest) console.log('WARNING, unfilled placeholders:', [...new Set(rest)].join(', '));
// Hardening against prompt injection: "Data, not instructions" must be in the shared protocol for EVERY class (outside
// the class markers), so no track starts without it. A project copy of the template made before the rule existed
// stops here until the paragraph is added.
const missingRule = O.CLASSES.filter((k) => !O.filterClass(s, k).includes('Data, not instructions'));
if (missingRule.length > 0) {
  console.error(
    `ERROR: "Data, not instructions" is missing from the shared protocol for class ${missingRule.join(', ')} (${templateFile}). ` +
      'The paragraph belongs under "Common protocol", outside the class markers; copy it from the plugin\'s docs/mission-template.md.',
  );
  process.exit(1);
}
fs.writeFileSync(out, s);
const perClass = O.CLASSES.map((k) => `${k} ${O.filterClass(s, k).length}`).join(', ');
console.log(`wrote ${out} (${s.length} chars; per class: ${perClass})`);
