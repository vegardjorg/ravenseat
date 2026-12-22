'use strict';
// lib/headlessOpen.js: whether the board may start a browser (ECO-6, owner 17.12).
//
// In WSL, a dev container, GitHub Codespaces or an SSH session a browser start fails or opens nothing the owner can see
// (xdg-open without a desktop, or a browser on the remote machine). There the board prints the plain localhost link and
// starts nothing. The signs: WSL_DISTRO_NAME, CODESPACES, REMOTE_CONTAINERS or SSH_CONNECTION set (not empty, not
// "false" or "0"), or a /.dockerenv file (Docker) on Linux. Pure, with the environment and the file check passed in.

const SIGNS = Object.freeze([
  ['WSL_DISTRO_NAME', 'WSL'],
  ['CODESPACES', 'Codespaces'],
  ['REMOTE_CONTAINERS', 'a dev container'],
  ['SSH_CONNECTION', 'an SSH session'],
]);

const isSet = (v) => v != null && String(v).trim() !== '' && !/^(false|0)$/i.test(String(v).trim());

/**
 * Where the board runs when no browser should start ('WSL', 'Codespaces', 'a dev container', 'a container',
 * 'an SSH session'), or null when a browser start is fine.
 * @param {object} [o] { env, platform, exists(path) }
 * @returns {string|null}
 */
function headlessReason(o = {}) {
  const env = o.env ?? process.env;
  for (const [name, what] of SIGNS) if (isSet(env?.[name])) return what;
  const platform = o.platform ?? process.platform;
  if (platform === 'linux') {
    const exists = o.exists ?? ((p) => require('node:fs').existsSync(p));
    try {
      if (exists('/.dockerenv')) return 'a container';
    } catch {
      // an unreadable root is no sign either way
    }
  }
  return null;
}

/** The start line when no browser starts: the plain link (never the key) and how to get one with the key. */
function headlessLine(link, reason, cli = 'ravenseat') {
  return (
    `Open ${link} in your browser (no browser start in ${reason}). The key stays hidden: start the board with ` +
    `${cli} board --key-file <file> to get the link with its key in that file.`
  );
}

module.exports = { headlessReason, headlessLine, SIGNS };
