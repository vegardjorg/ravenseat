// =============================================================
// readGuardTrim.test.ts (CTX-READ-LIMIT-1): the read guard's trim plan (lib/readTrim.js), pure, no process.
//
// A whole-file Read of a noise file (lockfile, log, .jsonl, queue.json, saved tool output) or of any text file over
// blockLines is trimmed (allow + updatedInput with limit + a note), an ordinary code file under blockLines is not (the
// hook keeps today's deny with outline), and a Read with offset or limit is never touched.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const T = require('../../../../plugin/scripts/orchestrator/lib/readTrim.js');

const S = T.trimSettings(null);
const plan = (filePath: string, countLines: number | null, extra: object = {}) =>
  T.planTrim({ filePath, countLines, blockLines: 2000, settings: S, ...extra });

describe('readTrim: noise files are trimmed with a note', () => {
  it('a lockfile over trimLines is trimmed from the top, the whole input kept, with the note', () => {
    const p = plan('C:\\repo\\package-lock.json', 9000);
    expect(p).toEqual({ kind: 'noise', offset: 1, limit: 400, total: 9000, tail: false });
    const note = T.trimNote(p, 'C:\\repo\\package-lock.json');
    expect(note).toContain('trimmed to lines 1-400 of 9000');
    expect(note).toMatch(/offset\/limit or Grep/);
    const a = T.trimAnswer({ file_path: 'C:\\repo\\package-lock.json', pages: '' }, p, note);
    expect(a.hookSpecificOutput).toMatchObject({
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { file_path: 'C:\\repo\\package-lock.json', pages: '', limit: 400 },
      additionalContext: note,
    });
    expect(a.hookSpecificOutput.updatedInput).not.toHaveProperty('offset');
  });

  it('a log or .jsonl keeps the tail and says the start is not shown', () => {
    const p = plan('/r/scripts/.queue/times.jsonl', 1000);
    expect(p).toMatchObject({ kind: 'noise', offset: 601, limit: 400, tail: true });
    expect(T.trimNote(p, '/r/x.jsonl')).toMatch(/lines 601-1000 of 1000.*Lines 1-600 are NOT shown/s);
    expect(T.trimAnswer({ file_path: '/r/x.jsonl' }, p, 'n').hookSpecificOutput.updatedInput).toEqual({
      file_path: '/r/x.jsonl',
      offset: 601,
      limit: 400,
    });
    expect(plan('/r/build.log', 401)).toMatchObject({ offset: 2, tail: true });
  });

  it('every listed noise kind counts; trimPatterns add more; a small noise file is not trimmed', () => {
    for (const f of ['/r/yarn.lock', '/r/pnpm-lock.yaml', '/r/queue.json', '/r/q/queue-archive.json', '/r/q/queue-archive/2026-12.json', 'C:\\r\\q\\queue-archive\\undated.json', '/r/q/queue-archive-before-months.json', '/h/.claude/projects/p/s/tool-results/t.txt'])
      expect(T.noiseKind(f), f).toBe('head');
    expect(T.noiseKind('/r/src/app.ts')).toBeNull();
    expect(T.noiseKind('/r/other/2026-12.json')).toBeNull();
    // A month file gets the same plan as queue-archive.json (ARCHIVE-SHARDS-1).
    expect(plan('/r/q/queue-archive/2026-12.json', 1000)).toEqual(plan('/r/q/queue-archive.json', 1000));
    expect(plan('/r/queue.json', 400)).toBeNull();
    const s = T.trimSettings({ trimPatterns: ['fixtures/**/*.csv'], trimLines: 50 });
    expect(T.planTrim({ filePath: '/r/fixtures/a/b.csv', countLines: 51, blockLines: 2000, settings: s })).toMatchObject({ limit: 50 });
  });
});

describe('readTrim: files over blockLines are trimmed; code under it is not', () => {
  it('any text file over blockLines is trimmed (kind long), never past blockLines', () => {
    expect(plan('/r/src/big.ts', 2001)).toEqual({ kind: 'long', offset: 1, limit: 400, total: 2001, tail: false });
    expect(T.trimNote(plan('/r/src/big.ts', 2001), '/r/src/big.ts')).toMatch(/big\.ts was trimmed to lines 1-400 of 2001.*goes on after line 400/);
    expect(plan('/r/a.md', 300, { blockLines: 200 })).toMatchObject({ limit: 200 });
  });

  it('an ordinary code file between largeFiles and blockLines gets no plan (the hook keeps the deny)', () => {
    expect(plan('/r/db/migrations/001.sql', 1500)).toBeNull();
    expect(plan('/r/src/app.ts', 2000)).toBeNull();
  });
});

describe('readTrim: untouched calls', () => {
  it('offset or limit, unknown line count, images, PDFs, notebooks and trim off give no plan', () => {
    expect(plan('/r/package-lock.json', 9000, { limit: 50 })).toBeNull();
    expect(plan('/r/package-lock.json', 9000, { offset: 10 })).toBeNull();
    expect(plan('/r/package-lock.json', null)).toBeNull();
    for (const f of ['/r/a.png', '/r/a.pdf', '/r/a.ipynb']) expect(plan(f, 9000), f).toBeNull();
    expect(T.planTrim({ filePath: '/r/package-lock.json', countLines: 9000, blockLines: 2000, settings: T.trimSettings({ trim: false }) })).toBeNull();
  });

  it('a file with a NUL byte gives no plan, and a link is judged by its real path', () => {
    expect(plan('/r/big.log', 9000, { binary: true })).toBeNull();
    expect(plan('/r/src/big.ts', 9000, { binary: true })).toBeNull();
    // the name says log, the target is a PDF, or code the hook denies under blockLines: never trimmed
    expect(plan('/r/a.log', 9000, { realPath: '/r/docs/a.pdf' })).toBeNull();
    expect(plan('/r/a.log', 1500, { realPath: '/r/db/001.sql' })).toBeNull();
    // the name is a PDF's: not trimmed whatever it points at
    expect(plan('/r/a.pdf', 9000, { realPath: '/r/big.log' })).toBeNull();
    // the target is a log, the name is not: the name's own large-file denial stands under blockLines
    expect(plan('/r/db/001.sql', 1500, { realPath: '/r/logs/big.log' })).toBeNull();
    expect(plan('/r/latest', 9000, { realPath: '/r/logs/big.log' })).toMatchObject({ kind: 'long', tail: false });
    // both are noise: trimmed, from the end the target's kind asks for
    expect(plan('/r/alias/big.log', 1500, { realPath: '/r/logs/big.log' })).toMatchObject({ kind: 'noise', tail: true });
    expect(plan('/r/package-lock.json', 1500, { realPath: '/r/logs/big.log' })).toMatchObject({ kind: 'noise', offset: 1101, tail: true });
    expect(plan('/r/latest.log', 1500, { realPath: '/r/package-lock.json' })).toMatchObject({ kind: 'noise', offset: 1, tail: false });
  });

  it('assessBoth: the real path adds a denial, never removes one', () => {
    const deny: Record<string, { rule: string } | null> = { 'CLAUDE.md': { rule: 'auto-loaded' }, 'a.sql': { rule: 'large-file' }, 'b.ts': null };
    const both = (name: string, real?: string) => T.assessBoth((f: string) => deny[f], name, real)?.rule ?? null;
    expect(both('b.ts', 'CLAUDE.md')).toBe('auto-loaded');
    expect(both('a.sql', 'CLAUDE.md')).toBe('auto-loaded'); // a large file can be trimmed, an auto-loaded one never
    expect(both('b.ts', 'a.sql')).toBe('large-file');
    expect(both('CLAUDE.md', 'b.ts')).toBe('auto-loaded');
    expect(both('a.sql', 'b.ts')).toBe('large-file');
    expect(both('b.ts', 'b.ts')).toBeNull();
    expect(both('a.sql')).toBe('large-file');
  });

  it('fails open: missing or odd input gives no plan and never throws', () => {
    expect(T.planTrim()).toBeNull();
    expect(T.planTrim({ filePath: '/r/a.log', countLines: Number.NaN })).toBeNull();
    expect(T.planTrim({ filePath: '/r/a.ts', countLines: 5000, blockLines: 'x' as unknown as number })).toBeNull();
  });

  it('trimAllowed: only a real path inside the root or the own session tool-results (security H1)', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-scope-'));
    try {
      const root = path.join(base, 'root');
      const out = path.join(base, 'other');
      fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
      fs.mkdirSync(out, { recursive: true });
      const inside = path.join(root, 'logs', 'a.jsonl');
      const outside = path.join(out, 'b.jsonl');
      fs.writeFileSync(inside, 'x\n');
      fs.writeFileSync(outside, 'x\n');
      const o = { root, fs };
      expect(T.trimAllowed(inside, o)).toBe(true);
      expect(T.trimAllowed(outside, o)).toBe(false);
      expect(T.trimAllowed(path.join(root, '..', 'other', 'b.jsonl'), o)).toBe(false);
      expect(T.trimAllowed(path.join(root, 'logs', 'gone.jsonl'), o)).toBe(false);
      expect(T.trimAllowed('\\\\server\\share\\a.jsonl', o)).toBe(false);
      expect(T.trimAllowed(inside, { root, fs: undefined })).toBe(false);
      if (process.platform === 'win32') expect(T.trimAllowed(inside.toUpperCase(), o)).toBe(true);
      // The agent's own session tool-results, and not another session's.
      const cfgDir = path.join(base, 'cfg');
      const own = path.join(cfgDir, 'projects', 'p', 'sess-1', 'tool-results', 't.txt');
      const theirs = path.join(cfgDir, 'projects', 'p', 'sess-2', 'tool-results', 't.txt');
      const transcript = path.join(cfgDir, 'projects', 'p', 'sess-1.jsonl');
      for (const f of [own, theirs, transcript]) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, 'x\n');
      }
      const s = { root, fs, session: 'sess-1', configDir: cfgDir };
      expect(T.trimAllowed(own, s)).toBe(true);
      expect(T.trimAllowed(theirs, s)).toBe(false);
      expect(T.trimAllowed(transcript, s)).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  // A link inside the root that points outside: the real path decides. Its own case, so an OS that refuses the link
  // shows as a skipped test with the reason, never as a green one without the assertion (review FIX-READ-TRIM-1 gap L1).
  it('trimAllowed: a link inside the root that points outside is refused (security H1)', (ctx) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-link-'));
    try {
      const root = path.join(base, 'root');
      const out = path.join(base, 'other');
      fs.mkdirSync(root, { recursive: true });
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'b.jsonl'), 'x\n');
      try {
        fs.symlinkSync(out, path.join(root, 'link'), 'junction');
      } catch (e) {
        // skip-ok: without the link there is nothing to test, and the skip names the OS error
        ctx.skip(`the OS refused the junction or symlink: ${(e as NodeJS.ErrnoException).code ?? e}`);
      }
      expect(T.trimAllowed(path.join(root, 'link', 'b.jsonl'), { root, fs })).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('ruleMatches: the Read rule path forms (generous: a match only costs the trim)', () => {
    const o = { bases: ['/r'], home: '/h', platform: 'linux' };
    const t = ['/r/ops/a/rows.jsonl'];
    for (const body of ['', '*', '**', './ops/**', 'ops/', 'ops', '/ops/**', '*.jsonl', '**/*.jsonl', '//r/ops/**', 'ops/a'])
      expect(T.ruleMatches(body, t, o), body).toBe(true);
    for (const body of ['./secrets/**', '*.env', '//etc/**', '~/ops/**', 'op'])
      expect(T.ruleMatches(body, t, o), body).toBe(false);
    expect(T.ruleMatches('~/x/**', ['/h/x/y.log'], o)).toBe(true);
    const w = { bases: ['C:\\R'], home: 'C:\\H', platform: 'win32' };
    expect(T.ruleMatches('//c/r/OPS/**', ['c:\\r\\ops\\x.log'], w)).toBe(true);
    expect(T.ruleMatches('./Ops', ['C:\\r\\ops\\x.log'], w)).toBe(true);
  });

  it('readRuleBlocks: deny or ask Read rules, odd or unreadable files block; other rules do not', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-rules-'));
    try {
      const target = path.join(base, 'ops', 'rows.jsonl');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'x\n');
      const s = path.join(base, 'settings.json');
      const blocks = (content: string | null) => {
        if (content == null) fs.rmSync(s, { force: true });
        else fs.writeFileSync(s, content);
        return T.readRuleBlocks(target, { root: base, fs, files: [{ file: s, base }] });
      };
      expect(blocks(null)).toBe(false);
      expect(blocks(JSON.stringify({ permissions: { deny: ['Read(./ops/**)'] } }))).toBe(true);
      expect(blocks(JSON.stringify({ permissions: { ask: ['Read(*.jsonl)'] } }))).toBe(true);
      expect(blocks(JSON.stringify({ permissions: { deny: ['Read'] } }))).toBe(true);
      expect(blocks(JSON.stringify({ permissions: { deny: ['Read(./secrets/**)', 'Edit(./ops/**)'], allow: ['Read(**)'] } }))).toBe(false);
      expect(blocks(JSON.stringify({ other: 1 }))).toBe(false);
      expect(blocks('{ not json')).toBe(true);
      expect(blocks(JSON.stringify({ permissions: { deny: 'Read' } }))).toBe(true);
      expect(blocks(JSON.stringify({ permissions: { ask: [42] } }))).toBe(true);
      expect(T.readRuleBlocks(target, { root: base })).toBe(true); // no fs: fail closed
      // mayAllow: the one gate, scope and rules both.
      fs.rmSync(s, { force: true });
      expect(T.mayAllow(target, { root: base, fs, files: [{ file: s, base }] })).toBe(true);
      fs.writeFileSync(s, JSON.stringify({ permissions: { deny: ['Read(ops)'] } }));
      expect(T.mayAllow(target, { root: base, fs, files: [{ file: s, base }] })).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('settingsFiles: managed, user and the project files in root and cwd', () => {
    const f = T.settingsFiles({ root: '/r', cwd: '/w', configDir: '/c', platform: 'linux' }).map((x: { file: string }) => x.file.replace(/\\/g, '/'));
    expect(f).toEqual([
      '/etc/claude-code/managed-settings.json',
      '/c/settings.json',
      '/r/.claude/settings.json',
      '/r/.claude/settings.local.json',
      '/w/.claude/settings.json',
      '/w/.claude/settings.local.json',
    ]);
  });

  it('r3 M2: a body with glob syntax the matcher cannot read counts as a match (bracket, brace, backslash, negation)', () => {
    const o = { bases: ['/r'], home: '/h', platform: 'linux' };
    const t = ['/r/logs/rows.jsonl'];
    for (const body of ['**/*.[jJ]sonl', '**/*.{log,jsonl}', 'logs\\*.jsonl', '!keep.txt', '/other/[x]'])
      expect(T.ruleMatches(body, t, o), body).toBe(true);
    // Through readRuleBlocks: a bracket and a brace deny rule each block the allow.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-glob-'));
    try {
      const target = path.join(base, 'logs', 'rows.jsonl');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'x\n');
      const s = path.join(base, 'settings.json');
      for (const rule of ['Read(**/*.[jJ]sonl)', 'Read(**/*.{log,jsonl})']) {
        fs.writeFileSync(s, JSON.stringify({ permissions: { deny: [rule] } }));
        expect(T.mayAllow(target, { root: base, fs, files: [{ file: s, base }] }), rule).toBe(false);
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('r3 M1: every known managed location on Windows, the doctor path (%ProgramFiles%) included', () => {
    const files = T.settingsFiles({ platform: 'win32', env: { ProgramFiles: 'D:\\PF', ProgramData: 'D:\\PD' } }).map((x: { file: string }) => x.file);
    expect(files).toEqual([
      'D:\\PF\\ClaudeCode\\managed-settings.json',
      'C:\\Program Files\\ClaudeCode\\managed-settings.json',
      'D:\\PD\\ClaudeCode\\managed-settings.json',
      'C:\\ProgramData\\ClaudeCode\\managed-settings.json',
    ]);
    // A managed deny rule found at the doctor path (%ProgramFiles%\ClaudeCode) blocks the allow (Windows paths: Windows only).
    if (process.platform !== 'win32') return;
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-managed-'));
    try {
      const root = path.join(base, 'root');
      const target = path.join(root, 'rows.jsonl');
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(target, 'x\n');
      const pf = path.join(base, 'pf');
      const env = { ProgramFiles: pf, ProgramData: path.join(base, 'pd') };
      const scope = { root, fs, platform: process.platform, files: T.settingsFiles({ platform: 'win32', env }).slice(0, 1) };
      expect(T.mayAllow(target, scope)).toBe(true);
      fs.mkdirSync(path.join(pf, 'ClaudeCode'), { recursive: true });
      fs.writeFileSync(path.join(pf, 'ClaudeCode', 'managed-settings.json'), JSON.stringify({ permissions: { deny: ['Read(*.jsonl)'] } }));
      expect(T.mayAllow(target, scope)).toBe(false);
      // There but not readable as a file (a folder at the path): today's answer.
      fs.rmSync(path.join(pf, 'ClaudeCode', 'managed-settings.json'));
      fs.mkdirSync(path.join(pf, 'ClaudeCode', 'managed-settings.json'));
      expect(T.mayAllow(target, scope)).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('bad settings fall back to the defaults', () => {
    expect(T.trimSettings({ trimLines: -3, trimPatterns: 'x' })).toMatchObject({ trim: true, trimLines: 400, trimPatterns: [] });
    expect(T.trimSettings(undefined).trimLines).toBe(T.TRIM_LINES);
  });
});

describe('FIX-READ-TRIM-1: trim never allows past a Read deny or ask rule (review H8, H9)', () => {
  const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), tag));
  const fwd = (p: string) => p.replace(/\\/g, '/');

  it('H9: Read(C:/...) forward-slash drive rules match on Windows, in any case', () => {
    const w = { bases: ['D:\\w'], home: 'C:\\H', platform: 'win32' };
    expect(T.ruleMatches('C:/R/ops/**', ['c:\\r\\ops\\x.log'], w)).toBe(true);
    expect(T.ruleMatches('c:/r/ops/x.log', ['C:\\R\\OPS\\X.LOG'], w)).toBe(true);
    expect(T.ruleMatches('C:/r/ops', ['C:\\r\\ops\\a\\b.log'], w)).toBe(true);
    expect(T.ruleMatches('C:', ['C:\\r\\x.log'], w)).toBe(true);
    expect(T.ruleMatches('C:/other/**', ['C:\\r\\ops\\x.log'], w)).toBe(false);
    // Drive-relative "C:x" can not be read here: a match.
    expect(T.ruleMatches('C:ops', ['C:\\r\\x.log'], w)).toBe(true);
  });

  it('H9: bare ~, ~/x without a known home and ~user count as a match; ~ with home covers the home folder', () => {
    const o = { bases: ['/r'], home: '/h', platform: 'linux' };
    expect(T.ruleMatches('~', ['/h/a/b.log'], o)).toBe(true);
    for (const home of [null, undefined, ''])
      for (const body of ['~', '~/ops/**', '~/x'])
        expect(T.ruleMatches(body, ['/r/ops/a.log'], { ...o, home }), `${body} home=${home}`).toBe(true);
    expect(T.ruleMatches('~other/x', ['/r/x'], o)).toBe(true);
    // A home list (as given and real) matches either.
    expect(T.ruleMatches('~/ops/**', ['/real/h/ops/a.log'], { ...o, home: ['/h', '/real/h'] })).toBe(true);
  });

  it('H9: case folds on darwin as on win32, not on linux', () => {
    const t = ['/r/secrets/a.log'];
    expect(T.ruleMatches('/Secrets/**', t, { bases: ['/r'], platform: 'darwin' })).toBe(true);
    expect(T.ruleMatches('//R/SECRETS/a.log', t, { bases: ['/x'], platform: 'darwin' })).toBe(true);
    expect(T.ruleMatches('~/Secrets', ['/h/secrets/a'], { bases: ['/r'], home: '/H', platform: 'darwin' })).toBe(true);
    expect(T.ruleMatches('/Secrets/**', t, { bases: ['/r'], platform: 'linux' })).toBe(false);
  });

  it('a "." or ".." segment in a rule counts as a match', () => {
    const o = { bases: ['/r/w'], home: '/h', platform: 'linux' };
    for (const body of ['../ops/**', './a/../ops', '//r/w/../ops/**', '/x/./y'])
      expect(T.ruleMatches(body, ['/r/ops/a.log'], o), body).toBe(true);
  });

  it('H8: a base, home or rule path through a link or junction still blocks the real path (and the reverse)', () => {
    const base = tmp('trim-canon-');
    try {
      const real = path.join(base, 'real');
      const alias = path.join(base, 'alias');
      const target = path.join(real, 'ops', 'rows.jsonl');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'x\n');
      try {
        fs.symlinkSync(real, alias, 'junction');
      } catch {
        return; // the OS will not create a link here: the case is skipped
      }
      const s = path.join(base, 'settings.json');
      const viaAlias = path.join(alias, 'ops', 'rows.jsonl');
      const scope = (extra: object = {}) => ({ root: alias, cwd: alias, fs, home: alias, files: [{ file: s, base: alias }], ...extra });
      const absRule = process.platform === 'win32' ? `${fwd(alias)}/ops/**` : `/${alias}/ops/**`;
      for (const rule of ['Read(/ops/**)', 'Read(ops/rows.jsonl)', 'Read(~/ops/**)', `Read(${absRule})`]) {
        fs.writeFileSync(s, JSON.stringify({ permissions: { deny: [rule] } }));
        expect(T.readRuleBlocks(target, scope()), `real path, ${rule}`).toBe(true);
        expect(T.mayAllow(target, scope()), `real path, ${rule}`).toBe(false);
        // The reverse: bases and home spelled real, the Read through the link.
        expect(T.readRuleBlocks(viaAlias, scope({ root: real, cwd: real, home: real, files: [{ file: s, base: real }] })), `alias, ${rule}`).toBe(
          true,
        );
      }
      // A rule on another folder still lets the trim through (no over-blocking from the canonical forms).
      fs.writeFileSync(s, JSON.stringify({ permissions: { deny: ['Read(/secrets/**)', 'Read(~/secrets/**)'] } }));
      expect(T.mayAllow(target, scope())).toBe(true);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('H8: the temp folder as given and as its real path (macOS /tmp, Windows 8.3 short names) both block', () => {
    const base = tmp('trim-tmp-');
    try {
      const realBase = fs.realpathSync.native(base);
      const target = path.join(realBase, 'logs', 'a.log');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'x\n');
      const s = path.join(realBase, 'settings.json');
      fs.writeFileSync(s, JSON.stringify({ permissions: { ask: ['Read(/logs/**)'] } }));
      // The settings folder and root as os.tmpdir() spells them, the Read as the real path, and the reverse.
      expect(T.mayAllow(target, { root: base, fs, files: [{ file: s, base }] })).toBe(false);
      expect(T.mayAllow(path.join(base, 'logs', 'a.log'), { root: realBase, fs, files: [{ file: s, base: realBase }] })).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('never: an unreadable rule makes trim answer allow', () => {
    const base = tmp('trim-unread-');
    try {
      const target = path.join(base, 'ops', 'rows.jsonl');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'x\n');
      const s = path.join(base, 'settings.json');
      const o = { root: base, fs, files: [{ file: s, base }] };
      fs.rmSync(s, { force: true });
      expect(T.mayAllow(target, o)).toBe(true);
      const unreadable = ['Read(./ops/**', 'read(./ops/**)', 'Read:ops', 'Read(../x/**)', 'Read(~nobody/x)', 'Read(**/*.[jJ]sonl)', 'Read(ops\\**)'];
      if (process.platform === 'win32') unreadable.push('Read(C:ops)');
      for (const rule of unreadable)
        for (const key of ['deny', 'ask']) {
          fs.writeFileSync(s, JSON.stringify({ permissions: { [key]: [rule] } }));
          expect(T.mayAllow(target, o), `${key} ${rule}`).toBe(false);
        }
      // Without a home, a ~ rule can not be checked: no allow.
      for (const rule of ['Read(~)', 'Read(~/x/**)']) {
        fs.writeFileSync(s, JSON.stringify({ permissions: { deny: [rule] } }));
        expect(T.mayAllow(target, { ...o, home: null }), rule).toBe(false);
      }
      // A rule for another tool still does not block.
      fs.writeFileSync(s, JSON.stringify({ permissions: { deny: ['ReadMcpResource(x)', 'Edit(./ops/**)'] } }));
      expect(T.mayAllow(target, o)).toBe(true);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('L1: privatePaths read:false wins over trim for a private file over 400 lines', () => {
    const P = require('../../../../plugin/scripts/orchestrator/lib/privatePaths.js');
    const base = tmp('trim-private-');
    try {
      const target = path.join(base, 'private', 'big.log');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'x\n'.repeat(900));
      // The trim alone would allow it: a 900-line log inside the root, no Read rule.
      expect(T.planTrim({ filePath: target, countLines: 900, blockLines: 2000, settings: S })).toMatchObject({ kind: 'noise', limit: 400 });
      expect(T.mayAllow(target, { root: base, fs, files: [] })).toBe(true);
      // The private path closes it, and the hook decides that before any trim.
      const cfg = { privatePaths: [{ path: 'private', read: false }] };
      expect(P.readDenied(target, { root: base, cfg })).toBeTruthy();
      const hook = fs.readFileSync(new URL('../../../../plugin/scripts/orchestrator/hook-read-guard.mjs', import.meta.url), 'utf8');
      const deny = hook.indexOf('readDenied(abs');
      expect(deny).toBeGreaterThan(0);
      expect(hook.indexOf('T.mayAllow(')).toBeGreaterThan(deny);
      expect(hook.indexOf('T.planTrim(')).toBeGreaterThan(deny);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
