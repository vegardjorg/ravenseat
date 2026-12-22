// =============================================================
// queuePlanInboxSurface.test.ts: unit tests for Plans Inbox surface (plans/triage.js surface()):
// - stale project filter recovery after all items in a project vanish
// - stale IDs in selected never exhausting the 100-item selection cap
// - bulk Drop scoped strictly to filtered rows (never silently dropping hidden items)
// - data-triage + first-button focus anchor on no-proposal rows
// - Clear filters button when filter produces 0 matches
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js');
const TRIAGE_JS = readFileSync(
  join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'plans', 'triage.js'),
  'utf8',
);

interface FakeNode {
  tag: string;
  attrs: Record<string, unknown>;
  children: FakeNode[];
  text: string;
  checked?: boolean;
  disabled?: boolean;
  value?: string;
}

function makeEl(tag: string, attrs: Record<string, unknown> = {}, ...kids: unknown[]): FakeNode {
  const flat: FakeNode[] = [];
  const push = (x: unknown) => {
    if (x == null || x === false) return;
    if (Array.isArray(x)) for (const y of x) push(y);
    else if (typeof x === 'object') flat.push(x as FakeNode);
    else flat.push({ tag: '#text', attrs: {}, children: [], text: String(x) });
  };
  for (const k of kids) push(k);
  return {
    tag,
    attrs,
    children: flat,
    text: typeof attrs.text === 'string' ? attrs.text : '',
    checked: Boolean(attrs.checked),
    disabled: Boolean(attrs.disabled),
    value: typeof attrs.value === 'string' ? attrs.value : undefined,
  };
}

function findAll(root: FakeNode, pred: (n: FakeNode) => boolean): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (n: FakeNode) => {
    if (pred(n)) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

function loadTriage() {
  const ctx: Record<string, unknown> = {
    window: { QueuePlanView: V, QueueBoardConfig: { POST_HEADERS: {} } },
    Date,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    RegExp,
    Error,
    Promise,
  };
  vm.runInNewContext(TRIAGE_JS, ctx);
  return (ctx.window as { QueuePlanTriage: { surface: (h: unknown, d: unknown) => FakeNode } }).QueuePlanTriage;
}

function makeInboxEntry(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Plan ${id}`,
    project: 'alpha',
    priority: 'later',
    inbox: { by: 'track', at: '2026-12-20T00:00:00Z' },
    summary: `Summary for ${id}`,
    ...extra,
  };
}

describe('QueuePlanTriage.surface (BOLK2-REVIEW-1)', () => {
  const T = loadTriage();

  function harness(entries: Record<string, unknown>[], inboxOverrides: Record<string, unknown> = {}) {
    const inboxState: Record<string, unknown> = {
      query: '',
      origin: 'all',
      project: '',
      selected: new Set<string>(),
      limit: 50,
      bulkBusy: false,
      bulkError: null,
      ...inboxOverrides,
    };
    const triageState = { busy: null, edit: null, decline: null, error: null };
    const posts: { url: string; body: Record<string, unknown> }[] = [];
    const messages: string[] = [];
    const data = { entries, changed: 'rev-1', projects: {} };
    const h = {
      el: makeEl,
      featureOn: () => true,
      data: () => data,
      triage: () => triageState,
      setTriage: (patch: Record<string, unknown>) => Object.assign(triageState, patch),
      inbox: () => inboxState,
      setInbox: (patch: Record<string, unknown>) => Object.assign(inboxState, patch),
      post: async (url: string, body: Record<string, unknown>) => {
        posts.push({ url, body });
        return { message: 'Dropped', log: [42] };
      },
      refresh: async () => {},
      undoToast: () => {},
      message: (m: string) => messages.push(m),
    };
    return { h, data, inboxState, posts, messages };
  }

  it('recovers cleanly when the selected project disappears after dropping its last item', () => {
    const { h, data } = harness([makeInboxEntry('P1', { project: 'beta' }), makeInboxEntry('P2', { project: 'beta' })], {
      project: 'alpha',
    });
    const tree = T.surface(h, data);
    const rows = findAll(tree, (n) => n.tag === 'li' && n.attrs['data-inbox-entry'] != null);
    expect(rows.map((r) => r.attrs['data-inbox-entry'])).toEqual(['P1', 'P2']);
  });

  it('prunes stale IDs from selection so 100 vanished IDs never lock out new selections', () => {
    const stale = new Set(Array.from({ length: 100 }, (_, i) => `GONE-${i}`));
    const { h, data, inboxState, messages } = harness([makeInboxEntry('LIVE-1')], { selected: stale });
    const tree = T.surface(h, data);
    const cb = findAll(tree, (n) => n.tag === 'input' && n.attrs.type === 'checkbox')[0];
    expect(cb).toBeDefined();
    (cb.attrs.onchange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    expect(messages).toEqual([]);
    expect([...(inboxState.selected as Set<string>)]).toEqual(['LIVE-1']);
  });

  it('never drops hidden/filtered-out items in bulkDrop', async () => {
    const entries = [
      makeInboxEntry('YOURS-1', { inbox: { by: 'owner', at: '2026-12-20T00:00:00Z' } }),
      makeInboxEntry('TRACK-1', { inbox: { by: 'track', at: '2026-12-20T00:00:00Z' } }),
    ];
    // Simulate YOURS-1 still in selected while origin filter is 'track'.
    const { h, data, posts } = harness(entries, { origin: 'track', selected: new Set(['YOURS-1', 'TRACK-1']) });
    const tree = T.surface(h, data);
    const dropBtn = findAll(tree, (n) => n.tag === 'button' && n.text.startsWith('Drop selected'))[0];
    expect(dropBtn.text).toBe('Drop selected (1)');
    await (dropBtn.attrs.onclick as () => Promise<void>)();
    expect(posts).toHaveLength(1);
    expect(posts[0].body.ids).toEqual(['TRACK-1']);
    // The server words an outdated register for the Inbox, which has no preview (queueBoardPlanToTask.test.ts).
    expect(posts[0].body.from).toBe('inbox');
  });

  it('a refused save or bulk Drop shows its reason, on the row and above the list (WEEKEND-LOW-2)', async () => {
    const refuse = async () => {
      throw new Error('PL-1 is locked by a session');
    };
    const alerts = (tree: FakeNode) => findAll(tree, (n) => n.attrs.role === 'alert').map((n) => n.text);
    const button = (tree: FakeNode, name: string) =>
      findAll(tree, (n) => n.tag === 'button' && (n.attrs['data-action'] === name || n.text.startsWith(name)))[0];

    const one = harness([makeInboxEntry('P1', { proposal: { fields: { priority: 'now' } } })]);
    one.h.post = refuse;
    await (button(T.surface(one.h, one.data), 'accept').attrs.onclick as () => Promise<void>)();
    expect(alerts(T.surface(one.h, one.data))).toEqual(['Not saved: PL-1 is locked by a session']);

    const bulk = harness([makeInboxEntry('P1')], { selected: new Set(['P1']) });
    bulk.h.post = refuse;
    await (button(T.surface(bulk.h, bulk.data), 'Drop selected').attrs.onclick as () => Promise<void>)();
    expect(alerts(T.surface(bulk.h, bulk.data))).toEqual(['Not dropped: PL-1 is locked by a session']);
    expect([...(bulk.inboxState.selected as Set<string>)]).toEqual(['P1']);
  });

  it('sets data-triage on rows and data-focus first on Edit when there is no proposal', () => {
    const { h, data } = harness([makeInboxEntry('P1')]);
    const tree = T.surface(h, data);
    const row = findAll(tree, (n) => n.tag === 'li' && n.attrs['data-triage'] === 'P1')[0];
    expect(row).toBeDefined();
    const editBtn = findAll(row, (n) => n.tag === 'button' && n.attrs['data-action'] === 'edit')[0];
    expect(editBtn.attrs['data-focus']).toBe('triage:P1:first');
  });

  it('renders a Clear filters button when filters hide all inbox items', () => {
    const { h, data, inboxState } = harness([makeInboxEntry('P1')], { query: 'zzz-no-match' });
    const tree = T.surface(h, data);
    const clearBtn = findAll(tree, (n) => n.tag === 'button' && n.text === 'Clear filters')[0];
    expect(clearBtn).toBeDefined();
    (clearBtn.attrs.onclick as () => void)();
    expect(inboxState.query).toBe('');
    expect(inboxState.origin).toBe('all');
    expect(inboxState.project).toBe('');
  });

  it('counts only the owner\'s own captures as yours; an issue import has its own origin (WEEKEND-REVIEW-1)', () => {
    const entries = [
      makeInboxEntry('OWN-1', { inbox: { by: 'owner', at: '2026-12-20T00:00:00Z' } }),
      makeInboxEntry('ISSUE-1', { inbox: { by: 'issue import', at: '2026-12-20T00:00:00Z' } }),
      makeInboxEntry('TRACK-1'),
    ];
    const origins = (tree: FakeNode) =>
      findAll(tree, (n) => n.tag === 'button' && String(n.attrs['data-focus'] ?? '').startsWith('inbox-origin:')).map((n) => n.text);
    const rows = (tree: FakeNode) => findAll(tree, (n) => n.attrs['data-inbox-entry'] != null).map((n) => n.attrs['data-inbox-entry']);
    const { h, data, inboxState } = harness(entries);
    const tree = T.surface(h, data);
    expect(origins(tree)).toEqual(['All (3)', 'Yours (1)', 'Imported (1)', 'Track findings (1)', 'Has proposal (0)']);
    const labels = findAll(tree, (n) => String(n.attrs.class ?? '').startsWith('plans-inbox-origin')).map((n) => n.text);
    expect(labels).toEqual(['Yours', 'Issue import', 'Track finding']);
    inboxState.origin = 'yours';
    expect(rows(T.surface(h, data))).toEqual(['OWN-1']);
    inboxState.origin = 'other';
    expect(rows(T.surface(h, data))).toEqual(['ISSUE-1']);
    // Nothing imported: no button for it.
    const plain = harness([entries[0], entries[2]]);
    expect(origins(T.surface(plain.h, plain.data))).toEqual(['All (2)', 'Yours (1)', 'Track findings (1)', 'Has proposal (0)']);
  });

  it('scopes selection strictly to shownList (never drops off-page rows), clears on search, and keeps bulkError visible', async () => {
    const entries = Array.from({ length: 60 }, (_, i) => makeInboxEntry(`P-${i}`));
    // limit=50 renders P-0..P-49, so P-55 is off-page and must not be counted or dropped.
    const { h, data, posts, inboxState } = harness(entries, {
      limit: 50,
      selected: new Set(['P-0', 'P-55']),
    });
    const tree = T.surface(h, data);
    const dropBtn = findAll(tree, (n) => n.tag === 'button' && n.text.startsWith('Drop selected'))[0];
    expect(dropBtn.text).toBe('Drop selected (1)');
    await (dropBtn.attrs.onclick as () => Promise<void>)();
    expect(posts[0].body.ids).toEqual(['P-0']);

    // Typing in search clears selection and bulkError.
    const search = findAll(tree, (n) => n.tag === 'input' && n.attrs.type === 'search')[0];
    (search.attrs.oninput as (e: { target: { value: string } }) => void)({ target: { value: 'abc' } });
    expect((inboxState.selected as Set<string>).size).toBe(0);
    expect(inboxState.bulkError).toBeNull();

    // bulkError remains rendered even when filtered.length === 0.
    const errH = harness([makeInboxEntry('P-1')], { query: 'no-hit', bulkError: 'Not dropped: outdated' });
    const errTree = T.surface(errH.h, errH.data);
    const alert = findAll(errTree, (n) => n.attrs.role === 'alert')[0];
    expect(alert?.text).toBe('Not dropped: outdated');
  });
});
