// Gate INSP-71 (local eslint, signature f505e91cda48): "The home folder joined with .claude misses CLAUDE_CONFIG_DIR"
// went red in 2 tasks (CTX-READ-LIMIT-1, B7-UPGRADE-HOOKS, 17.12 to 18.12). Each track built a path to Claude Code's
// folder by hand (path.join(os.homedir(), '.claude', ...)) for the user settings or the session files, met the rule at
// its precheck and fixed it alone: B7-UPGRADE-HOOKS moved to the shared helper (cb0e83fd6, "user Claude folder follows
// CLAUDE_CONFIG_DIR"). The rule is right (issue #6: a hand-built folder misses CLAUDE_CONFIG_DIR, so the transcript
// readers found no agents) and the lint is already the earliest gate; the lesson is an instruction (Claude's folder only
// through claudeDir()/claudeDirs() in lib/clients/claude/folder.js), given in the INSP-71 report. This file pins the
// gate on the repo's own eslint.config.js (the rule wired for plugin/ source, not only the rule alone): red on a minimal
// reproduction (the home folder joined with .claude, in a call and in a template), green on the fixed form (claudeDir())
// and on the marked home-folder copy (`// claude-folder-ok: <why>`), and green in the one file that may build it.
//
// Pure: ESLint's Linter in memory, no process, no file written (loading the config reads a few repo files).
// Run: node --test tests/guards/insp-71.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const RULE = 'local/no-hardcoded-claude-dir';
// A lib file that is not the helper: the place both tracks wrote the path.
const LIB_FILE = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'insp71Probe.js');
const HELPER = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'claude', 'folder.js');
const HEAD = "'use strict';\nconst os = require('node:os');\nconst path = require('node:path');\n";

let config;
/** The rule's messages for this text in this file, through the repo's eslint.config.js (a Promise ESLint awaits). */
async function lint(text, file = LIB_FILE) {
  config ??= await require(path.join(REPO, 'eslint.config.js'));
  const linter = new Linter({ cwd: REPO });
  return linter.verify(text, config, { filename: file }).filter((m) => m.ruleId === RULE);
}

test('red: the home folder joined with .claude in a plugin lib file fails the lint, and the message names the way out', async () => {
  const out = await lint(`${HEAD}module.exports = () => path.join(os.homedir(), '.claude', 'settings.json');\n`);
  assert.equal(out.length, 1, JSON.stringify(out));
  assert.equal(out[0].severity, 2, 'an error, so the precheck stops');
  assert.match(out[0].message, /misses CLAUDE_CONFIG_DIR/);
  assert.match(out[0].message, /claudeDir\(\) from lib\/clients\/claude\/folder\.js/);
  assert.match(out[0].message, /claude-folder-ok: <why>/);
  const tpl = await lint(`${HEAD}const home = os.homedir();\nmodule.exports = () => \`\${home}/.claude/projects\`;\n`);
  assert.equal(tpl.length, 1, `the template form too: ${JSON.stringify(tpl)}`);
});

test('green: the folder through claudeDir(), or the home folder\'s own copy marked claude-folder-ok', async () => {
  const fixed = `${HEAD}const { claudeDir } = require('./clients/claude/folder.js');\nmodule.exports = () => path.join(claudeDir(), 'settings.json');\n`;
  assert.deepEqual(await lint(fixed), []);
  const marked = `${HEAD}module.exports = () => path.join(os.homedir(), '.claude', 'CLAUDE.md'); // claude-folder-ok: the home folder's own file\n`;
  assert.deepEqual(await lint(marked), []);
});

test('green: the one helper that says where Claude\'s folder is may build it', async () => {
  assert.deepEqual(await lint(`${HEAD}module.exports = () => path.join(os.homedir(), '.claude');\n`, HELPER), []);
});
