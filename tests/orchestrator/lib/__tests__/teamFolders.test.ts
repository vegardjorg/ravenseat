// The folders shared with the team (hooks-examples/team/folders.mjs): what happens to each file, and what never may. The files are
// real, in temp folders. The team's repo is in memory and git is a stand-in, so no process starts; the way through real git
// between two clones is in machinesHome.test.ts.
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import * as F from '../../../../plugin/docs/queue/hooks-examples/team/folders.mjs';
import { type Obj, PROJECT, URL_, useTeamWorld, world } from './teamWorld';

useTeamWorld();

type Stored = { bytes: Buffer; by: string; link?: boolean };
/** Built here, so that no scan takes this file for one with a key in it. */
const KEY = `ghp_${'a1B2'.repeat(9)}`;

/** The team's repo in memory, with people whose files are real. */
function team() {
  const box = path.dirname(world().root); // a temp folder that is removed at the end
  const repo = { tip: 0, files: new Map<string, Stored>(), down: '', sends: 0, public: false, before: null as null | (() => void) };
  const text = (name: string) => repo.files.get(`files/${name}`)?.bytes.toString() ?? null;
  /** Puts something in the repo as a colleague with another program would. */
  const plant = (name: string, body: string | Buffer | object, more: Partial<Stored> = {}) => {
    repo.files.set(name, { bytes: Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)), by: 'kari', ...more });
    repo.tip += 1;
  };

  function person(name: string, { ignored = ['notes/'], cfg = {} }: { ignored?: string[]; cfg?: object } = {}) {
    const root = path.join(box, name);
    const folder = path.join(box, `queue-${name}`);
    for (const d of [root, folder]) fs.mkdirSync(d);
    const tracked = new Set<string>();
    let memory: string | null = null;
    const answer = (stdout: string, code = 0) => ({ code, stdout, stderr: code > 1 ? 'fatal: broken' : '', bytes: Buffer.from(stdout), timedOut: false });
    const p = { root, folder, tracked, now: Date.now() + 60_000, gitFails: '', writeFails: false };
    const git = async (args: string[], o: Obj = {}) => {
      if (p.gitFails === args[2]) return answer('', 128);
      if (args[2] === 'ls-files') return answer(ignored.filter((i) => fs.existsSync(path.join(root, i))).map((i) => `${i}\0`).join(''));
      if (args[2] !== 'check-ignore') throw new Error(`git ${args.join(' ')}`);
      const hit = (o.input as string).split('\0').filter((f) => f && !tracked.has(f) && ignored.some((i) => f === i || (i.endsWith('/') && f.startsWith(i))));
      return answer(hit.map((f) => `${f}\0`).join(''), hit.length ? 0 : 1);
    };
    const side = {
      read: () => (memory ? JSON.parse(memory) : null),
      write: (v: object) => {
        if (p.writeFails) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        memory = JSON.stringify(v);
      },
      exclusive: (work: () => unknown) => work(),
      async exchange(edit: (view: Obj) => Promise<{ files: Record<string, Buffer | object | null>; value: unknown }>) {
        for (;;) {
          if (repo.down) throw new Error(repo.down);
          const seen = repo.tip;
          const files = new Map([...repo.files].map(([f, x]) => [f, { sha: F.shaOf(x.bytes), size: x.bytes.length, plain: !x.link }]));
          const texts = new Map([...repo.files].filter(([f]) => !f.startsWith('files/')).map(([f, x]) => [f, x.bytes]));
          const { files: changes, value } = await edit({ tip: seen ? String(seen) : null, files, texts });
          if (!Object.keys(changes).length) return { value, tip: seen ? String(seen) : null };
          repo.before?.();
          if (repo.tip !== seen) continue; // someone else was first
          for (const [f, v] of Object.entries(changes))
            if (v === null) repo.files.delete(f);
            else repo.files.set(f, { bytes: Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v)), by: name });
          repo.tip += 1;
          repo.sends += 1;
          return { value, tip: String(repo.tip) };
        }
      },
      contents: async (shas: string[]) => shas.map((s) => [...repo.files.values()].find((x) => F.shaOf(x.bytes) === s)!.bytes),
      lastBy: async (f: string) => repo.files.get(f)?.by ?? null,
    };
    const checkRepo = async () => {
      if (repo.public) throw new Error('the repo is public');
    };
    const share = { root, project: PROJECT, git, me: () => name, url: () => URL_, checkRepo };
    const folders = F.openFolders({ share, side, folder, cfg, now: () => p.now });
    const at = (rel: string) => path.join(root, rel);
    return Object.assign(p, folders, {
      /** What is remembered, as it lies on the disk. */
      state: () => JSON.parse(memory!) as Obj,
      setState: (fn: (s: Obj) => void) => {
        const s = JSON.parse(memory!);
        fn(s);
        memory = JSON.stringify(s);
      },
      write: (rel: string, body: string | Buffer) => {
        fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
        fs.writeFileSync(at(rel), body);
      },
      read: (rel: string) => (fs.existsSync(at(rel)) ? fs.readFileSync(at(rel), 'utf8') : null),
      rm: (rel: string) => fs.rmSync(at(rel), { recursive: true }),
      names: (rel = 'notes') => (fs.existsSync(at(rel)) ? (fs.readdirSync(at(rel), { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).sort() : []),
      left: () => Object.fromEntries((folders.status() as Obj).leftOut.map((x: Obj) => [x.path, x.why])) as Record<string, string>,
    });
  }

  /** Kari shares notes/a.md and Ola has it. */
  async function both(o: Parameters<typeof person>[1] = {}) {
    const [kari, ola] = [person('kari', o), person('ola', o)];
    kari.write('notes/a.md', 'one');
    await kari.add('notes');
    await kari.exchange();
    await ola.exchange();
    await ola.add('notes');
    await ola.exchange();
    expect(ola.read('notes/a.md')).toBe('one');
    return { kari, ola };
  }
  return { repo, text, plant, person, both };
}

describe('what happens to one file', () => {
  const mine = (raw: string, sent = raw) => ({ raw, sent });
  const waiting = (theirs: string, beside: boolean) => ({ theirs, beside });
  const CASES: [string, Obj, string][] = [
    ['new here', { here: mine('A'), base: null, there: null }, 'send'],
    ['new there', { here: null, base: null, there: 'A' }, 'write'],
    ['the same on both sides', { here: mine('A'), base: null, there: 'A' }, 'same'],
    ['new on both sides with different text', { here: mine('A'), base: null, there: 'B' }, 'both'],
    ['changed here only', { here: mine('B'), base: 'A', there: 'A' }, 'send'],
    ['changed there only', { here: mine('A'), base: 'A', there: 'B' }, 'write'],
    ['changed on both sides', { here: mine('B'), base: 'A', there: 'C' }, 'both'],
    ['changed to the same on both sides', { here: mine('B'), base: 'A', there: 'B' }, 'same'],
    ['differs by the mask only', { here: mine('K', 'A'), base: 'A', there: 'A' }, 'same'],
    ['holds a key, and changed there', { here: mine('K', 'A'), base: 'A', there: 'B' }, 'both'],
    ['deleted here', { here: null, base: 'A', there: 'A' }, 'drop'],
    ['deleted here, changed there', { here: null, base: 'A', there: 'B' }, 'write'],
    ['taken out there, unchanged here', { here: mine('A'), base: 'A', there: null }, 'keep'],
    ['taken out there, unchanged here but for the mask', { here: mine('K', 'A'), base: 'A', there: null }, 'keep'],
    ['taken out there, changed here', { here: mine('B'), base: 'A', there: null }, 'send'],
    ['gone on both sides', { here: null, base: 'A', there: null }, 'forget'],
    ['their version still lies beside mine', { here: mine('B'), base: 'A', there: 'C', waiting: waiting('C', true) }, 'wait'],
    ['the user is done with their version', { here: mine('B'), base: 'A', there: 'C', waiting: waiting('C', false) }, 'send'],
    ['they changed it again meanwhile', { here: mine('B'), base: 'A', there: 'D', waiting: waiting('C', false) }, 'both'],
  ];
  it.each(CASES)('%s', (_, o, act) => {
    expect(F.decide(o as Parameters<typeof F.decide>[0])).toBe(act);
  });

  it('never: writes over a file that is not the version last exchanged', () => {
    for (const raw of ['A', 'B', 'K'])
      for (const base of [null, 'A', 'B'])
        for (const there of [null, 'A', 'B', 'C'])
          for (const w of [null, waiting('B', true), waiting('C', false)])
            if (F.decide({ here: mine(raw, raw === 'K' ? 'A' : raw), base, there, waiting: w }) === 'write') expect(raw).toBe(base);
  });
});

describe('what is never shared, going out or coming in', () => {
  // [path, part of the reason]
  const NO: [string, RegExp][] = [
    ...['notes/../a.md', '../a.md', '/a.md', 'notes//a.md', 'notes/./a.md', 'notes/a.md ', 'notes/a.', 'notes/sub./a.md', 'notes/a.md:x', 'notes\\a.md', 'C:/a.md'].map((p): [string, RegExp] => [p, /same file on every system/]),
    ...['notes/con', 'notes/NUL.md', 'notes/com1.txt', 'notes/lpt\u00b9.md', 'notes/aux .md', 'notes/CLAUDE~1.MD', 'notes/a\u202egpj.md', 'notes/a\u200b.md', 'notes/a\n.md', 'notes/a?.md', `notes/${'a'.repeat(250)}`].map((p): [string, RegExp] => [p, /same file on every system/]),
    ['other/a.md', /outside the folder/],
    ['notesx/a.md', /outside the folder/],
    ...['notes/.git/config', 'notes/.GIT/config', 'notes/sub/.claude/settings.json', 'notes/.mcp.json', 'notes/.cursorrules', 'notes/.vscode/tasks.json', 'notes/.env', 'notes/.env.local'].map((p): [string, RegExp] => [p, /settings file or folder/]),
    ...['notes/CLAUDE.md', 'notes/claude.MD', 'notes/CLAUDE.local.md', 'notes/AGENTS.md', 'notes/AGENTS.override.md', 'notes/sub/GEMINI.md', 'notes/SKILL.md', 'notes/copilot-instructions.md', 'notes/x.instructions.md', 'notes/x.agent.md', 'notes/r.mdc', 'notes/\uff23LAUDE.md', 'notes/\u017fkill.md'].map((p): [string, RegExp] => [p, /instruction file for agents/]),
    ...['notes/server.pem', 'notes/server.KEY', 'notes/id_rsa', 'notes/id_ed25519.pub', 'notes/x.p12'].map((p): [string, RegExp] => [p, /key file/]),
    ['notes/secret/a.md', /private path/],
    ['notes/SECRET/a.md', /private path/],
    ['notes/node_modules/a.md', /can be made again/],
  ];
  const YES = ['notes/a.md', 'notes/sub/deep/plan v2 (new).txt', 'notes/b\u00e5t.md', 'notes/data.json', 'notes/console.md', 'notes/agents-plan.md', 'notes/a.b.c'];

  it('by its name', () => {
    const { root } = world();
    const BF = require('../../../../plugin/scripts/orchestrator/lib/backupFolders.js');
    const rules = BF.rulesOf({ root, cfg: { privatePaths: ['notes/secret/'] } });
    for (const [p, why] of NO) expect(F.whyNotShared(rules, 'notes', p) ?? 'nothing', JSON.stringify(p)).toMatch(why);
    for (const p of YES) expect(F.whyNotShared(rules, 'notes', p), p).toBeNull();
  });

  const cfg = { privatePaths: ['notes/secret/'] };
  const BAD: Record<string, string | Buffer> = {
    'notes/server.pem': 'x', 'notes/key.txt': `-----BEGIN ${'RSA PRIVATE'} KEY-----\nx`, 'notes/secret/a.md': 'x', 'notes/CLAUDE.md': 'x', 'notes/.claude/a.md': 'x',
    'notes/pic.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]), 'notes/doc.pdf': Buffer.from('%PDF-1.7\n\x01\x02'), 'notes/big.txt': 'x'.repeat(F.LIMITS.file + 1),
  };

  it('never: such a file is sent, and what is left out is named', async () => {
    const t = team();
    const kari = t.person('kari', { cfg });
    kari.write('notes/ok.md', 'ok');
    for (const [f, body] of Object.entries(BAD)) kari.write(f, body);
    await kari.add('notes');
    await kari.exchange();
    expect([...t.repo.files.keys()].filter((f) => f.startsWith('files/'))).toEqual(['files/notes/ok.md']);
    expect(Object.keys(kari.left()).sort()).toEqual(['notes/.claude/a.md','notes/CLAUDE.md', 'notes/big.txt', 'notes/doc.pdf', 'notes/key.txt', 'notes/pic.png', 'notes/secret', 'notes/server.pem']);
  });

  it('never: such a file is taken in, nor one outside the folder, a link or an odd name', async () => {
    const t = team();
    const { ola } = await t.both({ cfg });
    for (const [f, body] of Object.entries({ ...BAD, 'notes/../up.md': 'x', 'src/a.md': 'x', 'notes/con.md': 'x', 'notes/sub/../../b.md': 'x' })) t.plant(`files/${f}`, body);
    t.plant('files/notes/link.md', '../../secret', { link: true });
    t.plant('files/notes/A.md', 'other case'); // notes/a.md on Windows and a Mac
    t.plant('files/notes/good.md', 'good');
    await ola.exchange();
    expect(ola.names()).toEqual(expect.arrayContaining(['good.md']));
    expect(ola.names()).toHaveLength(2);
    expect(fs.readdirSync(ola.root)).toEqual(['notes']);
    expect(ola.left()).toMatchObject({ 'notes/link.md': 'from the team: it is no ordinary file', 'notes/pic.png': 'from the team: it is no text', 'notes/key.txt': 'from the team: a key file' });
  });

  it('never: a file is written where git does not ignore it, or through a link', async () => {
    const t = team();
    const { ola } = await t.both();
    const outside = path.join(ola.folder, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(ola.root, 'notes', 'sub'), 'junction');
    ola.tracked.add('notes/in-git.md');
    t.plant('files/notes/sub/a.md', 'x');
    t.plant('files/notes/in-git.md', 'x');
    await ola.exchange();
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(ola.read('notes/in-git.md')).toBeNull();
    expect(ola.left()['notes/in-git.md']).toContain('git does not ignore it here');
    expect(() => F.put(ola.root, 'notes/sub/a.md', Buffer.from('x'), null)).toThrow(/a link or a file is where its folder/);
    // No answer from git is no yes.
    ola.gitFails = 'check-ignore';
    t.plant('files/notes/new.md', 'x');
    await expect(ola.exchange()).rejects.toThrow(/git could not say what it ignores/);
    expect(ola.read('notes/new.md')).toBeNull();
  });

  it('a known key is masked in what is sent, my own file keeps it, and the mask alone is no change', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    fs.writeFileSync(path.join(kari.folder, 'board.key'), 'fake-board-key-value');
    const text = `token ${KEY}\nboard fake-board-key-value\n`;
    kari.write('notes/a.md', text);
    await kari.exchange();
    expect(kari.read('notes/a.md')).toBe(text);
    for (const secret of [KEY, 'fake-board-key-value']) expect(t.text('notes/a.md')).not.toContain(secret);
    await ola.exchange();
    const sends = t.repo.sends;
    for (const p of [kari, ola, kari]) await p.exchange();
    expect(t.repo.sends).toBe(sends);
    // Theirs over mine would lose the key, so it is put beside.
    ola.write('notes/a.md', 'without');
    await ola.exchange();
    expect((await kari.exchange()).news.join()).toContain('yours holds a key');
    expect(kari.read('notes/a.md')).toBe(text);
    expect(kari.read('notes/a.ola.md')).toBe('without');
  });
});

describe('two people and one folder', () => {
  it('a file reaches the one who ticked the folder, and the change comes back', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    ola.write('notes/a.md', 'two');
    ola.write('notes/sub/b.md', 'new');
    await ola.exchange();
    await kari.exchange();
    expect([kari.read('notes/a.md'), kari.read('notes/sub/b.md')]).toEqual(['two', 'new']);
    expect(kari.status()).toMatchObject({ folders: [{ path: 'notes', from: 'mine', files: 2, with: ['ola'], problem: null }], offered: [], leftOut: [] });
    expect(ola.status()).toMatchObject({ folders: [{ path: 'notes', from: 'offered', with: ['kari'] }] });
  });

  it('a folder nobody ticked here is offered, with who has it, and nothing of it is written', async () => {
    const t = team();
    const [kari, ola] = [t.person('kari'), t.person('ola')];
    kari.write('notes/a.md', 'one');
    await kari.add('notes');
    await kari.exchange();
    await ola.exchange();
    expect(ola.status()).toMatchObject({ folders: [], offered: [{ path: 'notes', files: 1, bytes: 3, by: ['kari'] }] });
    expect(fs.readdirSync(ola.root)).toEqual([]);
  });

  it('changed by both: mine stays, theirs is beside it, it is said once and not sent on, and mine is sent when I am done', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    kari.write('notes/a.md', 'by kari');
    ola.write('notes/a.md', 'by ola');
    await kari.exchange();
    const { news } = await ola.exchange();
    expect(news).toEqual([expect.stringMatching(/^notes\/a\.md was changed both by you and by kari\..*notes\/a\.kari\.md/)]);
    expect([ola.read('notes/a.md'), ola.read('notes/a.kari.md')]).toEqual(['by ola', 'by kari']);
    expect((await ola.exchange()).news).toEqual([]);
    expect([...t.repo.files.keys()].filter((f) => f.includes('.kari.md'))).toEqual([]);
    expect(t.text('notes/a.md')).toBe('by kari');
    expect(ola.status()).toMatchObject({ twoVersions: [{ path: 'notes/a.md', copy: 'notes/a.kari.md', by: 'kari' }] });
    // Kari goes on: the copy nobody touched is brought up to date.
    kari.write('notes/a.md', 'by kari, again');
    await kari.exchange();
    await ola.exchange();
    expect(ola.read('notes/a.kari.md')).toBe('by kari, again');
    // One the user wrote in stays.
    ola.write('notes/a.kari.md', 'my remarks');
    kari.write('notes/a.md', 'by kari, third');
    await kari.exchange();
    await ola.exchange();
    expect([ola.read('notes/a.kari.md'), ola.read('notes/a.kari-2.md')]).toEqual(['my remarks', 'by kari, third']);
    ola.rm('notes/a.kari.md');
    ola.rm('notes/a.kari-2.md');
    await ola.exchange();
    await kari.exchange();
    expect(kari.read('notes/a.md')).toBe('by ola');
    expect(ola.status()).toMatchObject({ twoVersions: [] });
  });

  it('the same new file from both at once: equal text is no conflict, different text is kept twice', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    for (const p of [kari, ola]) p.write('notes/same.md', 'equal');
    kari.write('notes/new.md', 'k');
    ola.write('notes/new.md', 'o');
    // Kari's send lands while Ola's is on its way: Ola's is refused, and decided again.
    t.repo.before = () => {
      t.repo.before = null;
      t.plant('files/notes/same.md', 'equal');
      t.plant('files/notes/new.md', 'k');
    };
    await ola.exchange();
    expect(ola.names()).toEqual(['a.md', 'new.kari.md', 'new.md', 'same.md']);
    expect([ola.read('notes/new.md'), ola.read('notes/new.kari.md'), t.text('notes/new.md')]).toEqual(['o', 'k', 'k']);
  });

  it('a deleted file leaves the shared set, the other keeps theirs and is told once, and it does not come back', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    kari.write('notes/b.md', 'b');
    await kari.exchange();
    await ola.exchange();
    kari.rm('notes/a.md');
    await kari.exchange();
    expect(t.text('notes/a.md')).toBeNull();
    expect((await ola.exchange()).news).toEqual([expect.stringMatching(/^notes\/a\.md is not shared any more/)]);
    expect((await ola.exchange()).news).toEqual([]);
    await kari.exchange();
    expect([ola.read('notes/a.md'), kari.read('notes/a.md'), t.text('notes/a.md')]).toEqual(['one', null, null]);
    ola.write('notes/a.md', 'worked on'); // a change is a wish to share it again
    await ola.exchange();
    await kari.exchange();
    expect(kari.read('notes/a.md')).toBe('worked on');
  });

  it('never: a folder that is gone, empty or cannot be read is taken for deleted files', async () => {
    const t = team();
    const { kari } = await t.both();
    const away = path.join(kari.folder, 'away');
    fs.renameSync(path.join(kari.root, 'notes'), away);
    await kari.exchange();
    expect(t.text('notes/a.md')).toBe('one');
    expect((kari.status() as Obj).folders[0].problem).toContain('nothing is taken for deleted');
    fs.mkdirSync(path.join(kari.root, 'notes'));
    await kari.exchange();
    expect(t.text('notes/a.md')).toBe('one');
    kari.gitFails = 'ls-files';
    await expect(kari.exchange()).rejects.toThrow();
    expect(t.text('notes/a.md')).toBe('one');
    // To take it out and in again gets the files back.
    kari.gitFails = '';
    await kari.remove('notes');
    await kari.add('notes');
    await kari.exchange();
    expect(kari.read('notes/a.md')).toBe('one');
  });

  it('a file that is left out now, a link or too large, is not taken for deleted', async () => {
    const t = team();
    const { kari } = await t.both();
    kari.write('notes/b.md', 'b');
    await kari.exchange();
    kari.write('notes/a.md', 'x'.repeat(F.LIMITS.file + 1));
    await kari.exchange();
    expect(t.text('notes/a.md')).toBe('one');
    kari.rm('notes/a.md');
    fs.mkdirSync(path.join(kari.root, 'notes', 'a.md'));
    await kari.exchange();
    expect(t.text('notes/a.md')).toBe('one');
  });

  it('a file renamed in case only is the same file', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    fs.renameSync(path.join(kari.root, 'notes', 'a.md'), path.join(kari.root, 'notes', 'A.md'));
    await kari.exchange();
    await ola.exchange();
    expect([...t.repo.files.keys()].filter((f) => f.startsWith('files/'))).toEqual(['files/notes/a.md']);
    expect([kari.names(), ola.names()]).toEqual([['A.md'], ['a.md']]);
  });

  it('one stops: nothing is deleted on either computer, and the last one to stop clears the repo', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    await kari.remove('notes');
    await kari.exchange();
    ola.write('notes/a.md', 'two');
    await ola.exchange();
    await kari.exchange();
    expect([kari.read('notes/a.md'), t.text('notes/a.md')]).toEqual(['one', 'two']);
    await ola.exchange({ leaving: true });
    expect([...t.repo.files.keys()]).toEqual(['folders.json']);
    expect(ola.read('notes/a.md')).toBe('two');
    // And the same people can begin again, also with a file that the first round passes over.
    kari.write('notes/b.md', 'x'.repeat(F.LIMITS.file + 1));
    kari.setState((s) => s.files.push({ path: 'notes/b.md', base: F.shaOf(Buffer.from('b')) }));
    await kari.add('notes');
    await kari.exchange();
    expect(t.text('notes/a.md')).toBe('one');
    kari.write('notes/b.md', 'b');
    expect((await kari.exchange()).news).toEqual([]);
    expect(t.text('notes/b.md')).toBe('b');
  });
});

describe('when something goes wrong', () => {
  it('no network: nothing changes here, the choice and the fault are kept, and the next look goes through', async () => {
    const t = team();
    const { kari } = await t.both();
    kari.write('notes/a.md', 'two');
    t.repo.down = 'no contact with the team';
    await expect(kari.exchange()).rejects.toThrow('no contact');
    expect(kari.status()).toMatchObject({ lastFault: 'no contact with the team', folders: [{ path: 'notes' }] });
    t.repo.down = '';
    await kari.exchange();
    expect(t.text('notes/a.md')).toBe('two');
    expect(kari.status()).toMatchObject({ lastFault: null });
  });

  it.each([
    ['damaged', '{"form', /no readable folders\.json/],
    ['newer', { format: 2, project: PROJECT }, /need a newer Ravenseat/],
    ['of another project', { format: 1, project: 'x' }, /of another project/],
  ])('a repo that is %s is left alone, and so are the files here', async (_, head, why) => {
    const t = team();
    const { kari } = await t.both();
    kari.write('notes/a.md', 'two');
    t.plant('files/notes/b.md', 'b');
    t.plant('folders.json', head);
    const { tip } = t.repo;
    await expect(kari.exchange()).rejects.toThrow(why);
    expect([t.repo.tip, kari.names()]).toEqual([tip, ['a.md']]);
  });

  it('shared folders that are gone from the repo are not made again by themselves', async () => {
    const t = team();
    const { kari } = await t.both();
    t.repo.files.clear();
    t.repo.tip = 0;
    await expect(kari.exchange()).rejects.toThrow(/not in the repo any more/);
    expect(t.repo.tip).toBe(0);
    // The way out that the line names. With nothing ticked the exchange goes well, and a new tick begins anew.
    await kari.remove('notes');
    await kari.exchange();
    expect([t.repo.tip, kari.status().lastFault]).toEqual([0, null]);
    await kari.add('notes');
    await kari.exchange();
    expect(t.text('notes/a.md')).toBe('one');
  });

  it('a file made private later: only the one who sent it takes it out of the repo, told once, and the copies here stay', async () => {
    const t = team();
    const cfg: Obj = {};
    const { kari, ola } = await t.both({ cfg });
    for (const [f, body] of [['b', 'b'], ['c', 'mine'], ['d', 'd']]) kari.write(`notes/${f}.md`, body);
    // The send of b arrives and its answer does not. With c a colleague was first, so mine was never sent.
    t.repo.before = () => {
      t.repo.before = null;
      t.plant('files/notes/b.md', 'b');
      t.plant('files/notes/c.md', 'theirs');
    };
    await kari.exchange();
    t.plant('files/notes/a.md', 'two'); // a change by a colleague to what I sent
    for (const p of [kari, ola]) await p.exchange();
    const texts = () => ['a', 'b', 'c', 'd'].map((f) => t.text(`notes/${f}.md`));
    cfg.privatePaths = ['notes/a.md', 'notes/b.md', 'notes/c.md'];
    expect((await ola.exchange()).news).toEqual([]);
    expect(texts()).toEqual(['two', 'b', 'theirs', 'd']);
    expect((await kari.exchange()).news).toEqual([expect.stringMatching(/^notes\/a\.md, notes\/b\.md are taken out of what the team shares: a private path/)]);
    expect([...texts(), kari.read('notes/a.md')]).toEqual([null, null, 'theirs', 'd', 'two']);
    expect((await kari.exchange()).news).toEqual([]);
  });

  it('a program that stopped after the send, or before what it wrote was noted, makes no conflict', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    const before = kari.state();
    kari.write('notes/a.md', 'two');
    await kari.exchange();
    kari.setState((s) => (s.files = before.files)); // sent, never noted
    expect((await kari.exchange()).news).toEqual([]);
    const old = ola.state();
    await ola.exchange();
    ola.setState((s) => (s.files = old.files)); // written, never noted
    expect((await ola.exchange()).news).toEqual([]);
    expect([kari.names(), ola.names(), ola.read('notes/a.md')]).toEqual([['a.md'], ['a.md'], 'two']);
  });

  it('a file that was changed after it was read, or came there meanwhile, is not written over, and no temporary file is left', async () => {
    const { ola } = await team().both();
    expect(() => F.put(ola.root, 'notes/a.md', Buffer.from('new'), F.shaOf(Buffer.from('older')))).toThrow(/changed just now/);
    expect(() => F.put(ola.root, 'notes/a.md', Buffer.from('new'), null)).toThrow(/came there just now/);
    expect([ola.read('notes/a.md'), ola.names()]).toEqual(['one', ['a.md']]);
  });

  it('a full disk while the memory is saved: the fault is told, and no file here is touched', async () => {
    const t = team();
    const { ola } = await t.both();
    t.plant('files/notes/a.md', 'two');
    ola.writeFails = true;
    await expect(ola.exchange()).rejects.toThrow('no space left');
    expect(ola.read('notes/a.md')).toBe('one');
    ola.writeFails = false;
    await ola.exchange();
    expect(ola.read('notes/a.md')).toBe('two');
  });

  it('a clock that is wrong decides nothing', async () => {
    const t = team();
    const { kari, ola } = await t.both();
    ola.now = 0;
    fs.utimesSync(path.join(ola.root, 'notes', 'a.md'), 1, 1);
    kari.write('notes/a.md', 'two');
    fs.utimesSync(path.join(kari.root, 'notes', 'a.md'), 0, 0);
    await kari.exchange();
    await ola.exchange({ until: 1 });
    expect(ola.read('notes/a.md')).toBe('two');
  });

  it('a config that cannot be read: the private paths are not known, so nothing goes either way', async () => {
    const t = team();
    const cfg: Obj = { privatePaths: ['notes/secret/'] };
    const { kari } = await t.both({ cfg });
    kari.write('notes/secret/a.md', 'mine');
    t.plant('files/notes/b.md', 'b');
    delete cfg.privatePaths;
    cfg.configError = { message: 'broken', line: 3 };
    await expect(kari.exchange()).rejects.toThrow(/queue\.config\.json could not be read \(line 3\), so the private paths are not known/);
    expect([t.text('notes/secret/a.md'), kari.read('notes/b.md')]).toEqual([null, null]);
  });

  it('a repo that was made public since gets no file', async () => {
    const t = team();
    const { kari } = await t.both();
    t.repo.public = true;
    kari.write('notes/a.md', 'two');
    await expect(kari.exchange()).rejects.toThrow('public');
    expect(t.text('notes/a.md')).toBe('one');
  });
});

describe('the choice', () => {
  it('takes only what git ignores here or a colleague offers, by the same rules', async () => {
    const t = team();
    const kari = t.person('kari', { ignored: ['notes/', '.claude/', '.zed/', 'node_modules/'] });
    for (const f of ['notes/a.md', '.claude/a.md', '.zed/a.md','node_modules/a.md', 'src/a.md']) kari.write(f, 'x');
    for (const [p, why] of [['.claude', /cannot be shared/], ['.zed', /starts with a dot/],['node_modules', /can be made again/], ['src', /no folder that git ignores/], ['../x', /no path in the project/]] as const) await expect(kari.add(p), p).rejects.toThrow(why);
    expect(kari.status()).toMatchObject({ folders: [] });
    // Offered, but it is a part of the project here.
    await kari.add('notes');
    await kari.exchange();
    const ola = t.person('ola', { ignored: [] });
    await expect(ola.add('notes')).rejects.toThrow(/Add it to \.gitignore first/);
  });

  it('is refused from a hook, a task and a helper run, and only shown there', async () => {
    const pc = world().computer('ola');
    expect(await pc.run(['join', URL_, '--name', 'ola'])).toMatchObject({ code: 0 });
    const calls: string[] = [];
    const folders = () => ({ status: () => ({ folders: [], offered: [], twoVersions: [], notSharedAnyMore: [], leftOut: [], leftOutMore: 0, lastExchange: null, lastFault: null }), add: () => calls.push('add'), remove: () => calls.push('remove') });
    for (const where of ['hook', 'task', 'helper', 'worktree'])
      for (const sub of ['add', 'remove']) {
        const r = await pc.run(['folders', sub, 'notes'], { folders, blocked: () => where });
        expect(r).toMatchObject({ code: 1, err: expect.stringContaining(`owner's own choice, so it is not made from a ${where}`) });
      }
    expect(calls).toEqual([]);
    expect(await pc.run(['folders'], { folders, blocked: () => 'task' })).toMatchObject({ code: 0, out: expect.stringContaining('None is shared or offered') });
  });

  it('says who can read the files, and a fault in the exchange does not lose the choice', async () => {
    const pc = world().computer('ola');
    await pc.run(['join', URL_, '--name', 'ola']);
    const folders = () => ({ add: async () => ({ path: 'notes', from: 'mine' }), exchange: async () => Promise.reject(new Error('no contact')) });
    const r = await pc.run(['folders', 'add', 'notes'], { folders, blocked: () => null });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Everyone who can read the team's repo can read the files, and they stay in its history/);
    expect(r.out).toMatch(/choice is kept, but the exchange did not go through: no contact/);
  });

  it('the timer: a fault in the folders is one line, and the list has gone well', async () => {
    const pc = world().computer('ola');
    await pc.run(['join', URL_, '--name', 'ola']);
    const env = { RAVENSEAT_HOOK_EVENT: 'events' };
    const fails = () => ({ exchange: async () => Promise.reject(new Error('no contact')) });
    expect(await pc.run([], { env, input: () => '{}', folders: fails })).toEqual({ code: 0, out: '{"cursor":0}', err: 'team: shared folders: no contact' });
    const news = () => ({ exchange: async () => ({ news: ['two versions'] }) });
    expect(await pc.run([], { env, input: () => '{}', folders: news })).toMatchObject({ code: 0, err: 'team: two versions' });
  });
});
