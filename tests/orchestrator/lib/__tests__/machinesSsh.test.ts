// =============================================================
// machinesSsh.test.ts: the connection to another machine (MACH-LINK-1), hooks-examples/machines/ssh.mjs.
//
// No process starts: ssh and ssh-keygen are stand-ins that are passed in. The one for ssh reads the config and the known
// hosts it is given and compares host keys by StrictHostKeyChecking, as OpenSSH does, with its texts (10.6p2). So a config
// that no longer pins the key turns these tests red. The programs for `node -` over there run in a vm, on a home folder here.
// =============================================================
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import vm from 'node:vm';
import { afterAll, describe, expect, it } from 'vitest';
import { ALIAS, VERBS, checkName, checkTarget, dropKeyLine, gitEnv, putWorker, readLink, removeLink, run, windowsKeyLine, writeLink } from '../../../../plugin/docs/queue/hooks-examples/machines/ssh.mjs';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = String.raw;
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const temp = () => {
  temps.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs machines '))));
  return temps.at(-1)!;
};

const PRIVATE = 'fake-private-key';
const TARGET = 'ola@192.168.1.20';
const RUN = 'T-1-a1';
const ID = ['mac-mini', TARGET] as const;
const blobOf = (seed: string) => {
  const text = (b: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
  return Buffer.concat([text(Buffer.from('ssh-ed25519')), text(createHash('sha256').update(seed).digest())]).toString('base64');
};
const printOf = (blob: string) => `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`;
const HOST_KEY = blobOf('the machine');
const APPROVED = printOf(HOST_KEY);
const optionsIn = (file: string) => Object.fromEntries(fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).map((l) => /^ {2}(\S+) (.*)$/.exec(l)!.slice(1)));
const pathIn = (value: string) => value.slice(1, -1).replaceAll('%%', '%');

/** This computer and the other machine. `reply` is what the machine does with a command, once ssh has let the key in. */
function setup() {
  const w: Any = { home: temp(), there: temp(), key: HOST_KEY, down: false, banner: '', says: '', missing: '', calls: [], commands: [], reply: () => ({ out: 'RVS1 {"ok":true}\n' }) };
  const ssh = (args: string[], input: string) => {
    if (w.down) return { code: 255, err: 'ssh: connect to host 192.168.1.20 port 22: Connection refused\r\n' };
    if (w.says) return { code: 255, err: w.says };
    const o = optionsIn(args[args.indexOf('-F') + 1]);
    const file = pathIn(o.UserKnownHostsFile);
    const known = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const line = `${o.HostKeyAlias} ssh-ed25519 ${w.key}\n`;
    if (!known && o.StrictHostKeyChecking === 'accept-new') fs.writeFileSync(file, line);
    else if (!known.includes(line) && o.StrictHostKeyChecking !== 'no') {
      return { code: 255, err: `@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\nThe fingerprint for the ED25519 key sent by the remote host is\n${printOf(w.key)}.\r\nHost key verification failed.\r\n` };
    }
    if (o.PreferredAuthentications === 'none') return { code: 255, err: `${w.banner}ola@192.168.1.20: Permission denied (publickey,password).\r\n` };
    w.commands.push(args.at(-1));
    return w.reply(args.at(-1), input);
  };
  const keygen = (args: string[]) => {
    const file = args[args.indexOf('-f') + 1];
    fs.writeFileSync(file, `${PRIVATE}\n`);
    fs.writeFileSync(`${file}.pub`, `ssh-ed25519 ${blobOf(String(w.calls.length))} ${args[args.indexOf('-C') + 1]}\n`);
    return { code: 0 };
  };
  w.start = (program: string, args: string[], opts: Any) => {
    const child: Any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    const call: Any = { program, args, opts, input: '' };
    w.calls.push(call);
    let over = false;
    const finish = (code: number | null) => {
      if (over) return;
      over = true;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', code));
    };
    child.kill = () => finish(null);
    if (w.missing === program) {
      setImmediate(() => child.emit('error', Object.assign(new Error(`${program} ENOENT`), { code: 'ENOENT' })));
      return child;
    }
    child.stdin.on('data', (d: Buffer) => (call.input += d));
    child.stdin.on('end', async () => {
      const r: Any = await (program === 'ssh' ? ssh(args, call.input) : keygen(args));
      if (r.out) child.stdout.write(r.out);
      if (r.err) child.stderr.write(r.err);
      if (!r.hang) finish(r.code ?? 0);
    });
    return child;
  };
  w.deps = { home: w.home, start: w.start };
  w.dir = path.join(w.home, '.ravenseat', 'machines', 'mac-mini');
  w.add = async (fingerprint: string | undefined = APPROVED) => writeLink({ name: ID[0], target: ID[1], fingerprint }, w.deps);
  w.link = async () => (await w.add()).link;
  w.run = (link: Any, verb: string, runId?: Any, input?: Any, o: Any = {}) => run(link, verb, runId, input, { start: w.start, ...o });
  // What `node -` does over there with the text it gets.
  w.node = async (_command: string, text: string) => {
    const process = { pid: 7, exitCode: 0 };
    const require = (id: string) => (id === 'node:os' ? { homedir: () => w.there } : fs.promises);
    const out = await new Promise((log) => void vm.runInNewContext(text, { require, process, console: { log } }));
    await new Promise((r) => setImmediate(r));
    return { out: `${out}\n`, code: process.exitCode };
  };
  w.keys = path.join(w.there, '.ssh', 'authorized_keys');
  fs.mkdirSync(path.dirname(w.keys));
  return w;
}
const filesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null);

describe('acceptance 1: only the approved identity', () => {
  it('a host key other than the approved one stops every call, and the result names the changed identity', async () => {
    const w = setup();
    const link = await w.link();
    expect(await w.run(link, 'check')).toEqual({ ok: true });
    w.key = blobOf('another machine');
    w.commands.length = 0;
    for (const [verb, takesRun] of Object.entries(VERBS)) {
      const r = await w.run(link, verb, takesRun ? RUN : undefined, { source: 'x' });
      expect(r, verb).toMatchObject({ ok: false, code: 'identity-changed' });
      expect(r.why).toContain(`The identity of mac-mini has changed: you approved ${APPROVED}, and it now shows ${printOf(w.key)}`);
    }
    expect(await removeLink(link, { start: w.start })).toMatchObject({ ok: false, code: 'identity-changed', line: link.line });
    expect(w.commands).toEqual([]);
  });

  it('a machine that shows a key of another type is a changed identity too', async () => {
    const w = setup();
    const link = await w.link();
    w.says = `No RSA host key is known for ${ALIAS} and you have requested strict checking.\r\nHost key verification failed.\r\n`;
    expect(await w.run(link, 'check')).toMatchObject({ code: 'identity-changed' });
  });

  it('text from the other machine itself does not count as a changed identity', async () => {
    const w = setup();
    const link = await w.link();
    w.reply = () => ({ out: 'RVS1 {"ok":true,"at":0,"next":4}\n', err: 'Host key verification failed.\n', code: 255 });
    expect(await w.run(link, 'read', RUN)).toMatchObject({ ok: false, code: 'unreachable' });
  });
});

describe('the first contact', () => {
  it('without an approved fingerprint: gives the one that was read, signs in nowhere and stores nothing', async () => {
    const w = setup();
    expect(await writeLink({ name: ID[0], target: TARGET }, w.deps)).toMatchObject({ ok: false, code: 'not-approved', fingerprint: APPROVED, type: 'ssh-ed25519' });
    expect(filesIn(path.join(w.home, '.ravenseat'))).toBeNull();
    expect(w.commands).toEqual([]);
    expect(fs.existsSync(w.calls[0].opts.cwd)).toBe(false); // the temporary folder is gone
  });

  it.each([printOf(blobOf('another machine')), '', APPROVED.toLowerCase(), `${APPROVED} `])('the approved fingerprint is another one (%#): nothing is stored', async (fingerprint) => {
    const w = setup();
    expect(await w.add(fingerprint)).toMatchObject({ ok: false, code: 'other-fingerprint', fingerprint: APPROVED });
    expect(filesIn(path.join(w.home, '.ravenseat'))).toBeNull();
    expect(w.calls.map((c: Any) => c.program)).toEqual(['ssh']);
  });

  it('with it: stores exactly the key that was read, and a key pair with a restricted line that names us', async () => {
    const w = setup();
    const { ok, link } = await w.add();
    expect(ok).toBe(true);
    expect(filesIn(w.dir)).toEqual(['config', 'key', 'key.pub', 'known_hosts', 'machine.json']);
    expect(fs.readFileSync(path.join(w.dir, 'known_hosts'), 'utf8')).toBe(`${ALIAS} ssh-ed25519 ${HOST_KEY}\n`);
    expect(link.line).toMatch(/^restrict ssh-ed25519 [A-Za-z0-9+/]+=* ravenseat:[a-z0-9-]+:mac-mini$/);
    expect(readLink('mac-mini', w.deps)).toEqual(link);
  });

  it('a second add gives the same link without a call, and another address or fingerprint is refused', async () => {
    const w = setup();
    const link = await w.link();
    w.calls.length = 0;
    expect(await writeLink({ name: ID[0], target: TARGET }, w.deps)).toEqual({ ok: true, link });
    expect(await writeLink({ name: ID[0], target: 'ola@other' }, w.deps)).toMatchObject({ code: 'exists' });
    expect(await w.add(printOf(blobOf('another machine')))).toMatchObject({ code: 'exists' });
    expect(w.calls).toEqual([]);
  });

  it('a half made or damaged folder counts as none, and is made again', async () => {
    const w = setup();
    await w.link();
    const file = path.join(w.dir, 'machine.json');
    const good = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const bad of ['{', 'null', JSON.stringify({ ...good, main: 'a;b' }), JSON.stringify({ ...good, host: 'a b' })]) {
      fs.writeFileSync(file, bad);
      expect(() => readLink('mac-mini', w.deps)).toThrow(/damaged/);
    }
    expect((await w.add()).ok).toBe(true);
    fs.rmSync(file);
    expect(readLink('mac-mini', w.deps)).toBeNull();
    expect((await w.add()).ok).toBe(true);
  });

  it('the machine does not answer: ssh says why', async () => {
    const w = setup();
    w.down = true;
    expect(await w.add()).toMatchObject({ ok: false, code: 'unreachable', why: expect.stringContaining('Connection refused') });
  });
});

describe('acceptance 2: hostile values are refused before a process starts', () => {
  // Built here: each character that means something to a shell or an SSH config, inside, first and last.
  const chars = [' ', '"', "'", '\n', '\r', '\t', '\0', ';', '&', '|', '$', '`', '(', ')', '<', '>', '\\', '*', '?', '~', '#', '%', '!', '{', '=', ',', '/', 'å'];
  const hostile = [...chars.flatMap((c) => [`a${c}b`, `${c}ab`, `ab${c}`]), '-ab', '--', '', '.', '..', 'a'.repeat(300), undefined, null, 7, {}, ['ab']];

  it('machine name, user, host and the whole target', async () => {
    const w = setup();
    for (const v of hostile as Any[]) {
      const label = JSON.stringify(v);
      expect(() => checkName(v), label).toThrow();
      expect(() => readLink(v, w.deps), label).toThrow();
      for (const o of [{ name: v, target: TARGET }, { name: 'ab', target: v }, { name: 'ab', target: `${v}@host` }, { name: 'ab', target: `ola@${v}` }, { name: 'ab', target: `ola@host@${v}` }]) {
        if (['undefined', 'null', '7', 'ab'].includes(String(v)) && o.target?.includes?.('@')) continue; // plain words once they are text
        expect(await writeLink({ ...o, fingerprint: APPROVED }, w.deps), label).toMatchObject({ ok: false, code: 'input' });
      }
    }
    expect(w.calls).toEqual([]);
    expect(filesIn(w.home)).toEqual([]);
  });

  it('run id, verb, and a link that was changed on the way', async () => {
    const w = setup();
    const link = await w.link();
    w.calls.length = 0;
    for (const v of hostile as Any[]) {
      const label = JSON.stringify(v);
      expect(await w.run(link, 'start', v), label).toMatchObject({ code: 'input' });
      expect(await w.run(link, v), label).toMatchObject({ code: 'input' });
      for (const key of ['name', 'user', 'host', 'main', 'dir', 'fingerprint']) {
        const changed = { ...link, [key]: v };
        expect(await w.run(changed, 'check'), `${key} ${label}`).toMatchObject({ code: 'input' });
        expect(await removeLink(changed, { start: w.start }), `${key} ${label}`).toMatchObject({ code: 'input' });
        expect(() => gitEnv(changed), `${key} ${label}`).toThrow();
      }
    }
    expect(await w.run(link, 'check', RUN)).toMatchObject({ code: 'input' }); // takes none
    expect(await w.run(link, 'toString')).toMatchObject({ code: 'input' });
    expect(await removeLink({ ...link, dir: w.home }, { start: w.start })).toMatchObject({ code: 'input' });
    expect(w.calls).toEqual([]);
    expect(filesIn(w.dir)).toContain('key');
  });

  it('ordinary values pass', () => {
    expect(checkName('mac-mini')).toBe('mac-mini');
    expect(checkTarget(TARGET)).toEqual({ user: 'ola', host: '192.168.1.20' });
    expect(checkTarget('build_bot@Mac-Mini.local')).toEqual({ user: 'build_bot', host: 'Mac-Mini.local' });
    expect(checkTarget('ola@fe80::1')).toEqual({ user: 'ola', host: 'fe80::1' });
  });

  it('a call: a fixed alias, no shell here, fixed text there, and the input only on stdin', async () => {
    const w = setup();
    const link = await w.link();
    const input = { mission: ['it', "'s $(x) `y`\n"].join('') };
    await w.run(link, 'start', RUN, input);
    const { program, args, opts, input: sent } = w.calls.at(-1);
    expect([program, ...args]).toEqual([
      'ssh', '-T', '-F', path.join(w.dir, 'config'), ALIAS,
      `exec "$SHELL" -l -i -c 'echo "RVS1-PATH $PATH"; node ~/.ravenseat-worker/${link.main}/worker.mjs start ${RUN}'`,
    ]);
    expect(opts).toMatchObject({ shell: false, windowsHide: true, cwd: w.dir });
    expect(JSON.parse(sent)).toEqual(input);
  });
});

describe('acceptance 3: the config', () => {
  it('has every option, with forwarding of agent, ports and X11 off', async () => {
    const w = setup();
    await w.link();
    const file = path.join(w.dir, 'config');
    const o = optionsIn(file);
    expect(fs.readFileSync(file, 'utf8')).toMatch(new RegExp(`^Host ${ALIAS}\n`));
    expect(o).toMatchObject({
      HostName: '192.168.1.20', User: 'ola', HostKeyAlias: ALIAS,
      BatchMode: 'yes', StrictHostKeyChecking: 'yes', UpdateHostKeys: 'no', IdentitiesOnly: 'yes', IdentityAgent: 'none',
      ForwardAgent: 'no', ForwardX11: 'no', ClearAllForwardings: 'yes', PermitLocalCommand: 'no',
      ConnectTimeout: '10', ServerAliveInterval: '15', ServerAliveCountMax: '4',
    });
    for (const key of ['UserKnownHostsFile', 'GlobalKnownHostsFile']) expect(path.resolve(pathIn(o[key]))).toBe(path.join(w.dir, 'known_hosts'));
    expect(path.resolve(pathIn(o.IdentityFile))).toBe(path.join(w.dir, 'key'));
  });

  it('a home folder that ssh would read as something else is refused, and nothing is stored', async () => {
    const w = setup();
    const home = path.join(w.home, '${HOME}');
    expect(await writeLink({ name: ID[0], target: TARGET, fingerprint: APPROVED }, { ...w.deps, home })).toMatchObject({ code: 'input' });
    expect(filesIn(home)).toBeNull();
  });

  it('git gets the same config, also from a path with a space, a quote and a percent sign', async () => {
    const w = setup();
    const home = path.join(w.home, "O'Brien 100%");
    const { link } = await writeLink({ name: ID[0], target: TARGET, fingerprint: APPROVED }, { ...w.deps, home });
    const file = path.join(link.dir, 'config').replaceAll('\\', '/');
    expect(gitEnv(link)).toEqual({ GIT_SSH_COMMAND: `ssh -F '${file.replace("'", "'\\''")}'`, GIT_SSH_VARIANT: 'ssh' });
    expect(optionsIn(path.join(link.dir, 'config')).IdentityFile).toContain("O'Brien 100%%/");
  });
});

describe('acceptance 4: the private key', () => {
  it('is only in the folder in the home folder, and in no output, argument or input', async () => {
    const w = setup();
    const results: Any[] = [await writeLink({ name: ID[0], target: TARGET }, w.deps), await w.add(), await w.add(), readLink('mac-mini', w.deps)];
    const link = results.at(-1);
    results.push(gitEnv(link));
    for (const [verb, takesRun] of Object.entries(VERBS)) results.push(await w.run(link, verb, takesRun ? RUN : undefined, { source: 'x' }));
    expect(fs.readFileSync(path.join(w.dir, 'key'), 'utf8')).toContain(PRIVATE);
    expect(path.relative(w.home, link.dir).split(path.sep)).toEqual(['.ravenseat', 'machines', 'mac-mini']);
    expect(fs.readFileSync(path.join(w.dir, '..', '.gitignore'), 'utf8')).toBe('*\n');
    for (const c of w.calls) expect(c.opts.cwd).not.toBe(process.cwd());
    w.down = true;
    results.push(await w.run(link, 'check'), await removeLink(link, { start: w.start }));
    expect(JSON.stringify([results, w.calls])).not.toContain(PRIVATE);
    expect(filesIn(path.dirname(w.dir))).toEqual(['.gitignore', '.main-id']);
  });
});

describe('the id of this computer', () => {
  it('two computers with the same host name and home path have two, and removal on one leaves the line of the other', async () => {
    const w = setup();
    const first = await w.link();
    fs.renameSync(w.home, `${w.home} first`); // the same path is now the home folder of a new computer
    temps.push(`${w.home} first`);
    const second = await w.link();
    expect(second.dir).toBe(first.dir);
    expect(second.main).not.toBe(first.main);
    fs.writeFileSync(w.keys, `${first.line}\n${second.line}\n`);
    w.reply = w.node;
    expect(await removeLink(second, { start: w.start })).toEqual({ ok: true });
    expect(fs.readFileSync(w.keys, 'utf8')).toBe(`${first.line}\n`);
  });

  it('is made once: another machine, and the same one removed and added again, get the same', async () => {
    const w = setup();
    const { main } = await w.link();
    expect(main).toMatch(/^[a-z0-9][a-z0-9-]*-[0-9a-f]{16}$/);
    const other = await writeLink({ name: 'other', target: TARGET, fingerprint: APPROVED }, w.deps);
    expect(other.link.main).toBe(main);
    await removeLink(readLink('mac-mini', w.deps), { start: w.start });
    expect((await w.link()).main).toBe(main);
  });

  it.each(['', 'pc-12', 'a;b\n'])('a file that is not as we wrote it (%j) is made again, and a stored link keeps its own', async (text) => {
    const w = setup();
    const { main } = await w.link();
    fs.writeFileSync(path.join(w.dir, '..', '.main-id'), text);
    const { link } = await writeLink({ name: 'other', target: TARGET, fingerprint: APPROVED }, w.deps);
    expect(link.main).toMatch(/-[0-9a-f]{16}$/);
    expect(link.main).not.toBe(main);
    expect(readLink('mac-mini', w.deps)!.main).toBe(main);
  });
});

describe('acceptance 5: removal', () => {
  const comment = 'ravenseat:pc-1:mac-mini';
  const ours = `restrict ssh-ed25519 ${blobOf('ours')} ${comment}`;
  const others = [
    `ssh-rsa ${blobOf('a')} ola@laptop\r\n`,
    Buffer.from([0x23, 0x20, 0xff, 0xfe, 0xe5, 0x0a]).toString('latin1'), // a comment that is not UTF-8
    '\n   \n',
    `restrict ssh-ed25519 ${blobOf('b')} ${comment}-2\n`,
    `ssh-ed25519 ${blobOf('c')} not ${comment}\n`,
    `ssh-ed25519 ${blobOf('d')} ${comment} not\n`,
    `# ${ours}\n`,
    `command="echo ${comment}" ssh-ed25519 ${blobOf('e')} ola@tablet`, // no line end
  ];
  const drop = async (w: Any, text: string) => {
    fs.writeFileSync(w.keys, text, 'latin1');
    const r = await dropKeyLine({ fs: fs.promises, home: w.there }, comment);
    return [r.removed, fs.readFileSync(w.keys, 'latin1')];
  };

  it('takes only the line with our own comment, and leaves the others byte for byte', async () => {
    const w = setup();
    const rest = others.join('');
    for (let i = 0; i < others.length; i += 1) expect(await drop(w, [...others.slice(0, i), `${ours}\n`, ...others.slice(i)].join(''))).toEqual([1, rest]);
    expect(await drop(w, `${ours}\r\n${rest}\n${ours.replace('restrict ', '')}`)).toEqual([2, `${rest}\n`]);
    expect(await drop(w, rest)).toEqual([0, rest]);
    expect(await drop(w, ours)).toEqual([1, '']);
    expect(filesIn(path.dirname(w.keys))).toEqual(['authorized_keys']);
    fs.rmSync(w.keys);
    expect(await dropKeyLine({ fs: fs.promises, home: w.there }, comment)).toEqual({ removed: 0 });
  });

  it('a write that fails leaves the file as it was', async () => {
    const w = setup();
    fs.writeFileSync(w.keys, `${ours}\n${others[0]}`);
    const full = { ...fs.promises, writeFile: async () => Promise.reject(new Error('ENOSPC')) };
    await expect(dropKeyLine({ fs: full, home: w.there }, comment)).rejects.toThrow('ENOSPC');
    expect(fs.readFileSync(w.keys, 'utf8')).toBe(`${ours}\n${others[0]}`);
  });

  it('writes the file a link points to, with the rights it had', async () => {
    const w = setup();
    const real = path.join(w.there, 'keys');
    fs.writeFileSync(real, `${ours}\n`);
    fs.chmodSync(real, 0o640);
    const { mode } = fs.statSync(real);
    // Windows needs a right of its own to make a link, so only the look-up is a stand-in.
    expect(await dropKeyLine({ fs: { ...fs.promises, realpath: async () => real }, home: w.there }, comment)).toEqual({ removed: 1 });
    expect(fs.readFileSync(real, 'utf8')).toBe('');
    expect(fs.statSync(real).mode).toBe(mode);
    expect(filesIn(path.dirname(w.keys))).toEqual([]);
  });

  it('removeLink sends that as a program on stdin, then deletes the folder here', async () => {
    const w = setup();
    const link = await w.link();
    fs.writeFileSync(w.keys, `${others[0]}${link.line}\n`);
    w.reply = w.node;
    expect(await removeLink(link, { start: w.start })).toEqual({ ok: true });
    expect(w.commands).toEqual([`exec "$SHELL" -l -i -c 'echo "RVS1-PATH $PATH"; node -'`]);
    expect(fs.readFileSync(w.keys, 'utf8')).toBe(others[0]);
    expect(filesIn(w.dir)).toBeNull();
  });

  it('the machine cannot be reached: the key here is deleted, and the line to delete by hand is given', async () => {
    const w = setup();
    const link = await w.link();
    w.down = true;
    const r = await removeLink(link, { start: w.start });
    expect(r).toMatchObject({ ok: false, code: 'unreachable', line: link.line });
    expect(r.why).toMatch(/cannot be reached: .*Connection refused.*The key on this computer is deleted\. Delete this line by hand/);
    expect(filesIn(w.dir)).toBeNull();
  });

  it('our line is not where we look, but the key was let in: it says so', async () => {
    const w = setup();
    const link = await w.link();
    w.reply = w.node;
    expect(await removeLink(link, { start: w.start })).toMatchObject({ ok: false, code: 'line-not-found', line: link.line });
    expect(filesIn(w.dir)).toBeNull();
  });
});

describe('a Windows machine (MACH-WIN-1)', () => {
  const windows = async () => {
    const w = setup();
    w.banner = 'debug1: Remote protocol version 2.0, remote software version OpenSSH_for_Windows_9.5\r\n';
    return { w, link: await w.link() };
  };

  it('is known from what its SSH server calls itself, and that is kept; another server is not Windows', async () => {
    const { w, link } = await windows();
    expect(link.system).toBe('windows');
    expect(readLink('mac-mini', w.deps)!.system).toBe('windows');
    const other = setup();
    other.banner = 'debug1: Remote protocol version 2.0, remote software version OpenSSH_9.6p1 for_Windows\r\n';
    expect((await other.link()).system).toBeUndefined();
  });

  it('a call has fixed text that cmd.exe and PowerShell read alike, and git goes through worker.mjs', async () => {
    const { w, link } = await windows();
    await w.run(link, 'start', RUN, { mission: 'x' });
    expect(w.commands.at(-1)).toBe(
      `cmd /c "set RVS_SSH=1& cd /d %USERPROFILE%& set PATH& (where /q node || (echo RVS1-NO-NODE& exit 1))& node .ravenseat-worker/${link.main}/worker.mjs start ${RUN}"`,
    );
    const env = gitEnv(link);
    expect(env.GIT_SSH_VARIANT).toBe('simple');
    expect(env.GIT_SSH_COMMAND.endsWith(`/config' ${ALIAS} 'cmd /c "set RVS_SSH=1& cd /d %USERPROFILE%& node .ravenseat-worker/${link.main}/worker.mjs git"'`)).toBe(true);
  });

  it('no node: said by the line we print ourselves, in any language', async () => {
    const { w, link } = await windows();
    // `set PATH` prints every variable whose name starts so. A & in the PATH stays in it (EXT-REST-1).
    w.reply = () => ({ out: 'Path=C:\\Windows;C:\\Tools\\R&D;C:\\x\r\nPATHEXT=.COM;.EXE\r\nRVS1-NO-NODE\r\n', code: 1 });
    expect(await w.run(link, 'check')).toMatchObject({ ok: false, code: 'no-node', path: 'C:\\Windows;C:\\Tools\\R&D;C:\\x' });
  });

  const OURS = ['restrict ssh-ed25519 ', blobOf('ours'), ' ravenseat:pc-1:mac-mini'].join('');
  const OTHER = ['ssh-ed25519 ', blobOf('other'), ' ola@laptop'].join('');
  /** windowsKeyLine on two folders here. The rights are only recorded. */
  const keys = (admin: boolean, over: object = {}) => {
    const w = setup();
    const data = path.join(w.there, 'ProgramData');
    const shared = path.join(data, 'ssh', 'administrators_authorized_keys');
    fs.mkdirSync(path.dirname(shared), { recursive: true });
    const ran: Any[] = [];
    const tools = (file: string, args: string[]) => (ran.push([file, ...args]), file === 'whoami' ? `Everyone S-1-1-0 ${admin ? 'BUILTIN\\Administratorer S-1-5-32-544' : ''}` : '');
    const call = (what: object) => windowsKeyLine({ fs: { ...fs.promises, ...over }, home: w.there }, what as Any, { run: tools as Any, data });
    return { own: w.keys, shared, ran, call };
  };

  it('an administrator: our line goes in the file for administrators, with rights for them and the system only, before it is in place', async () => {
    const k = keys(true);
    fs.writeFileSync(k.shared, OTHER); // no line end
    await k.call({ add: OURS });
    expect(fs.readFileSync(k.shared, 'utf8')).toBe(`${OTHER}\n${OURS}\n`);
    expect(fs.existsSync(k.own)).toBe(false);
    expect(k.ran.at(-1)).toEqual(['icacls', expect.stringMatching(/administrators_authorized_keys\.ravenseat-\d+$/), '/inheritance:r', '/grant', '*S-1-5-32-544:F', '/grant', '*S-1-5-18:F']);
    await k.call({ add: OURS }); // once
    expect(fs.readFileSync(k.shared, 'utf8')).toBe(`${OTHER}\n${OURS}\n`);
    expect(await k.call({ drop: 'ravenseat:pc-1:mac-mini' })).toEqual({ removed: 1 });
    expect(fs.readFileSync(k.shared, 'utf8')).toBe(`${OTHER}\n`);
    expect(filesIn(path.dirname(k.shared))).toEqual(['administrators_authorized_keys']);
  });

  it('another account: its own file, and the closed one is left alone', async () => {
    const readFile = async (file: string, enc: Any) => {
      if (String(file).includes('administrators')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      return fs.promises.readFile(file, enc);
    };
    const k = keys(false, { readFile });
    await k.call({ add: OURS });
    expect(fs.readFileSync(k.own, 'utf8')).toBe(`${OURS}\n`);
    expect(await k.call({ drop: 'ravenseat:pc-1:mac-mini' })).toEqual({ removed: 1 });
    expect(k.ran.some(([file]: string[]) => file === 'icacls')).toBe(false);
  });

  it('a file with keys that cannot be read, or rights that cannot be set, is never written over', async () => {
    const closed = keys(true, { readFile: async () => Promise.reject(Object.assign(new Error('EPERM: not permitted'), { code: 'EPERM' })) });
    fs.writeFileSync(closed.shared, OTHER);
    await expect(closed.call({ add: OURS })).rejects.toThrow('EPERM');
    expect(fs.readFileSync(closed.shared, 'utf8')).toBe(OTHER);
    const w = keys(true);
    fs.writeFileSync(w.shared, OTHER);
    const run = (file: string) => {
      if (file === 'icacls') throw new Error('icacls failed');
      return 'S-1-5-32-544';
    };
    await expect(windowsKeyLine({ fs: fs.promises, home: path.dirname(path.dirname(w.own)) }, { add: OURS } as Any, { run: run as Any, data: path.dirname(path.dirname(w.shared)) })).rejects.toThrow('icacls');
    expect(fs.readFileSync(w.shared, 'utf8')).toBe(OTHER);
    expect(filesIn(path.dirname(w.shared))).toEqual(['administrators_authorized_keys']);
  });

  it('removal that cannot reach the machine names both files', async () => {
    const { w, link } = await windows();
    w.down = true;
    expect((await removeLink(link, { start: w.start })).why).toContain(R`C:\ProgramData\ssh\administrators_authorized_keys (ola is an administrator there)`);
  });
});

describe('a call and its answer', () => {
  it.each(['ssh', 'ssh-keygen'])('%s is not installed: one line says which, and nothing is stored', async (program) => {
    const w = setup();
    w.missing = program;
    expect(await w.add()).toEqual({ ok: false, code: 'no-program', why: `${program} is not installed on this computer, or it is not on the PATH.` });
    expect(filesIn(w.dir)).toBeNull();
  });

  it('gives each answer as it comes and the last one at the end, past what a login shell prints', async () => {
    const w = setup();
    const link = await w.link();
    w.reply = () => ({ out: 'Welcome RVS1 {"ok":false}\n\u001b]0;xRVS1-PATH /usr/bin:/bin\nRVS1 {"ok":true,"n":1}\nRVS1 {"ok":true,"end":true}\nbye' });
    const seen: Any[] = [];
    expect(await w.run(link, 'read', RUN, { from: 0 }, { onAnswer: (a: Any) => seen.push(a) })).toEqual({ ok: true, end: true });
    expect(seen).toEqual([{ ok: true, n: 1 }, { ok: true, end: true }]);
  });

  it.each([
    ['a refusal from the worker', { out: 'RVS1 {"ok":false,"code":"running","why":"w"}\n', code: 1 }, { ok: false, code: 'running', why: 'w' }],
    ['a yes with a failing exit code', { out: 'RVS1 {"ok":true}\n', code: 1 }, { ok: false, code: 'no-answer' }],
    ['a yes from a lost connection', { out: 'RVS1 {"ok":true}\n', code: 255 }, { ok: false, code: 'unreachable' }],
    ['half a line', { out: 'RVS1 {"ok":true}' }, { ok: false, code: 'no-answer' }],
    ['a line that is not JSON', { out: 'RVS1 {"ok":true}\nRVS1 {"ok"\n' }, { ok: false, code: 'bad-answer' }],
    ['no key let in', { err: 'ola@h: Permission denied (publickey).\r\n', code: 255 }, { ok: false, code: 'sign-in' }],
    ['no node', { out: 'RVS1-PATH /usr/bin:/bin\n', err: 'zsh: command not found: node\n', code: 127 }, { ok: false, code: 'no-node', path: '/usr/bin:/bin', said: 'zsh: command not found: node' }],
    ['no worker.mjs', { err: "Error: Cannot find module '/home/ola/.ravenseat-worker/x/worker.mjs'\nNode.js v24\n", code: 1 }, { ok: false, code: 'no-worker' }],
  ])('%s', async (_what, reply, result) => {
    const w = setup();
    const link = await w.link();
    w.reply = () => reply;
    expect(await w.run(link, 'state', RUN)).toMatchObject(result);
  });

  it('text in an answer cannot steer a terminal: only newline and tab are left of the control characters', async () => {
    const w = setup();
    const link = await w.link();
    const bad = '\u001b]52;c;eA==\u0007a\u009b2J\r\b\0\u007f\n\tb';
    const good = ']52;c;eA==a2J\n\tb';
    const reply = (ok: boolean) => ({ out: `RVS1 ${JSON.stringify({ ok, code: bad, why: bad, list: [bad, 1, null, { [bad]: bad }] })}\n`, code: ok ? 0 : 1 });
    const seen: Any[] = [];
    for (const ok of [true, false]) {
      w.reply = () => reply(ok);
      expect(await w.run(link, 'state', RUN, {}, { onAnswer: (a: Any) => seen.push(a) })).toEqual({ ok, code: good, why: good, list: [good, 1, null, { [good]: good }] });
    }
    expect(seen.map((a) => a.why)).toEqual([good, good]);
    const r = await removeLink(link, { start: w.start });
    expect(r).toMatchObject({ ok: false, code: good });
    expect(r.why).toMatch(/^[^\p{Cc}]*\n\tb The key on this computer is deleted/u);
  });

  it('ends a call that takes too long, is stopped, or whose answer cannot be used here', async () => {
    const w = setup();
    const link = await w.link();
    w.reply = () => ({ out: 'RVS1 {"ok":true}\n', hang: true });
    expect(await w.run(link, 'state', RUN, {}, { limitMs: 20 })).toMatchObject({ code: 'unreachable' });
    const stop = new AbortController();
    expect(await w.run(link, 'read', RUN, {}, { signal: stop.signal, onAnswer: () => stop.abort() })).toMatchObject({ code: 'stopped' });
    expect(await w.run(link, 'read', RUN, {}, { signal: stop.signal })).toMatchObject({ code: 'stopped' });
    const onAnswer = () => {
      throw new Error('disk full');
    };
    await expect(w.run(link, 'read', RUN, {}, { onAnswer })).rejects.toThrow('disk full');
  });

  it('install puts worker.mjs in our folder over there', async () => {
    const w = setup();
    const link = await w.link();
    w.reply = w.node;
    const source = ['// it', "'s `${x}`\n"].join('');
    expect(await w.run(link, 'install', undefined, { source })).toEqual({ ok: true });
    const dir = path.join(w.there, '.ravenseat-worker', link.main);
    expect(filesIn(dir)).toEqual(['worker.mjs']);
    expect(fs.readFileSync(path.join(dir, 'worker.mjs'), 'utf8')).toBe(source);
    expect(await w.run(link, 'install')).toMatchObject({ code: 'input' });
    await expect(putWorker({ fs: { ...fs.promises, writeFile: async () => Promise.reject(new Error('ENOSPC')) }, home: w.there }, link.main, 'new')).rejects.toThrow('ENOSPC');
    expect(fs.readFileSync(path.join(dir, 'worker.mjs'), 'utf8')).toBe(source);
  });

  it('a link whose folder is gone starts nothing', async () => {
    const w = setup();
    const link = await w.link();
    fs.rmSync(w.dir, { recursive: true });
    w.calls.length = 0;
    expect(await w.run(link, 'check')).toMatchObject({ code: 'no-link' });
    expect(w.calls).toEqual([]);
  });
});
