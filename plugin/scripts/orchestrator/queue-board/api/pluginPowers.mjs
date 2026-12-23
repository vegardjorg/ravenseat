// =============================================================
// queue-board/api/pluginPowers.mjs: takes one power away from a plugin (PLUGIN-TAB-1).
//
// POST /api/plugin-power { name, power }: the power goes from "may" on every entry that runs the plugin, and from what is
// kept for it in plugins.<name>.may, so turning it off and on does not bring it back. The rest of the config is as it was.
// It only ever takes away: a power is given in the dialog of an add or an update, or by hand in queue.config.json. The
// plugin's `asked` list stays, so an update does not ask about the same power again. When another word still gives the
// power (queue gives approve, all gives push), the answer says so.
//
// Used by: queue-board.mjs write(), so it runs inside the board's write chain. Refused in demo mode, as every plugin route.
// Tested in tests/orchestrator/lib/__tests__/boardPlugins.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PLUGIN_DEMO_REFUSAL } from './hooks.mjs';

const require = createRequire(import.meta.url);
const HC = require('../../lib/hookCatalog.js');
const { setJsonText } = require('../../lib/settingsView.js');
const { parseJson } = require('../../lib/stateFile.js');

const { isObject } = require('../../lib/settings/rowKit.js');
const { hasPower } = require('../../lib/userHookPowers.js');

const no = (status, message) => ({ status, answer: { ok: false, message } });
const has = (o, power) => isObject(o) && Array.isArray(o.may) && o.may.includes(power);
/** The object without the power in `may`; an empty `may` goes away. */
const without = ({ may, ...rest }, power) => {
  const left = may.filter((w) => w !== power);
  return left.length ? { ...rest, may: left } : rest;
};

/**
 * @param {{ name?: unknown, power?: unknown }} b the POST body
 * @param {{ root: string, configFile: string }} o
 * @returns {{ status: number, answer: { ok: boolean, message: string } }}
 */
export function takePower(b, { root, configFile }) {
  const { name, power } = b ?? {};
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return no(400, 'name must be the name of a plugin');
  if (typeof power !== 'string' || !power) return no(400, 'power must be one power');
  let text;
  let cfg;
  try {
    text = fs.readFileSync(configFile, 'utf8');
    cfg = parseJson(text);
  } catch (e) {
    return no(409, `queue.config.json could not be read (${e?.code ?? 'not valid JSON'}). Nothing was changed.`);
  }
  const runs = HC.sampleFor(name) ? HC.runsSample(root, name) : HC.runsPlugin(root, name);
  let out = text;
  // Every word the plugin has, on its entries and in its record: another one can still give the power (all gives push).
  const words = new Set();
  const keep = (o) => isObject(o) && Array.isArray(o.may) && o.may.forEach((w) => words.add(w));
  for (const [event, list] of Object.entries(isObject(cfg?.hooks) ? cfg.hooks : {})) {
    if (!Array.isArray(list)) continue;
    list.filter((e) => runs(e)).forEach(keep);
    if (!list.some((e) => runs(e) && has(e, power))) continue;
    out = setJsonText(out, ['hooks', event], list.map((e) => (runs(e) && has(e, power) ? without(e, power) : e)));
  }
  const record = isObject(cfg?.plugins) && Object.hasOwn(cfg.plugins, name) ? cfg.plugins[name] : null;
  keep(record);
  // The record keeps an empty list: it says that the user has answered.
  if (has(record, power)) out = setJsonText(out, ['plugins', name], { ...record, may: record.may.filter((w) => w !== power) });
  if (out === text) return no(409, `${name} does not have that power. Nothing was changed.`);
  require('../../lib/store/fileBackend.js').writeText(configFile, out, { mkdir: false });
  const by = [...words].filter((w) => w !== power && hasPower([w], power)).join(' and ');
  const message = by ? `${power} is taken away from ${name}, but ${by} still gives it. Take away ${by} too to stop it.` : `${name} no longer has ${power}`;
  return { status: 200, answer: { ok: true, message } };
}

/** The route bound to the server's context. configFile: a stand-in for tests. */
export function powerRoutes(ctx, { configFile = () => require('../../lib/queueConfig.js').configFile() } = {}) {
  return {
    pluginPower: (b) => (ctx.demoOn ? no(409, PLUGIN_DEMO_REFUSAL) : takePower(b, { root: path.resolve(ctx.MAIN_TREE), configFile: configFile() })),
  };
}
