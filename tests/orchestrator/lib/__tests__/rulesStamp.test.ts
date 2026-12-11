// =============================================================
// rulesStamp.test.ts: the rules stamp (VER-1, lib/rulesStamp.js and its call sites in cli/tracks.mjs):
//   1. the git blob id (sha1 of "blob <len>\0<bytes>"), the same as `git hash-object`, line endings as git stores text,
//   2. the stamp {plugin, mission, agents, model}: 12 hex ids, only the agent types that ran, no prompt text,
//   3. an edited mission template copy gives a different mission id,
//   4. the merge rule (receive: the new stamp wins; set done: what receive stamped stays, new types are added),
//   5. process: `set <id> done` stores task.rules, and receiveRules/applyRules (the receive call site) do the same.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const RS = require('../../../../plugin/scripts/orchestrator/lib/rulesStamp.js');

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const PLUGIN = path.resolve(ORCH, '..', '..');
const HEX12 = /^[0-9a-f]{12}$/;

const temps: string[] = [];
const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rules-'));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

describe('1. the git blob id', () => {
  it('is the id git gives the same bytes (known ids for the empty blob and "hello\\n")', () => {
    expect(RS.blobId('')).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    expect(RS.blobId(Buffer.from('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
    expect(RS.shortId('hello\n')).toBe('ce013625030b');
  });

  it('reads CRLF as LF (a Windows checkout with autocrlf has the same blob in git)', () => {
    expect(RS.blobId('hello\r\n')).toBe(RS.blobId('hello\n'));
    // A lone CR and non-ASCII bytes are kept as they are.
    expect(RS.blobId('a\rb')).not.toBe(RS.blobId('a\nb'));
    expect(RS.blobId('æøå\r\n')).toBe(RS.blobId('æøå\n'));
  });
});

describe('2. the stamp', () => {
  const secret = 'PROMPT TEXT the reviewer must never see stored';

  it('has plugin, mission and per type agent ids and models; types without a file are left out', () => {
    const s = RS.makeStamp({
      plugin: '0.22.1',
      mission: `mission ${secret}`,
      agents: [
        { type: 'track', bytes: `track ${secret}`, model: 'claude-opus-5-5' },
        { type: 'reviewer-security', bytes: 'sec', model: 'claude-opus-5-5' },
        { type: 'reviewer-security', bytes: 'sec', model: 'claude-sonnet-5' },
        { type: 'general-purpose', bytes: null, model: 'claude-opus-5-5' },
      ],
    });
    expect(s.plugin).toBe('0.22.1');
    expect(s.mission).toMatch(HEX12);
    expect(s.mission).toBe(RS.shortId(`mission ${secret}`));
    expect(Object.keys(s.agents)).toEqual(['reviewer-security', 'track']);
    expect(s.agents.track).toBe(RS.shortId(`track ${secret}`));
    expect(s.model).toEqual({ 'reviewer-security': 'claude-opus-5-5,claude-sonnet-5', track: 'claude-opus-5-5' });
  });

  it('stores no prompt text: only the version, ids and model names', () => {
    const s = RS.makeStamp({ plugin: '1.0.0', mission: secret, agents: [{ type: 'track', bytes: secret, model: 'm' }] });
    const json = JSON.stringify(s);
    expect(json).not.toMatch(/PROMPT|reviewer must|stored/);
    expect(Object.keys(s).sort()).toEqual(['agents', 'mission', 'model', 'plugin']);
  });

  it('collect reads the plugin version, the mission copy and the agent files, and skips unsafe or unknown types', () => {
    const plugin = temp();
    const main = temp();
    write(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '9.8.7' }));
    write(path.join(plugin, 'agents', 'track.md'), 'plugin track\n');
    write(path.join(plugin, 'docs', 'mission-template.md'), 'plugin mission\n');
    // A project agent (vendored install or a custom helper): found when the plugin has none of that name.
    write(path.join(main, '.claude', 'agents', 'helper-x.md'), 'helper\n');
    write(path.join(main, '.claude', 'agents', 'track.md'), 'project track\n');
    const s = RS.collect({
      pluginRoot: plugin,
      main,
      docsDir: path.join(main, 'docs', 'queue'),
      agents: [
        { type: 'track', model: 'm1' },
        { type: 'helper-x', model: null },
        { type: '../track', model: 'm1' },
        { type: 'unknown', model: 'm1' },
      ],
    });
    expect(s.plugin).toBe('9.8.7');
    // No project copy: the plugin's own template is what make-queue-common.mjs falls back to.
    expect(s.mission).toBe(RS.shortId('plugin mission\n'));
    expect(s.agents).toEqual({ 'helper-x': RS.shortId('helper\n'), track: RS.shortId('plugin track\n') });
    expect(s.model).toEqual({ track: 'm1' });
  });

  it('collect never throws: a missing plugin folder gives a stamp with nulls', () => {
    const s = RS.collect({ pluginRoot: path.join(temp(), 'gone'), main: temp(), agents: [{ type: 'track', model: 'm' }] });
    expect(s).toEqual({ plugin: null, mission: null, agents: {}, model: {} });
  });
});

describe('3. an edited mission template copy', () => {
  it('gives a different mission id, and the project copy wins over the plugin template', () => {
    const plugin = temp();
    const main = temp();
    write(path.join(plugin, 'docs', 'mission-template.md'), 'plugin mission\n');
    const copy = path.join(main, 'docs', 'queue', 'mission-template.md');
    write(copy, 'project mission\n');
    const where = { pluginRoot: plugin, main, docsDir: path.join(main, 'docs', 'queue'), agents: [] };
    const before = RS.collect(where).mission;
    expect(before).toBe(RS.shortId('project mission\n'));
    write(copy, 'project mission, edited by hand\n');
    const after = RS.collect(where).mission;
    expect(after).toMatch(HEX12);
    expect(after).not.toBe(before);
  });
});

describe('4. the merge rule', () => {
  const receive = { plugin: '1.0.0', mission: 'aaaaaaaaaaaa', agents: { track: '111111111111' }, model: { track: 'm1' } };
  const done = {
    plugin: '1.1.0',
    mission: 'bbbbbbbbbbbb',
    agents: { track: '222222222222', reviewer: '333333333333' },
    model: { track: 'm2', reviewer: 'm3' },
  };

  it('set done (prefer prev) keeps what receive stamped and adds the reviewers', () => {
    expect(RS.merge(receive, done, { prefer: 'prev' })).toEqual({
      plugin: '1.0.0',
      mission: 'aaaaaaaaaaaa',
      agents: { reviewer: '333333333333', track: '111111111111' },
      model: { reviewer: 'm3', track: 'm1' },
    });
  });

  it('receive (prefer next, the default) replaces with the newer stamp; a missing side gives the other', () => {
    expect(RS.merge(receive, done).agents.track).toBe('222222222222');
    expect(RS.merge(receive, done).plugin).toBe('1.1.0');
    expect(RS.merge(null, receive)).toEqual(receive);
    expect(RS.merge(receive, null)).toEqual(receive);
  });
});

describe('5. process: set done and the receive call site write task.rules', () => {
  const pluginVersion = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  const trackId = RS.shortId(fs.readFileSync(path.join(PLUGIN, 'agents', 'track.md')));
  const reviewerId = RS.shortId(fs.readFileSync(path.join(PLUGIN, 'agents', 'reviewer-security.md')));

  /** A queue folder with one task in review, its track and reviewer in the time log and a project mission copy. */
  function project() {
    const folder = temp();
    const now = Date.now();
    const iso = (min: number) => new Date(now - min * 60_000).toISOString();
    write(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        resolved: [],
        projects: {},
        tasks: [{ id: 'X-1', title: 'x', domain: 'a', class: 'K', status: 'review', started: iso(120), t_receive: iso(25), mission: 'm' }],
      }),
    );
    write(path.join(folder, 'queue.config.json'), '{}');
    write(path.join(folder, 'docs', 'queue', 'mission-template.md'), 'the project mission copy\n');
    const done = (o: Record<string, unknown>) =>
      JSON.stringify({ event: 'done', cumulative: true, wave: 'w', tokens: { input: 0, output: 10, cache_read: 0, cache_written: 0 }, modelTurns: 1, ...o });
    const log = path.join(folder, 'times.jsonl');
    write(
      log,
      [
        done({ time: iso(40), agent_id: 'tr1', agent_type: 'ravenseat:track', track: 'X-1', model: 'claude-opus-5-5' }),
        done({ time: iso(20), agent_id: 'rv1', agent_type: 'ravenseat:reviewer-security', track: 'X-1', model: 'claude-sonnet-5' }),
      ].join('\n') + '\n',
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
      QUEUE_ROOT: folder,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: log,
      QUEUE_TRANSCRIPTS: path.join(folder, 'no-transcripts'),
    };
    // Hermetic (HE-1): the parent's GIT_*, HOME and RAVENSEAT_* never reach the child.
    for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
    return { folder, env };
  }

  it('set done stores rules {plugin, mission, agents, model} with the blob ids of the files that ran', () => {
    const { folder, env } = project();
    const r = spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'set', 'X-1', 'done'], { encoding: 'utf8', env });
    expect(r.status, r.stderr).toBe(0);
    const task = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0];
    expect(task.rules).toEqual({
      plugin: pluginVersion,
      mission: RS.shortId('the project mission copy\n'),
      agents: { 'reviewer-security': reviewerId, track: trackId },
      model: { 'reviewer-security': 'claude-sonnet-5', track: 'claude-opus-5-5' },
    });
    expect(JSON.stringify(task.rules)).not.toMatch(/the project mission copy/);
  });

  it('receiveRules and applyRules (the receive call site) stamp the task, and a later stamp keeps the track id', () => {
    const { env } = project();
    const code = `
      const t = await import(${JSON.stringify(pathToFileURL(path.join(ORCH, 'cli', 'tracks.mjs')).href)});
      const o = { id: 'X-1', started: new Date(Date.now() - 7200000).toISOString() };
      const first = t.receiveRules(o);
      t.applyRules(o, first);
      const atReceive = JSON.parse(JSON.stringify(o.rules));
      t.applyRules(o, { plugin: 'other', mission: 'ffffffffffff', agents: { track: '000000000000', extra: '123456789abc' }, model: {} }, { prefer: 'prev' });
      console.log(JSON.stringify({ atReceive, after: o.rules }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, cwd: ORCH });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').pop() as string);
    expect(out.atReceive).toEqual({
      plugin: pluginVersion,
      mission: RS.shortId('the project mission copy\n'),
      agents: { 'reviewer-security': reviewerId, track: trackId },
      model: { 'reviewer-security': 'claude-sonnet-5', track: 'claude-opus-5-5' },
    });
    expect(out.after.agents).toEqual({ extra: '123456789abc', 'reviewer-security': reviewerId, track: trackId });
    expect(out.after.plugin).toBe(pluginVersion);
  });
});
