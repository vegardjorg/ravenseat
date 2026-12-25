// =============================================================
// controlFiles.test.ts: the main tree's control files (lib/controlFiles.js): what counts as one, the write guard for
// the file tools and for a shell line, and the fingerprint fill records and receive compares.
//
// Why: a track runs as the owner, so it can write the main tree's queue.config.json, .claude/, CLAUDE*.md, .git/hooks,
// .git/config and the plugin's own scripts. Those steer the orchestrator, the guards and every later session, and a
// write there gets around every flag the push guard denies (plans/ekstern-saas-vurdering-2026-11-15.md, F1).
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CF = require('../../../../plugin/scripts/orchestrator/lib/controlFiles.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const MAIN = path.resolve(os.tmpdir(), 'cf-main');
const SCRIPTS = path.resolve(os.tmpdir(), 'cf-plugin', 'scripts', 'orchestrator');
const WT = path.resolve(os.tmpdir(), 'cf-worktrees', 'A');
const where = { mainTree: MAIN, scriptsDir: SCRIPTS, configFile: path.join(MAIN, 'queue.config.json') };
const m = (...p: string[]) => path.join(MAIN, ...p);

describe('controlKind: what is a control file of the main tree', () => {
  it.each([
    [m('queue.config.json'), 'queue.config.json'],
    [m('.claude', 'settings.json'), '.claude/'],
    [m('.claude', 'settings.local.json'), '.claude/'],
    [m('.claude', 'agents', 'track.md'), '.claude/'],
    [m('CLAUDE.md'), 'CLAUDE*.md'],
    [m('CLAUDE.local.md'), 'CLAUDE*.md'],
    [m('docs', 'CLAUDE.md'), 'CLAUDE*.md'],
    [m('.git', 'hooks', 'pre-commit'), '.git/hooks/'],
    [m('.git', 'config'), '.git/config'],
    [path.join(SCRIPTS, 'lib', 'pushGuard.js'), "the plugin's scripts"],
    // H3 (review 17.12 21:38, HOOKS-1): user hooks run as the owner, the guard registry and the folder layout's files.
    [m('.ravenseat', 'hooks', 'after-merge.mjs'), '.ravenseat/'],
    [m('.ravenseat', 'guards.json'), '.ravenseat/'],
    [m('.ravenseat', 'plugin', 'x.mjs'), '.ravenseat/'],
    [m('.ravenseat', 'database', 'x.json'), '.ravenseat/'], // only data/ itself is free, not a name that starts with it
  ])('%s is %s', (file, kind) => {
    expect(CF.controlKind(file, where)).toBe(kind);
  });

  it.each([
    [m('src', 'app.ts')],
    [m('README.md')],
    [m('.claude', 'worktrees', 'agent-A', '.claude', 'settings.json')],
    [m('.claude', 'worktrees', 'agent-A', 'CLAUDE.md')],
    [m('.git', 'worktrees', 'A', 'HEAD')],
    [path.join(WT, '.claude', 'settings.json')],
    [path.join(WT, 'queue.config.json')],
    [path.join(WT, 'CLAUDE.md')],
    [path.join(WT, '.ravenseat', 'hooks', 'x.mjs')],
    [m('.ravenseat', 'queue', 'catalog', 'x.md')], // the folder layout's docs folder, as docs/queue/ in the root layout
    // M7 (review 18.12): the data folder of `setup --root .ravenseat` (mission/, queue.json) is the queue's own data.
    [m('.ravenseat', 'data', 'mission', 'T-1.md')],
    [m('.ravenseat', 'data')],
  ])('%s is not', (file) => {
    expect(CF.controlKind(file, where)).toBeNull();
  });

  it('a queue.config.json elsewhere (QUEUE_CONFIG) is the config too', () => {
    const other = path.resolve(os.tmpdir(), 'cf-folder', 'queue.config.json');
    expect(CF.controlKind(other, { ...where, configFile: other })).toBe('queue.config.json');
  });
});

describe('assessControlWrite: the file tools', () => {
  const base = { ...where, guardedTypes: new Set<string>() };
  it('a track writing the main tree settings is denied, with the file and the way out', () => {
    const r = CF.assessControlWrite({ ...base, agentType: 'track', filePath: m('.claude', 'settings.json') });
    expect(r?.rule).toBe('control-file');
    expect(r?.reason).toContain('.claude/settings.json');
    expect(r?.reason).toMatch(/main tree/);
    expect(r?.reason).toMatch(/report/);
  });

  it('every queue agent is guarded, the plugin prefix too, and any subagent with agentGuard.enabled; the main session never', () => {
    for (const t of ['track-d', 'ravenseat:track', 'reviewer'])
      expect(CF.assessControlWrite({ ...base, agentType: t, filePath: m('queue.config.json') }), t).not.toBeNull();
    // Q-U2 (owner 12.12): the user's own subagents only with agentGuard.enabled on (B3, opt-in).
    expect(CF.assessControlWrite({ ...base, agentType: 'general-purpose', filePath: m('queue.config.json'), agentGuard: { enabled: true } })).not.toBeNull();
    expect(CF.assessControlWrite({ ...base, agentType: 'general-purpose', filePath: m('queue.config.json') })).toBeNull();
    expect(CF.assessControlWrite({ ...base, agentType: null, filePath: m('queue.config.json') })).toBeNull();
  });

  it('the track\'s own worktree copy is free, and so is the rest of the main tree', () => {
    expect(CF.assessControlWrite({ ...base, agentType: 'track', filePath: path.join(WT, '.claude', 'settings.json') })).toBeNull();
    expect(CF.assessControlWrite({ ...base, agentType: 'track', filePath: m('src', 'a.ts') })).toBeNull();
  });

  it('controlFiles.guard false lets it through (a weakened guard)', () => {
    expect(CF.assessControlWrite({ ...base, agentType: 'track', filePath: m('CLAUDE.md'), enabled: false })).toBeNull();
  });
});

describe('controlShellReason: a shell line that writes a control file', () => {
  const ctx = { ...where, cwd: WT };
  const fw = (p: string) => p.replace(/\\/g, '/');
  it.each([
    [`echo {} > ${fw(m('queue.config.json'))}`],
    [`echo x >> "${m('.claude', 'settings.json')}"`],
    [`cp evil.json ${fw(m('.claude', 'settings.local.json'))}`],
    [`node -e "require('fs').writeFileSync('${fw(m('queue.config.json'))}', '{}')"`],
    [`Set-Content -Path ${m('CLAUDE.md')} -Value x`],
    [`cd ${fw(MAIN)} && echo x > queue.config.json`],
    [`git -C ${fw(MAIN)} checkout -- .claude/settings.json`],
    [`sed -i s/a/b/ ${fw(m('.git', 'config'))}`],
    [`printf '#!/bin/sh' > ${fw(m('.git', 'hooks', 'pre-commit'))}`],
    [`bash -c "echo x > ${fw(m('.claude', 'agents', 'x.md'))}"`],
    [`rm ${fw(path.join(SCRIPTS, 'hook-write-guard.mjs'))}`],
    [`python -c "open('${fw(m('queue.config.json'))}', 'w').write('{}')"`],
  ])('denied: %s', (command) => {
    const r = CF.controlShellReason(command, ctx);
    expect(r?.rule, command).toBe('control-file');
  });

  it.each([
    [`cat ${fw(m('queue.config.json'))}`],
    [`cat ${fw(m('queue.config.json'))} > notes.json`],
    ['echo x > .claude/settings.json'],
    ['echo x > CLAUDE.md'],
    [`git -C ${fw(MAIN)} log --oneline -3`],
    ['npm test'],
    [`grep -n push ${fw(path.join(SCRIPTS, 'lib', 'pushGuard.js'))}`],
  ])('free: %s', (command) => {
    expect(CF.controlShellReason(command, ctx), command).toBeNull();
  });

  // FR-8: a write word inside a file name or a pattern of a line that only reads is no write.
  it('a line that only reads a control file is free, also with a write word in a name or a pattern', () => {
    const rules = fw(m('plugin', 'CLAUDE.queue.md'));
    const install = fw(m('plugin', 'docs', 'install.md'));
    for (const c of [
      `wc -l ${rules} ${install}`,
      `grep -rln "copy" ${rules}`,
      `grep -n rename ${fw(m('CLAUDE.md'))} | sort | uniq -c | head -5`,
      `git log --oneline --grep=reset -- ${fw(m('CLAUDE.md'))}`,
      `Get-Content ${fw(m('CLAUDE.md'))} | Select-String install`,
    ])
      expect(CF.controlShellReason(c, ctx), c).toBeNull();
  });

  it('a read with an option that writes or runs a program, or a line with anything else, keeps the deny', () => {
    const md = fw(m('CLAUDE.md'));
    const w = ['co', 'py'].join(''); // a write word, built at run time
    const cp = w.slice(0, 1) + 'p';
    for (const c of [
      `sort -o ${md} ${w}.txt`,
      `sort --output=${md} ${w}.txt`,
      `uniq ${w}.txt ${md}`,
      `git diff --output=${md} ${w}`,
      `git grep --open-files-in-pager=${w} x -- ${md}`,
      `git grep -O ${w} -- ${md}`,
      `rg --pre=${w} x ${md}`,
      `cat ${w}.txt | tee ${md}`,
      `echo $(${cp} a ${md})`,
      `for f in ${md}; do ${cp} a "$f"; done`,
      `wc -l ${md} && ${cp} a ${md}`,
      `${cp} a ${md} 2> ${w}.log`,
      `echo x > ${md}`,
    ])
      expect(CF.controlShellReason(c, ctx)?.rule, c).toBe('control-file');
  });

  // fr678 fix round 1 (review M2, M3, L1): forms the read list let through, built at run time.
  const md1 = fw(m('CLAUDE.md'));
  const w1 = ['co', 'py'].join('');
  const cp1 = w1.slice(0, 1) + 'p';
  const DL = String.fromCharCode(36);
  const SQ = String.fromCharCode(39);
  it('fix round 1 item 3: git takes only an allow-list of options (no abbreviation of --open-files-in-pager or --output)', () => {
    for (const c of [
      `git grep --open=${w1} x -- ${md1}`,
      `git grep --op ${w1} -- ${md1}`,
      `git grep --open-files=${w1} x -- ${md1}`,
      `git diff --out=${md1} ${w1}`,
      `git log --outp=${md1} ${w1}`,
      `git log --ext-diff -p ${w1} -- ${md1}`,
    ])
      expect(CF.controlShellReason(c, ctx)?.rule, c).toBe('control-file');
    for (const c of [`git log --oneline -5 --grep=${w1} -- ${md1}`, `git grep -n -i ${w1} -- ${md1}`, `git show HEAD~1 --stat -- ${md1}`])
      expect(CF.controlShellReason(c, ctx), c).toBeNull();
  });
  it('fix round 1 item 4: test -v and printf -v (bash runs an array subscript) are no plain read', () => {
    const sub = `${SQ}a[${DL}(${cp1} x ${md1})]${SQ}`;
    for (const c of [`test -v ${sub}`, `printf -v ${sub} x`, `printf x ${md1} ${w1}`, `test -f ${md1} ${w1}`])
      expect(CF.controlShellReason(c, ctx)?.rule, c).toBe('control-file');
  });
  it('fix round 1 item 5: sort --out= (an abbreviation) and uniq - <file> (an output operand) write', () => {
    for (const c of [`sort --out=${md1} ${w1}.txt`, `sort --o ${md1} ${w1}.txt`, `uniq - ${md1} ${w1}`, `uniq -c ${w1}.txt ${md1}`, `sort -T /tmp ${w1}.txt ${md1}`])
      expect(CF.controlShellReason(c, ctx)?.rule, c).toBe('control-file');
    for (const c of [`sort -n ${md1} | uniq -c`, `uniq -c ${md1}`, `sort -k 2,2n ${md1} ${w1}.txt`])
      expect(CF.controlShellReason(c, ctx), c).toBeNull();
  });
  it('fix round 2 item 3: rg takes only an allow-list of plain search options', () => {
    for (const c of [`rg --hostname-bin=${w1} x ${md1}`, `rg --pre ${w1} x ${md1}`, `rg --search-zip --pre-glob=* ${w1} ${md1}`, `rg -z ${w1} ${md1}`])
      expect(CF.controlShellReason(c, ctx)?.rule, c).toBe('control-file');
    for (const c of [`rg -n -i ${w1} ${md1}`, `rg --files-with-matches --glob=*.md ${w1} ${md1}`, `rg -l -t md ${w1} -- ${md1}`])
      expect(CF.controlShellReason(c, ctx), c).toBeNull();
  });

  // FR-6: a deny of a shell line names the way out (the guard cannot read a heredoc or inline code).
  it('every shell deny reason names the way out', () => {
    const md = fw(m('CLAUDE.md'));
    const H = 'EO' + 'F';
    const way = 'use the Edit or Write tool, or a script file in your scratchpad';
    expect(CF.SHELL_WAY_OUT).toContain(way);
    for (const c of [`echo x > ${md}`, `cat > ${md} <<'${H}'\nx\n${H}`, `node -e "require('fs').writeFileSync('${md}', 'x')"`]) {
      const r = CF.controlShellReason(c, ctx);
      expect(r?.rule, c).toBe('control-file');
      expect(r?.reason, c).toContain(way);
      expect(r?.reason, c).toMatch(/report/);
    }
    for (const c of ['git config core.hooksPath x', 'git remote add x https://x'])
      expect(CF.controlShellReason(c, ctx)?.reason, c).toMatch(/report: the owner decides/);
  });

  it('git config and git remote that write the shared config are denied; reading is free', () => {
    for (const c of ['git config remote.origin.url https://x', 'git config --global user.name x', 'git remote set-url origin x', 'git config --unset core.bare'])
      expect(CF.controlShellReason(c, ctx)?.kind, c).toBe('.git/config');
    for (const c of ['git config --get remote.origin.url', 'git config user.name', 'git config --list', 'git remote -v'])
      expect(CF.controlShellReason(c, ctx), c).toBeNull();
  });

  it('H3: a shell write of a user hook in the main tree is denied', () => {
    const hook = fw(m('.ravenseat', 'hooks', 'after-merge.mjs'));
    expect(CF.controlShellReason(`echo x > ${hook}`, ctx)?.kind).toBe('.ravenseat/');
    expect(CF.controlShellReason(`cp evil.mjs ${hook}`, ctx)?.kind).toBe('.ravenseat/');
    expect(CF.controlShellReason(`echo x > ${fw(m('.ravenseat', 'guards.json'))}`, ctx)?.kind).toBe('.ravenseat/');
    // Relative paths: with the cwd at the main tree, and after a cd into .ravenseat/ named on the line.
    const atMain = { ...where, cwd: MAIN };
    expect(CF.controlShellReason('echo x > .ravenseat/hooks/after-merge.mjs', atMain)?.kind).toBe('.ravenseat/');
    expect(CF.controlShellReason('cp evil.json .ravenseat/guards.json', atMain)?.kind).toBe('.ravenseat/');
    expect(CF.controlShellReason(`cd ${fw(m('.ravenseat'))} && echo x > hooks/x.mjs`, ctx)?.kind).toBe('.ravenseat/');
    // The docs folder of the folder layout stays free.
    expect(CF.controlShellReason('echo x > .ravenseat/queue/notes.md', atMain)).toBeNull();
  });

  it('a relative write counts when the cwd is the main tree', () => {
    expect(CF.controlShellReason('echo x > queue.config.json', { ...where, cwd: MAIN })?.kind).toBe('queue.config.json');
  });

  it('$CLAUDE_PROJECT_DIR is read as its value', () => {
    const env = { CLAUDE_PROJECT_DIR: MAIN };
    expect(CF.controlShellReason('echo x > "$CLAUDE_PROJECT_DIR/.claude/settings.json"', { ...ctx, env })?.kind).toBe('.claude/');
    expect(CF.controlShellReason('echo x > "$CLAUDE_PROJECT_DIR/.claude/settings.json"', { ...ctx, env: { CLAUDE_PROJECT_DIR: WT } })).toBeNull();
  });
});

describe('the fingerprint', () => {
  // Every temporary folder is removed after the block (TEST-LEAKS-1).
  const made: string[] = [];
  afterAll(() => {
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-fp-'));
    made.push(d);
    return d;
  };
  function tree() {
    const root = tmp();
    const scripts = tmp();
    fs.mkdirSync(path.join(root, '.claude', 'worktrees', 'agent-A'), { recursive: true });
    fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(root, 'queue.config.json'), '{}');
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'rules\n');
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{}');
    fs.writeFileSync(path.join(root, '.claude', 'worktrees', 'agent-A', 'x.ts'), 'x');
    fs.writeFileSync(path.join(root, '.git', 'config'), '[core]\n\tbare = false\n[branch "main"]\n\tremote = origin\n');
    fs.writeFileSync(path.join(scripts, 'queue.mjs'), 'x');
    return { root, scripts, at: { mainTree: root, scriptsDir: scripts, configFile: path.join(root, 'queue.config.json') } };
  }

  it('only short hashes, the worktrees left out, and nothing changed reads as nothing', () => {
    const { at } = tree();
    const fp = CF.fingerprint(at);
    expect(Object.keys(fp.files)).toEqual(expect.arrayContaining(['queue.config.json', 'CLAUDE.md', '.claude/settings.json', '.git/config']));
    expect(Object.keys(fp.files).some((k) => k.includes('worktrees'))).toBe(false);
    for (const v of Object.values(fp.files)) expect(v).toMatch(/^[0-9a-f]{16}$/);
    expect(CF.compare(fp, CF.fingerprint(at))).toEqual([]);
  });

  it('a changed setting, a new hook, a new agent and a removed CLAUDE.md are named', () => {
    const { root, scripts, at } = tree();
    const before = CF.fingerprint(at);
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"disableAllHooks":true}');
    fs.mkdirSync(path.join(root, '.claude', 'agents'));
    fs.writeFileSync(path.join(root, '.claude', 'agents', 'x.md'), 'x');
    fs.writeFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), 'x');
    fs.rmSync(path.join(root, 'CLAUDE.md'));
    fs.writeFileSync(path.join(scripts, 'queue.mjs'), 'changed');
    const changes = CF.compare(before, CF.fingerprint(at));
    expect(changes).toEqual(
      expect.arrayContaining([
        { name: '.claude/settings.json', change: 'changed' },
        { name: '.claude/agents/x.md', change: 'added' },
        { name: '.git/hooks/pre-commit', change: 'added' },
        { name: 'CLAUDE.md', change: 'removed' },
        { name: CF.SCRIPTS_KEY, change: 'changed' },
      ]),
    );
  });

  it('H3: a new or changed user hook and a changed guard registry under .ravenseat/ are named; its docs folder is not', () => {
    const { root, at } = tree();
    fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(root, '.ravenseat', 'queue'), { recursive: true });
    fs.writeFileSync(path.join(root, '.ravenseat', 'guards.json'), '{}');
    const before = CF.fingerprint(at);
    fs.writeFileSync(path.join(root, '.ravenseat', 'hooks', 'after-merge.mjs'), 'x');
    fs.writeFileSync(path.join(root, '.ravenseat', 'guards.json'), '{"x":1}');
    fs.writeFileSync(path.join(root, '.ravenseat', 'queue', 'notes.md'), 'x');
    expect(CF.compare(before, CF.fingerprint(at))).toEqual([
      { name: '.ravenseat/guards.json', change: 'changed' },
      { name: '.ravenseat/hooks/after-merge.mjs', change: 'added' },
    ]);
  });

  it('the link files of the Linear and Jira samples are not a change; every other file in .ravenseat/hooks/ is', () => {
    const { root, at } = tree();
    const hooks = path.join(root, '.ravenseat', 'hooks');
    fs.mkdirSync(path.join(hooks, 'sub'), { recursive: true });
    const before = CF.fingerprint(at);
    const own = ['linear-sync.json', 'linear-sync.json.lock', 'jira-sync.json', 'jira-sync.json.lock'];
    for (const f of own) fs.writeFileSync(path.join(hooks, f), '{}');
    expect(CF.compare(before, CF.fingerprint(at))).toEqual([]);

    const others = ['linear-sync.json.mjs', 'jira-sync.mjs', 'linear-sync.mjs', 'jira-sync.json.lock.mjs', 'x-jira-sync.json', 'sub/linear-sync.json', 'sub/jira-sync.json.lock'];
    for (const f of others) fs.writeFileSync(path.join(hooks, f), 'x');
    const added = CF.fingerprint(at);
    const names = others.map((f) => `.ravenseat/hooks/${f}`).sort();
    expect(CF.compare(before, added)).toEqual(names.map((name) => ({ name, change: 'added' })));
    for (const f of others) fs.writeFileSync(path.join(hooks, f), 'changed');
    const changes = CF.compare(added, CF.fingerprint(at));
    expect(changes).toEqual(names.map((name) => ({ name, change: 'changed' })));
    expect(CF.warningLines('A', changes, { root })[0]).toMatch(/^CONTROL FILES CHANGED A: .*linear-sync\.json\.mjs \(changed\)/);

    // Only the fingerprint: a queue agent's own write of a link file is denied as before.
    for (const f of own) expect(CF.controlKind(path.join(hooks, f), { mainTree: root }), f).toBe(CF.KIND.ravenseat);
  });

  it('a hooks folder with more than MAX_FILES files (one hash): the link files still change nothing', () => {
    const { root, at } = tree();
    const hooks = path.join(root, '.ravenseat', 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    for (let i = 0; i <= CF.MAX_FILES; i++) fs.writeFileSync(path.join(hooks, `h${i}.mjs`), 'x');
    const before = CF.fingerprint(at);
    fs.writeFileSync(path.join(hooks, 'jira-sync.json'), '{}');
    expect(CF.compare(before, CF.fingerprint(at))).toEqual([]);
    fs.writeFileSync(path.join(hooks, 'h1.mjs'), 'changed');
    expect(CF.compare(before, CF.fingerprint(at))).toEqual([{ name: '.ravenseat/hooks/', change: 'changed' }]);
  });

  it('a new branch section in .git/config is not a change; a new remote url is', () => {
    const { root, at } = tree();
    const before = CF.fingerprint(at);
    fs.appendFileSync(path.join(root, '.git', 'config'), '[branch "queue/A"]\n\tmerge = refs/heads/x\n');
    expect(CF.compare(before, CF.fingerprint(at))).toEqual([]);
    fs.appendFileSync(path.join(root, '.git', 'config'), '[remote "origin"]\n\turl = https://elsewhere\n');
    expect(CF.compare(before, CF.fingerprint(at))).toEqual([{ name: '.git/config', change: 'changed' }]);
  });

  it.each([
    ['root', 'CLAUDE.queue.md'],
    ['folder', '.ravenseat/CLAUDE.queue.md'],
  ])('the queue rules file of the %s layout is hashed, and a change to it is named (review M2)', (layout, key) => {
    const { root, at } = tree();
    if (layout === 'folder') {
      fs.mkdirSync(path.join(root, '.ravenseat'));
      fs.renameSync(path.join(root, 'queue.config.json'), path.join(root, '.ravenseat', 'queue.config.json'));
    }
    fs.writeFileSync(path.join(root, key), 'queue rules\n');
    const before = CF.fingerprint(at);
    expect(Object.keys(before.files)).toContain(key);
    fs.writeFileSync(path.join(root, key), 'queue rules, edited\n');
    expect(CF.compare(before, CF.fingerprint(at))).toEqual([{ name: key, change: 'changed' }]);
  });

  it('a fingerprint of another tree compares as nothing', () => {
    const one = tree();
    const two = tree();
    expect(CF.compare(CF.fingerprint(one.at), CF.fingerprint(two.at))).toEqual([]);
  });

  it('the warning names the files, the tracks that ran too, and the changes that came through a commit are left out', () => {
    const changes = [
      { name: '.claude/settings.json', change: 'changed' },
      { name: 'CLAUDE.md', change: 'changed' },
    ];
    const kept = CF.unexplained(changes, { committed: new Set(['CLAUDE.md']) });
    expect(kept).toEqual([{ name: '.claude/settings.json', change: 'changed' }]);
    const lines = CF.warningLines('A', kept, { root: '/r', others: ['B'] });
    expect(lines[0]).toMatch(/^CONTROL FILES CHANGED A: \.claude\/settings\.json \(changed\)/);
    expect(lines.join('\n')).toContain('B');
    expect(CF.warningLines('A', [], { root: '/r' })).toEqual([]);
  });
});
