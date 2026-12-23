// =============================================================
// boardSecurityAudit.test.ts (AU-4): the last security audit on the board.
//   - the server: what GET /api/state says of it (queue-board/data/securityAudit.mjs), from run files in a temp folder
//   - the page: the row security-audit under Suggestions and the section under In place. The real checks.js, longlist.js
//     and securityAudit.js draw through drawChecks on a small stand-in page (class El, as in boardChecksList.test.ts).
// The rule that matters most: a run that is not finished, or cannot be read, never looks finished or clean.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { costOf, securityAuditReader } from '../../../../plugin/scripts/orchestrator/queue-board/data/securityAudit.mjs';
// @ts-expect-error: a plain .mjs module without types
import { stateData } from '../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs';
import { CLIENT } from './boardClient';
// @ts-expect-error: a plain .js module without types
import ledger from '../../../../plugin/scripts/orchestrator/lib/auditLedger.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const made: string[] = [];
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

type Files = { run?: object | string; units?: unknown; findings?: unknown };
/** A data folder with these audit runs. Text is written as it is; `undefined` leaves the file out. */
function folderWith(runs: Record<string, Files> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-audit-'));
  made.push(dir);
  for (const [id, files] of Object.entries(runs)) {
    fs.mkdirSync(path.join(dir, 'audit', id), { recursive: true });
    for (const [name, v] of Object.entries(files)) if (v !== undefined) fs.writeFileSync(path.join(dir, 'audit', id, `${name}.json`), typeof v === 'string' ? v : JSON.stringify(v));
  }
  return dir;
}
const [ONE, TWO] = ['AU-SEC-20261211', 'AU-SEC-20261211-2'];
const run = (id: string, over: object = {}) => ({ id, created: id === ONE ? '2026-12-11T10:02:18Z' : '2026-12-11T10:38:04Z', scope: ['.'], partial_scope: false, prior: null, status: 'open', ...over });
const unit = (n: number, state: string, over: object = {}) => ({ id: `sec:src/p${n}:AUTHZ`, state, files: [`src/p${n}/a.js`], ...over });
const finding = (n: number, over: object = {}) => ({
  fingerprint: `CWE-22:src/p${n}/a.js:f${n}`, unit: `sec:src/p${n}:AUTHZ`, title: `Finding ${n}`, verdict: 'confirmed', severity: 'L', status: 'open', checklist_item: 'SEC-AUTHZ-01',
  exploit: 'the way in', trace: [{ kind: 'sink', file: `src/p${n}/a.js`, line: n }], ...over,
});
const many = (from: number, to: number, state: string, over: object = {}) => Array.from({ length: to - from + 1 }, (_, i) => unit(from + i, state, over));
/** As the last real run: 16 units, 5 done (all carried over), 11 not started, and 5 open findings. */
const PARTIAL = {
  [ONE]: { run: run(ONE), units: many(1, 16, 'finding'), findings: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => finding(n)) },
  [TWO]: {
    run: run(TWO, { prior: ONE, partial_scope: true, scope: ['src/p1', 'src/p2'] }),
    units: [unit(1, 'covered', { carried: true }), ...many(2, 5, 'finding', { carried: true }), ...many(6, 16, 'planned')],
    findings: [finding(1), finding(2, { severity: 'H' }), finding(3, { verdict: 'needs_validation', severity: undefined }), finding(4), finding(5)],
  },
};
const read = (runs?: Record<string, Files>, demo = false) => securityAuditReader()({ folder: folderWith(runs), demo });
/** One finding in src/p1/a.js, then a run that answered its unit after reading `reviewed`; `unread` is in the unit too. */
const after = (reviewed: string[], unread: string[] = []) =>
  read({
    [ONE]: { run: run(ONE), units: [unit(1, 'finding')], findings: [finding(1)] },
    [TWO]: { run: run(TWO, { prior: ONE, excluded: { extensions: [], globs: [], files: [] } }), units: [unit(1, 'covered', { files: [...reviewed, ...unread], reviewed })], findings: [] },
  });

describe('the server: the last security audit', () => {
  it('no audit has been run: no run and no error, never zero findings', () => {
    expect(read()).toEqual({ demo: false, error: null, run: null });
    // Another lens is no security audit.
    expect(read({ 'AU-PERF-20261211': { run: run('AU-PERF-20261211') } }).run).toBeNull();
  });

  it('a partial run says how many units are done, and is not complete', () => {
    const v = read(PARTIAL).run;
    expect(v).toMatchObject({ id: TWO, complete: false, scope: ['src/p1', 'src/p2'], cost: null });
    expect(v.coverage).toMatchObject({ total: 16, done: 5, carried: 5, covered: 1, finding: 4, planned: 11, shallow: 0, blocked: 0, deferred: 0 });
    expect(v.findings).toMatchObject({ open: 5, confirmed: { count: 4 }, needsValidation: { count: 1 } });
    expect(v.findings.confirmed.rows[0]).toEqual({ id: 'CWE-22:src/p2/a.js:f2', title: 'Finding 2', severity: 'H', item: 'SEC-AUTHZ-01', where: 'src/p2/a.js:2', since: 'still_open' });
    expect(JSON.stringify(v)).not.toContain('the way in');
  });

  it('what was not looked at again is not fixed', () => {
    const c = read(PARTIAL).run.changes;
    expect(c).toMatchObject({ from: ONE, counts: { new: 0, still_open: 5, fixed: 0, not_rechecked: 3, dismissed: 0 }, notRechecked: { count: 3 }, fixed: { count: 0 } });
    // Fixed only when the file of the finding was read again. A file in no list of the run is marked, never called fixed.
    expect(after(['src/p1/a.js']).run.changes).toMatchObject({ counts: { fixed: 1, not_rechecked: 0 } });
    expect(after(['src/p1/b.js']).run.changes).toMatchObject({ counts: { fixed: 0, not_rechecked: 1 }, notRechecked: { rows: [{ unlisted: true }] } });
    expect(after(['src/p1/b.js'], ['src/p1/a.js']).run.changes).toMatchObject({ counts: { fixed: 0, not_rechecked: 1 }, notRechecked: { rows: [{ unlisted: false }] } });
  });

  it('a file that another unit lists is in the run; one that no unit lists is named by its own path', () => {
    const second = (units: object[]) =>
      read({
        [ONE]: { run: run(ONE), units: [unit(1, 'finding')], findings: [finding(1, { trace: [{ kind: 'entrypoint', file: 'src/p1/a.js', line: 1 }, { kind: 'sink', file: 'src/p1/z.js', line: 7 }] })] },
        [TWO]: { run: run(TWO, { prior: ONE }), units, findings: [] },
      }).run.changes.notRechecked.rows[0];
    const own = unit(1, 'covered', { files: ['src/p1/z.js'], reviewed: ['src/p1/z.js'] });
    expect(second([own, unit(2, 'covered', { files: ['src/p1/a.js'] })])).toMatchObject({ unlisted: false, where: 'src/p1/z.js:7' });
    expect(second([own])).toMatchObject({ unlisted: true, where: 'src/p1/a.js' });
  });

  it('an open finding that no run since has checked again is still in the changes (run.json unchecked)', () => {
    const runs = (unchecked: unknown) => ({ [ONE]: { run: run(ONE), units: [unit(1, 'planned')], findings: [] }, [TWO]: { run: run(TWO, { prior: ONE, unchecked }), units: [unit(1, 'planned')], findings: [] } });
    const v = read(runs([finding(1)]));
    expect(v.run.changes).toMatchObject({ counts: { not_rechecked: 1, fixed: 0 }, notRechecked: { rows: [{ title: 'Finding 1' }] } });
    expect(JSON.stringify(v)).not.toContain('the way in');
    for (const bad of [{}, [{ fingerprint: 'x' }]]) expect(read(runs(bad))).toMatchObject({ error: `run.json in ${TWO}`, way: 'repair', run: null });
  });

  it('complete only when it was not scoped and every unit is answered; shallow, blocked and deferred are not', () => {
    const one = (units: object[], over: object = {}) => read({ [ONE]: { run: run(ONE, over), units, findings: [] } }).run.complete;
    expect(one([unit(1, 'covered'), unit(2, 'not_applicable'), unit(3, 'out_of_scope'), unit(4, 'finding')])).toBe(true);
    for (const state of ['blocked', 'deferred', 'planned', 'in_progress']) expect(one([unit(1, 'covered'), unit(2, state)]), state).toBe(false);
    expect(one([unit(1, 'covered')], { partial_scope: true })).toBe(false);
    // A run that does not say it was the whole repo is not taken for one, and `status` alone does not make it complete.
    expect(one([unit(1, 'covered')], { partial_scope: undefined })).toBe(false);
    expect(one([unit(1, 'planned')], { status: 'complete' })).toBe(false);
    expect(ledger.coverageOf([unit(1, 'deferred', { shallow: true }), unit(2, 'deferred')])).toMatchObject({ total: 2, done: 0, shallow: 1, deferred: 1 });
    // The command never writes a covered unit that is shallow; a file that has one is not complete.
    expect(one([unit(1, 'covered'), unit(2, 'covered', { shallow: true })])).toBe(false);
  });

  it('a run that left files out with --exclude is never complete, and says which globs', () => {
    const one = (excluded: unknown) => read({ [ONE]: { run: run(ONE, { excluded }), units: [unit(1, 'covered')], findings: [] } });
    expect(one({ extensions: ['.png'], globs: ['src/legacy/**'], files: ['src/legacy/a.js'] }).run).toMatchObject({ complete: false, scope: null, leftOut: ['src/legacy/**'] });
    // The built-in list of non-code files is no limit of the run, and a run from before the field left nothing out.
    for (const excluded of [{ extensions: ['.png'], globs: [], files: ['a.png'] }, undefined]) expect(one(excluded).run).toMatchObject({ complete: true, leftOut: [] });
    for (const excluded of [null, {}, { globs: 'src/**' }, { globs: [1] }]) expect(one(excluded)).toEqual({ demo: false, error: `run.json in ${ONE}`, way: 'repair', run: null });
  });

  it('the cost is what the run file says, else null', () => {
    expect(costOf({ cost: { tokens: 650000, usd: 1.7 } })).toEqual({ tokens: 650000, usd: 1.7 });
    for (const cost of [undefined, null, {}, { tokens: 0 }, { tokens: '650000' }, { usd: -1 }]) expect(costOf({ cost })).toBeNull();
  });

  it.each([
    ['run.json is not JSON', { [ONE]: { ...PARTIAL[ONE], run: '{ half' } }, `run.json in ${ONE}`],
    ['units.json is missing', { [ONE]: { ...PARTIAL[ONE], units: undefined } }, `units.json in ${ONE}`],
    ['there are no units', { [ONE]: { ...PARTIAL[ONE], units: [] } }, `units.json in ${ONE}`],
    ['a unit has an unknown state', { [ONE]: { ...PARTIAL[ONE], units: [unit(1, 'half')] } }, `units.json in ${ONE}`],
    ['findings.json is missing', { [ONE]: { ...PARTIAL[ONE], findings: undefined } }, `findings.json in ${ONE}`],
    ['a finding has an unknown verdict', { [ONE]: { ...PARTIAL[ONE], findings: [finding(1, { verdict: 'maybe' })] } }, `findings.json in ${ONE}`],
  ])('an error that names the file when %s', (_what, runs, error) => {
    expect(read(runs as Record<string, Files>)).toEqual({ demo: false, error, way: 'repair', run: null });
  });

  it('an audit folder that cannot be opened is an error, and it is read again the next time', () => {
    const folder = folderWith(PARTIAL);
    let busy = true;
    const now = securityAuditReader({
      fsImpl: { ...fs, readdirSync: (d: string) => { if (busy) throw Object.assign(new Error('x'), { code: 'EPERM' }); return fs.readdirSync(d); } },
    });
    expect(now({ folder, demo: false })).toMatchObject({ error: 'the audit folder', run: null });
    busy = false;
    expect(now({ folder, demo: false })).toMatchObject({ error: null, run: { id: TWO } });
  });

  it('a run before that cannot be read leaves the last run standing, and the changes are not known', () => {
    expect(read({ [TWO]: PARTIAL[TWO] }).run).toMatchObject({ findings: { open: 5 }, changes: { error: `run.json in ${ONE}` } });
    expect(read({ ...PARTIAL, [ONE]: { ...PARTIAL[ONE], findings: '[' } }).run.changes).toEqual({ error: `findings.json in ${ONE}` });
    // An id that is no run id is never repeated: the file that holds it is named.
    expect(read({ [TWO]: { ...PARTIAL[TWO], run: run(TWO, { prior: '../../secret' }) } }).run.changes).toEqual({ error: `run.json in ${TWO}` });
  });

  it('a run before that could not be read just now is read again the next time', () => {
    const folder = folderWith(PARTIAL);
    let busy = true;
    const now = securityAuditReader({
      fsImpl: { ...fs, readFileSync: (f: string, ...a: any[]) => { if (busy && f.endsWith(path.join(ONE, 'findings.json'))) throw Object.assign(new Error(`EBUSY: ${f}`), { code: 'EBUSY' }); return (fs.readFileSync as any)(f, ...a); } },
    });
    expect(now({ folder, demo: false }).run.changes).toEqual({ error: `findings.json in ${ONE}` });
    busy = false;
    expect(now({ folder, demo: false }).run.changes).toMatchObject({ from: ONE, counts: { still_open: 5 } });
  });

  it('the files are read once until one of them changes', () => {
    const folder = folderWith(PARTIAL);
    let reads = 0;
    const now = securityAuditReader({ fsImpl: { ...fs, readFileSync: (...a: any[]) => { reads += 1; return (fs.readFileSync as any)(...a); } } });
    now({ folder, demo: false });
    const first = reads;
    now({ folder, demo: false });
    expect(reads).toBe(first);
    fs.writeFileSync(path.join(folder, 'audit', TWO, 'findings.json'), '[]');
    expect(now({ folder, demo: false }).run.findings.open).toBe(0);
  });

  it('demo mode reads nothing of this project', () => {
    expect(read(PARTIAL, true)).toEqual({ demo: true, error: null, run: null });
  });

  it('GET /api/state has it, and gives a new version when a run file changes', () => {
    const folder = folderWith(PARTIAL);
    const config = path.join(folder, 'queue.config.json');
    fs.writeFileSync(config, '{}');
    // Put back in the finally below: nothing in this test is awaited.
    const env = ['QUEUE_CONFIG', 'QUEUE_ROOT'].map((k) => [k, process.env[k]] as const);
    try {
      process.env.QUEUE_CONFIG = config;
      process.env.QUEUE_ROOT = folder;
      const known: Record<string, unknown> = {
        CONFIG: {}, FEATURES: {}, MAIN_TREE: folder, ROOT: folder, GIT_ROOT: folder, FOLDER: folder, FILE: path.join(folder, 'queue.json'), BASE: 'main', TITLE: 'test', MASCOT_MODE: 'off',
        MASCOT_FILE: path.join(folder, 'none.json'), demoOn: false, BRANCH_PREFIX: 'queue/', isFile: () => false, usage: () => [],
        uncommitted: () => ({ time: 1, uncommitted: [], sincePush: [], pushedHead: null, error: false }), timeLogRows: () => ({ events: [], gates: [] }), branchFor: () => 'queue/x',
        ...Object.fromEntries(['silentNow', 'spinningNow', 'reviewsNow', 'withoutAgentNow', 'approvalNow', 'toolTroubleNow'].map((k) => [k, () => []])),
        queueMjs: () => Promise.resolve({ ok: false, out: '' }),
      };
      const s = stateData(new Proxy(known, { get: (o, k: string) => (k in o ? o[k] : () => null) }));
      const first = s.state();
      expect(first.data.securityAudit).toMatchObject({ error: null, run: { id: TWO, complete: false } });
      expect(s.state().version).toBe(first.version);
      fs.writeFileSync(path.join(folder, 'audit', TWO, 'units.json'), '{ half');
      const next = s.state();
      expect(next.data.securityAudit.error).toBe(`units.json in ${TWO}`);
      expect(next.version).not.toBe(first.version);
    } finally {
      for (const [k, v] of env) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

// ---- The page ----
type Listener = (e: any) => unknown;
/** One element of the stand-in page: what these client files and tests use of a real one, no more. */
class El {
  tagName: string;
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  scrollHeight = 0;
  clientHeight = 0;
  style = { setProperty: () => undefined };
  dataset = new Proxy({} as Record<string, string | undefined>, {
    get: (_, k) => this.attrs.get(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
    set: (_, k, v) => (this.attrs.set(`data-${String(k)}`, String(v)), true),
  });
  classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    add: (c: string) => void (this.className = `${this.className} ${c}`),
    toggle: () => undefined,
  };
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get className() {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  get hidden() {
    return this.attrs.has('hidden');
  }
  set hidden(on: boolean) {
    if (on) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(v);
  }
  get nextElementSibling() {
    return null;
  }
  get isConnected() {
    return false;
  }
  contains(other: El | null): boolean {
    return other === this || (!!other?.parentElement && this.contains(other.parentElement));
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) {
      if (n instanceof El) n.parentElement = this;
      this.childNodes.push(n instanceof El ? n : String(n));
    }
  }
  replaceChildren(...nodes: unknown[]) {
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.push([type, fn]);
  }
  click() {
    for (const [on, fn] of this.listeners) if (on === 'click') fn({ type: 'click', target: this });
  }
  focus() {
    page.activeElement = this;
  }
  scrollIntoView() {}
  closest() {
    return null;
  }
  all(): El[] {
    return this.childNodes.flatMap((c) => (c instanceof El ? [c, ...c.all()] : []));
  }
  /** A tag, #id, or [attr="value"]. */
  querySelectorAll(selector: string): El[] {
    const [, tag, id, name, value] = /^(\w*)(?:#([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/.exec(selector) ?? [];
    return this.all().filter((n) => (!tag || n.tagName === tag.toUpperCase()) && (!id || n.attrs.get('id') === id) && (!name || (value === undefined ? n.attrs.has(name) : n.attrs.get(name) === value)));
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
let main: El;
const page = { activeElement: null as El | null, body: new El('body'), addEventListener: () => undefined, createElement: (tag: string) => new El(tag) };
const source = (f: string) => fs.readFileSync(path.join(CLIENT, 'board', f), 'utf8');
const CODE = [/^function el\([\s\S]*?^\}/m.exec(source('core.js'))![0], source('longlist.js'), source('checks.js'), source('securityAudit.js'), 'return drawChecks;'].join('\n');
const CARD = { key: 'security-audit', title: 'Go through the code', category: 'security', priority: 'low', action: 'ask', ask: 'Run it.', why: 'Why.', state: 'open', applies: true, contentMin: 60 };

let t: any;
let draw: () => void;
/** The Checks view with this part of the state. */
function show(securityAudit: unknown) {
  t.data = { securityAudit };
  draw();
}
const section = () => main.querySelector('section[aria-labelledby="checks-audit"]') as El;
const row = () => main.querySelector('#checks-card-security-audit') as El;
const button = (root: El, text: string) => root.querySelectorAll('button').find((b) => b.textContent.startsWith(text)) as El;

beforeEach(() => {
  main = new El('main');
  page.activeElement = null;
  t = { view: 'checks', data: null };
  const given: Record<string, unknown> = {
    document: page, main, t, $: (id: string) => main.querySelector(`#${id}`), CSS: { escape: (s: string) => s }, ResizeObserver: undefined,
    tabLabel: (text: string) => text, toggletip: () => new El('button'), draw: () => draw(),
  };
  const drawChecks = new Function(...Object.keys(given), CODE)(...Object.values(given));
  t.checks.report = { suggestions: [CARD], categories: [], scannedAt: null };
  draw = () => {
    main.replaceChildren();
    drawChecks();
  };
});

describe('Checks > Suggestions: the row security-audit', () => {
  it('has the coverage, the cost not measured, and its button', () => {
    show(read(PARTIAL));
    // The badge and the count stand first and apart; the rest is short.
    expect(row().querySelector('[data-audit="status"]')?.childNodes.map((c) => (c instanceof El ? c.textContent : c))).toEqual(['Partial', ' ', '5 open findings']);
    expect(row().querySelector('[data-audit="coverage"]')?.textContent).toMatch(/^5 of 16 units done, only a part of the code\. 3 earlier findings not checked again\. Run \d+ days ago\. Show the audit$/);
    expect(row().textContent).toContain('Cost not measured');
    expect(row().textContent).not.toMatch(/\$|About \d+ min|\d tokens/);
    expect(button(row(), 'Copy the text for Claude')).toBeTruthy();
  });

  it('says Complete with the count for a complete run, and Partial when every unit is done but files were left out', () => {
    const files = { units: [unit(1, 'covered')], findings: [] };
    const status = () => row().querySelector('[data-audit="status"]')?.textContent;
    show(read({ [ONE]: { ...files, run: run(ONE) } }));
    expect(status()).toBe('Complete 0 open findings');
    show(read({ [ONE]: { ...files, run: run(ONE, { excluded: { globs: ['src/legacy/**'] } }) } }));
    expect(status()).toBe('Partial 0 open findings');
    expect(row().textContent).toContain('1 of 1 unit done, only a part of the code.');
    expect(section().textContent).toContain('Partial, not finished or clean: 1 of 1 unit done. It looked at only a part of the code.');
    expect(section().textContent).toContain('Left out: src/legacy/**');
    expect(section().textContent).not.toContain('Complete');
  });

  it('has the measured cost when the run has one', () => {
    show(read({ [ONE]: { ...PARTIAL[ONE], run: run(ONE, { cost: { tokens: 650000, usd: 1.7 } }) } }));
    expect(row().textContent).toContain('Last run: $1.70, 650,000 tokens');
    expect(row().textContent).not.toContain('not measured');
    // Less than a cent is not shown as free.
    show(read({ [ONE]: { ...PARTIAL[ONE], run: run(ONE, { cost: { usd: 0.004 } }) } }));
    expect(row().textContent).toContain('Last run: under $0.01');
  });

  it('names the shallow, blocked and deferred units', () => {
    show(read({ [ONE]: { run: run(ONE), findings: [], units: [unit(1, 'covered'), unit(2, 'deferred', { shallow: true }), unit(3, 'blocked'), unit(4, 'deferred'), unit(5, 'deferred')] } }));
    expect(row().querySelector('[data-audit="coverage"]')?.textContent).toMatch(/^1 of 5 units done, 1 shallow, 1 blocked, 2 deferred\. /);
  });

  it('Show the audit goes to the section with the findings open', () => {
    show(read(PARTIAL));
    button(row(), 'Show the audit').click();
    expect(t.checks.sub).toBe('inplace');
    expect(page.activeElement?.getAttribute('id')).toBe('checks-audit');
    expect(section().textContent).toContain('Finding 1');
  });

  it.each([
    ['none has been run', () => read(), 'No security audit has been run yet'],
    ['it cannot be read', () => read({ [ONE]: { ...PARTIAL[ONE], units: '{' } }), 'cannot be read'],
    ['demo mode', () => read(PARTIAL, true), 'Demo mode: the audits of this project are not shown.'],
    ['the state has not come', () => undefined, 'Reading the last security audit'],
  ])('says so when %s, with no count and no cost', (_what, state, text) => {
    show(state());
    for (const part of [row(), section()]) {
      expect(part.textContent).toContain(text);
      expect(part.textContent).not.toMatch(/\d+ (open|of)|Complete/);
    }
    expect(row().textContent).toContain('Cost not measured');
    expect(button(row(), 'Copy the text for Claude')).toBeTruthy();
  });
});

describe('Checks > In place: the section Security audit', () => {
  it('a partial run says Partial, with the units by state', () => {
    show(read(PARTIAL));
    expect(section().textContent).toContain('Partial AU-SEC-20261211-2');
    expect(section().textContent).not.toContain('Complete');
    expect(section().querySelectorAll('td').slice(0, 9).map((c) => c.textContent)).toEqual(['1', '4', '0', '0', '0', '0', '0', '0', '11']);
    expect(section().textContent).toContain('Looked at: src/p1, src/p2');
    expect(section().textContent).toContain('the adversarial review reads only the new commits');
  });

  it('a partial run with no open finding does not say the code is clean', () => {
    show(read({ [ONE]: { run: run(ONE), units: [unit(1, 'covered'), unit(2, 'planned')], findings: [] } }));
    expect(section().textContent).toContain('No open finding among the units done (1). That says nothing about the rest of the code.');
    expect(section().textContent).toContain('Partial, not finished or clean: 1 of 2 units done.');
    expect(section().textContent).toContain('This is the first run');
  });

  it('a complete run says Complete', () => {
    show(read({ [ONE]: { run: run(ONE), units: [unit(1, 'covered')], findings: [finding(9, { status: 'accepted-risk' }), finding(8, { verdict: 'rejected' })] } }));
    expect(section().textContent).toContain('Complete: 1 of 1 unit done.');
    expect(section().textContent).not.toContain('Partial');
    expect(section().textContent).toContain('Closed: 1 accepted as a risk, 1 rejected.');
  });

  it('the open findings by state and the changes open on a press, and their text is only text', () => {
    const odd = '<img src=x onerror=run()>';
    show(read({ ...PARTIAL, [TWO]: { ...PARTIAL[TWO], findings: [finding(1, { title: odd }), finding(3, { verdict: 'needs_validation', severity: undefined })] } }));
    button(section(), 'Open findings (2): 1 confirmed, 1 to be validated').click();
    expect(section().textContent).toContain('Confirmed (1)');
    expect(section().textContent).toContain('To be validated: may not be real (1)');
    expect(section().querySelectorAll('th').some((c) => c.textContent === odd)).toBe(true);
    expect(section().querySelectorAll('img')).toEqual([]);
    expect(section().textContent).toContain('Still open');
    expect(section().querySelectorAll('th[scope="row"]').map((c) => c.textContent)).toEqual([odd, 'Finding 3']);
    button(section(), `Since ${ONE}: 0 new, 2 still open, 0 fixed, 6 not checked again, 0 dismissed`).click();
    expect(section().textContent).toContain('Not checked again: may still be there (6)');
  });

  it('a finding whose file is not in the new run is not checked again, and says that the file is gone, moved or left out', () => {
    const NOTE = 'Its file is not in this run: gone, moved or left out.';
    show(after(['src/p1/b.js']));
    button(section(), `Since ${ONE}: 0 new, 0 still open, 0 fixed, 1 not checked again, 0 dismissed`).click();
    expect(section().textContent).toContain('Not checked again: may still be there (1)');
    expect(section().textContent).toContain(NOTE);
    // In the run but not read: not checked again, and nothing is said of the file.
    show(after(['src/p1/b.js'], ['src/p1/a.js']));
    expect(section().textContent).toContain('Not checked again: may still be there (1)');
    expect(section().textContent).not.toContain(NOTE);
  });

  it('an audit that cannot be read leaves the rest of In place standing', () => {
    show(read({ [ONE]: { ...PARTIAL[ONE], findings: '{' } }));
    for (const part of [row(), section()])
      expect(part.textContent).toContain(`The last security audit cannot be read. The problem is in findings.json in ${ONE}. Repair it, or move the folder of that run away and start a new run.`);
    // It reads the same files, so it stops too.
    expect(section().textContent).not.toContain('ravenseat audit report');
    expect(section().querySelector('[role="status"]')?.textContent).toContain('cannot be read');
    expect(main.querySelector('#checks-panel-inplace')!.textContent).toContain('No checks and no CI found yet.');
  });

  it('says to move a run away only when a run file is named, and to try again when a file could not be opened', () => {
    const failing = (method: 'readFileSync' | 'readdirSync', code: string) =>
      securityAuditReader({ fsImpl: { ...fs, [method]: () => { throw Object.assign(new Error('x'), { code }); } } })({ folder: folderWith(PARTIAL), demo: false });
    const said = (state: unknown) => (show(state), section().querySelector('[role="status"]')?.textContent);
    const start = 'The last security audit cannot be read. The problem is in ';
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      expect(said(failing('readFileSync', code))).toMatch(/^The last security audit cannot be read\. The problem is in run\.json in AU-SEC-20261211(-2)?\. It could not be opened just now: try again in a moment\.$/);
      expect(said(failing('readdirSync', code))).toBe(`${start}the audit folder. It could not be opened just now: try again in a moment.`);
    }
    expect(said(failing('readdirSync', 'ENOTDIR'))).toBe(`${start}the audit folder.`);
    expect(said({ demo: false, error: 'a file of the audit', run: null })).toBe(`${start}a file of the audit.`);
  });
});
