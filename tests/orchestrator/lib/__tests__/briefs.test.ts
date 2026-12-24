// BR-1: category briefs (lib/briefs.js). Chosen from task fields only, capped at 3 blocks / 600 tokens with a heading
// that names what was cut, nothing added without a briefs folder, and the review package lists the ids. Pure: temp
// folders only, no process is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const LIB = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/lib');
const B = require(path.join(LIB, 'briefs.js'));
const EXT = require(path.join(LIB, 'logic/external.js'));
const QC = require(path.join(LIB, 'queueConfig.js'));
const REPO = path.resolve(__dirname, '../../../..');

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});

/** A temp tree with docs/queue/briefs/ holding the given files (name: text). */
function tree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'briefs-'));
  temps.push(root);
  const dir = path.join(root, 'docs', 'queue', 'briefs');
  fs.mkdirSync(dir, { recursive: true });
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t);
  return root;
}

const brief = (front: string, body = '1. Do the thing.') => `---\n${front}\n---\n${body}\n`;
const task = (x: Record<string, unknown> = {}) => ({ id: 'T-1', title: 'A task', class: 'K', ...x });

describe('parseBrief', () => {
  it('takes the id from the file name, drops blank lines and caps the body at 12 lines', () => {
    const body = Array.from({ length: 15 }, (_, i) => `${i + 1}. item`).join('\n\n');
    const b = B.parseBrief('V-visual.md', brief('title: visible UI\nalways: true', body));
    expect(b).toMatchObject({ id: 'V', title: 'visible UI', always: true, cutLines: 3 });
    expect(b.body).toHaveLength(B.MAX_BODY_LINES);
    expect(B.parseBrief('x.md', 'no frontmatter')).toBeNull();
    expect(B.parseBrief('lower-case.md', brief('always: true'))).toBeNull();
    expect(B.parseBrief('R-x.md', brief('always: true', ''))).toBeNull();
  });
});

describe('selection from task fields only', () => {
  const root = () =>
    tree({
      'V-visual.md': brief('title: visible UI\napplies: {"label": ["visual"]}', '1. Screenshot before and after.'),
      'D-db.md': brief('title: database\napplies: {"class": ["D", "D+"]}', '1. Write the migration file.'),
      'X-none.md': brief('title: never', '1. No applies and no always: never chosen.'),
    });

  it('a label or class on the task chooses the block; the mission text and title never do', () => {
    const r = root();
    const byText = task({ title: 'visual database UI', mission: 'A visual change to the D database' });
    expect(B.forTask(byText, { root: r })).toBeNull();
    const s = B.forTask(task({ labels: ['visual'] }), { root: r });
    expect(s.ids).toEqual(['V']);
    expect(s.lines.join('\n')).toContain('Brief V: visible UI (label visual)');
    expect(B.forTask(task({ class: 'D+' }), { root: r }).ids).toEqual(['D']);
    expect(B.forTask(task({ class: 'D', labels: ['visual'] }), { root: r }).ids).toEqual(['V', 'D']);
  });
});

// BRIEF-PATHS-1: frontmatter `paths` chooses a brief by the task's files, beside `applies`.
describe('selection by file path', () => {
  const GUARD = 'plugin/scripts/orchestrator/lib/approval/shellWrites.js';
  const APPLIES = 'title: guards\napplies: {"domain": ["guards"]}';
  const mission = (o: object, root: string) =>
    EXT.trackBlock(o, { tasks: [o] }, { text: 'Mission text.', catalog: [], briefs: B.forTask(o, { root })?.lines ?? null });

  it('a task with another domain that owns, shares or reads a named file gets the brief', () => {
    const root = tree({ 'S-s.md': brief(`${APPLIES}\npaths: ["lib/a.js", "lib/clients/*/policy*.js"]`) });
    for (const fields of [
      { owned_files: ['lib/a.js'] },
      { shared_patch: ['lib/a.js'] },
      { reads: ['lib/a.js'] },
      { owned_files: ['x.js', 'lib\\clients\\codex\\policyCodex.js'] },
    ]) {
      const s = B.forTask(task({ domain: 'board', ...fields }), { root });
      expect(s?.ids, JSON.stringify(fields)).toEqual(['S']);
      expect(s.lines).toContain('Brief S: guards (files)');
    }
    for (const f of ['lib/b.js', 'lib/a.json', 'other/lib/a.js', 'lib/clients/policy.js'])
      expect(B.forTask(task({ domain: 'board', owned_files: [f] }), { root }), f).toBeNull();
    // The mission text and title never choose one.
    expect(B.forTask(task({ title: 'lib/a.js', mission: 'change lib/a.js' }), { root })).toBeNull();
  });

  it('a path match ranks like a domain match, a more specific applies match keeps its rank', () => {
    const root = tree({
      'C-cls.md': brief('applies: {"class": ["K"]}'),
      'E-dom.md': brief('applies: {"domain": ["board"]}'),
      'F-prj.md': brief('applies: {"project": ["web"]}'),
      'P-path.md': brief('paths: ["a.js"]'),
      'Z-both.md': brief('applies: {"label": ["gate"]}\npaths: ["a.js"]'),
    });
    const o = task({ domain: 'board', project: 'web', owned_files: ['a.js'] });
    const at = (x: object, id: string) => B.matchOf(B.readBriefs(B.dirIn(root)).find((b: { id: string }) => b.id === id), x);
    expect(at(o, 'P').rank).toBe(at(o, 'E').rank);
    expect(at(o, 'P').rank).toBeGreaterThan(at(o, 'F').rank);
    expect(at(o, 'P').rank).toBeLessThan(at(o, 'C').rank);
    expect(at(o, 'Z').why).toBe('files');
    expect(at({ ...o, labels: ['gate'] }, 'Z')).toEqual({ rank: 0, why: 'label gate' });
  });

  it('S in this repo reaches a task with domain orchestrator that owns shellWrites.js, with P and R, none cut', () => {
    const s = B.forTask(task({ domain: 'orchestrator', owned_files: [GUARD] }), { root: REPO });
    expect(s.ids).toEqual(['S', 'P', 'R']);
    expect(s.cut).toEqual([]);
    expect(s.tokens).toBeLessThanOrEqual(B.MAX_TOKENS);
  });

  it('every path in the briefs of this repo names a file that exists', () => {
    const { globMatch } = require(path.join(LIB, 'mergeGuard.js'));
    // Looks in the folder the path names before its first wildcard, wherever in the repo that is.
    const exists = (p: string) => {
      if (!p.includes('*')) return fs.existsSync(path.join(REPO, p));
      const dir = p.slice(0, p.lastIndexOf('/', p.indexOf('*')) + 1);
      if (!dir || !fs.existsSync(path.join(REPO, dir))) return false;
      return (fs.readdirSync(path.join(REPO, dir), { recursive: true }) as string[]).some((f) => globMatch(p, dir + f.replace(/\\/g, '/')));
    };
    expect(['plugin/hooks/*.json', 'plugin/scripts/orchestrator/cli/context.mjs'].map(exists)).toEqual([true, true]);
    expect(['plugin/hooks/*.none', 'gone/*.js', 'plugin/gone.js'].map(exists)).toEqual([false, false, false]);
    const named = B.readBriefs(B.dirIn(REPO)).flatMap((b: { paths: string[] }) => b.paths);
    expect(named).toContain(GUARD);
    for (const p of named) expect(exists(p), p).toBe(true);
  });

  it('`always: true` holds beside `paths` that match no file, and not beside `applies`', () => {
    const root = tree({ 'A-a.md': brief('paths: ["a.js"]\nalways: true'), 'B-b.md': brief('applies: {"label": ["x"]}\nalways: true') });
    expect(B.forTask(task({ owned_files: ['b.js'] }), { root }).picked).toEqual([{ id: 'A', title: 'A', why: 'always' }]);
  });

  it('a task that owns no such file gets the same mission as without paths, byte for byte', () => {
    const files = { 'R-ready.md': brief('title: ready\nalways: true') };
    const without = tree({ ...files, 'S-s.md': brief(APPLIES) });
    const withPaths = tree({ ...files, 'S-s.md': brief(`${APPLIES}\npaths: ["${GUARD}"]`) });
    for (const o of [task({ domain: 'orchestrator', owned_files: ['a.js'] }), task(), task({ domain: 'guards', owned_files: ['a.js'] })])
      expect(mission(o, withPaths)).toBe(mission(o, without));
  });

  it('a bad paths value leaves the brief chosen by applies only, and the mission is still written', () => {
    for (const bad of ['"a.js"', 'a.js', '["a.js", 1]', '["a.js", ""]', '{"a.js": true}', '["a.js"', 'true', '7']) {
      const root = tree({ 'S-s.md': brief(`${APPLIES}\npaths: ${bad}`) });
      expect(B.forTask(task({ owned_files: ['a.js'] }), { root }), bad).toBeNull();
      const o = task({ domain: 'guards', owned_files: ['a.js'] });
      expect(B.forTask(o, { root })?.ids, bad).toEqual(['S']);
      expect(mission(o, root)).toContain('Mission text.');
    }
  });

  it('the stamp on the task shows S@hash, the same version as when the domain chose it', () => {
    const byPath = B.stamp(task({ domain: 'orchestrator', owned_files: [GUARD] }), { root: REPO });
    expect(byPath[0]).toMatch(/^S@[0-9a-f]{6}$/);
    expect(byPath).toEqual(B.stamp(task({ domain: 'guards' }), { root: REPO }));
  });
});

// BRIEF-STALE-1: the lines `ravenseat doctor` prints as WARN rows (its smoke test is in agentPushBlock.test.ts).
describe('a brief path that matches no tracked file', () => {
  const FILES = ['lib/a.js', 'src/auth/login.ts'];
  const stale = (root: string, files: string[] | null = FILES) => B.stalePaths(B.readBriefs(B.dirIn(root)), files);

  it('one path that matches and one that does not: exactly one line, with the file and the path', () => {
    const root = tree({ 'S-s.md': brief('paths: ["src/auth/**", "lib/moved.js"]') });
    expect(stale(root)).toEqual(['S-s.md: the path "lib/moved.js" matches no tracked file']);
    expect(stale(tree({ 'S-s.md': brief('paths: ["x/*.js", "y.js"]') }))).toHaveLength(2);
  });

  it('no briefs folder, a brief without paths, a bad paths value and an unknown file list give nothing', () => {
    const none = fs.mkdtempSync(path.join(os.tmpdir(), 'briefs-none-'));
    temps.push(none);
    expect(stale(none)).toEqual([]);
    expect(stale(tree({ 'R-ready.md': brief('always: true') }))).toEqual([]);
    expect(stale(tree({ 'S-s.md': brief('paths: "gone.js"') }))).toEqual([]);
    expect(stale(tree({ 'S-s.md': brief('paths: ["gone.js"]') }), null)).toEqual([]);
  });

  it('a stale path never changes which brief is chosen, and only doctor asks for it: no start, merge or gate does', () => {
    const paths = (list: string) => tree({ 'S-s.md': brief(`title: s\npaths: ${list}`), 'R-ready.md': brief('title: ready\nalways: true') });
    const [fresh, withStale] = [paths('["lib/a.js"]'), paths('["lib/a.js", "gone.js"]')];
    expect(stale(withStale)).toHaveLength(1);
    for (const o of [task({ owned_files: ['lib/a.js'] }), task({ owned_files: ['b.js'] })]) {
      expect(B.forTask(o, { root: withStale })).toEqual(B.forTask(o, { root: fresh }));
      expect(B.stamp(o, { root: withStale })).toEqual(B.stamp(o, { root: fresh }));
    }
    const orch = path.join(LIB, '..');
    const users = (fs.readdirSync(orch, { recursive: true }) as string[]).filter(
      (f) => /\.(js|cjs|mjs)$/.test(f) && fs.readFileSync(path.join(orch, f), 'utf8').includes('stalePaths'),
    );
    expect(users.map((f) => f.replace(/\\/g, '/')).sort()).toEqual(['cli/doctor.mjs', 'lib/briefs.js']);
  });
});

describe('the cap: 3 blocks and 600 tokens, the heading names the cut', () => {
  it('over 3 blocks: the most specific match wins and the heading names the rest', () => {
    const r = tree({
      'A-one.md': brief('always: true'),
      'B-two.md': brief('always: true'),
      'C-cls.md': brief('applies: {"class": ["K"]}'),
      'L-lab.md': brief('applies: {"label": ["gate"]}'),
      'M-dom.md': brief('applies: {"domain": ["queue"]}'),
    });
    const s = B.forTask(task({ labels: ['gate'], domain: 'queue' }), { root: r });
    expect(s.ids).toEqual(['L', 'M', 'C']);
    expect(s.cut).toEqual([
      { id: 'A', reason: 'over 3 blocks' },
      { id: 'B', reason: 'over 3 blocks' },
    ]);
    expect(s.lines[0]).toMatch(/^\*\*Briefs for this task\*\* \(L, M, C; about \d+ of at most 600 tokens; cut: A \(over 3 blocks\), B \(over 3 blocks\)\)/);
  });

  it('over 600 tokens: a block that does not fit is cut and named', () => {
    const long = Array.from({ length: 12 }, () => `- ${'x'.repeat(150)}`).join('\n');
    const r = tree({ 'A-big.md': brief('always: true', long), 'B-big.md': brief('always: true', long) });
    const s = B.forTask(task(), { root: r });
    expect(s.ids).toEqual(['A']);
    expect(s.tokens).toBeLessThanOrEqual(B.MAX_TOKENS);
    expect(s.cut).toEqual([{ id: 'B', reason: 'over 600 tokens' }]);
    expect(s.lines[0]).toContain('cut: B (over 600 tokens)');
  });

  it('counts a token as the catalog excerpt does (CHARS_PER_TOKEN)', () => {
    const { CHARS_PER_TOKEN } = require(path.join(LIB, 'catalogExcerpt.js'));
    const s = B.forTask(task(), { root: tree({ 'A-one.md': brief('always: true', `- ${'x'.repeat(400)}`) }) });
    expect(CHARS_PER_TOKEN).toBe(4); // the number itself: the caps (600 and 1500 tokens) are measured with it
    const block = s.lines.slice(s.lines.findIndex((l: string) => l.startsWith('Brief A')));
    expect(Math.abs(s.tokens - block.join('\n').length / CHARS_PER_TOKEN)).toBeLessThanOrEqual(1);
  });
});

describe('the mission', () => {
  const o = task({ owned_files: ['a.js'] });
  const q = { tasks: [o] };

  it('without a briefs folder nothing is added: the mission is byte-identical', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'briefs-none-'));
    temps.push(empty);
    expect(B.forTask(o, { root: empty })).toBeNull();
    const none = EXT.trackBlock(o, q, { text: 'Mission text.', catalog: [], briefs: [] });
    expect(EXT.trackBlock(o, q, { text: 'Mission text.', catalog: [], briefs: null })).toBe(none);
    // A short mission (catalog null or []) reads no briefs from disk either.
    expect(EXT.trackBlock(o, q, { text: 'Mission text.', catalog: [] })).toBe(none);
    expect(none).not.toContain('Briefs for this task');
  });

  it('the section lands before the mission text', () => {
    const s = B.forTask(o, { root: tree({ 'R-ready.md': brief('title: ready\nalways: true') }) });
    const block = EXT.trackBlock(o, q, { text: 'Mission text.', catalog: [], briefs: s.lines });
    expect(block).toMatch(/\*\*Briefs for this task\*\* \(R;[^\n]*\n\nBrief R: ready \(always\)\n1\. Do the thing\.\n\nMission text\./);
  });
});

describe('the review package and the shipped briefs', () => {
  it('packageText lists the ids the mission had, and is empty without briefs', () => {
    const r = tree({ 'R-ready.md': brief('title: ready\nalways: true'), 'V-v.md': brief('title: visible\napplies: {"label": ["visual"]}') });
    const t = B.packageText(task({ labels: ['visual'] }), { root: r });
    expect(t).toContain('## Briefs the track got');
    expect(t).toContain('- V: visible (label visual)');
    expect(t).toContain('- R: ready (always)');
    expect(B.packageText(task(), { root: tree({}) })).toBe('');
  });

  it('packageText lists the stamped briefs; one that fits only since the files grew is named apart', () => {
    const r = tree({ 'R-ready.md': brief('title: ready\nalways: true'), 'S-s.md': brief('title: guards\npaths: ["a.js"]') });
    const started = task({ owned_files: ['b.js'] });
    const grown = { ...started, briefs: B.stamp(started, { root: r }), owned_files: ['b.js', 'a.js'] };
    const t = B.packageText(grown, { root: r });
    expect(t).toContain('- R: ready (always)');
    expect(t).not.toContain('- S');
    expect(t).toContain('- Fits the task now, but was not in the mission it started with: S');
    // A brief that no longer fits, or is gone, was still in the mission; a task that got none has no section.
    expect(B.packageText({ ...grown, briefs: ['Q@123456'] }, { root: r })).toContain('- Q (chosen at the start)');
    expect(B.packageText({ ...grown, briefs: [] }, { root: r })).toBe('');
  });

  it('packageText of a started task names a brief the cap left out with its reason, not as one that fits only now', () => {
    const r = tree(Object.fromEntries(['A', 'B', 'C', 'D'].map((id) => [`${id}-x.md`, brief('always: true')])));
    const t = B.packageText({ ...task(), briefs: B.stamp(task(), { root: r }) }, { root: r });
    expect(t).toContain('- Cut over the cap: D (over 3 blocks)');
    expect(t).not.toContain('Fits the task now');
  });

  // M1 (review 18.12): receive passes the queue, so a brief chosen by a project the task gets through its id prefix is
  // listed in the package as it was in the mission.
  it('packageText takes the projects register from the queue, as the mission does', () => {
    const r = tree({ 'W-web.md': brief('title: web\napplies: {"project": ["web"]}') });
    const queue = { tasks: [], projects: { web: { prefixes: ['WEB-'] } } };
    const t = task({ id: 'WEB-1' });
    expect(B.forTask(t, { root: r, register: queue.projects }).ids).toEqual(['W']);
    expect(B.packageText(t, { root: r, queue })).toContain('- W: web (');
    expect(B.packageText(t, { root: r })).toBe('');
    expect(B.packageText(t, { root: r, queue, register: null })).toBe('');
  });

  it('R and P in this repo parse, are always on, and fit the cap together', () => {
    const s = B.forTask(task(), { root: REPO });
    expect(s.ids.sort()).toEqual(['P', 'R']);
    expect(s.cut).toEqual([]);
    expect(s.tokens).toBeLessThanOrEqual(B.MAX_TOKENS);
  });

  // BR-2: G (label gate), V (label visual) and S (domain guards, hooks, push) in this repo; each fits with R and P.
  it('G, V and S in this repo are chosen by their field and fit the cap with R and P', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ labels: ['gate'] }, 'G'],
      [{ labels: ['visual'] }, 'V'],
      [{ domain: 'guards' }, 'S'],
      [{ domain: 'hooks' }, 'S'],
      [{ domain: 'push' }, 'S'],
    ];
    for (const [fields, id] of cases) {
      const s = B.forTask(task(fields), { root: REPO });
      expect(s.ids, JSON.stringify(fields)).toEqual([id, 'P', 'R']);
      expect(s.cut).toEqual([]);
      expect(s.tokens).toBeLessThanOrEqual(B.MAX_TOKENS);
    }
    // A plain task gets none of them; the mission text never chooses one.
    expect(B.forTask(task({ domain: 'board', title: 'gate visual guards' }), { root: REPO }).ids.sort()).toEqual(['P', 'R']);
  });

  it('the briefs files in this repo have no cut lines', () => {
    for (const b of B.readBriefs(B.dirIn(REPO))) expect(b.cutLines, b.id).toBe(0);
  });
});

// BR-3: the brief ids and versions a task got, stamped at start, so fix rounds can be counted per brief set.
describe('stamp', () => {
  it('gives id@version for each brief the mission gets; the version follows the text', () => {
    const r = tree({ 'R-ready.md': brief('title: ready\nalways: true'), 'V-v.md': brief('title: visible\napplies: {"label": ["visual"]}') });
    const one = B.stamp(task({ labels: ['visual'] }), { root: r });
    expect(one).toHaveLength(2);
    expect(one[0]).toMatch(/^V@[0-9a-f]{6}$/);
    expect(one[1]).toMatch(/^R@[0-9a-f]{6}$/);
    expect(B.stamp(task({ labels: ['visual'] }), { root: r })).toEqual(one);
    fs.writeFileSync(path.join(r, 'docs', 'queue', 'briefs', 'V-v.md'), brief('title: visible\napplies: {"label": ["visual"]}', '1. Changed.'));
    const two = B.stamp(task({ labels: ['visual'] }), { root: r });
    expect(two[0]).not.toBe(one[0]);
    expect(two[1]).toBe(one[1]);
  });

  it('is [] without briefs or when a brief cannot be read', () => {
    expect(B.stamp(task(), { root: tree({}) })).toEqual([]);
    const root = tree({});
    const broken = { ...fs, readdirSync: () => ['R-x.md'], readFileSync: () => { throw new Error('locked'); } };
    expect(B.stamp(task(), { root, fsLike: broken })).toEqual([]);
  });
});

// M2 (review 18.12): only regular files inside the briefs folder are read; a link out of it never leaks a line.
describe('readBriefs stays in its folder', () => {
  /** A symlink (a junction for a folder on Windows); false when the system does not allow one (no rights). */
  function link(target: string, at: string, type: 'file' | 'junction' = 'file'): boolean {
    try {
      fs.symlinkSync(target, at, type);
      return true;
    } catch {
      return false;
    }
  }

  it('a symlink in the briefs folder never reads a file outside it', () => {
    const r = tree({ 'R-ready.md': brief('title: ready\nalways: true') });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'briefs-outside-'));
    temps.push(outside);
    const secret = path.join(outside, 'S-secret.md');
    fs.writeFileSync(secret, brief('title: secret\nalways: true', 'fake-secret-line'));
    const dir = B.dirIn(r);
    const made = link(secret, path.join(dir, 'S-secret.md'));
    // A fake fs where the link exists whatever the system allows: lstat says link, realpath points outside.
    const fake = {
      ...fs,
      readdirSync: () => ['R-ready.md', 'S-secret.md'],
      lstatSync: (p: string) => (p.endsWith('S-secret.md') ? { isSymbolicLink: () => true, isFile: () => false, size: 10 } : fs.lstatSync(p)),
      realpathSync: (p: string) => (p.endsWith('S-secret.md') ? secret : fs.realpathSync(p)),
      readFileSync: (p: string, e: BufferEncoding) => fs.readFileSync(p.endsWith('S-secret.md') ? secret : p, e),
    };
    for (const fsLike of made ? [fs, fake] : [fake]) {
      const got = B.readBriefs(dir, fsLike);
      expect(got.map((b: { id: string }) => b.id)).toEqual(['R']);
      expect(JSON.stringify(got)).not.toContain('fake-secret-line');
    }
  });

  it('a file whose real path is outside, a folder by the brief name, or a file over 64 KB is left out', () => {
    const r = tree({ 'R-ready.md': brief('title: ready\nalways: true'), 'B-big.md': brief('always: true', `1. ${'x'.repeat(70 * 1024)}`) });
    const dir = B.dirIn(r);
    fs.mkdirSync(path.join(dir, 'D-dir.md'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'briefs-outside-'));
    temps.push(outside);
    fs.writeFileSync(path.join(outside, 'H-hard.md'), brief('always: true', 'fake-outside-line'));
    // Not a link by lstat, but realpath resolves outside (a link higher up, or a junction): left out.
    const fake = {
      ...fs,
      realpathSync: (p: string) => (p.endsWith('H-hard.md') ? path.join(outside, 'H-hard.md') : fs.realpathSync(p)),
      readdirSync: () => ['B-big.md', 'D-dir.md', 'H-hard.md', 'R-ready.md'],
      lstatSync: (p: string) => (p.endsWith('H-hard.md') ? fs.lstatSync(path.join(dir, 'R-ready.md')) : fs.lstatSync(p)),
    };
    const got = B.readBriefs(dir, fake);
    expect(got.map((b: { id: string }) => b.id)).toEqual(['R']);
    expect(JSON.stringify(got)).not.toContain('fake-outside-line');
    expect(B.readBriefs(dir).map((b: { id: string }) => b.id)).toEqual(['R']);
  });
});

describe('protected', () => {
  it('the briefs folder is a protected path', () => {
    expect(QC.STANDARD.protectedPaths).toEqual(expect.arrayContaining(['docs/queue/briefs/', '.ravenseat/queue/briefs/']));
  });
});
