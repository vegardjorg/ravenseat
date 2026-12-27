// =============================================================
// queue-board/data/routing.mjs: who does what, for the Routing tab (ROUTE-BOARD-1).
//
// routingNow: the rows, from the config alone, so they go in every state and a change made in the terminal shows on the
// next poll. routingLooks: which clients cannot be chosen and why; it starts the clients' own sign-in check, so the tab asks
// for it (GET /api/routing) when it is opened, and the state never waits for it. Every rule is lib/routeTable.js.
//
// Used by: queue-board/data/state.mjs, queue-board/api/actions.mjs. Tested in lib/__tests__/boardRouting.test.ts.
// =============================================================
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RT = require('../../lib/routeTable.js');
const CL = require('../../lib/clients/index.js');

/** { host, hostName, rows, others, companies, notes, triggers }, or null when it cannot be worked out: the tab then says so. */
export function routingNow(cfg, { host } = {}) {
  try {
    const leader = host ?? CL.currentHost();
    const AR = require('../../lib/advReview.js');
    const { enabled, every } = AR.settingsOf(cfg);
    const { key, title, explanation } = require('../../lib/settingsRegistry.js').rowFor('adversarialReview.starts');
    return {
      host: leader,
      hostName: RT.nameOf(leader),
      rows: RT.rowsOf({ cfg, host: leader }),
      others: RT.othersOf({ cfg }),
      companies: RT.companies(),
      notes: RT.notesOf(),
      // starts: the row as Settings has it, with every start there is (`all`).
      triggers: { enabled, every, starts: { key, title, explanation, value: cfg?.adversarialReview?.starts ?? [], all: AR.STARTS } },
    };
  } catch (e) {
    console.error(`the Routing tab failed: ${e?.message ?? e}`);
    return null;
  }
}

/** { refusals, out, models }: per kind why a client cannot be chosen now, the clients that are sure not to run, and the model names each takes. */
export async function routingLooks(deps = {}) {
  const host = deps.host ?? CL.currentHost();
  const looks = await RT.clientLooks({ ...deps, host });
  return { refusals: RT.refusalsOf(looks, { host }), out: RT.outOf(looks), models: Object.fromEntries(Object.entries(looks).map(([id, l]) => [id, l.models])) };
}
