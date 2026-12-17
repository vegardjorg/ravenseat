// =============================================================
// hookCatalog.test.ts: lib/hookCatalog.js (`ravenseat hooks enable|disable <name>`, HOOKS-4) and the three sample hooks in
// plugin/docs/queue/hooks-examples/ (diff-hygiene, migration-safety, bootstrap-codegen).
//
// Locks: (1) enable copies the sample into .ravenseat/hooks/ and adds ONE hooks.<event> entry with required false; a
// second run changes nothing; a locally changed copy is never overwritten; (2) disable removes the entry and keeps the
// file; (3) diff-hygiene and migration-safety answer a note by default and a block only with --block; (4)
// bootstrap-codegen runs nothing and exits 0 without a known codegen tool; (5) enable and disable are refused from a
// track worktree. Unit level: no child process (the samples' pure parts are imported, the runner is a stub).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  it('names the three samples and the two notify samples, each with an event and a purpose', () => {
    const names = HC.SAMPLES.map((s: { name: string }) => s.name);
    expect(names).toEqual(['diff-hygiene', 'migration-safety', 'bootstrap-codegen', 'ntfy-owner-needed', 'slack-queue-idle']);
    expect(HC.sampleFor('diff-hygiene').event).toBe('before.merge');
    expect(HC.sampleFor('migration-safety').event).toBe('before.merge');
    expect(HC.sampleFor('bootstrap-codegen').event).toBe('worktree.created');
    for (const s of HC.SAMPLES) expect(s.purpose.length).toBeGreaterThan(10);
    for (const name of ['diff-hygiene', 'migration-safety', 'bootstrap-codegen'])
      expect(fs.existsSync(path.join(HC.SAMPLE_DIR, `${name}.mjs`))).toBe(true);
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
    fs.writeFileSync(copy, '// my own version\n');
    const r = HC.enableSample('diff-hygiene', { root, configFile });
    expect(r.code).toBe(0);
    expect(fs.readFileSync(copy, 'utf8')).toBe('// my own version\n');
    expect(r.lines.join('\n')).toMatch(/differs from the sample.*kept/);
    expect(readConfig(configFile).hooks['before.merge']).toEqual([own, { cmd: ['node', '.ravenseat/hooks/diff-hygiene.mjs'], required: false }]);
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
    expect(BC.planFor({}, '{ "packages": { "node_modules/drizzle-kit": {} } }').map((p: { label: string }) => p.label)).toEqual([
      'drizzle-kit generate',
    ]);
    const { root } = project();
    const ran: string[][] = [];
    expect(BC.main({ cwd: root, run: (cmd: string[]) => (ran.push(cmd), 0), out: () => {} })).toBe(0);
    expect(ran).toEqual([]);
  });
});
