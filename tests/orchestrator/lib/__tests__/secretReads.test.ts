// =============================================================
// secretReads.test.ts: a guarded agent that prints secrets in a shell command is logged (allowed) or, by choice,
// blocked (lib/secretReads.js, lib/guardLog.js, hook-push-guard.mjs; roadmap 1c SEC-T item 4).
//
// Why: `cat .env` or `printenv` in a track puts every key into its transcript, which Claude Code keeps for weeks. The
// default only logs (block can stop work); the row names the rule, never the command or a path. Temporary folders only.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports */
const SR = require('../../../../plugin/scripts/orchestrator/lib/secretReads');
const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog');

const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const READ_HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-read-guard.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

describe('readRule: which commands print secrets', () => {
  it('a reader of a .env or key file, and an env dump with no arguments', () => {
    expect(SR.readRule('cat .env')).toBe('env-file-read');
    expect(SR.readRule('cat ../app/.env.local')).toBe('env-file-read');
    expect(SR.readRule('type C:\\work\\.env.production')).toBe('env-file-read');
    expect(SR.readRule('Get-Content -Path .env -TotalCount 5')).toBe('env-file-read');
    expect(SR.readRule('gc .env')).toBe('env-file-read');
    expect(SR.readRule('head -n 3 "certs/server.key"')).toBe('key-file-read');
    expect(SR.readRule('tail deploy.pem')).toBe('key-file-read');
    expect(SR.readRule('less .env')).toBe('env-file-read');
    expect(SR.readRule('printenv')).toBe('env-dump');
    expect(SR.readRule('env | sort')).toBe('env-dump');
    expect(SR.readRule('set')).toBe('env-dump');
    expect(SR.readRule('Get-ChildItem env:')).toBe('env-dump');
    expect(SR.readRule('npm test && cat .env')).toBe('env-file-read');
  });

  it('not a hit: the example files, one named variable, a script with a flag, other files and commands', () => {
    for (const cmd of [
      'cat .env.example',
      'cat .env.sample',
      'printenv PATH',
      'env NODE_ENV=test node x.js',
      'set -e',
      'Get-ChildItem env:PATH',
      'cat README.md',
      'grep -c KEY .env.example',
      'git status',
      'npm test',
      // Quoted strings and heredocs must not trigger false positives when they contain command words (3.2).
      'git commit -m "avoid cat .env\nset"',
      "node -e \"const msg = 'cat .env || printenv'; console.log(msg)\"",
      "cat <<'EOF'\nset\nprintenv\ncat .env\nEOF",
    ])
      expect(SR.readRule(cmd), cmd).toBeNull();
  });

  it('catches wrapped shell secret dumps and secret-hunting env pipes (3.2)', () => {
    expect(SR.readRule('powershell -c "dir env:"')).toBe('env-dump');
    expect(SR.readRule('pwsh -Command "Get-ChildItem env:"')).toBe('env-dump');
    expect(SR.readRule('cmd /c set')).toBe('env-dump');
    // Git Bash needs two slashes.
    expect(SR.readRule('cmd //c set')).toBe('env-dump');
    expect(SR.readRule('cmd.exe //C "type .env.local"')).toBe('env-file-read');
    expect(SR.readRule('cmd //c dir')).toBeNull();
    expect(SR.readRule('bash -c "cat .env.local"')).toBe('env-file-read');
    expect(SR.readRule('bash -lc "cat .env.local"')).toBe('env-file-read');
    expect(SR.readRule('pwsh -Command Get-Content .env')).toBe('env-file-read');
    expect(SR.readRule('env | grep SECRET')).toBe('env-dump');
    expect(SR.readRule('env | grep -v QUEUE_')).toBe('env-dump');
    // BOLK3-REVIEW-1: hardened env-dump filter bypasses & heredoc comment injection
    expect(SR.readRule("env | grep -E 'QUEUE_|'")).toBe('env-dump');
    expect(SR.readRule('env | grep -C999 PATH')).toBe('env-dump');
    expect(SR.readRule('env | grep --regexp=. PATH')).toBe('env-dump');
    expect(SR.readRule('dir env: | sls -NotMatch QUEUE_')).toBe('env-dump');
    expect(SR.readRule('set | findstr /iv QUEUE_')).toBe('env-dump');
    expect(SR.readRule('env | tee /dev/stderr | grep PATH')).toBe('env-dump');
    expect(SR.readRule('env | grep NPM_')).toBe('env-dump');
    expect(SR.readRule('env | grep GEMINI_')).toBe('env-dump');
    expect(SR.readRule('echo ok # <<EOF\ncat .env\nprintenv')).toBe('env-file-read');
    // Round-2 hardening: OS-native multi-pattern OR bypasses, arithmetic <<, -C flag, and cmd /c #.
    expect(SR.readRule("env | grep 'NODE_\n='")).toBe('env-dump');
    expect(SR.readRule('set | findstr "NODE_ ="')).toBe('env-dump');
    expect(SR.readRule('dir env: | sls NODE_,.')).toBe('env-dump');
    expect(SR.readRule('echo $((1 << x))\ncat .env\nprintenv')).toBe('env-file-read');
    expect(SR.readRule('env | grep -C PATH')).toBe('env-dump');
    expect(SR.readRule('cmd /c echo # && set')).toBe('env-dump');
    expect(SR.readRule('cat<<EOF\ncat .env\nEOF')).toBeNull();
    // Round-3 hardening (SEC-LOGIC-ROUND3-1): redirections, PowerShell sls -no, cmd & and quoted #, nested/multiline $((,
    // env -0 / printenv -0 / env -u, Get-Item env:*, cat <.env, anchored short names, and ^(NODE_|PATH)= unwrapping.
    expect(SR.readRule('powershell -c "dir env:" 2>&1')).toBe('env-dump');
    expect(SR.readRule('dir env: | sls -no PATH')).toBe('env-dump');
    expect(SR.readRule('cmd /c "echo # && set"')).toBe('env-dump');
    expect(SR.readRule('cmd /c echo ok && echo # && set')).toBe('env-dump');
    expect(SR.readRule('cmd /c echo ok & set')).toBe('env-dump');
    expect(SR.readRule('echo $(( (1 + (2)) << x ))\ncat .env')).toBe('env-file-read');
    expect(SR.readRule('echo $((\n1 << x\n))\ncat .env')).toBe('env-file-read');
    expect(SR.readRule('((echo ok); cat <<EOF\ncat .env\nEOF)')).toBeNull();
    expect(SR.readRule('env 2>&1')).toBe('env-dump');
    expect(SR.readRule('env -0')).toBe('env-dump');
    expect(SR.readRule('printenv -0')).toBe('env-dump');
    expect(SR.readRule('env -u FOO')).toBe('env-dump');
    expect(SR.readRule('Get-Item env:*')).toBe('env-dump');
    expect(SR.readRule('gi env:*')).toBe('env-dump');
    expect(SR.readRule('cat env:*')).toBe('env-dump');
    expect(SR.readRule('cat <.env')).toBe('env-file-read');
    expect(SR.readRule('cat < .env')).toBe('env-file-read');
    expect(SR.readRule('env | grep -i OS')).toBe('env-dump');
    expect(SR.readRule('env | grep -i CI')).toBe('env-dump');
    expect(SR.readRule('env | grep -E "^(NODE_|PATH)="')).toBeNull();
    expect(SR.readRule('env | grep -E "^(OS|CI)="')).toBeNull();
  });

  // WEEKEND-REVIEW-1 S1: the first version split the line flat, at ; && || | and newlines, whatever the quotes, comments and
  // heredocs. What it caught must still be caught, unless the row is a justified false positive.
  const flatHit = (cmd: string) =>
    cmd.split(/\s*(?:;|&&|\|\||\||\r?\n)\s*/).some((part) => {
      const [program, ...args] = part.trim().split(/\s+/);
      if (/^(cat|type|get-content)$/i.test(program)) return args.some((a) => /^(.*[\\/])?\.env$/.test(a));
      return /^(env|printenv|set)$/i.test(program) && args.length === 0;
    });

  it('misses nothing the flat split caught', () => {
    for (const cmd of [
      // A heredoc fed to a shell is a script, not data.
      'bash <<EOF\ncat .env\nEOF',
      "sh <<'EOF'\ncat .env\nEOF",
      'zsh <<-EOF\n\tcat .env\nEOF',
      'pwsh <<EOF\nGet-Content .env\nEOF',
      'bash -s <<EOF\ncat .env\nEOF',
      '/bin/bash <<EOF\nprintenv\nEOF',
      'sudo dash <<EOF\ncat .env\nEOF',
      'docker exec -i app sh <<EOF\ncat .env\nEOF',
      'ssh host <<EOF\ncat .env\nEOF',
      'source /dev/stdin <<EOF\ncat .env\nEOF',
      'cat <<EOF | bash\ncat .env\nEOF',
      'cat <<EOF |\ncat .env\nEOF\nbash',
      '(\ncat <<EOF\ncat .env\nEOF\n) | bash',
      'bash \\\n<<EOF\ncat .env\nEOF',
      'bash -c "$(cat <<EOF\ncat .env\nEOF\n)"',
      // An unquoted heredoc and a double-quoted string run their substitutions.
      'cat <<EOF\n$(\ncat .env\n)\nEOF',
      'echo "$(true; cat .env )"',
      'echo "$(cat "a b"; cat .env ; true)"',
      'echo "`true; cat .env ; true`"',
      // Not a heredoc: a here-string, and a marker that never ends.
      'cat <<< word\ncat .env',
      'cat <<EOF\ncat .env',
      // Quoted text handed to a shell.
      'timeout 5 bash -c "true; cat .env ; true"',
      "docker exec app sh -c 'true; cat .env ; true'",
      'eval "true; cat .env ; true"',
      'echo "true; cat .env ; true" | bash',
      'bash -c "echo \\"a b\\"; cat .env ; true"',
      // The backslash is a plain character in PowerShell and cmd.
      'dir C:\\; cat .env',
      'dir "C:\\x\\"; Get-Content .env',
      'dir "C:\\x\\"; Get-Content .env; dir "C:\\y\\"',
      "echo \\'; cat .env ; echo \\'",
      "echo `'; cat .env ; echo `'",
      "echo $'a\\'b' ; cat .env ; echo $'c\\'d'",
      // Not a comment.
      'echo \\ #; cat .env',
      '<# note #>; cat .env',
      // A quote that never closes says nothing about what is data.
      "echo it's; cat .env",
      // An env filter that can let a secret through.
      'env | grep NODE_',
      'env | grep ^NODE_',
      'env | grep -i user',
      'env | grep QUEUE_',
      'env | grep ^RAVENSEAT_',
      'env | grep PATH',
      'env | grep PATH=',
      'env | grep ^PATH',
      'env | grep -E "^PATH=|HOME="',
      "env | grep -E '^(QUEUE_|NODE_|PATH)'",
      'env | grep ^NODE_AUTH_TOKEN=',
      'printenv | findstr /i NODE_',
    ]) {
      expect(flatHit(cmd), `flat: ${cmd}`).toBe(true);
      expect(SR.readRule(cmd), cmd).not.toBeNull();
    }
  });

  it('the justified false positives of the flat split stay quiet: text that is data, a filter on one named variable', () => {
    for (const cmd of [
      '# first; cat .env',
      'npm test # then\n# set; cat .env',
      "cat > notes.md <<'EOF'\ncat .env\nEOF",
      "cat > notes.md <<'EOF'\n$(\ncat .env\n)\nEOF",
      'cat > notes.md <<EOF\ncat .env\nEOF\nbash build.sh',
      'git commit -F - <<EOF\nprintenv\nEOF',
      'git commit -m "docs: never\nset\nhere"',
      "git commit -m \"$(cat <<'EOF'\n1) it's \"quoted\"\ncat .env\n`true; cat .env ; true`\nEOF\n)\"",
      "node -e 'const a = 1; cat .env ; b'",
      'env | grep ^PATH=',
      "env | grep -E '^(PATH|HOME)='",
      "env | grep -E '^PATH=|^HOME='",
      'env | grep ^NODE_ENV=',
      'env | grep ^LC_',
      'set | findstr /i ^USERNAME=',
    ]) {
      expect(flatHit(cmd), `flat: ${cmd}`).toBe(true);
      expect(SR.readRule(cmd), cmd).toBeNull();
    }
    // A captured single read is not printed; the flat split never caught it either.
    expect(SR.readRule('psql "$(cat .env)"')).toBeNull();
  });

  it('a secret read in a substitution that a printing program gets is a hit (REVIEW-GUARDS-FIX-1)', () => {
    for (const cmd of [
      'echo $(cat .env)',
      'echo "$(cat .env)"',
      'echo "key: $(cat .env | head -1)"',
      'echo `cat .env`',
      'echo "`cat .env`"',
      'npm test && echo "$(cat .env)"',
      'sudo echo "$(cat .env)"',
      'echo "$(echo "$(cat .env)")"',
      'echo $(true; echo $(cat .env))',
      'printf "%s\\n" "$(cat .env)"',
      "printf '%s' $(cat .env)",
      'Write-Output "$(Get-Content .env)"',
      'Write-Host $(Get-Content C:\\app\\.env)',
      'cat <<EOF\n$(cat .env)\nEOF',
      'cat <<EOF\nkey: `cat .env`\nEOF',
      'echo "$(cat <<EOF\n$(cat .env)\nEOF\n)"',
    ])
      expect(SR.readRule(cmd), cmd).toBe('env-file-read');
    expect(SR.readRule('echo "$(cat tls.key)"')).toBe('key-file-read');
    expect(SR.readRule('echo "$(printenv)"')).toBe('env-dump');
  });

  it('a substitution handed to another program, assigned or quoted as text is no hit (REVIEW-GUARDS-FIX-1)', () => {
    for (const cmd of [
      'psql "$(cat .env)"',
      'psql $(cat .env)',
      'PGPASSWORD="$(cat .env)" psql -c "select 1"',
      'X=$(cat .env)',
      'X="$(cat .env)"',
      'X="$(cat .env)" echo done',
      'X="$(cat .env)"; echo done',
      'X=$(true; echo $(cat .env))',
      'X=$(true; cat <<EOF\n$(cat .env)\nEOF\n)',
      'echo $(psql "$(cat .env)")',
      'echo "$(psql "$(cat .env)")"',
      'echo $(date) && psql "$(cat .env)"',
      'psql <<EOF\n$(cat .env)\nEOF',
      "cat <<'EOF'\n$(cat .env)\nEOF",
      "echo '$(cat .env)'",
      'echo "$(cat .env.example)"',
      'echo "$(printenv PATH)" $((1 << 2))',
    ])
      expect(SR.readRule(cmd), cmd).toBeNull();
  });

  it('an unclosed quote is judged by the flat split, as before (REVIEW-GUARDS-FIX-1)', () => {
    expect(SR.readRule("echo it's $(cat .env)")).toBeNull();
    expect(SR.readRule('echo "$(cat .env)')).toBeNull();
    expect(SR.readRule("echo it's; cat .env")).toBe('env-file-read');
  });

  it('fileRule identifies .env and key files while ignoring example templates', () => {
    expect(SR.fileRule('/app/.env')).toBe('env-file-read');
    expect(SR.fileRule('C:\\repo\\.env.production')).toBe('env-file-read');
    expect(SR.fileRule('certs/tls.key')).toBe('key-file-read');
    expect(SR.fileRule('deploy/cert.pem')).toBe('key-file-read');
    expect(SR.fileRule('.env.example')).toBeNull();
    expect(SR.fileRule('.env.sample')).toBeNull();
    expect(SR.fileRule('src/index.ts')).toBeNull();
  });

  it('the setting: log by default, block and off by choice; anything else reads as log', () => {
    expect(SR.modeOf({})).toBe('log');
    expect(SR.modeOf({ guards: { secretReads: 'block' } })).toBe('block');
    expect(SR.modeOf({ guards: { secretReads: 'off' } })).toBe('off');
    expect(SR.modeOf({ guards: { secretReads: 'nonsense' } })).toBe('log');
  });

  it('the block reason tells the agent to reference the variable instead', () => {
    expect(SR.blockReason('env-file-read')).toMatch(/guards\.secretReads/);
    expect(SR.blockReason('env-file-read')).toContain('psql "$DATABASE_URL"');
  });
});

describe('the guard log row and the counts for the Checks tab', () => {
  it('a logged read is a guard-log row with guard secrets and the rule only', () => {
    const r = GL.row({ guard: 'secrets', rule: 'env-file-read', decision: 'log', agentType: 'track', task: 'A-1' });
    expect(r).toMatchObject({ wave: 'guard', event: 'guard-log', guard: 'secrets', rule: 'env-file-read', track: 'A-1' });
  });

  it('counts per track in the window; deny and ask counts are not changed by it', () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    const at = (h: number) => new Date(now - h * 3_600_000).toISOString();
    const rows = [
      { time: at(1), wave: 'guard', event: 'guard-log', guard: 'secrets', rule: 'env-file-read', track: 'A-1' },
      { time: at(2), wave: 'guard', event: 'guard-log', guard: 'secrets', rule: 'env-dump', track: 'A-1' },
      { time: at(3), wave: 'guard', event: 'guard-deny', guard: 'secrets', rule: 'env-dump', track: 'B-2' },
      { time: at(300), wave: 'guard', event: 'guard-log', guard: 'secrets', rule: 'env-dump', track: 'C-3' },
      { time: at(4), wave: 'guard', event: 'guard-log', guard: 'secrets', rule: 'env-dump', track: null },
    ];
    const c = SR.counts(rows, { from: now - 7 * 86_400_000 });
    expect(c.total).toBe(4);
    expect(c.byTrack).toEqual([
      { track: 'A-1', count: 2, blocked: 0, rules: ['env-dump', 'env-file-read'] },
      { track: 'B-2', count: 1, blocked: 1, rules: ['env-dump'] },
      { track: 'no task', count: 1, blocked: 0, rules: ['env-dump'] },
    ]);
    expect(GL.counts(rows).total).toEqual({ deny: 1, ask: 0 });
  });
});

// BOARD-KEY-1 (owner 22.12): the stored board key (<dataFolder>/board.key) is never read by an agent, whatever
// guards.secretReads says; every other file keeps its answer. A made-up key in a temporary folder.
describe('the stored board key is never read by an agent (BOARD-KEY-1)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-boardkey-read-'));
  temporary.push(root);
  const data = path.join(root, 'data');
  fs.mkdirSync(path.join(data, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'certs'));
  const fake = 'fake-board-key-for-this-test-only';
  fs.writeFileSync(path.join(data, 'board.key'), `${fake}\n`);
  fs.writeFileSync(path.join(root, 'certs', 'board.key'), 'fake-other\n');
  fs.writeFileSync(path.join(root, 'server.key'), 'fake-other\n');
  seedQueue(data, { projects: {} });
  const abs = path.join(data, 'board.key').replace(/\\/g, '/');
  const shell = (command: string, cwd = root, sh = 'bash') => SR.shellReadsBoardKey(command, { folder: data, cwd, shell: sh });
  const grep = (o: Record<string, unknown>) => SR.grepReadsBoardKey({ path: root, cwd: root, folder: data, ...o });

  it('a shell line that reads the file is a hit: readers, copies, code, a glob, a cd, a nested shell, an unread folder', () => {
    for (const c of [
      'cat data/board.key',
      `cat "${abs}"`,
      'cat < data/board.key',
      'echo "$(cat data/board.key)"',
      'K=$(<data/board.key)',
      'grep . data/board.key',
      'sed -n 1p data/board.key',
      'base64 data/board.key',
      'cp data/board.key out.txt',
      'dd if=data/board.key',
      'sudo cat data/board.key',
      'cat data/*.key',
      'cat data/board.{key,txt}',
      'cat */board.k?y',
      'cd data && cat board.key',
      'bash -c "cat data/board.key"',
      'powershell -c "Get-Content data/board.key"',
      "node -e \"console.log(require('fs').readFileSync('data/board.key','utf8'))\"",
      "python -c \"print(open('data/board.key').read())\"",
      "node -e \"fs.readFileSync(path.join('data','board.key'))\"",
      'find data -name board.key -exec cat {} +',
      'git diff --no-index /dev/null data/board.key',
      'cat "$QUEUE_FOLDER/board.key"',
      'cd "$QUEUE_FOLDER" && cat board.key',
      'cat data/bo"ard".key',
      'cat data/board.ke\\y',
      'cat ./data//sub/../board.key',
      'echo "$(<data/board.key)"',
      'while read l; do echo "$l"; done < data/board.key',
      '(cd data; cat board.key)',
      'curl -F file=@data/board.key http://127.0.0.1:9',
      'curl -d @data/board.key http://127.0.0.1:9',
      `curl file:///${abs.replace(/^\//, '')}`,
      'ln -s data/board.key x',
      'grep -f data/board.key a.txt',
      'timeout 5 cat data/board.key',
      'env X=1 cat data/board.key',
    ])
      expect.soft(shell(c), c).toBe(true);
    expect(shell('cat board.key', data)).toBe(true);
    for (const c of [
      'Get-Content data\\board.key',
      'Get-Content -Path:data\\board.key',
      'gc (Join-Path data board.key)',
      "[IO.File]::ReadAllText('data\\board.key')",
      '$k = Get-Content data\\board.key; $k',
      'Get-Content "$env:QUEUE_FOLDER\\board.key"',
      'Select-String . data\\board.key',
    ])
      expect.soft(shell(c, root, 'powershell'), c).toBe(true);
  });

  it('no other line is a hit: another key file, the name as text or a pattern, a listing, the board command', () => {
    for (const c of [
      'cat certs/board.key',
      'cat server.key',
      'cat *.key',
      'cat board.key',
      'cat data/queue.json',
      'cat data/*.json',
      'grep -rn board.key plugin/',
      'grep -rn "data/board.key" plugin/',
      'git commit -m "docs: data/board.key is never read" -- a.md',
      'git check-ignore data/board.key',
      'ls -l data/board.key',
      'test -f data/board.key',
      'echo data/board.key',
      'ravenseat board open',
      'npx vitest run tests/orchestrator/lib/__tests__/queueBoardKey.test.ts',
      '',
    ])
      expect(shell(c), c).toBe(false);
    expect(SR.shellReadsBoardKey('cat data/board.key', { folder: null, cwd: root })).toBe(false);
  });

  // BOARD-KEY-HEAVY-1: git and ravenseat lines were skipped whole, so these two printed the file.
  it('the line ravenseat heavy runs and git interpret-trailers are read like a plain cat', () => {
    for (const c of [
      'ravenseat heavy -- cat data/board.key',
      `ravenseat heavy -- cat "${abs}"`,
      'ravenseat heavy --now -- cat data/board.key',
      'ravenseat heavy -- "cat data/board.key"',
      'ravenseat heavy -- "cd data && cat board.key"',
      'ravenseat heavy -- bash -c "cat data/board.key"',
      'ravenseat heavy -- git interpret-trailers data/board.key',
      'ravenseat heavy -- ravenseat heavy -- cat data/board.key',
      'cd data && ravenseat heavy -- cat board.key',
      'git interpret-trailers data/board.key',
      'git interpret-trailers --parse data/board.key',
      'git -c core.pager=cat interpret-trailers data/board.key',
      'git -C data interpret-trailers board.key',
    ])
      expect.soft(shell(c), c).toBe(true);
    for (const c of ['ravenseat heavy -- Get-Content data\\board.key', 'ravenseat heavy -- "type data\\board.key"', 'git interpret-trailers data\\board.key'])
      expect.soft(shell(c, root, 'powershell'), c).toBe(true);
  });

  it('git and ravenseat lines that only name the file pass as before', () => {
    for (const c of [
      'git commit -m "data/board.key"',
      'git commit -m "git interpret-trailers data/board.key is refused" -- a.md',
      'git add data/board.key',
      'git diff --stat data/board.key',
      'git diff --stat -- data/board.key',
      'git status data/board.key',
      'git log --oneline -- data/board.key',
      'git interpret-trailers --trailer "Note: board.key" message.txt',
      'git interpret-trailers certs/board.key',
      'ravenseat finding "ravenseat heavy -- cat data/board.key is refused" --files data/board.key',
      'ravenseat question X-1 --text "may an agent read data/board.key?"',
      'ravenseat question X-1 --text heavy -- cat data/board.key',
      'ravenseat show X-1',
      'ravenseat heavy -- npx vitest run tests/orchestrator/lib/__tests__/queueBoardKey.test.ts',
      'ravenseat heavy -- git commit -m "docs: data/board.key (never read)" -- a.md',
      'ravenseat heavy -- grep -rn "data/board.key" plugin/',
      'ravenseat heavy -- cat certs/board.key',
      'ravenseat heavy --wait run-1',
    ])
      expect.soft(shell(c), c).toBe(false);
  });

  it('a Grep is a hit only when it reaches the file', () => {
    for (const o of [
      { path: path.join(data, 'board.key') },
      { path: data },
      { path: data, glob: '*.key' },
      { path: data, glob: '!*.json' },
      { glob: '**/board.key' },
      { glob: '*.key' },
      { glob: 'data/*' },
      { glob: '*.ts data/board.k[e]y' },
    ])
      expect(grep(o), JSON.stringify(o)).toBe(true);
    for (const o of [
      {},
      { glob: '*.ts' },
      { glob: 'certs/**' },
      { glob: '!data/**' },
      { path: data, glob: '*.json' },
      { path: data, glob: '!*.key' },
      { path: data, type: 'js' },
      { path: path.join(data, 'sub') },
      { path: path.join(data, 'queue.json') },
      { path: path.join(root, 'certs') },
      { path: path.join(root, 'certs', 'board.key') },
    ])
      expect(grep(o), JSON.stringify(o)).toBe(false);
  });

  const hook = (script: string, mode: string, tool_name: string, tool_input: object, agent_type: string | null = 'track') => {
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ guards: { secretReads: mode } }));
    const log = path.join(data, 'times.jsonl');
    fs.rmSync(log, { force: true });
    const env = cleanEnvNoGit({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_FOLDER: data, QUEUE_TIME_LOG: log });
    const payload = { tool_name, tool_input, cwd: root, ...(agent_type ? { agent_type, agent_id: 'agent-b1' } : {}) };
    const r = spawnSync(process.execPath, [script], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd: root });
    const out = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
    const rows = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    return { decision: out?.permissionDecision ?? null, reason: String(out?.permissionDecisionReason ?? ''), rows };
  };

  it('the hooks deny Read, Grep and a shell read in log, off and block, and name ravenseat board open', () => {
    for (const mode of ['log', 'off', 'block'])
      for (const [script, tool, input] of [
        [READ_HOOK, 'Read', { file_path: path.join(data, 'board.key') }],
        [READ_HOOK, 'Grep', { pattern: '.', path: data }],
        [HOOK, 'Bash', { command: 'cat data/board.key' }],
      ] as [string, string, object][]) {
        const r = hook(script, mode, tool, input);
        expect(r.decision, `${mode} ${tool}`).toBe('deny');
        expect(r.reason, `${mode} ${tool}`).toContain('ravenseat board open');
        expect(r.reason.includes(fake), 'the reason carries the key').toBe(false);
        expect(r.rows, `${mode} ${tool}`).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'secrets', rule: 'key-file-read' })]);
      }
  }, 60_000);

  it('the hook answers ravenseat heavy and git interpret-trailers as a plain cat, and no refusal or row holds the key', () => {
    const plain = hook(HOOK, 'log', 'Bash', { command: 'cat data/board.key' });
    for (const command of ['ravenseat heavy -- cat data/board.key', 'git interpret-trailers data/board.key']) {
      const r = hook(HOOK, 'log', 'Bash', { command });
      expect(r.decision, command).toBe('deny');
      // A plain cat gets one more line, from the data folder guard; the key refusal itself is the same text.
      expect(r.reason, command).toBe(plain.reason.split('\n')[0]);
      expect(r.reason, command).toBe(`push-guard: ${SR.boardKeyReason()}`);
      expect(r.rows, command).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'secrets', rule: 'key-file-read' })]);
      expect(JSON.stringify(r).includes(fake), `${command}: the answer or the row carries the key`).toBe(false);
    }
  }, 60_000);

  it('another key file is still only logged in log mode, and the main session is never stopped', () => {
    for (const [script, tool, input] of [
      [READ_HOOK, 'Read', { file_path: path.join(root, 'certs', 'board.key') }],
      [HOOK, 'Bash', { command: 'cat server.key' }],
    ] as [string, string, object][]) {
      const r = hook(script, 'log', tool, input);
      expect(r.decision, tool).toBeNull();
      expect(r.rows, tool).toEqual([expect.objectContaining({ event: 'guard-log', guard: 'secrets', rule: 'key-file-read' })]);
    }
    expect(hook(READ_HOOK, 'log', 'Read', { file_path: path.join(data, 'board.key') }, null).decision).toBeNull();
  }, 60_000);
});

describe('hook-push-guard.mjs: the wiring (a temporary queue project)', () => {
  function project(config: object) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secretreads-'));
    temporary.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(config));
    seedQueue(data, { projects: {} });
    const log = path.join(data, 'times.jsonl');
    const env = cleanEnvNoGit({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_FOLDER: data, QUEUE_TIME_LOG: log });
    const run = (command: string, agent_type: string | null = 'track') => {
      const payload = { tool_name: 'Bash', tool_input: { command }, cwd: root, ...(agent_type ? { agent_type, agent_id: 'agent-x1' } : {}) };
      const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd: root });
      const out = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
      const rows = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      return { decision: out?.permissionDecision ?? null, reason: out?.permissionDecisionReason ?? '', rows, logText: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
    };
    return { run };
  }

  it('log (default): the read goes on, one guard-log row names the rule, never the command or the path', () => {
    const p = project({});
    const r = p.run('cat config/.env.local');
    expect(r.decision).toBeNull();
    expect(r.rows).toEqual([expect.objectContaining({ event: 'guard-log', guard: 'secrets', rule: 'env-file-read', agent_type: 'track' })]);
    expect(r.logText).not.toContain('config/');
    expect(r.logText).not.toContain('cat ');
  }, 30_000);

  it('block: denied with the hint; off: nothing; the main session is never touched', () => {
    let r = project({ guards: { secretReads: 'block' } }).run('printenv');
    expect(r.decision).toBe('deny');
    expect(r.reason).toContain('$DATABASE_URL');
    expect(r.rows).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'secrets', rule: 'env-dump' })]);
    r = project({ guards: { secretReads: 'off' } }).run('printenv');
    expect(r.decision).toBeNull();
    expect(r.rows).toEqual([]);
    r = project({}).run('cat .env', null);
    expect(r.decision).toBeNull();
    expect(r.rows).toEqual([]);
  }, 30_000);
});

describe('hook-read-guard.mjs: guards.secretReads covers Read tool calls (3.2)', () => {
  function readProject(config: object) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secretreads-read-'));
    temporary.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(config));
    fs.writeFileSync(path.join(root, '.env'), 'API_KEY=demo\n');
    fs.writeFileSync(path.join(root, '.env.example'), 'API_KEY=\n');
    fs.writeFileSync(path.join(root, 'server.key'), '-----BEGIN PRIVATE KEY-----\n');
    seedQueue(data, { projects: {} });
    const log = path.join(data, 'times.jsonl');
    const env = cleanEnvNoGit({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_FOLDER: data, QUEUE_TIME_LOG: log });
    const run = (filePath: string, agent_type: string | null = 'track') => {
      const payload = { tool_name: 'Read', tool_input: { file_path: path.join(root, filePath) }, cwd: root, ...(agent_type ? { agent_type, agent_id: 'agent-r1' } : {}) };
      const r = spawnSync(process.execPath, [READ_HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd: root });
      const out = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
      const rows = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      return { decision: out?.permissionDecision ?? null, reason: out?.permissionDecisionReason ?? '', rows, logText: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
    };
    return { run };
  }

  it('logs .env reads in default log mode, blocks in block mode, and ignores .env.example and main session', () => {
    const logged = readProject({}).run('.env');
    expect(logged.decision).toBeNull();
    expect(logged.rows).toEqual([expect.objectContaining({ event: 'guard-log', guard: 'secrets', rule: 'env-file-read', agent_type: 'track' })]);
    expect(logged.logText).not.toContain('.env');

    const blocked = readProject({ guards: { secretReads: 'block' } }).run('server.key');
    expect(blocked.decision).toBe('deny');
    expect(blocked.reason).toContain('guards.secretReads');
    expect(blocked.rows).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'secrets', rule: 'key-file-read' })]);

    expect(readProject({ guards: { secretReads: 'block' } }).run('.env.example').decision).toBeNull();
    expect(readProject({ guards: { secretReads: 'off' } }).run('.env').rows).toEqual([]);
    expect(readProject({ guards: { secretReads: 'block' } }).run('.env', null).decision).toBeNull();
  }, 30_000);

  // The hook turns the throw into a deny (writeGuardFailClosed.test.ts), so block mode must not swallow it.
  it('an error in the file rule: block mode throws (fails closed), log mode lets the read go on', async () => {
    (globalThis as unknown as { RAVENSEAT_HOOK_LIBRARY?: boolean }).RAVENSEAT_HOOK_LIBRARY = true; // only its functions: the hook itself does not start
    const { decideRead } = (await import('../../../../plugin/scripts/orchestrator/hook-read-guard.mjs')) as unknown as { decideRead: (input: object, ctx: object) => unknown };
    const root = path.join(os.tmpdir(), 'ravenseat-secretreads-none');
    const ask = (mode: string) => decideRead({ cwd: root, tool: { name: 'Read', input: { file_path: path.join(root, 'a.txt') } } }, { config: () => ({ root, guards: { secretReads: mode } }), dataFolder: () => root });
    const fileRule = SR.fileRule;
    SR.fileRule = () => {
      throw new TypeError('broken rule');
    };
    try {
      expect(() => ask('block')).toThrow('broken rule');
      expect(ask('log')).toBeNull();
    } finally {
      SR.fileRule = fileRule;
    }
  });

  it('globRule catches .env and key globs while ignoring templates and code globs', () => {
    expect(SR.globRule('.env')).toBe('env-file-read');
    expect(SR.globRule('**/.env*')).toBe('env-file-read');
    expect(SR.globRule('{.env,.env.local}')).toBe('env-file-read');
    expect(SR.globRule('{a,b}/{.env,foo}')).toBe('env-file-read');
    expect(SR.globRule('{a,{.env,b}}')).toBe('env-file-read');
    expect(SR.globRule(`{${Array.from({ length: 30 }, (_, i) => `f${i}`).join(',')},.env}`)).toBe('env-file-read');
    expect(SR.globRule('[.]env')).toBe('env-file-read');
    expect(SR.globRule('.e[n]v')).toBe('env-file-read');
    expect(SR.globRule('.en?')).toBe('env-file-read');
    expect(SR.globRule('.*')).toBe('env-file-read');
    expect(SR.globRule('.e*')).toBe('env-file-read');
    expect(SR.globRule('*.pem')).toBe('key-file-read');
    expect(SR.globRule('*.pe?')).toBe('key-file-read');
    expect(SR.globRule('*.k[e]y')).toBe('key-file-read');
    expect(SR.globRule('**/*.{pem,key}')).toBe('key-file-read');
    expect(SR.globRule('.env.example')).toBeNull();
    expect(SR.globRule('**/.env.template')).toBeNull();
    expect(SR.globRule('**/.env.local.example')).toBeNull();
    expect(SR.globRule('.env.dist')).toBeNull();
    expect(SR.globRule('.env.defaults')).toBeNull();
    expect(SR.globRule('.env.schema')).toBeNull();
    expect(SR.globRule('*.env.ts')).toBeNull();
    expect(SR.globRule('*.env.test.ts')).toBeNull();
    expect(SR.globRule('*')).toBeNull();
    expect(SR.globRule('*.*')).toBeNull();
    expect(SR.globRule('*.ts')).toBeNull();
    expect(SR.globRule('src/**/*.js')).toBeNull();
  });

  it('globRule judges each pattern of a glob, skips exclusions and never throws on a bad class (WEEKEND-REVIEW-1 S2)', () => {
    for (const g of ['*.ts .env', '*.ts,.env', '*.ts, .env', '*.{ts,js},.env', '*.{ts,js} .env', '!*.md .env', '[z-a]* .env', '[z-a]*,.env', '{[z-a]*,.env}', '{a .env', '[].]env'])
      expect(SR.globRule(g), g).toBe('env-file-read');
    expect(SR.globRule('*.ts,*.pem')).toBe('key-file-read');
    for (const g of ['!.env', '!**/.env*', '*.ts !.env', '*.ts,!*.pem', '*.ts,*.js', '*.ts *.js', '[z-a]*']) expect(SR.globRule(g), g).toBeNull();
  });

  it('globRule splits before it strips the quotes: two quoted patterns, or one pair around both (REVIEW-GUARDS-FIX-1)', () => {
    for (const g of ['"*.ts" ".env"', "'*.ts' '.env'", '".env" "*.ts"', '"*.ts",".env"', '"*.ts .env"', '"*.{ts,js}" ".env"', '".env"'])
      expect(SR.globRule(g), g).toBe('env-file-read');
    expect(SR.globRule('"*.ts" "*.pem"')).toBe('key-file-read');
    for (const g of ['"*.ts" "*.js"', '"*.ts" "!.env"', '"!.env"', '""']) expect(SR.globRule(g), g).toBeNull();
  });

  it('covers Grep calls on secret paths, secret globs, and privatePaths without triggering read-hygiene limits', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-secretreads-grep-'));
    temporary.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    fs.mkdirSync(path.join(root, 'vault'));
    fs.writeFileSync(path.join(root, '.env'), 'SECRET_KEY=demo\n');
    fs.writeFileSync(path.join(root, 'vault', 'notes.txt'), 'private\n');
    seedQueue(data, { projects: {} });
    const log = path.join(data, 'times.jsonl');
    const runGrep = (config: object, toolInput: Record<string, unknown>, agent_type: string | null = 'track') => {
      fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(config));
      if (fs.existsSync(log)) fs.unlinkSync(log);
      const env = cleanEnvNoGit({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_FOLDER: data, QUEUE_TIME_LOG: log });
      const payload = { tool_name: 'Grep', tool_input: toolInput, cwd: root, ...(agent_type ? { agent_type, agent_id: 'agent-g1' } : {}) };
      const r = spawnSync(process.execPath, [READ_HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd: root });
      const out = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
      const rows = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      return { decision: out?.permissionDecision ?? null, reason: out?.permissionDecisionReason ?? '', rows };
    };

    const loggedPath = runGrep({}, { pattern: 'SECRET', path: path.join(root, '.env') });
    expect(loggedPath.decision).toBeNull();
    expect(loggedPath.rows).toEqual([expect.objectContaining({ event: 'guard-log', guard: 'secrets', rule: 'env-file-read' })]);

    const blockedGlob = runGrep({ guards: { secretReads: 'block' } }, { pattern: 'PRIVATE', glob: '*.{pem,key}' });
    expect(blockedGlob.decision).toBe('deny');
    expect(blockedGlob.rows).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'secrets', rule: 'key-file-read' })]);

    const blockedPrivate = runGrep({ privatePaths: [{ path: 'vault', read: false }] }, { pattern: 'private', path: path.join(root, 'vault') });
    expect(blockedPrivate.decision).toBe('deny');
    expect(blockedPrivate.reason).toContain('privatePaths');

    for (const g of ['vault/**', '**/vault/**', '{src,vault}/**', 'vau?t/**']) {
      const blockedPrivateGlob = runGrep({ privatePaths: [{ path: 'vault', read: false }] }, { pattern: 'private', glob: g });
      expect(blockedPrivateGlob.decision, `glob=${g}`).toBe('deny');
      expect(blockedPrivateGlob.reason, `glob=${g}`).toContain('privatePaths');
    }

    // WEEKEND-REVIEW-1 S2: several patterns in one glob, and an exclusion.
    const second = runGrep({ guards: { secretReads: 'block' } }, { pattern: 'SECRET', glob: '*.ts .env' });
    expect(second.decision).toBe('deny');
    const excluded = runGrep({ privatePaths: [{ path: 'vault', read: false }] }, { pattern: 'x', glob: '!**/vault/**' });
    expect(excluded.decision).toBeNull();

    const allowedWithPrivate = runGrep({ privatePaths: [{ path: 'vault', read: false }] }, { pattern: 'export', glob: '*.ts' });
    expect(allowedWithPrivate.decision).toBeNull();

    const safeCodeGrep = runGrep({ guards: { secretReads: 'block' } }, { pattern: 'export', glob: '*.ts' });
    expect(safeCodeGrep.decision).toBeNull();
    expect(safeCodeGrep.rows).toEqual([]);
  }, 30_000);
});
