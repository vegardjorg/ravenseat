// =============================================================
// cliHelp.test.ts: TOKEN-7, a guessed command that is no command gets an intent hint (the exact command for a read,
// the real choices for something that could stop or change work) instead of the nearest spelling. Pure logic, no process.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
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

const U = require('../../../../plugin/scripts/orchestrator/lib/cliHelp') as {
  gatesUsageHint: (args: string[], r?: string) => string;
};

describe('TOKEN-7 usage errors name the right form in one line', () => {
  it('gates with no mode lists the modes, --precheck first', () => {
    const m = U.gatesUsageHint([], 'ravenseat');
    expect(m).toBe("gates: give one mode: ravenseat gates --precheck (a track's cheap checks), --quick, --full, --delta or --health.");
  });

  it('gates with two modes says to give one', () => {
    expect(U.gatesUsageHint(['--quick', '--precheck'])).toBe('gates: --quick and --precheck are 2 modes; give one, for example ravenseat gates --quick.');
  });

  it('a bare task id goes after --in, with the mode that was given', () => {
    expect(U.gatesUsageHint(['KS-1'])).toBe('gates: "KS-1" is no flag; a task goes after --in: ravenseat gates --precheck --in KS-1.');
    expect(U.gatesUsageHint(['KS-1', '--log', 'x.log'], 'rs')).toContain('rs gates --precheck --in KS-1');
  });

  it('a flag value is no stray word', () => {
    expect(U.gatesUsageHint(['--log', 'x.log'])).toMatch(/^gates: give one mode/);
  });
});

const P = require('../../../../plugin/scripts/orchestrator/lib/cliHelp') as {
  shortHelp: (r?: string, o?: { lite?: boolean; plugins?: object[] }) => string[];
  fullHelp: (source: string, scripts: string[], r?: string, o?: { plugins?: object[] }) => string[];
};

describe('PLUGIN-CMD-1 the help lists the plugin commands under Plugins', () => {
  const plugins = [{ name: 'my-stats', commands: [{ name: 'report', help: 'Prints the numbers' }, { name: 'reset', help: '' }] }];

  it('in the short help (also in lite mode) and in help all', () => {
    for (const lines of [P.shortHelp('ravenseat', { plugins }), P.shortHelp('ravenseat', { lite: true, plugins }), P.fullHelp('', [], 'ravenseat', { plugins })]) {
      const at = lines.indexOf('Plugins:');
      expect(at).toBeGreaterThan(0);
      expect(lines[at + 1]).toMatch(/^ {2}ravenseat my-stats report +Prints the numbers$/);
      expect(lines[at + 2]).toBe('  ravenseat my-stats reset');
    }
  });

  it('no plugin commands: no Plugins heading', () => {
    for (const lines of [P.shortHelp(), P.fullHelp('', [])]) expect(lines).not.toContain('Plugins:');
  });
});

// What `ravenseat prepush --help` prints. That it starts nothing is in __tests__/queueDispatch.test.ts (a real process).
describe('the help text of a script is its header', () => {
  const S = require('../../../../plugin/scripts/orchestrator/lib/cliHelp') as { ALIASES: Record<string, string>; scriptHeader: (s: string) => string[] };
  const dir = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator');
  it.each(['prepush', 'takeover'])('%s: how to use it, with no comment marks and no code', (word) => {
    const lines = S.scriptHeader(fs.readFileSync(path.join(dir, `${S.ALIASES[word] ?? word}.mjs`), 'utf8'));
    expect(lines.length).toBeGreaterThan(2);
    expect(lines[0]).toContain(`${S.ALIASES[word] ?? word}.mjs`);
    expect(lines.join('\n')).not.toMatch(/^(?:#!|import |\/\/)/m);
  });
});
