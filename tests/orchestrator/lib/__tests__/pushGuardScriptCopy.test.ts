// FR-86: the track refusal of the orchestrator's internal scripts (make-mission and the like) reads the script, not
// only its name: a renamed copy, a new script in an orchestrator folder, or a script that imports one is refused too.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { assess, internalScriptCopy } from '../../../../plugin/scripts/orchestrator/lib/pushGuard';

const ORCH = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-copy-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const put = (rel: string, text: string) => {
  const f = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f.replace(/\\/g, '/');
};
const copyOf = (script: string, rel: string) => put(rel, fs.readFileSync(path.join(ORCH, `${script}.mjs`), 'utf8'));

const track = { baseBranch: 'main', agentType: 'track', branch: 'queue/A', cwd: tmp };
const verdict = (cmd: string, ctx: object = track) => assess(cmd, ctx);

describe('FR-86 internal script copies', () => {
  it('refuses a renamed copy of make-mission by its header, and names the way out', () => {
    const f = copyOf('make-mission', 'scratch/mm.mjs');
    const r = verdict(`node ${f} --common a --track b --head c`);
    expect(r?.decision).toBe('deny');
    expect(r?.rule).toBe('internal-script-copy');
    expect(r?.reason).toMatch(/make-mission\.mjs/);
    expect(r?.reason).toMatch(/orchestrator runs it/);
    expect(r?.reason).toMatch(/\nNext: /);
  });

  it('reads a relative path from the cwd, a .txt copy run by node, and a quoted path', () => {
    copyOf('make-mission', 'scratch/other.txt');
    expect(verdict('node scratch/mm.mjs --head x')?.rule).toBe('internal-script-copy');
    expect(verdict('node scratch/other.txt')?.rule).toBe('internal-script-copy');
    expect(verdict(`node "${tmp.replace(/\\/g, '/')}/scratch/mm.mjs"`)?.rule).toBe('internal-script-copy');
  });

  it('refuses a new script in an orchestrator folder (another worktree) by its path', () => {
    const f = put('wt/plugin/scripts/orchestrator/my-mission.mjs', 'console.log(1);\n');
    expect(verdict(`node ${f}`)?.rule).toBe('internal-script-copy');
  });

  it('refuses a script that imports an orchestrator script module', () => {
    const f = put('scratch/wrap.mjs', `import x from '${ORCH.replace(/\\/g, '/')}/missionText.js';\nconsole.log(x);\n`);
    expect(verdict(`node ${f}`)?.rule).toBe('internal-script-copy');
  });

  it('points a copy of an allowed script (gates) to the real command', () => {
    const f = copyOf('gates', 'scratch/g.mjs');
    const r = verdict(`node ${f} --precheck`);
    expect(r?.rule).toBe('internal-script-copy');
    expect(r?.reason).toMatch(/Next: `ravenseat gates/);
  });

  it('leaves plain scripts, syntax checks, missing files and the main session alone', () => {
    const plain = put('scratch/plain.mjs', '// a plain script\nimport x from "./lib/y.js";\nconsole.log(x);\n');
    const pkg = put('scratch/t.mjs', "import { a } from 'some-package/orchestrator';\n");
    const mm = copyOf('make-mission', 'scratch/mm2.mjs');
    expect(verdict(`node ${plain}`)).toBeNull();
    expect(verdict(`node ${pkg}`)).toBeNull();
    expect(verdict(`node --check ${mm}`)).toBeNull();
    expect(verdict(`node ${tmp.replace(/\\/g, '/')}/nope.mjs`)).toBeNull();
    expect(verdict(`node ${mm}`, { baseBranch: 'main', cwd: tmp })).toBeNull();
    expect(verdict(`node ${mm}`, { ...track, agentGuard: { enabled: true, queueRules: false } })).toBeNull();
    // Agents write and run their own scripts: a fresh script outside an orchestrator folder is never refused.
    expect(verdict('cp a.mjs scratch/fresh.mjs && node scratch/fresh.mjs')).toBeNull();
    const probe = put('scratch/probe.mjs', "import { a } from '../wt/plugin/scripts/orchestrator/lib/pushGuard.js';\n");
    expect(verdict(`node ${probe}`)).toBeNull();
  });

  // Fix round 1 (narrowed by the owner: little friction).
  it('M1: decides on the folder, so a copy into an orchestrator folder that does not exist yet is refused', () => {
    fs.mkdirSync(path.join(tmp, 'wt/plugin/scripts/orchestrator'), { recursive: true });
    const r = verdict('cp wt/plugin/scripts/orchestrator/make-mission.mjs wt/plugin/scripts/orchestrator/mm-new.mjs && node wt/plugin/scripts/orchestrator/mm-new.mjs --head x');
    expect(r?.rule).toBe('internal-script-copy');
  });

  it('M1: skips option values when picking the script (and a preload is a script too)', () => {
    copyOf('make-mission', 'scratch/pre.mjs');
    put('scratch/ok2.mjs', 'console.log(1);\n');
    expect(verdict('node --title x scratch/pre.mjs')?.rule).toBe('internal-script-copy');
    expect(verdict('node -r scratch/pre.mjs scratch/ok2.mjs')?.rule).toBe('internal-script-copy');
  });

  it('M2: a relative import that resolves into an orchestrator folder', () => {
    put('wt/plugin/scripts/orchestrator/make-mission.mjs', '// stand-in\n');
    const w = put('wt/plugin/scripts/orchestrator/lib/w.mjs', "import '../make-mission.mjs';\n");
    expect(verdict(`node ${w}`)?.rule).toBe('internal-script-copy');
  });

  it('internalScriptCopy names the script and why', () => {
    const mm = copyOf('make-mission', 'scratch/mm3.mjs');
    expect(internalScriptCopy(['node', mm], 0, tmp)).toMatchObject({ script: 'make-mission' });
    expect(internalScriptCopy(['echo', mm], 0, tmp)).toBeNull();
    expect(internalScriptCopy(['node', '$X'], 0, tmp)).toBeNull();
  });
});
