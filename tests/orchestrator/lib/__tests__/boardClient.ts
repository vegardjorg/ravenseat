// =============================================================
// boardClient.ts: test helper (not a test) for the board's client scripts in queue-board/.
//
// The board itself is classic scripts in queue-board/board/ that share the page's global scope (see docs/board.md).
// The tests run the client with an indirect eval in jsdom, and a strict eval keeps its top-level names to itself, so
// the board's scripts are joined into one text (in the order index.html loads them) and evaluated once, which gives
// them one shared scope, as in the browser.
// =============================================================
import { readFileSync } from 'fs';
import { join } from 'path';

export const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

/** The board's own scripts as paths under queue-board/ ('board/core.js', ...), in the order index.html loads them. */
export function boardScripts(): string[] {
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  // [A-Za-z]: board/lazyParts.js (BOARD-LAZY-LOAD-1) has a capital letter.
  return [...html.matchAll(/<script src="\/(board\/[A-Za-z]+\.js)" defer><\/script>/g)].map((m) => m[1]);
}

/** All of the board's scripts joined in load order (one text, for one indirect eval or a text check). */
export function boardSource(): string {
  return boardScripts()
    .map((f) => readFileSync(join(CLIENT, f), 'utf8'))
    .join('\n');
}

/**
 * The source of one client script for the indirect eval: a path under queue-board/ ('a11y.js', '../lib/queueGraph.js'),
 * or 'board/' for all of the board's own scripts as one text.
 */
export function clientSource(f: string): string {
  return f === 'board/' ? boardSource() : readFileSync(join(CLIENT, f), 'utf8');
}

// -------------------------------------------------------------
// Mounting the board in jsdom (JSDOM-MERGE-1). The board UI suites (boardUi*.test.ts) hold blocks that were separate
// files; each block calls resetBoardWindow() first, then mounts its own board with mountBoard() as its file did.
// -------------------------------------------------------------

/** The scripts the board files evaluated before the board's own, in this order, then 'board/'. */
export const BOARD_SCRIPTS = ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', 'board/'];

/** The standard steps of a mount; skip leaves out the ones a file never had. */
export type BoardStep = 'key' | 'clearStorage' | 'css' | 'matchMedia' | 'scrollIntoView' | 'setInterval';

/**
 * Mounts the board the way the board files' beforeAll did: the page from index.html, the key in sessionStorage, an
 * empty localStorage, the stubs jsdom lacks (CSS.escape, matchMedia, scrollIntoView, no polling interval), a fetch that
 * answers /api/state from state() ("unchanged" for the same version, as the server does) when state is given, then the
 * scripts by indirect eval (the global scope, as in the browser). before runs after the stubs and before the scripts,
 * for a file's own fetch, stubs or stored values. Synchronous unless before is async (then await it), so the first
 * draw happens in the same turn as in the files; no flush, the caller waits for what it needs.
 */
export function mountBoard(o: { state?: () => { version: string }; scripts?: string[]; skip?: BoardStep[]; before?: () => unknown } = {}): void | Promise<void> {
  const skip = new Set(o.skip ?? []);
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  if (!skip.has('key')) sessionStorage.setItem('queue-board-key', 'testKey');
  if (!skip.has('clearStorage')) localStorage.clear();
  const w = window as any;
  if (!skip.has('css')) w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  if (!skip.has('matchMedia')) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  if (!skip.has('scrollIntoView')) w.HTMLElement.prototype.scrollIntoView = function () {};
  if (!skip.has('setInterval')) w.setInterval = () => 0;
  const state = o.state;
  if (state)
    w.fetch = async (filePath: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        filePath.startsWith('/api/state')
          ? filePath.includes(`version=${state().version}`)
            ? { version: state().version, unchanged: true }
            : state()
          : {},
    });
  const run = () => {
    for (const f of o.scripts ?? BOARD_SCRIPTS) (0, eval)(clientSource(f));
  };
  const ran = o.before?.();
  if (ran instanceof Promise) return ran.then(run);
  run();
}

// One jsdom window for many blocks. resetBoardWindow() puts the window back as the first block found it: the page and
// the <html> attributes, both storages, the address, the globals (new ones removed, changed ones set back), new own
// properties on document, <html> and navigator, and the prototypes tests patch. It also removes the listeners on
// window, document and <html> and the timers an earlier block left, so an old board's handlers and timers never act
// on a new page (they did nothing after their file ended when each block was its own file).

type Snapshot = {
  globals: Map<string, unknown>;
  own: Map<object, Set<string>>;
  protos: Map<object, Map<string, PropertyDescriptor>>;
  html: string;
  attrs: [string, string][];
  href: string;
};
let base: Snapshot | null = null;
const listeners: [EventTarget, string, unknown, unknown][] = [];
const timers = new Set<unknown>();
const frames = new Set<number>();
/** vitest's own globals stay. */
const RUNNER_GLOBAL = /^__(vitest|VITEST|vite)/;

const protos = (): object[] => {
  const w = window as any;
  return ['EventTarget', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Storage', 'Document', 'HTMLInputElement', 'HTMLDialogElement', 'HTMLDetailsElement']
    .map((n) => w[n]?.prototype)
    .filter(Boolean);
};
const ownTargets = (): object[] => [document, document.documentElement, navigator];
const read = (k: string): [boolean, unknown] => {
  try {
    return [true, (globalThis as any)[k]];
  } catch {
    return [false, undefined];
  }
};

function snapshot(): Snapshot {
  const globals = new Map<string, unknown>();
  for (const k of Object.getOwnPropertyNames(globalThis)) {
    const [ok, v] = read(k);
    if (ok) globals.set(k, v);
  }
  const own = new Map(ownTargets().map((t) => [t, new Set(Object.getOwnPropertyNames(t))] as [object, Set<string>]));
  const descs = new Map<object, Map<string, PropertyDescriptor>>();
  for (const p of protos()) descs.set(p, new Map(Object.entries(Object.getOwnPropertyDescriptors(p))));
  const attrs = [...document.documentElement.attributes].map((a) => [a.name, a.value] as [string, string]);
  return { globals, own, protos: descs, html: document.documentElement.innerHTML, attrs, href: location.href };
}

/** Records what the next block must undo: listeners on window, document and <html>, timers and animation frames. */
function track(): void {
  const g = globalThis as any;
  for (const t of [g, document, document.documentElement]) {
    const add = t.addEventListener;
    t.addEventListener = function (type: string, fn: unknown, opt?: unknown) {
      listeners.push([t, type, fn, opt]);
      return add.call(t, type, fn, opt);
    };
  }
  const later = g.setTimeout;
  g.setTimeout = (fn: unknown, ms?: number, ...a: unknown[]) => {
    const id = later(
      typeof fn === 'function'
        ? (...x: unknown[]) => {
            timers.delete(id);
            return (fn as (...y: unknown[]) => unknown)(...x);
          }
        : fn,
      ms,
      ...a,
    );
    timers.add(id);
    return id;
  };
  const every = g.setInterval;
  g.setInterval = (...a: unknown[]) => {
    const id = every(...a);
    timers.add(id);
    return id;
  };
  const frame = g.requestAnimationFrame;
  if (typeof frame === 'function')
    g.requestAnimationFrame = (fn: FrameRequestCallback) => {
      const id = frame((t: number) => {
        frames.delete(id);
        fn(t);
      });
      frames.add(id);
      return id;
    };
}

export function resetBoardWindow(): void {
  const g = globalThis as any;
  if (!base) base = snapshot();
  for (const [t, type, fn, opt] of listeners.splice(0)) (t as any).removeEventListener(type, fn, opt);
  const stop = (name: string, id: unknown) => (base!.globals.get(name) as ((x: unknown) => void) | undefined)?.(id);
  for (const id of timers) stop('clearTimeout', id), stop('clearInterval', id);
  timers.clear();
  for (const id of frames) stop('cancelAnimationFrame', id);
  frames.clear();
  // Reflect, not delete or =: a name that is not configurable or not writable is left as it is, without a throw.
  for (const k of Object.getOwnPropertyNames(globalThis))
    if (!base.globals.has(k) && !RUNNER_GLOBAL.test(k)) Reflect.deleteProperty(g, k);
  for (const [k, v] of base.globals) {
    if (RUNNER_GLOBAL.test(k)) continue;
    const [ok, now] = read(k);
    if (!ok || Object.is(now, v)) continue;
    if (!Reflect.set(g, k, v) || !Object.is(read(k)[1], v)) Reflect.defineProperty(g, k, { value: v, writable: true, configurable: true });
  }
  for (const [t, names] of base.own) for (const k of Object.getOwnPropertyNames(t)) if (!names.has(k)) Reflect.deleteProperty(t, k);
  for (const [p, descs] of base.protos) {
    for (const k of Object.getOwnPropertyNames(p)) if (!descs.has(k)) Reflect.deleteProperty(p, k);
    for (const [k, d] of descs) {
      const now = Object.getOwnPropertyDescriptor(p, k);
      if (!now || now.value !== d.value || now.get !== d.get || now.set !== d.set) Reflect.defineProperty(p, k, d);
    }
  }
  const root = document.documentElement;
  root.innerHTML = base.html;
  for (const a of [...root.attributes]) root.removeAttribute(a.name);
  for (const [n, v] of base.attrs) root.setAttribute(n, v);
  history.replaceState(null, '', base.href);
  localStorage.clear();
  sessionStorage.clear();
  track();
}
