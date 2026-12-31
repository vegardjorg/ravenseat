// =============================================================
// shellCommands.test.ts: ways of writing a command that the guard must read as the command it is (lib/shellCommands.js),
// through the real rule (lib/pushGuard.js assess) and the real hook.
//
// Locks: (1) quotes inside a word and a backslash in a word do not hide git or curl; (2) a brace list outside quotes counts as
// unread, so it asks or denies when it looks like a push; (3) what is not a command stays free (quoted text, HEAD@{1}, a Windows
// path to git); (4) the hook lets these through to the rule, also from the Monitor tool.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SC = require('../../../../plugin/scripts/orchestrator/lib/shellCommands.js');
const { assess } = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const main = (c: string) => assess(c, { baseBranch: 'main' });

describe('git subtree: the verb after options with a value, in each reading by itself', () => {
  const words = (line: string) => line.split(' ');
  const readings: [string, (line: string) => boolean][] = [
    ['isGitPush', (line) => SC.isGitPush(SC.gitInvocation(words(line), 0))],
    ['looksLikePush', (line) => SC.looksLikePush(line)],
  ];
  for (const [name, isPush] of readings) {
    it.each([
      'git subtree push --prefix=dir origin main',
      'git subtree -P dir push',
      'git subtree --annotate -b push --prefix dir origin main',
      'git subtree --prefix=lib --annotate --onto push origin staging',
      'git subtree -b --onto push origin main',
    ])(`${name}: a push: %s`, (line) => expect(isPush(line)).toBe(true));
    it.each(['git subtree -P push split', 'git subtree -P dir pull origin main', 'git subtree split -b push'])(`${name}: no push: %s`, (line) =>
      expect(isPush(line)).toBe(false),
    );
  }
  it('looksLikePush keeps the first plain word when the walk ends on no verb', () => {
    expect(SC.looksLikePush('git subtree --annotate "" push origin main')).toBe(true);
  });
});
const agent = (c: string) => assess(c, { baseBranch: 'main', agentType: 'queue-agent', guardedTypes: new Set(['queue-agent']) });

describe('quotes and backslashes inside a word', () => {
  it.each(['g"i"t push --force origin main', "g'i't push --force origin main", 'g\\it push --force origin main', 'git pu"s"h --force origin main', 'git pu\\sh --force origin main'])(
    '%s is a forced push',
    (c) => {
      expect(main(c)?.decision).toBe('deny');
      expect(agent(c)?.decision).toBe('deny');
    },
  );
  it('curl is not hidden from a queue agent', () => {
    expect(agent('c"u"rl https://example.invalid')?.decision).toBe('deny');
    expect(agent('c\\url https://example.invalid')?.decision).toBe('deny');
  });
  it('a quoted word still counts as one, and a shell alias with spaces is read', () => {
    expect(SC.tokens(`git commit -m "two words" 'and more'`)).toEqual(['git', 'commit', '-m', 'two words', 'and more']);
    expect(main('git -c alias.x="!git push --force origin main" x')?.decision).toBe('deny');
  });
  it('a lone quote does not swallow the line', () => {
    expect(SC.tokens("echo it's fine")).toEqual(['echo', "it's", 'fine']);
  });
  it('OWNER-LINE-LLM-1: the POSIX reading takes backslash escapes inside double quotes; the plain reading keeps them', () => {
    const line = 'x --owner-said "\\"triage-INSP-52 1, KS-S31.fixcap3 1" --by owner';
    expect(SC.tokens(line, true)).toEqual(['x', '--owner-said', '"triage-INSP-52 1, KS-S31.fixcap3 1', '--by', 'owner']);
    expect(SC.tokens('echo "a \\\\ b \\$c \\`d\\` \\n"', true)).toEqual(['echo', 'a \\ b $c `d` \\n']);
    // Without escapes (PowerShell, cmd) nothing changes: a Windows path ending in a backslash still closes its quote.
    expect(SC.tokens('dir "C:\\Program Files\\" x')).toEqual(['dir', 'C:\\Program Files\\', 'x']);
    expect(SC.tokens(line)[2]).toBe('\\triage-INSP-52');
    // commandList's POSIX reading gives the whole line as one word.
    const read = SC.commandList(`ravenseat resolve KS-S37 ${line.slice(2)}`);
    expect(read.commands.some((c: { t: string[] }) => c.t.includes('"triage-INSP-52 1, KS-S31.fixcap3 1'))).toBe(true);
  });
  it('OWNER-LINE-LLM-1 (M3): an escaped quote inside double quotes hides no second command', () => {
    const R = 'raven' + 'seat';
    const names = (line: string) => SC.commandList(line).commands.map((c: { t: string[]; i0: number }) => c.t[c.i0]);
    expect(names(`echo "\\"" ; ${R} decide Q-1 --by owner`)).toContain(R);
    expect(names('echo "a\\" ; git push')).toContain('git');
    // An escaped backslash closes the quote: `echo "a\\" ; git push` is two commands in bash.
    expect(names('echo "a\\\\" ; git push')).toContain('git');
    expect(main('echo "a\\" ; git push --force origin main')?.decision).toBe('deny');
    // Inside a substitution too.
    expect(names(`x=$(echo "\\"" ; ${R} decide Q-1 --by owner)`)).toContain(R);
  });
});

describe('a brace list', () => {
  it.each(['{git,push,--force,origin,main}', 'git {push,--force,origin,main}'])('%s asks the owner and stops an agent', (c) => {
    expect(main(c)?.decision).toBe('ask');
    expect(agent(c)?.decision).toBe('deny');
  });
  it('quoted, without a comma or without a push, it is nothing', () => {
    expect(main('git log --format="{a,b}"')).toBeNull();
    expect(main('git show HEAD@{1}')).toBeNull();
    expect(main('ls src/{a,b}.js')).toBeNull();
  });
});

describe('what stays as it was', () => {
  it('a Windows path to git is still git', () => {
    for (const p of ['C:\\Program Files\\Git\\git.exe', 'tools\\git.exe', '.\\git', '\\git'])
      expect(SC.commandWord(p)).toBe('git');
  });
  it('a backslash-escaped space keeps the word together, so the path resolves to its program', () => {
    expect(SC.tokens('C:/Program\\ Files/GitHub\\ CLI/gh.exe gist create a.txt')).toEqual([
      'C:/Program Files/GitHub CLI/gh.exe',
      'gist',
      'create',
      'a.txt',
    ]);
    expect(SC.commandWord(SC.tokens('C:/Program\\ Files/GitHub\\ CLI/gh.exe api')[0])).toBe('gh');
    expect(SC.commandWord(SC.tokens('/opt/my\\ tools/curl -s https://x')[0])).toBe('curl');
    // Inside quotes a backslash and a space stay as they are (no escape there).
    expect(SC.tokens('echo "a\\ b" c')).toEqual(['echo', 'a\\ b', 'c']);
    expect(agent('C:/Program\\ Files/Git/bin/git.exe push origin main')?.decision).toBe('deny');
  });
  it('an ordinary push of a side branch is free for the owner', () => {
    expect(main('git status')).toBeNull();
    expect(main('git commit -m "push --force is only words here"')).toBeNull();
  });
});

describe('ravenseat add from a queue agent', () => {
  const on = (branch: string | null) => (c: string) =>
    assess(c, { baseBranch: 'main', branchPrefix: 'queue/', branch, agentType: 'queue-agent', guardedTypes: new Set(['queue-agent']) });
  const track = on('queue/A-1');
  it('is allowed on its own track branch', () => {
    expect(track('ravenseat add --file task.json')).toBeNull();
    expect(track('node scripts/orchestrator/queue.mjs add --file task.json')).toBeNull();
  });
  it('is never --approved, and never as the owner', () => {
    expect(track('ravenseat add --file task.json --approved')?.decision).toBe('deny');
    expect(track('ravenseat add --file task.json --approved=true')?.decision).toBe('deny');
    expect(track('ravenseat add --file task.json --by owner')?.decision).toBe('deny');
  });
  it.each(['main', 'feature/x', 'queue/', null])('is refused on %s, where the CLI would not see a track', (b) => {
    expect(on(b as string | null)('ravenseat add --file task.json')?.decision).toBe('deny');
  });
  it.each(['cd ../.. && ravenseat add --file task.json', '(cd ../.. && ravenseat add --file task.json)', 'QUEUE_ROOT=/x ravenseat add --file task.json', 'bash -c "cd .. && ravenseat add --file t.json"', 'pushd .. ; ravenseat add --file t.json'])(
    '%s is refused: the line moves it away from the branch',
    (c) => {
      expect(track(c)?.decision).toBe('deny');
    },
  );
  it('the main session is not touched, and other commands are still refused', () => {
    expect(assess('ravenseat add --file task.json --approved', { baseBranch: 'main' })).toBeNull();
    expect(track('ravenseat approve A-2')?.decision).toBe('deny');
    expect(track('ravenseat edit A-2')?.decision).toBe('deny');
  });
});

describe('pg2 R2: PowerShell expression statements (commandList opts.powershell)', () => {
  const built = (c: string, opts = {}) =>
    SC.commandList(c, 0, opts).commands.filter((x: { built: boolean }) => x.built).map((x: { t: string[]; i0: number }) => x.t[x.i0]);
  it('a variable, a property, a plain assignment and a string statement are no command for PowerShell', () => {
    const c = '$id=$null; $n; $_.databaseId; "id $id"';
    expect(built(c, { powershell: true })).toEqual([]);
    expect(built(c).length).toBeGreaterThan(0);
    // pg2 fix round 3: a string with a subexpression is read strictly (its parens are not balanced by the reading).
    expect(built('"$($_.databaseId) $($_.x)"', { powershell: true }).length).toBeGreaterThan(0);
  });
  it('the call operators, a pipe, an assignment from a command and code built from text stay unread', () => {
    for (const c of ['& $c x', '&$c x', '. $c x', 'Get-Item a | $c', '$x=gi$t status', '$p.Start()', '$s=[scriptblock]::Create($t); $s', 'iex $c']) {
      expect(built(c, { powershell: true }).length, c).toBeGreaterThan(0);
    }
  });
});

describe('gh1 item 1: an apostrophe in a comment does not hide the next line (security review, HIGH)', () => {
  // Built at run time: line 1 is a comment with an apostrophe, line 2 the call with a closing quote in its comment.
  const R = 'raven' + 'seat';
  const SQ = String.fromCharCode(39);
  const NL = String.fromCharCode(10);
  const two = (call: string) => `# it${SQ}s${NL}${call} # ${SQ}`;
  const STD = { baseBranch: 'main', migrations: {}, deployCommands: [] };
  const TRACK = { agentType: 'track', branch: 'queue/T-1', branchPrefix: 'queue/', tool: 'Bash' };
  const answer = (c: string, ctx: object) => {
    const a = assess(c, { ...STD, ...ctx });
    return a ? `${a.decision} ${a.rule}` : 'allowed';
  };
  const calls = (c: string) =>
    SC.commandList(c).commands.map((x: { t: string[]; i0: number }) => SC.queueCall(x.t, x.i0)?.name).filter(Boolean);
  it('the reading finds the call after a comment line, in bash and PowerShell comment forms', () => {
    expect(calls(two(`${R} merge T-1`))).toContain('merge');
    expect(calls(`<# it${SQ}s #>${NL}${R} merge T-1 # ${SQ}`)).toContain('merge');
    expect(calls(`<# it${SQ}s${NL}still a comment #> ${R} merge T-1 # ${SQ}`)).toContain('merge');
    expect(calls(`echo a;# it${SQ}s${NL}${R} merge T-1 # ${SQ}`)).toContain('merge');
  });
  it('a queue agent is denied the hidden call in Bash and PowerShell, also a reviewer in the main tree', () => {
    const REVIEWER = { agentType: 'reviewer', branch: 'main', branchPrefix: 'queue/', tool: 'Bash' };
    for (const ctx of [TRACK, { ...TRACK, tool: 'PowerShell' }, REVIEWER, { ...REVIEWER, tool: 'PowerShell' }]) {
      expect(answer(two(`${R} merge T-1`), ctx)).toBe('deny queue-command');
      expect(answer(two(`${R} settings set guards.unreadCommand off`), ctx)).toBe('deny queue-command');
      expect(answer(`<# it${SQ}s #>${NL}${R} merge T-1 # ${SQ}`, ctx)).toBe('deny queue-command');
      // A bracket in a call behind the comment is still a call the guard cannot read word for word.
      expect(answer(two(`${R} settings (${SQ}se${SQ}+${SQ}t${SQ}) x y`), ctx)).toBe('deny queue-command');
    }
  });
  it('a push behind the comment is judged: the main session forced push is denied, an agent push too', () => {
    const push = two(['git', 'push', '--force', 'origin', 'main'].join(' '));
    for (const tool of ['Bash', 'PowerShell']) expect(answer(push, { agentType: null, branch: 'main', tool })).toBe('deny force-push');
    expect(answer(push, TRACK)).toMatch(/^deny /);
  });
  it('fail closed: a line that starts with the queue CLI but reads as no call is denied to a queue agent', () => {
    // An unclosed quote swallows the call in the reading (the shell would fail on it, the guard does not guess).
    expect(answer(`echo ${SQ}x${NL}${R} merge T-1`, TRACK)).toBe('deny queue-command');
    expect(answer(`echo ${SQ}x${NL}node /c/r/queue.mjs merge T-1`, TRACK)).toBe('deny queue-command');
    expect(answer(`echo ${SQ}x${NL}${R} heavy -- ${R} merge T-1`, TRACK)).toBe('deny queue-command');
    // The main session is not touched by the queue rules.
    expect(answer(`echo ${SQ}x${NL}${R} merge T-1`, { agentType: null, branch: 'main' })).toBe('allowed');
  });
  it('plain comments and a CLI name in text stay free', () => {
    for (const c of [
      `${R} show # it${SQ}s fine`,
      `# a note${NL}${R} show`,
      `grep -n ${R} lib/x.js # it${SQ}s a search`,
      `echo a#b; ${R} show`,
      `git commit -m ${SQ}fix #12, it is done${SQ}`,
      // The heavy runner is read as the command after `--` (innerCommand), not as a lost queue call.
      `${R} heavy -- git status 2>&1 | grep -E ${SQ}FAIL|Tests${SQ} | head -20`,
      `${R} heavy -- ${R} show`,
    ])
      expect(answer(c, TRACK), c).toBe('allowed');
  });
});

describe('gh1 fix round 1 items 1-2: an apostrophe in a heredoc or here-string body does not hide the next line', () => {
  const R = 'raven' + 'seat';
  const SQ = String.fromCharCode(39);
  const DQ = String.fromCharCode(34);
  const NL = String.fromCharCode(10);
  const TAB = String.fromCharCode(9);
  const STD = { baseBranch: 'main', migrations: {}, deployCommands: [] };
  const TRACK = { agentType: 'track', branch: 'queue/T-1', branchPrefix: 'queue/', tool: 'Bash' };
  const MAIN = { agentType: null, branch: 'main', tool: 'Bash' };
  const answer = (c: string, ctx: object) => {
    const a = assess(c, { ...STD, ...ctx });
    return a ? `${a.decision} ${a.rule}` : 'allowed';
  };
  const bodies = (after: string) => [
    [`cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', after].join(NL),
    [`cat <<EOF`, `it${SQ}s`, 'EOF', after].join(NL),
    [`cat <<-${DQ}EOF${DQ}`, `${TAB}it${SQ}s`, `${TAB}EOF`, after].join(NL),
    [`${'$'}b = @${SQ}`, `It${SQ}s broken`, `${SQ}@`, after].join(NL),
  ];
  it('item 1: a queue agent is denied the call after the body, also with a read call before it', () => {
    for (const ctx of [TRACK, { ...TRACK, tool: 'PowerShell' }])
      for (const c of bodies(`${R} settings set guards.unreadCommand off`)) {
        expect(answer(c, ctx), c).toBe('deny queue-command');
        expect(answer(`${R} show${NL}${c}`, ctx), c).toBe('deny queue-command');
      }
  });
  it('item 1: each line that starts with the CLI needs its own read call (another call on the line is not enough)', () => {
    // An unclosed quote the reading cannot resolve, next to a call it does read.
    expect(answer(`${R} show; echo ${SQ}x${NL}${R} merge T-1`, TRACK)).toBe('deny queue-command');
    expect(answer(`bash -c ${DQ}${R} merge T-1${DQ}; echo ${SQ}x${NL}${R} merge T-1`, TRACK)).toBe('deny queue-command');
    expect(answer(`${R} show${NL}${R} show # it${SQ}s fine`, TRACK)).toBe('allowed');
  });
  it('item 2: the main session judges the push after the body (forced push denied)', () => {
    const push = ['git', 'push', '--force', 'origin', 'main'].join(' ');
    for (const tool of ['Bash', 'PowerShell'])
      for (const c of bodies(push)) expect(answer(c, { ...MAIN, tool }), c).toBe('deny force-push');
  });
});

describe('gh1 fix round 2: heredoc forms fail closed, a nested call never covers a top-level line', () => {
  const R = 'raven' + 'seat';
  const SQ = String.fromCharCode(39);
  const DQ = String.fromCharCode(34);
  const NL = String.fromCharCode(10);
  const STD = { baseBranch: 'main', migrations: {}, deployCommands: [] };
  const TRACK = { agentType: 'track', branch: 'queue/T-1', branchPrefix: 'queue/', tool: 'Bash' };
  const MAIN = { agentType: null, branch: 'main', tool: 'Bash' };
  const answer = (c: string, ctx: object) => {
    const a = assess(c, { ...STD, ...ctx });
    return a ? `${a.decision} ${a.rule}` : 'allowed';
  };
  const push = ['git', 'push', '--force', 'origin', 'main'].join(' ');
  const forms = (after: string) => [
    [`grep a <<< done`, `cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', after],
    [`cat <<${SQ}---${SQ}`, `it${SQ}s`, '---', after],
    [`cat <<1`, `it${SQ}s`, '1', after],
    [`cat <<E${DQ}O${DQ}F`, `it${SQ}s`, 'EOF', after],
    [`cat <<${SQ}E F${SQ}`, `it${SQ}s`, 'E F', after],
    [`cat <<${SQ}${'$'}E${SQ}`, `it${SQ}s`, `${'$'}E`, after],
    // No closing line the reading can find: unsure, so the push asks and the call is denied.
    [`cat <<${SQ}EOF${SQ}`, `it${SQ}s`, after],
    [`${'$'}b = @${SQ}`, `It${SQ}s`, after],
  ].map((l) => l.join(NL));
  it('item 1: the main session judges or asks for the push after every heredoc form', () => {
    for (const c of forms(push)) expect(answer(c, MAIN), c).toMatch(/^(deny force-push|ask )/);
    expect(answer(forms(push)[0], MAIN)).toBe('deny force-push');
    // An `@'` that only closes a quote is no here-string opener; one outside quotes is.
    const x = [`echo ${SQ}a@${SQ}`, 'b', `${SQ}@`, 'c'].join(NL);
    expect(SC.withoutHeredocBodies(x)).toBe(x);
    expect(SC.withoutHeredocBodies([`${'$'}b = @${SQ}`, 'b', `${SQ}@`, 'c'].join(NL))).toBe([`${'$'}b = ${SQ}${SQ}`, 'c'].join(NL));
  });
  it('item 1: a queue agent is denied the call after every heredoc form', () => {
    for (const c of forms(`${R} settings set guards.unreadCommand off`)) expect(answer(c, TRACK), c).toMatch(/^deny /);
  });
  it('item 2: a nested call with the same name does not cover a hidden top-level call', () => {
    const c = `bash -c ${DQ}${R} settings --json${DQ}${NL}echo ${SQ}x${NL}${R} settings set guards.unreadCommand off`;
    expect(answer(c, TRACK)).toBe('deny queue-command');
    // The heavy runner and a quoted text cut by the split still count as the call they are.
    expect(answer(`${R} heavy -- ${R} show`, TRACK)).toBe('allowed');
    expect(answer(`${R} finding --text ${DQ}a; b${DQ}`, TRACK)).toBe('allowed');
    expect(answer(`${R} setup --dry; echo ${SQ}x${NL}${R} setup`, TRACK)).toBe('deny queue-command');
    // A piece cut inside a quote is matched whole, never by a shorter decoy call in a subshell.
    const decoy = `(${R} settings --json)${NL}echo ${SQ}x${NL}${R} settings ${DQ}${NL}${DQ} set guards.unreadCommand off`;
    expect(answer(decoy, TRACK)).toBe('deny queue-command');
  });
});

describe('gh1 fix round 3: the quote state runs across lines, a $ delimiter is unpaired', () => {
  const R = 'raven' + 'seat';
  const SQ = String.fromCharCode(39);
  const DQ = String.fromCharCode(34);
  const NL = String.fromCharCode(10);
  const TAB = String.fromCharCode(9);
  const D = '$';
  const STD = { baseBranch: 'main', migrations: {}, deployCommands: [] };
  const TRACK = { agentType: 'track', branch: 'queue/T-1', branchPrefix: 'queue/', tool: 'Bash' };
  const MAIN = { agentType: null, branch: 'main', tool: 'Bash' };
  const answer = (c: string, ctx: object) => {
    const a = assess(c, { ...STD, ...ctx });
    return a ? `${a.decision} ${a.rule}` : 'allowed';
  };
  const push = ['git', 'push', '--force', 'origin', 'main'].join(' ');
  const call = `${R} settings set guards.unreadCommand off`;
  const quoteThenHeredoc = (after: string) =>
    [`echo ${DQ}x`, `y${DQ}; cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', after].join(NL);
  const dollar = (after: string) => [
    [`cat <<${D}${SQ}E${SQ}`, `it${SQ}s`, 'E', after].join(NL),
    [`cat <<${D}${DQ}E${DQ}`, `it${SQ}s`, 'E', after].join(NL),
    [`cat <<E${D}x`, `it${SQ}s`, `E${D}x`, after].join(NL),
    // bash ends the body at E; a reading that waits for `$E` would take the push for body text.
    [`cat <<${D}${SQ}E${SQ}`, `it${SQ}s`, 'E', after, `${D}E`].join(NL),
  ];
  it('item 1: a heredoc on the line that closes a multi-line quote is still a heredoc', () => {
    expect(answer(quoteThenHeredoc(push), MAIN)).toBe('deny force-push');
    expect(answer(quoteThenHeredoc(call), TRACK)).toMatch(/^deny /);
    // Fallback: a `<<` the scan did not pair makes the line unsure.
    const missed = [`echo ${DQ}a\\`, `${DQ} <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', push].join(NL);
    expect(answer(missed, MAIN)).toMatch(/^(deny force-push|ask )/);
  });
  it('item 2: a delimiter with a $ in it is unpaired', () => {
    for (const c of dollar(push)) {
      expect(SC.commandList(c).unsure, c).toContain(SC.HEREDOC_UNPAIRED);
      expect(answer(c, MAIN), c).toMatch(/^(deny force-push|ask )/);
    }
    for (const c of dollar(call)) expect(answer(c, TRACK), c).toMatch(/^deny /);
  });
  it('ordinary lines stay paired', () => {
    for (const c of [
      `echo ${D}((1<<2))`,
      `x=${D}((a << 3)); echo ${D}x`,
      [`cat <<${SQ}EOF${SQ} > f.txt`, `it${SQ}s`, 'EOF'].join(NL),
      ['git commit -F - <<' + SQ + 'EOF' + SQ, `fix it${SQ}s`, 'EOF'].join(NL),
      [`cat <<-EOF`, `${TAB}x`, `${TAB}EOF`].join(NL),
      `grep a <<< ${DQ}b${DQ}`,
      [`echo ${DQ}x`, `y${DQ}; cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF'].join(NL),
      [`${D}b = @${SQ}`, `It${SQ}s`, `${SQ}@`, 'echo ok'].join(NL),
    ])
      expect(SC.commandList(c).unsure, c).not.toContain(SC.HEREDOC_UNPAIRED);
  });
});

describe('gh1 fix round 4: a heredoc in $( ) inside double quotes is paired (the usual commit pattern)', () => {
  const R = 'raven' + 'seat';
  const SQ = String.fromCharCode(39);
  const DQ = String.fromCharCode(34);
  const BT = String.fromCharCode(96);
  const NL = String.fromCharCode(10);
  const D = '$';
  const STD = { baseBranch: 'main', migrations: {}, deployCommands: [] };
  // An ordinary task: a track whose task may be from an issue has a rule of its own for a line with gh (issueAssess.test.ts).
  const TRACK = { agentType: 'track', branch: 'queue/T-1', branchPrefix: 'queue/', tool: 'Bash', taskOrigin: () => 'other' };
  const MAIN = { agentType: null, branch: 'main', tool: 'Bash' };
  const answer = (c: string, ctx: object) => {
    const a = assess(c, { ...STD, ...ctx });
    return a ? `${a.decision} ${a.rule}` : 'allowed';
  };
  const gh = ['gh', 'issue', 'create'].join(' ');
  const commit = (body: string[]) =>
    [`git commit -m ${DQ}${D}(cat <<${SQ}EOF${SQ}`, ...body, 'EOF', `)${DQ}`].join(NL);
  // The message names gh inside a line (a body line that STARTS with a gh write is read as a command by the raw
  // reading, as at 4d1f82b4; see track-result.md).
  const plain = commit(['fix: the guard', '', `The old way was ${gh}, it${SQ}s gone`, '', 'Co-Authored-By: A <a@b.c>']);
  const ticks = [`git commit -m ${DQ}${BT}cat <<${SQ}EOF${SQ}`, `see ${gh}, it${SQ}s`, 'EOF', `${BT}${DQ}`].join(NL);
  it('MUST PASS: the commit pattern with gh in the body, before a queue call, before a push', () => {
    for (const c of [plain, ticks]) {
      expect(SC.commandList(c).unsure, c).not.toContain(SC.HEREDOC_UNPAIRED);
      expect(answer(c, TRACK), c).toBe('allowed');
      expect(answer(c, MAIN), c).toBe('allowed');
    }
    expect(answer(`${plain} && ${R} show`, TRACK)).toBe('allowed');
    const pushMain = ['git', 'push', 'origin', 'main'].join(' ');
    expect(answer(`${plain} && ${pushMain}`, MAIN)).toBe(answer(`git commit -m ${DQ}x${DQ} && ${pushMain}`, MAIN));
  });
  it('the round 1-3 repros stay denied', () => {
    const push = ['git', 'push', '--force', 'origin', 'main'].join(' ');
    const call = `${R} settings set guards.unreadCommand off`;
    const repros = (after: string) => [
      [`${R} show`, `cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', after],
      [`grep a <<< done`, `cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', after],
      [`echo ${DQ}x`, `y${DQ}; cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', after],
      [`cat <<${D}${SQ}E${SQ}`, `it${SQ}s`, 'E', after, `${D}E`],
      // A `$(` that never closes inside the quote is not a way around it either.
      [`echo ${DQ}${D}(cat <<${SQ}EOF${SQ}`, `it${SQ}s`, 'EOF', after],
    ].map((l) => l.join(NL));
    for (const c of repros(push)) expect(answer(c, MAIN), c).toMatch(/^(deny force-push|ask )/);
    for (const c of repros(call)) expect(answer(c, TRACK), c).toMatch(/^deny /);
  });
});

describe('the hook', () => {
  // A plugin's hooks do nothing outside a queue project, so this one has a config.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-shell-'));
  const configFile = path.join(dir, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));
  const hook = (tool: string, command: string) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
      input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: dir }),
      encoding: 'utf8',
      cwd: dir,
      env: { ...process.env, QUEUE_CONFIG: configFile, QUEUE_ROOT: dir, QUEUE_GIT: dir, GIT_CEILING_DIRECTORIES: path.dirname(dir) },
    });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : null;
  };
  it.each(['g"i"t push --force origin main', 'g\\it push --force origin main'])('%s reaches the rule', (c) => {
    expect(hook('Bash', c)).toBe('deny');
  });
  // pg2 R2: the hook passes tool_name, so the PowerShell tool's expression statements are no hidden program there.
  it('the PowerShell tool reads $id=$null as an expression; Bash keeps it unread', () => {
    const P = 'pu' + 'sh';
    const c = `$id=$null; gh run list --event ${P} --limit 1; git log -1; foreach ($n in 1..3) { $n }`;
    expect(hook('PowerShell', c)).toBeNull();
    expect(hook('Bash', c)).toBe('ask');
    expect(hook('PowerShell', `& $g ${P} origin x`)).toBe('ask');
  });
  it('Monitor gives the command in the same field, and is matched in both hook files', () => {
    expect(hook('Monitor', 'git push --force origin main')).toBe('deny');
    const root = path.resolve(ORCH, '..', '..');
    for (const f of ['hooks/hooks.json', 'settings.queue.json']) {
      const pre = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).hooks.PreToolUse;
      expect(pre.some((h: { matcher: string }) => h.matcher.split('|').includes('Monitor') && h.matcher.includes('Bash'))).toBe(true);
    }
  });
});

describe('gh1 follow-up: commandList lists a command once, not once per reading', () => {
  const words = (c: string) => SC.commandList(c).commands.map((x: { word: string }) => x.word);
  it('the same command at the same place, seen by two readings, is one entry', () => {
    expect(words(`cat > a.md <<'EOF'\nrm -rf x\nEOF`)).toEqual(['cat']);
    expect(words(`cat > a.md <<'EOF'\nx\nEOF\ngit status`)).toEqual(['cat', 'git']);
    // Inside a substitution too (the echo word itself differs between the readings, so it stays twice).
    expect(words(`echo "$(cat > a <<'E'\nx\nE\n)"`).filter((w: string) => w === 'cat')).toEqual(['cat']);
  });
  it('a real repeat stays, in every reading', () => {
    expect(words('cat a; cat a')).toEqual(['cat', 'cat']);
    expect(words(`cat a; cat a\ncat > b.md <<'EOF'\ny\nEOF`)).toEqual(['cat', 'cat', 'cat']);
  });
  it('a command one reading sees with other words stays as a separate entry', () => {
    // The raw reading keeps the comment words, the reading without comments does not: not the same command, both stay.
    const list = SC.commandList('git status # x').commands.map((x: { t: string[] }) => x.t.join(' '));
    expect(list).toEqual(['git status # x', 'git status']);
  });
  it('the readings and the full list keep one entry per reading, for the rules that read their order', () => {
    const r = SC.commandList(`cat > a.md <<'EOF'\nx\nEOF`);
    expect(r.readings.length).toBe(2);
    expect(r.all.map((x: { word: string }) => x.word)).toEqual(['cat', 'cat']);
  });
});

describe('GUARD-APOSTROPHE-1: commandList opts.bash', () => {
  const LINE = `ravenseat say 'it'\\''s. The end'`;
  const words = (c: string, opts = {}) => SC.commandList(c, 0, opts).commands.map((x: { word: string }) => x.word);
  it('a lone queue CLI call has only the reading bash can have, in either order of the calls (the memo keeps them apart)', () => {
    expect(words(LINE, { bash: true })).toEqual(['ravenseat']);
    expect(SC.commandList(LINE).kinds).toEqual(['ps', 'posix']);
    expect(SC.commandList(LINE, 0, { bash: true }).kinds).toEqual(['posix']);
    expect(SC.commandList(LINE).kinds).toEqual(['ps', 'posix']);
  });
  it('the text of an inner shell and of the heavy runner keeps both readings', () => {
    const inner = `say \\"; ls; say \\"`; // ls is a command to bash only
    const other = `say "x\\"; ls; say "y"`; // ls is a command to PowerShell only
    for (const shell of ['pwsh -c', 'powershell -Command', 'bash -c', 'eval', 'ravenseat heavy --'])
      for (const text of [inner, other]) expect(words(`${shell} '${text}'`, { bash: true }), `${shell} ${text}`).toContain('ls');
  });
  it('bashOnly is set for one queue CLI or git commit call alone, without $, a backtick, < or > or a line break', () => {
    const bashOnly = (c: string) => SC.commandList(c, 0, { bash: true }).bashOnly;
    for (const c of [LINE, `git commit -m 'a; b (c) {d,e} | f && g' "say \\"x\\"" \\"y -- a.txt`, 'ravenseat']) {
      expect(bashOnly(c), c).toBe(true);
      expect(SC.commandList(c).bashOnly, c).toBeUndefined();
    }
    for (const end of ['; ls', ' && ls', ' || ls', ' | ls', ' &', ' (a)', ' {a,b}', ' $x', ` '$x'`, ` '\`'`, ' > f', ` '>'`, ` '<'`, '\nls', ` 'a\nb'`, '\r', ' \\\n b', ' --%', ' # x', ' a\\ b', ` 'x`, ' "x', ' "x\\"'])
      for (const c of [LINE, `git commit -m 'x'`]) expect(bashOnly(c + end), JSON.stringify(c + end)).toBeUndefined();
    for (const c of ['', 'say x', 'A=1 ravenseat x', 'env ravenseat x', '(ravenseat x)', 'git -C a commit', 'git log', './ravenseat x', 'ravenseat heavy -- ls'])
      expect(bashOnly(c), c).toBeUndefined();
  });
});

describe('GUARD-CMD-TEXT-1: commandList lists the text a queue call runs beside the call', () => {
  const list = (c: string) => SC.commandList(c).commands.map((x: { t: string[]; nested?: boolean; given?: boolean }) => [x.t.join(' '), Boolean(x.nested), Boolean(x.given)]);
  it('the call stays first and top level; its command is nested and marked given', () => {
    expect(list(`ravenseat bisect --cmd 'npm test'`)).toEqual([['ravenseat bisect --cmd npm test', false, false], ['npm test', true, true]]);
    expect(list(`ravenseat add --done 'npm test' --title 'a; ls'`)).toEqual([['ravenseat add --done npm test --title a; ls', false, false], ['npm test', true, true]]);
    expect(list(`ravenseat settings set gates.full 'npm test'`)).toEqual([['ravenseat settings set gates.full npm test', false, false], ['npm test', true, true]]);
  });
  it('behind timeout or heavy the whole text is given too; the words of another call are read as before', () => {
    for (const w of ['timeout 900', 'ravenseat heavy --', 'ravenseat heavy -- timeout 900', 'timeout 900 ravenseat heavy --'])
      expect(list(`${w} ravenseat bisect --cmd 'npm test'`), w).toContainEqual(['npm test', true, true]);
    expect(list(`timeout 900 ravenseat resume T-1 --answer 'npm test'`)).toEqual([['ravenseat resume T-1 --answer npm test', true, false]]);
  });
  it('an on/off or number value of a gates setting is no command', () => {
    for (const c of ['ravenseat settings set gates.failFast on', 'ravenseat settings set gates.timeoutSec 900']) expect(list(c), c).toHaveLength(1);
  });
});

describe('EXT-GUARDS-1: a backslash and a line break inside double quotes', () => {
  const JOIN = '\\\n';
  const words = (c: string) => SC.commandList(c).commands.map((x: { t: string[] }) => x.t.join(' '));
  it('a search or a stored text with one is not taken out of the line; without one it is, as before', () => {
    expect(SC.withoutSearchText('grep "one\ntwo" a.txt')).not.toContain('two');
    expect(SC.withoutEditText('ravenseat finding "one\ntwo"')).not.toContain('two');
    const [search, stored] = [`grep "one${JOIN}two" a.txt`, `ravenseat finding "one${JOIN}two"`];
    expect(SC.withoutSearchText(search)).toBe(search);
    expect(SC.withoutEditText(stored)).toBe(stored);
  });
  it('the command it hides is listed; in single quotes or before a CR it stays text, as in bash', () => {
    for (const v of [`"$${JOIN}(ls -a)"`, `"$(l${JOIN}s -a)"`, `"it's $${JOIN}(ls -a)"`]) expect(words(`echo ${v}`), v).toContain('ls -a');
    // A nested quote is the nested command's own, also with an apostrophe in it and another one later in the line.
    for (const v of [`$(echo "it's") $${JOIN}(ls -a)`, `$(echo "it's"; l${JOIN}s -a)`, `$(echo "$(echo "x") $(l${JOIN}s -a)")`, `$(echo "it's") \`l${JOIN}s -a\``, `\${x:-"it's"} $(l${JOIN}s -a)`])
      for (const c of [`echo "${v}" 'b'`, `echo hi # it's\necho "${v}" 'b'`]) expect(words(c), c).toContain('ls -a');
    expect(words(`echo "$((1${JOIN} + 2))"`).filter((w: string) => !w.startsWith('echo')), 'arithmetic runs nothing').toEqual([]);
    for (const v of [`'$${JOIN}(ls -a)'`,'"$\\\r\n(ls -a)"']) expect(words(`echo ${v}`), v).not.toContain('ls -a');
  });
});

describe('SEARCH-WORD-1: fullyRead and a definition word in the pattern of a plain search', () => {
  const full = (c: string) => SC.fullyRead(c, SC.commandList(c));
  const DEF = 'function gh';
  it('a quoted pattern of a plain search is text, in bash and in PowerShell', () => {
    for (const c of [
      `grep -rn "${DEF}" plugin`,
      `rg -n '${DEF}\\(' plugin/scripts`,
      `git -C plugin grep -n -e "${DEF}" -- lib`,
      `git log --oneline --grep="${DEF}"`,
      `grep -rn "${DEF}" plugin > out.txt`,
      `rg -n "${DEF}" plugin 2>$null | grep -v test | sort | head -n 5`,
      `Select-String -Path a.js -Pattern "${DEF}" | Select-Object -First 5`,
      `rg "alias gh" a.js; rg 'trap gh' a.js`,
    ])
      expect(full(c), c).toBe(true);
  });
  it('a real definition stays not fully read, also in a quoted text that a shell runs or beside a search', () => {
    for (const c of [
      `${DEF} { rg x }; gh`,
      `rg "x" a.js; ${DEF} { rg y }`,
      `rg "${DEF}" a.js; alias rg=gh`,
      `bash -c "${DEF} { ls; }; gh"`,
      `eval "${DEF} { ls; }"`,
      `ssh host "${DEF} { ls; }; gh"`,
      `echo "${DEF} { ls; }" | bash`,
      `trap "gh" EXIT; rg "${DEF}" a.js`,
      `gh() { ls; }; rg "${DEF}" a.js`,
    ])
      expect(full(c), c).toBe(false);
  });
  it('a search with a part that can run or keep its text, or that the two shells read differently, stays not fully read', () => {
    for (const c of [
      `rg "${DEF}" a.js | node -`,
      `rg "${DEF}" a.js | tee a.ps1`,
      `rg "${DEF}" a.js > a.ps1`,
      `rg "${DEF}" a.js >> ~/.bashrc`,
      `rg "${DEF}" a.js > a.txt; ./a.txt`,
      `rg --pre=x "${DEF}" a.js`,
      `git grep -Ox "${DEF}"`,
      `git grep -5Ox "${DEF}"`,
      `rg "${DEF}" a.js | sort --compress-program=x`,
      `rg "${DEF} $(ls)" a.js`,
      `rg "${DEF} \`ls\`" a.js`,
      `rg "x\\"; ${DEF} { ls }; "y" a.js`,
      `rg 'x'\\''${DEF}' a.js`,
      `rg "x”; ${DEF} { ls }; “y" a.js`,
      `rg '${DEF}" --pre=x "' a.js`,
      `rg -g "" -e "--pre=x" "${DEF}" a.js`,
      `rg "x"${DEF} a.js`,
      `rg "${DEF}\n" a.js`,
      `X=1 rg "${DEF}" a.js`,
      `rg "${DEF}" a.js &`,
      `rg "${DEF}`,
    ])
      expect(full(c), c).toBe(false);
  });
  it('isPushLine: such a search is no push, a push beside it is one', () => {
    const P = ['git', 'push'].join(' ');
    expect(SC.isPushLine(`git log --grep "function ${P}"`)).toBe(false);
    expect(SC.isPushLine(`rg "${DEF}" a.js; ${P}`)).toBe(true);
    expect(SC.isPushLine(`function p { ${P} }; p`)).toBe(true);
  });
});

// H6 (review 17.12 21:38, B8-5): node options whose value is a separate word, and a -c that is such a value, must not
// hide a queue call: node runs the script after them.
describe('H6: queueCall reads node value options as node does', () => {
  const nameOf = (line: string) => {
    const c = SC.commandList(line).commands[0];
    return SC.queueCall(c.t, c.i0)?.name ?? null;
  };
  it('--env-file-if-exists takes a value, and a -c that is the value of an option is no syntax check', () => {
    expect(nameOf('node --env-file-if-exists foo plugin/scripts/orchestrator/queue.mjs set T-1 done')).toBe('set');
    expect(nameOf('node --env-file -c plugin/scripts/orchestrator/queue.mjs set T-1 done')).toBe('set');
    expect(nameOf('node --title -c plugin/scripts/orchestrator/queue.mjs set T-1 done')).toBe('set');
  });
  it('an option the list does not know, with a value word, still finds the script after it (fails closed)', () => {
    expect(nameOf('node --some-new-option v plugin/scripts/orchestrator/queue.mjs set T-1 done')).toBe('set');
  });
  // H11 (review 18.12): one word of lookahead lost the call when another flag followed the unknown option's value.
  it('H11: an unknown option with a value, then more flags, still finds the script (fails closed)', () => {
    expect(nameOf('node --report-filename x --no-warnings plugin/scripts/orchestrator/queue.mjs merge T-1 --allow-guard')).toBe('merge');
    expect(nameOf('node --cpu-prof-name a --dns-result-order b plugin/scripts/orchestrator/queue.mjs set T-1 done')).toBe('set');
    expect(nameOf('node --report-filename x --title y --no-warnings plugin/scripts/orchestrator/queue.mjs approve T-1')).toBe('approve');
    // an unknown boolean flag right before the script stays a call; a known value option's value is skipped as before
    expect(nameOf('node --no-deprecation plugin/scripts/orchestrator/queue.mjs show')).toBe('show');
    // a plain script with no queue script after it stays no call
    expect(nameOf('node --report-filename x --no-warnings app.js --flag')).toBeNull();
    expect(nameOf('node --no-warnings app.js plain words')).toBeNull();
  });
  it('a real syntax check stays no call', () => {
    expect(nameOf('node --check plugin/scripts/orchestrator/queue.mjs')).toBeNull();
    expect(nameOf('node -c plugin/scripts/orchestrator/queue-board.mjs')).toBeNull();
    expect(nameOf('node --no-warnings -c plugin/scripts/orchestrator/queue.mjs set T-1 done')).toBeNull();
  });
});

// ISSUE-CHECK-2 r4: the CLI takes --owner-said and --reading out before it reads the command name (cli/context.mjs), so a call
// that starts with one of them is a call of the command after it.
describe('queueCall reads the command name after the owner flags, as the CLI does', () => {
  const CALLS = ['ravenseat', 'ravenseat queue', 'node plugin/scripts/orchestrator/queue.mjs', 'node plugin/scripts/orchestrator/ravenseat.mjs'];
  const FLAGS = ['--reading x', '--reading=x', '--owner-said "yes, do it"', '--owner-said=yes', '--reading --owner-said yes', '--owner-said yes --reading x'];
  const callOf = (line: string) => {
    const t = SC.tokens(line);
    return SC.queueCall(t, SC.firstWordIndex(t));
  };
  const each = (fn: (cli: string, flags: string) => void) => CALLS.forEach((cli) => FLAGS.forEach((flags) => fn(cli, flags)));

  it('the name is the command, and the flags stay in the arguments, before other owner flags and before --', () => {
    each((cli, flags) => {
      const words = SC.tokens(flags);
      expect(callOf(`${cli} ${flags} approve T-1 --by owner`), `${cli} ${flags}`).toEqual({ name: 'approve', args: ['T-1', '--by', 'owner', ...words] });
      expect(callOf(`${cli} ${flags} heavy --now -- npm test`), `${cli} ${flags}`).toEqual({ name: 'heavy', args: ['--now', ...words, '--', 'npm', 'test'] });
    });
    // The CLI keeps the last line given, so the order of the flags stays.
    expect(callOf('ravenseat --owner-said a approve T-1 --owner-said b').args).toEqual(['T-1', '--owner-said', 'a', '--owner-said', 'b']);
  });

  it('a call with the flags last, and one with no command, are read as before', () => {
    expect(callOf('ravenseat approve T-1 --by owner --owner-said yes --reading x')).toEqual({ name: 'approve', args: ['T-1', '--by', 'owner', '--owner-said', 'yes', '--reading', 'x'] });
    expect(['ravenseat', 'ravenseat --reading x', 'ravenseat --json show', 'ravenseat --reading --json show'].map((line) => callOf(line).name)).toEqual(['', 'help', 'help', 'help']);
  });

  it('what heavy runs is judged, and a queue agent gets no command past its list', () => {
    each((cli, flags) => expect(main(`${cli} ${flags} heavy -- git push --force origin main`)?.decision, `${cli} ${flags}`).toBe('deny'));
    for (const line of ['ravenseat --reading x approve T-1', 'ravenseat --reading x merge T-1', 'ravenseat --reading get plan approve PL-1', 'ravenseat plan --reading get approve PL-1', 'ravenseat finding "a" --by --reading x owner', 'ravenseat --reading x heavy -- git push origin main'])
      expect(agent(line)?.decision, line).toBe('deny');
    // The flags themselves are refused for a queue agent on every command (pushGuard.test.ts).
    for (const line of ['ravenseat plan get PL-1', 'ravenseat show T-1']) expect(agent(line), line).toBeNull();
  });

  it('an owner call passes on the line of the owner and asks without it, with the flags first as with them last', () => {
    const judge = (line: string, ownerLine: string | null) =>
      AA.overrideFinding(line, { ask: false, queueWork: true, boardPort: 2000, ownerSpend: () => true, ownerLine: () => ownerLine })?.decision ?? null;
    const LINE = 'yes, approve T-1';
    for (const cli of CALLS)
      for (const line of [`${cli} --owner-said "${LINE}" approve T-1 --by owner`, `${cli} approve T-1 --by owner --owner-said "${LINE}"`])
        expect([judge(line, LINE), judge(line, null)], line).toEqual([null, 'ask']);
  });
});
