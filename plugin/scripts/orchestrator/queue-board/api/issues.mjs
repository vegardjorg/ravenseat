// =============================================================
// issues.mjs: the board's issue routes: GET /api/issues (what the sources that are on have fetched) and the actions
// issues-import, issues-dismiss, issues-later, issues-check, issues-fetch and issues-every.
//
// Every action runs the terminal's own `ravenseat issues ...` (cli/issues.mjs): an import only proposes. The board never
// asks a source itself: when one is due it starts the same detached `issues poll --if-due --quiet` the pulse starts.
// =============================================================
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const GI = require('../../lib/githubIssues.js');
const HW = require('../../lib/hideWindows.cjs');
const IA = require('../../lib/issueAssess.js');
const IC = require('../../lib/issueCheck.js');
const IS = require('../../lib/issueSources.js');
const KK = require('../../lib/queueConfig.js');
const ST = require('../../lib/issueStore.js');

/** At most this many issues in one action. */
const ISSUES_MAX = 100;
/** A kicked fetch counts as running this long, so the board's polls start one fetch (as cli/issues.mjs KICK_HOLD_MS). */
const KICK_HOLD_MS = 60_000;
let lastKick = 0;

/** A list of positive whole GitHub issue numbers (1 to ISSUES_MAX, no repeats), or null. */
export function issueNumbers(v) {
  if (!Array.isArray(v) || !v.length || v.length > ISSUES_MAX) return null;
  const out = [];
  for (const x of v) {
    const n = typeof x === 'number' ? x : /^\d{1,9}$/.test(String(x)) ? Number(x) : NaN;
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** The issues of an action as command words: `items` (["github:12", "linear:ENG-1"]) or GitHub `numbers`; else null. */
export function issueWords(b) {
  if (b.items === undefined) return issueNumbers(b.numbers)?.map(String) ?? null;
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > ISSUES_MAX) return null;
  const out = [];
  for (const x of b.items) {
    const [source, ...rest] = typeof x === 'string' ? x.split(':') : [''];
    const key = rest.join(':');
    if (!ST.SOURCE.test(source) || !ST.KEY.test(key)) return null;
    if (source === ST.GITHUB && !issueNumbers([key])) return null;
    const word = source === ST.GITHUB ? key : x;
    if (!out.includes(word)) out.push(word);
  }
  return out;
}

/** The answer of an `issues-...` action, or undefined when the type is another. c: the action's own helpers (no, run). */
export function issueAction(type, b, c) {
  const { no, run } = c;
  if (type === 'issues-import' || type === 'issues-dismiss' || type === 'issues-later') {
    const words = issueWords(b);
    if (!words) return no('invalid issue numbers');
    const names = words.map((w) => (/^\d+$/.test(w) ? `#${w}` : w)).join(' ');
    if (type !== 'issues-import') {
      const sub = type === 'issues-dismiss' ? 'dismiss' : 'later';
      return run(['issues', sub, ...words], `issues ${sub} ${names}`);
    }
    const as = String(b.as ?? 'plan');
    if (as !== 'plan' && as !== 'task') return no('import as plan or task');
    // anyway: the owner chose to go on when the text or the code could not be compared (lib/issueAssess.js stopBefore).
    return run(['issues', 'import', ...words, '--as', as, ...(b.anyway === true ? ['--anyway'] : [])], `issues import ${names} as ${as}`);
  }
  if (type === 'issues-check') {
    // Named issues, or all that wait. In the background: a check takes minutes.
    const words = b.items === undefined ? [] : issueWords(b);
    return words ? run(['issues', 'check', ...words, '--background'], `issues check ${words.join(' ')}`.trim()) : no('invalid issue numbers');
  }
  if (type !== 'issues-fetch' && type !== 'issues-every') return undefined;
  const source = String(b.source ?? '');
  if (!ST.SOURCE.test(source)) return no('invalid source');
  if (type === 'issues-fetch') return run(['issues', 'poll', '--source', source], `issues poll ${source}`);
  const every = String(b.every ?? '');
  if (every !== 'default' && !ST.everyMinutes(every)) return no('invalid time between two fetches');
  // GitHub's interval is a setting, so the board and Settings always show the same one.
  if (source !== ST.GITHUB) return run(['issues', 'every', source, every], `issues every ${source} ${every}`);
  const value = every === 'default' ? IS.DEFAULT_EVERY : every;
  if (!Object.hasOwn(GI.POLL_INTERVALS, value)) return no('invalid time between two fetches');
  return run(['settings', 'set', 'issues.poll.interval', value], `settings set issues.poll.interval ${value}`);
}

/** Starts `queue.mjs issues poll --if-due --quiet` detached (argv, no shell, hidden window, gh prompts off). Never throws. */
function kickPoll(ctx) {
  try {
    const child = spawn(process.execPath, [ctx.QUEUE_MJS, 'issues', 'poll', '--if-due', '--quiet'], HW.hiddenStart({
      cwd: ctx.ROOT,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, ...GI.POLL_ENV, QUEUE_WAIT: 'off', RAVENSEAT_SURFACE: 'board' },
    }));
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * GET /api/issues: `page` is what the Issues page and the line in Decisions show (lib/issueSources.js pageData). The demo
 * shows none. A store or a setting that cannot be read is an error in the answer, not a crash.
 */
export async function getIssues(ctx, req, res) {
  const { json } = ctx;
  if (ctx.demoOn) return json(res, 200, { ok: true, page: IS.pageData(ST.emptyStore(), []) });
  let store;
  let sources;
  let config;
  try {
    config = KK.config({ fresh: true });
    const plugins = IS.sourcePlugins({ config, root: ctx.MAIN_TREE });
    // With no source on, no file is read.
    store = GI.pollSetup(config).enabled || plugins.length ? ST.readStore(ctx.FOLDER) : ST.emptyStore();
    sources = IS.sourcesOn({ config, store, plugins });
  } catch {
    return json(res, 500, { ok: false, message: 'the fetched issues could not be read' });
  }
  const now = Date.now();
  const kickedAt = Date.parse(store.kickedAt ?? '');
  const held = now - lastKick < KICK_HOLD_MS || (Number.isFinite(kickedAt) && now - kickedAt < KICK_HOLD_MS);
  if (!held && sources.some((s) => IS.isDue(store, s, now)) && kickPoll(ctx)) lastKick = now;
  const checks = sources.length ? IC.pageInfo({ folder: ctx.FOLDER, config, store, sources: sources.map((s) => s.id), now }) : null;
  return json(res, 200, { ok: true, page: IS.pageData(store, sources, undefined, checks, sources.length ? IA.packagesIn(ctx.MAIN_TREE) : null) });
}
