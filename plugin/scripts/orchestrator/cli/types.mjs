// =============================================================
// cli/types.mjs: `ravenseat types`, the built-in task types and the project's own, with where each value comes from.
//
// The types are written in queue.config.json (taskTypes). off, on, set and reset change only the override in
// queue.json, under the lock, like the helper switches. As `ravenseat route`, a change is refused from a track worktree:
// a type names the client that gets the code.
//
// Used by: queue.mjs. The rules are lib/taskTypes.js. Tested in: lib/__tests__/taskTypes.test.ts and queueTaskEdit.test.ts.
// =============================================================
import { a, CLI, CONFIG, die, edit, read, require } from './context.mjs';
import { trackBranchHere } from './settings.mjs';

const TT = require('./lib/taskTypes.js');

/** How many words each action takes after it. */
const WORDS = { off: 1, on: 1, reset: 1, set: 3 };

export function cmdTypes() {
  const [, action, name, field, value] = a;
  if (!action) return void console.log(TT.listLines({ cfg: CONFIG, queue: read() }).join('\n'));
  if (!Object.hasOwn(WORDS, action) || a.length !== WORDS[action] + 2)
    die(`Use: ${CLI} types | ${CLI} types off|on|reset <name> | ${CLI} types set <name> ${TT.OVERRIDES.join('|')} <value|standard>`);
  const track = trackBranchHere();
  if (track) die(`${CLI} types cannot change anything from inside a track worktree (branch ${track}); ask the owner (ravenseat question). Nothing was changed.`);
  const r = edit((queue) => {
    const done = TT.changeOverride(queue, { cfg: CONFIG, action, name, field, value });
    if (done.error) die(`types: ${done.error}. Nothing was changed.`);
    return done;
  });
  console.log(r.text);
}
