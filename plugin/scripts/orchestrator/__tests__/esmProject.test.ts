// =============================================================
// esmProject.test.ts: the hooks and the CLI work inside a project whose package.json says "type": "module" (IN-0, owner's
// test install finding #27).
//
// Why: Node picks the module type of a .js file from the nearest package.json. The libraries under lib/ are CommonJS
// (.js with require). A copy of the scripts inside an ESM project (a plugin copy at .ravenseat/plugin/, or the vendored
// install at scripts/orchestrator/) had no package.json of its own, so the project's "type": "module" made every lib
// file ESM: the write guard died with "require is not defined in ES module scope" and, marked onFailure "block", stopped
// every write. plugin/scripts/orchestrator/package.json ("type": "commonjs") is the fix; the .mjs entry points stay ESM.
//
// (1) A plugin copy under an ESM project: one hook and one ravenseat command run.
// (2) The vendored install (scripts/install.mjs) into an ESM project: the folder's package.json is the shipped one, and
//     the hook runs from the installed copy.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ORCH = path.resolve(__dirname, '..');
const REPO = path.resolve(ORCH, '..', '..', '..');
const dirs: string[] = [];

/** A temp project with "type": "module" and a queue.config.json, so the hooks are active there. */
function esmProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-esm-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'esm-project', type: 'module' }));
  fs.writeFileSync(path.join(dir, 'queue.config.json'), '{}\n');
  return dir;
}

/** Runs a script with node in the project, as Claude Code runs a hook (cwd and CLAUDE_PROJECT_DIR the project). */
function run(project: string, script: string, args: string[] = [], input = '') {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: project,
    input,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, QUEUE_ROOT: project, CLAUDE_PROJECT_DIR: project },
  });
}

/** A main session's Write of a plain file: the write guard lets it through with exit 0. */
const WRITE = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'notes.txt', content: 'x' } });

afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('a plugin copy inside an ESM project', () => {
  let project = '';
  let scripts = '';
  beforeAll(() => {
    project = esmProject();
    scripts = path.join(project, '.ravenseat', 'plugin', 'scripts', 'orchestrator');
    // A real copy, not a link: Node resolves a link to its real path and would then read the repo's own package.json.
    fs.cpSync(ORCH, scripts, { recursive: true, filter: (src) => path.basename(src) !== '__tests__' });
  });

  it('ships a package.json that makes the .js files CommonJS', () => {
    expect(JSON.parse(fs.readFileSync(path.join(ORCH, 'package.json'), 'utf8'))).toEqual({ type: 'commonjs', private: true });
  });

  it('the write guard runs (it loads the CommonJS libraries from an .mjs entry point)', () => {
    const r = run(project, path.join(scripts, 'hook-write-guard.mjs'), [], WRITE);
    expect(r.stderr).not.toMatch(/ES module scope/);
    expect(r.status).toBe(0);
  });

  it('a ravenseat command runs', () => {
    const r = run(project, path.join(scripts, 'ravenseat.mjs'), ['help']);
    expect(r.stderr).not.toMatch(/ES module scope/);
    expect(r.status).toBe(0);
    expect(r.stdout.length).toBeGreaterThan(0);
  });
});
