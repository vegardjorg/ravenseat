// Board QA by hand (BOARD-QA-PW-1): seeds the Pebble demo project into a temp folder, starts the board there on a
// free port, then runs
//   layer 1, stills: every tab in surfaces.json in every variant (light and dark at desktop width, one narrow width),
//   layer 2, flows:  flows/*.mjs, steps a user takes; each step leaves a picture and fails on a console or page error,
// and writes runs/<date>_r<NN>/ with katalog.json, notater.md, the pictures and a trace.zip per failed flow.
// Outside the plugin and outside CI: Playwright lives only in this folder's package.json. Run it by hand:
//   node tools/board-qa/qa.mjs [--only <text>] [--no-stills] [--no-flows] [--keep] [--headed]
// The first run installs Playwright into this folder with npm (uses the installed Edge, no browser download).
// --only runs the flows whose name contains <text>; --keep leaves the temp project (its path is printed).
// Browser: Edge (channel msedge), else Chrome; BOARD_QA_CHANNEL picks one. BOARD_QA_PLAYWRIGHT=<folder of a playwright
// package> uses a Playwright installed elsewhere. The board key: the board writes its link to a key file (--key-file,
// the scripted way the board supports); this script reads it and never prints or saves it.
// Exit code: 0 when every still and flow is clean, 1 when one failed, 2 when the run could not start.
/* global document */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const ORCH = path.join(REPO, 'plugin', 'scripts', 'orchestrator');
const CQ = path.join(ORCH, 'ravenseat.mjs');
const BOARD = path.join(ORCH, 'queue-board.mjs');

// ---- Arguments ----
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const OPT = {
  only: value('--only'),
  stills: !flag('--no-stills'),
  flows: !flag('--no-flows'),
  keep: flag('--keep'),
  headed: flag('--headed'),
};

// ---- Small helpers ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const pad = (n, w = 2) => String(n).padStart(w, '0');

/** The next run folder: runs/<YYYY-MM-DD>_r<NN>/, NN one more than the highest of that day. */
function makeRunDir() {
  const runs = path.join(HERE, 'runs');
  fs.mkdirSync(runs, { recursive: true });
  const d = new Date();
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const nums = fs
    .readdirSync(runs)
    .map((f) => new RegExp(`^${day}_r(\\d+)$`).exec(f))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  const dir = path.join(runs, `${day}_r${pad(Math.max(0, ...nums) + 1)}`);
  fs.mkdirSync(dir);
  return dir;
}

/** A free port on 127.0.0.1 (asked from the OS, then released for the board). */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/**
 * The env for the seed, setup and the board: no QUEUE_* key from the caller (QUEUE_CONFIG, QUEUE_FOLDER and
 * QUEUE_TIME_LOG win over QUEUE_ROOT in queueConfig.js, so one of them would send the demo data into a real queue),
 * then QUEUE_ROOT on the temp project, and no update checks or other nonessential traffic from the children.
 */
function cleanEnv(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^QUEUE_/i.test(k)));
  return { ...env, QUEUE_ROOT: root, DISABLE_UPDATES: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
}

/** Runs a node script to the end; its output goes to `log`. Throws on a non-zero exit. */
function runNode(args, { cwd, env, log, what }) {
  const r = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 300000, windowsHide: true });
  fs.appendFileSync(log, `$ ${what}\n${r.stdout ?? ''}${r.stderr ?? ''}\n`);
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status}); see ${log}`);
}

const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

/** The run cannot start: one line on stderr, exit 2. */
function stop(line) {
  console.error(line);
  process.exit(2);
}

/** Installs this folder's package.json (the pinned Playwright; its package downloads no browser) into this folder. */
function installPlaywright() {
  console.log(`Playwright is missing: installing it into ${HERE} (npm install, no browser download) …`);
  // One fixed string through the shell: npm is npm.cmd on Windows, which node starts only that way.
  const r = spawnSync('npm install --no-package-lock --no-audit --no-fund', {
    cwd: HERE,
    shell: true,
    encoding: 'utf8',
    timeout: 300000,
    windowsHide: true,
  });
  if (r.status === 0) return;
  const why = r.error ? r.error.message : `npm exit ${r.status}: ${firstLine(r.stderr) || firstLine(r.stdout) || 'no output'}`;
  stop(`Playwright could not be installed into ${HERE} (${why}). Run again, or set BOARD_QA_PLAYWRIGHT to an installed Playwright.`);
}

/** Playwright's chromium; a missing package is installed once first. BOARD_QA_PLAYWRIGHT is never installed or replaced. */
async function loadChromium() {
  const from = process.env.BOARD_QA_PLAYWRIGHT;
  const load = async () => {
    const mod = await import(from ? pathToFileURL(path.join(from, 'index.mjs')).href : 'playwright');
    const found = mod.chromium ?? mod.default?.chromium;
    if (!found) throw new Error('the package has no chromium');
    return found;
  };
  try {
    return await load();
  } catch (e) {
    if (from) stop(`Playwright could not be loaded from BOARD_QA_PLAYWRIGHT=${from}: ${firstLine(e.message)}`);
    if (e.code !== 'ERR_MODULE_NOT_FOUND') stop(`Playwright could not be loaded: ${firstLine(e.message)}`);
  }
  installPlaywright();
  try {
    return await load();
  } catch (e) {
    return stop(`Playwright could not be loaded after the install: ${firstLine(e.message)}`);
  }
}

async function launch(chromium) {
  const channels = process.env.BOARD_QA_CHANNEL ? [process.env.BOARD_QA_CHANNEL] : ['msedge', 'chrome'];
  const tried = [];
  for (const channel of channels) {
    try {
      return { browser: await chromium.launch({ channel, headless: !OPT.headed }), channel };
    } catch (e) {
      tried.push(`${channel}: ${String(e.message).split('\n')[0]}`);
    }
  }
  throw new Error(`no installed browser could start (${tried.join('; ')}). Install Edge or Chrome, or set BOARD_QA_CHANNEL.`);
}

// ---- The board's readiness: the status left "Fetching" and the board (or the Plans room) has content ----
function boardReady() {
  const s = document.getElementById('status');
  const b = document.getElementById('board');
  const plans = document.getElementById('plans-room');
  if (!s || /Fetching/.test(s.textContent)) return false;
  return (b && !b.hidden && b.childElementCount > 0) || (plans && !plans.hidden && plans.childElementCount > 0);
}

/**
 * BOARD_QA_IGNORE=<regular expression>: errors that match are noted in katalog.json (`ignored`) but fail nothing, for a
 * known bug that already has a task, so the rest of a flow still runs. Unset: every error fails its step.
 */
const IGNORE = process.env.BOARD_QA_IGNORE ? new RegExp(process.env.BOARD_QA_IGNORE) : null;

/** Watches one page for console errors and page errors; take() returns what came since the last take(). */
function crashGuard(page) {
  let errors = [];
  const add = (text) => {
    if (IGNORE?.test(text)) katalog.ignored.push(text);
    else errors.push(text);
  };
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // The source: a failed resource names no URL in its text. Only the path, so no host or port lands in the notes.
    let where = '';
    try {
      const loc = m.location();
      if (loc?.url) where = ` (at ${new URL(loc.url).pathname}${loc.lineNumber ? `:${loc.lineNumber}` : ''})`;
    } catch {
      /* no location */
    }
    // The browser asks for /favicon.ico on its own on the first page; the board serves none. Not a board error.
    if (where.startsWith(' (at /favicon.ico')) return;
    add(`console.error: ${m.text().slice(0, 400)}${where}`);
  });
  page.on('pageerror', (e) => add(`page error: ${String(e.stack || e.message).slice(0, 600)}`));
  return {
    take() {
      const e = errors;
      errors = [];
      return e;
    },
  };
}

// ---- The run ----
// Playwright first: a missing Playwright exits at once, before a run folder or a temp project exists to leak.
const chromium = await loadChromium();
const runDir = makeRunDir();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-board-qa-'));
const project = path.join(temp, 'project');
const keyFile = path.join(temp, 'board-link.txt');
const setupLog = path.join(runDir, 'setup.log');
const katalog = {
  run: path.basename(runDir),
  started: new Date().toISOString(),
  finished: null,
  browser: null,
  repo: REPO,
  stills: [],
  flows: [],
  // Errors that matched BOARD_QA_IGNORE: kept here so an ignored error is still on record.
  ignore: IGNORE?.source ?? null,
  ignored: [],
};
let board = null;
let browser = null;
let cleanupPromise = null;

/**
 * One shutdown for every path. Memoised: a second Ctrl+C while the browser is still closing awaits the same run, so
 * board.kill and the temp removal still happen before the exit (a "cleaned" flag returned at once and exited early).
 */
function cleanup() {
  cleanupPromise ??= doCleanup();
  return cleanupPromise;
}

async function doCleanup() {
  try {
    // A browser that does not close within 10 s must not keep the run open.
    if (browser) await Promise.race([browser.close(), sleep(10000)]);
  } catch {
    /* the browser is gone already */
  }
  // Only the board this script started, by its own child handle.
  if (board && board.exitCode === null) board.kill();
  if (OPT.keep) console.log(`Kept the temp project: ${project}`);
  else {
    for (let i = 0; i < 10 && fs.existsSync(temp); i++) {
      try {
        fs.rmSync(temp, { recursive: true, force: true });
      } catch {
        await sleep(500);
      }
    }
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanup();
    process.exit(130);
  });
}

/** Seeds the demo project, runs setup, turns the Timeline tab on, starts the board and returns the link with the key. */
async function startBoard() {
  const env = cleanEnv(project);
  console.log('Seeding the demo project …');
  runNode([path.join(HERE, 'seed-demo.mjs'), REPO, project], { cwd: HERE, env, log: setupLog, what: 'seed-demo.mjs' });
  runNode([CQ, 'setup', '--settings'], { cwd: project, env, log: setupLog, what: 'ravenseat setup --settings' });
  const cfgFile = path.join(project, 'queue.config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  // Every tab on: the Timeline tab (board.timeline) and the Cloud module (features.cloud) are off by default.
  cfg.board = { ...cfg.board, timeline: true };
  cfg.features = { ...cfg.features, cloud: true };
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));

  const port = await freePort();
  const out = fs.openSync(path.join(runDir, 'board.log'), 'a');
  board = spawn(process.execPath, [BOARD, '--port', String(port), '--key-file', keyFile], {
    cwd: project,
    env,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  // The board holds its own handle to the log now; ours would stay open until the run ends.
  fs.closeSync(out);
  console.log(`Starting the board on port ${port} …`);
  for (let i = 0; i < 120; i++) {
    if (board.exitCode !== null) throw new Error(`the board stopped at the start (exit ${board.exitCode}); see board.log`);
    const link = fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '';
    if (link.includes('#key=')) return link;
    await sleep(250);
  }
  throw new Error('the board wrote no link within 30 s; see board.log');
}

/** Opens a fresh page on the board in its own context (theme and viewport), with the crash guard on. */
async function openBoard(link, { theme = 'light', width = 1440, height = 900, trace = false, started = () => {} } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme,
    locale: 'en-US',
    deviceScaleFactor: 1,
  });
  started({ context }); // the caller can write the trace and close it, also when the page never gets ready
  // A step that waits on a missing element fails after 10 s, not Playwright's 30 s.
  context.setDefaultTimeout(10000);
  if (trace) await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
  const page = await context.newPage();
  const guard = crashGuard(page);
  await page.goto(link);
  await page.waitForFunction(boardReady, null, { timeout: 20000 });
  await sleep(500);
  return { context, page, guard };
}

/** Waits for the board to settle after a click: readiness again (best effort) and a short pause for the drawing. */
async function settle(page, ms = 500) {
  try {
    await page.waitForFunction(boardReady, null, { timeout: 5000 });
  } catch {
    /* a dialog or a view without the board content: the pause below still lets it draw */
  }
  await sleep(ms);
}

const shotOpts = (file) => ({ path: path.join(runDir, file), type: 'jpeg', quality: 80 });

// ---- Layer 1: stills ----
async function layer1(link) {
  const surfaces = JSON.parse(fs.readFileSync(path.join(HERE, 'surfaces.json'), 'utf8'));
  for (const v of surfaces.variants) {
    const { context, page, guard } = await openBoard(link, v);
    // Errors while the board loaded are a finding too: their own entry, never dropped.
    const boot = guard.take();
    if (boot.length) {
      katalog.stills.push({ name: `${v.id}_load`, tab: null, variant: v.id, file: null, errors: boot, skipped: null, ok: false });
      console.log(`  load ${v.id}: FAILED (${boot[0]})`);
    }
    for (const tab of surfaces.tabs) {
      const entry = { name: `${v.id}_${tab.id}`, tab: tab.id, variant: v.id, file: null, errors: [], skipped: null, ok: true };
      try {
        for (const sel of tab.click) {
          const loc = page.locator(sel);
          if (!(await loc.isVisible())) {
            entry.skipped = `${sel} is not visible at this variant`;
            break;
          }
          await loc.click();
          await settle(page, 200);
        }
        if (entry.skipped && tab.optional) {
          katalog.stills.push(entry);
          console.log(`  still ${entry.name}: skipped (${entry.skipped})`);
          continue;
        }
        if (entry.skipped) entry.errors.push(`required tab not reachable: ${entry.skipped}`);
        await settle(page, 700);
        entry.file = `L1_${v.id}_${tab.id}.jpg`;
        await page.screenshot(shotOpts(entry.file));
      } catch (e) {
        entry.errors.push(`step failed: ${String(e.message).split('\n')[0]}`);
      }
      entry.errors.push(...guard.take());
      entry.ok = entry.errors.length === 0;
      katalog.stills.push(entry);
      console.log(`  still ${entry.name}: ${entry.ok ? 'ok' : `FAILED (${entry.errors[0]})`}`);
    }
    await context.close();
  }
}

// ---- Layer 2: flows ----
/** The flow files in flows/, each exporting a list of { name, tab, why, theme?, width?, height?, run(q) }. */
async function loadFlows() {
  const dir = path.join(HERE, 'flows');
  const flows = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mjs')).sort()) {
    const mod = await import(pathToFileURL(path.join(dir, f)).href);
    for (const fl of mod.default ?? []) flows.push({ ...fl, file: f });
  }
  return OPT.only ? flows.filter((fl) => fl.name.includes(OPT.only)) : flows;
}

/** The helper a flow gets: the page, step() that shoots and checks every step, and a few assertions. */
function flowApi(flow, page, guard, entry) {
  let n = 0;
  const fail = (msg) => {
    throw new Error(msg);
  };
  const q = {
    page,
    /** One user step: does `action`, waits for the board to settle, takes a picture, then fails on any error. */
    async step(label, action) {
      n += 1;
      const step = { label, file: `L2_${slug(flow.name)}_${pad(n)}_${slug(label)}.jpg`, ok: true, errors: [] };
      entry.steps.push(step);
      let thrown = null;
      try {
        await action?.();
        await settle(page, 400);
      } catch (e) {
        thrown = e;
      }
      try {
        await page.screenshot(shotOpts(step.file));
      } catch (e) {
        step.errors.push(`no picture: ${String(e.message).split('\n')[0]}`);
      }
      if (thrown) step.errors.push(`step failed: ${String(thrown.message).split('\n')[0]}`);
      step.errors.push(...guard.take());
      step.ok = step.errors.length === 0;
      console.log(`    ${pad(n)} ${label}: ${step.ok ? 'ok' : `FAILED (${step.errors[0]})`}`);
      if (!step.ok) fail(`step "${label}": ${step.errors[0]}`);
    },
    /** Clicks a tab from surfaces.json by its id (the room tab first for the Queue views). */
    async openTab(id) {
      const tabs = JSON.parse(fs.readFileSync(path.join(HERE, 'surfaces.json'), 'utf8')).tabs;
      const tab = tabs.find((t) => t.id === id) ?? fail(`unknown tab ${id}`);
      for (const sel of tab.click) {
        await page.locator(sel).click();
        await settle(page, 200);
      }
    },
    /** Asserts that a locator (or a selector) is visible within `ms`. */
    async expectVisible(target, what = String(target), ms = 5000) {
      const loc = typeof target === 'string' ? page.locator(target) : target;
      try {
        // The first VISIBLE match: a text can also stand in a hidden tooltip or a closed section.
        await loc.filter({ visible: true }).first().waitFor({ state: 'visible', timeout: ms });
      } catch {
        fail(`expected visible: ${what}`);
      }
      entry.assertions.push(`visible: ${what}`);
    },
    /** Asserts that no match of a locator (or a selector) is visible within `ms`. */
    async expectHidden(target, what = String(target), ms = 5000) {
      const loc = typeof target === 'string' ? page.locator(target) : target;
      const end = Date.now() + ms;
      while ((await loc.filter({ visible: true }).count()) > 0) {
        if (Date.now() > end) fail(`expected hidden: ${what}`);
        await sleep(200);
      }
      entry.assertions.push(`hidden: ${what}`);
    },
    /** Asserts that the page (or `within`) shows `text` within `ms`. */
    async expectText(text, within = 'body', ms = 5000) {
      await q.expectVisible(page.locator(within).getByText(text, { exact: false }), `text "${text}"`, ms);
    },
    /** Asserts a condition the flow computed itself. */
    check(ok, what) {
      if (!ok) fail(`check failed: ${what}`);
      entry.assertions.push(`check: ${what}`);
    },
    sleep,
  };
  return q;
}

async function layer2(link) {
  const flows = await loadFlows();
  for (const flow of flows) {
    const entry = { name: flow.name, tab: flow.tab ?? null, file: flow.file, why: flow.why ?? '', ok: true, steps: [], assertions: [], error: null, trace: null };
    katalog.flows.push(entry);
    console.log(`  flow ${flow.name} (${flow.file})`);
    let opened = null;
    try {
      opened = await openBoard(link, { theme: flow.theme, width: flow.width, height: flow.height, trace: true, started: (x) => { opened = x; } });
      const q = flowApi(flow, opened.page, opened.guard, entry);
      await flow.run(q);
      // An error after the last step (from the closing assertions) fails the flow too.
      const late = opened.guard.take();
      if (late.length) throw new Error(`error after the last step: ${late[0]}`);
      if (!entry.assertions.length) throw new Error('the flow made no assertion');
    } catch (e) {
      entry.ok = false;
      entry.error = String(e.message).split('\n')[0];
      if (!entry.steps.some((s) => !s.ok)) console.log(`    FAILED: ${entry.error}`);
    }
    if (opened) {
      try {
        if (entry.ok) await opened.context.tracing.stop();
        else {
          entry.trace = `trace_${slug(flow.name)}.zip`;
          await opened.context.tracing.stop({ path: path.join(runDir, entry.trace) });
        }
      } catch {
        /* the trace is best effort */
      }
      await opened.context.close();
    }
  }
}

// ---- The notes: a summary for the reviewer, with room for findings ----
function writeNotes() {
  const stills = katalog.stills;
  const flows = katalog.flows;
  const badStills = stills.filter((s) => !s.ok);
  const badFlows = flows.filter((f) => !f.ok);
  const lines = [
    `# Board QA ${katalog.run}`,
    '',
    `Started ${katalog.started}, finished ${katalog.finished}. Browser: ${katalog.browser ?? 'none'}.`,
    '',
    `- Stills: ${stills.filter((s) => s.ok && !s.skipped).length} ok, ${badStills.length} failed, ${stills.filter((s) => s.skipped && s.ok).length} skipped`,
    `- Flows: ${flows.filter((f) => f.ok).length} ok, ${badFlows.length} failed, ${flows.reduce((n, f) => n + f.steps.length, 0)} steps`,
    '',
  ];
  if (katalog.fatal) lines.push(`**The run stopped early:** ${katalog.fatal}`, '');
  if (badStills.length) {
    lines.push('## Stills with errors', '');
    for (const s of badStills) lines.push(`- ${s.file ?? s.name}: ${s.errors.join(' | ')}`);
    lines.push('');
  }
  if (badFlows.length) {
    lines.push('## Failed flows', '');
    for (const f of badFlows) {
      const last = f.steps.filter((s) => !s.ok).at(-1);
      lines.push(`- ${f.name} (${f.file}): ${f.error}${last ? ` (picture ${last.file})` : ''}${f.trace ? `, trace ${f.trace}` : ''}`);
    }
    lines.push('');
  }
  if (katalog.ignored.length) {
    lines.push(`## Ignored errors (BOARD_QA_IGNORE ${katalog.ignore})`, '');
    for (const e of [...new Set(katalog.ignored)]) lines.push(`- ${e.slice(0, 200)}`);
    lines.push('');
  }
  const skipped = stills.filter((s) => s.skipped && s.ok);
  if (skipped.length) {
    lines.push('## Skipped (optional tab hidden)', '');
    for (const s of skipped) lines.push(`- ${s.name}: ${s.skipped}`);
    lines.push('');
  }
  lines.push('## Findings (reviewer)', '', 'Look at the pictures and katalog.json; write findings here. Findings go to the queue as ordinary tasks.', '');
  fs.writeFileSync(path.join(runDir, 'notater.md'), lines.join('\n'));
}

let code = 0;
try {
  const link = await startBoard();
  const started = await launch(chromium);
  browser = started.browser;
  katalog.browser = `${started.channel} ${browser.version()}`;
  console.log(`Browser: ${katalog.browser}`);
  if (OPT.stills) {
    console.log('Layer 1: stills');
    await layer1(link);
  }
  if (OPT.flows) {
    console.log('Layer 2: flows');
    await layer2(link);
  }
  if (katalog.stills.some((s) => !s.ok) || katalog.flows.some((f) => !f.ok)) code = 1;
} catch (e) {
  katalog.fatal = String(e.message).split('\n')[0];
  console.error(`Board QA stopped: ${katalog.fatal}`);
  code = 2;
} finally {
  katalog.finished = new Date().toISOString();
  fs.writeFileSync(path.join(runDir, 'katalog.json'), JSON.stringify(katalog, null, 2));
  writeNotes();
  await cleanup();
}
console.log(`Run folder: ${runDir}${code ? ` (${code === 1 ? 'failures, see notater.md' : 'stopped early'})` : ''}`);
process.exit(code);
