// Part of the plugin linear (index.mjs): prints the open Linear issues for the board's Issues page, no label needed
// ("A source of issues" in plugin/docs/queue/plugins.md). It only reads, in Linear and in the link files.
//
// ALL OR NOTHING: an issue that is not printed counts as closed. So whatever goes wrong ends with exit 1 and one plain line on
// stderr, never with a shorter list. What the page has no room for is still printed, by its key, so that it is counted.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENDED, ENV_KEY, ENV_TEAM, NAME, Quiet, REQUEST_MS, fromSync, isMap, readLinks, readPages, readSync, reason, syncedIssues } from './index.mjs';

const BUDGET_MS = 25_000; // Ravenseat stops the run at 30 s
const PAGE_MAX = 200; // the issues the page takes
const TEXT_MAX = 20_001; // one more than the page keeps, so that it marks a longer text as cut
const TEXTS_BYTES = 1_000_000; // all texts together: an answer over 2 MB is refused whole

// By createdAt, which never changes: with updatedAt, an issue that is edited while the pages are read moves past the cursor
// and is missed.
const Q_OPEN =
  'query($filter: IssueFilter, $after: String) { issues(filter: $filter, first: 100, after: $after, orderBy: createdAt) { nodes { id identifier title description url createdAt updatedAt creator { name } state { type } } pageInfo { hasNextPage endCursor } } }';

const cut = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/**
 * What the page gets, in Linear's order. An issue made from a task, here or by linear-sync, is a task already and is left out. A text there is no room for
 * is left out of its item, which the page treats as not read.
 */
export function itemsOf(nodes, { links, synced }) {
  const seen = new Set();
  const open = nodes
    .map((n) => (isMap(n) ? n : {}))
    .filter((n) => !ENDED.includes(n.state?.type) && !fromSync(n, synced) && !links[n.id]?.made && !(n.id && seen.has(n.id)) && seen.add(n.id));
  let room = TEXTS_BYTES;
  return open.map((n, i) => {
    // An issue moved to another team has a new key. Its task was made under the old one.
    const key = links[n.id]?.issue ?? n.identifier;
    if (i >= PAGE_MAX) return { key };
    const text = String(n.description ?? '').slice(0, TEXT_MAX);
    const size = Buffer.byteLength(JSON.stringify(text));
    const fits = size <= room;
    if (fits) room -= size;
    return { key, title: cut(n.title, 500), url: cut(n.url, 501), author: cut(n.creator?.name, 200), createdAt: n.createdAt, updatedAt: n.updatedAt, ...(fits ? { text } : {}) };
  });
}

/**
 * Prints { issues: [...] } and returns 0, or says why not on stderr and returns 1.
 * @param {{ env?: object, send?: typeof fetch, dir?: string, now?: () => number, out?: (line: string) => void,
 *   err?: (line: string) => void }} o dir: .ravenseat/hooks
 */
export async function main({
  env = process.env,
  send = fetch,
  dir = path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  now = Date.now,
  out = (l) => process.stdout.write(`${l}\n`),
  err = (l) => process.stderr.write(`${l}\n`),
} = {}) {
  const end = now() + BUDGET_MS;
  try {
    const key = String(env[ENV_KEY] ?? '').trim();
    if (!key) throw new Quiet(`${ENV_KEY} is not set, so no issue was fetched`);
    const data = readLinks(dir);
    if (!data) throw new Quiet(`${NAME}.json is damaged, so it is not known which issues are tasks already: no issue was fetched. Repair it or delete it`);
    const synced = syncedIssues(readSync(dir));
    const team = String(env[ENV_TEAM] ?? '').trim();
    const left = () => end - now();
    const ctx = { key, send, left, requestMs: () => Math.max(1, Math.min(REQUEST_MS, left())) };
    const nodes = await readPages(ctx, Q_OPEN, { state: { type: { nin: ENDED } }, ...(team ? { team: { id: { eq: team } } } : {}) });
    out(JSON.stringify({ issues: itemsOf(nodes, { links: data.links, synced }) }));
    return 0;
  } catch (e) {
    err(`${NAME}: ${reason(e)}`);
    return 1;
  }
}

// The real path: import.meta.url has it, and argv does not when the project is behind a link.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
