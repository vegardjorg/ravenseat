// =============================================================
// lib/workspaces.js: a monorepo's workspace layout, read from its files (TTM-4).
//
// WHY: kickstart and the checks scan read the root package.json only, so a monorepo whose linter lives in a package
// folder got "no linter" or the wrong gates. This reads where the packages are and what scripts each one has.
//
// Read only: nothing is run or installed, and no glob library is used. The globs are expanded with the injected `list`
// (the names in a folder) and `exists`, so the rules can be tested without a disk.
//
//   readWorkspaces({ exists, read, list?, max? })   the layout, or null when the project has none:
//     tools     where the layout comes from, in this order: the package manager ('pnpm' for pnpm-workspace.yaml; 'npm',
//               'yarn', 'bun' or 'pnpm' (pnpm-lock.yaml) for package.json `workspaces`, by the lockfile), then 'nx' (nx.json), 'turbo' (turbo.json)
//     patterns  the package globs (pnpm-workspace.yaml `packages`, or package.json `workspaces` as an array or as
//               { packages: [...] }); with only nx.json, its workspaceLayout appsDir/libsDir (apps/*, libs/* by default)
//     packages  [{ dir, name, scripts, deps }] for the first `max` folders (MAX_PACKAGES, 200) with a package.json (or a
//               project.json for Nx), sorted by folder; deps are the dependency and devDependency names
//     total, more   how many folders matched, and how many of them are not read (total minus the packages listed)
//   A pattern with ! removes folders; node_modules and dot folders are never entered. Without `list` only patterns with
//   no wildcard are found. A broken file gives less, never an error.
//
// Used by: lib/kickstart.js (detectChecks), lib/checksScan.js (scan), lib/lockfiles.js (workspaceRoot names the files).
// Tested in: lib/__tests__/workspaces.test.ts.
// =============================================================
'use strict';

const MAX_PACKAGES = 200;
/** How deep a ** pattern goes, and how many folder listings one read may make, so a huge tree cannot stall it. */
const MAX_DEPTH = 6;
const MAX_LISTINGS = 5000;

/** The files that mark a workspace root (lib/lockfiles.js workspaceRoot reads the same list). */
const LAYOUT_FILES = Object.freeze(['pnpm-workspace.yaml', 'nx.json', 'turbo.json', 'lerna.json']);

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const unquote = (s) => String(s).trim().replace(/^['"]|['"]$/g, '').trim();

/** The `packages` list of pnpm-workspace.yaml: a block list under the key, or a flow list on its line. */
function pnpmPatterns(text) {
  const out = [];
  let inside = false;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      const m = /^packages\s*:\s*(.*)$/.exec(line);
      inside = !!m && !m[1].trim();
      if (m && m[1].trim().startsWith('['))
        out.push(...m[1].trim().replace(/^\[|\]$/g, '').split(',').map(unquote).filter(Boolean));
      continue;
    }
    if (!inside) continue;
    const item = /^\s*-\s*(.+)$/.exec(line);
    if (item) out.push(unquote(item[1]));
  }
  return out;
}

/** package.json `workspaces`: an array, or yarn's { packages: [...] }. */
function packageJsonPatterns(pkg) {
  const w = pkg?.workspaces;
  const list = Array.isArray(w) ? w : Array.isArray(w?.packages) ? w.packages : [];
  return list.filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean);
}

/** A pattern as clean folder segments: no ./ at the start, no / at the end, forward slashes. */
const segmentsOf = (pattern) =>
  pattern.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '').split('/').filter((s) => s && s !== '.');

const SKIP = (name) => !name || name.startsWith('.') || name === 'node_modules';

/** A segment with * or ? as a regular expression for one folder name. */
const segmentRe = (seg) =>
  new RegExp(`^${seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`);

/**
 * The folders the patterns match. `list` may give nested paths (an injected file list); only the first part counts.
 * @returns {string[]} sorted, without duplicates
 */
function expand(patterns, { list }) {
  let listings = 0;
  const children = (dir) => {
    if (typeof list !== 'function' || listings >= MAX_LISTINGS) return [];
    listings++;
    let names;
    try {
      names = list(dir) ?? [];
    } catch {
      return [];
    }
    return [...new Set(names.map((n) => String(n).replace(/\\/g, '/').split('/')[0]).filter((n) => !SKIP(n)))].sort();
  };
  const join = (a, b) => (a ? `${a}/${b}` : b);
  const walk = (base, segs, out, depth) => {
    if (!segs.length) {
      if (base) out.add(base);
      return;
    }
    const [seg, ...rest] = segs;
    if (seg === '**') {
      walk(base, rest, out, depth);
      if (depth < MAX_DEPTH) for (const c of children(base)) walk(join(base, c), segs, out, depth + 1);
    } else if (/[*?]/.test(seg)) {
      const re = segmentRe(seg);
      for (const c of children(base)) if (re.test(c)) walk(join(base, c), rest, out, depth + 1);
    } else if (seg === '..' || seg === 'node_modules') {
      // outside the repo or inside installed packages: never a workspace folder here
    } else walk(join(base, seg), rest, out, depth + 1);
  };
  const keep = new Set();
  const drop = new Set();
  for (const p of patterns) {
    const negated = p.startsWith('!');
    walk('', segmentsOf(negated ? p.slice(1) : p), negated ? drop : keep, 0);
  }
  return [...keep].filter((d) => !drop.has(d)).sort();
}

/**
 * The package manager a package.json `workspaces` belongs to, by the lockfile. ECO-2: pnpm-lock.yaml gives pnpm (before
 * yarn), so a pnpm repo without pnpm-workspace.yaml is not run with npm.
 */
const managerOf = (exists) =>
  exists('pnpm-lock.yaml') ? 'pnpm' : exists('yarn.lock') ? 'yarn' : exists('bun.lockb') || exists('bun.lock') ? 'bun' : 'npm';

/**
 * The workspace layout (see the header), or null when there is none.
 * @param {{ exists: (f: string) => boolean, read: (f: string) => string|null, list?: (dir: string) => string[], max?: number }} fsLike
 */
function readWorkspaces({ exists, read, list, max = MAX_PACKAGES }) {
  const tools = [];
  let patterns = [];
  const pnpm = read('pnpm-workspace.yaml');
  const rootPkg = parseJson(read('package.json') ?? '');
  if (pnpm != null || exists('pnpm-workspace.yaml')) {
    tools.push('pnpm');
    patterns = pnpmPatterns(pnpm);
  } else if (rootPkg && rootPkg.workspaces != null) {
    tools.push(managerOf(exists));
    patterns = packageJsonPatterns(rootPkg);
  }
  const nx = exists('nx.json');
  if (nx) tools.push('nx');
  if (exists('turbo.json')) tools.push('turbo');
  if (!tools.length) return null;
  let marker = ['package.json'];
  if (nx && !patterns.length) {
    const layout = parseJson(read('nx.json') ?? '')?.workspaceLayout ?? {};
    const dir = (v, d) => (typeof v === 'string' && v.trim() ? v.trim() : d);
    patterns = [`${dir(layout.appsDir, 'apps')}/*`, `${dir(layout.libsDir, 'libs')}/*`];
  }
  if (nx) marker = ['package.json', 'project.json'];
  const matched = expand(patterns, { list }).filter((d) => marker.some((m) => exists(`${d}/${m}`)));
  const cap = Number.isInteger(max) && max >= 0 ? max : MAX_PACKAGES;
  const packages = matched.slice(0, cap).map((dir) => {
    const pkg = parseJson(read(`${dir}/package.json`) ?? '');
    const scripts = {};
    if (pkg && typeof pkg.scripts === 'object' && pkg.scripts)
      for (const [k, v] of Object.entries(pkg.scripts)) if (typeof v === 'string') scripts[k] = v;
    const names = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : []);
    const deps = [...new Set([...names(pkg?.dependencies), ...names(pkg?.devDependencies)])];
    return { dir, name: typeof pkg?.name === 'string' ? pkg.name : null, scripts, deps };
  });
  return { tools, patterns, packages, total: matched.length, more: matched.length - packages.length };
}

module.exports = { MAX_PACKAGES, LAYOUT_FILES, readWorkspaces, pnpmPatterns, packageJsonPatterns, managerOf };
