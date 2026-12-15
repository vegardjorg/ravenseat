// =============================================================
// cliHelp.test.ts: TOKEN-7, a guessed command that is no command gets an intent hint (the exact command for a read,
// the real choices for something that could stop or change work) instead of the nearest spelling. Pure logic, no process.
// =============================================================
import { describe, expect, it } from 'vitest';

const H = require('../../../../plugin/scripts/orchestrator/lib/cliHelp') as {
  INTENTS: Record<string, { kind: string }>;
  QUEUE_COMMANDS: string[];
  unknownCommandMessage: (w: string, c: string[], r?: string, o?: { scripts?: string[] }) => string;
  knownCommands: (s?: string[]) => string[];
};

const msg = (w: string) => H.unknownCommandMessage(w, H.knownCommands([]), 'ravenseat');

describe('intent hints for guessed commands', () => {
  it('"runs" names the command that lists the runs, not run or rank', () => {
    const m = msg('runs');
    expect(m).toContain('ravenseat status --runs');
    expect(m).not.toContain('Did you mean');
  });

  it('read intents name the exact command', () => {
    expect(msg('gate-queue')).toContain('ravenseat status --gates');
    expect(msg('version')).toContain('ravenseat --version');
    expect(msg('config')).toContain('ravenseat settings');
    expect(msg('find')).toContain('ravenseat catalog find');
  });

  it('"stop" explains pause, drain and resume and runs nothing', () => {
    const m = msg('stop');
    expect(m).toContain('pause --drain');
    expect(m).toContain('ravenseat resume');
    expect(m).toContain('run stop <run-id>');
    expect(m).toContain('Nothing was changed');
  });

  it('state-changing intents list the choices', () => {
    expect(msg('hold')).toContain('ravenseat park <id>');
    expect(msg('cleanup')).toContain('ravenseat tidy');
    expect(msg('review')).toContain('ravenseat review-item <id>');
  });

  it('every command an intent names exists', () => {
    for (const w of Object.keys(H.INTENTS)) expect(H.QUEUE_COMMANDS, w).not.toContain(w);
    for (const c of ['park', 'tidy', 'review-item', 'xreview', 'cancel', 'catalog', 'settings', 'status', 'pause', 'resume', 'continue', 'gate'])
      expect(H.QUEUE_COMMANDS, c).toContain(c);
  });

  it('other words keep the nearest spelling, and object prototype names are no intents', () => {
    expect(msg('shwo')).toContain('Did you mean "show"');
    expect(msg('constructor')).toMatch(/^Unknown command "constructor"\./);
  });
});
