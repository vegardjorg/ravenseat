// =============================================================
// agentGuard.test.ts: which agent types get the agent guards (owner decision B3, review 2026-11-11 S7; Q-U2, owner
// 12.12; lib/agentGuard.js).
//
// Locks: (0) Q-U2: by default only the queue's own agent types are guarded, and the user's own subagents
// (general-purpose, Explore, custom) work like the main session; (1) with agentGuard.enabled on (B3, opt-in), an agent
// type outside the queue's own gets the push, network, queue CLI and write guards; (2) agentGuard.except takes such a
// type out, never the queue's own types (the floor); (3) the main session (no agent_type) and a main session started
// with --agent (an agent_type but no agent_id) stay unguarded; (4) what a read-only helper the queue starts (the
// Explore agents of the plans skill) needs still runs: reading git, files and the queue's read-only views; (5) the
// hooks end to end read the setting from queue.config.json; (6) the setting has a registry row, and doctor names an
// exception.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const AG = require('../../../../plugin/scripts/orchestrator/lib/agentGuard.js');
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
const WG = require('../../../../plugin/scripts/orchestrator/lib/writeGuard.js');
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const STD = { baseBranch: 'main', migrations: {}, deployCommands: [], knownPackage: () => true };
const QUEUE_TYPES = new Set(['reviewer', 'reviewer-security', 'ask', 'triage']);
/** agentGuard.enabled on: every subagent is guarded (B3, opt-in since Q-U2). */
const ON = { enabled: true };
const decision = (command: string, context: Record<string, unknown> = {}) =>
  PG.assess(command, { ...STD, guardedTypes: QUEUE_TYPES, ...context })?.decision ?? null;
const FOLDER = path.resolve(os.tmpdir(), 'ravenseat-agentguard-wg', 'q');
const write = (agentType: string | null, file: string, extra: Record<string, unknown> = {}) =>
  WG.assessWrite({ agentType, filePath: path.join(FOLDER, file), folder: FOLDER, guardedTypes: QUEUE_TYPES, ...extra });

/** Agent types that are not the queue's own: builtins and a user's own subagents, with and without a plugin prefix. */
const OTHERS = ['general-purpose', 'Explore', 'Plan', 'my-helper', 'someplugin:code-writer'];
/** The shipped queue agents (plugin/agents), guarded with no queueTypes passed at all. */
const SHIPPED = ['track', 'track-d', 'reviewer', 'reviewer-area', 'ravenseat:reviewer-security', 'triage', 'ask', 'researcher'];

describe('Q-U2: by default only the queue\'s own agent types are guarded', () => {
  it('the user\'s own subagents are not guarded by default', () => {
    for (const agentType of OTHERS) {
      expect(PG.isGuardedAgent(agentType, QUEUE_TYPES), agentType).toBe(false);
      expect(decision('curl https://example.invalid/x', { agentType }), agentType).toBeNull();
      expect(decision('ravenseat merge R', { agentType }), agentType).toBeNull();
      expect(write(agentType, 'queue.json'), agentType).toBeNull();
    }
  });

  it('the shipped queue agents are guarded even with no queue types passed', () => {
    for (const agentType of SHIPPED) {
      expect(AG.isGuarded(agentType), agentType).toBe(true);
      expect(PG.isGuardedAgent(agentType, new Set()), agentType).toBe(true);
      expect(decision('curl https://example.invalid/x', { agentType, guardedTypes: new Set() }), agentType).toBe('deny');
    }
  });

  it('a force push and a push of the base stay denied for any subagent', () => {
    for (const agentType of OTHERS) {
      expect(decision('git push --force origin main', { agentType, branch: 'main' }), agentType).toBe('deny');
      expect(decision('git push origin main', { agentType, branch: 'main' }), agentType).toBe('deny');
      expect(decision('git push origin feat/x', { agentType, branch: 'main', otherBranches: 'ask' }), agentType).toBe('deny');
      expect(decision('git push --tags origin', { agentType, branch: 'main', tagAsk: true }), agentType).toBe('deny');
    }
  });
});

describe('B3 (agentGuard.enabled on): every non-empty agent_type is guarded', () => {
  it('an agent type outside the queue\'s own gets the push, network and queue CLI guards', () => {
    for (const agentType of OTHERS) {
      expect(decision('git push origin HEAD:main', { agentType, agentGuard: ON }), agentType).toBe('deny');
      expect(decision('curl https://example.invalid/x', { agentType, agentGuard: ON }), agentType).toBe('deny');
      expect(decision('npm install', { agentType, agentGuard: ON }), agentType).toBe('deny');
      expect(decision('ravenseat merge R', { agentType, agentGuard: ON }), agentType).toBe('deny');
      expect(PG.isGuardedAgent(agentType, QUEUE_TYPES, ON), agentType).toBe(true);
    }
  });

  it('the write guard applies to them too', () => {
    for (const agentType of OTHERS) {
      expect(write(agentType, 'queue.json', { agentGuard: ON }), agentType).not.toBeNull();
      expect(write(agentType, 'gate-evidence.json', { agentGuard: ON }), agentType).not.toBeNull();
      expect(write(agentType, 'notes.md', { agentGuard: ON }), agentType).toBeNull();
    }
  });

  it('the main session stays unguarded: no agent_type, or --agent without an agent_id', () => {
    expect(decision('curl https://example.invalid/x', { agentType: null })).toBeNull();
    expect(decision('curl https://example.invalid/x', { agentType: '' })).toBeNull();
    expect(decision('git push origin main', { agentType: null, branch: 'main' })).toBeNull();
    const mainWithAgent = { agentType: 'my-orchestrator', agentGuard: { enabled: true, subagent: false } };
    expect(decision('curl https://example.invalid/x', mainWithAgent)).toBeNull();
    expect(PG.isGuardedAgent('my-orchestrator', QUEUE_TYPES, { enabled: true, subagent: false })).toBe(false);
    expect(write('my-orchestrator', 'queue.json', { agentGuard: { enabled: true, subagent: false } })).toBeNull();
    // A queue type stays guarded even without an agent_id (as before B3).
    expect(PG.isGuardedAgent('track', QUEUE_TYPES, { subagent: false })).toBe(true);
  });
});

describe('B3: the exception list and the off switch', () => {
  it('except takes a type out, without case and with or without a plugin prefix', () => {
    const agentGuard = { enabled: true, except: ['General-Purpose', 'someplugin:code-writer', 'my-helper'] };
    expect(decision('curl https://example.invalid/x', { agentType: 'general-purpose', agentGuard })).toBeNull();
    expect(decision('curl https://example.invalid/x', { agentType: 'someplugin:code-writer', agentGuard })).toBeNull();
    expect(decision('curl https://example.invalid/x', { agentType: 'ravenseat:my-helper', agentGuard })).toBeNull();
    expect(decision('curl https://example.invalid/x', { agentType: 'Explore', agentGuard })).toBe('deny');
    expect(write('general-purpose', 'queue.json', { agentGuard })).toBeNull();
  });

  it('enabled: false guards only the queue\'s own types, as before B3', () => {
    const agentGuard = { enabled: false };
    for (const agentType of OTHERS) expect(decision('curl https://example.invalid/x', { agentType, agentGuard }), agentType).toBeNull();
    expect(write('general-purpose', 'queue.json', { agentGuard })).toBeNull();
  });

  it('neither can take out the queue\'s own types (the floor)', () => {
    const off = { enabled: false, except: ['track', 'track-d', 'reviewer', 'ravenseat:ask', 'triage'] };
    for (const agentType of ['track', 'ravenseat:track', 'track-d', 'reviewer', 'ravenseat:ask', 'triage']) {
      expect(decision('git push origin HEAD:main', { agentType, agentGuard: off }), agentType).toBe('deny');
      expect(decision('curl https://example.invalid/x', { agentType, agentGuard: { enabled: true, except: off.except } }), agentType).toBe('deny');
      expect(write(agentType, 'queue.json', { agentGuard: off }), agentType).not.toBeNull();
    }
  });

  it('policyOf: a missing switch is the default (off, Q-U2); a malformed one reads as on, never as off', () => {
    expect(AG.policyOf({})).toEqual({ enabled: false, except: [] });
    expect(AG.policyOf({ agentGuard: { enabled: 'no', except: 'general-purpose' } })).toEqual({ enabled: true, except: [] });
    expect(AG.policyOf({ agentGuard: { enabled: true, except: ['x', 3, ' ', ' Y '] } })).toEqual({ enabled: true, except: ['x', 'y'] });
    expect(AG.policyOf({ agentGuard: { enabled: false } }).enabled).toBe(false);
  });
});

describe('B3: what the read-only helpers the queue starts still need', () => {
  // The plans skill starts read-only Explore agents to check a plan against the code (skills/plans/SKILL.md, step 2).
  const READ_ONLY = [
    'git log --oneline -20',
    'git status --short',
    'git diff main...HEAD --stat',
    'git show HEAD:README.md',
    'git grep -n "agentGuard" -- lib',
    'git ls-files lib',
    'git branch --list "queue/*"',
    'grep -rn "isGuarded" lib',
    'rg -n "TODO" docs',
    'ls -la lib',
    'cat package.json',
    'head -n 40 docs/queue.md',
    'find . -name "*.md" -not -path "./node_modules/*"',
    'wc -l lib/pushGuard.js',
    'node --version',
    'ravenseat info A-1',
    'ravenseat show',
    'ravenseat plan show PL-1',
    'ravenseat plan get PL-1',
    'ravenseat blockers',
    'ravenseat help',
  ];
  it.each(READ_ONLY)('Explore may run, also guarded: %s', (command) => {
    expect(PG.assess(command, { ...STD, guardedTypes: QUEUE_TYPES, agentType: 'Explore', agentGuard: ON, branch: 'main' })).toBeNull();
  });
  it('and may write its own notes, but not the queue\'s state files', () => {
    expect(write('Explore', path.join('..', 'scratch', 'notes.md'), { agentGuard: ON })).toBeNull();
    expect(write('Explore', 'base-health.json', { agentGuard: ON })).not.toBeNull();
  });
  it('a queue command that changes the queue is denied with the reason that names what is allowed', () => {
    const r = PG.assess('ravenseat status A-1 done', { ...STD, guardedTypes: QUEUE_TYPES, agentType: 'Explore', agentGuard: ON });
    expect(r?.decision).toBe('deny');
    expect(r?.reason).toMatch(/Allowed: prepare-track, gates, show, info/);
  });
});

describe('B3: the hooks end to end read the setting', () => {
  const PUSH_HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
  const WRITE_HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-write-guard.mjs');
  const project = (config: Record<string, unknown> | null) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-b3-'));
    const folder = path.join(root, 'q');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
    const file = path.join(root, config ? 'queue.config.json' : 'no-config.json');
    if (config) fs.writeFileSync(file, JSON.stringify(config));
    const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: file };
    const run = (hook: string, payload: Record<string, unknown>) => {
      const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ cwd: root, ...payload }), encoding: 'utf8', env });
      return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : null;
    };
    const bash = (command: string, who: Record<string, unknown> = {}) => run(PUSH_HOOK, { tool_input: { command }, ...who });
    const edit = (who: Record<string, unknown>) =>
      run(WRITE_HOOK, { tool_name: 'Write', tool_input: { file_path: path.join(folder, 'queue.json'), content: '{}' }, ...who });
    return { root, bash, edit, done: () => fs.rmSync(root, { recursive: true, force: true }) };
  };

  it('by default (Q-U2) a general-purpose subagent is not guarded; a track is', () => {
    const p = project(null);
    try {
      const sub = { agent_type: 'general-purpose', agent_id: 'a1' };
      expect(p.bash('curl https://example.invalid/x', sub)).toBeNull();
      expect(p.edit(sub)).toBeNull();
      const track = { agent_type: 'ravenseat:track', agent_id: 'a2' };
      expect(p.bash('curl https://example.invalid/x', track)).toBe('deny');
      expect(p.edit(track)).toBe('deny');
    } finally {
      p.done();
    }
  }, 60_000);

  it('agentGuard.enabled true denies such a subagent push, network and the state files; the main session is not', () => {
    const p = project({ agentGuard: { enabled: true } });
    try {
      const sub = { agent_type: 'general-purpose', agent_id: 'a1' };
      expect(p.bash('git push origin HEAD:main', sub)).toBe('deny');
      expect(p.bash('curl https://example.invalid/x', sub)).toBe('deny');
      expect(p.edit(sub)).toBe('deny');
      expect(p.bash('curl https://example.invalid/x')).toBeNull();
      expect(p.edit({})).toBeNull();
      // A main session started with --agent: an agent_type, no agent_id.
      expect(p.bash('curl https://example.invalid/x', { agent_type: 'general-purpose' })).toBeNull();
      expect(p.edit({ agent_type: 'general-purpose' })).toBeNull();
    } finally {
      p.done();
    }
  }, 60_000);

  it('agentGuard.except with enabled true lets such a type through; a track stays guarded', () => {
    const p = project({ agentGuard: { enabled: true, except: ['general-purpose'] } });
    try {
      const sub = { agent_type: 'general-purpose', agent_id: 'a1' };
      expect(p.bash('curl https://example.invalid/x', sub)).toBeNull();
      expect(p.edit(sub)).toBeNull();
      const track = { agent_type: 'ravenseat:track', agent_id: 'a2' };
      expect(p.bash('curl https://example.invalid/x', track)).toBe('deny');
      expect(p.edit(track)).toBe('deny');
    } finally {
      p.done();
    }
  }, 60_000);
});

describe('B3: the setting', () => {
  it('STANDARD holds the defaults (Q-U2: off)', () => {
    expect(QC.STANDARD.agentGuard).toEqual({ enabled: false, except: [], queueRules: true });
  });
  it('registry rows in Command and secret guards, both modes; an exception weakens, off from the default does not', () => {
    const enabled = R.rowFor('agentGuard.enabled');
    const except = R.rowFor('agentGuard.except');
    // The switch is the group's Basic row (owner decision 2026-11-18); the exception list stays Advanced.
    expect(enabled.level).toBe('basic');
    expect(except.level).toBe('advanced');
    for (const r of [enabled, except]) {
      expect(r, 'row').toBeTruthy();
      expect(r.category).toBe('guards');
      expect(r.modes).toEqual(['lite', 'full']);
      expect(r.protects && r.whyNot && r.changes).toBeTruthy();
    }
    expect(enabled.weakens(false, false)).toBe(false);
    expect(enabled.weakens(true, false)).toBe(false);
    expect(except.weakens(['general-purpose'], [])).toBe(true);
    expect(except.weakens([], [])).toBe(false);
  });
  it('doctor: no line by default or when off; with it on, INFO per exception', () => {
    const rows = (agentGuard: unknown) =>
      SV.doctorRows({ config: { ...QC.STANDARD, agentGuard } }).filter((r: { message: string }) => /agentGuard|AGENT GUARD/.test(r.message));
    expect(rows({ enabled: false, except: [] })).toEqual([]);
    expect(rows({ enabled: true, except: [] })).toEqual([]);
    const two = rows({ enabled: true, except: ['general-purpose', 'my-helper'] });
    expect(two.map((r: { status: string }) => r.status)).toEqual(['INFO', 'INFO']);
    expect(two.map((r: { message: string }) => r.message).join('\n')).toMatch(/general-purpose[\s\S]*my-helper/);
  });
});

// Salvaged from productNames.test.ts (TC-1c): the guards know the CLI by the names in lib/productNames.js, so a command
// in plugin/bin/ or a plugin name not listed there would walk past the push guard.
describe('every shipped CLI and plugin name is known to the guards', () => {
  const N = require('../../../../plugin/scripts/orchestrator/lib/productNames.js');
  const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
  it('plugin/bin/ and plugin.json hold only listed names, and an agent is refused every written form of a queue call', () => {
    for (const f of fs.readdirSync(path.join(PLUGIN, 'bin'))) expect(N.CLI_NAMES).toContain(f.replace(/\.cmd$/, ''));
    expect(JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe(N.PLUGIN_NAME);
    for (const name of N.CLI_NAMES) {
      for (const command of [`${name} merge X-1`, `${name}.cmd merge X-1`, `node scripts/orchestrator/${name}.mjs merge X-1`]) {
        expect(decision(command, { agentType: 'track' }), command).toBe('deny');
      }
    }
  });
});
