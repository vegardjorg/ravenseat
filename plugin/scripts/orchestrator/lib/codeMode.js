// =============================================================
// codeMode.js: is Claude Code's Code Mode on for this user, and the one doctor row that says what it means for
// Ravenseat (C3 of the Code Mode candidates, owner 23.11; setting codeMode.policy). Measurement and information only.
//
// Code Mode (code.claude.com/docs/en/code-mode, experimental): Claude writes JavaScript that makes several tool calls
// in one REPL step. It is on when CLAUDE_CODE_EXPERIMENTAL_CODE_MODE is 1 in the shell or in the env block of the user
// settings (~/.claude/settings.json; project settings are ignored on purpose), and a 0 in either place keeps it off.
// This file only READS those two places. Ravenseat never sets or clears the flag (owner: integrate with the official
// feature, never work around its security decision).
//
// What it means for Ravenseat, said in the row: each call inside the code still passes the push, write and read guards
// under its own name, and `ravenseat cost` counts the REPL calls on a line of their own (lib/turnTools.js, point 7).
// Code Mode runs only in an interactive terminal session (not the Desktop app, background jobs or Remote Control).
//
// codeMode.policy: warn (default, the row) or off (no row). There is no deny: the stance is to support the feature.
// Friction: none. It never stops anything and costs no tokens.
//
// Pure apart from readState (reads one file, never writes). Tested in lib/__tests__/codeMode.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VAR = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
const POLICIES = Object.freeze(['warn', 'off']);

/** '1' -> true, '0' -> false, anything else -> null (not set, or a value Claude Code does not document). */
function flag(v) {
  const s = v == null ? '' : String(v).trim();
  if (s === '1') return true;
  if (s === '0') return false;
  return null;
}

const PROJECT_SETTINGS_FILES = Object.freeze(['.claude/settings.json', '.claude/settings.local.json']);

/** Parse env[VAR] from a settings JSON string, or null when absent/unparseable. */
function envFlagInSettings(text) {
  if (!text) return null;
  try {
    const s = JSON.parse(text);
    if (s && typeof s.env === 'object' && s.env) return flag(s.env[VAR]);
  } catch {
    // error-ignored: settings that do not parse turn nothing on here (Claude Code reports them itself)
  }
  return null;
}

/**
 * Code Mode on or off, where it was turned on, and any project settings files that set it to 1 (which Claude Code ignores).
 * @param {{ env: Record<string, string|undefined>, userSettingsText: string|null, projectSettingsTexts?: Record<string, string|null>|null }} x
 * @returns {{ on: boolean, source: 'environment'|'user settings'|null, ignoredInProject?: string[] }}
 */
function codeModeState({ env, userSettingsText, projectSettingsTexts = null }) {
  const shell = flag(env?.[VAR]);
  const user = envFlagInSettings(userSettingsText);
  const ignoredInProject = [];
  if (projectSettingsTexts && typeof projectSettingsTexts === 'object') {
    for (const [name, text] of Object.entries(projectSettingsTexts)) {
      if (envFlagInSettings(text) === true) ignoredInProject.push(name);
    }
  }
  const extra = ignoredInProject.length ? { ignoredInProject } : {};
  if (shell === false || user === false) return { on: false, source: null, ...extra };
  if (shell === true) return { on: true, source: 'environment', ...extra };
  if (user === true) return { on: true, source: 'user settings', ...extra };
  return { on: false, source: null, ...extra };
}

/** The user settings file Claude Code reads: <the Claude folder>/settings.json (lib/clients/claude/folder.js claudeDir). */
function userSettingsFile(env = process.env) {
  return path.join(require('./clients/claude/folder.js').claudeDir(env), 'settings.json');
}

/** codeModeState from the process environment, the user settings file, and optional project settings (read only). */
function readState({ env = process.env, projectRoot = null } = {}) {
  let text = null;
  try {
    text = fs.readFileSync(userSettingsFile(env), 'utf8');
  } catch {
    // error-ignored: no user settings file, so only the environment counts
  }
  let projectSettingsTexts = null;
  if (projectRoot) {
    projectSettingsTexts = {};
    for (const rel of PROJECT_SETTINGS_FILES) {
      try {
        projectSettingsTexts[rel] = fs.readFileSync(path.join(projectRoot, rel), 'utf8');
      } catch {
        // error-ignored: missing project settings file is normal
      }
    }
  }
  return codeModeState({ env, userSettingsText: text, projectSettingsTexts });
}

/** codeMode.policy from a config object: off, or warn (default; anything else). */
function policyOf(cfg) {
  return cfg?.codeMode?.policy === 'off' ? 'off' : 'warn';
}

/** The doctor rows: one INFO row while Code Mode is on, or one WARN row when set only in ignored project settings. */
function doctorRows({ state, policy }) {
  if (policy === 'off') return [];
  if (state?.on) {
    return [
      {
        status: 'INFO',
        name: 'code mode',
        message:
          `Code Mode is on (${VAR} in your ${state.source}): each tool call inside Claude's code still passes the ` +
          'push, write and read guards under its own name, and ravenseat cost counts the REPL calls on a line of their ' +
          'own. Queue tracks (track, track-d) can use it too; reviewers stay read-only without it. Code Mode runs only in an ' +
          'interactive terminal session, not in the Desktop app or background jobs.',
        fix: 'nothing to do; codeMode.policy off hides this line',
      },
    ];
  }
  if (Array.isArray(state?.ignoredInProject) && state.ignoredInProject.length) {
    return [
      {
        status: 'WARN',
        name: 'code mode',
        message:
          `${VAR}=1 is set in ${state.ignoredInProject.join(' and ')}, which Claude Code ignores for Code Mode ` +
          '(only the shell environment or ~/.claude/settings.json turns Code Mode on).',
        fix: `move ${VAR} to ~/.claude/settings.json (or your shell) if you want Code Mode on, or remove it from project settings; codeMode.policy off hides this line`,
      },
    ];
  }
  return [];
}

module.exports = { VAR, POLICIES, codeModeState, userSettingsFile, readState, policyOf, doctorRows };
