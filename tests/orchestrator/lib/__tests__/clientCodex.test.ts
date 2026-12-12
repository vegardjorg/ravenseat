// =============================================================
// clientCodex.test.ts: the Codex adapter (lib/clients/codex/, CX-0b). The shared contract is in clientContract.test.ts.
//
// Locks: (1) it is registered, so `client: "codex"` is a known value; (2) dispatch builds `codex exec` with the
// read-only sandbox, the worktree as --cd, the report file as --output-last-message next to the mission file, and the
// prompt last; (3) the prompt is built from the descriptor: it names the track and the mission file, asks for the
// RESULT line first, and has no quote, dollar or backtick (so one quoting works in bash and PowerShell); (4) the printed
// line quotes an argument with spaces in single quotes and falls back to the argument list when one holds a single
// quote; (5) it is never started as an agent of the orchestrator (runsAsAgent false) and has no cloud capability.
// Pure: no process is started, codex is never run.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');

const fixture = () =>
  JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'clients', 'codex', 'fixtures', 'descriptor.json'), 'utf8'));

describe('the Codex adapter', () => {
  const codex = CL.clientFor('codex');

  it('is registered after the default client, and never runs as an agent of the orchestrator', () => {
    expect(CL.clientIds()).toContain('codex');
    expect(CL.clientIds()[0]).not.toBe('codex');
    expect(CL.runsAsAgent('codex')).toBe(false);
    expect(CL.runsAsAgent(undefined)).toBe(true);
    expect(codex.capabilities).toMatchObject({ sandbox: true, cloud: false, hooks: false });
  });

  it('dispatch: codex exec, read-only sandbox, the worktree, the report file, the prompt last', () => {
    const d = fixture();
    const x = codex.dispatch(d);
    expect(x.command).toBe('codex');
    expect(x.args.slice(0, 7)).toEqual([
      'exec',
      '--sandbox',
      'read-only',
      '--cd',
      '.claude/worktrees/queue-R7',
      '--output-last-message',
      '/scratch/R7/track-result.md',
    ]);
    expect(x.args).toHaveLength(8);
    expect(x.sandbox).toBe('read-only');
    expect(x.cwd).toBe('.claude/worktrees/queue-R7');
  });

  it('the report sits next to a Windows mission file with its separator, and a placeholder without one', () => {
    const d = { ...fixture(), prompt_file: 'C:\\s\\prompt-R7.md' };
    expect(codex.dispatch(d).report).toBe('C:\\s\\R7\\track-result.md');
    expect(codex.dispatch({ ...fixture(), prompt_file: null }).report).toBe('<scratch>/R7/track-result.md');
    expect(codex.dispatch({ ...fixture(), worktree: undefined }).cwd).toBe('.claude/worktrees/queue-R7');
  });

  it('the prompt names the track and the mission file, asks for the RESULT line, and quotes the same in both shells', () => {
    const d = fixture();
    const prompt: string = codex.dispatch(d).args[7];
    expect(prompt).toContain('track R7');
    expect(prompt).toContain('/scratch/prompt-R7.md');
    expect(prompt).toContain('read-only sandbox');
    expect(prompt).toMatch(/RESULT line/);
    expect(prompt).not.toMatch(/['"`$\n]/);
    // Without "result" in expects, no RESULT sentence: the prompt follows the descriptor.
    expect(codex.missionPrompt({ ...d, expects: ['report'] }, { worktree: 'w', report: 'r' })).not.toMatch(/RESULT/);
  });

  it('the printed line: single quotes around an argument with spaces, the list when a single quote is in a path', () => {
    const d = fixture();
    const line: string = codex.startLine(d);
    expect(line).toContain(
      "codex exec --sandbox read-only --cd .claude/worktrees/queue-R7 --output-last-message /scratch/R7/track-result.md 'You are track R7",
    );
    expect(line).not.toMatch(/\n/);
    const odd = codex.startLine({ ...d, worktree: "C:/it's/here" });
    expect(odd).toContain('codex with the arguments [');
    expect(codex.quoteArg('a b')).toBe("'a b'");
    expect(codex.quoteArg("it's")).toBeNull();
  });

  it('fix round 1 M1: a backslash path is quoted, so bash keeps the backslashes', () => {
    expect(codex.quoteArg('C:\\x\\y.md')).toBe("'C:\\x\\y.md'");
    const line: string = codex.startLine({ ...fixture(), prompt_file: 'C:\\s\\prompt-R7.md' });
    expect(line).toContain("--output-last-message 'C:\\s\\R7\\track-result.md'");
  });

  it('fix round 1 L1: the curly single quotes PowerShell ends a quote at are refused, and the line names the shells', () => {
    for (const q of ['\u2018', '\u2019', '\u201A', '\u201B']) expect(codex.quoteArg(`a${q}b`)).toBeNull();
    // Curly double quotes are plain text inside single quotes in both shells.
    expect(codex.quoteArg('a \u201Cb\u201D')).toBe("'a \u201Cb\u201D'");
    expect(codex.startLine(fixture())).toMatch(/\(bash or PowerShell, not cmd\)/);
    expect(codex.resumeLine(fixture())).toMatch(/\(bash or PowerShell, not cmd\)/);
  });

  it('the mission addendum fills the same placeholders as the default client, and names no AGENTS.md', () => {
    const own = codex.missionAddendum({});
    const def = CL.clientFor().missionAddendum({});
    expect(Object.keys(own.template).sort()).toEqual(Object.keys(def.template).sort());
    expect(JSON.stringify(own)).toMatch(/read-only sandbox/);
    expect(JSON.stringify(own)).not.toMatch(/AGENTS\.md|SendMessage/);
  });

  it('the common protocol made with it (make-queue-common.mjs --client codex) fills every client placeholder', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { makeQueueCommon } = require('../../../../plugin/scripts/orchestrator/missionText.js');
    const template = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'mission-template.md'), 'utf8');
    const text: string = makeQueueCommon(template, 'C:\\scratch', {}, codex.missionAddendum);
    expect(text).not.toMatch(/<CLIENT_[A-Z_]+>/);
    expect(text).toContain('as your final message (codex saves it as the report)');
    expect(text).not.toMatch(/SendMessage/);
  });
});
