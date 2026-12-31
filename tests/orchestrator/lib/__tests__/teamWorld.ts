// The team's shared repo in memory, and git as each person's computer calls it, for teamPlugin.test.ts and teamCheck.test.ts.
// A send can be refused, cut off or lost, and no process starts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect } from 'vitest';
import * as T from '../../../../plugin/docs/queue/hooks-examples/team/index.mjs';
import * as S from '../../../../plugin/docs/queue/hooks-examples/team/share.mjs';

export type Obj = Record<string, any>;
export const ROOT = path.join(__dirname, '..', '..', '..', '..');
export const PROJECT = 'c0ffee'.padEnd(40, '0');
export const URL_ = 'https://git.example/team/list.git';
const temps: string[] = [];

/** Points the plugin at this repo's own command line, and removes the temp folders. Call it once in a test file. */
export function useTeamWorld() {
  const cliBefore = process.env.RAVENSEAT_CLI;
  beforeAll(() => {
    process.env.RAVENSEAT_CLI = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  });
  afterAll(() => {
    if (cliBefore === undefined) delete process.env.RAVENSEAT_CLI;
    else process.env.RAVENSEAT_CLI = cliBefore;
    for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
}

/** The shared repo, and git as each person's computer calls it. */
export function world() {
  const box = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')));
  temps.push(box);
  const root = path.join(box, 'project');
  fs.mkdirSync(root);
  const commits = new Map<string, { parent: string | null; files: Map<string, string> }>();
  const blobs = new Map<string, string>();
  const remote = { tip: null as string | null, sends: 0, refused: 0, down: '', heads: [] as string[] }; // heads: branches that are not the list
  let count = 0;
  const id = (n: number) => n.toString(16).padStart(40, '0');
  const ok = (stdout: string | Buffer = '') => ({ code: 0, stdout: String(stdout), bytes: Buffer.from(stdout), stderr: '', timedOut: false });
  const no = (stderr: string, code = 128, timedOut = false) => ({ code, stdout: '', bytes: Buffer.alloc(0), stderr, timedOut });
  const isIn = (a: string, tip: string | null) => {
    for (let c = tip; c; c = commits.get(c)!.parent) if (c === a) return true;
    return false;
  };
  /** One fast-import stream, as git reads it. */
  function take(stream: string) {
    const b = Buffer.from(stream);
    let at = 0;
    const line = () => {
      const end = b.indexOf(10, at);
      const l = b.subarray(at, end).toString();
      at = end + 1;
      return l;
    };
    const data = () => {
      const size = Number(/^data (\d+)$/.exec(line())![1]);
      const text = b.subarray(at, at + size).toString();
      at += size + 1;
      return text;
    };
    line();
    line();
    data();
    let l = line();
    const parent = l.startsWith('from ') ? l.slice(5) : null;
    if (parent) l = line();
    const files = new Map(parent ? commits.get(parent)!.files : []);
    for (; l !== 'done'; l = line()) {
      // The names of the list are plain, so what is in git's quotes reads as JSON.
      if (l.startsWith('D ')) files.delete(JSON.parse(l.slice(2)));
      else if (l) files.set(JSON.parse(l.replace('M 100644 inline ', '')), data());
    }
    const commit = id(++count);
    commits.set(commit, { parent, files });
    return commit;
  }
  /** Puts files in the repo by hand, as another version or a broken program would. */
  const put = (files: Record<string, string>) => {
    const commit = id(++count);
    commits.set(commit, { parent: remote.tip, files: new Map([...(remote.tip ? commits.get(remote.tip)!.files : []), ...Object.entries(files)]) });
    remote.tip = commit;
  };
  const files = () => Object.fromEntries(remote.tip ? commits.get(remote.tip)!.files : []) as Record<string, string>;
  const tasks = () => Object.entries(files()).filter(([f]) => f.startsWith('tasks/')).map(([, text]) => JSON.parse(text) as Obj);

  /** A computer. next: what happens to its next send ('cut': it arrives and is never heard of, 'lost': it does not, 'dies': the process ends after it, 'gone': before it). */
  function computer(name: string) {
    const refs: Record<string, string> = {};
    const pc = { next: '' as '' | 'cut' | 'lost' | 'dies' | 'gone', down: false, home: path.join(box, name) };
    const git = async (args: string[], o: Obj = {}) => {
      await new Promise((r) => setImmediate(r)); // so that two people take turns, as two computers do
      const a = args[0] === '-c' ? args.slice(args.indexOf('--git-dir') + 2) : args[0] === '-C' ? args.slice(2) : args;
      switch (a[0]) {
        case 'rev-list':
          return ok(`${PROJECT}\n`);
        case 'remote':
          return ok('origin\thttps://git.example/team/shop.git (fetch)\norigin\thttps://git.example/team/shop.git (push)\n');
        case 'init':
          fs.mkdirSync(a.at(-1)!, { recursive: true });
          return ok();
        case 'fetch':
          if (pc.down) return no('', 128, true);
          if (remote.down) return no(remote.down);
          if (/-folders:/.test(a.at(-1)!)) return no("fatal: couldn't find remote ref refs/heads/ravenseat-team-folders"); // nobody shares a folder here
          if (!remote.tip) return no("fatal: couldn't find remote ref refs/heads/ravenseat-team");
          refs['refs/team/theirs'] = remote.tip;
          return ok();
        case 'ls-remote':
          if (pc.down) return no('', 128, true);
          return ok([...remote.heads, ...(remote.tip ? ['ravenseat-team'] : [])].map((b) => `${id(1)}\trefs/heads/${b}\n`).join(''));
        case 'rev-parse':
          return refs[a[2]] ? ok(`${refs[a[2]]}\n`) : no('fatal: Needed a single revision');
        case 'ls-tree':
          return ok(
            [...commits.get(a.at(-1)!)!.files].map(([file, text]) => {
              const sha = Buffer.from(file + text).toString('hex').slice(-40).padStart(40, '0') + blobs.size.toString(16);
              blobs.set(sha, text);
              return `100644 blob ${sha} ${String(Buffer.byteLength(text)).padStart(7)}\t${file}\0`;
            }).join(''),
          );
        case 'cat-file':
          return ok(Buffer.concat(o.input.trim().split('\n').map((sha: string) => Buffer.from(`${sha} blob ${Buffer.byteLength(blobs.get(sha)!)}\n${blobs.get(sha)}\n`))));
        case 'fast-import':
          refs['refs/team/mine'] = take(o.input);
          return ok();
        case 'update-ref':
          refs[a[1]] = a[2];
          return ok();
        case 'merge-base':
          return isIn(a[2], a[3]) ? ok() : no('', 1);
        case 'push': {
          expect(a.join(' ')).not.toMatch(/--force|\s-f\s|\s\+/);
          expect(a[2]).toBe(URL_);
          remote.sends += 1;
          const how = pc.next;
          pc.next = '';
          if (how === 'gone') throw new Error('the process was ended');
          if (how === 'lost') return no('', 128, true);
          if (remote.tip && !isIn(remote.tip, refs['refs/team/mine'])) {
            remote.refused += 1;
            return no(' ! [rejected] refs/team/mine -> ravenseat-team (fetch first)', 1);
          }
          remote.tip = refs['refs/team/mine'];
          if (how === 'dies') throw new Error('the process was ended');
          return how === 'cut' ? no('', 128, true) : ok();
        }
        default:
          throw new Error(`git ${args.join(' ')}`);
      }
    };
    const open = (o: Obj = {}) => S.openShare({ root, home: pc.home, git, host: { fetchJson: async () => ({ status: 404 }) }, wait: () => new Promise<void>((r) => setTimeout(r, 2)), ...o });
    // The queue of this computer is empty and may not be changed, unless a test says otherwise: never the real one.
    const queue = { ask: () => null, tasks: () => [], may: () => false, run: () => ({ ok: false, text: 'not in this test' }), hotspots: () => [], inWorktree: () => false, blocked: () => null };
    const run = async (words: string[], o: Obj = {}) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await T.main(words, { env: {}, open, ...queue, out: (l: string) => out.push(l), err: (l: string) => err.push(l), ...o });
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    return Object.assign(pc, { open, run });
  }
  return { root, remote, put, files, tasks, computer };
}
