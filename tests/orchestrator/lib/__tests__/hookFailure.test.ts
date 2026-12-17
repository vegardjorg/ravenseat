// =============================================================
// hookFailure.test.ts: C2 (Code Mode candidates, owner 23.11). The push guard and the write guard fail CLOSED when the
// hook process itself fails: `"onFailure": "block"` on their PreToolUse command hooks (Claude Code v2.1.295+; since
// v2.1.329 a call from Code Mode runs by default after a hook failure, https://code.claude.com/docs/en/code-mode).
// HOOK-FAILCLOSED-1 (c): the read guard (its privatePaths deny) blocks too. The measurement hooks keep no onFailure. guards.onHookFailure (block | allow, default block) picks
// the value; allow writes the documented "continue".
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HF = require('../../../../plugin/scripts/orchestrator/lib/hookFailure.js');
const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(PLUGIN, f), 'utf8'));

/** script name -> onFailure (undefined when unset), over every event. */
function onFailureByScript(hooks: Record<string, any[]>) {
  const out: Record<string, string | undefined> = {};
  for (const groups of Object.values(hooks ?? {}))
    for (const g of groups ?? [])
      for (const h of g.hooks ?? []) {
        const s = HF.scriptOf(h);
        if (s) out[s] = h.onFailure;
      }
  return out;
}

describe('the shipped hook files', () => {
  it.each(['hooks/hooks.json', 'settings.queue.json'])('%s: push, write and read guard block on failure, nothing else sets it', (f) => {
    const by = onFailureByScript(readJson(f).hooks);
    expect(by['hook-push-guard.mjs']).toBe('block');
    expect(by['hook-write-guard.mjs']).toBe('block');
    expect(by['hook-read-guard.mjs']).toBe('block');
    expect([...HF.GUARD_SCRIPTS].sort()).toEqual(['hook-push-guard.mjs', 'hook-read-guard.mjs', 'hook-write-guard.mjs']);
    for (const [script, v] of Object.entries(by)) if (!HF.GUARD_SCRIPTS.includes(script)) expect(v, script).toBeUndefined();
  });
});

describe('the setting', () => {
  it('defaults to block, and anything but allow reads as block', () => {
    expect(HF.settingOf({})).toBe('block');
    expect(HF.settingOf({ guards: { onHookFailure: 'allow' } })).toBe('allow');
    expect(HF.settingOf({ guards: { onHookFailure: 'continue' } })).toBe('block');
    expect(HF.settingOf(null)).toBe('block');
  });

  it('maps block to "block" and allow to the documented "continue"', () => {
    expect(HF.onFailureFor('block')).toBe('block');
    expect(HF.onFailureFor('allow')).toBe('continue');
  });
});

describe('applyOnFailure (the vendored install, setup writes it)', () => {
  const hooks = () => ({
    PreToolUse: [
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/scripts/orchestrator/hook-push-guard.mjs'] }] },
      { matcher: 'Read', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/scripts/orchestrator/hook-read-guard.mjs'] }] },
      { matcher: 'Write', hooks: [{ type: 'command', command: 'node scripts/orchestrator/hook-write-guard.mjs', onFailure: 'continue' }] },
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-own-hook.sh' }] },
    ],
  });

  it('block: sets "block" on the three guards only and names what changed', () => {
    const h = hooks();
    expect(HF.applyOnFailure(h, 'block')).toEqual(['hook-push-guard.mjs', 'hook-read-guard.mjs', 'hook-write-guard.mjs']);
    const by = onFailureByScript(h);
    expect(by).toEqual({ 'hook-push-guard.mjs': 'block', 'hook-read-guard.mjs': 'block', 'hook-write-guard.mjs': 'block' });
    expect(h.PreToolUse[3].hooks[0]).toEqual({ type: 'command', command: 'my-own-hook.sh' });
    expect(HF.applyOnFailure(h, 'block')).toEqual([]);
  });

  it('allow: "continue" on the push and write guard, the read guard stays "block" (SEC-EASE-3A)', () => {
    const h = hooks();
    expect(HF.applyOnFailure(h, 'allow')).toEqual(['hook-push-guard.mjs', 'hook-read-guard.mjs (block)']);
    expect(onFailureByScript(h)['hook-push-guard.mjs']).toBe('continue');
    expect(onFailureByScript(h)['hook-read-guard.mjs']).toBe('block');
    expect(onFailureByScript(h)['hook-write-guard.mjs']).toBe('continue');
    expect(HF.applyOnFailure(h, 'allow')).toEqual([]);
  });

  it('mismatches names a guard whose onFailure differs from what the setting gives it, or is missing', () => {
    expect(HF.mismatches(hooks(), 'block')).toEqual(['hook-push-guard.mjs', 'hook-read-guard.mjs', 'hook-write-guard.mjs']);
    expect(HF.mismatches(readJson('hooks/hooks.json').hooks, 'block')).toEqual([]);
    expect(HF.mismatches(readJson('hooks/hooks.json').hooks, 'allow')).toEqual(['hook-push-guard.mjs', 'hook-write-guard.mjs']);
  });
});

describe('the doctor line', () => {
  const plugin = readJson('hooks/hooks.json').hooks;
  it('nothing when the hooks match the setting', () => {
    expect(HF.doctorLine({ hooks: plugin, setting: 'block', mode: 'plugin' })).toBeNull();
  });
  it('a vendored install whose guards do not match: WARN with the fix', () => {
    const l = HF.doctorLine({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node', args: ['x/scripts/orchestrator/hook-push-guard.mjs'] }] }] }, setting: 'block', mode: 'vendored' });
    expect(l.status).toBe('WARN');
    expect(l.message).toContain('hook-push-guard.mjs');
    expect(l.fix).toMatch(/install\.mjs/);
  });
  it('a plugin install with allow: INFO, the plugin file stays at block', () => {
    const l = HF.doctorLine({ hooks: plugin, setting: 'allow', mode: 'plugin' });
    expect(l.status).toBe('INFO');
    expect(l.message).toMatch(/plugin/);
  });
});

describe('the failure text (IN-0)', () => {
  it('names Ravenseat and the guard, gives the first line of the cause and the way past (vendored)', () => {
    const t = HF.failureText({ script: 'hook-write-guard.mjs', cause: new Error('boom\n    at x.js:1'), mode: 'vendored' });
    expect(t).toMatch(/^Ravenseat's write guard \(hook-write-guard\.mjs\) failed: boom\. /);
    expect(t).not.toMatch(/at x\.js/);
    expect(t).toContain('node scripts/orchestrator/ravenseat.mjs doctor');
    expect(t).toContain('guards.onHookFailure to "allow" in queue.config.json');
  });

  it('in a plugin install the way past is disabling the plugin (the setting cannot change its hooks)', () => {
    const t = HF.failureText({ script: 'hook-push-guard.mjs', cause: 'gone', mode: 'plugin' });
    expect(t).toMatch(/^Ravenseat's push guard \(hook-push-guard\.mjs\) failed: gone\. /);
    expect(t).toContain('`ravenseat doctor`');
    expect(t).toMatch(/disable the Ravenseat plugin/);
    expect(t).not.toMatch(/onHookFailure to "allow"/);
  });

  it('stays short: one line, a long cause cut', () => {
    const t = HF.failureText({ script: 'hook-write-guard.mjs', cause: 'x'.repeat(1000), mode: 'vendored' });
    expect(t).not.toContain('\n');
    expect(t.length).toBeLessThan(450);
  });
});

describe('the write guard prints the failure text when it cannot load (IN-0)', () => {
  const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  /** A copy of the scripts at <tmp>/plugin/scripts/orchestrator (with .claude-plugin when plugin). */
  function copy({ plugin, esm }: { plugin: boolean; esm: boolean }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-hookfail-'));
    dirs.push(root);
    const scripts = path.join(root, 'plugin', 'scripts', 'orchestrator');
    fs.cpSync(ORCH, scripts, { recursive: true, filter: (src) => !['__tests__', 'queue-board'].includes(path.basename(src)) });
    if (plugin) {
      fs.mkdirSync(path.join(root, 'plugin', '.claude-plugin'));
      fs.writeFileSync(path.join(root, 'plugin', '.claude-plugin', 'plugin.json'), '{"name":"ravenseat"}');
    }
    if (esm) {
      // The finding #27 case: an ESM project around a copy without its own package.json, so no lib file loads.
      fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
      fs.rmSync(path.join(scripts, 'package.json'));
    }
    return { root, scripts };
  }

  const runHook = (root: string, scripts: string) =>
    spawnSync(process.execPath, [path.join(scripts, 'hook-write-guard.mjs')], {
      cwd: root,
      input: JSON.stringify({ tool_input: { file_path: 'a.txt' } }),
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, QUEUE_ROOT: root },
    });

  it('a library that throws: the text from failureText on stderr, exit 1 (the block or allow choice stays Claude Code\'s)', () => {
    const { root, scripts } = copy({ plugin: false, esm: false });
    fs.writeFileSync(path.join(scripts, 'lib', 'projectRoot.js'), "throw new Error('broken on purpose');\n");
    const r = runHook(root, scripts);
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe(HF.failureText({ script: 'hook-write-guard.mjs', cause: 'broken on purpose', mode: 'vendored' }));
  });

  it('a plugin copy names the plugin way past', () => {
    const { root, scripts } = copy({ plugin: true, esm: false });
    fs.writeFileSync(path.join(scripts, 'lib', 'projectRoot.js'), "throw new Error('broken on purpose');\n");
    const r = runHook(root, scripts);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('disable the Ravenseat plugin');
  });

  it('when hookFailure.js cannot load either (an ESM project), a short Ravenseat line still names the guard and doctor', () => {
    const { root, scripts } = copy({ plugin: false, esm: true });
    const r = runHook(root, scripts);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^Ravenseat's write guard \(hook-write-guard\.mjs\) failed: /);
    expect(r.stderr).toMatch(/ES module scope/);
    expect(r.stderr).toContain('doctor');
    expect(r.stderr).toContain('guards.onHookFailure');
  });
});
