// =============================================================
// pluginFileCount.test.ts: the number of files in the look before a plugin is added (queue-board/api/hooks.mjs countFiles,
// the `look` action of POST /api/plugin). The dialog shows it: boardPlugins.test.ts.
//
// Locks: (1) a folder counts what an add would copy; (2) a GitHub link counts the files under the plugin's folder at the
// commit that was shown, with one GET; (3) a list that fails, moves, is cut short, is too long, is no list or has no file of the plugin gives null, and the
// look goes on. The network is a stand-in; no process.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginAction } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});
function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-count-')));
  temps.push(root);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, '{}');
  return { root, configFile, folder: root };
}
const SHA = '3'.repeat(40);
const manifest = JSON.stringify({ format: 1, name: 'my-plugin', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs'], events: ['after.merge'] });
const TREE = `https://api.github.com/repos/acme/plugins/git/trees/${SHA}?recursive=1`;

/** A look at a link, with `tree` as the answer to the list of files. */
async function lookAt(source: string, tree: () => Response) {
  const urls: string[] = [];
  const fetchImpl = async (url: string) => {
    urls.push(url);
    if (url.includes('/git/trees/')) return tree();
    if (url.startsWith('https://raw.githubusercontent.com/')) return new Response(manifest);
    if (url.endsWith('/commits/HEAD')) return new Response(SHA);
    if (url.endsWith('/git/ref/heads/main')) return new Response(JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: SHA } }));
    return new Response('{}', { status: 404 });
  };
  const r: Any = await pluginAction({ do: 'look', source }, { ...project(), env: {}, io: { fetchImpl } } as Any);
  return { answer: r.answer, trees: urls.filter((u) => u.includes('/git/trees/')) };
}
const blob = (p: string) => ({ path: p, type: 'blob' });
const list = (tree: Any[], more: Any = {}) => () => new Response(JSON.stringify({ sha: SHA, tree, truncated: false, ...more }));

describe('the number of files in the look', () => {
  it('a folder: the files an add would copy, without .git and private files', async () => {
    const p = project();
    const dir = path.join(p.root, 'source');
    for (const f of ['ravenseat-plugin.json', 'index.mjs', 'lib/a.mjs', 'lib/deep/b.mjs', '.git/HEAD', '.git/refs/x', '.env', 'lib/.env.local/c.txt', 'lib/server.pem']) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), f === 'ravenseat-plugin.json' ? manifest : 'x');
    }
    const look: Any = await pluginAction({ do: 'look', source: dir }, { ...p, env: {} } as Any);
    expect(look.answer).toMatchObject({ ok: true, fileCount: 4 });
    const added: Any = await pluginAction({ do: 'fetch', source: dir, commit: null, seen: look.answer.seen, on: false }, { ...p, env: {} } as Any);
    expect(added.answer.ok).toBe(true);
    const copied = fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks', 'my-plugin'), { recursive: true }) as string[];
    expect(copied.filter((f) => /\.\w+$/.test(f))).toHaveLength(4);
  });

  it('a link: one GET of the tree at the commit, and only the files under the plugin folder', async () => {
    const tree = [blob('README.md'), blob('mine/ravenseat-plugin.json'), { path: 'mine/lib', type: 'tree' }, blob('mine/index.mjs'), blob('mine/lib/a.mjs'), blob('mine-too/x.mjs')];
    const inFolder = await lookAt('https://github.com/acme/plugins/tree/main/mine', list(tree));
    expect(inFolder.answer).toMatchObject({ ok: true, commit: SHA, fileCount: 3 });
    expect(inFolder.trees).toEqual([TREE]);
    expect((await lookAt('https://github.com/acme/plugins', list(tree))).answer.fileCount).toBe(5);
  });

  it('a list that fails, is refused, cut short, too long or no list gives null, and the look goes on', async () => {
    const cases: Record<string, () => Response> = {
      failed: () => {
        throw new Error('no network');
      },
      refused: () => new Response('{}', { status: 403 }),
      moved: () => new Response(null, { status: 302, headers: { location: 'https://example.com/' } }),
      'cut short': list([blob('index.mjs')], { truncated: true }),
      'too long': () => new Response(' '.repeat(8 * 1024 * 1024 + 1)),
      'not JSON': () => new Response('<html>'),
      'no list': () => new Response('{"truncated":false}'),
    };
    for (const [name, tree] of Object.entries(cases)) {
      const { answer, trees } = await lookAt('https://github.com/acme/plugins', tree);
      expect(answer, name).toMatchObject({ ok: true, name: 'my-plugin', commit: SHA, fileCount: null });
      expect(trees, name).toHaveLength(1);
    }
  });

  it('a list with no file under the plugin folder is unknown, not 0', async () => {
    const { answer } = await lookAt('https://github.com/acme/plugins/tree/main/mine', list([blob('README.md'), blob('mine-too/x.mjs')]));
    expect(answer).toMatchObject({ ok: true, fileCount: null });
  });
});
