// =============================================================
// batchByFile.test.ts: `ravenseat batch pack --by-file` (BATCH-BYFILE, load review 10.12 section 10.4).
//
// Each task costs a gate cycle, a review and about $8 whatever its size. Small waiting tasks and review rests were
// packed by project and class (and rests by the task they came from); --by-file packs them by the hot file they share,
// one track per file group, and says how many gate cycles that saves. Runs queue.mjs against a copy of the queue in a
// temporary folder (QUEUE_FOLDER), never the real one.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

type Task = Record<string, unknown> & { id: string; status: string };

function up(id: string, field: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    domain: 'client',
    class: 'K',
    status: 'waiting',
    mission: `Do ${id}.`,
    value: 5,
    content_min: 20,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    project: 'ui',
    ...field,
  };
}
const rest = (id: string, files: string[], field: Partial<Task> = {}) =>
  up(id, {
    title: `Review rest from ${id.split('-R')[0]}: 2 deferred finding(s)`,
    labels: ['review-rest'],
    content_min: 30,
    owned_files: files,
    ...field,
  });

const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
let folder: string;

/** The environment a child gets: none of the caller's GIT_*, QUEUE_* or RAVENSEAT_* settings, plus `extra` (HE-1). */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

function run(args: string[]): { code: number; out: string; error: string } {
  try {
    const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
      env: cleanEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out, error: '' };
  } catch (e) {
    const x = e as { status: number; stdout: string; stderr: string };
    return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
  }
}
const readQueue = () => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] };
const writeQueue = (tasks: Task[]) =>
  writeFileSync(
    join(folder, 'queue.json'),
    JSON.stringify({ projects: { ui: { title: 'Calendar', prefixes: ['VA-'] } }, next_migr: 1, tasks }),
  );
const byId = (id: string) => readQueue().tasks.find((o) => o.id === id)!;

describe('batch pack --by-file', () => {
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-byfile-'));
    writeQueue([
      // Three rests from three origins on the same hot file: one track instead of three.
      rest('VA-1-R1', ['src/gates.mjs']),
      rest('VA-2-R1', ['src/gates.mjs', 'src/a.js']),
      rest('VA-3-R1', ['src/gates.mjs']),
      // A small batched task and a small follow-up on another file: one track.
      up('VA-4b', { owned_files: ['src/template.md'] }),
      up('VA-5', { owned_files: ['src/template.md'], batched: true }),
      // Alone on its file: stays as it is.
      rest('VA-6-R1', ['src/lonely.js']),
      // Not small, not batched, not a rest: never swept in, even on the hot file.
      up('VA-7', { content_min: 100, owned_files: ['src/gates.mjs'] }),
      // A migration and D+ never ride along.
      up('VA-8', { migr_tens: 1, owned_files: ['src/gates.mjs'] }),
      up('VA-9', { class: 'D+', owned_files: ['src/gates.mjs'] }),
      // Another class on the same file is its own group (K and D are never packed together).
      up('VA-10', { class: 'D', owned_files: ['src/template.md'] }),
      // Running work is never touched.
      rest('VA-11-R1', ['src/gates.mjs'], { status: 'running' }),
    ]);
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('proposes one track per hot file group, with the gate cycles saved, and changes nothing', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const r = run(['batch', 'pack', '--by-file']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/src\/gates\.mjs.*VA-1-R1 VA-2-R1 VA-3-R1/);
    expect(r.out).toMatch(/src\/template\.md.*VA-4b VA-5/);
    expect(r.out).not.toMatch(/VA-6-R1|VA-7|VA-8|VA-9|VA-10|VA-11/);
    // 5 tasks into 2 tracks: 3 gate cycles saved; 3 of them are review rests from 3 origins.
    expect(r.out).toMatch(/BY_FILE: 5 task\(s\) into 2 track\(s\), 3 gate cycle\(s\) saved/);
    expect(r.out).toMatch(/review rests: 3 of 4 waiting/);
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
  });

  it('--execute packs each group into one track and cancels the parts', () => {
    const r = run(['batch', 'pack', '--by-file', '--execute']);
    expect(r.code, r.error).toBe(0);
    const packed = readQueue().tasks.filter((o) => Array.isArray(o.merged_from));
    expect(packed.map((o) => (o.merged_from as string[]).join(' ')).sort()).toEqual([
      'VA-1-R1 VA-2-R1 VA-3-R1',
      'VA-4b VA-5',
    ]);
    for (const p of packed) {
      expect(p.status).toBe('waiting');
      expect(existsSync(join(folder, 'mission', `${p.id}.md`))).toBe(true);
    }
    for (const id of ['VA-1-R1', 'VA-2-R1', 'VA-3-R1', 'VA-4b', 'VA-5']) expect(byId(id).status).toBe('cancelled');
    for (const id of ['VA-6-R1', 'VA-7', 'VA-8', 'VA-10']) expect(byId(id).status).toBe('waiting');
  });

  it('splits a hot file group at the upper target and at 7 owned files', () => {
    const files = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.js`);
    writeQueue([
      rest('VA-1-R1', ['src/hot.js', ...files(3)], { content_min: 50 }),
      rest('VA-2-R1', ['src/hot.js'], { content_min: 50 }),
      rest('VA-3-R1', ['src/hot.js', 'src/x.js', 'src/y.js', 'src/z.js'], { content_min: 10 }),
      rest('VA-4-R1', ['src/hot.js'], { content_min: 10 }),
    ]);
    const r = run(['batch', 'pack', '--by-file']);
    expect(r.code, r.error).toBe(0);
    // VA-1+VA-2 = 100 min, 4 files; VA-3 would make 8 files, VA-4 fits after it in a second package.
    expect(r.out).toMatch(/VA-1-R1 VA-2-R1 VA-4-R1/);
    expect(r.out).toMatch(/3 task\(s\) into 1 track\(s\), 2 gate cycle\(s\) saved/);
  });

  it('says so when no two tasks share a file', () => {
    writeQueue([rest('VA-1-R1', ['src/a.js']), rest('VA-2-R1', ['src/b.js'])]);
    const r = run(['batch', 'pack', '--by-file', '--execute']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/No two small tasks or review rests share an owned file/);
  });
});
