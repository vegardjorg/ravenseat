// GATE-LINT-1: the repo's own ESLint rules, one file per rule, each from a bug fixed on main (see the file's head
// comment). Wired as the `local` plugin in eslint.config.js; each rule has a RuleTester test beside it (<rule>.test.mjs).
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FILES = {
  'archive-aware-stats': './archive-aware-stats.js',
  'date-parse-nan-guard': './date-parse-nan-guard.js',
  'no-bare-pid-alive': './no-bare-pid-alive.js',
  'no-direct-tmp-rename': './no-direct-tmp-rename.js',
  'no-hardcoded-claude-dir': './no-hardcoded-claude-dir.js',
  'no-inherit-stdout': './no-inherit-stdout.js',
  'no-new-regexp-in-loop': './no-new-regexp-in-loop.js',
  'no-rm-lock-takeover': './no-rm-lock-takeover.js',
  'no-side-effect-in-exported-script': './no-side-effect-in-exported-script.js',
  'no-sync-io-in-loop': './no-sync-io-in-loop.js',
  'no-unbounded-spawn': './no-unbounded-spawn.js',
  'no-unchecked-run-out': './no-unchecked-run-out.js',
  'no-unescaped-attr-selector': './no-unescaped-attr-selector.js',
  'no-unquoted-git-paths': './no-unquoted-git-paths.js',
  'no-unsafe-regex-escape': './no-unsafe-regex-escape.js',
};

const rules = {};
for (const [name, file] of Object.entries(FILES)) rules[name] = require(file);

// ESLint 9 keys its cache config hash on the plugin's name@version (lib/config/config.js getObjectId). The version is
// a hash of the rule sources, so `eslint --cache` drops its cached results when a rule's logic changes.
function sourceVersion() {
  const h = crypto.createHash('sha256');
  for (const name of Object.keys(FILES).sort()) {
    h.update(name);
    h.update(fs.readFileSync(path.join(__dirname, FILES[name])));
  }
  return '0.0.0-' + h.digest('hex').slice(0, 12);
}

module.exports = {
  meta: { name: 'local', version: sourceVersion() },
  rules,
};
