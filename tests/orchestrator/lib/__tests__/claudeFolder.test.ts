// =============================================================
// claudeFolder.test.ts: Ravenseat finds Claude Code's folder where Claude Code keeps it (GitHub issue #6).
//
// With CLAUDE_CONFIG_DIR set, Claude Code writes its transcripts to <CLAUDE_CONFIG_DIR>/projects/<slug>, not to
// ~/.claude/projects. Before the fix the transcript readers looked only in ~/.claude, so they found no agent: the board
// showed "reviews 0/n", the review gate could stop a merge on that count, and show flagged live tracks STARTED WITHOUT
// AGENT. Here a fake agent transcript sits in a temporary CLAUDE_CONFIG_DIR (the home folder is empty) and every
// reader must find it: transcriptsDir, cli/events.mjs and cli/tracks.mjs (the agent check behind STARTED WITHOUT AGENT
// and the agent count per session), and lib/trackActivity.js (the reader behind the board's review count).
// No real transcripts: every file is a one-line stand-in in a temporary folder.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const F = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/folder.js');
const T = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/transcript.js');
const FP = require('../../../../plugin/scripts/orchestrator/lib/claudeFingerprint.js');

const temps: string[] = [];
const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-cfolder-'));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** Runs an ESM snippet in a child with an empty home and only the given Claude folder variables. */
function child(code: string, home: string, extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, ...extra };
  delete env.QUEUE_TRANSCRIPTS;
  for (const k of ['CLAUDE_CONFIG_DIR', 'RAVENSEAT_CLAUDE_DIR']) if (!(k in extra)) delete env[k];
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, cwd: ORCH });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout.trim().split('\n').pop() as string);
}
const url = (rel: string) => pathToFileURL(path.join(ORCH, rel)).href;

describe('the Claude folder (issue #6)', () => {
  it('claudeDir is RAVENSEAT_CLAUDE_DIR, then CLAUDE_CONFIG_DIR, then <home>/.claude; the fingerprint re-exports it', () => {
    expect(F.claudeDir({ RAVENSEAT_CLAUDE_DIR: '/a', CLAUDE_CONFIG_DIR: '/b' }, '/h')).toBe('/a');
    expect(F.claudeDir({ CLAUDE_CONFIG_DIR: '/b' }, '/h')).toBe('/b');
    expect(F.claudeDir({ CLAUDE_CONFIG_DIR: '' }, '/h')).toBe(path.join('/h', '.claude'));
    expect(F.claudeDir({}, '/h')).toBe(path.join('/h', '.claude'));
    expect(FP.claudeDir).toBe(F.claudeDir);
  });

  it('claudeDirs lists the active folder and <home>/.claude once each', () => {
    expect(F.claudeDirs({}, '/h')).toEqual([path.join('/h', '.claude')]);
    expect(F.claudeDirs({ CLAUDE_CONFIG_DIR: '/cfg' }, '/h')).toEqual(['/cfg', path.join('/h', '.claude')]);
    expect(F.claudeDirs({ CLAUDE_CONFIG_DIR: path.join('/h', '.claude') }, '/h')).toEqual([path.join('/h', '.claude')]);
  });

  it('transcriptsDir follows CLAUDE_CONFIG_DIR; QUEUE_TRANSCRIPTS still wins (also empty)', () => {
    expect(T.transcriptsDir('/srv/r', { env: { CLAUDE_CONFIG_DIR: '/cfg' }, home: '/h' })).toBe(
      path.join('/cfg', 'projects', '-srv-r'),
    );
    expect(T.transcriptsDir('/srv/r', { env: { RAVENSEAT_CLAUDE_DIR: '/rs', CLAUDE_CONFIG_DIR: '/cfg' }, home: '/h' })).toBe(
      path.join('/rs', 'projects', '-srv-r'),
    );
    expect(T.transcriptsDir('/srv/r', { env: { CLAUDE_CONFIG_DIR: '/cfg', QUEUE_TRANSCRIPTS: '/x' }, home: '/h' })).toBe('/x');
    expect(T.transcriptsDir('/srv/r', { env: { CLAUDE_CONFIG_DIR: '/cfg', QUEUE_TRANSCRIPTS: '' }, home: '/h' })).toBe('');
  });

  it('with CLAUDE_CONFIG_DIR set, events, tracks and trackActivity find the agent there (not in the empty home)', () => {
    const home = temp();
    const cfg = temp();
    const code = `
      const c = await import(${JSON.stringify(url('cli/context.mjs'))});
      const e = await import(${JSON.stringify(url('cli/events.mjs'))});
      const t = await import(${JSON.stringify(url('cli/tracks.mjs'))});
      const { createRequire } = await import('node:module');
      const req = createRequire(${JSON.stringify(path.join(ORCH, 'x.js'))});
      const ACT = req('./lib/trackActivity.js');
      const path = await import('node:path');
      const fs = await import('node:fs');
      const slug = c.MAIN_TREE.replace(/[^A-Za-z0-9]/g, '-');
      const dir = path.join(${JSON.stringify(cfg)}, 'projects', slug, 'sx', 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'agent-q9.jsonl'), '{}\\n');
      const root = ACT.transcriptsRoot(c.MAIN_TREE);
      console.log(JSON.stringify({
        events: e.TRANSCRIPTS,
        expected: path.join(${JSON.stringify(cfg)}, 'projects', slug),
        found: t.findTranscript('q9'),
        file: path.join(dir, 'agent-q9.jsonl'),
        agents: [...(e.agentsBySession(['sx']).get('sx'))],
        review: ACT.findTranscript(root, 'q9'),
      }));`;
    const r = child(code, home, { CLAUDE_CONFIG_DIR: cfg });
    expect(r.events).toBe(r.expected);
    expect(r.found).toBe(r.file);
    expect(r.agents).toEqual(['q9']);
    expect(r.review).toBe(r.file);
  });
});
