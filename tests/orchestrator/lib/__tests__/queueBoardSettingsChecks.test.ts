// =============================================================
// queueBoardSettingsChecks.test.ts: UXD-5, Settings, Checks and Cloud without clutter (plans/ui-ux-dypdykk 1.6, G-11).
//
// Why: Settings had six unbalanced tabs (Safety had no control of its own), read-only rows mixed in with live switches,
// and "Has effect only when" links to internal keys that Settings never draws. Checks hid its own model (it reads the
// project's checks, it does not run them) in a title, drew a status table right above four tabs for the same groups, and
// used 17 overlapping badge words. Upgrade drift, duplicate hooks and old scratch had no place on the board at all.
//
// Unit level: the board's classic scripts are read as text, and the functions under test are cut out and run with a
// small stand-in for el (a plain object tree), so no DOM, no server and no process is started.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const BOARD = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = (f: string) => readFileSync(join(BOARD, f), 'utf8');
const SETTINGS = source('settings.js');
const CHECKS = source('checks.js');
const CLOUD = source('cloud.js');
const START = source('start.js');
/** The code without its line comments, so a word in a comment never counts as drawn text. */
const code = (text: string) => text.replace(/^\s*\/\/.*$/gm, '').replace(/^\s*\/?\*.*$/gm, '');

/** One top-level function or const of a board script, from its declaration to the next top-level declaration. */
function part(text: string, name: string): string {
  const start = text.search(new RegExp(`^(?:(?:async )?function ${name}\\(|const ${name} =)`, 'm'));
  expect(start, name).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const end = rest.search(/^(?:async )?function |^const |^let |^\/\*\*|^\/\/ /m);
  return end < 0 ? text.slice(start) : text.slice(start, start + 1 + end);
}

/** Runs the named parts of a script with the given stand-ins and returns them by name. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function load(text: string, names: string[], deps: Record<string, unknown> = {}): Record<string, any> {
  const body = `${names.map((n) => part(text, n)).join('\n')}\nreturn { ${names.join(', ')} };`;
  return new Function(...Object.keys(deps), body)(...Object.values(deps));
}

type Node = { tag: string; props: Record<string, unknown>; children: unknown[]; open?: boolean; addEventListener: () => void };
/** The stand-in for the board's el: a plain tree; false and null children are dropped, arrays flattened. */
const el = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): Node => ({
  tag,
  props: props ?? {},
  children: children.flat(Infinity).filter((c) => c != null && c !== false),
  addEventListener: () => {},
});
/** Every text in a tree (props.text and plain string children), in order. */
function texts(n: unknown): string[] {
  if (n == null) return [];
  if (typeof n === 'string') return [n];
  if (Array.isArray(n)) return n.flatMap(texts);
  const node = n as Node;
  return [...(typeof node.props?.text === 'string' ? [node.props.text] : []), ...(node.children ?? []).flatMap(texts)];
}
/** Every node in a tree, depth first. */
function nodes(n: unknown): Node[] {
  if (n == null || typeof n !== 'object') return [];
  if (Array.isArray(n)) return n.flatMap(nodes);
  const node = n as Node;
  return [node, ...(node.children ?? []).flatMap(nodes)];
}

/** The board's registry view, as /api/settings sends it (public rows only). */
const view = SV.settingsView({ config: KK.merge(KK.STANDARD, {}), queue: { tasks: [] }, migrations: true, publicOnly: true });
const d = { registry: view, field: [{ name: 'maxConcurrent' }] };

describe('UXD-5 Settings: four balanced tabs and one Diagnostics & config file fold (acceptance 1)', () => {
  const S = load(SETTINGS, ['SETTINGS_TABS', 'DIAG_TITLE', 'DIAG_PARTS']);

  it('four tabs with the agreed names, and every registry category in exactly one of them', () => {
    expect(S.SETTINGS_TABS.map((x: { text: string }) => x.text)).toEqual(['Run & Cost', 'Quality & Safety', 'Git & Push', 'Board & Interface']);
    const cats = S.SETTINGS_TABS.flatMap((x: { parts: string[] }) => x.parts.filter((p) => p.startsWith('cat:')));
    expect([...cats].sort()).toEqual(R.CATEGORIES.map((c: { id: string }) => `cat:${c.id}`).sort());
  });

  it('Help and Demo are in no tab and not on top of every tab; Help is the "?" in the panel header', () => {
    const parts = S.SETTINGS_TABS.flatMap((x: { parts: string[] }) => x.parts);
    expect(parts).not.toContain('help');
    expect(parts.filter((p: string) => p === 'demo')).toHaveLength(1);
    const draw = code(part(SETTINGS, 'drawSettings'));
    expect(draw).not.toMatch(/helpSection\(\)|demoSettingsSection\(\)/);
    expect(draw).toMatch(/settingsHelpButton\(\)/);
    expect(part(SETTINGS, 'settingsHelpButton')).toMatch(/id: 'settings-open-help'/);
  });

  it('the diagnostics parts sit in the one fold under the tabs, never in a tab, and the fold is closed by default', () => {
    expect(S.DIAG_TITLE).toBe('Diagnostics & config file');
    expect(S.DIAG_PARTS).toEqual(['helperAdd', 'helperRuns', 'modules', 'setup', 'rules']);
    const parts = S.SETTINGS_TABS.flatMap((x: { parts: string[] }) => x.parts);
    for (const p of S.DIAG_PARTS) expect(parts, p).not.toContain(p);
    // foldable is closed unless this viewer opened it before (isOpen), and settingsBody draws it after every tab.
    expect(part(SETTINGS, 'settingsParts')).toMatch(/foldable\('diagnostics', 'all', DIAG_TITLE, sections\)/);
    expect(code(part(SETTINGS, 'settingsBody'))).toMatch(/SETTINGS_TABS\.map\([\s\S]*\),\s*parts\.diagnostics\(\),\s*\);/);
  });

  it('a category keeps its live rows and hands its read-only and file-only rows to the fold', () => {
    const own = load(SETTINGS, ['OWN_SECTION', 'ownSection', 'configRow']);
    const { registryCategory } = load(SETTINGS, ['registryCategory'], {
      el,
      configRow: own.configRow,
      foldable: (_w: string, _id: string, summary: string, content: unknown) => el('details', { text: summary }, content),
      registryField: (r: { key: string }) => el('div', { 'data-key': r.key }),
    });
    let moved = 0;
    for (const c of view.categories) {
      const aside: { key: string }[][] = [];
      const drawn = registryCategory(c, d, {}, () => false, (rows: { key: string }[]) => aside.push(rows));
      const kept = nodes(drawn).map((n) => n.props['data-key']).filter(Boolean);
      const set = aside.flat().map((r) => r.key);
      moved += set.length;
      for (const key of set) {
        const r = c.rows.find((x: { key: string }) => x.key === key);
        expect(r.edit, key).not.toBe('set');
        expect(kept, key).not.toContain(key);
      }
      for (const key of kept) {
        const r = c.rows.find((x: { key: string }) => x.key === key);
        expect(r.edit === 'set' || r.hidden || own.ownSection(key) || key === 'limits.maxConcurrent', key).toBeTruthy();
      }
    }
    // The registry has read-only and file-only public rows today, so the fold is not empty.
    expect(moved).toBeGreaterThan(0);
  });

  it('no "Has effect only when" link points to a setting Settings does not draw (the gateQueue.slots dead link)', () => {
    const base = load(SETTINGS, ['OWN_PARTS', 'ownTarget', 'settingShown']);
    const { requiresLine } = load(SETTINGS, ['requiresLine'], {
      el,
      settingShown: base.settingShown,
      settingLink: (key: string, text: string) => el('a', { 'data-link': key, text }),
    });
    const shown = new Set(view.categories.flatMap((c: { rows: { key: string }[] }) => c.rows.map((r) => r.key)));
    const rows = view.categories.flatMap((c: { rows: unknown[] }) => c.rows) as { key: string; requires?: { key: string }[] }[];
    let checked = 0;
    for (const r of rows.filter((x) => x.requires?.length)) {
      const links = nodes(requiresLine(r, d)).map((n) => n.props['data-link']).filter(Boolean);
      for (const q of r.requires ?? []) {
        const ok = shown.has(q.key) || !!base.ownTarget(q.key);
        expect(links.includes(q.key), `${r.key} -> ${q.key}`).toBe(ok);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
    const slots = rows.find((x) => x.key === 'gateQueue.slots');
    expect(slots?.requires?.map((q) => q.key)).toContain('gateQueue.enabled');
    expect(shown.has('gateQueue.enabled')).toBe(false);
    expect(nodes(requiresLine(slots, d)).some((n) => n.tag === 'a')).toBe(false);
    expect(texts(requiresLine(slots, d)).join('')).toMatch(/gateQueue\.enabled/);
  });

  it('auto-accept rules fold while the switch is off, and the mascot is one row', () => {
    const aa = part(SETTINGS, 'autoAcceptSection');
    expect(aa).toMatch(/'details',\s*\{ id: 'aa-rules', class: 'settings-fold aa-rules', open: !!r\.enabled \}/);
    expect(aa).toMatch(/enabled\.checked = true;\s*rules\.open = true;/);
    const m = part(SETTINGS, 'mascotRow');
    expect(m).toMatch(/el\('div', \{ class: 'setting-control' \}, figureSwitch\(\), speech\)/);
    expect(m).not.toMatch(/type: 'radio'/);
  });

  it('a locked speech choice says why, beside it and tied to it', () => {
    const mascot = (locked: boolean, hidden = false) => ({
      locked: () => locked,
      isHidden: () => hidden,
      mode: () => 'some',
      setMode: () => {},
      MODE_OPTIONS: [{ val: 'some', text: 'Sometimes' }],
    });
    const run = (m: unknown) =>
      load(SETTINGS, ['mascotRow'], {
        el,
        window: { QueueMascotView: m },
        figureSwitch: () => el('div', {}),
        hideMascotField: () => null,
      }).mascotRow();
    const off = run(mascot(true));
    const select = nodes(off).find((n) => n.tag === 'select');
    const note = nodes(off).find((n) => n.props.id === 'mascot-speech-why');
    expect(select?.props.disabled).toBe(true);
    expect(select?.props['aria-describedby']).toBe('mascot-speech-why');
    expect(note?.props.text).toMatch(/board\.mascot in queue\.config\.json or --mascot off/);
    const on = run(mascot(false));
    expect(nodes(on).find((n) => n.tag === 'select')?.props['aria-describedby']).toBeNull();
    expect(nodes(on).some((n) => n.props.id === 'mascot-speech-why')).toBe(false);
  });
});

describe('UXD-5 Checks: one line on the model, one tab row with dots, five badge words (acceptance 2)', () => {
  it('the header has the title, the "?" that says what the view is, and Rescan config, with no introduction of its own', () => {
    const { checksHeader } = load(CHECKS, ['checksHeader'], {
      el,
      t: { checks: { fetching: false } },
      toggletip: () => el('button', { text: '?' }),
      getChecks: () => {},
      checksAge: () => '2 min ago',
    });
    const head = checksHeader({ scannedAt: '2026-12-17T10:00:00Z' });
    expect(texts(head)).toEqual(['Checks', '?', 'Rescan config', 'Read 2 min ago']);
    expect(code(CHECKS)).not.toMatch(/'Read again'/);
  });

  it('no separate status table: one tab row, each tab with a status dot and its count', () => {
    expect(code(CHECKS)).not.toMatch(/Status per group|checksStrip\(/);
    const C = load(CHECKS, ['CHECKS_SUBS', 'CHECKS_STATUS', 'CHECKS_BADGES', 'checksStatusWord', 'CHECKS_DOT', 'checksTabs'], {
      el,
      tabLabel: (text: string) => el('span', { class: 'tab-label', text }),
      chooseChecksSub: () => {},
      window: { QueueA11y: { tabMeasure: () => null } },
      document: {},
    });
    const rows = [
      { key: 'suggestions', count: 3, status: 'needs' },
      { key: 'inplace', count: 5, status: 'ok' },
      { key: 'guards', count: 0, status: 'off' },
    ];
    const tabs = C.checksTabs(rows, 'suggestions');
    const buttons = nodes(tabs).filter((n) => n.props.role === 'tab');
    expect(buttons).toHaveLength(3);
    for (const [i, b] of buttons.entries()) {
      const dot = nodes(b).find((n) => String(n.props.class ?? '').includes('checks-dot'));
      expect(dot?.props['--p'], rows[i].key).toMatch(/^var\(--color-/);
      expect(texts(b).join('')).toContain(`(${rows[i].count})`);
    }
    expect(texts(buttons[0]).join('')).toContain('needs attention');
    // drawChecks puts the tab row right after the header, with no table before it.
    expect(code(part(CHECKS, 'drawChecks'))).toMatch(/wrap\.append\(checksTabs\(rows, sub\)\);/);
  });

  it('at most five badge words, and every pill in the view comes from checksBadge', () => {
    const C = load(CHECKS, ['CHECKS_BADGES']);
    const words = Object.values(C.CHECKS_BADGES).map((x) => (x as { word: string }).word);
    expect(words).toEqual(['Broken', 'Needs attention', 'Suggested', 'Active', 'Off']);
    const pills = code(CHECKS).split('\n').filter((l) => /checks-pill/.test(l));
    expect(pills).toHaveLength(1);
    expect(pills[0]).toMatch(/^const checksBadge = /);
    expect(code(CHECKS)).not.toMatch(/class: '(?:badge|checks-badge)/);
  });

  it('the quick-gate and ledger-recipes suggestions have their real action in the Action column', () => {
    const C = load(CHECKS, ['checksQuickAddButton', 'checksBuildGate', 'checksButtonOf'], {
      el,
      t: { checks: { busy: null } },
      checksWrite: () => {},
      copyChecksAsk: () => {},
    });
    const quick = C.checksButtonOf({ key: 'quick-gate-add', action: 'quick-gate', quickGate: [{ guard: 'G-1', title: 'x', command: 'npm run lint' }] });
    expect(quick?.props.text).toBe('Add to gates.quick');
    const ledger = C.checksButtonOf({ key: 'ledger-recipes', ledger: { items: [{ key: 'a', proposal: { state: 'add' } }] } });
    expect(ledger?.props.text).toBe('Build as gate');
  });

  it('"Set aside" and "keep as not building" sit in the row\'s ⋯ menu', () => {
    const { checksMoreMenu } = load(CHECKS, ['checksMoreMenu'], {
      el,
      t: { checks: { open: new Set() }, data: { captureAnswers: 'explicit' } },
      checksWrite: () => {},
    });
    const menu = checksMoreMenu({ key: 'k', title: 'A suggestion' });
    expect(menu.tag).toBe('details');
    expect(texts(menu)).toEqual(['⋯', 'Set aside', 'Set aside, keep as not building']);
    expect(code(part(CHECKS, 'checksSuggestionRows'))).not.toMatch(/text: 'Set aside'/);
  });

  it('the inspection queue off names the command, not a setting that is not in Settings', () => {
    const { checksInspectionSection } = load(CHECKS, ['checksInspectionSection'], {
      el,
      checksSectionTitle: (text: string) => [el('h3', { text })],
      checksCommand: (c: string) => el('code', { text: c }),
    });
    const words = texts(checksInspectionSection({ mode: 'off', minRepeats: 2, windowDays: 30 })).join('');
    expect(words).not.toMatch(/Settings turns it on/);
    expect(words).toContain('ravenseat settings set inspection.mode on');
  });

  it('a failure whose guard stayed green on sabotage is not folded as built: it needs a step', () => {
    const { checksInspectionSection } = load(
      CHECKS,
      ['INSPECTION_BADGE', 'INSPECTION_STATUS', 'INSPECTION_ORDER', 'checksNoGuard', 'checksBlindGuard', 'checksHasGuard', 'checksFailureKey', 'checksPlural', 'checksInspectionRow', 'checksInspectionSection'],
      {
        el,
        checksSectionTitle: () => [],
        checksLongList: (o: unknown) => o,
        checksFoldRow: (o: unknown) => o,
      },
    );
    const guard = (n: number, result: string | null, extra: object = {}) => ({ id: `G-${n}`, task: `INSP-${n}`, kind: 'gate', status: 'active', measures: result ? { proof: { result } } : {}, ...extra });
    const guards = [guard(1, 'BLIND'), guard(2, 'CATCHES'), guard(3, null), guard(4, 'BLIND'), { ...guard(4, 'CATCHES'), id: 'G-4b' }, guard(5, 'BLIND', { status: 'retired' })];
    const built = [1, 2, 3, 4, 5].map((n) => ({ id: `S-${n}`, name: `F ${n}`, status: 'built', proposal: `INSP-${n}`, count: 2, incidents: 1 }));
    const list = checksInspectionSection({ mode: 'on', minRepeats: 2, windowDays: 30, entries: [...built, { id: 'S-6', name: 'F 6', status: 'snoozed', count: 2, incidents: 1 }] }, guards)[0];
    const ids = (key: string) => list.groups.find((g: { key: string }) => g.key === key).rows.map((e: { id: string }) => e.id);
    // Another guard of the same task that catches it is enough; a retired one is no guard, blind or not.
    expect(ids('built')).toEqual(['S-2', 'S-3', 'S-4']);
    expect(ids('open')).toEqual(['S-1', 'S-6', 'S-5']);
    const row = (id: string) => list.row(list.groups[0].rows.find((e: { id: string }) => e.id === id));
    expect(row('S-1')).toMatchObject({ badge: 'needs', state: 'Built, guard stayed green on sabotage' });
    expect(row('S-5')).toMatchObject({ badge: 'off', state: 'Built, guard retired' });
  });

  it('3.3 UI fixes (U1-U7): high-contrast dots, inline code, no-task plain text, dep-fix effort, proof badge, folded history, accurate counts', () => {
    // U4: CHECKS_DOT uses foreground --color-on-tone-* tokens rather than pale --color-tone-* backgrounds.
    const { CHECKS_DOT, checksInlineCode } = load(CHECKS, ['CHECKS_DOT', 'checksInlineCode'], { el });
    for (const k of ['high', 'medium', 'low', 'ok']) expect(CHECKS_DOT[k], k).toMatch(/^var\(--color-on-tone-/);

    // U6: inline backtick code spans render as <code> elements without raw backticks.
    const parsed = checksInlineCode('Run `npx vitest run {files}` in CI.');
    expect(nodes(parsed).some((n) => n.tag === 'code' && n.props.text === 'npx vitest run {files}')).toBe(true);
    expect(texts(parsed).join('')).not.toContain('`');

    // U3: Set aside busy state disables dismiss buttons without toggling primary action button.
    const menuMod = load(CHECKS, ['checksMoreMenu'], {
      el,
      t: { checks: { open: new Set(), busy: 'dismiss:k1' }, data: { captureAnswers: 'explicit' } },
      checksWrite: () => {},
    });
    const busyMenu = menuMod.checksMoreMenu({ key: 'k1', title: 'S' });
    const btns = nodes(busyMenu).filter((n) => n.tag === 'button');
    expect(btns.every((b) => b.props.disabled === true)).toBe(true);
    expect(texts(busyMenu)).toContain('Setting aside …');

    // U5: 'no task' in Secret reads is plain text, never a broken task link; log mode shows block command.
    const secMod = load(CHECKS, ['SECRET_READ_RULES', 'checksPlural', 'checksSecretReadsSection'], {
      el,
      checksSectionTitle: (text: string) => [el('h3', { text })],
      checksTable: (_c: string, _h: string[], bodies: unknown[]) => el('table', {}, ...bodies),
      checksTaskLink: (id: string) => el('a', { 'data-task': id, text: id }),
      checksCommand: (c: string) => el('code', { text: c }),
    });
    const secTree = secMod.checksSecretReadsSection({
      mode: 'log',
      days: 7,
      byTrack: [
        { track: 'T-1', count: 1, blocked: 0, rules: ['env-file-read'] },
        { track: 'no task', count: 2, blocked: 0, rules: ['env-dump'] },
      ],
    });
    const taskLinks = nodes(secTree).filter((n) => n.tag === 'a').map((n) => n.props['data-task']);
    expect(taskLinks).toEqual(['T-1']);
    expect(texts(secTree).join(' ')).toContain('ravenseat settings set guards.secretReads block');

    // U7: Guard row surfaces sabotage proof (BLIND / CATCHES) using checksBadge.
    // The row is one line that opens (boardChecksList.test.ts), so its fold is drawn open here.
    const guardMod = load(CHECKS, ['GUARD_KIND', 'CHECKS_BADGES', 'checksNoWrap', 'checksBadge', 'checksPlural', 'checksDay', 'checksGuardRow'], {
      checksFoldRow: (o: { badge: string; build: () => unknown[] }) => el('div', { 'data-badge': o.badge }, ...o.build()),
      el: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]) => ({
        ...el(tag, props, ...children),
        style: { setProperty: () => {} },
        setAttribute: () => {},
      }),
      checksCommand: (c: string) => el('code', { text: c }),
      checksTaskLink: (id: string) => el('a', { text: id }),
    });
    const gRow = guardMod.checksGuardRow({
      id: 'G-1',
      kind: 'gate',
      title: 'Check X',
      built: '2026-12-01',
      measures: { runs: 10, caughtSince: 1, proof: { result: 'BLIND', time: '2026-12-19T10:00:00Z' } },
    });
    expect(texts(gRow).join(' ')).toContain('Proof: BLIND');
    expect(gRow.props['data-badge']).toBe('needs');

    // Accurate tab counts: Suggestions excludes quiet ideas; In place counts rows; Guards excludes retired/rejected/snoozed.
    const stripMod = load(CHECKS, ['CHECKS_SUBS', 'CHECKS_LEVELS', 'CHECKS_STATUS', 'checksPlural', 'checksAge', 'checksStripRows'], {
      checksGoTo: () => {},
      openDecisions: () => {},
    });
    const rows = stripMod.checksStripRows({
      scannedAt: '2026-12-20T10:00:00Z',
      suggestions: [
        { key: 'a', priority: 'high', state: 'open', applies: true, title: 'A' },
        { key: 'b', priority: 'low', state: 'open', applies: true, quiet: true, title: 'B' },
      ],
      found: {
        ci: [{ host: 'GitHub Actions' }],
        kinds: [{ title: 'Tests', places: [{ where: 'ci' }, { where: 'gate' }] }],
      },
      guards: {
        guards: [
          { id: 'G-1', status: 'active', measures: { proof: { result: 'BLIND' } } },
          { id: 'G-2', status: 'retired' },
        ],
      },
      inspection: {
        mode: 'on',
        entries: [
          { id: 'F-1', status: 'due', name: 'Lint', lastSeen: '2026-12-20T09:00:00Z' },
          { id: 'F-2', status: 'rejected', name: 'Old' },
          { id: 'F-3', status: 'snoozed', name: 'Later' },
        ],
      },
    });
    const byKey = Object.fromEntries(rows.map((r: { key: string; count: number; status: string }) => [r.key, r]));
    expect(byKey.suggestions.count).toBe(1);
    expect(byKey.inplace.count).toBe(3);
    expect(byKey.guards.count).toBe(2);
    expect(byKey.guards.status).toBe('needs');
  });
});

describe('UXD-5 G-11: upgrade and tidy health only when present (acceptance 3)', () => {
  const { healthLines } = load(SETTINGS, ['HEALTH_BYTES', 'healthLines']);
  const MB = 1024 * 1024;

  it('nothing shows when everything is fine, or when the server sends none of the fields', () => {
    expect(healthLines()).toEqual([]);
    expect(healthLines({ update: { drift: [] }, setup: { duplicateHooks: null }, tidy: { worktrees: 0 } })).toEqual([]);
    expect(healthLines({ tidy: { scratch: { bytes: 100 * MB }, idleAgents: { bytes: 5 * MB } } })).toEqual([]);
  });

  it('version drift, duplicate hooks and scratch or idle agents over 100 MB each give one line', () => {
    const drift = healthLines({ update: { drift: [{ kind: 'restart', running: '0.31.0', installed: '0.32.0' }, { kind: 'repo', installed: '0.32.0', repo: '0.33.0' }] } });
    expect(drift).toHaveLength(2);
    expect(drift[0]).toMatch(/0\.31\.0.*0\.32\.0.*restart Claude Code/);
    expect(drift[1]).toMatch(/0\.33\.0/);
    expect(healthLines({ setup: { duplicateHooks: { message: 'hooks run twice', fix: 'ravenseat setup --settings' } } })).toEqual([
      'Duplicate hooks: hooks run twice. Fix: ravenseat setup --settings.',
    ]);
    const tidy = healthLines({ tidy: { command: 'ravenseat tidy', scratch: { bytes: 150 * MB, size: '150 MB' }, idleAgents: { bytes: 300 * MB } } });
    expect(tidy).toEqual([
      'Old task scratch: 150 MB can be removed. ravenseat tidy --scratch lists it first.',
      'Idle agent worktrees: 300 MB can be removed. ravenseat tidy --idle-agents lists it first.',
    ]);
  });

  it('the update banner, the Setup row and the Tidy row use it', () => {
    expect(part(START, 'drawUpdateBanner')).toMatch(/healthLines\(\{ update: n \}\)/);
    expect(part(SETTINGS, 'tidySection')).toMatch(/healthLines\(\{ tidy: x \}\)/);
    expect(part(SETTINGS, 'OWN_PARTS')).toMatch(/healthLines\(\{ setup: d\.setup \}\)/);
  });
});

describe('UXD-5 Cloud: a heading, Refresh, clickable ids and one help line', () => {
  it('the view has an h2 Cloud and a Refresh button, and the bundle ids are task links', () => {
    const draw = part(CLOUD, 'drawCloudQueue');
    expect(draw).toMatch(/el\('h2', \{ class: 'decide-heading', text: 'Cloud' \}\)/);
    expect(draw).toMatch(/text: fetchingCloud \? 'Refreshing …' : 'Refresh'/);
    expect(part(CLOUD, 'cloudRow')).toMatch(/cloudTaskId\(id\)/);
    expect(part(CLOUD, 'cloudTaskId')).toMatch(/checksTaskLink\(id\)/);
  });

  // BOARD-CLOUD-INTRO-1: one line above the list says what the tab is for; what a cloud run does is behind its "?".
  it('one intro line of at most 20 words and its "?" are drawn, also with no task for the cloud', () => {
    const drawn: unknown[] = [];
    const { drawCloudQueue } = load(CLOUD, ['CLOUD_INTRO', 'drawCloudQueue'], {
      el,
      t: { cloudQueue: { data: { bundles: [], sessions: 0, max: 3, pushed: true }, error: null }, perId: new Map(), data: { baseBranch: 'main' } },
      main: { append: (...n: unknown[]) => drawn.push(...n) },
      fetchingCloud: false,
      toggletip: (id: string) => el('button', { id }),
    });
    drawCloudQueue();
    const help = nodes(drawn).filter((n) => String(n.props.class ?? '').includes('cloud-help'));
    expect(help).toHaveLength(1);
    const line = texts(help[0]).join(' ').trim();
    expect(line).toMatch(/local queue.*in the cloud.*in parallel/);
    expect(line.split(/\s+/).length).toBeLessThanOrEqual(20);
    expect(nodes(help[0]).filter((n) => n.tag === 'button').map((n) => n.props.id)).toEqual(['cloud.page']);
    expect(texts(drawn)).toContain('No cloud-suitable tasks now.');
  });

  it('the "?" says where it runs, how it comes back and what it costs, in at most 3 sentences', () => {
    const { HELP_TEXTS } = load(source('helptexts.js'), ['HELP_TEXTS']);
    const { tip, more } = HELP_TEXTS['cloud.page'];
    const all = `${tip} ${more.text}`;
    expect(all.match(/\.(\s|$)/g)!.length).toBeLessThanOrEqual(3);
    for (const fact of ['cloud session', 'pushed to the base branch', 'ravenseat cloud collect', "plan's usage limits", 'not measured']) expect(all).toContain(fact);
  });
});
