// =============================================================
// commitSign.test.ts: ravenseat's commits under commit signing, and the commit trailers (lib/commitSign.js, GIT-SIGN-1).
//
// Locks: (1) a signing failure or a time-out with commit.gpgsign=true gives one line that names signing, the setting and
// the repo-local fix, and a failure that has nothing to do with signing gives none; (2) commitRun sets a time limit only
// when signing is on; (3) readSigning reads commit.gpgsign, gpg.format and whether a key is set (never its value);
// (4) doctor's row names the setting, and warns for ssh signing without a key and for bad trailer lines; (5) the
// configured trailers land once in ravenseat's merge message (batchMerge messageFor), in the closing trailer block.
// Pure: git is injected, no process starts (the real git run is in __tests__/commitSignGit.test.ts).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CS = require('../../../../plugin/scripts/orchestrator/lib/commitSign.js') as any;
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const ON = { on: true, format: 'openpgp', key: true };
const OFF = { on: false, format: '', key: false };
const GPG_ERR = 'error: cannot spawn no-such-signer: No such file or directory\nerror: gpg failed to sign the data:\n(no gpg output)\nfatal: failed to write commit object\n';

describe('signingDetail', () => {
  // GIT-SIGN-1 review L1: gpg names the key owner; that never reaches an error text or a log.
  it('keeps the signing lines and replaces the key owner and mail address', () => {
    const d = CS.signingDetail('gpg: skipped "Fake Owner <fake-owner@example.test>": No secret key\nerror: gpg failed to sign the data\n');
    expect(d).toBe('gpg: skipped "<key owner>": No secret key; error: gpg failed to sign the data');
    expect(CS.signingDetail('error: no key for <fake@example.test>')).not.toContain('fake@example.test');
    expect(CS.signingDetail('')).toBe('');
  });

  // KS-S7 security review L2: a quoted user ID with no mail, and ssh-format errors that show the key path in a home folder.
  it('replaces a quoted user ID with no mail and the user name in home-folder paths', () => {
    expect(CS.signingDetail('gpg: skipped "Fake Owner": No secret key')).toBe('gpg: skipped "<key owner>": No secret key');
    expect(CS.signingDetail('gpg: signing failed: user ID "fake-owner" not found')).not.toContain('fake-owner');
    const win = CS.signingDetail('error: Load key "C:\\Users\\fake-user\\.ssh\\id_ed25519": invalid format\nfatal: failed to write commit object');
    expect(win).not.toContain('fake-user');
    expect(CS.signingDetail('error: ssh-keygen: C:/Users/fake-user/.ssh/id_ed25519.pub: No such file')).toContain('C:/Users/<user>/.ssh/');
    expect(CS.signingDetail('error: ssh-keygen: cannot load /home/fake-user/.ssh/key.pub')).toContain('/home/<user>/.ssh/key.pub');
    expect(CS.signingDetail('error: ssh-keygen: cannot load /Users/fake-user/.ssh/key.pub')).toContain('/Users/<user>/.ssh/key.pub');
    // A signing line with no identity in it is kept as it was.
    expect(CS.signingDetail('error: gpg failed to sign the data')).toBe('error: gpg failed to sign the data');
  });
});

describe('failureLine', () => {
  it('names signing, the setting and the fix for a gpg failure', () => {
    const line = CS.failureLine({ status: 128, stderr: GPG_ERR }, ON, { what: 'the merge commit' });
    expect(line).toMatch(/^COMMIT SIGNING FAILED: the merge commit could not be signed \(commit\.gpgsign=true, gpg\.format=openpgp\)/);
    expect(line).toMatch(/gpg failed to sign the data/);
    expect(line).toMatch(/git config commit\.gpgsign false/);
  });

  it('names a time-out with signing on as signing, not as a bare time-out', () => {
    const line = CS.failureLine({ status: null, signal: 'SIGKILL', error: { code: 'ETIMEDOUT' } }, { on: true, format: 'ssh', key: true }, { timeoutSec: 30 });
    expect(line).toMatch(/^COMMIT SIGNING STOPPED: the commit did not finish within 30 s \(commit\.gpgsign=true, gpg\.format=ssh\)/);
    expect(line).toMatch(/passphrase, PIN or touch/);
  });

  it('says nothing for a success, a hook failure, or a time-out without signing', () => {
    expect(CS.failureLine({ status: 0, stderr: '' }, ON)).toBeNull();
    expect(CS.failureLine({ status: 1, stderr: 'pre-commit hook failed: lint' }, ON)).toBeNull();
    expect(CS.failureLine({ status: null, signal: 'SIGKILL', error: { code: 'ETIMEDOUT' } }, OFF)).toBeNull();
  });

  it('takes the ssh key setting error as signing', () => {
    const line = CS.failureLine({ status: 128, stderr: 'fatal: either user.signingkey or gpg.ssh.defaultKeyCommand needs to be configured\n' }, { on: true, format: 'ssh', key: false });
    expect(line).toMatch(/COMMIT SIGNING FAILED.*user\.signingkey/);
  });
});

describe('commitRun', () => {
  const fake = (result: any) => {
    const calls: any[] = [];
    const run = (cmd: string, args: string[], opts: any) => {
      calls.push({ cmd, args, opts });
      return result;
    };
    return { calls, run };
  };

  it('sets a time limit and the signing line only with signing on', () => {
    const f = fake({ status: 128, stdout: '', stderr: GPG_ERR });
    const r = CS.commitRun(['commit', '-q', '-m', 'x'], { cfg: { commits: { signTimeoutSec: 20 } }, setup: ON, run: f.run, prefix: ['-C', 'here'] });
    expect(f.calls[0].args).toEqual(['-C', 'here', 'commit', '-q', '-m', 'x']);
    expect(f.calls[0].opts.timeout).toBe(20_000);
    expect(f.calls[0].opts.windowsHide).toBe(true);
    expect(f.calls[0].opts.stdio[0]).toBe('ignore');
    expect(r.signing).toMatch(/COMMIT SIGNING FAILED/);

    const g = fake({ status: 0, stdout: '', stderr: '' });
    const ok = CS.commitRun(['commit', '-F', '-'], { setup: OFF, run: g.run, input: 'msg' });
    expect(g.calls[0].opts.timeout).toBeUndefined();
    expect(g.calls[0].opts.stdio[0]).toBe('pipe');
    expect(ok.signing).toBeNull();
  });

  it('commitOk (merge-track.mjs merge commit) runs in the given cwd with the given prefix and puts the signing line first in stderr', () => {
    const f = fake({ status: 128, stdout: '', stderr: GPG_ERR });
    const env = { PATH: 'x' };
    const r = CS.commitOk({ cfg: {}, what: 'the merge commit', cwd: 'C:/staging-copy', env, prefix: ['-c', 'core.quotepath=off'], setup: ON, run: f.run }, 'merge', '--no-ff', '-m', 'm', 'abc');
    expect(f.calls[0].args).toEqual(['-c', 'core.quotepath=off', 'merge', '--no-ff', '-m', 'm', 'abc']);
    expect(f.calls[0].opts.cwd).toBe('C:/staging-copy');
    expect(f.calls[0].opts.env).toBe(env);
    expect(r.status).toBe(128);
    expect(r.stderr.split('\n')[0]).toMatch(/^COMMIT SIGNING FAILED: the merge commit could not be signed/);
    expect(r.stderr).toContain('fatal: failed to write commit object');
  });

  it('falls back to the default time limit for a value out of range', () => {
    expect(CS.settings({ commits: { signTimeoutSec: 1 } }).signTimeoutSec).toBe(CS.DEFAULT_TIMEOUT_SEC);
    expect(CS.settings({ commits: { signTimeoutSec: 'x' } }).signTimeoutSec).toBe(CS.DEFAULT_TIMEOUT_SEC);
    expect(CS.settings({}).signTimeoutSec).toBe(CS.DEFAULT_TIMEOUT_SEC);
  });
});

describe('readSigning', () => {
  const runFrom = (values: Record<string, string>) => (args: string[]) => {
    const key = args[args.length - 1];
    return key in values ? { status: 0, stdout: `${values[key]}\n` } : { status: 1, stdout: '' };
  };

  it('reads the setting, the format and whether a key is set', () => {
    expect(CS.readSigning({ run: runFrom({}) })).toEqual(OFF);
    expect(CS.readSigning({ run: runFrom({ 'commit.gpgsign': 'false', 'gpg.format': 'ssh' }) })).toEqual(OFF);
    expect(CS.readSigning({ run: runFrom({ 'commit.gpgsign': 'true' }) })).toEqual({ on: true, format: 'openpgp', key: false });
    const s = CS.readSigning({ run: runFrom({ 'commit.gpgsign': 'true', 'gpg.format': 'ssh', 'user.signingkey': 'C:/keys/fake-id.pub' }) });
    expect(s).toEqual({ on: true, format: 'ssh', key: true });
    expect(JSON.stringify(s)).not.toMatch(/fake-id/);
  });
});

describe('doctorRow', () => {
  it('says signing is off, or what happens with it on', () => {
    expect(CS.doctorRow(OFF, {})).toMatchObject({ status: 'INFO', message: expect.stringMatching(/commit\.gpgsign is off/) });
    const on = CS.doctorRow(ON, {});
    expect(on.status).toBe('INFO');
    expect(on.message).toMatch(/commit\.gpgsign=true \(gpg\.format openpgp, signing key set\)/);
    expect(on.message).toMatch(/hidden shell with no prompt/);
    expect(on.fix).toMatch(/git config commit\.gpgsign false/);
  });

  it('warns for ssh signing without a key and for a bad trailer line', () => {
    expect(CS.doctorRow({ on: true, format: 'ssh', key: false }, {}).status).toBe('WARN');
    const bad = CS.doctorRow(OFF, { commits: { trailers: ['Signed-off-by: A <a@b.c>', 'no colon here'] } });
    expect(bad.status).toBe('WARN');
    expect(bad.message).toMatch(/adds 1 trailer/);
    expect(bad.message).toMatch(/1 line\(s\) that are not/);
  });
});

describe('withTrailers and the merge message', () => {
  const cfg = { commits: { trailers: ['Signed-off-by: Owner Name <owner@yourdomain.test>', '  Reviewed-by: Queue  '] } };

  it('appends each trailer once, after a blank line or in the trailer block', () => {
    expect(CS.withTrailers('Merge branch \'queue/X\'', cfg)).toBe(
      "Merge branch 'queue/X'\n\nSigned-off-by: Owner Name <owner@yourdomain.test>\nReviewed-by: Queue",
    );
    expect(CS.withTrailers('Subject\n\nRefs: #12', cfg)).toBe('Subject\n\nRefs: #12\nSigned-off-by: Owner Name <owner@yourdomain.test>\nReviewed-by: Queue');
    const once = CS.withTrailers(CS.withTrailers('Subject', cfg), cfg);
    expect(once.match(/Signed-off-by/g)).toHaveLength(1);
    expect(CS.withTrailers('Subject', {})).toBe('Subject');
  });

  it('puts the configured trailer on ravenseat\'s merge message, with and without an issue link', () => {
    expect(BM.messageFor({ branch: 'queue/X' }, { into: 'main', config: cfg })).toMatch(/\n\nSigned-off-by: Owner Name <owner@yourdomain\.test>\nReviewed-by: Queue$/);
    const withIssue = BM.messageFor({ branch: 'queue/X', issue: { repo: 'acme/tool', number: 12 } }, { into: 'main', originRepo: 'acme/tool', config: cfg });
    expect(withIssue).toBe("Merge branch 'queue/X'\n\nRefs: #12\nSigned-off-by: Owner Name <owner@yourdomain.test>\nReviewed-by: Queue");
    expect(BM.messageFor({ branch: 'queue/X' }, { into: 'main', config: {} })).toBe("Merge branch 'queue/X'");
  });
});
