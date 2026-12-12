// =============================================================
// guardNextLine.test.ts: GUARD-MSG-1 acceptance 1. Every deny reason for queue-command, unread-queue, unread-command
// and the shell state-file deny ends with exactly one line `Next: <the allowed one-line form>`, so an agent does not
// try the same denied command again (the repeated denials in scripts/.queue/times.jsonl).
// The logic: lib/pushGuard.js (withNext), lib/controlFiles.js (SHELL_WAY_OUT, also the tail of hook-push-guard.mjs's
// state-file deny).
// =============================================================
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
const CF = require('../../../../plugin/scripts/orchestrator/lib/controlFiles.js');

const R = 'raven' + 'seat';
const STD = { baseBranch: 'main', migrations: {}, deployCommands: [], knownPackage: () => true };
const TRACK = { agentType: 'track', branch: 'queue/A', branchPrefix: 'queue/', tool: 'Bash', trackTaskIds: () => [] };
const RELAXED = { ...TRACK, agentGuard: { queueRules: false } };
const verdict = (c: string, ctx: object = TRACK) => PG.assess(c, { ...STD, ...ctx });

/** The reason's last line is the only Next: line, and it is one line. */
function endsWithNext(reason: string | undefined, label: string) {
  expect(reason, label).toBeTruthy();
  const lines = String(reason).split('\n');
  expect(lines.at(-1), label).toMatch(/^Next: \S.*\S$/);
  expect(String(reason).match(/Next:/g)?.length, label).toBe(1);
}

describe('GUARD-MSG-1: one Next: line per deny reason', () => {
  it('queue-command: every refusal of a queue call names the allowed form', () => {
    const cases = [
      `${R} merge A`, // not for agents
      `${R} show A --allow-guard`, // override flag
      `${R} finding x --by owner`, // acting as the owner
      `${R} settings set guards.unreadCommand off`, // read-only form only
      `${R} plan set A x`, // read-only subcommands only
      `${R} add --approved --file t.json`, // --approved
      `${R} edit B --add-files a.js`, // another task's id
      `${R} edit A --add-files src/`, // not the track form
      `${R} se\\ttings set x y`, // escaped command name
      `${R} show --for\\ce`, // escaped flag
    ];
    for (const c of cases) {
      const v = verdict(c);
      expect(`${v?.decision} ${v?.rule}`, c).toBe('deny queue-command');
      endsWithNext(v?.reason, c);
    }
  });
  it('queue-command: ravenseat add off a track branch, or after a cd', () => {
    for (const [c, ctx] of [
      [`${R} add --file t.json`, { ...TRACK, branch: 'main' }],
      [`cd x && ${R} add --file t.json`, TRACK],
    ] as [string, object][]) {
      const v = verdict(c, ctx);
      expect(`${v?.decision} ${v?.rule}`, c).toBe('deny queue-command');
      endsWithNext(v?.reason, c);
    }
  });
  it('queue-command: queueRules off still names the way for a config writer', () => {
    const v = verdict(`${R} settings set x y`, RELAXED);
    expect(`${v?.decision} ${v?.rule}`).toBe('deny queue-command');
    endsWithNext(v?.reason, 'relaxed');
  });
  it('queue-command: a call the shell evaluates names the plain form', () => {
    const v = verdict(`${R} settings $(echo set) x y`);
    expect(v?.decision).toBe('deny');
    const hit = String(v?.reason);
    endsWithNext(hit.split(' Also: ')[0], 'hidden');
  });
  it('unread-queue names the plain call', () => {
    const v = verdict(`$P x; ${R} show`);
    expect(`${v?.decision} ${v?.rule}`).toBe('deny unread-queue');
    endsWithNext(v?.reason, 'unread-queue');
    expect(String(v?.reason).split('\n').at(-1)).toContain(`\`${R} `);
  });
  it('unread-command names the program by name', () => {
    const v = verdict('$x$y $p$q origin b');
    expect(`${v?.decision} ${v?.rule}`).toBe('deny unread-command');
    endsWithNext(v?.reason, 'unread-command');
  });
  it('the shell state-file and control-file tail (SHELL_WAY_OUT) ends with one Next: line', () => {
    endsWithNext(CF.SHELL_WAY_OUT, 'SHELL_WAY_OUT');
  });
  it('an allowed call gets no reason at all', () => {
    expect(verdict(`${R} show A`)).toBeNull();
  });
});
