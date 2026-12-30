// OWNER-GUARD-NODIALOG-1 (FR-91, owner 17.12 NO-DIALOG-1): a merge override flag the owner may pass in chat
// (--allow-guard, --allow-unreviewed) whose --owner-said is the owner's fresh line passes without a dialog and spends
// the line; a missing, mismatched or spent line is a deny with a pointer, never an ask. Pure: the guard's own decision
// function over a temporary transcript and spend folder; no process is started.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
const OS = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerSaid.js');
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

const R = 'raven' + 'seat';
const G = '--allow' + '-guard';
const LINE = 'DX-1, memory 10, snooze INSP-61';
const DX1 = `${R} merge DX-1 ${G} --without-fill --owner-said "${LINE}"`;

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const J = (o: object) => JSON.stringify(o);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/** The push guard's own options over a transcript whose newest owner message is `line` (nothing spent yet). */
function wired(line: string, uuid = 'u-91', { age = 1, asked = 'DX-1 stops on the merge guard (e2e cap). Merge past it?', later = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-guard-'));
  dirs.push(dir);
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  const rows = [
    J({ type: 'assistant', timestamp: ago(age + 1), message: { role: 'assistant', content: [{ type: 'text', text: asked }] } }),
    ...(later ? [J({ type: 'assistant', timestamp: ago(age + 0.5), message: { role: 'assistant', content: [{ type: 'text', text: later }] } })] : []),
    J({ type: 'user', uuid, timestamp: ago(age), origin: { kind: 'human' }, message: { role: 'user', content: line } }),
  ];
  writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
  return { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data) };
}

/** The decision the hook writes (NO-DIALOG-1 held, approvals.dialog off). */
const written = (f: { decision: string; reason: string; rule?: string } | null) =>
  f ? ND.held(f.decision, f.reason, { cfg: {}, rule: f.rule, env: {} }).decision : 'none';

describe('OWNER-GUARD-NODIALOG-1: merge --allow-guard on the owner fresh line', () => {
  it('the DX-1 command with a fresh matching line is an allow (no dialog)', () => {
    const f = AA.overrideFinding(DX1, wired(LINE));
    expect(f?.decision).toBe('allow');
    expect(f.rule).toBe('owner-line');
  });

  it('the same command a second time on the spent line is a deny with the pointer, never an ask', () => {
    const o = wired(LINE);
    expect(AA.overrideFinding(DX1, o)?.decision).toBe('allow');
    const f = AA.overrideFinding(DX1, o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
    expect(f.reason).toMatch(/already gave its one pass/);
    expect(f.reason).toMatch(/ask the owner in chat: "Merge DX-1 with --allow-guard\?"/);
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
    // A deny stays a deny with approvals.dialog on too.
    expect(ND.held(f.decision, f.reason, { cfg: { approvals: { dialog: 'on' } }, env: {} }).decision).toBe('deny');
  });

  it('a new owner line passes again in the same spend store, after the first line was spent', () => {
    // One transcript and one spend folder (TEST-LEAKS-1: two fresh folders never proved the reuse).
    const o = wired(LINE, 'u-1');
    const dir = dirs.at(-1)!;
    expect(AA.overrideFinding(DX1, o)?.decision).toBe('allow');
    expect(AA.overrideFinding(DX1, o)?.decision).toBe('deny');
    const next = 'DX-1 again, merge it';
    const rows = [
      J({ type: 'assistant', timestamp: ago(0.5), message: { role: 'assistant', content: [{ type: 'text', text: 'DX-1 is spent. Merge it again?' }] } }),
      J({ type: 'user', uuid: 'u-2', timestamp: ago(0.25), origin: { kind: 'human' }, message: { role: 'user', content: next } }),
    ];
    appendFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
    const again = `${R} merge DX-1 ${G} --owner-said "${next}"`;
    expect(AA.overrideFinding(again, o)?.decision).toBe('allow');
    // The new line gives its one pass too: the same call once more is a deny.
    expect(AA.overrideFinding(again, o)?.decision).toBe('deny');
  });

  it('no --owner-said is a deny with a pointer, not an ask', () => {
    const f = AA.overrideFinding(`${R} merge DX-1 ${G} --without-fill`, wired(LINE));
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-flag-line');
    expect(f.reason).toMatch(/--owner-said/);
    expect(f.reason).toMatch(/ask the owner in chat/i);
    expect(written(f)).toBe('deny');
  });

  it('an --owner-said that is not the owner line, or a line that does not name the task, is a deny (never a pass on a note)', () => {
    const wrong = AA.overrideFinding(`${R} merge DX-1 ${G} --owner-said "DX-1 merge it"`, wired(LINE));
    expect(wrong?.decision).toBe('deny');
    expect(wrong.rule).toBe('owner-flag-line');
    const other = 'INSP-61 snooze';
    const unnamed = AA.overrideFinding(`${R} merge DX-1 ${G} --owner-said "${other}"`, wired(other));
    expect(unnamed?.decision).toBe('deny');
    expect(unnamed.reason).toMatch(/names DX-1/);
  });

  it('--allow-unreviewed takes the same path; --force-red-gate and a mixed flag set keep the old ask', () => {
    const U = '--allow' + '-unreviewed';
    expect(AA.overrideFinding(`${R} merge DX-1 ${U} --owner-said "${LINE}"`, wired(LINE))?.decision).toBe('allow');
    const F = '--force' + '-red-gate';
    expect(AA.overrideFinding(`${R} merge DX-1 ${F} --owner-said "${LINE}"`, wired(LINE))?.decision).toBe('ask');
    expect(AA.overrideFinding(`${R} merge DX-1 ${G} ${F} --owner-said "${LINE}"`, wired(LINE))?.decision).toBe('ask');
  });

  it('r2 (tests M1): an owner line over 30 minutes old is the owner-line-old deny, in strict and in log mode', () => {
    const strict = AA.overrideFinding(DX1, wired(LINE, 'u-40', { age: 40 }));
    expect(strict?.decision).toBe('deny');
    expect(strict.rule).toBe('owner-line-old');
    // approvals.ownerLine log passes other owner calls on an old line with a note; a merge override is denied.
    const log = AA.overrideFinding(DX1, { ...wired(LINE, 'u-41', { age: 40 }), ownerLineMode: 'log' });
    expect(log?.decision).toBe('deny');
    expect(log.rule).toBe('owner-line-old');
  });

  it('r2 (tests M2a): a bare "yes" to a question naming the task and the flag passes; without the flag, or to an unrelated question, it is denied', () => {
    const yes = `${R} merge DX-1 ${G} --owner-said "yes"`;
    expect(AA.overrideFinding(yes, wired('yes', 'u-50', { asked: `DX-1 stops on the e2e cap. Merge it with ${G}?` }))?.decision).toBe('allow');
    expect(AA.overrideFinding(yes, wired('yes', 'u-52'))?.decision).toBe('deny');
    const f = AA.overrideFinding(yes, wired('yes', 'u-51', { asked: 'Shall I start INSP-61 next?' }));
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-flag-line');
    expect(f.reason).toMatch(/names DX-1/);
  });

  it('r2 (tests M2b): a merge override beside a queue call that is not same-line safe keeps the one ask', () => {
    const f = AA.overrideFinding(`${DX1}; ${R} park INSP-61`, wired(LINE));
    expect(f?.decision).toBe('ask');
    expect(f.rule).toBe('override-flag');
  });

  it('r2 (tests L2): no owner line known is the noline deny; --by bob is no owner call and keeps the ask', () => {
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => null, ownerSpend: () => true };
    const f = AA.overrideFinding(DX1, o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-flag-line');
    expect(f.reason).toMatch(/no owner chat line is known/);
    const bob = AA.overrideFinding(`${R} merge DX-1 ${G} --by bob --owner-said "${LINE}"`, wired(LINE));
    expect(bob?.decision).toBe('ask');
    expect(bob.rule).toBe('override-flag');
  });

  it('approvals.ownerLine ask keeps the dialog the owner chose', () => {
    const f = AA.overrideFinding(`${R} merge DX-1 ${G}`, { ...wired(LINE), ownerLineMode: 'ask' });
    expect(f?.decision).toBe('ask');
  });

  it('flagOwnerCall: only merge with owner flags, --by owner only', () => {
    const call = (args: string[]) => ({ name: 'merge', args });
    const o = { rule: 'override-flag', flags: [G] };
    expect(OS.flagOwnerCall(call(['DX-1', G]), o)).toBe(true);
    expect(OS.flagOwnerCall(call(['DX-1', G, '--by', 'owner']), o)).toBe(true);
    expect(OS.flagOwnerCall(call(['DX-1', G, '--by', 'bob']), o)).toBe(false);
    expect(OS.flagOwnerCall(call(['DX-1', '--force']), { rule: 'override-flag', flags: ['--force'] })).toBe(false);
    expect(OS.flagOwnerCall({ name: 'receive', args: ['DX-1', G] }, o)).toBe(false);
    expect(OS.flagOwnerCall(call(['DX-1', G]), { rule: 'override-by-owner', flags: [] })).toBe(false);
  });

  it('a queue agent never passes --allow-guard, with or without the owner line', () => {
    const STD = { baseBranch: 'main', branchPrefix: 'queue/', mainSession: false, agentType: 'track', tool: 'Bash', branch: 'queue/T-1' };
    expect(PG.assess(DX1, STD)?.decision).toBe('deny');
    expect(PG.assess(`${R} merge DX-1 ${G}`, STD)?.decision).toBe('deny');
  });
});

// SECRET-YES-1: with merge.deliver pull-request a merge sends the branch, so --allow-secret needs the owner's own line. Before,
// a real yes was held with the permission groups on, and an invented line passed with them off.
describe('SECRET-YES-1: merge --allow-secret with merge.deliver pull-request', () => {
  const S = '--allow' + '-secret';
  const CODE = 'secret 0123456789ab';
  const ASK = `Is the possible secret in DX-1 (${CODE}) a false alarm?`;
  const call = (said: string | null, { id = 'DX-1', extra = '', reading = `${CODE}: a false alarm` } = {}) =>
    `${R} merge ${id} ${S}${extra} --by owner${said === null ? '' : ` --owner-said "${said}"`} --reading "${reading}"`;
  const PR = { deliver: 'pull-request', ownerAssent: 'loose', ownerLineMode: 'log' };
  const OFF = { ...PR, queueWork: false };
  type Found = { decision: string; rule: string; reason: string } | null;
  const find = (command: string, line: string, o: object, w: object = {}) => AA.overrideFinding(command, { ...wired(line, 'u-s', { asked: ASK, ...w }), ...o }) as Found;

  it('base fault 1: a real yes to the ready question passes once with the permission groups on, and with them off', () => {
    for (const o of [PR, OFF]) {
      const w = { ...wired('ja', 'u-s', { asked: ASK }), ...o };
      expect(AA.overrideFinding(call('ja'), w)?.decision).toBe('allow');
      // Another word in the call makes it no new call.
      for (const again of [call('ja'), call('ja', { extra: ' --without-fill' })]) {
        const f = AA.overrideFinding(again, w);
        expect(f).toMatchObject({ decision: 'deny', rule: 'owner-line-one-pass' });
        expect(f.reason).toContain(`"${ASK}"`);
      }
    }
  });

  it('base fault 2: an invented line is a deny with the question to ask, whatever the groups and approvals.ownerLine say', () => {
    for (const o of [PR, OFF, { ...PR, ownerLineMode: 'ask' }, { ...OFF, ownerLineMode: 'ask' }, { ...OFF, deliver: null }, { ...OFF, deliver: 'pull_request' }]) {
      const f = find(call('DX-1 is a false alarm'), 'start the next one', o);
      expect(f, JSON.stringify(o)).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
      expect(f!.reason).toContain(`"${ASK}"`);
    }
  });

  it.each([
    ['yes', ASK],
    ['ja', `${ASK} Recommend: yes, because it is a test value, not a real key.`],
    ['ja', `${ASK} Recommend: take it out of the commits.`],
    ['som anbefalt', `${ASK} Recommend: yes, because it is a test value, not a real key.`],
    ['as recommended', `Rec: ja, fordi det er en testverdi. ${ASK} Reply: as recommended / no`],
    ['Ja',`Er den mulige hemmeligheten i DX-1 (${CODE}) en falsk alarm?`],
    ['ja', `DX-1: is the finding (${CODE}) a false alarm?`],
    ['yes', `The scan found a key in lib/a.ts. Is the key in DX-1 (${CODE}) a false alarm?`],
    ['1 ja', `1. ${ASK}\n2. Shall I start DX-2?`],
    ['yes to 1', `1. ${ASK} Recommend: yes.\n2. Shall I start DX-2? Recommend: no.`],
    ['DX-1: ja', ASK],
    ['Ja takk', ASK],
    ['yes please', ASK],
    ['Ja takk. Som anbefalt.', `${ASK} Recommend: yes.`],
  ])('%j to %j passes', (said, asked) => {
    expect(find(call(said), said, OFF, { asked })?.decision).toBe('allow');
  });

  it('a yes in the rigid mode passes too', () => {
    expect(find(call('yes'), 'yes', { ...OFF, ownerAssent: 'rigid' })?.decision).toBe('allow');
  });

  it.each([
    ['none', 'a false alarm'],
    ['two', `${CODE}, secret 9999456789ab: a false alarm`],
  ])('with %s of the codes in --reading, the refusal sends the session to the question the stop prints', (_name, reading) => {
    const f = find(call('ja', { reading }), 'ja', OFF);
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).toContain('ask the owner that question word for word');
    // A question without the code would get a yes that is refused.
    expect(f!.reason).not.toContain('Is the possible secret');
  });

  it('a part of a longer answer is refused, with the question to ask', () => {
    const f = find(call('yes'), 'yes, but look at DX-1 first', OFF);
    expect(f?.decision).toBe('deny');
    expect(f!.reason).toContain(`"${ASK}"`);
  });

  it.each([
    ['ok', ASK],
    ['som anbefalt', `${ASK} Recommend: take it out.`],
    ['ja', `${ASK} Recommend: no, it is a real key.`],
  ])('the refusal of %j to %j says which answer counts', (said, asked) => {
    expect(find(call(said), said, OFF, { asked })!.reason).toContain('takes only yes or ja, with no advice against it, or "as recommended" when every advice beside it is a yes');
  });

  it('an ok to an advice in a later message is a deny', () => {
    expect(find(call('ok'), 'ok', OFF, { later: 'On a second look I would take it out of the commits.' })).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
  });

  it.each([
    ['yes', 'nei'],
    ['yes', 'wait, DX-1 is a real key'],
    ['DX-1 is a false alarm', 'DX-1 is a real key'],
    ['yes', 'start DX-2'],
  ])('only the newest line counts: %j and then %j is a deny, whichever line is quoted', (first, then) => {
    const w = { ...wired(first, 'u-1', { asked: ASK }), ...OFF };
    const row = J({ type: 'user', uuid: 'u-2', timestamp: ago(0.25), origin: { kind: 'human' }, message: { role: 'user', content: then } });
    appendFileSync(join(dirs.at(-1)!, 'session.jsonl'), `${row}\n`);
    for (const c of [call(first), call(first, { reading: `DX-1, ${CODE}: a false alarm because '${first}'` }), call(then)])
      expect(AA.overrideFinding(c, w), c).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
  });

  it.each([
    ['another task', 'ja', ASK.replace('DX-1', 'DX-2')],
    ['two tasks', 'ja', ASK.replace('DX-1', 'DX-1 and DX-2')],
    ['another finding', 'ja', ASK.replace('0123', '9999')],
    ['no finding by its code', 'ja', 'Is the possible secret in DX-1 a false alarm?'],
    ['the code beside the question alone', 'ja', `The scan of DX-1 gave ${CODE}. Is it a false alarm?`],
    ['two findings', 'ja', ASK.replace(')', ', secret 9999456789ab)')],
    ['a question back', 'is it a test value?', ASK],
    ['as recommended with no plain yes as the advice', 'som anbefalt', `${ASK} Recommend: look at the file first.`],
    ['the merge alone', 'ja', 'Merge DX-1?'],
    ['another false alarm', 'ja', `Is the red gate in DX-1 (${CODE}) a false alarm?`],
    ['a false alarm or a real key', 'ja', `Is the possible secret in DX-1 (${CODE}) a false alarm or a real key?`],
    ['a step about it', 'ja', `Is it ok to write a rule for the secret in DX-1 (${CODE}) as a false alarm?`],
    ['more than one question', 'ja', `${ASK} Shall I start DX-2?`],
    ['a no as the advice', 'ja', `${ASK} Recommend: no, it is a real key.`],
    ['a no as the advice in italics, after a reply hint', 'ja', `${ASK} Reply: ja / nei. _Recommend: no, it is a real key._`],
    ...['ok', 'agreed', 'greit', 'do it', 'gjør det', 'go ahead', 'ja, gjør det', 'as you suggest', '👍'].map((said) => ['words that accept a proposal', said, ASK]),
    ['the same words after a yes as the advice', 'ok', `${ASK} Recommend: yes, because it is a test value.`],
    ['the same words after another step as the advice', 'gjør det', `${ASK} Reply: ja / nei. I would take it out.`],
    ['as recommended with no advice', 'som anbefalt', ASK],
    ['as recommended with no advice but the reply hint', 'as recommended', `${ASK} Reply: as recommended / no`],
    ['the advice above the question', 'som anbefalt', `Recommend: take it out of the commits.\n\n${ASK}`],
    ['a yes and another advice', 'som anbefalt', `Recommend: take it out.\n\n${ASK} Recommend: yes.`],
    ['a yes and another advice in italics', 'som anbefalt', `${ASK} Recommend: yes.\n_Recommend: take it out of the commits._`],
    ['a yes and another advice after a reply hint', 'ja, som anbefalt', `${ASK} Recommend: yes. Reply: ja / nei. Rec: take it out.`],
    ['a yes and another advice in a block quote', 'som anbefalt', `> Recommend: take it out of the commits.\n\n${ASK} Recommend: yes.`],
    ['a yes for another task', 'DX-2: ja', ASK],
    ['an order for another task', 'start DX-2', ASK],
    ['other words than a yes', 'it is a test value', ASK],
    ['the finding in the owner\'s own words', 'DX-1 is a false alarm', ASK],
    ['an order to check', 'find out if DX-1 is a false alarm', ASK],
    ['a real key', 'DX-1 is a real key', ASK],
    ['a no', 'nei', ASK],
    ['a no that names the task', 'DX-1: nei, ekte nøkkel', ASK],
    ['a line about the task and not the finding', 'DX-1 looks good', 'Shall I start DX-2?'],
  ])('%s: %j to %j is a deny with the question', (_name, said, asked) => {
    for (const reading of [`${CODE}: a false alarm`, `DX-1, ${CODE}: a false alarm because '${said}'`]) {
      const f = find(call(said, { reading }), said, OFF, { asked });
      expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
      expect(f!.reason).toContain(`"${ASK}"`);
    }
  });

  it('an old line, no line, another flag, another --by and a line shared with another step are denied, never asked', () => {
    const old = find(call('ja'), 'ja', OFF, { age: 40 });
    expect(old).toMatchObject({ decision: 'deny', rule: 'owner-line-old' });
    expect(old!.reason).toContain(`"${ASK}"`);
    for (const o of [PR, OFF]) {
      const none = AA.overrideFinding(call('ja'), { ask: false, queueWork: true, ownerLine: () => null, ownerSpend: () => true, ...o });
      expect(none).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
      for (const c of [call(null).replace(' --by owner', ''), call('ja', { extra: ` ${G}` }), call('ja', { extra: ' --force' + '-red-gate' }), call('ja').replace('--by owner', '--by bob'), `${call('ja')}; ${R} park DX-2`])
        expect(find(c, 'ja', o), c).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
      // What the guard cannot read is no way round it.
      const hidden = [
        `F=${S}; eval "${R} merge DX-1 $F"`, `alias m=${R}; m merge DX-1 ${S}`, `M=${R}; $M merge DX-1 ${S}`, `m() { ${R} "$@"; }; m merge DX-1 ${S}`, `A=--allow; ${R} merge DX-1 --allow-$B # secret`,
        `${R} heavy -- ${R} merge DX-1 ${S}`, `bash -c "${R} merge DX-1 ${S}"`, `echo DX-1 | xargs -I{} ${R} merge {} ${S}`, `node plugin/scripts/orchestrator/queue.mjs merge DX-1 ${S}`, `${R} merge DX-1 '--allow'-secret`,
      ];
      for (const c of hidden) expect(find(c, 'ja', o), c).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    }
  });

  it('merge.deliver local: as before, held with the groups on and not judged with them off', () => {
    const local = { ...PR, deliver: 'local' };
    for (const line of ['ja', 'start the next one']) {
      expect(find(call('ja'), line, local)).toMatchObject({ decision: 'ask', rule: 'override-flag' });
      expect(find(call('ja'), line, { ...local, queueWork: false })).toBeNull();
    }
    // The merge of another project may send its branch.
    expect(find(`QUEUE_ROOT=../b ${call('made up')}`, 'ja', { ...local, queueWork: false })?.decision).toBe('deny');
  });

  it('the hook gives the guard the mode, with the permission groups off and with a config it can not read', async () => {
    (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
    const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
    const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
    const decide = (command: string, merge: object, broken = false) => {
      wired('ja', 'u-h', { asked: ASK });
      const root = dirs.at(-1)!;
      const k = { ...QC.merge(QC.STANDARD, { merge, permissions: { enabled: false } }), root };
      if (broken) Object.defineProperty(k, 'configError', { value: { file: 'queue.config.json', message: 'bad' }, enumerable: false });
      const p = HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: root, transcript_path: join(root, 'session.jsonl') });
      return decideShell(p, { k, git: () => null, dataFolder: () => join(root, 'data'), configFile: () => join(root, 'queue.config.json'), env: {}, logSecretRead: () => undefined }).decision;
    };
    expect(decide(call('made up'), { deliver: 'pull-request' })).toBe('deny');
    expect(decide(call('made up').replace(S, "'--allow'-secret"), { deliver: 'pull-request' })).toBe('deny');
    expect(decide(call('ja'), { deliver: 'pull-request' })).toBe('allow');
    expect(decide(call('made up'), {}, true)).toBe('deny');
    expect(decide(call('made up'), { deliver: 'local' })).toBeNull();
  });

  it('the other clients read the same yes (approval/hostOwner.js)', () => {
    const HO = require('../../../../plugin/scripts/orchestrator/lib/approval/hostOwner.js');
    const yes = (said: string, deliver: string) => {
      wired('ja', 'u-o', { asked: ASK });
      const root = dirs.at(-1)!;
      return HO.saidYes(call(said), { transcript: join(root, 'session.jsonl'), folder: join(root, 'data'), config: { merge: { deliver }, approvals: {} } });
    };
    expect(yes('ja', 'pull-request')).toBe(true);
    expect(yes('made up', 'pull-request')).toBe(false);
    expect(yes('ja', 'local')).toBe(false);
  });

  it('a queue agent never passes it', () => {
    const agent = { baseBranch: 'main', branchPrefix: 'queue/', mainSession: false, agentType: 'track', tool: 'Bash', branch: 'queue/T-1' };
    expect(PG.assess(call('ja'), agent)?.decision).toBe('deny');
  });
});

// YES-LIST-1 (FR-273, 28.12): the owner answered a numbered list of proposals with "Som anbefalt", and decide --apply was
// held twice: with no --digest, then because the owner had sent a new message that was not read yet, which the hold called
// "no owner chat line is known: ask the owner". The rows have the shape of that session; the texts are made up.
describe('YES-LIST-1: a plain yes to a numbered list of proposals', () => {
  const OB = require('../../../../plugin/scripts/orchestrator/lib/opsBatch.js');
  const LIST = [
    'I read the report, and two of its claims were too strong.',
    '',
    '1. **LINK-1:** fix the link fault, about 1 hour. Rec: ja.',
    '2. **STOP-1:** change the stop code. Rec: nei, the test is fixed in point 3.',
    '3. **TESTS-1:** fix 17 tests. Rec: ja.',
    '4. **GATE-47:** a check of its own. Rec: nei.',
    '',
    'Reply: «som anbefalt», or for example «1 og 3 ja».',
  ].join('\n');
  const IDS = ['LINK-1', 'STOP-1', 'TESTS-1', 'GATE-47'];
  const READING = 'LINK-1: choice 1, STOP-1: choice 2, TESTS-1: choice 1, GATE-47: choice 2';
  const session = (text: string, min = 5) => J({ type: 'assistant', timestamp: ago(min), message: { id: `m-${min}`, role: 'assistant', content: [{ type: 'text', text }] } });
  const owner = (text: string, min = 1) => J({ type: 'user', uuid: `u-${min}`, timestamp: ago(min), origin: { kind: 'human' }, message: { role: 'user', content: text } });
  const waits = (min = 0.5) => J({ type: 'queue-operation', operation: 'enqueue', timestamp: ago(min) });
  /** The waiting message comes in: its remove row, then the message as Claude Code hands it over in the middle of a turn. */
  const comesIn = (text: string, min = 0.5) => [
    J({ type: 'queue-operation', operation: 'remove', timestamp: ago(min - 0.1), content: text }),
    J({ type: 'attachment', uuid: `a-${min}`, timestamp: ago(min), attachment: { type: 'queued_command', prompt: [{ type: 'text', text }], origin: { kind: 'human' }, humanTurn: true, timestamp: ago(min) } }),
  ];

  /** What LIST recommends: the first option (yes) or the second (no). */
  const ADVISED: Record<string, number> = { 'STOP-1': 2, 'GATE-47': 2 };

  /** The guard over a session with these rows, and an answer file for the ids that follows the list. */
  function given(rows: string[], ids = IDS, extra: object = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'yes-list-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'data'));
    const transcript = join(dir, 'session.jsonl');
    writeFileSync(transcript, `${rows.join('\n')}\n`);
    const file = join(dir, 'answers.json').replace(/\\/g, '/');
    const bytes = JSON.stringify(ids.map((id) => ({ id, answer: ADVISED[id] ?? 1 })));
    writeFileSync(file, bytes);
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerAssent: 'loose', ownerLineMode: 'log', ...AA.ownerAnswerOptions(transcript, () => join(dir, 'data')), ...extra };
    const run = (command: string) => {
      AA.takeOwnerLineNotes();
      const f = AA.overrideFinding(command, o) as { decision: string; reason: string } | null;
      return { passes: f === null || f.decision === 'allow', reason: f?.reason ?? '', notes: AA.takeOwnerLineNotes().join('\n') };
    };
    return {
      run,
      more: (next: string[]) => appendFileSync(transcript, `${next.join('\n')}\n`),
      apply: (said: string, { digest = true, reading = '' } = {}) =>
        `${R} decide --apply ${file}${digest ? ` --digest ${OB.shortDigest(bytes)}` : ''} --by owner --owner-said "${said}"${reading ? ` --reading "${reading}"` : ''}`,
      recommended: (said: string) => `${R} decide --apply-recommended --ids ${ids.join(',')} --by owner --owner-said "${said}"`,
    };
  }
  /** The whole call a hold prints to run. */
  const printed = (reason: string) => /run this whole call: `([^`]+)`/.exec(reason)?.[1] ?? `no call in: ${reason}`;

  it('the case of FR-273: an unread message is named as the cause, nobody is asked again, and the printed call passes once it is read', () => {
    const g = given([session(LIST), owner('Som anbefalt'), waits()]);
    const held = g.run(g.apply('Som anbefalt', { reading: READING }));
    expect(held.passes).toBe(false);
    expect(held.reason).toContain('a newer message from the owner is not read yet');
    expect(held.reason).not.toMatch(/no owner chat line is known|ask the owner/);
    g.more(comesIn('Can you look over the new readme? I rewrote it'));
    expect(g.run(printed(held.reason)).passes).toBe(true);
  });

  it('the same with no --reading and no --digest: the one printed call has all three', () => {
    const g = given([session(LIST), owner('Som anbefalt'), waits()]);
    const call = printed(g.run(g.apply('Som anbefalt', { digest: false })).reason);
    expect(call).toMatch(/ --digest [0-9a-f]{12} .*--owner-said .*--reading /);
    g.more(comesIn('Can you look over the new readme?'));
    // The choices are for the caller to fill in from the line it read.
    expect(g.run(call.replaceAll('<choice>', 'as recommended')).passes).toBe(true);
  });

  it('a missing --digest: the hold prints the whole call with it, and that call passes', () => {
    for (const reading of ['', READING]) {
      const g = given([session(LIST), owner('Som anbefalt')]);
      const held = g.run(g.apply('Som anbefalt', { digest: false, reading }));
      expect(held.reason).toMatch(/not bound to what it holds now: add --digest [0-9a-f]{12}/);
      const call = printed(held.reason);
      expect(call).toMatch(/^ravenseat decide --apply .* --digest [0-9a-f]{12} --owner-said 'Som anbefalt'/);
      expect(g.run(call).passes, reading).toBe(true);
    }
  });

  it.each(['Som anbefalt', 'as recommended', 'Ja', '1-4 ja'])('%s covers every id of the list in one decide call, with no --reading', (said) => {
    const g = given([session(LIST), owner(said)]);
    const file = g.run(g.apply(said));
    expect(file.passes).toBe(true);
    expect(file.notes).toContain('Show the owner these answers');
    expect(g.run(g.recommended(said))).toEqual({ passes: true, reason: '', notes: '' });
  });

  it('a yes to two items by their numbers covers those two', () => {
    const g = given([session(LIST), owner('1 og 3 ja')], ['LINK-1', 'TESTS-1']);
    expect(g.run(g.apply('1 og 3 ja')).passes).toBe(true);
    expect(g.run(g.recommended('1 og 3 ja'))).toEqual({ passes: true, reason: '', notes: '' });
  });

  it('a yes to the list never passes a trust setting', () => {
    const g = given([session(LIST.replace('fix the link fault', 'approve the helper agent link-checker')), owner('Som anbefalt')]);
    expect(g.run(`${R} helpers approve link-checker --by owner --owner-said "Som anbefalt"`).passes).toBe(false);
  });

  it('a yes to the list never passes a file grant', () => {
    const questionOf = (id: string) => (id.toUpperCase() === 'LINK-1' ? { choices: ['Yes', 'No'], recommendation: 'Yes', added_at: ago(9), actions: { Yes: { id: 'T-1', addFiles: ['CLAUDE.md'] } } } : null);
    const rows = [session(LIST), owner('Som anbefalt')];
    const grants = given(rows, IDS, { questionOf });
    for (const call of [grants.apply('Som anbefalt'), grants.recommended('Som anbefalt')]) {
      const held = grants.run(call);
      expect(held.passes, call).toBe(false);
      expect(held.reason, call).toContain('CLAUDE.md');
    }
  });

  it('a question on an indented line of the last item belongs to the list', () => {
    const g = given([session(LIST.replace('Rec: nei.', 'Rec: nei.\n   Is it worth a check?')), owner('Som anbefalt')]);
    expect(g.run(g.apply('Som anbefalt')).passes).toBe(true);
  });

  it.each([
    ['an indented question that starts with inline code', LIST.replace('Rec: nei.', 'Rec: nei.\n   `npm test` is slow, is it worth a check?')],
    ['an indented question before a reply hint', LIST.replace('Rec: nei.', 'Rec: nei.\n   Is it worth a check? Reply: ja')],
    ['an indented quoted question', LIST.replace('Rec: nei.', 'Rec: nei.\n   > Is it worth a check?')],
    ['an indented quote of two lines', LIST.replace('Rec: nei.', 'Rec: nei.\n   > The check is new.\n   > Is it worth a check?')],
    ['an indented quoted question between two items', LIST.replace('3. **TESTS-1', '\n   > Is it worth a check?\n\n3. **TESTS-1')],
    ['a quoted question before the list',`> Which ones do we take?\n\n${LIST}`],
    ['a quoted line that asks nothing after the list', `${LIST}\n\n> The report is saved.`],
  ])('LIST-END-1: %s leaves the list as it is', (_name, text) => {
    const g = given([session(text), owner('Som anbefalt')]);
    expect(g.run(g.apply('Som anbefalt')).passes).toBe(true);
  });

  const resolve = (id: string, said: string) => `${R} resolve ${id} --answer "as recommended" --by owner --owner-said "${said}"`;

  it('LIST-END-1: a yes to the list passes a resolve of an item it names, and no other id', () => {
    const rows = [session(LIST), owner('Som anbefalt')];
    expect(given(rows).run(resolve('LINK-1', 'Som anbefalt'))).toEqual({ passes: true, reason: '', notes: '' });
    expect(given(rows).run(resolve('T-9', 'Som anbefalt')).notes).toContain('OWNER LINE (note)');
    const asked = [session(`${LIST}\n\n> Shall I push now?`), owner('Som anbefalt')];
    expect(given(asked).run(resolve('LINK-1', 'Som anbefalt')).notes).toContain('OWNER LINE (note)');
  });

  it('LIST-END-1: a yes to the list over 30 minutes old holds the decide --apply', () => {
    const g = given([session(LIST, 45), owner('Som anbefalt', 40)]);
    const held = g.run(g.apply('Som anbefalt'));
    expect(held.passes).toBe(false);
    expect(held.reason).toContain("the owner's newest chat line is over 30 minutes old: ask the owner in chat");
  });

  it('LIST-END-1: the same decide --apply twice on one yes to the list runs again (LOCK-GUARD-1), and each run shows the answers', () => {
    const g = given([session(LIST), owner('Som anbefalt')]);
    const first = g.run(g.apply('Som anbefalt'));
    expect(first.passes).toBe(true);
    expect(first.notes).toContain('a yes to your numbered list');
    expect(g.run(g.apply('Som anbefalt'))).toEqual(first);
  });

  it('a status line after the list and an older question before it do not hide the list', () => {
    const g = given([session('Shall I start T-9 now?', 8), session(LIST), session('The report is saved.', 4), owner('Som anbefalt')]);
    expect(g.run(g.apply('Som anbefalt')).passes).toBe(true);
  });

  it.each([
    ['an id the list does not name', [session(LIST), owner('Som anbefalt')], 'Som anbefalt', [...IDS, 'T-9']],
    ['numbers that leave an item out', [session(LIST), owner('1-3 ja')], '1-3 ja', IDS],
    ['a newer question', [session(LIST), session('Shall I push now?', 4), owner('Ja')], 'Ja', IDS],
    ['a question after the list in the same text', [session(`${LIST}\n\nShall I push now?`), owner('Ja')], 'Ja', IDS],
    ['a question right under the last item', [session(LIST.replace('Rec: nei.', 'Rec: nei.\nShall I push now?')), owner('Ja')], 'Ja', IDS],
    // LIST-END-1: the same question as a block quote, or with a start that ownWords blanks out.
    ['a quoted question right under the last item', [session(LIST.replace('Rec: nei.', 'Rec: nei.\n> Shall I push now?')), owner('Ja')], 'Ja', IDS],
    ['a quoted question after a blank line', [session(`${LIST}\n\n> Shall I push now?`), owner('Ja')], 'Ja', IDS],
    ['an indented quoted question after a blank line', [session(`${LIST}\n\n   > Shall I push now?`), owner('Ja')], 'Ja', IDS],
    ['an indented quoted question a blank line under the last item', [session(LIST.replace('Rec: nei.', 'Rec: nei.\n\n   > The report is saved.\n   > Shall I push now?')), owner('Ja')], 'Ja', IDS],
    ['a question under the last item that starts with inline code',[session(LIST.replace('Rec: nei.', 'Rec: nei.\n`main` is green, shall I push now?')), owner('Ja')], 'Ja', IDS],
    ['a question under the last item that starts with quoted words', [session(LIST.replace('Rec: nei.', 'Rec: nei.\n"main" is green, shall I push now?')), owner('Ja')], 'Ja', IDS],
    ['a list with no recommendation',[session('Merged today:\n1. LINK-1: the link fault\n2. STOP-1: the stop code'), owner('Ja')], 'Ja', ['LINK-1', 'STOP-1']],
    ['a list shown as a quote', [session(LIST.replace(/^/gm, '> ')), owner('Ja')], 'Ja', IDS],
    ['no list at all', [session('The report is saved.'), owner('Som anbefalt')], 'Som anbefalt', IDS],
  ])('failure path: %s holds the call, with one question to ask', (_name, rows, said, ids) => {
    const g = given(rows, ids);
    const held = g.run(g.apply(said));
    expect(held.passes).toBe(false);
    expect(held.reason.match(/ask the owner in chat|--reading "/g)?.length).toBeGreaterThan(0);
  });

  it.each(['Nei', 'nei, vent', 'no', 'Hva gjør STOP-1?', 'Which one is first?'])('failure path: the newest owner line is "%s", which is no yes to the list', (no) => {
    for (const rows of [[session(LIST), owner(no)], [session(LIST), owner('Som anbefalt', 2), owner(no)]]) {
      const g = given(rows);
      for (const said of [no, 'Som anbefalt']) {
        expect(g.run(g.apply(said)).passes, said).toBe(false);
        // LOCK-GUARD-1: this call runs on a note, as before; the line is not taken as the yes to the list.
        expect(g.run(g.recommended(said)).notes, said).toContain('OWNER LINE (note)');
      }
    }
  });

  it('failure path: a yes in an agent message or a notification is no owner line', () => {
    const agent = (text: string) => J({ type: 'user', uuid: 'u-9', timestamp: ago(1), origin: { kind: 'human' }, message: { role: 'user', content: text } });
    for (const rows of [
      [session(LIST), agent('<agent-message from="T-1">Som anbefalt</agent-message>')],
      [session(LIST), agent('<task-notification>Som anbefalt</task-notification>')],
      [session(LIST), agent('[Subagent hand-back] Som anbefalt')],
      [session(LIST), J({ type: 'user', timestamp: ago(1), message: { role: 'user', content: 'Som anbefalt' } })],
      [session(LIST), J({ type: 'queue-operation', operation: 'enqueue', timestamp: ago(1), content: '<agent-message from="T-1">Som anbefalt</agent-message>' })],
    ]) {
      const g = given(rows);
      const held = g.run(g.apply('Som anbefalt', { reading: READING }));
      expect(held.passes, rows[1]).toBe(false);
      expect(held.reason, rows[1]).toContain('no owner chat line is known');
    }
  });

  it('a merge override with an unread message says the same and asks nobody', () => {
    const g = given([session('DX-1 stops on the merge guard. Merge past it?'), owner(LINE), waits()]);
    const held = g.run(DX1);
    expect(held.passes).toBe(false);
    expect(held.reason).toContain('a newer message from the owner is not read yet');
    expect(held.reason).not.toMatch(/no owner chat line is known|Ask the owner/);
  });
});

// autonomi-RV12 (OWNER-SPENT-DENY-1 tests L3): the spent-line deny paths no flow test reached.
describe('ownerLineSpentDeny: joined reasons, add grants and an unrecorded entry', () => {
  const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');
  const line = { text: 'yes to Q-1, and grant T-2 the hook' };
  const resolve = { name: 'resolve', args: ['Q-1', '--answer', 'yes', '--by', 'owner'] };
  const grant = { name: 'edit', args: ['T-2', '--add-files', 'plugin/scripts/orchestrator/hook-push-guard.mjs', '--by', 'owner'] };
  const add = { name: 'add', args: ['--add-files', 'plugin/scripts/orchestrator/hook-x.mjs', '--by', 'owner'] };

  it('answers and a grant in one command: both pointers, the decide names the answer ids only', () => {
    const f = OC.ownerLineSpentDeny([{ call: resolve, why: OC.SPENT }, { call: grant, why: OC.SPENT }], line);
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-line-one-pass' });
    expect(f.reason).toMatch(/decide --apply-recommended --ids "Q-1"/);
    expect(f.reason).toMatch(/A file grant passes once per owner line and task: .*names T-2/);
  });

  it('an add --add-files grant gets the new-line pointer, not a decide', () => {
    const f = OC.ownerLineSpentDeny([{ call: add, why: OC.SPENT }], line);
    expect(f.reason).toMatch(/A file grant passes once per owner line/);
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
  });

  it('one unrecorded entry among spent ones words the whole deny as not recorded', () => {
    const f = OC.ownerLineSpentDeny([{ call: resolve, why: OC.SPENT }, { call: grant, why: 'the spend record could not be written (EACCES)' }], line);
    expect(f.decision).toBe('deny');
    expect(f.reason).toMatch(/could not be recorded \(the spend record could not be written \(EACCES\)\)/);
    expect(f.reason).not.toMatch(/already gave its one pass/);
  });
});

// autonomi-RV12 (OWNER-SPENT-DENY-1 tests L2): a held call (another check refused it) is only checked, never spent; its
// no-pass reason says spent only when the record is there.
describe('held owner spend: the reason it gives no pass', () => {
  it('unspent passes, a spent record is SPENT, no data folder is its own reason', () => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-held-'));
    dirs.push(dir);
    const transcript = join(dir, 'session.jsonl');
    const data = join(dir, 'data');
    AA.holdOwnerSpend(transcript);
    try {
      const held = AA.ownerAnswerOptions(transcript, () => data);
      expect(held.ownerSpend('k-1')).toBe(true);
      const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');
      AA.releaseOwnerSpend(transcript);
      expect(SP.spendOwnerLineWhy(data, 'k-1')).toBe(true);
      AA.holdOwnerSpend(transcript);
      expect(held.ownerSpend('k-1')).toBe(SP.SPENT_ALREADY);
      expect(AA.ownerAnswerOptions(transcript, () => null).ownerSpend('k-1')).toBe('no data folder is known');
      expect(held.ownerSpend('')).toBe('the owner line has no key');
    } finally {
      AA.releaseOwnerSpend(transcript);
    }
  });
});
