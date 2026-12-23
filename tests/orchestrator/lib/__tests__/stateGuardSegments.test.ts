// =============================================================
// stateGuardSegments.test.ts: the state guard on a line of several plain commands (lib/gateEvidence.js readsApart,
// STATE-GUARD-SEGMENTS-1).
//
// Locks: (1) a write to an unrelated file joined to a read of a queue file by && or ; passes; (2) every line that can
// carry a write to the queue's state stays refused, and so does a line holding a command that is refused alone.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as GE from '../../../../plugin/scripts/orchestrator/lib/gateEvidence';

const judge = (command: string, dataFolder: string | null = '.queue') => GE.tamperReason(command, { dataFolder });
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

const FREE = [
  'rm -f tmp.txt && ls .queue/*',
  'rm -f tmp.txt && cat scripts/x/queue.json',
  'rm -f tmp.txt; cat .queue/queue.json',
  'mkdir -p out && cp a.md out/a.md && head -5 .queue/issues/12.md',
  'cat .queue/queue.json && rm -f tmp.txt',
];

// The mission's must-stay-refused list, one test each.
const LISTED = [
  'f=queue.json; rm $f',
  'for f in .queue/queue.json; do rm $f; done',
  'Get-Item .queue/queue.json | Remove-Item',
  'cp -t .queue/queue.json x.json',
  'cp -t .queue/issues x.json',
  'cp -t .queue x/queue.json',
  "$f='.queue/queue.json'; Remove-Item $f",
  'ls .queue/queue.json | xargs rm',
  'ls .queue/queue.json > l.txt; xargs rm < l.txt',
  'cd .queue && rm queue.json',
  'cd .queue; rm -f issues/a.json',
  'alias ls=rm; ls .queue/queue.json',
  'rm -f a.txt; mv x.json .queue/queue.json',
  'cp -r x/. .queue && ls .queue/issues',
];

// Siblings of the listed lines: the same ways round, spelled differently.
const SIBLINGS = [
  // A write command that names the data folder itself, also joined to its flag or spelled with extra separators.
  'cp -t.queue x.json && ls .queue/issues && cat queue.json',
  'cp -r x/. scripts//.queue/ && cat scripts/.queue/queue.json',
  'mv .queue old; cat queue.json',
  'mv .QUEUE old; cat queue.json',
  // A glob in a write command can name the data folder without its name in the text.
  'rm -rf .que* && cat .queue/queue.json',
  'rm -rf .queu? && cat .queue/queue.json',
  // Every other join, quote, escape, expansion or program keeps today's answer.
  'rm -f a.txt & cat queue.json',
  'rm -f a.txt || cat queue.json',
  'rm -f a.txt\ncat queue.json',
  'rm -f "a.txt" && cat queue.json',
  'rm -f a\\.txt && cat queue.json',
  'rm -f ~/a.txt && cat queue.json',
  'rm -f {a,b} && cat queue.json',
  '(rm -f a.txt); cat queue.json',
  'rm -f %F% && cat queue.json',
  'rm -f `x` && cat queue.json',
  'PATH=x cat queue.json; rm -f a.txt',
  'sudo rm -f a.txt && cat queue.json',
  './ls queue.json && rm -f a.txt',
  'cat queue.json && node rm.js',
  // Left refused on purpose (the mission).
  'cp .queue/mission/*.md tmp/',
  'cat queue.json | tee out.txt',
  'cd .queue && ls issues; cd .. && rm -f a.txt',
];

describe('tamperReason on a line of plain commands (STATE-GUARD-SEGMENTS-1)', () => {
  it.each(FREE)('passes: %s', (line) => {
    expect(judge(line)).toBeNull();
  });

  it.each(LISTED)('stays refused: %s', (line) => {
    expect(judge(line)).not.toBeNull();
  });

  it.each(SIBLINGS)('stays refused (sibling): %s', (line) => {
    expect(judge(line)).not.toBeNull();
  });

  it('never: a line holding a command that is refused alone, wherever it stands', () => {
    const alone = [
      'rm .queue/queue.json',
      'cp a.json queue.json',
      'touch .queue/issues/12.md',
      'mv a.json queue.config.json',
      'mkdir .queue/issues/x',
      'cat .queue/gate-evidence.json',
      'cat .queue/owner-log.json',
      'ravenseat gates --quick --evidence',
    ];
    for (const bad of alone.filter((c) => !c.startsWith('mkdir'))) expect(judge(bad), bad).not.toBeNull();
    for (const bad of alone)
      for (const line of [`${bad} && cat queue.json`, `cat queue.json; ${bad}`, `rm -f a.txt && ${bad} && ls .queue/issues`])
        if (judge(bad)) expect(judge(line), line).not.toBeNull();
  });

  it('a write command that names the configured data folder keeps the refusal', () => {
    expect(judge('cp -r x/. .ravenseat && cat queue.json', '.ravenseat')).not.toBeNull();
    expect(judge('cp -r x/. D:/w/data/rs && cat queue.json', 'D:\\w\\data\\rs')).not.toBeNull();
    expect(judge('rm -f a.txt && ls .ravenseat/issues', '.ravenseat')).toBeNull();
    // A data folder deep under the root, named in full or by its last two folders (cicd-RV133, KS-S77 security#1:L1).
    const root = path.resolve('/w/repo');
    const deep = (command: string) => GE.tamperReason(command, { dataFolder: path.join(root, 'a', 'b', 'mydata'), root } as never);
    expect(deep('cp -r x/. a/b/mydata && cat queue.json')).not.toBeNull();
    expect(deep('cp -r x/. b/mydata && cat queue.json')).not.toBeNull();
    expect(deep('rm -f a.txt && cat queue.json')).toBeNull();
  });
});

describe('the push guard on the same lines (STATE-GUARD-SEGMENTS-1)', () => {
  it('decideShell lets a track run the harmless line and denies the folder copy', async () => {
    (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
    const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const CL = (await import('../../../../plugin/scripts/orchestrator/lib/clients/index.js')) as Record<string, any>;
    const HK = (CL.clientFor ?? CL.default.clientFor)().hooks;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ge-segments-'));
    temporary.push(root);
    const data = path.join(root, 'scripts', '.queue');
    fs.mkdirSync(data, { recursive: true });
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
    const decide = (command: string) =>
      decideShell(HK.read({ agent_type: 'ravenseat:track', agent_id: 'a-seg', tool_name: 'Bash', tool_input: { command }, cwd: root }), {
        k: { baseBranch: 'main', branchPrefix: 'queue/', root, controlFiles: { guard: true }, guards: {} },
        guardedTypes: () => new Set(),
        git: () => null,
        dataFolder: () => data,
        configFile: () => configFile,
        env: { ...process.env, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: root },
        readEnvironment: () => null,
        logSecretRead: () => undefined,
      });
    expect(decide('rm -f tmp.txt && cat scripts/.queue/queue.json').decision).toBeNull();
    expect(decide('cp -r x/. scripts/.queue && ls scripts/.queue/issues')).toMatchObject({ decision: 'deny', rule: 'state-file' });
  }, 30_000);
});
