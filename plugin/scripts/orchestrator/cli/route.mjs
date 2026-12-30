// =============================================================
// cli/route.mjs: who does what, from the terminal and the chat (ROUTE-BOARD-1).
//
//   ravenseat route                              one row per kind of work: the client and the model that does it now
//   ravenseat route <kind> <client> [model] [--effort <level>]
//                                                changes one row; the client `standard` takes the choice away
//   ravenseat route reset                        sets every row back
//
// The rows and the change are lib/routeTable.js, which the Routing tab of the board uses too; the tab saves by running this
// command. A client that is not installed or not signed in is refused with the reason. Like `settings set`, a change is
// refused from inside a track worktree, and the push guard denies the command to queue agents (lib/pushGuard.js).
//
// Used by: queue.mjs. Tested in: __tests__/settingsCli.test.ts; the rules in lib/__tests__/routeCommand.test.ts.
// =============================================================
import fs from 'node:fs';
import { a, CLI, die, KK, require } from './context.mjs';
import { configSavedLine, trackBranchHere } from './settings.mjs';

const RT = require('./lib/routeTable.js');
const CL = require('./lib/clients/index.js');

const USAGE = `${CLI} route | ${CLI} route <kind> <client|${RT.STANDARD}> [model] [--effort <low|medium|high|max>] | ${CLI} route reset`;

/** The words of the command without `--effort <level>`, and that level. wrong: the level is missing, or it is there twice. */
export function routeWords(args) {
  const at = args.indexOf('--effort');
  if (at < 0) return { words: args, effort: null, wrong: false };
  const effort = args[at + 1];
  const words = args.filter((_x, i) => i !== at && i !== at + 1);
  return { words, effort, wrong: !effort || effort.startsWith('--') || words.includes('--effort') };
}

function show(host, refusals, out, looks) {
  const cfg = KK.config({ fresh: true });
  const rows = RT.rowsOf({ cfg, host });
  console.log('Who does what:');
  for (const row of rows) {
    for (const line of RT.rowLines(row, refusals, host, out, looks)) console.log(`  ${line}`);
  }
  for (const o of RT.othersOf({ cfg })) console.log(`  Also set by hand: ${o.role} ${o.who ? `is set to ${o.who}` : `runs on ${RT.nameOf(host)} (the setting is wrong)`}${o.model ? `, model ${o.model}` : ''}${o.effort ? `, effort ${o.effort}` : ''}.`);
  const no = Object.entries(refusals.review).map(([id, why]) => `${RT.nameOf(id)} (${why})`);
  if (no.length) console.log(`Cannot be chosen for a review now: ${no.join('; ')}.`);
  for (const note of [RT.ONE_CLIENT, ...RT.notesOf()]) console.log(note);
  console.log(`Change one: ${CLI} route <kind> <client> [model] [--effort <level>]. Set all back: ${CLI} route reset.`);
}

export async function cmdRoute() {
  const { words, effort, wrong } = routeWords(a.slice(1));
  const [kind, client, model, extra] = words;
  if (wrong || (effort && (!kind || kind === 'reset')) || extra !== undefined || [kind, client, model].some((x) => x?.startsWith('--')) || (kind && kind !== 'reset' && !client) || (kind === 'reset' && client)) die(`Use: ${USAGE}`);
  const host = CL.currentHost();
  const looks = kind === 'reset' ? {} : await RT.clientLooks({ host });
  const refusals = kind === 'reset' ? {} : RT.refusalsOf(looks, { host });
  const out = RT.outOf(looks);
  if (!kind) return show(host, refusals, out, looks);

  const track = trackBranchHere();
  if (track) die(`${CLI} route cannot change anything from inside a track worktree (branch ${track}); ask the owner (ravenseat question). Nothing was changed.`);
  const file = KK.configFile();
  let text = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') die(`route: could not read ${file} (${e.message}). Nothing was changed.`);
  }
  let next;
  try {
    next = kind === 'reset' ? { text: RT.resetText(text) } : RT.changeText(text, { kind, client, model, effort }, { cfg: KK.config({ fresh: true }), host, refusals });
  } catch (e) {
    die(`route: ${file} is not a JSON object (${e.message}). Nothing was changed.`);
  }
  if (next.error) die(`route: ${next.error}. Nothing was changed.`);
  const changed = (next.text ?? '') !== (text ?? '');
  if (changed) {
    try {
      require('./lib/store/fileBackend.js').writeText(file, next.text, { mkdir: false });
    } catch (e) {
      die(`route: could not write ${file} (${e.message}). Nothing was changed.`);
    }
  }
  // As in `settings set` (cli/settings.mjs reviewLines): a chosen agent makes the external review forget the one it showed before.
  if (kind === 'adversarial') (await import('./advReview.mjs')).advReviewChosen(KK.config({ fresh: true }));
  const saved =changed ? `(${configSavedLine(file)})` : '(nothing changed)';
  if (kind === 'reset') return console.log(`Every row is back to its standard ${saved}.`);
  const row = RT.rowsOf({ cfg: KK.config({ fresh: true }), host }).find((r) => r.kind === kind);
  const [line, ...more] = RT.rowLines(row, refusals, host, out, looks);
  // The row says again what its client can read as a reviewer, or that it runs tasks by itself.
  console.log([`${line} ${saved}`, ...more, ...RT.rowNotes(row, host).map((n) => `  ${n}`)].join('\n'));
}
