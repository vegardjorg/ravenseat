// =============================================================
// claudeFolderGate.test.ts: no source file builds Claude Code's folder from the home folder and '.claude' itself
// (GitHub issue #6).
//
// Claude Code's folder is RAVENSEAT_CLAUDE_DIR, then CLAUDE_CONFIG_DIR, then ~/.claude, and only
// lib/clients/claude/folder.js says so (claudeDir, claudeDirs). A file that writes path.join(os.homedir(), '.claude', ...)
// or path.join(home, '.claude', ...) itself misses CLAUDE_CONFIG_DIR: that is how the transcript readers found no agents.
// This gate fails on such a line in any .js, .mjs or .cjs file under plugin/, scripts/ and bench/ (tests left out).
//   - Comment lines do not count (prose may say ~/.claude).
//   - A line that means the home folder's own .claude (not Claude's folder) carries "claude-folder-ok: <why>".
//   - PENDING: files another task owns right now; each must still match, so the list only shrinks (remove the entry
//     when the wiring in that file lands).
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const ROOTS = ['plugin', 'scripts', 'bench'];
const HELPER = 'plugin/scripts/orchestrator/lib/clients/claude/folder.js';

/** The home folder joined with '.claude': os.homedir(), a variable named home..., or a template string. */
const HOME_CLAUDE = new RegExp(
  [
    String.raw`homedir\(\)\s*,\s*['"]\.claude['"]`,
    String.raw`\bhome\w*\s*,\s*['"]\.claude['"]`,
    String.raw`homedir\(\)\}?[\\/]+\.claude\b`,
    String.raw`\$\{\s*home\w*\s*\}[\\/]+\.claude\b`,
  ].join('|'),
  'i',
);

/** Files another task owns now (EFF-0b, 2026-12-07); the wiring is in the CCD-1 report as WIRE lines. */
const PENDING: string[] = ['plugin/scripts/orchestrator/cli/cost.mjs', 'plugin/scripts/orchestrator/queue-board/data/statistics.mjs'];

const SKIP_DIRS = new Set(['node_modules', '__tests__', '.git', 'fixtures', 'coverage']);

function sources(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) sources(p, out);
    } else if (/\.(?:c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

/** The offending lines of a text: not a comment line, no claude-folder-ok marker. */
export function offending(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return false;
      if (line.includes('claude-folder-ok:')) return false;
      return HOME_CLAUDE.test(line);
    })
    .map((l) => l.trim());
}

const rel = (p: string) => path.relative(REPO, p).replace(/\\/g, '/');
const files = ROOTS.flatMap((r) => sources(path.join(REPO, r)));
const hits = new Map(files.map((f) => [rel(f), offending(fs.readFileSync(f, 'utf8'))] as const).filter(([, l]) => l.length));

describe('the Claude folder is built in one place (issue #6)', () => {
  it('the pattern catches the forms that miss CLAUDE_CONFIG_DIR, and not a project folder or a comment', () => {
    expect(offending("return path.join(home, '.claude', 'projects', slug(x));")).toHaveLength(1);
    expect(offending("const d = path.join(os.homedir(), '.claude');")).toHaveLength(1);
    expect(offending('const d = `${os.homedir()}/.claude/settings.json`;')).toHaveLength(1);
    expect(offending("path.join(root, '.claude', 'settings.json')")).toHaveLength(0);
    expect(offending("// <home>/.claude/projects/<slug>")).toHaveLength(0);
    expect(offending("path.join(home, '.claude', 'x'); // claude-folder-ok: the home folder's own copy")).toHaveLength(0);
  });

  it('scans the sources (sanity: the helper is among them)', () => {
    expect(files.map(rel)).toContain(HELPER);
  });

  it('no file outside lib/clients/claude/folder.js joins the home folder and .claude itself', () => {
    const bad = [...hits].filter(([f]) => f !== HELPER && !PENDING.includes(f));
    expect(bad, 'use claudeDir() from lib/clients/claude/folder.js (or lib/claudeFingerprint.js)').toEqual([]);
  });

  it('every PENDING file still matches (remove it from the list when it is fixed)', () => {
    for (const f of PENDING) expect(hits.has(f), f).toBe(true);
  });
});
