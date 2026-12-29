// =============================================================
// queue-board/api/direction.mjs: the project direction on the Issues page (GET and POST /api/direction).
//
// Every read and write is the terminal's own `ravenseat direction` command (cli/direction.mjs), which holds the rules and
// says why it refuses. Demo mode refuses both (lib/demoMode.js): the text is the real project's.
//
// Used by: queue-board.mjs. Tested in: projectDirection.test.ts.
// =============================================================
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const D = createRequire(import.meta.url)('../../lib/projectDirection.js');
const TOKEN = /^(?:none|[0-9a-f]{16})$/;
/** Far over a page: the command says what is too long, this only bounds what is written to the temporary file. */
const FIELD_MAX = 20_000;

/** GET /api/direction: what `direction show --json` says, with the fields' headings. */
async function getDirection(ctx, req, res) {
  const r = await ctx.queueJson(['direction', 'show', '--json']);
  if (!r.ok || !r.data) return ctx.json(res, 500, { ok: false, message: r.error || 'The project direction could not be read.' });
  return ctx.json(res, 200, { ...r.data, headings: D.FIELDS, max: D.MAX_CHARS });
}

/**
 * POST /api/direction { do: map | approve | accept | decline | save, expect, id?, fields?, settle?, approve? }. expect is
 * the version of the file the page showed, so a text that changed since is never approved or written over. The click on
 * this board, behind its key, is the owner's.
 */
async function direction(ctx, b, { no, run }) {
  if (b.do === 'map') return run(['direction', 'map', '--approved'], 'direction map');
  if (!TOKEN.test(String(b.expect))) return no('Open the project direction again: this page does not say which text it showed.');
  if (b.do === 'approve') return run(['direction', 'approve', '--by', 'owner', '--expect', b.expect], 'direction approve');
  if (b.do === 'accept' || b.do === 'decline') {
    if (!TOKEN.test(String(b.id))) return no('unknown change');
    return run(['direction', b.do, b.id, '--expect', b.expect], `direction ${b.do} ${b.id}`);
  }
  if (b.do !== 'save') return no('unknown action');
  const fields = b.fields && typeof b.fields === 'object' ? b.fields : {};
  const known = D.FIELDS.filter((f) => Object.hasOwn(fields, f.key));
  if (!known.length || known.some((f) => typeof fields[f.key] !== 'string' || fields[f.key].length > FIELD_MAX)) return no('invalid text');
  const settle = Array.isArray(b.settle) ? b.settle : [];
  if (settle.length > D.FIELDS.length || settle.some((id) => !TOKEN.test(String(id)))) return no('unknown change');
  const tmp = path.join(ctx.tmpDir(), `queue-board-${process.pid}-${crypto.randomUUID()}.json`);
  fs.writeFileSync(tmp, JSON.stringify({ fields: Object.fromEntries(known.map((f) => [f.key, fields[f.key]])), settle, expect: b.expect }));
  try {
    return await run(['direction', 'save', '--file', tmp, ...(b.approve === true ? ['--approve', '--by', 'owner'] : [])], `direction save${b.approve === true ? ' and approve' : ''}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** The handlers bound to the server's context (queue-board.mjs builds ctx once). */
export function directionRoutes(ctx) {
  return {
    getDirection: (...args) => getDirection(ctx, ...args),
    direction: (...args) => direction(ctx, ...args),
  };
}
