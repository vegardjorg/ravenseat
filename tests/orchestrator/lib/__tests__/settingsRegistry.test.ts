// =============================================================
// settingsRegistry.test.ts: every setting has one row in lib/settingsRegistry.js, and every row is complete.
//
// Why: the settings lived in five places with explanations in three (code comments, the example file, queue.md), and
// those had drifted. The registry is the one list the board, the CLI, the docs and doctor will read (plans/
// innstillinger-vurdering-2026-11-12.md, tasks 3 to 7). This test is the coverage gate: a new key in STANDARD, a new
// limit, a new cloud setting, board switch or module without a row turns it red, and so does a row without an
// explanation, a full-only row without its reason, or a row that weakens a guard without the three warning texts.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const GU = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js') as any;
const BASE = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js') as any;
const CS = require('../../../../plugin/scripts/orchestrator/lib/cloudSetup.js') as any;
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

type Row = {
  key: string;
  category: string;
  level: string;
  modes: string[];
  fullWhy: string | null;
  store: string;
  edit: string;
  type: string;
  title: string;
  explanation: string;
  defaultByMode: Record<string, unknown> | null;
  choices: unknown[] | null;
  weakens: ((v: unknown, std: unknown) => boolean) | null;
  protects: string | null;
  whyNot: string | null;
  changes: string | null;
};
const ROWS: Row[] = R.SETTINGS;
const INTERNAL: string[] = R.INTERNAL;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The leaf keys of STANDARD: an object with keys is walked, anything else (lists, null, {}) is a leaf. */
function leaves(o: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isObject(v) && Object.keys(v).length) out.push(...leaves(v, key));
    else out.push(key);
  }
  return out;
}

/** A key is covered by a row with that key, or by an `object` row (or internal entry) above it. */
const coveredBy = (key: string, keys: { key: string; object: boolean }[]) =>
  keys.some((r) => r.key === key || (r.object && key.startsWith(`${r.key}.`)));
const ROW_KEYS = () => [
  ...ROWS.map((r) => ({ key: r.key, object: r.type === 'object' })),
  ...INTERNAL.map((key) => ({ key, object: true })),
];

/** The STANDARD value at a dotted key ("features.plans.legal" finds the key "plans.legal" under features). */
function at(o: unknown, key: string): unknown {
  if (!isObject(o)) return undefined;
  if (key in o) return o[key];
  const parts = key.split('.');
  for (let i = 1; i < parts.length; i++) {
    const head = parts.slice(0, i).join('.');
    if (head in o) return at(o[head], parts.slice(i).join('.'));
  }
  return undefined;
}

/** The default of a row: the mode-free STANDARD value, or the limit's default. */
function standardOf(r: Row): unknown {
  if (r.key.startsWith('limits.')) {
    const name = r.key.slice('limits.'.length);
    return name in BASE.DEFAULT_LIMITS ? BASE.DEFAULT_LIMITS[name] : undefined;
  }
  return at(QC.STANDARD, r.key);
}

describe('coverage: every setting has a row', () => {
  it('every leaf key in STANDARD', () => {
    const keys = ROW_KEYS();
    expect(leaves(QC.STANDARD).filter((k) => !coveredBy(k, keys))).toEqual([]);
  });

  it('every limit (LIMIT_NAME and LIMIT_EXTRA) as limits.<name>', () => {
    const keys = ROW_KEYS();
    const names = [...GU.LIMIT_NAME, ...GU.LIMIT_EXTRA].map((n: string) => `limits.${n}`);
    expect(names.filter((k: string) => !coveredBy(k, keys))).toEqual([]);
  });

  it('every cloud setting and module', () => {
    const keys = ROW_KEYS();
    const wanted = [
      ...CS.CLOUD_SETTINGS.map((s: { key: string }) => `cloud.${s.key}`),
      ...Object.keys(QC.FEATURES).map((k) => `features.${k}`),
    ];
    expect(wanted.filter((k) => !coveredBy(k, keys))).toEqual([]);
  });

  it('no row or internal entry points at a key that does not exist', () => {
    const limitKeys = new Set([...GU.LIMIT_NAME, ...GU.LIMIT_EXTRA].map((n: string) => `limits.${n}`));
    const queueOnly = new Set(R.QUEUE_ONLY);
    for (const r of ROWS) {
      if (r.key.startsWith('limits.')) expect(limitKeys.has(r.key), r.key).toBe(true);
      else if (queueOnly.has(r.key)) expect(r.store, r.key).toBe('queue');
      else expect(at(QC.STANDARD, r.key), r.key).not.toBe(undefined);
    }
    for (const k of INTERNAL) expect(at(QC.STANDARD, k), k).not.toBe(undefined);
  });

  it('each key has exactly one row, and none is both a row and internal', () => {
    const keys = ROWS.map((r) => r.key);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect(INTERNAL.filter((k) => keys.includes(k))).toEqual([]);
  });
});

describe('every row is complete', () => {
  const CATEGORY_IDS = R.CATEGORIES.map((c: { id: string }) => c.id);

  it('the seventeen categories, each with a title and at least one row', () => {
    expect(R.CATEGORIES).toHaveLength(17);
    for (const c of R.CATEGORIES) {
      expect(c.title, c.id).toMatch(/\S/);
      expect(ROWS.some((r) => r.category === c.id), c.id).toBe(true);
    }
  });

  // The grouping review of 2026-11-17 (H2, L1, M7): "Gates and checks" held 55 rows and "Review and agents" 32, so the
  // owner split them. No key changed; only the group a row is shown in.
  it('the split groups: gates, tests and evidence, the Checks tab and learning, scope and catalog', () => {
    expect(R.CATEGORIES.map((c: { id: string }) => c.id)).toEqual([
      'project', 'limits', 'load', 'gates', 'tests', 'learning', 'files', 'guards', 'permissions', 'push', 'private', 'review',
      'scope', 'board', 'cloud', 'plans', 'history',
    ]);
    const title = (id: string) => R.CATEGORIES.find((c: { id: string }) => c.id === id).title;
    expect(title('gates')).toBe('Gates');
    expect(title('tests')).toBe('Tests and evidence');
    expect(title('learning')).toBe('Checks tab and learning');
    expect(title('scope')).toBe('Scope and catalog');
    expect(title('files')).toBe('File and read guards');
    expect(title('guards')).toBe('Command and secret guards');
    const cat = (k: string) => (ROWS.find((x) => x.key === k) as Row).category;
    for (const k of ['gates.redOnBase', 'gates.redOnBaseStrict', 'testWeakening.enabled', 'qa.autoCommand'])
      expect(cat(k), k).toBe('tests');
    for (const k of ['checksPanel.mode', 'checksPanel.marker', 'gates.fromKnownBugs', 'inspection.mode', 'learning.proposals', 'learning.idleGuardDays'])
      expect(cat(k), k).toBe('learning');
    for (const k of ['scopeNotes.drift', 'scopeNotes.driftWarn', 'catalog.index', 'catalog.checks', 'catalog.captureAnswers'])
      expect(cat(k), k).toBe('scope');
    for (const k of ['gates.quick', 'baseGate.enabled', 'gateEvidence.mode', 'fixPlateau']) expect(cat(k), k).toBe('gates');
    for (const k of ['helpers', 'reviewers', 'planReview.mode', 'review.catchableBy']) expect(cat(k), k).toBe('review');
    for (const k of ['protectedPaths', 'gitSurface', 'controlFiles.guard', 'readGuard.blockLines', 'reads.mode', 'hotspots'])
      expect(cat(k), k).toBe('files');
    for (const k of ['secretScan.enabled', 'secretScan.atReceive', 'deployCommands', 'approvals.ask', 'agentGuard.enabled', 'agentPushBlock.enabled'])
      expect(cat(k), k).toBe('guards');
    // Every key of these families in its group: nothing left behind.
    for (const r of ROWS) {
      if (r.key.startsWith('learning.') || r.key.startsWith('inspection.')) expect(r.category, r.key).toBe('learning');
      if (r.key.startsWith('scopeNotes.') || r.key.startsWith('catalog.')) expect(r.category, r.key).toBe('scope');
      if (r.key.startsWith('testWeakening.') || r.key.startsWith('qa.')) expect(r.category, r.key).toBe('tests');
      if (r.key.startsWith('readGuard.') || r.key.startsWith('controlFiles.')) expect(r.category, r.key).toBe('files');
      // SU-1 item 3: secretScan.testPrefix is back with the other secretScan rows.
      if (r.key.startsWith('secretScan.') || r.key.startsWith('agentGuard.')) expect(r.category, r.key).toBe('guards');
    }
  });

  // SU-1 item 3 (plans/innstillinger-ux-brukerhistorier-2026-12-05.md, section 3): 52 rows came in 12 days and none was
  // checked for its group. A row whose key starts with one of these prefixes must land in this category; the first
  // match wins, so an exception is named before its family, with its reason.
  it('placement: the known key families land in their category', () => {
    const PLACE: [string, string][] = [
      // How the orchestrator talks and asks (no Chat group yet; that is the tab work of SU-2): Board and advice.
      ['ownerQuestions.', 'board'],
      ['communication.', 'board'],
      ['secretScan.', 'guards'],
      // The review items and review.requireFindings decide whether a merge stops: Merge and push, next to merge.partialStop.
      ['reviewItems.', 'push'],
      ['review.requireFindings', 'push'],
      ['review', 'review'],
      // The away loop is about how long work runs: Limits and cost, next to the night run.
      ['awayLoop.', 'limits'],
      // Drawn in the Queue and context tab (the Auto-accept section), so its category is in that tab too.
      ['proposals.autoAccept.', 'limits'],
      ['ownership.foreignStop', 'push'],
      ['resume.', 'project'],
      ['guards.askRepeatHint', 'guards'],
    ];
    for (const r of ROWS) {
      const hit = PLACE.find(([p]) => r.key.startsWith(p));
      if (hit) expect(r.category, r.key).toBe(hit[1]);
    }
  });

  // SU-1 item 2 (plans/innstillinger-ux-brukerhistorier-2026-12-05.md, recommendation 2): basic means "what a new user
  // needs", not "safe to show". The rows a first project misses are basic; the niche and look-only ones are Advanced.
  // The count stays small: the six own-group main switches above (owner decision 2026-11-18) plus the goal rows.
  it('basic is what a new user needs: the goal rows are basic, the niche ones Advanced, at most 24 in all', () => {
    const level = (k: string) => (ROWS.find((x) => x.key === k) as Row).level;
    for (const k of ['productionBranch', 'baseGate.timeoutSec', 'deployCommands', 'migrations.folder', 'push.pr', 'ownerQuestions.mode', 'communication.mode'])
      expect(level(k), k).toBe('basic');
    for (const k of ['projectName', 'scopeNotes.ignoreNames', 'scopeNotes.drift', 'checksPanel.marker', 'plans.inboxTriage'])
      expect(level(k), k).toBe('advanced');
    expect(ROWS.filter((r) => r.level === 'basic').length).toBeLessThanOrEqual(24);
  });

  // SU-1 item 6 (US3, "my gates keep timing out"): the rows say time limit and timeout, not budget, and the base row,
  // which the track gate also falls back to, is the Basic one, so it is drawn first.
  it('the gate time limits say so in plain words, the base row first', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    expect(row('baseGate.timeoutSec').title).toBe('Gate time limit (seconds)');
    for (const k of ['baseGate.timeoutSec', 'gates.timeoutSec', 'doneCheck.timeoutSec']) {
      expect(row(k).title, k).toMatch(/time limit/);
      expect(row(k).title, k).not.toMatch(/budget/);
      expect(row(k).explanation, k).toMatch(/timeout/);
    }
    const gates = ROWS.filter((r) => r.category === 'gates');
    const shown = [...gates.filter((r) => r.level === 'basic'), ...gates.filter((r) => r.level !== 'basic')].map((r) => r.key);
    expect(shown.indexOf('baseGate.timeoutSec')).toBeLessThan(shown.indexOf('gates.timeoutSec'));
  });

  it('the split groups are not nearly all Advanced: each has a basic row, and none holds more than 25 rows (files 26)', () => {
    // Agent guards (29 rows, all Advanced) was split too (owner decision 2026-11-18): File and read guards and Command
    // and secret guards, each with its main switch under Basic. Files may hold 26 since READ-TRIM-SETTINGS-1 (the three
    // readGuard trim rows, owner 18.12; all internal, so the public Files table stays short).
    for (const id of ['gates', 'tests', 'learning', 'review', 'scope', 'files', 'guards']) {
      const mine = ROWS.filter((r) => r.category === id);
      expect(mine.length, id).toBeLessThanOrEqual(id === 'files' ? 26 : 25);
      expect(mine.some((r) => r.level === 'basic'), id).toBe(true);
    }
  });

  it('the three sources of guard proposals share one group and one note about the cap of three', () => {
    const learning = R.CATEGORIES.find((c: { id: string }) => c.id === 'learning');
    expect(learning.note).toMatch(/three/);
    for (const k of ['inspection.mode', 'gates.fromKnownBugs', 'learning.proposals']) expect(learning.note, k).toContain(k);
    for (const c of R.CATEGORIES) if (c.note != null) expect(typeof c.note, c.id).toBe('string');
  });

  it('the visible labels are in English', () => {
    expect(R.LABELS).toMatchObject({ advanced: 'Advanced', fullOnly: 'Full mode only' });
  });

  it('known values in each field, and a title and an explanation on every row', () => {
    for (const r of ROWS) {
      expect(CATEGORY_IDS, r.key).toContain(r.category);
      expect(['basic', 'advanced'], r.key).toContain(r.level);
      expect(r.modes.length, r.key).toBeGreaterThan(0);
      for (const m of r.modes) expect(['lite', 'full'], r.key).toContain(m);
      expect(['config', 'queue'], r.key).toContain(r.store);
      expect(['set', 'file', 'read'], r.key).toContain(r.edit);
      expect(['onoff', 'integer', 'number', 'text', 'choice', 'list', 'object'], r.key).toContain(r.type);
      expect(r.title, r.key).toMatch(/\S/);
      expect(r.explanation, r.key).toMatch(/\S{3}/);
      expect(r.explanation, r.key).toMatch(/[.)]$/);
    }
  });

  it('modes ["full"] has fullWhy, and only such rows have it', () => {
    for (const r of ROWS) {
      const fullOnly = r.modes.length === 1 && r.modes[0] === 'full';
      if (fullOnly) expect(r.fullWhy, r.key).toMatch(/\S{3}/);
      else expect(r.fullWhy, r.key).toBe(null);
    }
  });

  it('a choice row lists its choices, and the default is one of them', () => {
    for (const r of ROWS.filter((x) => x.type === 'choice')) {
      expect(Array.isArray(r.choices) && r.choices.length > 1, r.key).toBe(true);
      const std = standardOf(r);
      if (std !== undefined) expect(r.choices, r.key).toContain(std);
      for (const v of Object.values(r.defaultByMode ?? {})) expect(r.choices, r.key).toContain(v);
    }
  });

  it('a row that weakens has protects, whyNot and changes, and its own default never weakens', () => {
    for (const r of ROWS.filter((x) => x.weakens)) {
      expect(typeof r.weakens, r.key).toBe('function');
      expect(r.protects, r.key).toMatch(/\S{3}/);
      expect(r.whyNot, r.key).toMatch(/\S{3}/);
      expect(r.changes, r.key).toMatch(/\S{3}/);
      const std = standardOf(r);
      expect(r.weakens?.(std, std), `${r.key} at its default`).toBe(false);
      for (const v of Object.values(r.defaultByMode ?? {})) expect(r.weakens?.(v, v), `${r.key} ${v}`).toBe(false);
    }
    // A row without weakens has no dialog, so no whyNot or changes; it may still say what it protects against (M1).
    for (const r of ROWS.filter((x) => !x.weakens)) {
      expect([r.whyNot, r.changes], r.key).toEqual([null, null]);
    }
  });
  it('secretScan.testPrefix: an unsafe prefix is named (weakens), by the same rule receive uses (IN-11 review M1)', () => {
    const w = ROWS.find((r) => r.key === 'secretScan.testPrefix')?.weakens;
    // Provider-looking prefixes (round 2 L1) are unsafe too: a real GitHub, Slack, GitLab or npm token starts with them.
    for (const v of [' ', 'e', 'eyJhb', 'fake', 'fa-', 'ghp_', 'xoxb-', 'glpat-', 'npm_']) expect(w?.(v, 'fake-'), JSON.stringify(v)).toBe(true);
    for (const v of ['', 'fake-', 'test_', 'dummy_']) expect(w?.(v, 'fake-'), JSON.stringify(v)).toBe(false);
  });

  // M1 (plans/gjennomgang-friksjon-innstillinger-2026-11-17.md, bolk 5b): the board shows "Protects against: ..." under
  // a row and `ravenseat settings <key>` prints it, so the text must be one short sentence.
  it('protects is one short sentence, on every row that weakens and on the guards that do not, never on advice', () => {
    const withProtects = ROWS.filter((x) => x.protects != null);
    for (const r of withProtects) {
      const t = String(r.protects);
      expect(t.length, r.key).toBeLessThanOrEqual(140);
      expect(t, r.key).toMatch(/^[A-Z].*\.$/);
      expect(t.slice(0, -1), `${r.key}: one sentence`).not.toMatch(/[.!?]\s/);
      expect(t, r.key).not.toMatch(/[\u2013\u2014]/);
    }
    for (const r of ROWS.filter((x) => x.weakens)) expect(r.protects, r.key).toMatch(/\S{3}/);
    // Guards without a weakening value (a list or a number that stops, asks or checks) say it too.
    for (const k of ['gates.full', 'gates.quick', 'gates.redOnBase', 'readGuard.blockLines', 'deployCommands', 'migrations.allowedEnvironment'])
      expect(ROWS.find((x) => x.key === k)?.protects, k).toMatch(/\S{3}/);
    // More rows protect than weaken.
    expect(withProtects.length).toBeGreaterThan(ROWS.filter((x) => x.weakens).length);
  });

  it('no en or em dashes in any text', () => {
    for (const r of ROWS) {
      for (const t of [r.title, r.explanation, r.fullWhy, r.protects, r.whyNot, r.changes]) {
        expect(String(t ?? ''), r.key).not.toMatch(/[\u2013\u2014]/);
      }
    }
  });
});

// M3 (plans/gjennomgang-friksjon-innstillinger-2026-11-17.md, owner decision): some rows have an effect only while another
// one is on, and that was hidden. `requires` names the parents ("key" = it must be on, "key=value" = it must have that
// value). Data for the surfaces only: no default and no behavior changes with it.
describe('requires: a row that has an effect only while another one is on (M3)', () => {
  const byKey = new Map(ROWS.map((r) => [r.key, r]));
  /** "key" or "key=value" as { key, value } (value null: the parent must be on). */
  const parse = (entry: string) => {
    const i = entry.indexOf('=');
    return i < 0 ? { key: entry, value: null } : { key: entry.slice(0, i), value: entry.slice(i + 1) };
  };
  const reqOf = (r: Row | undefined): string[] | null => (r as unknown as { requires?: string[] | null })?.requires ?? null;
  const withRequires = () => ROWS.filter((r) => reqOf(r));

  it('is null or a non-empty frozen list on every row', () => {
    for (const r of ROWS) {
      const req = (r as unknown as { requires?: unknown }).requires;
      expect(req === null || Array.isArray(req), `${r.key}: requires is null or a list`).toBe(true);
      if (!Array.isArray(req)) continue;
      expect(req.length, r.key).toBeGreaterThan(0);
      expect(Object.isFrozen(req), r.key).toBe(true);
    }
  });

  it('every requires key is a row, never the row itself, and a value is one the parent can have', () => {
    for (const r of withRequires()) {
      for (const entry of reqOf(r) ?? []) {
        const { key, value } = parse(entry);
        const parent = byKey.get(key);
        expect(parent, `${r.key} requires ${key}, which is no row`).toBeTruthy();
        expect(key, r.key).not.toBe(r.key);
        if (!parent || value === null) continue;
        const options =
          parent.type === 'onoff'
            ? ['on', 'off']
            : (parent.choices ?? []).map((c) => (c === true ? 'on' : c === false ? 'off' : String(c)));
        expect(options, `${r.key} requires ${entry}`).toContain(value);
      }
    }
  });

  it('every entry of the REQUIRES table is a row, so a misspelled key cannot drop out unseen', () => {
    for (const key of Object.keys(R.REQUIRES)) expect(byKey.has(key), `REQUIRES ${key} is no row`).toBe(true);
    expect(withRequires().length).toBe(Object.keys(R.REQUIRES).length);
  });

  it('no cycles: following requires never comes back to the row', () => {
    const walk = (key: string, path: string[]): void => {
      expect(path, `a cycle: ${[...path, key].join(' -> ')}`).not.toContain(key);
      for (const e of reqOf(byKey.get(key)) ?? []) walk(parse(e).key, [...path, key]);
    };
    for (const r of withRequires()) walk(r.key, []);
  });

  it('a parent in another group, or one a mode of the row does not have, is named in the explanation', () => {
    for (const r of withRequires()) {
      for (const entry of reqOf(r) ?? []) {
        const parent = byKey.get(parse(entry).key);
        if (!parent) continue;
        const elsewhere = parent.category !== r.category || r.modes.some((m) => !parent.modes.includes(m));
        if (elsewhere) expect(r.explanation, `${r.key} needs ${parent.key} from ${parent.category}`).toContain(parent.key);
      }
    }
  });

  it('the dependencies of finding M3, read in the code, are data', () => {
    const req = (key: string) => reqOf(byKey.get(key));
    expect(req('catalog.checkStop')).toEqual(['catalog.checks']);
    expect(req('scopeNotes.driftGapFiles')).toEqual(['scopeNotes.driftGap']);
    expect(req('scopeNotes.driftGapShare')).toEqual(['scopeNotes.driftGap']);
    expect(req('push.ciWatchIntervalSec')).toEqual(['push.ciWatch=github']);
    expect(req('push.ciWatchTimeoutMin')).toEqual(['push.ciWatch=github']);
    expect(req('learning.dbProbes')).toEqual(['inspection.mode', 'learning.repeats']);
    expect(req('learning.recipeDamping')).toEqual(['inspection.mode', 'learning.repeats']);
    expect(req('learning.recipeMinProposals')).toEqual(['learning.recipeDamping']);
    expect(req('push.ownerAsk')).toEqual(['push.mode=owner']);
    expect(req('features.plans.legal')).toEqual(['features.plans']);
    // Read in the code and left out on purpose: the strict mode stops every fix without red on base (doctor warns),
    // the night window also splits the usage in Statistics, the catalog index reads ignoreNames, and
    // `ravenseat instructions` measures against the limits with the advice off. learning.proposals also feeds the
    // catalog rule gates, so it needs no learning.repeats.
    for (const k of ['gates.redOnBaseStrict', 'limits.nightWindow', 'scopeNotes.ignoreNames', 'instructionSize.maxLines', 'learning.proposals'])
      expect(req(k), k).toBeNull();
  });

  // Moved from settingsRegistrySplit.test.ts (DUP-1), which held them in its SPLIT-1 snapshot: every REQUIRES entry as it
  // stood after the split. A new entry passes; an entry here that is dropped or changed is red. When one is changed on
  // purpose, change it here too.
  it('keeps every REQUIRES entry from the split unchanged', () => {
    const one = (parent: string, ...keys: string[]) => keys.map((k) => [k, [parent]] as [string, string[]]);
    const pinned: [string, string[]][] = [
      ['fixRound.continueMaxContextK', ['fixRound.continueWithinMin']],
      ['gateEvidence.external', ['gateEvidence.mode=external']],
      ...one('gates.runner=clean', 'gates.clean.dependencies', 'gates.clean.copy', 'gates.clean.include', 'gates.clean.kinds', 'gates.clean.keepOnRed'),
      ...one('baseGate.enabled', 'baseGate.commands', 'baseGate.flakyRerun'),
      ...one('testWeakening.enabled', 'testWeakening.focusStop', 'testWeakening.findingLog', 'testWeakening.markers', 'testWeakening.silentSkip'),
      ['checksPanel.marker', ['checksPanel.mode']],
      ...one('inspection.mode', 'inspection.minRepeats', 'inspection.windowDays'),
      ...one('learning.repeats', 'learning.windowDays', 'learning.areaRepeats', 'learning.projectRepeats', 'learning.guardFailedMarker'),
      ['learning.dbProbes', ['inspection.mode', 'learning.repeats']],
      ['learning.recipeDamping', ['inspection.mode', 'learning.repeats']],
      ['learning.recipeMinProposals', ['learning.recipeDamping']],
      ['learning.recipeMinProposalsDb', ['learning.recipeDamping', 'learning.dbProbes']],
      ['learning.recipeMinAccepted', ['learning.recipeDamping']],
      ['agentGuard.except', ['agentGuard.enabled']],
      ['push.ownerAsk', ['push.mode=owner']],
      ...one('push.ciWatch=github', 'push.ciWatchIntervalSec', 'push.ciWatchTimeoutMin'),
      ['push.ciProofWorkflows', ['push.ciProof']],
      ['push.prepushRequired', ['push.ciProof']],
      ...one('migrations.folder', 'migrations.filePattern', 'migrations.blockSize', 'migrations.pushTimeoutSec'),
      ...one('proposals.autoAccept.enabled', 'proposals.autoAccept.classes', 'proposals.autoAccept.maxEstimateMin', 'proposals.autoAccept.maxValue'),
      ...one('scopeNotes.driftGap', 'scopeNotes.driftGapFiles', 'scopeNotes.driftGapShare'),
      ['catalog.checkStop', ['catalog.checks']],
      ...one('features.plans', 'features.plans.legal', 'features.plans.launch', 'features.plans.documents'),
      ...one('loadGuard.adaptive', 'loadGuard.minSlots', 'loadGuard.allSlotsFreeMemoryPct', 'loadGuard.allSlotsCpuPct', 'loadGuard.minSlotsCpuPct'),
      ...one('gateQueue.enabled', 'gateQueue.slots', 'gateQueue.heavyAfterSec', 'gateQueue.agingMin', 'gateQueue.staleMin', 'gateQueue.maxWaitMin'),
      ...one('gateQueue.enabled', 'gateQueue.stuckMin', 'gateQueue.fastSlots', 'gateQueue.fastMaxFiles', 'gateQueue.fastMaxMin', 'processGuard.heavyQueue'),
      ['stateSnapshots.tiers', ['stateSnapshots.enabled']],
      ...one('silentSnapshot.enabled', 'silentSnapshot.keep', 'silentSnapshot.maxKB'),
      ['processGuard.sweep', ['processGuard.register']],
      ['processGuard.autoKill', ['processGuard.sweep']],
      ...one('permissions.enabled', 'permissions.queueRead', 'permissions.queueWork', 'permissions.gitLocal', 'permissions.folders', 'permissions.checkpoints', 'permissions.tests'),
    ];
    // SETTINGS-CUT-B2: 72 -> 70, the two retired decisionSignals thresholds; the rest: 70 -> 68 (scopeNotes.folderDepth,
    // catalog.gateAfter).
    expect(pinned).toHaveLength(68);
    expect(new Set(pinned.map(([k]) => k)).size).toBe(68);
    for (const [key, needs] of pinned) expect(R.REQUIRES[key], key).toEqual(needs);
  });
});

describe('the weakening rows from the design', () => {
  /** [key, a weaker value] for every setting the design says weakens a guard when changed from its default. */
  const WEAKER: [string, unknown][] = [
    ['protectedPaths', []],
    // SEC-EASE-3 (owner 17.12): warn is the gitSurface default now, so only off is weaker.
    ['gitSurface', 'off'],
    ['dependencyFiles', 'warn'],
    ['secretScan.enabled', false],
    ['testWeakening.enabled', false],
    ['testWeakening.focusStop', false],
    ['baseGate.enabled', false],
    ['push.mode', 'threshold'],
    ['push.controlsWarning', false],
    ['claudeFingerprint', false],
    ['controlFiles.guard', false],
    ['controlFiles.fingerprint', false],
    ['guardLog.enabled', false],
    ['push.ownerAsk', false],
    ['gates.fromKnownBugs', 'auto'],
    ['gateEvidence.mode', 'external'],
    ['gateEvidence.mode', 'off'],
    ['usageLimit.pause', false],
    ['proposals.autoAccept.enabled', true],
    ['reviewers', { K: [], U: [], D: [], 'D+': ['reviewer'] }],
    ['ownership.sharedPatchCollides', false],
    ['mode', 'lite'],
    ['cloud.collect', 'auto'],
    ['tracks.autoMerge', true],
  ];

  it.each(WEAKER)('%s = %j weakens', (key, value) => {
    const r = ROWS.find((x) => x.key === key);
    expect(r, key).toBeTruthy();
    expect(r?.weakens?.(value, standardOf(r as Row)), key).toBe(true);
  });

  // SEC-EASE-1 (owner 17.12): off is the shipped default now, so off is no weakening; on to off still weakens.
  it('approvals.protectedGrantDialog: off is the default, and off from on still weakens', () => {
    const r = ROWS.find((x) => x.key === 'approvals.protectedGrantDialog');
    expect(standardOf(r as Row)).toBe('off');
    expect(r?.weakens?.('off', 'off')).toBe(false);
    expect(r?.weakens?.('off', 'on')).toBe(true);
  });

  it('a stronger or equal value never weakens', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    expect(row('gitSurface').weakens?.('stop', 'warn')).toBe(false);
    const paths = QC.STANDARD.protectedPaths;
    expect(row('protectedPaths').weakens?.([...paths, 'extra/'], paths)).toBe(false);
    const more = { ...QC.STANDARD.reviewers, D: ['reviewer', 'reviewer-security'] };
    expect(row('reviewers').weakens?.(more, QC.STANDARD.reviewers)).toBe(false);
    expect(row('push.mode').weakens?.('owner', 'owner')).toBe(false);
    expect(row('approvals.protectedGrantDialog').weakens?.('on', 'on')).toBe(false);
    expect(row('approvals.protectedGrantDialog').weakens?.('on', 'off')).toBe(false);
  });

  // ASK-OFF (owner decision 10.12, om-ea7fa0959be1): approvals.ask is off by default. Off never weakens against an off
  // default (doctor and the board list nothing), off from on weakens (the confirm, lib/settingsView.js needsConfirm),
  // and on never weakens (no confirm). Judged against both standards, so it holds before and after the default moves.
  it('ASK-OFF: approvals.ask off weakens only against on, and on never weakens', () => {
    const r = ROWS.find((x) => x.key === 'approvals.ask') as Row;
    expect(r.weakens?.(false, false)).toBe(false);
    expect(r.weakens?.(false, true)).toBe(true);
    expect(r.weakens?.(true, false)).toBe(false);
    expect(r.weakens?.(true, true)).toBe(false);
    expect(r.explanation).toMatch(/^Off by default\./);
    expect(r.whyNot).toMatch(/\S{3}/);
    expect(r.changes).toMatch(/agents stay denied/);
  });

  it('B4: ownership.sharedPatchCollides is an advanced guard row, full mode only, with its reason', () => {
    const r = ROWS.find((x) => x.key === 'ownership.sharedPatchCollides') as Row;
    expect(r).toMatchObject({ category: 'files', level: 'advanced', modes: ['full'], type: 'onoff', edit: 'set', store: 'config' });
    expect(r.fullWhy).toMatch(/shared_patch/);
    expect(r.weakens?.(true, true)).toBe(false);
  });

  it('owner decision 2026-11-12: mode lite and cloud.collect auto weaken; the other choices do not', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    expect(row('mode').weakens?.('full', 'full')).toBe(false);
    expect(row('mode').weakens?.('lite', 'lite')).toBe(false);
    for (const v of ['off', 'ask']) expect(row('cloud.collect').weakens?.(v, 'ask'), v).toBe(false);
    expect(row('cloud.collect').weakens?.('auto', 'auto')).toBe(false);
  });

  it('L2: the idle guard line is one row, learning.idleGuardDays (0 is off); the old learning.idleGuardInfo has no row', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row | undefined;
    expect(row('learning.idleGuardInfo')).toBe(undefined);
    expect(QC.STANDARD.learning.idleGuardInfo).toBe(undefined);
    expect(row('learning.idleGuardDays')).toMatchObject({ type: 'integer', category: 'learning' });
    expect(row('learning.idleGuardDays')?.requires ?? []).toEqual([]);
    expect(row('learning.idleGuardDays')?.explanation).toMatch(/0 turns it off/);
    expect(row('learning.idleGuardDays')?.explanation).toMatch(/learning\.idleGuardInfo/);
    // The old key in a file still turns the line off, as config() reads it.
    expect(QC.resolveOwn(QC.merge(QC.STANDARD, { learning: { idleGuardInfo: false } }), { learning: { idleGuardInfo: false } }).learning.idleGuardDays).toBe(0);
    expect(QC.resolveOwn(QC.merge(QC.STANDARD, {}), {}).learning.idleGuardDays).toBe(7);
  });

  it('owner decision 2026-11-17: the advisory rows are no weakening (a card, an order, an INFO line, a log row), guardLog keeps its mark', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    // None of these stops, asks or denies anything: off is less advice, not a weaker guard, so no slide, no banner row
    // and no doctor settings line.
    for (const k of ['learning.quickGateCard', 'learning.ciParityLift', 'learning.idleGuardDays', 'testWeakening.findingLog']) {
      expect(row(k), k).toBeTruthy();
      expect(row(k).weakens, k).toBe(null);
      expect(row(k).protects, k).toBe(null);
    }
    // guardLog.enabled keeps it until the two weeks of measuring the overrides are over (owner decision 2026-11-17).
    expect(row('guardLog.enabled').weakens?.(false, true)).toBe(true);
    // The rows the Checks tab's "a guard did not hold" stands on keep it too.
    expect(row('learning.repeats').weakens?.(false, true)).toBe(true);
    expect(row('learning.guardFailedMarker').weakens?.(false, true)).toBe(true);
  });

  it('instructionSize.mode off is no weakening: the instruction size rows are advice, not a guard', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    for (const k of ['instructionSize.mode', 'instructionSize.maxLines', 'instructionSize.maxChars']) {
      expect(row(k), k).toBeTruthy();
      expect(row(k).weakens, k).toBe(null);
      // Owner decision 2026-11-12: all three under Advanced, in Board and advice.
      expect(row(k).level, k).toBe('advanced');
      expect(row(k).category, k).toBe('board');
    }
    expect(row('instructionSize.mode').choices).toEqual(['warn', 'off']);
    expect(QC.STANDARD.instructionSize).toEqual({ mode: 'warn', maxLines: 200, maxChars: 40000 });
  });

  // Compaction focus (owner decision 02.12.2026): always on since SETTINGS-CUT-A2; the switch is retired, not a row.
  it('compact.focus is retired: no row, no default, listed as retired', () => {
    expect(ROWS.find((x) => x.key === 'compact.focus')).toBeUndefined();
    expect(QC.STANDARD.compact).toBeUndefined();
    expect(QC.RETIRED_SETTINGS['compact.focus']).toMatch(/^on/);
  });

  it('owner decision 2026-11-12: guidance quiet and kickstart gates are no weakenings', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    expect(row('guidance').weakens).toBe(null);
    // kickstart gates writes gates.quick and gates.full; neither row weakens, and kickstart never asks for the flags.
    expect(row('gates.quick').weakens).toBe(null);
    expect(row('gates.full').weakens).toBe(null);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('node:path');
    expect(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'kickstart.mjs'), 'utf8')).not.toContain('guardWeakening');
  });

  // SEC-EASE-3: the gitSurface line changes to toBeNull() with the WIRE line that removes its defaultByMode.
  it('lite softens dependencyFiles by default (defaultByMode follows config()); the gitSurface row follows its own default', () => {
    expect(ROWS.find((x) => x.key === 'dependencyFiles')?.defaultByMode).toEqual({ lite: 'warn', full: 'stop' });
    expect(ROWS.find((x) => x.key === 'gitSurface')?.defaultByMode).toBeNull();
  });
});

describe('lite scope in the registry follows what lite really has (finding 5)', () => {
  it('features.plans and reviewer-light work in lite; maxDPlus and maxPerDomain are full mode only', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    expect(row('features.plans').modes).toEqual(['lite', 'full']);
    expect(row('helpers').modes).toEqual(['lite', 'full']);
    expect(row('limits.maxDPlus').modes).toEqual(['full']);
    expect(row('limits.maxPerDomain').modes).toEqual(['full']);
  });

  // Friction review 22.11: rows that do nothing in lite are full only there, with the reason in one line.
  it('the plan review needs the intake triage (off in lite) and plans.checkpoint is skipped by the lite skill', () => {
    const row = (k: string) => ROWS.find((x) => x.key === k) as Row;
    for (const k of ['planReview.mode', 'planReview.classes']) {
      expect(row(k).modes, k).toEqual(['full']);
      expect(row(k).fullWhy, k).toMatch(/intake triage is off in lite/);
    }
    expect(row('plans.checkpoint').modes).toEqual(['full']);
    expect(row('plans.checkpoint').fullWhy).toMatch(/lite/);
  });
});

describe('the config table in queue.md follows the registry (step 11)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path');
  const docs = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'docs');
  const queueMd = fs.readFileSync(path.join(docs, 'queue', 'configuration.md'), 'utf8').replace(/\r\n/g, '\n');
  // SETTINGS-HIDE-1: the public rows under "## Configuration", the internal ones under "## Internal settings" (last).
  const start = queueMd.indexOf('\n## Configuration\n');
  const split = queueMd.indexOf('\n## Internal settings\n');
  // One `### <category title>` table per category that has rows of that kind, in the registry's order.
  const partsOf = (text: string) =>
    text.split('\n### ').slice(1).map((p: string) => ({ title: p.split('\n')[0].trim(), body: p }));
  const publicParts = partsOf(queueMd.slice(start, split));
  const internalParts = partsOf(queueMd.slice(split));
  const tableRows = (body: string) =>
    body
      .split('\n')
      .filter((l: string) => l.startsWith('| `'))
      .map((l: string) => {
        const cells = l.split(/(?<!\\)\|/).slice(1, -1).map((c: string) => c.trim());
        return { keys: [...cells[0].matchAll(/`([^`]+)`/g)].map((m) => m[1]), marks: cells[cells.length - 1] };
      });
  const titlesWith = (rows: Row[]) =>
    R.CATEGORIES.filter((c: { id: string }) => rows.some((r) => r.category === c.id)).map((c: { title: string }) => c.title);

  it('the public part comes first, the internal part last, each a table per category that has rows, in the registry order', () => {
    expect(start).toBeGreaterThan(0);
    expect(split).toBeGreaterThan(start);
    expect(queueMd.slice(split + 1).includes('\n## ')).toBe(false);
    expect(publicParts.map((p: { title: string }) => p.title)).toEqual(titlesWith(R.PUBLIC_SETTINGS));
    expect(internalParts.map((p: { title: string }) => p.title)).toEqual(titlesWith(ROWS.filter((r) => !R.isPublic(r.key))));
  });

  it('every registry key is in the table of its category, once, public or internal as the registry says, with its marks', () => {
    const seen = new Map<string, number>();
    const check = (parts: { title: string; body: string }[], publicPart: boolean) => {
      for (const part of parts) {
        const c = R.CATEGORIES.find((x: { title: string }) => x.title === part.title);
        for (const row of tableRows(part.body)) {
          for (const key of row.keys) {
            const r = ROWS.find((x) => x.key === key);
            expect(r, `${key} in the ${c.id} table is no registry key`).toBeTruthy();
            if (!r) continue;
            expect(r.category, key).toBe(c.id);
            expect(R.isPublic(key), `${key}: ${publicPart ? 'public' : 'internal'} table`).toBe(publicPart);
            seen.set(key, (seen.get(key) ?? 0) + 1);
            expect(row.marks.includes('Advanced'), `${key}: Advanced`).toBe(r.level === 'advanced');
            expect(row.marks.includes('Full mode only'), `${key}: Full mode only`).toBe(r.modes.length === 1 && r.modes[0] === 'full');
            expect(row.marks.includes('queue.json'), `${key}: queue.json`).toBe(r.store === 'queue');
          }
        }
      }
    };
    check(publicParts, true);
    check(internalParts, false);
    for (const r of ROWS) expect(seen.get(r.key), `${r.key} in the table`).toBe(1);
  });

  it('guide.md and full-mode.md link the table', () => {
    for (const f of ['guide.md', 'full-mode.md'])
      expect(fs.readFileSync(path.join(docs, f), 'utf8'), f).toMatch(/\]\(queue\.md#configuration\)/);
  });
});

// PERM-3 (plans/orchestrator-permissions-2026-12-07.md, section 8; owner answers 07.12, Q1: stored per person in
// queue.json): the category Permission prompts with the master switch and six group switches. Rows only: nothing reads
// them yet (PERM-4 and on write the rules), but every allowance has an off switch the owner can see.
describe('PERM-3: the Permission prompts category, its master switch and the six groups', () => {
  const row = (k: string) => ROWS.find((x) => x.key === k) as Row & { requires: string[] | null };
  const HELP: [string, boolean][] = [
    ['permissions.enabled', true],
    ['permissions.queueRead', true],
    ['permissions.queueWork', true],
    ['permissions.gitLocal', true],
    ['permissions.folders', true],
    ['permissions.checkpoints', true],
    ['permissions.tests', false],
  ];
  // The help lines of the plan, word for word.
  const LINES: Record<string, string> = {
    'permissions.enabled':
      'Ravenseat keeps a small set of allow and ask rules in your .claude/settings.local.json so queue work runs without a prompt for every step. Off: Ravenseat removes every rule it wrote and adds none; your own rules stay.',
    'permissions.queueRead':
      'Queue commands that only read (show, info, state, since, stats, cost, doctor, checks, decide list) run without a prompt.',
    'permissions.queueWork':
      'Queue commands that change only the local queue (add, edit, fill, start, receive, merge, triage, gates, test, question, resolve, handover and similar) run without a prompt. Overrides such as --force, --allow-* and --by owner still ask you.',
    'permissions.gitLocal':
      'Local git steps run without a prompt: git add, git commit, git worktree add and prune, git fetch, git branch for a new branch. Push, reset --hard, clean, branch -D and worktree remove still ask.',
    'permissions.folders':
      "Queue worktrees and the data folder that lie outside the project become working folders (file access only, no settings are loaded from them), so reading and editing a track's files does not ask.",
    'permissions.checkpoints':
      'Ask rules for the steps that must have your yes: force push, publishing to GitHub, deleting branches and worktrees, reset --hard, clean, installing packages, stopping other programs. They hold even if the plugin is turned off.',
    'permissions.tests':
      "The project's own test commands from queue.config.json (gates.quick and gates.full, as written) run without a prompt when called directly. Prefer ravenseat test and ravenseat gates, which are covered by queue work.",
  };

  it('the category sits right after Command and secret guards, titled Permission prompts', () => {
    const ids = R.CATEGORIES.map((c: { id: string }) => c.id);
    expect(ids.indexOf('permissions')).toBe(ids.indexOf('guards') + 1);
    expect(R.CATEGORIES.find((c: { id: string }) => c.id === 'permissions').title).toBe('Permission prompts');
  });

  it('the seven rows: on/off switches in the category, stored per person, settable, with the help lines of the plan', () => {
    expect(ROWS.filter((r) => r.category === 'permissions').map((r) => r.key)).toEqual(HELP.map(([k]) => k));
    for (const [k] of HELP) {
      const r = row(k);
      expect(r, k).toBeTruthy();
      expect(r.type, k).toBe('onoff');
      expect(r.store, k).toBe('queue');
      expect(r.edit, k).toBe('set');
      expect(r.modes, k).toEqual(['lite', 'full']);
      expect(r.explanation, k).toBe(LINES[k]);
    }
    // The master is the one basic row; the groups are Advanced under it.
    expect(row('permissions.enabled').level).toBe('basic');
    for (const [k] of HELP.slice(1)) expect(row(k).level, k).toBe('advanced');
  });

  it('defaults as planned: every group on except the test commands, in STANDARD (no queue-only key)', () => {
    for (const [k, on] of HELP) expect(standardOf(row(k)), k).toBe(on);
    expect(QC.STANDARD.permissions).toEqual({
      enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: true, checkpoints: true, tests: false,
    });
    for (const [k] of HELP) expect(R.QUEUE_ONLY, k).not.toContain(k);
  });

  it('checkpoints weakens when turned off, with its three warning texts; no other row of the category weakens', () => {
    const cp = row('permissions.checkpoints');
    expect(cp.weakens?.(false, true)).toBe(true);
    expect(cp.weakens?.(true, true)).toBe(false);
    expect(cp.protects).toMatch(/\S{3}/);
    expect(cp.whyNot).toMatch(/\S{3}/);
    expect(cp.changes).toMatch(/\S{3}/);
    for (const [k] of HELP.filter(([x]) => x !== 'permissions.checkpoints')) expect(row(k).weakens, k).toBeNull();
  });

  it('each group requires the master switch, and the master requires nothing', () => {
    expect(row('permissions.enabled').requires).toBeNull();
    for (const [k] of HELP.slice(1)) expect(row(k).requires, k).toEqual(['permissions.enabled']);
  });
});

describe('tracks.autoMerge (AM-1, owner decision 08.12)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
  const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
  const row = ROWS.find((x) => x.key === 'tracks.autoMerge') as Row;

  it('is off by default, and on is a weakened guard (settings set needs --i-understand --by owner)', () => {
    expect(QC.STANDARD.tracks.autoMerge).toBe(false);
    expect(row).toBeTruthy();
    expect(row.weakens?.(true, false)).toBe(true);
    expect(row.weakens?.(false, false)).toBe(false);
  });

  it('doctor says in one own line what on gives up, and not again in the shared WARN line', () => {
    const tracks = { ...QC.STANDARD.tracks, launch: ['node', 'launch.mjs'], autoMerge: true };
    const rows = SV.doctorRows({ config: { ...QC.STANDARD, tracks } }) as { status: string; message: string; fix: string | null }[];
    const own = rows.filter((r) => /TRACKS AUTO-MERGE ON/.test(r.message));
    expect(own).toHaveLength(1);
    expect(own[0].status).toBe('WARN');
    expect(own[0].message).toMatch(/without the agent guards/);
    expect(own[0].message).toMatch(/nobody sees their code before it is on the base branch/);
    expect(own[0].fix).toMatch(/settings set tracks\.autoMerge off/);
    expect(rows.filter((r) => /guard\(s\) weaker/.test(r.message) && /tracks\.autoMerge/.test(r.message))).toEqual([]);

    const off = SV.doctorRows({ config: { ...QC.STANDARD, tracks: { ...tracks, autoMerge: false } } }) as { message: string }[];
    expect(off.filter((r) => /AUTO-MERGE/.test(r.message))).toEqual([]);
  });
});

// FR-22: the free-disk floor is one row in Machine load, an integer in GB, default 5 (STANDARD.loadGuard), a guard that
// names what it protects.
describe('loadGuard.minFreeDiskGb (FR-22)', () => {
  it('is a load row with a title, an explanation naming the tidy command, and the default 5', () => {
    const r = ROWS.find((x) => x.key === 'loadGuard.minFreeDiskGb');
    expect(r).toMatchObject({ category: 'load', type: 'integer' });
    expect(r?.title).toMatch(/disk/i);
    expect(r?.explanation).toMatch(/tidy --execute/);
    expect(standardOf(r as Row)).toBe(5);
  });
});

// SETTINGS-HIDE-1 (owner 14.12, phase 1 of the settings cut): only the CORE rows are public; every other row is internal
// (read, never listed). The ratchet: the public count may only go down. A cut that removes a public row lowers the
// number here in the same commit; raising it needs the owner's yes.
// GUARD-RETIRE-B5b (owner answer GUARD-REGISTRY-2-COST, 14.12): the retired cost guard's public row left: 47 -> 46.
const PUBLIC_MAX = 48; // +2 ISSUES-POLL-1 (owner 18.12, "a setting, open and reachable on the board"): issues.poll.enabled and .interval // +1 owner 15.12: push.prepushRequired, the on/off switch for the pre-push block
// PARTIAL-SPLIT-1 (owner yes 15.12): 414 -> 415 for the internal row merge.partialSplit.
// GATE-AUTO-RECV (PL-AUTONOMY-1 step 2): 416 -> 417 for the internal row autonomy.transitions, the one key its mission names.
// SETTINGS-CUT-B1R (bundle B1, the rest): metrics.idleGapMin, queue.missionInlineMax and awayLoop.maxHours: 417 -> 414.
// SETTINGS-CUT-B2 (bundle B2, round 1): mission.riskFirst, decisionSignals.deleteMin/.bigDiffLines, plans.postCheck,
// plans.tolerance, shape.nudge and six planChecks keys: 414 -> 402.
// OWNER-FIRST-SETTINGS-1 (approved 16.12): 403 -> 405 for the internal rows ownerFirst.enabled and ownerQuestions.popup.
// GUARD-RETIRE-B5b: the cost guard's two rows (mode and factor) left: 405 -> 403.
// SETTINGS-CUT-B2-REST (bundle B2, the rest): 4 scopeNotes, 8 catalog, notBuilding.match, mission.toolCatalog and the
// four triage rule keys: 404 -> 386.
// PUSH-CHAT-1 (owner 16.12, "Push in chat, yes"; mission mark om-24ce1462777d): +1 for the internal row push.chatWord.
// OWNER-YES-1 (owner 17.12, "Make a hidden setting ... Default loose"; mission mark om-dcee76a67f4e): +1 for the
// internal row approvals.assent (added by its wiring at merge).
const ROWS_MAX = 407; // +4 CLIENT-LAUNCH-WIRE-1 (orchestrator fix round 1, owner answer relayed 19.12): clients.codex|antigravity.autoLaunch and .launch // +1 owner 18.12 via orchestrator fix round (AUDIT-1812D-SMALL-1): qa.auto // +4 owner 18.12: readGuard.trim, .trimLines, .trimPatterns, sessionLog.warnMb (READ-TRIM-SETTINGS-1) // +1 owner 18.12 ("Som anbefalt"): mission.outline (CTX-SYMBOL-MAP-1-SETTING) // +2 ISSUES-POLL-1 (owner 18.12): issues.poll.enabled and .interval, public on the board // +1 owner 18.12 ("As recommend 1-4"): worktree.copyFiles (KS-S45) // +1 owner 18.12 ("Yes, raise setting ratchet"): board.editor (ECO-6) // +2 GITFLOW-2: merge.strategy, git.commitStyle // +1 owner 17.12: approvals.dialog (NO-DIALOG-1);+1 owner 15.12: push.prepushRequired; +1 owner 16.12: locks (LOCK-SOFT-2); +1 owner 16.12: guards.promptShape (DIALOG-SHAPE-2); +1 owner 16.12: approvals.ownerLine (OWNER-LINE-3); +1 owner 16.12: approvals.protectedGrantDialog (GRANT-DIALOG-OPT-1); +1 owner 16.12: push.chatWord (PUSH-CHAT-1); +1 owner 17.12: approvals.assent (OWNER-YES-1)

describe('public settings: the CORE list and the ratchet (SETTINGS-HIDE-1)', () => {
  it(`the ratchet: at most ${PUBLIC_MAX} public settings`, () => {
    expect(R.PUBLIC_SETTINGS.length).toBeLessThanOrEqual(PUBLIC_MAX);
    expect(R.CORE.length).toBeLessThanOrEqual(PUBLIC_MAX);
  });

  // SETTINGS-CUT-A (phase 2, bundle A1): the 18 board.* toggles are gone (none was public, so PUBLIC_MAX stays 46). The
  // total may only go down too; the next cut lowers ROWS_MAX in its own commit.
  // SETTINGS-CUT-A2 (bundle A2): 13 plans, focus, features and links toggles are gone (none public): 457 -> 444 rows;
  // compact.focus after the owner's grant: 444 -> 443. SETTINGS-CUT-B (bundle B1, round 1): 13 CLI output lines and
  // one-line flags are gone (none public): 443 -> 430. Round 3: ownerQuestions.format, client.shapeLog and
  // testRuns.log (none public): 417 -> 414.
  it(`the ratchet: at most ${ROWS_MAX} rows in all, and no retired setting is a row or a default`, () => {
    expect(R.SETTINGS.length).toBeLessThanOrEqual(ROWS_MAX);
    const retired = Object.keys(QC.RETIRED_SETTINGS);
    // 95: costGuard.mode joined (B7-SETTINGS-PRUNE-PERMS, the cost guard retired in GUARD-RETIRE-B5b).
    expect(retired.length).toBe(95);
    expect(retired.filter((k) => R.rowFor(k))).toEqual([]);
    // Not a default: walked through STANDARD and FEATURES ("features.plans.inbox" is the key "plans.inbox").
    const isDefault = (k: string) =>
      at(QC.STANDARD, k) !== undefined || (k.startsWith('features.') && Object.hasOwn(QC.FEATURES, k.slice('features.'.length)));
    expect(retired.filter(isDefault)).toEqual([]);
    expect(retired.filter((k) => Object.hasOwn(R.REQUIRES, k))).toEqual([]);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const KW = require('../../../../plugin/scripts/orchestrator/lib/settings/keywords.json');
    expect(retired.filter((k) => Object.hasOwn(KW, k))).toEqual([]);
  });

  // SETTINGS-CUT-B1R: a leftover key is named (doctor's INFO line), and the reader keeps the old default.
  it('the B1 rest is retired: a leftover idleGapMin, missionInlineMax or awayLoop.maxHours is named, not read', () => {
    const own = { metrics: { idleGapMin: 30 }, queue: { missionInlineMax: 0 }, awayLoop: { maxHours: 2 } };
    expect(QC.retiredSettings(own).map((s: { key: string }) => s.key)).toEqual([
      'metrics.idleGapMin',
      'queue.missionInlineMax',
      'awayLoop.maxHours',
    ]);
    const merged = QC.merge(QC.STANDARD, {});
    expect(merged.metrics).toEqual({ machineSampleMin: 0 });
    expect(merged.queue).toBeUndefined();
    expect(merged.awayLoop).toEqual({ offer: false });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js');
    const line = OW.awayOfferLine({ cfg: { awayLoop: { offer: true, maxHours: 2 } }, orchestrator: true, isPause: true, state: null });
    expect(line).toContain('(10 h,');
  });

  it('every CORE key is one registry row, listed once, and PUBLIC_SETTINGS is exactly those rows in registry order', () => {
    expect(new Set(R.CORE).size).toBe(R.CORE.length);
    for (const k of R.CORE) expect(ROWS.some((r) => r.key === k), `${k} is a row`).toBe(true);
    expect(R.PUBLIC_SETTINGS.map((r: Row) => r.key)).toEqual(ROWS.filter((r) => R.CORE.includes(r.key)).map((r) => r.key));
    expect(Object.isFrozen(R.CORE) && Object.isFrozen(R.PUBLIC_SETTINGS)).toBe(true);
  });

  it('isPublic follows CORE; every other row is internal and keeps its row (no code path is removed)', () => {
    for (const r of ROWS) expect(R.isPublic(r.key), r.key).toBe(R.CORE.includes(r.key));
    expect(R.isPublic('agentPushBlock.enabled')).toBe(false);
    expect(R.rowFor('agentPushBlock.enabled')).toBeTruthy();
    expect(R.isPublic('no.such.key')).toBe(false);
  });

  it('the safety keys of SETTINGS-PRUNE-1 section 3 stay separate internal rows, none merged into one switch', () => {
    const safety = ['agentPushBlock.enabled', 'agentGuard.enabled', 'controlFiles.guard', 'guards.stateFiles', 'mergeGuard.mode', 'share.trackingGuard'];
    for (const k of safety) {
      expect(R.rowFor(k), k).toBeTruthy();
      expect(R.isPublic(k), k).toBe(false);
    }
  });
});

// ISSUES-POLL-1 (owner 18.12): the issue timer is on the board's settings page as an on/off toggle and an interval
// select (15m to 24h), and a value from either saves through the shared writer.
describe('issues.poll on the board (ISSUES-POLL-1)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
  it('the board lists an on/off toggle (off) and an interval select (1h), both public Board and advice rows', () => {
    const on = ROWS.find((x) => x.key === 'issues.poll.enabled') as Row;
    const every = ROWS.find((x) => x.key === 'issues.poll.interval') as Row;
    expect(on).toMatchObject({ category: 'board', type: 'onoff', store: 'config' });
    expect(every).toMatchObject({ category: 'board', type: 'choice', store: 'config' });
    expect(every.choices).toEqual(['15m', '30m', '1h', '3h', '6h', '12h', '24h']);
    expect(standardOf(on)).toBe(false);
    expect(standardOf(every)).toBe('1h');
    expect(R.isPublic('issues.poll.enabled') && R.isPublic('issues.poll.interval')).toBe(true);
    expect(SV.optionsOf(on)).toEqual(['on', 'off']);
  });
  it('a value saves: on and 3h parse and land in queue.config.json under issues.poll; a bad interval is refused', () => {
    const on = ROWS.find((x) => x.key === 'issues.poll.enabled') as Row;
    const every = ROWS.find((x) => x.key === 'issues.poll.interval') as Row;
    const v1 = SV.parseValue(on, 'on');
    const v2 = SV.parseValue(every, '3h');
    expect(v1.error).toBeUndefined();
    expect(v2.error).toBeUndefined();
    expect(SV.parseValue(every, '5m').error).toBeTruthy();
    let text = SV.setJsonText('{"baseBranch":"main"}\n', ['issues', 'poll', 'enabled'], v1.value);
    text = SV.setJsonText(text, ['issues', 'poll', 'interval'], v2.value);
    expect(JSON.parse(text)).toEqual({ baseBranch: 'main', issues: { poll: { enabled: true, interval: '3h' } } });
  });
});

// OWNER-FIRST-SETTINGS-1 (owner 16.12): the env-only owner-first switch and the popup rule are hidden rows.
describe('owner-first hidden rows (OWNER-FIRST-SETTINGS-1)', () => {
  it.each([
    ['ownerFirst.enabled', true],
    ['ownerQuestions.popup', false],
  ])('%s is an internal on/off row of Board and advice, default %s, neither CORE nor TUNABLE', (key, dflt) => {
    const r = ROWS.find((x) => x.key === key);
    expect(r).toMatchObject({ category: 'board', type: 'onoff' });
    expect(standardOf(r as Row)).toBe(dflt);
    expect(R.isPublic(key)).toBe(false);
    expect(R.CORE.includes(key)).toBe(false);
    expect(R.isTunable(key)).toBe(false);
  });
});

// SETTINGS-TUNE-1 (owner 14.12): the tunable tier, internal rows that are real project or machine tuning. The ratchet:
// the tunable count may only go down, like CORE's. A key that becomes a real public setting moves to CORE (and leaves
// TUNABLE); a key a later cut retires leaves TUNABLE and lowers TUNABLE_MAX in the same task.
const TUNABLE_MAX = 33;

describe('tunable settings: the TUNABLE list and its ratchet (SETTINGS-TUNE-1)', () => {
  it(`the ratchet: at most ${TUNABLE_MAX} tunable settings`, () => {
    expect(R.TUNABLE.length).toBeLessThanOrEqual(TUNABLE_MAX);
  });

  it('every TUNABLE key is one registry row, listed once, never also in CORE; the list is frozen', () => {
    expect(new Set(R.TUNABLE).size).toBe(R.TUNABLE.length);
    for (const k of R.TUNABLE) {
      expect(ROWS.some((r) => r.key === k), `${k} is a row`).toBe(true);
      expect(R.CORE.includes(k), `${k} is not CORE`).toBe(false);
    }
    expect(Object.isFrozen(R.TUNABLE) && Object.isFrozen(R.ADVISED_SETTINGS)).toBe(true);
  });

  it('isTunable follows TUNABLE; a tunable row stays internal (not listed by plain settings or the board)', () => {
    for (const r of ROWS) expect(R.isTunable(r.key), r.key).toBe(R.TUNABLE.includes(r.key));
    expect(R.isTunable('scopeNotes.ignoreNames')).toBe(true);
    expect(R.isPublic('scopeNotes.ignoreNames')).toBe(false);
    expect(R.isTunable('gates.quarantine')).toBe(false);
    expect(R.isTunable('no.such.key')).toBe(false);
  });

  it('a tunable key is written in queue.config.json, and no other row is an object over it (prune would remove it)', () => {
    for (const k of R.TUNABLE) {
      expect(R.rowFor(k).store, k).toBe('config');
      const over = ROWS.filter((r) => r.key !== k && k.startsWith(`${r.key}.`));
      expect(over.map((r) => r.key), k).toEqual([]);
    }
  });

  it('ADVISED_SETTINGS (what settings advise may propose) is the public, the tunable and the advised rows, in registry order', () => {
    const want = ROWS.filter(
      (r) => R.CORE.includes(r.key) || R.TUNABLE.includes(r.key) || typeof (r as Row & { advise?: unknown }).advise === 'function',
    ).map((r) => r.key);
    expect(R.ADVISED_SETTINGS.map((r: Row) => r.key)).toEqual(want);
    // The tunable rows with advice are open to advise again.
    for (const k of ['loadGuard.minFreeMemoryPct', 'gateQueue.enabled'])
      expect(R.ADVISED_SETTINGS.some((r: Row & { advise?: unknown }) => r.key === k && typeof r.advise === 'function'), k).toBe(true);
  });

  // LOCKS-PRUNE-1: locks was in neither CORE nor TUNABLE, so `settings prune --yes` removed a pinned locks.mode hard and
  // the project fell back to soft locks (a weakened guard). Same steps as cli/settings.mjs pruneSettings, without a file.
  it('settings prune --yes keeps a pinned locks.mode hard (locks is tunable)', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
    const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
    const own = { locks: { mode: 'hard' } };
    const text = `${JSON.stringify(own, null, 2)}\n`;
    const set = SV.internalSet({ config: own, own });
    expect(set.map((s: { key: string }) => s.key)).not.toContain('locks');
    let next = text;
    for (const s of set.filter((x: { keep: boolean }) => !x.keep)) next = SV.removeJsonText(next, s.segs);
    expect(JSON.parse(next).locks).toEqual({ mode: 'hard' });
    expect(R.isTunable('locks')).toBe(true);
  });
});

// GUARD-SCAN-FIX-1 (outside audit 17.12): a retired setting (QC.RETIRED_SETTINGS, the one list) that plugin code still
// reads or prints. A read keeps a setting alive that `settings set` no longer accepts, and a printed name tells the user
// to set a key that is ignored (lib/clientCanary.js said "settings set client.canary off"). Seen forms, outside comment
// lines: a property chain `.<a>.<b>` or `?.<a>?.<b>` that ends on the key, and `settings set|get|explain|reset <key>`.
// Known gaps (a reviewer checks them by hand): a bracket read (cfg['client']['canary']), a key built from parts.
describe('no retired setting is read or printed in plugin code (GUARD-SCAN-FIX-1)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const fs = require('node:fs');
  const path = require('node:path');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const SCRIPTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts');
  // lib/queueConfig.js holds RETIRED_SETTINGS and names each key there; it is the list, not a use.
  const LIST_FILE = 'orchestrator/lib/queueConfig.js';
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /**
   * Real uses a track does not own, each with the WIRE line that removes it: `'<file> <key>': [<uses>, <why>]`.
   * autonomi-RV13 (BATCH-S27 reviewer-gap L1): excused by file, key AND count, so a second use in the same file fails,
   * and an entry whose uses are gone fails too (drop it once the WIRE line is applied). Any other use fails.
   * The clientCanary.js entry (GUARD-SCAN-FIX-1) left: its WIRE line is on main, the file no longer names client.canary.
   */
  const KNOWN_USES: Record<string, [number, string]> = {
    // Seen by the quoted form (autonomi-RV13 L2): the board still draws a row and a section for the retired board.mascot
    // (queue-board/board/settings.js OWN_ROWS and OWN_SECTION). Not this track's file: a finding (GUARD-RESTS-1).
    'orchestrator/queue-board/board/settings.js board.mascot': [2, 'the board settings tab keeps a row and a section for the retired board.mascot (finding, GUARD-RESTS-1)'],
  };

  /**
   * The hits `excuses` does not cover, as "<file>:<line> <key>", plus one line per excuse that no longer matches its
   * count (a stale or a short excuse). `hits`: [{ rel, key, line }]. Pure.
   */
  function unexcused(hits: { rel: string; key: string; line: number }[], excuses: Record<string, [number, string]>): string[] {
    const by = new Map<string, { rel: string; key: string; line: number }[]>();
    for (const h of hits) by.set(`${h.rel} ${h.key}`, [...(by.get(`${h.rel} ${h.key}`) ?? []), h]);
    const out: string[] = [];
    for (const [id, list] of by) {
      if (Object.hasOwn(excuses, id) && list.length === excuses[id][0]) continue;
      if (Object.hasOwn(excuses, id)) out.push(`${id}: excused ${excuses[id][0]} use(s), found ${list.length}`);
      else for (const h of list) out.push(`${h.rel}:${h.line} ${h.key}`);
    }
    for (const id of Object.keys(excuses)) if (!by.has(id)) out.push(`${id}: excused but no longer used; drop the KNOWN_USES entry`);
    return out;
  }

  /**
   * The retired keys `text` reads or prints: [{ key, line }]. Comment lines are skipped. Pure.
   * autonomi-RV13 (BATCH-S27 reviewer-gap L2): a quoted dotted key ('client.canary', "client.canary", `client.canary`,
   * as in get('client.canary') or a printed key) is a use too.
   */
  function retiredUses(text: string, keys: string[]): { key: string; line: number }[] {
    const res = keys.map((key) => {
      const segs = key.split('.').map(esc);
      const chain = `(?:\\?\\.|\\.)${segs.join('(?:\\?\\.|\\.)')}(?![\\w$])`;
      const printed = `\\bsettings\\s+(?:set|get|explain|reset)\\s+${esc(key)}(?![\\w.$-])`;
      const quoted = key.includes('.') ? `|['"\`]${esc(key)}['"\`]` : '';
      return { key, re: new RegExp(`${chain}|${printed}${quoted}`) };
    });
    // One pass per line first: most lines name no retired key.
    const any = new RegExp(res.map((r) => `(?:${r.re.source})`).join('|'));
    const out: { key: string; line: number }[] = [];
    String(text)
      .split('\n')
      .forEach((l, i) => {
        if (/^\s*(?:\/\/|\/?\*)/.test(l) || !any.test(l)) return;
        for (const { key, re } of res) if (re.test(l)) out.push({ key, line: i + 1 });
      });
    return out;
  }

  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: { name: string; isDirectory: () => boolean }) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === 'node_modules' || e.name === '__tests__' ? [] : walk(p);
      return /\.(?:js|mjs|cjs)$/.test(e.name) ? [p] : [];
    });

  it('red on a planted read or printed name of a retired key; green on a live key, a comment and a longer key', () => {
    const keys = ['client.canary', 'push.heldLine'];
    expect(retiredUses("const on = cfg.client?.canary !== false;", keys)).toEqual([{ key: 'client.canary', line: 1 }]);
    expect(retiredUses("if (config()?.push?.heldLine) x();", keys)).toEqual([{ key: 'push.heldLine', line: 1 }]);
    expect(retiredUses('const fix = `${cli} settings set client.canary off hides this row`;', keys)).toEqual([{ key: 'client.canary', line: 1 }]);
    expect(retiredUses('const fix = "run ravenseat settings get push.heldLine";', keys)).toEqual([{ key: 'push.heldLine', line: 1 }]);
    expect(retiredUses('// cfg.client.canary was retired (SETTINGS-CUT-B)', keys)).toEqual([]);
    expect(retiredUses(' * settings set client.canary off', keys)).toEqual([]);
    expect(retiredUses('const a = cfg.client.canaryRows; const b = cfg.push.heldLines; settings set client.canaryX on', keys)).toEqual([]);
    expect(retiredUses('const a = cfg.client.waitingLine;', keys)).toEqual([]);
    // autonomi-RV13 L2: a quoted dotted key is a use; a longer quoted key is not.
    expect(retiredUses("const v = get('client.canary');", keys)).toEqual([{ key: 'client.canary', line: 1 }]);
    expect(retiredUses('const k = "push.heldLine";', keys)).toEqual([{ key: 'push.heldLine', line: 1 }]);
    expect(retiredUses('const k = `client.canary`;', keys)).toEqual([{ key: 'client.canary', line: 1 }]);
    expect(retiredUses("const k = 'client.canaryRows'; const j = 'xclient.canary';", keys)).toEqual([]);
  });

  it('autonomi-RV13 L1: an excuse covers its file, key and count only; a second use or a stale excuse fails', () => {
    const one = { rel: 'a.js', key: 'client.canary', line: 3 };
    const excuses: Record<string, [number, string]> = { 'a.js client.canary': [1, 'WIRE x'] };
    expect(unexcused([one], excuses)).toEqual([]);
    expect(unexcused([one, { ...one, line: 9 }], excuses)).toEqual(['a.js client.canary: excused 1 use(s), found 2']);
    expect(unexcused([], excuses)).toEqual(['a.js client.canary: excused but no longer used; drop the KNOWN_USES entry']);
    expect(unexcused([{ ...one, rel: 'b.js' }], excuses)).toEqual(['b.js:3 client.canary', 'a.js client.canary: excused but no longer used; drop the KNOWN_USES entry']);
  });

  it('no file under plugin/scripts reads or prints a key of QC.RETIRED_SETTINGS', () => {
    const keys = Object.keys(QC.RETIRED_SETTINGS);
    const files = walk(SCRIPTS);
    expect(files.length).toBeGreaterThan(100);
    const hits: { rel: string; key: string; line: number }[] = [];
    for (const f of files) {
      const rel = path.relative(SCRIPTS, f).split(path.sep).join('/');
      if (rel === LIST_FILE) continue;
      for (const h of retiredUses(fs.readFileSync(f, 'utf8'), keys)) hits.push({ rel, ...h });
    }
    expect(unexcused(hits, KNOWN_USES), 'a retired setting is ignored; drop the read or the printed name (lib/queueConfig.js RETIRED_SETTINGS)').toEqual([]);
  });
});

describe('the read trim and session log settings (READ-TRIM-SETTINGS-1)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const RT = require('../../../../plugin/scripts/orchestrator/lib/readTrim.js') as any;
  const SL = require('../../../../plugin/scripts/orchestrator/lib/sessionLogSize.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const KEYS = ['readGuard.trim', 'readGuard.trimLines', 'readGuard.trimPatterns', 'sessionLog.warnMb'];

  it('each is a settings row with a title and plain help text', () => {
    for (const k of KEYS) {
      const row = (R.SETTINGS as Row[]).find((r) => r.key === k);
      expect(row, k).toBeTruthy();
      expect(row!.title.length, k).toBeGreaterThan(0);
      expect(row!.explanation.length, k).toBeGreaterThan(20);
    }
    // KS-S58 (review tests#2 L1): the type and the group of each row, so a wrong one (trimLines as text) is caught.
    const shape = (k: string) => {
      const row = (R.SETTINGS as Row[]).find((r) => r.key === k)!;
      return [row.type, row.category];
    };
    expect(shape('readGuard.trim')).toEqual(['onoff', 'files']);
    expect(shape('readGuard.trimLines')).toEqual(['integer', 'files']);
    expect(shape('readGuard.trimPatterns')).toEqual(['list', 'files']);
    expect(shape('sessionLog.warnMb')).toEqual(['number', 'project']);
  });

  it('sessionLog.warnMb 0 turns the warning off, as a number or as the text a settings edit stores', () => {
    expect(SL.thresholdBytes({ sessionLog: { warnMb: 0 } })).toBe(0);
    expect(SL.thresholdBytes({ sessionLog: { warnMb: '0' } })).toBe(0);
    expect(SL.thresholdBytes({ sessionLog: { warnMb: 50 } })).toBe(50 * 1024 * 1024);
    expect(SL.thresholdBytes({ sessionLog: { warnMb: -1 } })).toBe(SL.thresholdBytes({}));
  });

  it('the STANDARD defaults are the ones readTrim.js and sessionLogSize.js use built in', () => {
    const built = RT.trimSettings({});
    expect(QC.STANDARD.readGuard.trim).toBe(built.trim);
    expect(QC.STANDARD.readGuard.trimLines).toBe(RT.TRIM_LINES);
    expect(QC.STANDARD.readGuard.trimPatterns).toEqual([]);
    expect(RT.trimSettings(QC.STANDARD.readGuard)).toEqual(built);
    expect(QC.STANDARD.sessionLog.warnMb).toBe(SL.DEFAULT_MB);
    expect(SL.thresholdBytes(QC.STANDARD)).toBe(SL.thresholdBytes({}));
  });
});

// SETTINGS-DEAD-KEYS-1 (P4 second half, plans/lint-regler-fra-12-rapporter-2026-12-18.md): the other direction of the
// retired check above. (1) A dead row: a registry row whose key no code reads, so `settings set` takes a value that
// changes nothing. (2) A dead board link: the gear's own sections (OWN_PARTS covers/at, OWN_SECTION, ownSection in
// queue-board/board/settings.js) name a key that is no row, so the link and the "change it there" line point at nothing.
// Verified on HEAD ef493185b: 0 dead rows (testChanged.adaptLoad and .testTimeoutSec are read by the repo's own
// scripts/test-load.mjs, so scripts/ is a reader too); the one dead board link is board.mascot (finding GUARD-RESTS-1,
// excused with a ratchet). The report's lib/clientCanary.js:77 hit is gone on HEAD (the GUARD-SCAN-FIX-1 WIRE line).
// Known gap: a row is alive when its last key part appears as a whole word in reader code, so a generic leaf (mode,
// on, max) is never called dead; a reviewer checks those by hand.
describe('no dead settings row and no dead board link (SETTINGS-DEAD-KEYS-1)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const fs = require('node:fs');
  const path = require('node:path');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const REPO = path.resolve(__dirname, '..', '..', '..', '..');
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: { name: string; isDirectory: () => boolean }) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === 'node_modules' || e.name === '__tests__' ? [] : walk(p);
      return /\.(?:js|mjs|cjs)$/.test(e.name) ? [p] : [];
    });
  // The files that only define or list the keys: a mention there is no read.
  const DEFINES = (rel: string) =>
    rel === 'plugin/scripts/orchestrator/lib/settingsRegistry.js' || rel.startsWith('plugin/scripts/orchestrator/lib/settings/');
  /** `text` without the object literal that starts at `head` (up to its closing `\n});`). Pure. */
  function cut(text: string, head: string): string {
    const a = text.indexOf(head);
    if (a < 0) throw new Error(`not found: ${head}`);
    return text.slice(0, a) + text.slice(text.indexOf('\n});', a));
  }
  const codeLines = (text: string) =>
    text
      .split('\n')
      .filter((l) => !/^\s*(?:\/\/|\/?\*)/.test(l))
      .join('\n');

  /** The row keys whose last part no reader text names as a whole word. Pure. */
  function deadRows(rowKeys: string[], readers: string): string[] {
    return rowKeys.filter((k) => !new RegExp(`(?<![\\w$])${esc(k.split('.').pop() as string)}(?![\\w$])`).test(readers));
  }

  /** The keys the gear's own sections link to: { exact, prefixes }. `text` is queue-board/board/settings.js. Pure. */
  function boardLinks(text: string): { exact: string[]; prefixes: string[] } {
    const block = (head: string) => {
      const a = text.indexOf(head);
      if (a < 0) throw new Error(`not found: ${head}`);
      return text.slice(a, text.indexOf('\n}', a));
    };
    const parts = block('const OWN_PARTS = {');
    const section = block('const OWN_SECTION = {');
    const fn = block('function ownSection(key) {');
    const exact = new Set<string>();
    const prefixes = new Set<string>();
    for (const m of parts.matchAll(/\bk === '([^']+)'/g)) exact.add(m[1]);
    for (const m of parts.matchAll(/'([a-z]\w*(?:\.\w+)+)':/g)) exact.add(m[1]);
    for (const m of section.matchAll(/^\s*(?:'([^']+)'|(\w+)):/gm)) exact.add(m[1] ?? m[2]);
    for (const m of (parts + fn).matchAll(/\.startsWith\('([^']+)'\)/g)) prefixes.add(m[1]);
    return { exact: [...exact], prefixes: [...prefixes] };
  }

  /** The dead links: an exact key that is no row (nor under an object row), a prefix no row starts or holds. Pure. */
  function deadLinks(links: { exact: string[]; prefixes: string[] }, keys: { key: string; object: boolean }[]): string[] {
    return [
      ...links.exact.filter((k) => !coveredBy(k, keys)),
      ...links.prefixes
        .filter((p) => !keys.some((r) => r.key.startsWith(p) || (r.object && p.startsWith(`${r.key}.`))))
        .map((p) => `${p}*`),
    ];
  }

  // Dead board links a track does not own, each with its reason; an entry that is no longer dead fails (drop it).
  const KNOWN_DEAD_LINKS: Record<string, string> = {
    'board.mascot': 'retired setting still drawn by the gear (finding GUARD-RESTS-1; same use as KNOWN_USES above)',
  };

  it('red on a seeded dead row and a seeded dead board link; green on live ones', () => {
    const readers = 'const t = cfg.gates?.timeoutMin;\nif (x.helpers) y();';
    expect(deadRows(['gates.timeoutMin', 'helpers', 'gates.zzSeededDeadKey'], readers)).toEqual(['gates.zzSeededDeadKey']);
    // A longer word is no read of the key.
    expect(deadRows(['gates.timeout'], readers)).toEqual(['gates.timeout']);
    const board = [
      'const OWN_PARTS = {',
      "  a: { covers: (k) => k === 'helpers', at: () => 'x' },",
      "  b: { covers: (k) => k.startsWith('cloud.'), at: (k) => ({ 'cloud.collect': 'c' })[k] },",
      "  c: { covers: (k) => k === 'board.zzSeeded' },",
      '};',
      'const OWN_SECTION = {',
      "  guidance: 'Guidance',",
      "  'zz.seeded': 'Gone',",
      '};',
      'function ownSection(key) {',
      "  if (key.startsWith('zzPrefix.')) return 'X';",
      '}',
    ].join('\n');
    const links = boardLinks(board);
    expect(links.exact.sort()).toEqual(['board.zzSeeded', 'cloud.collect', 'guidance', 'helpers', 'zz.seeded']);
    const keys = [
      { key: 'helpers', object: false },
      { key: 'guidance', object: false },
      { key: 'cloud', object: true },
    ];
    expect(deadLinks(links, keys)).toEqual(['board.zzSeeded', 'zz.seeded', 'zzPrefix.*']);
  });

  it('every registry row is read somewhere in plugin or scripts code (outside the registry and the STANDARD list)', () => {
    const texts: string[] = [];
    for (const f of [...walk(path.join(REPO, 'plugin')), ...walk(path.join(REPO, 'scripts'))]) {
      const rel = path.relative(REPO, f).split(path.sep).join('/');
      if (DEFINES(rel)) continue;
      let t = fs.readFileSync(f, 'utf8');
      if (rel === 'plugin/scripts/orchestrator/lib/queueConfig.js') {
        t = cut(cut(t, 'const STANDARD = Object.freeze({'), 'const RETIRED_SETTINGS = Object.freeze({');
      }
      texts.push(codeLines(t));
    }
    expect(texts.length).toBeGreaterThan(100);
    expect(deadRows(ROWS.map((r) => r.key), texts.join('\n')), 'a row no code reads: drop it or read it').toEqual([]);
  });

  it('every key the gear links to from its own sections is a registry row', () => {
    const text = fs.readFileSync(path.join(REPO, 'plugin/scripts/orchestrator/queue-board/board/settings.js'), 'utf8');
    const links = boardLinks(text);
    expect(links.exact.length).toBeGreaterThan(4);
    const dead = deadLinks(links, ROW_KEYS());
    expect(dead.filter((k) => !Object.hasOwn(KNOWN_DEAD_LINKS, k)), 'a board link to a key that is no row').toEqual([]);
    expect(Object.keys(KNOWN_DEAD_LINKS).filter((k) => !dead.includes(k)), 'no longer dead: drop the KNOWN_DEAD_LINKS entry').toEqual([]);
  });
});

// =============================================================
// BOARD-SETTINGS-TIPS-1 (owner 19.12): the tooltip of every public row (TIPS, one text per key), and the board pieces
// that show them: the choice lists as wide as their row, the switches that keep their pill shape, the weakened banner
// that folds to one line, and in Checks the tab lines, the level pills, the category colours and the badges that never
// break inside a word. The board functions are cut out of their classic scripts and run against a jsdom document (no
// server, no process).
// =============================================================
describe('BOARD-SETTINGS-TIPS-1: setting tooltips and the Settings and Checks polish', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const fs = require('node:fs');
  const path = require('node:path');
  const { JSDOM } = require('jsdom');
  const V = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
  const QB = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
  const SR = require('../../../../plugin/scripts/orchestrator/lib/secretReads.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const BOARD = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
  // A checkout with CRLF line ends reads the same.
  const source = (f: string): string => fs.readFileSync(path.join(BOARD, f), 'utf8').replace(/\r\n/g, '\n');

  /** One top-level declaration of a classic script: a function to its closing brace, a const to its first `;`. */
  function decl(src: string, name: string): string {
    const m = new RegExp(`^(?:async )?function ${name}\\(|^const ${name} =`, 'm').exec(src);
    if (!m) throw new Error(`not found: ${name}`);
    const stop = m[0].startsWith('const') ? src.indexOf(';\n', m.index) : src.indexOf('\n}\n', m.index);
    if (stop < 0) throw new Error(`no end: ${name}`);
    return src.slice(m.index, stop + (m[0].startsWith('const') ? 1 : 2));
  }

  type Store = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; reads: number; data: Map<string, string> };
  function makeStore(): Store {
    const data = new Map<string, string>();
    const s: Store = {
      data,
      reads: 0,
      getItem: (k) => {
        s.reads++;
        return data.has(k) ? data.get(k)! : null;
      },
      setItem: (k, v) => void data.set(k, v),
    };
    return s;
  }

  /** The named declarations of settings.js (and el from core.js) against a fresh jsdom document. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function settingsPieces(store: Store): any {
    const dom = new JSDOM('<!doctype html><body></body>');
    const src = source('settings.js');
    const names = [
      'SETTING_TIP_MAX', 'tipOn', 'selectTipText', 'wideSelect', 'pillSwitch', 'settingsShape', 'registryControl',
      'WEAKENED_FOLD_KEY', 'weakenedSignature', 'weakenedFolded', 'rememberWeakenedFold', 'weakenedBanner', 'mascotShape',
    ];
    const code = [decl(source('core.js'), 'el'), ...names.map((n) => decl(src, n))].join('\n');
    const factory = new Function(
      'document', 'store', '$', 'icon', 'ownTarget', 'settingLink',
      `'use strict';\n${code}\n;return { ${names.join(', ')} };`,
    );
    const doc = dom.window.document;
    const api = factory(
      doc,
      store,
      (id: string) => doc.getElementById(id),
      () => doc.createElement('span'),
      () => null,
      (key: string, text: string) => {
        const a = doc.createElement('a');
        a.textContent = text;
        a.dataset.key = key;
        return a;
      },
    );
    return { ...api, doc };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function checksPieces(): any {
    const dom = new JSDOM('<!doctype html><body></body>');
    const src = source('checks.js');
    const names = [
      'CHECKS_LEVELS', 'CHECKS_PRIORITY', 'CHECKS_SUBS', 'checksLevelPill', 'CHECKS_CATEGORY_COLOR', 'checksCategoryName',
      'checksNoWrap', 'CHECKS_BADGES', 'checksBadge', 'checksTabAbout',
    ];
    const code = [decl(source('core.js'), 'el'), ...names.map((n) => decl(src, n))].join('\n');
    const factory = new Function('document', `'use strict';\n${code}\n;return { ${names.join(', ')} };`);
    return factory(dom.window.document);
  }

  const DEFAULT_RE = /Default: (.+?)(?: \(|\.$)/;
  const view = V.settingsView({ config: {}, queue: {} });
  const viewRows = new Map<string, { standardText: string }>(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    view.categories.flatMap((c: any) => c.rows).map((r: any) => [r.key, r]),
  );

  describe('the tips in the registry', () => {
    it('every public row has a tip (a row whose title says it all would be listed here; none is today)', () => {
      const missing = R.PUBLIC_SETTINGS.filter((r: Row & { tip?: string }) => !r.tip).map((r: Row) => r.key);
      expect(missing, 'a public setting without a tooltip: add it to TIPS in lib/settingsRegistry.js').toEqual([]);
    });

    it('every tip is a key with a row, plain text of at most 200 characters (board/tips.js TIP_MAX), no em dash', () => {
      for (const [key, tip] of Object.entries(R.TIPS as Record<string, string>)) {
        expect(R.rowFor(key), key).not.toBeNull();
        expect(R.rowFor(key).tip, key).toBe(tip);
        expect(tip.length, key).toBeLessThanOrEqual(200);
        expect(tip, key).not.toMatch(/—|<|>/);
      }
    });

    it('a default a tip names is the default the code gives (settings view, and DEFAULT_LIMITS for the limits)', () => {
      const wrong: string[] = [];
      for (const [key, tip] of Object.entries(R.TIPS as Record<string, string>)) {
        const named = DEFAULT_RE.exec(tip)?.[1];
        if (named == null) continue;
        const std = viewRows.get(key)?.standardText;
        if (named !== std) wrong.push(`${key}: tip says ${named}, code ${std}`);
        if (key.startsWith('limits.')) {
          const v = BASE.DEFAULT_LIMITS[key.slice('limits.'.length)];
          const text = v === null || v === false ? 'off' : v === true ? 'on' : String(v);
          if (named !== text) wrong.push(`${key}: tip says ${named}, DEFAULT_LIMITS ${text}`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it('a changed default in the code turns the comparison red (the check is not empty)', () => {
      const named = DEFAULT_RE.exec(R.TIPS['limits.nightWindow'])?.[1];
      expect(named).toBe(BASE.DEFAULT_LIMITS.nightWindow);
      expect(named).not.toBe('22-07');
      expect(DEFAULT_RE.exec(R.TIPS['limits.maxConcurrent'])?.[1]).toBe(String(BASE.DEFAULT_LIMITS.maxConcurrent));
    });

    it('Night window says local time, the start-end format over midnight, and what happens inside it', () => {
      const tip = R.rowFor('limits.nightWindow').tip;
      expect(tip).toMatch(/local time/i);
      expect(tip).toMatch(/start-end/);
      expect(tip).toMatch(/midnight/);
      expect(tip).toMatch(/Night run off pauses new tasks/);
      expect(tip).toMatch(/approvals\.mode night queues questions, no dialogs/);
      expect(R.rowFor('limits.nightRun').tip).toMatch(/night window/);
      expect(R.rowFor('approvals.mode').tip).toMatch(/night window/);
    });

    it('a row with a tip keeps everything else, also the hidden advise()', () => {
      const all = R.SETTINGS as (Row & { tip?: string; advise?: unknown })[];
      for (const r of all.filter((x) => x.tip)) {
        expect(Object.isFrozen(r), r.key).toBe(true);
        expect(Object.keys(r).filter((k) => k !== 'tip').every((k) => k in r)).toBe(true);
        if (typeof r.advise === 'function') expect(Object.keys(r)).not.toContain('advise');
      }
      expect(all.filter((x) => typeof x.advise === 'function').length).toBeGreaterThan(0);
    });
  });

  describe('Settings: choice lists, switches and their tips (board/settings.js)', () => {
    it('a choice list takes the full width, and a long option text is whole in its tip', () => {
      const S = settingsPieces(makeStore());
      const long = 'Automatically when a batch is ready, after every gate, check and review has passed on the tip';
      const r = { key: 'push.mode', type: 'choice', title: 'Who pushes', options: ['owner', 'threshold'], optionLabels: ['Only when I say push', long], valueText: 'threshold', tip: R.TIPS['push.mode'] };
      const control = S.registryControl(r, 'reg-push-mode', () => {});
      const select = control.querySelector('select');
      expect(select.style.width).toBe('100%');
      expect(['0', '0px']).toContain(select.style.minWidth);
      const tip = select.getAttribute('data-tip');
      expect(tip).toContain(long);
      expect(tip.length).toBeLessThanOrEqual(200);
      // A change shows the new words.
      select.value = 'owner';
      select.dispatchEvent(new S.doc.defaultView.Event('change'));
      expect(select.getAttribute('data-tip')).toContain('Only when I say push');
    });

    it('an option text over the tip limit is still whole (the row tip gives way)', () => {
      const S = settingsPieces(makeStore());
      const select = S.doc.createElement('select');
      const o = S.doc.createElement('option');
      o.textContent = 'x'.repeat(190);
      select.append(o);
      S.wideSelect(select, 'A row tip of some length that does not fit with it.');
      expect(select.getAttribute('data-tip')).toBe(`Now: ${'x'.repeat(190)}.`);
    });

    it('a switch, a text field and a choice list of a row carry its tip; no tip, no attribute', () => {
      const S = settingsPieces(makeStore());
      const box = S.registryControl({ key: 'gates.failFast', type: 'onoff', title: 'Fail fast', value: false, tip: 'T1' }, 'a', () => {});
      expect(box.getAttribute('data-tip')).toBe('T1');
      const text = S.registryControl({ key: 'remote', type: 'text', title: 'Remote', value: 'origin', tip: 'T2' }, 'b', () => {});
      expect(text.querySelector('input').getAttribute('data-tip')).toBe('T2');
      const none = S.registryControl({ key: 'x', type: 'onoff', title: 'X', value: true }, 'c', () => {});
      expect(none.hasAttribute('data-tip')).toBe(false);
    });

    it('a switch keeps its pill shape inside a control row (it was a circle in Logo and mascot)', () => {
      const S = settingsPieces(makeStore());
      // The Logo and mascot row as mascotRow draws it: the switch in its label, then the speech choice.
      S.doc.body.innerHTML =
        '<section id="setting-mascot"><div class="setting-control"><label><input type="checkbox" class="switch"></label>'
        + '<select id="mascot-speech"><option>Sometimes</option></select></div></section>'
        + '<div class="setting-field"><input type="checkbox" class="switch" id="other"></div>';
      S.settingsShape(S.doc.body);
      for (const input of S.doc.querySelectorAll('input.switch'))
        expect([input.style.width, input.style.height, input.style.minHeight, input.style.alignSelf]).toEqual(['44px', '24px', '24px', 'center']);
      const select = S.doc.getElementById('mascot-speech');
      expect(select.style.width).toBe('100%');
      expect(select.style.flex).toMatch(/^1 1 100%/);
      expect(select.closest('.setting-control').style.flexWrap).toBe('wrap');
      expect(select.getAttribute('data-tip')).toContain('Now: Sometimes.');
    });
  });

  describe('Settings: the weakened banner folds to one line (board/settings.js)', () => {
    const one = [{ key: 'baseGate.enabled', title: 'Base gate after merge', valueText: 'false' }];
    const two = [...one, { key: 'secretScan.enabled', title: 'Secret scan before push', valueText: 'off' }];

    it('open by default: the heading, the list and an x named Collapse in the head row', () => {
      const S = settingsPieces(makeStore());
      const b = S.weakenedBanner(one);
      expect(b.querySelector('#settings-weakened-title').textContent).toBe('One guard is weaker than the default');
      expect(b.querySelector('ul').hidden).toBe(false);
      const x = b.querySelector('.settings-weakened-close');
      expect(x.getAttribute('aria-label')).toBe('Collapse');
      expect(x.tagName).toBe('BUTTON');
      expect(x.parentElement.className).toBe('settings-weakened-head');
    });

    it('the x folds it to the heading line, remembered; the heading opens it again', () => {
      const store = makeStore();
      const S = settingsPieces(store);
      S.doc.body.append(S.weakenedBanner(one));
      S.doc.querySelector('.settings-weakened-close').click();
      const folded = S.doc.getElementById('settings-weakened');
      expect(folded.querySelector('ul').hidden).toBe(true);
      expect(folded.className).toBe('settings-weakened'); // the red tone stays
      const open = folded.querySelector('.settings-weakened-open');
      expect(open.textContent).toBe('One guard is weaker than the default');
      expect(open.getAttribute('aria-expanded')).toBe('false');
      expect(S.doc.activeElement).toBe(open);
      expect(S.weakenedBanner(one).querySelector('ul').hidden).toBe(true); // a redraw keeps it folded
      open.click();
      expect(S.doc.getElementById('settings-weakened').querySelector('ul').hidden).toBe(false);
      expect(S.weakenedFolded(one)).toBe(false);
    });

    it('content that changes while folded opens it again (a new weakened guard, or another value)', () => {
      const store = makeStore();
      const S = settingsPieces(store);
      S.rememberWeakenedFold(one, true);
      expect(S.weakenedFolded(one)).toBe(true);
      expect(S.weakenedFolded(two)).toBe(false);
      expect(S.weakenedBanner(two).querySelector('ul').hidden).toBe(false);
      expect(S.weakenedFolded([{ ...one[0], valueText: 'auto' }])).toBe(false);
    });

    it('no banner: the stored state is not read', () => {
      const store = makeStore();
      const S = settingsPieces(store);
      store.data.set(S.WEAKENED_FOLD_KEY, '');
      expect(S.weakenedFolded([])).toBe(false);
      expect(S.weakenedFolded(undefined)).toBe(false);
      expect(store.reads).toBe(0);
    });
  });

  describe('Checks: tab lines, level pills, category colours, badges on one line (board/checks.js)', () => {
    const C = checksPieces();

    it('every tab has a plain line of at most 200 characters, shown in its panel and as its tooltip', () => {
      const src = source('checks.js');
      expect(src).toMatch(/'data-tip': x\.about/);
      const missing = C.CHECKS_SUBS.filter((x: { about?: string }) => !x.about?.trim()).map((x: { key: string }) => x.key);
      expect(missing, 'a Checks tab without its explanation').toEqual([]);
      for (const x of C.CHECKS_SUBS) {
        expect(x.about.length, x.key).toBeLessThanOrEqual(200);
        expect(C.checksTabAbout(x).textContent).toBe(x.about);
      }
    });

    it('Secret reads says what it counts, the 7 days and the default the code has (log)', () => {
      const about = C.CHECKS_SUBS.find((x: { key: string }) => x.key === 'secrets').about;
      expect(about).toMatch(/\.env/);
      expect(about).toMatch(/environment variables/);
      expect(about).toMatch(/last 7 days/);
      expect(SR.modeOf({})).toBe('log');
      expect(about).toMatch(/Logged by default/);
      expect(about).toMatch(/guards\.secretReads/);
    });

    it('the level is a pill in its tone with its word; an unknown or missing level is neutral, no crash', () => {
      for (const [level, word] of [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]) {
        const p = C.checksLevelPill(level);
        expect(p.className, level).toBe(`checks-pill checks-pill-${level} checks-priority`);
        expect(p.textContent).toBe(word);
        expect(p.style.whiteSpace).toBe('nowrap');
      }
      expect(C.checksLevelPill('urgent').className).toBe('checks-pill checks-pill-off checks-priority');
      expect(C.checksLevelPill('urgent').textContent).toBe('urgent');
      expect(C.checksLevelPill('toString').textContent).toBe('toString');
      expect(C.checksLevelPill(undefined).textContent).toBe('-');
    });

    it('the level tones are the board pills (board.css .checks-pill-high/medium/low: danger, caution, warn)', () => {
      const css = fs.readFileSync(path.join(BOARD, '..', 'board.css'), 'utf8');
      expect(css).toMatch(/\.checks-pill-high \{\s*background: var\(--color-tone-danger\);/);
      expect(css).toMatch(/\.checks-pill-medium \{\s*background: var\(--color-tone-caution\);/);
      expect(css).toMatch(/\.checks-pill-low \{\s*background: var\(--color-tone-warn\);/);
    });

    /** WCAG contrast of two #rrggbb colours. */
    function contrast(a: string, b: string): number {
      const lum = (hex: string) => {
        const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    }

    it('each category name has its own colour token, bold, readable at 4.5:1 on the card in both modes', () => {
      const tokens = Object.values(C.CHECKS_CATEGORY_COLOR) as string[];
      expect(new Set(tokens).size).toBe(tokens.length);
      const cats = JSON.parse(fs.readFileSync(path.join(BOARD, '..', '..', 'checks-catalog', 'categories.json'), 'utf8')).map((c: { key: string }) => c.key);
      expect(cats.filter((k: string) => !(k in C.CHECKS_CATEGORY_COLOR)), 'a built-in category without its colour').toEqual([]);
      for (const mode of ['light', 'dark']) {
        const P = QB.PALETTE[mode];
        for (const t of tokens) {
          const fg = P[`category-${t}`];
          expect(fg, `${mode} category-${t}`).toMatch(/^#[0-9a-f]{6}$/i);
          for (const bg of ['surface-container-lowest', 'surface']) expect(contrast(fg, P[bg]), `${mode} ${t} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      const n = C.checksCategoryName('security', 'Security');
      expect(n.style.color).toBe('var(--color-category-plum)');
      expect(n.style.fontWeight).toBe('600');
      expect(n.textContent).toBe('Security');
    });

    it('an unknown category keeps the default text colour, still bold, no crash', () => {
      const n = C.checksCategoryName('made-up', 'Made up');
      expect(n.style.color).toBe('');
      expect(n.style.fontWeight).toBe('600');
      expect(C.checksCategoryName('constructor', undefined).style.color).toBe('');
      expect(C.checksCategoryName(undefined, undefined).textContent).toBe('-');
    });

    it('every badge word, the longest included, stays on one line (Active broke before its "e")', () => {
      const words = Object.keys(C.CHECKS_BADGES).map((k) => C.checksBadge(k));
      const longest = words.reduce((a: HTMLElement, b: HTMLElement) => (b.textContent!.length > a.textContent!.length ? b : a));
      expect(longest.textContent).toBe('Needs attention');
      for (const w of words) {
        expect(w.style.whiteSpace, w.textContent).toBe('nowrap');
        expect(w.style.overflowWrap, w.textContent).toBe('normal');
      }
    });
  });
});
