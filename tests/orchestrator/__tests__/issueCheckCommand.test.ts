// =============================================================
// issueCheckCommand.test.ts: what only real programs show of the check of issues (ISSUE-CHECK-1): the copy that git makes for the
// reader (lib/issueCheck.js makeTree), and what `ravenseat issues review` and `issues check` print (cli/issues.mjs,
// cli/issueCheck.mjs). The limits themselves are in lib/__tests__/issueCheck.test.ts. No model, no gh and no network here.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const IC = require(path.join(ORCH, 'lib', 'issueCheck.js'));
const ST = require(path.join(ORCH, 'lib', 'issueStore.js'));

let dir: string;
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
};

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-check-command-')));
  repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

// e2e-ok: which filters git runs, and what it writes from an index of its own, only git itself can say
it('the copy has the tracked files as git stores them: no filter of the project runs, and its checkout is not touched', () => {
  put('.gitattributes', '*.locked filter=crypt\n*.big filter=two.parts\n');
  put('src/a.js', 'one\n');
  put('b\u00e6r/with space.md', 'two\n');
  put('data.locked', 'stored form\n');
  put('data.big', 'pointer\n');
  put('private/plan.md', 'fake-private\n');
  put('config/secrets-prod.yml', 'key: fake-secret\n');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  // As git-crypt and Git LFS are set up: a command, and a process, that must run.
  git('config', 'filter.crypt.smudge', 'echo fake-decrypted');
  git('config', 'filter.crypt.required', 'true');
  git('config', 'filter.two.parts.process', 'exit 1');
  git('config', 'filter.two.parts.required', 'true');
  put('untracked.txt', 'fake-untracked\n');
  put('src/a.js', 'changed and not committed\n');
  const own = () => [fs.readFileSync(path.join(repo, '.git', 'index'), 'latin1'), fs.readFileSync(path.join(repo, 'src', 'a.js'), 'utf8')];
  const before = own();

  const make = () => IC.makeTree({ root: repo, base: 'main', config: { privatePaths: ['private/'] } });
  const copy = make();
  try {
    const files = (fs.readdirSync(copy.dir, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.relative(copy.dir, path.join(e.parentPath, e.name)).replace(/\\/g, '/'));
    expect(files.sort()).toEqual(['.gitattributes', 'b\u00e6r/with space.md', 'data.big', 'data.locked', 'src/a.js']);
    expect([...copy.files].sort()).toEqual(files);
    const text = (f: string) => fs.readFileSync(path.join(copy.dir, f), 'utf8').trim();
    expect([text('data.locked'), text('data.big'), text('src/a.js')]).toEqual(['stored form', 'pointer', 'one']);
    expect(copy.commit).toBe(git('rev-parse', 'main').trim());
  } finally {
    copy.remove();
  }
  expect(fs.existsSync(copy.dir)).toBe(false);
  expect(own()).toEqual(before);

  // One that cannot be turned off: no copy, so no check.
  git('config', 'filter.a=b.smudge', 'cat');
  expect(make).toThrow(/cannot be turned off/);
});

describe('the commands', () => {
  const now = new Date().toISOString();
  const WORDS = ['fake-summary of the model', 'fake-task of the model'];
  /** `ravenseat <args>` on a queue whose store has two checked issues, one of them suspicious. */
  const rs = (args: string[], check: boolean) => {
    const folder = path.join(dir, 'data');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, resolved: [], projects: {}, tasks: [] }));
    const config = path.join(dir, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', issues: { poll: { enabled: true }, check: { enabled: check } } }));
    const issue = (n: number) => ({ key: String(n), title: `Issue ${n}`, labels: [], author: 'someone', createdAt: now, updatedAt: now });
    ST.updateStore(folder, () => {
      const s = ST.mergeFetched(ST.emptyStore(), 'github', [issue(1), issue(2)], { repo: 'acme/tool', now });
      s.items['github:1'].check = { at: now, type: 'bug', severity: 'low', suspicious: false, status: 'real', places: ['src/a.js:1'], summary: WORDS[0], task: WORDS[1] };
      s.items['github:2'].check = { at: now, suspicious: true };
      return s;
    });
    const env = { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') };
    const r = spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'issues', ...args], { encoding: 'utf8', env, cwd: repo, timeout: 60_000 });
    const out = `${r.stdout}${r.stderr}`;
    for (const w of WORDS) expect(out, args.join(' ')).not.toContain(w);
    return { code: r.status, out };
  };

  // e2e-ok: an agent reads what the terminal prints, so the real output is what counts
  it('review and its --json say what kind an issue is, never in the sentences of the model', () => {
    const shown = rs(['review'], true);
    expect(shown.code, shown.out).toBe(0);
    expect(shown.out).toContain('checked: bug, low severity, real. What it found is on the board: Plans > Issues.');
    expect(shown.out).toContain(IC.SUSPICIOUS);
    const json = rs(['review', '--json'], true);
    const { issues } = JSON.parse(json.out) as { issues: { id: string; check: unknown }[] };
    expect(issues.map((x) => [x.id, x.check])).toEqual([
      ['github:1', { at: now, type: 'bug', severity: 'low', suspicious: false, status: 'real' }],
      ['github:2', { at: now, type: null, severity: null, suspicious: true, status: 'unclear' }],
    ]);
  });

  it('check: off says how to turn it on; an issue named after a flag is used, and what is no issue is refused', () => {
    const off = rs(['check'], false);
    expect(off.code).toBe(1);
    expect(off.out).toContain('settings set issues.check.enabled on');
    for (const args of [['--background', '99'], ['--json', '99'], ['99', '--background']]) {
      const r = rs(['check', ...args], true);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain('not in the fetched list: #99');
    }
    const bad = rs(['check', '--background', 'abc'], true);
    expect(bad.code).toBe(2);
    expect(bad.out).toContain('abc is not an issue number');
  });
});
