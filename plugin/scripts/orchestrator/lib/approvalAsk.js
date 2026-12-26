// =============================================================
// approvalAsk.js: the main session's overrides get Claude Code's own permission dialog (approvals.ask, push.mode owner).
// Rules: override-flag (merge --allow-*/--force*), override-weaken (--i-understand), override-by-owner (--by owner or
// theBoard, --set-by owner), override-owner-command (surface/owner-log accept, helpers approve, decide
// --apply-recommended), override-board-api, override-board-key, override-unread, override-control-file, outbound-github,
// push-questions, permission-grant (PERM-6). The reason names the command, ids, flags and merge tip, never a flag's value.
// ASK-OFF (owner 10.12): approvals.ask is off by default; outbound-github and permission-grant ask anyway. PERM-12/12B/12D:
// with a Permission prompts group in force, an override its allow rules cover still asks, unless it carries the owner's
// latest chat line in --owner-said (one pass per message and call; CRITICAL never passes). dontAsk and bypassPermissions
// deny instead. Why and limits: plugin/docs/queue/limits-and-safety.md ("The main session's overrides ask you").
// Pure except the readers that name a file (never throw) and spendOwnerLine. Tests: lib/__tests__/approvalAsk.test.ts,
// __tests__/redteam/approvalAsk.test.ts.
// =============================================================
// SPLIT-APPROVAL-1: the code lives in lib/approval/*.js by concern; this file only re-exports, so every caller and
// test keeps its import. A hook that needs one part requires that module directly (lighter to load).
// =============================================================
'use strict';

const Calls = require('./approval/calls.js');
const OwnerSaid = require('./approval/ownerSaid.js');
const Setup = require('./approval/setup.js');
const AwayBridge = require('./approval/awayBridge.js');
const OwnerLine = require('./approval/ownerLine.js');
const Assent = require('./approval/assent.js');
const Grants = require('./approval/grants.js');
const OwnerCall = require('./approval/ownerCall.js');
const Transcript = require('./approval/transcript.js');
const LineNotes = require('./approval/lineNotes.js');
const Spend = require('./approval/spend.js');
const Findings = require('./approval/findings.js');
const ControlWrites = require('./approval/controlWrites.js');
const ShellWrites = require('./approval/shellWrites.js');
const BangLine = require('./approval/bangLine.js');

module.exports = {
  CRITICAL: Grants.CRITICAL,
  LINE_ONLY: Calls.LINE_ONLY,
  OWNER_ANSWER_COMMANDS: Calls.OWNER_ANSWER_COMMANDS,
  OWNER_ONLY: Calls.OWNER_ONLY,
  CHAT_PATH_NOTE: AwayBridge.CHAT_PATH_NOTE,
  chatCall: OwnerCall.chatCall,
  applyFileIds: OwnerLine.applyFileIds,
  lineNamesGrantTask: Grants.lineNamesGrantTask,
  bangLine: BangLine.bangLine,
  BANG_LINE_NOTE: BangLine.BANG_LINE_NOTE,
  timeBudgetAnswer: Findings.timeBudgetAnswer,
  keepsDecisionAfterBudget: Findings.keepsDecisionAfterBudget,
  bareOwnerLine: OwnerCall.bareOwnerLine,
  callKey: OwnerCall.callKey,
  editGrantsProtected: Grants.editGrantsProtected,
  grantDialogOn: Grants.grantDialogOn,
  GRANT_DIALOG_NOTE: Grants.GRANT_DIALOG_NOTE,
  OWNER_SAID_FLAG: OwnerSaid.OWNER_SAID_FLAG,
  OWNER_SAID_ENV: OwnerSaid.OWNER_SAID_ENV,
  OWNER_SAID_MAX: OwnerSaid.OWNER_SAID_MAX,
  ownerSaidText: OwnerSaid.ownerSaidText,
  ownerSaidSplit: OwnerSaid.ownerSaidSplit,
  cliValues: Calls.cliValues,
  ownerSaidEntry: Spend.ownerSaidEntry,
  ownerLineOf: Transcript.ownerLineOf,
  ownerLineOfTranscript: Transcript.ownerLineOfTranscript,
  ownerAnswerOf: Transcript.ownerAnswerOf,
  ownerAnswerOfTranscript: Transcript.ownerAnswerOfTranscript,
  assentMode: Assent.assentMode,
  lineNamesCall: OwnerLine.lineNamesCall,
  askedIds: OwnerLine.askedIds,
  callIds: OwnerLine.callIds,
  sameOwnerLine: OwnerCall.sameOwnerLine,
  readingNamesGrant: OwnerCall.readingNamesGrant,
  settleOwnerSpends: Spend.settleOwnerSpends,
  looseAssentOf: Assent.looseAssentOf,
  ASSENT_WORDS: Assent.ASSENT_WORDS,
  questionPart: Assent.questionPart,
  ASSENT_KEEP_MS: Assent.ASSENT_KEEP_MS,
  SPENT_DIR: Spend.SPENT_DIR,
  spendOwnerLine: Spend.spendOwnerLine,
  ownerAnswerOptions: Spend.ownerAnswerOptions,
  closeChatAsks: Spend.closeChatAsks,
  holdOwnerSpend: Spend.holdOwnerSpend,
  releaseOwnerSpend: Spend.releaseOwnerSpend,
  ownerRecordWriteFinding: Spend.ownerRecordWriteFinding,
  ownerRecordShellFinding: ShellWrites.ownerRecordShellFinding,
  ASK_MODES: Setup.ASK_MODES,
  DENY_MODES: Setup.DENY_MODES,
  setupOf: Setup.setupOf,
  queueWorkOn: Setup.queueWorkOn,
  queueWorkInFolder: Setup.queueWorkInFolder,
  writtenGroupsOf: Setup.writtenGroupsOf,
  forMode: AwayBridge.forMode,
  awayDeny: AwayBridge.awayDeny,
  taskIdsOf: Findings.taskIdsOf,
  overrideOf: Calls.overrideOf,
  overrideFinding: Findings.overrideFinding,
  takeOwnerLineNotes: LineNotes.takeOwnerLineNotes,
  AUTO_SAID_FILE: Spend.AUTO_SAID_FILE,
  lineNamesGrant: Grants.lineNamesGrant,
  boardApi: Findings.boardApi,
  controlWriteFinding: ControlWrites.controlWriteFinding,
  broadMatcher: ControlWrites.broadMatcher,
  permissionHookFindings: ControlWrites.permissionHookFindings,
  ownerTextOutsideFrames: Transcript.ownerTextOutsideFrames,
  singleQuotedLiteral: Calls.singleQuotedLiteral,
};
