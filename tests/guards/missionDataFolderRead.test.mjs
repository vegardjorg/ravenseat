// Gate INSP-39: a mission file the queue writes into its own data folder must be readable through the shared mission
// path rule (lib/missionPath.js resolveMissionPath / readMissionText), wherever that data folder lies: inside the
// project (scripts/.queue) or outside it (QUEUE_DIR, a temp copy of the queue as the e2e tests use).
// Seen in TOKEN-18 and PICK-QUICK-NOFULL-1 (signature cb08e46cf9f2): `queueBatch.test.ts > batch pack writes the mission
// file ...` and three neighbours went red on main after MISSION-PATH-1 (3dcb5e8e), because batch pack writes
// `<data>/mission/<id>.md` and the rule only tried the project roots, so the file was "outside the project" and the
// mission text was dropped. HOTFIX-142 (d6ae56c9) added the data folder as a root when it lies outside them.
// Each track fixed it alone by merging main; this gate keeps both halves in place:
//   1. the rule reads `<data>/mission/<id>.md` and `<data>/source/<id>.md` with the data folder outside the roots,
//      and still refuses hidden or secret names there;
//   2. every caller of the rule in plugin/scripts and scripts passes `dataFolder` (a new reader without it repeats the
//      failure for every queue kept outside the project).
// Pure: a temp folder and the source text, no process, no git, well under a second.
//
// Run: node --test tests/guards/missionDataFolderRead.test.mjs
// INSP39_ROOT points the gate at another copy of plugin/scripts' parent, only for the red-first run on the code before
// the fix (for example a `git archive d6ae56c9^ plugin/scripts` export).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.INSP39_ROOT ? path.resolve(process.env.INSP39_ROOT) : REPO;
if (process.env.INSP39_ROOT) console.error(`missionDataFolderRead: INSP39_ROOT is set, testing ${ROOT} instead of this tree`);
const MP = createRequire(import.meta.url)(path.join(ROOT, 'plugin/scripts/orchestrator/lib/missionPath.js'));
const SCAN = ['plugin/scripts', 'scripts'];

/**
 * A new temp folder under `parent`, by its real long path: the rule returns real paths, while os.tmpdir() can be an 8.3
 * short name (C:\Users\RUNNER~1 on the Windows CI runner). A path that cannot be read throws, so the file goes red.
 */
function realTempFolder(parent = os.tmpdir()) {
  let real;
  try {
    real = fs.realpathSync.native(parent);
  } catch (e) {
    throw new Error(`missionDataFolderRead: cannot read the real path of the temp folder ${parent}: ${e.message}`, { cause: e });
  }
  return fs.mkdtempSync(path.join(real, 'insp39-'));
}
const BASE = realTempFolder();
after(() => fs.rmSync(BASE, { recursive: true, force: true }));
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const project = path.join(BASE, 'project');
const outside = path.join(BASE, 'queue-copy'); // a temp copy of the queue, as queueBatch.test.ts uses
put(path.join(project, 'docs', 'plan.md'), 'PLAN');
put(path.join(outside, 'mission', 'VA-S1.md'), 'MISSION PACK'); // cli/batch.mjs: path.join(FOLDER, 'mission', `${id}.md`)
put(path.join(outside, 'source', 'VA-1.md'), 'MISSION SOURCE');
put(path.join(outside, '.env'), 'TOKEN=fake-x');
put(path.join(outside, 'credentials.json'), '{}');
const inside = path.join(project, 'scripts', '.queue');
put(path.join(inside, 'mission', 'IN-1.md'), 'MISSION INSIDE');

test('the reproduction: a mission file in a data folder outside the project is read (batch pack, cloud package)', () => {
  const opts = { roots: [project], dataFolder: outside };
  assert.equal(MP.resolveMissionPath(path.join(outside, 'mission', 'VA-S1.md'), opts)?.file, path.join(outside, 'mission', 'VA-S1.md'));
  assert.equal(MP.readMissionText(path.join(outside, 'mission', 'VA-S1.md'), opts), 'MISSION PACK');
  assert.equal(MP.readMissionText(path.join(outside, 'source', 'VA-1.md'), opts), 'MISSION SOURCE');
  assert.equal(MP.readMissionText('docs/plan.md', opts), 'PLAN');
});

// A junction (Windows) or a directory symlink (elsewhere) plays the short name: 8.3 names can be off on a volume.
test('the temp folder is made from the real long path when TEMP is another spelling of it', () => {
  const real = path.join(BASE, 'runneradmin');
  const alias = path.join(BASE, 'alias');
  fs.mkdirSync(real);
  fs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const made = realTempFolder(alias);
  assert.equal(path.dirname(made), real);
  const file = path.join(made, 'mission', 'T-1.md');
  put(file, 'MISSION TEMP');
  assert.equal(MP.resolveMissionPath(file, { roots: [project], dataFolder: made })?.file, file);
});

test('a temp folder whose real path cannot be read fails with a clear error', () => {
  assert.throws(() => realTempFolder(path.join(BASE, 'gone')), /cannot read the real path of the temp folder .*gone: ENOENT/);
});

test('the data folder outside the project keeps the name rules: no .env, no credential file', () => {
  const opts = { roots: [project], dataFolder: outside };
  assert.ok(MP.resolveMissionPath(path.join(outside, '.env'), opts)?.refused);
  assert.ok(MP.resolveMissionPath(path.join(outside, 'credentials.json'), opts)?.refused);
  // Without the data folder the same file is outside the project.
  assert.ok(MP.resolveMissionPath(path.join(outside, 'mission', 'VA-S1.md'), { roots: [project] })?.refused);
});

test('a data folder inside the project reads its mission folder by relative and absolute path', () => {
  const opts = { roots: [project], dataFolder: inside };
  assert.equal(MP.readMissionText('scripts/.queue/mission/IN-1.md', opts), 'MISSION INSIDE');
  assert.equal(MP.readMissionText(path.join(inside, 'mission', 'IN-1.md'), opts), 'MISSION INSIDE');
});

/** The .js/.mjs/.cjs files under a folder, test folders left out. */
function sources(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    // .queue holds the queue's data, including clean-gate staging copies of the repo.
    if (e.name === 'node_modules' || e.name === '__tests__' || e.name === '.queue') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(?:m|c)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

const CALL = /\b(resolveMissionPath|readMissionText)\s*\(/g;

/** The argument text of the call that starts at `open` (the index of its opening parenthesis), to the matching one. */
function argsAt(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** The calls of the mission path rule in a source text whose options give no data folder, as trimmed snippets. */
function callsWithoutDataFolder(text) {
  const out = [];
  for (const m of text.matchAll(CALL)) {
    const before = text.slice(Math.max(0, m.index - 9), m.index);
    if (/function\s+$/.test(before)) continue; // the definition itself
    const args = argsAt(text, m.index + m[0].length - 1);
    if (/^\s*s\s*,\s*opts\s*$/.test(args)) continue; // readMissionText passing its caller's options on
    if (!/\bdataFolder\b/.test(args)) out.push(`${m[1]}(${args.replace(/\s+/g, ' ').trim()})`);
  }
  return out;
}

test('the reproduction for the callers: a call without dataFolder is caught, one with it passes', () => {
  assert.equal(callsWithoutDataFolder('MP.resolveMissionPath(o.mission, { roots: [ROOT, MAIN_TREE] });').length, 1);
  assert.equal(callsWithoutDataFolder('MP.readMissionText(m, { roots: [ROOT] })').length, 1);
  assert.deepEqual(callsWithoutDataFolder('MP.resolveMissionPath(s, { roots: [ROOT, MAIN_TREE], dataFolder: ctx.FOLDER });'), []);
});

test('every caller of the mission path rule passes the queue data folder', () => {
  const found = [];
  for (const base of SCAN) {
    for (const file of sources(path.join(ROOT, base))) {
      if (file.endsWith(path.join('lib', 'missionPath.js'))) continue;
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes('MissionPath(') && !text.includes('MissionText(')) continue;
      for (const s of callsWithoutDataFolder(text)) found.push(`${rel} | ${s}`);
    }
  }
  assert.deepEqual(
    found,
    [],
    `a mission read without the queue's data folder (a queue kept outside the project loses its mission files; pass ` +
      `dataFolder: FOLDER):\n${found.join('\n')}`,
  );
});
