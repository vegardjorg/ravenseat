import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { shapeOf, SHAPES } = require('../../../../plugin/scripts/orchestrator/lib/promptShape.js');

describe('promptShape (DIALOG-1)', () => {
  it('names the shapes that opened a dialog', () => {
    expect(shapeOf('git commit -m "x" -- $(git ls-files)')?.kind).toBe('command substitution');
    expect(shapeOf('sed -i "s/a/`b`/" f.md')?.kind).toBe('command substitution');
    // U3: inside double quotes a backtick is still substitution in bash, also in a commit message
    expect(shapeOf('git commit -m "fix `foo`" -- a.js')?.kind).toBe('command substitution');
    expect(shapeOf('echo "$(date)"')?.kind).toBe('command substitution');
    expect(shapeOf("git commit -F - -- a.js <<'EOF'\nit's done\nEOF")?.kind).toBe('heredoc');
    expect(shapeOf('python3 - <<EOF\nprint(1)\nEOF')?.kind).toBe('heredoc');
    expect(shapeOf("echo $'a\\'b' `date`")?.kind).toBe('command substitution');
    expect(shapeOf("echo 'open `date`")?.kind).toBe('command substitution');
    expect(shapeOf("cat <<'EOF' > f\nx\nEOF")?.kind).toBe('heredoc');
    expect(shapeOf("node -e \"require('fs').writeFileSync('f','x')\"")?.kind).toBe('inline script that writes files');
    expect(shapeOf("sed -i 's/a/b\\\\nc/' f.md")?.kind).toBe('multi-line sed or awk edit');
    expect(shapeOf("perl -i -e 's/a/b/' f.md")?.kind).toBe('inline script that writes files');
    expect(shapeOf("node -e \"fs.createWriteStream('f').write('x')\"")?.kind).toBe('inline script that writes files');
  });

  it('denies a hand worktree removal (14.12: a dialog stopped the queue 3 h), not a list or a prune', () => {
    expect(shapeOf('git worktree remove c:/p/.claude/worktrees/agent-1')?.kind).toBe('hand worktree removal');
    expect(shapeOf('git -C c:/p worktree remove --force x')?.kind).toBe('hand worktree removal');
    expect(shapeOf('git worktree list')).toBeNull();
    expect(shapeOf('git worktree prune')).toBeNull();
    expect(shapeOf("git commit -m 'git worktree remove' -- f")).toBeNull();
  });

  describe('DIALOG-SHAPE-2: a hand process kill in the main session', () => {
    const main = { main: true };
    it.each([
      ['taskkill /PID 4242 /T /F', 'bash'],
      ['Stop-Process -Id 4242', 'powershell'],
      ['Get-Process node | Stop-Process', 'powershell'],
      ['kill 4242', 'bash'],
      ['kill -9 4242', 'bash'],
      ['git status; kill -s TERM 4242', 'bash'],
      ['kill -Id 4242', 'powershell'],
      ['powershell -Command "Get-Process x; Stop-Process -Id 5"', 'bash'],
      ['bash -lc "sleep 1; taskkill /PID 5"', 'bash'],
    ])('denies %j (%s) with the run stop fix', (command, shell) => {
      const s = shapeOf(command, { ...main, shell });
      expect(s?.kind, command).toBe('process kill by hand');
      expect(s?.fix).toContain('ravenseat run stop <run-id>');
      expect(s?.fix).toContain('ravenseat status --runs');
    });
    it('the word in an argument or in quotes is no kill', () => {
      for (const ok of ["git commit -m 'kill 42' -- a.js", 'grep -n "taskkill" a.js', 'git log --grep=Stop-Process', 'echo skill 4'])
        expect(shapeOf(ok, main), ok).toBeNull();
    });
    it('FR-286: a search for the words is no kill, also with a choice in double quotes; a kill beside the search still is', () => {
      const words = '"taskkill|Stop-Process"';
      for (const ok of [`grep -rnE ${words} tests/`, `grep -rnE "(taskkill|kill -9)" tests/ | head -5`, `rg ${words} tests`, `git grep -nE ${words} -- tests`])
        expect(shapeOf(ok, main), ok).toBeNull();
      for (const no of [`grep -rnE ${words} tests/; taskkill /PID 5`, `grep -rnE ${words} tests/ | bash`, `bash -lc ${words}`, 'grep x a.js && kill 42'])
        expect(shapeOf(no, main)?.kind, no).toBe('process kill by hand');
      expect(shapeOf(`grep ${words} a.js`, { ...main, shell: 'powershell' })?.kind).toBe('process kill by hand');
    });
    it('the wider rule for a track is not read in the main session', () => {
      for (const c of ['echo 4242 | xargs taskkill /PID', 'cmd //c "taskkill /PID 4242"']) {
        expect(shapeOf(c, main), c).toBeNull();
        expect(shapeOf(c)?.fix, c).toContain('its own stop command');
      }
    });
  });

  // OWNER-COPY-1 (FR-289): the owner asked for a video on the desktop, and the plain copy was refused.
  describe('OWNER-COPY-1: one cp -n with fixed paths in the main session', () => {
    const base = path.join(os.tmpdir(), 'owner-copy').split(path.sep).join('/');
    const where = { main: true, root: `${base}/proj`, dataFolder: `${base}/data` };
    const from = `${base}/proj/out/latest video.mp4`;
    const kind = (command: string, o: object = where) => shapeOf(command, o)?.kind ?? null;
    const HELD = 'file copy or move';

    it('the FR-289 copy passes, in quotes and to a folder; an agent is held, and the refusal names the form', () => {
      for (const ok of [`cp -n '${from}' '${base}/Desktop/latest video.mp4'`, `cp -n "${from}" "${base}/Desktop"`]) {
        expect(kind(ok), ok).toBeNull();
        expect(kind(ok, { ...where, main: false }), ok).toBe(HELD);
      }
      const plain = `cp '${from}' '${base}/Desktop/latest video.mp4'`;
      expect(shapeOf(plain, where)?.fix).toContain("cp -n '<file>' '<folder>/<file>'");
      expect(shapeOf(plain)?.fix).not.toContain('cp -n');
    });

    it.each([
      ['the data folder', `cp -n '${from}' '${base}/data/queue.json'`],
      ['the project', `cp -n '${from}' '${base}/proj/queue.config.json'`],
      ['.git', `cp -n '${from}' '${base}/other/.git/config'`],
      ['a hooks folder', `cp -n '${from}' '${base}/other/hooks/pre-push'`],
      ['.claude', `cp -n '${from}' '${base}/other/.claude/x.md'`],
      ['a settings file', `cp -n '${from}' '${base}/other/managed-settings.json'`],
      ['a folder that gets a dot file', `cp -n '${base}/x/.gitconfig' '${base}/other'`],
      ['a way up', `cp -n '${from}' '${base}/Desktop/../data/x'`],
      ['a relative path', "cp -n 'a.mp4' 'b.mp4'"],
      ['a variable', `cp -n '${from}' "$HOME/Desktop"`],
      ['a substitution', `cp -n '${from}' "$(pwd)"`],
      ['a second command', `cp -n '${from}' '${base}/Desktop/a.mp4'; ls`],
      ['a second line', `cp -n '${from}' '${base}/Desktop/a.mp4'\nls`],
      ['a folder copy', `cp -n -r '${base}/x' '${base}/Desktop'`],
      ['a move', `mv -n '${from}' '${base}/Desktop/a.mp4'`],
    ])('%s is held as before', (_n, command) => {
      expect(kind(command), command).not.toBeNull();
    });

    it('through the push guard: the copy gets no answer, one into this project is denied', async () => {
      const g = globalThis as Record<string, unknown>;
      const before = g.RAVENSEAT_HOOK_LIBRARY;
      g.RAVENSEAT_HOOK_LIBRARY = true;
      try {
        const hook = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
        const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
        const { config } = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
        const run = (command: string) => {
          const p = HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: where.root });
          const r = hook.decideShell(p, {
            k: { baseBranch: 'main', branchPrefix: 'queue/', root: where.root, guards: {} },
            guardedTypes: () => new Set(), dataFolder: () => where.dataFolder, configFile: () => `${base}/none.json`, env: {}, readEnvironment: () => null, git: () => null,
          });
          return hook.withFolded(r, hook.foldedDenies(p, { shape: { env: {}, hasQueue: () => true, shapeOn: () => true, dataFolder: where.dataFolder } }));
        };
        expect(run(`cp -n '${from}' '${base}/Desktop/latest video.mp4'`).decision).toBeNull();
        const root = String(config().root).split(path.sep).join('/');
        expect(run(`cp -n '${from}' '${root}/new.mp4'`)).toMatchObject({ decision: 'deny', rule: 'file-copy-or-move' });
      } finally {
        if (before === undefined) delete g.RAVENSEAT_HOOK_LIBRARY;
        else g.RAVENSEAT_HOOK_LIBRARY = before;
      }
    });
  });

  describe('TRACK-NO-KILL-1: taskkill and Stop-Process in a track', () => {
    it.each([
      ['taskkill /PID 4242 /T /F', 'bash'],
      ['taskkill //PID 4242 //F 2>/dev/null', 'bash'],
      ['MSYS_NO_PATHCONV=1 taskkill.exe /PID 4242', 'bash'],
      ['/c/Windows/System32/taskkill.exe //PID 4242', 'bash'],
      ['git status && taskkill /PID 4242', 'bash'],
      ['if true; then taskkill /PID 4242; fi', 'bash'],
      ["# don't wait\ntaskkill /PID 4242", 'bash'],
      ['powershell -NoProfile -Command "Stop-Process -Id 4242 -Force"', 'bash'],
      ['powershell.exe -ExecutionPolicy Bypass "Get-Process node | Stop-Process"', 'bash'],
      ['cmd //c "taskkill /PID 4242"', 'bash'],
      ["bash -lc 'sleep 1; taskkill /PID 4242'", 'bash'],
      ['taskkill /PID 4242 /F', 'powershell'],
      ['Stop-Process -Id 4242', 'powershell'],
      ['spps 4242', 'powershell'],
      ['kill 4242', 'powershell'],
      ['kill -Id 4242 -Force', 'powershell'],
      ['Get-Process node | kill', 'powershell'],
      ['powershell -Command "kill 4242"', 'bash'],
      ['powershell -NoProfile -ep Bypass Stop-Process -Id 4242', 'bash'],
      ['Get-Process node | ForEach-Object { Stop-Process -Id $_.Id }', 'powershell'],
      ['Set-Location "C:\\work\\"; Stop-Process -Id 4242', 'powershell'],
      // A line continuation is a space.
      ['npm test && \\\n  taskkill /PID 4242', 'bash'],
      ['npm test && \\\r\n  taskkill /PID 4242', 'bash'],
      ['Get-Process node | `\n  Stop-Process', 'powershell'],
      ['powershell -NoProfile \\\n -Command "Stop-Process -Id 4242"', 'bash'],
      // The command word in quotes, after the call operator, as a full path.
      ['"taskkill" /PID 4242', 'bash'],
      ["git status; 'taskkill.exe' /PID 4242", 'bash'],
      ['"/c/Program Files/x/taskkill.exe" //PID 4242', 'bash'],
      ['C:\\\\Windows\\\\System32\\\\taskkill.exe //PID 4242', 'bash'],
      ['& "C:\\Windows\\System32\\taskkill.exe" /PID 4242', 'powershell'],
      ["$r = & 'taskkill' /PID 4242", 'powershell'],
      ['& C:\\Windows\\System32\\taskkill.exe /PID 4242', 'powershell'],
      ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Stop-Process -Id 4242"', 'bash'],
      ['cmd /c "C:\\Windows\\System32\\taskkill.exe" /PID 4242', 'powershell'],
      // Through xargs, timeout and env with their options.
      ['echo 4242 | xargs -n 1 taskkill /PID', 'bash'],
      ['echo 4242 | xargs -I {} taskkill /PID {}', 'bash'],
      ['echo 4242 | xargs -i taskkill /PID {}', 'bash'],
      ['echo 4242 | xargs -r --max-procs 4 taskkill /PID', 'bash'],
      ['timeout 5 taskkill /PID 4242', 'bash'],
      ['timeout -k 5 10 taskkill /PID 4242', 'bash'],
      ['timeout --signal=KILL 5s taskkill /PID 4242', 'bash'],
      ['env -i A=1 taskkill /PID 4242', 'bash'],
      ['env -u HOME A=1 taskkill /PID 4242', 'bash'],
      // PowerShell reads any prefix of an option: -exec and -wi take a value, -com is -Command.
      ['powershell -NoProfile -exec bypass -Command "Stop-Process -Id 1"', 'bash'],
      ['powershell -wi hidden -nop -com "Stop-Process -Id 1"', 'bash'],
      ['pwsh -exec bypass "Stop-Process -Id 1"', 'bash'],
      // The escapes of the outer shell are gone in the script.
      ['bash -lc "powershell -Command \\"Stop-Process -Id 1\\""', 'bash'],
      ['powershell -Command "& `"taskkill`" /PID 1"', 'powershell'],
      // Text after the quoted script: a redirect, a closing bracket.
      ['powershell -Command "Stop-Process -Id 1" 2>&1', 'bash'],
      ['powershell -Command "Stop-Process -Id 1" >/dev/null', 'bash'],
      ['(powershell -Command "Stop-Process -Id 1")', 'bash'],
      ["powershell -Command 'Stop-Process -Id 1' 2>&1", 'powershell'],
      ['bash -lc "sleep 1; taskkill /PID 1" 2>&1', 'bash'],
      ["bash -lc 'sleep 1; taskkill /PID 1' >/dev/null", 'bash'],
      ['(bash -lc "sleep 1; taskkill /PID 1")', 'bash'],
      ['cmd //c "taskkill /PID 1" 2>&1', 'bash'],
      ['cmd //c "taskkill /PID 1" >/dev/null', 'bash'],
      ['(cmd //c "taskkill /PID 1")', 'bash'],
      ['bash -lc "powershell -Command \\"Stop-Process -Id 1\\" 2>&1" 2>&1', 'bash'],
      ['cmd /c "C:\\Program Files\\x\\taskkill.exe" /PID 1 2>&1', 'powershell'],
      ['cmd //c "C:\\Program Files\\x\\taskkill.exe" /PID 1', 'bash'],
      // A script built from several quoted pieces.
      ['powershell -Command "Get-Process "node"; Stop-Process -Id 1"', 'bash'],
      ["powershell -Command '$p = '\"$P\"'; Stop-Process -Id $p'", 'bash'],
      ['powershell -Command "Get-Process x" "; Stop-Process -Id 1"', 'bash'],
      ['powershell -Command "Get-Process "node"; Stop-Process -Id 1" 2>&1', 'bash'],
      ['(powershell -Command "Get-Process "node"; Stop-Process -Id 1")', 'bash'],
      // Behind another wrapper, an option of one, or a redirect.
      ['sudo -n taskkill /PID 1', 'bash'],
      ['sudo -u root taskkill /PID 1', 'bash'],
      ['time -p taskkill /PID 1', 'bash'],
      ['nice taskkill /PID 1', 'bash'],
      ['nice -n 5 taskkill /PID 1', 'bash'],
      ['nice -10 taskkill /PID 1', 'bash'],
      ['nice --adjustment=5 taskkill /PID 1', 'bash'],
      ['winpty taskkill /PID 1', 'bash'],
      ['2>/dev/null taskkill /PID 1', 'bash'],
      ['git status; > /dev/null 2>/dev/null taskkill /PID 1', 'bash'],
      ['winpty powershell -Command "Stop-Process -Id 1"', 'bash'],
      // One word of several quoted pieces is the whole script for bash and cmd.
      ['bash -c "echo "x" ; taskkill /PID 1"', 'bash'],
      ['cmd //c "echo "x" & taskkill /PID 1" 2>&1', 'bash'],
      // A quoted program name after a bracket that opens no array.
      ['("taskkill" /PID 1)', 'bash'],
    ])('denies %j (%s) with the way around for a track', (command, shell) => {
      const s = shapeOf(command, { shell });
      expect(s?.kind, command).toBe('process kill by hand');
      expect(s?.fix).toContain('its own stop command or its time limit');
      expect(s?.fix).toContain('name its pid in the report');
      expect(s?.fix).not.toContain('run stop');
    });
    it.each([
      ['kill 4242', 'bash'],
      ['kill -9 4242', 'bash'],
      ['kill -s TERM 4242; echo done', 'bash'],
      ['grep -n "taskkill" a.js', 'bash'],
      ["grep -nE 'kill|taskkill' a.js", 'bash'],
      ['grep -n kill\\|taskkill a.js', 'bash'],
      ['git grep -n taskkill -- plugin', 'bash'],
      ['git log --grep=Stop-Process', 'bash'],
      ['git commit -m "fix: no hang; taskkill is refused" -- a.js', 'bash'],
      ['git commit -m "fix: the kill rule\n\ntaskkill opens a dialog (Stop-Process too)" -- a.js', 'bash'],
      ["git commit -m $'it\\'s fixed\\ntaskkill x\ntaskkill y' -- a.js", 'bash'],
      ['npx vitest run a.test.ts # not; taskkill', 'bash'],
      ['node taskkill-helper.mjs', 'bash'],
      ["bash -c 'echo \"x; taskkill\"'", 'bash'],
      ['git commit -m "a `"b`"; taskkill c" -- a.js', 'powershell'],
      ["git commit -m @'\nit's fixed\ntaskkill opens a dialog\n'@ -- a.js", 'powershell'],
      ['Select-String -Path a.js -Pattern "x|Stop-Process"', 'powershell'],
      ['Get-Help Stop-Process', 'powershell'],
      ['git commit -m "x; kill 4242" -- a.js', 'powershell'],
      ['bash -c "kill 4242"', 'powershell'],
      ['powershell -File x.ps1', 'bash'],
      ['powershell -File x.ps1 taskkill', 'bash'],
      ['powershell -ep Bypass -File x.ps1 "Stop-Process"', 'bash'],
      ['powershell -EncodedCommand ZmFrZQ==', 'bash'],
      ['git commit -m "x; taskkill y', 'bash'],
      ["git commit -m 'x; Stop-Process y", 'powershell'],
      // A quoted word that is no command word.
      ['git commit -m \\\n "taskkill" -- a.js', 'bash'],
      ['A="taskkill" node a.js', 'bash'],
      ['$x = "taskkill"', 'powershell'],
      ['"taskkill"', 'powershell'],
      ['git ls-files | xargs -n 1 grep taskkill', 'bash'],
      ['timeout 5 grep "taskkill" a.js', 'bash'],
      ['names=("taskkill" x)', 'bash'],
      ['names=( "taskkill" x )', 'bash'],
      ['bash -lc "git commit -m \\"fix; taskkill y\\" -- a.js"', 'bash'],
      ['powershell -Command "git commit -m `"fix; taskkill y`" -- a.js"', 'powershell'],
      ['powershell -Command "git commit -m ""fix; taskkill y"" -- a.js"', 'powershell'],
      ["powershell -Command 'git commit -m ''fix; taskkill y'' -- a.js'", 'powershell'],
      ["powershell -Command 'git commit -m ''fix; taskkill y'' -- a.js' 2>&1", 'powershell'],
      ['bash -lc "git commit -m \\"fix; taskkill y\\" -- a.js" 2>&1', 'bash'],
      ['powershell -Command "git commit -m \\"fix; taskkill y\\" -- a.js"', 'bash'],
      ['cmd //c "git commit -m \\"fix; taskkill y\\" -- a.js" 2>&1', 'bash'],
      // A commit message in a script of several quoted pieces.
      ['bash -lc "cd "$D" && git commit -m \\"fix; taskkill y\\""', 'bash'],
      ['bash -lc "git commit -m \\"fix; taskkill y\\" -- \\"$0\\"" "$F"', 'bash'],
      ['cmd //c "C:\\Program Files\\git\\git.exe" commit -m taskkill', 'bash'],
      // For bash and cmd the script ends with its word: a later quoted argument is no part of it.
      ['cmd //c "git" commit -m "fix; taskkill y" -- a.js', 'bash'],
      ['bash -c "ls" "x; taskkill y"', 'bash'],
      ["bash -c 'ls' 'x; taskkill y'", 'powershell'],
      ['time -p grep taskkill a.js', 'bash'],
      ['sudo -n grep taskkill a.js', 'bash'],
      ['sudo -u root grep taskkill a.js', 'bash'],
      ['nice -n 5 grep taskkill a.js', 'bash'],
      ['2>/dev/null grep taskkill a.js', 'bash'],
      // A nested script that only names the program's path.
      ['bash -lc "ls /c/Windows/System32/taskkill.exe"', 'bash'],
      ['powershell -Command "Test-Path C:\\Windows\\System32\\taskkill.exe"', 'bash'],
      ['powershell -Command "Test-Path C:\\Windows\\System32\\taskkill.exe"', 'powershell'],
      ['cmd //c "dir C:\\Windows\\System32\\taskkill.exe"', 'bash'],
      ['(bash -lc "grep -n \'x; taskkill\' a.js" 2>/dev/null)', 'bash'],
      ['powershell -exec bypass -fi x.ps1 taskkill', 'bash'],
      ['powershell -enc ZmFrZQ== taskkill', 'bash'],
      ['env -u HOME node a.js taskkill', 'bash'],
    ])('never denies %j (%s)', (command, shell) => {
      expect(shapeOf(command, { shell }), command).toBeNull();
    });
    it('a quoted program name in a command substitution is a kill, not an array word', () => {
      // shapeOf names the substitution first, so the track rule is read on its own here.
      const rule = SHAPES.find((s: { agentOnly?: boolean }) => s.agentOnly);
      expect(rule.test('x=$("taskkill" /PID 1)', '', '', 'bash')).toBe(true);
      expect(rule.test('x=("taskkill" /PID 1)', '', '', 'bash')).toBe(false);
    });
  });

  describe('DIALOG-SHAPE-2: a file write by redirect', () => {
    it.each([
      'echo x >> file',
      'cmd > file',
      'git log>out.txt',
      'npm test 2> err.log',
      'npm test &> all.log',
      "echo x > 'name with space'",
      'git diff | tee out.patch',
      'git diff | tee -a out.patch',
    ])('denies %j in bash', (command) => {
      expect(shapeOf(command)?.kind).toBe('file write by redirect');
    });
    it('denies it in PowerShell too', () => {
      expect(shapeOf('echo x >> file', { shell: 'powershell' })?.kind).toBe('file write by redirect');
      expect(shapeOf('git status *> out.txt', { shell: 'powershell' })?.kind).toBe('file write by redirect');
    });
    it.each([
      'git status > /dev/null',
      'git status >/dev/null 2>&1',
      'npm test 2>&1 | tail -5',
      'git status 2>/dev/null',
      "echo 'a > b'",
      "grep -n '>>' a.js",
      'echo "a > b"',
      'node -e "console.log([1].map((x) => x))"',
      'git diff | tee /dev/null',
      'cmd >&2',
      'git status > $null',
      'git status 2>&1 > NUL',
    ])('lets %j through', (command) => {
      expect(shapeOf(command), command).toBeNull();
      expect(shapeOf(command, { shell: 'powershell' }), command).toBeNull();
    });
  });

  describe('AUD-B3-6 (B20): quoted and escaped text, and a write into the scratchpad', () => {
    it.each([
      'npm test >> C:/Users/u/AppData/Local/Temp/claude/s/1/scratchpad/T-1/run.log',
      'npm test > /tmp/claude/scratchpad/T-1/run.log 2>&1',
      'npm run lint 2> C:\\Users\\u\\AppData\\Local\\Temp\\claude\\s\\1\\scratchpad\\T-1\\lint.log',
      'git diff | tee scratchpad/T-1/out.patch',
      'git commit -m "handle \\$(foo)" -- a.js',
      'git commit -m "a \\`b\\` c" -- a.js',
      'echo a \\> b',
      'node -e "console.log(1 << n)"',
      'grep -n "git worktree remove" a.js',
    ])('lets %j through', (command) => {
      expect(shapeOf(command), command).toBeNull();
    });
    it.each([
      ['npm test >> run.log', 'file write by redirect'],
      ['npm test > C:/Users/u/scratchpad/../.claude/settings.json', 'file write by redirect'],
      ['npm test > C:/Users/u/my-scratchpad.log', 'file write by redirect'],
      ['git diff | tee scratchpad/x.patch other.patch', 'file write by redirect'],
      ['echo \\\\$(date)', 'command substitution'],
      ['git commit -m "fix $(cat m)" -- a.js', 'command substitution'],
      ['cat <<"EOF" > f\nx\nEOF', 'heredoc'],
      ['git -C "c:/p q" worktree remove x', 'hand worktree removal'],
    ])('still denies %j', (command, kind) => {
      expect(shapeOf(command)?.kind, command).toBe(kind);
    });
  });

  // One rule for the main session's shapes (this list, then lib/orchShellRule.js for what it adds), one text, one switch.
  describe('one rule for each shell shape, in both shells', () => {
    const PAD = 'C:/Users/u v/AppData/Local/Temp/claude/s/1/scratchpad';
    const shells = ['bash', 'powershell'];
    const hook = async (command: string, o: { tool?: string; agent?: string; on?: boolean; env?: object } = {}) => {
      const { promptShapeDeny } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');
      return promptShapeDeny(
        { tool: { name: o.tool ?? 'Bash', input: { command } }, agent: { id: o.agent } },
        { env: o.env ?? {}, hasQueue: () => true, shapeOn: () => o.on !== false, dataFolder: '/nowhere' },
      );
    };
    const MAIN_ONLY: [string, string][] = [
      ['T=x; git commit -m "a $T" -- a.js', 'Bash'],
      ["Set-Content -Path notes.md -Value 'x'", 'PowerShell'],
      ["node -e \"require('fs').writeFileSync('a','x')\"", 'PowerShell'],
      ['git commit -m x -- $(git diff --name-only)', 'PowerShell'],
    ];

    it.each([`echo x > "${PAD}/a.txt"`, `echo x >> '${PAD}/a.txt'`, `npm test 2>&1 | tee "${PAD}/run.log"`, 'echo x > /tmp/claude/s/1/scratchpad/a.txt'])('a scratchpad target passes: %j', (command) => {
      for (const shell of shells) for (const main of [true, false]) expect(shapeOf(command, { shell, main }), `${shell} ${main}`).toBeNull();
    });
    it('a write cmdlet passes for the scratchpad and is stopped for any other target', () => {
      const ps = (command: string) => shapeOf(command, { shell: 'powershell', main: true })?.kind ?? null;
      for (const c of [`Set-Content -Path "${PAD}/a.txt" -Value 'x'`, `Set-Content '${PAD}/a.txt' 'x, y'`, `'x' | Out-File -Append -FilePath:"${PAD}/a.txt" -Encoding utf8`]) expect(ps(c), c).toBeNull();
      for (const c of [
        'Set-Content a.txt x', `Set-Content "${PAD}/../../a.txt" x`, `Set-Content "${PAD}/a.txt","b.txt" x`, `Set-Content "${PAD}/a.txt" ,b.txt x`,
        `Set-Content "${PAD}/$n" x`, 'Set-Content @args', `Set-Content -Value "${PAD}/a.txt" b.txt`, `Set-Content -Whatever "${PAD}/a.txt" b.txt`, "'x' | Out-File",
      ]) expect(ps(c), c).toBe('file write by a cmdlet');
    });
    it('a quoted target outside the scratchpad, `>|` and `>& file` are file writes; a stream copy is none', () => {
      for (const shell of shells) for (const c of ['echo x > "a b.txt"', `echo x > "${PAD}/../a.txt"`, 'echo x >| a.txt', 'echo x >& a.txt']) expect(shapeOf(c, { shell })?.kind, `${shell} ${c}`).toBe('file write by redirect');
      for (const c of ['npm test >&2', 'npm test 2>&1', 'npm test 2>&-', 'npm test >& /dev/null', 'npm test 2>&1 | tail -5']) expect(shapeOf(c), c).toBeNull();
    });
    it('every shape gives the same text with the same switch, and the main session alone gets the added ones', async () => {
      for (const [command, tool] of [...MAIN_ONLY, ['echo x > a.txt', 'Bash'], ['echo x > a.txt', 'PowerShell']] as [string, string][]) {
        const r = await hook(command, { tool });
        expect(r?.reason, command).toMatch(/^DIALOG GUARD: a .* Instead: .*\n.*settings set guards\.promptShape off\.$/s);
        expect(r?.reason).not.toContain('Shell shape (');
      }
      for (const [command, tool] of MAIN_ONLY) expect(await hook(command, { tool, agent: 'a1' }), command).toBeNull();
    });
    it('guards.promptShape off turns every shape stop off: neither the shape check nor the push guard answers', async () => {
      (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
      const guard = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-shape-'));
      try {
        for (const [command, name] of [...MAIN_ONLY, ['echo x >> a.txt', 'Bash'], ['npm test | tee a.txt', 'Bash'], ["cat > a.txt <<'EOF'\nx\nEOF", 'Bash']] as [string, string][]) {
          expect(await hook(command, { tool: name, on: false }), command).toBeNull();
          expect(await hook(command, { tool: name, env: { QUEUE_PROMPT_SHAPE: 'off' } }), command).toBeNull();
          const r = guard.decideShell(
            { tool: { name, input: { command } }, agent: {}, cwd: dir, transcript: null },
            { k: { baseBranch: 'main', branchPrefix: 'queue/', remote: 'origin', root: dir, guards: { promptShape: false } }, guardedTypes: () => new Set(), git: () => null, dataFolder: () => dir, configFile: () => path.join(dir, 'queue.config.json'), env: {}, readEnvironment: () => null, logSecretRead: () => undefined },
          );
          expect(r.decision, command).toBeNull();
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it('PowerShell reads only the shapes marked for it: a backtick or $( there is no dialog shape', () => {
    expect(shapeOf('echo "$(Get-Date)"', { shell: 'powershell' })).toBeNull();
    expect(shapeOf('Write-Output `n', { shell: 'powershell' })).toBeNull();
  });

  it('lets plain commands through', () => {
    for (const ok of [
      'git status --short',
      "sed -i 's/^a$/b/' f.md",
      "sed -n '1,20p' f.md",
      "node --input-type=module -e \"import fs from 'node:fs'; console.log(fs.readFileSync('f','utf8'))\"",
      'npx vitest list --filesOnly | wc -l',
      'echo a << 3',
      // audit P0-4: printing is no file write, and grep -i next to a read-only script writes nothing
      "node -e \"process.stdout.write('hello')\"",
      "node -e \"process.stderr.write('x')\" | grep -i x",
      // U3 (audit 12.12 P0-2.2): single-quoted text is literal in bash
      "node -e 'console.log(`hi`)'",
      "grep -n '$(' a.sh",
      "grep -rn 'cat <<EOF' docs",
      "git commit -m 'fix `foo` and $(bar)' -- a.js",
      "sed -n '/`x`/p' f.md",
      "echo \"it's\" 'a `b`'",
      '',
    ]) expect(shapeOf(ok), ok).toBeNull();
    expect(shapeOf(undefined)).toBeNull();
  });

  it('every deny carries a way around', () => {
    expect(shapeOf('echo $(date)')?.fix).toMatch(/\w/);
  });

  it('TOKEN-9: a command substitution deny names the allowed commit form', () => {
    expect(shapeOf('git commit -m "$(cat m)" -- a.js')?.fix).toContain('git commit -m "<plain text, no backticks>" -- <paths>');
  });

  it('TOKEN-9: the deny text of a commit with substitution names the allowed form', async () => {
    const { promptShapeDeny } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');
    const d = promptShapeDeny(
      { tool: { name: 'Bash', input: { command: 'git commit -m "$(cat msg.txt)" -- a.js' } } },
      { env: {}, hasQueue: () => true, shapeOn: () => true },
    );
    expect(d?.reason).toContain('command substitution');
    expect(d?.reason).toContain('git commit -m "<plain text, no backticks>" -- <paths>');
  });

  it('TOKEN-9: the track, track-d, reviewer and triage prompts carry the shell shape rule', () => {
    const dir = path.resolve(__dirname, '../../../../plugin/agents');
    for (const f of ['track.md', 'track-d.md']) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(t, f).toContain('**Shell shapes');
      expect(t, f).toContain('git commit -m "<text>" -- <paths>');
      expect(t, f).toContain('**Edit anchors:**');
    }
    for (const f of ['reviewer.md', 'triage.md']) {
      expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).toMatch(/\$\(\.\.\.\)/);
    }
  });

  it('REVIEW-PUSH-LOW-1: each text that names info <id> --json says that --full prints all fields', () => {
    const plugin = path.resolve(__dirname, '../../../../plugin');
    for (const f of ['CLAUDE.queue.md', 'docs/orchestration.md', 'docs/queue/skill-queue-details.md'])
      expect(fs.readFileSync(path.join(plugin, f), 'utf8'), f).toMatch(/`ravenseat info <id> --json` \(`--full`: all fields\)/);
  });

  it('AGENT-SHELL-2: every agent file with Bash in its tools carries the shell shape rule', () => {
    const dir = path.resolve(__dirname, '../../../../plugin/agents');
    const withBash = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .filter((f) => /^tools:.*\bBash\b/m.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    expect(withBash).toEqual(expect.arrayContaining(['researcher.md', 'ask.md', 'reviewer-gap.md', 'reviewer-security.md']));
    // triage.md carries the TOKEN-9 wording inline (checked in the test above).
    for (const f of withBash.filter((x) => x !== 'triage.md')) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r?\n\s*/g, ' ');
      expect(t, f).toContain('**Shell shapes');
      expect(t, f).toContain('`$(...)`, backticks, heredocs');
    }
    // The researcher writes: with the Write tool, never a shell redirect.
    expect(fs.readFileSync(path.join(dir, 'researcher.md'), 'utf8').replace(/\r?\n\s*/g, ' ')).toContain('only with the Write tool, never a redirect');
  });

  it('AGENT-SHELL-2: track and track-d name the start block after READY and its Read-first use', () => {
    const dir = path.resolve(__dirname, '../../../../plugin/agents');
    for (const f of ['track.md', 'track-d.md']) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r?\n\s*/g, ' ');
      expect(t, f).toContain('After READY comes a start block');
      expect(t, f).toContain('skip Grep/Glob for files, symbols and tests the block already names');
    }
  });

  it('HOOK-SAFE-TRIM-1: command substitution suggests single quotes and temp task-output shell reads are denied', () => {
    expect(shapeOf('git commit -m "fix `foo`" -- a.js')?.fix).toContain("git commit -m 'fix `foo`' -- <paths>");
    for (const bad of [
      'tail -n 50 C:/Users/me/AppData/Local/Temp/claude/s/1/tasks/abc123.output',
      'grep -i error /tmp/claude/p/tasks/t1.output',
      'cat C:\\Users\\me\\AppData\\Local\\Temp\\claude\\x\\tasks\\run.output',
    ]) {
      const s = shapeOf(bad);
      expect(s?.kind, bad).toBe('temp task-output shell read');
      expect(s?.fix).toContain('Read tool');
    }
    expect(shapeOf('Get-Content C:\\Users\\me\\AppData\\Local\\Temp\\claude\\x\\tasks\\run.output', { shell: 'powershell' })?.kind).toBe(
      'temp task-output shell read',
    );
    // WEEKEND-LOW-3: the other shell readers of the same file, PowerShell's own search among them.
    const temp = 'C:/Users/me/AppData/Local/Temp/claude/x/tasks/run.output';
    for (const [bad, shell] of [
      [`Select-String -Path ${temp} -Pattern error`, 'powershell'],
      [`sls error ${temp}`, 'powershell'],
      [`findstr error ${temp}`, 'powershell'],
      [`tac ${temp}`, 'bash'],
      [`nl ${temp}`, 'bash'],
    ])
      expect(shapeOf(bad, { shell })?.kind, bad).toBe('temp task-output shell read');
    expect(shapeOf('Select-String -Path src/a.js -Pattern error', { shell: 'powershell' })).toBeNull();
    expect(shapeOf('grep -i error tests/sample.output')).toBeNull();
    expect(shapeOf('cat scratchpad/out.txt')).toBeNull();
  });
});
