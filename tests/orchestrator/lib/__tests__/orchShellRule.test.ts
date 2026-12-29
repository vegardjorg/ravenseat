// =============================================================
// orchShellRule.test.ts: the main session's dialog-raising shell shapes (ORCH-SHELL-1, FR-85 and the addendum shapes FR-84,
// FR-70, FR-56, FR-32), and plain one-command lines pass.
//
// Locks:
//   - both FR-85 incident lines (11.12, 4 h and 1 h 20 min of a frozen queue) and every addendum shape are stopped by the
//     one shape check (lib/promptShape.js shapeOf, main session), whichever of the two files knows the shape;
//   - lib/orchShellRule.js finding answers only the shapes promptShape.js has no pattern for;
//   - plain forms pass: `ravenseat add --file C:/x.json`, `git commit -F m.txt -- a b`, reads, pipes, 2>/dev/null,
//     `node -p` that reads, a settings change alone.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../../../../plugin/scripts/orchestrator/lib/orchShellRule.js');
const { shapeOf } = require('../../../../plugin/scripts/orchestrator/lib/promptShape.js');

const kind = (command: string, shell = 'bash') => shapeOf(command, { shell, main: true })?.kind ?? null;
const own = (command: string, powershell = false) => R.finding(command, { powershell })?.kind ?? null;

// FR-85 line 1 (11.12 01:48, about 4 h): the pathspec comes from files=$(git diff --name-only | grep ...).
const FR85_LINE1 =
  'S=C:/Users/x/AppData/Local/Temp/claude/s/1/scratchpad; files=$(git diff --name-only | grep -E "lib/__tests__/|vitest.config.mjs"); ' +
  'echo "$files" | wc -l; git diff --name-only | grep -vE "lib/__tests__/|vitest.config.mjs"; ' +
  "printf 'chore(SPD-3): wiring on main\\n\\nCo-Authored-By: Claude <noreply@anthropic.com>\\n' > $S/msg-s3.txt; " +
  'git commit -q -F $S/msg-s3.txt --trailer "Queue: orchestrator" -- $files && h=$(git rev-parse --short HEAD) && echo $h && ' +
  'ravenseat wiring SPD-3 W1 --commit $h >/dev/null 2>&1; timeout 300 ravenseat merge SPD-3 --resume --scratchpad $S 2>&1 | grep -aE "^done|STOP" | head -1 | cut -c1-100';

// FR-85 line 2 (11.12 05:58, about 1 h 20 min): variable + heredoc file write + chained queue calls + >> handover.
const FR85_LINE2 =
  "S=C:/Users/x/AppData/Local/Temp/claude/s/1/scratchpad; cat > $S/pcg.json <<'EOF'\n" +
  '{"id":"PC-1b","title":"Push guard: let queue agents run the read-only plan cleanup","mission":"PC-1 added `ravenseat plan cleanup`, it\'s read-only (a > b)."}\n' +
  'EOF\n' +
  'ravenseat add --file $S/pcg.json 2>&1 | grep -av WARNING | tail -1 | cut -c1-80; ' +
  'ravenseat edit TEST-HEAVY-1 --add-files tests/orchestrator/lib/__tests__/batchMerge.test.ts --by owner 2>&1 | tail -1 | cut -c1-160; ' +
  'printf -- "- REMIND-LIB done c7c665ea; PC-1 done 0edf94f0 (PC-1b added).\\n" >> scripts/.queue/handover-ongoing.md';

describe('the main session: every shape of the incidents is stopped by the one shape check', () => {
  it('the FR-85 incident lines', () => {
    expect(kind(FR85_LINE1)).toBe('command substitution');
    expect(kind(FR85_LINE2)).not.toBeNull();
  });

  it('a pathspec or a file list from $(...)', () => {
    for (const c of [
      'files=$(git diff --name-only | grep -E "x|y"); git commit -F C:/s/msg.txt --trailer "Queue: orchestrator" -- $files',
      'git commit -m "wire" -- $(git diff --name-only)',
      'git add `git ls-files -m`',
      'ravenseat edit X --add-files $(git diff --name-only)',
    ])
      expect(kind(c), c).toBe('command substitution');
    for (const c of ['git add $(git diff --name-only)', 'git commit -m x -- $(git diff --name-only)', 'ravenseat edit X --add-files $(git diff --name-only)', 'ravenseat edit X --files=$(git diff --name-only)'])
      expect(kind(c, 'powershell'), c).toBe('file list from a substitution');
    expect(kind('O=plugin/scripts; ravenseat edit MB-1 --files "$O/a.js,$O/b.js"')).toBeNull();
  });

  it('a heredoc, a redirect and tee into a file', () => {
    for (const c of ["S=C:/s; cat >> $S/f.md <<'EOF'\nline\nEOF\nravenseat add --file $S/f.md", "cat <<'EOF' > C:/s/x.json\n{}\nEOF", "tee C:/s/x.json <<'EOF'\n{}\nEOF"]) expect(kind(c), c).toBe('heredoc');
    for (const c of [
      'ravenseat show | tee C:/s/show.txt',
      'ravenseat show | tee -a C:/s/show.txt',
      "printf 'FINDING L1 L defer other @ a.js:1 | x.\\n' > $S/f-rc.md",
      'echo "- note" >> scripts/.queue/handover-ongoing.md',
      'git log --oneline -3 >> C:/s/log.txt',
      'ravenseat limit set tracks 3 --by owner; printf "limit 3\\n" > C:/s/note.md',
      'npm test >> test.log',
      'echo x >> C:/t/claude/s/scratchpad/../../src/a.js',
      'echo x >> docs/scratchpads/a.md',
    ])
      expect(kind(c), c).toBe('file write by redirect');
  });

  it('FR-84: inline node -e that writes a file, in both shells', () => {
    for (const shell of ['bash', 'powershell'])
      for (const c of [
        `node -e "const fs=require('fs');let t=fs.readFileSync('CHANGELOG.md','utf8');fs.writeFileSync('CHANGELOG.md',t+'x')"`,
        `cd /c/w && node -e "require('fs').appendFileSync('a.md','x')"`,
      ])
        expect(kind(c, shell), `${shell} ${c}`).toBe('inline script that writes files');
  });

  it('FR-70: a trailer variable in the commit message', () => {
    const f = shapeOf('T="Co-Authored-By: Claude <noreply@anthropic.com>"; git commit -m "subject\n\n$T" -- a.js b.js', { main: true });
    expect(f?.kind).toBe('commit message from a variable set on the same line');
    expect(f?.fix).toContain('git commit -F');
  });

  it('a write cmdlet, and its aliases in PowerShell only (in Bash sc is the service tool)', () => {
    for (const c of ["Set-Content -Path C:/s/a.txt -Value 'x'", "'x' | Out-File C:/s/a.txt", "sc C:/s/a.txt 'x'", "ac C:/s/a.txt 'x'"]) expect(kind(c, 'powershell'), c).toBe('file write by a cmdlet');
    for (const c of ['sc query wuauserv', 'sc.exe query state= all | head -5']) expect(kind(c), c).toBeNull();
  });
});

describe('orchShellRule finding: no second judge of what promptShape.js stops', () => {
  it('a redirect, tee, a heredoc into a file and a cd chain are not its own', () => {
    for (const c of ['npm test >> test.log', 'echo x > a.txt', 'ravenseat show | tee a.txt', "cat <<'EOF' > a.txt\nx\nEOF", 'cd /c/x && git status']) for (const ps of [false, true]) expect(own(c, ps), c).toBeNull();
  });
});

describe('plain lines pass unchanged', () => {
  const plain = [
    'ravenseat add --file C:/x.json',
    'git commit -F m.txt -- a b',
    "git commit -m 'fix: a > b, see $(1)' -- a.js",
    'git add plugin/a.js plugin/b.js',
    'git diff --name-only | grep lib | head -5',
    'ravenseat merge X --scratchpad C:/s 2>/dev/null | tail -2',
    'ravenseat gates --precheck >/dev/null 2>&1',
    'npx vitest run orchShellRule 2>&1 | tail -20',
    'echo "$PATH" | head -1',
    'cat C:/s/a.md',
    "node -p \"require('./lib/queueConfig.js').dataFolder()\"",
    'cd C:/prosjekter/x',
    'cd /c/prosjekter/x && git status',
    'echo done >&2',
    'git status > NUL',
    'Get-Content C:/s/a.txt | Select-Object -First 3',
    'ravenseat settings set approvals.ask off --i-understand --by owner',
    'ravenseat edit OF-1 --files a.js,b.js --by owner',
    'npm test >> C:/Users/x/AppData/Local/Temp/claude/s/1/scratchpad/test.log 2>&1',
    'git log --oneline -3 > /tmp/claude/s/1/scratchpad/log.txt',
    '',
  ];
  it.each(plain)('passes: %j', (line) => {
    for (const shell of ['bash', 'powershell']) expect(kind(line, shell), shell).toBeNull();
  });

  it('an unreadable line (unclosed quote) is left to the other guards', () => {
    expect(own('T=x; git commit -m "open $T')).toBeNull();
  });
});
