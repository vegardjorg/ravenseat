// =============================================================
// boardScriptNames.test.ts: every classic script the board page loads (the <script src> entries in
// queue-board/index.html: board/*.js, plans/*.js, a11y.js, graph.js, the shared lib/ rules ...) shares one page scope,
// so two of them must never declare the same top-level name. A `const x` in one and a `function x` in another throws
// "Identifier 'x' has already been declared" in the browser and the second script never loads (STATS-FOCUSLINE-1:
// statistics.js's focusLine against views.js's const focusLine); two functions with one name silently replace each
// other. Both are caught here by parsing each script's top-level declarations with espree (ESLint's parser), without
// running anything.
// =============================================================
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
// espree is ESLint's own parser (a direct dependency of the eslint devDependency); it ships no types.
import { parse } from 'espree';
import { CLIENT } from './boardClient';

/**
 * The classic scripts index.html loads, in page order, as files: '/x.js' is queue-board/x.js, or lib/x.js for the shared
 * rules the server hands out under the same name (/queueGraph.js, /queuePlanView.js ...). Null for a src with no file.
 */
export function pageScripts(html: string): { src: string; file: string | null }[] {
  return [...html.matchAll(/<script\b[^>]*\bsrc="\/([^"]+\.js)"/g)].map(([, src]) => {
    const file = [join(CLIENT, src), join(CLIENT, '..', 'lib', src)].find((f) => existsSync(f)) ?? null;
    return { src, file };
  });
}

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
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script' }) as unknown as Node;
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

  it('reads every <script src> of the page, the lib/ rules included', () => {
    const list = pageScripts('<script src="/a11y.js" defer></script><script src="/queueGraph.js" defer></script>');
    expect(list.map((s) => s.src)).toEqual(['a11y.js', 'queueGraph.js']);
    expect(list[1].file).toBe(join(CLIENT, '..', 'lib', 'queueGraph.js'));
  });

  it('no two classic scripts on the board page declare the same top-level name', () => {
    const list = pageScripts(readFileSync(join(CLIENT, 'index.html'), 'utf8'));
    // Every src resolves to a file (a missing one would be left out of the check without notice).
    expect(list.filter((s) => !s.file).map((s) => s.src)).toEqual([]);
    expect(list.filter((s) => s.src.startsWith('board/')).length).toBeGreaterThan(10);
    expect(list.filter((s) => !s.src.startsWith('board/')).length).toBeGreaterThan(10);
    const scripts = list.map((s) => ({ file: s.src, source: readFileSync(s.file!, 'utf8') }));
    expect(duplicateNames(scripts)).toEqual([]);
  });
});
