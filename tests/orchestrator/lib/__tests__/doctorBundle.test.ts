// DX-2: `ravenseat doctor --bundle` (cli/doctorBundle.mjs). One redacted diagnostics JSON the owner attaches to a GitHub
// issue: versions, doctor rows, the config with keys, credential URLs, e-mails and home paths masked, task counts per
// status, the last time-log rows as counts and durations, hook latencies. Never a task title, mission, prompt or file
// content. Pure logic plus one write into a temp folder: no process starts.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DB = await import('../../../../plugin/scripts/orchestrator/cli/doctorBundle.mjs');

const HOME = process.platform === 'win32' ? 'C:\\Users\\fake-person' : '/home/fake-person';
const FAKE_KEY = `ghp_${'A1b2C3d4E5'.repeat(4)}`; // fake-: a provider format the secret patterns know
const TITLE = 'Rework the fake-billing export page';
const MISSION = 'Secret plan: rebuild the fake-billing export with streaming rows';

function input() {
  return {
    home: HOME,
    versions: { plugin: '0.31.0', node: 'v22.0.0', git: 'git version 2.47.0', os: 'win32 10.0 x64', claudeCode: '2.1.0' },
    checks: [
      { name: 'config', status: 'OK', message: `queue.config.json in ${HOME}${path.sep}proj` },
      { name: 'queue', status: 'WARN', message: `task X-1 "${TITLE}" waits`, fix: 'mail fake-owner@example.org' },
    ],
    config: {
      baseBranch: 'main',
      notify: { webhook: 'https://fake-user:fake-pass-123@hooks.example.com/x', email: 'fake-owner@example.org' },
      deploy: { token: FAKE_KEY, apiKey: 'fake-abcdefghijklmnopqrstuvwxyz0123' },
      tracks: { scratchpad: `${HOME}${path.sep}scratch` },
      gates: { quick: ['npm run lint'] },
    },
    queue: {
      tasks: [
        { id: 'X-1', title: TITLE, status: 'queued', mission: MISSION, owned_files: ['src/billing/export.ts'] },
        { id: 'X-2', title: 'Another fake title here', status: 'done', mission: 'text' },
        { id: 'X-3', title: 'Third fake title', status: 'done' },
      ],
    },
    timeRows: [
      { time: '2026-12-18T00:00:00Z', event: 'start', track: 'X-1', agent_id: 'a1', agent_type: 'ravenseat:track', prompt: MISSION },
      {
        time: '2026-12-18T00:10:00Z', event: 'done', track: 'X-1', agent_id: 'a1', agent_type: 'ravenseat:track', duration_s: 600, active_s: 420,
        model: 'claude-opus-5-5', toolCall: 40, modelTurns: 55, cc_version: '2.1.0', remark: TITLE, tools: { Read: { calls: 9, errors: 0 } },
      },
    ],
    hookRows: [
      { time: 't', event: 'task.merged', hook: 'notify', result: 'ok', exit: 0, ms: 120, note: `"${TITLE}"` },
      { time: 't', event: 'task.merged', hook: 'notify', result: 'crashed', exit: 1, ms: 80, stderr: `${HOME}/x.js` },
    ],
    now: new Date('2026-12-18T12:00:00Z'),
  };
}

describe('doctor --bundle masks the config (acceptance 1)', () => {
  it('a fake key, an e-mail, a credential URL and a home path come out masked', () => {
    const { bundle } = DB.buildBundle(input());
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain('fake-abcdefghijklmnopqrstuvwxyz0123');
    expect(text).not.toContain('fake-owner@example.org');
    expect(text).not.toContain('fake-pass-123');
    expect(text).not.toContain('fake-person');
    expect(bundle.config.deploy.token).toMatch(/^<masked/);
    expect(bundle.config.notify.email).toBe('<email>');
    expect(bundle.config.tracks.scratchpad.startsWith('<home>')).toBe(true);
    expect(bundle.config.baseBranch).toBe('main');
    expect(bundle.config.gates.quick).toEqual(['npm run lint']);
  });

  it('masks a home folder outside the usual places (only the real home rule can), in either slash style and any case', () => {
    const win = DB.scrubber({ home: 'D:\\dev\\me' });
    expect(win('D:\\dev\\me\\proj')).toBe('<home>\\proj');
    expect(win('d:/DEV/me/proj')).toBe('<home>/proj');
    expect(win('at D:\\dev\\me')).toBe('at <home>');
    expect(win('D:\\dev\\meow\\x')).toBe('D:\\dev\\meow\\x');
    const nix = DB.scrubber({ home: '/var/lib/me' });
    expect(nix('/var/lib/me/proj')).toBe('<home>/proj');
    expect(nix('\\var\\LIB\\me\\proj')).toBe('<home>\\proj');
    expect(nix('"/var/lib/me"')).toBe('"<home>"');
    expect(nix('/var/lib/meow')).toBe('/var/lib/meow');
    expect(nix('/var/lib/me-2/x')).toBe('/var/lib/me-2/x');
    // punctuation right after the home still masks (KS-S44 r2), in both slash styles
    for (const end of [';', ':', '.', ')', ',']) {
      expect(nix(`cannot read /var/lib/me${end}`)).toBe(`cannot read <home>${end}`);
      expect(nix(`(\\var\\lib\\me${end}`)).toBe(`(<home>${end}`);
      expect(win(`at D:\\dev\\me${end}`)).toBe(`at <home>${end}`);
      expect(win(`at d:/dev/me${end}`)).toBe(`at <home>${end}`);
    }
    const i = input();
    i.home = 'D:\\dev\\me';
    i.config.tracks.scratchpad = 'd:/dev/ME/scratch';
    expect(DB.buildBundle(i).bundle.config.tracks.scratchpad).toBe('<home>/scratch');
  });

  it('the secret pass names each masked field in one line, never the value', () => {
    const { lines } = DB.buildBundle(input());
    expect(lines.some((l: string) => /config\.deploy\.token/.test(l))).toBe(true);
    expect(lines.join('\n')).not.toContain(FAKE_KEY);
  });

  it('writes one JSON file in the data folder and prints its path and size', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx2-'));
    tmp.push(dir);
    const { bundle } = DB.buildBundle(input());
    const out = DB.writeBundle(bundle, { folder: dir, now: new Date('2026-12-18T12:00:00Z') });
    const files = fs.readdirSync(dir);
    expect(files).toEqual(['diagnostics-2026-12-18.json']);
    expect(out.file).toBe(path.join(dir, 'diagnostics-2026-12-18.json'));
    expect(out.lines[0]).toBe(out.file);
    expect(out.lines[1]).toMatch(/\d+(\.\d)? KB/);
    expect(out.lines.join('\n')).toContain('Claude: do not post this for the owner.');
    expect(JSON.parse(fs.readFileSync(out.file, 'utf8')).kind).toBe('ravenseat-diagnostics');
  });

  it('--out names the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx2-'));
    tmp.push(dir);
    const out = DB.writeBundle({ kind: 'ravenseat-diagnostics' }, { folder: dir, out: path.join(dir, 'sub', 'd.json'), now: new Date() });
    expect(out.file).toBe(path.join(dir, 'sub', 'd.json'));
    expect(fs.existsSync(out.file)).toBe(true);
  });
});

describe('the bundle holds no task text (acceptance 2)', () => {
  it('no task title, mission, prompt or file name, also where a doctor row, a time-log row or a hook row named one', () => {
    const { bundle } = DB.buildBundle(input());
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(TITLE);
    expect(text).not.toContain('fake-billing');
    expect(text).not.toContain(MISSION);
    expect(text).not.toContain('Another fake title here');
    expect(text).not.toContain('src/billing/export.ts');
    expect(text).not.toContain('"X-1"');
  });

  it('keeps the counts: tasks per status, time-log rows as kind, duration, exit and model, hook latencies', () => {
    const { bundle } = DB.buildBundle(input());
    expect(bundle.tasks).toEqual({ total: 3, byStatus: { queued: 1, done: 2 } });
    expect(bundle.timeLog.rows).toEqual([
      { kind: 'track', event: 'start', duration_s: null, active_s: null, exit: 'start', model: null, calls: null, turns: null },
      { kind: 'track', event: 'done', duration_s: 600, active_s: 420, exit: 'done', model: 'claude-opus-5-5', calls: 40, turns: 55 },
    ]);
    expect(bundle.hooks).toEqual([{ hook: 'notify', event: 'task.merged', runs: 2, failed: 1, avgMs: 100, maxMs: 120 }]);
    expect(bundle.versions.claudeCode).toBe('2.1.0');
  });

  // JIRA-LINES-REST-1: one look of a plugin writes a row per line, all with the same time.
  describe('one look of a plugin is one run', () => {
    const row = (time: string | undefined, more = {}) => ({ ...(time ? { time } : {}), event: 'events', hook: 'jira', result: 'crashed', exit: 1, ms: 200, ...more });
    const hooksOf = (hookRows: object[]) => DB.buildBundle({ home: HOME, hookRows }).bundle.hooks;
    const T1 = '2026-12-25T07:00:00.000Z';
    const T2 = '2026-12-25T07:05:00.000Z';

    it('a look that wrote 40 rows is counted as one failed run', () => {
      const rows = Array.from({ length: 40 }, (_, k) => row(T1, { stderr: `jira: line ${k}` }));
      expect(hooksOf(rows)).toEqual([{ hook: 'jira', event: 'events', runs: 1, failed: 1, avgMs: 200, maxMs: 200 }]);
    });

    it('two looks at different times are counted as two runs, and the average is per run', () => {
      expect(hooksOf([row(T1), row(T1), row(T1), row(T2, { ms: 400 })])).toEqual([{ hook: 'jira', event: 'events', runs: 2, failed: 2, avgMs: 300, maxMs: 400 }]);
    });

    it('two hooks at the same time are a run each', () => {
      expect(hooksOf([row(T1), row(T1, { hook: 'linear' })]).map((h: { runs: number }) => h.runs)).toEqual([1, 1]);
    });

    it('a row without a time, or with one that is no date, is a run of its own', () => {
      expect(hooksOf([row(undefined), row(undefined), row('t'), row('t')])[0]).toMatchObject({ runs: 4, failed: 4 });
    });
  });

  it('keeps only the last 50 time-log rows', () => {
    const i = input();
    i.timeRows = Array.from({ length: 80 }, (_, k) => ({ event: 'done', agent_type: 'reviewer', duration_s: k }));
    const { bundle } = DB.buildBundle(i);
    expect(bundle.timeLog.rows).toHaveLength(50);
    expect(bundle.timeLog.rows[0].duration_s).toBe(30);
    expect(bundle.timeLog.total).toBe(80);
  });
});

// cicd-RV94 (KS-S44 review rest): the paths the first tests left out.
describe('doctor --bundle edge paths', () => {
  it('an empty input still makes a bundle: no config, no tasks, no time log, no hooks', () => {
    const { bundle, lines } = DB.buildBundle({ home: HOME, now: new Date('2026-12-18T12:00:00Z') });
    expect(bundle.kind).toBe('ravenseat-diagnostics');
    expect(bundle.config).toEqual({ error: 'no queue.config.json' });
    expect(bundle.tasks).toEqual({ total: 0, byStatus: {} });
    expect(bundle.timeLog).toEqual({ total: 0, rows: [] });
    expect(bundle.hooks).toBeNull();
    expect(bundle.doctor).toEqual([]);
    expect(bundle.versions).toEqual({ claudeCode: null });
    expect(bundle.masked).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('a config that does not parse is named by its error, not left out', () => {
    const { bundle } = DB.buildBundle({ home: HOME, config: null, configError: 'queue.config.json does not parse' });
    expect(bundle.config).toEqual({ error: 'queue.config.json does not parse' });
  });

  it('a killed agent row shows exit killed', () => {
    const { bundle } = DB.buildBundle({ home: HOME, timeRows: [{ event: 'done', agent_type: 'track', killed: true, duration_s: 5 }] });
    expect(bundle.timeLog.rows[0]).toMatchObject({ kind: 'track', event: 'done', exit: 'killed', duration_s: 5 });
  });

  it('task texts of 8 characters or more are cut out; shorter ones stay (they would cut ordinary words)', () => {
    const scrub = DB.scrubber({ texts: ['Abcdefg', 'Abcdefgh'] });
    expect(scrub('x Abcdefgh y')).toBe('x <task text> y');
    expect(scrub('x Abcdefg y')).toBe('x Abcdefg y');
    expect(scrub('a Abcdefg-only line')).toBe('a Abcdefg-only line');
  });

  // BOARD-GATE-LANES-2 (review 18.12 #2): a leaf in an array was judged under the key `apiKeys[0]`, which the generic
  // name rule does not read, so a secret in a list of keys went out unmasked. The index is stripped before the rule.
  it('a secret inside an array (also nested) is masked and named by its field', () => {
    const i = input();
    const inArray = 'fake-abcdefghijklmnopqrstuvwxyz0123';
    const nested = 'fake-zyxwvutsrqponmlkjihgfedcba9876';
    i.config = { apiKeys: [inArray], deploy: { tokens: [['ok', nested]] }, gates: { quick: ['npm run lint'] } } as Record<string, unknown> as typeof i.config;
    const { bundle, lines } = DB.buildBundle(i);
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(inArray);
    expect(text).not.toContain(nested);
    const cfg = bundle.config as { apiKeys: string[]; deploy: { tokens: string[][] }; gates: { quick: string[] } };
    expect(cfg.apiKeys[0]).toMatch(/^<masked/);
    expect(cfg.deploy.tokens[0][1]).toMatch(/^<masked/);
    expect(cfg.deploy.tokens[0][0]).toBe('ok');
    expect(cfg.gates.quick).toEqual(['npm run lint']);
    expect(lines.some((l: string) => l.includes('config.apiKeys[0]'))).toBe(true);
  });

  it('the secret pass leaves ordinary values alone, also under key names that hold token or key', () => {
    const i = input();
    i.config = {
      tokenBudget: 'high',
      tokens: { maxPerTrack: 300000, warnAt: '250k' },
      keyFile: 'board.key',
      apiKeyEnv: 'ANTHROPIC_API_KEY',
      secretScan: { testPrefix: 'fake-' },
      gates: { quick: ['npm run lint'] },
    } as Record<string, unknown> as typeof i.config;
    const { bundle, lines } = DB.buildBundle(i);
    expect(bundle.config).toEqual(i.config);
    expect(lines).toEqual([]);
    expect(bundle.masked).toEqual([]);
  });
});

const tmp: string[] = [];
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
