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
    for (const f of ['/r/yarn.lock', '/r/pnpm-lock.yaml', '/r/queue.json', '/r/q/queue-archive.json', '/h/.claude/projects/p/s/tool-results/t.txt'])
      expect(T.noiseKind(f), f).toBe('head');
    expect(T.noiseKind('/r/src/app.ts')).toBeNull();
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
      // A link inside the root that points outside: the real path decides.
      let linked = false;
      try {
        fs.symlinkSync(out, path.join(root, 'link'), 'junction');
        linked = true;
      } catch {
        // the OS will not create one here: that case is skipped
      }
      if (linked) expect(T.trimAllowed(path.join(root, 'link', 'b.jsonl'), o)).toBe(false);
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
