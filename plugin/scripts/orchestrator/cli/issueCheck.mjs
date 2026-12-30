// =============================================================
// cli/issueCheck.mjs: `ravenseat issues check`, a model reads the fetched issues against the code (issues.check.enabled, off by
// default). The limits and the why are in lib/issueCheck.js; here are the real sources, git and the start in the background.
//
//   ravenseat issues check [<n> ...] [--background] [--quiet] [--json]
//        with no issue named: every fetched one that waits, within the limits of a day. Named ones go past the limits per
//        author and per issue, never past the 20 a day. --background starts it and does not wait. `issues poll` starts it so
//        after a fetch that brought something to check. A round of all that wait ends with one assessment of what was checked
//        since the last one, at most once a day (lib/issueAssess.js). Exit codes: 0 done, also when an issue got no check; 1 no round was run.
// =============================================================

import path from 'node:path';
import { spawn } from 'node:child_process';

import { a, BASE, CLI, CONFIG, die, FOLDER, GIT_ROOT, HERE, KK, MAIN_TREE, require } from './context.mjs';
import { ghRunner } from './ghRun.mjs';
import { checkWords } from './issues.mjs';

const IC = require('./lib/issueCheck.js');
const IA = require('./lib/issueAssess.js');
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

/** After a fetch of these sources: starts a round when the check is on and an issue may be checked, or the checked ones assessed, now. */
export function checkAfterFetch(sources) {
  try {
    if (!IC.isOn(CONFIG)) return false;
    if (!IC.due({ folder: FOLDER, config: CONFIG, sources, now: Date.now() }).length && !IA.dueItems({ folder: FOLDER, config: CONFIG, sources }).length) return false;
  } catch {
    return false; // error-ignored: the counts cannot be read, so nothing is started; the page says it
  }
  return kickCheck();
}

/** The text and the title of an issue from its source, as they came, read again for this run and stored nowhere: { title, text, cut } or null. */
export function textFetcher(plugins) {
  const asked = new Map();
  return async (item) => {
    if (item.source === ST.GITHUB) {
      const { repo } = ST.readStore(FOLDER).sources[ST.GITHUB] ?? {};
      if (!repo) return null;
      const r = (await ghRunner())(GI.viewArgs(repo, Number(item.key)), { env: { ...process.env, ...GI.POLL_ENV }, timeoutMs: GI.POLL_TIMEOUT_MS });
      const x = r.code === 0 ? parseJson(r.out) : null;
      return typeof x?.body === 'string' ? { title: x.title, text: x.body } : null;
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
  const direct = (ids ?? []).filter((id) => ST.isTrusted(CONFIG, store.items[id].source));
  if (direct.length) die(`ISSUES: ${direct.map(nameOf).join(', ')}: the security check of the source is off, so its issues are read directly. Nothing checked.`);
  const found = IC.readerFor({ config: CONFIG });
  if (!found.ok) die(`ISSUES: none was checked: ${found.why}.`);
  if (a.includes('--background')) {
    if (!kickCheck((ids ?? []).map((id) => (id.startsWith(`${ST.GITHUB}:`) ? id.slice(ST.GITHUB.length + 1) : id)))) die('ISSUES: the check could not be started.');
    say(`ISSUES: the check is started. The answer comes on the board: Plans > Issues.`);
    if (json) console.log(JSON.stringify({ ok: true, started: true }));
    return;
  }
  const plugins = IS.sourcePlugins({ config: CONFIG, root: path.resolve(MAIN_TREE) });
  const sources = IS.sourcesOn({ config: CONFIG, store, plugins }).map((x) => x.id);
  IC.dropOldCopies();
  // Read again at each step: the user can turn a source off while the round runs.
  const settings = () => KK.config({ fresh: true });
  const r = await IC.runRound({
    folder: FOLDER,
    config: CONFIG,
    settings,
    sources,
    ids,
    found,
    fetchText: textFetcher(plugins),
    makeCopy: () => IC.makeTree({ root: GIT_ROOT, base: BASE, config: CONFIG }),
  });
  // One assessment of what was checked since the last one, once a day. Not after a check of named issues: that one is about them.
  let assessed = null;
  if (!ids && r.outcome === 'done') {
    try {
      assessed = await IA.assessDue({ folder: FOLDER, tree: path.resolve(MAIN_TREE), config: CONFIG, settings, sources, found });
    } catch {
      assessed = { outcome: 'error', why: 'the assessment could not be stored', assessed: [] }; // error-ignored: the checks stand; said below
    }
  }
  if (json) console.log(JSON.stringify({ ok: r.outcome === 'done', ...r, ...(assessed ? { assessment: assessed } : {}) }));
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
    else if (!c.suspicious) say(`${nameOf(x.id)}: ${checkWords(c)}`);
  }
  if (r.ended) say(`ISSUES: ${r.ended}.`);
  if (assessed?.outcome === 'done') say(`ISSUES: ${assessed.assessed.length} of the checked issues were compared with the project and with each other. The answer is on the board: Plans > Issues.`);
  else if (assessed && assessed.outcome !== 'none') say(`ISSUES: the checked issues were not assessed: ${assessed.why}.`);
  for (const line of IC.suspiciousNews(FOLDER, { config: settings(), sources })) say(line);
}
