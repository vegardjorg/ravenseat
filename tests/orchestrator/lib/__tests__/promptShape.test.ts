import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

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
});
