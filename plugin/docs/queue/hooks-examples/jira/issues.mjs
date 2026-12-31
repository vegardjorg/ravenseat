// Part of the plugin jira (index.mjs): prints the project's open Jira issues for the board's Issues page, no label needed
// ("A source of issues" in plugin/docs/queue/plugins.md). It only reads, in Jira and in the link files. Built like
// linear/issues.mjs.
//
// ALL OR NOTHING: an issue that is not printed counts as closed. So whatever goes wrong ends with exit 1 and one plain line on
// stderr, never with a shorter list. What the page has no room for is still printed, by its key, so that it is counted.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAME, Quiet, REQUEST_MS, addressOf, categoryOf, configFrom, isMap, madeBySync, mayMove, otherSite, readLinks, readPages, readSync, reason, syncedIssues, webAddress } from './index.mjs';

const BUDGET_MS = 25_000; // Ravenseat stops the run at 30 s
const PAGE_MAX = 200; // the issues the page takes
const TEXT_MAX = 20_001; // one more than the page keeps, so that it marks a longer text as cut
const TEXTS_BYTES = 1_000_000; // all texts together: an answer over 2 MB is refused whole
const DEPTH_MAX = 100; // of a document: deeper than anyone writes, and safe to walk

const cut = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/** Jira writes a time zone as +0100, which not every reader takes. */
function iso(v) {
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/** The parts of a document that end a line. Lists, tables and unknown parts are only what is in them. */
const LINES = new Set(['paragraph', 'heading', 'codeBlock', 'blockquote', 'panel', 'listItem', 'taskItem', 'decisionItem', 'tableRow', 'rule', 'caption', 'mediaSingle', 'mediaGroup', 'expand', 'nestedExpand']);

/**
 * Jira's document format as plain text, or null when it is no such document or too deep to read. Nothing is left out in
 * silence: a link shows its address, and a part without text, such as a picture, shows its type in brackets.
 */
export function textOf(doc) {
  if (doc === null || doc === undefined) return '';
  if (typeof doc === 'string') return doc;
  if (!isMap(doc)) return null;
  let isTooDeep = false;
  const walk = (n, depth) => {
    if (!isMap(n)) return '';
    if (depth > DEPTH_MAX) {
      isTooDeep = true;
      return '';
    }
    const attrs = isMap(n.attrs) ? n.attrs : {};
    if (n.type === 'text') {
      const href = (Array.isArray(n.marks) ? n.marks : []).find((m) => m?.type === 'link')?.attrs?.href;
      return `${n.text ?? ''}${href && href !== n.text ? ` (${href})` : ''}`;
    }
    if (n.type === 'hardBreak') return '\n';
    const isLine = LINES.has(n.type);
    if (!Array.isArray(n.content)) {
      if (isLine || n.type === 'doc') return '\n';
      return [attrs.text, attrs.url, attrs.shortName, attrs.title].find((v) => typeof v === 'string' && v) ?? `[${String(n.type ?? 'unknown').slice(0, 30)}]`;
    }
    const parts = n.content.map((c) => walk(c, depth + 1));
    if (n.type === 'tableRow') return `${parts.map((p) => p.trim()).join(' | ')}\n`;
    const inner = `${typeof attrs.title === 'string' && attrs.title ? `${attrs.title}\n` : ''}${parts.join('')}`;
    if (!isLine) return inner;
    return `${/^(list|task|decision)Item$/.test(n.type) ? '- ' : ''}${inner.trimEnd()}\n`;
  };
  const text = walk(doc, 0).trim();
  return isTooDeep ? null : text;
}

/**
 * What the page gets, in Jira's order. An issue made from a task, here or by jira-sync, is a task already and is left out. A text that could not be read, or
 * that there is no room for, is left out of its item, which the page treats as not read. web: webAddress.
 */
export function itemsOf(nodes, { links, synced, web }) {
  const seen = new Set();
  const open = nodes
    .map((n) => (isMap(n) ? n : {}))
    .filter((n) => categoryOf(n.fields?.status) !== 'done' && !synced.has(n.key) && !madeBySync(n) && !(links[n.id] ?? links[n.key])?.made && !(n.id && seen.has(n.id)) && seen.add(n.id));
  let room = TEXTS_BYTES;
  return open.map((n, i) => {
    // An issue moved here from another project has a new key. Its task was made under the old one.
    const key = links[n.id]?.issue ?? n.key;
    if (i >= PAGE_MAX) return { key };
    const f = n.fields ?? {};
    const text = textOf(f.description)?.slice(0, TEXT_MAX) ?? null;
    const size = text === null ? 0 : Buffer.byteLength(JSON.stringify(text));
    const fits = text !== null && size <= room;
    if (fits) room -= size;
    return { key, title: cut(f.summary, 500), url: addressOf(n.key, web) ?? undefined, author: cut(f.reporter?.displayName, 200), createdAt: iso(f.created), updatedAt: iso(f.updated), ...(fits ? { text } : {}) };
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
    const cfg = configFrom(env);
    if ('skip' in cfg) throw new Quiet(cfg.skip);
    // Never written back: a look may have the file at the same time. It also says if Jira refused this login within the hour.
    const data = readLinks(dir);
    if (!data) throw new Quiet(`${NAME}.json is damaged, so it is not known which issues are tasks already: no issue was fetched. Repair it or delete it`);
    const other = otherSite(data, cfg);
    if (other) throw new Quiet(other);
    const synced = syncedIssues(readSync(dir));
    const left = () => end - now();
    const ctx = { cfg, data, send, now, left, requestMs: () => Math.max(1, Math.min(REQUEST_MS, left())) };
    await mayMove(ctx); // throws when the account may not see the project
    const web = await webAddress(ctx);
    // By the time it was made, which never changes: an issue that is edited while the pages are read is not missed.
    const nodes = await readPages(ctx, `project = "${cfg.project}" AND statusCategory != Done ORDER BY created DESC`, 'summary,description,status,labels,reporter,created,updated');
    out(JSON.stringify({ issues: itemsOf(nodes, { links: data.links, synced, web }) }));
    return 0;
  } catch (e) {
    err(`${NAME}: ${reason(e)}`);
    return 1;
  }
}

// The real path: import.meta.url has it, and argv does not when the project is behind a link.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
