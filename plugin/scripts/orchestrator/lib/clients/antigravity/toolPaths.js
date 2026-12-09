// =============================================================
// clients/antigravity/toolPaths.js: every file path an Antigravity file tool call names, made absolute.
//
// Why: the write and read guards judge paths, and Antigravity's tools name them under several argument keys (Path,
// TargetFile, AbsolutePath ...). A relative path is resolved against the hook's cwd; a path outside the worktree is
// kept as it is (never stripped or hidden), so the policy sees it and can deny it. A write tool with no path, or a
// path that is not a non-empty string, throws: the caller fails closed.
// Pure (node:path only). From the prototype's tool-paths.js (2026-12-07), unchanged in behaviour.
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
]);

function resolveOne(rawPath, cwd) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw new Error('Tool path must be a non-empty string without NUL bytes');
  }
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
