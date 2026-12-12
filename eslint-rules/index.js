// GATE-LINT-1: the repo's own ESLint rules, one file per rule, each from a bug fixed on main (see the file's head
// comment). Wired as the `local` plugin in eslint.config.js; each rule has a RuleTester test beside it (<rule>.test.mjs).
'use strict';

module.exports = {
  meta: { name: 'local' },
  rules: {
    'archive-aware-stats': require('./archive-aware-stats.js'),
    'date-parse-nan-guard': require('./date-parse-nan-guard.js'),
    'no-inherit-stdout': require('./no-inherit-stdout.js'),
    'no-rm-lock-takeover': require('./no-rm-lock-takeover.js'),
    'no-unchecked-run-out': require('./no-unchecked-run-out.js'),
  },
};
