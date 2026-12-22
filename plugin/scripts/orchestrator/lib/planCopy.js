// =============================================================
// planCopy.js: a class U track's plan files, from its scratchpad folder into the main tree's plans/ (U-PLAN-PATH-1).
//
// Why (FR-156): a U track wrote its plan to plans/ in its own worktree. That folder is often gitignored, so the plan was in
// no commit, and it went with the worktree. The mission template now sends plan files to <folder>/plans/ in the
// scratchpad, and receive copies them to plans/ in the main tree.
//
// Rules: class U only; plain .md files directly in <folder>/plans/ (no link is followed); only when the main tree has a
// plans/ folder; never over a file that is there with other text. A file that is not copied is named with its path and
// the reason. The text is agent text, so it is stored through lib/storeText.js (redacted, never cut: a file over its
// input limit is not copied). Never throws: a failed copy is a line, not a stopped receive.
//
// Used by: cli/merge/receive.mjs. Tested in tests/orchestrator/lib/__tests__/planCopy.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PLANS = 'plans';
const messageOf = (e) => String(e?.message ?? e).split('\n')[0];

/** The main tree, as cli/context.mjs GIT_ROOT. */
const mainTree = () => process.env.QUEUE_GIT ?? require('./projectRoot.js').roots().main;

/**
 * Copies one plan file. Returns the line to print, or null when the same text is there already.
 * @param {{ from: string, to: string, name: string, fsImpl: typeof fs }} x
 */
function copyOne({ from, to, name, fsImpl }) {
  const kept = (why) => `PLAN NOT COPIED: ${name} (${why}). It is in ${from}.`;
  try {
    if (!fsImpl.lstatSync(from).isFile()) return kept('not a plain file');
    const raw = fsImpl.readFileSync(from, 'utf8');
    const ST = require('./storeText.js');
    if (raw.length > ST.MAX_INPUT) return kept('too large');
    const stored = ST.forStore(raw);
    if (stored.withheld) return kept('the redaction failed');
    if (fsImpl.existsSync(to))
      return fsImpl.readFileSync(to, 'utf8') === stored.text ? null : kept(`${PLANS}/${name} is there with other text`);
    fsImpl.writeFileSync(to, stored.text, { flag: 'wx' }); // wx: never over a file made since the look above
    return `PLAN: copied ${name} to ${to}${stored.count ? ` (${stored.count} secret-looking value(s) redacted)` : ''}.`;
  } catch (e) {
    return kept(messageOf(e));
  }
}

/**
 * Copies the plan files of a class U delivery. Returns the lines receive prints (none when there is nothing to say).
 * @param {{ cls: string|null, dir: string, root?: string, fsImpl?: typeof fs }} x  dir: the track's scratchpad folder
 * @returns {string[]}
 */
function receivePlans({ cls, dir, root = null, fsImpl = fs }) {
  if (cls !== 'U') return [];
  const source = path.join(dir, PLANS);
  try {
    if (!fsImpl.existsSync(source)) return [];
    if (!fsImpl.lstatSync(source).isDirectory()) return [`PLAN NOT COPIED: ${source} is not a plain folder.`];
    const names = fsImpl.readdirSync(source).filter((n) => /\.md$/i.test(n)).sort();
    if (!names.length) return [];
    const target = path.join(root ?? mainTree(), PLANS);
    if (!fsImpl.existsSync(target)) return [`PLAN NOT COPIED: ${names.join(', ')} (the main tree has no ${PLANS}/ folder). In ${source}.`];
    return names.map((name) => copyOne({ from: path.join(source, name), to: path.join(target, name), name, fsImpl })).filter(Boolean);
  } catch (e) {
    return [`PLAN NOT COPIED: ${source} could not be read (${messageOf(e)}).`];
  }
}

module.exports = { receivePlans };
