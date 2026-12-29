// TAG-YES-1 (FR-204, 2026-12-26): the owner answered "Yes" to "create the tag v0.35.0, push the tag, publish a release?",
// then wrote "Oppdater tag på github", and the tag push was refused both times. Locked here: a plain yes to the one
// question that names the push, or a clear order of the one tag in question, lets that one push through, once.
//
// In process: the hook's own decideShell and ownerPushQuestion with a fake git, and lib/noDialog.js held with an empty env
// (what a user's session sees). Temporary transcript files only; the hook process is in pushGuardBigLog.test.ts.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as AG from './antigravitySessionRows';
import * as CX from './codexSessionRows';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');

(globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;

const TIP = `abc1234${'0'.repeat(33)}`;
const TIP2 = `def5678${'0'.repeat(33)}`;
const TAG = 'git push origin v0.35.0';
const MAIN = 'git push origin main';
const BATCH = 'git push origin main:refs/heads/batch/2026-12-26-1';
const ASKED = 'The gates are green.\nShall I create the tag v0.35.0, push the tag, publish a release?';

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

let n = 0;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const owner = (text: string, minutesAgo = 5) => ({ type: 'user', origin: { kind: 'human' }, uuid: `u-${++n}`, timestamp: at(minutesAgo), message: { role: 'user', content: text } });
const says = (text: string, minutesAgo = 10, extra: object = {}) => ({ type: 'assistant', uuid: `a-${++n}`, timestamp: at(minutesAgo), message: { id: `m-${n}`, role: 'assistant', content: [{ type: 'text', text }] }, ...extra });

type Opts = {
  tip?: string; movedMinutesAgo?: number | null; /** When the reflog file was last written; null: no file. Default: movedMinutesAgo. */ reflogMinutesAgo?: number | null; onBase?: boolean; agent?: object; push?: object; approvals?: object; secret?: string;
  /** The file git keeps the tag in and when it was last written; null: none. Default: the tag's own file, an hour ago. */
  tagFile?: { file: string; minutesAgo: number } | null;
  /** The repo's own tags, as git lists them; null: git could not. */
  tags?: string | null;
  /** Runs after the rules have read the chat and before the use of the line is recorded. */
  beforeRecord?: () => void;
  /** The hook's data folder; default: the chat's own folder. */
  dataFolder?: () => string;
  /** `git remote -v` and the remotes' config lines; null: git could not. Default: origin alone, on github.com/o/r. */
  remotes?: string | null; remoteConfig?: string | null;
  /** The commit the release's tag has on the remote; null: not there, or not read. Default: the tip. */
  remoteTag?: string | null;
  env?: Record<string, string>; config?: object;
};

function chat(...rows: object[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-yes-'));
  temporary.push(dir);
  const transcript = path.join(dir, 'session.jsonl');
  const add = (...more: object[]) => fs.appendFileSync(transcript, more.map((r) => `${JSON.stringify(r)}\n`).join(''));
  add(...rows);
  const push = async (command: string, o: Opts = {}) => {
    const hook = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
    const tip = o.tip ?? TIP;
    const moved = o.movedMinutesAgo === undefined ? 60 : o.movedMinutesAgo;
    const gitDir = path.join(dir, '.git');
    // Not the whole folder: the witness of the spent records lies in it, and without it every older line counts as used.
    for (const old of ['refs', 'logs', 'packed-refs']) fs.rmSync(path.join(gitDir, old), { recursive: true, force: true });
    fs.mkdirSync(gitDir, { recursive: true });
    const tagFile = o.tagFile === undefined ? { file: 'refs/tags/v0.35.0', minutesAgo: 60 } : o.tagFile;
    const reflog = o.reflogMinutesAgo === undefined ? moved : o.reflogMinutesAgo;
    for (const f of [tagFile, reflog === null ? null : { file: 'logs/refs/heads/main', minutesAgo: reflog }]) {
      if (!f) continue;
      const file = path.join(gitDir, f.file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${tip}\n`);
      const when = new Date(Date.now() - f.minutesAgo * 60_000);
      fs.utimesSync(file, when, when);
    }
    const git = (_cwd: string, args: string[]) => {
      if (args.includes('--abbrev-ref')) return 'main';
      if (args.includes('--git-common-dir')) return gitDir;
      if (args[0] === 'for-each-ref' && args.includes('refs/tags/')) return o.tags === undefined ? 'refs/tags/nightly\nrefs/tags/release/34\nrefs/tags/v0.34.0\nrefs/tags/v0.35.0' : o.tags;
      if (args[0] === 'for-each-ref' && args.includes('refs/heads/')) return 'main\nfeat'; // PUSH-DOCS-1: a word may name a branch
      if (args[0] === 'remote') return o.remotes === undefined ? remoteRows('origin', 'https://github.com/o/r.git') : o.remotes;
      if (args[0] === 'config') return o.remoteConfig === undefined ? 'remote.origin.url https://github.com/o/r.git' : o.remoteConfig;
      if (args[0] === 'rev-parse') return tip;
      if (args[0] === 'log' && args.includes('-g')) return moved === null ? null : `${tip} refs/heads/main@{${Math.floor(Date.now() / 1000 - moved * 60)}}`;
      return null;
    };
    const k = { baseBranch: 'main', branchPrefix: 'queue/', remote: 'origin', root: dir, approvals: { dialog: false, ...o.approvals }, push: { mode: 'owner', ciProof: true, ciProofWorkflows: ['ci'], ...o.push }, ...o.config };
    const p = HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: dir, session_id: 's', transcript_path: transcript, ...o.agent });
    const r = hook.decideShell(p, {
      k, guardedTypes: () => new Set(), git, dataFolder: o.dataFolder ?? (() => dir), configFile: () => path.join(dir, 'queue.config.json'), env: o.env ?? {}, readEnvironment: () => null, logSecretRead: () => undefined,
      questions: {
        ownerPushQuestion: (cwd: string, kk: object, c: object) => hook.ownerPushQuestion(cwd, kk, c, git),
        secretQuestion: () => o.secret ?? null,
        batchQuestion: () => null,
        pushVerdict: () => null,
        tagOnBase: () => (o.onBase === false ? null : tip),
        remoteTag: () => (o.remoteTag === undefined ? tip : o.remoteTag),
        controlsQuestion: () => null,
        trackingDeny: () => null,
        // The secret check runs after the yes is read and before its use is recorded, for the base and for batch/. The tracking
        // check runs before the read of the base: there Linux (ENOTDIR) words the hold as a record that does not read.
        ...(o.beforeRecord ? { secretQuestion: () => (o.beforeRecord?.(), null) } : {}),
      },
    });
    const { decision, reason } = ND.held(r.decision ?? undefined, r.reason, { cfg: k, rule: r.rule, env: {}, push: r.push });
    return { decision, rule: r.rule, reason: String(reason ?? ''), note: String(r.note ?? '') };
  };
  return { add, push, dir };
}
const goesOn = { decision: undefined, reason: '' };
const remoteRows = (name: string, url: string) => `${name}\t${url} (fetch)\n${name}\t${url} (push)`;

describe('acceptance 1: a plain yes right after a question that names the tag push', () => {
  it('lets that one push through, once, and says so', async () => {
    const c = chat(says(ASKED), owner('Yes'));
    const r = await c.push(TAG);
    expect(r).toMatchObject(goesOn);
    expect(r.note).toContain('I pushed tag v0.35.0 (abc1234) on your chat line "Yes", your answer to "Shall I create the tag v0.35.0');
    expect(await c.push(TAG)).toMatchObject({ decision: 'deny', rule: 'push-tag', reason: expect.stringContaining('already let one push through') });
  });
  it.each([
    [ASKED, 'yes, please'], [ASKED, 'Ja'], [ASKED, 'ja, push den'], [ASKED, 'push'], [ASKED, 'Yes v0.35.0'],
    ['Create the tag `v0.35.0`, push the tag, publish a release?', 'Yes!'],
    ['Skal jeg lage taggen **v0.35.0**, pushe den og publisere releasen?', 'ja takk'],
    ['Did you mean push of tag v0.35.0 at abc1234?', 'ok'],
    ['Shall I run `git push origin v0.35.0`?', 'gjør det'],
  ])('%s / %s', async (question, answer) => {
    expect(await chat(says(question), owner(answer)).push(TAG)).toMatchObject(goesOn);
  });
  it('every plain form of the tag push counts, and a status line or a hand-back after the question does not hide it', async () => {
    for (const command of ['git push origin tag v0.35.0', 'git push origin refs/tags/v0.35.0', 'git push origin refs/tags/v0.35.0:refs/tags/v0.35.0', `${TAG} 2>&1`])
      expect(await chat(says(ASKED), owner('Yes')).push(command), command).toMatchObject(goesOn);
    const handBack = { type: 'user', uuid: 'h', timestamp: at(8), message: { role: 'user', content: '<task-notification>done</task-notification>' } };
    expect(await chat(says(ASKED), handBack, says('T-1 is merged.', 7), owner('Yes'), says('I push it now.', 4)).push(TAG)).toMatchObject(goesOn);
  });
});

describe('the tip at the time of the question: a tag that was made or moved after it', () => {
  const loose = (minutesAgo: number) => ({ file: 'refs/tags/v0.35.0', minutesAgo });
  const packed = (minutesAgo: number) => ({ file: 'packed-refs', minutesAgo });
  it('holds when the question named no commit, and the held line says to ask again with it; then a yes counts', async () => {
    for (const tagFile of [loose(9), loose(1), packed(9), null]) {
      const r = await chat(says(ASKED), owner('Yes')).push(TAG, { tagFile });
      expect(r, JSON.stringify(tagFile)).toMatchObject({ decision: 'deny', rule: 'push-tag', reason: expect.stringContaining('ask again with the commit named') });
    }
    const c = chat(says(ASKED, 12), owner('Yes', 11), says('Did you mean push of tag v0.35.0 at abc1234?', 8), owner('yes'));
    expect(await c.push(TAG, { tagFile: loose(10) })).toMatchObject(goesOn);
  });
  it('goes on when the tag is older than the question, loose or packed', async () => {
    for (const tagFile of [loose(11), packed(11)]) expect(await chat(says(ASKED), owner('Yes')).push(TAG, { tagFile }), JSON.stringify(tagFile)).toMatchObject(goesOn);
  });
  it('a named commit must be the one that goes out, whatever the age of the tag', async () => {
    const c = chat(says('Did you mean push of tag v0.35.0 at abc1234?'), owner('yes'));
    expect((await c.push(TAG, { tip: TIP2 })).decision).toBe('deny');
    expect((await chat(owner('push tag v0.35.0 at abc1234')).push(TAG, { tip: TIP2 })).decision).toBe('deny');
    expect(await c.push(TAG, { tagFile: loose(1) })).toMatchObject(goesOn);
  });
  it('for an order the time of the order counts: a tag made before it goes on, one moved after it holds', async () => {
    const rows = () => [says(ASKED, 12), owner('Yes', 11), says('The push of the tag is held.', 9), owner('Oppdater tag på github')];
    expect(await chat(...rows()).push(TAG, { tagFile: loose(10) })).toMatchObject(goesOn);
    expect((await chat(...rows()).push(TAG, { tagFile: loose(4) })).decision).toBe('deny');
    expect((await chat(owner('push tag v0.35.0')).push(TAG, { tagFile: loose(4) })).decision).toBe('deny');
  });
});

describe('acceptance 2: a clear order of the one tag in question', () => {
  it('"Oppdater tag på github" after the question about v0.35.0 lets that push through once', async () => {
    const c = chat(says(ASKED, 12), owner('Yes', 11), says('The push of the tag is held.', 9), owner('Oppdater tag på github'));
    expect(await c.push(TAG)).toMatchObject(goesOn);
    expect((await c.push(TAG)).decision).toBe('deny');
  });
  it.each(['Push tag v0.35.0', 'push v0.35.0 now', 'ok, push the tag v0.35.0 to github please', 'Legg taggen v0.35.0 ut på github'])('an order that names the tag needs no question: %s', async (line) => {
    expect(await chat(owner(line)).push(TAG)).toMatchObject(goesOn);
  });
  it('holds with no tag or two tags in question, another tag, a condition, a stop, a question or an order of something else', async () => {
    const order = 'Oppdater tag på github';
    expect((await chat(owner(order)).push(TAG)).decision).toBe('deny');
    expect((await chat(says('Push tag v0.34.0 or v0.35.0?'), owner(order)).push(TAG)).decision).toBe('deny');
    expect((await chat(says('Push tag v0.34.0?', 12), owner('wait', 11), says(ASKED, 9), owner(order)).push(TAG)).decision).toBe('deny');
    for (const line of ['push tag v0.34.0', 'push tag v0.35.0 when CI is green', 'ikke push tag v0.35.0', "don't push the tag", 'push tag v0.35.0?', 'delete tag v0.35.0 on github', 'oppdater tag', 'push the tags', 'the tag push failed'])
      expect((await chat(says(ASKED), owner(line)).push(TAG)).decision, line).toBe('deny');
  });
});

describe('an order about the GitHub release is no order to push the tag', () => {
  it.each(['Update the release v0.35.0 on github', 'update v0.35.0 on github', 'Publish the release for tag v0.35.0 on github', 'Publiser releasen for taggen v0.35.0 på github'])('holds: %s', async (line) => {
    expect((await chat(says(ASKED), owner(line)).push(TAG)).decision).toBe('deny');
  });
  it('one that says push, or updates the tag, still counts', async () => {
    for (const line of ['push the release tag v0.35.0', 'Update tag v0.35.0 on github']) expect(await chat(owner(line)).push(TAG), line).toMatchObject(goesOn);
  });
});

describe('acceptance 3: a yes to one question that names a push of main or batch/', () => {
  it.each([
    ['Did you mean push of main at abc1234?', MAIN, null], ['Did you mean push of main?', MAIN, 60], ['Mente du push av main?', MAIN, 60],
    ['Did you mean push of batch/2026-12-26-1 at abc1234?', BATCH, null], ['Should I push main to batch/ for the CI proof?', BATCH, 60],
  ])('%s: counts for that tip, once', async (question, command, movedMinutesAgo) => {
    const c = chat(says(question), owner('ja'));
    expect(await c.push(command, { movedMinutesAgo })).toMatchObject({ ...goesOn, note: expect.stringContaining('It counts for this one push only') });
    expect((await c.push(command, { movedMinutesAgo })).decision).toBe('deny');
  });
  it('a tip that moved after the question holds, named or not; so does a base whose history cannot be read', async () => {
    for (const command of [MAIN, BATCH]) {
      const what = command === MAIN ? 'main' : 'batch/';
      expect((await chat(says(`Did you mean push of ${what} at abc1234?`), owner('yes')).push(command, { tip: TIP2 })).decision).toBe('deny');
      for (const movedMinutesAgo of [7, 1, null]) expect((await chat(says(`Did you mean push of ${what}?`), owner('yes')).push(command, { movedMinutesAgo })).decision, String(movedMinutesAgo)).toBe('deny');
    }
  });
  it('a reflog row dated before the question holds when its file was written after it, or is not there', async () => {
    for (const reflogMinutesAgo of [7, 1, null])
      expect((await chat(says('Did you mean push of main?'), owner('yes')).push(MAIN, { movedMinutesAgo: 60, reflogMinutesAgo })).decision, String(reflogMinutesAgo)).toBe('deny');
  });
  it('"push" as the answer that let a tag through is used: it starts no push of main or batch/ after it', async () => {
    for (const row of [owner('push'), owner('ja, push den'), { ...owner('push'), uuid: undefined }]) {
      const c = chat(says(ASKED), row);
      expect(await c.push(TAG)).toMatchObject(goesOn);
      for (const command of [MAIN, BATCH]) expect(await c.push(command), command).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/let a tag through, and no earlier "push" counts after it: this push needs a new "push"/) });
      c.add(owner('push', 1));
      expect(await c.push(MAIN)).toMatchObject(goesOn);
    }
    // Before any tag it is the chat word as always, and an order that names main too keeps it for main.
    expect(await chat(says(ASKED), owner('push')).push(MAIN)).toMatchObject(goesOn);
    const both = chat(owner('push main and tag v0.35.0'));
    expect(await both.push(TAG)).toMatchObject(goesOn);
    expect(await both.push(MAIN)).toMatchObject(goesOn);
  });
  it('"push" to a question that names main and the tag covers both, in either order; one that names only the tag is used', async () => {
    const both = 'Shall I push main and tag v0.35.0?';
    for (const answer of ['push', 'ja, push']) {
      for (const order of [[TAG, MAIN], [MAIN, TAG, MAIN]]) {
        const c = chat(says(both), owner(answer));
        for (const command of order) expect(await c.push(command), `${answer}: ${order.join(', ')}: ${command}`).toMatchObject(goesOn);
        expect((await c.push(TAG)).decision, 'the tag goes once').toBe('deny');
      }
    }
    // An answer that picks the tag out of the two, or a question about the tag alone, is used by the tag.
    for (const [question, answer] of [[both, 'push the tag'], [both, 'yes push v0.35.0'], ['Shall I push tag v0.35.0?', 'push']]) {
      const c = chat(says(question), owner(answer));
      expect(await c.push(TAG), answer).toMatchObject(goesOn);
      expect(await c.push(MAIN), `${question} ${answer}`).toMatchObject({ decision: 'deny', reason: expect.stringContaining('let a tag through') });
    }
  });
  it('main keeps the word only when it is itself something to push, in the question and in the answer line; as a place, or unclear, the tag uses it', async () => {
    const things: [string, string][] = [
      ['Shall I push tag v0.35.0 and main?', 'push'], ['Did you mean push of main at abc1234 and tag v0.35.0?', 'push'], ['Skal jeg pushe main og taggen v0.35.0?', 'push'],
      ['Shall I create the tag v0.35.0, push the tag and then push origin/main?', 'push'],
      [ASKED, 'push main and tag v0.35.0'], [ASKED, 'push tag v0.35.0 and the main branch'],
      // "now" and "please" at the end, and a push that opens a step of its own.
      ...['Push tag v0.35.0 and main now?', 'Shall I push tag v0.35.0 and main now?', 'Shall I push main now and tag v0.35.0?', 'Skal jeg pushe taggen v0.35.0 og main nå, takk?', 'Go ahead and push tag v0.35.0 and main?', 'Shall I create the tag v0.35.0, push the tag and main?'].map((q): [string, string] => [q, 'push']),
      [ASKED, 'push tag v0.35.0 and main now please'], [ASKED, 'yes please push tag v0.35.0 and main'],
    ];
    const places: [string, string][] = [
      ...['on main', 'at main', 'to main', 'for main', 'main', 'on origin/main', 'and publish the release on main'].map((w): [string, string] => [`Shall I push tag v0.35.0 ${w}?`, 'push']),
      ['Shall I push the main tag v0.35.0?', 'push'], ['Skal jeg pushe taggen v0.35.0 på main?', 'push'],
      ...['on', 'at', 'to', 'for'].map((w): [string, string] => [ASKED, `push tag v0.35.0 ${w} main`]),
      ['Shall I push main and tag v0.35.0?', 'push tag v0.35.0 on main'],
    ];
    // "from" is no known word of a tag order, so the tag itself is held. As a question it does not matter: the bare "push"
    // needs none (TAG-GUARD-EASE-1), and the tag uses the word, so it still sends no two things.
    expect((await chat(says(ASKED), owner('push tag v0.35.0 from main')).push(TAG)).decision).toBe('deny');
    places.push(['Shall I push tag v0.35.0 from main?', 'push']);
    for (const [list, main] of [[things, goesOn], [places, { decision: 'deny', reason: expect.stringContaining('let a tag through') }]] as const) {
      for (const [question, answer] of list) {
        const c = chat(says(question), owner(answer));
        expect(await c.push(TAG), `${question} ${answer}: tag`).toMatchObject(goesOn);
        expect(await c.push(MAIN), `${question} ${answer}: main`).toMatchObject(main);
      }
    }
  });
  it('a tag "for the push of main" never keeps the word for main: that push is what the tag is for, not a step', async () => {
    const rows = [...['Tag v0.35.0 for the push of main?', 'Shall I tag v0.35.0 for the push of main?', 'Shall I tag v0.35.0 for push of main now?'].map((q) => [q, 'push']), [ASKED, 'push tag v0.35.0 for the push of main']];
    for (const [question, answer] of rows) {
      const c = chat(says(question), owner(answer));
      expect(await c.push(TAG), `${question} ${answer}: tag`).toMatchObject(goesOn);
      expect(await c.push(MAIN), `${question} ${answer}: main`).toMatchObject({ decision: 'deny', reason: expect.stringContaining('let a tag through') });
    }
  });
  it('a "push" whose use cannot be written down holds the tag, and the answer is not used up by it', async () => {
    const rows = [says('Shall I push tag v0.35.0?'), owner('push')];
    const first = chat(...rows);
    expect(await first.push(TAG)).toMatchObject(goesOn);
    const marks = path.join(first.dir, 'owner-said-spent');
    const mark = fs.readdirSync(marks).filter((f) => fs.readFileSync(path.join(marks, f), 'utf8').includes('"spentBy": "tag"'));
    expect(mark).toHaveLength(1);
    // The same rows in a new chat, where a folder stands in the way of that one file.
    const c = chat(...rows);
    const inTheWay = path.join(c.dir, 'owner-said-spent', mark[0]);
    fs.mkdirSync(inTheWay, { recursive: true });
    expect((await c.push(TAG)).decision).toBe('deny');
    fs.rmdirSync(inTheWay);
    expect(await c.push(TAG)).toMatchObject(goesOn);
  });
  it('a yes for one target never covers another', async () => {
    const pairs: [string, string][] = [['Push batch/ to prove main?', MAIN], ['Did you mean push of main?', BATCH], ['Did you mean push of main?', TAG], [ASKED, MAIN], ['Push main and tag v0.35.0?', MAIN], ['Did you mean push of batch/other?', BATCH], ['Should I push feature/x to main?', MAIN]];
    for (const [question, command] of pairs) expect((await chat(says(question), owner('yes')).push(command)).decision, `${question} ${command}`).toBe('deny');
  });
  it('a question that names another source than main holds; the main branch by name counts', async () => {
    const other = ['Should I push foo/batch/x to main?', 'Should I push the release branch to main?', 'Push the release to main?', 'Should I push it to main?', 'Push this branch to main?', 'Push the new branch to main?', 'Push the commit to main?', 'Create a branch and push to main?', 'Skal jeg pushe grenen til main?'];
    for (const question of other) expect((await chat(says(question), owner('yes')).push(MAIN)).decision, question).toBe('deny');
    for (const question of ['Should I push the release branch to batch/?', 'Push it to batch/2026-12-26-1?']) expect((await chat(says(question), owner('yes')).push(BATCH)).decision, question).toBe('deny');
    for (const question of ['Did you mean push of the main branch?', 'Push commit abc1234 to main?', 'Skal jeg pushe main til github?']) expect(await chat(says(question), owner('yes')).push(MAIN), question).toMatchObject(goesOn);
  });
  it('the question the held line gives counts for every target', async () => {
    const form = /"(Did you mean [^"]*)"/.exec(ND.PUSH_ASK)?.[1] ?? '';
    for (const [name, command] of [['main', MAIN], ['batch/2026-12-26-1', BATCH], ['tag v0.35.0', TAG]]) {
      const question = `${form.replace(/<main[^>]*>/, name).replace('<commit>', 'abc1234')}?`;
      expect(question).toBe(`Did you mean push of ${name} at abc1234?`);
      expect(await chat(says(question), owner('yes')).push(command), question).toMatchObject(goesOn);
    }
  });
  it('another check still holds the push, and the yes is not used up by it', async () => {
    const c = chat(says('Did you mean push of main?'), owner('yes'));
    expect(await c.push(MAIN, { secret: 'A possible secret.' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('A possible secret') });
    expect(await c.push(MAIN)).toMatchObject(goesOn);
  });
});

describe('acceptance 4: a yes that answers no push question is still held', () => {
  it.each([
    ['Shall I start T-1?', 'yes'], ['The tag v0.35.0 is ready to push. Shall I start T-1?', 'yes'], ['Shall I create the tag v0.35.0?', 'yes'],
    ['Shall I push tag v0.34.0?', 'yes'], ['Push the tag v0.35.0? And start T-1?', 'yes'], ['Push the tag v0.35.0?\n\n> Start T-1?', 'yes'],
    ['Should I not push tag v0.35.0?', 'yes'], ['Push tag v0.35.0 or wait?', 'yes'], ['Should I wait to push tag v0.35.0?', 'yes'], ['Did you push tag v0.35.0?', 'yes'],
    [ASKED, 'yes, but wait for CI'], [ASKED, 'yes?'], [ASKED, 'no'], [ASKED, 'As recommended'], [ASKED, 'yes \u{1F44E}'],
  ])('%s / %s', async (question, answer) => {
    const r = await chat(says(question), owner(answer)).push(TAG);
    expect(r).toMatchObject({ decision: 'deny', rule: 'push-tag' });
    expect(r.reason).toContain('ask one short question that names what goes out');
    expect(r.reason).not.toContain('do not ask about it');
  });
  it('reads the whole question when it spans lines: a first half that is an either-or or a condition holds', async () => {
    const half = ['Should I wait for CI or\npush main?', 'Should I wait for CI, or\r\npush main?', 'If CI is green,\n\nshould I push main?', 'Only when CI is green:\nShould I push main?', 'Not before tomorrow -\nPush main?', 'Should I wait vs. push main?', '> Or wait\npush main?'];
    for (const question of half) expect((await chat(says(question), owner('yes')).push(MAIN)).decision, question).toBe('deny');
  });
  // Fix round 2 (reviewer-security#2 M1): one rule, the message ends with the question and the text before it ends a sentence.
  it.each([
    ['text after it', ['Push main? Only when CI is green.', 'Push main?\n\nOtherwise I wait for CI.', 'Push main?\n\n- or wait', 'Push main? (when CI is green)', 'Push main? \u{1F44D}', 'Push main?\n\n```\ngit push\n```']],
    ['a colon', ['Only when CI is green:\n\nPush main?', 'One of these:\r\n\r\nPush main?', '**Only when CI is green:**\n\nPush main?']],
    ['a comma', ['If CI is green,\n\nPush main?']],
    ['a semicolon', ['Wait for CI;\n\nPush main?']],
    ['a dash', ['Not before tomorrow -\n\nPush main?', 'Not before tomorrow \u2013\n\nPush main?', 'Not before tomorrow \u2014\n\nPush main?']],
    ['a list marker', ['1. Wait for CI.\n2. Push main?', '1. Push main?', '1) Push main?', 'a. Wait.\nb. Push main?', 'ii. Push main?', '**2.** Push main?', '* Push main?', '- Push main?', '- Wait for CI.\n- Push main?', '* Wait for CI.\n* Push main?', '\u2022 Push main?']],
    ['a marker of any spelling before it on its line', ['Option two. Push main?', 'Step 2a. Push main?', 'IV. Push main?', 'Wait for CI.\nOption two. Push main?', 'All green in CI! Push main?', '**The tip is abc1234.** Did you mean push of main at abc1234?']],
    ['no sentence end', ['If CI is green\n\nPush main?', '## When CI is green\n\nPush main?', '- T-1 is merged\n\nPush main?', 'If CI is green...\n\nPush main?', 'If CI is green\u2026\n\nPush main?', 'Wait for CI vs. Push main?', 'Wait for CI, f.eks. Push main?', '(If CI is green)\n\nPush main?']],
    ['a wrapped line', ['Did you mean\npush of main\nat abc1234?', 'If CI is green\nPush main?', 'Wait for CI or\r\nPush main?']],
  ])('holds a yes to a question with %s beside it in the message', async (_what, questions) => {
    const passed: string[] = [];
    for (const question of questions) if ((await chat(says(question), owner('yes')).push(MAIN)).decision !== 'deny') passed.push(question);
    expect(passed).toEqual([]);
  });
  it('a question alone, or on a line of its own after text that ends a sentence, counts', async () => {
    for (const question of ['push main?', '**Push main?**', 'Push main?\n', 'All is green.\nDid you mean push of main?', '## Status\n\n- T-1 is merged.\n\nDid you mean push of main?', 'All green in CI!\r\nPush main?', '**The tip is abc1234.**\nDid you mean push of main at abc1234?'])
      expect(await chat(says(question), owner('yes')).push(MAIN), question).toMatchObject(goesOn);
  });
  it('with an owner message that is not read yet, the held line of a tag does not say to ask', async () => {
    const r = await chat(says(ASKED), owner('hello'), { type: 'queue-operation', operation: 'enqueue', timestamp: at(1) }).push(TAG);
    expect(r).toMatchObject({ decision: 'deny', rule: 'push-tag' });
    expect(r.reason).not.toContain('ask one short question');
  });
  it('the held line says how to ask only where a yes can count', async () => {
    const asks = 'ask one short question that names what goes out';
    // PUSH-DOCS-1: a branch pushed as itself is one of them in push mode owner.
    for (const command of [TAG, MAIN, BATCH, 'git push origin feat']) {
      expect((await chat(owner('hello')).push(command, command.endsWith('feat') ? { onBase: false } : {})).reason, command).toContain(asks);
      const off = await chat(owner('hello')).push(command, { push: { chatWord: false } });
      expect(off.decision, command).toBe('deny');
      expect(off.reason, command).not.toContain(asks);
    }
    for (const [command, o] of [['git push --tags', {}], ['git push other feat', { onBase: false }], ['git push origin feat', { onBase: false, push: { mode: 'threshold' } }], [BATCH, { push: { ciProof: false, mode: 'threshold' } }], ['git push other v0.35.0', {}]] as [string, Opts][]) {
      const r = await chat(owner('hello')).push(command, o);
      expect(r.decision, command).toBe('deny');
      expect(r.reason, command).not.toContain(asks);
    }
  });
  it('a newer question, a newer owner line, a waiting message, a yes over 30 minutes old, or a question from an agent holds', async () => {
    const rows = [
      [says(ASKED), says('Shall I start T-1?', 8), owner('yes')],
      [says(ASKED, 12), owner('yes', 11), owner('hm', 5)],
      [says(ASKED), owner('yes'), { type: 'queue-operation', operation: 'enqueue', timestamp: at(1) }],
      [says(ASKED, 40), owner('yes', 31)],
      [owner('push tag v0.35.0', 31)],
      [says(ASKED, 10, { isSidechain: true }), owner('yes')],
    ];
    for (const r of rows) expect((await chat(...r).push(TAG)).decision, JSON.stringify(r)).toBe('deny');
    expect((await chat().push(TAG)).decision).toBe('deny');
    expect(await chat(says(ASKED, 40), owner('yes', 29)).push(TAG)).toMatchObject(goesOn);
  });
  it('a yes that counted but whose use cannot be recorded then holds the push, with no line that says it went out', async () => {
    for (const [question, command] of [[ASKED, TAG], ['Did you mean push of main?', MAIN], ['Did you mean push of batch/?', BATCH]]) {
      const c = chat(says(question), owner('Yes'));
      const spent = path.join(c.dir, 'owner-said-spent');
      let broken = false;
      const beforeRecord = () => {
        if (!broken) fs.writeFileSync(spent, 'a file where the folder goes');
        broken = true;
      };
      // A tag push has no later check to hook into: the folder breaks when it is asked for the third time, to record (the
      // first two read: the owner record rule and the yes itself).
      let asked = 0;
      const dataFolder = () => {
        asked += 1;
        if (asked === 3) beforeRecord();
        return c.dir;
      };
      const r = await c.push(command, command === TAG ? { dataFolder } : { beforeRecord });
      expect(broken, command).toBe(true);
      expect(r, command).toMatchObject({ decision: 'deny', rule: 'push-questions', note: '', reason: expect.stringContaining('could not be recorded') });
      fs.rmSync(spent);
      expect(await c.push(command), command).toMatchObject(goesOn);
    }
  });
  it('holds when the use cannot be recorded, and with push.chatWord off', async () => {
    const c = chat(says(ASKED), owner('Yes'));
    fs.writeFileSync(path.join(c.dir, 'owner-said-spent'), 'a file where the folder goes');
    expect((await c.push(TAG)).decision).toBe('deny');
    for (const [question, command] of [[ASKED, TAG], ['Did you mean push of main?', MAIN], ['Did you mean push of batch/?', BATCH]])
      expect((await chat(says(question), owner('Yes')).push(command, { push: { chatWord: false } })).decision, command).toBe('deny');
  });
});

// TAG-GUARD-EASE-1 (FR-224, owner 26.12): the owner wrote "Push" and the tag was held for a question first; then "Ja" was held
// for a `cd` in front. The harness's tagOnBase says the tag's commit is on the remote base (onBase: false: it is not).
describe('a tag on the remote base: the bare word "push" is enough, with no question before it', () => {
  const HELD = { decision: 'deny', rule: 'push-tag' };
  it.each(['Push', 'push!', 'ok, push now please', 'Ja, push den', 'push the tag'])('"%s" as the newest owner line lets the tag through, once, and is used by it', async (line) => {
    const c = chat(owner(line));
    expect(await c.push(TAG)).toMatchObject({ ...goesOn, note: expect.stringContaining('I pushed tag v0.35.0 (abc1234) on your chat line') });
    expect(await c.push(TAG)).toMatchObject({ ...HELD, reason: expect.stringContaining('already let one push through') });
    expect(await c.push(MAIN)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('let a tag through') });
  });
  it('the same word sends main first and then the tag, also one made after the word, and counts as long as the word does', async () => {
    const c = chat(says('T-1 is merged. 0.35.0 comes after 0.34.0.'), owner('Push', 45));
    expect(await c.push(BATCH)).toMatchObject(goesOn);
    expect(await c.push(MAIN)).toMatchObject(goesOn);
    expect(await c.push(TAG, { tagFile: { file: 'refs/tags/v0.35.0', minutesAgo: 1 } })).toMatchObject(goesOn);
    expect(await chat(owner('Push', 25 * 60)).push(TAG)).toMatchObject({ ...HELD, reason: expect.stringContaining('over 24 hours old') });
  });
  const other = { ...HELD, reason: expect.stringContaining('is about another tag or commit, or about a push of main') };
  it('holds when the question before the word is about another tag or another commit, wherever its text names it', async () => {
    const questions = ['Shall I push the tag nightly?', 'Push release/34 now?', 'The tag nightly is ready.\nShall I push it?', 'Tag 0.34.0 is made. Push the tag?', '`nightly` is ready.\n\n> Push it?',
      'Shall I push tag v0.34.0?', 'Shall I push `v0.34.0`?', 'Push tag v0.34.0 or v0.35.0?', 'Shall I push tag v0.36.0?', 'Did you mean push of tag v0.35.0 at def5678?'];
    for (const question of questions) expect(await chat(says(question), owner('push')).push(TAG), question).toMatchObject(other);
    expect(await chat(says('Shall I push it?'), owner('push')).push(TAG, { tags: null }), 'the tags cannot be read').toMatchObject(other);
  });
  it('a "push" to a question about main or batch/ only is about that push: it sends no tag, and still sends that one', async () => {
    for (const question of ['Did you mean push of main?', 'Shall I push main now that CI is green?', 'Skal jeg pushe main?', 'Did you mean push of batch/2026-12-26-1?']) {
      const c = chat(says(question), owner('push'));
      expect(await c.push(TAG), question).toMatchObject(other);
      expect(await c.push(question.includes('batch/') ? BATCH : MAIN), question).toMatchObject(goesOn);
    }
  });
  it('"push the tag" picks the tag, also after a question about main or batch/ only: it goes, and is no word for main', async () => {
    for (const question of ['Tag v0.35.0 is made. Shall I push main first?', 'Shall I push main?', 'Did you mean push of batch/2026-12-26-1?']) {
      const c = chat(says(question), owner('push the tag'));
      expect(await c.push(TAG), question).toMatchObject(goesOn);
      expect(await c.push(MAIN), question).toMatchObject({ decision: 'deny', reason: expect.stringContaining('let a tag through') });
      expect(await chat(says(question), owner('push')).push(TAG), `${question} push`).toMatchObject(other);
    }
    for (const question of ['Shall I push tag v0.34.0?', 'The tag nightly is ready. Shall I push it?', 'Did you mean push of tag v0.35.0 at def5678?'])
      expect(await chat(says(question), owner('push the tag')).push(TAG), question).toMatchObject(other);
  });
  it('an older tag beside the question does not hold when each question names this tag push and nothing else', async () => {
    for (const text of ['The last tag was v0.34.0. Shall I push tag v0.35.0?', 'Shall I push tag v0.35.0? The last one was v0.34.0.', 'nightly is out. Shall I push "v0.35.0"?'])
      expect(await chat(says(text), owner('push')).push(TAG), text).toMatchObject(goesOn);
    for (const text of ['nightly is ready. Shall I push it before v0.35.0?', 'nightly is ready. Is v0.35.0 next? Shall I push it?', 'Shall I push tag v0.35.0? Or push nightly?', 'Shall I push tag v0.35.0 or v0.34.0?'])
      expect(await chat(says(text), owner('push')).push(TAG), text).toMatchObject(other);
  });
  it('a question in quotes, a block quote or code is read like any other', async () => {
    for (const question of ['Did you mean "push main"?', 'Did you mean \u201Cpush main\u201D?', 'Shall I push "main"?', '> Shall I push main?', 'All is green.\n\n> > Push main?', '```\nPush main?\n```', '~~~\nPush main?\n~~~']) {
      const c = chat(says(question), owner('push'));
      expect(await c.push(TAG), question).toMatchObject(other);
      expect(await c.push(MAIN), question).toMatchObject(goesOn);
    }
    for (const question of ['> Shall I push tag v0.36.0?', '~~~\nnightly: push it?\n~~~', 'Did you mean "push v0.35.0 at def5678"?'])
      expect(await chat(says(question), owner('push')).push(TAG), question).toMatchObject(other);
    for (const question of ['Did you mean "push tag v0.35.0"?', '> Shall I push tag v0.35.0?', 'The log says "main is green". Shall I push?'])
      expect(await chat(says(question), owner('push')).push(TAG), question).toMatchObject(goesOn);
  });
  it('goes on when no question names something else: a status text, another subject, or this tag among the others', async () => {
    for (const text of ['The tag nightly and v0.34.0 are out.', 'main is green. Shall I push it?', 'Shall I start T-1 on main?', 'Node 22.1.0 is in use. Shall I push?', 'Shall I push the tag on main?', 'The last tag was v0.34.0.\nShall I push tag v0.35.0?'])
      expect(await chat(says(text), owner('push')).push(TAG), text).toMatchObject(goesOn);
    expect(await chat(owner('push')).push(TAG, { tags: null }), 'no question: the tags are not read').toMatchObject(goesOn);
  });
  it('holds with no push or yes in the newest owner line, or a push with a condition, a stop or another target', async () => {
    for (const line of ['hello', 'yes', 'ok', 'push when CI is green', 'do not push', 'ikke push', 'push?', 'push main', 'push the tags', 'the push failed'])
      expect((await chat(owner(line)).push(TAG)).decision, line).toBe('deny');
    expect((await chat(owner('push', 9), owner('wait')).push(TAG)).decision).toBe('deny');
    expect((await chat(owner('push'), { type: 'queue-operation', operation: 'enqueue', timestamp: at(1) }).push(TAG)).decision).toBe('deny');
    expect((await chat(owner('push')).push(TAG, { push: { chatWord: false } })).decision).toBe('deny');
  });
  it('the held line names both ways through, and only where one of them can count', async () => {
    const ways = 'It goes on the owner\'s own "push" as the newest chat line, or on a yes to a question that names the tag';
    expect((await chat(owner('hello')).push(TAG)).reason).toContain(ways);
    expect((await chat(owner('hello')).push(TAG, { push: { chatWord: false } })).reason).not.toContain(ways);
    expect((await chat(owner('hello')).push('git push other v0.35.0')).reason).not.toContain(ways);
  });
});

describe('a tag push after a cd into the project\'s main folder', () => {
  const lines: [string, object[]][] = [['push', [owner('Push')]], ['a yes', [says(ASKED), owner('Ja')]], ['an order', [owner('push tag v0.35.0')]]];
  const slashes = (dir: string) => dir.replace(/\\/g, '/');
  it.each(lines)('goes on for %s, in each way the folder is written', async (_what, rows) => {
    const forms = [(d: string) => `"${d}"`, (d: string) => `'${d}'`, (d: string) => `"${slashes(d)}/"`, (d: string) => `"${slashes(d).replace(/^([A-Za-z]):/, (_m, x) => `/${x.toLowerCase()}`)}"`];
    for (const form of forms) {
      const c = chat(...rows);
      const command = `cd ${form(c.dir)} && ${TAG}`;
      expect(await c.push(command), command).toMatchObject(goesOn);
      expect((await c.push(command)).decision, 'once').toBe('deny');
    }
  });
  it('a path without quotes counts too', async () => {
    const c = chat(owner('Push'));
    const dir = slashes(fs.realpathSync.native(c.dir));
    if (!/[^\w./:-]/.test(dir)) expect(await c.push(`cd ${dir} && ${TAG} 2>&1`)).toMatchObject(goesOn);
  });
  it.runIf(process.platform === 'win32')('an unquoted Windows path counts in PowerShell; Bash drops its backslashes, so there it does not', async () => {
    const c = chat(owner('Push'));
    const dir = fs.realpathSync.native(c.dir);
    if (/[^\w.\\:-]/.test(dir)) return;
    expect((await c.push(`cd ${dir} && ${TAG}`)).decision).toBe('deny');
    expect(await c.push(`cd ${dir} && ${TAG}`, { agent: { tool_name: 'PowerShell' } })).toMatchObject(goesOn);
  });
  it.each(lines)('holds for %s with a cd anywhere else, or anything more than that cd and the one push', async (_what, rows) => {
    const f = '--fo' + 'rce';
    const away = fs.mkdtempSync(path.join(os.tmpdir(), 'push-away-'));
    temporary.push(away);
    fs.mkdirSync(path.join(away, '.git'));
    const shapes: ((d: string) => string)[] = [
      () => `cd "${slashes(away)}" && ${TAG}`, (d) => `cd "${d}/.." && ${TAG}`, (d) => `cd "${d}/.git" && ${TAG}`, (d) => `cd "${d}/missing" && ${TAG}`, () => `cd . && ${TAG}`, () => `cd .. && ${TAG}`, () => `cd && ${TAG}`, () => `cd - && ${TAG}`, () => `cd ~ && ${TAG}`,
      () => `cd "$HOME" && ${TAG}`, () => `cd "$(pwd)" && ${TAG}`,
      (d) => `cd "${d}" ; ${TAG}`, (d) => `cd "${d}" || ${TAG}`, (d) => `cd "${d}" & ${TAG}`, (d) => `cd "${d}"\n${TAG}`, (d) => `cd "${d}" && cd .. && ${TAG}`, (d) => `cd "${d}" && git fetch && ${TAG}`, (d) => `git fetch && cd "${d}" && ${TAG}`, (d) => `X=1 cd "${d}" && ${TAG}`,
      (d) => `cd "${d}" && ${TAG} ${f}`, (d) => `cd "${d}" && git push -f origin v0.35.0`, (d) => `cd "${d}" && git push origin +v0.35.0`, (d) => `cd "${d}" && git push origin :refs/tags/v0.35.0`, (d) => `cd "${d}" && git push origin --del` + 'ete v0.35.0',
      (d) => `cd "${d}" && ${TAG} v0.34.0`, (d) => `cd "${d}" && git push origin main v0.35.0`, (d) => `cd "${d}" && git push other v0.35.0`, (d) => `cd "${d}" && ${TAG} && git push origin v0.34.0`, (d) => `cd "${d}" && git -C .. push origin v0.35.0`, (d) => `cd "${d}" && git push --tags`,
    ];
    for (const shape of shapes) {
      const c = chat(...rows);
      const command = shape(slashes(c.dir));
      expect((await c.push(command)).decision, command).toBe('deny');
      expect(await c.push(TAG), `${command}: the line is not used up`).toMatchObject(goesOn);
    }
  });
  it('a yes to a push of main or batch/ still holds behind a cd, as before', async () => {
    for (const [question, command] of [['Did you mean push of main?', MAIN], ['Did you mean push of batch/?', BATCH]]) {
      const c = chat(says(question), owner('yes'));
      expect((await c.push(`cd "${slashes(c.dir)}" && ${command}`)).decision, command).toBe('deny');
    }
  });
  it('a tag that is not on the remote base is held behind a cd and for the bare word, and so is an agent', async () => {
    for (const command of [() => TAG, (d: string) => `cd "${slashes(d)}" && ${TAG}`]) {
      const c = chat(owner('Push'));
      expect(await c.push(command(c.dir), { onBase: false })).toMatchObject({ decision: 'deny', rule: 'push-branch' });
      expect((await c.push(command(c.dir), { agent: { agent_id: 'a1', agent_type: 'track' } })).decision).toBe('deny');
    }
  });
});

// RELEASE-YES-1 (owner 26.12): the tag v0.35.1 was out on the owner's yes, and `gh release create` was still held (gh-write).
describe('a GitHub release for a tag that is on the remote: a yes in the chat is enough', () => {
  const RELEASE = 'gh release create v0.35.0 --verify-tag --title "Version 0.35.0" --notes "Small fixes."';
  const HELD = { decision: 'deny', rule: 'gh-write' };
  const NAMED = 'Shall I publish the release v0.35.0?';
  const yes = () => chat(says(NAMED), owner('Yes'));

  it('acceptance 1: a yes to a question that names the release lets it through once, and says so', async () => {
    const c = yes();
    const r = await c.push(RELEASE);
    expect(r).toMatchObject(goesOn);
    expect(r.note).toContain('I published the release v0.35.0 (abc1234) on your chat line "Yes", your answer to "Shall I publish the release v0.35.0?"');
    expect(await c.push(RELEASE)).toMatchObject({ ...HELD, reason: expect.stringContaining('already let one release through') });
  });
  it.each([
    [ASKED, 'Yes'], [NAMED, 'ja takk'], [NAMED, 'yes v0.35.0'], ['Skal jeg publisere utgivelsen v0.35.0?', 'ja'], ['Publish the v0.35.0 release on GitHub?', 'ok'],
    ['Skal jeg lage taggen **v0.35.0**, pushe den og publisere releasen?', 'ja'], ['Shall I create the release for tag v0.35.0 at abc1234?', 'yes'],
    ['The tag is out.\nShall I run `gh release create v0.35.0 --verify-tag`?', 'go ahead'],
  ])('%s / %s', async (question, answer) => {
    expect(await chat(says(question), owner(answer)).push(RELEASE)).toMatchObject(goesOn);
  });
  it.each(['publish the release v0.35.0', 'Publiser utgivelsen v0.35.0', 'ok, publish the v0.35.0 release now', 'create the release for tag v0.35.0'])('an order that names the release needs no question: %s', async (line) => {
    const c = chat(owner(line));
    expect(await c.push(RELEASE)).toMatchObject(goesOn);
    expect((await c.push(RELEASE)).decision).toBe('deny');
  });
  it('"publiser utgivelsen" counts when the text before it names this version and no other', async () => {
    expect(await chat(says('The tag v0.35.0 is on the remote.'), owner('publiser utgivelsen')).push(RELEASE)).toMatchObject(goesOn);
    for (const text of ['The tag v0.34.0 is on the remote.', 'v0.35.0 comes after v0.34.0.', 'All is green.']) expect(await chat(says(text), owner('publiser utgivelsen')).push(RELEASE), text).toMatchObject(HELD);
    expect(await chat(owner('publiser utgivelsen')).push(RELEASE)).toMatchObject(HELD);
  });
  it.each(['Yes, publish it', 'ja, publiser den', 'publish', 'ok publish it now please', 'ja, publiser v0.35.0'])('fix round 1: "%s" is a yes to the named release question, once, and to no other question', async (answer) => {
    for (const question of [NAMED, ASKED]) {
      const c = chat(says(question), owner(answer));
      expect(await c.push(RELEASE), question).toMatchObject(goesOn);
      expect(await c.push(RELEASE), question).toMatchObject(HELD);
    }
    for (const question of ['Shall I push tag v0.35.0?', 'Shall I publish the release v0.34.0?', 'Shall I publish the plugin?', 'The tag v0.35.0 is out.']) expect(await chat(says(question), owner(answer)).push(RELEASE), question).toMatchObject(HELD);
  });
  it.each(['publish it when CI is green', "don't publish it", 'publish it to npm', 'yes, publish it and push main', 'publish v0.34.0'])('fix round 1: "%s" is no yes', async (answer) => {
    expect(await chat(says(NAMED), owner(answer)).push(RELEASE)).toMatchObject(HELD);
  });
  it('fix round 1: a cd into the main folder in front changes nothing, and a relative notes file is read there', async () => {
    const slash = (d: string) => d.replace(/\\/g, '/');
    for (const quote of ['"', "'"]) {
      const c = yes();
      fs.writeFileSync(path.join(c.dir, 'notes.md'), 'Small fixes.\n');
      const command = `cd ${quote}${slash(c.dir)}${quote} && gh release create v0.35.0 --verify-tag --title "A\nb" --notes-file notes.md 2>&1`;
      const away = fs.mkdtempSync(path.join(os.tmpdir(), 'release-away-'));
      temporary.push(away);
      fs.writeFileSync(path.join(away, 'notes.md'), 'key ghp_' + 'fake'.repeat(9));
      expect(await c.push(command, { agent: { cwd: away } }), command).toMatchObject(goesOn);
      expect(await c.push(command), 'once').toMatchObject(HELD);
    }
    const c = yes();
    const at = (rest: string, sep = ' && ', dir = slash(c.dir)) => `cd "${dir}"${sep}${rest}`;
    fs.writeFileSync(path.join(c.dir, 'notes.md'), 'key ghp_' + 'fake'.repeat(9));
    const held = [at(`${RELEASE} a.zip`), at(`${RELEASE} --repo o/other`), at('gh release create v0.35.0 --verify-tag --notes-file notes.md'), at('gh release delete v0.35.0'), at('gh issue create --title x'), at(RELEASE, '; '), at(RELEASE, ' || '), at(RELEASE, '\n'), at(`${RELEASE} && ls`), at(`${RELEASE}\nls`), at(`cd .. && ${RELEASE}`), at(RELEASE, ' && ', `${slash(c.dir)}/..`), at(RELEASE, ' && ', '..'), at(RELEASE, ' && ', '$HOME')];
    for (const command of held) expect((await c.push(command)).decision, command).toBe('deny');
    expect((await c.push(at(RELEASE), { agent: { agent_id: 'a1', agent_type: 'track' } })).decision).toBe('deny');
    expect(await c.push(at(RELEASE)), 'the yes is not used up').toMatchObject(goesOn);
    expect((await chat(owner('hello')).push(RELEASE)).reason).toContain('Show the title and notes above it');
  });
  it('fix round 1: a question under the title and notes counts, in the form the held text gives', async () => {
    const shown = '**Version 0.35.0**\n\n## Fixed\n\n- `gh` works\n- One & two\n\nThat is the title and the notes.\n\nShall I publish the release v0.35.0?';
    expect(await chat(says(shown), owner('yes')).push(RELEASE)).toMatchObject(goesOn);
  });
  it('fix round 1: notes the shell would change are held with the way out named', async () => {
    for (const notes of ['"`gh` works"', '"costs $5"', '"$(cat <<\'EOF\'\nSmall fixes.\nEOF\n)"']) {
      const r = await yes().push(`gh release create v0.35.0 --verify-tag --notes ${notes}`);
      expect(r, notes).toMatchObject({ ...HELD, reason: expect.stringContaining('belongs in a file, with --notes-file') });
    }
  });
  it('one yes to "push the tag, publish a release" covers each step once', async () => {
    const c = chat(says(ASKED), owner('Yes'));
    for (const command of [TAG, RELEASE]) {
      expect(await c.push(command), command).toMatchObject(goesOn);
      expect((await c.push(command)).decision, command).toBe('deny');
    }
  });
  it('every allowed option counts, in both forms, with the notes in a file of the project', async () => {
    const lines = [
      'gh release create v0.35.0 --verify-tag', 'gh release create --verify-tag v0.35.0 --latest', 'gh release create v0.35.0 --verify-tag=true --latest=false --prerelease --draft',
      'gh release create v0.35.0 --verify-tag --repo o/r', 'gh release create v0.35.0 --verify-tag --repo=GitHub.com/O/R', 'gh release create v0.35.0 --verify-tag --repo https://github.com/o/r',
      'gh release create v0.35.0 --verify-tag --title=\'Version 0.35.0\' --notes-file notes.md 2>&1', 'gh release create v0.35.0 --verify-tag --notes "## Fixed\n\n- One & two; three | four (five)"',
    ];
    for (const command of lines) {
      const c = yes();
      fs.writeFileSync(path.join(c.dir, 'notes.md'), '## Fixed\n\n- `gh` works.\n');
      expect(await c.push(command), command).toMatchObject(goesOn);
    }
    const c = yes();
    fs.writeFileSync(path.join(c.dir, 'my notes.md'), 'Small fixes.\n');
    expect(await c.push(`gh release create v0.35.0 --verify-tag --notes-file "${path.join(c.dir, 'my notes.md').replace(/\\/g, '/')}"`)).toMatchObject(goesOn);
  });

  it('acceptance 2: another gh write is held, and the yes is not used up by it', async () => {
    const c = yes();
    for (const command of ['gh release edit v0.35.0 --draft=false', 'gh release delete v0.35.0', 'gh release upload v0.35.0 a.zip', 'gh release new v0.35.0 --verify-tag', 'gh issue create --title v0.35.0', 'gh pr merge 3', 'gh api -X POST repos/o/r/releases', 'gh workflow run release.yml'])
      expect(await c.push(command), command).toMatchObject(HELD);
    expect(await c.push(RELEASE)).toMatchObject(goesOn);
  });
  it('acceptance 2: another repo is held, by --repo, the environment, another remote or a remote that does not read', async () => {
    const plain = 'gh release create v0.35.0 --verify-tag';
    for (const repo of ['o/other', 'other/r', 'ghe.example.com/o/r', 'https://github.com/o/other', 'r', '../r']) expect(await yes().push(`${plain} --repo ${repo}`), repo).toMatchObject(HELD);
    const cases: [string, Opts][] = [
      [plain, { env: { GH_REPO: 'o/other' } }], [plain, { env: { GH_HOST: 'ghe.example.com' } }], [`${plain} --repo o/r`, { env: { GH_HOST: 'ghe.example.com' } }],
      [plain, { remotes: `${remoteRows('origin', 'https://github.com/o/r.git')}\n${remoteRows('upstream', 'https://github.com/up/r.git')}` }],
      [plain, { remoteConfig: 'remote.origin.url https://github.com/o/r.git\nremote.origin.gh-resolved up/r' }], [plain, { remoteConfig: null }],
      [plain, { remotes: 'origin\thttps://github.com/o/r.git (fetch)\norigin\thttps://github.com/o/other.git (push)' }],
      ...[null, '', 'nonsense', remoteRows('origin', '../r.git'), remoteRows('other', 'https://github.com/o/r.git')].map((remotes): [string, Opts] => [`${plain} --repo o/r`, { remotes }]),
    ];
    for (const [command, o] of cases) expect(await yes().push(command, o), `${command} ${JSON.stringify(o)}`).toMatchObject(HELD);
    // With the project's own repo named, another remote does not matter; gh-resolved "base" is this very remote.
    expect(await yes().push(`${plain} --repo o/r`, { remotes: `${remoteRows('origin', 'git@github.com:o/r.git')}\n${remoteRows('upstream', 'https://github.com/up/r.git')}` })).toMatchObject(goesOn);
    expect(await yes().push(plain, { remoteConfig: 'remote.origin.url https://github.com/o/r.git\nremote.origin.gh-resolved base' })).toMatchObject(goesOn);
  });
  it('acceptance 2: an asset file, an option outside the list, a missing --verify-tag or anything else on the line is held', async () => {
    const plain = 'gh release create v0.35.0 --verify-tag';
    const lines = [
      `${plain} dist/app.zip`, `${plain} --notes x dist/app.zip`, `gh release create dist/app.zip --verify-tag v0.35.0`, `${plain} --latest false`, 'gh release create --verify-tag',
      'gh release create v0.35.0', 'gh release create v0.35.0 --verify-tag=false', `${plain} --verify-tag`, 'gh release create v0.35.0 --title --verify-tag', `${plain} --latest=maybe`,
      ...['--target main', '--generate-notes', '--notes-from-tag', '--discussion-category x', '-n x', '-F notes.md', '-R o/r', '-d', '-t x', '--', '--title a --title b', '--notes', '--notes ""', '--repo'].map((x) => `${plain} ${x}`),
      ...['$X', '"$X"', '"$(cat x)"', '`cat x`', '"a\\"b"', "'a''b'", 'a"b"', '~/x', '{a,b}', '*'].map((x) => `${plain} --title ${x}`),
      `X=1 ${plain}`, `GH_REPO=o/other ${plain}`, `cd .. && ${plain}`, `${plain} && gh release create v0.34.0 --verify-tag`, `${plain}; ls`, `${plain}\nls`, `${plain} | cat`, `${plain} > out.txt`, `${plain} &`, `bash -c "${plain}"`, `gh -R o/other release create v0.35.0 --verify-tag`, `gh.exe release create v0.35.0 --verify-tag`,
    ];
    for (const command of lines) expect((await yes().push(command)).decision, command).toBe('deny');
  });
  it('PowerShell passes a quote inside a word on unescaped and reads curly quotes as quotes: both are held there', async () => {
    const ps = { agent: { tool_name: 'PowerShell' } };
    const plain = 'gh release create v0.35.0 --verify-tag';
    expect(await yes().push(RELEASE, ps)).toMatchObject(goesOn);
    for (const notes of ['\'a" --repo o/other "b\'', '"a \u201D --repo o/other \u201C b"', "'a \u2019 --repo o/other \u2018 b'"]) expect((await yes().push(`${plain} --notes ${notes}`, ps)).decision, notes).toBe('deny');
  });
  it('acceptance 2: a tag that is not on the remote, or cannot be read there, or is another commit than the one named, is held', async () => {
    expect(await yes().push(RELEASE, { remoteTag: null })).toMatchObject({ ...HELD, reason: expect.stringContaining('is not on the remote, or the remote could not be read') });
    const named = () => chat(says('Shall I publish the release v0.35.0 at abc1234?'), owner('yes'));
    expect(await named().push(RELEASE, { remoteTag: TIP2 })).toMatchObject(HELD);
    expect(await named().push(RELEASE)).toMatchObject(goesOn);
  });
  it('acceptance 2: notes or a title with a secret are held with the rule named and never the value', async () => {
    const secret = `ghp_${'fake'.repeat(9)}`;
    const plain = 'gh release create v0.35.0 --verify-tag';
    for (const command of [`${plain} --notes "key ${secret}"`, `${plain} --title ${secret}`, `${plain} --notes-file notes.md`, `${plain} --notes ok --notes-file=notes.md`]) {
      const c = yes();
      fs.writeFileSync(path.join(c.dir, 'notes.md'), `Fixes.\n\nkey ${secret}\n`);
      const r = await c.push(command);
      expect(r, command).toMatchObject({ ...HELD, reason: expect.stringContaining('a secret-looking value') });
      expect(r.reason).not.toContain(secret);
    }
  });
  it('acceptance 2: a notes file that cannot be read as text, or lies under a private path, is held', async () => {
    const line = (file: string) => `gh release create v0.35.0 --verify-tag --notes-file ${file}`;
    const c = yes();
    fs.mkdirSync(path.join(c.dir, 'folder'));
    fs.mkdirSync(path.join(c.dir, 'vault'));
    fs.writeFileSync(path.join(c.dir, 'vault', 'plan.md'), 'The plan.\n');
    fs.writeFileSync(path.join(c.dir, 'empty.md'), '');
    fs.writeFileSync(path.join(c.dir, 'wide.md'), Buffer.from('\ufeffnotes', 'utf16le'));
    fs.writeFileSync(path.join(c.dir, 'latin.md'), Buffer.from([0x61, 0xe5, 0x62]));
    fs.writeFileSync(path.join(c.dir, 'big.md'), 'x\n'.repeat(600_000));
    for (const file of ['missing.md', 'folder', 'empty.md', 'wide.md', 'latin.md', 'big.md', '-', '/tmp/missing-notes.md', '"~/notes.md"']) expect(await c.push(line(file)), file).toMatchObject(HELD);
    const config = { privatePaths: ['vault/'] };
    expect(await c.push(line('vault/plan.md'), { config })).toMatchObject({ ...HELD, reason: expect.stringContaining('private path') });
    expect(await c.push(line('vault/plan.md'))).toMatchObject(goesOn);
  });

  it('acceptance 3: an agent is never let through', async () => {
    for (const agent of [{ agent_id: 'a1', agent_type: 'track' }, { agent_id: 'a1', agent_type: 'reviewer' }, { agent_id: 'a1', agent_type: 'Explore' }, { agent_id: 'a1' }]) {
      const c = yes();
      expect((await c.push(RELEASE, { agent })).decision, JSON.stringify(agent)).toBe('deny');
      // Also one the agent guard leaves out, which gets the main session's rules.
      expect((await c.push(RELEASE, { agent, config: { agentGuard: { enabled: false } } })).decision, `${JSON.stringify(agent)} unguarded`).toBe('deny');
      expect(await c.push(RELEASE), 'the yes is not used up').toMatchObject(goesOn);
    }
  });

  it.each([
    ['Shall I start T-1?', 'yes'], ['Shall I publish the release v0.34.0?', 'yes'], ['Shall I publish the release v0.35.0 or v0.34.0?', 'yes'], ['Shall I publish the release?', 'yes'],
    ['Shall I push tag v0.35.0?', 'yes'], ['Shall I create the tag v0.35.0?', 'yes'], ['Shall I push the release tag v0.35.0?', 'yes'], ['Shall I create the release tag v0.35.0?', 'yes'], ['Shall I create the release branch v0.35.0?', 'yes'],
    ['Should I not publish the release v0.35.0?', 'yes'], ['Should I wait to publish the release v0.35.0?', 'yes'], ['Did you publish the release v0.35.0?', 'yes'], ['When CI is green:\nPublish the release v0.35.0?', 'yes'],
    ['Shall I publish the release v0.35.0? And start T-1?', 'yes'], ['Shall I create a draft of the release v0.35.0?', 'yes'],
    [NAMED, 'no'], [NAMED, 'yes, but wait for CI'], [NAMED, 'yes?'], [NAMED, 'As recommended'], [ASKED, 'push'], [ASKED, 'ja, push den'], [ASKED, 'yes the tag'],
    [NAMED, 'publish the release v0.34.0'], [NAMED, 'publish the release v0.35.0 when CI is green'], [NAMED, "don't publish the release"], [NAMED, 'push tag v0.35.0'], [NAMED, 'delete the release v0.35.0'], [NAMED, 'update the release v0.35.0 on github'],
  ])('holds with no yes that names this release: %s / %s', async (question, answer) => {
    expect(await chat(says(question), owner(answer)).push(RELEASE)).toMatchObject(HELD);
  });
  it('a yes to a draft makes a draft only', async () => {
    const rows = () => [says('Shall I create a draft release v0.35.0?'), owner('yes')];
    expect(await chat(...rows()).push(RELEASE)).toMatchObject(HELD);
    expect(await chat(...rows()).push(`${RELEASE} --draft=false`)).toMatchObject(HELD);
    expect(await chat(...rows()).push(`${RELEASE} --draft`)).toMatchObject({ ...goesOn, note: expect.stringContaining('I made the draft release v0.35.0') });
  });
  it('holds with a line over 30 minutes old, a newer owner line, a message that waits, push.chatWord off, or a use that cannot be recorded', async () => {
    expect(await chat(says(NAMED, 40), owner('yes', 31)).push(RELEASE)).toMatchObject({ ...HELD, reason: expect.stringContaining('over 30 minutes old') });
    expect(await chat(owner('publish the release v0.35.0', 31)).push(RELEASE)).toMatchObject(HELD);
    expect(await chat(says(NAMED), owner('yes', 7), owner('wait')).push(RELEASE)).toMatchObject(HELD);
    expect(await chat(says(NAMED), owner('yes'), { type: 'queue-operation', operation: 'enqueue', timestamp: at(1) }).push(RELEASE)).toMatchObject(HELD);
    expect(await yes().push(RELEASE, { push: { chatWord: false } })).toMatchObject(HELD);
    const c = yes();
    fs.writeFileSync(path.join(c.dir, 'owner-said-spent'), 'a file where the folder goes');
    expect(await c.push(RELEASE)).toMatchObject(HELD);
  });
  it('a use that fails to be written at the end holds the release as gh-write, with no line that says it went out', async () => {
    const c = yes();
    let asked = 0;
    // The first two reads are the owner record rule and the yes itself; the third is to record the use.
    const dataFolder = () => {
      asked += 1;
      if (asked === 3) fs.writeFileSync(path.join(c.dir, 'owner-said-spent'), 'a file where the folder goes');
      return c.dir;
    };
    expect(await c.push(RELEASE, { dataFolder })).toMatchObject({ ...HELD, note: '', reason: expect.stringContaining('could not be recorded') });
  });
  it('the held line says how to ask where a yes can count, and that question then counts', async () => {
    const r = await chat(owner('hello')).push(RELEASE);
    expect(r).toMatchObject(HELD);
    const form = /"(Shall I [^"]*)"/.exec(r.reason)?.[1] ?? '';
    expect(form).toContain('<tag>');
    expect(await chat(says(`${form.replace('<tag>', 'v0.35.0')}?`), owner('yes')).push(RELEASE)).toMatchObject(goesOn);
    for (const [command, o] of [['gh issue create --title x', {}], [`${RELEASE} app.zip`, {}], [RELEASE, { push: { chatWord: false } }], [RELEASE, { remoteTag: null }]] as [string, Opts][]) {
      const held = (await chat(owner('hello')).push(command, o)).reason;
      expect(held, command).toContain('may I post this to GitHub?');
      expect(held, command).not.toContain('Shall I publish the release');
    }
    expect((await yes().push(`${RELEASE} app.zip`)).reason).toContain('it names a file to upload');
  });
});

describe('PUSH-DOCS-2: Codex and Antigravity, where the approval event and git\'s own pre-push read the word too', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'push-yes-host-'));
  temporary.push(home);
  let folders = 0;
  const dataFolder = () => {
    const folder = path.join(home, `data-${++folders}`);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  };
  const chats: [string, (question: string, answer: string) => string][] = [
    ['Codex', (question, answer) => CX.writeSession(home, [CX.asks(question), ...CX.says(answer)])],
    ['Antigravity', (question, answer) => AG.writeTranscript(home, [AG.asks(question), AG.says(answer)])],
  ];
  const gitAt = (tip: string) => (args: string[]) => {
    if (args[0] === 'for-each-ref') return args.includes('refs/heads/') ? 'main\ntopic\nfeat' : '';
    return args.at(-1)?.endsWith('^{commit}') ? tip : null;
  };
  type Host = { transcript: string; folder: string; cfg?: { push?: object }; tip?: string; now?: number };
  const prePush = (o: Host, branch: string) =>
    PB.chatLetsPush({ cfg: {}, ...o, git: gitAt(o.tip ?? TIP), refs: [{ sha: o.tip ?? TIP, ref: `refs/heads/${branch}` }], to: 'origin' }).ok;
  const eventOf = (o: Host) => (branch: string) => PB.saidPush({ cfg: {}, ...o, command: `git push origin ${branch}`, git: gitAt(TIP), layer: 'approval' });
  /** The push guard on this chat, as both clients run it: does it let the push go? */
  const guardLets = async (o: Host, branch: string) =>
    (await chat().push(`git push origin ${branch}`, { agent: { transcript_path: o.transcript }, dataFolder: () => o.folder, onBase: false, push: o.cfg?.push })).decision === undefined;

  it.each(chats)('%s: a word that names an allowed branch also covers the push after a CI fix, and never opens the base or another branch', (_, make) => {
    const o = { transcript: make('It is ready.', 'push topic'), folder: dataFolder(), cfg: { push: { allowBranches: ['top*'] } } };
    const said = (branch: string, tip: string) => PB.saidPush({ ...o, command: `git push origin ${branch}`, git: gitAt(tip), layer: 'approval' });
    for (const tip of [TIP, TIP2]) {
      const r = said('topic', tip);
      expect([r.why, r.ok && r.commit()], tip).toEqual([undefined, true]);
      expect(prePush({ ...o, tip }, 'topic'), tip).toBe(true);
    }
    expect(said('main', TIP2)).toMatchObject({ ok: false, why: expect.stringContaining('names topic, not main') });
    // The guard's use of the word for batch/ opens none of them either: the line is about topic alone.
    for (const used of [false, true]) {
      if (used) expect(PB.proofWordCheck({ ...o }).commit()).toBe(true);
      expect(['main', 'feat', 'batch/1', 'topic'].map((b) => prePush(o, b)), `used for batch/: ${used}`).toEqual([false, false, false, true]);
    }
    // Not allowed: the word that names it still sends it once.
    const once = { ...o, folder: dataFolder(), cfg: {} };
    const send = () => PB.saidPush({ ...once, command: 'git push origin topic', git: gitAt(TIP), layer: 'approval' });
    expect(send().commit()).toBe(true);
    expect(send()).toMatchObject({ ok: false, why: expect.stringContaining('already sent this branch') });
  });

  it.each(chats.flatMap(([client, make]) => [['feat', 'topic'], ['topic', 'feat']].map((order) => [client, order.join(' then '), order, make] as const)))(
    '%s: a line that names an allowed branch and another one lets both go, %s, the allowed one as often as needed, and nothing else', async (_, _order, order, make) => {
      // Antigravity has no approval event, so there the guard and the pre-push alone read the word.
      for (const withEvent of [false, true]) {
        const o = { transcript: make('Both are ready.', 'push feat and topic'), folder: dataFolder(), cfg: { push: { allowBranches: ['topic'] } } };
        const event = eventOf(o);
        const sent = async (branch: string) => {
          if (!(await guardLets(o, branch))) return 'held by the guard';
          const r = withEvent ? event(branch) : null;
          if (r && (!r.ok || r.commit() !== true)) return `held by the event: ${r.why}`;
          return prePush(o, branch) ? 'sent' : 'held by the pre-push';
        };
        const out: string[] = [];
        for (const branch of [...order, 'topic', 'topic', 'feat', 'main']) out.push(await sent(branch));
        expect(out, `approval event: ${withEvent}`).toEqual(['sent', 'sent', 'sent', 'sent', 'held by the guard', 'held by the guard']);
        expect(event('main').ok).toBe(false);
        expect(['main', 'batch/1'].map((b) => prePush(o, b))).toEqual([false, false]);
      }
    },
  );

  it.each(chats)('%s: an allowed branch goes on a word that a tag has used, and the base does not', async (_, make) => {
    const o = { transcript: make('It is ready.', 'push'), folder: dataFolder(), cfg: { push: { allowBranches: ['topic'] } } };
    expect(await chat().push(TAG, { agent: { transcript_path: o.transcript }, dataFolder: () => o.folder })).toMatchObject(goesOn);
    for (let i = 0; i < 2; i += 1) {
      expect(eventOf(o)('topic').commit?.()).toBe(true);
      expect(prePush(o, 'topic')).toBe(true);
    }
    expect(eventOf(o)('main').ok).toBe(false);
  });

  it.each([
    ['Codex', (rows: CX.Row[]) => CX.writeSession(home, rows), CX.asks('Both are ready.'), (text: string, at: number) => CX.says(text, { at })],
    ['Antigravity', (rows: AG.Row[]) => AG.writeTranscript(home, rows), AG.asks('Both are ready.'), (text: string, at: number) => [AG.says(text, { at })]],
  ] as const)('%s: the push of an allowed branch is no use of the word for the base: a newer line still holds main, not the branch', (_, write, asked, line) => {
    const rows = [asked, ...line('push main and topic', Date.now() - 6000)];
    const newer = line('how is it going', Date.now() - 3000);
    // First sent through the approval event, or with the pre-push alone (Antigravity), or not at all: then the newer line holds it too.
    for (const first of ['event', 'pre-push', 'none']) {
      const o = { transcript: write(rows), folder: dataFolder(), cfg: { push: { allowBranches: ['*'] } } };
      if (first === 'event') expect(eventOf(o)('topic').commit?.()).toBe(true);
      if (first === 'pre-push') expect(prePush(o, 'topic')).toBe(true);
      write([...rows, ...newer]);
      expect([eventOf(o)('topic').ok, prePush(o, 'topic')], first).toEqual(first === 'none' ? [false, false] : [true, true]);
      expect(eventOf(o)('main'), first).toMatchObject({ ok: false, why: expect.stringContaining('a newer message of yours came after it') });
      expect(prePush(o, 'main'), first).toBe(false);
    }
  });

  it.each(chats)('%s: an allowed branch still needs a word: none, an old one, and approvals.ask hold it', (_, make) => {
    const goes = (transcript: string, more: object = {}, now = Date.now()) => {
      const o = { transcript, folder: dataFolder(), cfg: { push: { allowBranches: ['topic'] }, ...more }, now };
      return [eventOf(o)('topic').ok, prePush(o, 'topic')];
    };
    expect(goes(make('It is ready.', 'how is it going'))).toEqual([false, false]);
    const word = make('It is ready.', 'push');
    expect(goes(word)).toEqual([true, true]);
    expect(goes(word, {}, Date.now() + 25 * 3_600_000)).toEqual([false, false]);
    expect(goes(word, { approvals: { ask: true } })).toEqual([false, false]);
  });

  it('"push the new release" sends the base, and a branch called release once too', async () => {
    expect(await chat(owner('push the new release')).push(MAIN)).toMatchObject(goesOn);
    const c = chat(owner('push the new release'));
    const release = () => c.push('git push origin release', { onBase: false });
    expect(await release()).toMatchObject(goesOn);
    expect((await release()).decision).toBe('deny');
    expect((await c.push(MAIN)).decision).toBe('deny');
  });

  it('a branch that is neither allowed nor named is still refused by the push guard', async () => {
    for (const word of ['push', 'push topic']) expect(await chat(owner(word)).push('git push origin feat', { onBase: false, push: { allowBranches: ['topic'] } }), word).toMatchObject({ decision: 'deny', rule: 'push-branch' });
  });

  it.each(chats)('%s: PL-FINDING-573: with the CI proof off, a word that names a batch/ branch sends it once, and no other', async (_, make) => {
    const o = { transcript: make('feat is merged, should I push?', 'push batch/1'), folder: dataFolder(), cfg: { push: { ciProof: false } } };
    expect(await guardLets(o, 'batch/1')).toBe(true);
    const r = eventOf(o)('batch/1');
    expect([r.why, r.ok && r.commit()]).toEqual([undefined, true]);
    expect(['batch/1', 'batch/2', 'main', 'feat'].map((b) => prePush(o, b))).toEqual([true, false, false, false]);
    expect([await guardLets(o, 'batch/1'), eventOf(o)('batch/1').ok, eventOf(o)('batch/2').ok]).toEqual([false, false, false]);
  });

  it.each(chats)('%s: PL-FINDING-573: a "push" the guard used for batch/ sends it, also when the question names a merged branch', (_, make) => {
    const o = { transcript: make('feat is merged, should I push?', 'push'), folder: dataFolder() };
    expect(prePush(o, 'batch/1'), 'not used yet').toBe(false);
    expect(PB.proofWordCheck({ cfg: {}, ...o }).commit()).toBe(true);
    expect(['batch/1', 'main', 'topic'].map((b) => prePush(o, b))).toEqual([true, true, false]);
  });
});

describe('acceptance 5 and the failure paths: what a yes never opens', () => {
  const yes = () => chat(says(ASKED), owner('Yes'));
  it('force, delete, mirror, --all and --tags stay as they are', async () => {
    const f = '--fo' + 'rce';
    for (const command of [`${TAG} ${f}`, `git push ${f} origin v0.35.0`, 'git push -f origin v0.35.0', 'git push origin +v0.35.0', 'git push origin +refs/tags/v0.35.0', `git push ${f}-with-lease origin v0.35.0`, 'git push origin --del' + 'ete v0.35.0', 'git push origin :refs/tags/v0.35.0', 'git push -d origin v0.35.0', 'git push --mir' + 'ror origin', 'git push --all origin', 'git push --tags', 'git push --follow-tags origin v0.35.0'])
      expect((await yes().push(command)).decision, command).toBe('deny');
    for (const command of [`git push ${f} origin main`, 'git push origin +main', 'git push origin :main'])
      expect((await chat(says('Did you mean push of main?'), owner('yes')).push(command)).decision, command).toBe('deny');
  });
  it('a line with anything beside the one plain push holds', async () => {
    for (const command of [`git fetch && ${TAG}`, `${TAG} && git push origin v0.34.0`, `${TAG} v0.34.0`, 'git push origin main v0.35.0', 'git push other v0.35.0', 'git -C ../x push origin v0.35.0', 'git push -o ci.skip origin v0.35.0', 'git push origin $TAG', `bash -c "${TAG}"`])
      expect((await yes().push(command)).decision, command).toBe('deny');
    for (const command of ['git push', 'git push origin feat:main', `git commit -m x && ${MAIN}`])
      expect((await chat(says('Did you mean push of main?'), owner('yes')).push(command)).decision, command).toBe('deny');
  });
  it('a tag whose commit is not on the remote base is judged as a branch push, and an agent is denied', async () => {
    expect(await yes().push(TAG, { onBase: false })).toMatchObject({ decision: 'deny', rule: 'push-branch' });
    for (const agent of [{ agent_id: 'a1', agent_type: 'track' }, { agent_id: 'a1', agent_type: 'Explore' }, { agent_id: 'a1' }])
      expect((await yes().push(TAG, { agent })).decision, JSON.stringify(agent)).toBe('deny');
  });
});
