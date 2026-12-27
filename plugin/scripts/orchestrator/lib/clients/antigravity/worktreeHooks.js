// =============================================================
// clients/antigravity/worktreeHooks.js: the hook files a builder gets in its worktree before Ravenseat starts it
// (AGY-HOST-SETUP-1). `ravenseat setup --client antigravity --apply` installs the hooks in the main checkout's .agents, and agy
// reads them only from the folder it works in, so a builder would have none.
//
//   place   copies hooks.json and plugin.json from the main checkout's .agents/plugins/ravenseat to the same folder in the
//           worktree; the rest of that plugin (skills, agents, the orchestrator's rules) is not for a builder. In a later round
//           the files are put as they are in the main checkout now, or taken away when the setup there is undone. It answers with
//           the line the launch says, and never stops a start: without the files only git's pre-push hook guards the builder.
//           A committed hooks.json that is not the main checkout's stays, and the line says so: it may guard nothing.
//
// How they stay out of git: an ignore file of its own (IGNORE) in the placed folder, which hides that folder and itself. Not
// info/exclude, which one repository shares between all its worktrees, so a line there would hide the main checkout's own
// .agents/plugins/ravenseat too. Files next to that ignore file, and not committed, are Ravenseat's own; every other file that
// is there is left as it is, committed or not. lib/clientRunner.js settingsWhy compares what is placed with the main checkout
// before the start, as it does with every settings file, and knows the ignore file by its exact text (`builder.placed`).
//
// Used by ./index.js (`builder.place`), called by lib/clientRunner.js placeFiles. Tested in
// tests/orchestrator/lib/__tests__/antigravityWorktreeHooks.test.ts, and with git in __tests__/esmProject.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_LAYOUT } = require('./facts.js');
const { renameWithRetry } = require('../../stateFile.js');

const DIR = '.agents/plugins/ravenseat';
const FILES = Object.freeze([PLUGIN_LAYOUT.hooks, PLUGIN_LAYOUT.manifest].map((f) => `${DIR}/${f}`));
const IGNORE = Object.freeze({ file: `${DIR}/.gitignore`, text: '# Placed by Ravenseat for this worktree only.\n*\n' });

const SAY = Object.freeze({
  placed: 'the Ravenseat hooks are in its worktree',
  own: "its worktree has the project's own committed hooks.json, different from the one in the main checkout, and the builder uses the committed one",
  notSetUp: "its worktree gets no Ravenseat hooks, since this project's .agents has none (ravenseat setup --client antigravity --apply puts them there)",
  failed: (why) => `the Ravenseat hooks could not be placed in its worktree (${why}): only git's pre-push hook guards it`,
});

/** The file's bytes, null when nothing is there, undefined when it is a link or no file. */
function bytesAt(root, rel) {
  const full = path.join(root, rel);
  const s = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!s) return null;
  return s.isFile() ? fs.readFileSync(full) : undefined;
}

/** The same bytes, when CRLF counts as LF? */
function sameLines(a, b) {
  const lf = (bytes) => bytes.toString('latin1').replace(/\r\n/g, '\n');
  return lf(a) === lf(b);
}

/** The folders from `.agents` down to DIR, outermost first. */
const FOLDERS = DIR.split('/').map((_, i, all) => all.slice(0, i + 1).join('/'));

/** Is each folder on the way to DIR in the worktree a real one, or not there yet? A link could lead a write elsewhere. */
const wayIsClear = (worktree) =>
  FOLDERS.every((f) => {
    const s = fs.lstatSync(path.join(worktree, f), { throwIfNoEntry: false });
    return !s || s.isDirectory();
  });

/** A new file that takes the place of what is there, so nothing is written through a hard link. */
function write(worktree, rel, bytes) {
  const full = path.join(worktree, rel);
  const temp = `${full}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(full), { recursive: true });
  try {
    fs.writeFileSync(temp, bytes, { flag: 'wx' });
    renameWithRetry(temp, full);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw e;
  }
}

/** Takes these files away, and the folders that are empty after it. */
function takeAway(worktree, files) {
  for (const f of files) fs.rmSync(path.join(worktree, f), { force: true });
  for (const f of [...FOLDERS].reverse()) {
    try {
      fs.rmdirSync(path.join(worktree, f));
    } catch {
      return; // error-ignored: the folder is not there or has files of the project, so those above it have too
    }
  }
}

/**
 * Puts the hook files in the builder's worktree. Throws nothing.
 * @param {{ root: string, worktree: string }} p the start file (lib/trackLauncher.js buildLaunchPayload)
 * @param {(args: string[]) => string|null} ask one git call in the worktree; null when it failed
 * @returns {string} what the launch says about the hooks
 */
function place({ root, worktree }, ask) {
  let wrote = [];
  try {
    const from = new Map(FILES.map((f) => [f, bytesAt(root, f)]));
    const setUp = [...from.values()].every(Boolean);
    if (!wayIsClear(worktree)) return setUp ? SAY.failed('.agents there is a link or no folder') : SAY.notSetUp;
    const ours = bytesAt(worktree, IGNORE.file)?.equals(Buffer.from(IGNORE.text)) === true;
    if (!setUp && !ours) return SAY.notSetUp;

    // Committed, or staged to be: never written, never put back.
    const lists = [['ls-files', '-z', '--', DIR], ['ls-tree', '-r', '-z', '--name-only', '--full-tree', 'HEAD', '--', DIR]].map(ask);
    if (lists.includes(null)) return SAY.failed('git did not answer there');
    const committed = new Set(lists.join('\0').split('\0'));
    const own = (f) => !committed.has(f);
    if (!setUp) {
      takeAway(worktree, [...FILES, IGNORE.file].filter(own));
      return SAY.notSetUp;
    }

    const stale = (f) => {
      const there = bytesAt(worktree, f);
      return there === null || (ours && !there?.equals(from.get(f)));
    };
    const todo = FILES.filter((f) => own(f) && stale(f));
    if (todo.length) {
      wrote = [IGNORE.file, ...todo].filter((f) => own(f) && (f !== IGNORE.file || bytesAt(worktree, f) === null));
      // The ignore file first: git never sees the others, also when a write fails halfway.
      for (const f of wrote) write(worktree, f, from.get(f) ?? IGNORE.text);
      const seen = ask(['ls-files', '--others', '--exclude-standard', '-z', '--', DIR]);
      if (seen === null || seen.split('\0').some((f) => wrote.includes(f))) {
        takeAway(worktree, wrote);
        return SAY.failed('git would list them as new files');
      }
    }
    const undone = (why) => {
      takeAway(worktree, wrote);
      return SAY.failed(why);
    };
    if (!FILES.every((f) => bytesAt(worktree, f))) return undone('a hook file there is deleted or a link');
    // A file that was kept is the guard only when it is the same one; git may have changed its line endings.
    const [hooks] = FILES;
    if (sameLines(bytesAt(worktree, hooks), from.get(hooks))) return SAY.placed;
    // Beside the project's own hooks.json the manifest stays: the builder uses that one, and it is a part of the same plugin.
    return own(hooks) ? undone('another hooks.json is there, not committed') : SAY.own;
  } catch (e) {
    try {
      takeAway(worktree, wrote);
    } catch {
      /* error-ignored: the reason below is the one to say; settingsWhy judges what is left */
    }
    return SAY.failed(e?.code ?? 'an unknown fault');
  }
}

module.exports = { DIR, FILES, IGNORE, SAY, place };
