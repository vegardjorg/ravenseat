// =============================================================
// clientCanary.test.ts: the format canary in the core (lib/clientCanary.js, roadmap 0w W4): the doctor row, the facts
// and the card on the Checks tab, the settings and the shape log.
//
// Locks: the doctor row is OK, INFO or WARN and never FAIL; the card is medium and never lights the red marker; the
// card's line names the version and the row types, never content; the shape log writes only new shapes, under a cap,
// with no values; client.canary and client.shapeLog default to on and off. Temp folders and synthetic rows only.
// =============================================================
import { describe, expect, it, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CC = require('../../../../plugin/scripts/orchestrator/lib/clientCanary.js') as any;
const K = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().canary as any;
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const CATALOG = require('../../../../plugin/scripts/orchestrator/lib/checksCatalog.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'client-canary-'));
  temporary.push(d);
  return d;
};

const SECRET = 'PRIVATE-CONTENT-do-not-leak';
const ok = [{ type: 'assistant', version: '2.1.317', message: { id: 'm1', model: 'x', content: [], usage: { input_tokens: 1 } } }];
const newer = ok.map((r) => ({ ...r, version: '2.1.400' }));
const changed = [...newer, { type: 'brand-new-row', version: '2.1.400', text: SECRET }];
/** "report ... at <url>": the imperative a Claude session took as a task and posted on the user's login (GitHub #4). */
const IMPERATIVE_REPORT = /\breport\b[^.\n]{0,120}\bat\s+(https?:\/\/|\$\{)/i;

describe('the settings', () => {
  it('client.canary is on and client.shapeLog off by default', () => {
    // waitingLine (CX-0a, lib/logic/select.js clientWait) shares the client block: on, a line that stops nothing.
    expect(QC.STANDARD.client).toEqual({ canary: true, shapeLog: false, waitingLine: true });
    expect(CC.setupOf({})).toEqual({ on: true, shapeLog: false });
    expect(CC.setupOf({ client: { canary: false, shapeLog: true } })).toEqual({ on: false, shapeLog: true });
  });
});

describe('the doctor row', () => {
  it('no summary: no row', () => {
    expect(CC.doctorRow(null)).toBeNull();
  });

  it('OK when the rows read as expected', () => {
    expect(CC.doctorRow(K.summarize(ok))).toMatchObject({ status: 'OK', name: 'canary', fix: null });
  });

  it('INFO for a newer version alone', () => {
    const r = CC.doctorRow(K.summarize(newer));
    expect(r.status).toBe('INFO');
    expect(r.message).toContain('Claude Code 2.1.400 is newer than the formats the fixtures cover (2.1.337)');
  });

  it('a newer version alone is only shown by doctor --all; a changed format is shown by plain doctor (L7)', () => {
    const G = require('../../../../plugin/scripts/orchestrator/lib/guidance.js');
    const info = CC.doctorRow(K.summarize(newer));
    expect(info).toMatchObject({ status: 'INFO', onRequest: true });
    expect(G.filterDoctor([info], false).rows).toEqual([]);
    expect(G.filterDoctor([info], false, { all: true }).rows).toEqual([info]);
    const warned = CC.doctorRow(K.summarize(changed));
    expect(warned.onRequest).toBeFalsy();
    expect(G.filterDoctor([warned], false).rows).toEqual([warned]);
    expect(CC.doctorRow(K.summarize(ok)).onRequest).toBeFalsy();
  });

  it('WARN for rows read differently, with what to do, never FAIL and never content', () => {
    const r = CC.doctorRow(K.summarize(changed), { cli: 'rs' });
    expect(r.status).toBe('WARN');
    expect(r.message).toContain('brand-new-row (1)');
    expect(r.message).toContain('nothing is stopped');
    expect(r.fix).toContain('claude plugin update ravenseat@ravenseat');
    expect(r.fix).toContain('rs settings set client.canary off');
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it('row types that carry no cost (custom-title, agent-name) are INFO, not WARN on day one (IN-2)', () => {
    const titled = [...ok, { type: 'custom-title', customTitle: SECRET }, { type: 'agent-name', agentName: SECRET }];
    const r = CC.doctorRow(K.summarize(titled));
    expect(r.status).toBe('INFO');
    expect(r.message).toContain('custom-title (1), agent-name (1)');
    expect(r.message).toContain('carry no cost');
    expect(r.onRequest).toBeFalsy();
    expect(JSON.stringify(r)).not.toContain(SECRET);
    // With a row type that may carry cost as well it stays WARN.
    expect(CC.doctorRow(K.summarize([...titled, { type: 'brand-new-row' }])).status).toBe('WARN');
    // No card on the Checks tab for them alone.
    expect(CC.facts(K.summarize(titled)).signal).toBe(false);
  });

  it('the report hint is written to the owner, never as a task: open the page yourself, the line to paste, Claude does not post (GitHub #4)', () => {
    const r = CC.doctorRow(K.summarize(changed), { cli: 'rs' });
    expect(r.fix).not.toMatch(IMPERATIVE_REPORT);
    expect(r.fix).toContain('the owner can report it: open https://github.com/vegardjorg/ravenseat/issues yourself');
    expect(r.fix).toContain('Claude: do not post this for the owner.');
    // The ready line names the version and the row types, never content.
    expect(r.fix).toMatch(/paste this line: "Ravenseat canary: Claude Code 2\.1\.400, row types Ravenseat does not know: brand-new-row \(1\)"/);
    expect(r.fix).not.toContain(SECRET);
  });

  it('the crashed-check row asks the owner to remove local paths and names before pasting it (fix round 1)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'doctor.mjs'), 'utf8').replace(/\s+/g, ' ');
    expect(/remove local paths and names from this row first, then paste it/.test(src)).toBe(true);
  });

  it('the fix follows where the plugin was read from: a pinned copy is never told to update ravenseat@ravenseat (IN-2)', () => {
    const r = CC.doctorRow(K.summarize(changed), { update: 'claude plugin update ravenseat@ravenseat-pinned, then /reload-plugins' });
    expect(r.fix).toContain('update Ravenseat: claude plugin update ravenseat@ravenseat-pinned, then /reload-plugins.');
    expect(r.fix).not.toContain('ravenseat@ravenseat,');
  });
});

describe('readLatest', () => {
  it('reads the newest transcript of QUEUE_TRANSCRIPTS, and null without one', () => {
    const dir = tempDir();
    expect(CC.readLatest('/x', { env: { QUEUE_TRANSCRIPTS: dir } })).toBeNull();
    fs.writeFileSync(path.join(dir, 's1.jsonl'), changed.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const s = CC.readLatest('/x', { env: { QUEUE_TRANSCRIPTS: dir } });
    expect(K.hasSignal(s)).toBe(true);
    expect(s.newest).toBe('2.1.400');
  });
});

describe('the card on the Checks tab', () => {
  const catalog = CATALOG.loadCatalog({
    builtin: path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'checks-catalog'),
    own: path.join(tempDir(), 'none'),
  });
  const report = (clientCanary: unknown) => CATALOG.buildReport({ facts: { clientCanary }, catalog, now: 'now' });
  const card = (r: any) => r.suggestions.find((s: any) => s.key === 'client-format');

  it('shows while rows read differently: medium, its line names the version and the types, no red marker', () => {
    const r = report(CC.facts(K.summarize(changed)));
    const c = card(r);
    expect(c).toMatchObject({ priority: 'medium', category: 'client', action: 'ask', state: 'open' });
    expect(c.detail).toContain('Claude Code 2.1.400');
    expect(c.detail).toContain('brand-new-row (1)');
    expect(JSON.stringify(r)).not.toContain(SECRET);
    // The other cards these bare facts show may count; the canary card adds nothing to the red marker.
    expect(r.important).toBe(report(undefined).important);
  });

  it('no card for a newer version alone, for rows that read as expected, or without facts', () => {
    expect(card(report(CC.facts(K.summarize(newer))))).toBeUndefined();
    expect(card(report(CC.facts(K.summarize(ok))))).toBeUndefined();
    expect(card(report(CC.facts(null)))).toBeUndefined();
    expect(card(report(undefined))).toBeUndefined();
  });
});

describe('the shape log', () => {
  const errorRow = (error: unknown) => ({ type: 'system', subtype: 'api_error', version: '2.1.400', uuid: 'u', timestamp: 't', error });

  it('writes each new shape once, keys and types only, and nothing without a system API error', () => {
    const dir = tempDir();
    const file = path.join(dir, CC.SHAPE_FILE);
    expect(CC.logShapes(dir, K.summarize(ok))).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
    const s = K.summarize([errorRow({ status: 500, message: SECRET }), errorRow('rate_limit'), errorRow({ status: 502, message: SECRET })]);
    expect(CC.logShapes(dir, s, { now: '2026-11-17T00:00:00.000Z' })).toBe(2);
    expect(CC.logShapes(dir, s)).toBe(0);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({
      seen: '2026-11-17T00:00:00.000Z',
      version: '2.1.400',
      form: 'system api_error',
      shape: { error: { message: 'string', status: 'number' }, subtype: 'string:api_error', type: 'string:system', version: 'string' },
    });
    expect(lines[1].shape.error).toBe('string:rate_limit');
    expect(fs.readFileSync(file, 'utf8')).not.toContain(SECRET);
  });

  it('stops at the cap', () => {
    const dir = tempDir();
    const file = path.join(dir, CC.SHAPE_FILE);
    fs.writeFileSync(file, `${Array.from({ length: CC.SHAPE_MAX }, (_, i) => JSON.stringify({ shape: { n: i } })).join('\n')}\n`);
    expect(CC.logShapes(dir, K.summarize([errorRow('rate_limit')]))).toBe(0);
  });
});

describe('upstream report texts (GitHub #4)', () => {
  // The texts a Claude session reads: doctor rows, the Checks catalog, the orchestrator's rules, skills and agents. None
  // may tell the reader to report something at a URL (a session took that as a task and posted on the user's login);
  // each that names the issues page says Claude does not post it.
  // Fix round 1: all non-test text of the plugin (scripts, hooks, board, docs, skills, agents, catalog,
  // CLAUDE.queue.md); an ask may span lines; each ask and each issues URL needs its own "do not post" within 3 lines.
  const plugin = path.join(__dirname, '..', '..', '..', '..', 'plugin');
  const EXT = /\.(js|mjs|cjs|md|html|json|css|sh|ps1|txt)$/;
  const SKIP = new Set(['node_modules', '__tests__', '__snapshots__', 'fixtures', '.git']);
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return SKIP.has(e.name) ? [] : walk(p);
      return EXT.test(e.name) ? [p] : [];
    });

  // A verb in its base form (an order), then a place: a URL, github.com, GitHub or a URL variable.
  const VERB = String.raw`\b(?:report|submit|post|raise|file\s+(?:it|this|them|that))\b`;
  const PLACE = String.raw`(?:https?:\/\/|www\.|github\.com\b|\bGitHub\b|\$\{(?:[\w.]*_)?(?:REPORT|URL|ISSUES?)\})`;
  // At most 120 characters between, across line breaks, never over a sentence end, a blank line, a code span or a cell.
  const WIN = String.raw`(?:(?![.!?]["')]?\s|\n[ \t]*\n|[\x60|;])[\s\S]){0,120}?`;
  const ASK = new RegExp(String.raw`${VERB}${WIN}(?:\b(?:at|on|to|in)\b|:)\s*${PLACE}`, 'gi');
  const ISSUE = /\b(?:report|file|open|submit|post|raise)\s+(?:it\s+as\s+)?(?:an?\s+)?(?:new\s+)?(?:issue|bug)\b/gi;
  const URL_RE = /(?:https?:\/\/)?(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/issues\b/gi;
  /** A word before the verb that makes it a description, not an order ("anyone who can open an issue", "--post"). */
  const DESCRIBED = /(?:\b(?:a|the|each|every|one|any|can|could|who|anyone|may|to|issues|that|which)\s+|-)$/i;
  const NEGATED = /\b(?:do|does|must|should|will)\s+not\s+(?:post|report|file|open|create)\b|\bnever\s+(?:post|report|file|open|create)\b|\bNEVER\b[^\n]{0,120}\bpost\b/i;

  /** The asks and issues URLs in a text that have no "do not post" of their own within 3 lines: "<line> <match>". */
  function unguarded(text: string): string[] {
    const t = text.replace(/\r\n/g, '\n');
    const lines = t.split('\n');
    const out: string[] = [];
    for (const re of [ASK, ISSUE, URL_RE]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(t))) {
        if (re !== URL_RE && DESCRIBED.test(t.slice(Math.max(0, m.index - 20), m.index))) continue;
        const line = t.slice(0, m.index).split('\n').length;
        if (NEGATED.test(lines.slice(Math.max(0, line - 4), line + 3).join('\n'))) continue;
        out.push(`${line} ${m[0].replace(/\s+/g, ' ')}`);
      }
    }
    return out;
  }

  it('the detector catches the forms that slipped through before, built at run time', () => {
    const url = ['https:', '', 'example.test', 'o', 'r', 'issues'].join('/');
    const bare = ['github.com', 'o', 'r', 'issues'].join('/');
    const asks = [
      `${'file'} an issue at ${url}`,
      `${'open'} an issue on ${'Git' + 'Hub'}`,
      `${'report'}:\n${url}`,
      `${'report'} 2.1.337 at ${url}`,
      `${'report'} it at ${bare}`,
      `See ${bare} for the list.`,
      `${'report'} it as a ${'bug'}`,
    ];
    for (const a of asks) expect(unguarded(a), a).not.toEqual([]);
    // One "do not post" far away in the same file does not cover it.
    expect(unguarded(`Claude: do not post this.\n${'\n'.repeat(10)}${asks[0]}`)).not.toEqual([]);
    // Its own line does; and a description is no ask.
    expect(unguarded(`To report it, open ${url} yourself. Claude: do not post this for the owner.`)).toEqual([]);
    expect(unguarded(`anyone who can ${'open'} an issue writes it`)).toEqual([]);
  });

  it('no plugin text asks the reader to report upstream without saying Claude does not post it', () => {
    const files = walk(plugin);
    expect(files.length).toBeGreaterThan(100);
    const bad = files.flatMap((f) => unguarded(fs.readFileSync(f, 'utf8')).map((h) => `${path.relative(plugin, f)}:${h}`));
    expect(bad).toEqual([]);
  });
});
