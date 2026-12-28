// =============================================================
// optInChecks.test.ts: the opt-in checks (lib/optInChecks.js) and how the Checks tab offers them (lib/checksCatalog.js).
//
// Why: the owner decided (2026-11-15) that every new check is off by default, offered once in setup, as a card with
// "Turn on" on the Checks tab, and as one INFO line in doctor. These lock: the defaults are off, a check counts as on only
// when its setting is exactly true, setup tips about each only once, and an important gap raises its card to high (the
// red marker) while a card set aside stays aside.
// =============================================================
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const OI = require('../../../../plugin/scripts/orchestrator/lib/optInChecks.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const BACKUP = require('../../../../plugin/scripts/orchestrator/lib/backup.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const KK =require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CATALOG = require('../../../../plugin/scripts/orchestrator/lib/checksCatalog.js');

const BUILTIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'checks-catalog');

describe('the opt-in checks', () => {
  it('are all off in the standard configuration, and each has a setting row and a card', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
    const categories = JSON.parse(fs.readFileSync(path.join(BUILTIN, 'categories.json'), 'utf8')).map((c: { key: string }) => c.key);
    // The backup is no setting: its choice is in backup.json, and it has tests of its own below.
    for (const c of OI.OPT_IN.filter((x: { key: string }) => x.key !== 'backup')) {
      expect(OI.valueAt(KK.STANDARD, c.key), c.key).toBe(false);
      expect(OI.isOn(KK.STANDARD, c.key)).toBe(false);
      expect(R.rowFor(c.key)?.type, c.key).toBe('onoff');
      const file = path.join(BUILTIN, 'suggestions', `${c.suggestion}.md`);
      const t = CATALOG.parseTemplate(fs.readFileSync(file, 'utf8'), c.suggestion);
      expect(t.errors).toEqual([]);
      expect(t).toMatchObject({ action: 'setting', setting: c.key });
      // security for the secret and permission checks, database for the probe guard: a category the catalog has.
      expect(categories, c.key).toContain(t.category);
      // The card applies while the check is off; an entry with offer() adds the fact it needs (has-database).
      expect(t.when.split(',')[0], c.key).toBe(`off:${c.key}`);
    }
  });

  it('the guard proposals from the finding log are one of them (0i section 3.9: off, one tip, one card)', () => {
    expect(OI.byKey('learning.proposals')).toMatchObject({ suggestion: 'learning-proposals', row: null });
  });

  it('setup asks once: one TIP line for all the checks that are off, then one line per check with its On and No', () => {
    const all = OI.tipsToGive({}, [], { backup: 'off', hasDatabase: true, sharedSettings: true });
    const lines = OI.tipLines(all);
    expect(lines.filter((l: string) => l.startsWith('TIP:'))).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^TIP: ${all.length} things are off`));
    expect(OI.tipLines(all.slice(0, 1))[0]).toMatch(/^TIP: 1 thing is off/);
    expect(lines).toHaveLength(all.length + 1);
    for (const [i, c] of all.entries()) {
      expect(lines[i + 1]).toContain(`On: ${OI.onCommand(c)}`);
      expect(lines[i + 1]).toMatch(new RegExp(`No: ravenseat checks dismiss ${c.suggestion}$`));
    }
    expect(OI.tipLines([])).toEqual([]);
  });

  it('doctor shows an off check only for an important gap, even on a card set aside; else only with --all', () => {
    const c = OI.byKey('gitignoreCheck.enabled');
    expect(OI.offShown(c, { gap: false, dismissed: [] })).toBe(false);
    expect(OI.offShown(c, { gap: true, dismissed: [] })).toBe(true);
    // Set aside on the Checks tab, or a no in setup (the same dismiss): an important gap still shows (owner decision
    // 2026-11-18), as a key in a tracked file must not go quiet. Without a gap the line stays for --all.
    expect(OI.offShown(c, { gap: true, dismissed: ['gitignore-own-rules'] })).toBe(true);
    expect(OI.offShown(c, { gap: false, dismissed: ['gitignore-own-rules'] })).toBe(false);
    expect(OI.offShown(c, { gap: true })).toBe(true);
  });

  it('a check is on only when its setting is exactly true', () => {
    expect(OI.isOn({ secretScan: { atReceive: true } }, 'secretScan.atReceive')).toBe(true);
    for (const v of [false, 'true', 1, null, undefined]) expect(OI.isOn({ secretScan: { atReceive: v } }, 'secretScan.atReceive')).toBe(false);
    expect(OI.isOn({}, 'gitignoreCheck.enabled')).toBe(false);
  });

  it('setup tips about each check that is off, once: the ones already asked are not tipped again', () => {
    const all = OI.tipsToGive({}, [], { backup: 'off', hasDatabase: true, sharedSettings: true });
    expect(all.map((c: { key: string }) => c.key)).toEqual(OI.OPT_IN.map((c: { key: string }) => c.key));
    // The probe guard only in a project with a database, the permissions check only where a shared settings file is.
    const bare = OI.tipsToGive({}, [], {}).map((c: { key: string }) => c.key);
    expect(bare).not.toContain('dbGuard.localOnly');
    expect(bare).not.toContain('permissionsCheck.enabled');
    // Sharing the queue's files in git is no longer offered: the backup is the one offer (owner, 2026-12-27).
    expect(OI.byKey('share.queueData')).toBeNull();
    // A card set aside before setup asked is an answer too.
    expect(OI.tipsToGive({}, [], { dismissed: ['allowlist-scan'] }).map((c: { key: string }) => c.key)).not.toContain('secretScan.allowlist');
    expect(OI.tipsToGive({}, ['secretScan.allowlist']).map((c: { key: string }) => c.key)).not.toContain('secretScan.allowlist');
    expect(OI.tipsToGive({ gitignoreCheck: { enabled: true } }, []).map((c: { key: string }) => c.key)).not.toContain('gitignoreCheck.enabled');
    expect(OI.tipLine(OI.byKey('secretScan.allowlist'))).toMatch(/^secretScan\.allowlist: it can.*settings set secretScan\.allowlist on\. No: ravenseat checks dismiss allowlist-scan$/);
  });

  it('doctor\'s off line names the setting, and says a gap is there without saying what', () => {
    const c = OI.byKey('gitignoreCheck.enabled');
    expect(OI.offLine(c)).toContain('settings set gitignoreCheck.enabled on');
    expect(OI.offLine(c)).not.toMatch(/found something/);
    expect(OI.offLine(c, { gap: true })).toMatch(/found something to look at/);
  });
});

describe('the backup, offered like the checks but with its choice in backup.json', () => {
  let folder: string;
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-in-backup-'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));
  const put = (name: string, value: unknown) => fs.writeFileSync(path.join(folder, name), typeof value === 'string' ? value : JSON.stringify(value));
  const get = (name: string) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
  const keys = (config = {}) => OI.tipsToGive(config, [], OI.backupFacts(folder)).map((c: { key: string }) => c.key);
  const NO = { checksPanel: { dismissed: ['queue-backup'] } };
  const DAY = 24 * 3600_000;
  const now = Date.parse('2026-12-28T10:00:00Z');
  const line = (o: object = {}) => OI.backupLine({ folder, tasks: 10, plans: 0, now, ...o });

  it('is offered first and as recommended while it is off, before and after init; on, or a no, offers nothing', () => {
    expect(keys()[0]).toBe('backup');
    put('queue.json', { tasks: [] });
    expect(keys()[0]).toBe('backup');
    expect(OI.tipLine(OI.byKey('backup'))).toMatch(/^backup \(recommended\): it can.*On: ravenseat backup on <repo or path>\. No: ravenseat checks dismiss queue-backup$/);
    put('backup.json', { on: false });
    expect(keys()).toContain('backup');
    put('backup.json', { on: true });
    expect(keys()).not.toContain('backup');
    fs.rmSync(path.join(folder, 'backup.json'));
    put('queue.json', { tasks: [], ...NO });
    expect(keys()).not.toContain('backup');
  });

  it('nothing is offered when its state cannot be read, and a "backup" key in the config means nothing', () => {
    expect(OI.tipsToGive({}, [], {}).map((c: { key: string }) => c.key)).not.toContain('backup');
    expect(keys({ backup: true })).toContain('backup');
    put('queue.json', '{"tasks": [');
    expect(keys()).not.toContain('backup');
    put('queue.json', { tasks: [] });
    put('backup.json', '{"on": ');
    expect(keys()).not.toContain('backup');
    expect(line()).toBeNull();
  });

  it('show says it once in 30 days, and only for a queue with 10 tasks or a plan', () => {
    put('queue.json', { tasks: [] });
    expect(line({ tasks: 9 })).toBeNull();
    expect(fs.existsSync(path.join(folder, 'setup-tips.json'))).toBe(false); // a line not shown uses up nothing
    put('setup-tips.json', { asked: ['backup'] });
    expect(line()).toMatch(/ravenseat backup on <repo or path>.*ravenseat checks dismiss queue-backup/);
    expect(get('setup-tips.json').asked).toEqual(['backup']);
    expect(line({ now: now + 29 * DAY })).toBeNull();
    expect(line({ tasks: 0, plans: 1, now: now + 31 * DAY })).toMatch(/backup on/);
  });

  it('show says nothing after a no, while the backup is on, or when the time cannot be kept; an odd time counts as never', () => {
    put('queue.json', { tasks: [], ...NO });
    expect(line()).toBeNull();
    put('queue.json', { tasks: [] });
    put('backup.json', { on: true });
    expect(line()).toBeNull();
    fs.rmSync(path.join(folder, 'backup.json'));
    put('setup-tips.json', { asked: [], backupShownAt: 'soon' });
    expect(line()).toMatch(/backup on/);
    fs.rmSync(path.join(folder, 'setup-tips.json'));
    fs.mkdirSync(path.join(folder, 'setup-tips.json')); // a folder in its place: it cannot be written
    expect(line()).toBeNull();
  });

  it('doctor\'s row while it is on: OK with the last one, WARN when the last try failed or something was left out', async () => {
    const { checkBackup } = await import('../../../../plugin/scripts/orchestrator/cli/doctorBaseline.mjs');
    // cli/context.mjs fixes its data folder at load, so the real status() is pointed at this test's folder instead.
    const real = BACKUP.status;
    const spy = vi.spyOn(BACKUP, 'status').mockImplementation(() => real({ folder }));
    try {
      const at = '2026-12-28T06:00:00.000Z';
      const row = (state?: object) => {
        if (state) put('backup-state.json', state);
        const rows = checkBackup() as { status: string; name: string; message: string; fix: string | null }[];
        expect(rows).toHaveLength(1);
        expect(rows[0].name).toBe('backup');
        return rows[0];
      };
      put('backup.json', { on: true });
      expect(row()).toMatchObject({ status: 'OK', message: 'backup on, none made yet' });
      expect(row({ lastSuccess: at })).toMatchObject({ status: 'OK', message: `backup on, last one ${at}`, fix: null });
      const leftOut = [{ file: 'plans.json', why: 'held' }];
      const left = row({ lastSuccess: at, leftOut });
      expect(left).toMatchObject({ status: 'WARN', message: `the last backup (${at}) left out plans.json` });
      expect(left.fix).toMatch(/backup status shows it$/);
      // A failure is said first, also when the last good one left something out.
      const failed = row({ lastSuccess: at, leftOut, failure: { text: 'no answer from the host' } });
      expect(failed).toMatchObject({ status: 'WARN', message: `the last try failed: no answer from the host. Last backup: ${at}` });
      expect(failed.fix).toMatch(/tried again by itself/);
      expect(row({ failure: { text: 'no answer from the host' } }).message).toMatch(/Last backup: none yet$/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the cards on the Checks tab', () => {
  const report = (facts: object, dismissed: string[] = []) =>
    CATALOG.buildReport({ facts: { git: true, ...facts }, catalog: CATALOG.loadCatalog({ builtin: BUILTIN, own: path.join(BUILTIN, 'none') }), dismissed, now: 'x' });
  const card = (r: { suggestions: { key: string }[] }, key: string) => r.suggestions.find((s) => s.key === key);
  const OFF = { optInOff: OI.OPT_IN.map((c: { key: string }) => c.key) };

  it('a check that is off has a low card (raised only by a reason); one that is on has none', () => {
    const r = report(OFF);
    // The cards that apply in every project are low: a check that is off by choice is no medium advice by itself.
    // Their important_when raises them when a quiet look found a reason (below).
    // The guard proposals from the finding log have their own rule below: they need something due first.
    for (const c of OI.OPT_IN.filter((x: { offer?: unknown; key: string }) => !x.offer && !['learning.proposals', 'backup'].includes(x.key)))
      expect(card(r, c.suggestion), c.suggestion).toMatchObject({ priority: 'low', action: 'setting', setting: c.key, state: 'open' });
    // Guard proposals: low, and only while the finding log has a class that is due (nothing to propose otherwise).
    expect(card(r, 'learning-proposals')).toBeUndefined();
    const due = { ledger: { due: [{ class: 'x', title: 'x', area: 'a', scope: 'area', incidents: 2, tasks: [] }], guardFailed: [], marker: true, recent: {} } };
    expect(card(report({ ...OFF, ...due }), 'learning-proposals')).toMatchObject({ priority: 'low', action: 'setting', setting: 'learning.proposals', state: 'open' });
    // The probe guard: medium, only with a database. Broad permissions: low, only with a tracked settings file.
    expect(card(r, 'db-shared-guard')).toBeUndefined();
    expect(card(report({ ...OFF, hasDatabase: true }), 'db-shared-guard')).toMatchObject({ priority: 'medium', category: 'database', setting: 'dbGuard.localOnly' });
    expect(card(r, 'broad-permissions')).toBeUndefined();
    expect(card(report({ ...OFF, sharedSettings: true }), 'broad-permissions')).toMatchObject({ priority: 'low', setting: 'permissionsCheck.enabled' });
    // The backup: low, in any repo, and it asks (Settings, Backup) instead of turning a setting on. No share card beside it.
    expect(card(r, 'queue-backup')).toMatchObject({ priority: 'low', action: 'ask', state: 'open' });
    expect(card(report(OFF, ['queue-backup']), 'queue-backup')).toMatchObject({ state: 'dismissed' });
    expect(card(report({ ...OFF, repoPrivate: true }), 'share-backup')).toBeUndefined();
    expect(card(report({ optInOff: [] }), 'allowlist-scan')).toBeUndefined();
  });

  it('an important gap makes the card high, so the red marker counts it, until the card is set aside', () => {
    const before = report(OFF).important;
    let r = report({ ...OFF, allowlistTrackedHit: true, gitignoreGap: true });
    expect(card(r, 'allowlist-scan')).toMatchObject({ priority: 'high' });
    expect(card(r, 'gitignore-own-rules')).toMatchObject({ priority: 'high' });
    expect(card(r, 'secret-scan-receive')).toMatchObject({ priority: 'low' });
    expect(r.important).toBe(before + 2);
    // The receive scan: medium when a secret file is already in git (doctor's secrets FAIL), the reason to stop the next.
    // Never high (owner decision 2026-11-18): the secret-files card is the high one then, so two red cards for one cause
    // would be one too many, and the red marker does not count it.
    expect(card(report({ ...OFF, secretsOk: false }), 'secret-scan-receive')).toMatchObject({ priority: 'medium' });
    r = report({ ...OFF, allowlistTrackedHit: true, gitignoreGap: true }, ['allowlist-scan', 'gitignore-own-rules']);
    expect(card(r, 'allowlist-scan')).toMatchObject({ state: 'dismissed' });
    expect(r.important).toBe(before);
  });

  it('bypassPermissions in the tracked settings is the one important permissions gap', () => {
    const base = { ...OFF, sharedSettings: true };
    expect(card(report(base), 'broad-permissions')).toMatchObject({ priority: 'low' });
    const r = report({ ...base, bypassTracked: true });
    expect(card(r, 'broad-permissions')).toMatchObject({ priority: 'high' });
    expect(r.important).toBe(report(base).important + 1);
  });

  it('a setting card without its setting, or an unknown important_when, is a catalog error', () => {
    const t = CATALOG.parseTemplate('---\ntitle: T\ncategory: security\npriority: low\naction: setting\nimportant_when: nope\nwhy: w\n---\n', 'x');
    expect(t.errors.join(' ')).toMatch(/needs "setting: <key>"/);
    expect(t.errors.join(' ')).toMatch(/unknown condition "nope" in important_when/);
  });
});
