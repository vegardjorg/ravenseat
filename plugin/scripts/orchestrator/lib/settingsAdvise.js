// =============================================================
// settingsAdvise.js: the settings fit check (ST-1, owner 05.12: its own command, not part of setup). It compares the
// project's settings with what the machine and the project suggest and lists each row whose value differs, with
// "Recommend: X, because Y" and the exact command. It never writes: `ravenseat settings advise` only reads, and
// /ravenseat:tune (plugin/skills/tune/SKILL.md) walks the owner through the list one difference at a time.
//
// The advice lives on the register rows: row(..., { advise }) in lib/settings/*.js, advise(facts, { now, config })
// giving { suggest, because[, command] } or null (no opinion). The facts (readFacts below):
//   platform, memGb, cores   the machine (lib/machineAdvice.js readMachine; QUEUE_MACHINE replaces it in tests)
//   gateSec { quick, full }  medians of the last 5 green runs of each kind in the time log
//   migrationsDir            the migrations folder set when it exists, else the first common one found
//   ciHosts                  the CI configs found (lib/controls.js ciHosts)
//   branches                 which of main, dev, production and the like exist, locally or on a remote (BRANCH_NAMES)
//   packs                    the stacks the manifests show (lib/reviewPacks.js detectStacks)
//   dailyUsd                 usage per day (USD, API equivalent) of the last 14 days before today, from the time log
//   freeMemGb, cpuBusyPct    free memory and CPU load at this moment (live readings; null with QUEUE_MACHINE set)
//   otherProcesses           the three programs using the most memory now ({ name, gb }), what else was running
//   claudeSettings           cleanupPeriodDays and subagentPromptCacheTtl as Claude Code's settings files set them
// Branch protection is not read: it needs a network call, and the fit check stays local.
//
// Coverage rule: a basic row or a row that can weaken a guard has advise() or a reason in NO_ADVICE why it has none,
// so a new such row is a conscious choice (lib/__tests__/settingsAdvise.test.ts).
//
// Pure except readFacts. Used by cli/settings.mjs (`settings advise`). Tested in lib/__tests__/settingsAdvise.test.ts
// and __tests__/settingsCli.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const R = require('./settingsRegistry.js');
const SV = require('./settingsView.js');

/** The rows with advise() (mission ST-1 item 4). The test checks each has it. */
const ADVISED_KEYS = Object.freeze([
  'limits.maxConcurrent',
  'loadGuard.minFreeMemoryPct',
  'gates.timeoutSec',
  'gateQueue.enabled',
  'migrations.folder',
  'limits.maxDb',
  'productionBranch',
  'review.packs',
  'push.controlsWarning',
  'limits.dailyBudget',
  'gateQueue.slots',
]);

// ---- Why a basic or weakening row has no advice ----------------------------------------------------

const GUARD =
  'A guard: its default is the safe value, and no fact about the machine or the project makes a weaker one fit better; only the owner weakens it.';
const TASTE = 'How the queue talks to the owner is a personal preference, not a fact about the machine or the project.';
const RHYTHM = 'When the machine may work at night is the owner\'s own rhythm; no machine or project fact shows it.';
const OWN_COMMANDS = 'The commands are the project\'s own; setup and kickstart suggest them from its scripts, and the fit check runs nothing.';

/** The guards that can be weakened, with no advice: GUARD for each. */
const GUARD_KEYS = [
  'usageLimit.pause', 'processGuard.heavyQueue', 'doneCheck.enabled', 'gates.flakyRerunMaxFiles', 'gateEvidence.mode',
  'ownerLog.check', 'baseGate.enabled', 'review.signals.loosening.enabled', 'gates.redOnBaseStrict',
  'testWeakening.enabled', 'testWeakening.focusStop', 'gates.fromKnownBugs',
  'learning.repeats', 'learning.guardFailedMarker', 'protectedPaths', 'dependencyFiles', 'gitSurface',
  'secretScan.enabled', 'secretScan.atReceive', 'secretScan.testPrefix', 'secretScan.allowlist',
  'permissionsCheck.enabled', 'dbGuard.localOnly', 'gitignoreCheck.enabled', 'claudeFingerprint', 'controlFiles.guard',
  'guards.stateFiles', 'controlFiles.fingerprint', 'guardLog.enabled', 'guards.secretReads', 'guards.onHookFailure',
  'guards.unreadCommand', 'redact.envValues', 'agentGuard.enabled', 'agentGuard.except',
  'agentGuard.queueRules', 'guards.agentNetwork', 'guards.agentPackages', 'agentPushBlock.enabled',
  'ownership.sharedPatchCollides', 'mergeGuard.mode', 'ownership.foreignStop', 'push.ownerAsk', 'push.irreversible',
  'push.unreadAsk', 'push.fullGateAsk', 'push.verdictAsk', 'push.tagAsk', 'wiring.stop', 'reviewItems.stop',
  'review.requireFindings', 'merge.partialStop', 'push.ciProof', 'push.ciProofWorkflows', 'push.prepushRequired', 'reviewers', 'review.signals',
  'proposals.autoAccept.enabled', 'catalog.checks', 'board.hideKey', 'cloud.collect', 'plans.inboxAutoApply',
  'share.trackingGuard', 'tracks.autoMerge', 'approvals.protectedGrantDialog',
];

/** Every basic or weakening row without advise(), with the reason it has none. */
const NO_ADVICE = Object.freeze({
  mode: 'Lite or full is how much structure the owner wants, not a fact the machine or the project shows.',
  baseBranch: 'Read only here: it is set where the project is set up, from the repository itself.',
  'limits.nightRun': RHYTHM,
  'limits.nightWindow': RHYTHM,
  'gates.quick': OWN_COMMANDS,
  'gates.full': OWN_COMMANDS,
  'gates.quarantine': 'Which tests may count as quarantined is the owner\'s list (quarantine.json, each with a reason and an expiry); no machine or project fact shows that a red test is safe to pass.',
  'baseGate.timeoutSec': 'gates.timeoutSec carries the advice from the gate times; this wider limit is the fallback for receive and merge.',
  'permissions.enabled': 'Whether Ravenseat shapes permission prompts at all is a choice of how much the owner approves by hand, not a fact the machine shows.',
  'permissions.checkpoints': 'The checkpoint asks are a safety choice; turning them off is flagged as a weakened guard, so no advice argues for it.',
  'cloud.send': 'Sending tasks to a cloud session is a choice about cost, account and where code runs, not a fact the machine or the project shows.',
  'inspection.mode': 'How often to be asked about a new guard is the owner\'s taste in questions, not a fact.',
  deployCommands: 'Which commands deploy is the project\'s own knowledge; a guess here could let an agent deploy.',
  'push.mode': 'Who pushes is a decision about trust and rhythm; the push already asks when checks are missing.',
  'push.pr': 'A draft PR per batch follows how the owner reviews, and needs the network, which the fit check does not use.',
  helpers: 'Helper agents are switched per need with ravenseat helpers; their cost follows the owner\'s choice, not a fact.',
  guidance: TASTE,
  'ownerQuestions.mode': TASTE,
  'communication.mode': TASTE,
  // AUTO-2: whether a guard question is a dialog or a queued owner question follows when the owner is at the screen.
  'approvals.mode': 'Whether a guard question is a dialog or waits as a queued owner question follows when the owner is at the screen, which no machine or project fact shows.',
  // ASK-OFF (owner 10.12): off by default, so GUARD ("its default is the safe value") does not fit; on is the owner's choice.
  'approvals.ask': 'Whether the main session\'s overrides wait for a dialog is how far the owner trusts their own chat yes; no machine or project fact shows it.',
  ...Object.fromEntries(GUARD_KEYS.map((k) => [k, GUARD])),
});

/** Must the row have advise() or a reason? A basic row, or one that can weaken a guard. */
const needsCoverage = (row) => row.level === 'basic' || typeof row.weakens === 'function';

/** The keys of basic or weakening rows with neither advise() nor a reason in NO_ADVICE. */
function coverageGaps(rows = R.SETTINGS) {
  return rows.filter((r) => needsCoverage(r) && typeof r.advise !== 'function' && !NO_ADVICE[r.key]).map((r) => r.key);
}

// ---- Facts from the time log ------------------------------------------------------------------------

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Medians of the last `n` green runs (exit 0, nothing left unrun) of each kind, in seconds; null without runs. */
function gateSecFromLog(text, n = 5) {
  const rows = require('./gateHealth.js')
    .rowsFromText(text)
    .filter((r) => r.event === 'gate' && r.exit === 0 && Number.isFinite(r.duration_s) && !(Array.isArray(r.not_run) && r.not_run.length));
  const of = (kind) => {
    const d = rows.filter((r) => r.kind === kind).slice(-n).map((r) => r.duration_s);
    return d.length ? median(d) : null;
  };
  return { quick: of('quick'), full: of('full') };
}

/** Usage per day (USD) of the last `days` days before `today` that had any, oldest first. */
function dailyUsdFromLog(text, { today, days = 14 } = {}) {
  const TK = require('./timeCost.js');
  const per = new Map();
  for (const h of TK.usageEvents(TK.readRows(text))) if (h.day && h.day !== today) per.set(h.day, (per.get(h.day) ?? 0) + h.usd);
  return [...per.keys()]
    .sort()
    .slice(-days)
    .map((d) => Math.round(per.get(d) * 100) / 100);
}

// ---- Facts from the project and the machine (reads only) ---------------------------------------------

const MIGRATION_DIRS = Object.freeze(['supabase/migrations', 'db/migrations', 'database/migrations', 'migrations']);

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The migrations folder set when it exists, else the first common one that exists, else null. */
function findMigrationsDir(root, configured) {
  if (configured && isDir(path.resolve(root, configured))) return configured;
  return MIGRATION_DIRS.find((d) => isDir(path.join(root, d))) ?? null;
}

/** The branch names the advice reads (productionBranch); the rest is left out, so --json stays short. */
const BRANCH_NAMES = Object.freeze(['main', 'master', 'dev', 'develop', 'development', 'production', 'prod', 'release', 'live']);

/** Those of BRANCH_NAMES that exist locally or on a remote (remote prefix taken off), once each; none outside git. */
function branchNames(root) {
  try {
    const short = execFileSync('git', ['-C', root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 5000,
    })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .flatMap((s) => [s, s.replace(/^[^/]+\//, '')]);
    return BRANCH_NAMES.filter((b) => short.includes(b));
  } catch {
    return []; // error-ignored: not a git tree, so no branch names to advise from
  }
}

/** The project's files, read only, in the form lib/reviewPacks.js reads them. */
function projectFs(root) {
  return {
    exists: (f) => fs.existsSync(path.join(root, f)),
    read: (f) => {
      try {
        return fs.readFileSync(path.join(root, f), 'utf8');
      } catch {
        return null;
      }
    },
    list: (d) => {
      try {
        return fs.readdirSync(path.join(root, d));
      } catch {
        return [];
      }
    },
  };
}

/** The stacks the manifests show; none when they cannot be read. */
function detectedPacks(root) {
  try {
    return require('./reviewPacks.js').detectStacks(projectFs(root)).packs;
  } catch {
    return []; // error-ignored: no pack advice rather than no fit check
  }
}

// ---- Live load: free memory, CPU, what else runs (TUNE-OFFER, owner 10.12: slots from measured load) ----

/** CPU busy share (0 to 100, whole) between two os.cpus() samples; null when they cannot be compared. Pure. */
function cpuBusyPct(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length || !before.length) return null;
  let busy = 0;
  let total = 0;
  before.forEach((b, i) => {
    const sum = (t) => Object.values(t ?? {}).reduce((s, v) => s + (Number(v) || 0), 0);
    const all = sum(after[i]?.times) - sum(b?.times);
    total += all;
    busy += all - ((Number(after[i]?.times?.idle) || 0) - (Number(b?.times?.idle) || 0));
  });
  return total > 0 ? Math.min(100, Math.max(0, Math.round((busy / total) * 100))) : null;
}

/** Process name and memory in MB from `tasklist /fo csv /nh` (Windows) or `ps -A -o rss=,comm=`. Pure. */
function parseProcessList(text, platform = process.platform) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (platform === 'win32') {
      const cells = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      if (cells.length < 5) continue;
      const kb = Number(cells[4].replace(/\D/g, '')); // the memory cell is "12,345 K" in any locale's grouping
      if (cells[0] && kb > 0) out.push({ name: cells[0], mb: kb / 1024 });
    } else {
      const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
      if (m) out.push({ name: path.basename(m[2]), mb: Number(m[1]) / 1024 });
    }
  }
  return out;
}

/** The `n` programs using the most memory, one entry per name (".exe" off), in GB with one decimal. Pure. */
function topProcesses(list, n = 3) {
  const per = new Map();
  for (const p of list ?? []) {
    const name = String(p.name).replace(/\.exe$/i, '').toLowerCase();
    if (name && Number.isFinite(p.mb)) per.set(name, (per.get(name) ?? 0) + p.mb);
  }
  return [...per.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, mb]) => ({ name, gb: Math.round((mb / 1024) * 10) / 10 }));
}

/** Free memory, CPU load over about 200 ms and the top programs, now. Reads only; a failed part is null or []. */
function readLoad() {
  const os = require('node:os');
  const before = os.cpus();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); // a short synchronous pause between two samples
  const busy = cpuBusyPct(before, os.cpus());
  let procs = [];
  try {
    const [cmd, args] = process.platform === 'win32' ? ['tasklist', ['/fo', 'csv', '/nh']] : ['ps', ['-A', '-o', 'rss=,comm=']];
    const text = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 5000 });
    procs = topProcesses(parseProcessList(text));
  } catch {
    procs = []; // error-ignored: no process list, so the advice names no other programs
  }
  return { freeMemGb: Math.round((os.freemem() / 1024 ** 3) * 10) / 10, cpuBusyPct: busy, otherProcesses: procs };
}

// ---- Claude Code's own settings (read only; offers() below) ----------------------------------------------

/** The Claude Code settings the offers read. */
const CLAUDE_KEYS = Object.freeze(['cleanupPeriodDays', 'subagentPromptCacheTtl']);

/**
 * Each of CLAUDE_KEYS as the first settings file that sets it gives it (files highest precedence first, each
 * { name, text }), with that file's name; null where none does. A file that is not valid JSON is skipped. Pure.
 */
function claudeSettingsFrom(files) {
  const values = Object.fromEntries(CLAUDE_KEYS.map((k) => [k, null]));
  const from = Object.fromEntries(CLAUDE_KEYS.map((k) => [k, null]));
  for (const f of files ?? []) {
    let obj = null;
    try {
      obj = JSON.parse(f.text);
    } catch {
      continue; // error-ignored: a broken or missing settings file sets nothing
    }
    if (!obj || typeof obj !== 'object') continue;
    for (const k of CLAUDE_KEYS) if (values[k] == null && obj[k] != null) [values[k], from[k]] = [obj[k], f.name];
  }
  return { values, from };
}

/** claudeSettingsFrom on .claude/settings.local.json, .claude/settings.json and the user's settings.json. Reads only. */
function readClaudeSettings(root, env = process.env) {
  const userFile = require('./codeMode.js').userSettingsFile(env);
  const read = (p) => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  };
  const files = [
    { name: '.claude/settings.local.json', text: read(path.join(root, '.claude', 'settings.local.json')) },
    { name: '.claude/settings.json', text: read(path.join(root, '.claude', 'settings.json')) },
    { name: 'user settings', text: read(userFile) },
  ];
  const home = require('node:os').homedir();
  const shown = userFile.startsWith(home) ? '~' + userFile.slice(home.length).replace(/\\/g, '/') : userFile;
  return { ...claudeSettingsFrom(files), userFile: shown };
}

/** The offers for Claude Code's user settings: what to add and why. Each is shown at most once per setup or tune run. */
const CLAUDE_OFFERS = Object.freeze([
  {
    key: 'cleanupPeriodDays',
    suggest: 365,
    because:
      'Claude Code deletes session transcripts after 30 days by default, and with them the cost and time history ' +
      'ravenseat cost and stats read; 365 keeps a year of it on disk',
  },
  {
    key: 'subagentPromptCacheTtl',
    suggest: '1h',
    because:
      'track agents that wait on a gate longer than 5 minutes lose their prompt cache and pay to write it again; a ' +
      '1-hour cache write costs 2x the input price against 1.25x, so ravenseat cost shows whether your mix gains ' +
      '(code.claude.com/docs/en/prompt-caching.md)',
  },
]);

/**
 * The Claude Code settings to offer: each of CLAUDE_OFFERS that no settings file sets (a value the owner set is their
 * choice, never argued with). Accept-only: nothing is written here; /ravenseat:tune adds the key on a yes. Pure.
 * @returns {{ key: string, file: string, suggest: unknown, suggestText: string, because: string, line: string, edit: string }[]}
 */
function offers(facts) {
  const cs = facts?.claudeSettings;
  if (!cs?.values) return [];
  const file = cs.userFile || '~/.claude/settings.json';
  return CLAUDE_OFFERS.filter((o) => cs.values[o.key] == null).map((o) => {
    const suggestText = `"${o.key}": ${JSON.stringify(o.suggest)}`;
    return {
      key: o.key,
      file,
      suggest: o.suggest,
      suggestText,
      because: o.because,
      line: `Offer: ${suggestText} in ${file}, because ${o.because}.`,
      edit: `add ${suggestText} to ${file} (top level; keep every other key)`,
    };
  });
}

/**
 * Every fact the advice reads, from the disk, git and the time log. Reads only. `live` adds the load right now (free
 * memory, CPU, the top programs); it is off with QUEUE_MACHINE set, so tests get fixed facts.
 * @param {{ root: string, config: object, timeLogText?: string, today?: string, env?: object, live?: boolean }} a
 */
function readFacts({ root, config, timeLogText = '', today = null, env = process.env, live = !env.QUEUE_MACHINE }) {
  const MA = require('./machineAdvice.js');
  const TK = require('./timeCost.js');
  const machine = MA.readMachine();
  const load = live ? readLoad() : { freeMemGb: null, cpuBusyPct: null, otherProcesses: [] };
  return {
    ...load,
    claudeSettings: readClaudeSettings(root, env),
    platform: process.platform,
    memGb: machine.memGb,
    cores: machine.cores,
    gateSec: gateSecFromLog(timeLogText),
    migrationsDir: findMigrationsDir(root, config?.migrations?.folder),
    ciHosts: require('./controls.js').ciHosts(root),
    branches: branchNames(root),
    packs: detectedPacks(root),
    dailyUsd: dailyUsdFromLog(timeLogText, { today: today ?? TK.dayFor(new Date().toISOString()) }),
  };
}

// ---- The differences ----------------------------------------------------------------------------------

/** One word for the shell: as it is when plain, else in single quotes. */
const shellArg = (t) => (/^[A-Za-z0-9._,:/@%+=-]+$/.test(t) ? t : `'${t.replace(/'/g, "'\\''")}'`);

/** The text `settings set` parses back to exactly `value`, or null (a list, an object, a file-only row). */
function setTextOf(row, value, { limits } = {}) {
  if (row.edit !== 'set') return null;
  for (const t of [SV.valueText(row, value), value == null ? 'none' : String(value)]) {
    if (!t || t.length > 80) continue;
    const p = SV.parseValue(row, t, { limits });
    if (!('error' in p) && JSON.stringify(p.value) === JSON.stringify(value)) return t;
  }
  return null;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The rows whose value now differs from their advice, in register order.
 * @returns {{ key: string, title: string, now: unknown, nowText: string, suggest: unknown, suggestText: string,
 *   because: string, line: string, command: string }[]}
 */
function differences({ facts, config, queue = {}, cli = 'ravenseat', rows = R.SETTINGS }) {
  const out = [];
  for (const row of rows) {
    if (typeof row.advise !== 'function') continue;
    const now = SV.valueOf(row, { config, queue });
    let advice = null;
    try {
      advice = row.advise(facts, { now, config });
    } catch {
      advice = null; // error-ignored: one row's advice failing leaves that row out, never the list
    }
    if (!advice || same(now, advice.suggest)) continue;
    const suggestText = SV.valueText(row, advice.suggest);
    const setText = advice.command ? null : setTextOf(row, advice.suggest, { limits: queue.limits });
    const command = advice.command
      ? `${cli} ${advice.command}`
      : setText != null
        ? `${cli} settings set ${row.key} ${shellArg(setText)}`
        : `edit ${row.key} in ${row.store === 'queue' ? 'queue.json' : 'queue.config.json'}`;
    out.push({
      key: row.key,
      title: row.title,
      now,
      nowText: SV.valueText(row, now),
      suggest: advice.suggest,
      suggestText,
      because: advice.because,
      line: `Recommend: ${suggestText}, because ${advice.because}.`,
      command,
    });
  }
  return out;
}

/** The text of `ravenseat settings advise`. */
function adviseLines(diffs, { cli = 'ravenseat', offers: offered = [] } = {}) {
  const offerLines = offered.length
    ? ['', `${offered.length} Claude Code setting(s) to offer (accept-only; skip is fine):`, ...offered.map((o) => `  ${o.line}`)]
    : [];
  if (!diffs.length) return ['Every advised setting fits this machine and project. Nothing to change.', ...offerLines];
  const lines = [`${diffs.length} setting(s) differ from the advice for this machine and project (nothing was changed):`];
  for (const d of diffs) {
    lines.push('', `${d.title} (${d.key}): now ${d.nowText}.`, `  ${d.line}`, `  ${d.command}`);
  }
  lines.push(...offerLines);
  lines.push('', `One at a time with a recommendation: /ravenseat:tune. Read only: ${cli} settings advise --json.`);
  return lines;
}

/**
 * Doctor's one INFO row pointing at the fit check when something differs (mission ST-1 item 6), or null. Display only:
 * never WARN or FAIL. Shaped like lib/settingsView.js doctorRows ({ status, name, message, fix }).
 */
function doctorRow(diffs, { cli = 'ravenseat' } = {}) {
  if (!diffs.length) return null;
  return {
    status: 'INFO',
    name: 'settings',
    message: `${diffs.length} setting(s) differ from the advice for this machine and project: ${diffs.map((d) => d.key).join(', ')}.`,
    fix: `${cli} settings advise (one at a time: /ravenseat:tune)`,
  };
}

module.exports = {
  doctorRow,
  ADVISED_KEYS,
  NO_ADVICE,
  MIGRATION_DIRS,
  coverageGaps,
  gateSecFromLog,
  dailyUsdFromLog,
  findMigrationsDir,
  readFacts,
  differences,
  adviseLines,
  cpuBusyPct,
  parseProcessList,
  topProcesses,
  claudeSettingsFrom,
  CLAUDE_OFFERS,
  offers,
};
