// =============================================================
// clients/jsonAnswer.cjs: the one bounded JSON read the client bridges and the user hooks share (HOOKS-1, owner 17.12:
// "one copy"). Before, antigravity/bridge.cjs and codex/bridge.cjs each had their own readBounded, and
// antigravity/events.js its own capped parse.
//
//   readBounded(input, { maxBytes, timeoutMs })  the whole of a readable stream as text; rejects over maxBytes or when it
//                                                 has not ended in timeoutMs, and destroys the stream either way
//   parseObject(text, { maxBytes })               one JSON object (not an array, not null) from text of at most maxBytes;
//                                                 throws on anything else
//
// Pure apart from the stream it is given: starts no process, opens no network, writes no file. Tested in
// tests/orchestrator/lib/__tests__/userHooks.test.ts and through both bridges (clientCodexBridge, antigravityHooks).
// =============================================================
'use strict';

/** The default caps: 1 MiB of input, read for at most 3 s. */
const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 3000;

/**
 * The whole of a readable stream as text, or a rejection when it is larger than maxBytes or not ended in timeoutMs.
 * On either limit the stream is destroyed, so it holds nothing open.
 * @param {NodeJS.ReadableStream} input
 * @param {{ maxBytes?: number, timeoutMs?: number }} [o]
 * @returns {Promise<string>}
 */
function readBounded(input, { maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        input.destroy?.();
        reject(err);
      } else resolve(value);
    };
    timer = setTimeout(() => finish(new Error('Input timed out')), timeoutMs);
    input.on('data', (chunk) => {
      if (settled) return;
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) return finish(new Error('Input exceeds the size limit'));
      chunks.push(bytes);
    });
    input.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
    input.on('error', (e) => finish(e));
  });
}

/**
 * One JSON object from text (surrounding white space allowed). Throws when the text is no string, is over maxBytes,
 * does not parse, or parses to something that is not a plain object (an array, null, a number).
 * @param {unknown} text
 * @param {{ maxBytes?: number }} [o]
 * @returns {Record<string, unknown>}
 */
function parseObject(text, { maxBytes = MAX_BYTES } = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes) throw new Error('Invalid or oversized JSON text');
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JSON text is not one object');
  return value;
}

module.exports = { MAX_BYTES, TIMEOUT_MS, readBounded, parseObject };
