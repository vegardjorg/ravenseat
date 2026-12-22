// Takes board screenshots with headless Edge over the DevTools protocol (no npm packages; Node 22+ has WebSocket).
// Copied from demo/tools/shoot.mjs into tools/board-qa (BOARD-QA-PW-1). The no-install tool for quick stills of your own
// board; qa.mjs (Playwright) is the full QA run with flows. Added here: a crash guard and waiting for the data.
// Usage: node shoot.mjs <key-file | board-url-with-key> <out-dir>   (the plan, a JSON list of shots, on stdin)
// Window size: env WIDTH (default 1440) and HEIGHT (default 900), or per shot "width"/"height" in the plan, so one
// run (one Edge) can shoot several widths. A per-shot size stays until a later shot sets another.
// Browser: env BOARD_QA_BROWSER (a path), else Edge, else Chrome, at their usual Windows paths.
// Crash guard: a console error or an uncaught page error during a shot is printed as "CRASH <shot>: <text>" and the
// run ends with exit code 1; the shot is still saved. Waiting: each shot waits until the board has drawn its data.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const [LINK, OUT] = process.argv.slice(2);
// A command line shows in the process list, so the link with the key can come from the board's --key-file instead.
const URL_ = /^https?:\/\//i.test(LINK ?? '') ? LINK : fs.readFileSync(LINK, 'utf8').trim();
fs.mkdirSync(OUT, { recursive: true });
// The plan is read before Edge starts, so a bad plan never leaves a browser behind (BOM stripped for PowerShell pipes).
const plan = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
const BROWSERS = [
  process.env.BOARD_QA_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].filter(Boolean);
const EDGE = BROWSERS.find((b) => fs.existsSync(b));
if (!EDGE) {
  console.error(`shoot.mjs: no browser found. Set BOARD_QA_BROWSER to the path of msedge.exe or chrome.exe.`);
  process.exit(1);
}
const EXE = path.basename(EDGE);
/** A free port on 127.0.0.1 (asked from the OS, then released for the browser); a random one could be taken. */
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
const PORT = await freePort();
// SHOT_PREFIX lets an agent tag its profile (for example edge-b7-); the cleanup below kills by this profile path.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), process.env.SHOT_PREFIX || 'edge-shot-'));
const edge = spawn(EDGE, ['--headless=new', '--lang=en-US', '--accept-lang=en-US', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The process sweep. The browser name and the profile leaf reach PowerShell as environment variables, never as text
// inside the -Command script, so a quote in BOARD_QA_BROWSER or SHOT_PREFIX cannot change the script. The leaf is
// matched literally ([WildcardPattern]::Escape), so a * or [ in the prefix cannot widen it to other browsers.
const SWEEP = "Get-CimInstance -ClassName Win32_Process | Where-Object { $_.Name -eq $env:SHOT_SWEEP_EXE -and $_.CommandLine -like ('*' + [WildcardPattern]::Escape($env:SHOT_SWEEP_LEAF) + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";

// Shutdown runs on every exit path (done, error, Ctrl+C, watchdog). edge.kill() alone only stops the main
// process on Windows; renderers and GPU helpers stay behind (that leaked ~10 GB once). So: ask the browser to
// close over DevTools, then kill every browser process whose command line names this profile, then drop the profile.
// Memoised: a second Ctrl+C while the browser is closing awaits the same run instead of exiting before the sweep.
let ws;
let cleanupPromise = null;
function cleanup() {
  cleanupPromise ??= doCleanup();
  return cleanupPromise;
}
async function doCleanup() {
  try { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); await sleep(800); } } catch { /* best effort */ }
  try { ws?.close(); } catch { /* best effort */ }
  try { edge.kill(); } catch { /* best effort */ }
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SWEEP], {
      stdio: 'ignore', timeout: 30000, windowsHide: true,
      env: { ...process.env, SHOT_SWEEP_EXE: EXE, SHOT_SWEEP_LEAF: path.basename(profile) },
    });
  } catch { /* best effort */ }
  // Edge holds file locks for a moment after it dies, so the profile removal retries for up to ~10 s.
  for (let i = 0; i < 20 && fs.existsSync(profile); i++) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ } if (fs.existsSync(profile)) await sleep(500); }
}
const watchdog = setTimeout(async () => { console.log('shoot.mjs: watchdog hit, shutting Edge down'); await cleanup(); process.exit(2); }, Number(process.env.SHOT_TIMEOUT_MS || 600000));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, async () => { await cleanup(); process.exit(130); });
process.on('uncaughtException', async (e) => { console.error(e); await cleanup(); process.exit(1); });
process.on('unhandledRejection', async (e) => { console.error(e); await cleanup(); process.exit(1); });

// Everything that talks to Edge runs inside try/finally, so any error still ends in cleanup().
try {
let targets;
for (let i = 0; i < 50 && !targets; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(200); }
}
const page = targets?.find((t) => t.type === 'page');
if (!page) throw new Error(`the browser gave no page on port ${PORT} within 10 s`);
ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
// Each pending call holds { resolve, reject }; an error or a close of the socket rejects them all, so a browser that
// dies mid-run ends the run (into cleanup) instead of leaving an await that never settles.
const pending = new Map();
let wsGone = null;
const failAll = (why) => {
  wsGone ??= new Error(`DevTools connection ${why}`);
  for (const p of pending.values()) p.reject(wsGone);
  pending.clear();
};
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', () => reject(new Error('DevTools connection failed to open')));
  ws.addEventListener('close', () => reject(new Error('DevTools connection closed before it opened')));
});
ws.addEventListener('error', () => failAll('error'));
ws.addEventListener('close', () => failAll('closed'));
// The crash guard: what went wrong since the last report (console errors and uncaught page errors).
let crashes = [];
// The browser asks for /favicon.ico on its own on the first page; the board serves none, so the 404 is not a board
// error. The same filter as qa.mjs (its console handler); here the 404 arrives as a Log entry with the url.
function isFaviconMiss(entry) {
  try { return new URL(entry?.url ?? '').pathname === '/favicon.ico'; } catch { return false; }
}
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id).resolve(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') crashes.push(`page error: ${m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text}`);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
    crashes.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !isFaviconMiss(m.params.entry)) crashes.push(`log: ${m.params.entry.text}`);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  if (wsGone) return reject(wsGone);
  const n = ++id;
  pending.set(n, { resolve, reject });
  try { ws.send(JSON.stringify({ id: n, method, params })); } catch (e) { pending.delete(n); reject(e); }
});
const js = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
/** Waits (at most WAIT_MS, default 15 s) until the board has drawn its data: the status left "Fetching" and the board has content. */
const READY = `(() => { const s = document.getElementById('status'); const b = document.getElementById('board');
  const plans = document.getElementById('plans-room');
  return !!s && !/Fetching/.test(s.textContent) && ((b && b.childElementCount > 0) || (plans && !plans.hidden && plans.childElementCount > 0)); })()`;
async function waitForData() {
  const end = Date.now() + Number(process.env.WAIT_MS || 15000);
  while (Date.now() < end) { if (await js(READY)) return true; await sleep(250); }
  return false;
}

// Clicks the first visible button/link/element whose own text starts with `text`.
const click = (text, sel = 'button,[role=tab],a,[role=button]') => js(`(() => {
  const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.offsetParent && e.textContent.trim().startsWith(${JSON.stringify(text)}));
  if (!els.length) return 'MISSING ${text.replace(/'/g, '')}';
  els[0].click(); return 'ok';
})()`);

let W = Number(process.env.WIDTH || 1440);
let H = Number(process.env.HEIGHT || 900);
const setSize = () => send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: Number(process.env.SCALE || 2), mobile: false });
await setSize();
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setLocaleOverride', { locale: 'en-US' });
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: process.env.SCHEME || 'dark' }] });
await send('Page.enable');
await send('Page.navigate', { url: URL_ });
await sleep(500);
if (!(await waitForData())) console.log('shoot.mjs: the board did not show its data in time; shooting anyway');

let crashed = 0;
// Crashes are cleared only after they are reported: errors while the board loaded count for the first shot, errors
// between two shots for the next one, and errors after the last shot get their own line below.
async function shot(name, steps = [], { full = false, width, height } = {}) {
  if ((width && Number(width) !== W) || (height && Number(height) !== H)) {
    W = Number(width || W); H = Number(height || H);
    await setSize();
    await sleep(600); // let the layout settle at the new size
  }
  for (const s of steps) {
    const r = typeof s === 'string' ? await click(s) : await js(s.js);
    if (r && r !== 'ok' && String(r).startsWith('MISSING')) console.log(name, r);
    await sleep(Number(process.env.STEP_MS || 700));
  }
  await waitForData();
  await sleep(800);
  const FMT = process.env.FORMAT || 'png';
  const params0 = FMT === 'jpeg' ? { format: 'jpeg', quality: Number(process.env.QUALITY || 82) } : { format: 'png' };
  const params = process.env.CLIP_H ? { ...params0, clip: { x: 0, y: 0, width: Number(process.env.CLIP_W || W), height: Number(process.env.CLIP_H), scale: 1 } } : params0;
  if (full) {
    const h = await js('Math.min(document.documentElement.scrollHeight, 2400)');
    params.clip = { x: 0, y: 0, width: W, height: h, scale: 1 };
    params.captureBeyondViewport = true;
  }
  const r = await send('Page.captureScreenshot', params);
  fs.writeFileSync(path.join(OUT, name + (FMT === 'jpeg' ? '.jpg' : '.png')), Buffer.from(r.result.data, 'base64'));
  console.log('saved', name);
  for (const c of crashes) console.log(`CRASH ${name}: ${c.slice(0, 300)}`);
  if (crashes.length) crashed++;
  crashes = [];
}

for (const p of plan) await shot(p.name, p.steps, p);
await sleep(300); // a late error from the last shot's steps still lands
if (crashes.length) {
  for (const c of crashes) console.log(`CRASH after the last shot: ${c.slice(0, 300)}`);
  crashed++;
}
if (crashed) {
  console.log(`shoot.mjs: ${crashed} shot(s) had a console or page error`);
  process.exitCode = 1;
}
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  await cleanup();
}
