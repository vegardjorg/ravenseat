// =============================================================
// pluginFetch.test.ts: `ravenseat plugins add|update|remove` (lib/pluginFetch.js and cli/hooks.mjs, PLUGIN-FETCH-1).
//
// Locks: (1) before the yes only ravenseat-plugin.json is read, and the archive that is fetched is the commit that was
// shown; (2) Add and turn on gives exactly the ticked powers, Add only gives none, and the manifest alone never gives one;
// (3) an update shows the changed files, keeps the powers given and asks only about new ones; (4) remove turns it off and
// keeps an edited copy; (5) an archive with a path outside the folder, a link, a device name, too many files or too much
// data is refused and nothing is written; (6) a stop halfway leaves no half plugin and no powers, and a rollback never loses
// the old version; (7) a link means a branch, a tag or a full commit id, and only the last may come from a fork; (8) a power
// with no answer yet is asked about, and enable gives powers back only to the files that were added; (9) no code is hidden
// in a diff, and no private file is taken from a folder; (10) a name counts only as it is spelled, and after a remove no entry
// runs the plugin; (11) watching starts and stops only after the config write, and add and update start the background reader.
//
// The network is a local stand-in (github() below): it answers from an object, and any other address throws. No child
// process and no real network.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { cmdHooks, hooksMain } from '../../../../plugin/scripts/orchestrator/cli/hooks.mjs';
import { hooksToggle, pluginAction } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PF = require(`${LIB}/pluginFetch.js`);
const UH = require(`${LIB}/userHooks.js`);

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const SHA1 = '1'.repeat(40);
const SHA2 = '2'.repeat(40);
const LINK = 'https://github.com/acme/slack-merged';
const NAME = 'slack-merged';
const MANIFEST = 'ravenseat-plugin.json';
const base = { format: 1, name: NAME, version: '1.0.0', title: 'Slack message on merge', author: 'Acme', run: ['node', 'index.mjs'], events: ['after.merge'] };
const json = (v: Any) => JSON.stringify(v, null, 2);
const treeOf = (manifest: Any, more: Any = {}) => ({ [MANIFEST]: json(manifest), 'index.mjs': '// one\n', ...more });

function tempDir(name: string) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `rs-fetch-${name}-`)));
  temps.push(dir);
  return dir;
}
function project(config: Any = { baseBranch: 'main' }) {
  const root = tempDir('project');
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, json(config));
  return { root, configFile };
}
const readConfig = (p: Any) => JSON.parse(fs.readFileSync(p.configFile, 'utf8'));
const pluginDir = (p: Any, name = NAME) => path.join(p.root, '.ravenseat', 'hooks', name);
/** Every file under the project except the config, as relative paths. */
function written(p: Any) {
  const all = fs.existsSync(path.join(p.root, '.ravenseat')) ? (fs.readdirSync(path.join(p.root, '.ravenseat'), { recursive: true }) as string[]) : [];
  return all.filter((f) => fs.statSync(path.join(p.root, '.ravenseat', f)).isFile()).map((f) => f.split(path.sep).join('/'));
}

// ---- A tar.gz as `git archive` writes it -----------------------------------------------------------------------------

function tarEntry(name: string, data: Buffer, type = '0', link = '') {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  h.write('00000000000\0', 136);
  h.write(type, 156);
  h.write(link, 157, 100);
  h.write('ustar\0' + '00', 257);
  h.write('        ', 148);
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([h, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
function pax(key: string, value: string, type: 'g' | 'x') {
  const rest = ` ${key}=${value}\n`;
  let n = rest.length + 2;
  while (String(n).length + Buffer.byteLength(rest) !== n) n = String(n).length + Buffer.byteLength(rest);
  return tarEntry('pax_header', Buffer.from(`${n}${rest}`), type);
}
/** files: relative path to text; extra: raw entries after them. */
function archive(sha: string, files: Record<string, string>, extra: Buffer[] = [], top = `slack-merged-${sha}`) {
  const rows = Object.entries(files).map(([rel, text]) => {
    const name = `${top}/${rel}`;
    const e = tarEntry(name.slice(0, 99), Buffer.from(text));
    return name.length > 99 ? Buffer.concat([pax('path', name, 'x'), e]) : e;
  });
  return zlib.gzipSync(Buffer.concat([pax('comment', sha, 'g'), tarEntry(`${top}/`, Buffer.alloc(0), '5'), ...rows, ...extra, Buffer.alloc(1024)]));
}

/**
 * The stand-in: refs (HEAD and branches, name to sha), trees (sha to files) and archives (one that is not the tree's).
 * tags: name to { type, sha }, and tagObjects: a tag object's sha to what it points at. loose: what only the commits
 * address knows, as GitHub's does (short ids, pull requests). onMain: the commits the default branch holds.
 */
function github({ refs, trees, archives = {}, repo = 'acme/slack-merged', tags = {}, tagObjects = {}, loose = {}, onMain = [] }: Any) {
  const calls: { url: string; init: Any }[] = [];
  const answer = (v: Any) => (v ? new Response(JSON.stringify(v)) : new Response('{}', { status: 404 }));
  const fetchImpl = async (url: string, init: Any) => {
    calls.push({ url, init });
    const api = `https://api.github.com/repos/${repo}/commits/`;
    const at = decodeURIComponent(url).split(`https://api.github.com/repos/${repo}/`)[1] ?? '';
    const [, kind, name] = /^git\/ref\/(heads|tags)\/(.+)$/.exec(at) ?? [];
    if (kind) {
      const object = kind === 'tags' ? tags[name] : name !== 'HEAD' && refs[name] && { type: 'commit', sha: refs[name] };
      return answer(object && { ref: `refs/${kind}/${name}`, object });
    }
    if (at.startsWith('git/tags/')) return answer(tagObjects[at.slice(9)] && { object: tagObjects[at.slice(9)] });
    if (at.startsWith('compare/HEAD...')) {
      const sha = at.slice(15).split('?')[0];
      return answer({ merge_base_commit: { sha: onMain.includes(sha) ? sha : '0'.repeat(40) } });
    }
    const raw = `https://raw.githubusercontent.com/${repo}/`;
    const tgz = `https://codeload.github.com/${repo}/tar.gz/`;
    if (url.startsWith(api)) {
      const asked = decodeURIComponent(url.slice(api.length));
      const sha = refs[asked] ?? loose[asked];
      return sha ? new Response(sha) : new Response('{}', { status: 404 });
    }
    if (url.startsWith(raw)) {
      const [sha, ...rest] = url.slice(raw.length).split('/');
      const text = trees[sha]?.[rest.join('/')];
      return text === undefined ? new Response('404', { status: 404 }) : new Response(text);
    }
    if (url.startsWith(tgz)) {
      const sha = url.slice(tgz.length);
      return new Response(archives[sha] ?? archive(sha, trees[sha]));
    }
    if (/^https:\/\/(api|raw|codeload)\./.test(url)) return new Response('{}', { status: 404 });
    throw new Error(`not in the stand-in: ${url}`);
  };
  return { fetchImpl, calls, urls: () => calls.map((c) => c.url) };
}
const oneCommit = (manifest: Any = base, more: Any = {}) => github({ refs: { HEAD: SHA1, main: SHA1 }, trees: { [SHA1]: treeOf(manifest, more) } });

/** The command as the terminal runs it; answers: what the user types, in order (none: there is no terminal). */
async function cli(p: Any, args: string[], gh: Any, answers: string[] | null = null, more: Any = {}) {
  const lines: string[] = [];
  const asked: string[] = [];
  const left = [...(answers ?? [])];
  const ask = async (q: string) => {
    asked.push(q);
    if (!left.length) throw new Error(`no answer for: ${q}`);
    return left.shift();
  };
  const code = await hooksMain(args, { cfg: readConfig(p), ...p, out: (l: string) => lines.push(l), env: {}, trackHere: null, ask, interactive: answers !== null, cwd: p.root, io: { fetchImpl: gh?.fetchImpl ?? noNetwork }, ...more });
  return { code, lines, asked, left, text: lines.join('\n') };
}
const noNetwork = async () => {
  throw new TypeError('fetch failed');
};

describe('add: look first, then the exact commit (acceptance 1)', () => {
  it('reads only the manifest before the yes, shows source and commit, and fetches that commit', async () => {
    const p = project();
    const gh = oneCommit({ ...base, env: [{ name: 'SLACK_WEBHOOK_URL', required: true, help: 'a webhook' }], wants: [{ power: 'approve', why: 'to pass small tasks' }] });
    let before: string[] = [];
    const r = await cli(p, ['add', LINK], gh, null, {
      interactive: true,
      ask: async (q: string) => {
        if (/trust/.test(q)) before = [...gh.urls(), ...written(p)];
        return /trust/.test(q) ? 'a' : '';
      },
    });
    expect(r.code).toBe(0);
    expect(before).toEqual([`https://api.github.com/repos/acme/slack-merged/commits/HEAD`, `https://raw.githubusercontent.com/acme/slack-merged/${SHA1}/${MANIFEST}`]);
    expect(gh.urls().slice(2)).toEqual([`https://codeload.github.com/acme/slack-merged/tar.gz/${SHA1}`]);
    for (const part of [`Source: ${LINK}`, `Commit: ${SHA1}`, 'Slack message on merge', 'Acme', 'after.merge', 'SLACK_WEBHOOK_URL', 'to pass small tasks', 'runs with your rights']) expect(r.text).toContain(part);
    expect(readConfig(p).plugins[NAME]).toMatchObject({ on: true, may: ['approve'], source: LINK, commit: SHA1 });
    expect(written(p).sort()).toEqual([`hooks/${NAME}/index.mjs`, `hooks/${NAME}/${MANIFEST}`]);
  });

  it('the requests hold no token and nothing about the project or the user', async () => {
    const p = project({ baseBranch: 'main', projectName: 'secret-project' });
    const gh = oneCommit();
    await cli(p, ['add', LINK, '--yes'], gh);
    expect(gh.calls).toHaveLength(3);
    for (const c of gh.calls) {
      expect(Object.keys(c.init.headers).sort()).toEqual(['accept', 'user-agent']);
      expect(c.init.headers['user-agent']).toBe('ravenseat');
      expect(c.init).toMatchObject({ redirect: 'manual' });
      expect(JSON.stringify([c.url, c.init.headers])).not.toMatch(/secret-project|authorization|token/i);
    }
  });

  it('a manifest in the fetched commit that is not the one shown is refused', async () => {
    const p = project();
    const gh = github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: treeOf(base) }, archives: { [SHA1]: archive(SHA1, treeOf({ ...base, wants: ['push'] })) } });
    const r = await cli(p, ['add', LINK, '--yes'], gh);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/not the one that was shown/);
    expect(written(p)).toEqual([]);
    expect(readConfig(p)).toEqual({ baseBranch: 'main' });
  });

  it('an agent file is read and scanned before the yes, and one in the fetched commit that is not the one shown is refused', async () => {
    const file = 'agents/sums.md';
    const agent = (body: string) => ({ [file]: `---\nname: sums\ndescription: Checks sums.\ntools: Read, Bash\n---\n\n${body}\n` });
    const brings = { ...base, needs: ['types'], reviewers: [file] };
    const tree = treeOf(brings, agent('Check the sums.'));
    const p = project();
    const gh = github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: tree } });
    const r = await cli(p, ['add', LINK, '--yes'], gh);
    expect(r.code, r.text).toBe(0);
    expect(gh.urls()[2]).toBe(`https://raw.githubusercontent.com/acme/slack-merged/${SHA1}/${file}`);
    expect(r.text).toMatch(/tools: Read, Bash\n +scan: yellow\n[\s\S]* yellow, line 4: unrestricted Bash/);

    const other = project();
    const swapped = github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: tree }, archives: { [SHA1]: archive(SHA1, treeOf(brings, agent('Check nothing.'))) } });
    const no = await cli(other, ['add', LINK, '--yes'], swapped);
    expect(no.text).toMatch(/not the ones you were shown/);
    expect([no.code, written(other)]).toEqual([1, []]);
  });

  it('an archive of another commit is refused', async () => {
    const p = project();
    const gh = github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: treeOf(base) }, archives: { [SHA1]: archive(SHA2, treeOf(base)) } });
    const r = await cli(p, ['add', LINK, '--yes'], gh);
    expect(r).toMatchObject({ code: 1 });
    expect(r.text).toMatch(/not commit 1111/);
    expect(written(p)).toEqual([]);
  });

  it('a link to a folder on a branch with a slash takes only that folder', async () => {
    const p = project();
    const trees = { [SHA1]: { 'README.md': 'x', ...Object.fromEntries(Object.entries(treeOf(base)).map(([k, v]) => [`plugins/slack/${k}`, v])) } };
    const gh = github({ refs: { 'feat/x': SHA1 }, trees });
    const r = await cli(p, ['add', `${LINK}/tree/feat/x/plugins/slack?tab=readme#top`, '--yes'], gh);
    expect(r.text).toContain(SHA1);
    expect(r.code).toBe(0);
    expect(written(p).sort()).toEqual([`hooks/${NAME}/index.mjs`, `hooks/${NAME}/${MANIFEST}`]);
    expect(readConfig(p).plugins[NAME].source).toBe(`${LINK}/tree/feat/x/plugins/slack`);
  });

  it('only https github.com is accepted, without a user name or port', async () => {
    const p = project();
    const bad = ['http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com.evil.example/a/b', 'https://me:pw@github.com/a/b', 'https://github.com:8443/a/b', 'git@github.com:a/b.git', 'ssh://github.com/a/b', 'https://github.com/a', 'https://github.com/a/b/issues/1', 'https://github.com/a/b/tree/main/%2e%2e%2fx'];
    for (const link of bad) {
      const gh = oneCommit();
      const r = await cli(p, ['add', link, '--yes'], gh);
      expect(r.code, link).toBe(1);
      expect(gh.calls, link).toEqual([]);
      expect(r.text, link).not.toContain('me:pw');
    }
    expect(written(p)).toEqual([]);
  });
});

describe('add: powers come only from the yes (acceptance 2 and 3)', () => {
  const wants = ['approve', { power: 'push', why: 'to publish' }, 'push-force', 'push-override', 'all', 'fly'];

  it('Add and turn on gives exactly the ticked powers', async () => {
    const p = project();
    const r = await cli(p, ['add', LINK], oneCommit({ ...base, events: ['after.merge', 'before.merge'], wants }), ['1,4,5', 'a']);
    expect(r.code).toBe(0);
    const cfg = readConfig(p);
    expect(cfg.plugins[NAME].may).toEqual(['push']);
    for (const ev of ['after.merge', 'before.merge']) expect(cfg.hooks[ev]).toEqual([{ plugin: NAME, cmd: ['node', `.ravenseat/hooks/${NAME}/index.mjs`], required: false, may: ['push'] }]);
    const { hooks, errors } = UH.readHooks(cfg);
    expect(errors).toEqual([]);
    expect(hooks['after.merge'][0].may).toEqual(['push']);
  });

  it.each([
    ['Enter', '', ['approve', 'push', 'push-override', 'all']],
    ['+3', '+3', ['approve', 'push', 'push-force', 'push-override', 'all']],
    ['+3 and unticks', '1,+3,4,5', ['push', 'push-force']],
    ['every wanted number', '1,2,3', ['push-override', 'all']],
    ['3 with and without the +', '3,+3', ['approve', 'push', 'push-override', 'all']],
  ])('push-force comes only from its own +: %s, then a', async (_what, ticks, given) => {
    const p = project();
    const r = await cli(p, ['add', LINK], oneCommit({ ...base, wants }), [ticks, 'a']);
    expect(r.code, r.text).toBe(0);
    for (const may of [readConfig(p).plugins[NAME].may, readConfig(p).hooks['after.merge'][0].may]) expect([...may].sort()).toEqual([...given].sort());
  });

  it('powersNow: the powers of one plugin on an entry or stored while off, and of any plugin with no name', () => {
    const { powersNow } = require('../../../../plugin/scripts/orchestrator/lib/pluginFetch.js');
    const cfg = {
      plugins: { a: { on: false, may: ['push-force', 'fly'] }, b: { on: true, may: ['queue'] } },
      hooks: { 'after.merge': [{ plugin: 'b', cmd: ['node', '.ravenseat/hooks/b/index.mjs'], may: ['queue', 'push-override'] }, { cmd: ['node', 'x.mjs'] }] },
    };
    const root = tempDir('powers');
    expect(powersNow(cfg, 'a', root)).toEqual(['push-force']);
    expect(powersNow(cfg, 'b', root)).toEqual(expect.arrayContaining(['queue', 'push-override']));
    expect(powersNow(cfg, 'gone', root)).toEqual([]);
    expect([...powersNow(cfg, null, root)].sort()).toEqual(['push-force', 'push-override', 'queue']);
    expect(powersNow({}, null, root)).toEqual([]);
  });

  it('the dialog names each panel and what it runs, with or without a terminal', async () => {
    const board = { panels: [{ name: 'cost', title: 'Cost per day', run: ['node', 'cost.mjs', '--days'] }, { name: 'late', title: 'Late tasks', run: ['node', 'late.mjs'] }] };
    const r = await cli(project(), ['add', LINK], oneCommit({ ...base, needs: ['panels'], board }));
    expect(r.lines.filter((l) => /Panel:/.test(l))).toEqual(['  Panel: Cost per day: node cost.mjs --days', '  Panel: Late tasks: node late.mjs']);
    expect((await cli(project(), ['add', LINK], oneCommit())).text).not.toContain('Panel:');
  });

  it('the dialog names the script that fetches issues and how often, and never says that such a plugin has no events', async () => {
    const m = { ...base, events: undefined, needs: ['issues'], issues: { run: ['node', 'issues.mjs'], every: '3h' } };
    const r = await cli(project(), ['add', LINK], oneCommit(m));
    expect(r.lines).toContain('  Fetches issues: node issues.mjs, by itself every 3h while it is on');
    expect(r.text).not.toContain('Events:');
  });

  it('Add only leaves it off with no power, and a later enable gives none', async () => {
    const p = project();
    const r = await cli(p, ['add', LINK], oneCommit({ ...base, wants }), ['', 'o']);
    expect(r.code).toBe(0);
    expect(readConfig(p)).toMatchObject({ plugins: { [NAME]: { on: false, may: [], source: LINK, commit: SHA1 } } });
    expect(readConfig(p).hooks).toBeUndefined();
    expect((await cli(p, ['enable', NAME], null)).code).toBe(0);
    expect(readConfig(p).hooks['after.merge'][0].may).toBeUndefined();
    expect(readConfig(p).plugins[NAME]).toMatchObject({ on: true, may: [] });
  });

  it('push-force has its own line, each strong power says what cannot be undone, and an unknown word is shown and not given', async () => {
    const p = project();
    const r = await cli(p, ['add', LINK], oneCommit({ ...base, wants }), ['', '']);
    const line = (w: string) => r.lines.filter((l) => new RegExp(`\\] (\\d+\\. )?${w}:`).test(l));
    for (const w of ['push-force', 'push-override', 'all']) {
      expect(line(w), w).toHaveLength(1);
      expect(line(w)[0], w).toMatch(/cannot be (undone|taken back)|lost for good/);
    }
    expect(line('push-force')[0]).toMatch(/^ {2}\[ \] 3\. /);
    expect(line('all')[0]).not.toMatch(/needs a newer Ravenseat/);
    expect(line('all')[0]).toContain('except push-force');
    expect(r.text).toMatch(/fly.*needs a newer Ravenseat, not given/);
    expect(r.text).toContain('Nothing was added');
    expect(r.code).toBe(0);
    expect(written(p)).toEqual([]);
    expect(readConfig(p).plugins).toBeUndefined();
  });

  it('without a terminal: --yes is needed, and only the powers named with --may are given', async () => {
    const p = project();
    const gh = oneCommit({ ...base, wants, may: ['push'] });
    const no = await cli(p, ['add', LINK], gh);
    expect(no.code).toBe(2);
    expect(no.text).toMatch(/--yes/);
    expect(written(p)).toEqual([]);
    for (const [may, why] of [['answer', /does not ask for answer/], ['fly', /cannot give fly/]] as const) {
      const r = await cli(p, ['add', LINK, '--yes', '--may', may], gh);
      expect(r.code, may).toBe(1);
      expect(r.text, may).toMatch(why);
      expect(readConfig(p).plugins, may).toBeUndefined();
      expect(written(p), may).toEqual([]);
    }
    const r = await cli(p, ['add', LINK, '--yes'], gh);
    expect(r.code).toBe(0);
    expect(readConfig(p).plugins[NAME].may).toEqual([]);
    expect(readConfig(p).hooks['after.merge'][0].may).toBeUndefined();
    expect((await cli(p, ['add', LINK, '--may', 'approve'], gh)).code).toBe(2);
  });

  it('add and update take --by owner (the owner step of a push past the rules), and no other name', async () => {
    const p = project();
    const m = { ...base, wants: ['push-force'] };
    expect((await cli(p, ['add', LINK, '--yes', '--may', 'push-force', '--by', 'claude'], oneCommit(m))).code).toBe(2);
    expect((await cli(p, ['add', LINK, '--yes', '--may', 'push-force', '--by'], oneCommit(m))).code).toBe(2);
    expect((await cli(p, ['add', LINK, '--yes', '--may', 'push-force', '--by', 'owner'], oneCommit(m))).text).toMatch(/Powers: push-force/);
    expect((await cli(p, ['update', NAME, '--yes', '--by', 'owner'], oneCommit(m))).code).toBe(0);
  });

  it.each(['push-force', 'push-override'])('without a terminal: --yes --may %s gives exactly that power', async (word) => {
    const p = project();
    const r = await cli(p, ['add', LINK, '--yes', '--may', word], oneCommit({ ...base, wants }));
    expect(r.code, r.text).toBe(0);
    expect(readConfig(p).plugins[NAME].may).toEqual([word]);
    expect(readConfig(p).hooks['after.merge'][0].may).toEqual([word]);
  });

  it('owner-answer is in the dialog, is not ticked, and comes only from its own + (all does not give it)', async () => {
    const m = { ...base, wants: ['approve', { power: 'owner-answer', why: 'to bring your answers' }, 'all'] };
    for (const [ticks, given] of [['', ['approve', 'all']], ['+2', ['approve', 'owner-answer', 'all']], ['1,2,3', []]] as [string, string[]][]) {
      const p = project();
      const r = await cli(p, ['add', LINK], oneCommit(m), [ticks, 'a']);
      expect(r.code, r.text).toBe(0);
      expect(r.text).toMatch(/\[ \] 2\. owner-answer: .*as yours/);
      expect(readConfig(p).plugins[NAME].may, ticks).toEqual(given);
    }
  });

  it('isTicked: every known power is ticked in advance except push-force and owner-answer', () => {
    const { isTicked } = require('../../../../plugin/scripts/orchestrator/lib/pluginFetch.js');
    const ticked = ['approve', 'push', 'push-override', 'all', 'push-force', 'owner-answer'].filter((power) => isTicked({ power, known: true }));
    expect(ticked).toEqual(['approve', 'push', 'push-override', 'all']);
    expect(isTicked({ power: 'fly', known: false })).toBe(false);
  });

  it('an old entry with powers for the same folder stops the add, so it cannot lend them to the new plugin', async () => {
    const hooks = { 'after.merge': [{ cmd: ['node', `.ravenseat/hooks/${NAME}/index.mjs`], may: ['push'] }] };
    const p = project({ hooks });
    const r = await cli(p, ['add', LINK, '--yes', '--off'], oneCommit());
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/plugins disable slack-merged/);
    expect(written(p)).toEqual([]);
    expect(readConfig(p)).toEqual({ hooks });
  });

  it('an answer that is no number in the list adds nothing', async () => {
    const p = project();
    const r = await cli(p, ['add', LINK], oneCommit({ ...base, wants }), ['7']);
    expect(r.text).toContain('Nothing was added');
    expect(readConfig(p).plugins).toBeUndefined();
  });

  it('a plugin this version cannot run can only be added, not turned on', async () => {
    const p = project();
    const gh = oneCommit({ ...base, needs: ['from-a-later-version'] });
    expect((await cli(p, ['add', LINK, '--yes'], gh)).text).toMatch(/needs a newer Ravenseat/);
    expect(readConfig(p).plugins).toBeUndefined();
    expect((await cli(p, ['add', LINK, '--yes', '--off'], gh)).code).toBe(0);
    expect(readConfig(p).plugins[NAME].on).toBe(false);
  });
});

describe('add from a folder', () => {
  function folder(manifest: Any = base) {
    const dir = tempDir('src');
    for (const [rel, text] of Object.entries(treeOf(manifest, { 'lib/a.mjs': 'a\n', '.git/config': '[core]\n' }))) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text as string);
    }
    return dir;
  }

  it('copies the files without .git, uses no network, and stores the folder as the source', async () => {
    const p = project();
    const dir = folder();
    const r = await cli(p, ['add', dir, '--yes'], null);
    expect(r.code).toBe(0);
    expect(written(p).sort()).toEqual([`hooks/${NAME}/index.mjs`, `hooks/${NAME}/lib/a.mjs`, `hooks/${NAME}/${MANIFEST}`]);
    const { source, commit } = readConfig(p).plugins[NAME];
    expect(path.resolve(p.root, source)).toBe(dir);
    expect(commit).toBeNull();
  });

  it('an update of a folder plugin sees an edited source, and is up to date without one', async () => {
    const p = project();
    const dir = folder();
    await cli(p, ['add', dir, '--yes'], null);
    expect((await cli(p, ['update', NAME], null)).text).toMatch(/up to date/);
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// two\n');
    expect((await cli(p, ['update', NAME, '--yes'], null)).code).toBe(0);
    expect(fs.readFileSync(path.join(pluginDir(p), 'index.mjs'), 'utf8')).toBe('// two\n');
  });

  it('a link in the folder is refused and nothing is written', async () => {
    const p = project();
    const dir = folder();
    fs.symlinkSync(tempDir('outside'), path.join(dir, 'out'), 'junction');
    const r = await cli(p, ['add', dir, '--yes'], null);
    expect(r).toMatchObject({ code: 1 });
    expect(r.text).toMatch(/out is a link/);
    expect(written(p)).toEqual([]);
  });

  it('a folder that is missing, has no manifest, or is the installed plugin itself gives one plain line', async () => {
    const p = project();
    expect((await cli(p, ['add', path.join(p.root, 'nope'), '--yes'], null)).text).toMatch(/no folder/i);
    expect((await cli(p, ['add', tempDir('empty'), '--yes'], null)).text).toMatch(/has no ravenseat-plugin\.json/);
    fs.mkdirSync(pluginDir(p), { recursive: true });
    for (const [rel, text] of Object.entries(treeOf(base))) fs.writeFileSync(path.join(pluginDir(p), rel), text as string);
    expect((await cli(p, ['add', pluginDir(p), '--yes'], null)).text).toMatch(/plugins enable/);
  });
});

describe('failure paths of a fetch: one plain line, nothing written (acceptance 5)', () => {
  const adds = async (gh: Any, more: Any = {}) => {
    const p = project();
    const r = await cli(p, ['add', LINK, '--yes'], gh, null, more);
    expect(r.code).toBe(1);
    expect(written(p)).toEqual([]);
    expect(readConfig(p)).toEqual({ baseBranch: 'main' });
    return r.lines.at(-1) as string;
  };
  const withExtra = (...extra: Buffer[]) => github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: treeOf(base) }, archives: { [SHA1]: archive(SHA1, treeOf(base), extra) } });
  const top = `slack-merged-${SHA1}`;
  const up = ['.', '.'].join('');
  const file = (name: string, type = '0', link = '') => tarEntry(name, Buffer.from(type === '0' ? 'x' : ''), type, link);

  it('no network, an unknown repository, a moved one and the request limit', async () => {
    expect(await adds({ fetchImpl: noNetwork })).toMatch(/Could not reach GitHub/);
    expect(await adds(github({ refs: {}, trees: {} }))).toMatch(/no public repository.*local folder/i);
    expect(await adds({ fetchImpl: async () => new Response(null, { status: 301 }) })).toMatch(/moved/);
    expect(await adds({ fetchImpl: async () => new Response('', { status: 403 }) })).toMatch(/limit/);
    expect(await adds({ fetchImpl: async () => new Response('', { status: 500 }) })).toMatch(/500/);
  });

  it('no manifest in the repository says what is missing', async () => {
    expect(await adds(github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: { 'README.md': 'x' } } }))).toMatch(/has no ravenseat-plugin\.json/);
    expect(await adds(github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: { [MANIFEST]: '{' } } }))).toMatch(/not valid JSON/);
    expect(await adds(oneCommit({ ...base, run: ['node', 'gone.mjs'] }))).toMatch(/gone\.mjs is missing/);
    expect(await adds(oneCommit({ ...base, name: 'diff-hygiene' }))).toMatch(/sample/);
    expect(await adds(oneCommit({ ...base, name: 'nul' }))).toMatch(/device name/);
  });

  it.each([
    ['a step up', `${top}/${up}/${up}/evil.mjs`, /outside/],
    ['a step up in the middle', `${top}/a/${up}/${up}/${up}/evil.mjs`, /outside/],
    ['an absolute path', '/evil.mjs', /outside/],
    ['a drive', 'C:/evil.mjs', /outside/],
    ['a backslash', `${top}/a\\${up}\\evil.mjs`, /outside/],
    ['a second top folder', 'other/evil.mjs', /outside/],
    ['a stream name', `${top}/index.mjs:evil`, /not safe/],
    ['a trailing dot', `${top}/evil.mjs.`, /not safe/],
    ['a device name', `${top}/NUL.txt`, /device name/],
    ['a device name in a folder', `${top}/lib/com1`, /device name/],
    ['a git folder', `${top}/.GIT/hooks/post-checkout`, /git folder/],
    ['the same name in other case', `${top}/INDEX.mjs`, /twice/],
  ])('%s is refused', async (_what, name, why) => {
    expect(await adds(withExtra(file(name)))).toMatch(why);
  });

  it('a long path from a pax header is checked too', async () => {
    expect(await adds(withExtra(pax('path', `${top}/${up}/${up}/evil.mjs`, 'x'), file(`${top}/fine.mjs`)))).toMatch(/outside/);
  });

  it('a symbolic link, a hard link, a device and an unknown kind are refused', async () => {
    expect(await adds(withExtra(file(`${top}/l`, '2', `${up}/${up}/x`)))).toMatch(/is a link/);
    expect(await adds(withExtra(file(`${top}/l`, '1', 'index.mjs')))).toMatch(/is a link/);
    expect(await adds(withExtra(file(`${top}/d`, '3')))).toMatch(/not a plain file/);
    expect(await adds(withExtra(file(`${top}/d`, 'S')))).toMatch(/not a plain file/);
  });

  it('too many files or too much data is refused with the limit', async () => {
    const lim = (limits: Any) => ({ io: { fetchImpl: oneCommit(base, { 'big.txt': 'x'.repeat(5000) }).fetchImpl, limits } });
    expect(await adds(null, lim({ files: 2 }))).toMatch(/more than 2 files/);
    expect(await adds(null, lim({ pluginBytes: 2048 }))).toMatch(/more than 2 KB/);
    expect(await adds(null, lim({ archiveBytes: 50 }))).toMatch(/more than 50 bytes/);
    expect(await adds(null, lim({ unpackedBytes: 4096 }))).toMatch(/more than 4 KB/);
    expect(await adds(null, lim({ manifestBytes: 20 }))).toMatch(/more than 20 bytes/);
  });

  it('a broken archive is refused', async () => {
    const whole = zlib.gunzipSync(archive(SHA1, treeOf(base)));
    const bent = Buffer.from(whole);
    bent[1024 + 5] ^= 1;
    for (const bytes of [Buffer.from('no gzip'), zlib.gzipSync(whole.subarray(0, whole.length - 1024)), zlib.gzipSync(bent)])
      expect(await adds(github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: treeOf(base) }, archives: { [SHA1]: bytes } }))).toMatch(/could not be read/);
  });

  it('a long file name inside the folder still works', async () => {
    const p = project();
    const long = `lib/${'d'.repeat(60)}/${'f'.repeat(60)}.mjs`;
    expect((await cli(p, ['add', LINK, '--yes'], oneCommit(base, { [long]: 'x' }))).code).toBe(0);
    expect(written(p)).toContain(`hooks/${NAME}/${long}`);
  });

  it('a .ravenseat that is a link is refused, so nothing lands outside the project', async () => {
    const p = project();
    const outside = tempDir('outside');
    fs.symlinkSync(outside, path.join(p.root, '.ravenseat'), 'junction');
    const r = await cli(p, ['add', LINK, '--yes'], oneCommit());
    expect(r).toMatchObject({ code: 1 });
    expect(r.text).toMatch(/link/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

describe('a stop halfway leaves no half plugin and no powers', () => {
  const wants = ['push'];

  it('a write that fails in the folder leaves nothing', async () => {
    const p = project();
    let n = 0;
    const fsImpl = { ...fs, writeFileSync: (...a: Any[]) => {
      n += 1;
      if (n === 2) throw new Error('disk full');
      return (fs.writeFileSync as Any)(...a);
    } };
    const r = await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants }), null, { io: { fetchImpl: oneCommit({ ...base, wants }).fetchImpl, fsImpl } });
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/disk full/);
    expect(written(p)).toEqual([]);
    expect(readConfig(p)).toEqual({ baseBranch: 'main' });
  });

  it('a config write that fails takes the folder away again', async () => {
    const p = project();
    const write = () => {
      throw new Error('config is locked');
    };
    const r = await cli(p, ['add', LINK, '--yes', '--may', 'push'], null, null, { io: { fetchImpl: oneCommit({ ...base, wants }).fetchImpl, write } });
    expect(r).toMatchObject({ code: 1 });
    expect(written(p)).toEqual([]);
    expect(readConfig(p)).toEqual({ baseBranch: 'main' });
  });

  it('a kill before the config write leaves it off, and the same add then finishes', async () => {
    const p = project();
    fs.mkdirSync(pluginDir(p), { recursive: true });
    for (const [rel, text] of Object.entries(treeOf({ ...base, wants }))) fs.writeFileSync(path.join(pluginDir(p), rel), text as string);
    const left = path.join(p.root, '.ravenseat', 'hooks', `.${NAME}.new-abc.tmp`);
    fs.mkdirSync(left);
    expect(UH.readHooks(readConfig(p)).hooks).toEqual({});
    const r = await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants }));
    expect(r.code).toBe(0);
    expect(readConfig(p).hooks['after.merge'][0].may).toEqual(['push']);
    expect(fs.existsSync(left)).toBe(false);
  });

  it('another folder with the same name is never overwritten', async () => {
    const p = project();
    fs.mkdirSync(pluginDir(p), { recursive: true });
    fs.writeFileSync(path.join(pluginDir(p), 'mine.mjs'), 'mine\n');
    const r = await cli(p, ['add', LINK, '--yes'], oneCommit());
    expect(r).toMatchObject({ code: 1 });
    expect(r.text).toMatch(/already there/);
    expect(written(p)).toEqual([`hooks/${NAME}/mine.mjs`]);
  });

  it('an update that fails puts the old version back with its old powers', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    const before = fs.readFileSync(p.configFile, 'utf8');
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: { ...treeOf({ ...base, wants }), 'index.mjs': '// two\n' } } });
    const write = () => {
      throw new Error('config is locked');
    };
    const r = await cli(p, ['update', NAME, '--yes', '--may', 'push'], null, null, { io: { fetchImpl: gh.fetchImpl, write } });
    expect(r).toMatchObject({ code: 1 });
    expect(fs.readFileSync(path.join(pluginDir(p), 'index.mjs'), 'utf8')).toBe('// one\n');
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
    expect(fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'))).toEqual([NAME]);
  });

  it('an update killed between the two renames is put back by the next command', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    fs.renameSync(pluginDir(p), path.join(p.root, '.ravenseat', 'hooks', `.${NAME}.old-abc.tmp`));
    const r = await cli(p, ['update', NAME], oneCommit());
    expect(r.text).toMatch(/up to date/);
    expect(written(p).sort()).toEqual([`hooks/${NAME}/index.mjs`, `hooks/${NAME}/${MANIFEST}`]);
  });
});

describe('update (acceptance 4)', () => {
  const v1 = { ...base, wants: ['approve', 'push'] };
  const v2 = { ...base, version: '2.0.0', events: ['after.merge', 'before.merge'], wants: ['approve', 'push', { power: 'answer', why: 'to reply' }, 'push-force'] };
  const next = (manifest: Any = v2, more: Any = {}) => github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: { ...treeOf(manifest), 'index.mjs': '// two\nrun();\n', ...more } } });

  it('shows the files and the diff, keeps the powers given, and asks only about the new one', async () => {
    const p = project();
    await cli(p, ['add', LINK], oneCommit(v1, { 'old.txt': 'gone\n' }), ['2', 'a']);
    expect(readConfig(p).plugins[NAME].may).toEqual(['approve']);
    const r = await cli(p, ['update', NAME], next(v2, { 'new.txt': 'a\u001b[2Jb\n' }), ['', 'y']);
    expect(r.code).toBe(0);
    for (const l of ['changed index.mjs', 'removed old.txt', 'added new.txt', '- // one', '+ // two', '+ run();']) expect(r.text).toContain(l);
    expect(r.text).toContain('a<U+001B>[2Jb');
    expect(r.text).not.toContain('\u001b');
    expect(r.lines.filter((l) => /\[x\]/.test(l))).toEqual([expect.stringMatching(/answer.*to reply/)]);
    expect(r.text).toMatch(/\[ \] 2\. push-force: /);
    const cfg = readConfig(p);
    expect(cfg.plugins[NAME]).toMatchObject({ on: true, may: ['approve', 'answer'], commit: SHA2 });
    for (const ev of ['after.merge', 'before.merge']) expect(cfg.hooks[ev][0].may, ev).toEqual(['approve', 'answer']);
    expect(written(p).sort()).toEqual([`hooks/${NAME}/index.mjs`, `hooks/${NAME}/new.txt`, `hooks/${NAME}/${MANIFEST}`]);
  });

  it('names the new events, and says when it gets whole rows of the time log, in an add and in an update', async () => {
    const ROWS = /whole rows of the time log/;
    const p = project();
    const add = await cli(p, ['add', LINK, '--yes'], oneCommit({ ...base, events: ['after.merge'] }));
    expect(add.text).toContain('  Events: after.merge');
    expect(add.text).not.toMatch(ROWS);
    // A point only: named, and no time log.
    const point = await cli(p, ['update', NAME], next({ ...base, version: '2.0.0', events: ['after.merge', 'before.merge'] }), ['n']);
    expect(point.lines).toContain('  New events: before.merge');
    expect(point.text).not.toMatch(ROWS);
    const rows = { ...base, version: '2.0.0', events: ['after.merge', 'task.*', 'from.later'] };
    const more = await cli(p, ['update', NAME], next(rows), ['y']);
    expect(more.lines).toContain('  New events: task.*, from.later (needs a newer Ravenseat)');
    expect(more.text).toMatch(ROWS);
    // The next update has no new event, so there is nothing to say.
    const SHA3 = '3'.repeat(40);
    const same = await cli(p, ['update', NAME], github({ refs: { HEAD: SHA3 }, trees: { [SHA3]: { ...treeOf({ ...rows, version: '3.0.0' }), 'index.mjs': '// three\n' } } }), ['n']);
    expect(same.text).toContain('to 3.0.0');
    expect(same.text).not.toMatch(/New events|whole rows of the time log/);
    const other = project();
    expect((await cli(other, ['add', LINK, '--yes'], oneCommit({ ...base, events: ['after.merge', 'task.*'] }))).text).toMatch(ROWS);
  });

  it('says that it now fetches issues only when it did not before, in the terminal and to the board', async () => {
    const LINE = '  New: fetches issues: node issues.mjs, by itself every 3h while it is on';
    const m = { ...base, version: '2.0.0', needs: ['issues'], issues: { run: ['node', 'issues.mjs'], every: '3h' } };
    const gh = next(m, { 'issues.mjs': '// issues\n' });
    const p = project();
    const look = async (from: Any) => ((await pluginAction({ do: 'update-look', name: NAME }, { ...p, env: {}, io: { fetchImpl: from.fetchImpl } })) as Any).answer;
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    expect((await look(gh)).issues).toEqual({ run: 'node issues.mjs', every: '3h' });
    expect((await cli(p, ['update', NAME], gh, ['y'])).lines).toContain(LINE);
    const SHA3 = '3'.repeat(40);
    const later = github({ refs: { HEAD: SHA3 }, trees: { [SHA3]: treeOf({ ...m, version: '3.0.0' }, { 'issues.mjs': '// two\n' }) } });
    expect(await look(later)).toMatchObject({ version: '3.0.0', issues: null });
    expect((await cli(p, ['update', NAME], later, ['n'])).text).not.toContain('fetches issues');
  });

  it('shows the diff of a panel script and of an issues script, also when it looks like a picture', async () => {
    const p = project();
    const m = { ...base, needs: ['panels', 'issues'], board: { panels: [{ name: 'cost', title: 'Cost', run: ['node', 'cost.png'] }] }, issues: { run: ['node', 'x.node'] } };
    await cli(p, ['add', LINK, '--yes'], oneCommit(m, { 'cost.png': '// one\u0000\n', 'x.node': '// one\u0000\n', 'other.png': 'a\u0000\n' }));
    const r = await cli(p, ['update', NAME], next({ ...m, version: '2.0.0' }, { 'cost.png': '// two\u0000\ndraw();\n', 'x.node': '// two\u0000\nfetchIssues();\n', 'other.png': 'b\u0000\n' }));
    expect(r.text).toContain('+ draw();');
    expect(r.text).toContain('+ fetchIssues();');
    expect(r.text).toMatch(/--- other\.png \(changed\)\n\(not a text file/);
  });

  it('the dialog names each page and its file, and an update shows the diff of the file', async () => {
    const board = { pages: [{ name: 'burn', title: 'Burn down', file: 'pages/burn.html' }, { name: 'who', title: 'Who does what', file: 'who.html' }] };
    const m = { ...base, needs: ['pages'], board };
    const files = { 'pages/burn.html': '<p>one</p>\u0000\n', 'who.html': '<p>who</p>\n' };
    const pages = ['  Page: Burn down: pages/burn.html', '  Page: Who does what: who.html'];
    const p = project();
    const r = await cli(p, ['add', LINK, '--yes'], oneCommit(m, files));
    expect(r.lines.filter((l) => /Page:/.test(l))).toEqual(pages);
    const up = await cli(p, ['update', NAME], next({ ...m, version: '2.0.0' }, { ...files, 'pages/burn.html': '<p>two</p>\u0000\n' }));
    expect(up.text).toContain('+ <p>two</p>');
  });

  it('with no new power it asks one question, and a no changes nothing', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'approve'], oneCommit(v1));
    const before = fs.readFileSync(p.configFile, 'utf8');
    const no = await cli(p, ['update', NAME], next({ ...v1, version: '1.1.0' }), ['n']);
    expect(no.asked).toHaveLength(1);
    expect(no.lines.filter((l) => /\[x\]/.test(l))).toEqual([]);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
    expect(fs.readFileSync(path.join(pluginDir(p), 'index.mjs'), 'utf8')).toBe('// one\n');
  });

  it('--yes alone gives no new power, and never widens what the user took from one entry', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'approve,push'], oneCommit(v1));
    const cfg = readConfig(p);
    cfg.hooks['after.merge'][0].may = ['approve'];
    fs.writeFileSync(p.configFile, json(cfg));
    expect((await cli(p, ['update', NAME, '--yes'], next())).code).toBe(0);
    const now = readConfig(p);
    expect(now.plugins[NAME].may).toEqual(['approve']);
    expect(now.hooks['before.merge'][0].may).toEqual(['approve']);
    await cli(p, ['disable', NAME], null);
    expect(readConfig(p).plugins[NAME]).toMatchObject({ on: false, may: ['approve'] });
    expect(readConfig(p).hooks).toBeUndefined();
    await cli(p, ['enable', NAME], null);
    expect(readConfig(p).hooks['after.merge'][0].may).toEqual(['approve']);
  });

  it.each([
    ['with the plugin\'s own path', (p: Any) => ({ plugin: NAME, cmd: ['node', `.ravenseat/hooks/${NAME}/index.mjs`], required: false })],
    ['with a full path', (p: Any) => ({ cmd: ['node', path.join(pluginDir(p), 'index.mjs')] })],
    ['in another case, where the disk takes it', (p: Any) => ({ cmd: ['node', `.ravenseat/hooks/${fs.existsSync(path.join(p.root, 'QUEUE.CONFIG.JSON')) ? NAME.toUpperCase() : NAME}/index.mjs`] })],
  ])('the dialog and the line after it name a power that only one of two entries has, written %s', async (_what, entry) => {
    const p = project();
    const two = { ...v1, events: ['after.merge', 'before.merge'] };
    await cli(p, ['add', LINK, '--yes', '--may', 'approve'], oneCommit(two));
    const cfg = readConfig(p);
    cfg.hooks['before.merge'] = [{ ...entry(p), may: ['push'] }];
    fs.writeFileSync(p.configFile, json(cfg));
    const r = await cli(p, ['update', NAME], next({ ...two, version: '2.0.0' }), ['y']);
    expect(r.text).toContain('Powers it keeps: approve, push');
    expect(r.lines.at(-1)).toMatch(/Updated .*Powers: approve, push\./);
    const now = readConfig(p);
    expect(now.hooks['after.merge'][0].may).toEqual(['approve']);
    expect(now.hooks['before.merge'].map((e: Any) => e.may)).toEqual([['push']]);
    expect(now.plugins[NAME].may).toEqual([]);
  });

  it('a power on an entry that the update takes away is not said to be kept', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'approve'], oneCommit({ ...v1, events: ['after.merge', 'before.merge'] }));
    const cfg = readConfig(p);
    cfg.hooks['before.merge'][0].may = ['approve', 'push'];
    fs.writeFileSync(p.configFile, json(cfg));
    const r = await cli(p, ['update', NAME], next({ ...v1, version: '2.0.0' }), ['y']);
    expect(r.text).toContain('Powers it keeps: approve\n');
    expect(r.lines.at(-1)).toMatch(/Powers: approve\./);
  });

  it('keeps --block, the time limit and an off plugin as the user set them', async () => {
    const p = project();
    const m = { ...base, events: ['before.merge'], canBlock: true };
    await cli(p, ['add', LINK, '--yes'], oneCommit(m));
    await cli(p, ['enable', NAME, '--block'], null);
    const cfg = readConfig(p);
    cfg.hooks['before.merge'][0].timeoutSec = 99;
    fs.writeFileSync(p.configFile, json(cfg));
    await cli(p, ['update', NAME, '--yes'], next({ ...m, timeoutSec: 5 }));
    expect(readConfig(p).hooks['before.merge'][0]).toMatchObject({ cmd: ['node', `.ravenseat/hooks/${NAME}/index.mjs`, '--block'], timeoutSec: 99 });

    const q = project();
    await cli(q, ['add', LINK, '--yes', '--off'], oneCommit(m));
    await cli(q, ['update', NAME, '--yes'], next(m));
    expect(readConfig(q).hooks).toBeUndefined();
    expect(readConfig(q).plugins[NAME]).toMatchObject({ on: false, commit: SHA2 });
  });

  it('an edited copy is overwritten only when the user says so', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit(v1));
    fs.writeFileSync(path.join(pluginDir(p), 'index.mjs'), '// mine\n');
    const no = await cli(p, ['update', NAME, '--yes'], next());
    expect(no.code).toBe(1);
    expect(no.text).toMatch(/--discard-edits/);
    expect(fs.readFileSync(path.join(pluginDir(p), 'index.mjs'), 'utf8')).toBe('// mine\n');
    expect((await cli(p, ['update', NAME, '--yes', '--discard-edits'], next())).code).toBe(0);
    expect(fs.readFileSync(path.join(pluginDir(p), 'index.mjs'), 'utf8')).toContain('// two');
  });

  it('another name in the new version, no network and a plugin that was not added this way change nothing', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit(v1));
    const before = fs.readFileSync(p.configFile, 'utf8');
    expect((await cli(p, ['update', NAME, '--yes'], next({ ...v2, name: 'other' }))).text).toMatch(/now named other/);
    expect((await cli(p, ['update', NAME, '--yes'], null)).text).toMatch(/Could not reach GitHub/);
    expect((await cli(p, ['update', 'nope', '--yes'], null)).code).toBe(1);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
  });
});

describe('remove', () => {
  const added = async () => {
    const p = project({ hooks: { 'after.merge': [{ cmd: ['node', 'own.mjs'], may: ['push'] }] } });
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants: ['push'] }));
    return p;
  };

  it('turns it off, takes its powers and its folder, and leaves the user\'s own hook', async () => {
    const p = await added();
    const r = await cli(p, ['remove', NAME], null);
    expect(r.code).toBe(0);
    expect(readConfig(p)).toEqual({ hooks: { 'after.merge': [{ cmd: ['node', 'own.mjs'], may: ['push'] }] } });
    expect(fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'))).toEqual([]);
  });

  it.each([
    ['without a terminal it is kept', ['remove', NAME], null, true],
    ['a no keeps it', ['remove', NAME], ['n'], true],
    ['a yes deletes it', ['remove', NAME], ['y'], false],
    ['--discard-edits deletes it', ['remove', NAME, '--discard-edits'], null, false],
  ])('an edited copy: %s, and it is off with no powers either way', async (_what, args, answers, kept) => {
    const p = await added();
    fs.writeFileSync(path.join(pluginDir(p), 'notes.txt'), 'mine\n');
    const r = await cli(p, args as string[], null, answers as string[] | null);
    expect(r.code).toBe(0);
    expect(fs.existsSync(path.join(pluginDir(p), 'notes.txt'))).toBe(kept);
    expect(readConfig(p).plugins).toBeUndefined();
    expect(readConfig(p).hooks['after.merge']).toHaveLength(1);
  });

  it('works when the folder is gone, and refuses an unknown name and a sample', async () => {
    const p = await added();
    fs.rmSync(pluginDir(p), { recursive: true });
    expect((await cli(p, ['remove', NAME], null)).code).toBe(0);
    expect(readConfig(p).plugins).toBeUndefined();
    for (const name of ['nope', 'diff-hygiene', '..', 'a/b']) expect((await cli(p, ['remove', name], null)).code, name).toBe(1);
  });
});

describe('a link names a commit its owner published', () => {
  const PR = '3'.repeat(40);
  const trees = { [SHA1]: treeOf(base), [PR]: treeOf(base) };

  it.each([
    ['a short commit id', 'tree/3333333'],
    ['a short commit id in a commit link', 'commit/3333333'],
    ['a pull request ref', 'tree/refs/pull/1/head'],
    ['a pull request ref without refs', 'tree/pull/1/head'],
    ['a name git reads as a commit id', 'tree/v1-1-g3333333'],
    ['a branch in a commit link', 'commit/main'],
  ])('%s is refused in one line, and no file is read', async (_what, rest) => {
    const p = project();
    const loose = { 3333333: PR, 'refs/pull/1/head': PR, 'pull/1/head': PR, 'v1-1-g3333333': PR };
    const gh = github({ refs: { HEAD: SHA1, main: SHA1 }, trees, loose });
    const r = await cli(p, ['add', `${LINK}/${rest}`, '--yes'], gh);
    expect(r.code).toBe(1);
    expect(r.lines).toEqual([expect.stringMatching(/a branch, a tag or the full commit id/)]);
    expect(gh.urls().filter((u) => /raw\.|codeload\./.test(u))).toEqual([]);
    expect(written(p)).toEqual([]);
  });

  it.each([
    ['a branch', 'tree/main', 'tree/main'],
    ['a branch as GitHub writes it in full', 'tree/refs/heads/main', 'tree/refs/heads/main'],
    ['a tag', 'tree/v1', 'tree/v1'],
    ['a signed tag', 'tree/v2', 'tree/v2'],
    ['a release', 'releases/tag/v2', 'releases/tag/v2'],
  ])('%s is accepted, with no word about a fork, and is what an update looks up again', async (_what, rest, source) => {
    const p = project();
    const tag = '4'.repeat(40);
    const gh = github({ refs: { HEAD: SHA2, main: SHA1 }, trees, tags: { v1: { type: 'commit', sha: SHA1 }, v2: { type: 'tag', sha: tag } }, tagObjects: { [tag]: { type: 'commit', sha: SHA1 } } });
    const r = await cli(p, ['add', `${LINK}/${rest}`, '--yes'], gh);
    expect(r.text).toContain(`Commit: ${SHA1}`);
    expect(r.text).not.toMatch(/fork/);
    expect(r.code).toBe(0);
    expect(readConfig(p).plugins[NAME].source).toBe(`${LINK}/${source}`);
    expect((await cli(p, ['update', NAME], gh)).text).toMatch(/up to date/);
  });

  it('a full commit id is accepted, and the dialog says it may come from a fork unless the default branch holds it', async () => {
    const link = `${LINK}/commit/${PR}`;
    const fork = await cli(project(), ['add', link, '--yes'], github({ refs: { HEAD: SHA1 }, trees }));
    expect(fork.code).toBe(0);
    expect(fork.text).toMatch(/may come from a fork of that repository/);
    const own = await cli(project(), ['add', link, '--yes'], github({ refs: { HEAD: SHA1 }, trees, onMain: [PR] }));
    expect(own.code).toBe(0);
    expect(own.text).not.toMatch(/fork/);
  });

  it('a check that fails or is too large leaves the words about a fork in', async () => {
    for (const res of [() => new Response('', { status: 403 }), () => new Response('x'.repeat(600_000)), () => new Response('no json')]) {
      const gh = github({ refs: { HEAD: SHA1 }, trees, onMain: [PR] });
      const fetchImpl = async (url: string, init: Any) => (url.includes('/compare/') ? res() : gh.fetchImpl(url, init));
      const r = await cli(project(), ['add', `${LINK}/tree/${PR}`, '--yes'], { fetchImpl });
      expect(r.code).toBe(0);
      expect(r.text).toMatch(/may come from a fork/);
    }
  });

  it('an answer about another ref than the one asked for is not used', async () => {
    const other = async (url: string) => (/\/git\/ref\//.test(url) ? new Response(JSON.stringify({ ref: 'refs/pull/1/head', object: { type: 'commit', sha: PR } })) : new Response('{}', { status: 404 }));
    const r = await cli(project(), ['add', `${LINK}/tree/main`, '--yes'], { fetchImpl: other });
    expect(r.code).toBe(1);
    expect(r.text).not.toContain(PR);
  });
});

describe('a power that could not be answered is asked about later', () => {
  const req = createRequire(import.meta.url);
  /** lib/pluginFetch.js as a version that does not know the power `missing` yet. */
  function olderFetch(missing: string): Any {
    const powers = req.resolve(`${LIB}/userHookPowers.js`);
    const self = req.resolve(`${LIB}/pluginFetch.js`);
    const all = req(powers);
    const [mod, now] = [req.cache[powers] as Any, req.cache[self] as Any];
    mod.exports = { ...all, MAY_WORDS: all.MAY_WORDS.filter((w: string) => w !== missing) };
    delete req.cache[self];
    try {
      return req(self);
    } finally {
      mod.exports = all;
      req.cache[self] = now;
    }
  }
  const v1 = { ...base, wants: ['approve', { power: 'push', why: 'to publish' }] };
  async function addedByOlder() {
    const p = project();
    const o = { ...p, cwd: p.root, io: { fetchImpl: oneCommit(v1).fetchImpl } };
    const older = olderFetch('push');
    const l = await older.lookUp(LINK, o);
    expect(l.look.powers.map((x: Any) => [x.power, x.known])).toEqual([['approve', true], ['push', false]]);
    expect(await older.addPlugin(l.look, { on: true, may: ['approve'] }, o)).toMatchObject({ ok: true });
    return p;
  }
  const ticks = (r: Any) => r.lines.filter((l: string) => /\[x\]/.test(l));

  it('an update to a new commit asks about it, and gives it on a yes', async () => {
    const p = await addedByOlder();
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: treeOf({ ...v1, version: '1.1.0' }) } });
    const r = await cli(p, ['update', NAME], gh, ['', 'y']);
    expect(ticks(r)).toEqual([expect.stringMatching(/push.*to publish/)]);
    expect(readConfig(p).hooks['after.merge'][0].may).toEqual(['approve', 'push']);
  });

  it('the same commit is not up to date while a power has no answer; an answer is kept, a no to the update is not', async () => {
    const p = await addedByOlder();
    expect(ticks(await cli(p, ['update', NAME], oneCommit(v1), ['', 'n']))).toHaveLength(1);
    const r = await cli(p, ['update', NAME], oneCommit(v1), ['1', 'y']);
    expect(ticks(r)).toHaveLength(1);
    expect(r.code).toBe(0);
    expect(readConfig(p).plugins[NAME].may).toEqual(['approve']);
    expect((await cli(p, ['update', NAME], oneCommit(v1))).text).toMatch(/up to date/);
  });

  it('a plugin that could not be turned on when it was added is asked about its powers when it can be', async () => {
    const p = project();
    await cli(p, ['add', LINK], oneCommit({ ...v1, needs: ['from-a-later-version'] }), ['o']);
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: treeOf(v1) } });
    expect(ticks(await cli(p, ['update', NAME], gh, ['', 'y']))).toHaveLength(2);
    expect(readConfig(p).plugins[NAME]).toMatchObject({ on: false, may: ['approve', 'push'] });
  });
});

describe('enable gives the stored powers back only to the files they were given to', () => {
  const wants = ['approve', 'push'];

  it('an edited copy gets none, with a line that says so', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants }));
    await cli(p, ['disable', NAME], null);
    fs.writeFileSync(path.join(pluginDir(p), 'index.mjs'), '// other\n');
    const r = await cli(p, ['enable', NAME], null);
    expect(r.code).toBe(0);
    expect(readConfig(p).hooks['after.merge'][0].may).toBeUndefined();
    expect(readConfig(p).plugins[NAME]).toMatchObject({ on: true, may: [] });
    expect(r.text).toMatch(/not as they were added.*push/);
  });

  it('a new event in an edited manifest does not get the powers of the other entries', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants }));
    fs.writeFileSync(path.join(pluginDir(p), MANIFEST), json({ ...base, wants, events: ['after.merge', 'before.merge'] }));
    const r = await cli(p, ['enable', NAME], null);
    expect(readConfig(p).hooks['before.merge'][0].may).toBeUndefined();
    expect(readConfig(p).hooks['after.merge'][0].may).toEqual(['push']);
    expect(r.text).toMatch(/not as they were added/);
  });

  it('the same files get them back without that line', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants }));
    await cli(p, ['disable', NAME], null);
    const r = await cli(p, ['enable', NAME], null);
    expect(readConfig(p).hooks['after.merge'][0].may).toEqual(['push']);
    expect(r.text).not.toMatch(/not as they were added/);
  });
});

describe('the diff of an update hides no code', () => {
  it('a NUL byte in the script, a command or any other file but a picture or the like still gives the diff', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit(base, { 'logo.png': 'a\0' }));
    const commands = [{ name: 'report', run: ['node', 'report.png'] }];
    const files = { 'index.mjs': '// \0\nmain();\n', 'lib/data.txt': '\0\ndata();\n', 'report.png': '\0\nreport();\n', 'logo.png': 'b\0secret-picture\n' };
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: treeOf({ ...base, commands }, files) } });
    const r = await cli(p, ['update', NAME], gh, ['n']);
    for (const l of ['+ // <U+0000>', '+ main();', '+ data();', '+ report();', '(not a text file, now 17 bytes. What changed is not shown, and it may hold code)']) expect(r.lines).toContain(l);
    expect(r.text).not.toContain('secret-picture');
  });

  it('a change that cannot be shown as text is said: other bytes, and a line break at the end', async () => {
    const p = project();
    const bytes = (n: number, more = '') => Buffer.concat([Buffer.from('run("'), Buffer.from([n]), Buffer.from(`");\n${more}`)]);
    await cli(p, ['add', LINK, '--yes'], oneCommit(base, { 'lib/a.mjs': bytes(0xe8), 'lib/b.mjs': bytes(0xe8), 'end.mjs': 'x' }));
    const files = { 'lib/a.mjs': bytes(0xe9), 'lib/b.mjs': bytes(0xe9, 'more();\n'), 'end.mjs': 'x\n', 'plain.mjs': 'y\n' };
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: treeOf(base, files) } });
    const r = await cli(p, ['update', NAME], gh, ['n']);
    const part = (rel: string) => {
      const at = r.lines.findIndex((l) => l.startsWith(`--- ${rel} `));
      return r.lines.slice(at + 1, r.lines.indexOf('', at)).join('\n');
    };
    for (const rel of ['lib/a.mjs', 'lib/b.mjs']) expect(part(rel), rel).toMatch(/bytes that are not text.*it may hold code/);
    expect(part('lib/b.mjs')).toContain('+ more();');
    expect(part('end.mjs')).toMatch(/only the line break at the end/);
    expect(part('plain.mjs')).toBe('+ y');
  });
});

describe('a rollback never loses the old version', () => {
  const heldError = () => Object.assign(new Error('held open'), { code: 'EIO' });

  /** An update whose config write fails while `calls` on the plugin's folder fail too, as when a file in it is held open. */
  async function heldOpen(calls: ('rmSync' | 'renameSync')[]) {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: { ...treeOf(base), 'index.mjs': '// two\n' } } });
    let held = false;
    const write = () => {
      held = true;
      throw new Error('config is locked');
    };
    const fsImpl: Any = { ...fs };
    for (const c of calls)
      fsImpl[c] = (at: string, ...rest: Any[]) => {
        if (held && path.resolve(at) === pluginDir(p)) throw heldError();
        return (fs[c] as Any)(at, ...rest);
      };
    const r = await cli(p, ['update', NAME, '--yes'], null, null, { io: { fetchImpl: gh.fetchImpl, write, fsImpl } });
    expect(r.code).toBe(1);
    return { p, r };
  }
  const script = (p: Any) => fs.readFileSync(path.join(pluginDir(p), 'index.mjs'), 'utf8');

  it('a folder that cannot be deleted is moved aside, and the old version is back at once', async () => {
    const { p } = await heldOpen(['rmSync']);
    expect(script(p)).toBe('// one\n');
  });

  it('a folder that cannot be moved either: the old version is kept and said, and the next command puts it back', async () => {
    const { p, r } = await heldOpen(['rmSync', 'renameSync']);
    expect(r.text).toMatch(/old version.*is kept in/);
    expect(r.text).not.toMatch(/Nothing was changed/);
    expect((await cli(p, ['update', NAME], oneCommit())).text).toMatch(/up to date/);
    expect(script(p)).toBe('// one\n');
    expect(fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'))).toEqual([NAME]);
  });

  it('files you changed after that are not replaced, and the old version stays too', async () => {
    const { p } = await heldOpen(['rmSync', 'renameSync']);
    fs.writeFileSync(path.join(pluginDir(p), 'index.mjs'), '// mine\n');
    await cli(p, ['update', NAME], oneCommit());
    expect(script(p)).toBe('// mine\n');
    const old = fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks')).filter((f) => f !== NAME);
    expect(old).toHaveLength(1);
    expect(fs.readFileSync(path.join(p.root, '.ravenseat', 'hooks', old[0], 'index.mjs'), 'utf8')).toBe('// one\n');
  });

  it('an old version that could not be deleted after a good update goes with the next command', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    const rmSync = (at: string, o: Any) => {
      if (at.includes('.old-')) throw heldError();
      return fs.rmSync(at, o);
    };
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: { ...treeOf(base), 'index.mjs': '// two\n' } } });
    expect((await cli(p, ['update', NAME, '--yes'], null, null, { io: { fetchImpl: gh.fetchImpl, fsImpl: { ...fs, rmSync } } })).code).toBe(0);
    expect(fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'))).toHaveLength(2);
    await cli(p, ['update', NAME], gh);
    expect(script(p)).toBe('// two\n');
    expect(fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'))).toEqual([NAME]);
  });
});

describe('.env files', () => {
  it('are left out of a folder that is added or updated, and named', async () => {
    const p = project();
    const dir = tempDir('env');
    const put = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    };
    for (const [rel, text] of Object.entries(treeOf(base, { '.env': 'K=fake-one\n', 'lib/.env.local': 'K=fake-two\n', '.envrc': 'K=fake-three\n', 'lib/environment.mjs': 'e\n' }))) put(rel, text as string);
    const r = await cli(p, ['add', dir, '--yes'], null);
    expect(r.code).toBe(0);
    expect(written(p).sort()).toEqual([`hooks/${NAME}/index.mjs`, `hooks/${NAME}/lib/environment.mjs`, `hooks/${NAME}/${MANIFEST}`]);
    expect(r.text).toMatch(/Left out: \.env, \.envrc, lib\/\.env\.local/);
    put('.env', 'K=fake-four\n');
    expect((await cli(p, ['update', NAME], null)).text).toMatch(/up to date/);
    put('index.mjs', '// two\n');
    const u = await cli(p, ['update', NAME, '--yes'], null);
    expect(u.text).toMatch(/Left out: \.env/);
    expect(r.text + u.text).not.toContain('fake-');
  });

  it('one you put in the installed copy is not printed by an update', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    fs.writeFileSync(path.join(pluginDir(p), '.env'), 'K=fake-secret\n');
    const gh = github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: treeOf({ ...base, version: '2.0.0' }, { '.env': 'MODE=new\n' }) } });
    const r = await cli(p, ['update', NAME], gh, ['n']);
    expect(r.text).toContain('changed .env');
    expect(r.text).toContain('+ MODE=new');
    expect(r.text).not.toContain('fake-secret');
  });
});

describe('private files in a source folder', () => {
  const { addFilesPlan } = require(`${LIB}/ownedFilesAdd.js`);
  const PRIVATE = ['.npmrc', '.netrc', '.pypirc', '.yarnrc.yml', 'cert.pem', 'lib/server.key', 'a.p12', 'a.pfx', 'a.jks', 'a.keystore', 'id_rsa', 'id_ed25519.pub', 'secrets.json', 'lib/credentials.json', '.git-credentials', '.pgpass', 'prod.env', '.env.production'];
  const PLAIN = ['lib/secret.test.mjs', 'credentials.mjs', 'keys.json', 'environment.mjs'];

  it('are left out and named; a file about secrets is not', async () => {
    const p = project();
    const dir = tempDir('private');
    for (const [rel, text] of Object.entries({ ...treeOf(base), ...Object.fromEntries([...PRIVATE, ...PLAIN].map((f) => [f, 'fake-secret\n'])) })) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text as string);
    }
    const r = await cli(p, ['add', dir, '--yes'], null);
    expect(r.code).toBe(0);
    expect(written(p).sort()).toEqual([...PLAIN, 'index.mjs', MANIFEST].map((f) => `hooks/${NAME}/${f}`).sort());
    const line = r.lines.find((l) => l.startsWith('Left out: ')) as string;
    for (const f of PRIVATE) expect(line, f).toContain(f);
  });

  it('are the ones a track may not add to its task, and x.env', () => {
    const task = { id: 'A-1', status: 'running', owned_files: [] };
    const refused = (f: string) => addFilesPlan(task, [f], { tasks: [task], protectedPaths: [] }).refused.some((x: Any) => /secrets, env or key file/.test(x.reason));
    expect(PRIVATE.filter((f) => !refused(f))).toEqual(['prod.env']);
    expect(PLAIN.filter(refused)).toEqual([]);
  });
});

describe('a plugin\'s name counts only as it is spelled', () => {
  const inFolder = (folder: string) => ({ cmd: ['node', `.ravenseat/hooks/${folder}/index.mjs`], may: ['push'] });
  const ignoresCase = (p: Any) => fs.existsSync(path.join(p.root, 'QUEUE.CONFIG.JSON'));

  it.each([
    ['another case', 'Slack-Merged'],
    ['upper case', NAME.toUpperCase()],
    ['a slash at the end', `${NAME}/`],
    ['a folder in it', `${NAME}/lib`],
    ['a folder in it, with a backslash', `${NAME}\\lib`],
    ['a step before it', `./${NAME}`],
    ['a dot at the end', `${NAME}.`],
    ['a space at the end', `${NAME} `],
  ])('%s is refused by remove, update, enable and disable, and nothing changes', async (_what, name) => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants: ['push'] }, { 'lib/a.mjs': 'a\n' }));
    const cfg = readConfig(p);
    cfg.hooks['before.merge'] = [{ cmd: ['node', `.ravenseat/hooks/${NAME}/lib/a.mjs`] }];
    fs.writeFileSync(p.configFile, json(cfg));
    const files = written(p);
    for (const args of [['remove', name, '--discard-edits'], ['update', name, '--yes'], ['disable', name], ['enable', name]]) {
      const r = await cli(p, args, oneCommit());
      expect(r.code, args[0]).not.toBe(0);
      expect(r.text, args[0]).not.toMatch(/is off/);
      expect(readConfig(p), args[0]).toEqual(cfg);
      expect(written(p), args[0]).toEqual(files);
    }
  });

  it('a refusal names the plugin that is spelled in another way', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    expect((await cli(p, ['remove', 'Slack-Merged'], null)).text).toMatch(/no plugin named Slack-Merged\. Did you mean slack-merged\?/);
  });

  it('remove takes every entry that runs the plugin, also one written with its full path or in another case', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit());
    const cfg = readConfig(p);
    const own = { cmd: ['node', 'own.mjs'] };
    const full = { cmd: ['node', path.join(pluginDir(p), 'index.mjs')], may: ['push'] };
    cfg.hooks = { ...cfg.hooks, 'before.merge': [own, inFolder('Slack-Merged'), full], 'after.push': [full] };
    fs.writeFileSync(p.configFile, json(cfg));
    fs.writeFileSync(path.join(pluginDir(p), 'index.mjs'), '// mine\n'); // so the folder is kept
    expect((await cli(p, ['remove', NAME], null)).text).toMatch(/is off and has no powers/);
    expect(readConfig(p).hooks).toEqual({ 'before.merge': ignoresCase(p) ? [own] : [own, inFolder('Slack-Merged')] });
  });

  it('a record in another case never takes the plugin away, and a renamed folder does not stop a remove by the right name', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants: ['push'] }));
    const cfg = readConfig(p);
    cfg.plugins['Slack-Merged'] = { on: true };
    fs.writeFileSync(p.configFile, json(cfg));
    await cli(p, ['remove', 'Slack-Merged'], null);
    expect(readConfig(p).hooks).toEqual(cfg.hooks);
    expect(fs.existsSync(pluginDir(p))).toBe(true);
    fs.renameSync(pluginDir(p), pluginDir(p, 'Slack-Merged'));
    expect((await cli(p, ['remove', NAME], null)).code).toBe(0);
    expect(readConfig(p).hooks).toBeUndefined();
    expect(readConfig(p).plugins?.[NAME]).toBeUndefined();
  });

  it('a folder renamed by hand to another case is not removed by that name, which would leave the powers', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--off'], oneCommit());
    const cfg = readConfig(p);
    cfg.plugins[NAME].may = ['push'];
    fs.writeFileSync(p.configFile, json(cfg));
    fs.renameSync(pluginDir(p), pluginDir(p, 'Slack-Merged'));
    for (const args of [['remove', 'Slack-Merged', '--discard-edits'], ['disable', 'Slack-Merged']]) {
      const r = await cli(p, args, null);
      expect(r.code, args[0]).not.toBe(0);
      expect(r.text, args[0]).toContain(`Did you mean ${NAME}?`);
      expect(readConfig(p), args[0]).toEqual(cfg);
    }
    expect(fs.existsSync(pluginDir(p, 'Slack-Merged'))).toBe(true);
    expect((await cli(p, ['remove', NAME], null)).code).toBe(0);
    expect(readConfig(p).plugins?.[NAME]).toBeUndefined();
  });

  it('update of a sample says that it ships with Ravenseat', async () => {
    const r = await cli(project(), ['update', 'diff-hygiene'], null);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/^diff-hygiene is a sample that ships with Ravenseat/);
  });

  it('the list and enable name the powers it has, and ask only for the others', async () => {
    const p = project();
    const wants = ['approve', { power: 'push', why: 'to send it on' }];
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants }));
    const list = async () => (await cli(p, [], null)).text;
    const on = await list();
    expect(on).toContain('Has these powers, from you: push.');
    expect(on).toMatch(/Asks for: approve\. The plugin cannot turn that on/);
    await cli(p, ['disable', NAME], null);
    expect(await list()).toMatch(/Gets these powers back when you turn it on, if its files are as they were added: push\./);
    const again = await cli(p, ['enable', NAME], null);
    expect(again.text).toContain('Has these powers, from you: push.');
    expect(again.text).toMatch(/Asks for: approve\. The/);
    const cfg = readConfig(p);
    cfg.hooks['after.merge'][0].may = ['push', 'approve'];
    fs.writeFileSync(p.configFile, json(cfg));
    expect(await list()).not.toMatch(/Asks for/);
  });

  it('add is refused when an entry would lend its powers to the plugin, however it is written', async () => {
    const full = project();
    const cfg = { hooks: { 'after.merge': [{ cmd: ['node', path.join(pluginDir(full), 'index.mjs')], may: ['push'] }] } };
    fs.writeFileSync(full.configFile, json(cfg));
    const r = await cli(full, ['add', LINK, '--yes', '--off'], oneCommit());
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/hooks\.after\.merge/);
    expect(readConfig(full)).toEqual(cfg);
    const other = project({ hooks: { 'after.merge': [inFolder('Slack-Merged')] } });
    expect((await cli(other, ['add', LINK, '--yes', '--off'], oneCommit())).code).toBe(ignoresCase(other) ? 1 : 0);
  });

  it('add never takes over a folder that is spelled in another way', async () => {
    const p = project();
    const dir = pluginDir(p, 'Slack-Merged');
    fs.mkdirSync(dir, { recursive: true });
    for (const [rel, text] of Object.entries(treeOf(base))) fs.writeFileSync(path.join(dir, rel), text as string);
    const r = await cli(p, ['add', LINK, '--yes', '--off'], oneCommit());
    expect(r.code).toBe(ignoresCase(p) ? 1 : 0);
    expect(fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'))).toContain('Slack-Merged');
    if (r.code) expect(readConfig(p).plugins).toBeUndefined();
  });
});

describe('a plugin that watches', () => {
  const PP = require(`${LIB}/pluginPump.js`);
  const QC = require(`${LIB}/queueConfig.js`);
  const watching = { ...base, events: ['gate.*'] };
  const next = (manifest: Any) => github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: treeOf({ ...manifest, version: '2.0.0' }) } });
  const state = (p: Any) => PP.readState(path.join(p.root, 'q'), NAME);
  const failing = (gh: Any) => ({ io: { fetchImpl: gh.fetchImpl, write: () => {
    throw new Error('config is locked');
  } } });

  /** The command as queue.mjs calls it; answers how many readers it started. */
  async function starts(p: Any, args: string[], gh: Any) {
    const started: Any[] = [];
    const spawnReader = (...a: Any[]) => {
      started.push(JSON.parse(a[1][2]));
      return { on: () => {}, unref: () => {} };
    };
    const KK = { configFile: () => p.configFile, config: () => QC.config({ root: p.root }), dataFolder: () => path.join(p.root, 'q'), timeLog: QC.timeLog };
    const context = { a: ['plugins', ...args], CONFIG: readConfig(p), KK, MAIN_TREE: p.root, read: () => null };
    const before = process.exitCode;
    const code = await cmdHooks({ context, trackBranchHere: () => null, spawnReader, out: () => {}, interactive: false, env: {}, io: { fetchImpl: gh?.fetchImpl ?? noNetwork } });
    process.exitCode = before;
    for (const s of started) expect(s).toMatchObject({ root: p.root, folder: path.join(p.root, 'q'), configFile: p.configFile });
    return { code, readers: started.length };
  }

  it('the background reader starts after add and turn on, and after an update that adds a watched event', async () => {
    expect(await starts(project({ dataFolder: 'q' }), ['add', LINK, '--yes'], oneCommit(watching))).toEqual({ code: 0, readers: 1 });
    expect(await starts(project({ dataFolder: 'q' }), ['add', LINK, '--yes', '--off'], oneCommit(watching))).toEqual({ code: 0, readers: 0 });
    const p = project({ dataFolder: 'q' });
    expect(await starts(p, ['add', LINK, '--yes'], oneCommit())).toEqual({ code: 0, readers: 0 });
    expect(await starts(p, ['update', NAME, '--yes'], next({ ...base, events: ['after.merge', 'gate.*'] }))).toEqual({ code: 0, readers: 1 });
    expect(await starts(p, ['update', NAME, '--yes'], null)).toEqual({ code: 1, readers: 0 });
    expect(await starts(p, ['remove', NAME], null)).toEqual({ code: 0, readers: 0 });
  });

  it('a power goes to its direct event only: on a watched one it is a config error, and the entry would never run', async () => {
    const p = project({ dataFolder: 'q' });
    const both = { ...base, events: ['after.merge', 'gate.*'], wants: ['push'] };
    expect((await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit(both))).text).toMatch(/push/);
    const { hooks } = readConfig(p);
    expect(hooks['after.merge'][0].may).toEqual(['push']);
    expect(hooks['gate.*'][0].may).toBeUndefined();
    expect((await cli(p, ['update', NAME, '--yes'], next(both))).text).toContain('Powers it keeps: push');
  });

  it('keeps its place in the log when the config cannot be written at a remove, and forgets it at one that works', async () => {
    const p = project({ dataFolder: 'q' });
    await cli(p, ['add', LINK, '--yes'], oneCommit(watching));
    const at = state(p);
    expect(at).not.toBeNull();
    expect((await cli(p, ['remove', NAME], null, null, failing(oneCommit()))).code).toBe(1);
    expect(state(p)).toEqual(at);
    expect((await cli(p, ['remove', NAME], null)).code).toBe(0);
    expect(state(p)).toBeNull();
  });

  it('starts nothing when the config cannot be written at an add, and stays paused at an update', async () => {
    const p = project({ dataFolder: 'q' });
    expect((await cli(p, ['add', LINK, '--yes'], null, null, failing(oneCommit(watching)))).code).toBe(1);
    expect(state(p)).toBeNull();
    await cli(p, ['add', LINK, '--yes'], oneCommit(watching));
    const file = path.join(p.root, 'q', 'plugin-events', `${NAME}.json`);
    fs.writeFileSync(file, json({ ...JSON.parse(fs.readFileSync(file, 'utf8')), fails: 5, paused: { at: 'x', reason: 'why' } }));
    expect((await cli(p, ['update', NAME, '--yes'], null, null, failing(next(watching)))).code).toBe(1);
    expect(state(p).paused).toMatchObject({ reason: 'why' });
    expect((await cli(p, ['update', NAME, '--yes'], next(watching))).code).toBe(0);
    expect(state(p).paused).toBeNull();
  });
});

describe('a plugin with only commands', () => {
  const only = { ...base, events: undefined, needs: ['commands'], commands: [{ name: 'report', run: ['node', 'index.mjs'] }], wants: ['queue'] };
  const next = (manifest: Any) => github({ refs: { HEAD: SHA2 }, trees: { [SHA2]: treeOf({ ...manifest, version: '2.0.0' }) } });
  const entry = (p: Any, event: string) => readConfig(p).hooks[event];

  it('is added and turned on with the power that was ticked, and keeps it through an update, also to a first event', async () => {
    const p = project();
    const r = await cli(p, ['add', LINK, '--yes', '--may', 'queue'], oneCommit(only));
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/^ {2}Events: none$/m);
    expect(r.text).toContain('It is on. Powers: queue.');
    expect(entry(p, 'no-event')).toMatchObject([{ plugin: NAME, may: ['queue'] }]);
    const same = await cli(p, ['update', NAME, '--yes'], next(only));
    expect(same.text).toContain('Powers it keeps: queue');
    expect(entry(p, 'no-event')).toMatchObject([{ plugin: NAME, may: ['queue'] }]);
    const gh = github({ refs: { HEAD: SHA1 }, trees: { [SHA1]: treeOf({ ...only, version: '3.0.0', events: ['after.merge'] }) } });
    const more = await cli(p, ['update', NAME, '--yes'], gh);
    expect(more.text).toContain('New events: after.merge');
    expect(readConfig(p).hooks).toMatchObject({ 'after.merge': [{ plugin: NAME, may: ['queue'] }] });
    expect(entry(p, 'no-event')).toBeUndefined();
  });

  it('off and on again gives the power back, and remove leaves no entry', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'queue'], oneCommit(only));
    await cli(p, ['disable', NAME], null);
    expect(readConfig(p).hooks).toBeUndefined();
    await cli(p, ['enable', NAME], null);
    expect(entry(p, 'no-event')).toMatchObject([{ plugin: NAME, may: ['queue'] }]);
    expect((await cli(p, ['remove', NAME], null)).code).toBe(0);
    expect(readConfig(p).hooks).toBeUndefined();
  });
});

describe('an update says which option it did not use', () => {
  const m = { ...base, wants: ['approve', 'push'] };
  async function added() {
    const p = project();
    await cli(p, ['add', LINK, '--yes', '--may', 'approve'], oneCommit(m));
    return p;
  }

  it('--may when the plugin is up to date: not given with the reason, or already given', async () => {
    const p = await added();
    const no = await cli(p, ['update', NAME, '--yes', '--may', 'push,answer'], oneCommit(m));
    expect(no.code).toBe(1);
    expect(no.text).toMatch(/up to date/);
    expect(no.text).toMatch(/--may push was not used: .*answered no.*\(ravenseat plugins enable slack-merged --may push gives it\)/);
    expect(no.text).toMatch(/--may answer was not used: the plugin does not ask for it/);
    expect(readConfig(p).plugins[NAME].may).toEqual(['approve']);
    const has = await cli(p, ['update', NAME, '--yes', '--may', 'approve'], oneCommit(m));
    expect(has.code).toBe(0);
    expect(has.text).toMatch(/--may approve was not used: .*already has it/);
  });

  it('--discard-edits when there is no new version, or nothing is edited', async () => {
    const p = await added();
    const clean = await cli(p, ['update', NAME, '--yes', '--discard-edits'], oneCommit(m));
    expect(clean.code).toBe(0);
    expect(clean.text).toMatch(/--discard-edits was not used: you have changed no file/);
    fs.writeFileSync(path.join(pluginDir(p), 'index.mjs'), '// mine\n');
    const mine = await cli(p, ['update', NAME, '--yes', '--discard-edits'], oneCommit(m));
    expect(mine.code).toBe(1);
    expect(mine.text).toMatch(/--discard-edits was not used: there is no new version.*still there/);
    expect(fs.readFileSync(path.join(pluginDir(p), 'index.mjs'), 'utf8')).toBe('// mine\n');
    expect((await cli(p, ['update', NAME], oneCommit(m))).text).not.toMatch(/not used/);
  });
});

// PLUG-POWER-1: the power and the place come with enable and pair, and only what the user said yes to.
describe('enable gives a plugin its powers and its place', () => {
  const wants = ['approve', { power: 'push', why: 'to publish' }, 'push-force', 'fly'];
  /** A plugin folder the user made; it has no record. */
  const own = (manifest: Any = { ...base, wants }, config?: Any) => {
    const p = project(config);
    fs.mkdirSync(pluginDir(p, manifest.name), { recursive: true });
    for (const [rel, text] of Object.entries(treeOf(manifest))) fs.writeFileSync(path.join(pluginDir(p, manifest.name), rel), text as string);
    return p;
  };
  const mayNow = (p: Any, event = 'after.merge') => readConfig(p).hooks?.[event]?.[0]?.may ?? [];
  const closed = [null] as Any;

  it.each([
    ['Enter gives the ticked ones', '', ['approve', 'push']],
    ['a number takes one away', '1', ['push']],
    ['all numbers give nothing, and it is on', '1,2,3', []],
    ['push-force only by its own +', '1,2,+3', ['push-force']],
  ])('in a terminal: %s', async (_what, answer, may) => {
    const p = own();
    const r = await cli(p, ['enable', NAME], null, [answer]);
    expect(r.code, r.text).toBe(0);
    expect(r.asked).toHaveLength(1);
    expect(r.text).toMatch(/\[x\].*push: .*\n?/);
    expect(readConfig(p).hooks['after.merge']).toHaveLength(1);
    expect(mayNow(p)).toEqual(may);
  });

  it.each([
    ['a number that is not in the list', ['9']],
    ['a word', ['yes']],
    ['a closed input', closed],
  ])('in a terminal: %s changes nothing', async (_what, answers) => {
    const p = own();
    const before = fs.readFileSync(p.configFile, 'utf8');
    const r = await cli(p, ['enable', NAME], null, answers);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/Nothing was changed/);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
  });

  it('asks nothing when --may is the answer, or when it has all it asks for', async () => {
    const p = own({ ...base, wants: ['push'] });
    expect(await cli(p, ['enable', NAME, '--may', 'push'], null, [])).toMatchObject({ code: 0, asked: [] });
    expect(mayNow(p)).toEqual(['push']);
    expect(await cli(p, ['enable', NAME], null, [])).toMatchObject({ code: 0, asked: [] });
    expect(mayNow(p)).toEqual(['push']);
  });

  it('without a terminal: none is given without --may, and the output has the whole command', async () => {
    const p = own();
    const r = await cli(p, ['enable', NAME], null);
    expect(r).toMatchObject({ code: 0, asked: [] });
    expect(mayNow(p)).toEqual([]);
    expect(r.text).toContain(`ravenseat plugins enable ${NAME} --may approve,push,push-force`);
    const one = await cli(p, ['enable', NAME, '--may', 'push', '--by', 'owner'], null);
    expect(one.code, one.text).toBe(0);
    expect(mayNow(p)).toEqual(['push']);
    expect(one.text).toContain(`ravenseat plugins enable ${NAME} --may approve,push-force`);
  });

  it.each([
    [['--may', 'push', '--may', 'approve'], ['approve', 'push']],
    [['--may', 'push,push-force'], ['push', 'push-force']],
  ])('%j gives exactly those', async (args, may) => {
    const p = own();
    expect((await cli(p, ['enable', NAME, ...args], null)).code).toBe(0);
    expect([...mayNow(p)].sort()).toEqual(may);
  });

  it.each([
    [['--may', 'queue'], 1],
    [['--may', 'push,owner-answer'], 1],
    [['--may', 'all'], 1],
    [['--may', 'fly'], 1],
    [['--may'], 2],
    [['--may', '--block'], 2],
    [['--may', 'push', '--by', 'claude'], 2],
    [['--yes'], 2],
    [['--decides', 'launch'], 2],
    [['--decides', 'order'], 1],
  ])('%j is refused and changes nothing', async (args, code) => {
    for (const answers of [null, ['']]) {
      const p = own();
      const before = fs.readFileSync(p.configFile, 'utf8');
      const r = await cli(p, ['enable', NAME, ...args], null, answers);
      expect(r.code, r.text).toBe(code);
      expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
    }
  });

  it('a track is refused with the new options too, and so is a plugin', async () => {
    const p = own();
    const before = fs.readFileSync(p.configFile, 'utf8');
    const PA = require(`${LIB}/pluginActions.js`);
    const hooks = { 'after.merge': [{ plugin: NAME, cmd: ['node', `.ravenseat/hooks/${NAME}/index.mjs`], may: ['all'] }] };
    for (const more of [[], ['--may', 'push'], ['--may', 'push', '--by', 'owner'], ['--decides', 'order', '--yes']]) {
      const r = await cli(p, ['enable', NAME, ...more], null, [''], { trackHere: 'queue/A-1' });
      expect(r).toMatchObject({ code: 1, asked: [] });
      expect(r.text).toMatch(/track worktree/);
      for (const word of ['plugins', 'hooks'])
        expect(PA.admit({ args: [word, 'enable', NAME, ...more], name: NAME, cwd: p.root, root: p.root, main: p.root, folder: p.root, hooks }).refuse).toMatch(/only you can/);
    }
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
  });

  it('another orchestrator cannot answer the question for the owner', () => {
    const HO = require(`${LIB}/approval/hostOwner.js`);
    const strong = own();
    const weak = own({ ...base, wants: ['approve', 'push'] });
    const said = (p: Any, args: string[], interactive = true, config: Any = { ...readConfig(p), root: p.root }) => HO.ownerCallOf({ name: 'plugins', args, config, interactive });
    expect(said(strong, ['enable', NAME])).toMatch(/asks for the plugin's powers/);
    expect(said(strong, ['enable', NAME], false)).toBeNull();
    expect(said(weak, ['enable', NAME])).toBeNull();
    expect(said(strong, ['enable', NAME, '--may', 'push'])).toBeNull();
    expect(said(strong, ['enable', NAME, '--may', 'push-force'])).not.toBeNull();
    expect(said(strong, ['enable', NAME], true, { get root() { throw new Error('fake-unreadable'); } })).toMatch(/asks for/);
  });

  it('one that is on gets the power and keeps --block, and its record says so', async () => {
    const p = project();
    const m = { ...base, events: ['before.merge'], canBlock: true, wants: ['approve', 'push'] };
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit(m));
    await cli(p, ['enable', NAME, '--block'], null);
    const r = await cli(p, ['enable', NAME, '--may', 'approve'], null);
    expect(r.code, r.text).toBe(0);
    expect([...mayNow(p, 'before.merge')].sort()).toEqual(['approve', 'push']);
    expect(readConfig(p).hooks['before.merge'][0].cmd).toContain('--block');
    expect([...readConfig(p).plugins[NAME].may].sort()).toEqual(['approve', 'push']);
  });

  const CHANGED = /The files of [\w-]+ are not as they were added/;
  it.each([
    ['the number: not given back', 'off', '1', []],
    ['Enter: given, and said before the question', 'off', '', ['push']],
    ['Enter, for one that is on', 'on', '', ['approve', 'push']],
  ])('files that are not the ones added, %s', async (_what, state, answer, may) => {
    const p = project();
    const wanted = state === 'on' ? ['approve', 'push'] : ['push'];
    await cli(p, ['add', LINK, '--yes', '--may', 'push'], oneCommit({ ...base, wants: wanted }));
    if (state === 'off') await cli(p, ['disable', NAME], null);
    fs.appendFileSync(path.join(pluginDir(p), 'index.mjs'), '// edited\n');
    const r = await cli(p, ['enable', NAME], null, [answer]);
    expect(r.asked).toHaveLength(1);
    expect(r.text.split('asks for:')[0]).toMatch(CHANGED);
    expect(r.text.split('asks for:')[1]).toMatch(CHANGED);
    expect([...mayNow(p)].sort()).toEqual(may);
    if (!may.length) expect(r.text).toContain(`ravenseat plugins enable ${NAME} --may push`);
    const named = await cli(p, ['enable', NAME, '--may', wanted.join(',')], null);
    expect(named.code).toBe(0);
    expect(named.text).toMatch(CHANGED);
    expect([...mayNow(p)].sort()).toEqual(wanted);
  });

  it('pair says that the files are not the ones added, before it asks', async () => {
    const p = project();
    await cli(p, ['add', LINK, '--yes'], oneCommit({ ...base, events: ['question.opened'], wants: ['owner-answer'] }));
    expect((await cli(p, ['pair', NAME], null, ['n'], { folder: p.root })).text).not.toMatch(CHANGED);
    fs.appendFileSync(path.join(pluginDir(p), 'index.mjs'), '// edited\n');
    expect((await cli(p, ['pair', NAME], null, ['n'], { folder: p.root })).text).toMatch(CHANGED);
  });

  it('"only you can give" names just the powers that Claude has to ask about', async () => {
    const weak = await cli(own({ ...base, wants: ['approve', 'push', 'queue'] }), ['enable', NAME], null);
    expect(weak.text).toContain(`--may approve,push,queue`);
    expect(weak.text).not.toMatch(/only you can/i);
    expect((await cli(own(), ['enable', NAME], null)).text).toMatch(/--may approve,push,push-force \(only you can give push-force\)/);
  });

  it('a sample that is one file, and a chat plugin that ships', async () => {
    const p = project();
    const sample = await cli(p, ['enable', 'auto-approve-rules'], null);
    expect(sample.text).toContain('ravenseat plugins enable auto-approve-rules --may approve');
    expect(mayNow(p, 'before.merge')).toEqual([]);
    expect((await cli(p, ['enable', 'auto-approve-rules', '--may', 'approve'], null)).code).toBe(0);
    expect(mayNow(p, 'before.merge')).toEqual(['approve']);
    expect((await cli(p, ['enable', 'telegram'], null, ['+1'])).code).toBe(0);
    expect(mayNow(p, 'question.opened')).toEqual(['owner-answer']);
    expect((await cli(project(), ['enable', 'telegram'], null, [''])).text).toMatch(/\[ \].*owner-answer/);
  });

  it.each([
    ['fair-share', 'slots', []],
    ['team', 'order', ['queue']],
  ])('%s gets its place on a yes, by question or by option', async (name, point, may) => {
    const place = (p: Any) => readConfig(p).pluginDecides;
    const asked = project();
    const r = await cli(asked, ['enable', name], null, ['']);
    expect(r.code, r.text).toBe(0);
    expect(r.asked).toHaveLength(1);
    expect(place(asked)).toEqual({ [point]: name });
    const got = Object.values(readConfig(asked).hooks as Record<string, Any[]>).flat().flatMap((e) => e.may ?? []);
    expect([...new Set(got)]).toEqual(may);
    const no = project();
    expect((await cli(no, ['enable', name], null, [String(may.length + 1)])).code).toBe(0);
    expect(place(no)).toBeUndefined();
    const piped = project();
    expect((await cli(piped, ['enable', name], null)).text).toContain(`ravenseat plugins enable ${name} --decides ${point}`);
    expect(place(piped)).toBeUndefined();
    expect((await cli(piped, ['enable', name, '--decides', point], null)).code).toBe(0);
    expect(place(piped)).toEqual({ [point]: name });
    const off = await cli(piped, ['disable', name], null);
    expect(off.text).toMatch(/no longer decides/);
    expect(place(piped)?.[point]).toBeUndefined();
    // The board has no question, so its answer names the command, from the Plugins tab and from the Hooks panel.
    const { root, configFile } = piped;
    const tab = async (on: boolean) => ((await pluginAction({ do: on ? 'on' : 'off', name }, { root, configFile, env: {} })) as Any).answer;
    const panel = async (on: boolean) => hooksToggle({ name, on }, { root, configFile }).answer as Any;
    for (const turn of [tab, panel]) {
      expect(await turn(true)).toMatchObject({ ok: true, message: expect.stringContaining(`ravenseat plugins enable ${name} --decides ${point}`) });
      expect((await cli(piped, ['enable', name, '--decides', point], null)).code).toBe(0);
      expect((await turn(true)).message).not.toMatch(/--decides/);
      expect((await turn(false)).message).toMatch(/no longer decides/);
    }
  });

  it('the place of another plugin is named, and is taken only on a yes', async () => {
    const mine = { baseBranch: 'main', pluginDecides: { slots: 'my-slots', order: 'my-order' } };
    const place = (p: Any) => readConfig(p).pluginDecides;
    const p = project(mine);
    const plain = await cli(p, ['enable', 'fair-share'], null, ['']);
    expect(plain.code, plain.text).toBe(0);
    expect(plain.text).toMatch(/\[ \].*my-slots decides that now/);
    expect(place(p)).toEqual(mine.pluginDecides);
    const held = await cli(p, ['enable', 'fair-share', '--decides', 'slots'], null);
    expect(held.code).toBe(1);
    expect(held.text).toMatch(/my-slots decides .* --decides slots --yes/);
    expect(place(p)).toEqual(mine.pluginDecides);
    // Off and on again takes nothing from the plugin that decides.
    await cli(p, ['disable', 'fair-share'], null);
    expect(place(p)).toEqual(mine.pluginDecides);
    expect((await cli(p, ['enable', 'fair-share'], null, ['+1'])).code).toBe(0);
    expect(place(p)).toEqual({ slots: 'fair-share', order: 'my-order' });
    const q = project(mine);
    expect((await cli(q, ['enable', 'fair-share', '--decides', 'slots', '--yes'], null)).code).toBe(0);
    expect(place(q)).toEqual({ slots: 'fair-share', order: 'my-order' });
    expect((await cli(q, ['enable', 'fair-share', '--decides', 'order', '--yes'], null)).code).toBe(1);
    expect(place(q)).toEqual({ slots: 'fair-share', order: 'my-order' });
  });

  it('every other text in the config stays as the user wrote it', async () => {
    const p = own({ ...base, needs: ['decide'], wants });
    const text = ['{', '  "_comment": "do not touch:  two  spaces",', '  "baseBranch":   "main",', '  "maxConcurrent" : 3,', '  "hooks": {', '    "gate.failed": [ {"cmd": ["node","mine.mjs"], "required": false} ]', '  },', '  "focus": { "ids": ["A-1",   "A-2"] }', '}', ''].join('\n');
    const kept = text.split('\n').filter((l) => l.includes(':'));
    fs.writeFileSync(p.configFile, text);
    for (const args of [['enable', NAME, '--may', 'push', '--decides', 'order'], ['disable', NAME]]) {
      expect((await cli(p, args, null)).code).toBe(0);
      const now = fs.readFileSync(p.configFile, 'utf8');
      for (const line of kept) expect(now, args[0]).toContain(line.replace(/,$/, ''));
    }
    expect(readConfig(p)).toMatchObject(JSON.parse(text));
    // A power for one that is on can change the layout of the file, never what it says.
    await cli(p, ['enable', NAME], null);
    expect((await cli(p, ['enable', NAME, '--may', 'push,approve'], null)).code).toBe(0);
    expect(readConfig(p)).toMatchObject(JSON.parse(text));
    // A file with // comments is no JSON: it is refused, and not touched.
    const odd = `// mine\n${text}`;
    fs.writeFileSync(p.configFile, odd);
    const lines: string[] = [];
    expect(await hooksMain(['enable', NAME, '--may', 'push'], { ...p, cfg: {}, env: {}, trackHere: null, interactive: false, out: (l: string) => lines.push(l) } as Any)).not.toBe(0);
    expect(lines.join('\n')).toMatch(/queue\.config\.json/);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(odd);
  });

  it('pair gives a missing power on a yes, or prints the whole command', async () => {
    const chat = { ...base, name: 'chat', events: ['question.opened'], wants: ['owner-answer'] };
    const at = (p: Any) => ({ folder: p.root });
    const p = own(chat);
    await cli(p, ['enable', 'chat'], null);
    const before = fs.readFileSync(p.configFile, 'utf8');
    for (const [answers, args] of [[[''], []], [['n'], []], [null, []], [null, ['--may', 'owner-answer']]] as [string[] | null, string[]][]) {
      const r = await cli(p, ['pair', 'chat', ...args], null, answers, at(p));
      expect(r.code, r.text).toBe(1);
      if (!answers) expect(r.text).toMatch(/ravenseat plugins enable chat --may owner-answer\n.*ravenseat plugins pair chat --may owner-answer/);
      expect(r.text).not.toMatch(/Send this code/);
      expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
    }
    const yes = await cli(p, ['pair', 'chat'], null, ['y'], at(p));
    expect(yes.code, yes.text).toBe(0);
    expect(yes.text).toMatch(/Send this code to the bot of chat/);
    expect(mayNow(p, 'question.opened')).toEqual(['owner-answer']);
    // One that is off is turned on with it, and one that does not ask for the power never gets it.
    const off = own(chat);
    const on = await cli(off, ['pair', 'chat'], null, ['yes'], at(off));
    expect(on.asked[0]).toMatch(/and turn it on/);
    expect(on.code, on.text).toBe(0);
    const never = own({ ...chat, wants: ['push'] });
    const no = await cli(never, ['pair', 'chat'], null, [], at(never));
    expect(no).toMatchObject({ code: 1, asked: [] });
    expect(readConfig(never).hooks).toBeUndefined();
  });
});

describe('the parts the board will call', () => {
  it('lookUp gives the dialog\'s fields, and addPlugin refuses a power that was not asked for', async () => {
    const p = project();
    const gh = oneCommit({ ...base, wants: [{ power: 'approve', why: 'x' }] });
    const o = { ...p, cwd: p.root, io: { fetchImpl: gh.fetchImpl } };
    const l = await PF.lookUp(LINK, o);
    expect(l).toMatchObject({ ok: true, look: { source: LINK, commit: SHA1, plugin: { name: NAME, title: base.title }, powers: [{ power: 'approve', why: 'x', known: true }], cannotTurnOn: null } });
    expect(await PF.addPlugin(l.look, { on: true, may: ['push'] }, o)).toMatchObject({ ok: false });
    expect(await PF.addPlugin(l.look, { on: true, may: ['approve'] }, o)).toMatchObject({ ok: true });
    expect(await PF.lookUp(LINK, o)).toMatchObject({ ok: false, line: expect.stringMatching(/already added/) });
  });
});
