// =============================================================
// queue-board/api/pluginPages.mjs: a plugin's own pages on the board (PLUGIN-PAGES-1).
//
// In ravenseat-plugin.json: "needs": ["pages"], "board": { "pages": [{ "name": "week", "title": "My week", "file": "week.html" }] }
// (read by lib/pluginManifest.js). A page is ONE HTML file with its script and style in it.
//
// THE RULE: the board page holds the key that gives every owner action, so a page never gets near it. Three locks, and each
// one holds when another is gone:
//   1. The page is served from /plugin-page/<plugin>/<page>, a route that needs no key and never names it.
//   2. Its own answer says `sandbox allow-scripts` (PAGE_CSP), and so does the frame (board/pluginPages.js). The page has an origin
//      of its own that is no one's, so it has no storage and cannot touch the board's page. The answer says it too, so the
//      same holds for a page opened by its address in a tab, where there is no frame.
//   3. PAGE_CSP lets it load nothing: no fetch, no file, no form, no frame. A POST it could still send has the origin "null",
//      which the board refuses for every write, also with board.key off. The board's own frame-src (queue-board.mjs) keeps the
//      frame from moving on to another site.
// What it gets, it asks the board's page for with a message (board/pluginPages.js): read only.
//
// Not stopped, and said in the docs: a page can be slow or loop, and draw what it likes inside its own frame. It can send what it
// reads out over WebRTC: `webrtc 'block'` stands below, but Chrome did not follow it in December 2026. A resource hint
// (preconnect or dns-prefetch) loads nothing, so no rule here covers it for sure, and a host name can carry data. Its plugin's script
// runs with the user's rights anyway, so the page is kept from the owner's key, not from the user's data.
//
// GET /api/plugins?pages=1 (behind the key, api/hooks.mjs) lists the pages that can be shown, each with why it cannot be read.
//
// Used by: queue-board.mjs (the page itself) and api/hooks.mjs (the list and the Plugins tab). Tested in
// tests/orchestrator/lib/__tests__/pluginPages.test.ts, and on a running board and in a real browser in
// tests/orchestrator/__tests__/pluginRoutes.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HC = require('../../lib/hookCatalog.js');
const PM = require('../../lib/pluginManifest.js');
const { isPrivate } = require('../../lib/pluginFetch.js');
const { parseJson } = require('../../lib/stateFile.js');

/** The word a plugin with pages has in `needs` (lib/pluginManifest.js FEATURES). */
const FEATURE = 'pages';
/** Where the pages are. Not under /api/, as a frame cannot send the key. */
export const PAGE_ROUTE = '/plugin-page/';
const MAX_BYTES = 1024 * 1024;

export const PAGE_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'self'; webrtc 'block'";

/** Why a plugin's pages are not shown, in words for its row on the Plugins tab, or null. (Whether it is on is asked beside this.) */
export function pagesProblem(p) {
  if (!p.needs.includes(FEATURE)) return `the plugin's file must have "needs": ["${FEATURE}"]`;
  return p.unknownNeeds.length ? `the plugin needs a newer Ravenseat (${p.unknownNeeds.join(', ')})` : null;
}

/** The pages of the plugins that are on and may show them: [{ id: "plugin/page", plugin, page }]. */
function livePages({ root, configFile }) {
  const text = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : '';
  const hooks = text.trim() ? parseJson(text)?.hooks : null;
  const { plugins } = HC.installedPlugins({ root, hooks: hooks !== null && typeof hooks === 'object' && !Array.isArray(hooks) ? hooks : {} });
  return plugins.filter((p) => p.on.length && !pagesProblem(p)).flatMap((plugin) => plugin.pages.map((page) => ({ id: `${plugin.name}/${page.name}`, plugin, page })));
}

/** A page's file: { html } or { error }. */
function readPage({ plugin, page }, root) {
  const no = (why) => ({ error: `the file ${page.file} ${why}` });
  if (isPrivate(page.file)) return no('has a name that often holds secrets');
  const rel = `${PM.PLUGIN_DIR}/${plugin.name}/${page.file}`;
  if (PM.scriptProblem(root, plugin.name, page.file)) return no('is missing, or is not a plain file');
  if (!require('../../lib/clients/trust.cjs').trustedProjectPath(rel, root)) return no('is not inside the project');
  try {
    const file = path.join(root, ...rel.split('/'));
    if (fs.statSync(file).size > MAX_BYTES) return no(`is over ${MAX_BYTES / 1024} KB`);
    return { html: fs.readFileSync(file) };
  } catch (e) {
    return no(`could not be read (${e?.code ?? 'error'})`);
  }
}

/**
 * The pages that can be shown.
 * @param {{ root: string, configFile: string }} o
 * @returns {{ id: string, plugin: string, pluginTitle: string, title: string, error: string|null }[]}
 */
export const pageRows = (o) =>
  livePages(o).map((x) => ({ id: x.id, plugin: x.plugin.name, pluginTitle: x.plugin.title, title: x.page.title, error: readPage(x, o.root).error ?? null }));

/**
 * The answer to GET /plugin-page/<plugin>/<page>. The address is only compared with the pages that can be shown, never used
 * as a path.
 * @param {string} filePath the path of the address
 * @param {{ root: string, configFile: string }|null} o null: no page is shown (demo mode)
 * @returns {{ status: number, type: string, body: string|Buffer, headers: object }}
 */
export function pageAnswer(filePath, o) {
  const headers = { 'Content-Security-Policy': PAGE_CSP, 'X-Frame-Options': 'SAMEORIGIN', 'X-DNS-Prefetch-Control': 'off', 'Cache-Control': 'no-store' };
  const no = (body) => ({ status: 404, type: 'text/plain; charset=utf-8', body, headers });
  let r;
  try {
    const found = o && livePages(o).find((x) => `${PAGE_ROUTE}${x.id}` === filePath);
    if (!found) return no('There is no such page, or its plugin is off.');
    r = readPage(found, o.root);
  } catch {
    return no('The plugins could not be read.'); // error-ignored: no page is shown, and the list behind the key says why
  }
  return r.error ? no(`This page cannot be shown: ${r.error}.`) : { status: 200, type: 'text/html; charset=utf-8', body: r.html, headers };
}
