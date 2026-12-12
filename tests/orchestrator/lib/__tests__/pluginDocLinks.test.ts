// =============================================================
// pluginDocLinks.test.ts: no markdown file in plugin/ links to a relative path outside plugin/.
//
// Why: the installed plugin is only the plugin/ folder. A link such as `../../INSTALL.md` in plugin/docs/guide.md
// works in the repository but points nowhere in an installed copy. Files outside plugin/ are linked by their GitHub
// URL instead. Code blocks and inline code are skipped, since they show commands and paths, not links.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');

/** Every .md file under plugin/, skipping node_modules and dot folders. */
function markdownFiles(dir: string, out: string[] = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) markdownFiles(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

/** The relative link targets in a markdown text, without fenced code blocks and inline code. */
function relativeTargets(text: string) {
  const prose = text
    .replace(/\r\n/g, '\n')
    .replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
    .replace(/`[^`\n]*`/g, '');
  const targets: string[] = [];
  for (const m of prose.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const t = m[1].replace(/^<|>$/g, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('#') || t.startsWith('/')) continue;
    targets.push(t.split('#')[0]);
  }
  return targets.filter(Boolean);
}

describe('relative links in plugin markdown', () => {
  it('finds the markdown files', () => {
    expect(markdownFiles(PLUGIN).length).toBeGreaterThan(5);
  });

  it('never resolve outside plugin/', () => {
    const outside: string[] = [];
    for (const file of markdownFiles(PLUGIN)) {
      for (const t of relativeTargets(fs.readFileSync(file, 'utf8'))) {
        const resolved = path.resolve(path.dirname(file), decodeURIComponent(t));
        const rel = path.relative(PLUGIN, resolved);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          outside.push(`${path.relative(PLUGIN, file).replace(/\\/g, '/')}: ${t}`);
        }
      }
    }
    expect(outside).toEqual([]);
  });

  it('skips code and URLs (self-test)', () => {
    const sample = ['[a](../x.md)', '`[b](../y.md)`', '```', '[c](../z.md)', '```', '[d](https://e.org/f)', '[g](#h)'];
    expect(relativeTargets(sample.join('\n'))).toEqual(['../x.md']);
  });
});
