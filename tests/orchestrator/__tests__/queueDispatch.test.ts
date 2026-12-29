// =============================================================
// queueDispatch.test.ts: every command word queue.mjs dispatches on reaches a function that exists, and a command
// starts one node process and loads only the cli/ module it needs (review 2026-11-11, E2).
//
// Why: queue.mjs is a thin entry point; the commands live in cli/*.mjs. A dispatch line that names a function a module
// does not export, or an async command that is not awaited, would only show up when someone runs that one command.
// This test reads the dispatch chain (no spawn, nothing runs): each `command === '<word>'` branch loads its module with
// `(await import('./cli/<module>.mjs')).<function>()`, and that module exports the function. An async command function
// must be called with await. Every QUEUE_COMMANDS word (lib/cliHelp.js) needs a branch here.
// The modules are loaded per branch (not at the top), so `ravenseat mode` does not load all ~28 of them. Since a module
// is then the first cli/ module to load, each one dispatched is loaded on its own in a fresh process: an import cycle
// that only worked in the old fixed order would fail here, not when someone runs that command.
// Also: every cli/*.mjs module is loaded by queue.mjs, by another cli/ module, or by another entry script with import()
// (push-check.mjs --watch-ci loads cli/ciWatch.mjs), so none is left behind.
// And: `ravenseat <queue command>` runs queue.mjs in its own process (no second node), with the same output and exit code.
// And: `ravenseat <plugin> <command>` reaches the plugin's script, and a built-in command never reads the plugin list.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanEnvNoGit } from './helpers/runNode';

const DIR = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const SOURCE = fs.readFileSync(path.join(DIR, 'queue.mjs'), 'utf8');
const CLI = path.join(DIR, 'cli');
const MODULES = fs.readdirSync(CLI).filter((f) => f.endsWith('.mjs'));
const text = (f: string) => fs.readFileSync(path.join(CLI, f), 'utf8');

// The command dispatch starts at the `// ---- Commands` marker. Above it, queue.mjs may run a side call that is not a
// command branch (the stuck sweep's piggyback, JAM-9); those calls are read on their own (PIGGYBACK below).
const MARK = SOURCE.indexOf('// ---- Commands');
const HEAD = SOURCE.slice(0, MARK);
const COMMANDS = SOURCE.slice(MARK);
const CALL = /(await )?\(await import\('\.\/cli\/([\w.]+\.mjs)'\)\)\.(\w+)\(\);/g;

/** Each dispatch branch: the command word(s) in its test, the module it loads and the function it calls. */
const BRANCHES = [
  ...COMMANDS.matchAll(
    /(?:^if|^\} else if) \(([\s\S]*?)\) \{[ \t]*\n?(?:\s*\/\/[^\n]*\n)*\s*(await )?\(await import\('\.\/cli\/([\w.]+\.mjs)'\)\)\.(\w+)\((?:\{[^{}\n]*\})?\);\n/gm,
  ),
].map((m) => ({
  words: [...m[1].matchAll(/command === '([A-Za-z-]+)'/g)].map((w) => w[1]),
  awaited: Boolean(m[2]),
  file: m[3],
  fn: m[4],
}));
/** The side calls before the dispatch (not command branches): module and function, checked like a branch. */
const PIGGYBACK = [...HEAD.matchAll(CALL)].map((m) => ({ awaited: Boolean(m[1]), file: m[2], fn: m[3] }));

/**
 * How module `file` (under cli/) exports function `fn`: its own `export (async )?function fn(`, or a re-export
 * `export { ..., fn, ... } from './x.mjs'` followed one level to the module that defines it. Null when neither.
 */
function exportOf(file: string, fn: string): { async: boolean; from: string } | null {
  const src = fs.readFileSync(path.join(CLI, file), 'utf8');
  const own = new RegExp(`^export (async )?function ${fn}\\(`, 'm').exec(src);
  if (own) return { async: Boolean(own[1]), from: file };
  for (const m of src.matchAll(/^export \{([^}]*)\} from '(\.\.?\/[\w./]+\.mjs)';/gm)) {
    const names = m[1].split(',').map((n) => n.trim().split(/\s+as\s+/));
    const hit = names.find((n) => (n[1] ?? n[0]) === fn);
    if (!hit) continue;
    const target = path.posix.join(path.posix.dirname(file), m[2]);
    const def = new RegExp(`^export (async )?function ${hit[0]}\\(`, 'm').exec(fs.readFileSync(path.join(CLI, target), 'utf8'));
    return def ? { async: Boolean(def[1]), from: target } : null;
  }
  return null;
}

/** The sibling cli/ modules a module's source loads: `from './x.mjs'` or `import('./x.mjs')`. */
function usesIn(src: string): string[] {
  return [...src.matchAll(/(?:from |import\()'\.\/([\w.]+\.mjs)'/g)].map((m) => m[1]);
}
const H = require('../../../plugin/scripts/orchestrator/lib/cliHelp') as { QUEUE_COMMANDS: string[] };

describe('the dispatch in queue.mjs', () => {
  it('every QUEUE_COMMANDS word has a branch that calls a module function', () => {
    expect(MARK, 'queue.mjs has the // ---- Commands marker').toBeGreaterThan(0);
    const dispatched = new Set(BRANCHES.flatMap((b) => b.words));
    for (const c of H.QUEUE_COMMANDS) expect(dispatched.has(c), c).toBe(true);
    expect(BRANCHES.length).toBeGreaterThanOrEqual(H.QUEUE_COMMANDS.length);
  });

  it('each call names a cli/ module that exports the function (async ones are awaited)', () => {
    for (const b of BRANCHES) {
      expect(MODULES, `${b.words.join('/')}: ${b.file}`).toContain(b.file);
      const def = exportOf(b.file, b.fn);
      expect(def, `${b.words.join('/')}: ${b.file} exports ${b.fn}`).toBeTruthy();
      expect(b.awaited, `${b.words.join('/')}: ${b.fn} is ${def!.async ? 'async' : 'sync'}`).toBe(def!.async);
    }
  });

  it('each side call before the dispatch (stuck piggyback) names a cli/ module that exports the function (async ones are awaited)', () => {
    expect(PIGGYBACK.length).toBeGreaterThan(0);
    for (const p of PIGGYBACK) {
      expect(MODULES, p.file).toContain(p.file);
      const def = exportOf(p.file, p.fn);
      expect(def, `${p.file} exports ${p.fn}`).toBeTruthy();
      expect(p.awaited, `${p.fn} is ${def!.async ? 'async' : 'sync'}`).toBe(def!.async);
    }
  });

  it('a module that neither defines nor re-exports the function is not accepted', () => {
    expect(exportOf('pulseCheck.mjs', 'stuckPiggybackReport')).toEqual({ async: false, from: 'pulse/act.mjs' });
    expect(exportOf('pulseCheck.mjs', 'noSuchFunctionHere')).toBeNull();
    // Named in a re-export list, but under another name than the one called: not accepted.
    expect(exportOf('pulseCheck.mjs', 'stuckPiggybackRepor')).toBeNull();
  });

  it('loads a command module only in its branch: the only cli/ module imported at the top is context.mjs', () => {
    const top = [...SOURCE.matchAll(/^import [^\n]* from '\.\/cli\/([\w.]+\.mjs)';$/gm)].map((m) => m[1]);
    expect(top).toEqual(['context.mjs']);
    // Every dynamic import of a cli/ module in queue.mjs is a dispatch branch the regex above understood, or one of
    // the side calls before the dispatch (counted on their own, so neither can hide an extra import).
    const dynamic = (s: string) => [...s.matchAll(/import\('\.\/cli\/([\w.]+\.mjs)'\)/g)].length;
    expect(dynamic(COMMANDS)).toBe(BRANCHES.length);
    expect(dynamic(HEAD)).toBe(PIGGYBACK.length);
  });

  it('every cli/ module is used', () => {
    const imported = new Set(['context.mjs', ...BRANCHES.map((b) => b.file), ...PIGGYBACK.map((p) => p.file)]);
    // A cli/ module loads another one statically (`from './x.mjs'`) or on demand (`import('./x.mjs')`).
    for (const f of MODULES) for (const m of usesIn(text(f))) imported.add(m);
    // The other entry scripts next to queue.mjs that load a cli/ module themselves (push-check.mjs --watch-ci).
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.mjs') && x !== 'queue.mjs'))
      for (const m of fs.readFileSync(path.join(DIR, f), 'utf8').matchAll(/import\('\.\/cli\/([\w.]+\.mjs)'\)/g)) imported.add(m[1]);
    for (const f of MODULES) expect(imported.has(f), f).toBe(true);
  });

  it('the use scan sees static and dynamic relative imports, and nothing else', () => {
    expect(usesIn(`import { a } from './a.mjs';\nconst b = (await import('./b.mjs')).b;\n`)).toEqual(['a.mjs', 'b.mjs']);
    // A module named only in a comment or a string that is not an import is not counted as used.
    expect(usesIn(`// see './c.mjs'\nconst p = './d.mjs';\nimport x from '../lib/e.mjs';\n`)).toEqual([]);
  });

  it('each dispatched module loads on its own, as the first cli/ module of a fresh process (no import cycle trap)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-dispatch-'));
    try {
      const env = { ...cleanEnvNoGit(), QUEUE_ROOT: root, QUEUE_FOLDER: path.join(root, 'q'), QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl') };
      const files = [...new Set(BRANCHES.map((b) => b.file))];
      expect(files.length).toBeGreaterThan(20);
      // Async (not spawnSync), so the small processes run side by side.
      const results = await Promise.all(
        files.map(
          (f) =>
            new Promise<{ f: string; code: number | null; err: string }>((resolve) => {
              const url = pathToFileURL(path.join(CLI, f)).href;
              // argv[2] is a command word that is not doctor or help, as when queue.mjs runs a command.
              const p = spawn(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)});`, 'load-check'], { cwd: root, env });
              let err = '';
              p.stderr.on('data', (d) => (err += d));
              p.on('close', (code) => resolve({ f, code, err }));
            }),
        ),
      );
      for (const r of results) expect({ f: r.f, code: r.code, err: r.err.split('\n').slice(0, 3).join('\n') }).toEqual({ f: r.f, code: 0, err: '' });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('ravenseat.mjs runs a queue command in its own process', () => {
  // A preload (NODE_OPTIONS --require, which every node child inherits) writes one line per node process that starts.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-oneproc-'));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const pids = path.join(root, 'pids.txt');
  const preload = path.join(root, 'preload.cjs');
  fs.writeFileSync(preload, `require('fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');\n`);
  const env = {
    ...cleanEnvNoGit(),
    QUEUE_ROOT: root,
    QUEUE_FOLDER: path.join(root, 'q'),
    QUEUE_GIT: root,
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${preload.replace(/\\/g, '/')}"`.trim(),
  };
  const spawnIt = (file: string, args: string[]) => {
    fs.rmSync(pids, { force: true });
    const r = spawnSync(process.execPath, [path.join(DIR, file), ...args], { cwd: root, env, encoding: 'utf8' });
    return { ...r, started: fs.readFileSync(pids, 'utf8').trim().split('\n') };
  };

  it('`ravenseat mode` is one node process, with the output queue.mjs gives on its own', () => {
    const r = spawnIt('ravenseat.mjs', ['mode']);
    const direct = spawnIt('queue.mjs', ['mode']);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Mode: /);
    expect(r.started).toHaveLength(1);
    expect(r.stdout).toBe(direct.stdout);
    expect(r.stderr).toBe(direct.stderr);
  });

  it('`ravenseat queue mode` (written out) is the same, and an unknown command keeps its message and exit code', () => {
    const q = spawnIt('ravenseat.mjs', ['queue', 'mode']);
    expect(q.status).toBe(0);
    expect(q.started).toHaveLength(1);
    expect(q.stdout).toMatch(/^Mode: /);
    const bad = spawnIt('ravenseat.mjs', ['stats-typo']);
    const direct = spawnIt('queue.mjs', ['stats-typo']);
    expect(bad.status).toBe(1);
    expect(bad.started).toHaveLength(1);
    expect(bad.stdout).toBe(direct.stdout);
    expect(bad.stderr).toBe(direct.stderr);
    expect(bad.stderr).toMatch(/Unknown command "stats-typo"/);
  });

  it('FRIC-CARDS-1: --help as the last word prints the help and runs nothing; the words after heavy -- and a relay line are not ours', () => {
    const plan = spawnIt('ravenseat.mjs', ['help', 'plan']).stdout;
    expect(plan).toContain('ravenseat plan show');
    for (const args of [['plan', 'cleanup', '--help'], ['plan', 'cleanup', '-h'], ['queue', 'plan', 'cleanup', '--help']])
      expect(spawnIt('ravenseat.mjs', args), args.join(' ')).toMatchObject({ status: 0, stdout: plan });
    // A command that writes: the same line without --help saves a finding, with it nothing is written.
    const files = () => (fs.existsSync(path.join(root, 'q')) ? fs.readdirSync(path.join(root, 'q'), { recursive: true }).map(String).sort() : []);
    const before = files();
    expect(spawnIt('ravenseat.mjs', ['finding', 'A title', '--help']).stdout).toBe(spawnIt('ravenseat.mjs', ['help', 'finding']).stdout);
    expect(files()).toEqual(before);

    const echo = path.join(root, 'echo.cjs');
    fs.writeFileSync(echo, "console.log('ARGS ' + process.argv.slice(2).join(' '));\n");
    for (const lead of [['heavy', '--'], ['queue', 'heavy', '--']]) {
      const r = spawnIt('ravenseat.mjs', [...lead, process.execPath, echo, 'x', '--help']);
      expect(r.stdout, lead.join(' ')).toContain('ARGS x --help');
      expect(r.status, lead.join(' ')).toBe(0);
    }
    expect(spawnIt('ravenseat.mjs', ['relay', 'T-1', 'fix', '--help']).stdout).not.toBe(spawnIt('ravenseat.mjs', ['help', 'relay']).stdout);
  });
});

describe('ravenseat <script> --help', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-help-')));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  // Every node process loads this first: a script other than ravenseat.mjs notes its call and ends before it does anything.
  const calls = path.join(root, 'calls.txt');
  const preload = path.join(root, 'preload.cjs');
  fs.writeFileSync(
    preload,
    "const p = require('node:path'); const [, file, ...args] = process.argv;\n" +
      `if (file && p.basename(file) !== 'ravenseat.mjs') { require('node:fs').appendFileSync(${JSON.stringify(calls)}, [p.basename(file), ...args].join(' ') + '\\n'); process.exit(0); }\n`,
  );
  const env = {
    ...cleanEnvNoGit(),
    QUEUE_ROOT: root,
    QUEUE_FOLDER: path.join(root, 'q'),
    QUEUE_GIT: root,
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_WAIT: 'off',
    NODE_OPTIONS: `--require "${preload.replace(/\\/g, '/')}"`,
  };
  /** The call's exit code, its output and the scripts it started. */
  const call = (...args: string[]) => {
    fs.rmSync(calls, { force: true });
    const r = spawnSync(process.execPath, [path.join(DIR, 'ravenseat.mjs'), ...args], { cwd: root, env, encoding: 'utf8', windowsHide: true });
    return { status: r.status, out: r.stdout, started: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [] };
  };

  // e2e-ok: whether ravenseat.mjs starts the script after --help only shows in a real process
  it('prepush, takeover and cloud-go (a header with no === line) print their help text and start nothing', { timeout: 60_000 }, () => {
    for (const script of ['prepush', 'takeover', 'cloud-go']) {
      const help = call('help', script);
      expect(help.out.trim().split('\n').length, script).toBeGreaterThan(1);
      expect(help.out).toContain(script);
      expect(help.out, script).not.toMatch(/^(?:#!|import |\/\/)/m);
      for (const words of [['--help'], ['-h'], ['--json', '--help']]) expect(call(script, ...words), `${script} ${words.join(' ')}`).toEqual({ ...help, started: [] });
    }
    expect(call('queue', 'prepush', '--help')).toMatchObject({ status: 0, started: [] });
  });

  // e2e-ok: the same entry point, the calls that must still start the script
  it('the board answers --help itself, and a call without --help or with it after -- still starts the script', { timeout: 60_000 }, () => {
    expect(call('board', '--help').started).toEqual(['queue-board.mjs --help']);
    expect(call('prepush').started).toEqual(['prepush.mjs']);
    expect(call('prepush', '--', '--help').started).toEqual(['prepush.mjs -- --help']);
  });
});

// PLUGIN-CMD-1: a plugin's own command through the real CLI. The rules are unit tested in lib/__tests__/pluginCommand.test.ts.
describe('ravenseat <plugin> <command> through the CLI', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-plugin-cli-')));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.ravenseat', 'hooks', 'my-stats');
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    format: 1,
    name: 'my-stats',
    version: '1.0.0',
    title: 'My numbers',
    run: ['node', 'index.mjs'],
    events: ['after.merge'],
    commands: [{ name: 'report', run: ['node', 'report.mjs'], help: 'Prints the numbers' }],
  };
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'index.mjs'), '');
  fs.writeFileSync(path.join(dir, 'report.mjs'), "console.log(JSON.stringify(process.argv.slice(2)));\nconsole.error('to stderr');\nprocess.exitCode = 7;\n");
  const config = path.join(root, 'queue.config.json');
  fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', hooks: { 'after.merge': [{ plugin: 'my-stats', cmd: ['node', '.ravenseat/hooks/my-stats/index.mjs'], required: false }] } }));
  // The preload notes every read below .ravenseat/hooks.
  const reads = path.join(root, 'reads.txt');
  const preload = path.join(root, 'preload.cjs');
  fs.writeFileSync(
    preload,
    `const fs = require('fs');
const note = fs.appendFileSync;
for (const k of ['readdirSync', 'readFileSync', 'statSync', 'lstatSync']) {
  const real = fs[k];
  fs[k] = function (p, ...rest) {
    if (/\\.ravenseat[\\\\/]hooks/.test(String(p))) note(${JSON.stringify(reads)}, k + '\\n');
    return real.call(this, p, ...rest);
  };
}
require('module').syncBuiltinESMExports();
`,
  );
  const env = {
    ...cleanEnvNoGit(),
    QUEUE_ROOT: root,
    QUEUE_CONFIG: config,
    QUEUE_FOLDER: path.join(root, 'q'),
    QUEUE_GIT: root,
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${preload.replace(/\\/g, '/')}"`.trim(),
  };
  const ravenseat = (args: string[]) => {
    fs.writeFileSync(reads, '');
    const r = spawnSync(process.execPath, [path.join(DIR, 'ravenseat.mjs'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, reads: fs.readFileSync(reads, 'utf8').split('\n').filter(Boolean).length };
  };

  it('passes the arguments, the output and the exit code through; an unknown command gives the list', () => {
    const args = ['--since', '7d', 'two words', '--help', '--owner-said', 'x'];
    const r = ravenseat(['my-stats', 'report', ...args]);
    expect(r).toMatchObject({ status: 7, stderr: 'to stderr\n' });
    expect(JSON.parse(r.stdout)).toEqual(args);
    expect(r.reads).toBeGreaterThan(0); // the preload sees the plugin list being read

    const bad = ravenseat(['my-stats', 'reprot']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('my-stats report  Prints the numbers');
  });

  it('a built-in command never reads the plugin list, and --help lists the commands under Plugins', () => {
    const mode = ravenseat(['mode']);
    expect(mode.stdout).toMatch(/^Mode: /);
    expect(mode).toMatchObject({ status: 0, reads: 0 });

    const help = ravenseat(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/\nPlugins:\n {2}ravenseat my-stats report +Prints the numbers\n/);
    const own = ravenseat(['my-stats', '--help']);
    expect(own.status).toBe(0);
    expect(own.stdout).toContain('my-stats report  Prints the numbers');
  });
});
