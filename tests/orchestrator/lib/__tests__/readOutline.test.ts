// =============================================================
// readOutline.test.ts: the outline the read guard adds to its denial of a large file (roadmap 0y Y1, lib/readOutline.js).
//
// Why: a denied whole-file Read used to send the agent off on an extra Grep round to find where to read. The outline
// (headings and top-level declarations with their line numbers) lets it go straight to Read with offset and limit.
// The outline only adds text, so the test also proves every edge case (binary, unknown type, unreadable, nothing
// found, too large, too slow, the setting off) gives the old denial text byte for byte, and that nothing throws.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const O = require('../../../../plugin/scripts/orchestrator/lib/readOutline.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const REASON = 'readGuard: the file has 2500 lines (over 2000). Read in excerpts: Grep -n for what you need, then Read with offset and limit around the match.';

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'read-outline-'));
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

/** Writes a file in the temporary folder and returns its path. */
function file(name: string, content: string | Buffer) {
  const p = path.join(folder, name);
  fs.writeFileSync(p, content);
  return p;
}

describe('the outline of a Markdown file', () => {
  it('lists the # headings with their line numbers and skips headings inside fenced code', () => {
    const p = file(
      'guide.md',
      ['# Guide', '', 'Text.', '## Install', '```sh', '# not a heading', '```', '### Details', 'More.', '#no space'].join('\n'),
    );
    const text = O.withOutline(REASON, p);
    expect(text.startsWith(`${REASON}\n`)).toBe(true);
    expect(text).toContain('Markdown headings');
    expect(text).toContain('\n  1: # Guide');
    expect(text).toContain('\n  4: ## Install');
    expect(text).toContain('\n  8: ### Details');
    expect(text).not.toContain('not a heading');
    expect(text).not.toContain('#no space');
  });
});

describe('the outline of a JS or TS file', () => {
  it('lists top-level functions, classes and exports with their line numbers, not indented ones', () => {
    const p = file(
      'tool.ts',
      [
        "import fs from 'node:fs';",
        'const local = 1;',
        'export const LIMIT = 60;',
        'function helper() {',
        '  function inner() {}',
        '}',
        'export async function run(a: string) {',
        '  return a;',
        '}',
        'export default class Runner {}',
        'export interface Shape { a: number }',
        'module.exports = { helper };',
      ].join('\n'),
    );
    const text = O.withOutline(REASON, p);
    expect(text).toContain('JS/TS');
    expect(text).toContain('\n  3: export const LIMIT = 60;');
    expect(text).toContain('\n  4: function helper() {');
    expect(text).toContain('\n  7: export async function run(a: string) {');
    expect(text).toContain('\n  10: export default class Runner {}');
    expect(text).toContain('\n  11: export interface Shape { a: number }');
    expect(text).toContain('\n  12: module.exports = { helper };');
    expect(text).not.toContain('inner');
    expect(text).not.toContain('const local');
    expect(text).not.toContain('import fs');
  });

  it('covers .js, .mjs and .cjs too, and SQL create statements', () => {
    for (const ext of ['js', 'mjs', 'cjs', 'jsx', 'tsx'])
      expect(O.withOutline(REASON, file(`a.${ext}`, 'x\nfunction go() {}\n')), ext).toContain('\n  2: function go() {}');
    const sql = O.withOutline(REASON, file('m.sql', '-- note\ncreate or replace function public.f() returns int\nselect 1;\nCREATE TABLE t (id int);\n'));
    expect(sql).toContain('SQL');
    expect(sql).toContain('\n  2: create or replace function public.f() returns int');
    expect(sql).toContain('\n  4: CREATE TABLE t (id int);');
  });

  it('cuts a very long line so one entry cannot fill the message', () => {
    const text = O.withOutline(REASON, file('long.ts', `export const X = '${'a'.repeat(500)}';\n`));
    const entry = text.split('\n').find((l: string) => l.startsWith('  1: '));
    expect(entry.length).toBeLessThanOrEqual(O.ENTRY_CHARS + 10);
    expect(entry.endsWith('…')).toBe(true);
  });
});

describe('the cap on entries', () => {
  it('shows at most OUTLINE_MAX entries and then a "… more" marker with the count', () => {
    expect(O.OUTLINE_MAX).toBe(60);
    const lines = Array.from({ length: 85 }, (_, i) => `## Part ${i + 1}`);
    const text = O.withOutline(REASON, file('many.md', lines.join('\n')));
    const entries = text.split('\n').filter((l: string) => /^ {2}\d+: /.test(l));
    expect(entries).toHaveLength(60);
    expect(entries[59]).toBe('  60: ## Part 60');
    expect(text).not.toContain('Part 61');
    expect(text.split('\n').at(-1)).toBe('  … 25 more (Grep -n for the rest)');
  });

  it('has no marker when everything fits', () => {
    const text = O.withOutline(REASON, file('few.md', '# A\n## B\n'));
    expect(text).not.toContain('more (Grep');
  });
});

describe('fails open: the old text, byte for byte', () => {
  it('a binary file (a NUL byte in the scanned part)', () => {
    expect(O.withOutline(REASON, file('bin.ts', Buffer.from([0x65, 0x78, 0x70, 0x00, 0x0a, 0x66])))).toBe(REASON);
  });

  it('an unknown file type', () => {
    expect(O.withOutline(REASON, file('data.csv', '# looks like a heading\nfunction x() {}\n'))).toBe(REASON);
    expect(O.withOutline(REASON, file('Makefile', 'export X = 1\n'))).toBe(REASON);
  });

  it('a file that cannot be read: missing, a folder, or a read that throws', () => {
    expect(O.withOutline(REASON, path.join(folder, 'gone.md'))).toBe(REASON);
    const dir = path.join(folder, 'dir.md');
    fs.mkdirSync(dir);
    expect(O.withOutline(REASON, dir)).toBe(REASON);
    const broken = { statSync: () => ({ size: 10, isFile: () => true }), openSync: () => { throw new Error('EACCES'); } };
    expect(O.withOutline(REASON, file('ok.md', '# A\n'), { fs: broken })).toBe(REASON);
  });

  it('nothing found', () => {
    expect(O.withOutline(REASON, file('plain.ts', 'x\n'.repeat(50)))).toBe(REASON);
  });

  it('the setting off gives the old text even for a file with headings', () => {
    const p = file('guide.md', '# Guide\n## Part\n');
    expect(O.withOutline(REASON, p, { enabled: false })).toBe(REASON);
    expect(O.withOutline(REASON, p, { enabled: true })).not.toBe(REASON);
  });

  it('a time budget that runs out', () => {
    const p = file('slow.md', Array.from({ length: 2000 }, (_, i) => `# H${i}`).join('\n'));
    let t = 0;
    // Every call to the clock moves it on by 100 ms, so the first check is already over the budget.
    expect(O.withOutline(REASON, p, { now: () => (t += 100), timeMs: 50 })).toBe(REASON);
  });

  it('never throws, whatever it is given', () => {
    expect(O.withOutline(REASON, undefined)).toBe(REASON);
    expect(O.withOutline(REASON, 42 as unknown as string)).toBe(REASON);
    expect(O.withOutline(REASON, file('x.md', '# A\n'), { fs: null })).toBe(REASON);
  });
});

describe('through the hook (hook-read-guard.mjs)', () => {
  const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  /** Runs the read guard with a temporary queue and config, and returns the denial text ('' when nothing is written). */
  function deny(target: string, readGuard: Record<string, unknown> | undefined) {
    // CTX-READ-LIMIT-1: a file over blockLines is trimmed by default now (tests below); trim off keeps the denial.
    const out = answer({ file_path: target }, { trim: false, ...(readGuard ?? {}) });
    return out ? out.permissionDecisionReason : '';
  }
  /** Runs the read guard and returns its hookSpecificOutput, or null when it writes nothing. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function answer(
    toolInput: Record<string, unknown>,
    readGuard: Record<string, unknown> | undefined,
    extra: Record<string, unknown> = {},
    payload: Record<string, unknown> = {},
    cfgDir: string = path.join(folder, 'cfg'),
  ): any {
    seedQueue(folder);
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'trunk', ...(readGuard ? { readGuard } : {}), ...extra }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { spawnSync } = require('node:child_process');
    // Only the OS keys from the parent environment (no QUEUE_ or CLAUDE_ value leaks in).
    const base: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env))
      if (/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|VITEST)$/i.test(k) && v != null) base[k] = v;
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-read-guard.mjs')], {
      input: JSON.stringify({ agent_type: 'track', agent_id: 'o1', tool_name: 'Read', tool_input: toolInput, ...payload }),
      encoding: 'utf8',
      cwd: folder,
      env: {
        ...base,
        // Claude Code's folder in the temp folder: the user's own settings never decide a test.
        RAVENSEAT_CLAUDE_DIR: cfgDir,
        QUEUE_ROOT: folder,
        QUEUE_FOLDER: folder,
        QUEUE_GIT: folder,
        QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
        QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
        READ_HINT_STATE: path.join(folder, 'hint'),
      },
    });
    expect(r.status).toBe(0);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const answerWithCfg = (toolInput: Record<string, unknown>, cfgDir: string, session: string): any =>
    answer(toolInput, undefined, {}, { session_id: session }, cfgDir);
  const OLD = 'readGuard: the file has 2501 lines (over 2000). Read in excerpts: Grep -n for what you need, then Read with offset and limit around the match.';

  it('on by default (trim off): the denial of a long Markdown file carries its outline', () => {
    const p = file('long.md', `# Title\n${'text\n'.repeat(2498)}## End\n`);
    const reason = deny(p, undefined);
    expect(reason.startsWith(`${OLD}\nOutline (Markdown headings`)).toBe(true);
    expect(reason).toContain('\n  1: # Title');
    expect(reason).toContain('\n  2500: ## End');
  });

  it('readGuard.outline false gives the old denial byte for byte', () => {
    const p = file('long.md', `# Title\n${'text\n'.repeat(2498)}## End\n`);
    expect(deny(p, { outline: false })).toBe(OLD);
  });

  it('a long file of an unknown type keeps the old denial', () => {
    expect(deny(file('long.txt', `# Title\n${'text\n'.repeat(2499)}`), undefined)).toBe(OLD);
  });

  // CTX-READ-LIMIT-1 smoke tests (the plan itself: readGuardTrim.test.ts).
  it('trim on (default): a whole Read over blockLines is allowed with limit, the note and the outline', () => {
    const p = file('long.md', `# Title\n${'text\n'.repeat(2498)}## End\n`);
    const out = answer({ file_path: p }, undefined);
    expect(out.permissionDecision).toBe('allow');
    expect(out.updatedInput).toEqual({ file_path: p, limit: 400 });
    expect(out.additionalContext).toMatch(/trimmed to lines 1-400 of 2501/);
    expect(out.additionalContext).toMatch(/Outline \(Markdown headings[\s\S]*1: # Title[\s\S]*2500: ## End/);
  });

  it('trim on: a largeFiles file under blockLines keeps the deny with outline; offset/limit and a missing file get no answer', () => {
    const mid = file('mid.md', `# Mid\n${'text\n'.repeat(600)}`);
    const out = answer({ file_path: mid }, { largeFiles: ['*.md'] });
    expect(out.permissionDecision).toBe('deny');
    expect(out.permissionDecisionReason).toContain('1: # Mid');
    const p = file('long.md', `# Title\n${'text\n'.repeat(2498)}`);
    expect(answer({ file_path: p, offset: 1, limit: 50 }, undefined)).toBeNull();
    expect(answer({ file_path: path.join(folder, 'gone.jsonl') }, undefined)).toBeNull();
  });

  it('trim on: a whole Read of a 1000-line .jsonl in the root keeps the tail; trim off gives no answer', () => {
    const p = file('rows.jsonl', '{"a":1}\n'.repeat(999));
    const out = answer({ file_path: p }, undefined);
    expect(out.permissionDecision).toBe('allow');
    expect(out.updatedInput).toEqual({ file_path: p, offset: 601, limit: 400 });
    expect(out.additionalContext).toMatch(/lines 601-1000 of 1000/);
    expect(out.additionalContext).toContain('Lines 1-600 are NOT shown');
    // Today's answer: no decision, at most the soft read hint.
    expect(answer({ file_path: p }, { trim: false })?.permissionDecision).toBeUndefined();
  });

  it('a Read deny or ask rule in the settings, or an unreadable settings file, gives no allow (security r2 M1)', () => {
    fs.mkdirSync(path.join(folder, 'ops'), { recursive: true });
    const p = file(path.join('ops', 'rows.jsonl'), '{"a":1}\n'.repeat(999));
    const settings = path.join(folder, '.claude', 'settings.local.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Read(./ops/**)'] } }));
    expect(answer({ file_path: p }, undefined)?.permissionDecision).toBeUndefined();
    fs.writeFileSync(settings, JSON.stringify({ permissions: { ask: ['Read(*.jsonl)'] } }));
    expect(answer({ file_path: p }, undefined)?.permissionDecision).toBeUndefined();
    fs.writeFileSync(settings, '{ not json');
    expect(answer({ file_path: p }, undefined)?.permissionDecision).toBeUndefined();
    // A rule for another path leaves the trim on.
    fs.writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Read(./secrets/**)', 'Bash(rm *)'] } }));
    expect(answer({ file_path: p }, undefined)?.permissionDecision).toBe('allow');
    // The user's settings (the config dir) count too.
    fs.rmSync(settings);
    fs.mkdirSync(path.join(folder, 'cfg'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'cfg', 'settings.json'), JSON.stringify({ permissions: { deny: ['Read'] } }));
    expect(answer({ file_path: p }, undefined)?.permissionDecision).toBeUndefined();
  });

  it("the agent's own session tool-results outside the root is trimmed; another session's is not", () => {
    const away = fs.mkdtempSync(path.join(os.tmpdir(), 'read-outline-cfg-'));
    try {
      const own = path.join(away, 'projects', 'p', 'sess-1', 'tool-results', 't.txt');
      const theirs = path.join(away, 'projects', 'p', 'sess-2', 'tool-results', 't.txt');
      for (const f of [own, theirs]) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, 'line\n'.repeat(500));
      }
      // The config dir (RAVENSEAT_CLAUDE_DIR) is a temp folder outside the root; session_id names the own session.
      const out = answerWithCfg({ file_path: own }, away, 'sess-1');
      expect(out.permissionDecision).toBe('allow');
      expect(out.updatedInput).toEqual({ file_path: own, limit: 400 });
      expect(answerWithCfg({ file_path: theirs }, away, 'sess-1')?.permissionDecision).toBeUndefined();
    } finally {
      fs.rmSync(away, { recursive: true, force: true });
    }
  });

  it('trim never allows outside the root (security H1), and privatePaths read:false still wins', () => {
    const away = fs.mkdtempSync(path.join(os.tmpdir(), 'read-outline-away-'));
    try {
      const outside = path.join(away, 'other.jsonl');
      fs.writeFileSync(outside, '{"a":1}\n'.repeat(999));
      // Today's answer: no decision (Claude Code's own checks run), at most the soft read hint.
      expect(answer({ file_path: outside }, undefined)?.permissionDecision).toBeUndefined();
      let linked = false;
      try {
        fs.symlinkSync(away, path.join(folder, 'link'), 'junction');
        linked = true;
      } catch {
        // the OS will not create one here: that case is skipped
      }
      if (linked) expect(answer({ file_path: path.join(folder, 'link', 'other.jsonl') }, undefined)?.permissionDecision).toBeUndefined();
    } finally {
      fs.rmSync(away, { recursive: true, force: true });
    }
    fs.mkdirSync(path.join(folder, 'ops'), { recursive: true });
    const secret = file(path.join('ops', 'rows.jsonl'), '{"a":1}\n'.repeat(999));
    const out = answer({ file_path: secret }, undefined, { privatePaths: [{ path: 'ops/', read: false }] });
    expect(out.permissionDecision).toBe('deny');
    expect(out.permissionDecisionReason).toMatch(/private/);
  });
});

describe('the cap on scan size', () => {
  it('scans at most SCAN_BYTES: a larger file gives the old text, a file at the cap gets its outline', () => {
    expect(O.SCAN_BYTES).toBe(1024 * 1024);
    const head = '# Top\n';
    const big = file('big.md', head + 'x'.repeat(O.SCAN_BYTES)); // one byte per char, so over the cap
    expect(O.withOutline(REASON, big)).toBe(REASON);
    const small = file('small.md', head + 'x'.repeat(200));
    expect(O.withOutline(REASON, small, { scanBytes: 300 })).toContain('  1: # Top');
    expect(O.withOutline(REASON, small, { scanBytes: 100 })).toBe(REASON);
  });

  it('reads no more than the cap even when the file grew after stat', () => {
    const p = file('grow.md', '# A\n' + 'y'.repeat(500));
    let asked = 0;
    const spy = {
      ...fs,
      statSync: () => ({ size: 10, isFile: () => true }), // claims a small file
      readSync: (fd: number, buf: Buffer, off: number, len: number, pos: number) => {
        asked = Math.max(asked, len);
        return fs.readSync(fd, buf, off, len, pos);
      },
    };
    expect(O.withOutline(REASON, p, { fs: spy, scanBytes: 100 })).toBe(REASON);
    expect(asked).toBeLessThanOrEqual(101);
  });
});
