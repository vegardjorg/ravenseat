// PPM-1: the rules of push.mode per-merge (lib/autoPush.js), its storage families and the Settings warning. Pure: no
// process, no git. AUTOPUSH-SAFE-1: the worker (cli/autoPush.mjs runAutoPush) with its git, surface check and commit
// reading handed in, so the order of fetch and push is checked without git; it writes only push-async.json and its
// locks in a temporary data folder.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addConflictTask, addGateTask, gateBase, pulseAutoPush, readStatus, runAutoPush, SHARE, shareDetail, statusLineOf, surfaceStop, syncBase } from '../../../../plugin/scripts/orchestrator/cli/autoPush.mjs';

const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
const F = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
const SP = require('../../../../plugin/scripts/orchestrator/lib/settings/push.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

const READY = { mode: 'per-merge', mergeHold: false, baseHealth: 'green', secretHits: 0, behind: 0, ahead: 2, external: 0, productionIsBase: false };

describe('shouldAutoPush', () => {
  it('pushes when every check passes, and says when the base is the production branch', () => {
    expect(AP.shouldAutoPush(READY)).toEqual({ push: true, reason: 'ready', text: 'ready to push', production: false });
    expect(AP.shouldAutoPush({ ...READY, productionIsBase: true })).toMatchObject({ push: true, production: true });
    expect(AP.shouldAutoPush({ ...READY, baseHealth: 'unknown' }).push).toBe(true);
    expect(AP.shouldAutoPush({ ...READY, secretHits: [] }).push).toBe(true);
  });
  it('says no with its own reason for each block', () => {
    const cases: [object, string][] = [
      [{ mode: 'owner' }, 'not-per-merge'],
      [{ mode: 'threshold' }, 'not-per-merge'],
      [{ mergeHold: true }, 'merge-hold'],
      [{ mergeHold: ['T-1.merge-hold-1'] }, 'merge-hold'],
      [{ baseHealth: 'red' }, 'base-red'],
      [{ secretHits: 1 }, 'secret-found'],
      [{ secretHits: [{ file: 'a.js' }] }, 'secret-found'],
      [{ behind: 3 }, 'remote-ahead'],
      [{ ahead: 0 }, 'nothing-to-push'],
    ];
    const seen = new Set();
    for (const [over, reason] of cases) {
      const r = AP.shouldAutoPush({ ...READY, ...over });
      expect(r, JSON.stringify(over)).toMatchObject({ push: false, reason });
      expect(r.text, reason).toBe(AP.TEXTS[reason]);
      seen.add(reason);
    }
    expect(seen.size).toBe(6);
  });
  it('fails closed on what it could not read', () => {
    expect(AP.shouldAutoPush({ ...READY, secretHits: null }).reason).toBe('secret-scan-missing');
    expect(AP.shouldAutoPush({ ...READY, secretHits: -1 }).reason).toBe('secret-scan-missing');
    expect(AP.shouldAutoPush({ ...READY, behind: null }).reason).toBe('remote-unknown');
    expect(AP.shouldAutoPush({ ...READY, behind: 1.5 }).reason).toBe('remote-unknown');
    expect(AP.shouldAutoPush({ ...READY, ahead: null }).reason).toBe('nothing-to-push');
    expect(AP.shouldAutoPush().reason).toBe('not-per-merge');
    // AUTOPUSH-SAFE-1 (H5): commits the queue did not merge that could not be counted hold the push.
    for (const external of [null, undefined, -1, 1.5, 'x'])
      expect(AP.shouldAutoPush({ ...READY, external }), String(external)).toMatchObject({ push: false, reason: 'external-unknown' });
  });
  it('one held commit the queue did not merge holds the push, and the line says what it waits for', () => {
    expect(AP.shouldAutoPush({ ...READY, external: 1, externalWhy: 'on-top' })).toEqual({
      push: false, reason: 'external-commits',
      text: '1 commit not from the queue goes out with the next merge that passes its gate, or with a push by hand',
    });
    expect(AP.shouldAutoPush({ ...READY, external: 3, externalWhy: 'no-green' }).text).toBe('3 commits not from the queue wait for the next merge that passes its gate, or for a push by hand (the merge on top has no green gate result)');
    expect(AP.shouldAutoPush({ ...READY, external: 2, externalWhy: 'gate-off' }).text).toBe('2 commits not from the queue wait for a push by hand (the base gate is off, so no merge can take them along)');
    expect(AP.shouldAutoPush({ ...READY, external: 2 }).text).toBe('2 commits not from the queue wait for a push by hand');
    // Nothing ahead is nothing to push, whatever the count says; a remote ahead is still said first.
    expect(AP.shouldAutoPush({ ...READY, ahead: 0, external: 3 }).reason).toBe('nothing-to-push');
    expect(AP.shouldAutoPush({ ...READY, behind: 1, external: 3 }).reason).toBe('remote-ahead');
    expect(AP.statusLine({ status: 'blocked', reason: 'external-commits', error: '2 commits not from the queue: push by hand' })).toBe('Push: held: 2 commits not from the queue: push by hand');
    expect(AP.statusLine({ status: 'blocked', reason: 'external-unknown' })).toBe(`Push: held: ${AP.TEXTS['external-unknown']}`);
    expect(AP.statusLine({ status: 'blocked', reason: 'git-surface' })).toMatch(/^Push: blocked: the git hooks or config differ/);
  });
  describe('FLOW-OWNWORDS-1: the held line says whose the commits are', () => {
    const US = String.fromCharCode(0x1f);
    const ME = 'Ola Dev <ola@example.invalid> 1 +0000';
    const [NEW, OLD] = ['2'.repeat(40), '1'.repeat(40)];
    const LOG = [[NEW, 'kari@example.invalid', 'Kari'], [OLD, 'ola@example.invalid', 'Ola Dev']].map((r) => r.join(US)).join('\n');
    // Newest first, as git gives them; the merge below is not held.
    const commits = [{ sha: NEW, source: 'external', subject: 'by Kari' }, { sha: 'm', source: 'queue', subject: 'm' }, { sha: OLD, source: 'external', subject: 'by me' }];
    const gitSays = (log: string | null, ident: string | null) => (args: string[]) => (args[0] === 'log' ? log : ident);
    const line = (git: (args: string[]) => string | null, held: number, list = commits) => {
      const own = AP.heldCommits({ git, commits: list, held, from: 'a', to: 'b' });
      const r = AP.shouldAutoPush({ ...READY, external: held, externalWhy: 'on-top', own });
      expect(r).toMatchObject({ push: false, reason: 'external-commits' });
      return r.text as string;
    };
    it('the local git user\'s commit is yours, another one has its author, and more are listed oldest first', () => {
      const git = gitSays(LOG, ME);
      const goes = 'with the next merge that passes its gate, or with a push by hand:';
      expect(line(git, 1, commits.slice(1))).toBe(`Your commit goes out ${goes} 11111111 by me`);
      expect(line(git, 1)).toBe(`Commit by Kari, not from the queue, goes out ${goes} 22222222 by Kari`);
      expect(line(git, 2)).toBe(`2 commits not from the queue go out ${goes} 11111111 by me (yours), 22222222 by Kari (by Kari)`);
    });
    it('git that cannot give the author or the local user, or that throws, gives neutral words', () => {
      const throws = () => {
        throw new Error('no git');
      };
      for (const git of [gitSays(null, ME), gitSays(null, null), gitSays('', ''), throws]) expect(line(git, 1, commits.slice(1))).toMatch(/^Commit not from the queue goes out .*: 11111111 by me$/);
      expect(line(gitSays(LOG, null), 1, commits.slice(1))).toMatch(/^Commit by Ola Dev, not from the queue, goes out/);
    });
  });
  it('checks in a fixed order: the hold before a red base before the secret scan before the remote', () => {
    expect(AP.shouldAutoPush({ ...READY, mergeHold: true, baseHealth: 'red', secretHits: 2, behind: 1, ahead: 0 }).reason).toBe('merge-hold');
    expect(AP.shouldAutoPush({ ...READY, baseHealth: 'red', secretHits: 2, behind: 1 }).reason).toBe('base-red');
    expect(AP.shouldAutoPush({ ...READY, secretHits: 2, behind: 1 }).reason).toBe('secret-found');
    expect(AP.shouldAutoPush({ ...READY, behind: 1, ahead: 0 }).reason).toBe('remote-ahead');
  });
});

describe('heldExternal: which own commits hold the push', () => {
  /** The commits to push, newest first, from "own merge wire": the sha is the name. */
  const line = (...names: string[]) => names.map((sha) => ({ sha, source: sha.startsWith('own') ? 'external' : sha.startsWith('wire') ? 'orchestrator' : 'queue' }));
  const seen = (...rows: [string, string][]) => {
    const history = rows.map(([tip, status]) => ({ tip, status }));
    return { current: history.at(-1) ?? null, history };
  };

  it('acceptance 1: every own commit under a green merge goes along, whatever the queue put on top of it', () => {
    expect(AP.heldExternal(line('m1', 'own2', 'own1'), seen(['m1', 'green']))).toEqual({ held: 0, why: null });
    // Not the tip itself: a wiring commit, or a later merge without a green, holds nothing the queue pushed before.
    expect(AP.heldExternal(line('m2', 'wire', 'm1', 'own1'), seen(['m1', 'green'], ['m2', 'unverified']))).toEqual({ held: 0, why: null });
    expect(AP.heldExternal(line('m1', 'wire'), seen())).toEqual({ held: 0, why: null });
  });

  it('acceptance 2: an own commit on top of the last gated tip waits, and only that one is counted', () => {
    expect(AP.heldExternal(line('own2', 'm1', 'own1'), seen(['m1', 'green']))).toEqual({ held: 1, why: 'on-top' });
    expect(AP.heldExternal(line('wire', 'own1'), seen())).toEqual({ held: 1, why: 'on-top' });
    expect(AP.heldExternal(line('own3', 'm2', 'own2', 'm1'), seen(['m1', 'green']))).toEqual({ held: 2, why: 'on-top' });
    // With the config: the base gate off says so, on changes nothing, and nothing held needs no reason.
    const off = { baseGate: { enabled: false }, gates: { quick: ['npm t'] } };
    expect(AP.heldExternal(line('own1', 'm1'), seen(), off)).toEqual({ held: 1, why: 'gate-off' });
    expect(AP.heldExternal(line('own1', 'm1'), seen(), { gates: { quick: ['npm t'] } })).toEqual({ held: 1, why: 'on-top' });
    expect(AP.heldExternal(line('m1'), seen(), off)).toEqual({ held: 0, why: null });
  });

  it('only the green of a queue merge counts, and only its newest result', () => {
    const under = line('m1', 'own1');
    const none = { held: 1, why: 'no-green' };
    expect(AP.heldExternal(under, seen(['own1', 'green']))).toEqual(none);
    expect(AP.heldExternal(under, seen(['other', 'green']))).toEqual(none);
    expect(AP.heldExternal(line('wire', 'm1', 'own1'), seen(['wire', 'green']))).toEqual(none);
    expect(AP.heldExternal(under, seen(['m1', 'green'], ['m1', 'red']))).toEqual(none);
    expect(AP.heldExternal(under, seen(['m1', 'red'], ['m1', 'green'])).held).toBe(0);
    // The current record without a history (an older file) counts; a file that does not read holds.
    expect(AP.heldExternal(under, { current: { tip: 'm1', status: 'green' } }).held).toBe(0);
    for (const broken of [null, {}, { current: 'x', history: 'x' }, { history: [null, 1, { status: 'green' }] }]) expect(AP.heldExternal(under, broken), JSON.stringify(broken)).toEqual(none);
  });
});

describe('coalescePlan', () => {
  it('before a round: the lock busy leaves the tip pending, else take the lock', () => {
    expect(AP.coalescePlan({ lockBusy: true, pendingTip: 'b' })).toMatchObject({ action: 'leave-pending', tip: 'b' });
    expect(AP.coalescePlan({ lockBusy: false, pendingTip: 'b' })).toMatchObject({ action: 'take-lock' });
    expect(AP.coalescePlan()).toMatchObject({ action: 'take-lock', tip: null });
  });
  it('after a round: one more round per newer tip, at most three rounds in all', () => {
    expect(AP.coalescePlan({ pendingTip: 'a', pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'done' });
    expect(AP.coalescePlan({ pendingTip: null, pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'done' });
    expect(AP.coalescePlan({ pendingTip: 'b', pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'run-again', tip: 'b' });
    expect(AP.coalescePlan({ pendingTip: 'c', pushedSha: 'b', rounds: 2 })).toMatchObject({ action: 'run-again', tip: 'c' });
    expect(AP.coalescePlan({ pendingTip: 'd', pushedSha: 'c', rounds: 3 })).toMatchObject({ action: 'stop', tip: 'd' });
    // An unreadable round count is the limit, so a broken state file never loops.
    expect(AP.coalescePlan({ pendingTip: 'd', pushedSha: 'c', rounds: 'x' })).toMatchObject({ action: 'stop' });
    expect(AP.MAX_ROUNDS).toBe(3);
  });
  it('a whole run: three merges during pushes give three rounds, the fourth tip waits', () => {
    let rounds = 0;
    let pushed = null;
    const tips = ['t1', 't2', 't3', 't4'];
    expect(AP.coalescePlan({ lockBusy: false, pendingTip: tips[0] }).action).toBe('take-lock');
    for (let i = 0; ; i++) {
      pushed = tips[i];
      rounds++;
      const plan = AP.coalescePlan({ pendingTip: tips[i + 1] ?? pushed, pushedSha: pushed, rounds });
      if (plan.action !== 'run-again') {
        expect(plan).toMatchObject({ action: 'stop', tip: 't4' });
        break;
      }
    }
    expect(rounds).toBe(3);
  });
});

describe('backoffDue', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  it('due without failures and after five minutes; the wait doubles per failure up to an hour and never becomes a pause', () => {
    expect(AP.backoffDue({ attempts: 0, now })).toEqual({ due: true, waitMs: 0 });
    expect(AP.backoffDue({ attempts: 1, lastAt: now - 60_000, now })).toEqual({ due: false, waitMs: 4 * 60_000 });
    expect(AP.backoffDue({ attempts: 2, lastAt: new Date(now - 10 * 60_000).toISOString(), now })).toEqual({ due: true, waitMs: 0 });
    const waits = [1, 2, 3, 4, 5, 6, 5000].map((attempts) => AP.backoffDue({ attempts, lastAt: now, now }).waitMs / 60_000);
    expect(waits).toEqual([5, 10, 20, 40, 60, 60, 60]);
    expect(AP.backoffDue({ attempts: 5000, lastAt: now - 3_600_000, now }).due).toBe(true);
    expect(AP.backoffDue({ attempts: 1, lastAt: 'not a date', now }).due).toBe(true);
  });
});

describe('what the remote answered', () => {
  const GITHUB = [
    'remote: error: GH006: Protected branch update failed for refs/heads/main.        ',
    'remote: ',
    'remote: error: Changes must be made through a pull request.        ',
    'To https://example.invalid/x/y.git',
    ' ! [remote rejected] main -> main (protected branch hook declined)',
    "error: failed to push some refs to 'https://example.invalid/x/y.git'",
  ].join('\n');
  it('rejectionOf: the message of the host for a refusal, null for what passes by itself', () => {
    expect(AP.rejectionOf(GITHUB)).toBe('GH006: Protected branch update failed for refs/heads/main. | Changes must be made through a pull request. | protected branch hook declined');
    expect(AP.rejectionOf(' ! [remote rejected] main -> main (pre-receive hook declined)')).toBe('pre-receive hook declined');
    for (const why of ['cannot lock ref', 'failed to update ref', 'Internal Server Error', 'unpacker error'])
      expect(AP.rejectionOf(` ! [remote rejected] main -> main (${why})`), why).toBeNull();
    for (const text of ['fatal: unable to access: Could not resolve host', ' ! [rejected] main -> main (fetch first)', '', null]) expect(AP.rejectionOf(text)).toBeNull();
  });
  it('movedOn: only a remote with commits that are not here', () => {
    expect(AP.movedOn(' ! [rejected]        main -> main (fetch first)')).toBe(true);
    expect(AP.movedOn(' ! [rejected]        main -> main (non-fast-forward)')).toBe(true);
    expect(AP.movedOn(GITHUB)).toBe(false);
    expect(AP.movedOn('fatal: unable to access: timed out')).toBe(false);
  });
});

describe('statusLine', () => {
  it('the lines push-check and the board show', () => {
    expect(AP.statusLine(null)).toBeNull();
    expect(AP.statusLine({ status: 'pushing' })).toBe('Push: pushing');
    expect(AP.statusLine({ status: 'ok', sha: 'abcdef1234' })).toBe('Push: pushed abcdef1');
    expect(AP.statusLine({ status: 'failed', attempts: 1 })).toBe('Push: failed, will retry');
    // "remote is ahead" only when it is: not after a network failure, however many.
    expect(AP.statusLine({ status: 'failed', attempts: 30, reason: 'fetch' })).toBe('Push: failed, will retry');
    expect(AP.statusLine({ status: 'blocked', reason: 'remote-ahead' })).toBe('Push: blocked: remote is ahead: the next push syncs with it first');
    expect(AP.statusLine({ status: 'blocked', reason: 'rejected', error: 'origin rejected the push of main: GH006' })).toBe('Push: blocked: origin rejected the push of main: GH006');
    expect(AP.statusLine({ status: 'blocked', reason: 'secret-found' })).toBe('Push: blocked: secret found');
    expect(AP.statusLine({ status: 'blocked', reason: 'merge-hold' })).toMatch(/^Push: blocked: a merge hold/);
    expect(AP.statusLine({ status: 'odd' })).toBeNull();
  });
});

describe('the push argv', () => {
  it('is always push <remote> <base>, and refuses a name that is not plain', () => {
    expect(AP.pushArgs({ remote: 'origin', base: 'main' })).toEqual(['push', 'origin', 'main']);
    expect(AP.pushArgs({ base: 'release/1.x' })).toEqual(['push', 'origin', 'release/1.x']);
    for (const bad of ['--force', '-f', '+main', ':main', 'a..b', 'main:prod', 'a b', '', undefined])
      expect(() => AP.pushArgs({ remote: 'origin', base: bad }), String(bad)).toThrow(/not a plain name/);
    expect(() => AP.pushArgs({ remote: '--receive-pack=x', base: 'main' })).toThrow(/remote/);
  });
  it('verifyPushArgs fails closed without the push guard parser, and judges what the parser reads', () => {
    const argv = ['push', 'origin', 'main'];
    expect(AP.verifyPushArgs(argv, { base: 'main', template: null })).toMatchObject({ ok: false });
    const read = (t: object) => () => ({ force: false, all: false, tags: false, deletes: [], template: ['main'], sources: ['main'], ...t });
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({}) })).toMatchObject({ ok: true });
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ force: true }) }).reason).toBe('a forced push');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ all: true }) }).reason).toBe('a push of all branches');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ tags: true }) }).reason).toBe('a tag push');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ deletes: ['main'] }) }).reason).toBe('a delete');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ template: ['prod'] }) }).reason).toBe('a branch other than the base');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ sources: ['feat'] }) }).reason).toBe('another source than the base');
    expect(AP.verifyPushArgs(['fetch'], { base: 'main', template: read({}) }).reason).toBe('not a git push');
  });
});

describe('AUTOPUSH-SAFE-1: the worker checks the git surface and the commits before the network', () => {
  const HEAD = 'a'.repeat(40);
  const REMOTE = 'b'.repeat(40);
  const CFG = { baseBranch: 'main', remote: 'origin', push: { mode: 'per-merge' } };
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const folderOf = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autopush-safe-'));
    dirs.push(d);
    return d;
  };
  /** A git that answers like a main checkout with one commit ahead and records every call; heads(n) = the nth base read. */
  function fakeGit({ heads = (_n: number) => HEAD }: { heads?: (n: number) => string } = {}) {
    const calls: string[][] = [];
    let reads = 0;
    const ok = (out: string) => ({ ok: true, out, err: '', timedOut: false });
    const git = (_root: string, args: string[]) => {
      calls.push(args);
      if (args[0] === 'rev-parse' && args[1] === '--git-dir') return ok('.git\n.git');
      if (args[0] === 'rev-parse' && args.includes('refs/heads/main^{commit}')) return ok(heads(++reads));
      if (args[0] === 'rev-parse') return ok(REMOTE);
      if (args[0] === 'rev-list') return ok(String(args[2]).startsWith('refs/') ? '1' : '0');
      return ok('');
    };
    return { git, ran: (verb: string) => calls.some((c) => c[0] === verb), calls };
  }
  const open = () => ({ pre: { mode: 'per-merge', mergeHold: false, baseHealth: 'green' }, stop: null });
  const run = (io: Record<string, unknown>) =>
    runAutoPush({ root: '/repo', folder: folderOf(), cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false, io: { stops: open, external: () => ({ held: 0 }), surface: () => null, ...io } });

  it('all clear: fetch, then exactly git push origin main', () => {
    const g = fakeGit();
    const r = run({ git: g.git });
    expect(r.last).toMatchObject({ status: 'ok', sha: HEAD });
    expect(g.ran('fetch')).toBe(true);
    expect(g.calls.filter((c) => c[0] === 'push')).toEqual([['push', 'origin', 'main']]);
  });

  it('PUSH-HOLDS-CUT-2: a remote someone forced back is never pushed over, also when a fetch took that in and nothing is behind', () => {
    const was = 'c'.repeat(40);
    const on = (holders: string[]) => {
      const g = fakeGit();
      const git = (root: string, args: string[]) =>
        args[0] === 'merge-base' ? { ok: args[2] === was && holders.includes(args[3]), out: '', err: '', timedOut: false } : g.git(root, args);
      const folder = folderOf();
      fs.writeFileSync(path.join(folder, 'push-async.json'), JSON.stringify({ status: 'ok', sha: was, remote_sha: was }));
      const { last } = runAutoPush({
        root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false,
        io: { git, stops: open, external: () => ({ held: 0 }), surface: () => null },
      });
      return { last, pushed: g.ran('push') };
    };
    expect(on([HEAD])).toMatchObject({ last: { status: 'blocked', reason: 'remote-rewritten' }, pushed: false });
    expect(on([HEAD, REMOTE])).toMatchObject({ last: { status: 'ok' }, pushed: true });
  });

  describe('PUSH-AUTO-SECRET-1: a finding goes out only on the recorded yes to exactly that hold', () => {
    const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
    const SS = require('../../../../plugin/scripts/orchestrator/lib/secretScan.js');
    type Result = { hits: { file: string; line: number; rule: string; commit: string }[]; scanner: string; incomplete?: string };
    const hit = (file: string) => ({ file, line: 2, rule: 'generic-secret', commit: 'aaaaaaa' });
    const FOUND: Result = { hits: [hit('src/a.ts')], scanner: 'built-in' };
    const fileOf = (folder: string, result: Result, tip = HEAD) => path.join(folder, PB.CHAT_WORD_MARK_DIR, `${SS.holdCode(result, tip).replace(' ', '-')}.json`);
    const record = (folder: string, result: Result, tip = HEAD) => PB.recordSecretYes({ cfg: CFG, folderOf: () => folder, result, tip });
    /** A file the guard would not write, at the name the worker looks for. */
    const forge = (folder: string, result: Result, text: string) => {
      fs.mkdirSync(path.join(folder, PB.CHAT_WORD_MARK_DIR), { recursive: true });
      fs.writeFileSync(fileOf(folder, result), text);
    };
    const go = (folder: string, result: Result) => {
      const g = fakeGit();
      const { last } = runAutoPush({ root: '/repo', folder, cfg: CFG, scan: () => result, ciWatch: () => false, io: { git: g.git, stops: open, external: () => ({ held: 0 }), surface: () => null } });
      return { last, pushed: g.ran('push') };
    };

    it('the recorded yes to these findings on this tip: pushed; the record holds the code, the tip and the findings only', () => {
      const folder = folderOf();
      expect(go(folder, FOUND)).toMatchObject({ last: { status: 'blocked', reason: 'secret-found' }, pushed: false });
      expect(record(folder, FOUND)).toBe(true);
      expect(JSON.parse(fs.readFileSync(fileOf(folder, FOUND), 'utf8'))).toEqual({ code: SS.holdCode(FOUND, HEAD), tip: HEAD, found: 'src/a.ts:2 (generic-secret) in aaaaaaa', at: expect.any(String) });
      expect(go(folder, FOUND)).toMatchObject({ last: { status: 'ok', sha: HEAD }, pushed: true });
    });

    it('r2 M1: the same findings in another order are the same answer', () => {
      const folder = folderOf();
      const two = [hit('src/a.ts'), hit('src/b.ts')];
      expect(record(folder, { ...FOUND, hits: two })).toBe(true);
      expect(go(folder, { ...FOUND, hits: [...two].reverse() })).toMatchObject({ last: { status: 'ok', sha: HEAD }, pushed: true });
    });

    it('acceptance 1: no record, an unreadable or non-matching one, another finding or tip, too many findings, an unfinished scan: held', () => {
      const code = SS.holdCode(FOUND, HEAD);
      const found = SS.holdFound(FOUND);
      const many: Result = { ...FOUND, hits: Array.from({ length: 400 }, (_, i) => hit(`src/part${i}.ts`)) };
      const unfinished: Result = { ...FOUND, incomplete: 'the scan took too long' };
      const cases: [string, Result, (folder: string) => void][] = [
        ['no record', FOUND, () => undefined],
        ['cut off', FOUND, (f) => forge(f, FOUND, '{"code":')],
        ['no object', FOUND, (f) => forge(f, FOUND, 'null')],
        ['a folder in its place', FOUND, (f) => fs.mkdirSync(fileOf(f, FOUND), { recursive: true })],
        ['another code in it', FOUND, (f) => forge(f, FOUND, JSON.stringify({ code: 'secret 000000000000', tip: HEAD, found }))],
        ['another tip in it', FOUND, (f) => forge(f, FOUND, JSON.stringify({ code, tip: REMOTE, found }))],
        ['a yes to another tip', FOUND, (f) => void record(f, FOUND, REMOTE)],
        ['one more finding', { ...FOUND, hits: [hit('src/a.ts'), hit('src/b.ts')] }, (f) => void record(f, FOUND)],
        ['another line', { ...FOUND, hits: [{ ...hit('src/a.ts'), line: 3 }] }, (f) => void record(f, FOUND)],
        ['too many to show', many, (f) => forge(f, many, JSON.stringify({ code: SS.holdCode(many, HEAD), tip: HEAD, found: null }))],
        ['unfinished', unfinished, (f) => forge(f, unfinished, JSON.stringify({ code: SS.holdCode(unfinished, HEAD), tip: HEAD, found: SS.holdFound(unfinished) }))],
        ['a code in the public state', FOUND, (f) => fs.writeFileSync(path.join(f, AP.STATUS_FILE), JSON.stringify({ status: 'blocked', reason: 'secret-found', sha: HEAD, secret_code: code, tip: HEAD, found }))],
      ];
      for (const [what, result, before] of cases) {
        const folder = folderOf();
        before(folder);
        const r = go(folder, result);
        expect(r.pushed, what).toBe(false);
        expect(r.last, what).toMatchObject({ status: 'blocked', reason: what === 'unfinished' ? 'secret-scan-missing' : 'secret-found' });
      }
      // Nothing to answer, so nothing is recorded; nor in the modes with no background push.
      const folder = folderOf();
      for (const r of [many, unfinished, { ...FOUND, hits: [] }]) expect(record(folder, r)).toBe(false);
      for (const mode of ['owner', 'threshold']) expect(PB.recordSecretYes({ cfg: { push: { mode } }, folderOf: () => folder, result: FOUND, tip: HEAD })).toBe(false);
      expect(fs.readdirSync(folder)).toEqual([]);
    });

    it('a secret_code that is no code (any session can write the state) reads no file, also when one is there', () => {
      const folder = folderOf();
      record(folder, FOUND); // the folder a ../ starts from
      fs.writeFileSync(path.join(folder, 'x.json'), JSON.stringify({ code: '../x', tip: HEAD, found: SS.holdFound(FOUND) }));
      for (const code of ['../x', '', undefined, null, 12, ['../x'], `${SS.holdCode(FOUND, HEAD)}/../../x`]) expect(PB.readSecretYes({ folder, code, tip: HEAD }), String(code)).toBeNull();
      expect(PB.readSecretYes({ folder, code: SS.holdCode(FOUND, HEAD), tip: HEAD })).not.toBeNull();
    });

    it('the hold names the findings, the code and the way to answer; too many to show gives no code', () => {
      const folder = folderOf();
      go(folder, { ...FOUND, hits: Array.from({ length: 7 }, (_, i) => hit(`src/p${i}.ts`)) });
      const line = AP.statusLine(readStatus(folder));
      expect(line).toMatch(/^Push: blocked: secret found: src\/p0\.ts:2 \(generic-secret\) in aaaaaaa, .*src\/p4\.ts:2 .* and 2 more\. If it may be a false alarm \(secret [0-9a-f]{12}\), run git push --dry-run origin main: /);
      expect(line).toContain('the one push step that is yours in this mode');
      expect(line).toMatch(/pushes if its own scan finds the same$/);
      expect(line).not.toContain('src/p5.ts');
      const many = AP.secretHeld({ result: { hits: Array.from({ length: 400 }, (_, i) => hit(`src/part${i}.ts`)) }, tip: HEAD, remote: 'origin', base: 'main' });
      expect(many.code).toBeNull();
      expect(many.text).not.toMatch(/secret [0-9a-f]{12}|git push/);
    });
  });

  it('acceptance 2: a git surface stop before the fetch runs no fetch and no push', () => {
    const g = fakeGit();
    const folder = folderOf();
    const r = runAutoPush({
      root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false,
      io: { git: g.git, stops: open, external: () => ({ held: 0 }), surface: () => ({ reason: 'hook added: pre-push' }) },
    });
    expect(g.ran('fetch')).toBe(false);
    expect(g.ran('push')).toBe(false);
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'git-surface' });
    expect(readStatus(folder)?.error).toMatch(/hook added: pre-push/);
  });

  it('acceptance 2: a surface that changes during the fetch and the scan stops right before the push', () => {
    const g = fakeGit();
    let checks = 0;
    const r = run({ git: g.git, surface: () => (++checks > 1 ? { reason: 'config key added: core.sshCommand' } : null) });
    expect(checks).toBe(2);
    expect(g.ran('fetch')).toBe(true);
    expect(g.ran('push')).toBe(false);
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'git-surface' });
  });

  it('a surface check that throws stops too (fail closed)', () => {
    const g = fakeGit();
    const r = run({ git: g.git, surface: () => { throw new Error('git config unreadable'); } });
    expect(g.ran('fetch')).toBe(false);
    expect(g.ran('push')).toBe(false);
    expect(r.last.error).toMatch(/surface check failed \(git config unreadable\)/);
    expect(surfaceStop({ folder: '/x', root: '/y', check: () => null })).toBeNull();
  });

  it('acceptance 1: a commit the queue did not merge is never pushed: held with the one line, never a throw', () => {
    const g = fakeGit();
    const seen: unknown[] = [];
    const folder = folderOf();
    const r = runAutoPush({
      root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false,
      io: { git: g.git, stops: open, surface: () => null, external: (x: unknown) => { seen.push(x); return { held: 2, why: 'on-top' }; } },
    });
    expect(seen).toEqual([{ root: '/repo', folder, cfg: CFG, from: REMOTE, to: HEAD }]);
    expect(g.ran('push')).toBe(false);
    expect(r).toMatchObject({ action: 'done', last: { status: 'blocked', reason: 'external-commits' } });
    expect(AP.statusLine(readStatus(folder))).toBe(`Push: held: ${AP.externalText(2, 'on-top')}`);
  });

  it('acceptance 1: commits that could not be read, or a reader that throws, hold the push', () => {
    for (const external of [() => null, () => { throw new Error('bad range'); }]) {
      const g = fakeGit();
      const r = run({ git: g.git, external });
      expect(g.ran('push')).toBe(false);
      expect(r.last).toMatchObject({ status: 'blocked', reason: 'external-unknown' });
    }
  });

  it('acceptance 1: a base that moved after the checks is read again, never pushed unchecked', () => {
    const NEW = 'c'.repeat(40);
    // Reads: round start, the check before the push (moved), the second start, its check (same), the coalesce reads.
    const g = fakeGit({ heads: (n) => (n === 1 ? HEAD : NEW) });
    const ext: unknown[] = [];
    const r = run({ git: g.git, external: (x: { to: string }) => { ext.push(x.to); return { held: 0 }; } });
    expect(ext).toEqual([HEAD, NEW]);
    expect(r.last).toMatchObject({ status: 'ok', sha: NEW });
    expect(g.calls.filter((c) => c[0] === 'push')).toHaveLength(1);
    // A base that never holds still: no push at all.
    let n = 0;
    const busy = fakeGit({ heads: () => `${(++n % 10)}`.repeat(40) });
    const b = run({ git: busy.git });
    expect(busy.ran('push')).toBe(false);
    expect(b.last).toMatchObject({ status: 'failed', reason: 'base-moved' });
  });

  describe('a remote that moved: sync, gate, push', () => {
    const SYNCED = 'd'.repeat(40);
    const THEIRS = 'e'.repeat(40);
    const SYNC_LINE = `${HEAD} ${THEIRS}\tMerge origin/main into main (ravenseat sync)`;
    /**
     * A git where the remote is one commit ahead until sync() ran; then the tip is SYNCED, a sync merge. `pushes`: what
     * each push answers in turn (default: it goes out). `log`: the first-parent lines instead (false: git log fails).
     */
    function movedGit({ behind = true, pushes = [] as string[], log = null as null | string | false } = {}) {
      const seen: string[] = [];
      let synced = false;
      const ok = (out: string) => ({ ok: true, out, err: '', timedOut: false });
      const git = (_root: string, args: string[]) => {
        if (args[0] === 'rev-parse' && args[1] === '--git-dir') return ok('.git\n.git');
        if (args[0] === 'rev-parse' && args.includes('refs/heads/main^{commit}')) return ok(synced ? SYNCED : HEAD);
        if (args[0] === 'rev-parse') return ok(THEIRS);
        if (args[0] === 'rev-list') return ok(String(args[2]).startsWith('refs/') ? '1' : behind && !synced ? '1' : '0');
        if (args[0] === 'log' && args[1] === '--first-parent' && log === false) return { ok: false, out: '', err: 'bad object', timedOut: false };
        if (args[0] === 'log' && args[1] === '--first-parent') return ok(log ?? (synced ? SYNC_LINE : `${REMOTE}\tmerge T-1`));
        if (args[0] === 'push') {
          seen.push('push');
          const err = pushes.shift();
          if (err) {
            behind = AP.movedOn(err);
            return { ok: false, out: '', err, timedOut: false };
          }
        }
        return ok('');
      };
      const sync = () => {
        seen.push('sync');
        synced = true;
        return { ok: true };
      };
      return { git, seen, sync };
    }
    /** As localStops: the verdict belongs to one tip, so only the tip from before the sync is green. */
    const stopsByTip = ({ head }: { head: string }) => ({ pre: { mode: 'per-merge', mergeHold: false, baseHealth: head === HEAD ? 'green' : 'unknown' }, stop: null });
    const gateOf = (seen: string[], answer: object) => () => {
      seen.push('gate');
      return answer;
    };

    it('acceptance 2: sync, then the gate, then one push of the synced tip', () => {
      const g = movedGit();
      const r = run({ git: g.git, stops: stopsByTip, sync: g.sync, gate: gateOf(g.seen, { ok: true }) });
      expect(g.seen).toEqual(['sync', 'gate', 'push']);
      expect(r.last).toMatchObject({ status: 'ok', sha: SYNCED });
    });

    it('acceptance 3: a gate that is red, or gave no answer, sends nothing', () => {
      const cases: [object, object][] = [
        [{ ok: false, reason: 'base-red', error: 'the base is red' }, { status: 'blocked', reason: 'base-red' }],
        [{ ok: false, reason: 'sync-gate', error: 'red' }, { status: 'blocked', reason: 'sync-gate' }],
        [{ ok: false, error: 'the main checkout has uncommitted tracked changes' }, { status: 'failed', reason: 'gate', attempts: 1 }],
      ];
      for (const [answer, last] of cases) {
        const g = movedGit();
        expect(run({ git: g.git, stops: stopsByTip, sync: g.sync, gate: gateOf(g.seen, answer) }).last).toMatchObject(last);
        expect(g.seen).toEqual(['sync', 'gate']);
      }
    });

    /** The worker again and again on one data folder, as the pulse and later merges start it; each takes its own io. */
    function rounds(cfg: object = CFG) {
      const folder = folderOf();
      const go = (io: object, own: object = cfg) =>
        runAutoPush({ root: '/repo', folder, cfg: own, scan: () => ({ hits: [] }), ciWatch: () => false, io: { external: () => ({ held: 0 }), surface: () => null, stops: healthIs('green'), ...io } }).last;
      return { folder, go };
    }
    const healthIs = (baseHealth: string) => () => ({ pre: { mode: 'per-merge', mergeHold: false, baseHealth }, stop: null });

    it('acceptance 3: a synced tip goes out only on the stored record of its own green gate, whatever the base health says', () => {
      const g = movedGit({ behind: false, log: SYNC_LINE, pushes: ['fatal: Could not resolve host', 'fatal: Could not resolve host'] });
      const { folder, go } = rounds();
      const red = { git: g.git, gate: gateOf(g.seen, { ok: false, reason: 'base-red', error: 'x' }) };
      const green = { git: g.git, gate: gateOf(g.seen, { ok: true }) };
      for (const health of ['unknown', 'unverified', 'green']) go({ ...red, stops: healthIs(health) });
      expect(g.seen.splice(0)).toEqual(['gate', 'gate', 'gate']);
      // Green, but the network is down: the next worker reads the record and does not gate again.
      expect(go(green)).toMatchObject({ status: 'failed', reason: 'push' });
      expect(readStatus(folder)?.sync_gate).toMatchObject({ sha: HEAD });
      expect(go(red)).toMatchObject({ status: 'failed', reason: 'push' });
      expect(g.seen.splice(0)).toEqual(['gate', 'push', 'push']);
      // The record is for the gates it ran: other commands need a run of their own.
      expect(go(red, { ...CFG, gates: { quick: ['npm run other'] } })).toMatchObject({ status: 'blocked', reason: 'base-red' });
      expect(g.seen).toEqual(['gate']);
    });

    it('acceptance 3: own base gate commands: a copy that could not be made is gated again on the same tip, and a red one under a later merge', () => {
      const cfg = { ...CFG, gates: { quick: ['npm test'] }, baseGate: { commands: ['npm run check'] } };
      const { folder, go } = rounds(cfg);
      const g = movedGit({ behind: false, log: SYNC_LINE });
      let tip = HEAD;
      const git = (root: string, args: string[]) => (args[0] === 'rev-parse' && args.includes('refs/heads/main^{commit}') ? { ok: true, out: tip, err: '', timedOut: false } : g.git(root, args));
      const at = (_root: string, args: string[]) => ({ ok: true, status: 0, out: args[0] === 'symbolic-ref' ? 'refs/heads/main' : args[0] === 'rev-parse' ? tip : '', err: '', timedOut: false });
      /** The real gateBase; `clean`: what the quick gates in the copy answer. The base gate's own commands are green. */
      const withCopy = (clean: object) => {
        const ran: string[] = [];
        const runIt = (_root: string, script: string) => {
          ran.push(script);
          if (script === 'gates.mjs') return { status: 0, out: `CLEAN COPY: ${tip.slice(0, 12)} in /copy\n`, err: '', ...clean };
          fs.writeFileSync(path.join(folder, 'base-health.json'), JSON.stringify({ current: { tip, status: 'green' }, history: [] }));
          return { status: 0, out: '', err: '' };
        };
        const asked: object[] = [];
        const last = go({ git, gate: (x: object) => gateBase({ ...x, run: runIt, git: at } as Parameters<typeof gateBase>[0]), addGate: (x: { head: string }) => (asked.push({ head: x.head }), { id: 'SYNC-GATE-x' }) });
        return { last, ran, asked };
      };
      const setup = { status: 1, out: 'CLEAN COPY SETUP RED: no disk\n' };
      for (const round of [1, 2]) expect(withCopy(setup), `round ${round}`).toMatchObject({ last: { status: 'failed', reason: 'gate', error: expect.stringContaining('no disk') }, ran: ['gates.mjs'], asked: [] });
      expect(withCopy({ status: 1 })).toMatchObject({ last: { status: 'blocked', reason: 'sync-gate', error: expect.stringContaining('task SYNC-GATE-x fixes it') }, ran: ['gates.mjs'], asked: [{ head: HEAD }] });
      // A merge on top, its own base gate green: the quick gates are still red under it.
      tip = SYNCED;
      expect(withCopy({ status: 1 })).toMatchObject({ last: { status: 'blocked', reason: 'sync-gate' }, ran: ['gates.mjs'] });
      const unclean = { out: `CLEAN COPY: ${tip.slice(0, 12)} in /copy\nNOT CLEAN: tracked files changed while the gates ran: src/a.js.\n` };
      expect(withCopy(unclean)).toMatchObject({ last: { status: 'failed', reason: 'gate', error: expect.stringContaining('src/a.js') }, ran: ['gates.mjs'], asked: [] });
      expect(g.seen).toEqual([]);
      expect(withCopy({})).toMatchObject({ last: { status: 'ok', sha: SYNCED }, ran: ['gates.mjs', 'queue.mjs'] });
      expect(g.seen).toEqual(['push']);
    });

    it('acceptance 3: a red copy and a green recheck: it goes out only when the recheck started from a tip with no ungated sync in it', () => {
      const M = 'f'.repeat(40);
      const CLEAN = 'c'.repeat(40);
      const ok = (out: string) => ({ ok: true, status: 0, out, err: '', timedOut: false });
      // The real clear() of pushRound, asked about `from`, the tip the recheck picked its tests from (gate_base).
      for (const [from, last, pushes] of [[SYNCED, { status: 'blocked', reason: 'sync-gate' }, []], [CLEAN, { status: 'ok', sha: M }, ['push']]] as [string, object, string[]][]) {
        const { folder, go } = rounds({ ...CFG, gates: { quick: ['npm test'] } });
        const g = movedGit({ behind: false });
        const git = (root: string, args: string[]) => {
          if (args[0] === 'symbolic-ref') return ok('refs/heads/main');
          if (args[0] === 'rev-parse' && /^(HEAD|refs\/heads\/main)\^/.test(args[3])) return ok(M);
          if (args[0] === 'log' && args[1] === '--first-parent') return ok(args[3].endsWith(`..${CLEAN}`) ? `${HEAD} ${REMOTE}\tMerge branch 'queue/T-1'` : SYNC_LINE);
          return g.git(root, args);
        };
        const ran: string[] = [];
        const runIt = (_root: string, script: string) => {
          ran.push(script);
          if (script === 'gates.mjs') return { status: 1, out: `CLEAN COPY: ${M.slice(0, 12)} in /copy\n`, err: '' };
          fs.writeFileSync(path.join(folder, 'base-health.json'), JSON.stringify({ current: { tip: M, status: 'green', gate_base: from }, history: [] }));
          return { status: 0, out: '', err: '' };
        };
        expect(go({ git, gate: (x: object) => gateBase({ ...x, run: runIt, git } as Parameters<typeof gateBase>[0]), addGate: () => ({ id: 'T' }) }), from).toMatchObject(last);
        expect(ran).toEqual(['gates.mjs', 'queue.mjs']);
        expect(g.seen).toEqual(pushes);
      }
    });

    it('acceptance 3: a merge on a sync the base health calls green: the quick gate starts from the last pushed tip, else from none', () => {
      const S = SYNCED;
      const M = 'f'.repeat(40);
      const PUSHED = 'c'.repeat(40);
      const cfg = { ...CFG, gates: { quick: ['npx vitest run --changed {base}'] }, baseGate: { commands: ['npm run check'] } };
      const ok = (out: string) => ({ ok: true, status: 0, out, err: '', timedOut: false });
      const no = { ok: false, status: 1, out: '', err: '', timedOut: false };
      /**
       * `was`: the last pushed tip in the state; `onRemote`: is it in the remote branch and the base (in the base alone the
       * remote was rewritten, a stop before the gate)? The arguments of each gate run.
       */
      const argsWith = (was: string | null, onRemote = true) => {
        const { folder, go } = rounds(cfg);
        fs.writeFileSync(path.join(folder, 'push-async.json'), JSON.stringify({ status: 'ok', sha: was, remote_sha: was }));
        fs.writeFileSync(path.join(folder, 'base-health.json'), JSON.stringify({ current: { tip: S, status: 'green' }, history: [{ tip: PUSHED, status: 'green' }, { tip: S, status: 'green' }] }));
        const g = movedGit({ behind: false, log: `${S} ${REMOTE}\tMerge branch 'queue/T-2'\n${SYNC_LINE}` });
        const git = (root: string, args: string[]) => {
          if (args[0] === 'symbolic-ref') return ok('refs/heads/main');
          if (args[0] === 'rev-parse' && /^(HEAD|refs\/heads\/main)\^/.test(args[3])) return ok(M);
          if (args[0] === 'merge-base') return onRemote ? ok('') : no;
          return g.git(root, args);
        };
        const ran: string[] = [];
        const runIt = (_root: string, script: string, args: string[]) => {
          ran.push([script, ...args].join(' '));
          return { status: 1, out: `CLEAN COPY: ${M.slice(0, 12)} in /copy\n`, err: '' };
        };
        expect(go({ git, gate: (x: object) => gateBase({ ...x, run: runIt, git } as Parameters<typeof gateBase>[0]), addGate: () => ({ id: 'T' }) })).toMatchObject({ status: 'blocked', reason: 'sync-gate' });
        expect(g.seen).toEqual([]);
        return ran;
      };
      expect(argsWith(PUSHED)).toEqual([`gates.mjs --quick --clean --track-base ${PUSHED}`]);
      expect(argsWith(null)).toEqual(['gates.mjs --quick --clean']);
      expect(argsWith(PUSHED, false)).toEqual(['gates.mjs --quick --clean']);
    });

    it('acceptance 3: an unpushed sync under later merges still needs a green gate; a tip without one goes out as any merge', () => {
      const under = `${SYNCED} ${REMOTE}\tMerge branch 'queue/T-2'\n${SYNC_LINE}`;
      const cases: [string, string | false, string, string[]][] = [
        ['a merge on top of a sync', under, 'unknown', ['gate']],
        ['the same, its own check timed out', under, 'unverified', ['gate']],
        ['the same, the base health green', under, 'green', ['gate']],
        ['git log fails', false, 'unknown', ['gate']],
        ['no sync', `${SYNCED} ${REMOTE}\tMerge branch 'queue/T-2'`, 'unknown', ['push']],
        ['a commit that only names a sync', `${SYNCED}\tdocs (ravenseat sync)`, 'unknown', ['push']],
      ];
      for (const [name, log, health, steps] of cases) {
        const g = movedGit({ behind: false, log });
        const stops = () => ({ pre: { mode: 'per-merge', mergeHold: false, baseHealth: health }, stop: null });
        run({ git: g.git, stops, gate: gateOf(g.seen, { ok: false, reason: 'base-red', error: 'x' }) });
        expect(g.seen, name).toEqual(steps);
      }
    });

    it('a remote or a base that never holds still ends after MAX_TRIES as a failure to retry, nothing pushed', () => {
      const g = movedGit();
      const syncs: number[] = [];
      expect(run({ git: g.git, sync: () => (syncs.push(1), { ok: true }) }).last).toMatchObject({ status: 'failed', reason: 'sync', error: expect.stringContaining('kept moving') });
      expect(syncs).toHaveLength(AP.MAX_TRIES - 1);
      const m = movedGit({ behind: false, log: SYNC_LINE });
      const stops = () => ({ pre: { mode: 'per-merge', mergeHold: false, baseHealth: 'unknown' }, stop: null });
      expect(run({ git: m.git, stops, gate: gateOf(m.seen, { ok: false, moved: true }) }).last).toMatchObject({ status: 'failed', reason: 'gate', error: expect.stringContaining('kept moving') });
      expect(m.seen).toEqual(Array(AP.MAX_TRIES).fill('gate'));
      const f = fakeGit();
      let pushes = 0;
      const git = (root: string, args: string[]) =>
        args[0] === 'push' ? (pushes++, { ok: false, out: '', err: ' ! [rejected]        main -> main (fetch first)', timedOut: false }) : f.git(root, args);
      expect(run({ git }).last).toMatchObject({ status: 'failed', reason: 'push' });
      expect(pushes).toBe(AP.MAX_TRIES);
    });

    it('a branch never seen here is a first push only when the remote answers that it has none', () => {
      for (const [there, pushed] of [[{ ok: false, out: '' }, false], [{ ok: true, out: `${THEIRS}\trefs/heads/main` }, false], [{ ok: true, out: '' }, true]] as [object, boolean][]) {
        const f = fakeGit();
        const none = { ok: false, out: '', err: 'fatal: unable to access the remote', timedOut: false };
        const git = (root: string, args: string[]) => {
          if (args[0] === 'fetch' || args.some((a) => a.startsWith('refs/remotes/'))) return none;
          return args[0] === 'ls-remote' ? { ...none, ...there } : f.git(root, args);
        };
        expect(run({ git, share: () => null }).last).toMatchObject(pushed ? { status: 'ok' } : { status: 'failed', reason: 'fetch', attempts: 1 });
        expect(f.ran('push')).toBe(pushed);
      }
    });

    describe('gateBase: green only from a gate that finished on exactly this tip', () => {
      const QUICK = { gates: { quick: ['npm test'] } };
      const COPY = `CLEAN COPY: ${SYNCED.slice(0, 12)} in /copy (git worktree, dependencies linked); the gate commands run there.\n`;
      /**
       * `clean`: the answer of gates --quick --clean; `verdict`: what base --recheck records (null: it did not run);
       * `current`: the base health from before; `from`: the base the recheck picked its tests from.
       */
      function gate(cfg: object, { clean = {}, verdict = null as string | null, history = [] as object[], on = 'refs/heads/main', at = SYNCED, current = null as object | null, since = null as string | null, from = null as string | null, clear = (_tip: string) => false } = {}) {
        const folder = folderOf();
        const file = path.join(folder, 'base-health.json');
        fs.writeFileSync(file, JSON.stringify({ current, history }));
        const ran: string[] = [];
        const runIt = (_root: string, script: string, args: string[]) => {
          ran.push([script, ...args].join(' '));
          if (script === 'gates.mjs') return { status: 0, out: COPY, err: '', ...clean };
          if (verdict) fs.writeFileSync(file, JSON.stringify({ current: { tip: SYNCED, status: verdict, ...(from ? { gate_base: from } : {}) }, history }));
          return { status: verdict === 'red' ? 9 : verdict ? 0 : 1, out: '', err: verdict ? '' : 'a merge is running' };
        };
        // The main checkout stands on the branch `on`, at the commit `at`.
        const git = (_root: string, args: string[]) => ({ ok: true, status: 0, out: args[0] === 'symbolic-ref' ? on : args[0] === 'rev-parse' ? at : '', err: '', timedOut: false });
        return { answer: gateBase({ root: '/repo', folder, cfg, base: 'main', head: SYNCED, since, clear, run: runIt, git }), ran };
      }
      const CLEAN_RUN = 'gates.mjs --quick --clean';
      const RECHECK = 'queue.mjs base --recheck';

      it('the clean copy green on the tip is enough: the merge lock is never taken', () => {
        expect(gate(QUICK)).toEqual({ answer: { ok: true }, ran: [CLEAN_RUN] });
        // A gate that picks its tests by the diff starts from the tip it was given, never from a green in the base health.
        const tip = 'c'.repeat(40);
        const history = [{ tip: HEAD, status: 'green' }];
        expect(gate(QUICK, { history }).ran).toEqual([CLEAN_RUN]);
        expect(gate(QUICK, { history, since: tip }).ran).toEqual([`${CLEAN_RUN} --track-base ${tip}`]);
      });

      it('another commit, or none named, is never green', () => {
        expect(gate(QUICK, { clean: { out: COPY.replace(SYNCED.slice(0, 12), HEAD.slice(0, 12)) } }).answer).toEqual({ ok: false, moved: true });
        expect(gate(QUICK, { clean: { out: 'no gates set up' } }).answer).toEqual({ ok: false, error: expect.stringContaining('did not say') });
      });

      it('a green run that changed tracked files is never green, and no recheck makes it so', () => {
        const line = 'NOT CLEAN: tracked files changed while the gates ran: src/a.js. The run is no green proof.';
        const clean = { out: `${COPY}${line}\nALL GREEN: 1 gate(s) --quick in 2 s\n` };
        const no = { answer: { ok: false, error: line }, ran: [CLEAN_RUN] };
        expect(gate(QUICK, { clean, verdict: 'green' })).toEqual(no);
        expect(gate({ ...QUICK, baseGate: { enabled: false } }, { clean })).toEqual(no);
        expect(gate({ ...QUICK, baseGate: { commands: ['npm run check'] } }, { clean, verdict: 'green' })).toEqual(no);
        // Stopped at its time budget: no verdict. Red: the red stands, and a green recheck never clears it.
        expect(gate(QUICK, { clean: { status: 1, out: `${COPY}${line}\nTIMEOUT: 1 of 1 gate(s) --quick stopped at 60 s\n` }, verdict: 'green', clear: () => true })).toEqual(no);
        const red = gate(QUICK, { clean: { status: 1, out: `${COPY}${line}\nRED: 1 of 1 gate(s) --quick failed\n` }, verdict: 'green', clear: () => true });
        expect(red).toEqual({ answer: { ok: false, reason: 'sync-gate', error: expect.stringContaining('src/a.js') }, ran: [CLEAN_RUN] });
      });

      it('the main checkout on another branch or commit: no gate runs there at all', () => {
        expect(gate(QUICK, { on: 'refs/heads/other' })).toEqual({ answer: { ok: false, error: 'the main checkout is not on main; check it out there' }, ran: [] });
        expect(gate(QUICK, { on: '' }).ran).toEqual([]);
        expect(gate(QUICK, { at: HEAD })).toEqual({ answer: { ok: false, moved: true }, ran: [] });
      });

      it('a base gate with other commands than the quick gates: both must be green', () => {
        const both = { ...QUICK, baseGate: { commands: ['npm run check'] } };
        const ran = [CLEAN_RUN, RECHECK];
        const syncGate = { ok: false, reason: 'sync-gate', error: AP.TEXTS['sync-gate'] };
        expect(gate(both, { verdict: 'green' })).toEqual({ answer: { ok: true }, ran });
        expect(gate(both, { verdict: 'red' })).toEqual({ answer: { ok: false, reason: 'base-red', error: AP.TEXTS['base-red'] }, ran });
        expect(gate(both)).toEqual({ answer: { ok: false, error: 'a merge is running' }, ran });
        // A green verdict from before (a merge that took over its track's run) is no answer of the recheck.
        expect(gate(both, { current: { tip: SYNCED, status: 'green' } })).toEqual({ answer: { ok: false, error: 'a merge is running' }, ran });
        // Its green says nothing about the quick gates, so it is not asked when they are not green.
        expect(gate(both, { clean: { status: 1 }, verdict: 'green' })).toEqual({ answer: syncGate, ran: [CLEAN_RUN] });
        expect(gate(both, { clean: { status: 1, out: 'CLEAN COPY SETUP RED: no disk\n' }, verdict: 'green' })).toEqual({ answer: { ok: false, error: 'CLEAN COPY SETUP RED: no disk' }, ran: [CLEAN_RUN] });
      });

      it('a gate that did not finish (exit 3, 4 or a time-out) has no reason to block: it is tried again', () => {
        for (const status of [3, 4, null]) {
          const g = gate(QUICK, { clean: { status, err: 'not completed' } });
          expect(g).toEqual({ answer: { ok: false, error: 'not completed' }, ran: [CLEAN_RUN] });
        }
      });

      it('red in the copy: base --recheck decides, and unverified or no verdict is not green', () => {
        const red = { status: 1 };
        for (const [verdict, answer] of [
          ['red', { ok: false, reason: 'base-red', error: AP.TEXTS['base-red'] }],
          ['green', { ok: true }],
          ['unverified', { ok: false, error: expect.any(String) }],
          [null, { ok: false, error: 'a merge is running' }],
        ] as [string | null, object][])
          expect(gate(QUICK, { clean: red, verdict }), String(verdict)).toEqual({ answer, ran: [CLEAN_RUN, RECHECK] });
        // A green that picked its tests from a tip with an ungated sync in it leaves the copy's red.
        const from = 'c'.repeat(40);
        expect(gate(QUICK, { clean: red, verdict: 'green', from }).answer).toEqual({ ok: false, reason: 'sync-gate', error: AP.TEXTS['sync-gate'] });
        expect(gate(QUICK, { clean: red, verdict: 'green', from, clear: (tip) => tip === from }).answer).toEqual({ ok: true });
      });

      it('baseGate off: a red copy blocks, a copy that could not be made is tried again; no gate at all is no stop', () => {
        const off = { ...QUICK, baseGate: { enabled: false } };
        expect(gate(off, { clean: { status: 1 } })).toEqual({ answer: { ok: false, reason: 'sync-gate', error: AP.TEXTS['sync-gate'] }, ran: [CLEAN_RUN] });
        expect(gate(off, { clean: { status: 1, out: 'CLEAN COPY SETUP RED: no disk\n' } }).answer).toEqual({ ok: false, error: 'CLEAN COPY SETUP RED: no disk' });
        expect(gate({})).toEqual({ answer: { ok: true }, ran: [] });
        // Only base gate commands of its own: the recheck is the gate.
        expect(gate({ baseGate: { commands: ['npm run check'] } }, { verdict: 'green' })).toEqual({ answer: { ok: true }, ran: [RECHECK] });
      });
    });

    it('syncBase: every conflicting path, also past the 30 that sync prints', () => {
      const files = Array.from({ length: 45 }, (_, i) => `src/f${i}.js`);
      const trial = (status: number, names: string[]) => () => ({ ok: status === 0, status, out: [THEIRS, ...names, ''].join('\0'), err: '', timedOut: false });
      const sync = (status: number | null, git: unknown) => syncBase({ root: '/repo', base: 'main', remote: 'origin', run: () => ({ status, out: 'STOP: merging', err: status === 1 ? 'a merge is running' : '' }), git });
      expect(sync(2, trial(1, files))).toEqual({ ok: false, conflicts: files });
      expect(sync(0, trial(1, files))).toEqual({ ok: true });
      expect(sync(1, trial(1, files))).toEqual({ ok: false, error: 'a merge is running' });
      // The trial finds nothing, or cannot run: a failure to retry, never a task without files.
      expect(sync(2, trial(0, []))).toEqual({ ok: false, error: expect.stringContaining('finds none') });
      expect(sync(2, trial(128, []))).toEqual({ ok: false, error: expect.stringContaining('git merge-tree exited 128') });
      const task = AP.conflictTask({ remote: 'origin', base: 'main', remoteSha: THEIRS, files });
      expect(task.owned_files).toEqual(files);
      expect(task.mission).toContain('src/f29.js and 15 more (all in owned_files)');
    });

    it('the remote moves between the fetch and the push: read again, synced and pushed in the same round', () => {
      const g = movedGit({ behind: false, pushes: [' ! [rejected]        main -> main (fetch first)'] });
      const r = run({ git: g.git, stops: stopsByTip, sync: g.sync, gate: gateOf(g.seen, { ok: true }) });
      expect(g.seen).toEqual(['push', 'sync', 'gate', 'push']);
      expect(r.last).toMatchObject({ status: 'ok', sha: SYNCED });
    });

    it('a rejected push is tried once and is no failure to retry; a network failure is one', () => {
      const rejected = movedGit({ behind: false, pushes: [' ! [remote rejected] main -> main (protected branch hook declined)'] });
      expect(run({ git: rejected.git }).last).toMatchObject({ status: 'blocked', reason: 'rejected', error: expect.stringContaining('protected branch hook declined') });
      expect(rejected.seen).toEqual(['push']);
      const down = movedGit({ behind: false, pushes: ['fatal: unable to access: Could not resolve host'] });
      expect(run({ git: down.git }).last).toMatchObject({ status: 'failed', reason: 'push', attempts: 1 });
      expect(down.seen).toEqual(['push']);
    });

    it('nothing is synced for a push that would not go out: a red base, a found secret, a commit from outside the queue', () => {
      const red = () => ({ pre: {}, stop: { push: false, reason: 'base-red', text: 'the base is red' } });
      const cases: [string, object, object][] = [
        ['base-red', { stops: red }, {}],
        ['external-commits', { external: () => ({ held: 1, why: 'on-top' }) }, {}],
        ['secret-found', {}, { scan: () => ({ hits: [{ file: 'a.js' }] }) }],
      ];
      for (const [reason, io, more] of cases) {
        const g = movedGit();
        const r = runAutoPush({
          root: '/repo', folder: folderOf(), cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false, ...more,
          io: { git: g.git, stops: open, external: () => ({ held: 0 }), surface: () => null, sync: g.sync, ...io },
        });
        expect(r.last, reason).toMatchObject({ status: 'blocked', reason });
        expect(g.seen, reason).toEqual([]);
      }
    });

    it('a sync that did not run is a failure to retry; one with conflicts asks for the task and sends nothing', () => {
      const a = movedGit();
      expect(run({ git: a.git, sync: () => ({ ok: false, error: 'a merge is running' }) }).last).toMatchObject({ status: 'failed', reason: 'sync', error: expect.stringContaining('a merge is running') });
      const b = movedGit();
      const asked: unknown[] = [];
      const addTask = (x: unknown) => (asked.push(x), { id: 'SYNC-eeeeeee' });
      const r = run({ git: b.git, sync: () => ({ ok: false, conflicts: ['a.js', 'b.js'] }), addTask });
      expect(asked).toEqual([{ remote: 'origin', base: 'main', remoteSha: THEIRS, files: ['a.js', 'b.js'] }]);
      expect(r.last).toMatchObject({ status: 'blocked', reason: 'sync-conflict', error: 'origin/main moved and conflicts with main in a.js, b.js; task SYNC-eeeeeee resolves it' });
      expect([...a.seen, ...b.seen]).toEqual([]);
      // A task that is closed resolves nothing: the way by hand is said.
      const c = run({ git: movedGit().git, sync: () => ({ ok: false, conflicts: ['a.js'] }), addTask: () => ({ id: 'SYNC-eeeeeee', closed: 'cancelled' }) });
      expect(c.last.error).toBe('origin/main moved and conflicts with main in a.js; task SYNC-eeeeeee is cancelled: merge origin/main into main by hand');
    });

    it('addGateTask: one valid task per red tip, apart from an open conflict task', () => {
      const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
      const queue = { tasks: [] as { id: string; mission: string; added_by: string }[] };
      const at = { edit: (fn: (q: object) => unknown) => fn(queue), L, base: 'main' };
      addConflictTask({ ...at, remote: 'origin', remoteSha: THEIRS, files: ['a.js'] });
      const add = (head: string) => addGateTask({ ...at, cfg: { gates: { quick: ['npm test'] }, baseGate: { commands: ['npm run check'] } }, head });
      expect(add(SYNCED)).toEqual({ id: 'SYNC-GATE-ddddddd' });
      expect(add(HEAD)).toEqual({ id: 'SYNC-GATE-ddddddd' });
      expect(queue.tasks.map((t) => t.added_by)).toEqual(['auto push', 'auto push gate']);
      expect(queue.tasks[1].mission).toContain('`npm test`');
      const text = 'the quick gate is red; task SYNC-GATE-ddddddd fixes it';
      expect(AP.statusLine({ status: 'blocked', reason: 'sync-gate', error: text })).toContain(text);
    });

    it('addConflictTask: one task, kept while it is open and not added again for the same tip once it was cancelled', () => {
      const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
      const queue: { tasks: { id: string; status: string }[] } = { tasks: [] };
      const edit = (fn: (q: object) => unknown) => fn(queue);
      const add = (remoteSha: string, files = ['a.js']) => addConflictTask({ edit, L, remote: 'origin', base: 'main', remoteSha, files });
      expect(add(THEIRS)).toEqual({ id: 'SYNC-eeeeeee' });
      expect(queue.tasks).toMatchObject([{ id: 'SYNC-eeeeeee', status: 'waiting', owned_files: ['a.js'], added_by: 'auto push' }]);
      expect(add('f'.repeat(40))).toEqual({ id: 'SYNC-eeeeeee' });
      queue.tasks[0].status = 'cancelled';
      expect(add(THEIRS)).toEqual({ id: 'SYNC-eeeeeee', closed: 'cancelled' });
      expect(queue.tasks).toHaveLength(1);
      expect(add('f'.repeat(40))).toEqual({ id: 'SYNC-fffffff' });
      // A busy queue lock ends a command with process.exit: here it is an error, and the worker goes on.
      const exit = process.exit;
      expect(addConflictTask({ edit: () => process.exit(1), L, remote: 'origin', base: 'main', remoteSha: THEIRS, files: [] })).toMatchObject({ id: null, error: expect.any(String) });
      expect(process.exit).toBe(exit);
    });
  });

  it('review 18.12 M1: push-async.json is written only under the store lock (a held .storeLock leaves it unwritten)', () => {
    const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');
    const folder = folderOf();
    const lockDir = path.join(folder, '.storeLock');
    const held = QL.acquire(lockDir, { waitMs: 0, meta: { command: 'test' } });
    expect(held.ok).toBe(true);
    const was = process.env.QUEUE_LOCK_WAIT_MS;
    process.env.QUEUE_LOCK_WAIT_MS = '0';
    try {
      const g = fakeGit();
      runAutoPush({ root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false, io: { git: g.git, stops: open, external: () => ({ held: 0 }), surface: () => null } });
      // A write without the lock would have left a state; under the lock it waits (0 ms here) and writes nothing.
      expect(fs.existsSync(path.join(folder, AP.STATUS_FILE))).toBe(false);
    } finally {
      if (was === undefined) delete process.env.QUEUE_LOCK_WAIT_MS;
      else process.env.QUEUE_LOCK_WAIT_MS = was;
      QL.release(lockDir, held.me);
    }
    // The lock free again: the same run writes its state.
    runAutoPush({ root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false, io: { git: fakeGit().git, stops: open, external: () => ({ held: 0 }), surface: () => null } });
    expect(readStatus(folder)).toMatchObject({ status: 'ok', sha: HEAD });
  });

  it('the pulse never retries a held or surface block on its own, even when localStops reads clear (lifted)', () => {
    for (const reason of ['external-commits', 'external-unknown', 'git-surface']) {
      const d = pulseAutoPush({ mode: 'per-merge', state: { status: 'blocked', reason, sha: 'a', error: 'x' }, lifted: true });
      expect(d.retry, reason).toBe(false);
      expect(d.line, reason).toBeTruthy();
    }
  });

  // Review 18.12 H4: merge and the push hook refuse a commit that tracks a queue data file or a private path
  // (lib/queueShare.js denyReason); the background push read no such rule, so an orchestrator commit went out.
  it('H4: a commit that tracks a queue data file is never pushed: held with the denyReason line', () => {
    const calls: string[][] = [];
    const base = fakeGit();
    const git = (root: string, args: string[]) => {
      calls.push(args);
      if (args.includes('log') && args.includes('--name-only'))
        return { ok: true, out: 'src/a.js\0\nscripts/.queue/queue.json\0', err: '', timedOut: false };
      return base.git(root, args);
    };
    const folder = folderOf();
    const r = runAutoPush({
      root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false,
      io: { git, stops: open, external: () => ({ held: 0 }), surface: () => null },
    });
    expect(calls.some((c) => c[0] === 'push')).toBe(false);
    const log = calls.find((c) => c.includes('log'));
    expect(log).toContain(`${REMOTE}..${HEAD}`);
    expect(r.last).toMatchObject({ status: 'blocked', reason: SHARE });
    expect(r.last.error).toMatch(/scripts\/\.queue\/queue\.json/);
    const line = statusLineOf(readStatus(folder));
    expect(line).toMatch(/^Push: push per merge held: A commit tracks what must stay out of git/);
    expect(line).toMatch(/Nothing was pushed\.$/);
    // Not liftable: the pulse never retries it on its own.
    expect(pulseAutoPush({ mode: 'per-merge', state: readStatus(folder), lifted: true }).retry).toBe(false);
  });

  it('H4: a share check that cannot read the files, or throws, holds the push (fail closed)', () => {
    const unread = fakeGit();
    const git = (root: string, args: string[]) =>
      args.includes('log') ? { ok: false, out: '', err: 'fatal: bad range', timedOut: false } : unread.git(root, args);
    const a = run({ git });
    expect(a.last).toMatchObject({ status: 'blocked', reason: SHARE });
    expect(a.last.error).toMatch(/could not read the files/);
    const g = fakeGit();
    const b = run({ git: g.git, share: () => { throw new Error('boom'); } });
    expect(g.ran('push')).toBe(false);
    expect(b.last).toMatchObject({ status: 'blocked', reason: SHARE });
  });

  it('H4: with no remote branch, or nothing ahead, the share check is not asked and nothing is pushed', () => {
    const cases: [string, (args: string[]) => string | null, object][] = [
      ['no remote branch that git can read after the fetch', (args) => (args[0] === 'rev-parse' && args.some((x) => x.startsWith('refs/remotes/')) ? '' : null), { status: 'blocked', reason: 'remote-unknown' }],
      ['nothing ahead', (args) => (args[0] === 'rev-list' ? '0' : null), { status: 'ok', reason: 'nothing-to-push' }],
    ];
    for (const [name, answer, last] of cases) {
      const g = fakeGit();
      const git = (root: string, args: string[]) => {
        const out = answer(args);
        return out == null ? g.git(root, args) : { ok: out !== '', out, err: '', timedOut: false };
      };
      let asked = 0;
      const r = run({ git, share: () => { asked += 1; return null; } });
      expect(asked, name).toBe(0);
      expect(g.ran('push'), name).toBe(false);
      expect(r.last, name).toMatchObject(last);
    }
  });

  // Fix round 1 (reviewer-tests M1): shareDetail with share on, a shared file in the range and the cached visibility.
  describe('shareDetail: share on, the cached visibility and private paths', () => {
    const SHARED = { ...CFG, share: { queueData: true, include: ['queue.json'] } };
    const logOf = (out: string) => {
      const seen: string[][] = [];
      const git = (_root: string, args: string[]) => (seen.push(args), { ok: true, out, err: '', timedOut: false });
      return { git, seen };
    };
    const withCache = (visibility: string | null) => {
      const folder = folderOf();
      if (visibility)
        fs.writeFileSync(path.join(folder, 'repo-visibility.json'), JSON.stringify({ visibility, checkedAt: '2026-01-01T00:00:00.000Z' }));
      return folder;
    };
    const detail = (folder: string, cfg: object, out: string) =>
      shareDetail({ root: '/r', folder, cfg, from: REMOTE, to: HEAD, git: logOf(out).git });

    it('a shared file and a public or unknown repo is refused; a private repo is not', () => {
      const shared = 'scripts/.queue/queue.json\0';
      expect(detail(withCache('public'), SHARED, shared)).toMatch(/share is on/);
      expect(detail(withCache(null), SHARED, shared)).toMatch(/visibility is not known/);
      expect(detail(withCache('private'), SHARED, shared)).toBeNull();
      // Without the shared file in the range the visibility is not asked.
      expect(detail(withCache('public'), SHARED, 'src/a.js\0')).toBeNull();
      // A data folder file that is not in share.include is refused even in a private repo.
      expect(detail(withCache('private'), SHARED, 'scripts/.queue/plans.json\0')).toMatch(/not in share\.include/);
    });

    it('a file under a private path is refused, with share off', () => {
      const cfg = { ...CFG, privatePaths: ['secret/'] };
      expect(detail(withCache('private'), cfg, 'secret/keys.txt\0')).toMatch(/a private path \(privatePaths: secret\/keys\.txt\)/);
      expect(detail(withCache('private'), cfg, 'public/a.txt\0')).toBeNull();
    });

    it('reads every commit with merge diffs against the first parent (fix round 1, L1)', () => {
      const g = logOf('');
      shareDetail({ root: '/r', folder: folderOf(), cfg: CFG, from: REMOTE, to: HEAD, git: g.git });
      expect(g.seen[0]).toContain('--diff-merges=first-parent');
      expect(g.seen[0]).toContain(`${REMOTE}..${HEAD}`);
      expect(g.seen[0]).toContain('--diff-filter=ACMR');
    });
  });

  it('H4: a range with only ordinary files is pushed as before (shareDetail reads null)', () => {
    const g = fakeGit();
    const seen: unknown[] = [];
    const r = run({ git: g.git, share: (x: unknown) => { seen.push(x); return null; } });
    expect(seen).toMatchObject([{ root: '/repo', from: REMOTE, to: HEAD }]);
    expect(r.last).toMatchObject({ status: 'ok', sha: HEAD });
    expect(shareDetail({ root: '/r', folder: folderOf(), cfg: CFG, from: REMOTE, to: HEAD, git: () => ({ ok: true, out: 'src/a.js\0', err: '' }) })).toBeNull();
  });
});

describe('the storage register', () => {
  it('push-async.json is a public cache that skips when corrupt, and .pushLock is a lock apart from .mergeLock', () => {
    expect(F.family('push-async')).toMatchObject({ trust: 'public', file: AP.STATUS_FILE, kind: 'cache', onCorrupt: 'skip' });
    expect(F.classify('push-async.json', false)?.name).toBe('push-async');
    expect(F.classify(AP.LOCK_NAME, false)?.name).toBe('locks');
    expect(AP.LOCK_NAME).not.toBe('.mergeLock');
  });
});

describe('Settings: push.mode per-merge', () => {
  const row = R.SETTINGS.find((r: { key: string }) => r.key === 'push.mode');
  it('offers per-merge with its label, owner stays the default', () => {
    expect(row.choices).toEqual(['owner', 'threshold', 'per-merge']);
    expect(row.choiceLabels['per-merge']).toBe('Automatically after each merge');
    expect(SV.standardOf(row, { config: {} })).toBe('owner');
  });
  it('choosing per-merge opens the weaken warning like threshold', () => {
    expect(SV.needsConfirm(row, 'per-merge', { now: 'owner', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'per-merge', { now: 'threshold', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'threshold', { now: 'owner', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'owner', { now: 'per-merge', standard: 'owner' })).toBe(false);
    // Back from per-merge to a stricter mode never asks.
    expect(SV.needsConfirm(row, 'threshold', { now: 'per-merge', standard: 'owner' })).toBe(false);
    expect(SV.needsConfirm(row, 'owner', { now: 'threshold', standard: 'owner' })).toBe(false);
    expect(row.protects && row.whyNot && row.changes).toBeTruthy();
  });
  it('the warning has the production line only when the production branch is the base branch', () => {
    expect(SP.pushModeChanges({ productionBranch: 'main', baseBranch: 'main' })).toBe(`${row.changes} ${SP.PRODUCTION_LINE}`);
    expect(SP.pushModeChanges({ productionBranch: 'main' })).toContain(SP.PRODUCTION_LINE);
    expect(SP.pushModeChanges({ productionBranch: 'prod', baseBranch: 'main' })).toBe(row.changes);
    expect(SP.pushModeChanges({ productionBranch: null, baseBranch: 'main' })).toBe(row.changes);
    expect(SP.pushModeChanges()).toBe(row.changes);
    expect(SP.PRODUCTION_LINE).toMatch(/every merge then goes straight to production/);
    expect(SP.changesFor(row, { productionBranch: 'main', baseBranch: 'main' })).toContain(SP.PRODUCTION_LINE);
    const other = R.SETTINGS.find((r: { key: string }) => r.key === 'push.chatWord');
    expect(SP.changesFor(other, { productionBranch: 'main', baseBranch: 'main' })).toBe(other.changes);
  });
});
