// =============================================================
// batchEvidenceQuery.test.ts: AUDIT-1812C-CORE-1 (H1, audit 18.12). Batch merge (cli/merge.mjs evidenceGate and
// batchFacts) and receive's BATCH GATE DECIDES line (cli/merge/receiveRecord.mjs) asked the evidence store with the
// plain command names (trackGates(...).commands, changed null). lib/gateEvidence.js counts a path_skipped row only for
// a { cmd, paths } row and the track's changed files, so a green tip whose quick gate skipped a row for its paths read
// as 'stale' and went SOLO. The call sites now ask with receive's own query (cli/merge/evidence.mjs trackEvidenceQuery).
// Unit level: the pure batch rules on an in-memory store, a handed-in git reader, and the call sites' source text; no
// process is started.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as BM from '../../../../plugin/scripts/orchestrator/lib/batchMerge';

const CLI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../plugin/scripts/orchestrator/cli');

const tip = 'e'.repeat(40);
const setupHash = 'fake-setup-core1';
const WEB = { cmd: 'npm --prefix apps/web test', paths: ['apps/web/'] };
const rows = [{ cmd: 'npm run lint', paths: null }, WEB];
// trackGates's shape (lib/gateClass.js gatesForTask): the names and the same rows with their paths.
const pick = { commands: rows.map((r) => r.cmd), rows };
const green = {
  id: 'run-core1', time: '2026-12-18T10:00:00.000Z', writer: 'orchestrator', sha: tip, kind: 'quick', clean: true,
  setup_hash: setupHash, gates: ['npm run lint'], path_skipped: [WEB.cmd], ok: true,
};
const task = { id: 'CORE1', status: 'review', gate_check: { ok: true, tip } };
// trackChanged's git and prefix, handed in: the track changed README.md only (NUL-separated, as git -z gives it).
const io = (out: string | null) => ({ git: () => out, prefix: () => '' });

describe('H1: a green tip with a path-skipped quick gate row stays in the batch chain', () => {
  it('with receive\'s query (rows and changed) the batch reads green; the old names-only query read stale', async () => {
    const E = await import('../../../../plugin/scripts/orchestrator/cli/merge/evidence.mjs');
    const query = E.trackEvidenceQuery(pick, tip, { io: io('README.md\0') });
    expect(query.changed).toEqual(['README.md']);
    const gate = BM.tipGate(task, tip, [green], { ...query, setupHash });
    expect(gate).toBe('green');
    // The pulse's auto merge (autoOneRefusal) takes the green fact; the old query's 'stale' left the merge to a person.
    expect(BM.autoOneRefusal(task, { tip, gate })).toBeNull();
    const old = BM.tipGate(task, tip, [green], { commands: pick.commands, setupHash });
    expect(old).toBe('stale');
    expect(BM.autoOneRefusal(task, { tip, gate: old })).toMatch(/stale, not green/);
  });

  it('a changed file under the skipped row\'s paths, or an unknown diff, is never a free green', async () => {
    const E = await import('../../../../plugin/scripts/orchestrator/cli/merge/evidence.mjs');
    expect(BM.tipGate(task, tip, [green], { ...E.trackEvidenceQuery(pick, tip, { io: io('apps/web/src/a.ts\0') }), setupHash })).toBe('stale');
    expect(BM.tipGate(task, tip, [green], { ...E.trackEvidenceQuery(pick, tip, { io: io(null) }), setupHash })).toBe('stale');
  });

  it('receive\'s BATCH GATE DECIDES line (receiveWaived) agrees with the batch on a deferral and a newer path-skipped green', async () => {
    const E = await import('../../../../plugin/scripts/orchestrator/cli/merge/evidence.mjs');
    const deferral = {
      id: 'def-core1', time: '2026-12-18T09:00:00.000Z', by: 'receive', writer: 'orchestrator', sha: tip, kind: 'deferred',
      state: 'deferred', ok: null, ran: false, task: 'CORE1', gate_setup: setupHash, commands: pick.commands, reason: 'wide',
    };
    const query = { ...E.trackEvidenceQuery(pick, tip, { io: io('README.md\0') }), setupHash };
    expect(BM.receiveWaived(task, tip, [deferral], query)).toBe('deferred');
    // The newer green with the skip supersedes the deferral: the merge reuses it, no batch gate waiver is left.
    expect(BM.receiveWaived(task, tip, [deferral, green], query)).toBeNull();
  });

  it('every batch evidence call in cli/ asks with trackEvidenceQuery, never the names-only list', () => {
    const files = ['merge.mjs', ...fs.readdirSync(path.join(CLI_DIR, 'merge')).filter((f) => f.endsWith('.mjs')).map((f) => `merge/${f}`)];
    const call = /\b(?:BM|require\('\.\/lib\/batchMerge\.js'\))\.(tipGate|receiveWaived|standingDeferral)\(/g;
    const seen: string[] = [];
    for (const f of files) {
      // Comment lines are dropped, so the name in a comment never stands in for the call.
      const text = fs.readFileSync(path.join(CLI_DIR, f), 'utf8').replace(/^[ \t]*(?:\/\/|\/?\*).*$/gm, '');
      for (const m of text.matchAll(call)) {
        const at = m.index ?? 0;
        // The query is built on the call's line or the lines just above it (a `query` const in receiveRecord.mjs).
        const before = text.slice(text.lastIndexOf('\n', Math.max(0, at - 400)), at);
        const args = text.slice(at, text.indexOf(';', at));
        seen.push(`${f}:${m[1]}`);
        expect(`${before}${args}`, `${f} ${m[1]}`).toMatch(/trackEvidenceQuery\(/);
        expect(args, `${f} ${m[1]}`).not.toMatch(/\{\s*commands\s*,/);
      }
    }
    // The three H1 sites and mergeChecks's deferral read are all found (a rename would leave the check empty).
    expect(seen).toEqual(expect.arrayContaining(['merge.mjs:tipGate', 'merge/receiveRecord.mjs:receiveWaived', 'merge/mergeChecks.mjs:standingDeferral']));
    expect(seen.filter((s) => s === 'merge.mjs:tipGate')).toHaveLength(2);
  });
});
