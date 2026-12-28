// =============================================================
// machines/setup.mjs: add, list and remove another machine (MACH-SETUP-1). The user's page: plugin/docs/machines.md.
//
//   add(args)       <name> <user@host> [--fingerprint <SHA256:...>]. It can be run again at any point: each step looks at
//                   what is there and does the rest
//   list(args)      what is stored here. Asks no machine
//   remove(args)    <name>. Refused while a task runs there, which is while launch.mjs keeps run.json in the folder
//   readyOf(link)   { at, clients } once a test task came home, else null. launch.mjs asks this before it sends a task
//   checkedOf(link) what the last add found of each client: there or not, signed in or not. panel.mjs shows it
//
// NO QUESTION IS READ. add can be run from a chat, where nobody can type an answer: it says the command that goes on, and ends.
// NOTHING IS STORED OR SENT before the user has given the fingerprint back (writeLink in ssh.mjs decides that).
// READY means one thing: a test task with that client was started there, its connection was cut on purpose, it was still
// running at the next contact, and its commit came home the way a real task's does. A status command can say yes where a run
// fails, and no where a key in a variable works, so its "unknown" goes on to the test task.
// The user's own SSH sign-in is used once, to add our key line. That call is held to the approved identity too.
// Node built-ins, ssh and git only. Tested in tests/orchestrator/lib/__tests__/machinesSetup.test.ts.
// =============================================================
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bringHome } from './home.mjs';
import { ALIAS, addKeyOnWindows, checkTarget, gitEnv, readLink, removeLink, run, writeLink } from './ssh.mjs';

const NODE_MIN = 20; // as Ravenseat itself (package.json engines)
const PAUSE_MS = 5000; // after the cut: long enough for the other machine to end what belongs to the session
const TRIAL_MS = 5 * 60_000;
const TRIES = 3;
const PROJECT = 'ravenseat-setup';
const HOME_FILE = 'came-home.txt';
const SCRIPT = 'test-task.sh';
// The wait keeps the client busy over the cut. The rest is what a task does: change a file and commit it.
const SCRIPT_TEXT = `sleep 25\necho ok > ${HOME_FILE}\ngit add ${HOME_FILE}\ngit commit -q -m "Ravenseat test task"\n`;
const MISSION = `This is a connection test. In this folder, run exactly this one command, in the foreground, and wait until it ends (about 25 seconds): sh ${SCRIPT}\nDo nothing else. Then answer: done\n`;

/** The same for Windows, where only some clients have an sh: node is there in any case. */
const ON_WINDOWS = {
  script: 'test-task.cjs',
  text: `const { execFileSync } = require('node:child_process');\nsetTimeout(() => {\n  require('node:fs').writeFileSync('${HOME_FILE}', 'ok\\n');\n  for (const args of [['add', '${HOME_FILE}'], ['commit', '-q', '-m', 'Ravenseat test task']]) execFileSync('git', args, { windowsHide: true });\n}, 25_000);\n`,
};
const taskFor = (platform) => (platform === 'win32' ? { ...ON_WINDOWS, mission: MISSION.replace(`sh ${SCRIPT}`, `node ${ON_WINDOWS.script}`) } : { script: SCRIPT, text: SCRIPT_TEXT, mission: MISSION });

/** How each client is started there: with full access, as a task is, since nobody can answer a question. */
const CLIENTS = {
  claude: { label: 'Claude Code', program: 'claude', args: ['-p', '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose'] },
  codex: { label: 'Codex', program: 'codex', args: ['exec', '--json', '--sandbox', 'danger-full-access', '-c', 'approval_policy=never', '-'] },
  antigravity: { label: 'Antigravity', program: 'agy', args: ['--dangerously-skip-permissions', '--output-format', 'stream-json', '-p', MISSION] }, // reads no mission on stdin
};
const labels = (ids) => ids.map((id) => CLIENTS[id].label).join(', ');

// ---- The lines that help ------------------------------------------------------------------------------------------------------

const ON_IT = 'Connect to that machine with SSH as that user and run:';
const CODE_BACK = 'Open the address it shows on your own computer and paste the code back.';
const DECIDES = 'Then run add again; the test task decides if it works over SSH';

/** From docs/reports/MACH-SIGNIN-1.md, which has the source of each command. */
const SIGN_IN = {
  claude: (mac) =>
    `Claude Code is not signed in over SSH. ${ON_IT} claude auth login. ${CODE_BACK} ` +
    (mac
      ? 'Still not signed in? Run: security unlock-keychain ~/Library/Keychains/login.keychain-db, then start claude and use /logout and /login. ' +
        `${DECIDES}. The unlock may not reach the new SSH session that add opens. If add still says not signed in, do not repeat these steps: run claude setup-token, ` +
        "set the token it prints as CLAUDE_CODE_OAUTH_TOKEN in that user's shell profile on that machine, and run add again."
      : `${DECIDES}.`),
  codex: (mac) =>
    `Codex is not signed in over SSH. ${ON_IT} codex login --device-auth. If it is refused, turn on device code sign-in in your ChatGPT security settings, ` +
    `or ask your workspace admin. ${DECIDES}${mac ? ', also with a locked keychain' : ''}.`,
  antigravity: (mac, win) =>
    `Antigravity is not signed in over SSH. ${ON_IT} agy login --no-browser. ${CODE_BACK} Check with: agy login --status. ${DECIDES}` +
    (mac
      ? ', also with a locked keychain.'
      : `. Still not signed in? ${win ? 'Then' : 'The SSH session may have no Secret Service, the place where Antigravity keeps its login. Then'} use a Gemini API key: ` +
        'put "modelProvider": "gemini" in ~/.gemini/antigravity-cli/settings.json (a new file: {"modelProvider": "gemini"}), ' +
        `set GEMINI_API_KEY ${win ? 'as an environment variable of that user in Windows' : "in that user's shell profile on that machine"}, and run add again.`),
};
const ROOT =
  'Claude Code with full access cannot run as root. Connect with a normal user account on that machine, sign in there, and run add again. ' +
  'A separate account for this is advised, not required.';

/** Text from the other machine on one line, without control characters. */
const oneLine = (text, max = 300) => String(text ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(-max);

/** How the SSH server is turned on in Windows, as docs/machines.md has it. */
const SSHD =
  'in PowerShell as administrator: Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0; Set-Service sshd -StartupType Automatic; Start-Service sshd';

const notFound = (program, seen, win) =>
  win ?
  `${program} was not found over SSH. Path there: ${oneLine(seen, 1500) || 'not seen'}. If it is installed, add its folder to Path under Environment Variables in Windows there, and restart the SSH server, ` +
  'which keeps the old one (PowerShell as administrator: Restart-Service sshd); if not, install it. Then run add again.' :
  `${program} was not found over SSH. PATH there: ${oneLine(seen, 1500) || 'not seen'}. If it is installed, add its folder to PATH in ~/.zshrc (zsh) or ~/.bashrc (bash) of that user; ` +
  'if not, install it. Then run add again.';
const oldNode = (version) => `node there is ${version ? `version ${version}, which is too old` : 'too old to run our script'}: ${NODE_MIN} or newer is needed. Install it on that machine, then run add again.`;

/** The one line for a call that failed: what was seen, and what to do. */
export function failureLine({ code, why, path: seen, said }, win = false) {
  const seenWhy = String(why).replace(/\.$/, '');
  if (code === 'unreachable') {
    if (/refused/i.test(why))
      return `${seenWhy}. No SSH server answers there. On a Mac: turn on System Settings > General > Sharing > Remote Login, and allow this user. On Windows, ${SSHD}. On Linux (Debian, Ubuntu): sudo apt install openssh-server`;
    if (/resolve|not known|no address/i.test(why)) return `${seenWhy}. That name is not known here: check the spelling, or use the machine's IP address.`;
    if (/in time|timed out|no route|unreachable/i.test(why)) return `${seenWhy}. It is asleep, off or on another network: wake it, check the address, then run add again. A Windows PC with no SSH server gives this too. To turn it on, ${SSHD}.`;
    return `${seenWhy}. Run add again when the machine can be reached.`;
  }
  if (code === 'no-node') return notFound('node', seen, win);
  // A node from before our script was possible stops on the script itself. Newer ones say their version then.
  if (code === 'no-answer' && /SyntaxError|Cannot find module '(?:node:|fs\/promises)/.test(said ?? '')) return oldNode(/Node\.js v([\d.]+)/.exec(said)?.[1]);
  if (code === 'no-program') return `${seenWhy}. Install OpenSSH on this computer, then run add again.`;
  if (code === 'no-answer' || code === 'bad-answer') return `${seenWhy}. Sign in there with SSH and look for an error in that user's ${win ? 'PowerShell profile' : 'shell start files'}, then run add again.`;
  if (code === 'failed') return `${seenWhy}. Fix that on that machine, then run add again.`;
  return why; // the others name the way on themselves
}

// ---- What the commands work with ----------------------------------------------------------------------------------------------

/** Runs git and never throws: { code, out, err }, code null when it did not start or was stopped. */
function runGit(cwd, args, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
  const safe = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'commit.gpgsign=false', 'core.autocrlf=false', 'user.name=Ravenseat', 'user.email=setup@ravenseat.invalid'];
  const o = { cwd, env: { ...clean, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env }, windowsHide: true, timeout: TRIAL_MS };
  return new Promise((resolve) => {
    execFile('git', [...safe.flatMap((s) => ['-c', s]), ...args], o, (e, out, err) =>
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out: out.trim(), err: err || (e?.message ?? '') }),
    );
  });
}

const DEPS = {
  home: os.homedir(),
  user: os.userInfo().username,
  start: spawn,
  git: runGit,
  bringHome,
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: Date.now,
  /** What a run left over there, in words. The commits are looked for in the project we are in. */
  whatIsThere: async (state) => (await import('./control.mjs')).whatIsThere(state, process.cwd()),
  out: (line) => console.log(line),
};

/** The defaults with what a test passes in. Each call to the other machine uses the same `start`, so a test reaches none. */
function withDeps(deps) {
  const d = { ...DEPS, ...deps };
  return { ...d, run: (link, verb, runId, input, o) => run(link, verb, runId, input, { start: d.start, ...o }) };
}

const readyFile = (link) => path.join(link.dir, 'ready.json');

/** { at, clients }: the clients whose test task came home from this machine, or null. */
export function readyOf(link) {
  try {
    const { at, clients } = JSON.parse(fs.readFileSync(readyFile(link), 'utf8'));
    const known = clients.filter((c) => Object.hasOwn(CLIENTS, c));
    return known.length ? { at, clients: known } : null;
  } catch {
    return null; // error-ignored: none, or half written: not ready, and add tries it again
  }
}

function keepReady(link, clients, d) {
  if (clients.length) fs.writeFileSync(readyFile(link), `${JSON.stringify({ v: 1, at: new Date(d.now()).toISOString(), clients })}\n`, { mode: 0o600 });
  else fs.rmSync(readyFile(link), { force: true });
}

const checkedFile = (link) => path.join(link.dir, 'checked.json');

/** Keeps what the check said of each client, for the board (panel.mjs). Only our own words of it, since it comes from there. */
function keepChecked(link, seen, d) {
  const word = (v) => (['yes', 'no'].includes(v) ? v : 'unknown');
  const clients = Object.fromEntries(Object.keys(CLIENTS).map((id) => [id, { found: word(seen?.[id]?.found), signed_in: word(seen?.[id]?.signed_in) }]));
  fs.writeFileSync(checkedFile(link), `${JSON.stringify({ v: 1, at: new Date(d.now()).toISOString(), clients })}\n`, { mode: 0o600 });
}

/** { at, clients: { <id>: { found, signed_in } } } from the last `add` that could check the machine, or null. */
export function checkedOf(link) {
  try {
    const { at, clients } = JSON.parse(fs.readFileSync(checkedFile(link), 'utf8'));
    return clients && typeof clients === 'object' ? { at, clients } : null;
  } catch {
    return null; // error-ignored: checked before this was kept, or half written: not known, and the next add writes it
  }
}

// ---- Our key line -------------------------------------------------------------------------------------------------------------

/** What the user pastes there when their own sign-in does not work from here. The key line has no quote in it. */
const pasteLine = (line) => `umask 077; mkdir -p ~/.ssh; printf '\\n%s\\n' '${line}' >> ~/.ssh/authorized_keys`;

/** The same for Windows, in PowerShell. The first is for an administrator, whose keys are in a file only administrators may open. */
const pasteWindows = (line) => [
  `$f = "$env:ProgramData\\ssh\\administrators_authorized_keys"; Add-Content -Path $f -Value '', '${line}'; icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'`,
  `New-Item -ItemType Directory -Force "$HOME\\.ssh" | Out-Null; Add-Content -Path "$HOME\\.ssh\\authorized_keys" -Value '', '${line}'`,
];

const ADD_KEY = `exec sh -c 'umask 077; mkdir -p ~/.ssh && IFS= read -r line && { grep -qxF -- "$line" ~/.ssh/authorized_keys 2>/dev/null || printf "\\n%s\\n" "$line" >> ~/.ssh/authorized_keys; }'`;

/**
 * Adds our line with the user's own SSH settings and keys. True when it worked. The options on the command line win over the
 * user's settings: only the approved identity, no connection that is open already (its identity was not checked by us), no
 * question, nothing forwarded. known_hosts is ours: the call is made in its folder.
 */
function addKey(link, d) {
  const options = [
    'IgnoreUnknown=KnownHostsCommand', `HostKeyAlias=${ALIAS}`, 'StrictHostKeyChecking=yes', 'UserKnownHostsFile=known_hosts', 'GlobalKnownHostsFile=known_hosts', 'KnownHostsCommand=none',
    'VerifyHostKeyDNS=no', 'UpdateHostKeys=no', 'BatchMode=yes', 'ControlMaster=no', 'ControlPath=none', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no',
    'RemoteCommand=none', 'ConnectTimeout=10',
  ];
  const { user, host } = checkTarget(`${link.user}@${link.host}`); // no option can hide in it
  const { command, input } = link.system === 'windows' ? addKeyOnWindows(link.line) : { command: ADD_KEY, input: `${link.line}\n` };
  return new Promise((resolve) => {
    const child = d.start('ssh', ['-T', ...options.flatMap((o) => ['-o', o]), `${user}@${host}`, command], { cwd: link.dir, shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => child.kill(), 30_000);
    const done = (ok) => {
      clearTimeout(timer);
      resolve(ok);
    };
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
    child.stdin.on('error', () => {}); // error-ignored: ssh ended first, and its exit code says so
    child.stdin.end(input);
  });
}

/** Puts worker.mjs there, and first our key line when the machine does not let us in. */
async function install(link, d) {
  const source = fs.readFileSync(new URL('worker.mjs', import.meta.url), 'utf8');
  const put = () => d.run(link, 'install', undefined, { source });
  const first = await put();
  if (first.code !== 'sign-in' || !(await addKey(link, d))) return first;
  const second = await put();
  if (second.ok) d.out('Our key line was added there with your own SSH sign-in.');
  return second;
}

// ---- The test task --------------------------------------------------------------------------------------------------------------

/** Ends and removes an earlier or failed test run. Null, or the answer that says why it could not. */
async function clearRun(link, runId, d) {
  let r = await d.run(link, 'clean', runId);
  if (r.code === 'running') {
    await d.run(link, 'stop', runId);
    r = await d.run(link, 'clean', runId);
  }
  return r.ok ? null : r;
}

/** Follows a run through a connection that is cut: { state, words, early }, { dropped: true } or { line }. */
async function throughCut(link, runId, d) {
  let from = 0;
  let words = '';
  let failed = 0; // in a row: an answer in between starts the count again
  const take = (a) => {
    if (a.ok) failed = 0;
    if (typeof a.data === 'string') words = (words + Buffer.from(a.data, 'base64').toString('utf8')).slice(-20_000);
    if (Number.isSafeInteger(a.next)) from = a.next;
  };
  // early: it had ended before the next contact, so nothing shows that it can live through a cut.
  const ended = (state, early) => (state.reason === 'crashed' || (state.reason === 'failed' && state.signal) ? { dropped: true } : { state, words, early });

  const cut = new AbortController();
  const onAnswer = (a) => {
    take(a);
    if (a.ok && !a.end) cut.abort(); // the worker follows the run: this is the moment to drop it
  };
  const first = await d.run(link, 'read', runId, { from }, { signal: cut.signal, limitMs: 60_000, onAnswer });
  if (first.ok && first.end) return ended(first.state, true);
  if (first.code !== 'stopped') return { line: failureLine(first, link.system === 'windows') };
  await d.wait(PAUSE_MS);

  const until = d.now() + TRIAL_MS;
  let alive = false; // seen running after the cut
  for (;;) {
    const r = alive ? await d.run(link, 'read', runId, { from }, { limitMs: Math.max(1000, until - d.now()), onAnswer: take }) : await d.run(link, 'state', runId);
    if (r.ok && r.state?.status === 'ended') {
      if (!alive) await d.run(link, 'read', runId, { from }, { limitMs: 60_000, onAnswer: take }); // its last words, for the line
      return ended(r.state, !alive);
    }
    if (!r.ok && r.code !== 'unreachable') return { line: failureLine(r, link.system === 'windows') };
    if (d.now() >= until) return { line: `The test task was not done after ${TRIAL_MS / 60_000} minutes, so it was stopped. Run add again; if it happens again, try the client by hand on that machine.` };
    if (r.ok) {
      alive = true;
      failed = 0;
    } else if (++failed === TRIES) return { line: failureLine(r) };
    else await d.wait(PAUSE_MS);
  }
}

const SIGN_IN_ERROR = /not (?:logged|signed) in|run \/login|\b401\b|unauthori[sz]ed|authentication (?:required|failed|error)|authentication_error|invalid api key|sign in again|token has expired/i;

/** Sends, starts, drops, connects again and brings home. Null when it came home, else the line that helps. */
async function trial(link, id, { platform }, d) {
  const { label, program, args } = CLIENTS[id];
  const win = platform === 'win32';
  const task = taskFor(platform);
  const runId = `setup-${id}`;
  const branch = `setup-${randomBytes(6).toString('hex')}`; // a new one each time: nothing of an earlier try is in the way
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-setup-'));
  const git = async (what, gitArgs, env) => {
    const r = await d.git(dir, gitArgs, env);
    if (r.code !== 0) throw new Error(`${what}: ${oneLine(r.err) || 'git gave no reason'}. Fix that, then run add again.`);
    return r.out;
  };
  const must = (r) => {
    if (!r.ok) throw new Error(failureLine(r, win));
    return r;
  };
  let started = false;
  try {
    const left = await clearRun(link, runId, d);
    if (left) return failureLine(left, win);
    const { repo } = must(await d.run(link, 'prepare', undefined, { project: PROJECT }));
    const HERE = 'The test repo could not be made on this computer';
    await git(HERE, ['init', '-q', '--template=', '-b', branch]);
    fs.writeFileSync(path.join(dir, task.script), task.text);
    await git(HERE, ['add', task.script]);
    await git(HERE, ['commit', '-q', '-m', 'Ravenseat test repo']);
    const base = await git(HERE, ['rev-parse', 'HEAD']);
    const remoteUrl = `${ALIAS}:${repo}`;
    await git('The test repo could not be sent', ['push', '-q', '--no-verify', remoteUrl, `HEAD:refs/heads/${branch}`], gitEnv(link));
    started = true;
    must(await d.run(link, 'start', runId, { project: PROJECT, branch, base, mission: task.mission, program, args: args.map((a) => (a === MISSION ? task.mission : a)), author: { name: 'Ravenseat', email: 'setup@ravenseat.invalid' } }));

    const r = await throughCut(link, runId, d);
    if (r.line) return r.line;
    if (r.dropped)
      return (
        `${label} ended when the connection dropped, so a task would too. ` +
        (platform === 'linux'
          ? `On that machine, run: sudo loginctl enable-linger ${link.user}. If it still ends, set KillUserProcesses=no in /etc/systemd/logind.conf there and restart it. Then run add again.`
          : win
            ? 'The SSH server there ends what a session started, and the task was not outside it. In PowerShell as administrator on that PC: Set-Service winmgmt -StartupType Automatic; Start-Service winmgmt. ' +
              'If a security program there stops what Windows Management Instrumentation starts, allow node.exe in it. Then run add again.'
            : 'Something there ends what a session started: look for it in the settings of that machine, then run add again.')
      );
    const said = `Its last words: ${oneLine(r.words) || 'none'}`;
    const failed = r.state.reason !== 'done';
    if ((failed || r.state.tip === base) && SIGN_IN_ERROR.test(r.words)) return SIGN_IN[id](platform === 'darwin', win);
    if (failed) return `${label} started there but did not finish (${r.state.reason}, exit code ${r.state.exit_code}). ${said}. Try it by hand on that machine, then run add again.`;
    if (r.state.tip === base) return `${label} answered, but did not do the test task. ${said}. Run add again; if it happens again, try the client by hand on that machine.`;
    if (r.early) return `${label} was done before the connection could be dropped, so it is not known if a task survives that. Run add again.`;
    const home = await d.bringHome({ worktree: dir, branch, sentSha: base, remoteUrl, remoteBranch: branch, runId, gitEnv: gitEnv(link) });
    if (!home.ok) return `The test task ran, but did not come home: ${oneLine(home.why, 600)}. Run add again.`;
    if (!fs.existsSync(path.join(dir, HOME_FILE))) return `The test task came home without the file it had to make. ${said}. Run add again.`;
    return null;
  } catch (e) {
    return e.message;
  } finally {
    if (started && (await clearRun(link, runId, d))) d.out('The test run is still in ~/.ravenseat-worker there. The next add removes it.');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

// ---- add ------------------------------------------------------------------------------------------------------------------------

const USAGE = 'Usage: ravenseat machines add <name> <user@host>, for example: ravenseat machines add mac-mini ola@192.168.1.20';

function addArgs(args) {
  const words = [];
  let fingerprint;
  for (let i = 0; i < args.length; i++) {
    const [flag, value] = args[i].split(/=(.*)/s);
    if (flag === '--fingerprint') fingerprint = value ?? args[++i] ?? '';
    else if (args[i].startsWith('-')) return null;
    else words.push(args[i]);
  }
  return words.length === 2 ? { name: words[0], target: words[1], fingerprint } : null;
}

/** The file on the other machine with the key that was shown. */
const keyFile = (type, system) => `${system === 'windows' ? 'C:\\ProgramData\\ssh\\' : '/etc/ssh/'}ssh_host_${type.startsWith('ecdsa-') ? 'ecdsa' : type.replace(/^ssh-/, '')}_key.pub`;

/** One line per finding. Gives the clients that can be tried, or null when the machine itself is not good enough. */
function findings(c, d) {
  const mac = c.platform === 'darwin';
  const win = c.platform === 'win32';
  if (!mac && !win && c.platform !== 'linux') {
    d.out(`This works with macOS, Linux and Windows only, and that machine says it is ${oneLine(c.platform, 40)}. Use another machine.`);
    return null;
  }
  const row = (name, text) => d.out(`${name.padEnd(12)}  ${text}`);
  row('git', c.git ? `${c.git}, ok` : `was not found or does not start. On that machine, run: ${mac ? 'xcode-select --install' : win ? 'winget install --id Git.Git -e, and then Restart-Service sshd as administrator' : 'sudo apt install git (Debian, Ubuntu)'}. Then run add again.`);
  const nodeOk = Number.parseInt(c.node, 10) >= NODE_MIN;
  row('node', nodeOk ? `${c.node}, ok` : oldNode(c.node));
  const usable = [];
  let found = 0;
  for (const [id, { label }] of Object.entries(CLIENTS)) {
    const at = c.clients?.[id] ?? {};
    if (at.found !== 'yes') {
      row(label, 'not found');
      continue;
    }
    found++;
    if (id === 'claude' && c.account === 'root') row(label, ROOT);
    else if (at.signed_in === 'no') row(label, SIGN_IN[id](mac, win));
    else {
      usable.push(id);
      row(label, `${at.version ?? 'version unknown'}, ${at.signed_in === 'yes' ? 'signed in' : 'the test task shows if it is signed in'}`);
    }
  }
  if (!found) d.out(notFound('A client (claude, codex or agy)', c.path, win));
  if (c.account === d.user || c.signs?.ssh_keys === 'yes' || c.signs?.github_login === 'yes')
    d.out('NOTE: this looks like your normal account on that machine. Recommended: make a separate account there and add that one instead. You can go on without.');
  return c.git && nodeOk ? usable : null;
}

/** `ravenseat machines add`. Exit code 0 only when the machine is ready. */
export async function add(args, deps = {}) {
  const d = withDeps(deps);
  const o = addArgs(args);
  if (!o) {
    d.out(USAGE);
    return 2;
  }
  d.out('Your code and its git history will be on that machine.');
  d.out('An agent there can read and change everything its account can: it runs with full access and without the guards you have here.');
  const w = await writeLink(o, { home: d.home, start: d.start });
  if (w.code === 'not-approved' || w.code === 'other-fingerprint') {
    if (w.code === 'other-fingerprint') d.out(`This is NOT the fingerprint you gave (${oneLine(o.fingerprint, 100)}). Do not go on before you know why.`);
    d.out(`${o.name} answers. Its fingerprint: ${w.fingerprint} (${w.type})`);
    d.out(`Compare it with what this command shows on that machine itself: ssh-keygen -lf ${keyFile(w.type, w.system)}`);
    d.out('If an assistant runs this: show the fingerprint to the user and wait for their yes.');
    d.out('Nothing is stored or sent yet. Only when it is the same, run:');
    d.out(`ravenseat machines add ${o.name} ${o.target} --fingerprint ${w.fingerprint}`);
    return 1;
  }
  if (!w.ok) {
    d.out(failureLine(w));
    return w.code === 'input' ? 2 : 1;
  }
  const { link } = w;
  const win = link.system === 'windows';
  const notReady = () => {
    d.out(`${link.name} is not ready. What is done is kept. To go on: ravenseat machines add ${o.name} ${o.target}`);
    return 1;
  };

  const put = await install(link, d);
  if (put.code === 'sign-in' && win) {
    const [admin, other] = pasteWindows(link.line);
    d.out('That machine does not let us in yet. Paste one line there, in PowerShell. Which one depends on the account:');
    d.out(`${link.user} is an administrator there, as most accounts on a PC of your own are: open PowerShell with Run as administrator, and paste:`);
    d.out(admin);
    d.out(`${link.user} is not an administrator: open PowerShell as that user, and paste:`);
    d.out(other);
    d.out('Done already? Then it was most likely the line for the other kind of account: Windows reads another file for administrators.');
    return notReady();
  }
  if (put.code === 'sign-in') {
    d.out('That machine does not let us in yet. Paste this line in a terminal there, as that user:');
    d.out(pasteLine(link.line));
    d.out('Done already? Then others may be able to write the file, and SSH skips it. Run there: chmod go-w ~; chmod 700 ~/.ssh; chmod 600 ~/.ssh/authorized_keys');
    return notReady();
  }
  const seen = put.ok ? await d.run(link, 'check') : put;
  if (!seen.ok) {
    d.out(failureLine(seen, win));
    return notReady();
  }
  keepChecked(link, seen.clients, d);
  const usable = findings(seen, d);
  let proved = (readyOf(link)?.clients ?? []).filter((id) => usable?.includes(id));
  keepReady(link, proved, d); // a client that no longer works there does not stay proved
  if (!usable) return notReady();
  for (const id of usable.filter((x) => !proved.includes(x))) {
    d.out(`Test task with ${CLIENTS[id].label}: one very small model call with that machine's own login. It takes about a minute.`);
    const line = await trial(link, id, seen, d);
    if (line) {
      d.out(line);
      continue;
    }
    proved = [...proved, id];
    keepReady(link, proved, d);
    d.out('It started, survived a dropped connection and came home.');
  }
  if (!proved.length) return notReady();
  d.out(`${link.name} is ready for tasks with ${labels(proved)}.`);
  d.out(`Next: ravenseat start <id> --machine ${link.name}`);
  d.out(`It runs one task at a time. For more: ravenseat machines limit ${link.name} <number>`);
  return 0;
}

// ---- list and remove -------------------------------------------------------------------------------------------------------------

/** `ravenseat machines list`. */
export async function list(_args, deps = {}) {
  const d = withDeps(deps);
  const dir = path.join(d.home, '.ravenseat', 'machines');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
  const lines = names.map((name) => {
    try {
      const link = readLink(name, { home: d.home });
      if (!link) return null; // half made: add makes it again
      const ready = readyOf(link);
      return `${name}  ${link.user}@${link.host}  ${ready ? `ready (${labels(ready.clients)})` : `not ready. To go on: ravenseat machines add ${name} ${link.user}@${link.host}`}`;
    } catch (e) {
      return `${name}  ${e.message}`;
    }
  });
  const shown = lines.filter(Boolean);
  for (const l of shown.length ? shown : ['No machine is added. Add one: ravenseat machines add <name> <user@host>']) d.out(l);
  return 0;
}

/** After these the other machine cannot be asked, or has nothing of ours to ask: the local side goes, and the rest is named. */
const GO_ON = ['unreachable', 'identity-changed', 'sign-in', 'no-worker', 'no-node', 'no-program', 'no-link'];

/** `ravenseat machines remove`. Exit code 0 only when our key line is gone there, our worker too, and the folder here. */
export async function remove(args, deps = {}) {
  const d = withDeps(deps);
  const say = (code, line) => {
    d.out(line);
    return code;
  };
  const [name] = args;
  if (args.length !== 1 || name.startsWith('-')) return say(2, 'Usage: ravenseat machines remove <name>');
  let link;
  try {
    link = readLink(name, { home: d.home });
  } catch (e) {
    return say(e.code === 'input' ? 2 : 1, e.message);
  }
  if (!link) return say(1, `There is no machine named ${oneLine(name, 40)}. See: ravenseat machines list`);
  // From launch.mjs, one for each task: there until the work is home.
  const sent = fs.readdirSync(link.dir).filter((f) => /^run(-\d+)?\.json$/.test(f)).map((f) => path.join(link.dir, f)).join(' and ');
  if (sent)
    return say(1, `A task runs on ${name}, or its work is not home yet. Nothing was removed. First: ravenseat machines sync. Only if that machine is gone for good: delete ${sent}, then run remove again.`);

  let r = await d.run(link, 'uninstall');
  const ours = r.code === 'running' && /^(setup-[a-z]+) /.exec(r.why)?.[1]; // a test task of an add that was cut off
  if (ours) {
    await d.run(link, 'stop', ours);
    r = await d.run(link, 'uninstall');
  }
  // Named before it is deleted. More than once only when another run ended in between.
  const known = [];
  for (let i = 0; r.code === 'left' && Array.isArray(r.runs) && i < 5; i++) {
    for (const { run: left, state } of r.runs.filter((x) => !known.includes(x.run))) {
      known.push(left);
      if (Object.keys(CLIENTS).some((id) => left === `setup-${id}`)) continue; // a test run of ours has no work of the user's
      d.out(`${oneLine(left, 80)} on ${name} has ended (${oneLine(state.reason, 40)}), and is deleted with our folder there: ${oneLine(await d.whatIsThere(state), 1000)}.`);
    }
    r = await d.run(link, 'uninstall', undefined, { known });
  }
  const folder = `~/.ravenseat-worker/${link.main}`;
  if (r.code === 'running') {
    // Without run.json here sync finds nothing, so the run is stopped by its own id.
    const going = /^([\w.-]+) is still going/.exec(r.why)?.[1];
    const next = going ? `To stop it there: ravenseat machines stop ${going} --machine ${name}. It says what work is left there. Then run remove again` : 'First: ravenseat machines sync';
    return say(1, `A task runs on ${name}: ${going ?? oneLine(r.why)}. Nothing was removed. ${next}.`);
  }
  if (r.code === 'disk-full') return say(1, `On ${name}: ${oneLine(r.why, 600)}. Nothing was removed.`);
  if (!r.ok && !GO_ON.includes(r.code))
    return say(1, `Our folder on ${name} could not be removed: ${oneLine(r.why)}. Nothing was removed here. Delete ${folder} there by hand when no task runs, then run remove again.`);

  const key = await removeLink(link, { start: d.start });
  if (key.code === 'not-deleted') return say(1, key.why);
  if (key.ok && (r.ok || r.code === 'no-worker')) {
    // Without worker.mjs nobody looked in the folder: it is most likely deleted by hand, and the line says how to be sure.
    return say(0, `${name} is removed, there and here.${r.ok ? '' : ` Our script was gone there already. If this folder is still there, delete it: ${folder}`}`);
  }
  d.out(`${name} is removed on this computer, but maybe not everything there.`);
  if (!r.ok && r.code !== 'no-worker') d.out(`Delete this folder there by hand, if it is there: ${folder}`);
  if (!key.ok) d.out(key.why);
  return 1;
}
