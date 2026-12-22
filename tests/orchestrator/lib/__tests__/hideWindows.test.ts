// Hidden windows by default (lib/hideWindows.cjs). On Windows a detached process has no console, and windowsHide on its
// own start does not reach what it starts: every git, cmd or npm call below it opened a console window of its own. The
// preload makes windowsHide the default for every process call, and the detached starts pass the preload on through
// NODE_OPTIONS, so children and grandchildren (test runs included) start hidden too.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const HW = require('../../../../plugin/scripts/orchestrator/lib/hideWindows.cjs');

/** A fake child_process whose calls record the arguments they got. */
function fakeCp() {
  const calls: Record<string, unknown[][]> = {};
  const cp: Record<string, unknown> = {};
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    calls[name] = [];
    cp[name] = (...a: unknown[]) => {
      calls[name].push(a);
      return name;
    };
  }
  return { cp, calls };
}

describe('hideWindows: windowsHide is the default for every process call', () => {
  it('adds windowsHide to each call form, without changing the caller object', () => {
    const { cp, calls } = fakeCp();
    HW.installHideDefault(cp);
    const opts = { cwd: '.' };
    const cb = () => {};
    (cp.spawn as Function)('git', ['status'], opts);
    (cp.spawn as Function)('git');
    (cp.spawnSync as Function)('git', opts);
    (cp.execFile as Function)('git', ['x'], cb);
    (cp.execFile as Function)('git', cb);
    (cp.execFile as Function)('git', null, opts, cb);
    (cp.execFileSync as Function)('git', ['x']);
    (cp.exec as Function)('git status', cb);
    (cp.execSync as Function)('git status', opts);
    (cp.fork as Function)('x.js', ['a']);

    expect(calls.spawn[0]).toEqual(['git', ['status'], { cwd: '.', windowsHide: true }]);
    expect(calls.spawn[1]).toEqual(['git', [], { windowsHide: true }]);
    expect(calls.spawnSync[0]).toEqual(['git', { cwd: '.', windowsHide: true }]);
    expect(calls.execFile[0]).toEqual(['git', ['x'], { windowsHide: true }, cb]);
    expect(calls.execFile[1]).toEqual(['git', { windowsHide: true }, cb]);
    expect(calls.execFile[2]).toEqual(['git', null, { cwd: '.', windowsHide: true }, cb]);
    expect(calls.execFileSync[0]).toEqual(['git', ['x'], { windowsHide: true }]);
    expect(calls.exec[0]).toEqual(['git status', { windowsHide: true }, cb]);
    expect(calls.execSync[0]).toEqual(['git status', { cwd: '.', windowsHide: true }]);
    expect(calls.fork[0]).toEqual(['x.js', ['a'], { windowsHide: true }]);
    expect(opts).toEqual({ cwd: '.' });
  });

  it('keeps an explicit windowsHide: false, and installing twice wraps once', () => {
    const { cp, calls } = fakeCp();
    HW.installHideDefault(cp);
    HW.installHideDefault(cp);
    (cp.spawnSync as Function)('git', [], { windowsHide: false });
    expect(calls.spawnSync[0]).toEqual(['git', [], { windowsHide: false }]);
    expect(calls.spawnSync).toHaveLength(1);
  });

  // H1 (review 17.12 21:38): exec and execFile carry util.promisify.custom (it resolves { stdout, stderr }). The wrapper
  // must keep it, and the promisified form must get windowsHide too; without it promisify(exec) resolved a bare string.
  it('keeps util.promisify.custom on exec and execFile, and the promisified call gets windowsHide too', async () => {
    const { cp } = fakeCp();
    const got: unknown[][] = [];
    for (const n of ['exec', 'execFile'])
      (cp[n] as Record<symbol, unknown>)[util.promisify.custom] = (...a: unknown[]) => (got.push([n, ...a]), Promise.resolve({ stdout: 'o', stderr: '' }));
    HW.installHideDefault(cp);
    const opts = { cwd: '.' };
    expect(await util.promisify(cp.exec as Function)('git status', opts)).toEqual({ stdout: 'o', stderr: '' });
    await util.promisify(cp.execFile as Function)('git', ['status']);
    expect(got).toEqual([
      ['exec', 'git status', { cwd: '.', windowsHide: true }],
      ['execFile', 'git', ['status'], { windowsHide: true }],
    ]);
    expect(opts).toEqual({ cwd: '.' });
    // A function with no custom form gets none (promisify keeps its plain callback reading).
    expect(util.promisify.custom in (cp.spawn as object)).toBe(false);
  });

  // KS-S53 (HIGH-2138-1 tests#2 L3): the real exec and execFile, not a fake with a hand-set custom form. A copy of the
  // module's functions is wrapped (the real module is left alone; under the test setup it may already carry the
  // installed wrapper, which is then kept), so a Node change to their promisify shape shows here.
  // KS-S62 (review KS-S53 tests#2 L1, WINHIDE-RED-1 tests#1 L1): the state before the install is asserted, so the MARK
  // check means something in both cases: unwrapped (the plain pool) it must flip to true; already wrapped (the Windows
  // pool, whose NODE_OPTIONS carries this checkout's preload) it must stay the same function. A wrapper from another
  // preload (an older installed plugin in NODE_OPTIONS, as under `ravenseat heavy --now`) is not this code: skipped.
  it('the real exec and execFile keep a promisify.custom form through the wrapper', (ctx) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const real = require('node:child_process');
    const pre = real.exec[HW.MARK] === true;
    // skip-ok: the wrapper under test is another checkout's, not this code (above)
    if (pre && !String(process.env.NODE_OPTIONS ?? '').includes(HW.PRELOAD)) ctx.skip('exec is wrapped by a preload from another checkout');
    const cp: Record<string, unknown> = { exec: real.exec, execFile: real.execFile };
    for (const n of ['exec', 'execFile']) {
      expect(real[n][HW.MARK] === true, n).toBe(pre);
      expect(typeof real[n][util.promisify.custom], n).toBe('function');
    }
    HW.installHideDefault(cp, 'linux');
    for (const n of ['exec', 'execFile']) {
      if (pre) expect(cp[n], `${n}: no second wrapper`).toBe(real[n]);
      else expect(cp[n], `${n}: wrapped`).not.toBe(real[n]);
      expect((cp[n] as Record<symbol, unknown>)[HW.MARK], n).toBe(true);
      expect(typeof (cp[n] as Record<symbol, unknown>)[util.promisify.custom], n).toBe('function');
      expect(util.promisify(cp[n] as Function), n).toBe((cp[n] as Record<symbol, unknown>)[util.promisify.custom]);
    }
  });

  it('hiddenWindowsEnv adds the preload once, keeps NODE_OPTIONS already set, and leaves other platforms alone', () => {
    expect(HW.hiddenWindowsEnv({ A: '1' }, 'linux')).toEqual({ A: '1' });
    expect(HW.hiddenWindowsEnv({ RAVENSEAT_HIDE_WINDOWS: 'off' }, 'win32')).toEqual({ RAVENSEAT_HIDE_WINDOWS: 'off' });
    expect(HW.hiddenWindowsEnv({ A: '1' }, 'win32', false)).toEqual({ A: '1' }); // windows.hideConsoles false
    const env = HW.hiddenWindowsEnv({ PATH: 'p', NODE_OPTIONS: '--max-old-space-size=4096' }, 'win32');
    expect(env.PATH).toBe('p');
    expect(env.NODE_OPTIONS).toContain('--max-old-space-size=4096');
    expect(env.NODE_OPTIONS).toContain(`--require "${HW.PRELOAD}"`);
    expect(HW.hiddenWindowsEnv(env, 'win32').NODE_OPTIONS).toBe(env.NODE_OPTIONS);
    expect(HW.hiddenWindowsEnv({}, 'win32').NODE_OPTIONS).toBe(`--require "${HW.PRELOAD}"`);
  });

  it('reaches a child and a grandchild, CommonJS and ESM alike', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hide-'));
    try {
      const grand = path.join(dir, 'grand.mjs');
      fs.writeFileSync(
        grand,
        "import { spawnSync } from 'node:child_process';\nprocess.stdout.write(String(spawnSync.ravenseatHidesWindows === true));\n",
      );
      const child = path.join(dir, 'child.cjs');
      fs.writeFileSync(
        child,
        [
          "const cp = require('node:child_process');",
          "const g = cp.spawnSync(process.execPath, [process.argv[2]], { encoding: 'utf8' });",
          "process.stdout.write(String(cp.spawn.ravenseatHidesWindows === true) + ' ' + g.stdout);",
        ].join('\n'),
      );
      const r = spawnSync(process.execPath, [child, grand], { encoding: 'utf8', env: HW.hiddenWindowsEnv(process.env, 'win32') });
      expect(r.stderr).toBe('');
      expect(r.stdout).toBe('true true');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // WINHIDE-1: the shared git wrappers take their process call with a CJS destructure at load time, a copy the hide
  // default never reaches, so they pass windowsHide themselves. A fresh copy of each module is loaded while the process
  // calls are recording stubs (no process starts); this file runs in an isolated fork, so the swap reaches no other file.
  it('the shared git wrappers pass windowsHide: true (stubbed process calls)', () => {
    const calls: unknown[][] = [];
    const loadWithStubs = (file: string) => {
      const cp = require('node:child_process');
      const names = ['spawnSync', 'execFileSync'];
      const saved = names.map((n) => cp[n]);
      for (const n of names) cp[n] = (...a: unknown[]) => (calls.push(a), n === 'spawnSync' ? { status: 0, stdout: '', stderr: '' } : '');
      const resolved = require.resolve(file);
      const old = require.cache[resolved];
      delete require.cache[resolved];
      try {
        return require(resolved);
      } finally {
        names.forEach((n, i) => (cp[n] = saved[i]));
        if (old) require.cache[resolved] = old;
        else delete require.cache[resolved];
      }
    };
    const lib = '../../../../plugin/scripts/orchestrator/lib/';
    loadWithStubs(`${lib}queueGit.js`).makeGit('.')(['status']);
    loadWithStubs(`${lib}gitExecSurface.js`).gitOut('.', ['rev-parse', 'HEAD']);
    const GI = loadWithStubs(`${lib}gitIdentity.js`);
    GI.readIdentity();
    GI.readIdentity('.');
    expect(calls).toHaveLength(4);
    for (const a of calls) expect((a.find((x) => typeof x === 'object' && x !== null && !Array.isArray(x)) as { windowsHide?: boolean }).windowsHide).toBe(true);
  });

});

// WINHIDE-3: a detached start has no console, so its children open windows unless its env carries the preload. The
// installed default now gives every detached spawn and fork hiddenStart's options (stubbed process calls, no start).
describe('WINHIDE-3: the installed default passes the preload on for a detached start', () => {
  it('a detached spawn or fork gets windowsHide and the preload env on Windows, the caller objects unchanged', () => {
    const { cp, calls } = fakeCp();
    HW.installHideDefault(cp, 'win32');
    const env = { A: '1', NODE_OPTIONS: '--max-old-space-size=4096' };
    const opts = { detached: true, env, windowsHide: false };
    (cp.spawn as Function)('node', ['x.mjs'], opts);
    (cp.spawn as Function)('node', { detached: true });
    (cp.fork as Function)('x.js', ['a'], { detached: true, env });
    const a = calls.spawn[0][2] as { windowsHide: boolean; detached: boolean; env: Record<string, string> };
    expect(a.windowsHide).toBe(true);
    expect(a.detached).toBe(true);
    expect(a.env.A).toBe('1');
    expect(a.env.NODE_OPTIONS).toContain('--max-old-space-size=4096');
    expect(a.env.NODE_OPTIONS).toContain(`--require "${HW.PRELOAD}"`);
    const b = calls.spawn[1][1] as { env: Record<string, string> };
    expect(b.env.NODE_OPTIONS).toContain(HW.PRELOAD); // no env given: process.env plus the preload
    expect((calls.fork[0][2] as { env: Record<string, string> }).env.NODE_OPTIONS).toContain(HW.PRELOAD);
    expect(opts).toEqual({ detached: true, env: { A: '1', NODE_OPTIONS: '--max-old-space-size=4096' }, windowsHide: false });
  });

  it('a start that is not detached, or one off Windows, gets no env added', () => {
    const win = fakeCp();
    HW.installHideDefault(win.cp, 'win32');
    (win.cp.spawn as Function)('git', ['status'], { cwd: '.' });
    (win.cp.spawnSync as Function)('git', ['status'], { detached: true }); // spawnSync never outlives the call
    expect(win.calls.spawn[0][2]).toEqual({ cwd: '.', windowsHide: true });
    expect(win.calls.spawnSync[0][2]).toEqual({ detached: true, windowsHide: true });
    const lin = fakeCp();
    HW.installHideDefault(lin.cp, 'linux');
    (lin.cp.spawn as Function)('node', ['x'], { detached: true });
    expect(lin.calls.spawn[0][2]).toEqual({ detached: true, windowsHide: true });
  });
});

// WINHIDE-3: every `detached: true` in plugin/scripts goes through hiddenStart (or hiddenWindowsEnv with windowsHide,
// the same options spelled out), or sits in a file that installs the default before its spawn. Fails closed: an
// occurrence with no start call right before it (options built elsewhere) counts as a bypass unless allow-listed.
const SCRIPTS = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts');

/** Comment lines blanked and trailing ` // ...` comments cut, line count kept. */
function stripComments(text: string): string {
  return text
    .split('\n')
    .map((l) => (/^\s*(\/\/|\/\*|\*)/.test(l) ? '' : l.replace(/\s\/\/\s.*$/, '')))
    .join('\n');
}

/** The detached starts in one file that bypass the hide: one line each (file:line and the reason). */
function detachedBypasses(rel: string, raw: string): string[] {
  // Inside the scan, not a top-level helper: tests/guards/gate-31.test.mjs rebuilds this function from its own source
  // (plus stripComments). True when the paren that opens `s` is not closed within `s` (parens counted).
  const stillOpen = (s: string) => {
    let depth = 0;
    for (const c of s) {
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) return false;
    }
    return depth > 0;
  };
  if (!/detached:\s*true/.test(raw)) return [];
  const text = stripComments(raw);
  // The stripped text: a comment that only mentions installHideDefault() exempts nothing (cicd-RV83, WINHIDE-3 review).
  const installs = /installHideDefault\(\)/.test(text) && !/const \{[^}]*\b(spawn|fork)\b[^}]*\} = require\('node:child_process'\)/.test(text);
  const out: string[] = [];
  for (const m of text.matchAll(/detached:\s*true/g)) {
    const at = m.index ?? 0;
    const line = text.slice(0, at).split('\n').length;
    const before = text.slice(Math.max(0, at - 600), at);
    // No statement-wide pass on hiddenStart( anywhere before the option: { env: hiddenStart(o).env, detached: true }
    // would slip through. An injected starter (spawnImpl, start) is still covered by the next rule (option inside
    // hiddenStart({ ... }) itself) and by the span check after it.
    // The option written inside hiddenStart({ ... detached: true }) itself is hidden, whatever the start is named.
    const hs = before.lastIndexOf('hiddenStart(');
    // Still inside: no `;` since, and hiddenStart's own paren not closed yet (a nested call such as path.join(a) closes
    // its own paren, not this one: review WINHIDE-RED-1 tests#1 L2).
    if (hs >= 0 && !before.slice(hs).includes(';') && stillOpen(before.slice(hs + 'hiddenStart'.length))) continue;
    const call = [...before.matchAll(/(?:\bspawn|\bspawnAsync|\bfork)\(/g)].pop();
    if (!call || before.slice(call.index ?? 0).includes(';')) {
      out.push(`${rel}:${line} no start call right before the option`);
      continue;
    }
    const start = at - before.length + (call.index ?? 0);
    const end = text.indexOf(';', at);
    const span = text.slice(start, end < 0 ? at + 800 : end);
    const hidden = span.includes('hiddenStart(') || (span.includes('hiddenWindowsEnv(') && /windowsHide:\s*true/.test(span));
    if (!hidden && !installs) out.push(`${rel}:${line} neither hiddenStart nor an installed default`);
  }
  return out;
}

function scriptFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...scriptFiles(p));
    else if (/\.(c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Known bypasses, each with why it opens no window. The scan fails on a stale entry too. */
const ALLOW: Record<string, string> = {
  'orchestrator/cli/gates/runner.mjs': 'runs inside gates.mjs, which installs the default (its ESM spawn is the wrapped one); env is envFor = hiddenWindowsEnv(...)',
  'orchestrator/lib/waitRunner.js': 'started only by waitMode.js with the preload in NODE_OPTIONS: the default is installed before this file loads, process.env passes it on',
  'orchestrator/lib/tidy.js': 'startAutoSweep runs from a merge (ravenseat.mjs and merge-track.mjs install the default); spawn is taken at call time, so it is the wrapped one',
  'orchestrator/queue-board.mjs': 'opens the browser through cmd start: no node process below it to pass the preload to',
  'orchestrator/lib/doneCheck.js': 'a worktree record field (detached HEAD), not a process start',
};

describe('WINHIDE-3: no detached start in plugin/scripts bypasses the hide', () => {
  it('the scan flags a bypass, and passes hiddenStart, an installed default and comments', () => {
    expect(detachedBypasses('x.js', "const c = spawn('node', ['a'], { detached: true, windowsHide: true });")).toHaveLength(1);
    expect(detachedBypasses('x.js', 'const o = { detached: true };\nspawn(cmd, [], o);')).toHaveLength(1);
    expect(detachedBypasses('x.js', "const c = require('node:child_process').spawn('node', [], {\n  detached: true,\n});")).toHaveLength(1);
    expect(detachedBypasses('x.js', "const c = spawn('node', ['a'], hiddenStart({ detached: true }));")).toEqual([]);
    expect(detachedBypasses('x.js', "const c = start(process.execPath, [f], H.hiddenStart({ cwd: r, detached: true }));")).toEqual([]);
    expect(detachedBypasses('x.js', "const c = start(process.execPath, [f], { env: hiddenStart(o).env, detached: true });")).toHaveLength(1);
    expect(detachedBypasses('x.js', 'const c = start(x, [], H.hiddenStart({ cwd: path.join(a), detached: true }));')).toEqual([]);
    expect(detachedBypasses('x.js', 'const c = start(x, [], { env: hiddenStart(path.join(a)).env, detached: true });')).toHaveLength(1);
    expect(detachedBypasses('x.js', "spawn('node', [], { detached: true, windowsHide: true, env: hiddenWindowsEnv(e) });")).toEqual([]);
    expect(detachedBypasses('x.mjs', "import { spawn } from 'node:child_process';\ninstallHideDefault();\nspawn('node', [], { detached: true });")).toEqual([]);
    expect(detachedBypasses('x.js', "const { spawn } = require('node:child_process');\ninstallHideDefault();\nspawn('node', [], { detached: true });")).toHaveLength(1);
    expect(detachedBypasses('x.js', '// a start with `detached: true` has no console\n * { detached: true }')).toEqual([]);
    expect(detachedBypasses('x.mjs', "// see installHideDefault() in ravenseat.mjs\nspawn('node', [], { detached: true });")).toHaveLength(1);
    expect(detachedBypasses('x.js', "const c = spawnImpl(n, [], HW.hiddenStart({ cwd, detached: true }));")).toEqual([]);
    expect(detachedBypasses('x.js', "const c = spawnImpl(n, [], { cwd, detached: true });")).toHaveLength(1);
  });

  it('every detached start in plugin/scripts passes the preload on (allow list with reasons, none stale)', () => {
    const found: string[] = [];
    for (const f of scriptFiles(SCRIPTS)) {
      const rel = path.relative(SCRIPTS, f).replace(/\\/g, '/');
      found.push(...detachedBypasses(rel, fs.readFileSync(f, 'utf8')));
    }
    const fileOf = (s: string) => s.slice(0, s.indexOf(':'));
    expect(found.filter((s) => !ALLOW[fileOf(s)])).toEqual([]);
    for (const rel of Object.keys(ALLOW)) expect(found.some((s) => fileOf(s) === rel), `stale allow entry ${rel}`).toBe(true);
  });
});
