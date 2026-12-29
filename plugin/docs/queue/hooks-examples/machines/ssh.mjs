// =============================================================
// ssh.mjs: the connection to another machine (plugin `machines`, MACH-LINK-1). OpenSSH does the work; this file only
// configures it. Node built-ins only.
//
//   checkName(name), checkTarget('user@host')   the checked value, or an error with code 'input'
//   writeLink({ name, target, fingerprint })    first contact. Without the approved fingerprint nothing is stored and the
//                                               answer has the one that was read; with it: { ok: true, link }
//   readLink(name)                              the link, or null when there is none. link.line is for authorized_keys
//   run(link, verb, runId, input)               one call to worker.mjs over there: its last answer
//   gitEnv(link)                                the variables git needs. The remote is `${ALIAS}:<path>`
//   removeLink(link)                            takes our key line away over there, then the folder here
//
// Each async function answers { ok: true, ... } or { ok: false, code, why }. The codes of a call: input, no-link,
// no-program, identity-changed (stop, a new try cannot help), sign-in, unreachable (try again), no-node, no-worker,
// no-answer, bad-answer, stopped, and those of worker.mjs.
//
// ONE FOLDER PER MACHINE, ~/.ravenseat/machines/<name>/: config, known_hosts, key, key.pub and machine.json, which is
// written last: a folder without it is half made and counts as none. In the user's home, never in the project. Beside them
// .main-id, the random id of this computer.
//
// WHAT AN ANSWER CAN HOLD: each text in it is without control characters, but for newline and tab, so it can be printed.
// The `data` of read is base64: what is in it must be made safe by the one that prints it.
//
// WHAT REACHES A SHELL: here none is started. The command line of ssh has a fixed alias, and host and user are only in our
// config. Over there it is fixed text with a verb from VERBS, our id and a run id, each checked right before. All else
// goes on stdin.
//
// WINDOWS OVER THERE is known from the first contact, by what its SSH server calls itself, and is kept in machine.json (link.system).
// Its shell is cmd.exe or PowerShell, so it gets its own fixed text, which means the same in both (onWindows). The rest is the same.
//
// WHO WE TALK TO: only the key that was approved. It is stored under the alias, so a new address changes nothing, and the
// system's own list of known hosts is not read. The way on after a changed key is to remove the machine and add it again.
// =============================================================
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { isIPv6 } from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** The one host name ssh and git are given. Each machine has its own config, so they can all use it. */
export const ALIAS = 'ravenseat-machine';

/** The verbs, and whether they take a run id. All but install are those of worker.mjs. */
export const VERBS = Object.freeze({ install: false, check: false, prepare: false, start: true, read: true, state: true, stop: true, report: true, clean: true, uninstall: false, stats: false, list: false, limit: false });

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const RUN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;
const MAIN = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;
const PUBLIC_KEY = /^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/;

const CONTACT_MS = 30_000;
const LIMIT_MS = 10 * 60_000; // for every verb but read, which goes on as long as the run
const LINE_MAX = 16 * 1024 * 1024; // a report of 1 MB can be 6 MB as JSON
const ERR_MAX = 8 * 1024;

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const no = (code, why, more = {}) => ({ ok: false, code, why, ...more });

class LinkError extends Error {
  constructor(code, why) {
    super(why);
    this.code = code;
  }
}

/** Runs the work; an input or a link that is refused is an answer and not an error. */
async function answered(work) {
  try {
    return await work();
  } catch (e) {
    if (e instanceof LinkError) return no(e.code, e.message);
    throw e;
  }
}

// ---- The checks -------------------------------------------------------------------------------------------------------------

function check(value, pattern, why) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new LinkError('input', why);
  return value;
}

/** The name of a machine. */
export const checkName = (name) => check(name, NAME, 'The name of a machine has only a-z, 0-9 and -, starts with a letter or a number, and is at most 32 characters.');

/** { user, host } from `user@host`. The host is a name, an IPv4 or an IPv6 address. */
export function checkTarget(target) {
  const why = 'Write the machine as user@host, for example ola@192.168.1.20: letters, numbers, dot and dash, and _ in the user.';
  const [user, host, ...rest] = check(target, /@/, why).split('@');
  if (rest.length) throw new LinkError('input', why);
  check(user, USER, why);
  if (!(isIPv6(host) && !host.includes('%'))) check(host, HOST, why);
  return { user, host };
}

/** A link is only used when each value that goes further is still a checked one. */
function checkLink(link) {
  const bad = 'This is not a link from readLink.';
  if (!isMap(link)) throw new LinkError('input', bad);
  checkName(link.name);
  check(link.user, USER, bad);
  checkTarget(`${link.user}@${check(link.host, /./, bad)}`);
  check(link.main, MAIN, bad);
  check(link.fingerprint, FINGERPRINT, bad);
  check(link.dir, /./, bad);
  if (link.dir !== dirOf(path.resolve(link.dir, '..', '..', '..'), link.name)) throw new LinkError('input', bad); // removeLink deletes it
}

// ---- The folder -------------------------------------------------------------------------------------------------------------

const dirOf = (home, name) => path.join(home, '.ravenseat', 'machines', name);
const configOf = (link) => path.join(link.dir, 'config');
const slashes = (file) => (process.platform === 'win32' ? file.replaceAll('\\', '/') : file);
const removeDir = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

/** A path as a value in an SSH config. ssh reads % and ${ } in it, and has no way to write the second as plain text. */
function quoted(file) {
  const text = slashes(file);
  if (/["\\\p{Cc}]|\$\{/u.test(text)) throw new LinkError('input', 'The path of your home folder has a character that an SSH config cannot hold.');
  return `"${text.replaceAll('%', '%%')}"`;
}

/** The config of a machine, or of the first contact, which has no key and takes the host key it is shown. */
function configText({ user, host, knownHosts, key = null }) {
  const options = [
    ['HostName', host],
    ['User', user],
    ['HostKeyAlias', ALIAS],
    ['BatchMode', 'yes'],
    ['StrictHostKeyChecking', key ? 'yes' : 'accept-new'],
    ['UserKnownHostsFile', quoted(knownHosts)],
    ['GlobalKnownHostsFile', quoted(knownHosts)], // else a key in the system's own list is good enough too
    ['HashKnownHosts', 'no'],
    ['UpdateHostKeys', 'no'],
    ['IdentityFile', key ? quoted(key) : 'none'],
    ['IdentitiesOnly', 'yes'],
    ['IdentityAgent', 'none'],
    ['PreferredAuthentications', key ? 'publickey' : 'none'],
    ['ForwardAgent', 'no'],
    ['ForwardX11', 'no'],
    ['ClearAllForwardings', 'yes'],
    ['PermitLocalCommand', 'no'],
    ['ConnectTimeout', '10'],
    ['ServerAliveInterval', '15'],
    ['ServerAliveCountMax', '4'],
  ];
  return [`Host ${ALIAS}`, ...options.map(([k, v]) => `  ${k} ${v}`), ''].join('\n');
}

/**
 * Names this computer and account on the other machine: its host name, for people, and a random part, since two can have the
 * same names. Made once and kept beside the machines (no machine name starts with a dot). Each link stores the one it was
 * made with, so a new id, when the file is gone or damaged, only counts for machines that are added later.
 */
function mainId(home) {
  const file = dirOf(home, '.main-id');
  const kept = fs.existsSync(file) ? /^([a-z0-9][a-z0-9-]{0,23}-[0-9a-f]{16})\n$/.exec(fs.readFileSync(file, 'utf8'))?.[1] : null;
  if (kept) return kept;
  const pc = os.hostname().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 24) || 'main';
  const id = `${pc}-${randomBytes(8).toString('hex')}`;
  fs.writeFileSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

const commentOf = (link) => `ravenseat:${link.main}:${link.name}`;

/** The link to a machine, or null when there is none. Throws, with code 'damaged' when machine.json is not as we wrote it. */
export function readLink(name, { home = os.homedir() } = {}) {
  const dir = dirOf(home, checkName(name));
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'machine.json'), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  try {
    const { user, host, main, fingerprint, public_key, system } = JSON.parse(text);
    const link = { name, user, host, main, fingerprint, dir, ...(system === 'windows' && { system }) };
    checkLink(link);
    return { ...link, line: `restrict ${check(public_key, PUBLIC_KEY, 'no key')} ${commentOf(link)}` };
  } catch {
    throw new LinkError('damaged', `The settings of ${name} are damaged (${path.join(dir, 'machine.json')}). Add the machine again.`);
  }
}

// ---- Starting ssh -------------------------------------------------------------------------------------------------------------

/**
 * Runs a program without a shell. Resolves with { code, err }, { error } when it did not start, or { cut } when it was
 * ended here: 'late', 'stopped' or 'big'. onLine gets each whole line it prints; when that throws, so does this.
 * cwd is always a folder of ours: Windows looks for a program there first.
 */
function call(program, args, { start, cwd, input = '', limitMs = 0, errMax = ERR_MAX, signal, onLine = () => {} }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return resolve({ cut: 'stopped' });
    const child = start(program, args, { cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let [out, err, cut, thrown] = ['', '', null, null];
    const end = (why) => {
      cut ??= why;
      child.kill();
    };
    const stop = () => end('stopped');
    const timer = limitMs ? setTimeout(() => end('late'), limitMs) : null;
    signal?.addEventListener('abort', stop, { once: true });
    const done = (result) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (thrown) reject(thrown);
      else resolve(cut ? { cut, err } : result);
    };
    child.on('error', (error) => done({ error }));
    child.on('close', (code) => done({ code, err }));
    child.stderr.setEncoding('utf8').on('data', (text) => (err = (err + text).slice(-errMax)));
    child.stdout.setEncoding('utf8').on('data', (text) => {
      if (cut) return;
      const lines = (out + text).split('\n');
      out = lines.pop();
      try {
        lines.forEach((line) => onLine(line));
      } catch (e) {
        thrown = e;
        end('thrown');
      }
      if (out.length > LINE_MAX) end('big');
    });
    child.stdin.on('error', () => {}); // error-ignored: ssh ended before it read everything, and its exit code says so
    child.stdin.end(input);
  });
}

const notStarted = (program, { error }) =>
  error.code === 'ENOENT' ? no('no-program', `${program} is not installed on this computer, or it is not on the PATH.`) : no('no-program', `${program} could not be started: ${error.message}`);

/** Text from the other machine without what could steer a terminal: of the control characters only newline and tab stay. */
const safe = (text) => text.replace(/[^\P{Cc}\n\t]/gu, '');

/** An answer with each text in it, names too, made safe. */
function safeAnswer(value) {
  if (typeof value === 'string') return safe(value);
  if (Array.isArray(value)) return value.map(safeAnswer);
  return isMap(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [safe(k), safeAnswer(v)])) : value;
}

/** What ssh or the other machine said. */
const plain = (text) => safe(text ?? '').trim().slice(-2000);
const lastLine = (text) => plain(text).split('\n').at(-1);

const OTHER_KEY = /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i;

/** Where our line can be. The SSH server of Windows reads another file for an account that is an administrator. */
const keyFiles = ({ system, user = 'that user' }) =>
  system === 'windows' ? String.raw`C:\ProgramData\ssh\administrators_authorized_keys (${user} is an administrator there) or .ssh\authorized_keys in the home folder of ${user} (not one)` : `~/.ssh/authorized_keys of ${user}`;

/** Why a call gave no answer that counts. `spoke`: the worker had answered, so the text can be its own and proves nothing. */
function failure({ name, fingerprint, system }, r, spoke = false) {
  if (r.error) return notStarted('ssh', r);
  if (r.cut === 'stopped') return no('stopped', `The call to ${name} was stopped here.`);
  if (r.cut === 'late') return no('unreachable', `${name} did not answer in time.`);
  if (r.cut) return no('bad-answer', `${name} sent more than an answer can be.`);
  if (r.code === 127) return no('no-node', `node was not found on ${name}.`, { said: plain(r.err) });
  if (/Cannot find module .*worker\.mjs/.test(r.err)) return no('no-worker', `worker.mjs is not on ${name}. Add the machine again.`);
  if (r.code !== 255 && r.code !== null) return no('no-answer', `${name} gave no answer we know: ${lastLine(r.err) || `exit code ${r.code}`}`, { said: plain(r.err) });
  if (!spoke && OTHER_KEY.test(r.err)) {
    const now = /SHA256:[A-Za-z0-9+/]{43}/.exec(r.err)?.[0];
    return no('identity-changed', `The identity of ${name} has changed: you approved ${fingerprint}, and it now shows ${now ?? 'another key'}. Nothing was sent. If you know why (a new system on it), remove the machine and add it again. If not, it can be another machine.`);
  }
  if (!spoke && /Permission denied \(/.test(r.err)) return no('sign-in', `${name} answers, but does not let our key in. Its line must be in ${keyFiles({ system })}.`);
  return no('unreachable', spoke ? `The connection to ${name} was lost.` : `${name} cannot be reached: ${lastLine(r.err) || 'ssh gave no reason'}`);
}

// ---- The first contact ----------------------------------------------------------------------------------------------------------

/** The host key ssh is shown, without signing in: { ok: true, type, blob, fingerprint, system }. It leaves nothing behind. */
async function readHostKey({ user, host }, start) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-ssh-'));
  try {
    const knownHosts = path.join(dir, 'known_hosts');
    fs.writeFileSync(path.join(dir, 'config'), configText({ user, host, knownHosts }), { mode: 0o600 });
    // `exit` runs only on a machine that lets everyone in.
    // -v: ssh then says which SSH server answers.
    const said = await call('ssh', ['-v', '-T', '-F', path.join(dir, 'config'), ALIAS, 'exit'], { start, cwd: dir, limitMs: CONTACT_MS, errMax: 256 * 1024 });
    const r = said.err === undefined ? said : { ...said, err: said.err.replace(/^debug\d: .*\n?/gm, '') };
    const seen = fs.existsSync(knownHosts) ? fs.readFileSync(knownHosts, 'utf8') : '';
    const [, type, blob] = new RegExp(`^${ALIAS} ([a-z0-9@.-]+) ([A-Za-z0-9+/]+={0,2})\\s*$`, 'm').exec(seen) ?? [];
    if (!blob) return failure({ name: host }, r);
    return { ok: true, type, blob, fingerprint: `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`, system: /^debug1: .*remote software version OpenSSH_for_Windows/m.test(said.err) ? 'windows' : undefined };
  } finally {
    removeDir(dir);
  }
}

/** Makes the folder with a new key. All of it, or nothing. */
async function makeLink({ name, user, host, hostKey, home, start }) {
  const dir = dirOf(home, name);
  const key = path.join(dir, 'key');
  const knownHosts = path.join(dir, 'known_hosts');
  const config = configText({ user, host, knownHosts, key });
  removeDir(dir); // what a cut off or damaged one left
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, '..', '.gitignore'), '*\n'); // some keep their home folder in git
    const link = { name, main: mainId(home), dir };
    fs.writeFileSync(knownHosts, `${ALIAS} ${hostKey.type} ${hostKey.blob}\n`, { mode: 0o600 });
    fs.writeFileSync(configOf(link), config, { mode: 0o600 });
    const r = await call('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', commentOf(link), '-f', key], { start, cwd: dir, limitMs: CONTACT_MS });
    if (r.error) return notStarted('ssh-keygen', r);
    if (r.code !== 0) return no('no-key', `ssh-keygen made no key: ${lastLine(r.err) || r.cut || `exit code ${r.code}`}`);
    const public_key = fs.readFileSync(`${key}.pub`, 'utf8').split(' ').slice(0, 2).join(' ');
    check(public_key, PUBLIC_KEY, 'ssh-keygen made a key of another kind.');
    const machine = { v: 1, name, user, host, main: link.main, fingerprint: hostKey.fingerprint, public_key, system: hostKey.system };
    fs.writeFileSync(path.join(dir, 'machine.json'), `${JSON.stringify(machine, null, 2)}\n`, { mode: 0o600 });
    return { ok: true, link: readLink(name, { home }) };
  } finally {
    if (!fs.existsSync(path.join(dir, 'machine.json'))) removeDir(dir);
  }
}

/**
 * Stores a machine once its fingerprint is approved. A second call for the same machine gives the link that is there.
 * @param {{ name: string, target: string, fingerprint?: string }} o target: user@host. fingerprint: the one the user approved
 * @param {{ home?: string, start?: typeof spawn }} [deps]
 * @returns {Promise<object>} { ok: true, link }. Else also fingerprint, type (for example ssh-ed25519) and system, as read now, with
 *   the codes not-approved and other-fingerprint. exists: the name is taken by another address or another approved identity
 */
export const writeLink = ({ name, target, fingerprint } = {}, { home = os.homedir(), start = spawn } = {}) =>
  answered(async () => {
    checkName(name);
    const { user, host } = checkTarget(target);
    let link = null;
    try {
      link = readLink(name, { home });
    } catch (e) {
      if (e.code !== 'damaged') throw e; // that one is made again, after a new approval
    }
    if (link) {
      if (link.user !== user || link.host !== host) return no('exists', `${name} is already ${link.user}@${link.host}. Remove it first, or choose another name.`);
      if (fingerprint !== undefined && fingerprint !== link.fingerprint) return no('exists', `${name} is already approved with ${link.fingerprint}. Remove it first to approve another identity.`);
      return { ok: true, link };
    }
    const hostKey = await readHostKey({ user, host }, start);
    if (!hostKey.ok) return hostKey;
    const seen = { fingerprint: hostKey.fingerprint, type: hostKey.type, ...(hostKey.system && { system: hostKey.system }) };
    if (fingerprint === undefined) return no('not-approved', `${host} shows ${seen.fingerprint}. Nothing is stored before you approve it.`, seen);
    if (fingerprint !== seen.fingerprint) return no('other-fingerprint', `${host} shows ${seen.fingerprint}, which is not the one you approved. Nothing is stored.`, seen);
    return makeLink({ name, user, host, hostKey, home, start });
  });

// ---- The calls ------------------------------------------------------------------------------------------------------------------

/**
 * The text for the other machine's shell. The user's own shell, as a login and interactive one, reads the same start files
 * as a terminal, so node and the clients are found. PATH comes first: it says where we looked when they are not, and it ends
 * a line that a start file left open. Each word here works in bash, zsh and fish.
 */
const inShell = (command) => `exec "$SHELL" -l -i -c 'echo "RVS1-PATH $PATH"; ${command}'`;

/**
 * The same for Windows. The shell there is cmd.exe or PowerShell, and both give cmd the text between the quotes as it is. It says itself when
 * node is missing, since the words for that are in the language of the machine. RVS_SSH tells worker.mjs that a session of the
 * SSH server started it. `set PATH` prints the PATH as `Path=...`: with an echo, cmd would run what comes after a & in it.
 */
const onWindows = (command, first = '') => `cmd /c "set RVS_SSH=1& cd /d %USERPROFILE%& ${first}${command.replace('~/', '')}"`;
const WINDOWS_FIRST = 'set PATH& (where /q node || (echo RVS1-NO-NODE& exit 1))& ';
const isWindows = (link) => link.system === 'windows';

/** A function of ours as a program for `node -`, with what it needs from node and its arguments in the text. */
const program = (work, ...args) => `(${work})({ fs: require('node:fs/promises'), home: require('node:os').homedir() }, ...${JSON.stringify(args)}).then(
  (a) => console.log('RVS1 ' + JSON.stringify({ ok: true, ...a })),
  (e) => {
    console.log('RVS1 ' + JSON.stringify({ ok: false, code: 'failed', why: e.message }));
    process.exitCode = 1;
  },
);
`;

/** Runs over there: puts worker.mjs in our folder. Exported for the test. */
export async function putWorker({ fs, home }, main, source) {
  const dir = `${home}/.ravenseat-worker/${main}`;
  const temp = `${dir}/worker.mjs.${process.pid}.tmp`;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(temp, source, { mode: 0o600 });
    await fs.rename(temp, `${dir}/worker.mjs`);
  } finally {
    await fs.rm(temp, { force: true });
  }
  return {};
}

/** Runs over there: takes the lines with exactly our comment out of authorized_keys. Every other byte stays. Exported for the test. */
export async function dropKeyLine({ fs, home }, comment) {
  let file;
  try {
    file = await fs.realpath(`${home}/.ssh/authorized_keys`); // it can be a link
  } catch (e) {
    if (e.code === 'ENOENT') return { removed: 0 };
    throw e;
  }
  const lines = (await fs.readFile(file, 'latin1')).split(/(?<=\n)/); // one character for each byte
  const kept = lines.filter((l) => /^\s*(?:[^\s#].*\s)?ssh-ed25519\s+[A-Za-z0-9+/]+=*\s+(\S+)\s*$/.exec(l)?.[1] !== comment);
  if (kept.length === lines.length) return { removed: 0 };
  const mode = (await fs.stat(file)).mode & 0o777;
  const temp = `${file}.ravenseat-${process.pid}`;
  try {
    // A full disk must not leave half a file: it could lock the user out.
    await fs.writeFile(temp, kept.join(''), { encoding: 'latin1', mode, flag: 'wx' });
    await fs.chmod(temp, mode);
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
  return { removed: lines.length - kept.length };
}

/**
 * Runs on a Windows machine: adds our line to the file its SSH server reads for this account, or takes the lines with exactly our
 * comment out of both files. An administrator has a file outside the home folder, which only administrators and the system may
 * open, or it is not read. They are named by number, since the names are in the language of the machine. Exported for the test.
 */
export async function windowsKeyLine({ fs, home }, { add, drop }, { run = (file, args) => require('node:child_process').execFileSync(file, args, { encoding: 'utf8', windowsHide: true }), data = process.env.ProgramData } = {}) {
  const own = `${home}/.ssh/authorized_keys`;
  const shared = `${data}/ssh/administrators_authorized_keys`;
  const none = (codes) => (e) => (codes.includes(e.code) ? '' : Promise.reject(e));
  const write = async (name, text) => {
    const file = await fs.realpath(name).catch(() => name); // it can be a link, or not there yet
    const temp = `${file}.ravenseat-${process.pid}`;
    try {
      await fs.writeFile(temp, text, { encoding: 'latin1', flag: 'wx' });
      if (name === shared) run('icacls', [temp.replaceAll('/', '\\'), '/inheritance:r', '/grant', '*S-1-5-32-544:F', '/grant', '*S-1-5-18:F']);
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
  };
  if (add) {
    const file = run('whoami', ['/groups']).includes('S-1-5-32-544') ? shared : own;
    const text = await fs.readFile(file, 'latin1').catch(none(['ENOENT'])); // one we may not read is not written over
    if (text.split(/\r?\n/).includes(add)) return { file };
    await fs.mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true });
    await write(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${add}\n`);
    return { file };
  }
  let removed = 0;
  for (const file of [own, shared]) {
    const lines = (await fs.readFile(file, 'latin1').catch(none(['ENOENT', 'EPERM', 'EACCES']))).split(/(?<=\n)/); // closed to an account that is no administrator
    const kept = lines.filter((l) => /^\s*(?:[^\s#].*\s)?ssh-ed25519\s+[A-Za-z0-9+/]+=*\s+(\S+)\s*$/.exec(l)?.[1] !== drop);
    if (kept.length === lines.length) continue;
    await write(file, kept.join(''));
    removed += lines.length - kept.length;
  }
  return { removed };
}

/** What adds our line on a Windows machine: the command, and its program on stdin. */
export const addKeyOnWindows = (line) => ({ command: onWindows('node -'), input: program(windowsKeyLine, { add: line }) });

/** One call over the link. The last answer line counts, and only with an exit code that fits it. */
async function talk(link, command, input, { start = spawn, signal, onAnswer = () => {}, limitMs = LIMIT_MS } = {}) {
  if (!fs.existsSync(configOf(link))) return no('no-link', `There are no settings for ${link.name} on this computer. Add the machine again.`);
  let [last, bad, seenPath, noNode] = [null, false, null, false];
  const onLine = (line) => {
    noNode ||= line.trim() === 'RVS1-NO-NODE';
    if (isWindows(link) && /^path=/i.test(line)) seenPath ??= plain(line.slice(5));
    const at = line.indexOf('RVS1-PATH ');
    if (at >= 0) seenPath ??= plain(line.slice(at + 10));
    if (at >= 0 || !line.startsWith('RVS1 ')) return; // the start files of a shell can print too
    let answer = null;
    try {
      answer = safeAnswer(JSON.parse(line.slice(5))); // JSON can write an escape code in plain letters
    } catch {
      // error-ignored: it stays null, and the call fails below
    }
    if (typeof answer?.ok !== 'boolean') bad = true;
    if (bad) return;
    last = answer;
    onAnswer(answer);
  };
  const r = await call('ssh', ['-T', '-F', configOf(link), ALIAS, isWindows(link) ? onWindows(command, WINDOWS_FIRST) : inShell(command)], { start, cwd: link.dir, input, limitMs, signal, onLine });
  const ended = !r.error && !r.cut && (r.code === 0 || r.code === 1);
  if (ended && bad) return no('bad-answer', `${link.name} gave an answer that cannot be read.`);
  if (ended && last && last.ok === (r.code === 0)) return last;
  const f = noNode ? no('no-node', `node was not found on ${link.name}.`) : failure(link, r, last !== null);
  return seenPath === null ? f : { ...f, path: seenPath };
}

/**
 * Calls worker.mjs on the machine and gives its last answer. A failure of the call itself can have `path`, the PATH of the
 * shell over there, and `said`, what was printed.
 * @param {object} link from readLink
 * @param {string} verb one of VERBS. install puts worker.mjs there: input is { source }
 * @param {string} [runId] for the verbs that take one
 * @param {object} [input] goes on stdin
 * @param {{ onAnswer?: (answer: object) => void, signal?: AbortSignal, limitMs?: number, start?: typeof spawn }} [o] onAnswer: each answer as it
 *   comes, for read. limitMs: 0 is no limit
 */
export const run = (link, verb, runId, input = {}, { limitMs = verb === 'read' ? 0 : LIMIT_MS, ...o } = {}) =>
  answered(async () => {
    checkLink(link);
    if (typeof verb !== 'string' || !Object.hasOwn(VERBS, verb)) throw new LinkError('input', `The verbs are ${Object.keys(VERBS).join(', ')}.`);
    if (VERBS[verb]) check(runId, RUN, 'The run id is missing or has characters that are not allowed.');
    else if (runId !== undefined && runId !== null) throw new LinkError('input', `${verb} takes no run id.`);
    if (verb === 'install') return talk(link, 'node -', program(putWorker, link.main, check(input?.source, /./, 'The text of worker.mjs is missing.')), { limitMs, ...o });
    return talk(link, `node ~/.ravenseat-worker/${link.main}/worker.mjs ${verb}${VERBS[verb] ? ` ${runId}` : ''}`, JSON.stringify(input), { limitMs, ...o });
  });

/** The variables that make git use the same config, so the same key and the same approved identity. git reads the text with a shell. */
export function gitEnv(link) {
  checkLink(link);
  const ssh = `ssh -F '${slashes(configOf(link)).replaceAll("'", "'\\''")}'`;
  // git puts the host and its own command after this text, and ssh sends all that comes after its first host: worker.mjs gets both.
  // The variant "simple" adds no options between them.
  if (isWindows(link)) return { GIT_SSH_COMMAND: `${ssh} ${ALIAS} '${onWindows(`node ~/.ravenseat-worker/${link.main}/worker.mjs git`)}'`, GIT_SSH_VARIANT: 'simple' };
  return { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'ssh' };
}

/**
 * Takes our line out of authorized_keys on the machine, then deletes the folder here, also when the first did not work.
 * Then ok is false, and `line` is what to delete by hand. Run the verb uninstall before it: after it there is no way in.
 */
export const removeLink = (link, o = {}) =>
  answered(async () => {
    checkLink(link);
    const r = await talk(link, 'node -', isWindows(link) ? program(windowsKeyLine, { drop: commentOf(link) }) : program(dropKeyLine, commentOf(link)), o);
    try {
      removeDir(link.dir);
    } catch (e) {
      return no('not-deleted', `The key of ${link.name} could not be deleted on this computer (${e.code}). Delete the folder ${link.dir}.`, r.ok && r.removed ? {} : { line: link.line });
    }
    if (r.ok && r.removed) return { ok: true };
    const why = r.ok ? `Our line was not in ${isWindows(link) ? keyFiles(link) : '~/.ssh/authorized_keys'} on ${link.name}, but the key was let in, so it is in another file.` : r.why;
    return no(r.ok ? 'line-not-found' : r.code, `${why} The key on this computer is deleted. Delete this line by hand, in ${keyFiles(link)} on ${link.host}: ${link.line}`, { line: link.line });
  });
