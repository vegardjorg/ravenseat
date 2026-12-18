// Gate GATE-33: a test stand-in that drops an option. ghRunner() (plugin/scripts/orchestrator/cli/ghRun.mjs) hands
// every call either to the real gh (ghSpawn) or, in the tests, to the QUEUE_GH module. KS-S57 found the stand-in branch
// passing only { env } (ghRun.mjs:44), so the time limit (timeoutMs) never reached it: a CLI test could not see that the
// poll's short limit ever reached the real runner, and a dropped limit would pass every test. This gate stops that class:
// every option the real path reads from the call's options must reach the stand-in too, with the value the caller gave.
//
// How: (1) read ghRunner's source and list the options its real path reads (`o.<key>`), so a new option (a future
// maxBuffer, a cwd) is covered without editing this file; (2) load ghRunner with QUEUE_GH set to a recording stand-in
// written to a temp folder, call it with a distinct value per option, and check each one arrived; (3) the reproduction:
// the original wrapper shape from ghRun.mjs:44 (only { env }) is kept below, and the same check must name timeoutMs on it.
// No gh, no child process: one temp file and one dynamic import, well under a second.
//
// Run: node --test tests/guards/gate-33.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GH_RUN = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'cli', 'ghRun.mjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-33-'));
const STAND_IN = path.join(TMP, 'recording-gh.mjs');
// The recording stand-in: keeps the options of every call where the test can read them.
fs.writeFileSync(
  STAND_IN,
  'export default function gh(args, opts) {\n' +
    '  (globalThis.__gate33Calls ??= []).push({ args, opts: { ...opts } });\n' +
    "  return { code: 0, out: 'ok', err: '' };\n" +
    '}\n',
);
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

/** The option keys ghRunner's real path (after the QUEUE_GH branch) reads from the call's options `o`. */
function realPathOptionKeys(src) {
  const start = src.indexOf('export async function ghRunner(');
  assert.ok(start >= 0, 'ghRunner not found in ghRun.mjs');
  const body = src.slice(start);
  const standInEnd = body.indexOf("await import('./context.mjs')");
  assert.ok(standInEnd >= 0, 'the real path of ghRunner (the context.mjs import) not found');
  const realPath = body.slice(standInEnd, body.indexOf('\n}', standInEnd));
  return [...new Set([...realPath.matchAll(/\bo\.(\w+)/g)].map((m) => m[1]))].sort();
}

/** The keys among `keys` that a runner did not hand to the stand-in with the value the caller gave. */
async function droppedOptions(run, keys) {
  const given = Object.fromEntries(keys.map((k, i) => [k, k === 'env' ? { GATE33_MARK: `m${i}` } : `sentinel-${k}-${i}`]));
  globalThis.__gate33Calls = [];
  run(['api', 'rate_limit'], given);
  const seen = globalThis.__gate33Calls.at(-1)?.opts ?? {};
  return keys.filter((k) => seen[k] !== given[k]);
}

/** The reproduction: the stand-in wrapper as ghRun.mjs:44 had it before the fix (only env reaches the stand-in). */
function originalBuggyRunner(mod) {
  return (args, o = {}) => {
    const r = mod.default(args, { env: o.env ?? process.env }) ?? {};
    return { missing: !!r.missing, code: r.code ?? null, out: String(r.out ?? ''), err: String(r.err ?? ''), timedOut: !!r.timedOut };
  };
}

const KEYS = realPathOptionKeys(fs.readFileSync(GH_RUN, 'utf8'));

test('the real path of ghRunner reads env and timeoutMs from the call (the list this gate checks is not empty)', () => {
  assert.ok(KEYS.includes('env'), `keys read: ${KEYS.join(', ')}`);
  assert.ok(KEYS.includes('timeoutMs'), `keys read: ${KEYS.join(', ')}`);
});

test('reproduction: the check names timeoutMs on the original stand-in wrapper (ghRun.mjs:44 before KS-S57)', async () => {
  const mod = await import(pathToFileURL(STAND_IN).href);
  assert.deepEqual(await droppedOptions(originalBuggyRunner(mod), KEYS), KEYS.filter((k) => k !== 'env'));
});

test('ghRunner with QUEUE_GH hands every option the real gh gets to the stand-in too', async () => {
  const prev = process.env.QUEUE_GH;
  process.env.QUEUE_GH = STAND_IN;
  try {
    const { ghRunner } = await import(pathToFileURL(GH_RUN).href);
    const run = await ghRunner();
    const dropped = await droppedOptions(run, KEYS);
    assert.deepEqual(
      dropped,
      [],
      `ghRunner drops ${dropped.join(', ')} on the QUEUE_GH path: a test stand-in then never sees what the real gh would get`,
    );
  } finally {
    if (prev === undefined) delete process.env.QUEUE_GH;
    else process.env.QUEUE_GH = prev;
  }
});
