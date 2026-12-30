// =============================================================
// cli/issueCheck.mjs: `ravenseat issues check`, a model reads the fetched issues against the code (issues.check.enabled, off by
// default). The limits and the why are in lib/issueCheck.js; here are the real sources, git and the start in the background.
//
//   ravenseat issues check [<n> ...] [--background] [--quiet] [--json]
//        with no issue named: every fetched one that waits, within the limits of a day. Named ones go past the limits per
//        author and per issue, never past the 20 a day. --background starts it and does not wait. `issues poll` starts it so
//        after a fetch that brought something to check. Exit codes: 0 done, also when an issue got no check; 1 no round was run.
// =============================================================

import path from 'node:path';
import { spawn } from 'node:child_process';

import { a, BASE, CLI, CONFIG, die, FOLDER, GIT_ROOT, HERE, MAIN_TREE, require } from './context.mjs';
import { ghRunner } from './ghRun.mjs';

const IC = require('./lib/issueCheck.js');
const GI = require('./lib/githubIssues.js');
const IS = require('./lib/issueSources.js');
const ST = require('./lib/issueStore.js');
const { parseJson } = require('./lib/stateFile.js');

const TURN_ON = `Turn it on: ${CLI} settings set issues.check.enabled on. It uses your own Claude quota.`;

/** Starts `issues check <words> --quiet` detached: argv, no shell, hidden window. Never throws. */
export function kickCheck(words = []) {
  try {
    const child = spawn(process.execPath, [path.join(HERE, 'queue.mjs'), 'issues', 'check', ...words, '--quiet'], require('./lib/hideWindows.cjs').hiddenStart({
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, ...GI.POLL_ENV, QUEUE_WAIT: 'off' },
    }));
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** After a fetch of these sources: starts a round when the check is on and an issue may be checked now. */
export function checkAfterFetch(sources) {
  try {
    if (!IC.isOn(CONFIG) || !IC.due({ folder: FOLDER, sources, now: Date.now() }).length) return false;
  } catch {
    return false; // error-ignored: the counts cannot be read, so nothing is started; the page says it
  }
  return kickCheck();
}

/** The text of an issue from its source, read again for this run and stored nowhere: { text, cut } or null. */
function textFetcher(plugins) {
  const asked = new Map();
  return async (item) => {
    if (item.source === ST.GITHUB) {
      const { repo } = ST.readStore(FOLDER).sources[ST.GITHUB] ?? {};
      if (!repo) return null;
      const r = (await ghRunner())(GI.viewArgs(repo, Number(item.key)), { env: { ...process.env, ...GI.POLL_ENV }, timeoutMs: GI.POLL_TIMEOUT_MS });
      const body = r.code === 0 ? parseJson(r.out)?.body : null;
      return typeof body === 'string' ? { text: body } : null;
    }
    const plugin = plugins.find((p) => p.name === item.source);
    if (!plugin || plugin.paused) return null;
    // One plugin prints all its issues, so it is asked once in a round.
    if (!asked.has(plugin.name)) asked.set(plugin.name, IS.fetchPlugin(plugin, { root: path.resolve(MAIN_TREE) }));
    return (await asked.get(plugin.name)).list?.find((x) => x.key === item.key) ?? null;
  };
}

/** `ravenseat issues check ...`. ids: the issues named, or null for all that wait. */
export async function cmdCheck(ids, { json }) {
  const quiet = a.includes('--quiet');
  const say = (text) => {
    if (!json && !quiet) console.log(text);
  };
  if (!IC.isOn(CONFIG)) die(`ISSUES: the check of issues is off, so none was checked. ${TURN_ON}`);
  const nameOf = (id) => (id.startsWith(`${ST.GITHUB}:`) ? `#${id.slice(ST.GITHUB.length + 1)}` : id);
  const store = ST.readStore(FOLDER);
  const unknown = (ids ?? []).filter((id) => !Object.hasOwn(store.items, id));
  if (unknown.length) die(`ISSUES: not in the fetched list: ${unknown.map(nameOf).join(', ')} (${CLI} issues review). Nothing checked.`);
  const found = IC.readerFor({ config: CONFIG });
  if (!found.ok) die(`ISSUES: none was checked: ${found.why}.`);
  if (a.includes('--background')) {
    if (!kickCheck((ids ?? []).map((id) => (id.startsWith(`${ST.GITHUB}:`) ? id.slice(ST.GITHUB.length + 1) : id)))) die('ISSUES: the check could not be started.');
    say(`ISSUES: the check is started. The answer comes on the Issues page and in ${CLI} issues review.`);
    if (json) console.log(JSON.stringify({ ok: true, started: true }));
    return;
  }
  const plugins = IS.sourcePlugins({ config: CONFIG, root: path.resolve(MAIN_TREE) });
  const sources = IS.sourcesOn({ config: CONFIG, store, plugins }).map((x) => x.id);
  IC.dropOldCopies();
  const r = await IC.runRound({
    folder: FOLDER,
    config: CONFIG,
    sources,
    ids,
    found,
    fetchText: textFetcher(plugins),
    makeCopy: () => IC.makeTree({ root: GIT_ROOT, base: BASE, config: CONFIG }),
  });
  if (json) console.log(JSON.stringify({ ok: r.outcome === 'done', ...r }));
  if (r.outcome !== 'done') {
    say(`ISSUES: none was checked: ${r.outcome === 'running' ? 'another round is running' : r.why}.`);
    process.exitCode = 1;
    return;
  }
  if (json || quiet) return;
  if (!r.results.length) say('ISSUES: no issue may be checked now. The Issues page says why for each.');
  const now = ST.readStore(FOLDER);
  for (const x of r.results) {
    const c = x.outcome === 'checked' ? now.items[x.id]?.check : null;
    if (!c) say(`${nameOf(x.id)}: not checked: ${x.why ?? 'it is not in the list any more'}.`);
    else if (!c.suspicious) say(`${nameOf(x.id)}: ${[c.type, c.severity ? `${c.severity} severity` : null, c.status].filter(Boolean).join(', ')}. ${c.summary}`);
  }
  for (const line of IC.suspiciousNews(FOLDER, { sources })) say(line);
}
