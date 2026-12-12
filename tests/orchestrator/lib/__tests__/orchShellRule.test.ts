// =============================================================
// orchShellRule.test.ts: the main session's dialog-raising shell shapes get an instant deny with a pointer to Write
// (ORCH-SHELL-1, FR-85 and the addendum shapes FR-84, FR-70, FR-56, FR-32), and plain one-command lines pass.
//
// Locks (lib/orchShellRule.js finding):
//   - RED FIRST: both FR-85 incident lines (11.12, 4 h and 1 h 20 min of a frozen queue) give a finding with the pointer;
//   - each addendum shape: $(...) pathspec, heredoc + chain, node -e writes, trailer variable, settings + file write
//     (split hint), cd chains, printf/echo redirects;
//   - plain forms pass: `ravenseat add --file C:/x.json`, `git commit -F m.txt -- a b`, reads, pipes, 2>/dev/null,
//     `$(cat <<'EOF' …)` as a commit message, `node -p` that reads, a settings change alone.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../../../../plugin/scripts/orchestrator/lib/orchShellRule.js');

const POINTER =
  'Write the file with the Write tool (full path), then run one plain command; build no pathspec with $(...). See CLAUDE.queue.md: Write or Edit for files.';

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

describe('orchShellRule: RED FIRST, the FR-85 incident lines', () => {
  it('line 1 ($(...) pathspec, printf > file) gets a finding with the Write pointer', () => {
    const f = R.finding(FR85_LINE1);
    expect(f).not.toBeNull();
    expect(f.reason).toContain(POINTER);
  });

  it('line 2 (heredoc into a file, chained queue calls, >> handover) gets a finding with the Write pointer', () => {
    const f = R.finding(FR85_LINE2);
    expect(f).not.toBeNull();
    expect(f.rule).toBe('heredoc-file');
    expect(f.reason).toContain(POINTER);
  });

  it('the pathspec part of line 1 alone is caught too (no file write on the line)', () => {
    const f = R.finding('files=$(git diff --name-only | grep -E "x|y"); git commit -F C:/s/msg.txt --trailer "Queue: orchestrator" -- $files');
    expect(f?.rule).toBe('pathspec-subst');
    expect(f?.reason).toContain(POINTER);
  });
});

describe('orchShellRule: the addendum shapes', () => {
  it('1. $(...) pathspec: a quoted variable, a direct substitution, a backtick and git add', () => {
    expect(R.finding(`files="a b $(git diff --name-only | grep -E 'x|y')"; git commit -F msg.txt --trailer "Queue: orchestrator" -- $files`)?.rule).toBe('pathspec-subst');
    expect(R.finding('git commit -m "wire" -- $(git diff --name-only)')?.rule).toBe('pathspec-subst');
    expect(R.finding('git add `git ls-files -m`')?.rule).toBe('pathspec-subst');
    expect(R.finding('git add $(git diff --name-only | grep lib)')?.rule).toBe('pathspec-subst');
  });

  it('2. variable + heredoc + chain (cat >> <<EOF too)', () => {
    expect(R.finding("S=C:/s; cat >> $S/f.md <<'EOF'\nline\nEOF\nravenseat add --file $S/f.md")?.rule).toBe('heredoc-file');
    expect(R.finding("cat <<'EOF' > C:/s/x.json\n{}\nEOF")?.rule).toBe('heredoc-file');
    expect(R.finding("tee C:/s/x.json <<'EOF'\n{}\nEOF")?.rule).toBe('heredoc-file');
  });

  it('3. FR-84: inline node -e that writes a file', () => {
    const f = R.finding(`node -e "const fs=require('fs');let t=fs.readFileSync('CHANGELOG.md','utf8');fs.writeFileSync('CHANGELOG.md',t+'x')"`);
    expect(f?.rule).toBe('node-e-write');
    expect(f?.reason).toContain(POINTER);
    expect(R.finding(`cd /c/w && node -e "require('fs').appendFileSync('a.md','x')"`)?.rule).toBe('node-e-write');
  });

  it('4. FR-70: a trailer variable in the commit message', () => {
    const f = R.finding('T="Co-Authored-By: Claude <noreply@anthropic.com>"; git commit -m "subject\n\n$T" -- a.js b.js');
    expect(f?.rule).toBe('message-var');
    expect(f?.reason).toContain('git commit -F');
  });

  it('5. FR-56: a settings or limit change with a file write says split, and the change alone still passes here', () => {
    const f = R.finding('ravenseat limit set tracks 3 --by owner; printf "limit 3\\n" > C:/s/note.md');
    expect(f?.rule).toBe('file-write');
    expect(f?.reason).toContain('Split: the settings change alone');
    expect(R.finding('ravenseat settings set approvals.ask off --i-understand --by owner')).toBeNull();
  });

  it('5b. an owner override with a file write says split too', () => {
    const f = R.finding('ravenseat resolve Q-1 --choice 1 --by owner; echo "- Q-1 answered" >> scripts/.queue/handover-ongoing.md');
    expect(f?.reason).toContain('Split:');
    expect(R.finding('ravenseat edit OF-1 --files a.js,b.js --by owner')).toBeNull();
  });

  it('6b. a queue file list built with $(...) (the 10.12 prompts around FR-59)', () => {
    const line =
      "F=$(ravenseat info LH-T6 --field owned_files 2>&1 | tr -d ' []\"' | tr '\\n' ','); ravenseat edit LH-T6 --files \"$F,plugin/x.js\"";
    expect(R.finding(line)?.rule).toBe('files-subst');
    expect(R.finding('ravenseat edit X --add-files $(git diff --name-only)')?.rule).toBe('files-subst');
    expect(R.finding('O=plugin/scripts; ravenseat edit MB-1 --files "$O/a.js,$O/b.js"')).toBeNull();
  });

  it('7. FR-32: cd chains (only with cdChain), cat >> and tee', () => {
    expect(R.finding('cd /c/prosjekter/x && git status', { cdChain: true })?.rule).toBe('cd-chain');
    expect(R.finding('cd C:/x; ravenseat add --file a.json', { cdChain: true })?.rule).toBe('cd-chain');
    expect(R.finding('cd /c/prosjekter/x && git status')).toBeNull();
    expect(R.finding('ravenseat show | tee C:/s/show.txt')?.rule).toBe('file-write');
    expect(R.finding('ravenseat show | tee -a C:/s/show.txt')?.rule).toBe('file-write');
  });

  it('8. printf/echo redirects into files', () => {
    expect(R.finding("printf 'FINDING L1 L defer other @ a.js:1 | x.\\n' > $S/f-rc.md")?.rule).toBe('file-write');
    expect(R.finding('echo "- note" >> scripts/.queue/handover-ongoing.md')?.rule).toBe('file-write');
    expect(R.finding('git log --oneline -3 >> C:/s/log.txt')?.rule).toBe('file-write');
    expect(R.finding("Set-Content -Path C:/s/a.txt -Value 'x'", { powershell: true })?.rule).toBe('file-write');
    expect(R.finding("'x' | Out-File C:/s/a.txt", { powershell: true })?.rule).toBe('file-write');
  });
});

describe('orchShellRule: plain lines pass unchanged', () => {
  const plain = [
    'ravenseat add --file C:/x.json',
    'git commit -F m.txt -- a b',
    'git commit -m "fix: a > b, see $(1)" -- a.js',
    "git commit -m \"$(cat <<'EOF'\nfix: it's done\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nEOF\n)\" -- a.js",
    "git commit -F - -- a.js <<'EOF'\nmsg\nEOF",
    'git add plugin/a.js plugin/b.js',
    'git diff --name-only | grep lib | head -5',
    'ravenseat merge X --scratchpad C:/s 2>/dev/null | tail -2',
    'ravenseat gates --precheck >/dev/null 2>&1',
    'npx vitest run orchShellRule 2>&1 | tail -20',
    'echo "$PATH" | head -1',
    'cat C:/s/a.md',
    "node -p \"require('./lib/queueConfig.js').dataFolder()\"",
    'cd C:/prosjekter/x',
    'echo done >&2',
    'git status > NUL',
    "Get-Content C:/s/a.txt | Select-Object -First 3",
    '',
  ];
  for (const line of plain) {
    it(`passes: ${line.split('\n')[0].slice(0, 60) || '(empty)'}`, () => {
      expect(R.finding(line, { powershell: /Get-Content/.test(line) })).toBeNull();
    });
  }

  it('U3: sc in Bash is the service tool; sc and ac stay writes in PowerShell', () => {
    expect(R.finding('sc query wuauserv')).toBeNull();
    expect(R.finding('sc.exe query state= all | head -5')).toBeNull();
    expect(R.finding("sc C:/s/a.txt 'x'", { powershell: true })?.rule).toBe('file-write');
    expect(R.finding("ac C:/s/a.txt 'x'", { powershell: true })?.rule).toBe('file-write');
  });

  it('U3: a redirect into the scratchpad passes; into a project file it is still denied', () => {
    expect(R.finding('npm test >> C:/Users/x/AppData/Local/Temp/claude/s/1/scratchpad/test.log 2>&1')).toBeNull();
    expect(R.finding('git log --oneline -3 > /tmp/claude/s/1/scratchpad/log.txt')).toBeNull();
    expect(R.finding('npm test >> test.log')?.rule).toBe('file-write');
    expect(R.finding('echo x >> C:/t/claude/s/scratchpad/../../src/a.js')?.rule).toBe('file-write');
    expect(R.finding('echo x >> src/scratchpad/a.js')?.rule).toBe('file-write');
    expect(R.finding('echo x >> docs/scratchpads/a.md')?.rule).toBe('file-write');
  });

  it('an unreadable line (unclosed quote) is left to the other guards', () => {
    expect(R.finding('echo "open > C:/s/x')).toBeNull();
  });
});
