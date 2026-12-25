// =============================================================
// planCopy.js: a class U track's plan files, from its scratchpad folder into the main tree's plans/ (U-PLAN-PATH-1).
//
// Why (FR-156): a U track wrote its plan to plans/ in its own worktree. That folder is often gitignored, so the plan was in
// no commit, and it went with the worktree. The mission template now sends plan files to <folder>/plans/ in the
// scratchpad, and receive copies them to plans/ in the main tree.
//
// Rules: class U only; plain .md files directly in <folder>/plans/ (no link is followed); only when the main tree has a
// plans/ folder; never over a file that is there with other text, unless that file is this task's own earlier copy,
// unchanged since (copiesOf keeps the hash): then the corrected report replaces it (FR-187). The hash record is in the
// scratchpad, which a track can write, so it is no proof: the text a replace lets go is always kept first, in
// <folder>/plans-replaced/ (a plain folder, never a link), and the line names it. A file that is not copied is
// named with its path and the reason. The text is agent text, so it is stored through lib/storeText.js (redacted, never cut: a file over its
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

const hashOf = (text) => require('./helperFiles.js').sha256(text);

/** Keeps the text a replace lets go, in <folder>/plans-replaced/ (one file per text). Returns the file; throws when it cannot. */
function keepEarlier(from, name, text, fsImpl) {
  const file = path.join(path.dirname(path.dirname(from)), 'plans-replaced', `${path.parse(name).name}-${hashOf(text).slice(0, 12)}.md`);
  const folder = path.dirname(file);
  fsImpl.mkdirSync(folder, { recursive: true });
  // The track can write here: mkdir accepts a link to a folder, and the text would then land behind it.
  if (!fsImpl.lstatSync(folder).isDirectory()) throw new Error(`${folder} is not a plain folder`);
  if (!fsImpl.existsSync(file)) fsImpl.writeFileSync(file, text, { flag: 'wx' });
  else if (fsImpl.readFileSync(file, 'utf8') !== text) throw new Error(`the earlier text could not be kept in ${file}`);
  return file;
}

/**
 * What this task has copied to plans/ (name to hash of the stored text), beside its round folders `<id>` and `<id>-r<N>`,
 * so every round reads the same record. A record that is missing or damaged is empty: then no copy is replaced.
 */
function copiesOf(dir, fsImpl) {
  const file = path.join(path.dirname(dir), `plans-copied-${path.basename(dir).replace(/-r\d+$/, '')}.json`);
  let had = {};
  try {
    const v = require('./stateFile.js').parseJson(fsImpl.readFileSync(file, 'utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) had = v;
  } catch {
    // error-ignored: no readable record, so a file that is there is kept
  }
  return {
    own: (name, text) => Object.hasOwn(had, name) && had[name] === hashOf(text),
    /** Returns a note for the line when the record could not be written. */
    add: (name, text) => {
      had = { ...had, [name]: hashOf(text) };
      try {
        fsImpl.writeFileSync(file, `${JSON.stringify(had, null, 2)}\n`);
        return '';
      } catch (e) {
        return ` The copy could not be recorded (${messageOf(e)}), so a corrected version will not replace it.`;
      }
    },
  };
}

/**
 * Copies one plan file. Returns the line to print, or null when the same text is there already.
 * @param {{ from: string, to: string, name: string, copies: ReturnType<typeof copiesOf>, fsImpl: typeof fs }} x
 */
function copyOne({ from, to, name, copies, fsImpl }) {
  const kept = (why) => `PLAN NOT COPIED: ${name} (${why}). It is in ${from}.`;
  try {
    if (!fsImpl.lstatSync(from).isFile()) return kept('not a plain file');
    const raw = fsImpl.readFileSync(from, 'utf8');
    const ST = require('./storeText.js');
    if (raw.length > ST.MAX_INPUT) return kept('too large');
    const stored = ST.forStore(raw);
    if (stored.withheld) return kept('the redaction failed');
    const redacted = stored.count ? ` (${stored.count} secret-looking value(s) redacted)` : '';
    if (fsImpl.existsSync(to)) {
      const there = fsImpl.readFileSync(to, 'utf8');
      if (there === stored.text) return null;
      if (!fsImpl.lstatSync(to).isFile() || !copies.own(name, there)) return kept(`${PLANS}/${name} is there with other text`);
      const earlier = keepEarlier(from, name, there, fsImpl);
      // Through a temporary file: a failed write leaves the earlier copy as it was.
      require('./store/fileBackend.js').writeText(to, stored.text, { fs: fsImpl, mkdir: false });
      return `PLAN: replaced ${to} with the corrected ${name} (it was this task's own copy, unchanged; the earlier text is in ${earlier})${redacted}.${copies.add(name, stored.text)}`;
    }
    fsImpl.writeFileSync(to, stored.text, { flag: 'wx' }); // wx: never over a file made since the look above
    return `PLAN: copied ${name} to ${to}${redacted}.${copies.add(name, stored.text)}`;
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
    const copies = copiesOf(dir, fsImpl);
    return names.map((name) => copyOne({ from: path.join(source, name), to: path.join(target, name), name, copies, fsImpl })).filter(Boolean);
  } catch (e) {
    return [`PLAN NOT COPIED: ${source} could not be read (${messageOf(e)}).`];
  }
}

module.exports = { receivePlans };
