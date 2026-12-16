// =============================================================
// commitSign.js: ravenseat's own commits (the merge commit, the changelog amend, the merge conclusion, resume's saved
// work, undo's revert) under commit signing, and the optional commit trailers (GIT-SIGN-1, owner git review 13.12).
//
// Why: ravenseat runs git commit in hidden child shells (windowsHide, no terminal, stdin ignored or piped). With
// commit.gpgsign=true a signer that needs a prompt (a GPG passphrase, an SSH key passphrase, a YubiKey PIN or touch, a
// 1Password unlock) either waits for an answer nobody can give or fails with git's own short error. So:
//   - commitRun: every ravenseat commit goes through it. With signing on it runs under a time limit
//     (commits.signTimeoutSec, default 60), and a signing failure or a time-out gives ONE line that names signing, the
//     setting and what to do, instead of a hang or a bare "fatal: failed to write commit object".
//   - doctorRow: what doctor says about commit.gpgsign / gpg.format and the configured trailers.
//   - withTrailers: commits.trailers (for example "Signed-off-by: Name <mail>") appended to ravenseat's merge messages
//     (lib/batchMerge.js messageFor, used by merge-track.mjs and the batch merge), once each, in the trailer block.
// Nothing here changes the owner's git config: the advice is the repo-local command.
// Used by: merge-track.mjs, lib/batchMerge.js, cli/run.mjs, cli/undo.mjs, cli/doctorRepo.mjs.
// Tested in: lib/__tests__/commitSign.test.ts (pure, injected git) and __tests__/commitSignGit.test.ts (real git).
// =============================================================
const { spawnSync } = require('node:child_process');

const DEFAULT_TIMEOUT_SEC = 60;
/** A trailer line: a token, ": ", a value on one line (the form git interpret-trailers reads). */
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*: \S[^\r\n]*$/;
/** git's and the signers' words for a signing failure (gpg, ssh-keygen, the signing key settings). */
const SIGNING_TEXT =
  /gpg failed to sign|signing failed|failed to sign|user\.signingkey|gpg\.ssh\.|ssh-keygen|no secret key|pinentry|cannot (?:run|spawn) \S*(?:gpg|ssh|sign)/i;
const FIX =
  'Unlock the signer before ravenseat commits (gpg-agent or ssh-agent with the key loaded, 1Password or the YubiKey ready), or turn signing off for this repo only: git config commit.gpgsign false';

/** The commits settings from the configuration, with the defaults for missing or invalid values. Pure. */
function settings(cfg = {}) {
  const c = cfg && typeof cfg.commits === 'object' && cfg.commits ? cfg.commits : {};
  const trailers = Array.isArray(c.trailers)
    ? c.trailers.filter((t) => typeof t === 'string').map((t) => t.trim()).filter((t) => TRAILER.test(t))
    : [];
  const sec = c.signTimeoutSec;
  const signTimeoutSec = Number.isInteger(sec) && sec >= 5 && sec <= 600 ? sec : DEFAULT_TIMEOUT_SEC;
  return { trailers, signTimeoutSec };
}

/** The trailers in commits.trailers that are not valid lines (doctor names them). Pure. */
function badTrailers(cfg = {}) {
  const t = cfg?.commits?.trailers;
  if (!Array.isArray(t)) return [];
  return t.filter((x) => typeof x !== 'string' || !TRAILER.test(x.trim())).map(String);
}

/**
 * The signing setup git reads in `cwd`: { on, format, key }. `run(args)` returns { status, stdout } (injected in the
 * tests); git config --get exits 1 for a key that is not set. key is only whether a signing key is set, never its value.
 */
function readSigning({ cwd = process.cwd(), env = process.env, prefix = [], run = null } = {}) {
  const get =
    run ??
    ((args) => spawnSync('git', [...prefix, ...args], { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }));
  const val = (key, type) => {
    const r = get(['config', ...(type ? [`--type=${type}`] : []), '--get', key]);
    return r && r.status === 0 ? String(r.stdout ?? '').trim() : '';
  };
  const on = val('commit.gpgsign', 'bool') === 'true';
  if (!on) return { on: false, format: '', key: false };
  return { on, format: val('gpg.format') || 'openpgp', key: Boolean(val('user.signingkey')) };
}

/**
 * The first two lines of git's output that speak of signing, or the last non-empty line. Pure. GIT-SIGN-1 review L1:
 * gpg names the key's owner (`skipped "Name <mail>": No secret key`); the mail address and the name before it are
 * replaced, so the line can go into an error text and a log; so are a quoted user ID with no mail and the user name in a
 * home-folder path.
 */
function signingDetail(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hits = lines.filter((l) => SIGNING_TEXT.test(l)).slice(0, 2);
  return (hits.length ? hits.join('; ') : lines[lines.length - 1] ?? '')
    .replace(/"[^"\n]*<[^<>\s]+@[^<>\s]+>"/g, '"<key owner>"')
    .replace(/<[^<>\s]+@[^<>\s]+>/g, '<mail>')
    // KS-S7 security review L2: a quoted user ID with no mail, and the user name in a home-folder path (an ssh-format
    // signing error shows the key file: C:\Users\<name>\.ssh\..., /home/<name>/..., /Users/<name>/...).
    .replace(/\b(skipped|user ID)\s+"(?!<key owner>")[^"\n]*"/gi, '$1 "<key owner>"')
    .replace(/\b([A-Za-z]:[\\/]+Users[\\/]+)[^\\/"'\s]+/gi, '$1<user>')
    .replace(/(^|[\s"'(=:])(\/(?:home|Users)\/)[^/"'\s]+/g, '$1$2<user>')
    .replace(/:$/, '')
    .slice(0, 240);
}

/**
 * The one line for a commit that signing stopped, or null when signing is not the cause. A time-out counts only with
 * signing on (the time limit is only set then). Pure.
 * @param {{ status: number|null, stdout?: string, stderr?: string, error?: { code?: string }|null, signal?: string|null }} r
 */
function failureLine(r, setup, { timeoutSec = DEFAULT_TIMEOUT_SEC, what = 'the commit' } = {}) {
  const text = `${r?.stderr ?? ''}\n${r?.stdout ?? ''}`;
  const how = `commit.gpgsign=true, gpg.format=${setup?.format || 'openpgp'}`;
  const timedOut = r?.error?.code === 'ETIMEDOUT' || (r?.status == null && Boolean(r?.signal));
  if (setup?.on && timedOut) {
    return (
      `COMMIT SIGNING STOPPED: ${what} did not finish within ${timeoutSec} s (${how}): the signer is waiting for a ` +
      `passphrase, PIN or touch that ravenseat's hidden shell cannot show. ${FIX}.`
    );
  }
  if (r?.status === 0) return null;
  if (!SIGNING_TEXT.test(text) && !(setup?.on && /failed to write commit object/i.test(text))) return null;
  return `COMMIT SIGNING FAILED: ${what} could not be signed (${how}): ${signingDetail(text)}. ${FIX}.`;
}

/**
 * Runs one git commit command (commit, merge, revert ...) for ravenseat. With signing on: a time limit
 * (commits.signTimeoutSec) and, on a signing failure, the `signing` line. `prefix` goes before args (-C, -c ...).
 * @returns {{ status: number|null, stdout: string, stderr: string, error: Error|null, signing: string|null }}
 */
function commitRun(args, { cwd = process.cwd(), env = process.env, input, cfg = {}, prefix = [], what, run = spawnSync, setup = null } = {}) {
  const s = setup ?? readSigning({ cwd, env, prefix });
  const { signTimeoutSec } = settings(cfg);
  const opts = {
    cwd,
    env,
    encoding: 'utf8',
    input,
    maxBuffer: 256 << 20,
    windowsHide: true,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  };
  if (s.on) Object.assign(opts, { timeout: signTimeoutSec * 1000, killSignal: 'SIGKILL' });
  const r = run('git', [...prefix, ...args], opts);
  return {
    status: r.status,
    stdout: String(r.stdout ?? ''),
    stderr: String(r.stderr ?? ''),
    error: r.error ?? null,
    signing: failureLine(r, s, { timeoutSec: signTimeoutSec, what }),
  };
}

/**
 * commitRun in the shape of a plain spawnSync of git (merge-track.mjs gitOk): the signing line, when there is one, goes
 * first in stderr, so the caller's existing error print shows it. `o` = commitRun's options; the caller passes the same
 * cwd, env and prefix its own git calls use (merge-track.mjs: the staging copy it runs in, QUOTE_OFF).
 */
function commitOk(o, ...args) {
  const r = commitRun(args, o);
  return { status: r.status, stdout: r.stdout, stderr: r.signing ? `${r.signing}\n${r.stderr}` : r.stderr, error: r.error, signing: r.signing };
}

/** commits.trailers appended to a commit message: once each, in the closing trailer block. Pure. */
function withTrailers(message, cfg = {}) {
  const text = String(message ?? '').replace(/\s+$/, '');
  const add = settings(cfg).trailers.filter((t) => !text.split('\n').includes(t));
  if (!add.length) return text;
  const para = text.split(/\n\s*\n/);
  const last = para.length > 1 ? para[para.length - 1] : '';
  const isTrailers = last && last.split('\n').every((l) => TRAILER.test(l));
  return `${text}${isTrailers ? '\n' : '\n\n'}${[...new Set(add)].join('\n')}`;
}

/** doctor's row about signing and trailers: { status: 'INFO'|'WARN', message, fix }. Pure. */
function doctorRow(setup, cfg = {}) {
  const { trailers, signTimeoutSec } = settings(cfg);
  const bad = badTrailers(cfg);
  const tr = trailers.length ? ` commits.trailers adds ${trailers.length} trailer(s) to ravenseat's merge commits.` : '';
  const badText = bad.length ? ` commits.trailers has ${bad.length} line(s) that are not "Token: value" and are left out.` : '';
  if (!setup?.on) {
    return {
      status: bad.length ? 'WARN' : 'INFO',
      message: `commit.gpgsign is off: ravenseat's merge and save commits are not signed.${tr}${badText}`,
      fix: bad.length
        ? 'write each trailer as one "Token: value" line, e.g. "Signed-off-by: Name <mail>"'
        : 'nothing to do; git config commit.gpgsign true signs them',
    };
  }
  const sshNoKey = setup.format === 'ssh' && !setup.key;
  const message =
    `commit.gpgsign=true (gpg.format ${setup.format || 'openpgp'}, signing key ${setup.key ? 'set' : 'not set'}): ravenseat signs its ` +
    `merge, changelog and save commits in a hidden shell with no prompt; a signer that asks for a passphrase, PIN or touch ` +
    `stops the commit after ${signTimeoutSec} s with a COMMIT SIGNING line.` +
    (sshNoKey ? ' With gpg.format ssh and no user.signingkey every signed commit fails.' : '') +
    tr +
    badText;
  return { status: sshNoKey || bad.length ? 'WARN' : 'INFO', message, fix: `${FIX} (commits.signTimeoutSec sets the time limit)` };
}

module.exports = { DEFAULT_TIMEOUT_SEC, TRAILER, settings, badTrailers, readSigning, signingDetail, failureLine, commitRun, commitOk, withTrailers, doctorRow };
