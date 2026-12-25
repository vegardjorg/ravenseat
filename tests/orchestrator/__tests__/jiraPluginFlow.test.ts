// =============================================================
// jiraPluginFlow.test.ts: the plugin `jira` end to end (PLUGIN-JIRA-1): the real script and the real command line against a
// temporary queue and repo, with a fake Jira loaded in front of the script only. The rules are in lib/__tests__/jiraPlugin.test.ts.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', 'plugin');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

describe('the Jira plugin with the real command line', () => {
  it('imports one issue as one proposal with auto-accept on, and the issue follows the task after Jira was down', () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-jira-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    copyRepo(repo);
    const extra = { proposals: { autoAccept: { enabled: true, classes: ['K'], maxEstimateMin: 600 } } };
    const { file: queueFile } = seedQueue(folder, { extra });
    fs.writeFileSync(path.join(folder, 'queue.config.json'), '{}');
    const dir = path.join(repo, '.ravenseat', 'hooks', 'jira');
    fs.cpSync(path.join(PLUGIN, 'docs', 'queue', 'hooks-examples', 'jira'), dir, { recursive: true });
    const world = path.join(folder, 'jira-world.json');
    const setWorld = (w: object) => fs.writeFileSync(world, JSON.stringify(w));
    const fake = path.join(folder, 'fake-jira.mjs');
    fs.writeFileSync(
      fake,
      [
        "import fs from 'node:fs';",
        `const file = ${JSON.stringify(world)};`,
        'globalThis.fetch = async (url, init) => {',
        "  const w = JSON.parse(fs.readFileSync(file, 'utf8'));",
        '  const reply = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status });',
        '  if (w.down) return reply(503, {});',
        "  const at = new URL(url).pathname.replace('/rest/api/3/', '');",
        "  const status = { statusCategory: { key: 'new' } };",
        "  if (at === 'mypermissions') return reply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, TRANSITION_ISSUES: { havePermission: true } } });",
        "  if (at === 'search/jql') return reply(200, { issues: [{ id: '10012', key: 'ENG-12', fields: { summary: 'Totals are wrong', labels: ['ravenseat-import'], status } }], isLast: true });",
        "  if (init.method === 'POST') {",
        '    fs.writeFileSync(file, JSON.stringify({ ...w, moves: [...(w.moves ?? []), [at, JSON.parse(init.body)]] }));',
        '    return reply(204);',
        '  }',
        "  if (at.endsWith('/transitions')) return reply(200, { transitions: [{ id: '21', to: { statusCategory: { key: 'indeterminate' } } }] });",
        '  return reply(200, { fields: { status } });',
        '};',
      ].join('\n'),
    );
    const childEnv = cleanGitEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      RAVENSEAT_PLUGIN: 'jira',
      RAVENSEAT_PLUGIN_DIR: dir,
      RAVENSEAT_CLI: path.join(PLUGIN, 'scripts', 'orchestrator', 'ravenseat.mjs'),
      JIRA_BASE_URL: 'https://acme.atlassian.net',
      JIRA_EMAIL: 'me@example.com',
      JIRA_API_TOKEN: 'fake-jira-token-1',
      JIRA_PROJECT: 'ENG',
      JIRA_LABEL: '',
    });
    const plugin = (events: object[]) => {
      const input = JSON.stringify({ schema: 'ravenseat.events.v1', plugin: 'jira', dropped: 0, events, poll: { cursor: null } });
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(fake).href, path.join(dir, 'index.mjs')], { encoding: 'utf8', cwd: repo, env: childEnv, input, windowsHide: true });
      return { code: r.status, error: r.stderr ?? '' };
    };
    type Task = Record<string, unknown> & { id: string; status: string };
    const tasks = () => JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks as Task[];

    setWorld({});
    for (let i = 0; i < 2; i++) {
      const r = plugin([]);
      expect(r.code, r.error).toBe(0);
    }
    expect(tasks().map((t) => [t.id, t.status, t.added_by, t.class])).toEqual([['JIRA-ENG-12', 'proposed', 'hook:jira', 'K']]);
    const seen = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', env: childEnv, windowsHide: true });
    expect(seen).toContain('.ravenseat/hooks/jira/index.mjs');
    expect(seen).not.toContain('.ravenseat/jira/');

    const [task] = tasks();
    seedQueue(folder, { extra, after: (q) => void (q.tasks = [{ ...task, status: 'running' }]) });
    setWorld({ down: true });
    const down = plugin([{ id: 'e1', name: 'task.status-changed', task: 'JIRA-ENG-12', data: { from: 'proposed', to: 'running' } }]);
    expect(down.code, down.error).toBe(0);
    setWorld({});
    const back = plugin([]);
    expect(back.code, back.error).toBe(0);
    expect(JSON.parse(fs.readFileSync(world, 'utf8')).moves).toEqual([['issue/10012/transitions', { transition: { id: '21' } }]]);
    expect(tasks()).toHaveLength(1);
  });
});
