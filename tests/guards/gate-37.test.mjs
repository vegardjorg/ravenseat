// Gate GATE-37: an owner decision read from every shell reading. shellCommands.js commandList reads one line several
// ways (bash escapes, no escapes, PowerShell), and the reading without backslash escapes splits a quoted JSON value at
// its `\"`. A rule that looks for `--by owner` in all of those readings takes words inside the quoted value for flags,
// so a harmless `add --json "..."` was held as an owner call (DECIDE-APPLY-NODIALOG-1, lib/approval/findings.js, before
// 756f02e7e). Only the readings of the shell that runs the line count: findings.js ownerFlagSeen(read, tool).
//
// The rules: (1) behavior: the approval check lets the quoted words through for the Bash tool and still holds a real
// flag; (2) source: a top-level function in plugin/scripts that reads a line with commandList and judges owner flags in
// it also asks ownerFlagSeen (or reads `.kinds` itself); (3) source: a caller of overrideFinding passes the tool.
// Not caught: a function that gets the commands from a helper and judges the owner flag with its own regex.
//
// Run: node --test tests/guards/gate-37.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPTS = path.join(REPO, 'plugin', 'scripts');
const { overrideFinding } = require(path.join(SCRIPTS, 'orchestrator', 'lib', 'approvalAsk.js'));

/** `<repo path> <function>` that may judge owner flags over every reading, with the reason. Empty today. */
const EXCEPTIONS = new Map([]);

const READS_LINE = /\bcommandList\(/;
const JUDGES_OWNER = /\b(?:overrideOf|ownerFlagOf|byValues)\(|\bOWNER_WORDS\b/;
const ASKS_SHELL = /\bownerFlagSeen\(|\.kinds\b/;
const TOP_LEVEL = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s+(\w+)|(?:const|let|var|class)\s+(\w+))/;

/** The source with whole-line comments blanked, so line numbers stay. */
const codeLines = (src) => src.split(/\r?\n/).map((l) => (/^\s*(?:\/\/|\/?\*)/.test(l) ? '' : l));

/** The top-level declarations of a file as { name, line, text } (a declaration runs to the next one). */
function declarations(src) {
  const out = [];
  codeLines(src).forEach((l, i) => {
    const m = TOP_LEVEL.exec(l);
    if (m) out.push({ name: m[1] ?? m[2], line: i + 1, text: '' });
    if (out.length) out.at(-1).text += `${l}\n`;
  });
  return out;
}

/** The declarations that judge owner flags in a read line without asking what the running shell sees. */
function everyReadingJudges(src) {
  return declarations(src).filter((d) => READS_LINE.test(d.text) && JUDGES_OWNER.test(d.text) && !ASKS_SHELL.test(d.text));
}

/** The lines (1-based) that call overrideFinding without a tool in the same statement (at most 6 lines). */
function callsWithoutTool(src) {
  const lines = codeLines(src);
  const hits = [];
  lines.forEach((l, i) => {
    if (!/\boverrideFinding\(/.test(l) || /\bfunction\s+overrideFinding\(/.test(l)) return;
    const rest = lines.slice(i, i + 6);
    const end = rest.findIndex((x) => /;\s*$/.test(x));
    if (!/\btool\b/.test(rest.slice(0, end < 0 ? rest.length : end + 1).join('\n'))) hits.push(i + 1);
  });
  return hits;
}

let read = null;
/**
 * The .js and .mjs files under plugin/scripts that name commandList or overrideFinding, as { rel, src }: no other file
 * can break either source rule. Read once for both tests (a cold disk made one pass slow), and only these are parsed.
 */
function sources() {
  read ??= fs
    .readdirSync(SCRIPTS, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.m?js$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
    .filter((f) => !f.split(path.sep).includes('node_modules'))
    .map((f) => ({ rel: path.relative(REPO, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }))
    .filter(({ src }) => /\bcommandList\(|\boverrideFinding\(/.test(src));
  return read;
}

const ruleOf = (line, tool) => overrideFinding(line, { ask: true, boardPort: 2000, tool })?.rule ?? null;
const OWNER_FLAGS = ['--by owner', '--set-by owner', '--by=owner'];

test('Bash: owner flag words inside a quoted value are data, not an owner call', () => {
  for (const flag of OWNER_FLAGS) {
    const line = `ravenseat add --json "{\\"id\\":\\"X-1\\",\\"mission\\":\\"use ${flag} with the line\\"}"`;
    assert.equal(
      ruleOf(line, 'Bash'),
      null,
      `${line}\nis held as an owner call, but bash sees no owner flag in it. Judge the flag on the running shell's readings: ownerFlagSeen(read, tool) in plugin/scripts/orchestrator/lib/approval/findings.js`,
    );
  }
});

test('near misses: a real owner flag beside a quoted value is still held, for every tool', () => {
  for (const flag of OWNER_FLAGS)
    for (const tool of ['Bash', 'PowerShell', undefined]) {
      assert.equal(ruleOf(`ravenseat add --json x.json ${flag}`, tool), 'override-by-owner', `${tool}: plain ${flag}`);
      assert.equal(ruleOf(`ravenseat add --json "{\\"id\\":\\"X-1\\"}" ${flag}`, tool), 'override-by-owner', `${tool}: ${flag} after a quoted value`);
    }
});

test('near miss: a flag that only bash sees is held for Bash and for an unknown tool', () => {
  for (const tool of ['Bash', undefined]) assert.equal(ruleOf('ravenseat add X-1 \\" --by owner \\"', tool), 'override-by-owner', String(tool));
});

// The reproduction: the loop of findings.js findingOf as it was before 756f02e7e, and the fixed one.
const loop = (judge) =>
  [
    'function findingOf(command, { tool } = {}) {',
    "  const read = SC.commandList(String(command ?? ''));",
    '  for (const c of read.commands) {',
    '    const call = callAt(c.t, c.i0);',
    ...judge,
    '    if (!o) continue;',
    '  }',
    '}',
  ].join('\n');
const ORIGINAL = loop(['    const o = call ? overrideOf(call) : null;']);
const FIXED = loop([
  '    let o = call ? overrideOf(call) : null;',
  "    if (o?.rule === 'override-by-owner' && !ownerFlagSeen(read, tool)) o = overrideOf(call, { ownerFlag: false });",
]);

test('reproduction: the source scan names the loop before 756f02e7e and passes the fixed one', () => {
  assert.deepEqual(everyReadingJudges(ORIGINAL).map((d) => d.name), ['findingOf']);
  assert.deepEqual(everyReadingJudges(FIXED), []);
});

test('the source scan passes a line reader that judges no owner flag, and an owner check on given arguments', () => {
  assert.deepEqual(everyReadingJudges("function ids(s) {\n  return SC.commandList(s).commands.map((c) => callAt(c.t, c.i0));\n}"), []);
  assert.deepEqual(everyReadingJudges('function fits(call) {\n  // commandList( read it\n  return byValues(call.args).length === 0;\n}'), []);
  assert.deepEqual(callsWithoutTool('const f = overrideFinding(cmd, context.approvals);'), [1]);
  assert.deepEqual(callsWithoutTool('const f = overrideFinding(cmd, {\n  ...a,\n  tool: b,\n});'), []);
});

test('every function that judges owner flags in a shell line asks what the running shell sees', () => {
  const files = sources();
  const judges = files.flatMap(({ rel, src }) => declarations(src).filter((d) => READS_LINE.test(d.text) && JUDGES_OWNER.test(d.text)).map(() => rel));
  assert.ok(judges.includes('plugin/scripts/orchestrator/lib/approval/findings.js'), 'the scan no longer finds findings.js findingOf: update the names in this gate');
  const found = files.flatMap(({ rel, src }) =>
    everyReadingJudges(src)
      .filter((d) => !EXCEPTIONS.has(`${rel} ${d.name}`))
      .map((d) => `${rel}:${d.line} ${d.name}`),
  );
  assert.deepEqual(
    found,
    [],
    `an owner flag judged over every shell reading, so words inside a quoted value count as flags. Ask ownerFlagSeen(read, tool) (lib/approval/findings.js) before the owner rule applies, or add an exception with a reason here: ${found.join(', ')}`,
  );
});

test('every caller of overrideFinding passes the tool that runs the line', () => {
  const calls = sources().filter(({ src }) => /\.overrideFinding\(/.test(codeLines(src).join('\n')));
  assert.ok(calls.length > 0, 'the scan no longer finds a caller of overrideFinding: update the name in this gate');
  const found = calls.flatMap(({ rel, src }) => callsWithoutTool(src).map((n) => `${rel}:${n}`));
  assert.deepEqual(found, [], `overrideFinding called without { tool }: it then judges every shell's reading. Pass the tool name: ${found.join(', ')}`);
});
