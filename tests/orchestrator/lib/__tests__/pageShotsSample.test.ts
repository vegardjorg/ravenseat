// =============================================================
// pageShotsSample.test.ts: the sample plugin/docs/queue/hooks-examples/page-shots.mjs (PLUGIN-SHOTS-1).
//
// Locks: (1) it is in the catalog and off until enable; (2) a task without UI changes starts nothing; (3) what is missing
// (its settings, Playwright, a browser, a worktree, a report folder) is a note, never a block; (4) the pictures land in the
// task's report folder, named by page, width and side, and the note says where and which before picture is missing;
// (5) an app that does not start is a note; (6) the app gets the environment of a gate command; (7) a link that cannot be removed
// stops the removal of its worktree, and the note says to remove the link first; (8) no query or hash of an address is shown;
// (9) index.html shows before and after side by side, from disk, with every text escaped.
// No process starts here: the run is a stand-in. The real run, and that a stopped one leaves no process and no worktree, are
// in hookMergeSpawn.test.ts (E2E).
// =============================================================
import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const HC = require(path.join(LIB, 'hookCatalog.js'));
const GV = require(path.join(LIB, 'gateEnv.js'));
const PS = await import('../../../../plugin/docs/queue/hooks-examples/page-shots.mjs');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
function folder(files: Record<string, string> = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-ps-')));
  temps.push(dir);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}
const CLI = 'node_modules/@playwright/test/cli.js';
const SET = { PAGE_SHOTS_PAGES: 'http://localhost:4173/ http://localhost:4173/cart', PAGE_SHOTS_START: 'npm run dev' };
const fails = () => {
  throw new Error('git failed');
};

/** A project with a queue that knows the task's scratchpad, and a worktree of the task with Playwright. */
function place({ task = {} as Any, config = '{}', tree = { [CLI]: '' } as Record<string, string> } = {}) {
  const scratch = folder();
  const root = folder({
    'queue.config.json': config,
    'scripts/.queue/queue.json': JSON.stringify({ tasks: [{ id: 'A-1', scratchpad: scratch, ...task }] }),
  });
  return { root, scratch, dir: folder(tree) };
}
/** The hook with a stand-in for git and for the run. shots: per side, [slug, width, what it answered]. */
async function hook(p: { root: string; dir: string }, { files = ['src/cart.css'], env = SET as Any, sides = {} as Any, result = {}, git = null as Any, branch = 'queue/A-1', id = 'A-1' } = {}) {
  const jobs: Any[] = [];
  const exec = async (job: Any, runEnv: Any) => {
    jobs.push({ job, env: runEnv });
    temps.push(job.temp); // kept by the hook when a worktree could not be removed
    const all: Any = {};
    for (const side of ['after', 'before']) {
      all[side] = sides[side] ?? { shots: job.widths.flatMap((width: number) => job.pages.map((g: Any) => ({ page: g.path, width, file: `${g.slug}-${width}-${side}.png` }))) };
      for (const s of all[side].shots ?? []) if (s.file) fs.writeFileSync(path.join(job.temp, s.file), side);
    }
    return { ...all, ...result };
  };
  const listing = `worktree ${p.root}\nHEAD 1\nbranch refs/heads/main\n\nworktree ${p.dir}\nHEAD 2\nbranch refs/heads/queue/A-1\n`;
  const plain = (args: string[]) => (args[0] === 'worktree' ? listing : args[0] === 'merge-base' ? 'aaa\n' : 'bbb\n');
  const payload = { schema: 'ravenseat.hook.v1', event: 'before.merge', projectRoot: p.root, baseBranch: 'main', task: { id, branch, files } };
  const answer = await PS.run({ input: JSON.stringify(payload), env, git: git ?? plain, exec });
  expect(Object.keys(answer)).toEqual(['note']); // never a block
  return { note: answer.note as string, jobs };
}

describe('the catalog', () => {
  it('has page-shots, off until enable, and disable takes the entry away', () => {
    const root = folder({ 'queue.config.json': '{}' });
    const o = { root, configFile: path.join(root, 'queue.config.json') };
    const hooks = () => JSON.parse(fs.readFileSync(o.configFile, 'utf8')).hooks ?? {};
    expect(HC.sampleFor('page-shots')).toMatchObject({ event: 'before.merge', blockable: false, wants: [] });
    expect(HC.installedPlugins({ root }).plugins).toEqual([]);
    expect(hooks()).toEqual({});
    expect(HC.enableSample('page-shots', o).code).toBe(0);
    expect(hooks()).toEqual({ 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/page-shots.mjs'], timeoutSec: 600, required: false }] });
    expect(600).toBeGreaterThan(PS.limitFrom({ PAGE_SHOTS_SEC: '9999' }));
    expect(HC.disableSample('page-shots', o).code).toBe(0);
    expect(hooks()).toEqual({});
    expect(HC.enableSample('page-shots', { ...o, block: true }).code).toBe(2);
  });
});

describe('when it runs', () => {
  it('a task without UI changes gives no pictures and starts nothing', async () => {
    const p = place();
    const r = await hook(p, { files: ['src/server.js', 'README.md', 'src/cart.test.tsx'], git: fails });
    expect(r).toEqual({ note: 'page-shots: no pictures: the task changed no UI files', jobs: [] });
    expect(fs.readdirSync(p.scratch)).toEqual([]);
  });

  it('PAGE_SHOTS_FILES sets the UI patterns: a folder, a glob with a path, a name in any folder', async () => {
    const runs = async (patterns: string, file: string) => (await hook(place(), { files: [file], env: { ...SET, PAGE_SHOTS_FILES: patterns } })).jobs.length;
    expect(await runs('web/, *.twig', 'web/a/b.js')).toBe(1);
    expect(await runs('web/, *.twig', 'templates/x.twig')).toBe(1);
    expect(await runs('web/, *.twig', 'other/web/a.css')).toBe(0);
    expect(await runs('src/**/*.js', 'src/a.js')).toBe(1);
    expect(await runs('src/*.js', 'src/a/b.js')).toBe(0);
    expect((await hook(place(), { env: { ...SET, PAGE_SHOTS_FILES: '*.{css,js}' } })).note).toMatch(/PAGE_SHOTS_FILES.*no \{ \}/);
  });

  it('no file list from the merge never reads as "no UI changes"', async () => {
    expect((await hook(place(), { files: [] })).note).toMatch(/the merge named no changed files/);
  });
});

describe('something is missing: a note, and nothing starts', () => {
  const none = async (p: Any, o: Any = {}) => {
    const r = await hook(p, o);
    expect(r.jobs).toEqual([]);
    return r.note;
  };
  it('no Playwright in the project, no worktree, and a git that fails', async () => {
    expect(await none(place({ tree: {} }))).toBe('page-shots: no pictures: Playwright is not installed in this project. Install it with: npm install -D @playwright/test');
    expect(await none(place(), { branch: 'queue/A-10' })).toMatch(/queue\/A-10 has no worktree/);
    expect(await none(place(), { git: fails })).toMatch(/git could not find the worktree or the commits/);
  });

  it('settings that are not there or wrong are named, without the address itself', async () => {
    const env = (more: Any) => ({ env: { ...SET, ...more } });
    expect(await none(place(), { env: {} })).toMatch(/set PAGE_SHOTS_PAGES and PAGE_SHOTS_START/);
    expect(await none(place(), env({ PAGE_SHOTS_START: ' ' }))).toMatch(/set PAGE_SHOTS_START /);
    expect(await none(place(), env({ PAGE_SHOTS_PAGES: 'http://localhost:1/,localhost:3000/secret' }))).toMatch(/address 2 in PAGE_SHOTS_PAGES does not start with http/);
    for (const w of ['wide', '10', '1440 99999']) expect(await none(place(), env({ PAGE_SHOTS_WIDTHS: w })), w).toMatch(/PAGE_SHOTS_WIDTHS takes whole numbers from 200 to 4000/);
  });

  it('a queue that does not know the report folder, or cannot be read', async () => {
    expect(await none(place({ task: { scratchpad: null } }))).toMatch(/the queue has no report folder for A-1/);
    const p = place();
    fs.writeFileSync(path.join(p.root, 'scripts/.queue/queue.json'), '{');
    expect(await none(p)).toMatch(/the queue has no report folder for A-1/);
    const broken = place({ config: '{' });
    expect(await none(broken)).toMatch(/queue\.config\.json cannot be read/);
  });

  it('a task id that is not a plain name never leads to a folder, also when the queue has the task', async () => {
    for (const id of ['../A-1', 'a/b', '..', '']) expect(await none(place({ task: { id } }), { id }), id).toMatch(/the queue has no report folder for/);
  });

  it('a payload that is not one', async () => {
    const run = (input: string) => PS.run({ input, env: SET, git: fails, exec: () => expect.unreachable() });
    expect((await run('x')).note).toMatch(/not one JSON object/);
    expect((await run('{}')).note).toMatch(/no branch/);
  });
});

describe('the pictures', () => {
  it('land in the report folder, named by page, width and side, and replace those of an earlier run', async () => {
    const p = place();
    const out = path.join(p.scratch, 'A-1', 'page-shots');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'gone-1440-after.png'), 'old');
    const { note, jobs } = await hook(p, { env: { ...SET, PAGE_SHOTS_WIDTHS: '1440,390' } });
    expect(note).toBe(`page-shots: 8 pictures in ${path.join(out, 'index.html')}`);
    expect(fs.readdirSync(out).filter((f) => f !== 'index.html').sort()).toEqual(['cart-1440-after.png', 'cart-1440-before.png', 'cart-390-after.png', 'cart-390-before.png', 'home-1440-after.png', 'home-1440-before.png', 'home-390-after.png', 'home-390-before.png']);
    expect(jobs[0].job).toMatchObject({ root: p.root, start: 'npm run dev', shas: { after: 'bbb', before: 'aaa' }, limitMs: 300_000, startMs: 120_000 });
    expect(fs.existsSync(jobs[0].job.temp)).toBe(false);
  });

  it('go to the folder of the newest round that has a report', async () => {
    const p = place();
    for (const [i, name] of ['A-1', 'A-1-r2', 'A-1-r10', 'A-10'].entries()) {
      fs.mkdirSync(path.join(p.scratch, name));
      if (name !== 'A-1-r10') fs.writeFileSync(path.join(p.scratch, name, 'track-result.md'), 'x');
      if (name !== 'A-1-r10') fs.utimesSync(path.join(p.scratch, name, 'track-result.md'), 1000 + i, 1000 + i);
    }
    expect((await hook(p)).note).toContain(path.join(p.scratch, 'A-1-r2', 'page-shots'));
  });

  it('go to QUEUE_SCRATCHPAD when the task has no saved one, and the queue is read from QUEUE_FOLDER', async () => {
    const scratch = folder();
    const own = place({ task: { scratchpad: null } });
    expect((await hook(own, { env: { ...SET, QUEUE_SCRATCHPAD: scratch } })).note).toBe(`page-shots: 4 pictures in ${path.join(scratch, 'A-1', 'page-shots', 'index.html')}`);
    // The project's own queue names another folder.
    const queue = folder({ 'queue.json': JSON.stringify({ tasks: [{ id: 'A-1', scratchpad: scratch }] }) });
    const p = place();
    expect((await hook(p, { env: { ...SET, QUEUE_FOLDER: queue } })).note).toContain(path.join(scratch, 'A-1', 'page-shots'));
    expect(fs.readdirSync(p.scratch)).toEqual([]);
  });

  it('a new page has only the after picture, and the note says so', async () => {
    const before = { shots: [{ page: '/', width: 1440, file: 'home-1440-before.png' }, { page: '/cart', width: 1440, status: 404 }] };
    const p = place();
    const { note } = await hook(p, { sides: { before } });
    expect(note).toMatch(/^page-shots: 3 pictures in .*\. Only an after picture, the page is new: \/cart$/);
    expect(fs.readdirSync(path.join(p.scratch, 'A-1', 'page-shots')).sort()).toEqual(['cart-1440-after.png', 'home-1440-after.png', 'home-1440-before.png', 'index.html']);
  });

  it('a page that answers an error is named with its side, and is not called new', async () => {
    const shots = (status: number) => ({ shots: [{ page: '/cart', width: 1440, status }] });
    const { note } = await hook(place(), { sides: { before: shots(500), after: shots(404) } });
    expect(note).toBe('page-shots: no pictures. After: /cart answers 404. Before: /cart answers 500');
    const thrown = await hook(place(), { sides: { after: { shots: [{ page: '/', width: 1440, error: 'page.goto: Timeout' }] } } });
    expect(thrown.note).toMatch(/After: \/ page\.goto: Timeout/);
  });

  it('two pages never share a name, and a long address is cut', () => {
    const slugs = PS.pagesFrom('http://a:1/x/y http://a:1/X-Y http://a:1/ http://a:1/#/ http://a:1/' + 'long/'.repeat(40)).map((g: Any) => g.slug);
    expect(slugs.slice(0, 4)).toEqual(['x-y', 'x-y-2', 'home', 'home-2']);
    expect(slugs[4].length).toBeLessThanOrEqual(60);
  });

  it('the query and the hash of an address are used, but are in no name and no note', () => {
    const pages = PS.pagesFrom('http://a:1/x?token=fake-1 http://a:1/x?token=fake-2#fake-3');
    expect(pages).toEqual([
      { url: 'http://a:1/x?token=fake-1', path: '/x', slug: 'x' },
      { url: 'http://a:1/x?token=fake-2#fake-3', path: '/x (2)', slug: 'x-2' },
    ]);
  });
});

describe('index.html', () => {
  type Token = { tag: string; at: Record<string, string>; text: string };
  /** The page as a browser takes it apart: tags with their attributes, and texts. Anything else fails the test. */
  function tokens(html: string): Token[] {
    const plain = (t: string) => t.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
    const re = /<(\/?[a-z]\w*|!doctype html)((?: [\w-]+="[^"<>]*")*)>|([^<>]+)/gy;
    const found: Token[] = [];
    let end = 0;
    for (const m of html.matchAll(re)) {
      const at = Object.fromEntries([...(m[2] ?? '').matchAll(/ ([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, plain(value)]));
      found.push({ tag: m[1] ?? '', at, text: plain(m[3] ?? '') });
      end = m.index + m[0].length;
    }
    expect(html.slice(end)).toBe('');
    return found;
  }
  /** The page of a run. */
  async function page(sides: Any, env: Any = {}) {
    const p = place();
    const { note } = await hook(p, { sides, env: { ...SET, ...env } });
    const file = path.join(p.scratch, 'A-1', 'page-shots', 'index.html');
    expect(note).toContain(file);
    const html = fs.readFileSync(file, 'utf8');
    return { html, dir: path.dirname(file), all: tokens(html) };
  }
  const textsOf = (all: Token[], tag: string) => all.flatMap((t, i) => (t.tag === tag ? [all[i + 1].text] : []));
  /** Each heading with its two halves in order: the picture, or the text in its place. */
  function pairs(all: Token[]) {
    const rows: string[][] = [];
    all.forEach((t, i) => {
      if (t.tag === 'h2') rows.push([all[i + 1].text]);
      if (t.tag === 'img') rows.at(-1)?.push(t.at.src);
      if (t.tag === 'p') rows.at(-1)?.push(all[i + 1].text);
    });
    return rows;
  }

  it('before is left and after is right for each page and width, and the pictures are files beside it', async () => {
    const { all, html, dir } = await page({}, { PAGE_SHOTS_WIDTHS: '1440,390' });
    expect(pairs(all)).toEqual(
      ['1440', '390'].flatMap((w) => [['/', 'home'], ['/cart', 'cart']].map(([at, slug]) => [`${at} at ${w} px`, `${slug}-${w}-before.png`, `${slug}-${w}-after.png`])),
    );
    expect(textsOf(all, 'figcaption')).toEqual(Array(4).fill(['Before', 'After']).flat());
    for (const img of all.filter((t) => t.tag === 'img')) expect(fs.existsSync(path.join(dir, img.at.src)), img.at.src).toBe(true);
    expect(html).not.toMatch(/https?:|<script|<link|@import/); // nothing from a network
    expect(html).toContain('color-scheme: light dark');
  });

  it('a new page and a failed one are named, at the top and where the picture would be', async () => {
    const before = { shots: [{ page: '/', width: 1440, status: 500 }, { page: '/cart', width: 1440, status: 404 }] };
    const { all } = await page({ before });
    expect(pairs(all)).toEqual([['/ at 1440 px', 'No picture: the page answers 500', 'home-1440-after.png'], ['/cart at 1440 px', 'No picture: the page is new', 'cart-1440-after.png']]);
    expect(textsOf(all, 'li')).toEqual(['Only an after picture, the page is new: /cart', 'Before: / answers 500']);
    const down = await page({ before: { down: 'ended with exit 1: boom' } });
    expect(pairs(down.all)[0][1]).toBe('No picture: the app ended with exit 1: boom');
  });

  it('a text from the app or an address is text, never a tag or an attribute', async () => {
    const [open, close, quote] = [60, 62, 34].map((n) => String.fromCharCode(n));
    const tag = `${quote}${close}${open}img src=x onerror=alert(1)${close}`;
    const after = { shots: [{ page: `/${tag}`, width: 1440, file: 'home-1440-after.png' }, { page: '/cart', width: 1440, error: tag }] };
    const { all } = await page({ after, before: { down: tag } });
    const pictures = all.filter((t) => t.tag === 'img');
    expect(pictures.map((t) => t.at)).toEqual([{ src: 'home-1440-after.png', alt: `/${tag} at 1440 px, after` }]);
    expect(pairs(all)[1]).toEqual(['/cart at 1440 px', `No picture: the app ${tag}`, `No picture: ${tag}`]);
  });
});

describe('a run that does not get there', () => {
  it('the app does not start in time: a note, and no pictures', async () => {
    const p = place();
    expect((await hook(p, { sides: { after: { down: 'did not answer in 120 s and was stopped' }, before: {} } })).note).toBe('page-shots: no pictures: the app did not answer in 120 s and was stopped');
    expect(fs.existsSync(path.join(p.scratch, 'A-1', 'page-shots'))).toBe(false);
  });

  it('only the base commit does not start: the after pictures, and the note says so', async () => {
    expect((await hook(place(), { sides: { before: { down: 'ended with exit 1: boom' } } })).note).toMatch(/2 pictures in .*\. No before pictures: on the base commit the app ended with exit 1: boom$/);
  });

  it('a missing browser, the time limit, a server that is already there, and what could not be cleaned up', async () => {
    const after = { noBrowser: true };
    expect((await hook(place(), { sides: { after } })).note).toMatch(/browsers of Playwright are not installed\. Run: npx playwright install$/);
    expect((await hook(place(), { result: { timedOut: true }, env: { ...SET, PAGE_SHOTS_SEC: '20' } })).note).toMatch(/no pictures: stopped after 20 s with everything it started\. PAGE_SHOTS_SEC sets the limit \(at most 570\)/);
    expect((await hook(place(), { result: { busy: 'localhost:4173' } })).note).toMatch(/something already answers at localhost:4173/);
    expect((await hook(place(), { result: { error: 'spawn failed' } })).note).toMatch(/could not run: spawn failed/);
    expect((await hook(place(), { result: { left: [{ tree: '/tmp/x/after', links: [] }] } })).note).toMatch(/^page-shots: could not remove \/tmp\/x\/after: run git worktree remove --force on it\. 4 pictures in/);
    expect((await hook(place(), { result: { answering: 'localhost:4173' } })).note).toMatch(/something still answers at localhost:4173, most likely a server your app left running: end it yourself\. 4 pictures in/);
    expect((await hook(place(), { result: { unchecked: true } })).note).toMatch(/could not check whether the app left a process running/);
  });

  it('a worktree with a link that is still there: the note never says to force it, and names the link to remove first', async () => {
    const link = '/tmp/x/after/node_modules';
    const { note } = await hook(place(), { result: { left: [{ tree: '/tmp/x/after', links: [link] }] } });
    expect(note).toContain(`could not remove /tmp/x/after, and do not force it: a link in it leads to your real files. First remove only the link: ${process.platform === 'win32' ? 'cmd /c rmdir' : 'rm'} "${link}"`);
    expect(note).not.toContain('--force');
  });

  it('two worktrees with links: one warning, and both links stand in the 300 characters a note keeps', async () => {
    const links = ['after', 'before'].map((side) => `C:\\Users\\someone\\AppData\\Local\\Temp\\rs-page-shots-AbC123\\${side}\\node_modules`);
    const { note } = await hook(place(), { result: { left: [{ tree: 'C:\\x\\plain', links: [] }, ...links.map((l) => ({ tree: path.win32.dirname(l), links: [l] }))] } });
    const kept = note.slice(0, 300);
    for (const l of links) expect(kept).toContain(`"${l}"`);
    expect(kept.match(/force/g)).toHaveLength(1);
    expect(note).toContain('could not remove C:\\x\\plain: run git worktree remove --force on it');
  });
});

describe('ending what the run started', () => {
  const ended = (pid: number, from: number, to: number) => ({ child: { pid, exitCode: 0, signalCode: null }, from, to });
  const living = (pid: number) => ({ child: { pid, exitCode: null, signalCode: null }, from: 1 });

  it('Windows: a living run is ended with its tree, and of an ended one only the children it started itself', () => {
    const kills: number[] = [];
    const asked: number[][] = [];
    const children = (pids: number[]) => (asked.push(pids), [{ pid: 71, parent: 7, created: 150 }, { pid: 72, parent: 7, created: 999 }]);
    const r = PS.endAll([living(5), ended(7, 100, 200)] as Any, { windows: true, kill: (p: number) => (kills.push(p), true), children });
    expect(r).toEqual({ stuck: [], unchecked: false });
    expect([kills, asked]).toEqual([[5, 71], [[7]]]);
  });

  it('Windows: a child that could not be ended is stuck only when it still lives; no answer is said', () => {
    const child = [{ pid: 71, parent: 7, created: 150 }];
    const run = (...lists: Any[]) => PS.endAll([ended(7, 100, 200)] as Any, { windows: true, kill: () => false, children: () => lists.shift() });
    expect(run(child, child)).toEqual({ stuck: [71], unchecked: false });
    expect(run(child, [])).toEqual({ stuck: [], unchecked: false });
    expect(run(child, null)).toEqual({ stuck: [71], unchecked: false });
    expect(run(null)).toEqual({ stuck: [], unchecked: true });
  });

  it('elsewhere: a living run and all below it get the signal, and an ended one only its group', () => {
    const sent: number[] = [];
    expect(PS.endAll([living(5), ended(7, 100, 200)] as Any, { windows: false, send: (p: number) => sent.push(p), under: () => [6] } as Any)).toEqual({ stuck: [], unchecked: false });
    expect(sent).toEqual([-5, 5, -6, 6, -7]);
  });

  it('the list of children is read only when Windows gave all of it', () => {
    const said = (stdout: string, status = 0) => PS.childrenOf([7], (() => ({ stdout, status })) as Any);
    expect(said('71 7 150\r\n72 7 160\r\nend\r\n')).toEqual([{ pid: 71, parent: 7, created: 150 }, { pid: 72, parent: 7, created: 160 }]);
    expect(said('end\r\n')).toEqual([]);
    expect(said('71 7 150\r\n')).toBeNull();
    expect(said('end', 1)).toBeNull();
  });
});

describe('removing a worktree', () => {
  const refuses = () => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
  };
  /** A worktree with a real link to a folder that stands for node_modules. */
  function linked() {
    const real = folder({ 'a/index.js': 'x' });
    const tree = path.join(folder({ 'after/app.js': '' }), 'after');
    const link = path.join(tree, 'node_modules');
    fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    return { tree, link, target: path.join(real, 'a/index.js'), git: vi.fn(() => ({ status: 0, stdout: '' })) };
  }

  it('takes the link and the folder, never what the link leads to', () => {
    const w = linked();
    expect(PS.removeTree({ tree: w.tree, links: [w.link] }, { git: w.git })).toBeNull();
    expect([fs.existsSync(w.tree), fs.existsSync(w.target)]).toEqual([false, true]);
    expect(w.git).toHaveBeenCalledWith('worktree', 'remove', '--force', '--force', w.tree);
  });

  it('falls back to rmdir when unlink refuses the link', () => {
    const w = linked();
    const rmdirSync = vi.fn((p: string) => fs.unlinkSync(p)); // as rmdir does with a junction
    expect(PS.removeTree({ tree: w.tree, links: [w.link] }, { git: w.git, io: { ...fs, unlinkSync: refuses, rmdirSync } })).toBeNull();
    expect(rmdirSync.mock.calls).toEqual([[w.link]]);
    expect([fs.existsSync(w.tree), fs.existsSync(w.target)]).toEqual([false, true]);
  });

  it('a link that stays stops everything: no delete, no forced removal by git', () => {
    const w = linked();
    const io = { ...fs, unlinkSync: refuses, rmdirSync: refuses, rmSync: vi.fn() };
    expect(PS.removeTree({ tree: w.tree, links: [w.link] }, { git: w.git, io })).toEqual({ tree: w.tree, links: [w.link] });
    expect(io.rmSync).not.toHaveBeenCalled();
    expect(w.git).not.toHaveBeenCalled();
    expect(fs.existsSync(w.target)).toBe(true);
  });

  it('a folder that cannot be deleted is not forced either', () => {
    const w = linked();
    expect(PS.removeTree({ tree: w.tree, links: [w.link] }, { git: w.git, io: { ...fs, rmSync: refuses } })).toEqual({ tree: w.tree, links: [] });
    expect(w.git).not.toHaveBeenCalled();
  });
});

describe('the parts of the run', () => {
  it('nothing starts when the run is over', () => {
    const runs: Any[] = [];
    expect(() => PS.startIn(runs, () => true, 'no-such-program', [])).toThrow('the run is over');
    expect(runs).toEqual([]);
  });

  it('what an ended process left behind is its own only when it was created while that process lived', () => {
    const rows = [[1, 50, 100], [2, 50, 150], [3, 50, 200], [4, 50, 99], [5, 50, 201], [6, 51, 150]].map(([pid, parent, created]) => ({ pid, parent, created }));
    expect(PS.leftBehind(rows, [{ pid: 50, from: 100, to: 200 }])).toEqual([1, 2, 3]);
  });

  it('a link or a file goes only where the worktree has nothing, and never through a link of the commit', () => {
    const outside = folder({ 'x': '' });
    const tree = folder({ 'web/node_modules': 'a file the commit has', 'file': '' });
    for (const name of ['node_modules', 'linked']) fs.symlinkSync(outside, path.join(tree, name), process.platform === 'win32' ? 'junction' : 'dir');
    for (const rel of ['node_modules', 'web/node_modules', 'linked/node_modules', 'file/node_modules']) expect(PS.ownPlace(tree, rel), rel).toBeNull();
    expect(fs.readdirSync(outside)).toEqual(['x']);
    expect(PS.ownPlace(tree, 'new/deep/node_modules')).toBe(path.join(tree, 'new', 'deep', 'node_modules'));
    expect(fs.readdirSync(path.join(tree, 'new', 'deep'))).toEqual([]);
  });

  /** shoot() with a stand-in for the library: launch gives text back as its error, or goto does. */
  async function shoot(where: 'launch' | 'goto', text: string) {
    const throws = `async () => { throw new Error(${JSON.stringify(text)}); }`;
    const page = `{ goto: ${throws}, close: async () => {} }`;
    const browser = `{ close: async () => {}, newContext: async () => ({ close: async () => {}, newPage: async () => (${page}) }) }`;
    const dir = folder({ 'pw/index.js': `exports.chromium = { launch: ${where === 'launch' ? throws : `async () => (${browser})`} };` });
    const file = path.join(dir, 'after.json');
    await PS.shoot({ playwright: path.join(dir, 'pw'), pages: PS.pagesFrom('http://a:1/x?token=fake-1'), widths: [800], dir, side: 'after', file });
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  it('a browser that is not installed is told from another launch error (the texts are from Playwright 1.6x)', async () => {
    const missing = [
      "browserType.launch: Executable doesn't exist at C:\\no-such-folder\\chromium_headless_shell-1248\\chrome-headless-shell-win64\\chrome-headless-shell.exe\n╔═════╗\n║ Looks like Playwright was just installed or updated.       ║",
      "browserType.launch: Chromium distribution 'chrome-canary' is not found at C:\\x\\chrome.exe",
      'browserType.launch: \n╔═════╗\n║ Host system is missing dependencies to run browsers. ║',
    ];
    for (const text of missing) expect(await shoot('launch', text), text).toEqual({ noBrowser: true });
    const other = "browserType.launch: Target page, context or browser has been closed\nExecutable doesn't exist at x";
    await expect(shoot('launch', other)).rejects.toThrow('has been closed');
  });

  it('an error of Playwright that holds the address is told without its query', async () => {
    const { shots } = await shoot('goto', 'page.goto: net::ERR_ABORTED at http://me:fake-2@a:1/x?token=fake-1#fake-3\nCall log');
    expect(shots).toEqual([{ page: '/x', width: 800, error: 'page.goto: net::ERR_ABORTED at http://a:1/x Call log' }]);
  });

  it("an address with a ' in its password, path or query is cut as a whole", async () => {
    const q = String.fromCharCode(39);
    for (const [address, bare] of [[`http://me:fake${q}a@b@a:1/x`, 'http://a:1/x'], [`http://a:1/it${q}s?token=fake-1`, `http://a:1/it${q}s`], [`http://a:1/x?q=it${q}s&token=fake-1`, 'http://a:1/x']]) {
      const { shots } = await shoot('goto', `page.goto: failed at ${address} now`);
      expect(shots[0].error).toBe(`page.goto: failed at ${bare} now`);
    }
  });

  it('several addresses that stand together: the user part of each one is cut', async () => {
    const all = ['http://a', 'http://me:fake-1@b', 'https://me:fake-2@c/x'];
    const { shots } = await shoot('goto', `page.goto: failed at ${all.map((x) => `'${x}'`).join(',')} now`);
    expect(shots[0].error).toBe("page.goto: failed at 'http://a','http://b','https://c/x' now");
  });
});

describe('the job', () => {
  it('links the shared folders of the worktree and copies the files of worktree.copyFiles, never from outside the project', async () => {
    const config = JSON.stringify({ sharedLinks: ['node_modules', 'web/node_modules', '../up', 'missing'], worktree: { copyFiles: ['.env.local', '../x', '/etc/x', 'gone', '.git/config'] } });
    const p = place({ config, tree: { [CLI]: '', 'web/node_modules/a/x': '' } });
    fs.writeFileSync(path.join(p.root, '.env.local'), 'A=1');
    const { job } = (await hook(p)).jobs[0];
    expect(job.links).toEqual([{ rel: 'node_modules', from: path.join(p.dir, 'node_modules') }, { rel: 'web/node_modules', from: path.join(p.dir, 'web', 'node_modules') }]);
    expect(job.copies).toEqual([{ rel: '.env.local', from: path.join(p.root, '.env.local') }]);
  });

  it('the app gets no secrets and nothing that points to the queue; PAGE_SHOTS_ENV brings back a secret it names', async () => {
    const env = { ...SET, PATH: '/bin', GITHUB_TOKEN: 'fake-1', DB_PASSWORD: 'fake-2', QUEUE_TIME_LOG: 'x', GIT_DIR: '/x', PAGE_SHOTS_ENV: 'db_password,QUEUE_TIME_LOG' };
    const got = (await hook(place(), { env })).jobs[0].env;
    expect(got).toMatchObject({ PATH: '/bin', DB_PASSWORD: 'fake-2', BROWSER: 'none' });
    for (const name of ['GITHUB_TOKEN', 'QUEUE_TIME_LOG', 'GIT_DIR']) expect(got, name).not.toHaveProperty(name);
  });

  it('drops what lib/gateEnv.js drops: the rules are the same text, and give the same environment', () => {
    const rules = (file: string) => {
      const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const [from, to] = [text.indexOf('/** Never dropped'), text.indexOf('\n}\n', text.indexOf('\nfunction dropReason('))];
      expect(from > 0 && to > from, file).toBe(true);
      return text.slice(from, to);
    };
    expect(rules(path.join(HC.SAMPLE_DIR, 'page-shots.mjs'))).toBe(rules(path.join(LIB, 'gateEnv.js')));
    const env = Object.fromEntries([...GV.KEEP, ...GV.SECRET_NAMES, 'PLAIN'].map((n: string) => [n, 'v']));
    expect(PS.testEnv(env, folder())).toEqual(GV.gateEnv(env).env);
  });

  it('a limit that is no number above 0 is the default, and a long one is cut', () => {
    expect(['', 'x', '0', '-5', undefined, '12', '9999'].map((v) => PS.limitFrom({ PAGE_SHOTS_SEC: v }))).toEqual([300, 300, 300, 300, 300, 12, 570]);
  });
});
