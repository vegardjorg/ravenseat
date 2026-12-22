// =============================================================
// orchestratorHelp.test.ts: pure decisions in the gate runner (gates.mjs), worktree preparation
// (prepare-track.mjs) and the link list shared with cleanup-worktree.mjs.
// =============================================================
import { describe, expect, it } from 'vitest';

import {
  firstErrorLine,
  continueDecision,
  gateType,
  branchDecision,
  missingLinkWarning,
  pnpmRows,
  resultLine,
  trackLinks,
  agentMayRun,
  freeBranchHolders,
  holderDecision,
  holderLines,
} from '../../../../plugin/scripts/orchestrator/lib/orchestratorHelp';

// U1 (P2): a Go, Rust or .NET project got "mainTree is missing node_modules" on every track from the default link.
describe('missingLinkWarning', () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p);
  it('is quiet for node_modules without a package.json next to it', () => {
    expect(missingLinkWarning('node_modules', has())).toBeNull();
    expect(missingLinkWarning('web/node_modules', has('package.json'))).toBeNull();
  });
  it('warns when a package.json says node_modules belongs there', () => {
    expect(missingLinkWarning('node_modules', has('package.json'))).toBe('WARNING mainTree is missing node_modules, no link');
    expect(missingLinkWarning('web/node_modules', has('web/package.json'))).toMatch(/missing web\/node_modules/);
  });
  it('always warns for another shared link', () => {
    expect(missingLinkWarning('.venv', has())).toBe('WARNING mainTree is missing .venv, no link');
  });
});

describe('gateType', () => {
  it('recognizes common tools', () => {
    expect(gateType('npx tsc --noEmit')).toBe('tsc');
    expect(gateType('npx eslint .')).toBe('eslint');
    expect(gateType('npx prettier --check .')).toBe('prettier');
    expect(gateType('npx vitest run')).toBe('test');
    expect(gateType('npm test')).toBe('test');
    expect(gateType('node --test')).toBe('test');
    expect(gateType('make check')).toBe('other');
  });
});

describe('first error line', () => {
  const root = 'C:\\repo';

  it('tsc', () => {
    const text =
      'something\nlib/a.ts(3,5): error TS2322: Type string is not assignable to type number.\nmore';
    expect(firstErrorLine('tsc', text, root)).toBe(
      'lib/a.ts(3,5): error TS2322: Type string is not assignable to type number.',
    );
  });

  it('eslint: combines the file path with the first error (not warning), relative to the root', () => {
    const text = [
      '',
      'C:\\repo\\lib\\a.ts',
      '  2:1  warning  Unused  no-unused-vars',
      '  4:9  error    x is not defined  no-undef',
      '',
      '✖ 2 problems',
    ].join('\n');
    expect(firstErrorLine('eslint', text, root)).toBe('lib\\a.ts:4:9 x is not defined no-undef');
  });

  it('prettier: the first file that is not formatted', () => {
    const text =
      'Checking formatting...\n[warn] lib/a.ts\n[warn] Code style issues found in the above file. Run Prettier with --write to fix.';
    expect(firstErrorLine('prettier', text, root)).toBe('not formatted: lib/a.ts');
  });

  it('test: the first failing test, not console blocks', () => {
    const text = '  ● Console\n\n    console.log x\n\n  ● date › offset in July is -120\n';
    expect(firstErrorLine('test', text, root)).toBe('● date › offset in July is -120');
    expect(firstErrorLine('test', 'ok\n FAIL  lib/a.test.ts\n', root)).toBe('FAIL lib/a.test.ts');
  });

  it('generic: removes colors, finds the ERROR line, otherwise the last line', () => {
    expect(firstErrorLine('other', '\u001b[31mok\nERROR: 2 new violations\nend', root)).toBe(
      'ERROR: 2 new violations',
    );
    expect(firstErrorLine('other', 'line 1\nlast line\n\n', root)).toBe('last line');
  });

  // SIG-PASSLINE (INSP-15): a passing vitest line with the word "failed" in its title was picked as the
  // failure signature of test-changed.mjs gates, so unrelated red gates were lumped together.
  const passThenFail = [
    ' RUN  v3.2.4 C:/repo',
    '',
    ' ✓ lib/a.test.ts > JAM-3: a failed test before the budget stops the merge 4ms',
    ' ✔ lib/c.test.ts > retries a failed fetch 2ms',
    ' × lib/b.test.ts > parses the date 3ms',
    '   → expected 1 to be 2',
    '',
    ' Test Files  1 failed | 1 passed (2)',
  ].join('\n');

  it('test-changed.mjs and test-phases.mjs gates: the failing test, not a passing line with "failed"', () => {
    for (const cmd of ['node scripts/test-changed.mjs --gate', 'node scripts/test-phases.mjs']) {
      expect(gateType(cmd)).toBe('test');
      expect(firstErrorLine(gateType(cmd), passThenFail, root)).toBe(
        '× lib/b.test.ts > parses the date 3ms',
      );
    }
  });

  it('generic: skips lines that start with a pass mark', () => {
    expect(firstErrorLine('other', passThenFail, root)).toBe(
      '× lib/b.test.ts > parses the date 3ms',
    );
  });

  // GL-1: EX-S10 12.12 kept "✓ queue.mjs merge with the base gate > a flaky base gate ..." as its error line.
  it('never a check-mark line, also as the last-line fallback and behind a cursor code', () => {
    const onlyPasses = ' RUN  v3.2.4 C:/repo\n ✓ lib/a.test.ts > a flaky base gate: red, then green on a rerun 4ms\n';
    expect(firstErrorLine('test', onlyPasses, root)).toBe('RUN v3.2.4 C:/repo');
    expect(firstErrorLine('test', ' ✓ lib/a.test.ts > a flaky gate 4ms\n', root)).toBe('(no error line: only passing lines)');
    const cursor = '\u001b[?25l ✓ lib/a.test.ts > a missing file is failed 4ms\nexit 1';
    expect(firstErrorLine('other', cursor, root)).toBe('exit 1');
  });

  // GL-1: test-phases runs the guard tests first; node --test prints "✖ failing tests:" for a failing todo test on a
  // green run (F-216), so 38 red test-phases rows named that header instead of the real failure after it.
  it("test-phases: node --test's \"✖ failing tests:\" header of a todo is not the error line", () => {
    const out = [
      '⚠ sweep prunes a stale record # F-216: todo',
      'ℹ fail 0',
      'ℹ todo 1',
      '✖ failing tests:',
      '⚠ sweep prunes a stale record # F-216: todo',
      'test-phases: guard tests green',
      '⎯⎯⎯ Unhandled Errors ⎯⎯⎯',
      'Error: worker exited unexpectedly',
    ].join('\n');
    expect(firstErrorLine(gateType('node scripts/test-phases.mjs'), out, root)).toBe('Error: worker exited unexpectedly');
  });
});

describe('resultLine', () => {
  it('GREEN and RED', () => {
    expect(resultLine({ name: 'tsc', status: 'GREEN', sec: 12.4 }, 5)).toBe('tsc   GREEN 12 s');
    expect(resultLine({ name: 'test', status: 'RED', sec: 40, first: 'x' }, 5)).toBe(
      'test  RED 40 s: x',
    );
    expect(resultLine({ name: 'test', status: 'RED', sec: 1 }, 5)).toBe('test  RED 1 s');
  });
});

describe('preparation: branch choice', () => {
  it('keeps the correct branch', () => {
    expect(
      branchDecision({ current: 'queue/A-1', branch: 'queue/A-1', dirty: true, ownCommits: 3 }),
    ).toEqual({ action: 'keep' });
  });
  it('checks out a clean, new worktree branch', () => {
    expect(
      branchDecision({
        current: 'worktree-agent-x',
        branch: 'queue/A-1',
        dirty: false,
        ownCommits: 0,
      }),
    ).toEqual({ action: 'checkout' });
  });
  it('denies when work would be lost', () => {
    expect(
      branchDecision({ current: 'another', branch: 'queue/A-1', dirty: true, ownCommits: 0 })
        .action,
    ).toBe('deny');
    expect(
      branchDecision({ current: 'another', branch: 'queue/A-1', dirty: false, ownCommits: 2 })
        .action,
    ).toBe('deny');
  });
  // An existing queue/<id> with commits ahead of the base (after release) must never be reset with -B.
  it('switches to an existing branch with commits ahead of the base instead of resetting it', () => {
    expect(
      branchDecision({
        current: 'worktree-agent-x',
        branch: 'queue/X',
        dirty: false,
        ownCommits: 0,
        measureCommits: 3,
      }),
    ).toEqual({ action: 'switch', measureCommits: 3 });
  });
  it('denies taking over an existing branch with commits from a dirty worktree', () => {
    const b = branchDecision({
      current: 'worktree-agent-x',
      branch: 'queue/X',
      dirty: true,
      ownCommits: 0,
      measureCommits: 2,
      base: 'main',
    });
    expect(b.action).toBe('deny');
    expect(b.reason).toContain('queue/X exists with 2 commit(s) ahead of main');
  });
  it('still denies when the worktree branch has commits, even if the target branch has some too', () => {
    expect(
      branchDecision({
        current: 'another',
        branch: 'queue/X',
        dirty: false,
        ownCommits: 1,
        measureCommits: 2,
      }).action,
    ).toBe('deny');
  });
  it('resets an existing branch without commits ahead of the base (nothing is lost)', () => {
    expect(
      branchDecision({
        current: 'worktree-agent-x',
        branch: 'queue/X',
        dirty: false,
        ownCommits: 0,
        measureCommits: 0,
      }),
    ).toEqual({ action: 'checkout' });
  });
});

// --continue takes over an existing branch (fix round or continuation in a new agent) without reset.
describe('preparation: --continue', () => {
  const basis = {
    current: 'worktree-agent-x',
    branch: 'queue/X',
    exists: true,
    dirty: false,
    ownCommits: 0,
  };
  it('switches to the branch without reset when it exists and is available', () => {
    expect(continueDecision(basis)).toEqual({ action: 'switch' });
  });
  it('keeps the branch when the worktree is already on it', () => {
    expect(continueDecision({ ...basis, current: 'queue/X', dirty: true })).toEqual({
      action: 'keep',
    });
  });
  it('denies when the branch does not exist (nothing to continue)', () => {
    const b = continueDecision({ ...basis, exists: false });
    expect(b.action).toBe('deny');
    expect(b.reason).toContain('queue/X does not exist');
  });
  it('denies from a dirty worktree', () => {
    expect(continueDecision({ ...basis, dirty: true }).action).toBe('deny');
  });
  it('denies from a detached HEAD with commits not on the base (they would be left dangling)', () => {
    const b = continueDecision({ ...basis, current: '', ownCommits: 2 });
    expect(b.action).toBe('deny');
    expect(b.reason).toContain('2 commit(s)');
  });
  it('switches from a worktree branch with its own commits (they stay on that branch)', () => {
    expect(continueDecision({ ...basis, ownCommits: 2 })).toEqual({ action: 'switch' });
  });
});

// WT-RELEASE-1: another worktree that holds the branch is detached when nothing in it can be lost, else named.
describe('preparation: a worktree that holds the branch', () => {
  const HELD = 'C:/repo/example/.claude/worktrees/agent-1';
  const clean = { main: false, status: '', ahead: '0' };
  const porcelain = [
    'worktree C:/repo/example',
    'HEAD aaa',
    'branch refs/heads/main',
    '',
    'worktree C:/repo/example/.claude/worktrees/agent-1',
    'HEAD bbb',
    'branch refs/heads/queue/X',
    '',
    'worktree C:/repo/example/.claude/worktrees/agent-2',
    'HEAD ccc',
    'detached',
    '',
  ].join('\n');
  /** A fake git: the answers per command, null for a command that fails; `calls` holds every command it got. */
  const fakeGit = (over: { list?: string | null; status?: string | null; ahead?: string | null; detach?: string | null } = {}) => {
    const g = { list: porcelain, status: '', ahead: '0', detach: '', ...over };
    const calls: string[] = [];
    const git = (args: string[]) => {
      const line = args.join(' ');
      calls.push(line);
      if (line.includes(' status ')) return g.status;
      if (line.includes(' rev-list ')) return g.ahead;
      return line.includes(' switch ') ? g.detach : null;
    };
    return { list: g.list, git, calls, detached: () => calls.filter((c) => c.includes('switch')) };
  };

  it('a clean holder is free', () => {
    expect(holderDecision(clean)).toEqual({ free: true });
  });
  it('a holder with uncommitted or untracked files is refused', () => {
    expect(holderDecision({ ...clean, status: '?? note.txt' })).toEqual({ free: false, why: 'it has uncommitted or untracked files' });
  });
  it('a holder with commits not on the branch is refused', () => {
    expect(holderDecision({ ...clean, ahead: '2' })).toEqual({ free: false, why: 'it has 2 commit(s) that are not on the branch' });
  });
  it('the main checkout is refused, also when it is clean', () => {
    expect(holderDecision({ ...clean, main: true })).toEqual({ free: false, why: 'it is the main checkout, which is never detached' });
  });
  it('a holder where an agent may still run is refused', () => {
    expect(holderDecision({ ...clean, busy: true })).toEqual({ free: false, why: 'an agent may still run there' });
  });
  it('a git read that fails is refused, never read as clean', () => {
    for (const x of [{ status: null }, { ahead: null }, { ahead: '' }]) {
      const d = holderDecision({ ...clean, ...x });
      expect(d.free).toBe(false);
      expect(d.why).toContain('git could not read it');
    }
  });

  it('detaches a clean holder and names it', () => {
    const f = fakeGit();
    const r = freeBranchHolders({ list: f.list, git: f.git, branch: 'queue/X' });
    expect(r).toEqual({ freed: [HELD], held: [] });
    expect(f.detached()).toEqual([`-C ${HELD} switch --detach -q`]);
    expect(holderLines(r, 'queue/X')).toEqual([`queue/X was checked out in ${HELD}, which is clean: freed it (git switch --detach).`]);
  });
  it('leaves a dirty holder alone and gives its path', () => {
    const f = fakeGit({ status: ' M a.txt' });
    const r = freeBranchHolders({ list: f.list, git: f.git, branch: 'queue/X' });
    expect(r).toEqual({ freed: [], held: [{ dir: HELD, why: 'it has uncommitted or untracked files' }] });
    expect(f.detached()).toEqual([]);
    expect(holderLines(r, 'queue/X')[0]).toContain(`git -C "${HELD}" switch --detach`);
  });
  it('leaves a holder with commits not on the branch, one git cannot read, and every holder while an agent may run', () => {
    const held = (over: Parameters<typeof fakeGit>[0], busy = false) => {
      const f = fakeGit(over);
      const r = freeBranchHolders({ list: f.list, git: f.git, branch: 'queue/X', busy });
      expect(r.freed).toEqual([]);
      expect(f.detached()).toEqual([]);
      return r.held.map((h: { dir: string; why: string }) => [h.dir, h.why]);
    };
    const UNREAD = 'git could not read it (if the folder is gone: git worktree prune)';
    expect(held({ ahead: '2' })).toEqual([[HELD, 'it has 2 commit(s) that are not on the branch']]);
    expect(held({ ahead: null })).toEqual([[HELD, UNREAD]]);
    expect(held({ status: null })).toEqual([[HELD, UNREAD]]);
    expect(held({}, true)).toEqual([[HELD, 'an agent may still run there']]);
  });
  it('an agent may run while an attempt is open, or with no attempts when the status was running', () => {
    const ended = { state: 'ended' };
    expect(agentMayRun({ status: 'waiting', attempts: [ended, { state: 'running' }] })).toBe(true);
    expect(agentMayRun({ status: 'picked', attempts: [{ state: 'reserved' }] })).toBe(true);
    expect(agentMayRun({ status: 'waiting' }, 'running')).toBe(true);
    expect(agentMayRun({ status: 'waiting', attempts: [ended] }, 'running')).toBe(false);
    expect(agentMayRun({ status: 'picked' })).toBe(false);
    expect(agentMayRun(undefined)).toBe(false);
  });
  it('never touches the main checkout, and advises no detach there', () => {
    const f = fakeGit();
    const r = freeBranchHolders({ list: f.list, git: f.git, branch: 'main' });
    expect(r.held.map((h: { dir: string }) => h.dir)).toEqual(['C:/repo/example']);
    expect(f.calls).toEqual([]);
    expect(holderLines(r, 'main')[0]).toContain('switch it to another branch there');
  });
  it('detaches none when one of two holders is refused', () => {
    const two = porcelain.replace('detached', 'branch refs/heads/queue/X').replace('refs/heads/main', 'refs/heads/queue/X');
    const f = fakeGit({ list: two });
    expect(freeBranchHolders({ list: f.list, git: f.git, branch: 'queue/X' }).freed).toEqual([]);
    expect(f.detached()).toEqual([]);
  });
  it('a failed worktree list or detach is said, never read as free', () => {
    expect(freeBranchHolders({ ...fakeGit({ list: null }), branch: 'queue/X' }).held).toEqual([
      { dir: null, why: 'git could not list the worktrees' },
    ]);
    expect(freeBranchHolders({ ...fakeGit({ detach: null }), branch: 'queue/X' })).toEqual({
      freed: [],
      held: [{ dir: HELD, why: 'git switch --detach failed there' }],
    });
  });
  it('is quiet when no other worktree holds the branch: own worktree, queue/X-r1, no holder', () => {
    const none = { freed: [], held: [] };
    expect(freeBranchHolders({ ...fakeGit(), branch: 'queue/X', except: HELD })).toEqual(none);
    expect(freeBranchHolders({ ...fakeGit({ list: porcelain.replace('queue/X', 'queue/X-r1') }), branch: 'queue/X' })).toEqual(none);
    expect(freeBranchHolders({ ...fakeGit(), branch: 'queue/Y' })).toEqual(none);
    expect(holderLines(none, 'queue/Y')).toEqual([]);
  });
});

describe('the link list (sharedLinks)', () => {
  it('normalizes and removes invalid and duplicate paths', () => {
    expect(
      trackLinks(['node_modules', 'web\\node_modules/', './node_modules', '../out', '/abs', 'C:/x', '']),
    ).toEqual(['node_modules', 'web/node_modules']);
  });
  it('tolerates an empty and an invalid list', () => {
    expect(trackLinks([])).toEqual([]);
    expect(trackLinks('node_modules' as unknown as string[])).toEqual([]);
  });
});

describe('glob paths in sharedLinks (TTM-6)', () => {
  // A main tree in memory: folder -> its sub folders. "" is the root.
  const tree: Record<string, string[]> = {
    '': ['packages', 'apps', 'node_modules'],
    packages: ['a', 'b', 'c', '.cache'],
    'packages/a': ['node_modules', 'src'],
    'packages/b': ['src'],
    'packages/c': ['node_modules'],
    apps: ['web'],
    'apps/web': ['node_modules'],
  };
  const listDirs = (rel: string) => tree[rel] ?? [];

  it('expands packages/*/node_modules to the existing folders only', () => {
    expect(trackLinks(['node_modules', 'packages/*/node_modules'], { listDirs })).toEqual([
      'node_modules',
      'packages/a/node_modules',
      'packages/c/node_modules',
    ]);
  });
  it('matches a * inside a segment, one level per *', () => {
    expect(trackLinks(['*/*/node_modules'], { listDirs })).toEqual([
      'apps/web/node_modules',
      'packages/a/node_modules',
      'packages/c/node_modules',
    ]);
    expect(trackLinks(['pack*/a/node_modules', 'packages/*/node_modules/x'], { listDirs })).toEqual([
      'packages/a/node_modules',
    ]);
  });
  it('drops "..", absolute, empty and ** paths with a glob', () => {
    expect(
      trackLinks(['packages/*/../node_modules', '../*/node_modules', '/x/*', 'C:/*', '**/node_modules', 'p/**'], {
        listDirs,
      }),
    ).toEqual([]);
  });
  it('never matches hidden folders with *', () => {
    expect(trackLinks(['packages/*'], { listDirs })).toEqual(['packages/a', 'packages/b', 'packages/c']);
  });
  it('stops at 500 links', () => {
    const many: Record<string, string[]> = { '': ['p'], p: Array.from({ length: 700 }, (_, i) => `x${i}`) };
    const out = trackLinks(['node_modules', 'p/*'], { listDirs: (r: string) => many[r] ?? [] });
    expect(out).toHaveLength(500);
    expect(out[0]).toBe('node_modules');
  });
  it('a folder that cannot be read gives no links', () => {
    const broken = () => {
      throw new Error('EACCES');
    };
    expect(trackLinks(['node_modules', 'packages/*/node_modules'], { listDirs: broken })).toEqual(['node_modules']);
  });
});

describe('pnpmRows (TTM-6)', () => {
  it('says nothing without pnpm-lock.yaml', () => {
    expect(pnpmRows({ lockFile: false, worktreeDir: 'C:/r/.claude/worktrees', storeDir: 'D:/s', sameDisk: false })).toEqual([]);
  });
  it('gives the worktree tip as INFO', () => {
    const rows = pnpmRows({ lockFile: true, worktreeDir: 'C:/r/.claude/worktrees', storeDir: 'C:/s', sameDisk: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('INFO');
    expect(rows[0].message).toMatch(/virtualStoreType: global/);
    expect(rows[0].fix).toMatch(/sharedLinks/);
  });
  it('warns when the worktree folder and the store are on different drives', () => {
    const rows = pnpmRows({ lockFile: true, worktreeDir: 'C:/r/.claude/worktrees', storeDir: 'D:/pnpm-store', sameDisk: false });
    expect(rows.map((r) => r.status)).toEqual(['INFO', 'WARN']);
    expect(rows[1].message).toMatch(/D:\/pnpm-store/);
    expect(rows[1].fix).toMatch(/store-dir/);
  });
  it('an unknown drive gives no WARN', () => {
    expect(pnpmRows({ lockFile: true, worktreeDir: 'C:/r', storeDir: null, sameDisk: null }).map((r) => r.status)).toEqual([
      'INFO',
    ]);
  });
});
