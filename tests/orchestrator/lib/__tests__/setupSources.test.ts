// =============================================================
// setupSources.test.ts: lib/setupSources.js, the queue hook list and the local hook duplicates of a plugin install
// (B7-UPGRADE-HOOKS, audit 1.1).
//
// Locks: QUEUE_HOOKS lists every hook script plugin/hooks/hooks.json runs, under the same events; localHookDuplicates
// finds scripts/orchestrator/hook-*.mjs in the project's two settings files and the user's, and nothing else;
// stripLocalHooks keeps the project's own hooks. Fixture folders only, never the real home folder.
// =============================================================
import { describe, expect, it, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const SS = require('../../../../plugin/scripts/orchestrator/lib/setupSources.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const PLUGIN = path.join(__dirname, '..', '..', '..', '..', 'plugin');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
const tempDir = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
};
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
const q = (script: string) => ({ type: 'command', command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/scripts/orchestrator/${script}`] });

describe('QUEUE_HOOKS', () => {
  it('lists every hook in the plugin hooks file, under the events it runs on', () => {
    const shipped = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
    const want: Record<string, Set<string>> = {};
    for (const [event, groups] of Object.entries(shipped.hooks as Record<string, { hooks: { args: string[] }[] }[]>))
      for (const g of groups)
        for (const h of g.hooks) {
          const script = /(hook-[\w-]+\.mjs)/.exec(h.args.join(' '))?.[1] as string;
          (want[script] ??= new Set()).add(event);
        }
    const have: Record<string, string[]> = Object.fromEntries(SS.QUEUE_HOOKS.map((h: { file: string; events: string[] }) => [h.file, [...h.events].sort()]));
    expect(Object.keys(have).sort()).toEqual(Object.keys(want).sort());
    for (const [script, events] of Object.entries(want)) expect(have[script]).toEqual([...events].sort());
    // The plugin's own hooks file covers the full list.
    expect(SS.hooksCoverage(shipped).missing).toEqual([]);
  });

  // CI-A665DDA-SETUP-RV1 M1: the project settings template (setup --settings, install.mjs) runs the same hooks.
  type Hooks = Record<string, { hooks: { args?: string[] }[] }[]>;
  const notListed = (hooks: Hooks): string[] =>
    SS.QUEUE_HOOKS.flatMap((h: { file: string; events: string[] }) =>
      h.events
        .filter((e) => !(hooks[e] ?? []).some((g) => g.hooks.some((x) => (x.args ?? []).join(' ').endsWith(`/${h.file}`))))
        .map((e) => `${e} ${h.file}`),
    );

  it('settings.queue.json lists every queue hook under each of its events, SessionEnd after-compact too', () => {
    const template = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'settings.queue.json'), 'utf8')).hooks as Hooks;
    expect(notListed(template)).toEqual([]);
    // The check bites: without its SessionEnd entry the after-compact hook is named.
    const without = { ...template, SessionEnd: template.SessionEnd.filter((g) => !JSON.stringify(g).includes('hook-after-compact.mjs')) };
    expect(notListed(without)).toEqual(['SessionEnd hook-after-compact.mjs']);
  });
});

describe('localHookDuplicates', () => {
  it('finds the queue hooks in the project settings, the personal settings and the user settings', () => {
    const root = tempDir('ss-project-');
    const home = tempDir('ss-home-');
    const own = { type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/scripts/friction-open.mjs" --hook' };
    writeJson(path.join(root, '.claude', 'settings.json'), {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [q('hook-push-guard.mjs'), own] }],
        Stop: [{ hooks: [own] }],
      },
    });
    writeJson(path.join(root, '.claude', 'settings.local.json'), {
      hooks: { SubagentStop: [{ matcher: '*', hooks: [{ type: 'command', command: 'node scripts\\orchestrator\\hook-time.mjs' }] }] },
    });
    writeJson(path.join(home, '.claude', 'settings.json'), { hooks: { SessionEnd: [{ hooks: [q('hook-session-end.mjs')] }] } });
    const dups = SS.localHookDuplicates(root, home, {});
    expect(dups.map((d: { where: string; event: string; script: string; user: boolean }) => [d.where, d.event, d.script, d.user])).toEqual([
      ['.claude/settings.json', 'PreToolUse', 'hook-push-guard.mjs', false],
      ['.claude/settings.local.json', 'SubagentStop', 'hook-time.mjs', false],
      ['~/.claude/settings.json', 'SessionEnd', 'hook-session-end.mjs', true],
    ]);
    const w = SS.duplicateHooksWarning(root, home, 'ravenseat', {});
    expect(w.message).toContain('run twice');
    expect(w.message).toContain('.claude/settings.json PreToolUse hook-push-guard.mjs');
    expect(w.fix).toContain('ravenseat setup --settings');
    expect(w.fix).toContain('~/.claude/settings.json by hand');
  });

  it('nothing for missing, broken or clean files (no warning row)', () => {
    const root = tempDir('ss-clean-');
    const home = tempDir('ss-home-');
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{ broken');
    writeJson(path.join(root, '.claude', 'settings.local.json'), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node tools/hook-mine.mjs' }] }] } });
    expect(SS.localHookDuplicates(root, home, {})).toEqual([]);
    expect(SS.duplicateHooksWarning(root, home, 'ravenseat', {})).toBeNull();
  });

  it('the user file follows CLAUDE_CONFIG_DIR, and a byte order mark does not hide a file', () => {
    const root = tempDir('ss-bom-');
    const home = tempDir('ss-home-');
    const config = tempDir('ss-config-');
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), String.fromCharCode(0xfeff) + JSON.stringify({ hooks: { Stop: [{ hooks: [q('hook-time.mjs')] }] } }));
    writeJson(path.join(config, 'settings.json'), { hooks: { SessionEnd: [{ hooks: [q('hook-session-end.mjs')] }] } });
    const dups = SS.localHookDuplicates(root, home, { CLAUDE_CONFIG_DIR: config });
    expect(dups.map((d: { script: string }) => d.script)).toEqual(['hook-time.mjs', 'hook-session-end.mjs']);
    expect(dups[1].where).toBe(path.join(config, 'settings.json').split(path.sep).join('/'));
  });
});

describe('stripLocalHooks', () => {
  it('takes out only the queue hooks; the project`s own stay; an emptied group and event go', () => {
    const own = { type: 'command', command: 'node tools/my-hook.mjs' };
    const settings = {
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [q('hook-push-guard.mjs'), own] },
          { matcher: 'Read', hooks: [q('hook-read-guard.mjs')] },
        ],
        SessionEnd: [{ hooks: [q('hook-session-end.mjs')] }],
      },
      env: { A: '1' },
    };
    expect(SS.stripLocalHooks(settings)).toEqual([
      { event: 'PreToolUse', script: 'hook-push-guard.mjs' },
      { event: 'PreToolUse', script: 'hook-read-guard.mjs' },
      { event: 'SessionEnd', script: 'hook-session-end.mjs' },
    ]);
    expect(settings).toEqual({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [own] }] }, env: { A: '1' } });
    expect(SS.stripLocalHooks(settings)).toEqual([]);
  });
});
