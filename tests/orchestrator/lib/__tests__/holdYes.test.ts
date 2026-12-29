// =============================================================
// holdYes.test.ts: HOLD-YES-1 (FR-272). A `ravenseat edit --json` with a long task text was held as a write to the owner
// records. '\'' was read as bash reads it only when no other argument on the line held a \ or a $, so an owner line with
// \" in it (--owner-said) made the task text commands again.
//
// Pure: the finding is called with strings, and the hook's decision function runs in this process.
// =============================================================
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire(import.meta.url);
const SW = req('../../../../plugin/scripts/orchestrator/lib/approval/shellWrites.js');
const ND = req('../../../../plugin/scripts/orchestrator/lib/noDialog.js');

const repo = path.resolve('/work/repo');
const data = path.join(repo, 'scripts', '.queue');
const tmp = path.resolve('/tmp-fake');
const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
const finding = (command: string, tool: string | null = 'Bash') => SW.ownerRecordShellFinding(command, { ...where, bash: tool === 'Bash', tool });
const HELD = { decision: 'ask', rule: 'owner-record-write' };
const spent = path.join(data, 'owner-said-spent', 'x').replace(/\\/g, '/');

const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
const TASK = {
  title: "A slow check doesn't stop the job",
  own_track: 'wanted in the next version',
  mission: "Raise it (first; $LIMIT -> 25 s).\nThe test 'the job runs' (line 3; red) ran out of time.\nThe fix: raise $LIMIT, then `b` (6 s); keep the order.\n\nFailure paths\n- it's slow -> still denied (test)\n- an 'old' job => the old limit",
};
const edit = (json: string, said: string) => `ravenseat edit A-1 --json ${quote(json)} --by owner --owner-said ${said}`;
const ONE_LINE = JSON.stringify(TASK);
const PRETTY = JSON.stringify(TASK, null, 2);
// Owner lines as a double-quoted bash word: a quote, a backslash before the closing quote, a dollar sign.
const SAID = ['"Ja"', '"Ja, \\"som anbefalt\\""', '"Ja, C:\\\\"', '"Ja, $5 er greit"', '"Ja, \\$x"'];

describe('HOLD-YES-1: the text of an edit is one argument (criterion 1)', () => {
  it.each(SAID)('apostrophes, line breaks and arrows in the JSON, with --owner-said %s', (said) => {
    for (const json of [ONE_LINE, PRETTY]) expect(finding(edit(json, said))).toBeNull();
  });

  it('the push guard lets the same call past the owner record check, and holds it with a real write after it', async () => {
    const g = globalThis as Record<string, unknown>;
    const before = g.RAVENSEAT_HOOK_LIBRARY;
    g.RAVENSEAT_HOOK_LIBRARY = true;
    const hook = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const HK = req('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
    const rule = (command: string) =>
      hook.decideShell(HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: repo }), {
        k: { baseBranch: 'main', branchPrefix: 'queue/', root: repo, guards: {} },
        guardedTypes: () => new Set(), dataFolder: () => data, configFile: () => path.join(data, 'none.json'), env: {}, readEnvironment: () => null, git: () => null,
      }).rule ?? null;
    try {
      delete g.RAVENSEAT_HOOK_LIBRARY;
      const line = edit(ONE_LINE, SAID[1]);
      expect(rule(line)).not.toBe('owner-record-write');
      expect(rule(`${line}; rm ${spent}`)).toBe('owner-record-write');
    } finally {
      if (before === undefined) delete g.RAVENSEAT_HOOK_LIBRARY;
      else g.RAVENSEAT_HOOK_LIBRARY = before;
    }
  });
});

describe('HOLD-YES-1: the hold names only a way on that works (criterion 2)', () => {
  it('a held edit is not told to add --owner-said, and the way it names (the text in a file) passes', () => {
    const tail = '"$(cat x)"';
    // FRICTION-CUT-1 (point 2): a text that is only stored is not read as commands, also beside a substitution that reads. A
    // field a later gate run executes (done_when) is still read, so that edit is held.
    expect(finding(`${edit(ONE_LINE, SAID[1])} ${tail}`)).toBeNull();
    const held = finding(`${edit(JSON.stringify({ ...TASK, done_when: 'npm test' }), SAID[1])} ${tail}`);
    expect(held).toMatchObject(HELD);
    const { decision, reason } = ND.held(held.decision, held.reason, { cfg: {}, rule: held.rule, env: {} });
    expect(decision).toBe('deny');
    expect(reason).not.toContain('--owner-said');
    expect(reason).toContain('a yes in the chat does not open it');
    expect(reason).toContain('the text in a file, one command per call');
    expect(finding('ravenseat edit A-1 --file task.json')).toBeNull();
  });
});

describe('HOLD-YES-1: a write to the saved answers is still held (criterion 3)', () => {
  const WRITES = [`rm ${spent}`, `echo a > ${spent}`, `$x ${spent}`, `"$x" ${spent}`, `$(echo rm) ${spent}`, `"$(echo rm)" ${spent}`, `\`echo rm\` ${spent}`];

  it.each(WRITES)('before, after and between such texts: %s', (write) => {
    for (const said of SAID) {
      const line = edit(ONE_LINE, said);
      for (const c of [`${line}; ${write}`, `${line} && ${write}`, `${line}\n${write}`, `${line} | ${write}`, `${write}; ${line}`, `${line}; ${write}; ${line}`])
        expect(finding(c), c.slice(-120)).toMatchObject(HELD);
    }
  });

  it('a redirect or a substitution on the call itself', () => {
    for (const said of SAID) for (const tail of [` > ${spent}`, `>>"${spent}"`, ` "$(rm ${spent})"`, ` "\`rm ${spent}\`"`]) expect(finding(edit(ONE_LINE, said) + tail), said + tail).toMatchObject(HELD);
  });

  it('an even run of backslashes ends the quote, an odd run does not', () => {
    for (const c of [`echo 'a'\\''b' "c\\\\"; rm ${spent} "d"`, `echo 'a'\\''b' "c\\\\\\\\"; rm ${spent}; echo "d"`, `echo 'a'\\''b' "\\\\\\""; rm ${spent} ""`]) expect(finding(c), c).toMatchObject(HELD);
    expect(finding(`echo 'a'\\''b' "c\\"; rm ${spent.replace('owner-said-spent', 'other')} \\"d"`)).toBeNull();
  });

  it('a \\\\ before the closing quote hides no command after it, on any line bash may run', () => {
    for (const tail of ['', ' # c', ' "$(date)"']) for (const tool of ['Bash', null]) expect(finding(`echo "C:\\\\"; $x ${spent}${tail}`, tool), tail).toMatchObject(HELD);
    expect(finding('echo "C:\\\\"; ls "$(date)"')).toBeNull();
  });

  it('a double quote that can hold its own quotes, and a quote bash decodes, are judged as before', () => {
    for (const c of [`echo 'a'\\''$b; c' "\${x:-"'"}"`, `echo 'a'\\''; $b' "$(echo "'")"`, `echo 'a'\\''; $b' "$["1"]"`, `echo 'a'\\''; $b' $'\\''`]) expect(finding(c), c).toMatchObject(HELD);
  });

  it('PowerShell and an unknown tool are judged as before', () => {
    for (const tool of ['PowerShell', null]) expect(finding(edit(ONE_LINE, SAID[1]), tool)).toMatchObject(HELD);
  });

  // Fix round 1 (M1): bash fills in $1 before PowerShell sees the script, so the script is not the text on the line.
  it.each(['1', '0', '@', '*', '#', '?', '!', '-', '$'])('a PowerShell script with a dollar and %s in double quotes is not read as known text', (p) => {
    for (const c of [`powershell -c "$${p}"`, `pwsh -NoProfile -c "$${p}"`, `powershell -c "\\"$${p}\\""`, `powershell -c "\\"a $${p}\\"; Get-Date"`]) expect(finding(c), c).toMatchObject(HELD);
  });

  it('a parameter that can hold any text, in double quotes, is no known path, git command or script', () => {
    for (const c of ['rm "$1"', 'rm -rf "a/$@"', 'echo a > "$*"', 'rm "scripts/.queue/owner-said$!-spent/x"', 'cd "$1" && rm x', 'git "$1" -fdx', 'bash -c "echo $@"'])
      expect(finding(c), c).toMatchObject(HELD);
  });

  it('everyday lines with a parameter in double quotes pass', () => {
    for (const c of [
      'npm test; echo "exit $?"', 'echo "$?" > out.txt', 'echo "$# arguments"', 'echo "first: $1, all: $@"', 'bash -c "npm test; echo $?"', 'bash -c "echo $#"',
      'awk "{print $1}" a.txt > b.txt', "awk '{print $1, $NF}' a.txt", `bash -c "awk '{print $1}' a.txt"`, 'sed -i "s/a$/b/" a.txt', 'sed "$!d" a.txt', 'sed -E "s/(a)/$1/" a.txt > b.txt',
      'echo a > "/tmp-fake/log.$$"', 'powershell -c "Get-Date"', 'powershell -c "Write-Output $?"',
    ]) expect(finding(c), c).toBeNull();
  });

  it('a long line that fails at its end is read fast', () => {
    for (const line of [`echo ${'"\\\\\\"$a" '.repeat(8000)}"x`, `echo "${'\\"$'.repeat(20000)}`]) {
      const from = performance.now();
      finding(line);
      expect(performance.now() - from, line.slice(0, 40)).toBeLessThan(2000);
    }
  });
});
