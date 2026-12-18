// =============================================================
// queueBoardSetupFresh.test.ts: the board's Setup data reads the migration setting fresh (FIX-GCM-PROMPT-1).
// setupData(ctx) is built with the start config (no migration folder); queue.config.json then turns the migration flow
// on, and the next setup() shows it without a board restart. QUEUE_CONFIG points lib/queueConfig.js at a temp file.
// Pure: no git, no process (temporary folders only).
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = () => import(path.join(ORCH, 'queue-board', 'data', 'setup.mjs'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-setup-fresh-'));
const CONFIG_FILE = path.join(tmp, 'queue.config.json');
const before = process.env.QUEUE_CONFIG;
afterEach(() => {
  if (before === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = before;
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ctx = {
  CONFIG: Object.freeze({ migrations: { folder: null } }),
  MAIN_TREE: tmp,
  BASE: 'main',
  HERE: ORCH,
  REAL: { GIT_ROOT: tmp, FOLDER: tmp },
  GIT_ROOT: tmp,
  CURSOR: path.join(tmp, 'cursor.json'),
  FOLDER: tmp,
  demoOn: false,
};

describe('setupData().setup() migrations read fresh (FIX-GCM-PROMPT-1)', () => {
  it('shows a migration folder set in the config after the board started', async () => {
    const { setupData } = await load();
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({}));
    process.env.QUEUE_CONFIG = CONFIG_FILE;
    const data = setupData(ctx);
    expect(data.setup({ tasks: [] }, { models: [] }).migrations).toBeNull();

    fs.mkdirSync(path.join(tmp, 'db', 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'db', 'migrations', '0007_add.sql'), '');
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ migrations: { folder: 'db/migrations' } }));
    const after = data.setup({ tasks: [] }, { models: [] }).migrations;
    expect(after).toMatchObject({ folder: 'db/migrations', error: null });
    expect(after.highest).not.toBeNull();
  });

  it('a config file that does not parse keeps the start config', async () => {
    const { setupData } = await load();
    fs.writeFileSync(CONFIG_FILE, '{ not json');
    process.env.QUEUE_CONFIG = CONFIG_FILE;
    const started = { ...ctx, CONFIG: Object.freeze({ migrations: { folder: 'db/migrations' } }) };
    expect(setupData(started).setup({ tasks: [] }, { models: [] }).migrations).toMatchObject({ folder: 'db/migrations' });
  });
});
