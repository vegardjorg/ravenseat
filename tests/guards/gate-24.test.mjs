// Gate GATE-24 (advice from the stale task): once a command has recorded the task (`const r = edit(...)`), the advice
// it prints about the next step must be computed from the recorded task, never from the snapshot read before the record
// (`o0`), because the record itself changes what that step reads (receive opens the track-question block, adds review
// items, closes a gate-red): advice from the snapshot promises a merge path that the merge, which reads the recorded
// task, then refuses.
// Seen in PARTIAL-AGREE-1: plugin/scripts/orchestrator/cli/merge/receiveRecord.mjs:255 (receive's PARTIAL line called
// autoAgreed.partialMode(CONFIG, o0) and promised partial-auto; merge read the recorded task's open owner block and
// stopped with "--allow-partial"). Fixed in 0f2102e3: partialHint(id, r, ...), r being the task edit() returned.
//
// How: in every .mjs/.js file under plugin/scripts/orchestrator/cli, each `<name> = edit(` record is found; from the end
// of that call to the end of the enclosing block, a call to one of the readers merge decides on (MERGE_READERS) whose
// arguments hold a snapshot name (an identifier ending in 0, the code base's name for "read before the lock", as o0, t0)
// is flagged. Reads of the snapshot BEFORE the record (choosing what to record) are fine and not looked at. Anything
// else must be in ALLOWED below with a reason.
// Pure: reads source text, no process, no git, well under a second.
//
// Run: node --test tests/guards/gate-24.test.mjs
// GATE24_ROOT points the gate at another copy of the files (only for a red-first run on the code before a fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE24_ROOT ? path.resolve(process.env.GATE24_ROOT) : REPO;
if (process.env.GATE24_ROOT) console.error(`gate-24: GATE24_ROOT is set, testing ${ROOT} instead of this tree`);
const SCAN = 'plugin/scripts/orchestrator/cli';

/**
 * The task readers merge decides its stops on (cli/merge/mergeChecks.mjs: AA.partialMode, L.openBlockOf, RI.mergeGate;
 * lib/autoAgreed.js waitsOnOwner and agreed; the open review and wiring items) and receive's own wrapper of them.
 */
const MERGE_READERS = new Set(['partialMode', 'waitsOnOwner', 'agreed', 'openBlockOf', 'openItems', 'mergeGate', 'partialHint']);
/** A snapshot name: an identifier that ends in 0 (o0, t0, task0), as a whole token (not a property, not a number). */
const SNAPSHOT = /(?<![\w$.])[A-Za-z_$][\w$]*0(?![\w$])/;
/** A record: the result of the queue's locked edit, kept in a name (`const r = edit(`). */
const RECORD = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*edit\s*\(/g;

/**
 * Calls allowed to read the snapshot after a record, as `<repo-relative file> | <callee>(<first 60 characters of the
 * arguments>`, each with the reason. Empty today; a new entry needs a reason a reviewer accepts.
 */
const ALLOWED = new Map([]);

/** Index just after the bracket that closes the one at `open`. Strings are not parsed: good enough for code. */
function closeAt(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}
/** Index of the `}` that ends the block holding position `from` (the first unmatched closing bracket). */
function blockEnd(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return text.length;
}

/** The reader calls on a snapshot after a record in one file's text: [{ line, callee, key }]. */
export function scanText(text, file) {
  const out = [];
  for (const rec of text.matchAll(RECORD)) {
    const open = rec.index + rec[0].length - 1;
    const after = closeAt(text, open);
    const end = blockEnd(text, after);
    const region = text.slice(after, end);
    for (const m of region.matchAll(/([A-Za-z_$][\w$.]*)\s*\(/g)) {
      const name = m[1].split('.').pop();
      if (!MERGE_READERS.has(name)) continue;
      const argsAt = after + m.index + m[0].length - 1;
      const args = text.slice(argsAt, closeAt(text, argsAt));
      if (!SNAPSHOT.test(args.slice(1, -1).replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, "''"))) continue;
      const line = text.slice(0, after + m.index).split('\n').length;
      out.push({ line, callee: m[1], record: rec[1], key: `${file} | ${m[1]}${args.replace(/\s+/g, ' ').slice(0, 60)}` });
    }
  }
  return out;
}

function sourceFiles(dir) {
  const found = [];
  const walk = (rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true });
    } catch {
      return; // error-ignored: a missing folder (a partial GATE24_ROOT copy) has nothing to scan
    }
    for (const e of entries) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '__tests__' && !e.name.startsWith('.')) walk(p);
      } else if (/\.(m?js|cjs)$/.test(e.name)) found.push(p);
    }
  };
  walk(dir);
  return found;
}
const readRel = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// The pre-PARTIAL-AGREE-1 receive (receiveRecord.mjs before 0f2102e3, cut down): the original finding, kept as a fixture.
const PRE_FIX = `
export function receiveRecord({ id, o0, result, resumeCmd }) {
  const r = edit((queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (asked) openQuestion(queue, o, asked);
    return o;
  });
  if (o0.status !== 'review') logTime(id, 'delivered');
  if (result?.status === 'PARTIAL' && !files.report) console.log('report missing');
  else if (result?.status === 'PARTIAL' && require('./lib/autoAgreed.js').partialMode(CONFIG, o0) === 'auto')
    console.log(\`\${id} delivered PARTIAL: merge takes it in as partial-auto\`);
  else if (result?.status === 'PARTIAL') console.log('Do not merge it');
}
`;

test('red fixture: the pre-PARTIAL-AGREE-1 PARTIAL advice on o0 is flagged, the fixed form on r is not', () => {
  const red = scanText(PRE_FIX, 'fixture/receiveRecord.mjs');
  assert.equal(red.length, 1, 'partialMode(CONFIG, o0) after the record must be flagged');
  assert.equal(red[0].record, 'r');
  assert.match(red[0].callee, /partialMode$/);
  const fixed = PRE_FIX.replace('partialMode(CONFIG, o0)', 'partialMode(CONFIG, r)');
  assert.deepEqual(scanText(fixed, 'fixture/receiveRecord.mjs'), []);
  assert.deepEqual(scanText(PRE_FIX.replace(/require\('[^']+'\)\.partialMode\(CONFIG, o0\)/, 'partialHint(id, r, resumeCmd)'), 'f.mjs'), []);
});

test('scope: snapshot reads before the record, plain fields, and other names are not flagged', () => {
  const before = "const o0 = read().tasks[0];\nconst open = RI.openItems(o0);\nconst r = edit((q) => { return q.tasks[0]; });\nconsole.log(r.id);\n";
  assert.deepEqual(scanText(before, 'f.mjs'), [], 'choosing what to record from the snapshot is fine');
  const field = "const r = edit((q) => q.tasks[0]);\nconsole.log(o0.class, o0.head_start);\n";
  assert.deepEqual(scanText(field, 'f.mjs'), [], 'a field the record does not change is not a merge reader');
  for (const call of ['L.openBlockOf(o0)', 'AA.waitsOnOwner(t0)', 'RI.mergeGate(o0)', 'WI.openItems(o0).length', 'partialHint(id, o0, cmd)'])
    assert.equal(scanText(`const r = edit((q) => q.tasks[0]);\nif (${call}) x();\n`, 'f.mjs').length, 1, `${call} after the record`);
  assert.deepEqual(scanText("const r = edit((q) => q.tasks[0]);\nL.openBlockOf(r); L.openBlockOf(o10x); L.openBlockOf(o.k0);\n", 'f.mjs'), []);
  assert.deepEqual(scanText("const r = edit((q) => q.tasks[0]);\nL.openBlockOf(r, 'code0');\n", 'f.mjs'), [], 'a name in a string is no snapshot');
  const otherFn = "function a() { const r = edit((q) => q.tasks[0]); return r; }\nfunction b(o0) { return L.openBlockOf(o0); }\n";
  assert.deepEqual(scanText(otherFn, 'f.mjs'), [], 'the region ends with the block that holds the record');
});

test('the readers the gate watches still exist where merge reads them', () => {
  const mc = readRel('plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
  for (const n of ['partialMode', 'openBlockOf', 'mergeGate']) assert.match(mc, new RegExp(`\\.${n}\\(`), `mergeChecks.mjs no longer calls ${n}: update MERGE_READERS`);
  assert.match(readRel('plugin/scripts/orchestrator/cli/merge/receiveRecord.mjs'), /const r = edit\(/, 'receive no longer records into r: update the fixture and RECORD');
});

test('every merge-rule advice after a record in cli/ reads the recorded task (or is allowed with a reason)', () => {
  const bad = [];
  const used = new Set();
  for (const file of sourceFiles(SCAN)) {
    for (const f of scanText(readRel(file), file)) {
      if (ALLOWED.has(f.key)) used.add(f.key);
      else bad.push(`${file}:${f.line} ${f.key.split(' | ')[1]}`);
    }
  }
  assert.deepEqual(
    bad,
    [],
    'a merge reader called on the snapshot read before the record (o0) gives advice the merge, which reads the ' +
      'recorded task, then contradicts; pass the task edit() returned, or add an ALLOWED entry with a reason',
  );
  const stale = [...ALLOWED.keys()].filter((k) => !used.has(k));
  assert.deepEqual(stale, [], 'ALLOWED entries that no longer match a call: remove them');
});
