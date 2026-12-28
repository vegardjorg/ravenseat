// =============================================================
// gateEvidence.test.ts: the trusted gate evidence (lib/gateEvidence.js).
//
// Locks: (1) an entry needs a quick or full run, a real sha and a known cleanliness; (2) evidence for a commit is the
// NEWEST clean entry for exactly that sha that ran every needed command (a later red beats an earlier green, a dirty
// run, another sha, another kind or a missing command is no evidence); (3) the store survives a missing or broken file
// and keeps at most MAX_ENTRIES; (4) the full-gate verdict is "off" without full gates; (5) the push guard's tamper rule
// hits the store file and --evidence/--cwd on the gate runner, not other commands that mention gates; (6) a new entry has
// an id, writer "orchestrator" and the setup hash, the setup hash is stable and changes with any gate change, a changed
// setup is no evidence for the same sha (history kept), legacy entries read and count only where legacy is allowed, an
// entry with another writer never counts; (7) recordRun drops a change made to the store during the run and records red.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as GE from '../../../../plugin/scripts/orchestrator/lib/gateEvidence';
import * as PB from '../../../../plugin/scripts/orchestrator/lib/pushBatch';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

const e = (x: Record<string, unknown> = {}) =>
  GE.entry({ kind: 'quick', sha: A, clean: true, exit: 0, gates: ['npm test'], time: 't1', ...x } as never);

describe('entry', () => {
  it('only quick or full runs with a sha and a known cleanliness', () => {
    expect(e()).toMatchObject({ by: 'gates.mjs', sha: A, kind: 'quick', ok: true, clean: true, gates: ['npm test'], main_tree: false });
    expect(e({ exit: 1, failed: ['npm test'], timedOut: true })).toMatchObject({ ok: false, failed: ['npm test'], timed_out: true });
    expect(e({ kind: 'precheck' })).toBeNull();
    expect(e({ sha: null })).toBeNull();
    expect(e({ sha: 'HEAD' })).toBeNull();
    expect(e({ clean: undefined })).toBeNull();
  });
  it('LR-1: tests_seen only on a green entry, only as a whole number', () => {
    expect(e({ testsSeen: 12 })).toMatchObject({ ok: true, tests_seen: 12 });
    expect(e({ testsSeen: 0 })).toMatchObject({ tests_seen: 0 });
    expect(e({ testsSeen: null })).not.toHaveProperty('tests_seen');
    expect(e({ testsSeen: '12' })).not.toHaveProperty('tests_seen');
    expect(e({ testsSeen: 12, exit: 1 })).not.toHaveProperty('tests_seen');
  });
});

describe('latest and verdict', () => {
  const cmds = ['npm test'];
  it('the newest clean entry for exactly the sha that ran every command', () => {
    const list = [e({ time: '1' }), e({ time: '2', exit: 1 })];
    expect(GE.latest(list, { sha: A, commands: cmds })?.time).toBe('2');
    expect(GE.verdict(list, { sha: A, commands: cmds })).toBe('red');
    expect(GE.verdict([...list, e({ time: '3' })], { sha: A, commands: cmds })).toBe('green');
    expect(GE.verdict([e({ clean: false })], { sha: A, commands: cmds })).toBe('missing');
    expect(GE.verdict([e()], { sha: B, commands: cmds })).toBe('missing');
    expect(GE.verdict([e()], { sha: A, kinds: ['full'], commands: cmds })).toBe('missing');
    expect(GE.verdict([e()], { sha: A, commands: ['npm test', 'npm run lint'] })).toBe('missing');
    expect(GE.verdict([e({ gates: ['npm test', 'npm run lint'] })], { sha: A, commands: cmds })).toBe('green');
    expect(GE.verdict([e()], { sha: A, commands: [] })).toBe('off');
    expect(GE.latest([e()], { sha: null, commands: cmds })).toBeNull();
  });
});

// GATE-PATHS-OBJ-1 (review 18.12 H2, H3): { cmd, paths } gate rows in evidence.
describe('object gate rows and path-skipped rows', () => {
  const WEB = { cmd: 'npm --prefix apps/web test', paths: ['apps/web/'] };
  it('an object row is never dropped: it is required, counted in the full verdict and in the setup hash', () => {
    expect(GE.verdict([e()], { sha: A, commands: [WEB] } as never)).toBe('missing');
    expect(GE.verdict([e({ gates: ['npm test', WEB.cmd] })], { sha: A, commands: ['npm test', WEB] } as never)).toBe('green');
    const cfg = { gates: { full: [{ cmd: 'npm run all' }] } };
    expect(GE.verdictFor([], { sha: A, cfg } as never)).toBe('missing');
    expect(GE.verdictFor([e({ kind: 'full', gates: ['npm run all'] })], { sha: A, cfg } as never)).toBe('green');
    expect(GE.setupHash({ quick: ['npm test', WEB] })).not.toBe(GE.setupHash({ quick: ['npm test'] }));
    expect(GE.setupHash({ quick: [WEB] })).not.toBe(GE.setupHash({ quick: [{ ...WEB, paths: ['apps/api/'] }] }));
    // A string-only setup keeps the hash it had (old entries still match).
    expect(GE.setupHash({ quick: [{ cmd: 'npm test' }] })).toBe(GE.setupHash({ quick: ['npm test'] }));
  });
  it('a path-skipped row counts only when none of its paths changed', () => {
    const skipped = [e({ gates: ['npm test'], pathSkipped: [WEB.cmd] })];
    expect(skipped[0]).toMatchObject({ path_skipped: [WEB.cmd] });
    const q = (changed: unknown) => GE.verdict(skipped, { sha: A, commands: ['npm test', WEB], changed } as never);
    expect(q(['apps/api/x.ts', 'README.md'])).toBe('green');
    expect(q(['apps/api/x.ts', 'apps/web/src/a.ts'])).toBe('missing');
    expect(q(['APPS/WEB/a.ts'])).toBe('missing');
    // Unknown changed files, or a list with a non-string: not covered (fail closed).
    expect(q(null)).toBe('missing');
    expect(q(undefined)).toBe('missing');
    expect(q(['README.md', 7])).toBe('missing');
    // GATE-PATHS-WIRE-1 (security L1): an empty list is unknown too, never "nothing under the paths".
    expect(q([])).toBe('missing');
    // The row given as a plain string has no paths to check: a skip never covers it.
    expect(GE.verdict(skipped, { sha: A, commands: ['npm test', WEB.cmd], changed: ['README.md'] } as never)).toBe('missing');
    // A row the entry did not skip (and did not run) is never covered, whatever changed.
    expect(GE.verdict([e()], { sha: A, commands: ['npm test', WEB], changed: ['README.md'] } as never)).toBe('missing');
  });
  // H6 (review 18.12): covers() read path_skipped on every kind. entry() writes it only for quick, but a stored full or
  // delta entry that carries it must never count a row it did not run. Red first: before the fix these were green.
  it('H6: path_skipped counts only on a quick entry, never on a full or delta one', () => {
    const changed = ['README.md'];
    for (const kind of ['full', 'delta']) {
      const forged = { ...e({ kind: 'full', gates: ['npm test'] }), kind, path_skipped: [WEB.cmd] };
      expect(GE.verdict([forged], { sha: A, kinds: [kind], commands: ['npm test', WEB], changed } as never)).toBe('missing');
    }
    const quick = { ...e({ gates: ['npm test'] }), path_skipped: [WEB.cmd] };
    expect(GE.verdict([quick], { sha: A, commands: ['npm test', WEB], changed } as never)).toBe('green');
  });
});

describe('the store', () => {
  it('reads missing and broken files as empty, appends atomically and keeps the newest MAX_ENTRIES', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    const file = GE.storeFile(dir);
    expect(path.basename(file)).toBe('gate-evidence.json');
    expect(GE.readStore(file).entries).toEqual([]);
    fs.writeFileSync(file, '{broken');
    expect(GE.readStore(file).entries).toEqual([]);
    expect(GE.append(file, e())).toBe(true);
    expect(GE.append(file, null)).toBe(false);
    expect(GE.readStore(file).entries).toHaveLength(1);
    let store = GE.readStore(file);
    for (let i = 0; i < GE.MAX_ENTRIES + 5; i++) store = GE.add(store, e({ time: String(i) }));
    expect(store.entries).toHaveLength(GE.MAX_ENTRIES);
    expect(store.entries.at(-1)?.time).toBe(String(GE.MAX_ENTRIES + 4));
  });
  it('AUD-B2-3: a reader during compaction never takes an old run file entry over a newer one (dedup on id)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    const file = GE.storeFile(dir);
    const s = e({ time: 'green', id: 'run-a' });
    const later = e({ time: 'red', id: 'run-b', exit: 1, failed: ['npm test'] });
    // Between compaction's two steps: the compacted file has S and e, the run folder still holds the sealed S.
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [s, later] }));
    const runDir = path.join(dir, 'gate-evidence.d');
    fs.mkdirSync(runDir);
    const name = '000000000001-run-a.json';
    const text = JSON.stringify(s);
    fs.writeFileSync(path.join(runDir, name), text);
    fs.writeFileSync(path.join(runDir, 'sealed.json'), JSON.stringify({ [name]: { hash: createHash('sha256').update(text).digest('hex'), pid: 1 } }));
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.id)).toEqual(['run-a', 'run-b']);
    expect(GE.verdict(entries, { sha: A, commands: ['npm test'] })).toBe('red');
  });
  // EVIDENCE-SIMPLIFY-2 (S-b): a green entry that came through a sealed run file is never reused by a merge of one task.
  it('S-b: an entry recorded while another window is open keeps via "sealed" through compaction, and a solo merge does not reuse its green', async () => {
    const { mergeGateEntry, mergeDoneEntry } = await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    const file = GE.storeFile(dir);
    const SETUP = 'setup-1';
    const io = { git: () => 'README.md\0', prefix: () => '' };
    const pick = { commands: ['npm test'], rows: ['npm test'] };
    const atMerge = (entries: unknown[]) => mergeGateEntry(pick, A, { entries, setupHash: SETUP, io });
    const run = (x: Record<string, unknown>) => e({ setupHash: SETUP, ...x });

    // No other window: a plain entry, reused.
    expect(GE.append(file, run({ time: 'plain' }), { env: {} })).toBe(true);
    expect(atMerge(GE.readStore(file).entries)).toMatchObject({ time: 'plain', ok: true });
    expect(GE.readStore(file).entries[0]).not.toHaveProperty('via');

    // Another run's window is open: sealed. The newest entry decides, so the older plain green is no way around it.
    const other = GE.openWindow(file, { env: {} });
    expect(GE.append(file, run({ time: 'sealed' }), { env: {} })).toBe(true);
    expect(GE.readStore(file).entries.at(-1)).toMatchObject({ time: 'sealed', ok: true, via: 'sealed' });
    expect(atMerge(GE.readStore(file).entries)).toBeNull();

    // The other run records and compacts: the field is in the compacted file.
    GE.recordRun({ file, before: other.window, entry: run({ sha: B, time: 'other' }), env: {} });
    const compacted = JSON.parse(fs.readFileSync(file, 'utf8')).entries as Array<{ time: string; via?: string }>;
    expect(compacted.map((x) => [x.time, x.via])).toEqual([['plain', undefined], ['sealed', 'sealed'], ['other', undefined]]);
    expect(atMerge(compacted)).toBeNull();

    // A sealed red still stops the merge; the done command's entry follows the same rule.
    expect(atMerge([{ ...run({ exit: 1 }), via: 'sealed' }])).toMatchObject({ ok: false });
    const done = GE.doneEntry({ sha: A, clean: true, ok: true, exit: 0, command: 'npm run done', task: 'T-1', step: 'receive', time: 'd' } as never);
    const q = { tip: A, command: 'npm run done', task: 'T-1' };
    expect(mergeDoneEntry([done], q)).toMatchObject({ ok: true });
    expect(mergeDoneEntry([{ ...done, via: 'sealed' }], q)).toBeNull();
  });
  it('mergeMayUse: a plain entry yes, a sealed one only when this same merge wrote it', () => {
    const sealed = { ...e({ id: 'ge-2' }), via: 'sealed' };
    const own = (ids: string) => ({ [GE.OWN_RUNS_ENV]: ids });
    expect(GE.mergeMayUse(e(), {})).toBe(true);
    expect(GE.mergeMayUse(null, own('ge-2'))).toBe(false);
    expect(GE.mergeMayUse(sealed, {})).toBe(false);
    expect(GE.mergeMayUse(sealed, own('ge-1'))).toBe(false);
    expect(GE.mergeMayUse(sealed, own('ge-1,ge-2'))).toBe(true);
    // An entry without an id is never "own", whatever the list holds.
    expect(GE.mergeMayUse({ ...sealed, id: '' }, own(''))).toBe(false);
  });
  it('a sealed deferral never lets a solo merge skip its gate; a plain one stands until a newer run, sealed or not', async () => {
    const { mergeDeferred } = await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
    const deferral = {
      id: 'def-1', time: 'd', by: 'receive', writer: 'orchestrator', sha: A, kind: 'deferred', state: 'deferred', ok: null,
      ran: false, task: 'T-1', gate_setup: 'setup-1', commands: ['npm test'], reason: 'wide',
    };
    const at = (entries: unknown[]) =>
      mergeDeferred({ id: 'T-1' } as never, A, { entries, query: { commands: ['npm test'], setupHash: 'setup-1' } } as never);
    expect(at([deferral])).toBe(deferral);
    expect(at([{ ...deferral, via: 'sealed' }])).toBeNull();
    expect(at([deferral, { ...e({ setupHash: 'setup-1', exit: 1 }), via: 'sealed' }])).toBeNull();
  });
  it('fullGateVerdict: off without full gates, missing without a store, green with a clean full run', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    const cfg = { gates: { full: ['npm run all'] } };
    expect(GE.fullGateVerdict({ folder: dir, sha: A, cfg: { gates: { full: [] } } })).toBe('off');
    expect(GE.fullGateVerdict({ folder: dir, sha: A, cfg })).toBe('missing');
    GE.append(GE.storeFile(dir), e({ kind: 'full', gates: ['npm run all'] }));
    expect(GE.fullGateVerdict({ folder: dir, sha: A, cfg })).toBe('green');
    expect(GE.fullGateVerdict({ folder: dir, sha: B, cfg })).toBe('missing');
  });
});

// REVIEW-GATE-GRANT-1: a process number is handed on after a restart, so a window left behind must not live on with it.
describe('a gate window whose process number belongs to another process', () => {
  /** A store with one window file of this (living) process, open for another hour; `more` is its start time, if any. */
  const withWindow = (more: Record<string, unknown>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-windows-'));
    temporary.push(dir);
    const file = GE.storeFile(dir);
    fs.mkdirSync(GE.windowsDir(file), { recursive: true });
    const w = path.join(GE.windowsDir(file), 'gw-old.json');
    fs.writeFileSync(w, JSON.stringify({ pid: process.pid, until: new Date(Date.now() + 3_600_000).toISOString(), ...more }));
    return { file, w };
  };

  it('is not live, blocks no compaction and is pruned', () => {
    // Started before the last boot, so the process that has the number now is another one.
    const { file, w } = withWindow({ started: '2000-01-01T00:00:00.000Z' });
    expect.soft(GE.liveWindows(file)).toEqual([]);
    expect(GE.append(file, e(), { env: {} })).toBe(true);
    expect.soft(GE.readStore(file).entries[0]).not.toHaveProperty('via');
    GE.pruneWindows(file);
    expect(fs.existsSync(w)).toBe(false);
  });

  it.each([
    ['no start time (an older version wrote it)', {}],
    ['a start time that cannot be read', { started: 'not a time' }],
    ['the start time of a run that is going on', { started: new Date().toISOString() }],
  ])('a window with %s is live while its process number runs', (_label, more) => {
    const { file, w } = withWindow(more);
    GE.pruneWindows(file);
    expect(fs.existsSync(w)).toBe(true);
    expect(GE.liveWindows(file).map((x) => x.id)).toEqual(['gw-old']);
  });
});

describe('a run file nobody sealed, found while other windows are open', () => {
  it('marks the other live windows, so each of those runs is red tampered too', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-unsealed-'));
    temporary.push(dir);
    const file = GE.storeFile(dir);
    const [first, second] = [1, 2].map(() => GE.openWindow(file, { env: {} }).window);
    fs.writeFileSync(path.join(GE.runDir(file), '000000000001-planted.json'), JSON.stringify(e()));
    const record = (before: unknown) => GE.recordRun({ file, before, entry: e(), env: {} } as never);
    expect(record(first)).toEqual({ recorded: true, tampered: true });
    // The planted file is gone by now: only the mark tells the second run.
    expect(record(second)).toEqual({ recorded: true, tampered: true });
    const next = GE.openWindow(file, { env: {} }).window;
    expect(record(next)).toEqual({ recorded: true, tampered: false });
  });
});

describe('the evidence lock a parent gate run holds (GN-1)', () => {
  it('counts only for the same store: another store, the old plain "held", nothing or no store take the lock', () => {
    const mine = path.join(os.tmpdir(), 'rs-gn1', 'one', GE.FILE_NAME);
    const other = path.join(os.tmpdir(), 'rs-gn1', 'two', GE.FILE_NAME);
    const token = GE.lockToken(mine);
    expect(token).toMatch(/^held:[0-9a-f]{16}$/);
    expect(token).not.toContain('rs-gn1'); // the scrubbed gate environment does not name the store
    expect(GE.lockHeldByParent({ QUEUE_EVIDENCE_LOCK: token }, mine)).toBe(true);
    expect(GE.lockHeldByParent({ QUEUE_EVIDENCE_LOCK: token }, other)).toBe(false);
    expect(GE.lockHeldByParent({ QUEUE_EVIDENCE_LOCK: 'held' }, mine)).toBe(false);
    expect(GE.lockHeldByParent({}, mine)).toBe(false);
    expect(GE.lockHeldByParent({ QUEUE_EVIDENCE_LOCK: token }, null)).toBe(false);
  });

  it('CI-9d0df67: a store folder made after the parent took its token is still the same token (8.3 or junction spelling)', () => {
    // CI on Windows: the parent spelled the store through the short temp path (RUNNER~1) before data/ existed, the
    // nested run after; one fell back to the unresolved spelling, the other got the long one, and the nested run waited
    // on its parent's lock until its time-out. A junction gives the same two spellings here.
    const real = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-ci9d-real-'));
    const link = `${real}-link`;
    try {
      fs.symlinkSync(real, link, 'junction');
      const store = path.join(link, 'data', GE.FILE_NAME);
      const before = GE.lockToken(store); // data/ is not made yet
      fs.mkdirSync(path.join(real, 'data'));
      expect(GE.lockToken(store)).toBe(before);
      expect(GE.lockToken(path.join(real, 'data', GE.FILE_NAME))).toBe(before);
    } finally {
      try {
        fs.unlinkSync(link);
      } catch {
        fs.rmdirSync(link);
      }
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  it('one store spelled through a junction or link is the same token (the nested run must not wait for its parent)', () => {
    const real = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-gn1-real-'));
    const link = `${real}-link`;
    try {
      fs.symlinkSync(real, link, 'junction'); // a junction on Windows (no admin needed), a directory link elsewhere
      const viaReal = GE.lockToken(path.join(real, GE.FILE_NAME));
      expect(GE.lockToken(path.join(link, GE.FILE_NAME))).toBe(viaReal);
      expect(GE.lockHeldByParent({ QUEUE_EVIDENCE_LOCK: viaReal }, path.join(link, GE.FILE_NAME))).toBe(true);
    } finally {
      // The link itself only, never through it.
      try {
        fs.unlinkSync(link);
      } catch {
        fs.rmdirSync(link);
      }
      fs.rmSync(real, { recursive: true, force: true });
    }
  });
});

describe('tamperReason', () => {
  it('hits the store and --evidence/--cwd on the gate runner only', () => {
    expect(GE.tamperReason('cat scripts/.queue/gate-evidence.json')).toMatch(/only by the orchestrator/);
    expect(GE.tamperReason('node scripts/orchestrator/gates.mjs --quick --evidence')).toMatch(/without --evidence, --cwd and --in/);
    expect(GE.tamperReason('node "C:/p/ravenseat.mjs" gates --full --cwd ..')).toMatch(/without --evidence/);
    expect(GE.tamperReason('ravenseat gates --quick --evidence')).toMatch(/without --evidence/);
    expect(GE.tamperReason('node scripts/orchestrator/gates.mjs --quick --log x')).toBeNull();
    expect(GE.tamperReason('git commit -m "gates --cwd docs"')).toBeNull();
    expect(GE.tamperReason('node tool.mjs --cwd x')).toBeNull();
    expect(GE.tamperReason(undefined as never)).toBeNull();
  });

  it('AUD-B3-6 (B17): a search or a message that names a guarded file is no touch', () => {
    for (const ok of [
      'grep -rn "gate-evidence" .',
      'git grep -n -E "owner-log|git-surface\\.json" -- plugin',
      'rg prepush-evidence plugin 2>/dev/null | head -5',
      'grep -rln "prepush-evidence.json" tests 2>&1',
      'git log --oneline --grep="catalog-index"',
      'git commit -m "fix owner-log" -- a.js',
      'git commit -am "rm queue.json from the docs" -- a.js',
      'git commit --message="claim-cache: one row" -- a.js',
      'npx vitest run -t "prepush-evidence" tests/x.test.ts',
      'ravenseat heavy --now -- npx vitest run -t "gate-evidence"',
      'ravenseat finding "x" --detail "the git-surface baseline"',
      'Select-String -Pattern "gate-evidence" -Path a.js',
      'grep -n gate-evidence a.js > /dev/null',
      'git log --oneline --grep "gate-evidence" 2>&1',
    ])
      expect(GE.tamperReason(ok), ok).toBeNull();
  });

  it('AUD-B3-6 (B17): a real write to a guarded file is still refused, also next to a search or a message', () => {
    for (const [bad, why] of [
      ['grep x a.js > scripts/.queue/gate-evidence.json', /only by the orchestrator/],
      ['grep x a.js; rm scripts/.queue/owner-log.json', /owner log/],
      ['grep x a.js | tee .queue/git-surface.json', /git-surface/],
      ['rg --pre "rm x" gate-evidence a.js', /only by the orchestrator/],
      ['git grep -O"rm prepush-evidence.json" x', /pre-push record/],
      ['git log --output=.queue/claim-cache.json', /claim cache/],
      ['grep "$(rm owner-log.json)" a.js', /owner log/],
      ['git commit -m x -- a.js; echo {} > scripts/.queue/queue.json', /queue agent changes it only through/],
      ['git commit -m x>queue.json -- a.js', /queue agent changes it only through/],
      ['git commit -m "x" -- gate-evidence.json', /only by the orchestrator/],
      ['ravenseat gates --precheck --detail "--evidence"', /without --evidence/],
      ['cat scripts/.queue/gate-evidence.json', /only by the orchestrator/],
      ['grep "unclosed gate-evidence', /only by the orchestrator/],
      // Fix round 2 (sec M1, tests L2): every redirect form but the null device keeps a search; an env prefix, git -c
      // and --ext-diff/--textconv (they run a program) too.
      ['grep x a.js >&scripts/.queue/gate-evidence.json', /only by the orchestrator/],
      ['grep x a.js &>gate-evidence.json', /only by the orchestrator/],
      ['grep x a.js >|gate-evidence.json', /only by the orchestrator/],
      ['grep x a.js 2>gate-evidence.json', /only by the orchestrator/],
      ['GREP_COLOR=1 grep gate-evidence a.js', /only by the orchestrator/],
      ['git -c core.pager="tee gate-evidence.json" log', /only by the orchestrator/],
      ['git log --ext-diff -p -- gate-evidence.json', /only by the orchestrator/],
      ['git log --textconv -p -- gate-evidence.json', /only by the orchestrator/],
      // Fix round 2 (sec M2): a text value with a backslash or a quote inside stays and is checked.
      ['git commit -m "a\\" > gate-evidence.json \\"" -- x.js', /only by the orchestrator/],
      ['ravenseat finding x --detail "a\\" > gate-evidence.json"', /only by the orchestrator/],
    ] as const)
      expect(GE.tamperReason(bad), bad).toMatch(why);
  });

  it('AUD-B3-6F (sec M1): the search skip is an allow-list; what it cannot read is checked, not skipped', () => {
    for (const bad of [
      'grep -h . f >& .queue/gate-evidence.json',
      'grep -h . f &> .queue/gate-evidence.json',
      'grep -h . f >| .queue/gate-evidence.json',
      'grep -h . f 1>>.queue/gate-evidence.json',
      'rg --hostname-bin "cp f gate-evidence.json" x',
      'rg --pre-glob "*" --pre sh gate-evidence x',
      'rg "--pre" sh gate-evidence x',
      'rg \\-\\-pre sh gate-evidence x',
      'rg --no-such-flag gate-evidence x',
      'rg "$OPT" gate-evidence x',
      'git log --show-signature -- gate-evidence.json',
      'git log --output-indicator-new=x -- gate-evidence.json',
      'git --exec-path=. log -- gate-evidence.json',
      'git --git-dir=x grep gate-evidence',
      'git -p log -- gate-evidence.json',
      'git grep -nO"cp f gate-evidence.json" x',
      'git log -p --ext-diff -- gate-evidence.json',
      "GIT_EXTERNAL_DIFF='sh -c \"cp f .queue/gate-evidence.json\"' git log -p --ext-diff",
      'GIT_PAGER="tee gate-evidence.json" git log',
      'Select-String -Pattern x -Path a.js -OutFile gate-evidence.json',
    ])
      expect(GE.tamperReason(bad), bad).toMatch(/only by the orchestrator/);
    // The usual read-only forms stay skipped (no new refusal).
    for (const ok of [
      'grep -rn --include="*.js" "gate-evidence" plugin',
      'grep -c gate-evidence a.js b.js',
      'rg -n --glob "*.ts" -C 2 gate-evidence tests',
      'rg -l gate-evidence --type js',
      'git -C ../x grep -n "gate-evidence" -- plugin',
      'git --no-pager log --oneline -5 -- plugin/scripts/.queue/gate-evidence.json',
      'git log -p -S"gate-evidence" --since=2.weeks',
      'git log --format=%H --name-only --grep gate-evidence',
      'git diff main..HEAD --stat -- plugin/scripts/.queue/gate-evidence.json',
      'git --no-pager show --stat HEAD -- plugin/scripts/.queue/gate-evidence.json',
      'findstr /s /i gate-evidence *.js',
      'Select-String -Pattern "gate-evidence" -Path a.js -SimpleMatch',
      'sls -Pat gate-evidence -Path a.js',
    ])
      expect(GE.tamperReason(ok), ok).toBeNull();
    for (const bad of [
      'git diff --output=gate-evidence.json HEAD',
      'git diff --ext-diff -- gate-evidence.json',
      'git show --textconv HEAD:gate-evidence.json',
      'git show --show-signature HEAD -- gate-evidence.json',
    ])
      expect(GE.tamperReason(bad), bad).toMatch(/only by the orchestrator/);
  });

  it('AUD-B3-6F (tests L3): a commit message with an apostrophe or a Windows path is never refused', () => {
    for (const ok of [
      `git commit -m "don't touch gate-evidence" -- a.js`,
      `git commit -m "fix C:\\Users\\me\\.queue\\gate-evidence.json read" -- a.js`,
      `git commit -m "path C:\\\\x\\\\owner-log.json" -- a.js`,
      `git commit -m 'read C:\\x\\gate-evidence.json' -- a.js`,
      `git commit -m fix\\.gate-evidence -- a.js`,
      `git commit --message="it's the claim-cache" -- a.js`,
      `ravenseat finding x --detail "it's gate-evidence"`,
      `npx vitest run -t "doesn't touch gate-evidence" tests/x.test.ts`,
    ])
      expect(GE.tamperReason(ok), ok).toBeNull();
    // A \\" (bash: a quote inside; PowerShell and cmd.exe: the end of the span) and a trailing backslash stay checked.
    for (const bad of [
      'git commit -m "a\\" > gate-evidence.json \\"" -- x.js',
      'git commit -m "C:\\dir\\" > gate-evidence.json "x" -- a.js',
      'git commit -m "a\\\\\\" > gate-evidence.json" -- a.js',
      `git commit -m 'it"s' > gate-evidence.json -- a.js`,
    ])
      expect(GE.tamperReason(bad), bad).toMatch(/only by the orchestrator/);
  });
});

// SHELL-DENY-FAMILIES-1 (ISSUES-POLL-GUARD-1 review M1): the issues folder under the data folder is track-denied for the
// file tools; a shell write there is refused too, in the usual write forms. A project's own issues/ folder stays free.
describe('tamperReason: a track-denied folder of the data folder (issues/)', () => {
  const DENIED = /the issues\/ folder of the data folder is the queue's trusted state/;
  it('a shell write to <data>/issues/poll.json or <data>/issues/12.md is refused', () => {
    for (const bad of [
      'echo {"x":1} > scripts/.queue/issues/poll.json',
      'echo x >> .queue/issues/12.md',
      'printf x 1> ../../scripts/.queue/issues/poll.json',
      'cat a.md | tee C:/p/scripts/.queue/issues/12.md',
      'cp a.json scripts/.queue/issues/poll.json',
      'mv x.md "scripts/.queue/issues/12.md"',
      'rm -rf scripts/.queue/issues',
      'Set-Content -Path C:\\p\\scripts\\.queue\\issues\\poll.json -Value x',
      'Out-File -FilePath .queue\\issues\\12.md',
      "node -e \"require('fs').writeFileSync('scripts/.queue/issues/poll.json','{}')\"",
      'echo {} > $QUEUE_FOLDER/issues/poll.json',
      'echo {} > "${QUEUE_FOLDER}/issues/12.md"',
      'Set-Content $env:QUEUE_FOLDER\\issues\\poll.json x',
      'echo {} > %QUEUE_FOLDER%\\issues\\poll.json',
      "node -e \"fs.writeFileSync(path.join(process.env.QUEUE_FOLDER, 'issues', 'poll.json'), '{}')\"",
      'Set-Content (Join-Path $env:QUEUE_FOLDER issues) x',
      'cd scripts/.queue && echo {} > issues/poll.json',
      'pushd scripts/.queue; cp a.md ./issues/12.md',
      'cd scripts/.queue/issues && echo {} > poll.json',
      'Set-Location C:\\p\\scripts\\.queue\\issues; Set-Content poll.json x',
      'echo {} > scripts/.queue/issues/sub/deep/x.json',
      'touch scripts/.queue/issues/99.md',
      // Fix round 1 (M1): a path spelled with repeated separators, ./ or x/.. parts, and Join-Path's parameter names.
      'echo {} > .queue//issues/poll.json',
      'echo {} > scripts/.queue//issues/poll.json',
      'cp a.md .queue/./issues/12.md',
      'Set-Content .queue\\\\issues\\\\x.md',
      'echo {} > scripts/.queue/x/../issues/poll.json',
      'cp a.md scripts/../scripts/.queue/././/issues/12.md',
      'Set-Content (Join-Path -Path .queue -ChildPath issues) x',
      'Set-Content (Join-Path -Path:.queue -ChildPath:issues) x',
      // Fix round 1 (L1): cd after cd.
      'cd .queue && cd issues && echo {} > poll.json',
      'cd scripts/.queue; cd ./issues; Set-Content poll.json x',
      // Fix round 2 (M1): no cap on the x/.. passes; (M2) a cd target joined onto the folder entered before it.
      `echo {} > .queue/${'x/../'.repeat(33)}issues/poll.json`,
      'cd .queue/runs && echo {} > ../issues/poll.json',
      'cd .queue/runs; cd ../issues; Set-Content poll.json x',
      // SHELLWRITES-PREFIX-1: cmd's cd /d, a -Path:value target, and PowerShell's write aliases.
      'cd /d C:\\p\\scripts\\.queue && echo {} > issues\\poll.json',
      'Set-Location -Path:.queue; Set-Content issues/poll.json x',
      'sl -LiteralPath .queue/issues; sc poll.json x',
      'ri .queue/issues/12.md',
      'rd /s /q .queue\\issues',
      'rmdir .queue/issues',
      'sc .queue/issues/poll.json x',
      'ac .queue/issues/12.md x',
      'ni .queue/issues/12.md',
      'mi a.md .queue/issues/12.md',
      'cpi a.md .queue/issues/12.md',
      'rni .queue/issues/12.md 13.md',
      'clc .queue/issues/12.md',
    ])
      expect(GE.tamperReason(bad), bad).toMatch(DENIED);
  });

  it('WRITE-WORDS-ALIAS-FP-1: a short alias counts only where a command starts, not as a name in script text', () => {
    for (const ok of [
      'node -e "(RI=>RI)(1)" scripts/.queue/queue.json',
      'node -e "const sc = 1, mi = 2" scripts/.queue/queue.json',
      'node -e "const RI = require(\'./x\'); RI.read()" scripts/.queue/queue.json',
    ])
      expect(GE.tamperReason(ok), ok).toBeNull();
    for (const bad of ['RI scripts/.queue/queue.json', 'echo x; sc scripts/.queue/queue.json x', 'Get-Item a | ri scripts/.queue/queue.json'])
      expect(GE.tamperReason(bad), bad).not.toBeNull();
  });

  it('fix round 2: a path part right after the data folder that is no plain name fails closed', () => {
    for (const bad of [
      'echo {} > .queue/iss*/poll.json',
      'tee .queue/{issues,tmp}/poll.json',
      'Set-Content .queue\\issues.\\poll.json x',
      'cp a.md "scripts/.queue/issues /12.md"',
      'echo {} > .queue/[i]ssues/poll.json',
    ])
      expect(GE.tamperReason(bad), bad).toMatch(/path part the guard cannot read .* track-denied folder \(.*issues\/|the issues\/ folder/);
    // A glob outside the data folder, and a read through one, stay free.
    for (const ok of ['echo x > docs/*.md', 'cat .queue/iss*/poll.json', 'ls .queue/{issues,snapshots}', 'cd .queue && echo {} | tee /tmp/x.json'])
      expect(GE.tamperReason(ok), ok).toBeNull();
  });

  it('fix round 3: a relative path after = : ( in the data folder, and one plain-name rule for every part', () => {
    const REFUSED = /path part the guard cannot read|the issues\/ folder/;
    // A relative word after = : ( while the cd lies in the data folder (round-2 regression).
    expect(GE.tamperReason('cd .queue; Set-Content -Path:issues/poll.json x')).toMatch(DENIED);
    expect(GE.tamperReason('cd .queue && dd if=x of=issues/poll.json')).toMatch(DENIED);
    expect(GE.tamperReason("cd .queue && node -e \"require('fs').writeFileSync('issues/poll.json','{}')\"")).toMatch(DENIED);
    // A part after the data folder that is no plain name: direct, rebased after a cd, and the cd target itself.
    expect(GE.tamperReason('echo {} > .queue/$d/poll.json')).toMatch(REFUSED);
    expect(GE.tamperReason('echo {} > .queue/%d%/poll.json')).toMatch(REFUSED);
    expect(GE.tamperReason('cp a.json .queue/iss*/poll.json')).toMatch(REFUSED);
    expect(GE.tamperReason('Set-Content .queue/issues./poll.json x')).toMatch(REFUSED);
    expect(GE.tamperReason('cd .queue/iss* && echo {} > poll.json')).toMatch(REFUSED);
    expect(GE.tamperReason('cd .queue && cp x iss*/poll.json')).toMatch(REFUSED);
    // A .. left after normalising fails closed.
    expect(GE.tamperReason('Set-Content .queue\\a=b\\..\\issues\\poll.json x')).toMatch(REFUSED);
    expect(GE.tamperReason('cd .queue/runs && dd if=x of=../issues/poll.json')).toMatch(REFUSED);
    // Plain names and a bare {} stay free.
    expect(GE.tamperReason('echo {} > .queue/runs/a-1.json')).toBeNull();
    expect(GE.tamperReason('cd .queue && echo {} | tee /tmp/x.json')).toBeNull();
  });

  it('the configured data folder counts too, by its setting or its last two folders', () => {
    expect(GE.tamperReason('echo {} > .ravenseat/issues/poll.json', { dataFolder: '.ravenseat' })).toMatch(DENIED);
    expect(GE.tamperReason('echo {} > D:/w/proj/data/rs/issues/12.md', { dataFolder: 'D:\\w\\proj\\data\\rs' })).toMatch(DENIED);
    expect(GE.tamperReason('echo {} > other/rs/issues/12.md', { dataFolder: 'D:\\w\\proj\\data\\rs' })).toBeNull();
    expect(GE.tamperReason('echo {} > .ravenseat/issues/poll.json', { dataFolder: null })).toBeNull();
  });

  it('a line of plain commands gets the same answer for an absolute and a relative data folder setting', () => {
    const root = path.resolve(os.tmpdir(), 'rs-apart', 'proj');
    for (const name of ['mydata', 'data/rs', 'a/b/mydata'])
      for (const [line, free] of [
        [`cp -r x/. ${name} && cat queue.json`, false],
        [`rm -f a.txt && cat ${name}/queue.json`, true],
        [`rm -f a.txt && ls ${name}/issues`, true],
      ] as const)
        for (const dataFolder of [name, path.join(root, name)])
          expect(GE.tamperReason(line, { dataFolder, root }) === null, `${line} with ${dataFolder}`).toBe(free);
    // A data folder outside the project keeps its last two folders.
    const outside = path.resolve(os.tmpdir(), 'elsewhere', 'mydata');
    expect(GE.tamperReason('cp -r x/. elsewhere/mydata && cat queue.json', { dataFolder: outside, root })).not.toBeNull();
    expect(GE.tamperReason('cp -r x/. mydata && cat queue.json', { dataFolder: outside, root })).toBeNull();
  });

  it('never: a read of the store, or a write to a project issues/ folder outside the data folder', () => {
    for (const ok of [
      'cat scripts/.queue/issues/poll.json',
      'ls .queue/issues',
      'grep -rn number scripts/.queue/issues',
      'cat .queue/issues/12.md > notes.md',
      'echo x > issues/12.md',
      'mkdir -p docs/issues && cp a.md docs/issues/poll.json',
      'echo {} > src/issues/poll.json',
      'echo x > my.queue/issues/12.md',
      'echo x > .queue/issues.md',
      'cp a.md .queue-old/issues/12.md',
      'cd docs && echo x > issues/12.md',
      'cd docs && cd issues && echo x > 12.md',
      'echo x > docs//issues/12.md',
      'echo x > .queue/../issues/12.md',
      'cp a.md ./issues/12.md',
      'Set-Content (Join-Path -Path docs -ChildPath issues) x',
      'cd scripts/.queue/issues && cat poll.json 2>&1',
      'git commit -m "write .queue/issues/poll.json in the CLI" -- a.js',
    ])
      expect(GE.tamperReason(ok), ok).toBeNull();
  });
});

describe('the push guard: a track is refused a write under <data>/issues/, the orchestrator is not (SHELL-DENY-FAMILIES-1)', () => {
  it('decideShell denies the track and leaves the main session and a project issues/ write free', async () => {
    (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
    const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const CL = (await import('../../../../plugin/scripts/orchestrator/lib/clients/index.js')) as Record<string, any>;
    const HK = (CL.clientFor ?? CL.default.clientFor)().hooks;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ge-issues-'));
    temporary.push(root);
    const data = path.join(root, 'scripts', '.queue');
    fs.mkdirSync(data, { recursive: true });
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
    const decide = (command: string, agent: boolean) => {
      const who = agent ? { agent_type: 'ravenseat:track', agent_id: 'a-issues' } : {};
      const p = HK.read({ ...who, tool_name: 'Bash', tool_input: { command }, cwd: root });
      return decideShell(p, {
        k: { baseBranch: 'main', branchPrefix: 'queue/', root, controlFiles: { guard: true }, guards: {} },
        guardedTypes: () => new Set(),
        git: () => null,
        dataFolder: () => data,
        configFile: () => configFile,
        env: { ...process.env, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: root },
        readEnvironment: () => null,
        logSecretRead: () => undefined,
      });
    };
    const copy = 'cp a.json scripts/.queue/issues/poll.json';
    const redirect = 'echo {} > scripts/.queue/issues/12.md';
    expect(decide(copy, true)).toMatchObject({ decision: 'deny', rule: 'state-file' });
    expect(decide(redirect, true)).toMatchObject({ decision: 'deny', rule: 'state-file' });
    // The orchestrator (no agent type): no state-file deny. Its own shell-shape rule (lib/orchShellRule.js) still sends
    // a redirect to the Write tool, whatever the target; a plain copy passes.
    expect(decide(copy, false).decision).toBeNull();
    expect(decide(redirect, false).rule).not.toBe('state-file');
    expect(decide('cp a.md issues/12.md', true).rule).not.toBe('state-file');
  }, 30_000);
});

describe('setup hash, writer and legacy entries', () => {
  const cmds = ['npm test'];
  const S1 = GE.setupHash({ quick: ['npm test'], full: ['npm run all'] });
  it('setupHash is stable for the same commands and changes with any change', () => {
    expect(S1).toMatch(/^[0-9a-f]{64}\.q[0-9a-f]{32}\.f[0-9a-f]{32}$/); // HF-1: the v1 hash, then one per gate list
    expect(GE.setupHash({ quick: [' npm test '], full: ['npm run all', ''] })).toBe(S1);
    expect(GE.setupHash({ quick: ['npm test', 'npm run lint'], full: ['npm run all'] })).not.toBe(S1);
    expect(GE.setupHash({ quick: ['npm test'], full: [] })).not.toBe(S1);
    expect(GE.setupHash({ quick: ['a', 'b'] })).not.toBe(GE.setupHash({ quick: ['b', 'a'] }));
    expect(GE.setupHash(undefined)).toBe(GE.setupHash({}));
  });

  it('a new entry has an id, writer "orchestrator" and the setup hash', () => {
    const x = e({ setupHash: S1 });
    expect(x).toMatchObject({ writer: 'orchestrator', setup_hash: S1, by: 'gates.mjs' });
    expect(x?.id).toMatch(/^ge-/);
    expect(e()?.id).not.toBe(e()?.id);
    expect(e({ tampered: true })).toMatchObject({ ok: false, tampered: true });
  });

  it('the same sha with a changed setup is no evidence; the old entry stays as history', () => {
    const S2 = GE.setupHash({ quick: ['npm test', 'npm run lint'], full: ['npm run all'] });
    const list = [e({ setupHash: S1, time: '1' })];
    expect(GE.verdict(list, { sha: A, commands: cmds, setupHash: S1, legacy: false })).toBe('green');
    expect(GE.verdict(list, { sha: A, commands: cmds, setupHash: S2, legacy: false })).toBe('missing');
    expect(GE.verdict(list, { sha: A, commands: cmds, setupHash: S2 })).toBe('missing');
    // A run on the new setup is appended; both stay.
    const store = GE.add({ version: 1, entries: list }, e({ setupHash: S2, time: '2', exit: 1 }));
    expect(store.entries).toHaveLength(2);
    expect(GE.verdict(store.entries, { sha: A, commands: cmds, setupHash: S2 })).toBe('red');
    expect(GE.verdict(store.entries, { sha: A, commands: cmds, setupHash: S1 })).toBe('green');
  });

  it('legacy entries read and count only where legacy is allowed; another writer never counts', () => {
    const legacy = { time: 't', by: 'gates.mjs', sha: A, kind: 'quick', ok: true, exit: 0, clean: true, gates: cmds, failed: [] };
    expect(GE.isLegacy(legacy)).toBe(true);
    expect(GE.isLegacy(e())).toBe(false);
    expect(GE.verdict([legacy], { sha: A, commands: cmds })).toBe('green');
    expect(GE.verdict([legacy], { sha: A, commands: cmds, setupHash: S1 })).toBe('green');
    expect(GE.verdict([legacy], { sha: A, commands: cmds, setupHash: S1, legacy: false })).toBe('missing');
    expect(GE.verdict([legacy], { sha: A, commands: cmds, legacy: false })).toBe('missing');
    const track = { ...legacy, writer: 'track' };
    expect(GE.verdict([track], { sha: A, commands: cmds })).toBe('missing');
    expect(GE.verdict([{ ...track, setup_hash: S1 }], { sha: A, commands: cmds, setupHash: S1 })).toBe('missing');
    // A legacy file on disk is read as it was written, and the push check still accepts a legacy full run.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    fs.writeFileSync(GE.storeFile(dir), JSON.stringify({ version: 1, entries: [{ ...legacy, kind: 'full', gates: ['npm run all'] }] }));
    expect(GE.readStore(GE.storeFile(dir)).entries[0]).toMatchObject({ sha: A, kind: 'full' });
    expect(GE.fullGateVerdict({ folder: dir, sha: A, cfg: { gates: { full: ['npm run all'] } } })).toBe('green');
    // An orchestrator full run for an older setup does not count for the push check.
    GE.append(GE.storeFile(dir), e({ kind: 'full', gates: ['npm run all'], setupHash: GE.setupHash({ full: ['old'] }) }));
    expect(GE.fullGateVerdict({ folder: dir, sha: A, cfg: { gates: { full: ['npm run all'] } } })).toBe('green');
    GE.append(GE.storeFile(dir), e({ kind: 'full', gates: ['npm run all'], exit: 1, setupHash: GE.setupHash({ full: ['npm run all'] }) }));
    expect(GE.fullGateVerdict({ folder: dir, sha: A, cfg: { gates: { full: ['npm run all'] } } })).toBe('red');
  });

  it('recordRun appends when the store did not change, and drops a change made during the run', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    const file = GE.storeFile(dir);
    GE.append(file, e({ time: 'old', setupHash: S1 }));
    const before = GE.readStoreText(file);
    expect(GE.recordRun({ file, before, entry: e({ time: 'run1', setupHash: S1 }) })).toEqual({ recorded: true, tampered: false });
    expect(GE.readStore(file).entries.map((x) => x.time)).toEqual(['old', 'run1']);

    // A "gate" writes a forged green entry during the next run: dropped, and the run is red (tampered).
    const before2 = GE.readStoreText(file);
    GE.append(file, { ...e({ time: 'forged', setupHash: S1 }), sha: B } as never);
    expect(GE.recordRun({ file, before: before2, entry: e({ time: 'run2', setupHash: S1 }) })).toEqual({ recorded: true, tampered: true });
    const after = GE.readStore(file).entries;
    expect(after.map((x) => x.time)).toEqual(['old', 'run1', 'run2']);
    expect(after.at(-1)).toMatchObject({ ok: false, tampered: true });
    expect(GE.verdict(after, { sha: B, commands: cmds })).toBe('missing');

    // A store that did not exist before and was created during the run is dropped too.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir2);
    const file2 = GE.storeFile(dir2);
    GE.append(file2, e({ time: 'forged' }));
    expect(GE.recordRun({ file: file2, before: null, entry: e({ time: 'run' }) }).tampered).toBe(true);
    expect(GE.readStore(file2).entries.map((x) => x.time)).toEqual(['run']);
    expect(GE.recordRun({ file: file2, before: null, entry: null })).toEqual({ recorded: false, tampered: false });
  });

  // Salvaged from hfBatchEntry.test.ts (TC-1c, HF-1 part 1): the setup hash is kept per gate list.
  it('a quick entry is voided only by a quick change, a full entry only by a full change', () => {
    const quick = ['npm run lint', 'npm test'];
    const full = ['npm run lint', 'npm run all'];
    const now = GE.setupHash({ quick, full });
    const fullChanged = GE.setupHash({ quick, full: [...full, 'npm run redteam'] });
    const quickChanged = GE.setupHash({ quick: [...quick, 'npm run typecheck'], full });
    const q = [e({ gates: quick, setupHash: now })];
    expect(GE.verdict(q, { sha: A, commands: quick, setupHash: fullChanged, legacy: false })).toBe('green');
    expect(GE.verdict(q, { sha: A, commands: quick, setupHash: quickChanged, legacy: false })).toBe('missing');
    const f = [e({ kind: 'full', gates: full, setupHash: now })];
    expect(GE.verdict(f, { sha: A, kinds: ['full'], commands: full, setupHash: quickChanged, legacy: false } as never)).toBe('green');
    expect(GE.verdict(f, { sha: A, kinds: ['full'], commands: full, setupHash: fullChanged, legacy: false } as never)).toBe('missing');
  });
});

// Salvaged from hfBatchEntry.test.ts (TC-1c, HF-1 part 2): green evidence under an older setup enters a batch as
// 'stale' (the batch's full gate is the verdict), capped per batch; proven red still refuses.
describe('batch entry with evidence under an older setup (HF-1)', () => {
  const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
  const quick = ['npm run lint', 'npm test'];
  const commands = [...quick, 'npm run typecheck'];
  const now = GE.setupHash({ quick: commands, full: ['npm run all'] });
  const older = GE.setupHash({ quick, full: ['npm run all'] });
  const o = { id: 'X', status: 'review', class: 'K' };
  const ev = (x: Record<string, unknown>) => e({ gates: commands, ...x });

  it('tipGate: green now, stale under an older setup, red when proven red, missing without evidence or from another writer', () => {
    expect(BM.tipGate(o, A, [ev({ setupHash: now })], { commands, setupHash: now })).toBe('green');
    expect(BM.tipGate(o, A, [ev({ setupHash: older })], { commands, setupHash: now })).toBe('stale');
    expect(BM.tipGate(o, A, [ev({ setupHash: older, exit: 1 })], { commands, setupHash: now })).toBe('red');
    expect(BM.tipGate(o, A, [ev({ setupHash: older }), ev({ setupHash: now, exit: 1 })], { commands, setupHash: now })).toBe('red');
    expect(BM.tipGate(o, A, [], { commands, setupHash: now })).toBe('missing');
    expect(BM.tipGate(o, B, [ev({ setupHash: older })], { commands, setupHash: now })).toBe('missing');
    expect(BM.tipGate(o, A, [{ ...ev({ setupHash: older }), writer: 'track' }], { commands, setupHash: now })).toBe('missing');
    expect(BM.tipGate(o, A, [e({ gates: [], setupHash: older })], { commands, setupHash: now })).toBe('missing');
  });

  it("eligibility takes 'stale' and refuses red; at most mergeBatch.maxStale (default 4) per batch", () => {
    const ok = { tip: A, ahead: 1, done: 'off' };
    expect(BM.eligibility(o, { ...ok, gate: 'stale' })).toEqual({ ok: true, reason: null });
    expect(BM.eligibility(o, { ...ok, gate: 'red' }).ok).toBe(false);
    expect(BM.setupOf({}).maxStale).toBe(4);
    expect(BM.setupOf({ mergeBatch: { maxStale: -1 } }).maxStale).toBe(4);
    expect(BM.staleCap('stale', 3, 4)).toBeNull();
    expect(BM.staleCap('stale', 4, 4)).toMatch(/receive it first/);
  });
});

describe('DP-2: the newest proven ancestor (newestGreenFull)', () => {
  const C = 'c'.repeat(40);
  const D = 'd'.repeat(40);
  const cfg = { gates: { quick: ['npm run lint'], full: ['npm test'] } };
  const S = GE.setupHash(cfg.gates);
  const full = (x: Record<string, unknown> = {}) => e({ kind: 'full', gates: ['npm test'], setupHash: S, ...x });

  it('the first ancestor (newest first) whose newest full entry is green, trusted and of the current setup', () => {
    const entries = [full({ sha: C }), full({ sha: B })];
    expect(GE.newestGreenFull(entries, { ancestors: [A, B, C], cfg })).toEqual({ sha: B, back: 1 });
    expect(GE.newestGreenFull(entries, { ancestors: [A, C], cfg })).toEqual({ sha: C, back: 1 });
    expect(GE.newestGreenFull(entries, { ancestors: [A, D], cfg })).toBeNull();
  });

  it('a later red run, another setup, a legacy entry, a dirty run or a quick run never makes a base', () => {
    expect(GE.newestGreenFull([full({ sha: B }), full({ sha: B, exit: 1 })], { ancestors: [A, B], cfg })).toBeNull();
    expect(GE.newestGreenFull([full({ sha: B, setupHash: GE.setupHash({ full: ['old'] }) })], { ancestors: [B], cfg })).toBeNull();
    const legacy = { time: 't', by: 'gates.mjs', sha: B, kind: 'full', ok: true, exit: 0, clean: true, gates: ['npm test'], failed: [] };
    expect(GE.newestGreenFull([legacy], { ancestors: [B], cfg })).toBeNull();
    expect(GE.newestGreenFull([full({ sha: B, clean: false })], { ancestors: [B], cfg })).toBeNull();
    expect(GE.newestGreenFull([e({ sha: B, gates: ['npm test'], setupHash: S })], { ancestors: [B], cfg })).toBeNull();
    expect(GE.newestGreenFull([full({ sha: B })], { ancestors: [B], cfg: { gates: { full: [] } } })).toBeNull();
  });

  it('stops at the newest full run among the ancestors: a red one in between is no gap to step over (dp1 r1 #11)', () => {
    // C green, then B (newer, between C and the tip A) red: no green base, not C.
    const entries = [full({ sha: C }), full({ sha: B, exit: 1 })];
    expect(GE.newestGreenFull(entries, { ancestors: [A, B, C], cfg })).toBeNull();
    expect(GE.newestFullBase(entries, { ancestors: [A, B, C], cfg })).toMatchObject({ sha: B, back: 1, verdict: 'red' });
    // An untrusted entry (another setup) on B is not a stop.
    const other = [full({ sha: C }), full({ sha: B, exit: 1, setupHash: GE.setupHash({ full: ['old'] }) })];
    expect(GE.newestGreenFull(other, { ancestors: [A, B, C], cfg })).toEqual({ sha: C, back: 2 });
  });
});

describe('DP-1: the push proof (pushProof, deltaCheck)', () => {
  const cfg = { gates: { quick: ['npm run lint', 'node t.mjs --gate'], full: ['npm test'] } };
  const S = GE.setupHash(cfg.gates);
  const T = 'plugin/x/__tests__/a.test.ts';
  const full = (x: Record<string, unknown> = {}) => e({ kind: 'full', sha: A, gates: ['npm test'], setupHash: S, ...x });
  const delta = (x: Record<string, unknown> = {}) =>
    e({ kind: 'delta', sha: B, base: A, gates: cfg.gates.quick, setupHash: S, testsSeen: 3, cleanAfter: true, ranFiles: [T], ...x });
  /** git with an A..B change of `rows` (name-status lines), A an ancestor of B unless `ancestor` is false. */
  const head = `diff --git a/${T} b/${T}\n--- a/${T}\n+++ b/${T}\n`;
  const M = 'c'.repeat(40);
  const gitWith = (rows: string[], { ancestor = true, diff = `${head}+ok();\n`, line = null as string[] | null } = {}) => (args: string[]) => {
    if (args[0] === 'merge-base') return ancestor ? '' : null;
    // The first-parent line from the tip B, newest first (A on it unless `ancestor` is false).
    if (args[0] === 'rev-list') return (line ?? (ancestor ? [B, A] : [B])).join('\n') + '\n';
    // --raw rows with regular file modes (r1 L4), made from the name-status form.
    if (args.includes('--raw')) return rows.map((r) => `:100644 100644 1111111 2222222 ${r}`).join('\n') + '\n';
    if (args.includes('diff')) return diff;
    return null;
  };
  const proof = (entries: unknown[], git: ((a: string[]) => string | null) | null, c: object = cfg, checks: unknown[] = []) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    fs.writeFileSync(GE.storeFile(dir), JSON.stringify({ version: 1, entries }));
    if (checks.length) fs.writeFileSync(path.join(dir, 'base-health.json'), JSON.stringify({ current: null, history: checks }));
    return GE.pushProof({ folder: dir, sha: B, cfg: c, git });
  };

  it('a delta entry is only made against a full sha and carries base, clean_after and changed', () => {
    expect(delta({ changed: [T] })).toMatchObject({ kind: 'delta', base: A, clean_after: true, changed: [T], tests_seen: 3 });
    expect(delta({ base: 'HEAD~1' })).toBeNull();
    expect(delta({ base: undefined })).toBeNull();
    // Never read as a quick or full gate.
    expect(GE.verdict([delta()], { sha: B, commands: cfg.gates.quick })).toBe('missing');
  });

  it('green with the words when A is fully green, an ancestor, and only tests and docs changed', () => {
    const r = proof([full(), delta()], gitWith([`M\t${T}`, 'M\tREADME.md']));
    expect(r).toMatchObject({ verdict: 'green', proof: 'delta', base: A, tests: 3 });
    expect(r.text).toBe(`full GREEN at ${A.slice(0, 7)}, only tests/docs since (delta GREEN at ${B.slice(0, 7)}, 3 tests)`);
    // A full run on the tip itself is said as before.
    expect(proof([full({ sha: B })], gitWith([]))).toMatchObject({ verdict: 'green', proof: 'full', text: null });
  });

  it('missing, with the reason, for each hole', () => {
    const git = gitWith([`M\t${T}`]);
    const why = (entries: unknown[], g = git, c: object = cfg) => {
      const r = proof(entries, g, c);
      expect(r.verdict).toBe('missing');
      return r.why;
    };
    expect(why([full()])).toMatch(/no delta run/);
    expect(why([full(), delta({ exit: 1 })])).toMatch(/red/);
    expect(why([full(), delta(), delta({ exit: 1 })])).toMatch(/red/);
    expect(why([full(), delta({ cleanAfter: false })])).toMatch(/changed the working tree/);
    expect(why([full(), delta({ testsSeen: 0 })])).toMatch(/no tests/);
    expect(why([full(), delta({ testsSeen: null })])).toMatch(/no tests/);
    expect(why([full(), delta({ clean: false })])).toMatch(/no delta run/);
    expect(why([full(), delta({ gates: ['npm run lint'] })])).toMatch(/no delta run/);
    expect(why([full(), delta({ setupHash: GE.setupHash({ quick: ['old'] }) })])).toMatch(/no delta run/);
    expect(why([full(), { ...delta(), writer: 'track' }])).toMatch(/no delta run/);
    expect(why([delta()])).toMatch(/no full gate run on an ancestor/);
    expect(why([full({ exit: 1 }), delta()])).toMatch(/is red/);
    expect(why([full(), delta()], gitWith([`M\t${T}`], { ancestor: false }))).toMatch(/no full gate run on an ancestor/);
    // dp1 r1 #11: a red full run on M, between A and the tip, is the newest full run: the delta on A does not count.
    const between = gitWith([`M\t${T}`], { line: [B, M, A] });
    expect(why([full(), full({ sha: M, exit: 1 }), delta()], between)).toMatch(new RegExp(`${M.slice(0, 7)}.*red`));
    // A newer green full run on M: the delta run against A is stale (it must run against M).
    expect(why([full(), full({ sha: M }), delta()], between)).toMatch(/run ravenseat gates --delta again/);
    expect(why([full(), delta()], gitWith([`M\t${T}`, 'M\tsrc/app.js']))).toMatch(/more than tests and docs.*src\/app\.js/);
    // The faked class: a fixture named like a test, recorded green by a delta run, still does not count.
    expect(why([full(), delta()], gitWith(['M\tplugin/x/__tests__/fixtures/f.test.ts']))).toMatch(/fixture/);
    expect(why([full(), delta()], gitWith([`M\t${T}`], { diff: `${head}+it${'.'}only('x', () => {});\n` }))).toMatch(/only/);
    // No quick gates: nothing to run.
    expect(why([full(), delta()], git, { gates: { quick: [], full: ['npm test'] } })).toMatch(/no quick gates/);
  });

  it('a red full entry records its failing test files; green, quick and delta entries never do (dp1 r1 #8)', () => {
    expect(full({ exit: 1, failingFiles: [T, 'x/b.test.ts'] })).toMatchObject({ ok: false, failing_files: [T, 'x/b.test.ts'] });
    expect(full({ failingFiles: [T] })).not.toHaveProperty('failing_files');
    expect(e({ kind: 'quick', exit: 1, failingFiles: [T] })).not.toHaveProperty('failing_files');
    expect(delta({ exit: 1, failingFiles: [T] })).not.toHaveProperty('failing_files');
    expect(full({ exit: 1, failingFiles: [] })).not.toHaveProperty('failing_files');
    // dp1 r2 #1: at the cap of 200 all are kept; one over keeps none (a cut list would let deltaPlan miss a file).
    const files = (n: number) => Array.from({ length: n }, (_, i) => `x/f${i}.test.ts`);
    expect(full({ exit: 1, failingFiles: files(200) }).failing_files).toHaveLength(200);
    expect(full({ exit: 1, failingFiles: files(201) })).not.toHaveProperty('failing_files');
  });

  it('rf1 fix round 1: flaky_files apart from flaky (REV-L2), on a red full entry too, and a delta proof names them (SEC-M2)', () => {
    const F = 'x/flaky.test.ts';
    // A green full entry: flaky = the commands, flaky_files = the files; pushProof reads the files.
    const green = full({ sha: B, flaky: ['npm test'], flakyFiles: [F] });
    expect(green).toMatchObject({ ok: true, flaky: ['npm test'], flaky_files: [F] });
    expect(proof([green], gitWith([]))).toMatchObject({ verdict: 'green', proof: 'full', flaky: [F] });
    // A green entry with only command flakiness (the track's command rerun) names no files.
    expect(proof([full({ sha: B, flaky: ['npm test'] })], gitWith([]))).not.toHaveProperty('flaky');
    // A red full entry keeps its flaky files beside its failing ones; quick and delta entries never get any.
    const red = full({ sha: B, exit: 1, failingFiles: [T], flakyFiles: [F] });
    expect(red).toMatchObject({ ok: false, failing_files: [T], flaky_files: [F] });
    expect(red).not.toHaveProperty('flaky');
    expect(proof([red], gitWith([]))).toMatchObject({ verdict: 'red', failing: [T], flaky: [F] });
    expect(e({ kind: 'quick', flakyFiles: [F] })).not.toHaveProperty('flaky_files');
    expect(delta({ flakyFiles: [F] })).not.toHaveProperty('flaky_files');
    // SEC-M2: a delta proof on a red base whose rerun found F flaky names F.
    const d = proof([full({ exit: 1, failingFiles: [T], flakyFiles: [F] }), delta()], gitWith([`M\t${T}`]));
    expect(d).toMatchObject({ verdict: 'green', proof: 'delta', flaky: [F] });
    expect(proof([full({ exit: 1, failingFiles: [T] }), delta()], gitWith([`M\t${T}`]))).not.toHaveProperty('flaky');
  });

  it('rf1 SEC-L1: in mode external the flaky files come from the entry the verdict decided on, never an older local one', () => {
    const F = 'x/flaky.test.ts';
    const ext = { ...cfg, gateEvidence: { mode: 'external', external: ['CI'] } };
    const local = full({ sha: B, flaky: ['npm test'], flakyFiles: [F] });
    const ci = GE.externalEntry({ sha: B, setupHash: S, gates: ['npm test'], checks: [{ name: 'CI', id: 7 }] });
    const r = proof([local, ci], gitWith([]), ext);
    expect(r).toMatchObject({ verdict: 'green', proof: 'full' });
    expect(r).not.toHaveProperty('flaky');
  });

  it('a red base counts when every failing test file of it changed since and the delta run is green (dp1 r1 #8)', () => {
    const git = gitWith([`M\t${T}`, 'M\tREADME.md']);
    const r = proof([full({ exit: 1, failingFiles: [T] }), delta()], git);
    expect(r).toMatchObject({ verdict: 'green', proof: 'delta', base: A, tests: 3 });
    expect(r.text).toBe(
      `full RED at ${A.slice(0, 7)} only in 1 test file(s) changed since, only tests/docs since (delta GREEN at ${B.slice(0, 7)}, 3 tests)`,
    );
    // A failing file that did not change, or a red run that recorded none: not proven.
    const other = proof([full({ exit: 1, failingFiles: [T, 'x/b.test.ts'] }), delta()], git);
    expect(other).toMatchObject({ verdict: 'missing' });
    expect(other.why).toMatch(/not every failing test file changed since \(x\/b\.test\.ts\)/);
    expect(proof([full({ exit: 1 }), delta()], git).why).toMatch(/recorded no failing test files/);
  });

  it('RP-1 (FR-52): a red full run fixed by a tests-only commit is a repair proof with a green delta run on the tip', () => {
    const DC = require('../../../../plugin/scripts/orchestrator/lib/deltaClass.js');
    // The red full run on A as this repo's npm test prints it (25c799f): a passed file and a slow test NAMED with
    // "interrupted" and "aborted", one failing test file. Red first: before RP-1 those words anywhere made the failing
    // files unknown, so the entry recorded none and only a second full run could prove the fixed tip.
    const output = [
      ' ✓ tests/orchestrator/__tests__/redteam/rt07-interrupted.test.ts (2 tests) 65110ms',
      '   ✓ ravenseat undo <id>: a conflicting revert is aborted > a later task changed the same lines  5515ms',
      ` ❯ ${T} (5 tests | 1 failed) 4415ms`,
      '   × blocker reasons (pure) > the fixed table has exactly the agreed codes 8ms',
      '',
      '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
      '',
      ` FAIL  ${T} > blocker reasons (pure) > the fixed table has exactly the agreed codes`,
      'AssertionError: expected [ …(12) ] to deeply equal [ …(13) ]',
      '',
      ' Test Files  1 failed | 2 passed (3)',
      '      Tests  1 failed | 15 passed (16)',
    ].join('\n');
    const failingFiles = DC.failingTestFiles(output);
    expect(failingFiles).toEqual([T]);
    const red = full({ exit: 1, failingFiles });
    expect(red).toMatchObject({ ok: false, failing_files: [T] });
    // A tests-only fix commit A..B touching the failing file: before the delta run BLOCKED-able, with the repair named
    // and `gates --delta` as the hint (deltaBase); after it, green as a repair proof.
    const fix = gitWith([`M\t${T}`]);
    const before = proof([red], fix);
    expect(before).toMatchObject({ verdict: 'missing', deltaBase: A, repairable: { base: A, files: [T] } });
    expect(GE.repairableText(before.repairable)).toBe(
      `the full gate at ${A.slice(0, 7)} was red in 1 test file(s) (${T}), and only tests and docs changed since, touching all of them: a green delta run on the tip repairs it, no second full run`,
    );
    const after = proof([red, delta()], fix);
    expect(after).toMatchObject({ verdict: 'green', proof: 'delta', base: A, repaired: { base: A, files: [T] } });
    expect(after.repaired.line).toBe(`full RED at ${A.slice(0, 7)} repaired: delta GREEN at ${B.slice(0, 7)}, files ${T}`);
    // The same run as before RP-1 recorded it (no failing files): still blocked, with no repair offered.
    const unknown = proof([full({ exit: 1 }), delta()], fix);
    expect(unknown).toMatchObject({ verdict: 'missing' });
    expect(unknown.why).toMatch(/recorded no failing test files/);
    expect(unknown).not.toHaveProperty('repairable');
    // A code change since the red run still blocks, with or without the delta run.
    const code = gitWith([`M\t${T}`, 'M\tplugin/scripts/orchestrator/lib/queueBlockers.js']);
    for (const entries of [[red], [red, delta()]]) {
      const r = proof(entries, code);
      expect(r).toMatchObject({ verdict: 'missing', deltaBase: null });
      expect(r).not.toHaveProperty('repairable');
      expect(r).not.toHaveProperty('repaired');
    }
    expect(proof([red, delta()], code).why).toMatch(/more than tests and docs changed/);
    // A failing file the fix did not touch: blocked, no repair offered; a red delta run: blocked.
    const elsewhere = proof([full({ exit: 1, failingFiles: [T, 'x/b.test.ts'] }), delta()], fix);
    expect(elsewhere.verdict).toBe('missing');
    expect(elsewhere).not.toHaveProperty('repairable');
    expect(proof([red, delta({ exit: 1 })], fix).verdict).toBe('missing');
    // A green base never says repaired; a long list is cut at 10 with "+N more".
    expect(proof([full(), delta()], fix)).not.toHaveProperty('repaired');
    const many = Array.from({ length: 12 }, (_, i) => `x/f${i}.test.ts`);
    expect(GE.repairText({ base: A, sha: B, files: many })).toMatch(/x\/f9\.test\.ts \+2 more$/);
  });

  it('dp1 item 15: a docs-only change reuses the green full run at A, without a delta run; a red base stays not proven', () => {
    const docs = gitWith(['M\tREADME.md', 'M\tCHANGELOG.md']);
    const words = `full GREEN at ${A.slice(0, 7)}, only docs since (no tests to run)`;
    expect(proof([full()], docs)).toMatchObject({ verdict: 'green', proof: 'delta', base: A, tests: 0, text: words });
    // A green delta run on it (the quick gates, lint) says the same; a red one stands.
    expect(proof([full(), delta({ testsSeen: 0, ranFiles: [] })], docs)).toMatchObject({ verdict: 'green', text: words });
    expect(proof([full(), delta({ exit: 1, testsSeen: 0 })], docs).why).toMatch(/is red/);
    // A red full base: nothing was fixed.
    const red = proof([full({ exit: 1, failingFiles: [T] })], docs);
    expect(red.verdict).toBe('missing');
    // Not docs-only: a doc outside the allow list, or a test with it, still needs its delta run.
    expect(proof([full()], gitWith(['M\tdocs/guide.md'])).verdict).toBe('missing');
    expect(proof([full()], gitWith(['M\tREADME.md', `M\t${T}`])).verdict).toBe('missing');
  });

  it('dp1 r2 #3: the delta run must show it ran every changed test (and so every failing file of a red base)', () => {
    expect(delta({ ranFiles: [T, 'x/b.test.ts'] })).toMatchObject({ ran_files: [T, 'x/b.test.ts'] });
    const git = gitWith([`M\t${T}`, 'M\tREADME.md']);
    for (const base of [full(), full({ exit: 1, failingFiles: [T] })]) {
      expect(proof([base, delta()], git)).toMatchObject({ verdict: 'green', proof: 'delta' });
      for (const ranFiles of [[], ['x/other.test.ts'], null]) {
        const r = proof([base, delta({ ranFiles })], git);
        expect(r.verdict, JSON.stringify(ranFiles)).toBe('missing');
        expect(r.why).toMatch(new RegExp(`did not show that it ran .*${T.replace(/[./]/g, '.')}`));
      }
    }
  });

  it('off (gates.deltaProof false), without git, a red full run on the tip, and gates off: as before', () => {
    const git = gitWith([`M\t${T}`]);
    expect(proof([full(), delta()], git, { gates: { ...cfg.gates, deltaProof: false } })).toMatchObject({ verdict: 'missing', why: null });
    expect(proof([full(), delta()], null)).toMatchObject({ verdict: 'missing', why: null });
    expect(proof([full(), delta(), full({ sha: B, exit: 1 })], git)).toMatchObject({ verdict: 'red', proof: null });
    expect(proof([full(), delta()], git, { gates: { quick: cfg.gates.quick, full: [] } })).toMatchObject({ verdict: 'off' });
    expect(GE.deltaProofOn({})).toBe(true);
  });

  // PUSH-RED-1: the parent's red full run is no run on the tip, but nothing has shown it fixed.
  it('a red full run on a parent is a red signal until a full or delta run on top of it is green', () => {
    const line = [B, M, A];
    const git = gitWith([`M\t${T}`], { line });
    const words = `the full gate run at ${A.slice(0, 7)}, 2 commit(s) before the tip, is red with no green full or delta run on top`;
    const red = full({ exit: 1, failingFiles: [T] });
    expect(proof([red], git)).toMatchObject({ verdict: 'missing', redSignals: [words] });
    // A later quick green on the tip, a red delta run, or a delta run that did not run the failing file: still red.
    const deltaWords = `the delta run at ${M.slice(0, 7)}, 1 commit(s) before the tip, is red with no green full or delta run on top`;
    const open: [string, unknown[], string[]?][] = [
      ['a green quick run on the tip', [e({ sha: B, gates: cfg.gates.quick, setupHash: S })]],
      ['a red delta run between', [delta({ sha: M, exit: 1 })], [deltaWords, words]],
      ['a delta run without the failing file', [delta({ sha: M, ranFiles: ['x/other.test.ts'] })]],
      ['a green full run before the red one', []],
    ];
    for (const [name, more, all = [words]] of open) expect(proof([full({ sha: 'd'.repeat(40) }), red, ...more], git).redSignals, name).toEqual(all);
    // Green on top: a full run or a repairing delta run on the commit between, or on the tip.
    const done: [string, unknown[]][] = [
      ['a full run between', [full({ sha: M })]],
      ['a delta run between', [delta({ sha: M })]],
      ['a delta run on the tip', [delta()]],
      ['a full run on the tip', [full({ sha: B })]],
      ['a rerun of the red one', [full()]],
    ];
    for (const [name, more] of done) expect(proof([red, ...more], git).redSignals, name).toBeUndefined();
    // A full run stopped by its time budget holds as a red one: only a quick run is excused (JAM-1).
    expect(proof([full({ exit: 1, failed: cfg.gates.full, timedOut: true, timedOutGates: cfg.gates.full })], git).redSignals).toEqual([words]);
    // With no red full run there is nothing to look for, and no check at all stays quiet.
    for (const entries of [[], [full()]]) {
      const p = proof(entries, gitWith([`M\t${T}`], { line: [] }));
      expect(p.redSignals).toBeUndefined();
      expect(p.unread).toBeUndefined();
    }
    // git cannot list the commits: the red run may be on one of them.
    expect(proof([red], gitWith([], { line: [] }))).toMatchObject({ verdict: 'missing', unread: 'the commits before bbbbbbb' });
    expect(proof([red], null)).toMatchObject({ verdict: 'missing', unread: 'the commits before bbbbbbb' });
  });

  it('narrowedRun: {base}, QUEUE_GATE_BASE in the command, or a pick line below the total; a whole run is not', () => {
    const run = (x: Record<string, unknown> = {}) => GE.narrowedRun({ command: 'npm t', out: 'ok\n', filled: false, ...x });
    const pick = (n: number) => ({ out: `> t\r\ntest:changed: ${n} of 640 test files (3 changed files)\r\nok\n` });
    expect(run({ filled: true })).toBe(true);
    expect(run({ command: 'node t.mjs --since "$QUEUE_GATE_BASE"' })).toBe(true);
    expect(run(pick(12))).toBe(true);
    for (const x of [{}, pick(640), { out: 'test:changed: FULL: package-lock.json changed (2.1 s)' }, { out: null }]) expect(run(x), JSON.stringify(x)).toBe(false);
  });

  // PUSH-HOLDS-CUT-2: before, only a red full run of the current setup was seen on a commit before the tip.
  it('any red run on a commit before the tip is a red signal until a later green run covers it, with or without a full gate set up', () => {
    const plain = gitWith(['M\tplugin/x/a.js'], { line: [B, M, A] });
    const oldest = [B, M, A];
    // merge-base on a straight line is the older of the two; an unknown commit has none.
    const git = (a: string[]) => {
      if (a[0] !== 'merge-base') return plain(a);
      const at = a.slice(1).map((c) => oldest.indexOf(c));
      return at.includes(-1) ? null : oldest[Math.max(...at)];
    };
    const quick = (x: Record<string, unknown> = {}) => e({ sha: M, gates: cfg.gates.quick, setupHash: S, time: '2026-01-01T00:00:00.000Z', ...x });
    const old = GE.setupHash({ quick: ['old'], full: ['old'] });
    const at = (what: string, sha: string, n: number, by: string) => `${what} at ${sha.slice(0, 7)}, ${n} commit(s) before the tip, is red with no green ${by} on top`;
    const words = [at('the quick gate run', M, 1, 'run')];
    const noFull = { gates: { quick: cfg.gates.quick, full: [] } };
    const red = quick({ exit: 1 });
    const done = (x: Record<string, unknown>) => GE.doneEntry({ sha: M, command: 'npm t', ok: false, clean: true, step: 'merge', task: 'T-1', ...x });
    const open: [string, unknown[], string[]][] = [
      ['a quick run', [red], words],
      ['a green one before it on the same commit', [quick(), red], words],
      ['a green one on an older commit, recorded later', [red, quick({ sha: A })], words],
      ['a green one of fewer commands', [red, quick({ sha: B, gates: [cfg.gates.quick[0]] })], words],
      ['a green one with uncommitted changes', [red, quick({ sha: B, clean: false })], words],
      ['a green one of another writer', [red, { ...quick({ sha: B }), writer: 'track' }], words],
      ['a green one on a commit off the line', [red, quick({ sha: 'd'.repeat(40) })], words],
      ['a full run of other gates', [full({ sha: A, gates: ['old'], setupHash: old, exit: 1 })], [at('the full gate run', A, 2, 'full or delta run')]],
      ['a full run with uncommitted changes', [full({ sha: A, clean: false, exit: 1 })], [at('the full gate run', A, 2, 'full or delta run')]],
      ['a done command', [done({})], [at("a task's done command", M, 1, 'run')]],
      ['two of a kind, the newest named', [quick({ sha: A, exit: 1 }), red], words],
    ];
    for (const [name, entries, want] of open) expect(proof(entries, git), name).toMatchObject({ verdict: 'missing', redSignals: want });
    const covered: [string, unknown[]][] = [
      ['a rerun on the same commit', [red, quick()]],
      ['a quick run on the tip', [red, quick({ sha: B })]],
      ['a quick run on the tip, recorded first', [quick({ sha: B }), red]],
      ['a full run on the tip', [red, full({ sha: B })]],
      ['the quick gate changed since, and is green on the tip', [quick({ gates: ['old'], setupHash: old, exit: 1 }), quick({ sha: B })]],
      ['a full run of other gates, then the full run now set up', [full({ gates: ['old'], setupHash: old, exit: 1 }), full({ sha: M })]],
      ['a done command, green again on the tip', [done({}), done({ sha: B, ok: true })]],
      ['stopped only by its time budget', [quick({ exit: 1, failed: [cfg.gates.quick[1]], timedOut: true, timedOutGates: [cfg.gates.quick[1]] })]],
      ['off the line', [quick({ sha: 'd'.repeat(40), exit: 1 })]],
    ];
    for (const [name, entries] of covered) {
      expect(proof(entries, git).redSignals, name).toBeUndefined();
      expect(proof(entries, git).unread, name).toBeUndefined();
    }
    // A green base check (base-health.json) is a later green run too, for a red quick run only.
    const check = (x: Record<string, unknown> = {}) => ({ tip: B, status: 'green', at: '2099-01-01T00:00:00.000Z', commands: cfg.gates.quick, gate_base: A, ...x });
    for (const [name, c] of [['on the tip', check()], ['on the same commit, later', check({ tip: M, gate_base: undefined })], ['of the whole commit', check({ gate_base: undefined })]] as const)
      expect(proof([red], git, cfg, [c]).redSignals, name).toBeUndefined();
    const weak: [string, unknown[]][] = [
      ['a red one', [check({ status: 'red' })]],
      ['green, then red on the same tip', [check(), check({ status: 'red' })]],
      ['a sync', [check({ status: 'synced' })]],
      ['one of the change since the red commit only', [check({ gate_base: M })]],
      ['one before the red run', [check({ tip: M, at: '2000-01-01T00:00:00.000Z' })]],
      ['a narrowed one on the same commit, after a red run of everything', [check({ tip: M })]],
      ['one of an older commit', [check({ tip: A, gate_base: undefined })]],
      ['one of other commands', [check({ commands: ['old'] })]],
    ];
    for (const [name, checks] of weak) expect(proof([red], git, cfg, checks).redSignals, name).toEqual(words);
    expect(proof([full({ exit: 1 })], git, cfg, [check()]).redSignals).toHaveLength(1);
    // On the tip itself too: a flaky quick gate that was green on the rerun is recorded there alone.
    const flaked = quick({ sha: B, exit: 1 });
    const whole = { gate_base: undefined };
    const onTip = ['the quick gate run on bbbbbbb is red'];
    expect(proof([flaked], git, cfg, [check(whole)]).redSignals).toBeUndefined();
    for (const x of [{ status: 'red' }, { tip: M }, { commands: ['old'] }, { at: '2000-01-01T00:00:00.000Z' }, { at: 'garbage' }])
      expect(proof([flaked], git, cfg, [check({ ...whole, ...x })]).redSignals, JSON.stringify(x)).toEqual(onTip);
    // There a narrowed run or check never clears a red run of everything, also when a merge records it without its base.
    expect(proof([flaked], git, cfg, [check()]).redSignals).toEqual(onTip);
    expect(proof([flaked, quick({ sha: B, base: A })], git).redSignals).toEqual(onTip);
    expect(proof([flaked, quick({ sha: B, base: A })], git, cfg, [check(whole)]).redSignals).toEqual(onTip);
    // It clears a narrowed red one with the same base (no git needed) or a newer one, never one with an older base.
    const narrow = (base: string) => quick({ sha: B, exit: 1, base });
    expect(proof([narrow(A)], null, cfg, [check()]).redSignals).toBeUndefined();
    expect(proof([narrow(M)], git, cfg, [check()]).redSignals).toBeUndefined();
    expect(proof([narrow(A)], git, cfg, [check({ gate_base: M })]).redSignals).toEqual(onTip);
    expect(proof([narrow(A), quick({ sha: B, base: A })], git).redSignals).toBeUndefined();
    // The same rule once another commit is on top.
    expect(proof([quick({ exit: 1, base: A })], git, cfg, [check({ tip: M })]).redSignals).toBeUndefined();
    // A quick run narrowed to the change since a base never tested a commit that base holds.
    const T9 = '9'.repeat(40);
    const forked = (at: string | null) => (a: string[]) => (a[0] === 'merge-base' ? at : a[0] === 'rev-parse' && a.at(-1) === `${B}^2` ? T9 : git(a));
    expect(quick({ base: M })).toMatchObject({ base: M });
    expect(quick()).not.toHaveProperty('base');
    expect(proof([red, quick({ sha: B, base: M })], git).redSignals).toEqual(words);
    expect(proof([red, quick({ sha: B, base: A })], git).redSignals).toBeUndefined();
    // A base off the line, as a track's tip: git says whether it holds the red commit; no answer clears nothing.
    expect(proof([red, quick({ sha: B, base: T9 })], forked(A)).redSignals).toBeUndefined();
    for (const at of [M, null]) expect(proof([red, quick({ sha: B, base: T9 })], forked(at)).redSignals).toEqual(words);
    // The base check a merge records from its own quick run has no base of its own: that run's counts, also a reused one's.
    const settled = check({ gate_base: undefined });
    const reused = check({ gate_base: undefined, skipped: 'the same tree' });
    expect(proof([red, quick({ sha: B, base: M })], git, cfg, [settled]).redSignals).toEqual(words);
    expect(proof([red, quick({ sha: T9, base: M })], forked(null), cfg, [reused]).redSignals).toEqual(words);
    expect(proof([red, quick({ sha: T9, base: A })], forked(A), cfg, [reused]).redSignals).toBeUndefined();
    expect(proof([red, quick({ sha: T9 })], forked(null), cfg, [reused]).redSignals).toBeUndefined();
    // Only the commits the remote base does not have (git knows the ref here; above it does not, so the whole line counts).
    const sending = (list: string[] | null) => (args: string[]) => {
      if (args[0] === 'rev-parse') return args.at(-1) === 'refs/remotes/up/trunk' ? A : null;
      return args.includes('--not') ? (args.at(-1) === 'refs/remotes/up/trunk' && list ? list.join('\n') : null) : git(args);
    };
    const up = { ...cfg, remote: 'up', baseBranch: 'trunk' };
    const oldFull = full({ sha: A, exit: 1 });
    expect(proof([oldFull, red], sending([B]), up).redSignals).toBeUndefined();
    expect(proof([oldFull, red], sending([B]), up).unread).toBeUndefined();
    expect(proof([oldFull, red], sending([B, M]), up).redSignals).toEqual(words);
    expect(proof([oldFull, red], sending([B, M]), { ...up, remote: 'other' }).redSignals).toHaveLength(2);
    expect(proof([red], sending(null), up)).toMatchObject({ verdict: 'missing', unread: 'the commits before bbbbbbb' });
    // No full gate set up: the verdict stays "off", and the red quick run is a signal all the same.
    expect(proof([red], git, noFull)).toMatchObject({ verdict: 'off', redSignals: words });
    expect(proof([red, quick({ sha: B, setupHash: GE.setupHash(noFull.gates) })], git, noFull).redSignals).toBeUndefined();
    // Nothing could clear a red full run there, so it does not hold for ever.
    expect(proof([full({ exit: 1 })], git, noFull).redSignals).toBeUndefined();
    // Only docs since a green full run: that proof runs nothing on the tip, so a red run in between is still open.
    const docs = gitWith(['M\tREADME.md'], { line: [B, M, A] });
    expect(proof([full(), red], docs)).toMatchObject({ verdict: 'green', proof: 'delta', redSignals: words });
    expect(proof([red], gitWith([], { line: [] }))).toMatchObject({ verdict: 'missing', unread: 'the commits before bbbbbbb' });
  });

  it('a red run recorded after the green proof of the tip is a red signal; one the proof came after is not', () => {
    const git = gitWith([`M\t${T}`]);
    const quick = e({ sha: B, gates: cfg.gates.quick, setupHash: S, exit: 1 });
    const words = ['the quick gate run on bbbbbbb is red'];
    expect(proof([full({ sha: B }), quick], git)).toMatchObject({ verdict: 'green', proof: 'full', redSignals: words });
    expect(proof([full(), delta(), quick], git)).toMatchObject({ verdict: 'green', proof: 'delta', redSignals: words });
    // Only docs since: the green full run is on the parent, so the red run on the tip is the newer word.
    expect(proof([full(), quick], gitWith(['M\tREADME.md']))).toMatchObject({ verdict: 'green', proof: 'delta', redSignals: words });
    expect(proof([quick, full({ sha: B })], git).redSignals).toBeUndefined();
    expect(proof([full(), quick, delta()], git).redSignals).toBeUndefined();
  });
});

describe('DP-5: a green CI run on exactly the tip as the full proof (pushProof, push.ciProof)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
  const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
  const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const cfg = { gates: { quick: ['npm run lint'], full: ['npm test'] }, push: { ciProof: true, ciProofWorkflows: ['CI'] } };
  const S = GE.setupHash(cfg.gates);
  const run = (x: Record<string, unknown> = {}) =>
    ({ databaseId: 7, name: 'CI', workflowName: 'CI', workflowDatabaseId: 100, event: 'push', status: 'completed', conclusion: 'success', headSha: B, ...x });
  const lint = (x: Record<string, unknown> = {}) => run({ databaseId: 8, workflowName: 'Lint', name: 'Lint', workflowDatabaseId: 200, ...x });
  let calls: string[][] = [];
  const ghWith = (runs: unknown, r: Record<string, unknown> = {}) => (args: string[]) => {
    calls.push(args);
    return { code: 0, out: typeof runs === 'string' ? runs : JSON.stringify(runs), missing: false, timedOut: false, ...r };
  };
  /** git that only knows the push remote's URL (fix round 1 L1: gh is pointed at that repo). */
  const remoteGit = (url: string | null = 'https://github.com/acme/app.git') => (args: string[]) =>
    args[0] === 'remote' && args[1] === 'get-url' && args[2] === '--push' && args[3] === 'origin' ? url : null;
  const proof = (entries: unknown[], gh: unknown, c: object = cfg, git: unknown = remoteGit()) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-evidence-'));
    temporary.push(dir);
    fs.writeFileSync(GE.storeFile(dir), JSON.stringify({ version: 1, entries }));
    calls = [];
    return GE.pushProof({ folder: dir, sha: B, cfg: c, git, gh } as never);
  };

  it('green with the words when every configured workflow finished green on exactly the tip, read with the watch\'s gh call', () => {
    const r = proof([], ghWith([run(), lint()]));
    expect(r).toMatchObject({ verdict: 'green', proof: 'ci', ciWhy: null });
    expect(r.text).toBe(`CI GREEN at ${B.slice(0, 7)} (CI), a run that already finished on exactly this commit`);
    // The CI watch's call (lib/ciWatch.js RUN_FIELDS) with headSha, the workflow id and the head branch added, on the
    // push remote's repo, once, and never a wait.
    expect(calls).toEqual([
      ['run', 'list', '--commit', B, '--json', 'databaseId,name,workflowName,status,conclusion,url,attempt,event,headSha,workflowDatabaseId,headBranch', '--limit', '200', '--repo', 'github.com/acme/app'],
    ]);
    // Two workflows: both must be green.
    const two = { ...cfg, push: { ciProof: true, ciProofWorkflows: ['CI', 'Lint'] } };
    expect(proof([], ghWith([run(), lint()]), two)).toMatchObject({ verdict: 'green', proof: 'ci' });
    expect(proof([], ghWith([run()]), two)).toMatchObject({ verdict: 'missing', ciWhy: expect.stringMatching(/no push run of Lint/) });
  });

  it('off by default, and without a gh runner: gh is never asked and nothing is said', () => {
    expect(QC.STANDARD.push).toMatchObject({ ciProof: false, ciProofWorkflows: [] });
    const off = { ...cfg, push: {} };
    expect(proof([], ghWith([run()]), off)).toMatchObject({ verdict: 'missing', proof: null, ciWhy: null });
    expect(calls).toEqual([]);
    expect(proof([], ghWith([run()]), { ...cfg, push: { ciProof: 'yes', ciProofWorkflows: ['CI'] } })).toMatchObject({ verdict: 'missing', ciWhy: null });
    expect(proof([], null)).toMatchObject({ verdict: 'missing', proof: null, ciWhy: null });
  });

  it('missing, with one reason, for no CI data, gh trouble, a pending run, another sha and anything but success', () => {
    const why = (gh: unknown, c: object = cfg) => {
      const r = proof([], gh, c);
      expect(r.verdict).toBe('missing');
      expect(r.proof).toBeNull();
      return r.ciWhy;
    };
    expect(why(ghWith([]))).toMatch(/no push run of CI on bbbbbbbbbbbb/);
    expect(why(ghWith([run({ status: 'in_progress', conclusion: '' })]))).toMatch(/not done \(in_progress\)/);
    expect(why(ghWith([run({ headSha: A })]))).toMatch(/no push run of CI/);
    for (const c of ['skipped', 'neutral', 'failure', 'cancelled', ''])
      expect(why(ghWith([run({ conclusion: c })])), c).toMatch(new RegExp(`CI on bbbbbbbbbbbb is ${c || 'without a result'}`));
    // The newest run decides: a red rerun after a green one is red.
    expect(why(ghWith([run(), run({ databaseId: 9, conclusion: 'failure' })]))).toMatch(/is failure/);
    // A run of another workflow whose run name (a run-name can hold a commit title) equals the configured name: not it.
    expect(why(ghWith([run({ workflowName: 'Deploy', name: 'CI' })]))).toMatch(/no push run of CI/);
    // PUSH-RED-1: an answer that is no list of runs says nothing, so it is not "no run".
    for (const text of ['not json', '', '{}', 'null', '[1]']) expect(why(ghWith(text)), text).toBe('gh run list gave an answer that is not a list of runs');
    expect(why(ghWith([], { missing: true, code: null }))).toMatch(/gh \(the GitHub CLI\) was not found/);
    expect(why(ghWith([], { code: 4 }))).toMatch(/gh is not logged in/);
    expect(why(ghWith([], { code: 1 }))).toMatch(/gh run list failed \(exit 1\)/);
    expect(why(ghWith([], { timedOut: true, code: null }))).toMatch(/did not answer/);
    expect(why(() => { throw new Error('boom'); })).toMatch(/gh run list failed/);
    expect(why(ghWith([run()]), { ...cfg, push: { ciProof: true, ciProofWorkflows: [] } })).toMatch(/push\.ciProofWorkflows is empty/);
    expect(calls).toEqual([]);
  });

  it('fix round 1 M3 and L2: each workflow file and event decides on its own; only push and pull_request runs count', () => {
    const why = (runs: unknown[]) => {
      const r = proof([], ghWith(runs));
      expect(r.verdict).toBe('missing');
      return r.ciWhy;
    };
    // A second workflow file also named CI (another workflow id) with a red run: not hidden by a green one.
    expect(why([run(), run({ databaseId: 3, workflowDatabaseId: 101, conclusion: 'failure' })])).toMatch(/CI on bbbbbbbbbbbb is failure/);
    // A newer green pull_request run does not hide a red push run of the same workflow.
    expect(why([run({ conclusion: 'failure' }), run({ databaseId: 9, event: 'pull_request' })])).toMatch(/is failure/);
    // Only push and pull_request: a green run started by hand is no proof, and a red one there is not counted either.
    expect(why([run({ event: 'workflow_dispatch' })])).toMatch(/no push run of CI/);
    expect(proof([], ghWith([run(), run({ databaseId: 9, event: 'schedule', conclusion: 'failure' })]))).toMatchObject({ verdict: 'green', proof: 'ci' });
    // Both files green, both events green: proof, and every push run counted is named (dp5b L3: a pull_request run is
    // never counted, so it is not named).
    const both = proof([], ghWith([run(), run({ databaseId: 3, workflowDatabaseId: 101 }), run({ databaseId: 9, event: 'pull_request' })]));
    expect(both).toMatchObject({ verdict: 'green', proof: 'ci' });
    expect(both.checks.map((c: { id: number }) => c.id).sort()).toEqual([3, 7]);
    // A run without a workflow id cannot be grouped: no proof.
    expect(why([run({ workflowDatabaseId: undefined })])).toMatch(/no workflow id/);
  });

  it('dp5b L3: a pull_request run never proves the tip (gh cannot tell its target branch); a red or pending one still stops it', () => {
    const why = (runs: unknown[]) => {
      const r = proof([], ghWith(runs));
      expect(r).toMatchObject({ verdict: 'missing', proof: null });
      return r.ciWhy;
    };
    const pr = (x: Record<string, unknown> = {}) => run({ databaseId: 9, event: 'pull_request', headBranch: 'feature', ...x });
    // Only a green pull_request run: it tested the tip merged into a branch gh does not name, so no proof, and the line
    // says why (with the PR's head branch).
    expect(why([pr()])).toBe(
      'no push run of CI on bbbbbbbbbbbb: a pull_request run (from feature) never counts, since gh does not say which branch it targets',
    );
    expect(why([pr({ headBranch: undefined })])).toMatch(/^no push run of CI on bbbbbbbbbbbb: a pull_request run never counts/);
    // A green push run proves it; a green pull_request run beside it changes nothing.
    expect(proof([], ghWith([run({ headBranch: 'feature' }), pr()]))).toMatchObject({ verdict: 'green', proof: 'ci' });
    // A red or pending pull_request run beside a green push run still stops the proof (it may target the base).
    expect(why([run(), pr({ conclusion: 'failure' })])).toMatch(/CI on bbbbbbbbbbbb is failure/);
    expect(why([run(), pr({ status: 'queued', conclusion: '' })])).toMatch(/not done \(queued\)/);
  });

  it('dp5b L1: gh may return at most the run limit; exactly the limit back is no proof (an older red run may be cut off)', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const CW = require('../../../../plugin/scripts/orchestrator/lib/ciWatch.js');
    expect(CW.RUN_LIMIT).toBe(200);
    const many = (n: number) => Array.from({ length: n }, (_, i) => run({ databaseId: 1000 + i }));
    // One under the limit: every run was seen, the newest is green.
    expect(proof([], ghWith(many(CW.RUN_LIMIT - 1)))).toMatchObject({ verdict: 'green', proof: 'ci' });
    // Exactly the limit (or more): gh may have left out an older run, so nothing counts.
    for (const n of [CW.RUN_LIMIT, CW.RUN_LIMIT + 1]) {
      const r = proof([], ghWith(many(n)));
      expect(r).toMatchObject({ verdict: 'missing', proof: null });
      expect(r.ciWhy).toBe(`gh returned ${n} runs for bbbbbbb, the limit (200), so an older red run may be missing`);
    }
  });

  it('fix round 1 L1: gh asks the push remote\'s GitHub repo; a remote it cannot read is no proof', () => {
    const repo = (url: string | null) => {
      const r = proof([], ghWith([run()]), cfg, remoteGit(url));
      return r.proof === 'ci' ? calls[0][calls[0].indexOf('--repo') + 1] : r.ciWhy;
    };
    expect(repo('https://github.com/acme/app.git')).toBe('github.com/acme/app');
    expect(repo('https://github.com/acme/app')).toBe('github.com/acme/app');
    expect(repo('git@github.com:acme/app.git')).toBe('github.com/acme/app');
    expect(repo('ssh://git@github.com/acme/app.git')).toBe('github.com/acme/app');
    expect(repo('https://user@ghe.example.com/team/app.git')).toBe('ghe.example.com/team/app');
    for (const bad of [null, '', '/srv/git/app.git', 'https://github.com/acme', `https://github.com/${'-'}x/app`, 'https://github.com/acme/app/extra'])
      expect(repo(bad), String(bad)).toMatch(/cannot tell the GitHub repo of origin/);
    expect(calls).toEqual([]);
    // Another remote name in the config is the one read.
    const r = proof([], ghWith([run()]), { ...cfg, remote: 'up' }, (a: string[]) => (a[2] === '--push' && a[3] === 'up' ? 'git@github.com:o/n.git' : null));
    expect(r.proof).toBe('ci');
    expect(calls[0].slice(-2)).toEqual(['--repo', 'github.com/o/n']);
    // No git runner at all: no repo, no proof.
    expect(proof([], ghWith([run()]), cfg, null).ciWhy).toMatch(/cannot tell the GitHub repo/);
  });

  it('CIPROOF-PREPUSH-1 (reverses fix round 1 M2): a red local run on the tip no longer stops a green CI run on exactly it', () => {
    const delta = (x: Record<string, unknown> = {}) =>
      e({ kind: 'delta', sha: B, base: A, gates: cfg.gates.quick, setupHash: S, testsSeen: 3, cleanAfter: true, ...x });
    expect(proof([delta({ exit: 1 })], ghWith([run()]))).toMatchObject({ verdict: 'green', proof: 'ci' });
    expect(proof([e({ kind: 'full', sha: B, gates: ['npm test'], setupHash: GE.setupHash({ full: ['old'] }), exit: 1 })], ghWith([run()]))).toMatchObject({ proof: 'ci' });
    // A red CI run on the tip is still no proof.
    expect(proof([delta({ exit: 1 })], ghWith([run({ conclusion: 'failure' })]))).toMatchObject({ verdict: 'missing', proof: null });
  });

  it('a green local full on the tip wins without gh; a red one is beaten only by a green CI run on exactly the tip; gates off stays off', () => {
    const full = (x: Record<string, unknown> = {}) => e({ kind: 'full', sha: B, gates: ['npm test'], setupHash: S, ...x });
    // CIPROOF-PREPUSH-1: red local full + green CI on the tip = the CI proof, the local failing files still named.
    const over = proof([full({ exit: 1, failingFiles: ['t/a.test.ts'] })], ghWith([run()]));
    expect(over).toMatchObject({ verdict: 'green', proof: 'ci', ciWhy: null });
    expect(over.text).toMatch(/^CI GREEN at bbbbbbb \(CI\).*the local full run there was red$/);
    // Red local full + red or no CI run: red as before, with CI's reason.
    const red = proof([full({ exit: 1 })], ghWith([run({ conclusion: 'failure' })]));
    expect(red).toMatchObject({ verdict: 'red', proof: null });
    expect(red.ciWhy).toMatch(/CI on bbbbbbbbbbbb is failure/);
    // Without a gh runner or with the setting off: red, gh not asked.
    calls = [];
    expect(proof([full({ exit: 1 })], null)).toMatchObject({ verdict: 'red', proof: null, ciWhy: null });
    expect(proof([full({ exit: 1 })], ghWith([run()]), { ...cfg, push: {} })).toMatchObject({ verdict: 'red', ciWhy: null });
    expect(calls).toEqual([]);
    expect(proof([full()], ghWith([run()]))).toMatchObject({ verdict: 'green', proof: 'full' });
    expect(calls).toEqual([]);
    expect(proof([], ghWith([run()]), { ...cfg, gates: { quick: [], full: [] } })).toMatchObject({ verdict: 'off' });
    expect(proof([], ghWith([run()]), { ...cfg, gateEvidence: { mode: 'off' } })).toMatchObject({ verdict: 'off' });
  });

  // PUSH-HOLDS-CUT-1: "missing" only says nothing proves the tip. A missing gate alone holds nothing (PUSH-HOLDS-CUT-2: in
  // no mode), so each red signal on the tip must come with the proof and hold the push.
  it('every red signal on the tip comes with a missing proof, and each of them is BLOCKED in every mode', () => {
    const red = (x: Record<string, unknown>) => e({ sha: B, setupHash: S, exit: 1, ...x });
    const quick = red({ kind: 'quick', gates: cfg.gates.quick });
    // Entries as gates.mjs records them: `failed` names every command that is not green, also the stopped ones, and a
    // command not started after a stall; exit 1, or 3 when nothing but a stall failed.
    const [LINT, UNIT] = ['npm run lint', 'npm run test:quick'];
    const stop = (x: Record<string, unknown> = {}) =>
      red({ kind: 'quick', gates: [LINT, UNIT], failed: [UNIT], timedOut: true, timedOutGates: [UNIT], ...x });
    const fail = { conclusion: 'failure' };
    const none = ghWith([]);
    const signals: [string, unknown[], unknown, string][] = [
      ['a red quick run, then one stopped at the time budget', [red({ kind: 'quick', gates: [LINT, UNIT], failed: [UNIT] }), stop()], none, 'the quick gate run on bbbbbbb is red'],
      ['a quick run red before the time budget stopped it', [stop({ failed: [LINT, UNIT] })], none, 'the quick gate run on bbbbbbb is red'],
      ['a delta run stopped at the time budget', [stop({ kind: 'delta', base: A })], none, 'the delta run on bbbbbbb is red'],
      ['a full run of other commands stopped at the time budget', [stop({ kind: 'full' })], none, 'a full gate run (other gates, or uncommitted changes) on bbbbbbb is red'],
      ['a delta run', [red({ kind: 'delta', base: A, gates: cfg.gates.quick })], none, 'the delta run on bbbbbbb is red'],
      ['a quick run', [quick], none, 'the quick gate run on bbbbbbb is red'],
      ['a full run under another setup', [red({ kind: 'full', gates: ['npm test'], setupHash: GE.setupHash({ full: ['old'] }) })], none, 'a full gate run (other gates, or uncommitted changes) on bbbbbbb is red'],
      ['a full run of other commands', [red({ kind: 'full', gates: ['old'] })], none, 'a full gate run (other gates, or uncommitted changes) on bbbbbbb is red'],
      ['a full run with uncommitted changes', [red({ kind: 'full', gates: ['npm test'], clean: false })], none, 'a full gate run (other gates, or uncommitted changes) on bbbbbbb is red'],
      ['a done command', [GE.doneEntry({ sha: B, command: 'npm t', ok: false, clean: true, step: 'merge', task: 'T-1' })], none, "a task's done command on bbbbbbb is red"],
      ['an entry of another writer', [{ ...quick, writer: 'track' }], none, 'the quick gate run on bbbbbbb is red'],
      ['a green run of fewer commands after it', [quick, e({ kind: 'quick', sha: B, gates: ['other'], setupHash: S })], none, 'the quick gate run on bbbbbbb is red'],
      ['a CI run', [], ghWith([run(fail)]), 'the CI run CI on bbbbbbb is red'],
      ['a CI run behind a pending one', [], ghWith([run({ status: 'queued', conclusion: '' }), run({ workflowDatabaseId: 101, ...fail })]), 'the CI run CI on bbbbbbb is red'],
      ['a CI run on a pull request', [], ghWith([run({ event: 'pull_request', ...fail })]), 'the CI run CI on bbbbbbb is red'],
    ];
    // What holds the push (the reason of BLOCKED), or null: the same in every mode. No record in the data folder itself.
    const folder = path.join(os.tmpdir(), 'ravenseat-gate-evidence-none');
    const holds = (p: { verdict: string; redSignals?: string[]; unread?: string }) => {
      const said = ['owner', 'threshold', 'per-merge'].map((mode) => {
        const c = { push: { mode, minTasks: 0 } };
        const blocked = PB.pushHolds({ cfg: c, folder, tip: B, proof: p } as never);
        const v = PB.batchVerdict({ batch: { firstParent: 1, taskCount: 1, tip: B }, setup: PB.pushSetup(c), fullGate: p.verdict, blocked } as never);
        return v.verdict === 'BLOCKED' ? v.reason : v.verdict === 'READY' ? null : v.verdict;
      });
      expect(new Set(said).size, said.join(' | ')).toBe(1);
      return said[0];
    };
    const CLEARS = (words: string) =>
      `${words} (cleared by a green run of the same kind, or a green full or delta run, on the tip${words.startsWith('the quick gate') ? '; ravenseat gates --quick in the main checkout is one' : ''})`;
    for (const [name, entries, gh, words] of signals) {
      const p = proof(entries, gh);
      expect(p, name).toMatchObject({ verdict: 'missing', redSignals: [words] });
      expect(holds(p), name).toBe(CLEARS(words));
    }
    // No red signal: no run at all, a red run on another commit, one a rerun cleared, a CI run that was only skipped.
    // PUSH-HOLDS-CUT-2: the other commit is not one before the tip (git lists only B), else its red run would count.
    const alone = (args: string[]) => (args[0] === 'rev-list' ? `${B}\n` : remoteGit()(args));
    const quiet: [string, unknown[], unknown][] = [
      ['nothing', [], none],
      ['another commit', [{ ...quick, sha: A }], ghWith([run({ headSha: A, ...fail })])],
      ['a green rerun', [quick, e({ kind: 'quick', sha: B, gates: cfg.gates.quick, setupHash: S })], none],
      ['a skipped CI run', [], ghWith([run({ conclusion: 'skipped' })])],
      // JAM-1: a quick run stopped only by its time budget is unverified, not red (a staged merge lands on such a run).
      ['a quick run stopped only by its time budget', [stop()], none],
      ['a stalled quick run', [stop({ exit: 3, failed: [LINT, UNIT], timedOutGates: [LINT], notStarted: [UNIT] })], none],
      // PUSH-RED-1: what receive writes for a gate that never ran (cli/merge/receiveChecks.mjs) is no red run.
      ['a deferred gate', [{ id: 'def-1', writer: GE.WRITER, sha: B, kind: 'deferred', state: 'deferred', ok: null, ran: false }], none],
      ['a gate wait that gave up', [{ id: 'wgu-1', writer: GE.WRITER, sha: B, kind: 'wait-gave-up', state: 'timeout', ok: null, ran: false }], none],
    ];
    for (const [name, entries, gh] of quiet) {
      const p = proof(entries, gh, cfg, alone);
      expect(p.redSignals, name).toBeUndefined();
      expect(holds(p), name).toBeNull();
    }
    // CI was asked and gave no answer: a red run could be hidden.
    const dark = proof([], ghWith([], { code: 1 }));
    expect(dark).toMatchObject({ verdict: 'missing', unread: 'the CI runs' });
    expect(holds(dark)).toBe('the CI runs could not be read, so a red check may be hidden');
    expect(proof([], ghWith('<html>'))).toMatchObject({ verdict: 'missing', unread: 'the CI runs' });
    // PUSH-RED-1: no full gate set up means none is required, not that a red run is fine. The verdict stays "off".
    const noFull = { ...cfg, gates: { quick: cfg.gates.quick, full: [] } };
    const local = proof([quick], none, noFull);
    expect(local).toMatchObject({ verdict: 'off', redSignals: ['the quick gate run on bbbbbbb is red'] });
    expect(holds(local)).toBe(CLEARS('the quick gate run on bbbbbbb is red'));
    // The way out is named with the base gate on and off.
    for (const enabled of [true, false])
      expect(PB.pushHolds({ cfg: { gates: noFull.gates, baseGate: { enabled } }, folder, tip: B, proof: local } as never)).toEqual([CLEARS('the quick gate run on bbbbbbb is red')]);
    expect(proof([], ghWith([run(fail)]), noFull)).toMatchObject({ verdict: 'off', redSignals: ['the CI run CI on bbbbbbb is red'] });
    const darkOff = proof([], ghWith([], { code: 1 }), noFull);
    expect(darkOff).toMatchObject({ verdict: 'off', unread: 'the CI runs' });
    expect(holds(darkOff)).toBe('the CI runs could not be read, so a red check may be hidden');
    const quietOff = proof([], none, noFull);
    expect(quietOff.redSignals).toBeUndefined();
    expect(holds(quietOff)).toBeNull();
  });

  describe('PUSH-DOCS-1: only docs changed since the remote base commit, which CI proved', () => {
    /** git with A as the remote base commit and B on top of it; `raw`: the files that changed between them. */
    const docsGit = ({ raw = ['README.md'], onTop = true, remote = A as string | null } = {}) => (args: string[]) => {
      if (args[0] === 'rev-parse' && args.at(-1) === 'refs/remotes/origin/main^{commit}') return remote;
      if (args[0] === 'merge-base') return onTop ? '' : null;
      if (args.includes('diff') && args.includes('--raw')) return raw.map((f) => `:100644 100644 1111111 2222222 M\t${f}\n`).join('');
      return remoteGit()(args);
    };
    /** gh answers for each commit on its own: nothing on B, and `onA` on A. */
    const ghAt = (onA: unknown[], r: Record<string, unknown> = {}, onB: unknown[] = []) => (args: string[]) =>
      ghWith(args[3] === A ? onA : onB, args[3] === A ? r : {})(args);
    const green = (x: Record<string, unknown> = {}) => run({ headSha: A, ...x });
    const asked = () => calls.map((c) => c[3]);

    it('is a green CI proof that names the proven commit; GitHub is asked for the tip and once for that commit', () => {
      const r = proof([], ghAt([green()]), cfg, docsGit());
      expect(r).toMatchObject({ verdict: 'green', proof: 'ci', docsOnly: true, base: A, why: null, ciWhy: null });
      expect(r.text).toBe(`CI GREEN at ${A.slice(0, 7)} (CI), only docs changed since (no new run needed)`);
      expect(asked()).toEqual([B, A]);
    });

    it('gh missing or silent: no proof, and the base is not asked about after an answer that did not come', () => {
      for (const r of [{ missing: true, code: null }, { timedOut: true, code: null }, { code: 1 }]) {
        expect(proof([], ghWith([], r), cfg, docsGit())).toMatchObject({ verdict: 'missing', proof: null, unread: 'the CI runs' });
        expect(asked()).toEqual([B]);
        // The tip was answered, and the base was not.
        const late = proof([], ghAt([], r), cfg, docsGit());
        expect(late).toMatchObject({ verdict: 'missing', proof: null });
        expect(late.docsOnly).toBeUndefined();
        expect(late.ciWhy).toMatch(/only docs changed since aaaaaaa, but /);
      }
      // No gh runner, or the CI proof off: nothing is asked.
      expect(proof([], null, cfg, docsGit())).toMatchObject({ verdict: 'missing', ciWhy: null });
      expect(proof([], ghAt([green()]), { ...cfg, push: {} }, docsGit())).toMatchObject({ verdict: 'missing', ciWhy: null });
      expect(calls).toEqual([]);
    });

    it('a base whose CI was red, cancelled, pending, partial or for another commit is no base', () => {
      const two = { ...cfg, push: { ciProof: true, ciProofWorkflows: ['CI', 'Lint'] } };
      const cases: [string, unknown[], object][] = [
        ['red', [green({ conclusion: 'failure' })], cfg],
        ['cancelled', [green({ conclusion: 'cancelled' })], cfg],
        ['pending', [green({ status: 'in_progress', conclusion: '' })], cfg],
        ['partial', [green()], two],
        ['another commit', [run({ headSha: 'c'.repeat(40) })], cfg],
        ['none', [], cfg],
      ];
      for (const [name, runs, c] of cases) {
        const r = proof([], ghAt(runs), c, docsGit());
        expect(r, name).toMatchObject({ verdict: 'missing', proof: null });
        expect(r.docsOnly, name).toBeUndefined();
      }
    });

    it('a code file, a test, or a doc that something reads: as before, and the base is not asked about', () => {
      for (const raw of [['README.md', 'src/app.js'], ['src/__tests__/a.test.ts'], ['docs/queue/mission-template.md'], []]) {
        expect(proof([], ghAt([green()]), cfg, docsGit({ raw })), raw.join()).toMatchObject({ verdict: 'missing', proof: null });
        expect(asked(), raw.join()).toEqual([B]);
      }
    });

    it('not on top of the remote base, no remote base, a red run on the tip, or gates.deltaProof off: no docs proof', () => {
      const deltaOff = { ...cfg, gates: { ...cfg.gates, deltaProof: false } };
      const redTip = ghAt([green()], {}, [run({ conclusion: 'failure' })]);
      const cases: [string, unknown, object, unknown][] = [
        ['not on top', ghAt([green()]), cfg, docsGit({ onTop: false })],
        ['no remote base', ghAt([green()]), cfg, docsGit({ remote: null })],
        ['a red tip', redTip, cfg, docsGit()],
        ['deltaProof off', ghAt([green()]), deltaOff, docsGit()],
      ];
      for (const [name, gh, c, git] of cases) {
        const r = proof([], gh, c, git);
        expect(r, name).toMatchObject({ verdict: 'missing', proof: null });
        expect(asked(), name).toEqual([B]);
      }
      expect(proof([], redTip, cfg, docsGit()).redSignals).toEqual(['the CI run CI on bbbbbbb is red']);
    });

    it('a red local full run on the tip still holds the push beside the green docs proof', () => {
      const c = { ...cfg, push: { ...cfg.push, mode: 'owner' } };
      const folder = path.join(os.tmpdir(), 'ravenseat-gate-evidence-none');
      const S = GE.setupHash(cfg.gates);
      const cases: [string, Record<string, unknown>][] = [
        ['the same gates', { gates: ['npm test'], setupHash: S }],
        ['another setup', { gates: ['npm test'], setupHash: GE.setupHash({ full: ['old'] }) }],
      ];
      for (const [name, x] of cases) {
        const p = proof([e({ sha: B, kind: 'full', exit: 1, failed: ['npm test'], ...x })], ghAt([green()]), c, docsGit());
        const blocked = PB.pushHolds({ cfg: c, folder, tip: B, proof: p } as never);
        const v = PB.batchVerdict({ batch: { firstParent: 1, taskCount: 1, tip: B }, setup: PB.pushSetup(c), fullGate: p.verdict, blocked, docsBase: p.docsOnly ? p.base : null } as never);
        expect(v.verdict, `${name}: ${JSON.stringify(p)}`).toBe('BLOCKED');
        expect(v.reason, name).toMatch(/full gate.*bbbbbbb.*red|full gate is red at bbbbbbb/);
      }
    });
  });

  it('the settings rows: off by default, turning it on weakens the push check and needs the confirmation', () => {
    const on = R.rowFor('push.ciProof');
    const names = R.rowFor('push.ciProofWorkflows');
    expect(on).toMatchObject({ category: 'push', type: 'onoff', level: 'advanced' });
    expect(names).toMatchObject({ category: 'push', type: 'list' });
    expect(on.weakens(true, false)).toBe(true);
    expect(on.weakens(false, false)).toBe(false);
    expect(SV.needsConfirm(on, true, { now: false, standard: false })).toBe(true);
    expect(on.protects && on.whyNot && on.changes).toBeTruthy();
    expect(R.REQUIRES['push.ciProofWorkflows']).toEqual(['push.ciProof']);
  });

  it('fix round 1 M1: any change to a non-empty workflow list needs the confirmation; emptying it does not', () => {
    const names = R.rowFor('push.ciProofWorkflows');
    expect(typeof names.weakens).toBe('function');
    const confirm = (value: unknown, now: unknown) => SV.needsConfirm(names, value, { now, standard: [] });
    expect(confirm(['CI'], [])).toBe(true);
    expect(confirm(['Lint'], ['CI'])).toBe(true);
    expect(confirm(['CI'], ['CI', 'Lint'])).toBe(true);
    expect(confirm(['CI', 'Lint'], ['CI'])).toBe(true);
    expect(confirm([], ['CI'])).toBe(false);
    expect(confirm(['CI'], ['CI'])).toBe(false);
    expect(confirm([' CI '], ['CI'])).toBe(false);
    expect(names.protects && names.whyNot && names.changes).toBeTruthy();
  });
});
