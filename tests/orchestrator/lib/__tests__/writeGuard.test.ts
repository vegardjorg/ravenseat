// =============================================================
// writeGuard.test.ts: the write guard for the queue's trusted state files (lib/writeGuard.js, hook-write-guard.mjs).
//
// Locks: (1) a queue agent's Write, Edit or NotebookEdit on the gate evidence store (anywhere, also its temporary file),
// on the data folder's queue.json or base-health.json is denied; (2) the orchestrator (no agent_type), agent types the
// agent guard leaves out (agentGuard, owner decision B3) and other files are let through; (3) the hook end to end denies a track's Write on the store and says nothing
// for the orchestrator; (4) outside a queue project (no queue.config.json, no QUEUE_* variable) the hook is inert;
// (5) PLF-28: the permission record (permissions-managed.json) in the data folder is denied to the file tools, and once
// the push guard is wired (lib/gateEvidence.js STATE_NAME) to a shell write too; (6) DATA-GUARD-1: the files the store
// register marks track-denied are denied (storeRegister.test.ts checks the register against PROTECTED); (7)
// ISSUES-POLL-GUARD-1: the issues folder directly under the data folder is denied, a project issues/ folder is not.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports */
const WG = require('../../../../plugin/scripts/orchestrator/lib/writeGuard.js') as {
  targetPath: (toolInput: object) => string | null;
  assessWrite: (x: { agentType: string | null; filePath: string; folder: string; guardedTypes?: Set<string>; agentGuard?: object }) => { reason: string } | null;
};

const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-write-guard.mjs');
const FOLDER = path.resolve(os.tmpdir(), 'ravenseat-wg', 'q');
const types = new Set(['reviewer', 'triage']);

describe('writeGuard (pure)', () => {
  it('finds the target of Write, Edit and NotebookEdit', () => {
    expect(WG.targetPath({ file_path: 'a.txt' })).toBe('a.txt');
    expect(WG.targetPath({ notebook_path: 'n.ipynb' })).toBe('n.ipynb');
    expect(WG.targetPath({})).toBeNull();
  });

  it('denies a queue agent the trusted state files, never the orchestrator', () => {
    const at = (f: string) => path.join(FOLDER, f);
    for (const agentType of ['track', 'ravenseat:track', 'track-d', 'ravenseat:reviewer']) {
      expect(WG.assessWrite({ agentType, filePath: at('gate-evidence.json'), folder: FOLDER, guardedTypes: types })?.reason).toMatch(/gate evidence/);
      expect(WG.assessWrite({ agentType, filePath: at('queue.json'), folder: FOLDER, guardedTypes: types })).not.toBeNull();
      expect(WG.assessWrite({ agentType, filePath: at('base-health.json'), folder: FOLDER, guardedTypes: types })).not.toBeNull();
      // The owner log (owner decision B2) and its temporary file.
      expect(WG.assessWrite({ agentType, filePath: at('owner-log.json'), folder: FOLDER, guardedTypes: types })?.reason).toMatch(/owner log/);
      expect(WG.assessWrite({ agentType, filePath: at('owner-log.json.42.tmp'), folder: FOLDER, guardedTypes: types })).not.toBeNull();
    }
    // The store's temporary file, and a store outside the data folder (no track needs one anywhere).
    expect(WG.assessWrite({ agentType: 'track', filePath: at('gate-evidence.json.123.tmp'), folder: FOLDER, guardedTypes: types })).not.toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(os.tmpdir(), 'x', 'gate-evidence.json'), folder: FOLDER, guardedTypes: types })).not.toBeNull();
    // EVIDENCE-LOCK-1 (review r1 M1): the run folder, anywhere: a run file, the sealed list, a window, a nested file.
    for (const f of ['000000000001-ge-x.json', 'sealed.json', path.join('windows', 'gw-1.json'), 'notes.json']) {
      expect(WG.assessWrite({ agentType: 'track', filePath: at(path.join('gate-evidence.d', f)), folder: FOLDER, guardedTypes: types })?.reason, f).toMatch(/gate evidence/);
      expect(WG.assessWrite({ agentType: 'track', filePath: path.join(os.tmpdir(), 'y', 'GATE-EVIDENCE.D', f), folder: FOLDER, guardedTypes: types, platform: 'win32' } as never), f).not.toBeNull();
    }
    expect(WG.assessWrite({ agentType: null, filePath: at(path.join('gate-evidence.d', 'sealed.json')), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: at(path.join('gate-evidence.data', 'x.json')), folder: FOLDER, guardedTypes: types })).toBeNull();
    // Let through: the orchestrator, an unguarded agent type, another file, a queue.json outside the data folder.
    expect(WG.assessWrite({ agentType: null, filePath: at('gate-evidence.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'general-purpose', filePath: at('queue.json'), folder: FOLDER, guardedTypes: types, agentGuard: { enabled: true, except: ['general-purpose'] } })).toBeNull();
    // Another agent type is guarded only with agentGuard.enabled on (B3; off by default since Q-U2, lib/agentGuard.js).
    expect(WG.assessWrite({ agentType: 'general-purpose', filePath: at('queue.json'), folder: FOLDER, guardedTypes: types, agentGuard: { enabled: true } })).not.toBeNull();
    expect(WG.assessWrite({ agentType: 'general-purpose', filePath: at('queue.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: at('A-1/track-result.md'), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(os.tmpdir(), 'app', 'queue.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
  });

  // PLF-28 (PL-FINDING-28): the record of the permission rules Ravenseat wrote (lib/permissionSync.js, PERM-5). Only
  // recorded rules are removed, so an edited record would make the next setup --settings remove the owner's own rules.
  it('denies a queue agent the permission record in the data folder, also its temporary file', () => {
    const at = (f: string) => path.join(FOLDER, f);
    // general-purpose: with agentGuard.enabled on (B3, opt-in since Q-U2).
    const agentGuard = { enabled: true };
    for (const agentType of ['track', 'ravenseat:track', 'track-d', 'ravenseat:reviewer', 'general-purpose']) {
      expect(WG.assessWrite({ agentType, filePath: at('permissions-managed.json'), folder: FOLDER, guardedTypes: types, agentGuard })?.reason).toMatch(/permission rules/);
      expect(WG.assessWrite({ agentType, filePath: at('permissions-managed.json.7.tmp'), folder: FOLDER, guardedTypes: types, agentGuard })).not.toBeNull();
      expect(WG.assessWrite({ agentType, filePath: at('PERMISSIONS-MANAGED.json'), folder: FOLDER, guardedTypes: types, agentGuard, platform: 'win32' } as never)).not.toBeNull();
    }
    // Let through: the orchestrator, a file of the same name outside the data folder, a look-alike name.
    expect(WG.assessWrite({ agentType: null, filePath: at('permissions-managed.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(os.tmpdir(), 'app', 'permissions-managed.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: at('my-permissions-managed.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
  });

  // DATA-GUARD-1: the files the register (lib/store/families.js) marks track-denied that no guard rule of this list named
  // before: the owner mark key, the gate budget history, the test quarantine list, the secret scan ignores, and the .prev
  // copy of the accepted design choices.
  it('denies a queue agent the newly track-denied state files in the data folder, never elsewhere or to the orchestrator', () => {
    const at = (f: string) => path.join(FOLDER, f);
    const cases: [string, RegExp][] = [
      ['owner-mark.key', /key of the owner mark/],
      ['board.key', /the board's key/], // BOARD-KEY-1
      ['gate-budget-runs.jsonl', /gate budget history/],
      ['quarantine.json', /test quarantine list/],
      ['secret-scan-ignore.json', /ignores for the secret scan/],
      ['catalog-accepted.json.prev', /accepted design choices/],
      ['direction-approved.json', /approved project direction/],
      ['direction-approved.json.prev', /approved project direction/],
      ['type-triggers.json', /memory of the task types/],
    ];
    for (const [name, what] of cases) {
      for (const agentType of ['track', 'ravenseat:track', 'track-d', 'ravenseat:reviewer']) {
        expect(WG.assessWrite({ agentType, filePath: at(name), folder: FOLDER, guardedTypes: types })?.reason, `${agentType} ${name}`).toMatch(what);
        expect(WG.assessWrite({ agentType, filePath: at(`${name}.9.ab12cd.tmp`), folder: FOLDER, guardedTypes: types }), `${name} tmp`).not.toBeNull();
      }
      expect(WG.assessWrite({ agentType: 'track', filePath: at(name.toUpperCase()), folder: FOLDER, guardedTypes: types, platform: 'win32' } as never), `${name} upper`).not.toBeNull();
      expect(WG.assessWrite({ agentType: null, filePath: at(name), folder: FOLDER, guardedTypes: types }), `${name} orchestrator`).toBeNull();
      expect(WG.assessWrite({ agentType: 'track', filePath: path.join(os.tmpdir(), 'app', name), folder: FOLDER, guardedTypes: types }), `${name} elsewhere`).toBeNull();
      expect(WG.assessWrite({ agentType: 'track', filePath: at(`my-${name}`), folder: FOLDER, guardedTypes: types }), `my-${name}`).toBeNull();
    }
  });

  // ADV-REVIEW-1: the state, a package and an answer of the adversarial review; a project folder of that name is free.
  it('denies a queue agent the state and the folder of the adversarial review', () => {
    const ask = (agentType: string | null, filePath: string) => WG.assessWrite({ agentType, filePath, folder: FOLDER, guardedTypes: types });
    for (const f of ['adv-review.json', 'adv-review.json.9.ab12cd.tmp', 'adv-review/AR-1-codex.md', 'adv-review/AR-1/package-1.md']) {
      expect(ask('track', path.join(FOLDER, f))?.reason, f).toMatch(/external review/);
      expect(ask(null, path.join(FOLDER, f)), f).toBeNull();
    }
    expect(ask('track', path.join(os.tmpdir(), 'app', 'adv-review', 'a.md'))).toBeNull();
  });

  // PLAN-COPY-1: the record of copied plans; the same folder name in the track's scratchpad is free (receive never reads it).
  it('denies a queue agent the record of copied plans in the data folder, never the same name elsewhere', () => {
    const ask = (agentType: string | null, filePath: string) => WG.assessWrite({ agentType, filePath, folder: FOLDER, guardedTypes: types });
    expect(ask('track', path.join(FOLDER, 'plans-copied', 'U-1.json'))?.reason).toMatch(/record of copied plans/);
    expect(ask(null, path.join(FOLDER, 'plans-copied', 'U-1.json'))).toBeNull();
    expect(ask('track', path.join(os.tmpdir(), 'app', 'plans-copied', 'U-1.json'))).toBeNull();
  });

  // GUARD-MSG-1: a state-file deny cost the agent a turn of guessing (47 such denials in agents, 02.12-11.12). Every reason
  // now ends with one line that names the next step, so the agent's next call is the right one.
  it('every state-file reason ends with one line: the exact next step', () => {
    const P = (WG as unknown as { PROTECTED: { re: RegExp }[] }).PROTECTED;
    const names = ['gate-evidence.json', 'queue.json', 'base-health.json', 'ci-health.json', 'git-surface.json', 'owner-log.json', 'catalog-accepted.json', 'direction-approved.json', 'catalog-index.json', 'claim-cache.json', 'permissions-managed.json', 'permissions-deny-managed.json', 'prepush-evidence.json', 'owner-mark.key', 'gate-budget-runs.jsonl', 'quarantine.json', 'secret-scan-ignore.json', 'push-chat-word.json', 'outbound-preview.json', 'statusline-run.mjs', 'git-surface-watched.json', 'issues/poll.json', 'adv-review.json', 'antigravity/backups/x/install.json', 'codex/backups/x/apply.json', 'board.key', 'plugin-inbox.json', 'type-triggers.json', 'backup.json', 'plans-copied/U-1.json'];
    expect(names.length).toBe(P.length);
    for (const name of names) {
      const reason = WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, name), folder: FOLDER, guardedTypes: types })?.reason ?? '';
      const lines = reason.split('\n');
      expect(lines.length, name).toBe(2);
      expect(lines[1], name).toMatch(/^Next: \S/);
      expect(lines[1], name).toMatch(/ravenseat |track-result\.md/);
    }
  });

  // cicd-RV55 (PUSH-CHAT-1 review tests#5 L2): the chat push word hint and its temp file, directly.
  it('a track may not write push-chat-word.json or its temp file in the data folder; the main session may; elsewhere is free', () => {
    for (const n of ['push-chat-word.json', 'push-chat-word.json.123.tmp']) {
      expect(WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, n), folder: FOLDER, guardedTypes: types }), n).not.toBeNull();
      expect(WG.assessWrite({ agentType: null, filePath: path.join(FOLDER, n), folder: FOLDER, guardedTypes: types }), n).toBeNull();
    }
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, '..', 'src', 'push-chat-word.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
  });

  // AG-HOST-SETUP-1 r3: the antigravity/ folder directly under the data folder (the package build and the install
  // backups) is denied to a queue agent; the orchestrator writes it; an antigravity/ folder anywhere else stays free.
  it('denies a queue agent the antigravity folder directly under the data folder, never one elsewhere', () => {
    const inAg = (...f: string[]) => path.join(FOLDER, 'antigravity', ...f);
    for (const f of [inAg('build', 'ravenseat', 'plugin.json'), inAg('build', 'ravenseat', 'PORT-NOTES.md'), inAg('backups', '2026-12-18T12-00-00-000Z', 'install.json')]) {
      expect(WG.assessWrite({ agentType: 'track', filePath: f, folder: FOLDER, guardedTypes: types })?.reason, f).toMatch(/Antigravity package/);
      expect(WG.assessWrite({ agentType: null, filePath: f, folder: FOLDER, guardedTypes: types }), `orchestrator ${f}`).toBeNull();
    }
    // Let through: a project antigravity/ folder outside the data folder, one deeper in the data folder, the plugin's own
    // lib/clients/antigravity/*.js, and an install.json or PORT-NOTES.md directly in the data folder.
    for (const f of [
      path.join(FOLDER, '..', 'antigravity', 'install.json'),
      path.join(FOLDER, 'A-1', 'antigravity', 'install.json'),
      path.join(os.tmpdir(), 'repo', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity', 'packageBuild.js'),
      path.join(FOLDER, 'install.json'),
      path.join(FOLDER, 'PORT-NOTES.md'),
    ]) {
      expect(WG.assessWrite({ agentType: 'track', filePath: f, folder: FOLDER, guardedTypes: types }), f).toBeNull();
    }
  });

  it('a guarded folder written with a trailing dot or space is that folder on win32; a sibling with a longer name is free', () => {
    const at = (platform: string, ...f: string[]) =>
      WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, ...f), folder: FOLDER, guardedTypes: types, platform } as never);
    for (const d of ['issues.', 'issues ', 'codex. .']) expect(at('win32', d, 'x.json'), JSON.stringify(d)).not.toBeNull();
    expect(at('win32', 'issues2', 'x.json')).toBeNull();
    // The data folder's own name with more after it is another folder.
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(`${FOLDER}2`, 'issues', 'x.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
  });

  // CODEX-HOST-SETUP-1 r1: the codex/ folder directly under the data folder (the backups of the user's Codex hook file
  // and the apply records undo restores from) is denied to a queue agent, so a track cannot plant a backup that undo would
  // install into the user's Codex folder; the orchestrator writes it; a codex/ folder anywhere else stays free.
  it('denies a queue agent the codex folder directly under the data folder, never one elsewhere', () => {
    const inCx = (...f: string[]) => path.join(FOLDER, 'codex', ...f);
    for (const f of [inCx('backups', '2026-12-19T12-00-00-000Z', 'previous'), inCx('backups', '2026-12-19T12-00-00-000Z', 'apply.json'), inCx('x.json')]) {
      for (const agentType of ['track', 'ravenseat:track', 'ravenseat:reviewer']) {
        expect(WG.assessWrite({ agentType, filePath: f, folder: FOLDER, guardedTypes: types })?.reason, `${agentType} ${f}`).toMatch(/Codex setup/);
      }
      expect(WG.assessWrite({ agentType: null, filePath: f, folder: FOLDER, guardedTypes: types }), `orchestrator ${f}`).toBeNull();
    }
    // Let through: a project codex/ folder outside the data folder (also .codex), one deeper in the data folder, the
    // plugin's own lib/clients/codex/*.js, and an apply.json directly in the data folder.
    for (const f of [
      path.join(FOLDER, '..', 'codex', 'apply.json'),
      path.join(FOLDER, '..', '.codex', 'hooks.json'),
      path.join(FOLDER, 'A-1', 'codex', 'apply.json'),
      path.join(os.tmpdir(), 'repo', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'codex', 'setupApply.js'),
      path.join(FOLDER, 'apply.json'),
    ]) {
      expect(WG.assessWrite({ agentType: 'track', filePath: f, folder: FOLDER, guardedTypes: types }), f).toBeNull();
    }
  });

  // ISSUES-POLL-GUARD-1 (FIX-ISSUES-POLL-1 review H3): the issues folder directly under the data folder (poll.json and
  // the issue bodies) is denied to a queue agent; the orchestrator writes it; a project's own issues/ folder stays free.
  it('denies a queue agent the issues folder directly under the data folder, never a project issues/ folder elsewhere', () => {
    const inIssues = (...f: string[]) => path.join(FOLDER, 'issues', ...f);
    for (const f of [inIssues('poll.json'), inIssues('poll.json.7.ab12.tmp'), inIssues('123.md'), inIssues('nested', 'x.json')]) {
      for (const agentType of ['track', 'ravenseat:track', 'track-d', 'ravenseat:reviewer']) {
        expect(WG.assessWrite({ agentType, filePath: f, folder: FOLDER, guardedTypes: types })?.reason, `${agentType} ${f}`).toMatch(/GitHub issues store/);
      }
      expect(WG.assessWrite({ agentType: null, filePath: f, folder: FOLDER, guardedTypes: types }), `orchestrator ${f}`).toBeNull();
    }
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, 'ISSUES', 'poll.json'), folder: FOLDER, guardedTypes: types, platform: 'win32' } as never)).not.toBeNull();
    // Let through: a project issues/ folder elsewhere, one nested deeper in the data folder, a look-alike name, a file
    // named poll.json directly in the data folder.
    for (const f of [
      path.join(os.tmpdir(), 'app', 'issues', 'poll.json'),
      path.join(FOLDER, '..', 'issues', 'poll.json'),
      path.join(FOLDER, 'A-1', 'issues', 'poll.json'),
      path.join(FOLDER, 'issues-old', 'poll.json'),
      path.join(FOLDER, 'poll.json'),
    ]) {
      expect(WG.assessWrite({ agentType: 'track', filePath: f, folder: FOLDER, guardedTypes: types }), f).toBeNull();
    }
    // Regression: gate-evidence.d (anywhere: true) still denies its folder at any depth, also outside the data folder.
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(os.tmpdir(), 'z', 'gate-evidence.d', 'a', 'b.json'), folder: FOLDER, guardedTypes: types })?.reason).toMatch(/gate evidence/);
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, 'A-1', 'gate-evidence.d', 'b.json'), folder: FOLDER, guardedTypes: types })?.reason).toMatch(/gate evidence/);
  });
});

// PLF-28: the push guard's shell-write check (lib/gateEvidence.js tamperReason) names the record (STATE_NAME has
// permissions-managed; the WIRE is in main since 0.31.0). A hard check, not a skip: a lost wiring goes red (TEST-P0-1).
const GE_FILE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'gateEvidence.js');
const shellWired = fs.readFileSync(GE_FILE, 'utf8').includes('permissions-managed');

describe('push guard shell writes to the permission record (PLF-28)', () => {
  it('lib/gateEvidence.js names the permission record', () => {
    expect(shellWired, 'lib/gateEvidence.js no longer names permissions-managed').toBe(true);
  });
  it('refuses a redirect, a copy and a PowerShell write, lets a read through', () => {
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as { tamperReason: (c: string) => string | null };
    const rec = '.queue/permissions-managed.json';
    for (const c of [
      `echo '{}' > ${rec}`,
      `echo x >> ${rec}`,
      `cp /tmp/forged.json ${rec}`,
      `rm ${rec}`,
      `Set-Content -Path .queue\\permissions-managed.json -Value '{}'`,
      `node -e "require('fs').writeFileSync('${rec}', '{}')"`,
    ]) {
      expect(GE.tamperReason(c), c).toMatch(/permissions-managed\.json/);
    }
    for (const c of [`cat ${rec}`, `grep -n allow ${rec}`, 'git grep -n permissions-managed', `echo x > my-permissions-managed.json.bak`]) {
      expect(GE.tamperReason(c), c).toBeNull();
    }
  });

  // HOOK-FAILCLOSED-1 security M1: the deny-rule record (setup.mjs denyRecordFile) is refused to a shell write too.
  it('refuses a shell write to the deny-rule record permissions-deny-managed.json, lets a read through', () => {
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as { tamperReason: (c: string) => string | null };
    const rec = '.queue/permissions-deny-managed.json';
    for (const c of [`echo '{}' > ${rec}`, `echo x >> ${rec}`, `cp /tmp/forged.json ${rec}`, `rm ${rec}`]) {
      expect(GE.tamperReason(c), c).toMatch(/permissions-deny-managed\.json/);
    }
    expect(GE.tamperReason(`cat ${rec}`)).toBeNull();
  });

  // KS-S33 r1 (cicd-RV55 review M1): the track-denied files added to STATE_NAME are refused to a shell write too, and the
  // reason names the whole file; a read and a look-alike name pass.
  it('refuses a shell write to the newer track-denied files, names the file, lets a read and a look-alike through', () => {
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as { tamperReason: (c: string) => string | null };
    const files = [
      ['.queue/owner-mark.key', /owner-mark\.key/],
      ['.queue/gate-budget-runs.jsonl', /gate-budget-runs\.jsonl/],
      ['.queue/quarantine.json', /quarantine\.json/],
      ['.queue/secret-scan-ignore.json', /secret-scan-ignore\.json/],
      ['.queue/push-chat-word.json', /push-chat-word\.json/],
      ['.queue/outbound-preview.json', /outbound-preview\.json/],
    ] as const;
    for (const [rec, name] of files) {
      for (const c of [`echo x > ${rec}`, `echo x >> ${rec}`, `cp /tmp/forged ${rec}`]) {
        expect(GE.tamperReason(c), c).toMatch(name);
      }
      expect(GE.tamperReason(`cat ${rec}`), `cat ${rec}`).toBeNull();
    }
    expect(GE.tamperReason('echo x > my-quarantine.json.bak')).toBeNull();
  });
});

describe('hook-write-guard.mjs', () => {
  const run = (env: NodeJS.ProcessEnv, payload: object, cwd?: string) => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd });
    return { status: r.status, out: r.stdout, decision: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : null };
  };

  it("denies a track's Write on the gate evidence store and lets the orchestrator through", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-writeguard-'));
    try {
      const folder = path.join(root, 'q');
      fs.mkdirSync(folder);
      seedQueue(folder);
      const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: path.join(root, 'no-config.json') };
      const store = path.join(folder, 'gate-evidence.json');
      const write = run(env, { agent_type: 'ravenseat:track', tool_name: 'Write', tool_input: { file_path: store, content: '{}' }, cwd: root });
      expect(write.decision).toBe('deny');
      expect(JSON.parse(write.out).hookSpecificOutput.permissionDecisionReason).toContain('gate evidence');
      const editQueue = run(env, { agent_type: 'track', tool_name: 'Edit', tool_input: { file_path: path.join(folder, 'queue.json') }, cwd: root });
      expect(editQueue.decision).toBe('deny');
      // PLF-28: the permission record (lib/permissionSync.js), by Edit and by Write.
      const record = path.join(folder, 'permissions-managed.json');
      for (const tool_name of ['Edit', 'Write']) {
        const r = run(env, { agent_type: 'ravenseat:track', tool_name, tool_input: { file_path: record, content: '{}' }, cwd: root });
        expect(r.decision, tool_name).toBe('deny');
        expect(JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason).toContain('permission rules');
      }
      expect(run(env, { tool_name: 'Write', tool_input: { file_path: store }, cwd: root }).decision).toBeNull();
      expect(run(env, { agent_type: 'track', tool_name: 'Write', tool_input: { file_path: path.join(root, 'src', 'a.ts') }, cwd: root }).decision).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // guards.stateFiles is always on (SAFETY-ALWAYS-ON-1, owner 14.12, lib/alwaysOn.js): false in the config is ignored,
  // so a queue agent's Write on the state files is still denied.
  it('guards.stateFiles false in the config: the state files are still denied (always on)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-writeguard-sf-'));
    try {
      const folder = path.join(root, 'q');
      fs.mkdirSync(folder);
      seedQueue(folder);
      const cfgFile = path.join(root, 'queue.config.json');
      fs.writeFileSync(cfgFile, JSON.stringify({ guards: { stateFiles: false } }));
      const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: cfgFile };
      const store = path.join(folder, 'gate-evidence.json');
      const off = run(env, { agent_type: 'track', agent_id: 'a1', tool_name: 'Write', tool_input: { file_path: store, content: '{}' }, cwd: root });
      expect(off.decision).toBe('deny');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // controlFiles.guard is always on (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js): false in the config is ignored, so a queue
  // agent's Edit of the main tree's queue.config.json (where it could switch a guard back off) is still denied.
  it('controlFiles.guard false in the config: queue.config.json is still denied (always on)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-writeguard-cf-'));
    try {
      const folder = path.join(root, 'q');
      fs.mkdirSync(folder);
      seedQueue(folder);
      const cfgFile = path.join(root, 'queue.config.json');
      fs.writeFileSync(cfgFile, JSON.stringify({ controlFiles: { guard: false } }));
      const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: cfgFile };
      const cfg = run(env, { agent_type: 'track', agent_id: 'a1', tool_name: 'Edit', tool_input: { file_path: cfgFile }, cwd: root });
      expect(cfg.decision).toBe('deny');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('is inert outside a queue project', () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-writeguard-off-'));
    try {
      const env = { ...process.env };
      for (const k of Object.keys(env)) if (k.startsWith('QUEUE_')) delete env[k];
      delete env.CLAUDE_PROJECT_DIR;
      const r = run(env, { agent_type: 'track', tool_name: 'Write', tool_input: { file_path: path.join(project, 'gate-evidence.json') } }, project);
      expect(r.status).toBe(0);
      expect(r.out).toBe('');
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});
