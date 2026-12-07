// =============================================================
// clients/claude/folder.js: where Claude Code keeps its own folder (settings, transcripts, memory, plugins), the ONE
// place Ravenseat builds that path (GitHub issue #6).
//
// The order:
//   1. RAVENSEAT_CLAUDE_DIR   Ravenseat's own override (tests, a sandbox);
//   2. CLAUDE_CONFIG_DIR      Claude Code's own setting: when it is set, Claude Code writes there and NOT in ~/.claude;
//   3. <home>/.claude         the default.
// An empty value counts as unset (as Claude Code treats it).
//
// Why one file: the transcripts folder (./transcript.js) read <home>/.claude/projects while the fingerprint read
// CLAUDE_CONFIG_DIR, so with CLAUDE_CONFIG_DIR set every transcript reader found no agents (the board showed
// "reviews 0/n", show flagged live tracks STARTED WITHOUT AGENT). Every reader asks claudeDir() here, directly or
// through lib/claudeFingerprint.js (which re-exports it). lib/__tests__/claudeFolderGate.test.ts fails when another
// source file builds the folder from the home folder and '.claude' itself.
// Pure apart from os.homedir(); tested in lib/__tests__/claudeFolder.test.ts.
// =============================================================
'use strict';

const os = require('node:os');
const path = require('node:path');

/** The folder name under the home folder when neither override is set. */
const DEFAULT_NAME = '.claude';

/**
 * Claude Code's folder: RAVENSEAT_CLAUDE_DIR, then CLAUDE_CONFIG_DIR, then <home>/.claude.
 * @param {Record<string, string|undefined>} [env]
 * @param {string} [home] the home folder (tests); os.homedir() by default
 * @returns {string}
 */
function claudeDir(env = process.env, home = os.homedir()) {
  return env.RAVENSEAT_CLAUDE_DIR || env.CLAUDE_CONFIG_DIR || path.join(home, DEFAULT_NAME);
}

/**
 * The folders a guard or a "neutral path" list should treat as Claude's: the active one, and <home>/.claude as well when
 * an override points elsewhere (an older session or another tool may still write there). Without duplicates.
 * @param {Record<string, string|undefined>} [env]
 * @param {string} [home]
 * @returns {string[]}
 */
function claudeDirs(env = process.env, home = os.homedir()) {
  const active = claudeDir(env, home);
  const fallback = path.join(home, DEFAULT_NAME);
  return path.resolve(active) === path.resolve(fallback) ? [active] : [active, fallback];
}

module.exports = { claudeDir, claudeDirs };
