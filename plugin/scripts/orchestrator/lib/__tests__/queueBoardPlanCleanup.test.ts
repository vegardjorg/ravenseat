/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardPlanCleanup.test.ts: "Clean up plans" on the Plans view (owner 10.12, PC-2).
//
// What the tests prove:
//   - GET /api/plan-cleanup is `plan cleanup --json`, cleaned to the known verdicts and fields, cached until the files
//     change, and an error from the CLI is said in words (503),
//   - POST /api/plan-keep is `plan verify <id> --findings` with the owner option: dry previews, the write carries
//     --expect-changed, and a failure undoes what was written (all or nothing); bad ids are refused,
//   - the panel (plans/cleanup.js): the toolbar button opens it and reads the verdicts, the rows come grouped by verdict
//     with "no action" hidden until asked, one button per row, Close and Keep preview first and save with `expect`
//     from the preview, Undo sends the changelog numbers, an outdated register is said in words, multi select closes
//     several with one reason, Add as task uses the form when it is there and opens the entry when it is not,
//   - the wiring: plans.js draws the button and the panel; no innerHTML; colours only from tokens.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const CLIENT = join(__dirname, '..', '..', 'queue-board');
const cleanupJs = readFileSync(join(CLIENT, 'plans', 'cleanup.js'), 'utf8');
const plansJs = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');
const css = readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8');

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

async function api(): Promise<Any> {
  return await import('../../queue-board/api/plans.mjs');
}

/** A fake queueJson: answers by the sub-command, and records every call. */
function fakeQueue(answer: (args: string[]) => Any) {
  const calls: string[][] = [];
  return {
    calls,
    queueJson: async (args: string[]) => {
      calls.push(args);
      return answer(args);
    },
  };
}

const ROWS = [
  { id: 'PL-A', title: 'Built thing', verdict: 'built-close', label: 'built? close', evidence: 'all 2 linked tasks done', action: 'close', signals: [{ verdict: 'built-close', evidence: 'x' }] },
  { id: 'PL-B', title: 'Old idea', verdict: 'stale', label: 'stale?', evidence: 'no change for 40 days', action: 'keep', signals: [] },
  { id: 'PL-C', title: 'Ready plan', verdict: 'add-task', label: 'add-as-task candidate', evidence: 'maturity ready, no task', action: 'add-task', signals: [] },
  { id: 'PL-D', title: 'Moved doc', verdict: 'dead-path', label: 'dead source path', evidence: 'plans/x.md is gone', action: 'edit', signals: [] },
  { id: 'PL-E', title: 'Fine', verdict: 'ok', label: 'no action', evidence: 'no signal', action: null, signals: [] },
];

describe('GET /api/plan-cleanup (api/plans.mjs)', () => {
  it('cleanupRows keeps only known verdicts and valid ids, cuts the text and drops unknown actions', async () => {
    const A = await api();
    const rows = A.cleanupRows([
      ...ROWS,
      { id: 'not-an-id', verdict: 'ok' },
      { id: 'PL-X', verdict: 'made-up' },
      { id: 'PL-Y', verdict: 'stale', action: 'rm -rf', evidence: 'e'.repeat(1000), title: 't\u0000x' },
    ]);
    expect(rows.map((r: Any) => r.id)).toEqual(['PL-A', 'PL-B', 'PL-C', 'PL-D', 'PL-E', 'PL-Y']);
    const y = rows.find((r: Any) => r.id === 'PL-Y');
    expect(y.action).toBeNull();
    expect(y.evidence.length).toBe(400);
    expect(y.title).toBe('t x');
  });

  it('runs plan cleanup --json once and caches the answer; a reset reads again', async () => {
    const A = await api();
    A.resetPlanCheck();
    const q = fakeQueue(() => ({ ok: true, data: { ok: true, changed: '2026-12-11T00:00:00Z', rows: ROWS, counts: { stale: 1 }, dropped: 3, staleDays: 30 } }));
    const ctx = { ...q, PLAN_FILE: null, FILE: null };
    const a = await A.planCleanup(ctx);
    expect(q.calls).toEqual([['plan', 'cleanup', '--json']]);
    expect(a.ok).toBe(true);
    expect(a.rows).toHaveLength(5);
    expect(a.counts.stale).toBe(1);
    expect(a.counts.ok).toBe(0);
    expect(a.dropped).toBe(3);
    await A.planCleanup(ctx);
    expect(q.calls).toHaveLength(1);
    A.resetPlanCheck();
    await A.planCleanup(ctx);
    expect(q.calls).toHaveLength(2);
  });

  it('a failing CLI is said in words, not cached', async () => {
    const A = await api();
    A.resetPlanCheck();
    const q = fakeQueue(() => ({ ok: false, code: 1, out: '', error: 'boom', data: { ok: false, error: ['plans.json does not parse'] } }));
    const a = await A.planCleanup({ ...q, PLAN_FILE: null, FILE: null });
    expect(a.ok).toBe(false);
    expect(typeof a.message).toBe('string');
    await A.planCleanup({ ...q, PLAN_FILE: null, FILE: null });
    expect(q.calls).toHaveLength(2);
  });
});

describe('POST /api/plan-keep (api/plans.mjs)', () => {
  it('keepCall: plan verify with the owner option per id; bad, duplicate or too many ids are refused', async () => {
    const A = await api();
    const { error, call } = A.keepCall(['PL-A', 'PL-B']);
    expect(error).toEqual([]);
    expect(call[0]).toEqual(['plan', 'verify', 'PL-A', '--findings', A.KEEP_FINDINGS, '--set-by', 'owner', '--by', 'theBoard', '--json']);
    expect(A.keepCall([]).error[0]).toMatch(/no entries/);
    expect(A.keepCall(['PL-A', 'PL-A']).error[0]).toMatch(/duplicate/);
    expect(A.keepCall(['--dry']).error[0]).toMatch(/invalid/);
    expect(A.keepCall(Array.from({ length: 101 }, (_, i) => `PL-K${i}`)).error[0]).toMatch(/too many/);
  });

  it('dry: every call with --dry, the changes summed, the version from the first', async () => {
    const A = await api();
    const q = fakeQueue((args) => ({ ok: true, data: { ok: true, dry: true, changed: 'v1', changes: [{ id: args[2], field: 'verified' }], warnings: [] } }));
    const r = await A.planKeep(q, { ids: ['PL-A', 'PL-B'], dry: true });
    expect(r.status).toBe(200);
    expect(r.answer).toMatchObject({ ok: true, dry: true, changed: 'v1', can: true });
    expect(r.answer.changes).toHaveLength(2);
    expect(q.calls.every((c) => c.includes('--dry'))).toBe(true);
  });

  it('write: --expect-changed from the preview, then from the previous call; the log numbers come back', async () => {
    const A = await api();
    let n = 0;
    const q = fakeQueue(() => {
      n += 1;
      return { ok: true, data: { ok: true, changed: `v${n + 1}`, log: 10 + n } };
    });
    const r = await A.planKeep(q, { ids: ['PL-A', 'PL-B'], expect: '2026-12-11T00:00:00Z' });
    expect(r.status).toBe(200);
    expect(r.answer.log).toEqual([11, 12]);
    expect(q.calls[0].slice(-2)).toEqual(['--expect-changed', '2026-12-11T00:00:00Z']);
    expect(q.calls[1].slice(-2)).toEqual(['--expect-changed', 'v2']);
  });

  it('a failure undoes the written ones (all or nothing) and an outdated register gives 409 in words', async () => {
    const A = await api();
    const q = fakeQueue((args) => {
      if (args[1] === 'undo') return { ok: true, data: { ok: true } };
      if (args[2] === 'PL-B') return { ok: false, code: 6, data: { ok: false, outdated: true } };
      return { ok: true, data: { ok: true, changed: 'v2', log: 21 } };
    });
    const r = await A.planKeep(q, { ids: ['PL-A', 'PL-B'], expect: '2026-12-11T00:00:00Z' });
    expect(r.status).toBe(409);
    expect(r.answer.outdated).toBe(true);
    expect(r.answer.message).toMatch(/changed since the preview/);
    expect(q.calls.at(-1)).toEqual(['plan', 'undo', '--nr', '21', '--json', '--by', 'theBoard']);
  });

  it('an invalid expect is refused before anything runs', async () => {
    const A = await api();
    const q = fakeQueue(() => ({ ok: true, data: { ok: true } }));
    const r = await A.planKeep(q, { ids: ['PL-A'], expect: 'not a date' });
    expect(r.status).toBe(400);
    expect(q.calls).toHaveLength(0);
  });
});

// ---- The panel (plans/cleanup.js) in jsdom ----

function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attr ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = String(v);
    else if (k === 'text') e.textContent = String(v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
  return e;
}

function setup({ answers = {} as Record<string, Any>, fail = null as Any, addTask = null as Any } = {}) {
  const w: Any = {};
  new Function('window', cleanupJs)(w);
  const C = w.QueuePlanCleanup;
  const st: Any = { open: false, data: null, loading: false, selected: new Set(), preview: null, busy: false, error: null, showAll: false };
  const calls: Any = { get: [], post: [], message: [], undo: [], select: [], refresh: 0, addTask: [] };
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  const h: Any = {
    el,
    featureOn: () => true,
    cleanup: () => st,
    setCleanup: (change: Any) => {
      Object.assign(st, change);
      redraw();
    },
    message: (t: string, e = false) => calls.message.push([t, e]),
    undoToast: (t: string, fn: () => void) => calls.undo.push([t, fn]),
    refresh: async () => {
      calls.refresh += 1;
    },
    selectEntry: (id: string) => calls.select.push(id),
    addTask: addTask ? (id: string) => calls.addTask.push(id) : null,
    get: async (p: string) => {
      calls.get.push(p);
      return { ok: true, rows: ROWS, counts: {}, dropped: 2 };
    },
    post: async (p: string, body: Any) => {
      calls.post.push([p, body]);
      if (fail && !body.dry) throw fail;
      return answers[`${p}${body.dry ? ':dry' : ''}`] ?? { ok: true };
    },
  };
  function redraw() {
    root.replaceChildren(...[C.button(h), C.panel(h)].filter(Boolean));
  }
  redraw();
  return { C, h, st, calls, root, redraw };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const buttonNamed = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;

describe('the Clean up plans panel (plans/cleanup.js)', () => {
  it('the toolbar button opens the panel and reads the verdicts; rows are grouped and "no action" is hidden', async () => {
    const { root, calls, st } = setup();
    const open = root.querySelector('.plans-cleanup-open') as HTMLButtonElement;
    expect(open.textContent).toBe('Clean up plans');
    expect(open.getAttribute('aria-expanded')).toBe('false');
    open.click();
    await flush();
    expect(calls.get).toEqual(['/api/plan-cleanup']);
    expect(st.open).toBe(true);
    expect(root.querySelector('.plans-cleanup-open')!.getAttribute('aria-expanded')).toBe('true');
    const ids = [...root.querySelectorAll('[data-cleanup]')].map((x) => (x as HTMLElement).dataset.cleanup);
    expect(ids).toEqual(['PL-A', 'PL-D', 'PL-C', 'PL-B']);
    expect(root.querySelector('.plans-cleanup-chip.verdict-built-close')!.textContent).toBe('built? close');
    expect(root.querySelector('.plans-cleanup-summary')!.textContent).toMatch(/5 entries, 4 with a verdict, 2 dropped/);
    buttonNamed(root, 'Show the 1 with no action').click();
    expect(root.querySelector('[data-cleanup="PL-E"]')).not.toBeNull();
    expect(root.querySelector('[data-cleanup="PL-E"] .plans-cleanup-act')).toBeNull();
  });

  it('one button per row: Close, Keep, Add as task, Open entry', async () => {
    const { root } = setup();
    (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
    await flush();
    const act = (id: string) => root.querySelector(`[data-cleanup="${id}"] .plans-cleanup-act`)!.textContent;
    expect(act('PL-A')).toBe('Close');
    expect(act('PL-B')).toBe('Keep');
    expect(act('PL-C')).toBe('Add as task');
    expect(act('PL-D')).toBe('Open entry');
  });

  it('Close previews first (plan-bulk drop with the reason), Confirm saves with expect, Undo sends the numbers', async () => {
    const { root, calls, st } = setup({
      answers: {
        '/api/plan-bulk:dry': { ok: true, dry: true, changed: 'v7', changes: [{ id: 'PL-A', field: 'priority', before: 'later', after: 'drop' }], warnings: [], error: [], can: true },
        '/api/plan-bulk': { ok: true, log: [31], message: 'Saved: PL-A to drop.' },
      },
    });
    (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
    await flush();
    (root.querySelector('[data-cleanup="PL-A"] .plans-cleanup-act') as HTMLButtonElement).click();
    await flush();
    const [path, body] = calls.post[0];
    expect(path).toBe('/api/plan-bulk');
    expect(body).toMatchObject({ action: 'priority', ids: ['PL-A'], priority: 'drop', dry: true });
    expect(body.reason).toMatch(/^Closed at plan cleanup: built\? close\. all 2 linked tasks done/);
    expect(root.querySelector('.plans-cleanup-changes')!.textContent).toBe('PL-A priority: later → drop');
    buttonNamed(root, 'Confirm').click();
    await flush();
    expect(calls.post[1][1]).toMatchObject({ ids: ['PL-A'], expect: 'v7' });
    expect(calls.post[1][1].dry).toBeUndefined();
    expect(st.preview).toBeNull();
    expect(calls.undo[0][0]).toBe('Saved: PL-A to drop.');
    expect(calls.refresh).toBe(1);
    calls.undo[0][1]();
    await flush();
    expect(calls.post[2]).toEqual(['/api/plan-undo', { nr: [31] }]);
  });

  it('Keep goes to /api/plan-keep with a preview first', async () => {
    const { root, calls } = setup({ answers: { '/api/plan-keep:dry': { ok: true, dry: true, changed: 'v2', changes: [], warnings: [], error: [], can: true } } });
    (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
    await flush();
    (root.querySelector('[data-cleanup="PL-B"] .plans-cleanup-act') as HTMLButtonElement).click();
    await flush();
    expect(calls.post[0]).toEqual(['/api/plan-keep', { ids: ['PL-B'], dry: true }]);
    expect(root.querySelector('.plans-cleanup-preview h3')!.textContent).toMatch(/Keep/);
  });

  it('a register changed since the preview is said in words and Confirm is off', async () => {
    const outdated = Object.assign(new Error('changed'), { outdated: true });
    const { root, st } = setup({
      fail: outdated,
      answers: { '/api/plan-bulk:dry': { ok: true, dry: true, changed: 'v1', changes: [], warnings: [], error: [], can: true } },
    });
    (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
    await flush();
    (root.querySelector('[data-cleanup="PL-A"] .plans-cleanup-act') as HTMLButtonElement).click();
    await flush();
    buttonNamed(root, 'Confirm').click();
    await flush();
    expect(st.error).toMatch(/changed since the preview/);
    expect(buttonNamed(root, 'Confirm').disabled).toBe(true);
  });

  it('multi select: Close selected sends both ids with one reason', async () => {
    const { root, calls } = setup({ answers: { '/api/plan-bulk:dry': { ok: true, dry: true, changed: 'v1', changes: [], warnings: [], error: [], can: true } } });
    (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
    await flush();
    for (const id of ['PL-A', 'PL-B']) {
      const box = root.querySelector(`[data-cleanup="${id}"] .plans-cleanup-pick`) as HTMLInputElement;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
    }
    expect(root.querySelector('.plans-cleanup-bar')!.textContent).toMatch(/2 selected/);
    buttonNamed(root, 'Close selected').click();
    await flush();
    expect(calls.post[0][1].ids).toEqual(['PL-A', 'PL-B']);
    expect(calls.post[0][1].reason).toMatch(/2 entries/);
  });

  it('Add as task opens the form when it is there, else opens the entry; Open entry selects it', async () => {
    const a = setup({ addTask: true });
    (a.root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
    await flush();
    (a.root.querySelector('[data-cleanup="PL-C"] .plans-cleanup-act') as HTMLButtonElement).click();
    expect(a.calls.addTask).toEqual(['PL-C']);
    const b = setup();
    (b.root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
    await flush();
    (b.root.querySelector('[data-cleanup="PL-C"] .plans-cleanup-act') as HTMLButtonElement).click();
    (b.root.querySelector('[data-cleanup="PL-D"] .plans-cleanup-act') as HTMLButtonElement).click();
    expect(b.calls.select).toEqual(['PL-C', 'PL-D']);
    expect(b.calls.post).toHaveLength(0);
  });

  it('pure helpers: groups in verdict order and a reason under 300 characters', () => {
    const { C } = setup();
    expect(C.groups(ROWS).map((g: Any) => g.verdict)).toEqual(['built-close', 'dead-path', 'add-task', 'stale']);
    expect(C.groups(ROWS, true).at(-1).verdict).toBe('ok');
    expect(C.closeReason([{ label: 'x', evidence: 'y'.repeat(500) }]).length).toBe(300);
  });
});

describe('the wiring and the design rules', () => {
  it('plans.js draws the button in the toolbar and the panel under it', () => {
    expect(plansJs).toContain('window.QueuePlanCleanup?.button(cleanupHelp)');
    expect(plansJs).toContain('window.QueuePlanCleanup?.panel(cleanupHelp)');
  });

  it('no innerHTML in cleanup.js, and the PC-2 styles take colours only from tokens', () => {
    expect(cleanupJs.replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/innerHTML/);
    const block = css.slice(css.indexOf('/* ---- PC-2'), css.indexOf('/* ---- end of PC-2'));
    expect(block.length).toBeGreaterThan(100);
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
    expect(block).not.toMatch(/font-weight:\s*700/);
  });
});
