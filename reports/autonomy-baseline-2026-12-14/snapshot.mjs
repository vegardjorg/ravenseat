// GATE-AUTO-BASE: write a trimmed snapshot of queue.json and queue-archive.json (the fields baseline.mjs reads) for the
// done tasks in the window, so the before-number does not drift when the queue moves on.
// Usage: node snapshot.mjs <from-iso> <to-iso> <queueDir> <outDir>
import fs from 'node:fs';
import path from 'node:path';

const [FROM, TO, QDIR, OUT] = process.argv.slice(2);
for (const f of ['queue.json', 'queue-archive.json']) {
  const j = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8'));
  const all = Array.isArray(j) ? j : j.tasks ?? [];
  const tasks = all
    .filter((t) => t.status === 'done' && t.done >= FROM && t.done <= TO)
    .map((t) => ({ id: t.id, status: t.status, class: t.class, done: t.done, result: { commits: t.result?.commits ?? null } }))
    .sort((a, b) => (a.done < b.done ? -1 : 1));
  fs.writeFileSync(path.join(OUT, f), JSON.stringify({ tasks }, null, 1) + '\n');
  console.log(f, tasks.length);
}
