// pluginsList (queue-board/api/hooks.mjs) says for each installed plugin if it stops the step (--block). The Plugins tab
// shows the choice for a folder plugin from this field: without it there is no checkbox (board/hooks.js pluginBlocking).
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pluginsList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

const require = createRequire(import.meta.url);
const HC = require('../../../../plugin/scripts/orchestrator/lib/hookCatalog.js');

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A project with one plugin of its own in .ravenseat/hooks/mine, not turned on. */
function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pluginsblocking-')));
  temps.push(root);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, '{}\n');
  const dir = path.join(root, '.ravenseat', 'hooks', 'mine');
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { format: 1, name: 'mine', version: '1.0.0', title: 'Mine', description: 'x', events: ['before.merge'], run: ['node', 'mine.mjs'], canBlock: true };
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'mine.mjs'), '');
  return {
    turnOn: (name: string, block: boolean) => expect(HC.enableSample(name, { root, configFile, block }).code).toBe(0),
    turnOff: (name: string) => expect(HC.disableSample(name, { root, configFile }).code).toBe(0),
    shown: (name: string) => {
      const list = pluginsList({ root, configFile, folder: path.join(root, 'data') }) as any;
      const p = list.installed.find((x: { name: string }) => x.name === name);
      return p && { source: p.source, on: p.on, blocking: p.blocking };
    },
  };
}

describe('pluginsList: does an installed plugin stop the step', () => {
  it('a folder plugin: true with --block, false without it, and false when it is turned off', () => {
    const p = project();
    expect(p.shown('mine')).toEqual({ source: 'folder', on: [], blocking: false });
    p.turnOn('mine', true);
    expect(p.shown('mine')).toEqual({ source: 'folder', on: ['before.merge'], blocking: true });
    p.turnOff('mine');
    expect(p.shown('mine')).toEqual({ source: 'folder', on: [], blocking: false });
    p.turnOn('mine', false);
    expect(p.shown('mine')).toEqual({ source: 'folder', on: ['before.merge'], blocking: false });
  });

  it('a plugin is not blocking because another one at the same step is', () => {
    const p = project();
    p.turnOn('commitlint', true);
    p.turnOn('mine', false);
    expect(p.shown('mine')).toMatchObject({ blocking: false });
    expect(p.shown('commitlint')).toMatchObject({ source: 'sample', blocking: true });
  });
});
