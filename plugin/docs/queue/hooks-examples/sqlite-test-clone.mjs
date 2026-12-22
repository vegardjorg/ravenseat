// sqlite-test-clone: a sample user hook for worktree.created (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Copies a SQLite test database into the new worktree (its working folder), so each track tests on its own copy and
// never on the main checkout's file. Set SQLITE_TEST_DB in your environment: the database path, relative to the
// project root (for example db/test.sqlite) or absolute. A file inside the project lands at the same relative path in
// the worktree; a file outside it lands in the worktree root under its own name. A -wal or -shm file next to it is
// copied too. It never overwrites a file already in the worktree and never copies outside it. Without SQLITE_TEST_DB
// or without the file it copies nothing and exits 0 with one line; a failed copy gives exit 1 (with "required": false
// one warning on the start line). Copy while no test writes to the database. Plain Node, no imports from Ravenseat.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ENV = 'SQLITE_TEST_DB';

/**
 * Where to copy from and to, or { skip } with the reason. Nothing is copied here.
 * @returns {{ from: string, to: string } | { skip: string }}
 */
export function planFor({ value, projectRoot, worktree }) {
  const v = String(value ?? '').trim();
  if (!v) return { skip: `sqlite-test-clone: ${ENV} is not set; nothing copied` };
  const root = path.resolve(projectRoot);
  const from = path.resolve(root, v);
  const rel = path.relative(root, from);
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  const to = path.resolve(worktree, inside ? rel : path.basename(from));
  const back = path.relative(path.resolve(worktree), to);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return { skip: 'sqlite-test-clone: the target is outside the worktree; nothing copied' };
  return { from, to };
}

/**
 * The hook: reads the payload, copies the database (and its -wal, -shm), prints one JSON line.
 * @param {{ input: string, env?: object, cwd?: string, out?: (line: string) => void }} o
 * @returns {number} the exit code
 */
export function main({ input, env = process.env, cwd = process.cwd(), out = (l) => process.stdout.write(`${l}\n`) }) {
  const note = (text) => out(JSON.stringify({ note: text }));
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    note('sqlite-test-clone: stdin was not one JSON object; nothing copied');
    return 0;
  }
  const plan = planFor({ value: env?.[ENV], projectRoot: e?.projectRoot || cwd, worktree: cwd });
  if ('skip' in plan) {
    note(plan.skip);
    return 0;
  }
  const name = path.basename(plan.from);
  if (!fs.existsSync(plan.from)) {
    note(`sqlite-test-clone: ${name} does not exist; nothing copied`);
    return 0;
  }
  if (fs.existsSync(plan.to)) {
    note(`sqlite-test-clone: ${name} is already in the worktree; kept as it is`);
    return 0;
  }
  try {
    fs.mkdirSync(path.dirname(plan.to), { recursive: true });
    for (const suffix of ['', '-wal', '-shm'])
      if (suffix === '' || fs.existsSync(plan.from + suffix)) fs.copyFileSync(plan.from + suffix, plan.to + suffix, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    note(`sqlite-test-clone: the copy failed (${err?.code ?? 'error'})`);
    return 1;
  }
  note(`sqlite-test-clone: copied ${name} into the worktree`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => (process.exitCode = main({ input })));
}
