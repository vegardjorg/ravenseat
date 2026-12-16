import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { shapeOf } = require('../../../../plugin/scripts/orchestrator/lib/promptShape.js');

describe('promptShape (DIALOG-1)', () => {
  it('names the shapes that opened a dialog', () => {
    expect(shapeOf('git commit -m "x" -- $(git ls-files)')?.kind).toBe('command substitution');
    expect(shapeOf('sed -i "s/a/`b`/" f.md')?.kind).toBe('command substitution');
    // U3: inside double quotes a backtick is still substitution in bash, also in a commit message
    expect(shapeOf('git commit -m "fix `foo`" -- a.js')?.kind).toBe('command substitution');
    expect(shapeOf('echo "$(date)"')?.kind).toBe('command substitution');
    expect(shapeOf("git commit -F - -- a.js <<'EOF'\nit's done\nEOF")?.kind).toBe('heredoc');
    expect(shapeOf('python3 - <<EOF\nprint(1)\nEOF')?.kind).toBe('heredoc');
    expect(shapeOf("echo $'a\\'b' `date`")?.kind).toBe('command substitution');
    expect(shapeOf("echo 'open `date`")?.kind).toBe('command substitution');
    expect(shapeOf("cat <<'EOF' > f\nx\nEOF")?.kind).toBe('heredoc');
    expect(shapeOf("node -e \"require('fs').writeFileSync('f','x')\"")?.kind).toBe('inline script that writes files');
    expect(shapeOf("sed -i 's/a/b\\\\nc/' f.md")?.kind).toBe('multi-line sed or awk edit');
    expect(shapeOf("perl -i -e 's/a/b/' f.md")?.kind).toBe('inline script that writes files');
    expect(shapeOf("node -e \"fs.createWriteStream('f').write('x')\"")?.kind).toBe('inline script that writes files');
  });

  it('denies a hand worktree removal (14.12: a dialog stopped the queue 3 h), not a list or a prune', () => {
    expect(shapeOf('git worktree remove c:/p/.claude/worktrees/agent-1')?.kind).toBe('hand worktree removal');
    expect(shapeOf('git -C c:/p worktree remove --force x')?.kind).toBe('hand worktree removal');
    expect(shapeOf('git worktree list')).toBeNull();
    expect(shapeOf('git worktree prune')).toBeNull();
    expect(shapeOf("git commit -m 'git worktree remove' -- f")).toBeNull();
  });

  it('lets plain commands through', () => {
    for (const ok of [
      'git status --short',
      "sed -i 's/^a$/b/' f.md",
      "sed -n '1,20p' f.md",
      "node --input-type=module -e \"import fs from 'node:fs'; console.log(fs.readFileSync('f','utf8'))\"",
      'npx vitest list --filesOnly | wc -l',
      'echo a << 3',
      // audit P0-4: printing is no file write, and grep -i next to a read-only script writes nothing
      "node -e \"process.stdout.write('hello')\"",
      "node -e \"process.stderr.write('x')\" | grep -i x",
      // U3 (audit 12.12 P0-2.2): single-quoted text is literal in bash
      "node -e 'console.log(`hi`)'",
      "grep -n '$(' a.sh",
      "grep -rn 'cat <<EOF' docs",
      "git commit -m 'fix `foo` and $(bar)' -- a.js",
      "sed -n '/`x`/p' f.md",
      "echo \"it's\" 'a `b`'",
      '',
    ]) expect(shapeOf(ok), ok).toBeNull();
    expect(shapeOf(undefined)).toBeNull();
  });

  it('every deny carries a way around', () => {
    expect(shapeOf('echo $(date)')?.fix).toMatch(/\w/);
  });

  it('TOKEN-9: a command substitution deny names the allowed commit form', () => {
    expect(shapeOf('git commit -m "$(cat m)" -- a.js')?.fix).toContain('git commit -m "<plain text, no backticks>" -- <paths>');
  });

  it('TOKEN-9: the deny text of a commit with substitution names the allowed form', async () => {
    const { promptShapeDeny } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');
    const d = promptShapeDeny(
      { tool: { name: 'Bash', input: { command: 'git commit -m "$(cat msg.txt)" -- a.js' } } },
      { env: {}, hasQueue: () => true },
    );
    expect(d?.reason).toContain('command substitution');
    expect(d?.reason).toContain('git commit -m "<plain text, no backticks>" -- <paths>');
  });

  it('TOKEN-9: the track, track-d, reviewer and triage prompts carry the shell shape rule', () => {
    const dir = path.resolve(__dirname, '../../../../plugin/agents');
    for (const f of ['track.md', 'track-d.md']) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(t, f).toContain('**Shell shapes');
      expect(t, f).toContain('git commit -m "<text>" -- <paths>');
      expect(t, f).toContain('**Edit anchors:**');
    }
    for (const f of ['reviewer.md', 'triage.md']) {
      expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).toMatch(/\$\(\.\.\.\)/);
    }
  });

  it('AGENT-SHELL-2: every agent file with Bash in its tools carries the shell shape rule', () => {
    const dir = path.resolve(__dirname, '../../../../plugin/agents');
    const withBash = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .filter((f) => /^tools:.*\bBash\b/m.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    expect(withBash).toEqual(expect.arrayContaining(['researcher.md', 'ask.md', 'reviewer-gap.md', 'reviewer-security.md']));
    // triage.md carries the TOKEN-9 wording inline (checked in the test above).
    for (const f of withBash.filter((x) => x !== 'triage.md')) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r?\n\s*/g, ' ');
      expect(t, f).toContain('**Shell shapes');
      expect(t, f).toContain('`$(...)`, backticks, heredocs');
    }
    // The researcher writes: with the Write tool, never a shell redirect.
    expect(fs.readFileSync(path.join(dir, 'researcher.md'), 'utf8').replace(/\r?\n\s*/g, ' ')).toContain('only with the Write tool, never a redirect');
  });

  it('AGENT-SHELL-2: track and track-d name the start block after READY and its Read-first use', () => {
    const dir = path.resolve(__dirname, '../../../../plugin/agents');
    for (const f of ['track.md', 'track-d.md']) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r?\n\s*/g, ' ');
      expect(t, f).toContain('After READY comes a start block');
      expect(t, f).toContain('skip Grep/Glob for files, symbols and tests the block already names');
    }
  });
});
