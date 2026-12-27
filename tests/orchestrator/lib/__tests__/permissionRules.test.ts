// =============================================================
// permissionRules.test.ts: the allow rules, ask rules and working folders built from the Permission prompts switches
// (lib/permissionRules.js, PERM-4).
//
// Why: these rules decide what runs without the owner's yes. Each group must give exactly its rules in both the Bash and
// the PowerShell form, the master switch off must give nothing, no allow may ever run any code or reach a forbidden
// command (node, npx, ravenseat heavy, settings, git push ...), every allow must pass the broad-permissions check, and a
// working folder is only listed when it exists outside the project.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { findBroad } from '../../../../plugin/scripts/orchestrator/lib/broadPermissions';
import { GROUP_ASKS, GROUPS, rulesFor, safeAllow } from '../../../../plugin/scripts/orchestrator/lib/permissionRules';

const ALL_OFF = { enabled: true, queueRead: false, queueWork: false, gitLocal: false, folders: false, checkpoints: false, tests: false };
const only = (key: string) => ({ ...ALL_OFF, [key]: true });
const ALL_ON = { enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: true, checkpoints: true, tests: true };
const both = (body: string) => [`Bash(${body})`, `PowerShell(${body})`];
const sortedUnique = (list: string[]) => [...new Set(list)].sort();

const tmp: string[] = [];
const mkdir = (name: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `perm4-${name}-`));
  tmp.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
});

const READ = ['show', 'info', 'state', 'since', 'stats', 'cost', 'doctor', 'checks', 'explain', 'forecast', 'blockers', 'decide',
  'catalog', 'plan', 'pulse-check', 'machine', 'capacity', 'conflicts', 'deliveries', 'help', 'takeover', 'projects'];
/** Read forms of commands that also have a form that writes: these bodies and no other (PERM-QUEUE-1). */
const READ_EXACT = ['ravenseat mode', 'ravenseat external', 'ravenseat external --all', 'ravenseat resolutions',
  'ravenseat resolutions --unlogged', 'ravenseat resolutions --unlogged *', 'ravenseat push-check', 'ravenseat push-check --json'];
const WORK_EXACT = ['ravenseat orchestrator pulse', 'ravenseat orchestrator pulse *', 'ravenseat resolutions *'];
/** Claude Code's matcher: `*` is any run of characters, the rest is literal. */
const matches = (rule: string, tool: string, cmd: string) => {
  if (!rule.startsWith(`${tool}(`)) return false;
  const body = rule.slice(tool.length + 1, -1);
  return new RegExp(`^${body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(cmd);
};
const WORK = ['add', 'edit', 'edit-many', 'fill', 'start', 'next', 'receive', 'merge', 'triage', 'gates', 'test', 'question',
  'resolve', 'block', 'unblock', 'park', 'pause', 'resume', 'rank', 'focus', 'finding', 'handover', 'prepare-track',
  'review-item', 'qa', 'wait', 'ask', 'relay', 'approve', 'continue', 'wiring', 'set'];

describe('rulesFor: each group alone gives exactly its rules, in both forms', () => {
  it('queueRead: bare and wildcard form of every read subcommand, and the exact read forms', () => {
    const r = rulesFor({ switches: only('queueRead') });
    expect(r.allow).toEqual(
      sortedUnique([...READ.flatMap((s) => [...both(`ravenseat ${s}`), ...both(`ravenseat ${s} *`)]), ...READ_EXACT.flatMap(both)]),
    );
    expect(r.allow).toContain('Bash(ravenseat show *)');
    expect(r.allow).toContain('PowerShell(ravenseat show *)');
    expect(r.ask).toEqual([]);
    expect(r.additionalDirectories).toEqual([]);
  });

  it('queueWork: bare and wildcard form of every local queue subcommand, and orchestrator pulse', () => {
    const r = rulesFor({ switches: only('queueWork') });
    expect(r.allow).toEqual(
      sortedUnique([...WORK.flatMap((s) => [...both(`ravenseat ${s}`), ...both(`ravenseat ${s} *`)]), ...WORK_EXACT.flatMap(both)]),
    );
    expect(r.allow).toContain('Bash(ravenseat merge *)');
    expect(r.ask).toEqual([]);
  });

  it('FRICTION-2612: no allow rule is listed that FORBIDDEN always drops, in the lists or written out in rulesFor', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'permissionRules.js'), 'utf8');
    const written = [...source.matchAll(/forms\('([^']+)'\)/g)].map((m) => m[1]);
    const words = [...GROUPS.queueRead, ...GROUPS.queueWork].flatMap((w) => [`ravenseat ${w}`, `ravenseat ${w} *`]);
    const listed = [...written, ...words, ...READ_EXACT, ...WORK_EXACT, ...GROUPS.gitLocal].flatMap(both);
    expect(listed.filter((rule) => !safeAllow(rule))).toEqual([]);
  });

  describe('PERM-QUEUE-1: the commands a queue takeover runs', () => {
    const allowed = (allow: string[], tool: string, cmd: string) => allow.some((r) => matches(r, tool, cmd));
    const READS = ['ravenseat takeover', 'ravenseat takeover --json', 'ravenseat projects', 'ravenseat projects --others', ...READ_EXACT];
    const PULSES = ['ravenseat orchestrator pulse', 'ravenseat orchestrator pulse --session "main"'];

    it.each(['Bash', 'PowerShell'])('%s: each read form is allowed by queueRead and the pulse by queueWork, and only by that group', (tool) => {
      const read = rulesFor({ switches: only('queueRead') }).allow;
      const work = rulesFor({ switches: only('queueWork') }).allow;
      const readOff = rulesFor({ switches: { ...ALL_ON, queueRead: false } }).allow;
      const workOff = rulesFor({ switches: { ...ALL_ON, queueWork: false } }).allow;
      for (const cmd of READS) {
        expect(allowed(read, tool, cmd), cmd).toBe(true);
      }
      // queueWork covers every form of resolutions with an argument, never the bare one (RESOLUTIONS-ALLOW-1).
      expect(READS.filter((cmd) => allowed(readOff, tool, cmd))).toEqual(['ravenseat resolutions --unlogged', 'ravenseat resolutions --unlogged *']);
      for (const cmd of PULSES) {
        expect(allowed(work, tool, cmd), cmd).toBe(true);
        expect(allowed(workOff, tool, cmd), `${cmd} with queueWork off`).toBe(false);
      }
    });

    it.each([
      'ravenseat mode lite', 'ravenseat mode full', 'ravenseat mode full --i-understand --by owner',
      'ravenseat external add --name x --files a', 'ravenseat external done x', 'ravenseat external accept T-1 abc123',
      'ravenseat external --all accept T-1 abc123', 'ravenseat push-check --watch-ci', 'ravenseat push-check --ci-recheck',
      'ravenseat push-check --json --watch-ci', 'ravenseat push-check --json --ci-recheck', 'ravenseat orchestrator stop',
      'ravenseat orchestrator --session x stop', 'ravenseat project X --delete',
      // A flag that is not listed asks, also on a form that only reads.
      'ravenseat mode --json', 'ravenseat external --since 3', 'ravenseat external --json',
      'ravenseat push-check --since x', 'ravenseat push-check --from origin/main',
    ])('%s matches no allow rule with every group on, in both shells', (cmd) => {
      const { allow } = rulesFor({ switches: ALL_ON, gates: { quick: ['npm run lint'], full: ['npm test'] } });
      for (const tool of ['Bash', 'PowerShell']) expect(allow.filter((r) => matches(r, tool, cmd)), tool).toEqual([]);
    });

    describe.each(['Bash', 'PowerShell'])('RESOLUTIONS-ALLOW-1, %s: resolutions', (tool) => {
      const read = rulesFor({ switches: only('queueRead') }).allow;
      const work = rulesFor({ switches: only('queueWork') }).allow;

      it.each(['ravenseat resolutions --unlogged Q12 Q14', 'ravenseat resolutions --unlogged --all'])('A1: %s passes with queueRead', (cmd) => {
        expect(allowed(read, tool, cmd)).toBe(true);
      });

      // `resolutions <id>` cannot be told from the marking form by a prefix rule, so it needs queueWork too.
      it.each(['ravenseat resolutions --mark-logged Q12', 'ravenseat resolutions --mark-logged Q12 Q14', 'ravenseat resolutions Q12'])(
        'A2: %s passes with queueWork and not with queueRead alone',
        (cmd) => {
          expect(allowed(work, tool, cmd)).toBe(true);
          expect(allowed(read, tool, cmd)).toBe(false);
        },
      );

      it('A3: every resolutions command the CLI prints as the next step passes with its group', () => {
        const CLI = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli');
        const printed = ['wait.mjs', 'owner.mjs'].flatMap((f) =>
          [...fs.readFileSync(path.join(CLI, f), 'utf8').matchAll(/(?:run|then|older not shown): ((?:\$\{CLI\}|ravenseat) resolutions [^`\n]*)`/g)].map((m) =>
            m[1].replace('${CLI}', 'ravenseat').replace('${answeredIds(all)}', ' Q12 Q14').replace(/\$\{toMark\b.*\}$/, 'Q12 Q14'),
          ),
        );
        expect(printed).toEqual(['ravenseat resolutions --unlogged Q12 Q14', 'ravenseat resolutions --unlogged --all', 'ravenseat resolutions --mark-logged Q12 Q14']);
        expect(printed.map((cmd) => [allowed(read, tool, cmd), allowed(work, tool, cmd)])).toEqual([[true, true], [true, true], [false, true]]);
      });

      it('known limit: --mark-logged after --unlogged passes with queueRead (the rule language cannot exclude a word)', () => {
        expect(allowed(read, tool, 'ravenseat resolutions --unlogged --mark-logged Q12')).toBe(true);
      });
    });

    // cli/orchestrator.mjs takes the first word as the subcommand, so what follows pulse never becomes stop.
    it.each(['ravenseat orchestrator pulse stop', 'ravenseat orchestrator pulse --event x'])('%s is a pulse: allowed by the pulse rule and no other', (cmd) => {
      const { allow } = rulesFor({ switches: ALL_ON });
      for (const tool of ['Bash', 'PowerShell']) expect(allow.filter((r) => matches(r, tool, cmd))).toEqual([`${tool}(ravenseat orchestrator pulse *)`]);
    });

    it('a command with a form that writes is in no GROUPS list: the push guard reads those by the bare command name', () => {
      for (const word of ['mode', 'external', 'resolutions', 'push-check', 'orchestrator'])
        for (const group of ['queueRead', 'queueWork'] as const) expect(GROUPS[group], `${group} ${word}`).not.toContain(word);
    });
  });

  it('PERM-12D: approve, continue, wiring and set get the allow; limit never does (it passes only on the owner line)', () => {
    const { allow } = rulesFor({ switches: { ...ALL_ON, gitLocal: false, folders: false, checkpoints: false, tests: false } });
    for (const sub of ['approve', 'continue', 'wiring', 'set'])
      for (const rule of [...both(`ravenseat ${sub}`), ...both(`ravenseat ${sub} *`)]) expect(allow, rule).toContain(rule);
    expect(allow.some((a) => /ravenseat limit/.test(a))).toBe(false);
    expect(allow.some((a) => /ravenseat settings/.test(a))).toBe(false);
  });

  it('gitLocal: add, commit, worktree add/list/prune, fetch, and git branch only in its list forms', () => {
    const r = rulesFor({ switches: only('gitLocal') });
    expect(r.allow).toEqual(
      sortedUnique(
        ['git add *', 'git commit *', 'git worktree add *', 'git worktree list*', 'git worktree prune*', 'git fetch',
          'git fetch *', 'git branch', 'git branch --list', 'git branch --show-current'].flatMap(both),
      ),
    );
    // No allow can cover git branch -D.
    expect(r.allow.some((a) => /git branch(?: \*|\*)/.test(a))).toBe(false);
    expect(r.ask).toEqual(sortedUnique(['git fetch *--upl*', 'git fetch-pack*'].flatMap(both)));
    expect(r.ask).toEqual(GROUP_ASKS.gitLocal.flatMap(both).sort());
  });

  it('gitLocal: no allow covers git fetch-pack, and a fetch with a program option asks (review H1)', () => {
    const r = rulesFor({ switches: only('gitLocal') });
    const allowed = (cmd: string) => r.allow.some((a) => matches(a, 'Bash', cmd));
    const asked = (cmd: string) => r.ask.some((a) => matches(a, 'Bash', cmd));
    expect(r.allow).not.toContain('Bash(git fetch*)');
    expect(r.allow).not.toContain('PowerShell(git fetch*)');
    expect(allowed('git fetch')).toBe(true);
    expect(allowed('git fetch origin main')).toBe(true);
    expect(asked('git fetch origin main')).toBe(false);
    for (const cmd of ['git fetch-pack --upload-pack=evil .', 'git fetch-pack x']) {
      expect(allowed(cmd), cmd).toBe(false);
      expect(asked(cmd), cmd).toBe(true);
    }
    // git takes any unambiguous abbreviation of a long option: --upl is the shortest one for --upload-pack (review r2 H1).
    for (const cmd of ['git fetch --upload-pack=evil .', 'git fetch --upload-pack evil .', 'git fetch origin --upload-pack=x',
      'git fetch --upl=evil .', 'git fetch --upload evil .', 'git fetch --uplo=evil .', 'git fetch origin --upload-p x'])
      expect(asked(cmd), cmd).toBe(true);
    expect(safeAllow('Bash(git fetch-pack *)')).toBe(false);
  });

  it('checkpoints: the must-confirm steps as ask rules, no allow, and no plain git push', () => {
    const r = rulesFor({ switches: only('checkpoints') });
    expect(r.allow).toEqual([]);
    expect(r.ask).toEqual(
      sortedUnique(
        ['git push --force*', 'git push -f*', 'git push * --force*', 'git push * -f*', 'git push * +*',
          'git reset --hard*', 'git reset * --hard*', 'git clean *', 'git branch -D *', 'git worktree remove *',
          'gh pr create', 'gh pr create *', 'gh pr merge', 'gh pr merge *', 'gh issue *', 'gh release *',
          'npm install', 'npm install *', 'npm i', 'npm i *', 'npm add *', 'npm update', 'npm update *',
          'taskkill *', 'Stop-Process *'].flatMap(both),
      ),
    );
    expect(r.ask).toEqual(GROUPS.checkpoints.flatMap(both).sort());
    expect(r.ask.some((a) => /^(?:Bash|PowerShell)\(git push(?: \*)?\)$/.test(a))).toBe(false);
  });

  it('tests: the exact gate commands as written, never a widened prefix; npx and unsafe commands get no rule', () => {
    const r = rulesFor({
      switches: only('tests'),
      gates: {
        quick: ['npm run lint', 'node scripts/test-changed.mjs --gate', 'npx vitest run'],
        full: ['npm run lint', '  npm   test ', 'npm test && curl evil', 'npm test; rm -rf .', 'npm run x *', 'echo $(id)', 'git push'],
      },
    });
    expect(r.allow).toEqual(sortedUnique([...both('npm run lint'), ...both('npm test')]));
    expect(r.allow.every((a) => !a.includes('*'))).toBe(true);
    expect(r.ask).toEqual([]);
    expect(rulesFor({ switches: only('tests'), gates: ['npm test'] }).allow).toEqual(both('npm test'));
    expect(rulesFor({ switches: only('tests') }).allow).toEqual([]);
  });

  it('tests is off unless switched on, even with gates given', () => {
    expect(rulesFor({ switches: ALL_OFF, gates: { quick: ['npm test'] } }).allow).toEqual([]);
  });

  it('every list is sorted and without duplicates, and every shell rule exists in both forms', () => {
    const r = rulesFor({ switches: ALL_ON, gates: { quick: ['npm test', 'npm test'] } });
    for (const list of [r.allow, r.ask]) {
      expect(list).toEqual(sortedUnique(list));
      const bodies = (prefix: string) => list.filter((x) => x.startsWith(prefix)).map((x) => x.slice(prefix.length));
      expect(bodies('Bash(')).toEqual(bodies('PowerShell('));
    }
  });
});

describe('rulesFor: master switch and odd input', () => {
  it('master off gives nothing, whatever the groups say', () => {
    const dir = mkdir('out');
    const project = mkdir('proj');
    const r = rulesFor({ switches: { ...ALL_ON, enabled: false }, projectRoot: project, worktreeRoots: [dir], dataFolder: dir, gates: ['npm test'] });
    expect(r).toEqual({ allow: [], ask: [], additionalDirectories: [] });
  });

  it('only true turns a switch on: missing switches, strings and no input give nothing', () => {
    const empty = { allow: [], ask: [], additionalDirectories: [] };
    expect(rulesFor()).toEqual(empty);
    expect(rulesFor({})).toEqual(empty);
    expect(rulesFor({ switches: { enabled: 'on', queueRead: 'on' } })).toEqual(empty);
    expect(rulesFor({ switches: { enabled: true, queueRead: 1 } })).toEqual(empty);
  });
});

describe('rulesFor: forbidden allows', () => {
  const FORBIDDEN_STARTS = ['Bash(*)', 'Bash(node', 'Bash(npx'];
  const FORBIDDEN_WORDS = ['ravenseat heavy', 'ravenseat run', 'ravenseat settings', 'guards', 'helpers', 'unlock', 'share',
    'backup', 'cloud', 'update', 'tidy', 'git push', 'git checkout', 'git reset', 'rm', 'node', 'npx'];
  const SUBS = ['guards', 'helpers', 'unlock', 'share', 'backup', 'cloud', 'update', 'tidy'];
  const hostileGates = ['node -e x', 'npx vitest', 'rm -rf x', 'git push', 'git checkout main', 'git reset --hard',
    'ravenseat heavy -- npm test', 'ravenseat run x', 'ravenseat settings set a b', 'ravenseat guards off',
    'ravenseat unlock', 'ravenseat share on', 'ravenseat backup on x', 'ravenseat cloud send', 'ravenseat update', 'ravenseat tidy',
    'ravenseat helpers approve', 'curl x', 'NODE x', 'Npx x'];

  it('no allow ever equals or starts with a forbidden command, in any combination of switches', () => {
    const keys = Object.keys(ALL_ON).filter((k) => k !== 'enabled');
    const hits: string[] = [];
    let seen = 0;
    for (let mask = 0; mask < 1 << keys.length; mask++) {
      const switches: Record<string, boolean> = { enabled: true };
      keys.forEach((k, i) => (switches[k] = (mask & (1 << i)) !== 0));
      const { allow } = rulesFor({ switches, gates: { quick: hostileGates, full: ['npm test'] } });
      seen += allow.length;
      for (const rule of allow) {
        const body = rule.replace(/^(?:Bash|PowerShell)\(/, '').replace(/\)$/, '').toLowerCase();
        if (FORBIDDEN_STARTS.some((s) => rule.startsWith(s))) hits.push(rule);
        if (FORBIDDEN_WORDS.some((w) => body === w || body.startsWith(`${w} `) || body.startsWith(`${w}*`))) hits.push(rule);
        if (SUBS.some((sub) => body.startsWith(`ravenseat ${sub}`))) hits.push(rule);
      }
    }
    expect(seen).toBeGreaterThan(1000);
    expect(hits).toEqual([]);
  });

  it('safeAllow refuses the forbidden shapes and passes the narrow ones', () => {
    for (const bad of ['Bash(*)', 'Bash()', 'Bash(node *)', 'PowerShell(npx vitest)', 'Bash(rm -rf x)', 'Bash(git push *)',
      'Bash(ravenseat heavy *)', 'PowerShell(ravenseat settings *)', 'Bash(curl *)', 'Bash(git checkout -- x)', 'Read(*)'])
      expect(safeAllow(bad), bad).toBe(false);
    for (const good of ['Bash(ravenseat show *)', 'PowerShell(git commit *)', 'Bash(npm test)'])
      expect(safeAllow(good), good).toBe(true);
  });

  // Salvaged from reviewFixesS12.test.ts (TC-1c, RV-SMALL C4): a VAR=val prefix or an interpreter named by its path
  // cannot pass FORBIDDEN, neither as a rule nor through a gate command.
  it('an interpreter by its path, a leading VAR=val and the env command are refused; such gate commands give no allow', () => {
    for (const body of ['/usr/bin/node x.mjs', '/usr/local/bin/npx vitest', 'C:/tools/node.exe a.js', '"C:/Program Files/nodejs/node.exe" a.js',
      '& "C:/Program Files/nodejs/node.exe" a.js', './bash run.sh', 'NODE_OPTIONS=--require=./x.js npm run lint', 'A=1 B=2 node x', 'env node x', 'FOO=bar'])
      expect(safeAllow(`Bash(${body})`), body).toBe(false);
    expect(safeAllow('Bash(scripts/check-docs.sh)')).toBe(true);
    const r = rulesFor({
      switches: { enabled: true, tests: true },
      gates: { quick: ['npm run lint', '/usr/bin/node scripts/test-phases.mjs', 'NODE_OPTIONS=--inspect npm test', '/usr/local/bin/npx vitest run'], full: [] },
    } as never);
    expect(r.allow).toEqual(['Bash(npm run lint)', 'PowerShell(npm run lint)']);
  });
});

describe('rulesFor: every allow passes findBroad', () => {
  it('no hit for any generated allow, in either form', () => {
    const { allow } = rulesFor({ switches: ALL_ON, gates: { quick: ['npm run lint', 'npm test'] } });
    expect(allow.length).toBeGreaterThan(100);
    expect(findBroad(JSON.stringify({ permissions: { allow } }))).toEqual([]);
    const asBash = allow.map((a) => a.replace(/^PowerShell\(/, 'Bash('));
    expect(findBroad(JSON.stringify({ permissions: { allow: asBash } }))).toEqual([]);
  });
});

describe('rulesFor: additionalDirectories', () => {
  it('lists existing worktree roots and the data folder outside the project', () => {
    const project = mkdir('proj');
    const wt = mkdir('wt');
    const data = mkdir('data');
    const r = rulesFor({ switches: only('folders'), projectRoot: project, worktreeRoots: [wt, wt], dataFolder: data });
    expect(r.additionalDirectories).toEqual([path.resolve(wt), path.resolve(data)].sort());
    expect(r.allow).toEqual([]);
    expect(r.ask).toEqual([]);
  });

  it('a missing folder or one inside the project gives nothing', () => {
    const project = mkdir('proj');
    fs.mkdirSync(path.join(project, '.claude', 'worktrees'), { recursive: true });
    fs.mkdirSync(path.join(project, 'scripts', '.queue'), { recursive: true });
    const gone = path.join(os.tmpdir(), `perm4-missing-${process.pid}-${Date.now()}`);
    const r = rulesFor({
      switches: only('folders'),
      projectRoot: project,
      worktreeRoots: [gone, path.join(project, '.claude', 'worktrees'), '.claude/worktrees', project],
      dataFolder: 'scripts/.queue',
    });
    expect(r.additionalDirectories).toEqual([]);
  });

  it('a project subfolder whose name starts with two dots is inside, not outside (review L1)', () => {
    const project = mkdir('proj');
    const dotted = path.join(project, '..data');
    fs.mkdirSync(dotted);
    const r = rulesFor({ switches: only('folders'), projectRoot: project, worktreeRoots: [dotted], dataFolder: '..data' });
    expect(r.additionalDirectories).toEqual([]);
  });

  it('a folder that holds the project, the home folder or a drive root gives nothing', () => {
    const outer = mkdir('outer');
    const project = path.join(outer, 'proj');
    fs.mkdirSync(project);
    const root = path.parse(outer).root;
    const r = rulesFor({ switches: only('folders'), projectRoot: project, worktreeRoots: [outer, os.homedir(), root], dataFolder: root });
    expect(r.additionalDirectories).toEqual([]);
  });

  it('a file, an odd value or a missing project root gives nothing', () => {
    const project = mkdir('proj');
    const outside = mkdir('file');
    const file = path.join(outside, 'f.txt');
    fs.writeFileSync(file, 'x');
    expect(rulesFor({ switches: only('folders'), projectRoot: project, worktreeRoots: [file, '', 42 as unknown as string] }).additionalDirectories).toEqual([]);
    expect(rulesFor({ switches: only('folders'), worktreeRoots: [mkdir('wt')] }).additionalDirectories).toEqual([]);
    expect(rulesFor({ switches: only('folders'), projectRoot: 'relative/proj', worktreeRoots: [mkdir('wt')] }).additionalDirectories).toEqual([]);
  });

  it('folders off gives no folders even when they exist', () => {
    const project = mkdir('proj');
    expect(rulesFor({ switches: ALL_OFF, projectRoot: project, worktreeRoots: [mkdir('wt')] }).additionalDirectories).toEqual([]);
  });
});
