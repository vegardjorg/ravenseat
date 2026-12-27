// =============================================================
// cli/route.mjs: who does what, from the terminal and the chat (ROUTE-BOARD-1).
//
//   ravenseat route                              one row per kind of work: the client and the model that does it now
//   ravenseat route <kind> <client> [model]      changes one row; the client `standard` takes the choice away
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

const USAGE = `${CLI} route | ${CLI} route <kind> <client|${RT.STANDARD}> [model] | ${CLI} route reset`;

function show(host, refusals) {
  const cfg = KK.config({ fresh: true });
  const rows = RT.rowsOf({ cfg, host });
  console.log('Who does what:');
  for (const row of rows) {
    console.log(`  ${RT.rowLine(row)}`);
    const wait = row.problem ? `The setting is wrong, so ${RT.nameOf(host)} does it: ${row.problem}.` : RT.waitingWhy(row, refusals, host);
    if (wait) console.log(`    ${wait}`);
  }
  for (const o of RT.othersOf({ cfg })) console.log(`  Also set by hand: ${o.role} runs on ${o.who ?? 'the leader (the setting is wrong)'}${o.model ? `, model ${o.model}` : ''}.`);
  const no = Object.entries(refusals.review).map(([id, why]) => `${RT.nameOf(id)} (${why})`);
  if (no.length) console.log(`Cannot be chosen for a review now: ${no.join('; ')}.`);
  console.log(`Change one: ${CLI} route <kind> <client> [model]. Set all back: ${CLI} route reset.`);
}

export async function cmdRoute() {
  const [, kind, client, model, extra] = a;
  if (extra !== undefined || [kind, client, model].some((x) => x?.startsWith('--')) || (kind && kind !== 'reset' && !client) || (kind === 'reset' && client)) die(`Use: ${USAGE}`);
  const host = CL.currentHost();
  const refusals = kind === 'reset' || client === RT.STANDARD ? {} : RT.refusalsOf(await RT.clientLooks({ host }), { host });
  if (!kind) return show(host, refusals);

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
    next = kind === 'reset' ? { text: RT.resetText(text) } : RT.changeText(text, { kind, client, model }, { cfg: KK.config({ fresh: true }), host, refusals });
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
  const saved = changed ? `(${configSavedLine(file)})` : '(nothing changed)';
  if (kind === 'reset') return console.log(`Every row is back to its standard ${saved}.`);
  const row = RT.rowsOf({ cfg: KK.config({ fresh: true }), host }).find((r) => r.kind === kind);
  console.log(`${RT.rowLine(row)} ${saved}`);
}
