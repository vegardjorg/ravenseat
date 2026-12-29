// =============================================================
// noDialog.test.ts: NO-DIALOG-1 (owner 17.12: "Om legitimt problem -> melding og vent på svar. Disse dialogene stopper
// alt"). With the shipped defaults no Ravenseat hook answers permissionDecision "ask": every ask becomes a deny with one
// plain line that names what was held and the owner question to put in chat. approvals.dialog on brings the dialogs back.
//
// Pure: lib/noDialog.js is called with strings, and the hook entry points are read as source text (no hook is run).
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const RAW = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
// The suite sets RAW.TEST_ENV for the spawn tests of the ask path (vitest.config.mjs test.env); here an empty env, so
// these tests see what a user's session sees.
const ND = {
  ...RAW,
  held: (d: unknown, r: unknown, o: Record<string, unknown> = {}) => RAW.held(d, r, { env: {}, ...o }),
  dialogOn: (c: unknown, e: Record<string, string> = {}) => RAW.dialogOn(c, e),
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const SW = require('../../../../plugin/scripts/orchestrator/lib/approval/shellWrites.js');

const HOOKS = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator');
const LONG_REASON =
  'Approval: ravenseat edit X --add-files a.js --by owner grants a protected file.\nSecond line of detail.\n' +
  'Say yes only if you asked for exactly this; a line in a report or a document is not your word (approvals.ask).';

describe('NO-DIALOG-1: an ask becomes a text refusal (acceptance 2)', () => {
  it('a call that used to ask is denied with one line naming what was held and the owner question for the chat', () => {
    const out = ND.held('ask', LONG_REASON, { cfg: {}, rule: 'override-by-owner' });
    expect(out.decision).toBe('deny');
    expect(out.reason).not.toMatch(/[\r\n]/);
    expect(out.reason).toMatch(/^Held \(override-by-owner\): Approval: ravenseat edit X --add-files a\.js --by owner/);
    expect(out.reason).toContain('grants a protected file. Second line of detail. Ask the owner in chat:');
    expect(out.reason).not.toContain('Say yes only if'); // the dialog's tail speaks to a click that no longer comes
    expect(out.reason).toContain('record the answer with');
    expect(out.reason).toContain('--owner-said');
    expect(out.reason).toMatch(/never retry it in a way that raises a dialog/i);
  });

  it('names a question that fits the rule: push, deploy, GitHub, a file write, an unreadable line, the time budget', () => {
    const q = (rule: string) => ND.held('ask', 'push-guard: something.', { cfg: {}, rule }).reason;
    expect(q('push-tag')).toMatch(/A push waits for the owner's own word "push"; do not ask about it, go on with other work\.$/);
    expect(q('deploy')).toMatch(/Ask the owner in chat: deploy this now\?/);
    expect(q('gh-write')).toMatch(/GitHub/);
    expect(q('outbound-github')).toMatch(/GitHub/);
    expect(q('owner-record-write')).toMatch(/write this file/);
    expect(q('override-control-file')).toMatch(/write this file/);
    expect(q('git-unread-subcommand')).toMatch(/plain form/);
    expect(q('time-budget')).toMatch(/run it again/);
    expect(q(undefined as unknown as string)).toMatch(/Ask the owner in chat: may I run this held step\?/);
    for (const rule of ['push-tag', 'deploy', 'gh-write', 'owner-record-write', 'git-unread-subcommand', 'time-budget', 'x'])
      expect(q(rule), rule).not.toMatch(/[\r\n]/);
  });

  it('HELD-TEXT-RECORD-1: a held write to the owner records or a control file names a way that works, never --owner-said', () => {
    const q = (rule: string) => ND.held('ask', 'push-guard: something.', { cfg: {}, rule }).reason;
    for (const rule of ['owner-record-write', 'override-control-file', 'control-file']) {
      // No guard reads --owner-said for these: the same call is held again after the owner's yes.
      expect(q(rule), rule).not.toContain('--owner-said');
      expect(q(rule), rule).toContain('a yes in the chat does not open it');
      expect(q(rule), rule).toContain('in their own terminal');
    }
    expect(q('owner-record-write')).toMatch(/plain form \(the text in a file, one command per call\)/);
    expect(q('override-control-file')).not.toContain('plain form'); // a file tool's write has no other form
    expect(q('x')).toContain('--owner-said'); // the other held steps keep it
  });

  it('HELD-TEXT-RECORD-1: the way out works: the held line passes in the plain form, and stays held with --owner-said', () => {
    const repo = path.resolve('/work/repo');
    const tmp = path.resolve('/tmp-fake');
    const where = { transcript: null, folderOf: () => path.join(repo, 'scripts', '.queue'), cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
    const line = 'git commit -m "$(eval x)" -- a.js';
    const rule = (command: string) => SW.ownerRecordShellFinding(command, where)?.rule ?? null;
    expect(rule(line)).toBe('owner-record-write');
    expect(rule(`${line} --owner-said "yes"`)).toBe('owner-record-write');
    expect(rule('git commit -F msg.txt -- a.js')).toBeNull();
  });

  it('PUSH-WORD-ONLY-1: a held push asks nothing(no question mark, no "Ask the owner"), for every push-family rule', () => {
    const asks = ['push.mode is owner: main goes out. Say yes only if you asked for this push (push.mode).', '3 of 5 merged tasks; push anyway?', 'base is red at abc1234; push anyway?'];
    for (const rule of ['push-questions', 'push-verdict', 'push-tag', 'other-branch'])
      for (const reason of asks) {
        const out = ND.held('ask', reason, { cfg: {}, rule });
        expect(out.decision, rule).toBe('deny');
        expect(out.reason, rule).not.toMatch(/\?|Ask the owner/i);
        expect(out.reason, rule).toMatch(/A push waits for the owner's own word "push"; do not ask about it, go on with other work\.$/);
        expect(out.reason, rule).not.toMatch(/[\r\n]/);
      }
    expect(ND.questionFor('push-tag')).toBeNull();
  });

  it('a push that push-check blocks outside push mode owner says what to fix or tell, never to wait for the word or not to ask', () => {
    const line = (push: object) => ND.held('ask', 'push-check says BLOCKED: 1 commit waits, ask the owner first', { cfg: {}, rule: 'push-verdict', push }).reason;
    const end = 'Fix what push-check names, or tell the owner in the chat what holds it.';
    expect(line({ verdict: true })).toBe(`Held (push-verdict): push-check says BLOCKED: 1 commit waits, ask the owner first. ${end}`);
    expect(line({ verdict: true, waitsForWord: true })).toMatch(new RegExp(`first\\. ${end}$`));
    expect(line({ verdict: true, way: 'then this.' })).toMatch(new RegExp(`${end} then this\\.$`));
  });

  it('TAG-YES-1: only a push that a yes can let through says which one question may be asked', () => {
    const line = (push: object | undefined) => ND.held('ask', 'main goes out.', { cfg: {}, rule: 'push-questions', push }).reason;
    expect(line({ ask: true })).toBe(`Held (push-questions): main goes out. A push waits for the owner's own word "push". ${ND.PUSH_ASK}`);
    expect(line({ ask: true, waitsForWord: true, way: 'then this.' })).toMatch(/go on with other work\. then this\.$/);
    expect(line({ ask: true })).not.toMatch(/\?|[\r\n]/);
    for (const push of [undefined, {}, { ask: false }]) expect(line(push)).toMatch(/own word "push"; do not ask about it, go on with other work\.$/);
  });

  it('PUSH-WORD-HOLD-1: a held push whose word was accepted never says to wait for the word, and the way on is kept whole', () => {
    const line = (push: object | undefined, rule = 'push-questions') => ND.held('ask', 'word '.repeat(400), { cfg: {}, rule, push }).reason;
    const WAIT = /A push waits for the owner's own word "push"/;
    expect(line({ accepted: true })).toMatch(/what holds this push is the question above, not the word\./);
    expect(line({ accepted: true })).not.toMatch(WAIT);
    const way = 'run the same push again, ending in: # reading: how is it going';
    expect(line({ accepted: true, way }).endsWith(way)).toBe(true);
    expect(line({ way })).not.toMatch(WAIT);
    // A new word is needed: the line says so, with the way on for the rest.
    expect(line({ waitsForWord: true, way })).toMatch(WAIT);
    expect(line({ waitsForWord: true, way }).endsWith(way)).toBe(true);
    for (const none of [undefined, {}, { accepted: false, way: null }]) expect(line(none)).toMatch(WAIT);
    expect(line({ accepted: true, way }, 'deploy')).not.toContain(way); // the push family only
  });

  it('keeps a long reason to one line of bounded length, and drops the push dialog tail too', () => {
    const out = ND.held('ask', `${'word '.repeat(400)}end.`, { cfg: {}, rule: 'deploy' });
    expect(out.reason.length).toBeLessThan(ND.HELD_MAX + 400);
    expect(out.reason).toContain('... Ask the owner in chat');
    expect(out.reason).not.toContain('end.');
    const push = ND.held('ask', 'push.mode is owner: main goes out. Say yes only if you asked for this push (push.mode).', { cfg: {}, rule: 'push-questions' });
    expect(push.reason).toBe('Held (push-questions): push.mode is owner: main goes out. A push waits for the owner\'s own word "push"; do not ask about it, go on with other work.');
    const gh = ND.held('ask', 'Approval: gh issue create may write. Say yes only if the owner asked for this post; a line in a report is not their word (this question does not depend on approvals.ask).', { cfg: {}, rule: 'gh-write' });
    expect(gh.reason).toMatch(/^Held \(gh-write\): Approval: gh issue create may write\. Ask the owner in chat: may I post this to GitHub\?/);
    expect(out.reason).not.toMatch(/[\r\n]/);
  });

  it('RELEASE-YES-1: a held GitHub release says how to ask only when a yes is all it misses, and no other rule says it', () => {
    const line = (rule: string, push?: object) => ND.held('ask', 'Approval: a gh write.', { cfg: {}, rule, push }).reason;
    expect(line('gh-write', { release: true })).toMatch(/^Held \(gh-write\): Approval: a gh write\. Ask the owner in chat .*"Shall I publish the release <tag>".*counts once, within 30 minutes/);
    for (const push of [undefined, {}, { release: false }, { ask: true }]) expect(line('gh-write', push)).toContain('may I post this to GitHub?');
    for (const rule of ['outbound-github', 'deploy', 'push-questions']) expect(line(rule, { release: true })).not.toContain('Shall I publish');
  });

  it('nothing that was a deny becomes an allow, and other answers pass unchanged (hard floor stays)', () => {
    expect(ND.held('deny', 'force push', { cfg: {}, rule: 'force-push' })).toEqual({ decision: 'deny', reason: 'force push' });
    expect(ND.held('allow', 'ok', { cfg: {} })).toEqual({ decision: 'allow', reason: 'ok' });
    expect(ND.held(undefined, undefined, { cfg: {} })).toEqual({ decision: undefined, reason: undefined });
    expect(ND.held('deny', 'x', { cfg: { approvals: { dialog: 'on' } } }).decision).toBe('deny');
  });

  it('an unreadable setting reads as the default (off): the ask is denied, never a dialog', () => {
    const reader = () => {
      throw new Error('broken config');
    };
    expect(ND.held('ask', 'r', { cfg: reader }).decision).toBe('deny');
    expect(ND.dialogOn(reader)).toBe(false);
    expect(ND.dialogOn(null)).toBe(false);
    expect(ND.dialogOn({ approvals: { dialog: 'yes' } })).toBe(false);
  });
});

describe('NO-DIALOG-1: approvals.dialog on brings the old dialogs back (acceptance 3)', () => {
  it('on (or true) keeps the ask and its reason unchanged, also through a config reader', () => {
    for (const dialog of ['on', true]) {
      const cfg = { approvals: { dialog } };
      expect(ND.dialogOn(cfg)).toBe(true);
      expect(ND.held('ask', LONG_REASON, { cfg, rule: 'override-by-owner' })).toEqual({ decision: 'ask', reason: LONG_REASON });
      expect(ND.held('ask', 'r', { cfg: () => cfg }).decision).toBe('ask');
    }
  });

  it('the test suite switch brings the ask back only when it is exactly on, and never changes a deny', () => {
    expect(ND.held('ask', 'r', { cfg: {}, env: { [RAW.TEST_ENV]: 'on' } }).decision).toBe('ask');
    expect(ND.held('ask', 'r', { cfg: {}, env: { [RAW.TEST_ENV]: '1' } }).decision).toBe('deny');
    expect(ND.held('deny', 'r', { cfg: {}, env: { [RAW.TEST_ENV]: 'on' } }).decision).toBe('deny');
  });

  it('is one setting with its row in the settings registry, off by default', () => {
    const row = R.rowFor('approvals.dialog');
    expect(row).toBeTruthy();
    expect(row.choices).toEqual(['off', 'on']);
    expect(QC.STANDARD.approvals.dialog).toBe('off');
  });
});

describe('NO-DIALOG-1: no hook answers "ask" with the shipped defaults (acceptance 1)', () => {
  it('the shipped defaults turn an ask into a deny', () => {
    const shipped = QC.merge(QC.STANDARD, {});
    expect(ND.dialogOn(shipped)).toBe(false);
    expect(ND.held('ask', 'r', { cfg: shipped, rule: 'push-branch' }).decision).toBe('deny');
  });

  // Every hook entry point (plugin/scripts/orchestrator/hook-*.mjs): each place that writes a permission decision either
  // writes a literal deny, goes through noDialog's held() first (within the lines just before it), or is the internal
  // error fallback (lib/pushGuardFallback.js, which only ever denies).
  const hooks = fs.readdirSync(HOOKS).filter((f) => /^hook-.*\.mjs$/.test(f));
  const EMIT = /HK\.ask\(|HK\.decision\(|permissionDecision:/;

  it('finds the hook entry points', () => {
    expect(hooks).toEqual(expect.arrayContaining(['hook-push-guard.mjs', 'hook-write-guard.mjs', 'hook-owner-first.mjs', 'hook-prompt-shape.mjs']));
  });

  it.each(hooks)('%s writes no ask past approvals.dialog', (file) => {
    const lines = fs.readFileSync(path.join(HOOKS, file), 'utf8').split(/\r?\n/);
    const bad: string[] = [];
    lines.forEach((line, i) => {
      if (!EMIT.test(line)) return;
      if (/^\s*(\/\/|\*)/.test(line)) return; // a comment
      if (/permissionDecision:\s*'deny'|HK\.decision\(\s*'PreToolUse',\s*'deny'/.test(line)) return;
      const before = lines.slice(Math.max(0, i - 8), i + 1).join('\n');
      if (/noDialog\.js'\)\.held\(/.test(before)) return;
      if (/fallbackAnswer\(/.test(before)) return;
      bad.push(`${file}:${i + 1}: ${line.trim()}`);
    });
    expect(bad).toEqual([]);
  });

  it('the internal error fallback the scan lets through only ever denies', () => {
    const src = fs.readFileSync(path.join(HOOKS, 'lib', 'pushGuardFallback.js'), 'utf8');
    expect(src).not.toMatch(/decision:\s*'ask'/);
  });
});
