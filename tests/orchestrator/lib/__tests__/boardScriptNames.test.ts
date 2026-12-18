// =============================================================
// boardScriptNames.test.ts: the board's classic scripts (queue-board/board/*.js) share one page scope, so two of them
// must never declare the same top-level name. A `const x` in one and a `function x` in another throws
// "Identifier 'x' has already been declared" in the browser and the second script never loads (STATS-FOCUSLINE-1:
// statistics.js's focusLine against views.js's const focusLine); two functions with one name silently replace each
// other. Both are caught here by parsing each script's top-level declarations, without running anything.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { parse } from 'acorn';
import { CLIENT } from './boardClient';

type Node = { type: string; [k: string]: any };

/** The names a pattern binds (const { a, b: [c] } = ... gives a and c). */
function patternNames(p: Node | null): string[] {
  if (!p) return [];
  switch (p.type) {
    case 'Identifier':
      return [p.name];
    case 'ObjectPattern':
      return p.properties.flatMap((q: Node) => patternNames(q.type === 'RestElement' ? q.argument : q.value));
    case 'ArrayPattern':
      return p.elements.flatMap((q: Node | null) => patternNames(q));
    case 'RestElement':
      return patternNames(p.argument);
    case 'AssignmentPattern':
      return patternNames(p.left);
    default:
      return [];
  }
}

/** The top-level names one classic script declares (var, let, const, function, class). */
export function topLevelNames(source: string): string[] {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true }) as unknown as Node;
  const names: string[] = [];
  for (const s of ast.body as Node[]) {
    if (s.type === 'VariableDeclaration') for (const d of s.declarations) names.push(...patternNames(d.id));
    else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id) names.push(s.id.name);
  }
  return names;
}

/** Each name two or more scripts declare, with the scripts ("focusLine: statistics.js, views.js"). */
export function duplicateNames(scripts: { file: string; source: string }[]): string[] {
  const where = new Map<string, string[]>();
  for (const { file, source } of scripts)
    for (const n of new Set(topLevelNames(source))) where.set(n, [...(where.get(n) ?? []), file]);
  return [...where]
    .filter(([, files]) => files.length > 1)
    .map(([n, files]) => `${n}: ${files.join(', ')}`)
    .sort();
}

describe('the board scripts share one page scope: no top-level name twice', () => {
  it('finds a const in one script and a function of the same name in another (the old focusLine clash)', () => {
    const views = "const focusLine = document.getElementById('focusLine');";
    const statistics = 'function focusLine(d) { return d; }';
    expect(
      duplicateNames([
        { file: 'views.js', source: views },
        { file: 'statistics.js', source: statistics },
      ]),
    ).toEqual(['focusLine: views.js, statistics.js']);
  });

  it('reads destructured, let, var and class names, and leaves out names inside functions and blocks', () => {
    const src = 'const { a, b: [c], ...d } = o; let e; var f; class G {} function h() { const inner = 1; } { let block; }';
    expect(topLevelNames(src)).toEqual(['a', 'c', 'd', 'e', 'f', 'G', 'h']);
  });

  it('two scripts that declare different names pass', () => {
    expect(duplicateNames([{ file: 'a.js', source: 'const a = 1;' }, { file: 'b.js', source: 'function b() {}' }])).toEqual([]);
  });

  it('no two board/*.js scripts declare the same top-level name', () => {
    const dir = join(CLIENT, 'board');
    const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
    expect(files.length).toBeGreaterThan(10);
    const scripts = files.map((f) => ({ file: f, source: readFileSync(join(dir, f), 'utf8') }));
    expect(duplicateNames(scripts)).toEqual([]);
  });
});
