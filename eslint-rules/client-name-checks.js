// LINT-RULES-2 (was clientNameGate.test.ts; plans: client adapters, "Strukturkrav"): the core never asks for the client
// name. Outside lib/clients/ (the adapters and the registry) no script under plugin/scripts/orchestrator compares with a
// client id or switches on one: no `=== 'claude'`, `'codex' !==`, `case 'antigravity':`. The core asks the adapter
// (lib/clients/index.js clientFor) for its capabilities. The word claude itself is fine (.claude/worktrees, prose).
// These are no-restricted-syntax selectors (eslint.config.js); a string or a template without expressions, any case.
'use strict';

const CLIENT_IDS = ['claude', 'codex', 'antigravity'];
const ID = `/^(${CLIENT_IDS.join('|')})$/i`;
const MESSAGE = 'The core never asks for the client name: ask the adapter (lib/clients/index.js clientFor) for its capabilities.';
const EQ = 'BinaryExpression[operator=/^[!=]==?$/]';
const PLAIN_TEMPLATE = `TemplateLiteral[expressions.length=0] > TemplateElement[value.cooked=${ID}]`;

const CLIENT_NAME_CHECKS = [
  `${EQ} > Literal[value=${ID}]`,
  `${EQ} > ${PLAIN_TEMPLATE}`,
  `SwitchCase > Literal.test[value=${ID}]`,
  `SwitchCase > ${PLAIN_TEMPLATE}`,
].map((selector) => ({ selector, message: MESSAGE }));

module.exports = { CLIENT_IDS, CLIENT_NAME_CHECKS };
