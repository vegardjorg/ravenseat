// =============================================================
// approval/controlWrites.js: a write to a queue control file, and doctor's check for a PermissionRequest hook
// that answers for the owner. Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const CF = require('../controlFiles.js');
const PK = require('../pathKey.js');
const { TAIL } = require('./calls.js');

// ---- The control files -------------------------------------------------------------------------------------------

// Paths compared the way lib/controlFiles.js compares them: lib/pathKey.js (real path, case folded on win32 AND darwin).

/** The ask for a main-session write of a main tree control file (controlFiles.js; plugin scripts only when outside). */
function controlWriteFinding({ filePath, mainTree, scriptsDir = null, configFile = null, platform = process.platform }) {
  if (!filePath || !mainTree) return null;
  const ownSource = scriptsDir && PK.inside(scriptsDir, mainTree, { platform });
  const kind = CF.controlKind(filePath, { mainTree, scriptsDir: ownSource ? null : scriptsDir, configFile, platform });
  if (!kind) return null;
  const rel = PK.shown(filePath, mainTree, { platform });
  return {
    decision: 'ask',
    rule: 'override-control-file',
    approval: true,
    kind,
    reason: `Approval: the main session writes ${rel} directly, a control file (${kind}) that steers the guards or every later session. ${TAIL}`,
  };
}

// ---- doctor: a PermissionRequest hook that answers for the owner -------------------------------------------------

/** The tools whose dialog the guards rely on. */
const GUARDED_TOOLS = ['Bash', 'PowerShell', 'Write', 'Edit', 'NotebookEdit'];

/** Does this matcher take one of the guarded tools (missing, empty, "*" or a pattern that matches one)? */
function broadMatcher(matcher) {
  if (matcher == null || matcher === '' || matcher === '*') return true;
  try {
    const re = new RegExp(`^(?:${matcher})$`);
    return GUARDED_TOOLS.some((t) => re.test(t));
  } catch {
    return GUARDED_TOOLS.some((t) => String(matcher).includes(t));
  }
}

/** For doctor: the settings files with a PermissionRequest hook on a guarded tool, as "<file> (matcher <m>)". */
function permissionHookFindings(files) {
  const out = [];
  for (const { file, settings } of files ?? []) {
    const entries = settings?.hooks?.PermissionRequest;
    if (!Array.isArray(entries)) continue;
    const broad = entries.filter((e) => e && typeof e === 'object' && broadMatcher(e.matcher));
    if (broad.length) out.push(`${file} (matcher ${broad.map((e) => JSON.stringify(e.matcher ?? '')).join(', ')})`);
  }
  return out;
}

module.exports = {
  controlWriteFinding,
  broadMatcher,
  permissionHookFindings,
};
