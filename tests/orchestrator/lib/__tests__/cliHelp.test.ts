// =============================================================
// cliHelp.test.ts: `ravenseat help` in groups and "Did you mean" for a mistyped command.
//
// Why: `ravenseat help` was a 200-line wall filtered out of the comment in queue.mjs (descriptions stopped mid-sentence and
// internal scripts were listed as if users run them), and a typo printed every command on one line. The texts and the
// suggestion are pure (lib/cliHelp.js) and tested here; ravenseat.mjs and queue.mjs are run once each to see they use them.
// Since USAGE-PER-CMD the usage text is one file per command in usage/ (usage/index.js), no longer the comment in queue.mjs.
// =============================================================
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

type Group = { title: string; commands: { cmd: string; usage: string; text: string }[] };
const H = require('../../../../plugin/scripts/orchestrator/lib/cliHelp') as {
  GROUPS: Group[];
  QUEUE_COMMANDS: string[];
  ALIASES: Record<string, string>;
  INTERNAL_SCRIPTS: string[];
  shortHelp: (ravenseat?: string) => string[];
  usageBlocks: (source: string, ravenseat?: string) => { command: string; lines: string[] }[];
  fullHelp: (source: string, scripts: string[], ravenseat?: string) => string[];
  commandHelp: (source: string, command: string, ravenseat?: string) => string[] | null;
  scriptHeader: (source: string) => string[];
  editDistance: (a: string, b: string) => number;
  suggest: (word: string, candidates: string[], max?: number) => string[];
  unknownCommandMessage: (word: string, candidates: string[], ravenseat?: string) => string;
  knownCommands: (scripts?: string[]) => string[];
};

const U = require('../../../../plugin/scripts/orchestrator/usage/index.js') as {
  USAGE_DIR: string;
  renderCommand: (text: string, ravenseat?: string) => string[];
  toSource: (texts: string[]) => string;
  commands: (dir?: string) => string[];
  topics: (dir?: string) => string[];
  commandLines: (command: string, ravenseat?: string, dir?: string) => string[] | null;
  topicLines: (topic: string, ravenseat?: string, dir?: string) => string[] | null;
  usageSource: (dir?: string) => string;
  useText: (ravenseat?: string, dir?: string) => string;
};

const DIR = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const CLI = path.join(DIR, 'ravenseat.mjs');
const QUEUE_SOURCE = fs.readFileSync(path.join(DIR, 'queue.mjs'), 'utf8');
/** The usage text, one file per command (usage/<command>.txt), in the comment form lib/cliHelp.js reads. */
const SOURCE = U.usageSource();
const SCRIPTS = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith('.mjs') && !f.startsWith('hook-') && f !== 'ravenseat.mjs')
  .map((f) => f.slice(0, -'.mjs'.length));
/** The command words queue.mjs really dispatches on. */
const DISPATCHED = new Set([...QUEUE_SOURCE.matchAll(/command === '([A-Za-z-]+)'/g)].map((m) => m[1]));

describe('the command lists', () => {
  it('QUEUE_COMMANDS is exactly what queue.mjs dispatches on', () => {
    expect([...H.QUEUE_COMMANDS].sort()).toEqual([...DISPATCHED].sort());
  });

  // 15 since the owner's decision of 21.11.2026: `issues` is in the short help.
  it('every command in the short help exists (a queue command, an alias or a script), 10 to 15 in all', () => {
    const all = H.GROUPS.flatMap((g) => g.commands);
    expect(all.length).toBeGreaterThanOrEqual(10);
    expect(all.length).toBeLessThanOrEqual(15);
    expect(all.map((c) => c.cmd)).toContain('issues');
    for (const c of all) {
      const exists = DISPATCHED.has(c.cmd) || c.cmd in H.ALIASES || SCRIPTS.includes(c.cmd);
      expect(exists, c.cmd).toBe(true);
      expect(c.usage.split(' ')[0]).toBe(c.cmd);
    }
    expect(H.GROUPS.map((g) => g.title)).toEqual(['Get started', 'Daily', 'Owner', 'Orchestrator']);
  });

  it('the internal scripts exist', () => {
    for (const s of H.INTERNAL_SCRIPTS) expect(SCRIPTS, s).toContain(s);
  });
});

// USAGE-PER-CMD (review 2026-12-10, section 2.2): the 988-line usage comment in queue.mjs is one file per command.
describe('the usage files (usage/<command>.txt)', () => {
  it('every dispatched command has exactly one usage file, and every file is a dispatched command', () => {
    expect([...U.commands()].sort()).toEqual([...DISPATCHED].sort());
  });

  it('each file holds only its own command: every usage line names the file\'s command word', () => {
    for (const c of U.commands()) {
      const text = fs.readFileSync(path.join(U.USAGE_DIR, `${c}.txt`), 'utf8');
      const words = [...text.matchAll(/^node scripts\/orchestrator\/queue\.mjs (\S+)/gm)].map((m) => m[1]);
      expect(words.length, c).toBeGreaterThan(0);
      for (const w of words) expect(w, c).toBe(c);
    }
  });

  it('queue.mjs no longer carries the usage: no usage line, and the header is short', () => {
    expect(QUEUE_SOURCE).not.toMatch(/^\/\/\s+node scripts\/orchestrator\/queue\.mjs \S/m);
    const header = QUEUE_SOURCE.split('\n').findIndex((l, i) => i > 1 && /^\/\/ =+/.test(l));
    expect(header).toBeGreaterThan(0);
    expect(header).toBeLessThan(40);
  });

  it('the topics (notes for no single command) are there and never shadow a command', () => {
    expect(U.topics()).toEqual(expect.arrayContaining(['exit-codes', 'task-fields', 'load-guard']));
    for (const t of U.topics()) expect(DISPATCHED.has(t), t).toBe(false);
    expect(U.topicLines('exit-codes')![0]).toMatch(/^Exit codes: 0 ok/);
  });

  it('renderCommand indents, names ravenseat, keeps notes; toSource gives the comment form back', () => {
    const text = 'node scripts/orchestrator/queue.mjs x [--a]   (one\n     two)\nA note.\n\nnode scripts/orchestrator/queue.mjs x b\n';
    expect(U.renderCommand(text)).toEqual(['  ravenseat x [--a]   (one', '       two)', '  A note.', '', '  ravenseat x b']);
    expect(H.usageBlocks(U.toSource([text]))).toEqual([
      { command: 'x', lines: ['  ravenseat x [--a]   (one', '       two)'] },
      { command: 'x', lines: ['  ravenseat x b'] },
    ]);
  });

  it('a name that is not a plain word reads nothing (no path out of the folder)', () => {
    expect(U.commandLines('../queue')).toBeNull();
    expect(U.commandLines('nope')).toBeNull();
    expect(U.topicLines('../index')).toBeNull();
    expect(U.commands(path.join(os.tmpdir(), 'ravenseat-no-such-usage-dir'))).toEqual([]);
  });
});

describe('the help texts', () => {
  it('shortHelp has the groups, one line per command, and points to help all', () => {
    const lines = H.shortHelp();
    expect(lines).toContain('Daily:');
    expect(lines.some((l) => /^ {2}ravenseat show \[--full\]\s+\S/.test(l))).toBe(true);
    expect(lines[lines.length - 1]).toContain('ravenseat help all');
    expect(lines.length).toBeLessThan(30);
  });

  it('usageBlocks keeps the continuation lines the old filter dropped', () => {
    const fill = H.commandHelp(SOURCE, 'fill')!;
    expect(fill[0]).toMatch(/^ {2}ravenseat fill --scratchpad/);
    // The 8-space continuation lines (the old regex only took 20+ spaces) are there, up to the closing parenthesis.
    expect(fill.join('\n')).toContain('(next -> start -> trackFile');
    expect(fill[fill.length - 1].trim().endsWith(')')).toBe(true);
    expect(H.commandHelp(SOURCE, 'nope')).toBeNull();
  });

  it('a block ends at a blank comment line or prose', () => {
    const src = [
      '//   node scripts/orchestrator/queue.mjs a      (one',
      '//          two)',
      '//   Prose that is not part of it.',
      '//        indented but after prose',
      '//   node scripts/orchestrator/queue.mjs b',
      '//',
      '//        after a blank line',
    ].join('\n');
    expect(H.usageBlocks(src)).toEqual([
      { command: 'a', lines: ['  ravenseat a      (one', '         two)'] },
      { command: 'b', lines: ['  ravenseat b'] },
    ]);
  });

  it('fullHelp puts the internal scripts under their own heading only', () => {
    const lines = H.fullHelp(SOURCE, SCRIPTS);
    const scriptsLine = lines.find((l) => l.startsWith('Scripts:'))!;
    for (const s of H.INTERNAL_SCRIPTS) expect(scriptsLine).not.toContain(s);
    expect(scriptsLine).toContain('prepare-track');
    expect(lines[lines.length - 1]).toMatch(/^Internal .*make-queue-common/);
  });

  it('scriptHeader takes the comment between the first two rulers', () => {
    expect(H.scriptHeader('#!/usr/bin/env node\n// ====\n// a.mjs: does a.\n//\n//   more\n// ====\ncode')).toEqual([
      'a.mjs: does a.',
      '',
      '  more',
    ]);
  });
});

describe('suggest and the unknown-command message', () => {
  const known = H.knownCommands(SCRIPTS);

  it('editDistance counts a swap of two neighbors as one', () => {
    expect(H.editDistance('shwo', 'show')).toBe(1);
    expect(H.editDistance('show', 'show')).toBe(0);
    expect(H.editDistance('kitten', 'sitting')).toBe(3);
  });

  it('finds the close ones, best first, also by prefix and case', () => {
    expect(H.suggest('shwo', known)[0]).toBe('show');
    expect(H.suggest('borad', known)).toEqual(['board']);
    expect(H.suggest('deliv', known)).toEqual(['deliver', 'deliveries']);
    expect(H.suggest('trackfile', known)).toEqual(['trackFile']);
    expect(H.suggest('prepare', known)).toContain('prepare-track');
  });

  it('suggests nothing when nothing is close, and is strict on short words', () => {
    expect(H.suggest('xyzzy', known)).toEqual([]);
    expect(H.suggest('', known)).toEqual([]);
    // Distance 2 from many short commands, but a 2-letter word only gets distance 1 or a prefix match.
    expect(H.suggest('zz', known)).toEqual([]);
  });

  it('the message has the suggestion only when there is one', () => {
    expect(H.unknownCommandMessage('shwo', ['show', 'start'])).toBe(
      'Unknown command "shwo". Did you mean "show"? See ravenseat help.',
    );
    expect(H.unknownCommandMessage('st', ['set', 'start', 'state'])).toBe(
      'Unknown command "st". Did you mean "set", "start" or "state"? See ravenseat help.',
    );
    expect(H.unknownCommandMessage('xyzzy', known, 'node scripts/orchestrator/ravenseat.mjs')).toBe(
      'Unknown command "xyzzy". See node scripts/orchestrator/ravenseat.mjs help.',
    );
  });

  // FR-12: queue.mjs push-check answered `Did you mean "push-check"?`.
  it('never suggests the word that was typed; a ravenseat-only command is named plainly', () => {
    expect(H.suggest('push-check', known)).not.toContain('push-check');
    expect(H.unknownCommandMessage('show', ['show', 'shows'])).toBe('Unknown command "show". Did you mean "shows"? See ravenseat help.');
    const msg = (H.unknownCommandMessage as (w: string, c: string[], r?: string, o?: { scripts?: string[] }) => string)(
      'push-check', known, 'ravenseat', { scripts: SCRIPTS },
    );
    expect(msg).toBe('"push-check" is a ravenseat command: run ravenseat push-check.');
  });
});

describe('queue.mjs (spawned) with a command only ravenseat.mjs has', () => {
  it('says to run it through ravenseat, exit 1, and never "Did you mean" the same word', () => {
    const r = spawnSync(process.execPath, [path.join(DIR, 'queue.mjs'), 'push-check'], {
      encoding: 'utf8',
      env: childEnv({ QUEUE_FOLDER: path.join(os.tmpdir(), 'ravenseat-help-test-unused') }),
    });
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toMatch(/^"push-check" is a ravenseat command: run \S.* push-check\.$/);
    expect(r.stderr).not.toContain('Did you mean');
  });
});

describe('ravenseat.mjs (spawned)', () => {
  // QUEUE_FOLDER points away from any real queue; neither command reads or writes it.
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      env: childEnv({ QUEUE_FOLDER: path.join(os.tmpdir(), 'ravenseat-help-test-unused') }),
    });

  it('ravenseat help prints the short grouped list and exits 0', () => {
    const r = run('help');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Get started:');
    expect(r.stdout).toContain('Orchestrator:');
    expect(r.stdout.split('\n').length).toBeLessThan(30);
    expect(run('help', 'merge').stdout).toContain('--allow-guard');
  });

  it('help <command> prints that command\'s usage file in full, notes included; help <topic> a topic', () => {
    const r = run('help', 'resolve');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ {2}ravenseat resolve <question>/);
    expect(r.stdout).toContain('waiting_on` takes ONLY registered question ids');
    expect(r.stdout).not.toContain('ravenseat fill');
    expect(run('resolve', '--help').stdout).toBe(r.stdout);
    const t = run('help', 'exit-codes');
    expect(t.status).toBe(0);
    expect(t.stdout).toMatch(/^Exit codes: 0 ok/);
  });

  it('help all lists every command and the topics', () => {
    const r = run('help', 'all');
    expect(r.status).toBe(0);
    for (const c of ['fill', 'away', 'explain', 'run']) expect(r.stdout, c).toMatch(new RegExp(`^ {2}ravenseat ${c}\\b`, 'm'));
    expect(r.stdout).toMatch(/^Topics \(ravenseat help <topic>\): .*exit-codes/m);
  });

  it('queue.mjs without a command lists every command word, exit 0', () => {
    const r = spawnSync(process.execPath, [path.join(DIR, 'queue.mjs')], {
      encoding: 'utf8',
      env: childEnv({ QUEUE_FOLDER: path.join(os.tmpdir(), 'ravenseat-help-test-unused') }),
    });
    expect(r.status).toBe(0);
    const out = r.stdout + r.stderr;
    expect(out).toMatch(/one of: activeOnes, add, /);
    for (const c of DISPATCHED) expect(out, c).toContain(c);
  });

  it('an unknown command goes through queue.mjs: one line with the suggestion, exit 1', () => {
    const r = run('shwo');
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toMatch(/^Unknown command "shwo"\. Did you mean "show"\? See .*help\.$/);
  });
});
