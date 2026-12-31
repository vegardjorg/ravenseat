// =============================================================
// hookCatalog.test.ts: lib/hookCatalog.js (`ravenseat hooks enable|disable <name>`, HOOKS-4) and the three sample hooks in
// plugin/docs/queue/hooks-examples/ (diff-hygiene, migration-safety, bootstrap-codegen).
//
// Locks: (1) enable copies the sample into .ravenseat/hooks/ and adds ONE hooks.<event> entry with required false; a
// second run changes nothing; a locally changed copy is never overwritten; (2) disable removes the entry and keeps the
// file; (3) diff-hygiene and migration-safety answer a note by default and a block only with --block; (4)
// bootstrap-codegen runs nothing and exits 0 without a known codegen tool; (5) enable and disable are refused from a
// track worktree; (6) wave 2 (HOOKS-SAMPLES-2): eight more samples enable and disable on their events (notify-sound on
// two), auto-approve-rules never approves a protected path, guard file, other class or code file; (7) team samples
// (HOOKS-TEAMS-1): linear-sync and jira-sync create or link an issue on task.added, move it on after.merge, comment on
// after.push, send nothing and write nothing without env, and never print a credential (fake HTTP only). Unit level: no child process (the samples' pure parts are imported, the runner is a stub).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hooksList, hooksToggle } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const HC = require(`${LIB}/hookCatalog.js`);
const EX = '../../../../plugin/docs/queue/hooks-examples';

const temps: string[] = [];
function project(configText = '{\n  "baseBranch": "main"\n}\n') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hookcat-')));
  temps.push(root);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, configText);
  return { root, configFile };
}
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});
const readConfig = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

describe('the catalog', () => {
  it('starts with the five wave 1 samples (three checks, two notify), each with an event and a purpose', () => {
    const names = HC.SAMPLES.map((s: { name: string }) => s.name);
    expect(names.slice(0, 5)).toEqual(['diff-hygiene', 'migration-safety', 'bootstrap-codegen', 'ntfy-owner-needed', 'slack-queue-idle']);
    expect(HC.sampleFor('diff-hygiene').event).toBe('before.merge');
    expect(HC.sampleFor('migration-safety').event).toBe('before.merge');
    expect(HC.sampleFor('bootstrap-codegen').event).toBe('worktree.created');
    for (const s of HC.SAMPLES) expect(s.purpose.length).toBeGreaterThan(10);
    for (const name of ['diff-hygiene', 'migration-safety', 'bootstrap-codegen'])
      expect(fs.existsSync(path.join(HC.SAMPLE_DIR, `${name}.mjs`))).toBe(true);
  });

  it('wave 2: lists the eight new samples, each with its events, a shipped file and a catalog line', () => {
    const events = Object.fromEntries(HC.SAMPLES.map((s: { name: string; events: string[] }) => [s.name, s.events]));
    expect(Object.keys(events).slice(5, 13)).toEqual(Object.keys(WAVE2));
    for (const [name, evs] of Object.entries(WAVE2)) {
      expect(events[name]).toEqual(evs);
      expect(HC.sampleFor(name).event).toBe(evs[0]);
      expect(fs.existsSync(path.join(HC.SAMPLE_DIR, `${name}.mjs`))).toBe(true);
      expect(HC.catalogLines().join('\n')).toContain(`  ${name} (${evs.join(', ')}`);
    }
    expect(HC.sampleFor('commitlint').blockable).toBe(true);
    expect(HC.sampleFor('bundle-size').blockable).toBe(true);
    expect(HC.sampleFor('auto-approve-rules').blockable).toBe(false);
    for (const s of HC.SAMPLES) expect(Object.isFrozen(s.events)).toBe(true);
  });
});

describe('the samples and the command as plugins (PLUGIN-FORMAT-1)', () => {
  const PM = require(`${LIB}/pluginManifest.js`);
  const UH = require(`${LIB}/userHooks.js`);

  it('every sample in the catalog is listed in the docs, with its events, --block and every environment variable', () => {
    const doc = fs.readFileSync(path.join(__dirname, '../../../../plugin/docs/queue/plugins.md'), 'utf8');
    const part = doc.split(/^## /m).find((p) => p.startsWith('The catalog\n') || p.startsWith('The catalog\r\n')) ?? '';
    const rows = [...part.matchAll(/^\| `([a-z0-9-]+)` \|(.*)$/gm)].map((m) => ({ name: m[1], text: m[2] }));
    const shipped = [...HC.SAMPLES, ...HC.folderSamples()]; // one file, or a folder
    expect(rows.map((r) => r.name).sort()).toEqual(shipped.map((s: { name: string }) => s.name).sort());
    for (const { name, text } of rows) {
      const s = HC.sampleFor(name) ?? { ...HC.folderSample(name), blockable: HC.folderSample(name).canBlock };
      const [events, , env, block] = text.split('|').map((c) => c.trim());
      const words = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
      expect(words(events), name).toEqual([...s.events]);
      expect(words(env), name).toEqual(s.env.map((e: { name: string }) => e.name));
      expect(block, name).toBe(s.blockable ? 'yes' : 'no');
    }
    const contract = fs.readFileSync(path.join(__dirname, '../../../../plugin/docs/queue/user-hooks.md'), 'utf8');
    expect(contract).toContain('(plugins.md#the-catalog)');
  });

  it('each of the 17 samples passes the plugin format, and each env name it lists is read by its script', () => {
    expect(HC.SAMPLES).toHaveLength(17);
    for (const s of HC.SAMPLES) {
      const r = PM.checkManifest(HC.sampleManifest(s));
      expect(r.error, s.name).toBeNull();
      expect(r.plugin).toMatchObject({ name: s.name, title: s.title, category: s.category, events: [...s.events], laterEvents: [], canBlock: s.blockable });
      const source = fs.readFileSync(path.join(HC.SAMPLE_DIR, s.file), 'utf8');
      for (const e of s.env) expect(source, `${s.name} ${e.name}`).toContain(e.name);
      const read = [...source.matchAll(/\bconst ENV\w* = '([A-Z_]+)'/g)].map((m) => m[1]);
      expect(s.env.map((e: { name: string }) => e.name)).toEqual(expect.arrayContaining(read));
    }
  });

  it('an entry set up before plugins runs unchanged: same command, time limit, powers and name, and the list keeps its line', async () => {
    const { hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const hooks = {
      'after.merge': [{ cmd: ['node', '.ravenseat/hooks/own.mjs'] }, { cmd: ['node', '.ravenseat/hooks/team/index.mjs'], timeoutSec: 45, may: ['push'] }],
      'before.merge': [{ cmd: ['node', '.ravenseat/hooks/diff-hygiene.mjs', '--block'], required: true }],
    };
    const { root, configFile } = project(JSON.stringify({ hooks }, null, 2));
    fs.mkdirSync(path.join(root, '.ravenseat', 'hooks', 'team'), { recursive: true });
    for (const f of ['own.mjs', 'team/index.mjs', 'diff-hygiene.mjs']) fs.writeFileSync(path.join(root, '.ravenseat', 'hooks', f), '// mine\n');
    const textBefore = fs.readFileSync(configFile, 'utf8');
    expect(UH.readHooks({ hooks })).toEqual({
      errors: [],
      hooks: {
        'after.merge': [
          { cmd: hooks['after.merge'][0].cmd, timeoutSec: 30, required: false, name: 'own.mjs' },
          { cmd: hooks['after.merge'][1].cmd, timeoutSec: 45, required: false, name: 'index.mjs', may: ['push'] },
        ],
        'before.merge': [{ cmd: hooks['before.merge'][0].cmd, timeoutSec: 30, required: true, name: 'diff-hygiene.mjs' }],
      },
    });
    const ran: string[][] = [];
    const run = (o: { argv: string[] }) => {
      ran.push(o.argv);
      return { ok: true, exit: 0, timedOut: false, durationSec: 0, tail: [], stdout: '' };
    };
    const lines: string[] = [];
    const o = { cfg: { hooks }, root, configFile, run, env: {}, out: (l: string) => lines.push(l) };
    expect(hooksMain(['test', 'after.merge'], o)).toBe(0);
    expect(ran).toEqual(hooks['after.merge'].map((h) => h.cmd));
    expect(hooksMain([], o)).toBe(0);
    expect(lines).toContain('after.merge: node .ravenseat/hooks/own.mjs (timeout 30 s, async)');
    expect(lines.join('\n')).toMatch(/diff-hygiene \d+\.\d+\.\d+: Leftovers in the diff \(sample; events before\.merge; on for before\.merge\)/);
    expect(fs.readFileSync(configFile, 'utf8')).toBe(textBefore);
  });

  it('ravenseat plugins and ravenseat hooks give the same help', async () => {
    const { hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const USAGE = require('../../../../plugin/scripts/orchestrator/usage/index.js');
    const help = USAGE.commandLines('hooks'); // what `ravenseat hooks --help` prints (ravenseat.mjs)
    expect(help.join('\n')).toMatch(/enable <name>[\s\S]*disable <name>[\s\S]*test <event>/);
    for (const line of ['plugins add <link or folder>', 'plugins update <name>', 'plugins remove <name>']) expect(help.join('\n')).toContain(line);
    expect(USAGE.commandLines('plugins')).toEqual(help);
    for (const args of [['--help'], ['help'], ['enable', '-h']]) {
      const lines: string[] = [];
      expect(hooksMain(args, { cfg: {}, root: os.tmpdir(), out: (l: string) => lines.push(l) })).toBe(0);
      expect(lines).toEqual(help);
    }
    const dispatch = fs.readFileSync(path.join(__dirname, '../../../../plugin/scripts/orchestrator/queue.mjs'), 'utf8');
    expect(dispatch).toContain("command === 'hooks' || command === 'plugins'");
  });
});

const WAVE2: Record<string, string[]> = {
  'auto-approve-rules': ['before.merge'],
  'standup-note': ['after.merge'],
  'notify-sound': ['owner.needed', 'queue.idle'],
  'notify-discord': ['owner.needed', 'queue.idle'],
  'direnv-allow': ['worktree.created'],
  'sqlite-test-clone': ['worktree.created'],
  commitlint: ['before.merge'],
  'bundle-size': ['before.merge'],
};

describe('wave 2 enable and disable', () => {
  it('each new sample enables on its events with required false, a second run changes nothing, and disable removes every entry', () => {
    for (const [name, evs] of Object.entries(WAVE2)) {
      const { root, configFile } = project();
      expect(HC.enableSample(name, { root, configFile }).code).toBe(0);
      const rel = `.ravenseat/hooks/${name}.mjs`;
      const hooks = readConfig(configFile).hooks;
      expect(Object.keys(hooks)).toEqual(evs);
      for (const ev of evs) expect(hooks[ev]).toEqual([{ cmd: ['node', rel], ...(name === 'bundle-size' ? { timeoutSec: 600 } : {}), required: false }]);
      const textBefore = fs.readFileSync(configFile, 'utf8');
      expect(HC.enableSample(name, { root, configFile }).lines.join('\n')).toMatch(/already/);
      expect(fs.readFileSync(configFile, 'utf8')).toBe(textBefore);
      const off = HC.disableSample(name, { root, configFile });
      expect(off.code).toBe(0);
      expect(off.lines.join('\n')).toContain(evs.map((ev) => `hooks.${ev}`).join(' and '));
      expect(readConfig(configFile).hooks).toBeUndefined();
      expect(fs.existsSync(path.join(root, ...rel.split('/')))).toBe(true);
      expect(HC.disableSample(name, { root, configFile }).lines.join('\n')).toMatch(/not enabled/);
    }
  });

  it('notify-sound keeps an entry the user set on queue.idle, and --block is refused on a sample that never blocks', () => {
    const own = { cmd: ['node', 'x.mjs'] };
    const { root, configFile } = project(JSON.stringify({ hooks: { 'queue.idle': [own] } }, null, 2));
    HC.enableSample('notify-sound', { root, configFile });
    expect(readConfig(configFile).hooks['queue.idle']).toEqual([own, { cmd: ['node', '.ravenseat/hooks/notify-sound.mjs'], required: false }]);
    HC.disableSample('notify-sound', { root, configFile });
    expect(readConfig(configFile).hooks).toEqual({ 'queue.idle': [own] });
    expect(HC.enableSample('auto-approve-rules', { root, configFile, block: true }).code).toBe(2);
    expect(HC.enableSample('commitlint', { root, configFile, block: true }).code).toBe(0);
    expect(readConfig(configFile).hooks['before.merge'][0].cmd).toContain('--block');
  });
});

describe('enable and disable', () => {
  it('enable copies the sample once and wires one before.merge entry with required false; a second run changes nothing', () => {
    const { root, configFile } = project();
    const r = HC.enableSample('diff-hygiene', { root, configFile });
    expect(r.code).toBe(0);
    const copy = path.join(root, '.ravenseat', 'hooks', 'diff-hygiene.mjs');
    expect(fs.readFileSync(copy, 'utf8')).toBe(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'diff-hygiene.mjs'), 'utf8'));
    expect(readConfig(configFile).hooks).toEqual({
      'before.merge': [{ cmd: ['node', '.ravenseat/hooks/diff-hygiene.mjs'], required: false }],
    });
    expect(readConfig(configFile).baseBranch).toBe('main');
    expect(r.lines.join('\n')).toMatch(/read it before you run it/);
    const textBefore = fs.readFileSync(configFile, 'utf8');
    const again = HC.enableSample('diff-hygiene', { root, configFile });
    expect(again.code).toBe(0);
    expect(fs.readFileSync(configFile, 'utf8')).toBe(textBefore);
    expect(again.lines.join('\n')).toMatch(/already/);
  });

  it('a locally changed copy is never overwritten, and an entry the user set is kept beside the new one', () => {
    const own = { cmd: ['node', '.ravenseat/hooks/own.mjs'], required: true };
    const { root, configFile } = project(JSON.stringify({ hooks: { 'before.merge': [own] } }, null, 2));
    const copy = path.join(root, '.ravenseat', 'hooks', 'diff-hygiene.mjs');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    const mine = `// diff-hygiene ${HC.sampleFor('diff-hygiene').version}: my own version\n`;
    fs.writeFileSync(copy, mine);
    const r = HC.enableSample('diff-hygiene', { root, configFile });
    expect(r.code).toBe(0);
    expect(fs.readFileSync(copy, 'utf8')).toBe(mine);
    expect(r.lines.join('\n')).toMatch(/differs from the sample.*kept/);
    expect(readConfig(configFile).hooks['before.merge']).toEqual([own, { cmd: ['node', '.ravenseat/hooks/diff-hygiene.mjs'], required: false }]);
  });

  it('enable names a required key that is missing and never prints the value of a key (PLUGIN-FIX-1)', () => {
    const { root, configFile } = project();
    const env = { JIRA_BASE_URL: 'https://fake-acme.example', JIRA_API_TOKEN: 'fake-jira-token-1', JIRA_PROJECT: '' };
    const lines = HC.enableSample('jira-sync', { root, configFile, env }).lines;
    expect(lines).toContain('Not set in your environment: JIRA_EMAIL, JIRA_PROJECT');
    expect(lines.join('\n')).not.toMatch(/fake-/);
    const set = HC.enableSample('ntfy-owner-needed', { root, configFile, env: { NTFY_TOPIC: 'fake-topic-1' } }).lines.join('\n');
    expect(set).not.toMatch(/Not set|fake-/);
    // An optional one is no gap.
    expect(HC.enableSample('bundle-size', { root, configFile, env: {} }).lines.join('\n')).not.toMatch(/Not set/);
  });

  it('a copy that is older than the sample is named in one line with how to update it, and never overwritten (PLUGIN-FIX-1)', () => {
    const { root, configFile } = project();
    const copy = path.join(root, '.ravenseat', 'hooks', 'bundle-size.mjs');
    const notices = () => HC.installedPlugins({ root, hooks: readConfig(configFile).hooks, env: {} }).plugins.flatMap((p: object) => HC.noticeLines(p));
    expect(HC.enableSample('bundle-size', { root, configFile, block: true }).lines.join('\n')).not.toMatch(/is older than/); // not /older/: the macOS temp path has /folders/
    expect(notices()).toEqual([]);
    const old = '// bundle-size: a sample user hook for before.merge\n// mine\n';
    fs.writeFileSync(copy, old);
    const line = 'Your copy .ravenseat/hooks/bundle-size.mjs is older than the sample (1.0.0, now 1.2.0) and is kept. To update: rename it, then run ravenseat plugins enable bundle-size --block';
    expect(notices()).toEqual([line]);
    const lines: string[] = HC.enableSample('bundle-size', { root, configFile, block: true }).lines;
    expect(lines.filter((l) => /is older than|differs/.test(l))).toEqual([line]);
    expect(fs.readFileSync(copy, 'utf8')).toBe(old);
    // One the user changed after this version is no older one.
    fs.writeFileSync(copy, `${fs.readFileSync(path.join(HC.SAMPLE_DIR, 'bundle-size.mjs'), 'utf8')}// mine\n`);
    expect(notices()).toEqual([]);
    expect(HC.enableSample('bundle-size', { root, configFile, block: true }).lines.join('\n')).toMatch(/differs from the sample.*kept/);
  });

  it('the version in the first line of a sample is the one in the catalog', () => {
    for (const s of HC.SAMPLES) {
      const first = fs.readFileSync(path.join(HC.SAMPLE_DIR, s.file), 'utf8').split('\n')[0];
      expect(/^\/\/ [a-z-]+ (\d+\.\d+\.\d+):/.exec(first)?.[1] ?? '1.0.0', s.name).toBe(HC.sampleManifest(s).version);
    }
  });

  it('bootstrap-codegen gets 300 s, and nothing in the catalog names drizzle (PLUGIN-FIX-1)', () => {
    const { root, configFile } = project();
    HC.enableSample('bootstrap-codegen', { root, configFile });
    expect(readConfig(configFile).hooks['worktree.created']).toEqual([{ cmd: ['node', '.ravenseat/hooks/bootstrap-codegen.mjs'], timeoutSec: 300, required: false }]);
    expect(HC.catalogLines().join('\n')).not.toMatch(/drizzle/i);
  });

  it('--block writes the argument into cmd, and switching it replaces the one entry', () => {
    const { root, configFile } = project();
    HC.enableSample('migration-safety', { root, configFile });
    expect(HC.enableSample('migration-safety', { root, configFile, block: true }).code).toBe(0);
    expect(readConfig(configFile).hooks['before.merge']).toEqual([
      { cmd: ['node', '.ravenseat/hooks/migration-safety.mjs', '--block'], required: false },
    ]);
  });

  it('--block on a sample that never blocks, an unknown name and a sample not shipped are refused', () => {
    const { root, configFile } = project();
    const textBefore = fs.readFileSync(configFile, 'utf8');
    expect(HC.enableSample('bootstrap-codegen', { root, configFile, block: true }).code).toBe(2);
    const unknown = HC.enableSample('nope', { root, configFile });
    expect(unknown.code).toBe(2);
    expect(unknown.lines.join('\n')).toMatch(/diff-hygiene/);
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hookcat-empty-'));
    temps.push(empty);
    const missing = HC.enableSample('diff-hygiene', { root, configFile, sampleDir: empty });
    expect(missing.code).toBe(1);
    expect(missing.lines.join('\n')).toMatch(/not shipped/);
    expect(fs.readFileSync(configFile, 'utf8')).toBe(textBefore);
    expect(fs.existsSync(path.join(root, '.ravenseat'))).toBe(false);
  });

  it('disable removes the config entry and keeps the file; a second disable changes nothing', () => {
    const { root, configFile } = project();
    HC.enableSample('bootstrap-codegen', { root, configFile });
    expect(readConfig(configFile).hooks['worktree.created']).toHaveLength(1);
    const r = HC.disableSample('bootstrap-codegen', { root, configFile });
    expect(r.code).toBe(0);
    expect(readConfig(configFile).hooks).toBeUndefined();
    expect(fs.existsSync(path.join(root, '.ravenseat', 'hooks', 'bootstrap-codegen.mjs'))).toBe(true);
    const textBefore = fs.readFileSync(configFile, 'utf8');
    const again = HC.disableSample('bootstrap-codegen', { root, configFile });
    expect(again.code).toBe(0);
    expect(again.lines.join('\n')).toMatch(/not enabled/);
    expect(fs.readFileSync(configFile, 'utf8')).toBe(textBefore);
  });

  it('disable takes the entries of a plugin and of a sample that are written with the full path or in another case', () => {
    const { root, configFile } = project();
    const ignoresCase = fs.existsSync(path.join(root, 'QUEUE.CONFIG.JSON'));
    const own = { cmd: ['node', 'own.mjs'] };
    const cases: [string, string, (rel: string) => string][] = [
      ['my-plugin', 'my-plugin/index.mjs', (rel) => rel.replace('my-plugin', 'My-Plugin')],
      ['diff-hygiene', 'diff-hygiene.mjs', (rel) => rel.replace('diff', 'Diff')],
    ];
    for (const [name, file, otherCase] of cases) {
      const rel = `.ravenseat/hooks/${file}`;
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), '// one\n');
      const entries = [rel, path.join(root, rel), otherCase(rel)].map((script) => ({ cmd: ['node', script] }));
      fs.writeFileSync(configFile, JSON.stringify({ hooks: { 'before.merge': [own, ...entries] } }));
      expect(HC.disableSample(name, { root, configFile }).code).toBe(0);
      expect(readConfig(configFile).hooks['before.merge'], name).toEqual(ignoresCase ? [own] : [own, entries[2]]);
    }
  });
});

describe('a plugin that ships as a folder (PLUGIN-POLL-1)', () => {
  const manifest = { format: 1, name: 'chat-demo', version: '1.2.0', title: 'Chat demo', description: 'Asks a chat.', run: ['node', 'src/index.mjs'], events: ['question.opened'], needs: ['events.all', 'poll'], poll: 5 };
  /** A folder with shipped samples: chat-demo is one, the others are not. */
  function shipped(more: object = {}) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hookcat-ship-')));
    temps.push(dir);
    const put = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    };
    put('chat-demo/ravenseat-plugin.json', JSON.stringify({ ...manifest, ...more }));
    put('chat-demo/src/index.mjs', '// the script\n');
    put('other-name/ravenseat-plugin.json', JSON.stringify(manifest));
    put('no-plugin/readme.md', 'text\n');
    put('diff-hygiene/ravenseat-plugin.json', JSON.stringify({ ...manifest, name: 'diff-hygiene' }));
    return dir;
  }
  const copyOf = (root: string) => path.join(root, '.ravenseat', 'hooks', 'chat-demo');

  it('is in the catalog, and only a folder with a valid plugin of its own name is', () => {
    const sampleDir = shipped();
    expect(HC.folderSamples(sampleDir).map((p: { name: string }) => p.name)).toEqual(['chat-demo']);
    expect(HC.catalogLines(sampleDir)).toContain('  chat-demo (question.opened): Asks a chat.');
    const noEvent = shipped({ events: [], poll: undefined, needs: ['commands'], commands: [{ name: 'ask', run: ['node', 'src/index.mjs'] }] });
    expect(HC.catalogLines(noEvent)).toContain('  chat-demo (no event): Asks a chat.');
    expect(HC.folderSamples(path.join(sampleDir, 'nope'))).toEqual([]);
    expect(HC.folderSample('../chat-demo', path.join(sampleDir, 'no-plugin'))).toBeNull();
  });

  it('enable copies the whole folder and turns it on, a second run changes nothing, and disable keeps the folder', () => {
    const sampleDir = shipped();
    const { root, configFile } = project();
    const on = HC.enableSample('chat-demo', { root, configFile, sampleDir });
    expect(on.code, on.lines.join('\n')).toBe(0);
    expect(on.lines.join('\n')).toMatch(/Copied the plugin to \.ravenseat\/hooks\/chat-demo\/\./);
    expect(on.lines.join('\n')).toMatch(/every 5 seconds while it is on/);
    expect(fs.readFileSync(path.join(copyOf(root), 'src', 'index.mjs'), 'utf8')).toBe('// the script\n');
    expect(fs.readdirSync(path.join(root, '.ravenseat', 'hooks')), 'no half copy is left').toEqual(['chat-demo']);
    expect(readConfig(configFile).hooks['question.opened']).toHaveLength(1);
    const text = fs.readFileSync(configFile, 'utf8');
    expect(HC.enableSample('chat-demo', { root, configFile, sampleDir }).lines.join('\n')).toMatch(/already there \(the same/);
    expect(fs.readFileSync(configFile, 'utf8')).toBe(text);
    expect(HC.disableSample('chat-demo', { root, configFile }).code).toBe(0);
    expect(readConfig(configFile).hooks).toBeUndefined();
    expect(HC.folderCopy(root, 'chat-demo', sampleDir)).toBe('same');
  });

  it('a copy the user changed is never overwritten, and one that is older is named in one line', () => {
    const sampleDir = shipped();
    const { root, configFile } = project();
    HC.enableSample('chat-demo', { root, configFile, sampleDir });
    const script = path.join(copyOf(root), 'src', 'index.mjs');
    fs.writeFileSync(script, '// mine\n');
    expect(HC.enableSample('chat-demo', { root, configFile, sampleDir }).lines.join('\n')).toMatch(/your copy is kept/);
    expect(fs.readFileSync(script, 'utf8')).toBe('// mine\n');
    const older = (records: object, dir: string) => HC.installedPlugins({ root, hooks: readConfig(configFile).hooks, records, env: {}, sampleDir: dir }).plugins[0].older;
    expect(older({}, sampleDir)).toBeNull();
    const newer = shipped({ version: '1.10.0' });
    expect(older({}, newer)).toMatch(/older than the one that ships \(1\.2\.0, now 1\.10\.0\) and is kept/);
    expect(older({ 'chat-demo': { source: 'https://example.com/x' } }, newer), 'one from a link is updated from its link').toBeNull();
  });

  it('a refusal leaves no copy: --block on one that never blocks, and a config that cannot be read', () => {
    const sampleDir = shipped();
    const { root, configFile } = project();
    expect(HC.enableSample('chat-demo', { root, configFile, sampleDir, block: true }).code).toBe(2);
    fs.writeFileSync(configFile, '{ broken');
    expect(HC.enableSample('chat-demo', { root, configFile, sampleDir }).code).toBe(1);
    expect(fs.existsSync(path.join(root, '.ravenseat'))).toBe(false);
  });

  it('the board turns it on and off as a file sample, and lists it once', () => {
    const sampleDir = shipped();
    const { root, configFile } = project();
    const row = () => hooksList({ root, configFile, folder: root, env: {}, sampleDir }).samples.find((s: { name: string }) => s.name === 'chat-demo');
    expect(row()).toMatchObject({ on: false, copy: 'none', shipped: true, script: '.ravenseat/hooks/chat-demo/' });
    expect(hooksToggle({ name: 'chat-demo', on: true }, { root, configFile, sampleDir })).toMatchObject({ status: 200 });
    expect(row()).toMatchObject({ on: true, copy: 'same', onEvents: ['question.opened'] });
    expect(hooksList({ root, configFile, folder: root, env: {}, sampleDir }).own).toEqual([]);
    expect(hooksToggle({ name: 'chat-demo', on: false }, { root, configFile, sampleDir })).toMatchObject({ status: 200 });
    expect(row()).toMatchObject({ on: false, copy: 'same' });
  });
});

describe('the linear plugin and the sample linear-sync (PLUGIN-LINEAR-1)', () => {
  const LINE = 'Clashes with linear-sync, which is on too: both write to Linear. Keep one of them: ravenseat plugins disable linear-sync, or ravenseat plugins disable linear.';

  it.each([['linear', 'linear-sync'], ['linear-sync', 'linear']])('a warning shows when both are on: %s first, then %s', (first, second) => {
    const { root, configFile } = project();
    const env = { LINEAR_API_KEY: 'fake-lin-key-1' };
    const notices = () => HC.installedPlugins({ root, hooks: readConfig(configFile).hooks, env }).plugins.map((p: { name: string }) => [p.name, HC.noticeLines(p).filter((l: string) => l.startsWith('Clashes'))]);
    const one = HC.enableSample(first, { root, configFile, env });
    expect(one.code, one.lines.join('\n')).toBe(0);
    expect(one.lines.join('\n')).not.toMatch(/Clashes/);
    const both = HC.enableSample(second, { root, configFile, env });
    expect(both.code).toBe(0);
    const clash = second === 'linear' ? LINE : LINE.replace('Clashes with linear-sync', 'Clashes with linear').replace('disable linear-sync, or ravenseat plugins disable linear.', 'disable linear, or ravenseat plugins disable linear-sync.');
    expect(both.lines.filter((l: string) => l.startsWith('Clashes'))).toEqual([clash]);
    expect(Object.fromEntries(notices())).toMatchObject({ linear: [LINE], 'linear-sync': [expect.stringMatching(/^Clashes with linear, which is on too/)] });
    HC.disableSample(first, { root, configFile });
    expect(notices().flatMap(([, lines]: [string, string[]]) => lines)).toEqual([]);
  });
});

describe('the slack plugin and the sample slack-queue-idle (PLUGIN-SLACK-1)', () => {
  it('a warning shows on both when both are on, and neither is turned off', () => {
    const { root, configFile } = project();
    const env = { SLACK_WEBHOOK_URL: 'https://hooks.example.com/x', SLACK_BOT_TOKEN: 'fake-token', SLACK_CHANNEL: 'U1' };
    expect(HC.enableSample('slack-queue-idle', { root, configFile, env }).lines.join('\n')).not.toMatch(/Clashes/);
    const LINE = 'Clashes with slack-queue-idle, which is on too: both write to Slack. Keep one of them: ravenseat plugins disable slack-queue-idle, or ravenseat plugins disable slack.';
    expect(HC.enableSample('slack', { root, configFile, env }).lines).toContain(LINE);
    const { plugins } = HC.installedPlugins({ root, hooks: readConfig(configFile).hooks, env });
    expect(plugins.map((p: { name: string; on: string[]; clash: { other: string } }) => [p.name, p.on, p.clash.other])).toEqual([
      ['slack', ['queue.idle', 'question.opened', 'question.answered', 'task.created', 'task.status-changed', 'merge.red', 'merge.culprit', 'ci.finished'], 'slack-queue-idle'],
      ['slack-queue-idle', ['queue.idle', 'owner.needed'], 'slack'],
    ]);
  });
});

describe('the discord and ntfy plugins and their old samples (PLUGIN-DISCORD-1)', () => {
  it.each([
    ['discord', 'notify-discord', 'Discord'],
    ['ntfy', 'ntfy-owner-needed', 'ntfy'],
  ])('%s and %s: a warning shows on both when both are on, and neither is turned off', (plugin, sample, service) => {
    const { root, configFile } = project();
    const env = { NTFY_TOPIC: 'fake-topic', DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/fake', DISCORD_BOT_TOKEN: 'fake-token', DISCORD_USER_ID: '1' };
    expect(HC.enableSample(sample, { root, configFile, env }).lines.join('\n')).not.toMatch(/Clashes/);
    const line = `Clashes with ${sample}, which is on too: both write to ${service}. Keep one of them: ravenseat plugins disable ${sample}, or ravenseat plugins disable ${plugin}.`;
    expect(HC.enableSample(plugin, { root, configFile, env }).lines).toContain(line);
    const { plugins } = HC.installedPlugins({ root, hooks: readConfig(configFile).hooks, env });
    expect(plugins.map((p: { name: string; on: string[]; clash: { other: string } }) => [p.name, p.on.length > 0, p.clash.other])).toEqual([[plugin, true, sample], [sample, true, plugin]]);
  });
});

describe('the folder of a plugin in the environment of what it runs', () => {
  const UH = require(`${LIB}/userHooks.js`);
  const PP = require(`${LIB}/pluginPump.js`);

  it('a hook, a batch and only a plugin get RAVENSEAT_PLUGIN_DIR, always their own', async () => {
    const { root } = project();
    const cmd = ['node', '.ravenseat/hooks/my-plugin/index.mjs'];
    const dir = path.join(root, '.ravenseat', 'hooks', 'my-plugin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '');
    const outer = { PATH: 'x', RAVENSEAT_PLUGIN_DIR: '/another' };
    const seen: Record<string, string>[] = [];
    const run = ({ env }: { env: Record<string, string> }) => (seen.push(env), { ok: true, exit: 0, stdout: '', tail: [] });
    UH.runHook('after.merge', {}, { entry: { cmd, plugin: 'my-plugin', timeoutSec: 5 }, root, run, env: outer });
    await PP.runBatch({ name: 'my-plugin', cmd, timeoutSec: 5 }, {}, [], { root, run, env: outer });
    UH.runHook('after.merge', {}, { entry: { cmd, timeoutSec: 5 }, root, run, env: outer });
    expect(seen.map((e) => e.RAVENSEAT_PLUGIN_DIR)).toEqual([dir, dir, undefined]);
    expect(seen.every((e) => e.PATH === 'x')).toBe(true);
    // PLUGIN-ACT-1: the command line and the name it goes by, for the plugin only.
    expect(seen.map((e) => [e.RAVENSEAT_PLUGIN, e.RAVENSEAT_CLI])).toEqual([['my-plugin', UH.CLI_FILE], ['my-plugin', UH.CLI_FILE], [undefined, undefined]]);
  });

  it('a pause by the limit on commands is shown in the list, and enable lifts it (PLUGIN-ACT-1)', () => {
    const PA = require(`${LIB}/pluginActions.js`);
    const { root, configFile } = project('{ "dataFolder": "q" }');
    const dir = path.join(root, '.ravenseat', 'hooks', 'my-plugin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '');
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'my-plugin', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs'], events: ['after.merge'] }));
    expect(HC.enableSample('my-plugin', { root, configFile }).code).toBe(0);
    const folder = path.join(root, 'q');
    for (let i = 0; i < 61; i++) PA.admit({ args: ['show'], name: 'my-plugin', cwd: root, root, main: root, folder, hooks: {}, now: 1e12 });
    const listed = () => HC.installedPlugins({ root, hooks: readConfig(configFile).hooks }).plugins.find((p: { name: string }) => p.name === 'my-plugin');
    expect(HC.noticeLines(listed())).toContain('Paused, its commands are refused: more than 60 commands in a minute. Start it again with: ravenseat plugins enable my-plugin');
    expect(HC.enableSample('my-plugin', { root, configFile }).code).toBe(0);
    expect(listed().paused).toBeNull();
  });
});

describe('ravenseat hooks enable|disable (cli/hooks.mjs hooksMain)', () => {
  it('is refused from a track worktree and writes nothing', async () => {
    const { hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const { root, configFile } = project();
    const textBefore = fs.readFileSync(configFile, 'utf8');
    const lines: string[] = [];
    const code = hooksMain(['enable', 'diff-hygiene'], { cfg: {}, root, configFile, trackHere: 'queue/X-1', out: (l: string) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/track worktree/);
    expect(fs.readFileSync(configFile, 'utf8')).toBe(textBefore);
    expect(fs.existsSync(path.join(root, '.ravenseat'))).toBe(false);
  });

  it('add, update and remove are refused from a track worktree too, before anything is read or fetched', async () => {
    const { hooksMain, cmdHooks } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const { root, configFile } = project();
    const textBefore = fs.readFileSync(configFile, 'utf8');
    let fetched = 0;
    const io = { fetchImpl: async () => { fetched += 1; throw new Error('no'); } };
    const exitBefore = process.exitCode;
    for (const args of [['add', 'https://github.com/a/b', '--yes'], ['update', 'x', '--yes'], ['remove', 'x']]) {
      const lines: string[] = [];
      const o = { io, out: (l: string) => lines.push(l) };
      expect(await hooksMain(args, { cfg: {}, root, configFile, trackHere: 'queue/X-1', ...o }), args[0]).toBe(1);
      // The dispatch as queue.mjs calls it: it must look up the track branch for these three as well.
      const context = { a: ['plugins', ...args], CONFIG: {}, KK: { configFile: () => configFile }, MAIN_TREE: root, read: () => null };
      expect(await cmdHooks({ context, trackBranchHere: () => 'queue/X-1', ...o }), args[0]).toBe(1);
      expect(lines, args[0]).toHaveLength(2);
      for (const l of lines) expect(l).toContain(`ravenseat plugins ${args[0]} cannot be run from inside a track worktree`);
    }
    process.exitCode = exitBefore;
    expect(fetched).toBe(0);
    expect(fs.readFileSync(configFile, 'utf8')).toBe(textBefore);
    expect(fs.existsSync(path.join(root, '.ravenseat'))).toBe(false);
  });

  it('enable --block and disable go through the catalog; a bad argument is a usage error', async () => {
    const { hooksMain, parseHooksArgs } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const { root, configFile } = project();
    const out = () => {};
    expect(hooksMain(['enable', 'diff-hygiene', '--block'], { cfg: {}, root, configFile, trackHere: null, out })).toBe(0);
    expect(readConfig(configFile).hooks['before.merge'][0].cmd).toContain('--block');
    expect(hooksMain(['disable', 'diff-hygiene'], { cfg: {}, root, configFile, trackHere: null, out })).toBe(0);
    expect(readConfig(configFile).hooks).toBeUndefined();
    expect(parseHooksArgs(['enable'])).toHaveProperty('error');
    expect(parseHooksArgs(['disable', 'x', '--block'])).toHaveProperty('error');
    expect(parseHooksArgs(['enable', 'x', '--fast'])).toHaveProperty('error');
  });
});

const DIFF = [
  'diff --git a/src/a.js b/src/a.js',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,0 +2,3 @@',
  '+const x = 1;',
  '+console.log(x);',
  '+debugger;',
  'diff --git a/src/a.test.js b/src/a.test.js',
  '--- a/src/a.test.js',
  '+++ b/src/a.test.js',
  '@@ -4,0 +5,2 @@',
  '+console.log("fine in a test");',
  `+it.${'only'}('x', () => {});`, // a focus marker in the sample diff, built so this file has none
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -9,0 +10 @@',
  '+DO NOT MERGE yet',
].join('\n');

describe('diff-hygiene sample', () => {
  it('lists file:line in a note by default and blocks only with --block', async () => {
    const DH = await import(`${EX}/diff-hygiene.mjs`);
    const note = DH.answerFor(DIFF, { block: false });
    expect(Object.keys(note)).toEqual(['note']);
    expect(note.note).toContain('src/a.js:3');
    expect(note.note).toContain('src/a.js:4');
    expect(note.note).toContain('src/a.test.js:6');
    expect(note.note).toContain('README.md:10');
    expect(note.note).not.toContain('src/a.test.js:5');
    const block = DH.answerFor(DIFF, { block: true });
    expect(Object.keys(block)).toEqual(['block']);
    expect(block.block).toContain('src/a.js:3');
    expect(DH.answerFor('', { block: true })).toEqual({ note: expect.stringMatching(/nothing found/) });
  });
});

describe('migration-safety sample', () => {
  const SQL = [
    'diff --git a/db/migrations/002.sql b/db/migrations/002.sql',
    '--- a/db/migrations/002.sql',
    '+++ b/db/migrations/002.sql',
    '@@ -0,0 +1,4 @@',
    '+-- DROP TABLE old_users is done later',
    '+DROP TABLE users;',
    '+alter table orders drop column note;',
    '+TRUNCATE logs;',
    'diff --git a/src/drop.js b/src/drop.js',
    '--- a/src/drop.js',
    '+++ b/src/drop.js',
    '@@ -0,0 +1 @@',
    "+const q = 'DROP TABLE x';",
  ].join('\n');
  it('notes destructive SQL in migration files by default and blocks only with --block', async () => {
    const MS = await import(`${EX}/migration-safety.mjs`);
    const note = MS.answerFor(SQL, { block: false });
    expect(Object.keys(note)).toEqual(['note']);
    expect(note.note).toContain('db/migrations/002.sql:2');
    expect(note.note).toContain('db/migrations/002.sql:3');
    expect(note.note).toContain('db/migrations/002.sql:4');
    expect(note.note).not.toContain('002.sql:1');
    expect(note.note).not.toContain('src/drop.js');
    expect(Object.keys(MS.answerFor(SQL, { block: true }))).toEqual(['block']);
    expect(MS.answerFor(DIFF, { block: true })).toEqual({ note: expect.stringMatching(/nothing found/) });
  });
});

describe('bootstrap-codegen sample', () => {
  it('runs nothing and exits 0 with one line when package.json names no codegen tool', async () => {
    const BC = await import(`${EX}/bootstrap-codegen.mjs`);
    const { root } = project();
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { express: '4' }, scripts: { test: 'vitest' } }));
    const ran: string[][] = [];
    const lines: string[] = [];
    const code = BC.main({ cwd: root, run: (cmd: string[]) => (ran.push(cmd), 0), out: (l: string) => lines.push(l) });
    expect(code).toBe(0);
    expect(ran).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).note).toMatch(/nothing run/);
  });

  it('plans each tool the package.json or the lockfile shows, and nothing without a package.json', async () => {
    const BC = await import(`${EX}/bootstrap-codegen.mjs`);
    const plan = BC.planFor(
      { devDependencies: { prisma: '5', '@graphql-codegen/cli': '5' }, scripts: { 'openapi:gen': 'openapi-typescript x' } },
      '',
    );
    expect(plan.map((p: { label: string }) => p.label)).toEqual(['prisma generate', 'graphql-codegen', 'npm run openapi:gen']);
    expect(BC.planFor({}, '{ "packages": { "node_modules/prisma": {} } }').map((p: { label: string }) => p.label)).toEqual(['prisma generate']);
    const { root } = project();
    const ran: string[][] = [];
    expect(BC.main({ cwd: root, run: (cmd: string[]) => (ran.push(cmd), 0), out: () => {} })).toBe(0);
    expect(ran).toEqual([]);
  });
});

describe('auto-approve-rules sample (HOOKS-3 approve power)', () => {
  const task = (files: string[], cls = 'K') => ({ id: 'A-1', class: cls, files });
  it('approves the allow-list forms: docs/ text files, a top-level README or CHANGELOG, *.test.* and *.spec.* files; 10 files and 200 lines are still in', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const good = ['docs/guide.md', 'docs/api/intro.mdx', 'docs/notes.txt', 'docs/x.rst', 'README.md', 'README', 'CHANGELOG.md', 'src/a.test.ts', 'tests/b.spec.js', 'pkg/c.test.py'];
    const ok = AA.answerFor(task(good), { lines: 200 });
    expect(ok.approve).toBe(true);
    expect(ok.note).toMatch(/approved, 10 /);
    for (const f of good) expect(AA.allowed(f), f).toBe(true);
  });

  it('fails closed on agent-instruction files, code in docs or tests, dot folders and anything not on the allow list', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const bad = [
      '.windsurf/rules/a.md', '.clinerules/a.md', '.kiro/steering/a.md', 'skills/x/SKILL.md', 'agents/x.md', 'plugin/agents/x.md',
      'docs/conf.py', 'docs/.vitepress/config.mts', 'tests/setup.ts', 'docs/build.js', 'notes.md', 'sub/README.md',
      'docs/a.md.js', 'tests/node_modules/x.test.js', 'src/a.js',
    ];
    for (const f of bad) {
      expect(AA.answerFor(task(['docs/a.md', f]), { lines: 5 }), f).not.toHaveProperty('approve');
      expect(AA.allowed(f) && !AA.isProtected(f), f).toBe(false);
    }
  });

  it('refuses a protected path or guard file with the merge guard rules (lower case, globs), even a docs file', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const prot = [
      'CLAUDE.md', 'sub/CLAUDE.md', 'docs/claude.MD', '.github/notes.md', '.GitHub/instructions/a.instructions.md', 'docs/.claude/rules.md',
      'AGENTS.md', 'tests/hooks/a.test.ts', 'docs/push-guard.md', 'docs/requirements-dev.txt', 'docs/queue/catalog/a.md', 'eslint-rules/a.test.js',
      'plugin/skills/x/a.test.js',
    ];
    for (const f of prot) {
      const a = AA.answerFor(task(['docs/a.md', f]), { lines: 5 });
      expect(a, f).not.toHaveProperty('approve');
      expect(a.note, f).toMatch(/protected path or guard file/);
    }
    expect(AA.isProtected('x/.claude/settings.json')).toBe(true);
    expect(AA.isProtected('Docs/Queue/Briefs/a.md')).toBe(true);
    expect(AA.answerFor(task(['docs/secret/a.md']), { lines: 5, protectedPaths: ['docs/secret/'] })).not.toHaveProperty('approve');
    expect(AA.answerFor(task(['docs/x/a.md']), { lines: 5, protectedPaths: ['docs/*/a.md'] })).not.toHaveProperty('approve');
    expect(AA.answerFor(task(['docs/a.md']), { lines: 5, protectedPaths: [42] })).not.toHaveProperty('approve');
    expect(AA.answerFor(task(['docs/a.md']), { lines: 5, protectedPaths: null })).not.toHaveProperty('approve');
    // KS-S62 (review HOOKS-SAMPLES-2 tests#2 L5): the glob ? and a mid-path **/ each on their own.
    expect(AA.isProtected('docs/a1.md', ['docs/a?.md'])).toBe(true);
    expect(AA.isProtected('docs/a12.md', ['docs/a?.md'])).toBe(false);
    expect(AA.isProtected('docs/a/b/secret.md', ['docs/**/secret.md'])).toBe(true);
    expect(AA.isProtected('docs/secret.md', ['docs/**/secret.md'])).toBe(true);
    expect(AA.isProtected('other/secret.md', ['docs/**/secret.md'])).toBe(false);
  });

  it('its built-in protected list is exactly the default protectedPaths plus the stop floor and the merge stop extras', async () => {
    const src = fs.readFileSync(path.join(HC.SAMPLE_DIR, 'auto-approve-rules.mjs'), 'utf8');
    const block = /const PROTECTED = \[([\s\S]*?)\];/.exec(src)![1];
    const listed = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const QC = require(`${LIB}/queueConfig.js`);
    const MG = require(`${LIB}/mergeGuard.js`);
    expect(new Set(listed)).toEqual(new Set([...MG.CORE_PROTECTED, ...QC.STANDARD.protectedPaths, ...MG.MERGE_STOP_EXTRA]));
  });

  // FIX-HOOKS-SAMPLES-1 (external review 18.12, M1): the merge guard's extra hook-config names are never approved, even
  // as a docs or test file name.
  it('refuses the merge guard extra hook configs (husky, overcommit, captainhook, lefthook forms)', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const MG = require(`${LIB}/mergeGuard.js`);
    for (const f of ['husky.config.js', '.huskyrc', '.huskyrc.json', '.overcommit.yml', 'captainhook.json', 'lefthook.toml', 'sub/lefthook.json', '.config/lefthook.yaml', '.github/workflows/ci.test.yml']) {
      expect(AA.isProtected(f), f).toBe(true);
      expect(MG.inStopFloor(f), f).toBe(true);
    }
    expect(AA.answerFor(task(['docs/a.md', 'lefthook.test.yml']), { lines: 5 })).not.toHaveProperty('approve');
  });

  it('refuses another class, too many lines or files, and an unknown size', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const refused = [
      AA.answerFor(task(['docs/a.md'], 'U'), { lines: 1 }),
      AA.answerFor(task(['docs/a.md']), { lines: 201 }),
      AA.answerFor(task(Array.from({ length: 11 }, (_, i) => `docs/${i}.md`)), { lines: 1 }),
      AA.answerFor(task(['docs/a.md']), { lines: null }),
      AA.answerFor(task([]), { lines: 1 }),
      AA.answerFor({ class: 'K', files: ['docs/a.md', 7] }, { lines: 1 }),
      AA.answerFor(null, { lines: 1 }),
    ];
    for (const a of refused) expect(a).not.toHaveProperty('approve');
    expect(AA.linesOf('3\t1\tdocs/a.md\n10\t0\ttests/b.ts\n')).toBe(14);
    expect(AA.linesOf('-\t-\tdocs/img.png\n')).toBeNull();
  });

  it('projectProtected reads the list and the { add } form, and an unreadable config refuses approval', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const pp = (root: string) => AA.projectProtected(root, {});
    expect(pp(project(JSON.stringify({ protectedPaths: ['docs/secret/'] })).root)).toEqual(['docs/secret/']);
    expect(pp(project(JSON.stringify({ protectedPaths: { add: ['x/'], remove: ['.github/'] } })).root)).toEqual(['x/']);
    expect(pp(project('{}').root)).toEqual([]);
    expect(pp(project('{ not json').root)).toBeNull();
    expect(pp(project(JSON.stringify({ protectedPaths: 'docs/' })).root)).toBeNull();
    // KS-S62 (review HOOKS-SAMPLES-2 tests#2 L3): a BOM (a Windows editor) is read; an { add } that is not a list refuses.
    expect(pp(project('﻿' + JSON.stringify({ protectedPaths: ['docs/bom/'] })).root)).toEqual(['docs/bom/']);
    expect(pp(project(JSON.stringify({ protectedPaths: { add: 'x' } })).root)).toBeNull();
  });

  // FIX-HOOKS-SAMPLES-1 (external review 18.12, H5): the config is found the way lib/queueConfig.js configFile finds
  // it: QUEUE_CONFIG, then the root, then the .ravenseat/ folder layout. No config found or readable: no approval.
  it('projectProtected finds the config in .ravenseat/ and through QUEUE_CONFIG, and approves nothing without one', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const PR = require(`${LIB}/projectRoot.js`);
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hookcat-folder-')));
    temps.push(folder);
    fs.mkdirSync(path.join(folder, '.ravenseat'));
    fs.writeFileSync(path.join(folder, '.ravenseat', 'queue.config.json'), JSON.stringify({ protectedPaths: ['docs/folder/'] }));
    expect(AA.configPath(folder, {})).toBe(PR.configHome(folder).configFile);
    expect(AA.projectProtected(folder, {})).toEqual(['docs/folder/']);
    // With both, the root one wins (projectRoot.configHome).
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ protectedPaths: ['docs/root/'] }));
    expect(AA.projectProtected(folder, {})).toEqual(['docs/root/']);
    // QUEUE_CONFIG names the file (relative to the project root, or absolute); a missing one refuses.
    fs.writeFileSync(path.join(folder, 'other.json'), JSON.stringify({ protectedPaths: ['docs/env/'] }));
    expect(AA.projectProtected(folder, { QUEUE_CONFIG: 'other.json' })).toEqual(['docs/env/']);
    expect(AA.projectProtected(folder, { QUEUE_CONFIG: path.join(folder, 'other.json') })).toEqual(['docs/env/']);
    expect(AA.projectProtected(folder, { QUEUE_CONFIG: 'missing.json' })).toBeNull();
    const none = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hookcat-none-'));
    temps.push(none);
    expect(AA.configPath(none, {})).toBeNull();
    expect(AA.projectProtected(none, {})).toBeNull();
    // The hook end to end: a docs file the .ravenseat/ config protects, and a project with no config, are not approved.
    const git = () => '3\t1\tdocs/folder/a.md\n';
    const payload = (root: string, files: string[]) => JSON.stringify({ projectRoot: root, baseBranch: 'main', task: { id: 'A-1', class: 'K', branch: 'queue/A-1', files } });
    fs.rmSync(path.join(folder, 'queue.config.json'));
    expect(AA.run({ input: payload(folder, ['docs/folder/a.md']), git, env: {} })).not.toHaveProperty('approve');
    expect(AA.run({ input: payload(folder, ['docs/a.md']), git, env: {} }).approve).toBe(true);
    const missed = AA.run({ input: payload(none, ['docs/a.md']), git, env: {} });
    expect(missed).not.toHaveProperty('approve');
    expect(missed.note).toMatch(/protectedPaths could not be read/);
  });

  it('run: payload to git diff --numstat base...branch to the answer; a "-" ref or a git error never approves', async () => {
    const AA = await import(`${EX}/auto-approve-rules.mjs`);
    const { root } = project(JSON.stringify({ protectedPaths: ['docs/secret/'] }));
    const calls: [string[], string][] = [];
    const git = (args: string[], cwd: string) => (calls.push([args, cwd]), '3\t1\tdocs/a.md\n');
    const payload = (files: string[], branch = 'queue/A-1', base = 'main') =>
      JSON.stringify({ projectRoot: root, baseBranch: base, task: { id: 'A-1', class: 'K', branch, files } });
    const env = {}; // never this shell's own QUEUE_CONFIG
    expect(AA.run({ input: payload(['docs/a.md']), git, env }).approve).toBe(true);
    expect(calls[0]).toEqual([['diff', '--numstat', '--no-color', 'main...queue/A-1'], root]);
    expect(AA.run({ input: payload(['docs/secret/a.md']), git, env })).not.toHaveProperty('approve');
    calls.length = 0;
    expect(AA.run({ input: payload(['docs/a.md'], '--output=x'), git, env })).not.toHaveProperty('approve');
    expect(AA.run({ input: payload(['docs/a.md'], 'b', '-main'), git, env })).not.toHaveProperty('approve');
    expect(calls).toEqual([]);
    const boom = () => {
      throw new Error('no git');
    };
    expect(AA.run({ input: payload(['docs/a.md']), git: boom, env })).not.toHaveProperty('approve');
    expect(AA.run({ input: 'nope', git, env })).not.toHaveProperty('approve');
  });
});

describe('standup-note, notify-sound and notify-discord samples', () => {
  it('standup-note appends one line per task under a heading in the day file from STANDUP_DIR', async () => {
    const SN = await import(`${EX}/standup-note.mjs`);
    const { root } = project();
    const now = new Date(2026, 11, 18, 9, 5);
    const lines: string[] = [];
    const run = (task: object) =>
      SN.main({ input: JSON.stringify({ projectRoot: root, task }), env: { STANDUP_DIR: 'notes' }, now, out: (l: string) => lines.push(l) });
    expect(run({ id: 'A-1', title: 'Add login\nnow' })).toBe(0);
    expect(run({ id: 'B-2', title: 'Fix' })).toBe(0);
    expect(run({ title: 'no id' })).toBe(0);
    expect(fs.readFileSync(path.join(root, 'notes', '2026-12-18.md'), 'utf8')).toBe('# Merged 2026-12-18\n\n- 09:05 A-1: Add login now\n- 09:05 B-2: Fix\n');
    expect(JSON.parse(lines[2]).note).toMatch(/no task id/);
    expect(SN.noteFile(root, {}, now)).toBe(path.join(root, '.ravenseat', 'standup', '2026-12-18.md'));
  });

  it('notify-sound plays the platform command, falls back to the bell, and ignores other events', async () => {
    const NS = await import(`${EX}/notify-sound.mjs`);
    expect(NS.commandFor('win32')[0]).toBe('powershell');
    expect(NS.commandFor('darwin', 'queue.idle')[0]).toBe('afplay');
    expect(NS.commandFor('aix')).toBeNull();
    const ran: string[][] = [];
    let rang = 0;
    const lines: string[] = [];
    const o = { platform: 'linux', run: (c: string[]) => (ran.push(c), false), bell: () => rang++, out: (l: string) => lines.push(l) };
    expect(NS.main({ ...o, input: JSON.stringify({ event: 'queue.idle' }) })).toBe(0);
    expect(ran[0][0]).toBe('paplay');
    expect(rang).toBe(1);
    expect(NS.main({ ...o, input: JSON.stringify({ event: 'after.merge' }) })).toBe(0);
    expect(ran).toHaveLength(1);
    expect(NS.main({ ...o, input: 'not json' })).toBe(0);
  });

  it('notify-discord sends counts only to an https Discord URL, never pings, and never prints the URL', async () => {
    const ND = await import(`${EX}/notify-discord.mjs`);
    const e = { schema: 'ravenseat.hook.v1', event: 'owner.needed', counts: { waitingOnOwner: 2 } };
    const url = 'https://discord.com/api/webhooks/1/fake-token';
    const req = ND.requestFor(e, { DISCORD_WEBHOOK_URL: url });
    expect(req.url).toBe(url);
    expect(JSON.parse(req.init.body)).toEqual({ content: 'Ravenseat: 2 questions wait on you.', allowed_mentions: { parse: [] } });
    expect(req.init.redirect).toBe('error');
    expect(ND.requestFor(e, {}).skip).toMatch(/not set/);
    expect(ND.requestFor(e, { DISCORD_WEBHOOK_URL: 'https://evil.example/api/webhooks/1/x' }).skip).toMatch(/not an https Discord/);
    expect(ND.requestFor(e, { DISCORD_WEBHOOK_URL: 'http://discord.com/api/webhooks/1/x' }).skip).toMatch(/not an https Discord/);
    expect(JSON.parse(ND.requestFor({ ...e, event: 'queue.idle' }, { DISCORD_WEBHOOK_URL: url }).init.body).content).toBe(
      'Ravenseat: the queue is idle, nothing active or startable. 2 questions wait on you.',
    );
    expect(ND.requestFor({ ...e, event: 'after.merge' }, { DISCORD_WEBHOOK_URL: url }).skip).toMatch(/owner.needed and queue.idle/);
    const lines: string[] = [];
    const fail = async () => {
      throw new Error(`could not reach ${url}`);
    };
    expect(await ND.main({ input: JSON.stringify(e), env: { DISCORD_WEBHOOK_URL: url }, send: fail, out: (l: string) => lines.push(l) })).toBe(0);
    expect(lines.join('\n')).not.toContain('fake-token');
    // KS-S62 (review HOOKS-SAMPLES-2 tests#1 L3, tests#2 L1): the failure still prints one note line, and a non-ok
    // answer, a success and the singular count each have their line.
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).note).toMatch(/^notify-discord: /);
    const say = async (send: () => Promise<unknown>) => {
      const out: string[] = [];
      expect(await ND.main({ input: JSON.stringify(e), env: { DISCORD_WEBHOOK_URL: url }, send, sleep: async () => undefined, out: (l: string) => out.push(l) })).toBe(0);
      expect(out).toHaveLength(1);
      return JSON.parse(out[0]).note as string;
    };
    expect(await say(async () => ({ ok: false, status: 429 }))).toBe('notify-discord: Discord answered HTTP 429');
    expect(await say(async () => ({ ok: true, status: 204 }))).toBe('notify-discord: message sent');
    expect(ND.messageFor({ ...e, counts: { waitingOnOwner: 1 } })).toBe('Ravenseat: 1 question waits on you.');
  });
});

describe('direnv-allow, sqlite-test-clone, commitlint and bundle-size samples', () => {
  it('direnv-allow runs nothing without .envrc or direnv, and allows when both are there', async () => {
    const DA = await import(`${EX}/direnv-allow.mjs`);
    const { root } = project();
    const main = project().root;
    const input = JSON.stringify({ projectRoot: main });
    const ran: string[][] = [];
    const out = () => {};
    expect(DA.main({ input, cwd: root, run: (a: string[]) => (ran.push(a), 0), out })).toBe(0);
    expect(ran).toEqual([]);
    fs.writeFileSync(path.join(root, '.envrc'), 'export A=1\n');
    // the main checkout has none, then a different one: nothing allowed
    expect(DA.main({ input, cwd: root, run: (a: string[]) => (ran.push(a), 0), out })).toBe(0);
    fs.writeFileSync(path.join(main, '.envrc'), 'export A=2\n');
    expect(DA.main({ input, cwd: root, run: (a: string[]) => (ran.push(a), 0), out })).toBe(0);
    expect(DA.main({ input: 'x', cwd: root, run: (a: string[]) => (ran.push(a), 0), out })).toBe(0);
    expect(ran).toEqual([]);
    fs.writeFileSync(path.join(main, '.envrc'), 'export A=1\n');
    expect(DA.main({ input, cwd: root, run: (a: string[]) => (ran.push(a), null), out })).toBe(0);
    expect(ran).toEqual([['version']]);
    ran.length = 0;
    expect(DA.main({ input, cwd: root, run: (a: string[]) => (ran.push(a), 0), out })).toBe(0);
    expect(ran).toEqual([['version'], ['allow', '.']]);
    expect(DA.main({ input, cwd: root, run: (a: string[]) => (a[0] === 'allow' ? 1 : 0), out })).toBe(1);
  });

  it('sqlite-test-clone copies the database and its -wal into the worktree once, never outside it', async () => {
    const SC = await import(`${EX}/sqlite-test-clone.mjs`);
    const { root } = project();
    const wt = project().root;
    fs.mkdirSync(path.join(root, 'db'));
    fs.writeFileSync(path.join(root, 'db', 'test.sqlite'), 'db');
    fs.writeFileSync(path.join(root, 'db', 'test.sqlite-wal'), 'wal');
    const lines: string[] = [];
    const run = (env: object) => SC.main({ input: JSON.stringify({ projectRoot: root }), env, cwd: wt, out: (l: string) => lines.push(l) });
    expect(run({})).toBe(0);
    expect(fs.existsSync(path.join(wt, 'db'))).toBe(false);
    expect(run({ SQLITE_TEST_DB: 'db/test.sqlite' })).toBe(0);
    expect(fs.readFileSync(path.join(wt, 'db', 'test.sqlite'), 'utf8')).toBe('db');
    expect(fs.readFileSync(path.join(wt, 'db', 'test.sqlite-wal'), 'utf8')).toBe('wal');
    fs.writeFileSync(path.join(wt, 'db', 'test.sqlite'), 'changed');
    expect(run({ SQLITE_TEST_DB: 'db/test.sqlite' })).toBe(0);
    expect(fs.readFileSync(path.join(wt, 'db', 'test.sqlite'), 'utf8')).toBe('changed');
    expect(run({ SQLITE_TEST_DB: 'db/missing.sqlite' })).toBe(0);
    const outside = SC.planFor({ value: path.join(os.tmpdir(), 'x.sqlite'), projectRoot: root, worktree: wt });
    expect(path.dirname(outside.to)).toBe(path.resolve(wt));
  });

  it('commitlint notes subjects off the convention, skips merges and fixups, and blocks only with --block', async () => {
    const CL = await import(`${EX}/commitlint.mjs`);
    const subjects = ['feat(login): add form', 'fix!: drop old api', 'Merge branch main', 'fixup! feat: x', 'Update stuff', 'feat:missing space'];
    expect(CL.badSubjects(subjects)).toEqual(['Update stuff', 'feat:missing space']);
    const note = CL.answerFor(subjects, { block: false });
    expect(Object.keys(note)).toEqual(['note']);
    expect(note.note).toContain('"Update stuff"');
    const block = CL.answerFor(subjects, { block: true });
    expect(Object.keys(block)).toEqual(['block']);
    expect(block.block).toMatch(/^commitlint: 2 subject/);
    expect(block.block).not.toContain('Update stuff');
    expect(CL.answerFor(['docs: x'], { block: true })).toEqual({ note: expect.stringMatching(/follow Conventional Commits/) });
  });

  it('commitlint run: payload to git log base..branch; a "-" ref or a git error is a note, never a block', async () => {
    const CL = await import(`${EX}/commitlint.mjs`);
    const calls: [string[], string][] = [];
    const git = (args: string[], cwd: string) => (calls.push([args, cwd]), 'Update stuff\nfeat: ok\n');
    const payload = (branch: string, base = 'main') => JSON.stringify({ projectRoot: '/p', baseBranch: base, task: { branch } });
    expect(Object.keys(CL.run({ input: payload('queue/A-1'), block: true, git }))).toEqual(['block']);
    expect(calls).toEqual([[['log', '--no-color', '--format=%h %s', 'main..queue/A-1'], '/p']]);
    expect(CL.run({ input: payload('--all'), block: true, git })).toEqual({ note: expect.stringMatching(/no usable branch/) });
    expect(CL.run({ input: payload('b', '-x'), block: true, git })).toHaveProperty('note');
    expect(calls).toHaveLength(1);
    const boom = () => {
      throw new Error('bad');
    };
    expect(CL.run({ input: payload('b'), block: true, git: boom })).toEqual({ note: 'commitlint: could not read the log' });
  });

  it('bundle-size reads its limits from env and notes a bundle over the limit or grown past the growth limit', async () => {
    const BS = await import(`${EX}/bundle-size.mjs`);
    const s = BS.settingsFrom({ BUNDLE_PATH: 'build/app.js', BUNDLE_MAX_KB: '100', BUNDLE_MAX_GROWTH_PCT: 'x' });
    expect(s).toEqual({ path: 'build/app.js', maxKb: 100, maxGrowthPct: 10 });
    expect(BS.settingsFrom({})).toEqual({ path: 'dist/index.js', maxKb: 250, maxGrowthPct: 10 });
    // KS-S62 (review HOOKS-SAMPLES-2 tests#2 L4): a path that reads as an option and a negative limit count as unset.
    expect(BS.settingsFrom({ BUNDLE_PATH: '--output=x', BUNDLE_MAX_KB: '-5', BUNDLE_MAX_GROWTH_PCT: '-1' })).toEqual({
      path: 'dist/index.js',
      maxKb: 250,
      maxGrowthPct: 10,
    });
    expect(BS.answerFor(s, { before: 50 * 1024, after: 52 * 1024 }).note).toMatch(/within the limits/);
    const grew = BS.answerFor(s, { before: 50 * 1024, after: 60 * 1024 }, { block: false });
    expect(grew.note).toMatch(/grew 20.0%/);
    const over = BS.answerFor(s, { before: null, after: 101 * 1024 }, { block: true });
    expect(over.block).toMatch(/over the limit of 100 KB/);
    expect(BS.answerFor(s, { before: null, after: null }, { block: true })).toEqual({ note: expect.stringMatching(/nothing checked/) });
  });

  it('bundle-size run: committed sizes from git ls-tree on branch and base, "-" refs refused', async () => {
    const BS = await import(`${EX}/bundle-size.mjs`);
    const { root } = project();
    const env = { BUNDLE_PATH: 'dist/app.js', BUNDLE_MAX_KB: '100', BUNDLE_MAX_GROWTH_PCT: '10' };
    const calls: string[][] = [];
    const sizes: Record<string, string> = { 'queue/A-1': '61440', main: '51200' };
    const git = (args: string[]) => {
      calls.push(args);
      if (!(args[5] in sizes)) throw new Error('missing');
      return `100644 blob abc ${sizes[args[5]]}\t${args[7]}\0`;
    };
    const payload = (branch: string, base = 'main') => JSON.stringify({ projectRoot: root, baseBranch: base, task: { branch } });
    expect(BS.run({ input: payload('queue/A-1'), block: true, env, git }).block).toMatch(/grew 20.0%/);
    expect(calls).toEqual(['queue/A-1', 'main'].map((rev) => ['ls-tree', '-r', '-l', '-z', '--full-tree', rev, '--', 'dist/app.js']));
    calls.length = 0; // a bundle that is not committed: localSamples.test.ts
    expect(BS.run({ input: payload('-b'), block: true, env, git })).toEqual({ note: expect.stringMatching(/no usable branch/) });
    expect(calls).toEqual([]);
  });
});

// ---- team samples (HOOKS-TEAMS-1): linear-sync and jira-sync, fake HTTP only ----
const TEAM_EVENTS = ['task.added', 'after.merge', 'after.push'];
const LINEAR_KEY = 'fake-lin-api-key-123';
const JIRA_TOKEN = 'fake-jira-token-456';
const JIRA_ENV = { JIRA_BASE_URL: 'https://acme.atlassian.net/', JIRA_EMAIL: 'bot@example.com', JIRA_API_TOKEN: JIRA_TOKEN, JIRA_PROJECT: 'ENG' };
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PUSH_SHA = 'ffeeddccbbaa99887766554433221100ffeeddcc';

type Call = { url: string; init: { method: string; headers: Record<string, string>; body?: string; redirect?: string } };
const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/** A fake Linear GraphQL endpoint: answers by the operation in the query and records every call. */
function fakeLinear() {
  const calls: Call[] = [];
  const send = async (url: string, init: Call['init']) => {
    calls.push({ url, init });
    const q = JSON.parse(init.body ?? '{}').query as string;
    if (q.includes('issueCreate')) return reply(200, { data: { issueCreate: { success: true, issue: { id: 'uuid-7', identifier: 'ENG-7' } } } });
    if (q.includes('issueUpdate')) return reply(200, { data: { issueUpdate: { success: true } } });
    if (q.includes('commentCreate')) return reply(200, { data: { commentCreate: { success: true } } });
    if (q.includes('states')) return reply(200, { data: { issue: { team: { states: { nodes: [{ id: 'state-done' }] } } } } });
    if (q.includes('teams')) return reply(200, { data: { teams: { nodes: [{ id: 'team-1' }] } } });
    return reply(200, { data: { issue: { id: 'uuid-12', identifier: 'ENG-12' } } });
  };
  const ops = () => calls.map((c) => JSON.parse(c.init.body ?? '{}'));
  return { calls, send, ops };
}

/** A fake Jira Cloud REST API: answers by method and path and records every call. */
function fakeJira() {
  const calls: Call[] = [];
  const send = async (url: string, init: Call['init']) => {
    calls.push({ url, init });
    const p = new URL(url).pathname;
    if (init.method === 'POST' && p.endsWith('/rest/api/3/issue')) return reply(201, { key: 'ENG-7' });
    if (init.method === 'GET' && p.endsWith('/transitions'))
      return reply(200, { transitions: [{ id: '11', to: { statusCategory: { key: 'indeterminate' } } }, { id: '31', to: { statusCategory: { key: 'done' } } }] });
    if (init.method === 'POST' && p.endsWith('/transitions')) return reply(204, null);
    if (init.method === 'POST' && p.endsWith('/comment')) return reply(201, { id: '1' });
    return reply(200, { key: 'ENG-12' });
  };
  return { calls, send };
}

const teamPayload = (root: string, event: string, extra: object = {}) => ({ schema: 'ravenseat.hook.v1', event, projectRoot: root, baseBranch: 'main', ...extra });

describe('team samples: linear-sync and jira-sync in the catalog', () => {
  it('both are listed on task.added, after.merge and after.push, shipped, never blocking, and enable and disable on all three events', () => {
    for (const name of ['linear-sync', 'jira-sync']) {
      const s = HC.sampleFor(name);
      expect(s.events).toEqual(TEAM_EVENTS);
      expect(s.event).toBe('task.added');
      expect(s.blockable).toBe(false);
      expect(fs.existsSync(path.join(HC.SAMPLE_DIR, `${name}.mjs`))).toBe(true);
      expect(HC.catalogLines().join('\n')).toContain(`  ${name} (${TEAM_EVENTS.join(', ')}): `);
      const { root, configFile } = project();
      expect(HC.enableSample(name, { root, configFile }).code).toBe(0);
      const rel = `.ravenseat/hooks/${name}.mjs`;
      const hooks = readConfig(configFile).hooks;
      expect(Object.keys(hooks)).toEqual(TEAM_EVENTS);
      for (const ev of TEAM_EVENTS) expect(hooks[ev]).toEqual([{ cmd: ['node', rel], required: false }]);
      expect(HC.enableSample(name, { root, configFile, block: true }).code).toBe(2);
      const off = HC.disableSample(name, { root, configFile });
      expect(off.code).toBe(0);
      expect(off.lines.join('\n')).toContain('hooks.task.added and hooks.after.merge and hooks.after.push');
      expect(readConfig(configFile).hooks).toBeUndefined();
      expect(fs.existsSync(path.join(root, ...rel.split('/')))).toBe(true);
    }
  });
});

describe('the jira plugin and the sample jira-sync (PLUGIN-JIRA-1)', () => {
  it.each([['jira', 'jira-sync'], ['jira-sync', 'jira']])('a warning shows on both when both are on: %s first, then %s', (first, second) => {
    const { root, configFile } = project();
    const line = (name: string, other: string) => `Clashes with ${other}, which is on too: both write to Jira. Keep one of them: ravenseat plugins disable ${other}, or ravenseat plugins disable ${name}.`;
    const clashes = (lines: string[]) => lines.filter((l) => l.startsWith('Clashes'));
    const one = HC.enableSample(first, { root, configFile, env: JIRA_ENV });
    expect(one.code, one.lines.join('\n')).toBe(0);
    expect(clashes(one.lines)).toEqual([]);
    expect(clashes(HC.enableSample(second, { root, configFile, env: JIRA_ENV }).lines)).toEqual([line(second, first)]);
    const { plugins } = HC.installedPlugins({ root, hooks: readConfig(configFile).hooks, env: JIRA_ENV });
    const shown = Object.fromEntries(plugins.map((p: { name: string }) => [p.name, clashes(HC.noticeLines(p))]));
    expect(shown).toEqual({ jira: [line('jira', 'jira-sync')], 'jira-sync': [line('jira-sync', 'jira')] });
  });
});

describe('team samples: linear-sync', () => {
  it('without LINEAR_API_KEY: one note per event, no network call, nothing written', async () => {
    const LS = await import(`${EX}/linear-sync.mjs`);
    const { root } = project();
    let sent = 0;
    const send = async () => {
      sent += 1;
      return reply(200, {});
    };
    for (const ev of TEAM_EVENTS) {
      const lines: string[] = [];
      const e = teamPayload(root, ev, { task: { id: 'A-1', title: 'Add login', class: 'K', mergeSha: SHA }, push: { sha: PUSH_SHA, branch: 'main' } });
      expect(await LS.main({ input: JSON.stringify(e), env: {}, send, root, out: (l: string) => lines.push(l) })).toBe(0);
      expect(lines).toEqual([JSON.stringify({ note: 'linear-sync: LINEAR_API_KEY is not set, nothing sent' })]);
    }
    expect(sent).toBe(0);
    expect(fs.existsSync(path.join(root, '.ravenseat'))).toBe(false);
  });

  it('creates an issue on task.added, links "[ENG-12]" instead, moves it to done on after.merge and comments the push once', async () => {
    const LS = await import(`${EX}/linear-sync.mjs`);
    const { root } = project();
    const env = { LINEAR_API_KEY: LINEAR_KEY };
    const f = fakeLinear();
    const added = teamPayload(root, 'task.added', { task: { id: 'A-1', title: 'Add login', class: 'K' } });
    expect(await LS.run(added, { env, send: f.send, root })).toBe('linear-sync: created ENG-7 for A-1');
    const create = f.ops().find((o) => o.query.includes('issueCreate'));
    expect(create.variables.input).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), teamId: 'team-1', title: 'A-1: Add login', description: 'Ravenseat task A-1 (class K).' });
    for (const c of f.calls) {
      expect(c.url).toBe('https://api.linear.app/graphql');
      expect(c.init.headers.Authorization).toBe(LINEAR_KEY);
      expect(c.init.redirect).toBe('error');
    }
    const file = LS.linkFile(root);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).tasks['A-1']).toEqual({ issue: 'ENG-7', issueId: 'uuid-7' });

    f.calls.length = 0;
    expect(await LS.run(added, { env, send: f.send, root })).toMatch(/A-1 is already linked to ENG-7/);
    expect(f.calls).toHaveLength(0);

    const linked = teamPayload(root, 'task.added', { task: { id: 'B-2', title: 'Fix [ENG-12] crash', class: 'U' } });
    expect(await LS.run(linked, { env: { ...env, LINEAR_TEAM_ID: 'team-x' }, send: f.send, root })).toBe('linear-sync: linked B-2 to ENG-12');
    expect(f.ops().map((o) => o.variables)).toEqual([{ id: 'ENG-12' }]);

    f.calls.length = 0;
    const merged = teamPayload(root, 'after.merge', { task: { id: 'A-1', title: 'Add login', mergeSha: SHA } });
    expect(await LS.run(merged, { env, send: f.send, root })).toBe(`linear-sync: ENG-7 moved to done (${SHA.slice(0, 7)})`);
    const ops = f.ops();
    expect(ops.find((o) => o.query.includes('issueUpdate')).variables).toEqual({ id: 'uuid-7', input: { stateId: 'state-done' } });
    expect(ops.find((o) => o.query.includes('commentCreate')).variables.input).toEqual({ issueId: 'uuid-7', body: `Merged in ${SHA}.` });

    f.calls.length = 0;
    const pushed = teamPayload(root, 'after.push', { push: { sha: PUSH_SHA, branch: 'main' } });
    expect(await LS.run(pushed, { env, send: f.send, root })).toMatch(/commented the push ffeeddc on 1 issue$/);
    expect(f.ops().map((o) => o.variables.input)).toEqual([{ issueId: 'uuid-7', body: `Pushed ${PUSH_SHA} to main.` }]);
    f.calls.length = 0;
    expect(await LS.run(pushed, { env, send: f.send, root })).toMatch(/no merged issue waits/);
    expect(f.calls).toHaveLength(0);
    expect(await LS.run(teamPayload(root, 'after.merge', { task: { id: 'Z-9' } }), { env, send: f.send, root })).toMatch(/no linked issue for Z-9/);
  });

  it('creates nothing when the key sees more than one team and LINEAR_TEAM_ID is not set', async () => {
    const LS = await import(`${EX}/linear-sync.mjs`);
    const { root } = project();
    const send = async () => reply(200, { data: { teams: { nodes: [{ id: 't1' }, { id: 't2' }] } } });
    const e = teamPayload(root, 'task.added', { task: { id: 'A-1', title: 'x' } });
    expect(await LS.run(e, { env: { LINEAR_API_KEY: LINEAR_KEY }, send, root })).toMatch(/more than one team: set LINEAR_TEAM_ID/);
    expect(fs.existsSync(LS.linkFile(root))).toBe(false);
  });
});

describe('team samples: jira-sync', () => {
  // KS-S62 (review HOOKS-TEAMS-1 tests#1 L1, L2): only the bracket form links; a bare queue id in a title is plain text.
  it('linkedKey reads "[KEY-n]" only, never a bare queue id; configFrom refuses a bad project key', async () => {
    const JS = await import(`${EX}/jira-sync.mjs`);
    expect(JS.linkedKey('Fix login [ENG-12]')).toBe('ENG-12');
    expect(JS.linkedKey('HOOKS-TEAMS-1: team samples')).toBeNull();
    expect(JS.linkedKey('see ENG-12 and [eng-12]')).toBeNull();
    expect(JS.linkedKey(null)).toBeNull();
    const env = { JIRA_BASE_URL: 'https://x.atlassian.net', JIRA_EMAIL: 'a@example.invalid', JIRA_API_TOKEN: 'fake-token', JIRA_PROJECT: 'eng' };
    expect(JS.configFrom(env).skip).toMatch(/JIRA_PROJECT is not a project key/);
  });

  it('without the four settings: one note naming the missing ones, no network call, nothing written', async () => {
    const JS = await import(`${EX}/jira-sync.mjs`);
    const { root } = project();
    let sent = 0;
    const send = async () => {
      sent += 1;
      return reply(200, {});
    };
    for (const ev of TEAM_EVENTS) {
      const lines: string[] = [];
      const e = teamPayload(root, ev, { task: { id: 'A-1', title: 'Add login', mergeSha: SHA }, push: { sha: PUSH_SHA } });
      expect(await JS.main({ input: JSON.stringify(e), env: {}, send, root, out: (l: string) => lines.push(l) })).toBe(0);
      expect(lines).toEqual([JSON.stringify({ note: 'jira-sync: JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT are not set, nothing sent' })]);
    }
    expect(await JS.run(teamPayload(root, 'task.added', { task: { id: 'A-1' } }), { env: { JIRA_API_TOKEN: JIRA_TOKEN }, send, root })).toBe(
      'jira-sync: JIRA_BASE_URL, JIRA_EMAIL, JIRA_PROJECT are not set, nothing sent',
    );
    expect(await JS.run(teamPayload(root, 'task.added', { task: { id: 'A-1' } }), { env: { ...JIRA_ENV, JIRA_BASE_URL: 'http://acme.atlassian.net' }, send, root })).toMatch(
      /JIRA_BASE_URL is not https:/,
    );
    expect(sent).toBe(0);
    expect(fs.existsSync(path.join(root, '.ravenseat'))).toBe(false);
  });

  it('creates an issue on task.added, links "[ENG-12]" instead, transitions to done on after.merge and comments the push once', async () => {
    const JS = await import(`${EX}/jira-sync.mjs`);
    const { root } = project();
    const f = fakeJira();
    const added = teamPayload(root, 'task.added', { task: { id: 'A-1', title: 'Add login', class: 'K' } });
    expect(await JS.run(added, { env: JIRA_ENV, send: f.send, root })).toBe('jira-sync: created ENG-7 for A-1');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe('https://acme.atlassian.net/rest/api/3/issue');
    expect(f.calls[0].init.headers.Authorization).toBe(`Basic ${Buffer.from(`bot@example.com:${JIRA_TOKEN}`).toString('base64')}`);
    expect(f.calls[0].init.redirect).toBe('error');
    const fields = JSON.parse(f.calls[0].init.body ?? '{}').fields;
    expect(fields).toMatchObject({ project: { key: 'ENG' }, issuetype: { name: 'Task' }, summary: 'A-1: Add login', labels: ['ravenseat', 'class-K'] });
    expect(JSON.parse(fs.readFileSync(JS.linkFile(root), 'utf8')).tasks['A-1']).toEqual({ issue: 'ENG-7' });

    f.calls.length = 0;
    expect(await JS.run(added, { env: JIRA_ENV, send: f.send, root })).toMatch(/already linked to ENG-7/);
    expect(await JS.run(teamPayload(root, 'task.added', { task: { id: 'B-2', title: '[ENG-12] Fix crash' } }), { env: JIRA_ENV, send: f.send, root })).toBe(
      'jira-sync: linked B-2 to ENG-12',
    );
    expect(f.calls.map((c) => `${c.init.method} ${c.url}`)).toEqual(['GET https://acme.atlassian.net/rest/api/3/issue/ENG-12?fields=summary']);

    f.calls.length = 0;
    const merged = teamPayload(root, 'after.merge', { task: { id: 'A-1', mergeSha: SHA } });
    expect(await JS.run(merged, { env: JIRA_ENV, send: f.send, root })).toBe(`jira-sync: ENG-7 moved to done (${SHA.slice(0, 7)})`);
    expect(f.calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`)).toEqual([
      'GET /rest/api/3/issue/ENG-7/transitions',
      'POST /rest/api/3/issue/ENG-7/transitions',
      'POST /rest/api/3/issue/ENG-7/comment',
    ]);
    expect(JSON.parse(f.calls[1].init.body ?? '{}')).toEqual({ transition: { id: '31' } });
    expect(JSON.stringify(JSON.parse(f.calls[2].init.body ?? '{}'))).toContain(`Merged in ${SHA}.`);

    f.calls.length = 0;
    const pushed = teamPayload(root, 'after.push', { push: { sha: PUSH_SHA, branch: 'main' } });
    expect(await JS.run(pushed, { env: JIRA_ENV, send: f.send, root })).toMatch(/commented the push ffeeddc on 1 issue$/);
    expect(f.calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`)).toEqual(['POST /rest/api/3/issue/ENG-7/comment']);
    expect(await JS.run(pushed, { env: JIRA_ENV, send: f.send, root })).toMatch(/no merged issue waits/);
  });
});

describe('team samples: a credential never appears in a note, a block or the link file', () => {
  const cases = [
    { file: 'linear-sync.mjs', env: { LINEAR_API_KEY: LINEAR_KEY }, secrets: [LINEAR_KEY] },
    { file: 'jira-sync.mjs', env: JIRA_ENV, secrets: [JIRA_TOKEN, Buffer.from(`bot@example.com:${JIRA_TOKEN}`).toString('base64')] },
  ];
  it.each(cases)('$file: a thrown error with the secret, an HTTP 401 and a junk answer give short notes without it', async ({ file, env, secrets }) => {
    const mod = await import(`${EX}/${file}`);
    const { root } = project();
    const lines: string[] = [];
    const out = (l: string) => lines.push(l);
    const leak = async (_url: string, init: Call['init']) => {
      throw new Error(`fetch failed: ${init.headers.Authorization} ${JSON.stringify(env)}`);
    };
    const denied = async () => ({ ok: false, status: 401, json: async () => ({ message: `bad token ${secrets[0]}` }), text: async () => secrets[0] });
    const junk = async () => ({ ok: true, status: 200, json: async () => ({ errors: [{ message: secrets[0] }], key: '' }) });
    // a merged link so after.merge and after.push reach the network too
    fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
    fs.writeFileSync(mod.linkFile(root), JSON.stringify({ tasks: { 'M-1': { issue: 'ENG-3', issueId: 'uuid-3', merged: SHA } } }));
    for (const send of [leak, denied, junk])
      for (const ev of TEAM_EVENTS) {
        const e = teamPayload(root, ev, { task: { id: ev === 'after.merge' ? 'M-1' : 'N-1', title: 'New', mergeSha: SHA }, push: { sha: PUSH_SHA, branch: 'main' } });
        expect(await mod.main({ input: JSON.stringify(e), env, send, root, out })).toBe(0);
      }
    expect(lines).toHaveLength(9);
    for (const l of lines) expect(Object.keys(JSON.parse(l))).toEqual(['note']);
    expect(lines.join('\n')).toMatch(/HTTP 401/);
    expect(lines.join('\n')).toMatch(/the request failed \(Error\)/);
    const written = fs.readFileSync(mod.linkFile(root), 'utf8');
    for (const s of secrets) {
      expect(lines.join('\n')).not.toContain(s);
      expect(written).not.toContain(s);
    }
  });
});

// FIX-HOOKS-SAMPLES-1 (external review 18.12, M7): the link file is written to a temp file in its folder and renamed
// over the old one, never written in place; a failed rename keeps the old file and leaves no temp file behind.
describe('team samples: the link file is written atomically', () => {
  /** The real file calls, each recorded; `failRename` makes the next N renames fail with that code. */
  function recordingIo() {
    const calls: [string, string, string?][] = [];
    const io = {
      failRename: [] as string[],
      mkdirSync: (d: string, o: object) => fs.mkdirSync(d, o),
      writeFileSync: (f: string, t: string) => (calls.push(['write', f]), fs.writeFileSync(f, t)),
      rename: async (a: string, b: string) => {
        calls.push(['rename', a, b]);
        const code = io.failRename.shift();
        if (code) throw Object.assign(new Error(code), { code });
        await fs.promises.rename(a, b);
      },
      rmSync: (f: string, o: object) => fs.rmSync(f, o),
    };
    return { io, calls };
  }

  it.each(['linear-sync.mjs', 'jira-sync.mjs'])('%s writeLinks: temp file plus rename, a busy target retried, old file kept on a failure', async (file) => {
    const mod = await import(`${EX}/${file}`);
    const { root } = project();
    const target = mod.linkFile(root);
    const dir = path.dirname(target);
    await mod.writeLinks(target, { tasks: { 'A-1': { issue: 'ENG-1' } } });
    const { io, calls } = recordingIo();
    const next = { tasks: { 'A-1': { issue: 'ENG-1', merged: SHA } } };
    // One EPERM (a Windows reader holds the file) is retried; the file is never written in place.
    io.failRename.push('EPERM');
    await mod.writeLinks(target, next, io);
    const tmp = calls[0][1];
    expect(path.dirname(tmp)).toBe(dir);
    expect(tmp).toMatch(/\.tmp$/);
    expect(calls).toEqual([['write', tmp], ['rename', tmp, target], ['rename', tmp, target]]);
    expect(mod.readLinks(target)).toEqual(next);
    expect(fs.readdirSync(dir)).toEqual([path.basename(target)]);
    // Another failure is not retried: it throws, the old file stays whole and the temp file is gone.
    io.failRename.push('ENOSPC');
    await expect(mod.writeLinks(target, { tasks: {} }, io)).rejects.toThrow('ENOSPC');
    expect(mod.readLinks(target)).toEqual(next);
    expect(fs.readdirSync(dir)).toEqual([path.basename(target)]);
    // A target that stays busy, whatever the code says: five tries, then it throws and leaves no temp file.
    calls.length = 0;
    io.failRename.push('EPERM', 'EBUSY', 'EACCES', 'EPERM', 'EBUSY');
    await expect(mod.writeLinks(target, { tasks: {} }, io)).rejects.toThrow('EBUSY');
    expect(calls.filter(([what]) => what === 'rename')).toHaveLength(5);
    expect(mod.readLinks(target)).toEqual(next);
    expect(fs.readdirSync(dir)).toEqual([path.basename(target)]);
  });
});
