// =============================================================
// clients/antigravity/toolPaths.js: every file path an Antigravity file tool call names, made absolute.
//
// Why: the write and read guards judge paths, and Antigravity's tools name them under several argument keys (Path,
// TargetFile, AbsolutePath ...). A relative path is resolved against the hook's cwd; a path outside the worktree is
// kept as it is (never stripped or hidden), so the policy sees it and can deny it. A write tool with no path, or a
// path that is not a non-empty string, throws: the caller fails closed. So does a path Windows would read as another
// file (surrounding whitespace, a name ending in a dot or space, a `:stream` suffix; see oddPath).
// Pure (node:path only). From the prototype's tool-paths.js (2026-12-07), with oddPath added in fix round 1.
// Tested in lib/__tests__/antigravityAdapter.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const { TOOLS } = require('./facts.js');

const WRITE_TOOLS = new Set(TOOLS.write);
const READ_TOOLS = new Set(TOOLS.read);

/** The argument keys that hold one path. `Paths` (a list) is read as well. */
const PATH_KEYS = Object.freeze([
  'Path',
  'TargetFile',
  'AbsolutePath',
  'DirectoryPath',
  'SearchPath',
  'SearchDirectory',
  'file_path',
  'path',
  'NotebookPath',
  'notebook_path',
]);

/**
 * Why a path is refused, or null. Fix round 1 (security M2): Windows drops a trailing dot or space from a name and
 * reads `name:stream` as an alternate data stream, so the guard would judge another file than the client writes
 * (`CLAUDE.md ` is CLAUDE.md, `queue.json:x` writes into queue.json). Such paths are refused on every platform, fail
 * closed; a drive letter (`C:`) at the start is the only colon allowed.
 */
function oddPath(rawPath) {
  if (rawPath !== rawPath.trim()) return 'leading or trailing whitespace';
  if (rawPath.replace(/^[A-Za-z]:(?=[\\/]|$)/, '').includes(':')) return 'a colon (alternate data stream)';
  const parts = rawPath.split(/[\\/]+/).filter((s) => s && s !== '.' && s !== '..');
  if (parts.some((s) => /[. ]$/.test(s))) return 'a name ending in a dot or a space';
  return null;
}

function resolveOne(rawPath, cwd) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || /[\0\r\n]/.test(rawPath)) {
    throw new Error('Tool path must be a non-empty string without NUL bytes or line breaks');
  }
  const odd = oddPath(rawPath);
  if (odd) throw new Error(`Tool path refused: ${odd}`);
  return path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(cwd, rawPath);
}

/**
 * The absolute target paths of one file tool call, each once. [] for a tool that is neither a read nor a write.
 * @param {string} toolName
 * @param {Record<string, unknown>} args the tool call's arguments
 * @param {string} cwd the hook's absolute working directory
 * @returns {string[]}
 */
function targets(toolName, args, cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.includes('\0')) {
    throw new Error('cwd must be an absolute path');
  }
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : null;
  if (!input) throw new TypeError('toolCall.args must be an object');

  const isWrite = WRITE_TOOLS.has(toolName);
  const isRead = READ_TOOLS.has(toolName);
  if (!isWrite && !isRead) return [];

  const found = [];
  for (const key of PATH_KEYS) {
    if (input[key] !== undefined && input[key] !== null) found.push(resolveOne(input[key], cwd));
  }
  if (Array.isArray(input.Paths)) {
    for (const entry of input.Paths) found.push(resolveOne(entry, cwd));
  }
  if (isWrite && found.length === 0) throw new Error(`Missing target path for Antigravity write tool ${toolName}`);
  return [...new Set(found)];
}

module.exports = { WRITE_TOOLS, READ_TOOLS, PATH_KEYS, targets };
