// =============================================================
// backup.test.ts: what `ravenseat backup` copies, when it runs and who may start it (lib/backup.js).
//
// Why: the backup leaves this machine by itself, so three things must hold without anyone looking: only files the
// storage register marks `offsite` go in, a key in them is masked in the copy, and only the session that leads the
// queue starts it. No test here runs git, asks a host or starts a process: git, the host answers and spawn are injected.
// The whole way to a real repo is in __tests__/backupFlow.test.ts.
// =============================================================
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const B = require('../../../../plugin/scripts/orchestrator/lib/backup.js');
const F = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
const ST = require('../../../../plugin/scripts/orchestrator/lib/issueStore.js');
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
const WG = require('../../../../plugin/scripts/orchestrator/lib/writeGuard.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-27T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

/** A project folder with a data folder in it, and a .git folder so the tree is a main tree. */
function place(files: Record<string, string> = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bk-')));
  temporary.push(root);
  const folder = path.join(root, 'scripts', '.queue');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  const put = (rel: string, text: string) => {
    const file = path.join(folder, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  for (const [rel, text] of Object.entries({ 'queue.json': '{"tasks":[]}', ...files })) put(rel, text);
  const choice = (o: object = {}) => put(B.CHOICE_FILE, JSON.stringify({ on: true, remote: path.join(root, '..', 'elsewhere.git'), everyHours: 6, project: 'p', machine: 'm', confirmedHost: null, issuesToo: true, ...o }));
  const state = (o: object) => put(B.STATE_FILE, JSON.stringify(o));
  const said = () => JSON.parse(fs.readFileSync(path.join(folder, B.STATE_FILE), 'utf8'));
  return { root, folder, put, choice, state, said };
}

/** startDue with the starts counted, and no variable of the test run's own environment. */
function starts(p: ReturnType<typeof place>, o: Any = {}) {
  const calls: Any[] = [];
  const spawn = (exe: string, args: string[], opts: Any) => {
    calls.push({ exe, args, opts });
    return { on() {}, unref() {} };
  };
  const spawnSync = (exe: string, args: string[], opts: Any) => {
    calls.push({ exe, args, opts, sync: true });
    return { status: 0 };
  };
  const r = B.startDue({ root: p.root, folder: p.folder, cwd: p.root, env: {}, now: T0, spawn, spawnSync, again: true, ...o });
  return { calls, r };
}

describe('acceptance 5: only marked files go in', () => {
  it('the register: the mark is off by default and stands on exactly the families of the plan', () => {
    const marked = F.all().filter((f: Any) => f.offsite).map((f: Any) => f.name).sort();
    expect(marked).toEqual([
      'archive-months', 'direction-approved', 'findings', 'follow', 'follow-reports', 'gh-write-ledger', 'handover', 'handover-archive', 'handover-json', 'id-reservations',
      'issues', 'ledger', 'missions', 'owner-log', 'plans', 'queue', 'queue-archive', 'secret-scan-ignore', 'suggestions',
    ]);
  });

  it('the board key, the time log, secrets-backup, a .prev copy, a temp file and an unmarked new file stay out', () => {
    const p = place({
      'board.key': 'k', 'times.jsonl': '{}\n', 'secrets-backup/settings.json': '{}', 'plans.json': '{}', 'plans.json.prev': '{}',
      'queue.json.123.tmp': '{}', 'brand-new.json': '{}', 'mission/A.md': 'a', 'mission/deep/B.md': 'b', 'mission/A.md.44.ab12.tmp': 'x',
      'queue-archive/2026-11.json': '{}', 'queue-archive/2026-11.json.prev': '{}', 'findings.jsonl': '', 'findings-2026-11.jsonl': '', 'findings.jsonl.x.idx': '',
      'backup-repo/projects/p/m/manifest.json': '{}', 'gate-logs/a.log': 'x',
      // The default scratchpad lies in the missions folder: copies of the code and gate logs. And key files someone put there.
      'mission/tracks/rev-A/files/a.js': 'x', 'mission/tracks/gates-receive-A.log': 'x', 'mission/.env': 'A=b', 'mission/deep/board.key': 'k', 'follow/x.pem': 'k',
    });
    p.choice();
    p.state({});
    const names = B.dataFiles(p.folder).map((f: Any) => f.to);
    expect(names[0]).toBe('data/queue.json'); // before the archive, so a task on its way there is in one of them
    expect([...names].sort()).toEqual([
      'data/findings-2026-11.jsonl', 'data/findings.jsonl', 'data/mission/A.md', 'data/mission/deep/B.md', 'data/plans.json',
      'data/queue-archive/2026-11.json', 'data/queue.json',
    ]);
  });

  it('documents the plan register names: only text inside the project, never the data folder, a private path or a key file', () => {
    const p = place({
      'plans.json': JSON.stringify({
        entries: [
          { id: 'A', sources: [{ path: 'plans/a.md' }, { path: 'Vault/b.md' }, { path: '.env' }, { path: 'scripts/.queue/handover.md' }, { path: '../x.md' }, { path: 'gone.md' }] },
          { id: 'B', sources: [{ path: 'plans/a.md' }, null, { path: 7 }] },
          { id: 'C' },
        ],
      }),
      'handover.md': 'h',
    });
    for (const f of ['plans/a.md', 'Vault/b.md', '.env']) {
      fs.mkdirSync(path.dirname(path.join(p.root, f)), { recursive: true });
      fs.writeFileSync(path.join(p.root, f), 'x');
    }
    const docs = B.namedDocs({ folder: p.folder, root: p.root, cfg: { privatePaths: ['vault/'] } });
    expect(docs.map((d: Any) => d.to)).toEqual(['project/plans/a.md']);
  });

  it('a plan document that is a link, or lies in a linked folder, brings no other file in; the same file under its own name does', () => {
    const p = place({ 'plans.json': JSON.stringify({ entries: [{ id: 'A', sources: [{ path: 'docs/notes.txt' }, { path: 'spec.md' }, { path: 'PLANS/a.md' }] }] }) });
    for (const [f, text] of Object.entries({ 'own/notes.txt': 'x', 'api/.env': 'A=b', 'PLANS/a.md': 'x' })) {
      fs.mkdirSync(path.dirname(path.join(p.root, f)), { recursive: true });
      fs.writeFileSync(path.join(p.root, f), text);
    }
    fs.symlinkSync(path.join(p.root, 'own'), path.join(p.root, 'docs'), 'junction');
    try {
      fs.symlinkSync(path.join(p.root, 'api', '.env'), path.join(p.root, 'spec.md'), 'file');
    } catch (e: Any) {
      if (e.code !== 'EPERM') throw e; // Windows without the right to make file links: the linked folder is still tested
    }
    expect(B.namedDocs({ folder: p.folder, root: p.root }).map((d: Any) => d.to)).toEqual(['project/PLANS/a.md']);
  });
});

describe('a key in a file is masked in the copy (failure path: a key in a mission)', () => {
  const token = `ghp_${'a1B2'.repeat(9)}`;
  it('a provider key in a mission is masked, and the original text is not touched', () => {
    const text = `Use ${token} here\n`;
    const r = B.maskFile('A.md', text);
    expect(r.text).toBe('Use [REDACTED:github-token] here\n');
    expect(r.count).toBe(1);
    expect(text).toContain(token);
  });

  it('a key in the text of an issue is masked in the copy; the marks, the hashes and the posted reports come through as they are', () => {
    const [sha, hash, salt] = ['c4'.repeat(20), 'd5'.repeat(32), 'e6'.repeat(16)];
    const item = {
      source: 'github', key: '12', title: `It fails with ${token}`, labels: ['token: wrong'], open: true, state: 'dismissed',
      check: { at: iso(T0), commit: sha, readAll: true, textHash: hash, type: 'bug', severity: 'low', suspicious: false, status: 'real', places: ['src/token.js:3'], summary: `The log has ${token}`, task: '' },
    };
    const p = place({
      'issues/issue-store.json': JSON.stringify({ version: 1, sources: { github: { repo: 'acme/tool' } }, items: { 'github:12': item } }),
      'issues/acme-tool-12.md': `Their log: ${token}\n`,
      'issue-reports.json': JSON.stringify({ reported: { [`FIX-TOKEN-1@${sha}`]: { target: 'acme/tool#12' } } }),
      'secret-scan-ignore.json': JSON.stringify({ version: 1, salt, ignored: [{ hash: hash.slice(0, 16), at: iso(T0) }] }),
    });
    const copy = Object.fromEntries(B.dataFiles(p.folder).map((f: Any) => [f.to, B.maskFile(f.to, fs.readFileSync(f.from, 'utf8')).text]));
    expect(Object.keys(copy).sort()).toEqual(['data/issue-reports.json', 'data/issues/acme-tool-12.md', 'data/issues/issue-store.json', 'data/queue.json', 'data/secret-scan-ignore.json']);
    expect(JSON.stringify(copy)).not.toContain(token);
    const back = ST.parseStore(copy['data/issues/issue-store.json']).items['github:12'];
    expect(back).toMatchObject({ state: 'dismissed', labels: ['token: wrong'], check: { commit: sha, textHash: hash, status: 'real', places: ['src/token.js:3'] } });
    expect(back.title).toMatch(/^It fails with /);
    for (const f of ['issue-reports.json', 'secret-scan-ignore.json']) expect(copy[`data/${f}`], f).toBe(fs.readFileSync(path.join(p.folder, f), 'utf8'));
  });

  it('JSON still parses, also when the key stands in a name, an escape or next to its field name', () => {
    const plain = `v4lue${'q7'.repeat(8)}`;
    const text = JSON.stringify({ tasks: [{ mission: `a\n"${token}"` }], password: plain, [token]: 1, keep: 'as it is', n: 3 }).replace('ghp_', '\\u0067hp_');
    const r = B.maskFile('queue.json', text);
    const out = JSON.parse(r.text);
    expect(r.text).not.toContain(token);
    expect(r.text).not.toContain(plain);
    expect(out.tasks[0].mission).toBe('a\n"[REDACTED:github-token]"');
    expect(out.keep).toBe('as it is');
    expect(out.n).toBe(3);
    expect(r.count).toBe(3);
  });

  it('a password in an address is masked in a mission, in a long line and in a JSON Lines row; a row that does not parse too', () => {
    const uri = `postgres://app:${'s3cr'}${'etpw9'}@db.example.org/x`;
    for (const [name, text] of [['A.md', uri], ['B.md', `${'word '.repeat(1500)}${uri}`], ['findings.jsonl', `${JSON.stringify({ t: uri })}\n{"broken": "${uri}\n`]]) {
      const r = B.maskFile(name, text);
      expect(r.text, name).not.toContain('s3cretpw9');
      expect(r.text, name).toContain('postgres://app:[REDACTED:uri-credentials]@db.example.org/x');
    }
  });

  it('every value on a line is masked: a second address, a named value after an address, one at a window\'s edge, one over 512 characters', () => {
    const [p1, p2, named] = ['s3cr' + 'etpw9', 'an0th' + 'erpw7', `v4lue${'q7'.repeat(8)}`];
    const two = `postgres://app:${p1}@db.example.org/x then mysql://app:${p2}@db.example.org/y and token=${named} end`;
    for (const text of [two, `${'word '.repeat(900)}${two}`]) {
      const r = B.maskFile('A.md', text);
      for (const v of [p1, p2, named]) expect(r.text).not.toContain(v);
      expect(r.text).toMatch(/ end$/);
      expect(r.count).toBe(3);
    }
    for (let n = 3870; n < 3920; n += 1) expect(B.maskFile('A.md', `${'w'.repeat(n)} access_key: ${named} ${'word '.repeat(400)}`).text, String(n)).not.toContain(named);
    expect(B.maskFile('A.md', `access_key: ${'aB3d'.repeat(300)} end`).text).toBe('access_key: [REDACTED:generic-secret] end');
  });

  it('a private key with no END line goes with its body', () => {
    const body = 'MIIEvQ'.repeat(10);
    const text = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
    expect(B.maskFile('A.md', `${text}\n${body}\n${body}\n\nNext line`).text).toBe('[REDACTED:private-key]\n\nNext line');
  });

  it('the board key and the other keys of the data folder are masked wherever they stand; an older board key in a link too', () => {
    const board = `b0ardKey_${'x7'.repeat(12)}`;
    const p = place({ 'board.key': `${board}\n`, 'owner-mark.key': 'c'.repeat(64) });
    const keys = B.ownKeys(p.folder);
    expect([...keys].sort()).toEqual([board, 'c'.repeat(64)].sort());
    const r = B.maskFile('handover.json', JSON.stringify({ note: `open ${board}`, [board]: 1, list: [`x ${'c'.repeat(64)}`] }), keys);
    expect(r.text).not.toContain(board);
    expect(r.text).not.toContain('c'.repeat(64));
    expect(JSON.parse(r.text).note).toBe('open [REDACTED:ravenseat-key]');
    expect(B.maskFile('A.md', `http://127.0.0.1:2077/#key=${'o1D'.repeat(10)}&view=flat`).text).toBe('http://127.0.0.1:2077/#key=[REDACTED:board-key]&view=flat');
  });

  it('a UTF-16 file is read as text; bytes that are no text are not read at all', () => {
    const d = B.decode(Buffer.from(`\ufeffUse ${token}`, 'utf16le'));
    expect(d.text).toBe(`Use ${token}`);
    expect(d.encode('x')).toEqual(Buffer.from('\ufeffx', 'utf16le'));
    for (const raw of [Buffer.from('ab\0c'), Buffer.from(`Use ${token}`, 'utf16le')]) expect(B.decode(raw)).toBeNull();
    const odd = Buffer.from([0x61, 0xe6, 0x62]);
    expect(B.decode(odd).encode(B.decode(odd).text)).toEqual(odd);
  });

  it('a file with no key is copied to the letter', () => {
    const text = '{\n   "tasks": [ {"id":"A"} ]\n}\n';
    expect(B.maskFile('queue.json', text)).toEqual({ text, count: 0 });
  });
});

describe('when it runs (acceptance 7: nothing runs while off)', () => {
  const on = { on: true, everyHours: 6 };
  it('off, no choice and an unreadable choice are never due', () => {
    for (const c of [null, { on: false, everyHours: 6 }, { everyHours: 6 }]) expect(B.isDue(c, {}, T0)).toBe(false);
    const p = place();
    expect(starts(p)).toMatchObject({ calls: [], r: { started: false, reason: 'off' } });
    p.put(B.CHOICE_FILE, '{ not json');
    expect(starts(p)).toMatchObject({ calls: [], r: { reason: 'off' } });
    p.choice({ on: false });
    expect(starts(p).calls).toEqual([]);
  });

  it('on: due at once, then after the interval', () => {
    expect(B.isDue(on, {}, T0)).toBe(true);
    expect(B.isDue(on, { lastTry: iso(T0 - 5 * HOUR), failures: 0 }, T0)).toBe(false);
    expect(B.isDue(on, { lastTry: iso(T0 - 6 * HOUR), failures: 0 }, T0)).toBe(true);
    // The clock was moved back: a saved time in the future does not stop the backup.
    expect(B.isDue(on, { lastTry: iso(T0 + 40 * HOUR), failures: 0 }, T0)).toBe(true);
  });

  it('a failed try is tried again after 30 min, then longer gaps, at most the interval', () => {
    const gap = (failures: number) => Date.parse(B.nextTry(on, { lastTry: iso(T0), failures })) - T0;
    expect([1, 2, 3, 4, 5, 60].map((n) => gap(n) / 60_000)).toEqual([30, 60, 120, 240, 360, 360]);
  });

  it('due with no marked file changed since the last one: nothing starts; one changed file: one hidden start', () => {
    const p = place({ 'times.jsonl': 'x' });
    p.choice();
    p.state({ lastTry: iso(T0 - 7 * HOUR), lastSuccess: iso(T0 - 7 * HOUR), failures: 0 });
    const old = new Date(T0 - 8 * HOUR);
    for (const f of ['queue.json', B.CHOICE_FILE]) fs.utimesSync(path.join(p.folder, f), old, old);
    expect(starts(p).r).toEqual({ started: false, reason: 'unchanged' });
    fs.utimesSync(path.join(p.folder, 'times.jsonl'), new Date(T0), new Date(T0));
    expect(starts(p).r.reason).toBe('unchanged');
    fs.utimesSync(path.join(p.folder, 'queue.json'), new Date(T0 - HOUR), new Date(T0 - HOUR));
    const { calls, r } = starts(p);
    expect(r.started).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].opts).toMatchObject({ windowsHide: true, detached: true, stdio: 'ignore' });
    expect(calls[0].args[1]).toBe('run');
  });

  it('one process starts at most one, until its try is saved or five minutes are gone', () => {
    const p = place();
    p.choice();
    expect(starts(p, { again: false }).r.started).toBe(true);
    expect(starts(p, { again: false, now: T0 + 60_000 }).r).toEqual({ started: false, reason: 'started' });
    expect(starts(p, { again: false, now: T0 + 6 * 60_000 }).r.started).toBe(true);
  });
});

describe('acceptance 8: a track worktree, a helper run and a hook never start one', () => {
  it('a hook, a helper run and a builder start nothing', () => {
    const p = place();
    p.choice();
    for (const [env, reason] of [[{ QUEUE_HOOK: '1' }, 'hook'], [{ RAVENSEAT_HELPER_RUN: '1' }, 'helper'], [{ RAVENSEAT_TASK_ID: 'A-1' }, 'task']] as [object, string][])
      expect(starts(p, { env })).toEqual({ calls: [], r: { started: false, reason } });
    expect(starts(p).calls).toHaveLength(1);
  });

  it('the push guard refuses every backup command to a queue agent, and the write guard its files', () => {
    const agent = { branch: 'queue/A', baseBranch: 'main', environment: null, agentType: 'track' };
    for (const c of ['backup on D:/x --yes', 'backup now', 'backup off', 'backup restore D:/x']) {
      expect(PG.assess(['ravenseat', c].join(' '), { ...agent, agentGuard: { queueRules: false } })?.decision, c).toBe('deny');
      expect(PG.assess(`ravenseat ${c}`, agent)?.decision, c).toBe('deny');
      expect(PG.assess(`ravenseat ${c}`, { ...agent, agentType: null }), c).toBeNull();
    }
    const folder = path.join(os.tmpdir(), 'bk-guard', '.queue');
    for (const f of ['backup.json', 'backup.json.12.tmp', 'backup-state.json', 'backup-repo/.git/config'])
      expect(WG.assessWrite({ agentType: 'track', filePath: path.join(folder, f), folder, guardedTypes: ['track'] }), f).not.toBeNull();
  });

  it('a linked worktree starts nothing', () => {
    const p = place();
    p.choice();
    const wt = path.join(p.root, '.claude', 'worktrees', 'agent-1');
    fs.mkdirSync(path.join(p.root, '.git', 'worktrees', 'agent-1'), { recursive: true });
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(path.join(p.root, '.git', 'worktrees', 'agent-1', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(p.root, '.git', 'worktrees', 'agent-1')}\n`);
    expect(starts(p, { cwd: wt })).toEqual({ calls: [], r: { started: false, reason: 'worktree' } });
  });
});

describe('acceptance 3: a host that ends all a command started', () => {
  const ends = { endsWithCommand: () => true };
  it('only wait carries it, as its own child; other commands start nothing', () => {
    const p = place();
    p.choice();
    expect(starts(p, ends).r).toEqual({ started: false, reason: 'host' });
    const { calls } = starts(p, { ...ends, carrier: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].opts.detached).toBe(false);
    expect(calls[0].sync).toBeUndefined();
  });

  it('pulse-check runs it itself, at most 60 s, when two whole intervals have passed without one', () => {
    const p = place();
    p.choice();
    p.state({ lastTry: iso(T0 - 11 * HOUR), lastSuccess: iso(T0 - 11 * HOUR), failures: 0 });
    expect(starts(p, { ...ends, inline: true }).r).toEqual({ started: false, reason: 'host' });
    p.state({ lastTry: iso(T0 - 12 * HOUR), lastSuccess: iso(T0 - 12 * HOUR), failures: 0 });
    const { calls } = starts(p, { ...ends, inline: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].sync).toBe(true);
    expect(calls[0].opts.timeout).toBe(60_000);
    expect(JSON.parse(calls[0].args[2]).limitMs).toBeLessThan(60_000);
  });
});

describe('the address', () => {
  it('refuses what git could read as an option, a program, a login or an open line', () => {
    for (const a of ['', '--upload-pack=x', 'ext::sh -c x', 'https://me:pw@example.org/x.git', 'http://example.org/x', 'git://example.org/x', 'a\nb', 'https://www.github.com/a', 'ssh://git@ssh.github.com:443/a/b.git'])
      expect(B.addressProblem(a), a).toBeTruthy();
    for (const a of ['https://github.com/a/b.git', 'git@github.com:a/b.git', 'git@git.example.org:a/b.git', 'D:/backup/q.git', '/srv/q.git', '\\\\nas\\q.git'])
      expect(B.addressProblem(a), a).toBeNull();
  });

  it('a file:// address that names no path is answered with a reason, never an error; so is a project remote of that kind', () => {
    const bad = ['file:///C:/a%2Fb.git', 'file:///C:/a%zz.git', 'file:///C:/a%00b.git', 'file://['];
    for (const a of bad) expect(B.addressProblem(a), a).toMatch(/file:\/\/ address/);
    expect(B.addressProblem(pathToFileURL(path.join(os.tmpdir(), 'q.git')).href)).toBeNull();
    const p = place();
    expect(B.targetProblem(path.join(p.root, '..', 'other.git'), { root: p.root, folder: p.folder, remotes: bad })).toBeNull();
  });

  it('acceptance 6: the project folder, a folder in it or above it, and a project remote in any form are refused', () => {
    const p = place();
    const remotes = ['git@github.com:Acme/Tool.git', '../beside.git', 'https://git.example.org/a/b'];
    const bad = [p.root, path.join(p.root, 'x.git'), path.dirname(p.root), 'https://github.com/acme/tool', 'ssh://git@github.com/acme/tool.git', path.join(p.root, '..', 'beside.git'), 'git@git.example.org:a/b.git'];
    for (const a of bad) expect(B.targetProblem(a, { root: p.root, folder: p.folder, remotes }), a).toBeTruthy();
    for (const a of ['https://github.com/acme/tool-backup', path.join(p.root, '..', 'other.git')]) expect(B.targetProblem(a, { root: p.root, folder: p.folder, remotes }), a).toBeNull();
  });
});

describe('the names in the repo', () => {
  const man = (project: string, machine: string, projectId: string | null, placeId: string) => ({ project, machine, projectId, place: placeId });
  it('its own folder is found again by the first commit; another project or place with the same names is never written over', () => {
    const ask = (manifests: object[], o: object = {}) => B.chooseNames({ manifests, project: 'My App', machine: 'PC 1', projectId: 'c1', place: 'x', ...o });
    expect(ask([])).toEqual({ project: 'my-app', machine: 'pc-1' });
    expect(ask([man('my-app', 'pc-1', 'c1', 'x')])).toEqual({ project: 'my-app', machine: 'pc-1' });
    expect(ask([man('old-name', 'laptop', 'c1', 'y')])).toEqual({ project: 'old-name', machine: 'pc-1' });
    expect(ask([man('my-app', 'pc-1', 'c2', 'z')])).toEqual({ project: 'my-app-2', machine: 'pc-1' });
    expect(ask([man('my-app', 'pc-1', 'c1', 'y')])).toEqual({ project: 'my-app', machine: 'pc-1-2' });
    expect(ask([], { project: '..', machine: 'æ/../' })).toEqual({ project: 'project', machine: 'machine' });
  });
});

describe('failure path: a public repo', () => {
  /** git as an empty remote answers it, with the calls kept. */
  const fakeGit = (calls: string[][]) => async (args: string[]) => {
    calls.push(args);
    const has = (w: string) => args.includes(w);
    if (has('write-tree') || has('commit-tree')) return { code: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
    if (has('count-objects')) return { code: 0, stdout: 'size: 1\nsize-pack: 1\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const run = (p: ReturnType<typeof place>, body: object, calls: string[][]) =>
    B.runBackup({ folder: p.folder, root: p.root, cfg: {}, configFile: null, now: () => T0, git: fakeGit(calls), host: { gh: () => { throw new Error('no gh'); }, fetchJson: async () => body } });

  it('nothing is uploaded, and it is said once', async () => {
    const p = place();
    p.choice({ remote: 'https://github.com/acme/backup.git' });
    const calls: string[][] = [];
    const r = await run(p, { status: 200, body: { private: false } }, calls);
    expect(r).toMatchObject({ result: 'failed', failure: { kind: 'public' } });
    expect(calls.some((c) => c.includes('push'))).toBe(false);
    expect(B.notice({ folder: p.folder, cli: 'ravenseat' })).toHaveLength(1);
    expect(B.notice({ folder: p.folder, cli: 'ravenseat' })).toEqual([]);
    await run(p, { status: 200, body: { private: false } }, calls);
    expect(B.notice({ folder: p.folder, cli: 'ravenseat' })).toEqual([]);
    expect(p.said().failures).toBe(1); // the second try was not due
  });

  it('acceptance 6: a private repo gets it, over no address but the one in backup.json', async () => {
    const p = place();
    p.choice({ remote: 'https://github.com/acme/backup.git' });
    const calls: string[][] = [];
    expect(await run(p, { status: 404, body: {} }, calls)).toMatchObject({ result: 'saved' });
    const push = calls.filter((c) => c.includes('push'));
    expect(push).toHaveLength(1);
    expect(push[0]).toContain('https://github.com/acme/backup.git');
    expect(push[0].some((x) => /^(-f|--force.*|\+.*)$/.test(x))).toBe(false);
  });

  it('a host that cannot be asked is a failed try, and another host waits for the owner\'s one confirmation', async () => {
    const p = place();
    p.choice({ remote: 'https://github.com/acme/backup.git' });
    const calls: string[][] = [];
    expect(await run(p, { status: 403, body: {} }, calls)).toMatchObject({ result: 'failed', failure: { kind: 'network' } });
    const q = place();
    q.choice({ remote: 'https://git.example.org/a/b.git' });
    expect(await run(q, {}, calls)).toMatchObject({ result: 'failed', failure: { kind: 'unconfirmed' } });
    expect(calls.some((c) => c.includes('push'))).toBe(false);
    q.choice({ remote: 'https://git.example.org/a/b.git', confirmedHost: 'git.example.org' });
    q.state({});
    expect(await run(q, {}, calls)).toMatchObject({ result: 'saved' });
  });
});

describe('failure path: a push the repo does not take, and a file another program holds', () => {
  const on = { on: true, everyHours: 6 };
  /** One backup whose every push gets this answer from git. */
  const pushed = async (stderr: string) => {
    const p = place();
    p.choice({ remote: 'https://github.com/acme/backup.git' });
    let pushes = 0;
    const git = async (args: string[]) => {
      if (args.includes('init')) {
        fs.mkdirSync(path.join(p.folder, B.CLONE_DIR, '.git', 'objects'), { recursive: true });
        fs.writeFileSync(path.join(p.folder, B.CLONE_DIR, '.git', 'HEAD'), '');
      }
      if (args.includes('push')) {
        pushes += 1;
        return { code: 1, stdout: '', stderr };
      }
      return { code: 0, stdout: args.includes('write-tree') || args.includes('commit-tree') ? 'a'.repeat(40) : '', stderr: '' };
    };
    const r = await B.runBackup({ folder: p.folder, root: p.root, cfg: {}, now: () => T0, git, host: { gh: () => { throw new Error('no gh'); }, fetchJson: async () => ({ status: 404, body: {} }) } });
    return { r, pushes };
  };
  const refs = 'abc -> main';

  it('a refusal by the host is sent once and shown in its own words, also when they sound like a race', async () => {
    const rule = `remote: error: GH006: Protected branch update failed for refs/heads/main.\nremote: fetch first is no help here\n ! [remote rejected] ${refs} (protected branch hook declined)\nerror: failed to push some refs`;
    const { r, pushes } = await pushed(rule);
    expect(r).toMatchObject({ result: 'failed', failure: { kind: 'refused' } });
    expect(r.failure.text).toMatch(/GH006.*protected branch hook declined/);
    expect(pushes).toBe(1);
    const hook = await pushed(` ! [remote rejected] ${refs} (pre-receive hook declined)`);
    expect(hook.r.failure).toMatchObject({ kind: 'refused', text: expect.stringContaining('pre-receive hook declined') });
    expect(hook.pushes).toBe(1);
  });

  it('only a true race is tried again, three times at most; an error on the host waits for the next try', async () => {
    for (const race of [`! [rejected] ${refs} (fetch first)`, `! [rejected] ${refs} (non-fast-forward)`, `! [remote rejected] ${refs} (cannot lock ref 'refs/heads/main': is at b but expected a)`, `! [remote rejected] ${refs} (incorrect old value provided)`]) {
      const { r, pushes } = await pushed(race);
      expect(r.failure.kind, race).toBe('busy');
      expect(pushes, race).toBe(3);
    }
    const { r, pushes } = await pushed(`! [remote rejected] ${refs} (Internal Server Error)`);
    expect(r.failure).toMatchObject({ kind: 'git', text: expect.stringContaining('Internal Server Error') });
    expect(pushes).toBe(1);
  });

  it('a file that could not be read: tried again after 30 min, then longer gaps, though nothing has changed', () => {
    const gap = (unread: number) => (Date.parse(B.nextTry(on, { lastTry: iso(T0), failures: 0, unread })) - T0) / 60_000;
    expect([0, 1, 2, 5].map(gap)).toEqual([360, 30, 60, 360]);
    const p = place();
    p.choice();
    const old = new Date(T0 - 8 * HOUR);
    for (const f of ['queue.json', B.CHOICE_FILE]) fs.utimesSync(path.join(p.folder, f), old, old);
    const at = { lastTry: iso(T0 - HOUR), lastSuccess: iso(T0 - HOUR), failures: 0 };
    p.state({ ...at, unread: 1 });
    expect(starts(p).r).toEqual({ started: true });
    p.state({ ...at, unread: 0 });
    expect(starts(p).r).toEqual({ started: false, reason: 'not-due' });
  });
});

describe('failure path: the repo cannot be read', () => {
  /** One backup whose every fetch fails with this text: how often the clone was made, and what the run said. */
  const fetched = async (stderr: string) => {
    const p = place();
    p.choice({ remote: 'https://github.com/acme/backup.git' });
    let made = 0;
    const git = async (args: string[]) => {
      if (args.includes('init')) {
        made += 1;
        fs.mkdirSync(path.join(p.folder, B.CLONE_DIR, '.git', 'objects'), { recursive: true });
        fs.writeFileSync(path.join(p.folder, B.CLONE_DIR, '.git', 'HEAD'), '');
      }
      if (args.includes('ls-remote')) return { code: 0, stdout: `ref: refs/heads/main\tHEAD\n${'b'.repeat(40)}\trefs/heads/main\n`, stderr: '' };
      if (args.includes('fetch')) return { code: 128, stdout: '', stderr };
      return { code: args.includes('cat-file') ? 1 : 0, stdout: '', stderr: '' };
    };
    const r = await B.runBackup({ folder: p.folder, root: p.root, cfg: {}, now: () => T0, git });
    return { made, kind: r.failure?.kind };
  };

  it('a passing network fault keeps the clone; it is made again, once, only when git says the clone is bad', async () => {
    for (const passing of [
      "fatal: unable to access 'https://github.com/acme/backup.git/': Could not resolve host: github.com",
      'error: RPC failed; curl 56 Recv failure: Connection was reset\nfatal: early EOF\nfatal: fetch-pack: invalid index-pack output',
      'ssh: connect to host github.com port 22: Connection refused\nfatal: Could not read from remote repository.',
      'remote: fatal: bad object HEAD\nfatal: the remote end hung up unexpectedly',
    ])
      expect((await fetched(passing)).made, passing).toBe(1);
    // As git 2.x says it of a clone damaged by hand; the last one is what a killed run leaves.
    for (const damaged of [
      'fatal: bad object refs/remotes/backup/main',
      'fatal: loose object 0abe94a8e30d75a8556623d9e75063d5f80e49c3 (stored in x) is corrupt',
      "fatal: not a git repository: 'C:/network/backup-repo/.git'",
      'fatal: bad shallow line: noise',
      'fatal: unexpected line in x/.git/packed-refs: noise',
      "error: cannot lock ref 'refs/remotes/backup/main': Unable to create 'x/main.lock': File exists.",
    ])
      expect((await fetched(damaged)).made, damaged).toBe(2);
  });
});

describe('failure path: the private paths are not known', () => {
  it('a config that cannot be read, or a private path that cannot be used, is a failed try before git is called', async () => {
    const broken = Object.defineProperty({}, 'configError', { value: { file: 'queue.config.json', message: 'Unexpected token s3cret', line: 3, column: 1 }, enumerable: false });
    for (const cfg of [broken, { privatePaths: 'vault/' }, { privatePaths: ['vault/*'] }]) {
      const p = place();
      p.choice({ remote: 'https://github.com/acme/backup.git' });
      const calls: string[][] = [];
      const git = async (args: string[]) => {
        calls.push(args);
        return { code: 0, stdout: 'a'.repeat(40), stderr: '' };
      };
      const r = await B.runBackup({ folder: p.folder, root: p.root, cfg, now: () => T0, git, host: { gh: () => null, fetchJson: async () => ({ status: 404 }) } });
      expect(r).toMatchObject({ result: 'failed', failures: 1, failure: { kind: 'config' } });
      expect(r.failure.text).not.toContain('s3cret');
      expect(calls).toEqual([]);
    }
  });
});

describe('the time limit of a git call', () => {
  it.each([
    ['still runs: it is ended', { exitCode: null, signalCode: null }, [4242]],
    ['has exited while something holds its output: nothing is ended, its number can be another program\'s', { exitCode: 0, signalCode: null }, []],
    ['was ended by a signal: nothing is ended', { exitCode: null, signalCode: 'SIGTERM' }, []],
  ])('a git that %s', async (_what, state, ended) => {
    const child = Object.assign(new EventEmitter(), { pid: 4242, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), ...state });
    const killed: number[] = [];
    const r = await B.runGit(['status'], { timeoutMs: 5, spawn: () => child, kill: (pid: number) => killed.push(pid) });
    expect(killed).toEqual(ended);
    expect(r).toMatchObject({ code: 128, timedOut: true });
    expect(child.stdout.destroyed).toBe(true); // what holds the output does not keep the backup waiting
  });
});

describe('git that cannot answer about the project', () => {
  it('no remotes read or no ignored files read is a failed try, and nothing is sent', async () => {
    for (const cannot of ['remote', 'check-ignore']) {
      const p = place({ 'plans.json': JSON.stringify({ entries: [{ id: 'A', sources: [{ path: 'plans/a.md' }] }] }) });
      p.choice({ remote: 'https://github.com/acme/backup.git' });
      fs.mkdirSync(path.join(p.root, 'plans'));
      fs.writeFileSync(path.join(p.root, 'plans', 'a.md'), 'x');
      const calls: string[][] = [];
      const git = async (args: string[]) => {
        calls.push(args);
        return args.includes(cannot) ? { code: 128, stdout: '', stderr: 'fatal: bad config' } : { code: 0, stdout: '', stderr: '' };
      };
      const r = await B.runBackup({ folder: p.folder, root: p.root, cfg: {}, now: () => T0, git, host: { gh: () => null, fetchJson: async () => ({ status: 404 }) } });
      expect(r, cannot).toMatchObject({ result: 'failed', failure: { kind: 'git' } });
      expect(calls.some((c) => c.includes('push')), cannot).toBe(false);
    }
  });
});

describe('what it says', () => {
  it('a backup turned on before the issues went in: says once what it now also includes; one turned on since says nothing', () => {
    const p = place();
    const say = () => B.notice({ folder: p.folder, cli: 'ravenseat' });
    p.choice({ issuesToo: undefined, on: false });
    expect(say()).toEqual([]);
    p.choice({ issuesToo: undefined });
    const lines = say();
    expect(lines).toHaveLength(1);
    for (const word of [/now also/, /issues/, /posted to GitHub/, /direction/, /secret scan/, /salt/]) expect(lines[0]).toMatch(word);
    expect(say()).toEqual([]);
    p.state({});
    p.choice();
    expect(say()).toEqual([]);
  });

  it('a new kind of failure once, a large repo once, files left out once', () => {
    const p = place();
    p.choice();
    const say = (o: object) => {
      p.state({ ...(fs.existsSync(path.join(p.folder, B.STATE_FILE)) ? p.said() : {}), ...o });
      return B.notice({ folder: p.folder, cli: 'ravenseat' }).length;
    };
    expect(say({ failure: { kind: 'disk', text: 'x' } })).toBe(1);
    expect(say({ failure: { kind: 'disk', text: 'y' } })).toBe(0);
    expect(say({ failure: { kind: 'network', text: 'x' } })).toBe(1);
    expect(say({ failure: null, sizeBytes: 2 ** 30 + 1 })).toBe(1);
    expect(say({ sizeBytes: 2 ** 31 })).toBe(0);
    expect(say({ leftOut: [{ file: 'data/queue.json', why: 'over 95 MB' }] })).toBe(1);
    expect(say({ leftOut: [{ file: 'data/queue.json', why: 'over 95 MB' }] })).toBe(0);
    p.choice({ on: false });
    expect(say({ failure: { kind: 'public', text: 'x' } })).toBe(0);
  });

  it('status is an object for the board, and an unreadable choice says so', () => {
    const p = place();
    expect(B.status({ folder: p.folder, now: T0 })).toMatchObject({ on: false, problem: null });
    p.choice({ remote: 'D:/b.git' });
    p.state({ lastTry: iso(T0 - HOUR), lastSuccess: iso(T0 - HOUR), result: 'saved', failures: 0, complete: true, sizeBytes: 5, masked: [{ file: 'data/queue.json', count: 2 }] });
    expect(B.status({ folder: p.folder, now: T0 })).toMatchObject({
      on: true, remote: 'D:/b.git', everyHours: 6, result: 'saved', failure: null, complete: true, sizeBytes: 5, running: false,
      nextTry: iso(T0 + 5 * HOUR), masked: [{ file: 'data/queue.json', count: 2 }],
    });
    p.put(B.CHOICE_FILE, '{');
    expect(B.status({ folder: p.folder, now: T0 })).toMatchObject({ on: false, problem: expect.stringContaining(B.CHOICE_FILE) });
  });
});

describe('REDTEAM-RETRY-1: when the backup runs by itself', () => {
  it('the command and its usage text name both the session that leads the queue and the open board', () => {
    for (const f of ['cli/backup.mjs', 'usage/backup.txt'])
      expect(fs.readFileSync(path.join(LIB, f), 'utf8').replace(/\s+/g, ' '), f).toContain('by itself while a session leads the queue or the board is open');
  });
});

describe('acceptance 9: the core names no client', () => {
  it('lib/backup.js, cli/backup.mjs and its usage text name none of the clients', () => {
    for (const f of ['lib/backup.js', 'cli/backup.mjs', 'usage/backup.txt'])
      expect(fs.readFileSync(path.join(LIB, f), 'utf8'), f).not.toMatch(/claude|codex|antigravity|\bagy\b/i);
  });
});
