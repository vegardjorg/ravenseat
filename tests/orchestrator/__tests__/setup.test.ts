// =============================================================
// setup.test.ts: setup.mjs merges settings.queue.json into a project's .claude/settings.json.
//
// The hooks in settings.queue.json are the vendored install's copy of plugin/hooks/hooks.json. The test proves that a
// project set up before a hook was added gets the new hook next to the old ones (never twice), and that the two hook
// files list the same scripts.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { basename, delimiter, dirname, join } from 'path';
// @ts-expect-error: plain ESM script without types
import { clientSetup, copyPairs, denyRecordFile, fillConfigFromProject, fillExampleFields, gitPrechecks, gitWouldCommit, mergeSettings, PLUGIN_ROOT, PLUGIN_SOURCE_NOTE, recordSetupVersion, refreshCopies, refreshStatusLine, removeLocalHookDuplicates, removeRetiredHooks, RETIRED_HOOKS, settingsChoice, setupProject, setupRecordFile, syncPermissions } from '../../../plugin/scripts/orchestrator/setup.mjs';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { cleanEnv, cleanEnvNoGit } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';
import * as AW from '../../../plugin/scripts/orchestrator/lib/awayMode';
import * as PB from '../../../plugin/scripts/orchestrator/lib/pushBatch';

type Hook = { type?: string; command: string; args?: string[]; timeout?: number };
type Settings = { hooks: Record<string, { matcher?: string; hooks: Hook[] }[]> } & Record<string, unknown>;

/** The command line of a hook: shell form has it all in `command`, exec form has the script in `args`. */
const line = (h: Hook) => [h.command, ...(h.args ?? [])].join(' ');

/** The hook scripts per event in a settings or hooks.json file. */
function scriptsPerEvent(s: Settings) {
  const out: Record<string, string[]> = {};
  for (const [event, groups] of Object.entries(s.hooks ?? {}))
    out[event] = groups.flatMap((g) => g.hooks.map((h) => /(hook-[\w-]+\.mjs)/.exec(line(h))?.[1] ?? line(h))).sort();
  return out;
}

describe('setup.mjs mergeSettings', () => {
  let target: string;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-'));
  });
  afterEach(() => rmSync(target, { recursive: true, force: true }));

  it('hooks.json and settings.queue.json list the same hook scripts per event', () => {
    const plugin = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'));
    const vendored = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'settings.queue.json'), 'utf8'));
    expect(scriptsPerEvent(vendored)).toEqual(scriptsPerEvent(plugin));
    expect(scriptsPerEvent(plugin).SubagentStop).toEqual(['hook-time.mjs', 'hook-track-end.mjs']);
  });

  it('every node hook in both files is exec form (command node, the script in args, no shell)', () => {
    const files: [string, string][] = [
      [join(PLUGIN_ROOT, 'hooks', 'hooks.json'), '${CLAUDE_PLUGIN_ROOT}/scripts/orchestrator/'],
      [join(PLUGIN_ROOT, 'settings.queue.json'), '${CLAUDE_PROJECT_DIR}/scripts/orchestrator/'],
    ];
    for (const [file, prefix] of files) {
      const s: Settings = JSON.parse(readFileSync(file, 'utf8'));
      const hooks = Object.values(s.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks));
      expect(hooks.length).toBeGreaterThan(0);
      for (const h of hooks) {
        expect(h.command).toBe('node');
        expect(h.args).toHaveLength(1);
        const arg = h.args?.[0] ?? '';
        expect(arg.startsWith(prefix)).toBe(true);
        expect(arg.slice(prefix.length)).toMatch(/^hook-[\w-]+\.mjs$/);
        expect(typeof h.timeout).toBe('number');
      }
    }
  });

  // C2 (guards.onHookFailure, lib/hookFailure.js): the vendored install writes the push and write guard's onFailure from
  // the project's setting, on a new install and on an older one whose guard hooks have none. HOOK-FAILCLOSED-1 (c): the
  // read guard too, and an older read guard's 10 s timeout goes to 30 s.
  // SEC-EASE-3A: the read guard always gets "block", whatever the setting.
  it.each([
    [undefined, 'continue'],
    ['block', 'block'],
    ['allow', 'continue'],
  ])('guards.onHookFailure %s writes onFailure "%s" on the push and write guard, "block" on the read guard', (setting, want) => {
    if (setting) writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ guards: { onHookFailure: setting } }));
    mkdirSync(join(target, '.claude'));
    const file = join(target, '.claude', 'settings.json');
    // An older install: the push guard is there without onFailure.
    writeFileSync(
      file,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: 'Bash|PowerShell|Monitor', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/scripts/orchestrator/hook-push-guard.mjs'], timeout: 10 }] },
            { matcher: 'Read', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/scripts/orchestrator/hook-read-guard.mjs'], timeout: 10 }] },
          ],
        },
      }),
    );
    const notes = mergeSettings(target, { hooks: true }).join('\n');
    expect(notes).toContain(`onFailure ${want}: hook-push-guard.mjs, hook-read-guard.mjs${want === 'block' ? '' : ' (block)'}`);
    const after: Settings = JSON.parse(readFileSync(file, 'utf8'));
    const by: Record<string, unknown> = {};
    for (const g of after.hooks.PreToolUse)
      for (const h of g.hooks) by[/(hook-[\w-]+\.mjs)/.exec(line(h))?.[1] ?? line(h)] = (h as Hook & { onFailure?: string }).onFailure;
    expect(by['hook-push-guard.mjs']).toBe(want);
    expect(by['hook-write-guard.mjs']).toBe(want);
    expect(by['hook-read-guard.mjs']).toBe('block');
    const readGuard = after.hooks.PreToolUse.flatMap((g) => g.hooks).find((h) => line(h).includes('hook-read-guard.mjs'));
    expect(readGuard?.timeout).toBe(30);
    // A second run changes nothing.
    const before = readFileSync(file, 'utf8');
    expect(mergeSettings(target, { hooks: true }).join('\n')).not.toContain('onFailure');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('shell-form queue hooks of an older install are rewritten to exec form, never added twice', () => {
    mkdirSync(join(target, '.claude'));
    const file = join(target, '.claude', 'settings.json');
    const own = { type: 'command', command: 'node tools/my-hook.mjs', timeout: 5 };
    writeFileSync(
      file,
      JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: 'node "$CLAUDE_PROJECT_DIR/scripts/orchestrator/hook-track-context.mjs"',
                  timeout: 10,
                },
                own,
              ],
            },
          ],
          SubagentStop: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'node scripts/orchestrator/hook-time.mjs', timeout: 30 }],
            },
          ],
        },
      }),
    );
    const notes = mergeSettings(target, { hooks: true }).join('\n');
    expect(notes).toContain('hook made exec form: hook-track-context.mjs');
    expect(notes).toContain('hook made exec form: hook-time.mjs');
    const after: Settings = JSON.parse(readFileSync(file, 'utf8'));
    expect(after.hooks.PostToolUse[0].hooks[0]).toEqual({
      type: 'command',
      command: 'node',
      args: ['${CLAUDE_PROJECT_DIR}/scripts/orchestrator/hook-track-context.mjs'],
      timeout: 10,
    });
    // The project's own hook is left as it is, and hook-track-context.mjs is not added a second time.
    expect(after.hooks.PostToolUse[0].hooks[1]).toEqual(own);
    // Only one group carries hook-track-context.mjs (CLEAR-WINDOW-1 adds its own git push group next to it).
    expect(after.hooks.PostToolUse.filter((g) => JSON.stringify(g).includes('hook-track-context.mjs'))).toHaveLength(1);
    expect(scriptsPerEvent(after).SubagentStop).toEqual(['hook-time.mjs', 'hook-track-end.mjs']);
    // A second run changes nothing.
    const before = readFileSync(file, 'utf8');
    expect(mergeSettings(target, { hooks: true }).join('\n')).not.toMatch(/hook (made|\w+:)/);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('an older install gets hook-track-end.mjs on SubagentStop, once', () => {
    mkdirSync(join(target, '.claude'));
    const file = join(target, '.claude', 'settings.json');
    writeFileSync(
      file,
      JSON.stringify({
        hooks: {
          SubagentStop: [
            { matcher: '*', hooks: [{ type: 'command', command: 'node scripts/orchestrator/hook-time.mjs' }] },
          ],
        },
      }),
    );
    const notes = mergeSettings(target, { hooks: true }).join('\n');
    expect(notes).toContain('hook SubagentStop: hook-track-end.mjs');
    const after = JSON.parse(readFileSync(file, 'utf8'));
    expect(scriptsPerEvent(after).SubagentStop).toEqual(['hook-time.mjs', 'hook-track-end.mjs']);
    // A second run adds nothing.
    mergeSettings(target, { hooks: true });
    expect(scriptsPerEvent(JSON.parse(readFileSync(file, 'utf8'))).SubagentStop).toEqual([
      'hook-time.mjs',
      'hook-track-end.mjs',
    ]);
  });

  // HOOK-MERGE-2: an install from before HOOK-MERGE-1 keeps the folded hooks and the owner-first '*' group; setup takes
  // them out, adds owner-first on its new matcher, and leaves the project's own hooks (also in a shared group) alone.
  it('an older install loses the retired hook entries, the project`s own hooks stay', () => {
    mkdirSync(join(target, '.claude'));
    const file = join(target, '.claude', 'settings.json');
    const q = (script: string, timeout = 10) => ({ type: 'command', command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/scripts/orchestrator/${script}`], timeout });
    const own = { type: 'command', command: 'node tools/my-hook.mjs', timeout: 5 };
    const ownPrompt = { type: 'command', command: 'node tools/my-prompt.mjs' };
    writeFileSync(
      file,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: 'Bash|PowerShell|Monitor', hooks: [{ ...q('hook-push-guard.mjs', 30), onFailure: 'block' }] },
            { matcher: 'Bash', hooks: [{ type: 'command', command: 'node scripts/orchestrator/hook-prompt-shape.mjs', timeout: 10 }] },
            { matcher: '*', hooks: [q('hook-owner-first.mjs'), own] },
          ],
          UserPromptSubmit: [{ hooks: [q('hook-effort.mjs'), q('hook-context.mjs'), ownPrompt] }],
          Notification: [
            { matcher: 'permission_prompt', hooks: [q('hook-dialog-alert.mjs')] },
            { matcher: 'permission_prompt', hooks: [q('hook-approval-wait.mjs')] },
          ],
        },
      }),
    );
    const notes = mergeSettings(target, { hooks: true }).join('\n');
    for (const s of ['PreToolUse hook-prompt-shape.mjs (matcher Bash)', 'PreToolUse hook-owner-first.mjs (matcher *)', 'UserPromptSubmit hook-effort.mjs', 'Notification hook-approval-wait.mjs (matcher permission_prompt)'])
      expect(notes).toContain(`hook removed (retired): ${s}`);
    const after: Settings = JSON.parse(readFileSync(file, 'utf8'));
    const text = readFileSync(file, 'utf8');
    for (const s of ['hook-prompt-shape.mjs', 'hook-effort.mjs', 'hook-approval-wait.mjs']) expect(text).not.toContain(s);
    // owner-first: out of the '*' group (the project's own hook keeps it), in once on the shipped matcher.
    const shipped: Settings = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'settings.queue.json'), 'utf8'));
    const shippedMatcher = shipped.hooks.PreToolUse.find((g) => g.hooks.some((h) => line(h).includes('hook-owner-first.mjs')))?.matcher;
    expect(shippedMatcher).not.toBe('*');
    const ownerFirst = after.hooks.PreToolUse.filter((g) => g.hooks.some((h) => line(h).includes('hook-owner-first.mjs')));
    expect(ownerFirst.map((g) => g.matcher)).toEqual([shippedMatcher]);
    expect(after.hooks.PreToolUse.find((g) => g.matcher === '*')?.hooks).toEqual([own]);
    expect(after.hooks.PreToolUse.some((g) => g.matcher === 'Bash')).toBe(false);
    expect(after.hooks.UserPromptSubmit).toHaveLength(1);
    expect(after.hooks.UserPromptSubmit[0].hooks.map(line)).toEqual([line(q('hook-context.mjs') as Hook), line(ownPrompt)]);
    expect(after.hooks.Notification).toHaveLength(1);
    // The result lists the same queue scripts per event as the shipped file, plus the project's own two.
    const scripts = scriptsPerEvent(after);
    const want = scriptsPerEvent(shipped);
    expect(scripts.PreToolUse.filter((s) => s !== line(own))).toEqual(want.PreToolUse);
    expect(scripts.UserPromptSubmit.filter((s) => s !== line(ownPrompt))).toEqual(want.UserPromptSubmit);
    expect(scripts.Notification).toEqual(want.Notification);
    // A second run changes nothing.
    const before = readFileSync(file, 'utf8');
    expect(mergeSettings(target, { hooks: true }).join('\n')).not.toContain('hook removed');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('removeRetiredHooks matches the retired matcher only, and drops a group or event left empty', () => {
    const key = (h: Hook) => /(hook-[\w-]+\.mjs)/.exec(line(h))?.[1] ?? line(h);
    const of = (script: string) => ({ command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/scripts/orchestrator/${script}`] });
    const hooks: Record<string, unknown[]> = {
      PreToolUse: [{ matcher: 'Read', hooks: [of('hook-owner-first.mjs')] }],
      UserPromptSubmit: [{ hooks: [of('hook-effort.mjs')] }],
      Notification: [{ matcher: 'permission_prompt', hooks: [of('hook-approval-wait.mjs'), { command: 'mine' }] }],
    };
    expect(removeRetiredHooks(hooks, key)).toEqual([
      'hook removed (retired): UserPromptSubmit hook-effort.mjs',
      'hook removed (retired): Notification hook-approval-wait.mjs (matcher permission_prompt)',
    ]);
    expect(hooks).toEqual({
      PreToolUse: [{ matcher: 'Read', hooks: [of('hook-owner-first.mjs')] }],
      Notification: [{ matcher: 'permission_prompt', hooks: [{ command: 'mine' }] }],
    });
    expect(RETIRED_HOOKS.map((r) => r.script)).toContain('hook-owner-first.mjs');
  });

  const settingsFile = () => join(target, '.claude', 'settings.json');
  const read = () => JSON.parse(readFileSync(settingsFile(), 'utf8'));
  const localFile = () => join(target, '.claude', 'settings.local.json');
  const readLocal = () => JSON.parse(readFileSync(localFile(), 'utf8'));
  // B7-UPGRADE-SIMPLIFY: the stable command runs <dataFolder>/statusline-run.mjs, so it names no plugin version.
  const pluginCommand = () => `node "${join(dirname(setupRecordFile(target)), 'statusline-run.mjs').split('\\').join('/')}" scripts/orchestrator/statusline.mjs`;

  it('statusLine: a plugin install writes the absolute path to the personal settings, a vendored one the $CLAUDE_PROJECT_DIR form', () => {
    mergeSettings(target, { keys: true });
    expect(readLocal().statusLine).toMatchObject({ type: 'command', command: pluginCommand(), padding: 0 });
    // Never in the committed file: the path holds the user name and the version.
    expect(read().statusLine).toBeUndefined();
    expect(readFileSync(settingsFile(), 'utf8')).not.toContain('statusline.mjs');
    rmSync(settingsFile());
    mergeSettings(target, { keys: true, hooks: true });
    expect(read().statusLine.command).toBe('node "$CLAUDE_PROJECT_DIR/scripts/orchestrator/statusline.mjs"');
  });

  it('statusLine: without --settings it is only recommended', () => {
    const notes = mergeSettings(target, {}).join('\n');
    expect(notes).toContain('recommended, not set');
    expect(notes).toContain('statusLine=');
  });

  it('statusLine: an old plugin path moves to the personal settings, someone else`s status line is kept', () => {
    mkdirSync(join(target, '.claude'));
    writeFileSync(
      settingsFile(),
      JSON.stringify({
        statusLine: { type: 'command', command: 'node "/old/ravenseat/1.0.0/scripts/orchestrator/statusline.mjs"', padding: 1 },
      }),
    );
    writeFileSync(localFile(), JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }));
    mergeSettings(target, { keys: true });
    expect(read().statusLine).toBeUndefined();
    // The personal file's other settings stay.
    expect(readLocal()).toMatchObject({
      permissions: { allow: ['Bash(ls)'] },
      statusLine: { type: 'command', command: pluginCommand(), padding: 1 },
    });
    // A second run changes nothing and reports nothing about it.
    expect(mergeSettings(target, { keys: true }).join('\n')).not.toContain('statusLine=');

    rmSync(localFile());
    writeFileSync(settingsFile(), JSON.stringify({ statusLine: { type: 'command', command: 'my-line.sh' } }));
    const notes = mergeSettings(target, { keys: true }).join('\n');
    expect(notes).toContain('statusLine: kept your own');
    expect(read().statusLine).toEqual({ type: 'command', command: 'my-line.sh' });
    expect(existsSync(localFile())).toBe(false);
  });

  // B7-UPGRADE-HOOKS (audit 2.2): the shipped hooks with one older detail, so that detail is the only change.
  const shippedHooks = (): Settings['hooks'] => JSON.parse(readFileSync(join(PLUGIN_ROOT, 'settings.queue.json'), 'utf8')).hooks;
  const groupOf = (s: Settings, script: string) => s.hooks.PreToolUse.find((g) => g.hooks.some((h) => line(h).includes(script)));

  it('a guard timeout raise alone is written to .claude/settings.json (not only printed)', () => {
    mkdirSync(join(target, '.claude'));
    const hooks = shippedHooks();
    const push = groupOf({ hooks }, 'hook-push-guard.mjs')?.hooks[0] as Hook;
    push.timeout = 10;
    writeFileSync(settingsFile(), JSON.stringify({ hooks }));
    const notes = mergeSettings(target, { hooks: true }).join('\n');
    expect(notes).toContain('guard timeout 10 s to 30 s: hook-push-guard.mjs');
    expect(groupOf(read(), 'hook-push-guard.mjs')?.hooks[0].timeout).toBe(30);
  });

  it('a widened shipped matcher reaches a queue hook group of an older install; a group with your own hooks keeps its matcher', () => {
    mkdirSync(join(target, '.claude'));
    const hooks = shippedHooks();
    const shipped = { push: groupOf({ hooks }, 'hook-push-guard.mjs')?.matcher, write: groupOf({ hooks }, 'hook-write-guard.mjs')?.matcher };
    (groupOf({ hooks }, 'hook-push-guard.mjs') as { matcher?: string }).matcher = 'Bash';
    const write = groupOf({ hooks }, 'hook-write-guard.mjs') as { matcher?: string; hooks: Hook[] };
    write.matcher = 'Write|Edit';
    const own = { type: 'command', command: 'node tools/my-hook.mjs' };
    write.hooks.push(own);
    writeFileSync(settingsFile(), JSON.stringify({ hooks }));
    const notes = mergeSettings(target, { hooks: true }).join('\n');
    expect(notes).toContain(`hook PreToolUse matcher Bash to ${shipped.push}: hook-push-guard.mjs`);
    expect(notes).toContain('hook PreToolUse matcher kept (Write|Edit; the group also holds hooks of your own');
    expect(groupOf(read(), 'hook-push-guard.mjs')?.matcher).toBe(shipped.push);
    expect(groupOf(read(), 'hook-write-guard.mjs')?.matcher).toBe('Write|Edit');
    expect(shipped.write).not.toBe('Write|Edit');
    // A second run changes nothing.
    const before = readFileSync(settingsFile(), 'utf8');
    expect(mergeSettings(target, { hooks: true }).join('\n')).not.toContain('to Bash');
    expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
  });

  // B7-UPGRADE-HOOKS (audit 2.3): a Windows path in the status line is still ours, so it is refreshed, not "kept".
  it('statusLine: a backslash path to an old plugin is refreshed, not kept as your own', () => {
    mkdirSync(join(target, '.claude'));
    writeFileSync(localFile(), JSON.stringify({ statusLine: { type: 'command', command: 'node "C:\\old\\ravenseat\\1.0.0\\scripts\\orchestrator\\statusline.mjs"' } }));
    const notes = mergeSettings(target, { keys: true }).join('\n');
    expect(notes).not.toContain('kept your own');
    expect(readLocal().statusLine.command).toBe(pluginCommand());
  });

  it('refreshStatusLine (setup --record): a stale queue status line gets this plugin`s command; your own and a current one stay', () => {
    mkdirSync(join(target, '.claude'));
    expect(refreshStatusLine(target)).toEqual([]);
    writeFileSync(localFile(), JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, statusLine: { type: 'command', command: 'node "/old/ravenseat/1.0.0/scripts/orchestrator/statusline.mjs"', padding: 1 } }));
    expect(refreshStatusLine(target, { dry: true }).join('\n')).toContain('would be refreshed');
    expect(readLocal().statusLine.command).toContain('/old/');
    expect(refreshStatusLine(target).join('\n')).toContain('statusLine refreshed');
    expect(readLocal()).toEqual({ permissions: { allow: ['Bash(ls)'] }, statusLine: { type: 'command', command: pluginCommand(), padding: 1 } });
    expect(refreshStatusLine(target)).toEqual([]);
    writeFileSync(localFile(), JSON.stringify({ statusLine: { type: 'command', command: 'my-line.sh' } }));
    expect(refreshStatusLine(target)).toEqual([]);
    writeFileSync(settingsFile(), JSON.stringify({ statusLine: { type: 'command', command: 'node "/old/ravenseat/1.0.0/scripts/orchestrator/statusline.mjs"' } }));
    expect(refreshStatusLine(target).join('\n')).toContain('run ravenseat setup --settings');
    expect(read().statusLine.command).toContain('/old/');
  });

  // Review M3: refreshStatusLine follows staleStatusLines (the banner's test), so a clone or a pinned copy stays.
  it('refreshStatusLine leaves a clone or pinned-copy status line alone (not stale for the banner)', () => {
    mkdirSync(join(target, '.claude'));
    for (const command of ['node "/home/u/src/ravenseat/plugin/scripts/orchestrator/statusline.mjs"', 'node "C:\\pins\\ravenseat\\plugin\\scripts\\orchestrator\\statusline.mjs"', 'node "/somewhere/scripts/orchestrator/statusline.mjs"']) {
      writeFileSync(localFile(), JSON.stringify({ statusLine: { type: 'command', command } }));
      expect(refreshStatusLine(target)).toEqual([]);
      expect(readLocal().statusLine.command).toBe(command);
    }
  });
});

// B7-UPGRADE-HOOKS (audit 1.1): a project moved from the vendored install to the plugin kept its queue hooks in
// .claude/settings*.json, so every hook ran twice. setup --settings in a plugin install takes them out.
describe('setup.mjs --settings removes local queue hooks the plugin already runs', () => {
  let target: string;
  let home: string;
  const before = process.env.QUEUE_FOLDER;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-dup-'));
    home = mkdtempSync(join(tmpdir(), 'queue-setup-home-'));
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = before;
  });
  const q = (script: string) => ({ type: 'command', command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/scripts/orchestrator/${script}`] });

  it('takes them out of both project files, keeps the project`s own hooks, and only names the user file', () => {
    const own = { type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/scripts/friction-open.mjs" --hook' };
    mkdirSync(join(target, '.claude'));
    const shared = join(target, '.claude', 'settings.json');
    const local = join(target, '.claude', 'settings.local.json');
    const user = join(home, '.claude', 'settings.json');
    writeFileSync(shared, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell|Monitor', hooks: [q('hook-push-guard.mjs')] }], PostToolUse: [{ matcher: 'Bash', hooks: [own] }] } }));
    writeFileSync(local, JSON.stringify({ hooks: { SubagentStop: [{ matcher: '*', hooks: [q('hook-time.mjs'), q('hook-track-end.mjs')] }] } }));
    mkdirSync(dirname(user));
    const userText = JSON.stringify({ hooks: { SessionEnd: [{ hooks: [q('hook-session-end.mjs')] }] } });
    writeFileSync(user, userText);

    const dry = removeLocalHookDuplicates(target, { dry: true, home, env: {} }).join('\n');
    expect(dry).toContain('.claude/settings.json: would remove local queue hook(s) the plugin already runs: PreToolUse hook-push-guard.mjs');
    expect(readFileSync(shared, 'utf8')).toContain('hook-push-guard.mjs');

    const log = setupProject({ target, settings: true, home, env: {} });
    const notes = log.notes.join('\n');
    expect(notes).toContain('.claude/settings.json: removed local queue hook(s) the plugin already runs: PreToolUse hook-push-guard.mjs');
    expect(notes).toContain('.claude/settings.local.json: removed local queue hook(s) the plugin already runs: SubagentStop hook-time.mjs, SubagentStop hook-track-end.mjs');
    expect(notes).toContain('~/.claude/settings.json runs queue hook(s) the plugin already runs (SessionEnd hook-session-end.mjs)');
    const after = JSON.parse(readFileSync(shared, 'utf8'));
    expect(after.hooks).toEqual({ PostToolUse: [{ matcher: 'Bash', hooks: [own] }] });
    expect(JSON.parse(readFileSync(local, 'utf8')).hooks).toBeUndefined();
    // The user's own file is never changed.
    expect(readFileSync(user, 'utf8')).toBe(userText);
    // A second run finds nothing in the project files.
    expect(removeLocalHookDuplicates(target, { home, env: {} }).join('\n')).not.toContain('removed');
  });

  // Review M1: a vendored-copy setup (setupProject with settings and hooks) writes the queue hooks itself, so the
  // project's own scripts/orchestrator/hook-*.mjs entries stay (the `settings && !o.hooks` guard).
  it('a vendored-copy setup (settings and hooks) keeps the project`s hook-*.mjs entries', () => {
    mkdirSync(join(target, '.claude'));
    const shared = join(target, '.claude', 'settings.json');
    const local = join(target, '.claude', 'settings.local.json');
    writeFileSync(shared, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell|Monitor', hooks: [q('hook-push-guard.mjs')] }] } }));
    writeFileSync(local, JSON.stringify({ hooks: { SubagentStop: [{ matcher: '*', hooks: [q('hook-time.mjs')] }] } }));
    const notes = setupProject({ target, settings: true, hooks: true, home, env: {} }).notes.join('\n');
    expect(notes).not.toContain('local queue hook(s) the plugin already runs');
    expect(readFileSync(shared, 'utf8')).toContain('scripts/orchestrator/hook-push-guard.mjs');
    expect(readFileSync(local, 'utf8')).toContain('scripts/orchestrator/hook-time.mjs');
  });
});

describe('setup.mjs records the plugin version it set up (for the setup notice on the board)', () => {
  let target: string;
  const before = process.env.QUEUE_FOLDER;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-rec-'));
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = before;
  });
  const version = () => JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  const recordFile = () => join(target, 'scripts', '.queue', 'setup.json');

  it('--settings in a plugin install writes <dataFolder>/setup.json with the plugin version', () => {
    const log = setupProject({ target, settings: true });
    expect(JSON.parse(readFileSync(recordFile(), 'utf8')).pluginVersion).toBe(version());
    expect(log.notes.join(' | ')).toContain(`setup record: plugin ${version()} (scripts/.queue/setup.json)`);
  });

  // ONBOARD-FIX-1: without a record setupBehindLine says nothing, so the automatic upgrade never ran after a plain setup.
  it('a plain setup records the version too, without a settings value; --dry and a vendored setup record nothing', () => {
    setupProject({ target, dry: true });
    setupProject({ target, hooks: true });
    expect(existsSync(recordFile())).toBe(false);
    const log = setupProject({ target });
    const rec = JSON.parse(readFileSync(recordFile(), 'utf8'));
    expect(rec.pluginVersion).toBe(version());
    expect(rec).not.toHaveProperty('settings');
    expect(log.notes.join(' | ')).toContain(`setup record: plugin ${version()} (scripts/.queue/setup.json)`);
  });

  it('a plain setup keeps an older record: the settings are still from that version, so the upgrade must still run', () => {
    mkdirSync(dirname(recordFile()), { recursive: true });
    const old = JSON.stringify({ pluginVersion: '0.0.1', settings: 'local' });
    writeFileSync(recordFile(), old);
    setupProject({ target });
    expect(readFileSync(recordFile(), 'utf8')).toBe(old);
  });

  // setup --upgrade calls setupProject with update and records last: a record midway would hide an upgrade that then failed.
  it('update without a record writes none', () => {
    const log = setupProject({ target, update: true });
    expect(existsSync(recordFile())).toBe(false);
    expect(log.notes.join(' | ')).not.toContain('setup record:');
  });

  it('a new --data-folder gets the record, and --dry names that folder', () => {
    const note = 'setup record: plugin ' + version() + ' (.ravenseat/data/setup.json)';
    expect(setupProject({ target, dataFolder: '.ravenseat/data', dry: true }).notes).toContain(note);
    expect(setupProject({ target, dataFolder: '.ravenseat/data' }).notes).toContain(note);
    expect(existsSync(join(target, '.ravenseat', 'data', 'setup.json'))).toBe(true);
  });

  // The copy is committed and nothing expands a plugin variable in it; a plugin path holds the version and the user name.
  it('the copied CLAUDE.queue.md holds no plugin variable and no plugin path', () => {
    setupProject({ target });
    const copy = readFileSync(join(target, 'CLAUDE.queue.md'), 'utf8');
    // Only plugin variables and plugin paths: a shell example with its own ${VAR} or version folder is fine.
    expect(copy).not.toMatch(/PLUGIN_ROOT|CLAUDE_PLUGIN_/);
    expect(copy).not.toMatch(/plugins[\\/]cache|ravenseat[\\/]\d+\.\d+\.\d+/i);
    expect(copy.split('\\').join('/')).not.toContain(PLUGIN_ROOT.split('\\').join('/'));
  });

  // IN-13 #1: a setup done in the chat (/ravenseat:setup) records itself with `ravenseat setup --record`, which writes
  // setup.json and nothing else: no settings file, no config, no .gitignore, no copies.
  it('--record writes only setup.json with the running version and touches no settings file without a stale status line', () => {
    mkdirSync(join(target, '.claude'));
    const settings = join(target, '.claude', 'settings.json');
    writeFileSync(settings, '{ "own": 1 }\n');
    const out = execFileSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'setup.mjs'), '--record', '--target', target], {
      encoding: 'utf8',
      env: cleanEnv(),
    });
    const rec = JSON.parse(readFileSync(recordFile(), 'utf8'));
    expect(rec.pluginVersion).toBe(version());
    expect(typeof rec.at).toBe('string');
    expect(out).toContain(`setup record: plugin ${version()} (scripts/.queue/setup.json)`);
    expect(readFileSync(settings, 'utf8')).toBe('{ "own": 1 }\n');
    expect(existsSync(join(target, '.claude', 'settings.local.json'))).toBe(false);
    for (const f of ['queue.config.json', '.gitignore', 'CLAUDE.queue.md', 'docs']) expect(existsSync(join(target, f))).toBe(false);
  });

  // Review M2: --record calls refreshStatusLine; --record --dry only says what it would do.
  it('--record rewrites a stale queue status line in settings.local.json; --record --dry leaves it', () => {
    mkdirSync(join(target, '.claude'));
    const local = join(target, '.claude', 'settings.local.json');
    const old = 'node "/old/ravenseat/1.0.0/scripts/orchestrator/statusline.mjs"';
    writeFileSync(local, JSON.stringify({ statusLine: { type: 'command', command: old } }));
    const setupScript = join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'setup.mjs');
    const dry = execFileSync(process.execPath, [setupScript, '--record', '--dry', '--target', target], { encoding: 'utf8', env: cleanEnv() });
    expect(dry).toContain('statusLine would be refreshed');
    expect(JSON.parse(readFileSync(local, 'utf8')).statusLine.command).toBe(old);
    const out = execFileSync(process.execPath, [setupScript, '--record', '--target', target], { encoding: 'utf8', env: cleanEnv() });
    expect(out).toContain('statusLine refreshed');
    expect(JSON.parse(readFileSync(local, 'utf8')).statusLine.command).toBe(`node "${join(dirname(recordFile()), 'statusline-run.mjs').split('\\').join('/')}" scripts/orchestrator/statusline.mjs`);
  });

  it('--record with another write flag is refused (it records, nothing else)', () => {
    const r = (() => {
      try {
        execFileSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'setup.mjs'), '--record', '--settings', '--target', target], { stdio: 'pipe', env: cleanEnv() });
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    })();
    expect(r).toBe(2);
    expect(existsSync(recordFile())).toBe(false);
  });

  it('.gitignore: git really ignores local secret files but not the example, and a second run adds nothing', () => {
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    setupProject({ target });
    const first = readFileSync(join(target, '.gitignore'), 'utf8');
    const ignored = (file: string) => {
      try {
        execFileSync('git', ['check-ignore', '-q', file], { cwd: target, stdio: 'ignore', env: cleanEnv() });
        return true;
      } catch {
        return false;
      }
    };
    expect(ignored('.env')).toBe(true);
    expect(ignored('.env.local')).toBe(true);
    expect(ignored('.env.example')).toBe(false);
    setupProject({ target });
    expect(readFileSync(join(target, '.gitignore'), 'utf8')).toBe(first);
  });

  it('.gitignore: a configured dataFolder, and a timeLog outside it, are added too (not only scripts/.queue/)', () => {
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ dataFolder: 'queue-data', timeLog: 'logs/times.jsonl' }));
    const log = setupProject({ target });
    const lines = readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/);
    expect(lines).toContain('queue-data/');
    expect(lines).toContain('logs/times.jsonl');
    expect(lines).toContain('scripts/.queue/');
    expect(log.notes.join(' | ')).toMatch(/\.gitignore: added .*queue-data\//);
    // A timeLog inside the data folder needs no line of its own, and a second run adds nothing.
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ dataFolder: 'queue-data', timeLog: 'queue-data/t.jsonl' }));
    const before = readFileSync(join(target, '.gitignore'), 'utf8');
    setupProject({ target });
    expect(readFileSync(join(target, '.gitignore'), 'utf8')).toBe(before);
  });

  it('tips about each opt-in check that is off, once: a second setup gives none, and one turned on is never tipped', () => {
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ gitignoreCheck: { enabled: true } }));
    // Six: the backup, the two secret scans, the finding-log guard proposals (step 7) and the two scope drift guards (V6,
    // V7, a full mode project), each off by default. One question for all six: one TIP line, then one line each.
    expect(setupProject({ target, dry: true }).tips).toHaveLength(7);
    const first = setupProject({ target });
    expect(first.tips).toHaveLength(7);
    expect(first.tips.filter((t: string) => t.startsWith('TIP:'))).toEqual([expect.stringMatching(/^TIP: 6 things are off/)]);
    expect(first.tips[1]).toMatch(/^- backup \(recommended\): /);
    expect(first.tips.join('\n')).toMatch(/settings set scopeNotes\.driftGap on/);
    expect(first.tips.join('\n')).toMatch(/settings set scopeNotes\.driftWarn on/);
    expect(first.tips.join('\n')).toMatch(/settings set learning\.proposals on/);
    expect(first.tips.join('\n')).toMatch(/settings set secretScan\.allowlist on/);
    expect(first.tips.join('\n')).toMatch(/settings set secretScan\.atReceive on/);
    expect(first.tips.join('\n')).not.toMatch(/gitignoreCheck/);
    expect(setupProject({ target }).tips).toEqual([]);
  });

  it('a tip names how to say no: the same "set aside" as the Checks tab, so the card does not come back', () => {
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    const tips = setupProject({ target }).tips.join('\n');
    expect(tips).toMatch(/No: ravenseat checks dismiss allowlist-scan/);
    expect(tips).toMatch(/No: ravenseat checks dismiss secret-scan-receive/);
  });

  it('the backup: offered once, never turned on by setup, not after a no or while it is on; sharing in git is not offered', () => {
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    const folder = join(target, 'scripts', '.queue');
    const tips = join(folder, 'setup-tips.json');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'repo-visibility.json'), JSON.stringify({ visibility: 'private', remote: null, checkedAt: new Date().toISOString() }));
    writeFileSync(join(folder, 'backup.json'), JSON.stringify({ on: true }));
    expect(setupProject({ target, dry: true }).tips.join('\n')).not.toMatch(/backup on/);
    rmSync(join(folder, 'backup.json'));
    seedQueue(folder, { extra: { checksPanel: { dismissed: ['queue-backup'] } } });
    expect(setupProject({ target, dry: true }).tips.join('\n')).not.toMatch(/backup on/);
    rmSync(join(folder, 'queue.json'));
    // The time show last named it (lib/optInChecks.js backupLine) stays when setup writes the same file.
    writeFileSync(tips, JSON.stringify({ backupShownAt: '2026-12-01T00:00:00.000Z' }));
    const first = setupProject({ target }).tips.join('\n');
    expect(first).toMatch(/On: ravenseat backup on <repo or path>\. No: ravenseat checks dismiss queue-backup/);
    expect(first).not.toMatch(/share/);
    expect(JSON.parse(readFileSync(tips, 'utf8')).backupShownAt).toBe('2026-12-01T00:00:00.000Z');
    expect(setupProject({ target }).tips).toEqual([]);
    expect(existsSync(join(folder, 'backup.json'))).toBe(false);
  });

  it('.gitignore with share on: <dataFolder>/* and an exception per file instead of the folder line; off takes the exceptions out', () => {
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    setupProject({ target });
    expect(readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/)).toContain('scripts/.queue/');
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ share: { queueData: true, include: ['queue.json'] } }));
    const log = setupProject({ target });
    let lines = readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/);
    expect(lines).toContain('scripts/.queue/*');
    expect(lines).toContain('!scripts/.queue/queue.json');
    expect(lines).not.toContain('scripts/.queue/');
    expect(log.notes.join(' | ')).toMatch(/removed scripts\/\.queue\//);
    const ignored = (file: string) => {
      try {
        execFileSync('git', ['-c', 'core.excludesFile=', 'check-ignore', '-q', '--no-index', file], { cwd: target, stdio: 'ignore', env: cleanEnv() });
        return true;
      } catch {
        return false;
      }
    };
    expect(ignored('scripts/.queue/queue.json')).toBe(false);
    expect(ignored('scripts/.queue/times.jsonl')).toBe(true);
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ share: { queueData: false } }));
    setupProject({ target });
    lines = readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/);
    expect(lines.some((l) => l.startsWith('!scripts/.queue/'))).toBe(false);
    expect(ignored('scripts/.queue/queue.json')).toBe(true);
  });

  it('.gitignore: every private path is added, in its own form', () => {
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ privatePaths: ['docs/notes/', { path: 'ops/keys', read: false }] }));
    setupProject({ target });
    const lines = readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/);
    expect(lines).toContain('docs/notes/');
    expect(lines).toContain('ops/keys');
  });

  it('--settings records nothing with --dry or in a vendored install (hooks)', () => {
    setupProject({ target, settings: true, dry: true });
    setupProject({ target, settings: true, hooks: true });
    expect(existsSync(recordFile())).toBe(false);
  });
});

describe('setup.mjs --ci: the GitHub Actions template (opt-in, never over an existing workflow)', () => {
  let target: string;
  const before = process.env.QUEUE_CONFIG;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-ci-'));
    delete process.env.QUEUE_CONFIG;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_CONFIG;
    else process.env.QUEUE_CONFIG = before;
  });
  const workflow = () => join(target, '.github', 'workflows', 'ravenseat-gates.yml');

  it('writes nothing without --ci or with --dry', () => {
    setupProject({ target });
    setupProject({ target, ci: true, dry: true });
    expect(existsSync(workflow())).toBe(false);
  });

  it('writes the template with baseBranch filled in; it runs gates.quick, cancels old runs and has a path filter', () => {
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', gates: { quick: ['npm test'] } }));
    const log = setupProject({ target, ci: true });
    const text = readFileSync(workflow(), 'utf8');
    expect(log.notes.join(' | ')).toMatch(/\.github\/workflows\/ravenseat-gates\.yml: written \(runs gates\.quick on push to develop/);
    expect(text).toMatch(/branches: \[develop\]/);
    expect(text).not.toContain('__BASE_BRANCH__');
    expect(text).not.toContain('__CONFIG_FILE__');
    expect(text).toMatch(/CONFIG_FILE: 'queue\.config\.json'/);
    // Every action is pinned to a full commit SHA, with the version as a comment.
    expect(text).toMatch(/# - uses: actions\/setup-node@[0-9a-f]{40} # v4/);
    expect(text).toMatch(/# - uses: gitleaks\/gitleaks-action@[0-9a-f]{40} # v2/);
    for (const m of text.matchAll(/uses: ([^\s#]+)/g)) expect(m[1]).toMatch(/@[0-9a-f]{40}$/);
    expect(PB.workflowCost(text)).toEqual({ push: true, concurrency: true, pathFilter: true });
  });

  it('CI-QUICK-PATHS-1: the quick workflow runs a plain row and a { cmd, paths } row; a row without a command fails it', () => {
    const file = join(target, 'queue.config.json');
    const config = (quick: unknown) => writeFileSync(file, JSON.stringify({ gates: { quick } }));
    config(['echo plain']);
    setupProject({ target, ci: true });
    const text = readFileSync(workflow(), 'utf8').replace(/\r\n/g, '\n');
    const job = () => runWorkflowScript(target, text);
    config(['echo plain', { cmd: 'echo from-row', paths: ['apps/web/**'] }, 'echo whole --changed {base} --end']);
    const both = job();
    expect(both.status, both.stderr).toBe(0);
    expect(both.stdout.split('\n').filter((l) => /^(plain|from-row|whole.*)$/.test(l))).toEqual(['plain', 'from-row', 'whole --end']);
    config(['echo plain', 'false', 'echo never']);
    const red = job();
    expect(red.status).not.toBe(0);
    expect(red.stdout).not.toMatch(/^never$/m);
    // Nothing runs when one row cannot be run.
    for (const row of [{ paths: ['a'] }, { cmd: '' }, { cmd: 3 }, '  ', null, 7, ['echo x'], 'echo {base}']) {
      config(['echo plain', row]);
      const bad = job();
      expect(bad.status, JSON.stringify(row)).toBe(1);
      expect(bad.stdout, JSON.stringify(row)).toBe('');
      expect(bad.stderr, JSON.stringify(row)).toMatch(/^::error::/);
    }
    // As before: an empty or missing list is green and says so; a file or list that cannot be read is red.
    for (const none of [[], undefined, null]) {
      config(none);
      const empty = job();
      expect(empty.status, empty.stderr).toBe(0);
      expect(empty.stdout.trim()).toBe('gates.quick in queue.config.json is empty: nothing to run');
    }
    // A file saved with a byte order mark is read, and the mark in the script is an escape, never a raw character.
    expect(text).not.toContain('\u{feff}');
    writeFileSync(file, `\u{feff}${JSON.stringify({ gates: { quick: ['echo with-bom'] } })}`);
    const bom = job();
    expect(bom.status, bom.stderr).toBe(0);
    expect(bom.stdout).toMatch(/^with-bom$/m);
    config('echo plain');
    expect(job().status).not.toBe(0);
    writeFileSync(file, '{ not json');
    expect(job().status).not.toBe(0);
    rmSync(file);
    expect(job().status).not.toBe(0);
  }, 60_000);

  it('--overwrite tells a file with new content from one that is already the same, also with other line endings', () => {
    setupProject({ target });
    // SETUP-SRC-2: CLAUDE.queue.md is the edited copy; an old doc copy (guide.md) is never replaced.
    const guide = join(target, 'CLAUDE.queue.md');
    const mission = join(target, 'docs', 'queue', 'mission-template.md');
    writeFileSync(guide, 'my own edit\n');
    writeFileSync(join(target, 'docs', 'queue', 'guide.md'), 'an old copy\n');
    writeFileSync(mission, readFileSync(mission, 'utf8').replace(/\r?\n/g, '\r\n'));
    const crlf = readFileSync(mission, 'utf8');
    const dry = setupProject({ target, overwrite: true, dry: true });
    expect(dry.replaced).toEqual(['CLAUDE.queue.md']);
    expect(dry.same).toContain('docs/queue/mission-template.md');
    expect(readFileSync(guide, 'utf8')).toBe('my own edit\n');
    setupProject({ target, overwrite: true });
    expect(readFileSync(guide, 'utf8')).not.toBe('my own edit\n');
    expect(readFileSync(mission, 'utf8')).toBe(crlf);
    expect(readFileSync(join(target, 'docs', 'queue', 'guide.md'), 'utf8')).toBe('an old copy\n');
  });

  it('never replaces an existing workflow, also not with --overwrite, and names other workflows', () => {
    mkdirSync(join(target, '.github', 'workflows'), { recursive: true });
    writeFileSync(workflow(), 'mine\n');
    const log = setupProject({ target, ci: true, overwrite: true });
    expect(readFileSync(workflow(), 'utf8')).toBe('mine\n');
    expect(log.notes.join(' | ')).toMatch(/ravenseat-gates\.yml: kept \(already there; setup never overwrites a workflow\)/);
    rmSync(workflow());
    writeFileSync(join(target, '.github', 'workflows', 'build.yml'), 'on: push\n');
    const again = setupProject({ target, ci: true });
    expect(readFileSync(join(target, '.github', 'workflows', 'build.yml'), 'utf8')).toBe('on: push\n');
    expect(again.notes.join(' | ')).toMatch(/you already have build\.yml: check that they do not run the same checks twice/);
  });
});

/** Runs a written workflow's own script as GitHub's `shell: bash` does, in the project. */
function runWorkflowScript(target: string, text: string) {
  const block = /\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(text)![1].replace(/^ {10}/gm, '');
  const script = join(target, 'step.sh');
  writeFileSync(script, block);
  const file = /CONFIG_FILE: '(.*)'/.exec(text)![1];
  const bash = AW.shellFor('Bash', process.platform).file === 'sh' ? 'bash' : AW.shellFor('Bash', process.platform).file;
  return spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', script], {
    cwd: target, encoding: 'utf8', env: { ...cleanEnv(), CONFIG_FILE: file, RUNNER_TEMP: target }, windowsHide: true, timeout: 30_000,
  });
}

describe('setup.mjs --ci: the full-gate workflow for the CI proof (CI-FULL-1)', () => {
  let target: string;
  const before = process.env.QUEUE_CONFIG;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-cifull-'));
    delete process.env.QUEUE_CONFIG;
    copyRepo(target);
    remote('https://github.com/acme/app.git');
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_CONFIG;
    else process.env.QUEUE_CONFIG = before;
  });
  const remote = (url: string) => execFileSync('git', ['remote', 'add', 'origin', url], { cwd: target, env: cleanEnv() });
  const workflow = () => join(target, '.github', 'workflows', 'ravenseat-full.yml');
  const configFile = () => join(target, 'queue.config.json');
  const config = (o: object) => writeFileSync(configFile(), JSON.stringify(o, null, 2));
  const push = () => JSON.parse(readFileSync(configFile(), 'utf8')).push;
  const ci = (o: object = {}) => (setupProject({ target, ci: true, ...o }).notes as string[]).join('\n');
  const text = () => readFileSync(workflow(), 'utf8').replace(/\r\n/g, '\n');
  /** The workflow without its comments. */
  const yaml = () => text().split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const runJob = () => runWorkflowScript(target, text());

  it('writes_full_workflow_for_batch_only', () => {
    config({ gates: { full: ['npm test'] } });
    expect(ci()).toMatch(/ravenseat-full\.yml: written \(runs gates\.full on a push to batch\/\*\*/);
    expect(yaml()).toMatch(/^name: ravenseat-full$/m);
    expect(yaml()).toContain("\non:\n  push:\n    branches: ['batch/**']\n\nconcurrency:");
    expect(yaml()).not.toMatch(/pull_request|paths-ignore|workflow_dispatch|continue-on-error/);
    expect(yaml()).toMatch(/cancel-in-progress: true/);
    expect(yaml()).toMatch(/timeout-minutes: \d+/);
    expect(text()).toMatch(/# runs-on: windows-latest/);
    expect(text()).not.toContain('__CONFIG_FILE__');
    for (const m of text().matchAll(/uses: ([^\s#]+)/g)) expect(m[1]).toMatch(/@[0-9a-f]{40}$/);
  });

  it('full_workflow_asks_for_read_access_to_the_contents_only', () => {
    ci();
    expect(yaml().match(/permissions:/g)).toHaveLength(1);
    expect(yaml()).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(yaml()).not.toMatch(/: write\b|write-all|secrets\.|github\.token/);
  });

  it('full_workflow_runs_gates_full_and_fails_when_empty', () => {
    config({ gates: { quick: ['echo quick-ran'], full: ['echo first', 'echo second'] } });
    ci();
    const green = runJob();
    expect(green.status, green.stderr).toBe(0);
    expect(green.stdout.split('\n').filter((l) => /^(first|second|quick-ran)$/.test(l))).toEqual(['first', 'second']);
    // Red: the job stops at the first red command and fails.
    config({ gates: { full: ['echo first', 'false', 'echo never'] } });
    const red = runJob();
    expect(red.status).toBe(1);
    expect(red.stdout).not.toMatch(/^never$/m);
    for (const gates of [{ full: [] }, { full: ['  '] }, { quick: ['echo quick-ran'] }, undefined]) {
      config({ gates });
      const r = runJob();
      expect(r.status, JSON.stringify(gates)).toBe(1);
      expect(r.stderr.trim()).toBe('::error::ravenseat-full: gates.full in queue.config.json is empty: nothing ran, so this is no proof');
      expect(r.stdout).toBe('');
    }
    // A config CI cannot read, or rows it cannot run, fail too.
    config({ gates: { full: 'echo first' } });
    expect(runJob().status).toBe(1);
    rmSync(configFile());
    expect(runJob().stderr).toMatch(/cannot read queue\.config\.json \(is it committed\?\)/);
    expect(runJob().status).toBe(1);
  }, 60_000);

  it('full_workflow_reads_object_rows', () => {
    config({ gates: { full: [{ cmd: 'echo from-row', paths: ['apps/web/**'] }, 'echo whole --changed {base} --end'] } });
    ci();
    const r = runJob();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^from-row$/m);
    expect(r.stdout).toMatch(/^whole --end$/m);
    expect(r.stdout).not.toContain('"cmd"');
    config({ gates: { full: ['echo first', { paths: ['a'] }] } });
    const bad = runJob();
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe('');
  }, 30_000);

  it('keeps_existing_full_workflow', () => {
    mkdirSync(join(target, '.github', 'workflows'), { recursive: true });
    writeFileSync(workflow(), 'name: mine\n');
    config({ push: { mode: 'owner' } });
    const notes = ci({ overwrite: true });
    expect(readFileSync(workflow(), 'utf8')).toBe('name: mine\n');
    expect(notes).toMatch(/ravenseat-full\.yml: kept \(already there; setup never overwrites a workflow\)/);
    // The proof goes by the workflow's name, so another name is not put in the list.
    expect(push()).toEqual({ mode: 'owner' });
    writeFileSync(workflow(), 'name: ravenseat-full\non: push\n');
    ci();
    expect(readFileSync(workflow(), 'utf8')).toBe('name: ravenseat-full\non: push\n');
    expect(push().ciProofWorkflows).toEqual(['ravenseat-full']);
  });

  it('fills_ciProofWorkflows_only_when_empty', () => {
    // A missing key, and an empty list in place: the rest of the text is kept.
    config({ gates: { full: ['npm test'] } });
    expect(ci()).toMatch(/push\.ciProofWorkflows: set to \["ravenseat-full"\]/);
    expect(push()).toEqual({ ciProofWorkflows: ['ravenseat-full'] });
    const own = '{ "projectName": "x",\n    "push": { "mode": "owner",   "ciProofWorkflows": [] },\n  "areas": [] }\n';
    writeFileSync(configFile(), own);
    ci();
    expect(readFileSync(configFile(), 'utf8')).toBe(own.replace('"ciProofWorkflows": []', '"ciProofWorkflows": ["ravenseat-full"]'));
    // Names already there: the file is not touched, and the line names what to add.
    config({ push: { ciProofWorkflows: ['CI'] } });
    const kept = readFileSync(configFile(), 'utf8');
    expect(ci()).toMatch(/push\.ciProofWorkflows: kept \(\["CI"\]\); add ravenseat-full/);
    expect(readFileSync(configFile(), 'utf8')).toBe(kept);
  });

  it('never_turns_on_ciProof', () => {
    // Through the real command line once: the next step is printed, and the config names the workflow only.
    const cli = spawnSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'setup.mjs'), '--ci', '--target', target], { encoding: 'utf8', env: cleanEnv(), windowsHide: true });
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toMatch(/turn on push\.ciProof yourself/);
    expect(existsSync(workflow())).toBe(true);
    expect(push().ciProofWorkflows).toEqual(['ravenseat-full']);
    expect(push().ciProof).toBeUndefined();
    config({ push: { ciProof: false } });
    ci();
    expect(push()).toEqual({ ciProof: false, ciProofWorkflows: ['ravenseat-full'] });
    // Already on with an empty list: a name there would start the proof, so the owner adds it.
    config({ push: { ciProof: true, ciProofWorkflows: [] } });
    expect(ci()).toMatch(/left empty, since push\.ciProof is already on/);
    expect(push()).toEqual({ ciProof: true, ciProofWorkflows: [] });
  });

  it('writes nothing for the proof with --dry, or without a github.com remote', () => {
    config({ push: {} });
    expect(ci({ dry: true })).toMatch(/ravenseat-full\.yml: written/);
    expect(existsSync(workflow())).toBe(false);
    expect(push()).toEqual({});
    for (const url of ['https://gitlab.com/acme/app.git', null]) {
      execFileSync('git', ['remote', 'remove', 'origin'], { cwd: target, env: cleanEnv() });
      if (url) remote(url);
      expect(ci()).toMatch(url ? /not written.*not on github\.com/ : /not written.*not set/);
      expect(existsSync(workflow())).toBe(false);
      expect(push()).toEqual({});
    }
  });
});

describe('setup.mjs fillConfigFromProject', () => {
  const example = readFileSync(join(PLUGIN_ROOT, 'queue.config.example.json'), 'utf8');
  const fresh = (branch: string, pkg?: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'ravenseat-setup-fill-'));
    execFileSync('git', ['-C', dir, 'init', '-q', '-b', branch], { env: cleanEnv() });
    if (pkg) writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
    return dir;
  };

  it('takes the current branch and the checks the project has, and keeps the comments', () => {
    const dir = fresh('master', { scripts: { test: 'node --test' } });
    const { text, notes } = fillConfigFromProject(example, dir);
    const c = JSON.parse(text);
    expect(c.baseBranch).toBe('master');
    expect(c.gates.quick).toEqual(['npm test']);
    expect(c.gates.full).toEqual(['npm test']);
    expect(c._baseGate).toBeTruthy();
    expect(notes.join('\n')).toContain('baseBranch master');
    rmSync(dir, { recursive: true, force: true });
  });

  it('no checks found: empty gates and a note, never a command the project does not have', () => {
    const dir = fresh('trunk');
    const { text, notes } = fillConfigFromProject(example, dir);
    const c = JSON.parse(text);
    expect(c.gates.quick).toEqual([]);
    expect(c.gates.full).toEqual([]);
    expect(notes.join('\n')).toContain('no check commands found');
    rmSync(dir, { recursive: true, force: true });
  });

  // U1 (P0-1): the sample rule went into every mission as a binding rule (lib/missionText.js).
  it('drops the example name, area and architecture rule from a new config', () => {
    const dir = fresh('main');
    const c = JSON.parse(fillConfigFromProject(example, dir).text);
    expect(c.projectName).toBe(basename(dir));
    expect(c.architectureRules).toEqual([]);
    expect(c.areas).toEqual([]);
    expect(c.projectAreaSuggestion).toEqual({});
    rmSync(dir, { recursive: true, force: true });
  });

  it('a Python project gets no node_modules link and a ruff gate that changes no files; a Node project keeps the link', () => {
    const dir = fresh('main');
    writeFileSync(join(dir, 'pyproject.toml'), '[tool.ruff]\nfix = true\n[tool.pytest.ini_options]\n');
    const c = JSON.parse(fillConfigFromProject(example, dir).text);
    expect(c.sharedLinks).toEqual([]);
    expect(c.gates.quick).toEqual(['ruff check --no-fix .', 'pytest']);
    // A config copied by hand from the example gets the same; a list the owner changed is kept.
    expect(JSON.parse(fillExampleFields(example, example, dir).text).sharedLinks).toEqual([]);
    const own = JSON.stringify({ ...JSON.parse(example), sharedLinks: ['.venv'] });
    expect(JSON.parse(fillExampleFields(own, example, dir).text).sharedLinks).toEqual(['.venv']);
    // Only the root's package.json counts: one in a subfolder does not bring the root link back.
    mkdirSync(join(dir, 'web'));
    writeFileSync(join(dir, 'web', 'package.json'), '{}');
    expect(JSON.parse(fillConfigFromProject(example, dir).text).sharedLinks).toEqual([]);
    expect(JSON.parse(fillExampleFields(example, example, dir).text).sharedLinks).toEqual([]);
    writeFileSync(join(dir, 'package.json'), '{}');
    expect(JSON.parse(fillConfigFromProject(example, dir).text).sharedLinks).toEqual(['node_modules']);
    expect(JSON.parse(fillExampleFields(example, example, dir).text).sharedLinks).toEqual(['node_modules']);
    rmSync(dir, { recursive: true, force: true });
  });

  // U1 (P0-1): setup did not pass `list`, so a workspace's packages/* never expanded.
  it('expands a workspace package glob (packages/*) the way kickstart does', () => {
    const dir = fresh('main', { name: 'root', private: true, workspaces: ['packages/*'], scripts: {} });
    mkdirSync(join(dir, 'packages', 'a'), { recursive: true });
    writeFileSync(join(dir, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { test: 'vitest run' } }));
    const c = JSON.parse(fillConfigFromProject(example, dir).text);
    expect(c.gates.quick.join(' ')).toMatch(/packages\/a/);
    rmSync(dir, { recursive: true, force: true });
  });
});

// U1 (P0-1): --root .ravenseat is documented in setup.mjs's header but was missing from the known flags (exit 2).
describe('setup.mjs command line --root', () => {
  it('accepts --root .ravenseat', () => {
    const target = mkdtempSync(join(tmpdir(), 'queue-setup-rootcli-'));
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    const r = spawnSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'setup.mjs'), '--dry', '--root', '.ravenseat', '--target', target], { encoding: 'utf8', env: cleanEnv() });
    expect(r.stderr).not.toMatch(/unknown option/);
    expect(r.status).toBe(0);
    rmSync(target, { recursive: true, force: true });
  });

  // KS-S56 (RV97, KS-S52 reviewer-tests#2 L1): the isMain glue of --preset, run once for real: a usage error is exit 2
  // with presetArgs' text, and a dry run reaches presetRun with the target and exits by presetExit, writing nothing.
  it('--preset: a usage error exits 2; --dry --target prints the plan, exits 0 and writes nothing', () => {
    const target = mkdtempSync(join(tmpdir(), 'queue-setup-presetcli-'));
    try {
      const setupScript = join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'setup.mjs');
      const bad = spawnSync(process.execPath, [setupScript, '--preset'], { encoding: 'utf8', env: cleanEnv() });
      expect(bad.status).toBe(2);
      expect(bad.stderr).toMatch(/^setup: use ravenseat setup --preset <solo\|team\|unattended>/);
      writeFileSync(join(target, 'queue.config.json'), '{ "dataFolder": "data" }\n');
      mkdirSync(join(target, 'data'));
      writeFileSync(join(target, 'data', 'queue.json'), '{ "tasks": [] }\n');
      const before = readFileSync(join(target, 'queue.config.json'), 'utf8');
      const dry = spawnSync(process.execPath, [setupScript, '--preset', 'team', '--dry', '--target', target], { encoding: 'utf8', env: cleanEnv() });
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).toMatch(/^\[DRY\] Preset team/);
      expect(dry.stdout).toContain('(would write)');
      expect(readFileSync(join(target, 'queue.config.json'), 'utf8')).toBe(before);
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  // The rules of the undo are in lib/__tests__/setupUndo.test.ts; this is the command itself, with real git.
  it('--undo --apply: refused in a worktree, exit 1 on a broken settings.json, then git sees only .gitignore', () => {
    const target = mkdtempSync(join(tmpdir(), 'queue-setup-undocli-'));
    try {
      const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: target, encoding: 'utf8', env: cleanEnv() });
      const settings = join(target, '.claude', 'settings.json');
      git('init', '-q');
      mkdirSync(join(target, '.claude'));
      writeFileSync(settings, '{ "model": "opus" }\n');
      writeFileSync(join(target, 'CLAUDE.md'), '# Mine\n');
      git('add', '.');
      git('commit', '-q', '-m', 'first');
      const run = (cwd: string, ...a: string[]) => spawnSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'setup.mjs'), ...a], { cwd, encoding: 'utf8', env: cleanEnv() });
      const set = run(target, '--claude-md', '--settings');
      expect(set.status, set.stderr).toBe(0);
      const tree = join(target, '.claude', 'worktrees', 'a');
      git('worktree', 'add', '-q', tree);
      const refused = run(tree, '--undo', '--apply');
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('cannot be run from the working folder of a task');
      git('worktree', 'remove', '--force', tree);

      const written = readFileSync(settings, 'utf8');
      writeFileSync(settings, '{ broken');
      const half = run(target, '--undo', '--apply');
      expect(half.status).toBe(1);
      expect(half.stderr).toContain('NOT DONE: .claude/settings.json: does not parse');
      writeFileSync(settings, written);
      const done = run(target, '--undo', '--apply');
      expect(done.status, done.stderr).toBe(0);
      expect(git('status', '--porcelain').trim()).toBe('?? .gitignore');
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });
});

describe('kickstart missingScripts', () => {
  const K = createRequire(import.meta.url)(join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'lib', 'kickstart.js'));
  it('names scripts package.json does not have, and leaves other commands alone', () => {
    const pkg = JSON.stringify({ scripts: { test: 'x', lint: 'y' } });
    expect(K.missingScripts(['npm test', 'npm run lint', 'npm run build', 'npx tsc', 'pytest', 'yarn lint'], pkg)).toEqual(['npm run build']);
    expect(K.missingScripts(['npm test'], null)).toEqual(['npm test']);
  });
});

// IN-2b #12: setup names a missing git repo, first commit or identity before anything else, in one ask, and runs none
// of the git steps itself. The global and system git config are switched off for these tests (env only, never written).
describe('setup.mjs prechecks: git repo, first commit and identity', () => {
  let target: string;
  let globalFile: string;
  const saved: Record<string, string | undefined> = {};
  const KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'QUEUE_FOLDER'];
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-pre-'));
    globalFile = join(mkdtempSync(join(tmpdir(), 'queue-setup-gc-')), 'gitconfig');
    writeFileSync(globalFile, '');
    for (const k of KEYS) saved[k] = process.env[k];
    process.env.GIT_CONFIG_GLOBAL = globalFile;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    rmSync(dirname(globalFile), { recursive: true, force: true });
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const git = (...a: string[]) => execFileSync('git', ['-C', target, ...a], { stdio: 'ignore', env: cleanEnv() });
  const identity = () => {
    git('config', 'user.name', 'Test Person');
    git('config', 'user.email', 'test@example.invalid');
  };

  it('no repo: names the repo, the first commit and the identity in one line, and runs no git step', () => {
    const r = gitPrechecks(target);
    expect(r.missing).toEqual(['repo', 'commit', 'identity']);
    expect(r.line).toMatch(/^PRECHECK: /);
    expect(r.line).toContain('git init');
    expect(r.line).toContain('first commit');
    expect(r.line).toMatch(/never --global/);
    const log = setupProject({ target, dry: true });
    expect(log.precheck.missing).toEqual(['repo', 'commit', 'identity']);
    expect(existsSync(join(target, '.git'))).toBe(false);
  });

  it('a repo without a commit: names the first commit only when the identity resolves', () => {
    git('init', '-q');
    identity();
    const r = gitPrechecks(target);
    expect(r.missing).toEqual(['commit']);
    expect(r.line).not.toContain('git init');
    expect(r.line).not.toContain('user.name');
  });

  it('no identity: names user.name and user.email (local only); a full setup has nothing to say', () => {
    git('init', '-q');
    const r = gitPrechecks(target);
    expect(r.missing).toEqual(['commit', 'identity']);
    expect(r.line).toContain('git config user.name');
    expect(r.line).toContain('git config user.email');
    identity();
    git('commit', '-q', '--allow-empty', '-m', 'first');
    expect(gitPrechecks(target)).toEqual({ missing: [], line: null });
    expect(setupProject({ target, dry: true }).precheck.missing).toEqual([]);
  });
});

// IN-2b #14: --data-folder puts the queue's data where the owner wants it from the first run, and a queue.config.json
// copied by hand from the example gets the project's own values for the fields still on the example's.
describe('setup.mjs --data-folder and a config still on the example values', () => {
  let target: string;
  const before = process.env.QUEUE_FOLDER;
  const example = readFileSync(join(PLUGIN_ROOT, 'queue.config.example.json'), 'utf8');
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-df-'));
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = before;
  });
  const config = () => JSON.parse(readFileSync(join(target, 'queue.config.json'), 'utf8'));
  const ignoreLines = () => readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/);

  it('a new config gets the data folder, and .gitignore and setup-base use it', () => {
    const log = setupProject({ target, dataFolder: '.ravenseat/data' });
    expect(config().dataFolder).toBe('.ravenseat/data');
    // IN-5 item 4: no timeLog key; an unset timeLog follows dataFolder (lib/queueConfig.js resolveOwn).
    expect(config()).not.toHaveProperty('timeLog');
    expect(ignoreLines()).toContain('.ravenseat/data/');
    expect(existsSync(join(target, '.ravenseat', 'data', 'setup-base'))).toBe(true);
    expect(existsSync(join(target, 'scripts', '.queue'))).toBe(false);
    expect(log.notes.join(' | ')).toContain('queue.config.json: dataFolder .ravenseat/data');
  });

  it('--dry names the data folder in the .gitignore note and writes nothing', () => {
    const log = setupProject({ target, dataFolder: '.ravenseat/data', dry: true });
    expect(log.notes.join(' | ')).toMatch(/\.gitignore: added .*\.ravenseat\/data\//);
    expect(existsSync(join(target, 'queue.config.json'))).toBe(false);
    expect(existsSync(join(target, '.ravenseat'))).toBe(false);
  });

  it('refuses a data folder outside the project, and keeps the one of an existing config', () => {
    expect(() => setupProject({ target, dataFolder: '../elsewhere' })).toThrow(/inside the project/);
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ dataFolder: 'own-data' }));
    const log = setupProject({ target, dataFolder: '.ravenseat/data' });
    expect(config().dataFolder).toBe('own-data');
    expect(log.notes.join(' | ')).toMatch(/--data-folder not used: queue\.config\.json already has dataFolder own-data/);
  });

  it('an existing config on the example values: gates, name and areas get project values, the rest is kept', () => {
    writeFileSync(join(target, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    writeFileSync(join(target, 'queue.config.json'), example.replace('"dataFolder": "scripts/.queue"', '"dataFolder": ".ravenseat/data"'));
    const log = setupProject({ target });
    const c = config();
    expect(c.gates.quick).toEqual(['npm test']);
    expect(c.gates.full).toEqual(['npm test']);
    expect(c.projectName).toBe(basename(target));
    // IN-8: no example area is left, and no without-module area (projects with no area are the without-area group).
    expect(c.areas).toEqual([]);
    expect(c.projectAreaSuggestion).toEqual({});
    expect(c.dataFolder).toBe('.ravenseat/data');
    expect(c._baseGate).toBeTruthy();
    const notes = log.notes.join(' | ');
    expect(notes).toMatch(/queue\.config\.json: still on the example values, filled in: projectName, gates, areas/);
    // A second run finds nothing left on the example values.
    expect(setupProject({ target }).notes.join(' | ')).not.toContain('still on the example values');
  });

  it('an existing config with its own gates, name and areas is not touched', () => {
    const own = { projectName: 'mine', gates: { quick: ['make check'], full: ['make all'] }, modules: [{ oid: 'api', title: 'API' }] };
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify(own));
    const before = readFileSync(join(target, 'queue.config.json'), 'utf8');
    setupProject({ target });
    expect(readFileSync(join(target, 'queue.config.json'), 'utf8')).toBe(before);
  });
});

// IN-2b #15: someone who keeps Ravenseat local gets the settings in .claude/settings.local.json and the import line in
// CLAUDE.local.md. The default (true) stays the shared files.
describe('setup.mjs --settings local and --claude-md local', () => {
  let target: string;
  const before = process.env.QUEUE_FOLDER;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-local-'));
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = before;
  });
  const shared = () => join(target, '.claude', 'settings.json');
  const local = () => join(target, '.claude', 'settings.local.json');

  it('--settings local writes the keys and the status line to settings.local.json, and no settings.json', () => {
    mkdirSync(join(target, '.claude'));
    writeFileSync(local(), JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }));
    const notes = setupProject({ target, settings: 'local' }).notes.join(' | ');
    expect(existsSync(shared())).toBe(false);
    const l = JSON.parse(readFileSync(local(), 'utf8'));
    expect(l.permissions.allow[0]).toBe('Bash(ls)'); // PERM-5: the managed rules are appended after the owner's own
    expect(l.statusLine.command).toContain('statusline.mjs');
    expect(l.autoCompactWindow).toBeDefined();
    expect(notes).toContain('.claude/settings.local.json: added');
    // A second run has nothing to add.
    expect(setupProject({ target, settings: 'local' }).notes.join(' | ')).toContain('.claude/settings.local.json: nothing to add');
  });

  it('--settings local leaves a key the shared settings.json already sets', () => {
    mkdirSync(join(target, '.claude'));
    writeFileSync(shared(), JSON.stringify({ autoCompactWindow: 123 }));
    const before = readFileSync(shared(), 'utf8');
    setupProject({ target, settings: 'local' });
    expect(readFileSync(shared(), 'utf8')).toBe(before);
    expect(JSON.parse(readFileSync(local(), 'utf8')).autoCompactWindow).toBeUndefined();
  });

  it('--settings (default) still writes settings.json', () => {
    setupProject({ target, settings: true });
    expect(JSON.parse(readFileSync(shared(), 'utf8')).autoCompactWindow).toBeDefined();
  });

  it('--settings writes a 5 minute subagent cache, and keeps the value an install already has', () => {
    setupProject({ target, settings: true });
    expect(JSON.parse(readFileSync(shared(), 'utf8')).subagentPromptCacheTtl).toBe('5m');
    writeFileSync(shared(), JSON.stringify({ subagentPromptCacheTtl: '1h' }));
    setupProject({ target, settings: true });
    expect(JSON.parse(readFileSync(shared(), 'utf8')).subagentPromptCacheTtl).toBe('1h');
  });

  // IN-13 #2: plain --settings respects a local choice: the values already in settings.local.json, or local chosen in an
  // earlier setup (the record), keep it out of the committed settings.json, and the output names the file used.
  const record = () => join(target, 'scripts', '.queue', 'setup.json');

  it('--settings with the recommended values already in settings.local.json writes no settings.json and says so', () => {
    mkdirSync(join(target, '.claude'));
    writeFileSync(local(), JSON.stringify({ worktree: { baseRef: 'head' }, subagentPromptCacheTtl: '1h', autoCompactWindow: 300000, env: { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1' } }));
    const notes = setupProject({ target, settings: true }).notes.join(' | ');
    expect(existsSync(shared())).toBe(false);
    expect(notes).toContain('settings: .claude/settings.local.json (the recommended settings are already there)');
    expect(notes).not.toContain('.claude/settings.json:');
  });

  it('--settings after local was chosen in an earlier setup writes to settings.local.json, also with nothing set yet', () => {
    mkdirSync(join(target, 'scripts', '.queue'), { recursive: true });
    writeFileSync(record(), JSON.stringify({ pluginVersion: '0.1.0', at: '2026-01-01T00:00:00.000Z', settings: 'local' }));
    const notes = setupProject({ target, settings: true }).notes.join(' | ');
    expect(existsSync(shared())).toBe(false);
    expect(JSON.parse(readFileSync(local(), 'utf8')).autoCompactWindow).toBeDefined();
    expect(notes).toContain('settings: .claude/settings.local.json (local was chosen in an earlier setup)');
    expect(JSON.parse(readFileSync(record(), 'utf8')).settings).toBe('local');
  });

  it('--settings local is remembered in the record, and the default path stays the shared file and says so', () => {
    setupProject({ target, settings: 'local' });
    expect(JSON.parse(readFileSync(record(), 'utf8')).settings).toBe('local');
    rmSync(join(target, 'scripts'), { recursive: true, force: true });
    rmSync(join(target, '.claude'), { recursive: true, force: true });
    const notes = setupProject({ target, settings: true }).notes.join(' | ');
    expect(JSON.parse(readFileSync(shared(), 'utf8')).autoCompactWindow).toBeDefined();
    expect(notes).toContain('.claude/settings.json: added');
    expect(JSON.parse(readFileSync(record(), 'utf8')).settings).toBe('shared');
  });

  it('--claude-md local writes CLAUDE.local.md and leaves CLAUDE.md alone; either file counts as importing', () => {
    writeFileSync(join(target, 'CLAUDE.md'), '# Project\n');
    const notes = setupProject({ target, claudeMd: 'local' }).notes.join(' | ');
    expect(readFileSync(join(target, 'CLAUDE.md'), 'utf8')).toBe('# Project\n');
    expect(readFileSync(join(target, 'CLAUDE.local.md'), 'utf8')).toBe('@CLAUDE.queue.md\n');
    expect(notes).toContain('CLAUDE.local.md: added @CLAUDE.queue.md');
    expect(setupProject({ target, claudeMd: true }).notes.join(' | ')).toContain('CLAUDE.local.md: already imports CLAUDE.queue.md');
    expect(readFileSync(join(target, 'CLAUDE.md'), 'utf8')).toBe('# Project\n');
  });
});

// IN-2b #19: a line is added to .gitignore only when the project's own rules do not ignore the path yet (git
// check-ignore, not the text). A path only the global gitignore ignores still gets its line: a clone has no global file.
describe('setup.mjs .gitignore: paths git already ignores are skipped', () => {
  let target: string;
  let home: string;
  const saved: Record<string, string | undefined> = {};
  const KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'QUEUE_FOLDER'];
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-ci-'));
    home = mkdtempSync(join(tmpdir(), 'queue-setup-ci-home-'));
    for (const k of KEYS) saved[k] = process.env[k];
    writeFileSync(join(home, 'gitconfig'), '');
    process.env.GIT_CONFIG_GLOBAL = join(home, 'gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    delete process.env.QUEUE_FOLDER;
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const lines = () => readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/);

  it('a parent folder already ignored: the data folder line is not added', () => {
    writeFileSync(join(target, '.gitignore'), '.ravenseat/\n');
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ dataFolder: '.ravenseat/data' }));
    const log = setupProject({ target });
    expect(lines()).not.toContain('.ravenseat/data/');
    expect(log.notes.join(' | ')).not.toMatch(/\.gitignore: added [^|]*\.ravenseat\/data\//);
    // The negation is never skipped, and the rest is added as before.
    expect(lines()).toContain('!.env.example');
    expect(lines()).toContain('scripts/.queue/');
  });

  it('a path only the global gitignore ignores still gets its line', () => {
    writeFileSync(join(home, 'ignore'), 'scripts/.queue/\n');
    writeFileSync(join(home, 'gitconfig'), `[core]\n\texcludesFile = ${join(home, 'ignore').split('\\').join('/')}\n`);
    setupProject({ target });
    expect(lines()).toContain('scripts/.queue/');
  });

  it('gitWouldCommit: a file the project ignores is not committed, a tracked or plain one is (finding #20)', () => {
    writeFileSync(join(target, 'queue.config.json'), '{}');
    expect(gitWouldCommit(target, 'queue.config.json')).toBe(true);
    writeFileSync(join(target, '.gitignore'), 'queue.config.json\n');
    expect(gitWouldCommit(target, 'queue.config.json')).toBe(false);
    // Tracked although ignored: a change still needs a commit.
    execFileSync('git', ['add', '-f', 'queue.config.json'], { cwd: target, env: cleanEnv() });
    expect(gitWouldCommit(target, 'queue.config.json')).toBe(true);
    // Not a git repo: no commit to remember.
    const plain = mkdtempSync(join(tmpdir(), 'queue-setup-plain-'));
    try {
      expect(gitWouldCommit(plain, 'queue.config.json')).toBe(false);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

// IGNORE-LINES-1: what `git add -A` would take after each way in, asked of git itself, with files a used project has.
describe('the private files are ignored on every way in', () => {
  const ORCH = join(PLUGIN_ROOT, 'scripts', 'orchestrator');
  let tmp: string;
  let target: string;
  let env: NodeJS.ProcessEnv;
  const saved: Record<string, string | undefined> = {};
  const KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'QUEUE_FOLDER'];
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'queue-ignore-'));
    target = join(tmp, 'project');
    copyRepo(target);
    writeFileSync(join(tmp, 'gitconfig'), '');
    env = cleanGitEnv({ GIT_CONFIG_GLOBAL: join(tmp, 'gitconfig'), HOME: tmp, USERPROFILE: tmp, CLAUDE_PROJECT_DIR: undefined, QUEUE_DOCTOR_CHECKS: 'gitignore' });
    for (const k of KEYS) saved[k] = process.env[k];
    process.env.GIT_CONFIG_GLOBAL = join(tmp, 'gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const put = (root: string, files: Record<string, string>) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: target, env, encoding: 'utf8', windowsHide: true });
  const wouldAdd = () => git('add', '-A', '-n').split('\n').filter(Boolean).map((l) => l.replace(/^add '(.*)'$/, '$1'));
  const ravenseat = (...args: string[]) => {
    const r = spawnSync(process.execPath, [join(ORCH, 'queue.mjs'), ...args], { cwd: target, env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
    return { code: r.status, text: r.stdout + r.stderr };
  };
  const ignoreText = () => readFileSync(join(target, '.gitignore'), 'utf8');
  /** Rules that stand twice; the comment above a later addition is no rule. */
  const linesTwice = () => ignoreText().split(/\r?\n/).filter((l, i, all) => l.trim() && !l.startsWith('#') && all.indexOf(l) !== i);
  const moveData = () => {
    const file = join(target, 'queue.config.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), dataFolder: 'queue-data' }));
    renameSync(join(target, 'scripts', '.queue'), join(target, 'queue-data'));
  };
  /** clientSetup with a small plugin: Antigravity's setup refuses a plugin folder in a worktree, where this test may run. */
  const antigravity = (...args: string[]) => {
    const pluginRoot = join(tmp, 'rs');
    put(pluginRoot, {
      '.claude-plugin/plugin.json': '{"name":"ravenseat","version":"9.9.9"}',
      'skills/queue/SKILL.md': '---\nname: queue\ndescription: Q.\n---\n\nRun it.\n',
      'agents/track.md': '---\nname: track\ndescription: T.\ntools: Read\n---\n\nBody.\n',
      'scripts/orchestrator/lib/clients/antigravity/ORCHESTRATOR.md': '# Rules\n',
    });
    const lines: string[] = [];
    const say = (l: string) => lines.push(l);
    const code = clientSetup({ args: ['--client', 'antigravity', ...args], pluginRoot, projectRoot: target, dataFolder: 'scripts/.queue', home: join(tmp, 'home'), policyReady: () => true, out: say, err: say });
    return { code, text: lines.join('\n') };
  };

  it('after init only, git add -A lists no data folder file and no personal file', () => {
    put(target, { '.claude/settings.local.json': '{}', 'CLAUDE.local.md': 'mine\n', '.ravenseat/hooks/linear-sync.json': '{}', '.ravenseat/hooks/linear-sync.json.lock': '', '.ravenseat/hooks/linear-sync.mjs': '//\n' });
    const r = ravenseat('init');
    expect(r.code, r.text).toBe(0);
    expect(r.text.match(/ backup restore <repo or path>/g)).toHaveLength(1);
    expect(existsSync(join(target, 'scripts', '.queue', 'queue.json'))).toBe(true);
    expect(wouldAdd().sort()).toEqual(['.gitignore', '.ravenseat/hooks/linear-sync.mjs', 'queue.config.json']);
  });

  it("a no to the backup given before Antigravity's setup counts there too", () => {
    seedQueue(join(target, 'scripts', '.queue'), { extra: { checksPanel: { dismissed: ['queue-backup'] } } });
    const r = antigravity('--apply');
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/^TIP: /m);
    expect(r.text).not.toMatch(/^- backup/m);
  });

  it("Antigravity's setup without --apply leaves nothing in the project, and says what it would add to .gitignore", () => {
    for (const args of [[], ['--apply', '--dry']]) {
      const r = antigravity(...args);
      expect(r.code, r.text).toBe(0);
      expect(r.text).toMatch(/^\[DRY\] \.gitignore: would add .*scripts\/\.queue\//m);
      expect(r.text).toContain('  plugin.json');
      expect(r.text).not.toContain('ravenseat-antigravity-'); // the temp build folder is gone again, so no line names it
      expect(wouldAdd()).toEqual([]);
      expect(existsSync(join(target, 'scripts'))).toBe(false);
    }
  });

  it("Antigravity's setup with --apply ignores its build and backups; the undo keeps the lines and says so; a usage error writes nothing", () => {
    expect(antigravity('--apply', '--nope').code).toBe(2);
    expect(existsSync(join(target, '.gitignore'))).toBe(false);
    const r = antigravity('--apply');
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/^\.gitignore: added .*scripts\/\.queue\//m);
    expect(existsSync(join(target, 'scripts', '.queue', 'antigravity', 'build'))).toBe(true);
    expect(wouldAdd()).toEqual(['.gitignore']);
    const undo = antigravity('--undo', /--undo (\S+) --apply/.exec(r.text)![1], '--apply');
    expect(undo.code, undo.text).toBe(0);
    expect(undo.text).toMatch(/\.gitignore: Ravenseat's lines stay/);
    expect(wouldAdd()).toEqual(['.gitignore']);
  });

  it('a data folder moved by hand: doctor names its first file, init ignores it, and no line comes twice', () => {
    writeFileSync(join(target, '.gitignore'), 'dist/\n# mine\n!keep.log');
    expect(ravenseat('init').code).toBe(0);
    moveData();
    expect(wouldAdd()).toContain('queue-data/queue.json');
    expect(ravenseat('doctor').text).toMatch(/found something to look at.*First: queue-data\/\S+/);
    const again = ravenseat('init');
    expect(again.code, again.text).toBe(0);
    expect(again.text).toContain('already exists');
    expect(wouldAdd().sort()).toEqual(['.gitignore', 'queue.config.json']);
    expect(ravenseat('doctor').text).not.toMatch(/found something to look at/);
    const text = ignoreText();
    expect(text.startsWith('dist/\n# mine\n!keep.log\n')).toBe(true);
    expect(ravenseat('init').text).not.toContain('to .gitignore');
    expect(ignoreText()).toBe(text);
    expect(linesTwice()).toEqual([]);
  });

  // SCAN-SETUP-1 (H4, H5): no manifest at the root gave empty gates, and a script was proposed by its name alone.
  it('the parts in subfolders: setup proposes their checks, names the script it left out, and the real doctor accepts the gates', () => {
    put(target, {
      'frontend/package.json': JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint . --fix' } }),
      'backend/pyproject.toml': '[tool.pytest.ini_options]\n',
      'backend/gradlew': '',
      'bin/pytest': '',
      'bin/pytest.exe': '',
    });
    const notes = setupProject({ target, home: join(tmp, 'home'), env: {} }).notes.join(' | ');
    const file = join(target, 'queue.config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    expect(config.gates).toMatchObject({ quick: ['cd backend && pytest', 'cd frontend && npm test'], full: ['cd backend && pytest', 'cd frontend && npm test'] });
    expect(config.sharedLinks).toEqual(['frontend/node_modules']);
    expect(notes).toContain('lint in frontend/package.json (eslint . --fix)');
    // H7: a relative program after a cd is looked for in that folder.
    writeFileSync(file, JSON.stringify({ ...config, gates: { ...config.gates, quick: [...config.gates.quick, 'cd backend && ./gradlew test'] } }));
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    env = { ...env, QUEUE_DOCTOR_CHECKS: 'gates', [pathKey]: `${join(target, 'bin')}${delimiter}${env[pathKey]}` };
    const r = ravenseat('doctor');
    expect(r.text).toMatch(/gates/);
    expect(r.text).not.toMatch(/not found|not in package\.json|gates are empty/);
  });

  it('setup twice, and init after it, give no line twice', () => {
    setupProject({ target, claudeMd: 'local' });
    const first = ignoreText();
    expect(wouldAdd()).not.toContain('CLAUDE.local.md');
    setupProject({ target });
    expect(ravenseat('init').code).toBe(0);
    expect(ignoreText()).toBe(first);
    expect(linesTwice()).toEqual([]);
  });

  it('a .gitignore that cannot be written: setup and init say it with the lines, and go on', () => {
    mkdirSync(join(target, '.gitignore')); // a folder in its place: no read or write of it works
    const notes = setupProject({ target }).notes.join('\n');
    expect(notes).toMatch(/\.gitignore: could not be written \(.+\).*scripts\/\.queue\//);
    expect(existsSync(join(target, 'CLAUDE.queue.md'))).toBe(true);
    const r = ravenseat('init');
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/\.gitignore: could not be written/);
    expect(existsSync(join(target, 'scripts', '.queue', 'queue.json'))).toBe(true);
  });

  it("Codex's setup prints no notes, so there a .gitignore that cannot be written stops it and takes the project files back", () => {
    const file = join(target, '.gitignore');
    writeFileSync(file, 'dist/\n');
    chmodSync(file, 0o444);
    const lines: string[] = [];
    const say = (l: string) => lines.push(l);
    try {
      const code = clientSetup({ args: ['--client', 'codex', '--apply'], pluginRoot: PLUGIN_ROOT, projectRoot: target, dataFolder: 'scripts/.queue', env: { CODEX_HOME: join(tmp, 'codex') }, home: tmp, out: say, err: say });
      expect(code, lines.join('\n')).toBe(1);
      expect(lines.join('\n')).toMatch(/\.gitignore: could not be written/);
      expect(existsSync(join(target, 'queue.config.json'))).toBe(false);
      expect(ignoreText()).toBe('dist/\n');
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it('a file git already tracks stays tracked, and doctor names it', () => {
    put(target, { 'scripts/.queue/old.json': '{}' });
    git('add', '-f', 'scripts/.queue/old.json');
    setupProject({ target });
    expect(ravenseat('init').code).toBe(0);
    expect(git('ls-files', 'scripts').trim()).toBe('scripts/.queue/old.json');
    expect(ravenseat('doctor').text).toContain('First: scripts/.queue/old.json');
  });
});

// IN-5 item 6: --root .ravenseat writes the one-folder layout (lib/projectRoot.js configHome decides where it lives).
describe('setup.mjs --root .ravenseat (the one-folder layout)', () => {
  let target: string;
  const before = process.env.QUEUE_FOLDER;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-root-'));
    execFileSync('git', ['init', '-q'], { cwd: target, env: cleanEnv() });
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = before;
  });
  const folder = (...p: string[]) => join(target, '.ravenseat', ...p);

  it('writes config, rules and docs under .ravenseat/, the data folder in it, and the import line to it', () => {
    const log = setupProject({ target, root: '.ravenseat', claudeMd: true });
    expect(existsSync(join(target, 'queue.config.json'))).toBe(false);
    expect(existsSync(join(target, 'CLAUDE.queue.md'))).toBe(false);
    expect(existsSync(join(target, 'docs', 'queue'))).toBe(false);
    expect(JSON.parse(readFileSync(folder('queue.config.json'), 'utf8')).dataFolder).toBe('.ravenseat/data');
    expect(existsSync(folder('CLAUDE.queue.md'))).toBe(true);
    expect(existsSync(folder('queue', 'mission-template.md'))).toBe(true);
    expect(existsSync(folder('data', 'setup-base'))).toBe(true);
    expect(readFileSync(join(target, '.gitignore'), 'utf8').split(/\r?\n/)).toContain('.ravenseat/data/');
    expect(readFileSync(join(target, 'CLAUDE.md'), 'utf8')).toContain('@.ravenseat/CLAUDE.queue.md');
    expect(log.copied).toContain('.ravenseat/CLAUDE.queue.md');
  });

  it('a second run without --root keeps the folder layout, and counts the folder import line', () => {
    setupProject({ target, root: '.ravenseat', claudeMd: true });
    const log = setupProject({ target, claudeMd: true });
    expect(existsSync(join(target, 'queue.config.json'))).toBe(false);
    expect(log.notes.join(' | ')).toContain('CLAUDE.md: already imports CLAUDE.queue.md');
    expect(readFileSync(join(target, 'CLAUDE.md'), 'utf8').match(/@/g)).toHaveLength(1);
  });

  it('--dry on a new project names the folder import line, before any config exists (delta review L1)', () => {
    const log = setupProject({ target, root: '.ravenseat', claudeMd: true, dry: true });
    expect(log.notes.join(' | ')).toContain('CLAUDE.md: added @.ravenseat/CLAUDE.queue.md');
    expect(existsSync(join(target, 'CLAUDE.md'))).toBe(false);
  });

  it("the root layout's import line does not count in the folder layout: setup adds the folder line (review L1)", () => {
    setupProject({ target, root: '.ravenseat' });
    writeFileSync(join(target, 'CLAUDE.md'), '@CLAUDE.queue.md\n');
    const log = setupProject({ target, claudeMd: true });
    expect(log.notes.join(' | ')).not.toContain('already imports');
    expect(readFileSync(join(target, 'CLAUDE.md'), 'utf8')).toContain('@.ravenseat/CLAUDE.queue.md');
  });

  it('an existing root config wins: --root is named as not used and nothing is written under .ravenseat/', () => {
    writeFileSync(join(target, 'queue.config.json'), JSON.stringify({ projectName: 'mine' }));
    const log = setupProject({ target, root: '.ravenseat' });
    expect(existsSync(folder('queue.config.json'))).toBe(false);
    expect(existsSync(join(target, 'CLAUDE.queue.md'))).toBe(true);
    expect(log.notes.join(' | ')).toMatch(/--root not used: queue\.config\.json already lies at the project root/);
  });

  it('refuses another folder name', () => {
    expect(() => setupProject({ target, root: 'elsewhere' })).toThrow(/--root .*\.ravenseat/);
  });

  it('B8-4: --ci writes a workflow that reads .ravenseat/queue.config.json, the file setup wrote', () => {
    const config = process.env.QUEUE_CONFIG;
    delete process.env.QUEUE_CONFIG;
    try {
      setupProject({ target, root: '.ravenseat', ci: true });
      const text = readFileSync(join(target, '.github', 'workflows', 'ravenseat-gates.yml'), 'utf8');
      expect(existsSync(folder('queue.config.json'))).toBe(true);
      expect(text).toMatch(/CONFIG_FILE: '\.ravenseat\/queue\.config\.json'/);
      expect(text).not.toContain('__CONFIG_FILE__');
      expect(text).not.toMatch(/CONFIG_FILE: 'queue\.config\.json'/);
    } finally {
      if (config !== undefined) process.env.QUEUE_CONFIG = config;
    }
  });
});

// SETUP-SRC (FR-44, FEEDBACK #22): `setup` in the plugin's own source repo wrote CLAUDE.queue.md and 17 doc copies next
// to their originals, where they went stale and agents read them. There steps 2 and 3 copy nothing and say so in one
// line; an existing copy is left as it is. A normal project still gets the owned copies, and --update still merges.
describe('setup.mjs in the plugin source repo (SETUP-SRC)', () => {
  let target: string;
  const SM = createRequire(import.meta.url)(join(PLUGIN_ROOT, 'scripts', 'orchestrator', 'lib', 'setupMerge.js'));
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-src-'));
  });
  afterEach(() => rmSync(target, { recursive: true, force: true }));

  it('red first: the source repo gets no CLAUDE.queue.md and no doc copies, and one line says why', () => {
    mkdirSync(join(target, 'plugin', '.claude-plugin'), { recursive: true });
    writeFileSync(join(target, 'plugin', '.claude-plugin', 'plugin.json'), '{"name":"ravenseat","version":"0.0.0"}');
    mkdirSync(join(target, 'docs', 'queue'), { recursive: true });
    writeFileSync(join(target, 'docs', 'queue', 'guide.md'), 'an old copy\n');
    const log = setupProject({ target, settings: true });
    expect(existsSync(join(target, 'CLAUDE.queue.md'))).toBe(false);
    expect(existsSync(join(target, 'docs', 'queue', 'mission-template.md'))).toBe(false);
    expect(log.copied.filter((f: string) => f.startsWith('docs/') || f === 'CLAUDE.queue.md')).toEqual([]);
    expect(log.notes.filter((n: string) => n === PLUGIN_SOURCE_NOTE)).toHaveLength(1);
    // An existing copy is never deleted or changed.
    expect(readFileSync(join(target, 'docs', 'queue', 'guide.md'), 'utf8')).toBe('an old copy\n');
    expect(refreshCopies(target)).toEqual({ refreshed: [], edited: [] });
    expect(existsSync(join(target, 'queue.config.json'))).toBe(true);
  });

  it('a normal project gets the mission template and CLAUDE.queue.md', () => {
    const log = setupProject({ target });
    expect(existsSync(join(target, 'CLAUDE.queue.md'))).toBe(true);
    expect(existsSync(join(target, 'docs', 'queue', 'mission-template.md'))).toBe(true);
    expect(log.copied).toEqual(expect.arrayContaining(['CLAUDE.queue.md', 'docs/queue/mission-template.md']));
    expect(log.notes).not.toContain(PLUGIN_SOURCE_NOTE);
  });

  it('--update still merges an edited copy with the plugin change', () => {
    setupProject({ target });
    const name = 'docs/queue/mission-template.md';
    const file = join(target, 'docs', 'queue', 'mission-template.md');
    const plugin = readFileSync(join(PLUGIN_ROOT, 'docs', 'mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
    // The base setup wrote earlier lacked the plugin's last line; the owner added a line at the top since.
    const lines = plugin.trimEnd().split('\n');
    const older = `${lines.slice(0, -1).join('\n')}\n`;
    const data = dirname(setupRecordFile(target));
    SM.writeBase(data, name, older);
    writeFileSync(file, `OWNER LINE\n${older}`);
    const log = setupProject({ target, update: true });
    expect(log.merged).toContain(name);
    const after = readFileSync(file, 'utf8');
    expect(after.startsWith('OWNER LINE\n')).toBe(true);
    expect(after).toContain(lines[lines.length - 1]);
  });
});

// HOOK-FAILCLOSED-1: the shipped permissions.deny rules (a second layer under the push guard). The rules stop a forced
// push, a +refspec, a branch delete and --mirror and no plain push; setup merges them into an existing deny list as a
// union and records them, takes a rule the plugin no longer ships out again, and a local permissions key alone does not
// send plain --settings to the local file (settingsChoice).
describe('setup.mjs: the shipped permissions.deny rules', () => {
  let target: string;
  const before = process.env.QUEUE_FOLDER;
  const shipped: string[] = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'settings.queue.json'), 'utf8')).permissions.deny;
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-deny-'));
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    if (before === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = before;
  });
  const settings = () => JSON.parse(readFileSync(join(target, '.claude', 'settings.json'), 'utf8'));

  /** Claude Code's wildcard: `*` is any text, spaces too; the rule matches the whole command. */
  const matches = (tool: string, command: string) =>
    shipped.some((rule) => {
      const m = /^(\w+)\((.*)\)$/.exec(rule);
      if (!m || m[1] !== tool) return false;
      const re = new RegExp(`^${m[2].replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
      return re.test(command);
    });

  it.each([
    'git push --force',
    'git push --force origin main',
    'git push origin main --force-with-lease',
    'git push -f origin main',
    'git push origin main -f',
    'git push origin +main',
    'git push origin HEAD:+main',
    'git push --delete origin feature',
    'git push -d origin feature',
    'git push origin -d feature',
    'git push origin :feature',
    'git push --mirror origin',
  ])('denies %s (Bash and PowerShell)', (command) => {
    expect(matches('Bash', command)).toBe(true);
    expect(matches('PowerShell', command)).toBe(true);
  });

  it.each([
    'git push',
    'git push origin main',
    'git push -u origin feature',
    'git push -u origin feat-docs',
    'git push origin feat-fix',
    'git push origin HEAD:main',
    'git push --follow-tags origin main',
    'git push --dry-run origin main',
    'git push origin v1.2+build',
  ])('lets %s through', (command) => {
    expect(matches('Bash', command)).toBe(false);
    expect(matches('PowerShell', command)).toBe(false);
  });

  it('every Bash rule has its PowerShell twin', () => {
    const bash = shipped.filter((r) => r.startsWith('Bash(')).map((r) => r.slice(5));
    const ps = shipped.filter((r) => r.startsWith('PowerShell(')).map((r) => r.slice(11));
    expect(bash.length).toBeGreaterThan(0);
    expect(ps).toEqual(bash);
  });

  it('adds the rules to an existing deny list as a union, keeps the owner rules, and records only its own', () => {
    mkdirSync(join(target, '.claude'));
    const owner = ['Bash(rm -rf *)', shipped[0]];
    writeFileSync(join(target, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(ls)'], deny: owner } }));
    mergeSettings(target, { keys: true });
    const deny: string[] = settings().permissions.deny;
    expect(deny.slice(0, 2)).toEqual(owner);
    expect(new Set(deny).size).toBe(deny.length);
    for (const r of shipped) expect(deny).toContain(r);
    expect(settings().permissions.allow).toEqual(['Bash(ls)']);
    const record = JSON.parse(readFileSync(denyRecord(), 'utf8'));
    expect(record.deny).toEqual(shipped.slice(1)); // shipped[0] was the owner's already: never recorded
    // A second run adds nothing.
    expect(mergeSettings(target, { keys: true }).join('\n')).not.toContain('permissions.deny');
  });

  it('takes out a recorded rule the plugin no longer ships, never an owner rule', () => {
    mkdirSync(join(target, '.claude'));
    const old = 'Bash(git push --old-rule*)';
    writeFileSync(join(target, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm -rf *)', old, 'Bash(owner rule)'] } }));
    mkdirSync(dirname(denyRecord()), { recursive: true });
    writeFileSync(denyRecord(), JSON.stringify({ version: 1, deny: [old] }));
    const notes = mergeSettings(target, { keys: true }).join('\n');
    expect(notes).toContain(`removed permissions.deny rules no longer shipped: ${old}`);
    const deny: string[] = settings().permissions.deny;
    expect(deny).not.toContain(old);
    expect(deny.slice(0, 2)).toEqual(['Bash(rm -rf *)', 'Bash(owner rule)']);
    expect(JSON.parse(readFileSync(denyRecord(), 'utf8')).deny).not.toContain(old);
  });

  it('a deny that is not a list is left alone with a note', () => {
    mkdirSync(join(target, '.claude'));
    writeFileSync(join(target, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: 'x' } }));
    expect(mergeSettings(target, { keys: true }).join('\n')).toContain('permissions.deny: not a list');
    expect(settings().permissions.deny).toBe('x');
  });

  it('a local permissions key alone does not send plain --settings to the local file (settingsChoice)', () => {
    mkdirSync(join(target, '.claude'));
    writeFileSync(join(target, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }));
    expect(settingsChoice(target).local).toBe(false);
    // A recommended key of ours in the local file still does.
    writeFileSync(join(target, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, autoCompactWindow: 1 }));
    expect(settingsChoice(target).local).toBe(true);
  });

  const denyRecord = () => denyRecordFile(target);
});

// cicd-RV83 / KS-S52 fix round 1: the real paths the unit tests stand in for. setupProject with git, $schema through
// setupProject, a second real `setup --upgrade`, and a worktree.copyFiles file kept out of a commit and a review package.
describe('real paths: $schema, a second upgrade, and copied files with real git', () => {
  const req = createRequire(import.meta.url);
  let target: string;
  let home: string;
  const saved = process.env.QUEUE_FOLDER;
  const env = cleanEnvNoGit();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, env, encoding: 'utf8' });
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'queue-setup-real-'));
    home = mkdtempSync(join(tmpdir(), 'queue-setup-real-home-'));
    delete process.env.QUEUE_FOLDER;
    git(target, 'init', '-q', '-b', 'main');
  });
  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    if (saved === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = saved;
  });
  const config = () => JSON.parse(readFileSync(join(target, 'queue.config.json'), 'utf8'));

  it('setupProject: a new config gets $schema; an existing one only with --settings, and an own $schema is kept', () => {
    setupProject({ target, home, env: {} });
    expect(typeof config().$schema).toBe('string');
    writeFileSync(join(target, 'queue.config.json'), '{\n  "projectName": "demo"\n}\n');
    setupProject({ target, home, env: {} });
    expect(config().$schema).toBeUndefined();
    setupProject({ target, settings: true, home, env: {} });
    expect(typeof config().$schema).toBe('string');
    writeFileSync(join(target, 'queue.config.json'), '{\n  "$schema": "./mine.json",\n  "projectName": "demo"\n}\n');
    setupProject({ target, settings: true, home, env: {} });
    expect(config().$schema).toBe('./mine.json');
  });

  it('setup --upgrade with the real setupProject and commit check: the second run changes nothing', () => {
    const UF = req('../../../plugin/scripts/orchestrator/lib/upgradeFlow.js');
    setupProject({ target, home, env: {} });
    writeFileSync(join(target, 'CLAUDE.queue.md'), '# old rules\n');
    mkdirSync(join(target, 'scripts', '.queue'), { recursive: true });
    writeFileSync(setupRecordFile(target), JSON.stringify({ pluginVersion: '0.0.1', at: '2026-01-01T00:00:00.000Z', settings: 'shared' }));
    const steps = { setupProject, mergeSettings, removeLocalHookDuplicates, syncPermissions, settingsChoice, recordSetupVersion, setupRecordFile, copyPairs };
    const run = () => UF.runUpgrade({ target, pluginRoot: PLUGIN_ROOT, steps, facts: null, home, env: { CLAUDE_CONFIG_DIR: join(home, '.claude') } });
    const first = run();
    expect(first.exit).toBe(0);
    expect(first.changed.length).toBeGreaterThan(0);
    const second = run();
    expect(second.exit).toBe(0);
    expect(second.changed).toEqual([]);
    expect(second.lines.join('\n')).toContain('Nothing to change');
    expect(second.lines.some((l: string) => l.trim().startsWith('commit:'))).toBe(false);
  });

  // SCAN-SETUP-1 (H3): the upgrade runs by itself, and put back every setting the user had taken out.
  it('setup --upgrade leaves out a plain setting the user removed, also a second time; the deny rules and a deleted file come back', () => {
    const UF = req('../../../plugin/scripts/orchestrator/lib/upgradeFlow.js');
    const steps = { setupProject, mergeSettings, removeLocalHookDuplicates, syncPermissions, settingsChoice, recordSetupVersion, setupRecordFile, copyPairs };
    const upgrade = () => UF.runUpgrade({ target, pluginRoot: PLUGIN_ROOT, steps, facts: null, home, env: { CLAUDE_CONFIG_DIR: join(home, '.claude') } });
    const file = join(target, '.claude', 'settings.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    const { _comment, ...shipped } = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'settings.queue.json'), 'utf8'));
    expect(_comment).toBeTruthy();
    setupProject({ target, settings: true, home, env: {} });
    writeFileSync(file, JSON.stringify({ ...read(), autoCompactWindow: undefined, env: {}, permissions: { deny: [] } }));
    for (let round = 0; round < 2; round++) {
      const lines = upgrade().lines.join('\n');
      expect(read().autoCompactWindow, `round ${round}`).toBeUndefined();
      expect(read().env).toEqual({});
      expect(read().worktree).toEqual(shipped.worktree);
      expect(read().permissions.deny).toEqual(shipped.permissions.deny);
      expect(lines).toContain('left out, since you removed it: autoCompactWindow, env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH');
    }
    // A record from before this list, as in an install of today: the setting is added as before.
    const { written, ...old } = JSON.parse(readFileSync(setupRecordFile(target), 'utf8'));
    expect(written.shared).toContain('autoCompactWindow');
    writeFileSync(setupRecordFile(target), JSON.stringify(old));
    upgrade();
    expect(read().autoCompactWindow).toBe(shipped.autoCompactWindow);
    rmSync(file);
    upgrade();
    expect(read().autoCompactWindow).toBe(shipped.autoCompactWindow);
  });

  it('a copied file never reaches a commit, and a force-added one never reaches the review package', () => {
    const WS = req('../../../plugin/scripts/orchestrator/lib/worktreeSetup.js');
    const RI = req('../../../plugin/scripts/orchestrator/lib/reviewIndex.js');
    const list = ['.env.local'];
    const secret = 'fake-pass=hunter2';
    writeFileSync(join(target, '.gitignore'), '.env.local\n');
    writeFileSync(join(target, 'README.md'), 'demo\n');
    git(target, 'add', '-A');
    git(target, 'commit', '-q', '-m', 'base');
    writeFileSync(join(target, '.env.local'), `${secret}\n`);
    const wt = join(home, 'wt');
    git(target, 'worktree', 'add', '-q', '-b', 'feat', wt);
    // The real copy, with git's own answers (ignored and untracked).
    expect(WS.copyFiles({ main: target, worktree: wt, list }).copied).toEqual(['.env.local']);
    expect(readFileSync(join(wt, '.env.local'), 'utf8')).toContain(secret);
    // KS-S56 (RV97 L2): copyFiles' own refusal, not only .gitignore plus `git add -A`: a listed file git does not
    // ignore is never copied, so a later `git add -A` could not pick it up.
    writeFileSync(join(target, 'notes.local'), `${secret}\n`);
    const plain = WS.copyFiles({ main: target, worktree: wt, list: ['notes.local'] });
    expect(plain.copied).toEqual([]);
    expect(plain.refused).toEqual([{ path: 'notes.local', reason: 'git does not ignore it in the worktree' }]);
    expect(existsSync(join(wt, 'notes.local'))).toBe(false);
    writeFileSync(join(wt, 'feature.txt'), 'work\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'work');
    expect(git(target, 'diff', '--name-only', 'main...feat').trim().split('\n')).toEqual(['feature.txt']);
    // An agent that force-adds it: the branch diff holds it, the review package built from the real diff does not.
    git(wt, 'add', '-f', '.env.local');
    git(wt, 'commit', '-q', '-m', 'oops');
    const diff = git(target, '-c', 'core.quotepath=off', 'diff', 'main...feat');
    expect(diff).toContain(secret);
    const pkg = join(home, 'pkg');
    const { entries } = RI.writeReviewIndex({ folder: pkg, diff: WS.stripCopiedFromDiff(diff, list) });
    expect(entries.map((e: { file: string }) => e.file)).toEqual(['feature.txt']);
    const files = (dir: string): string[] =>
      req('node:fs').readdirSync(dir, { withFileTypes: true }).flatMap((e: { name: string; isDirectory: () => boolean }) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    for (const f of files(pkg)) expect(readFileSync(f, 'utf8'), f).not.toContain(secret);
    expect(WS.copiedFileViolations([{ status: 'A', paths: ['.env.local'] }], list)).toHaveLength(1);
  });
});
