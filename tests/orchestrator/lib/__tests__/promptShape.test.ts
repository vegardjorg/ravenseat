import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shapeOf } = require('../../../../plugin/scripts/orchestrator/lib/promptShape.js');

describe('promptShape (DIALOG-1)', () => {
  it('names the shapes that opened a dialog', () => {
    expect(shapeOf('git commit -m "x" -- $(git ls-files)')?.kind).toBe('command substitution');
    expect(shapeOf("sed -i 's/a/`b`/' f.md")?.kind).toBe('command substitution');
    expect(shapeOf("cat <<'EOF' > f\nx\nEOF")?.kind).toBe('heredoc');
    expect(shapeOf("node -e \"require('fs').writeFileSync('f','x')\"")?.kind).toBe('inline script that writes files');
    expect(shapeOf("sed -i 's/a/b\\\\nc/' f.md")?.kind).toBe('multi-line sed or awk edit');
    expect(shapeOf("perl -i -e 's/a/b/' f.md")?.kind).toBe('inline script that writes files');
    expect(shapeOf("node -e \"fs.createWriteStream('f').write('x')\"")?.kind).toBe('inline script that writes files');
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
      '',
    ]) expect(shapeOf(ok), ok).toBeNull();
    expect(shapeOf(undefined)).toBeNull();
  });

  it('every deny carries a way around', () => {
    expect(shapeOf('echo $(date)')?.fix).toMatch(/\w/);
  });
});
