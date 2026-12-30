/* e2e-ok: a few cases run the real push and write guard processes and the settings CLI; the rest is in process */
// =============================================================
// ownerOverride.test.ts: one word from the owner lets the newest held step through, once (lib/ownerOverride.js).
// First what the word and the record are, in process with a temporary folder; then the real hooks and `settings set`.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { project, SCRIPTS } from '../../__tests__/redteam/project';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

const req = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const OO = req(`${LIB}/ownerOverride.js`);
const ND = req(`${LIB}/noDialog.js`);
const SV = req(`${LIB}/settingsView.js`);
const R = req(`${LIB}/settingsRegistry.js`);
const SPEND = req(`${LIB}/approval/spend.js`);

const MIN = 60_000;
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
const folder = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-override-'));
  temporary.push(d);
  return d;
};

let n = 0;
type Row = Record<string, unknown>;
const human = (text: string, at: number): Row => ({ type: 'user', origin: { kind: 'human' }, uuid: `u-${++n}`, timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } });
const reply = (at: number): Row => ({ type: 'assistant', uuid: `a-${++n}`, timestamp: new Date(at).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Running it again now.' }] } });
const write = (file: string, ...rows: Row[]) => fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));

const T0 = Date.parse('2026-12-29T12:00:00.000Z');
/** A session in its own folder, held at T0 on `gh repo create`; at(minutes) is when the hook runs. */
function session() {
  const dir = folder();
  const transcript = path.join(dir, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const call = (over: { command?: string; at?: number; rule?: string; cfg?: object; p?: object; o?: object } = {}) =>
    OO.judge(
      { tool: { name: 'Bash', input: { command: over.command ?? 'gh repo create team-test --private' } }, cwd: dir, session: 's-1', transcript, agent: {}, ...over.p },
      { cfg: over.cfg ?? {}, rule: over.rule ?? 'gh-write', folder: () => dir, env: {}, now: T0 + (over.at ?? 0) * MIN, ...over.o },
    );
  const says = (text: string, at = 1) => write(transcript, human(text, T0 + at * MIN));
  return { dir, transcript, call, says, record: OO.recordFile(dir, 's-1') as string };
}

describe('the word', () => {
  it.each(['override', 'Override', 'OVERRIDE!', ' override. ', 'override, go ahead', 'override: kjør', 'override !'])('%j opens', (text) => {
    expect(OO.saysWord(text, 'override')).toBe(true);
  });

  it.each([
    'what does override do?', 'override?', 'override, what does it do?', 'override. Did it work?', 'override is a strange word', 'override not', 'I said override', 'override do it',
    "override didn't work", "override doesn't help", 'override virker ikke', '"override"', '> override', '`override`', 'override-word', 'override.js is red', 'overrides', 'Here is the log:\noverride', '', null,
  ])('%j opens nothing', (text) => {
    expect(OO.saysWord(text, 'override')).toBe(false);
  });

  it('alone: case, spaces and end punctuation do not matter; anything more does', () => {
    for (const text of ['override', ' Override. ', 'OVERRIDE !', 'override...\n', '<ide_selection>line 3</ide_selection> override']) expect(OO.isWordAlone(text, 'override'), text).toBe(true);
    for (const text of ['override, go ahead', 'override. 1', 'override!\nvent på CI', 'override: 🙂', 'override [image]', 'override. [image]', 'override?', '', null]) expect(OO.isWordAlone(text, 'override'), String(text)).toBe(false);
    expect(OO.isWordAlone('override', null)).toBe(false);
  });

  it("an IDE's blocks before the text are left out, and a word inside one opens nothing", () => {
    const ide = '<ide_opened_file>The user opened a.ts</ide_opened_file> <ide_selection>line 3</ide_selection>';
    expect(OO.saysWord(`${ide} override`, 'override')).toBe(true);
    expect(OO.saysWord(`${ide} fix this file`, 'override')).toBe(false);
    expect(OO.saysWord('<ide_selection></ide_selection> override, x </ide_selection> fix this file', 'override')).toBe(false);
    expect(OO.saysWord('<ide_selection>override', 'override')).toBe(false);
  });

  it('other languages are compared in any case', () => {
    expect(OO.saysWord('ÅPNE.', 'åpne')).toBe(true);
    expect(OO.saysWord('STRASSE', 'straße')).toBe(true);
    expect(OO.saysWord('открой', 'Открой')).toBe(true);
  });

  it('the setting takes one word of 3 to 30 letters or digits, no everyday answer, and none for off', () => {
    const set = (v: string) => SV.parseValue(R.rowFor(OO.KEY), v);
    expect(set('åpne')).toEqual({ value: 'åpne' });
    for (const v of ['', 'none', 'off']) expect(set(v)).toEqual({ value: '' });
    for (const v of ['ab', 'two words', 'a-b-c', 'x'.repeat(31)]) expect(set(v).error, v).toMatch(/one word of 3 to 30 letters or digits/);
    for (const v of ['yes', 'Push', 'nei', 'TAKK']) expect(set(v).error, v).toMatch(/(often answer with|3 to 30)/);
    expect(OO.wordOf({})).toBe('override');
    for (const cfg of [{ approvals: { overrideWord: '' } }, { approvals: { overrideWord: 'yes' } }, { approvals: { overrideWord: 7 } }, { configError: { file: 'x' } }, null]) expect(OO.wordOf(cfg)).toBeNull();
  });
});

describe('the held step', () => {
  it('opens once with the word, and the next same call is held again', () => {
    const s = session();
    expect(s.call()).toEqual({ opened: false, word: 'override' });
    expect(s.call({ at: 0.5 }).opened).toBe(false);
    s.says('override');
    expect(s.call({ at: 2 })).toEqual({ opened: true, word: 'override' });
    expect(s.call({ at: 3 }).opened).toBe(false);
    expect(s.call({ at: 4 }).opened).toBe(false);
  });

  it('one word never opens a second step, and a word from before the hold opens nothing', () => {
    const s = session();
    s.says('override', -1);
    expect(s.call().opened).toBe(false);
    expect(s.call({ at: 1 }).opened).toBe(false);
    s.says('override', 2);
    expect(s.call({ at: 3 }).opened).toBe(true);
    expect(s.call({ command: 'gh repo delete team-test', at: 4 }).opened).toBe(false);
    expect(s.call({ command: 'gh repo delete team-test', at: 5 }).opened).toBe(false);
  });

  it('a step whose commit is not known never opens, and the word meant for it opens no older step', () => {
    const s = session();
    const push = { command: 'git -C ../other push', rule: 'push-owner', o: { state: () => null } };
    s.call();
    expect(s.call({ ...push, at: 0.5 })).toEqual({ opened: false, word: null });
    s.says('override');
    expect(s.call({ at: 2 }).opened).toBe(false);
    s.call({ ...push, at: 3 });
    s.says('override', 4);
    expect(s.call({ ...push, at: 5 })).toEqual({ opened: false, word: null });
  });

  it('a changed command, folder, tool, rule or commit, and a hold or word over 30 minutes old, stay held', () => {
    const changes = [
      { command: 'gh repo create team-test --public' }, { p: { cwd: os.tmpdir() } }, { p: { session: 's-2' } }, { p: { tool: { name: 'PowerShell', input: { command: 'gh repo create team-test --private' } } } },
      { p: { tool: { name: 'Bash', input: { command: 'gh repo create team-test --private', dangerouslyDisableSandbox: true } } } }, { rule: 'deploy' }, { o: { state: () => 'another commit' } }, { at: 31 },
    ];
    for (const change of changes) {
      const s = session();
      s.call();
      s.says('override');
      expect(s.call({ at: 2, ...change }).opened, JSON.stringify(change)).toBe(false);
    }
  });

  it('a hold for another push rule never opens a push that push-check blocks; a hold for that one does', () => {
    for (const [held, now, opened] of [['push-questions', 'push-verdict', false], ['push-verdict', 'push-verdict', true], ['push-verdict', 'push-questions', true]] as const) {
      const s = session();
      s.call({ rule: held });
      s.says('override');
      expect(s.call({ rule: now, at: 2 }).opened, `${held}, then ${now}`).toBe(opened);
    }
  });

  it('a record that is missing, broken or from another session, and a transcript that cannot be read, stay held', () => {
    const broken: ((s: ReturnType<typeof session>) => void)[] = [
      (s) => fs.rmSync(s.record),
      (s) => fs.writeFileSync(s.record, '{"id":'),
      (s) => fs.writeFileSync(s.record, JSON.stringify({ ...JSON.parse(fs.readFileSync(s.record, 'utf8')), at: 'soon' })),
      (s) => fs.writeFileSync(s.record, JSON.stringify({ ...JSON.parse(fs.readFileSync(s.record, 'utf8')), session: 's-2' })),
      (s) => fs.rmSync(s.transcript),
      (s) => fs.writeFileSync(s.transcript, 'not a transcript'),
    ];
    for (const [i, damage] of broken.entries()) {
      const s = session();
      s.call();
      s.says('override');
      damage(s);
      expect(s.call({ at: 2 }).opened, `case ${i}`).toBe(false);
    }
  });

  it('a use that cannot be recorded stays held, and so does a hold that cannot be written (the line then names no word)', () => {
    const s = session();
    s.call();
    s.says('override');
    expect(s.call({ at: 2, o: { spend: () => 'the spend record could not be written (EACCES)' } }).opened).toBe(false);
    expect(s.call({ at: 2, o: { spend: () => { throw new Error('EIO'); } } })).toEqual({ opened: false, word: null });
    const t = session();
    fs.writeFileSync(path.join(t.dir, SPEND.SPENT_DIR), 'a file where the folder should be');
    expect(t.call()).toEqual({ opened: false, word: null });
  });

  it('a subagent, a session of an agent type and one in a linked worktree can never use it; nor can time-budget', () => {
    const s = session();
    s.call();
    s.says('override');
    for (const agent of [{ id: 'a1', type: 'general-purpose' }, { id: 'a1' }, { type: 'track' }]) expect(s.call({ at: 2, p: { agent } })).toEqual({ opened: false, word: null });
    expect(s.call({ at: 2, rule: 'time-budget' })).toEqual({ opened: false, word: null });
    expect(s.call({ at: 2, cfg: { approvals: { overrideWord: '' } } })).toEqual({ opened: false, word: null });
    const git = path.join(s.dir, 'main', '.git');
    fs.mkdirSync(path.join(git, 'worktrees', 'w'), { recursive: true });
    fs.writeFileSync(path.join(git, 'worktrees', 'w', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(s.dir, '.git'), `gitdir: ${path.join(git, 'worktrees', 'w')}\n`);
    expect(s.call({ at: 2 })).toEqual({ opened: false, word: null });
  });

  it('the record holds no secret', () => {
    const s = session();
    const token = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    s.call({ command: `gh api -X POST /user/repos -H "Authorization: token ${token}"` });
    expect(fs.readFileSync(s.record, 'utf8')).toContain('gh api -X POST');
    expect(fs.readFileSync(s.record, 'utf8')).not.toContain(token);
  });
});

describe('the held line', () => {
  const line = (rule: string, word: string | null, push: object | null = null) => ND.held('ask', 'push-guard: something waits.', { cfg: {}, rule, env: {}, word, push }).reason as string;

  it('names the word, is shorter than without it, and has no "own terminal" advice', () => {
    for (const rule of ['gh-write', 'deploy', 'unread-push', 'owner-record-write', 'control-file-write', 'approval']) {
      const text = line(rule, 'override');
      expect(text, rule).toContain('If they answer "override", run this same call again: it goes through once.');
      expect(text, rule).not.toContain('own terminal');
      expect(text.length, rule).toBeLessThan(line(rule, null).length);
    }
    expect(line('time-budget', 'override')).toBe(line('time-budget', null));
  });

  it('a push names it only when the owner has asked for that push', () => {
    expect(line('push-questions', 'override', { accepted: true })).toContain('the answer "override" lets this call through once.');
    expect(line('push-questions', 'override', { accepted: true }).length).toBeLessThan(line('push-questions', null, { accepted: true }).length);
    for (const push of [null, { waitsForWord: true }, { verdict: true }]) expect(line('push-questions', 'override', push)).toBe(line('push-questions', null, push));
  });
});

/** Saves a value through the board's own route, into the queue.config.json `file`. */
async function boardSave(file: string, value: string) {
  const c = { no: (message: string) => ({ status: 400, answer: { ok: false, message } }), queueNow: () => ({ tasks: [], limits: {} }), run: () => { throw new Error('the board saves the word itself'); } };
  const before = process.env.QUEUE_CONFIG;
  process.env.QUEUE_CONFIG = file;
  try {
    return await settingRoutes({ weakenCheck: () => null, needsWeakenConfirm: () => false, clearQuick: () => {} }).setting({ key: OO.KEY, value }, c);
  } finally {
    if (before === undefined) delete process.env.QUEUE_CONFIG;
    else process.env.QUEUE_CONFIG = before;
  }
}

describe('the board', () => {
  it('saves the word and keeps the rest of the file; empty is off; a file it cannot read is left as it is', async () => {
    const file = path.join(folder(), 'queue.config.json');
    const now = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, '{ "remote": "origin" }\n');
    expect((await boardSave(file, 'sesame')).status).toBe(200);
    expect(now()).toEqual({ remote: 'origin', approvals: { overrideWord: 'sesame' } });
    expect((await boardSave(file, 'yes')).status).toBe(400);
    expect(now().approvals.overrideWord).toBe('sesame');
    expect((await boardSave(file, '')).status).toBe(200);
    expect(OO.wordOf(now())).toBeNull();
    fs.writeFileSync(file, '{ broken');
    expect((await boardSave(file, 'sesame')).status).toBe(409);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
  });
});

// ---- The real hooks -------------------------------------------------------------------------------------------------

/**
 * A project with a chat, and its guards run as Claude Code runs them, with dialogs off (the default). inside: the config and
 * the queue lie in the project, as for a user; without it the owner-first check finds no project and says nothing.
 */
function live(config: Record<string, unknown> = {}, { inside = false } = {}) {
  const p = project({ config });
  const transcript = path.join(folder(), 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const env: NodeJS.ProcessEnv = { ...p.env };
  delete env.CQ_TEST_DIALOG;
  const ownConfig = path.join(p.repo, 'queue.config.json');
  if (inside) {
    for (const k of Object.keys(env)) if (/^QUEUE_|^RAVENSEAT_OWNER/.test(k)) delete env[k];
    fs.mkdirSync(path.join(p.repo, 'scripts', '.queue'), { recursive: true });
    fs.copyFileSync(p.configFile, ownConfig);
    fs.copyFileSync(path.join(p.folder, 'queue.json'), path.join(p.repo, 'scripts', '.queue', 'queue.json'));
  }
  const hook = (script: string, tool_name: string, tool_input: object, extra: object) =>
    new Promise<{ decision?: string; reason: string; context: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(SCRIPTS, script)], { env, cwd: p.repo, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) return reject(new Error(`${script} exited with ${code}: ${out}`));
        const h = out ? JSON.parse(out).hookSpecificOutput : {};
        resolve({ decision: h.permissionDecision, reason: String(h.permissionDecisionReason ?? ''), context: String(h.additionalContext ?? '') });
      });
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-live', transcript_path: transcript, cwd: p.repo, tool_name, tool_input, ...extra }));
    });
  const bash = (command: string, extra: object = {}) => hook('hook-push-guard.mjs', 'Bash', { command }, extra);
  const file = (tool_input: object, extra: object = {}) => hook('hook-write-guard.mjs', 'Write', tool_input, extra);
  /** The owner writes, and the session answers in text first, as the owner-first check asks. */
  const says = (text: string) => write(transcript, human(text, Date.now()), reply(Date.now()));
  /** The owner writes, and the session has not answered in text: the row order at the first retry. */
  const types = (text: string) => write(transcript, human(text, Date.now()));
  const log = () => fs.readFileSync(p.env.QUEUE_TIME_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const commit = (name: string, text = 'x\n') => {
    fs.writeFileSync(path.join(p.repo, name), text);
    p.g(['add', '--', name]);
    p.g(['commit', '-q', '-m', name, '--', name]);
  };
  /** Someone else pushes to the remote, so push-check blocks the next push of main; HEAD here stays the same. */
  const remoteMoves = () => {
    const tip = p.g(['commit-tree', '-p', 'origin/main', '-m', 'from someone else', 'origin/main^{tree}']);
    p.g(['push', '-q', 'origin', `${tip}:refs/heads/main`]);
    p.g(['fetch', '-q', 'origin']);
  };
  return { p, transcript, bash, file, says, types, log, commit, remoteMoves, ownConfig };
}
const OPENED = { decision: undefined, context: expect.stringContaining('goes through, once') };
const CREATE = 'gh repo create team-test --private';
const PUSH = 'git push origin main';

describe('the word as the newest row, with no reply after it', () => {
  it('opens the held push on the first retry, once; without a hold for this call, or with more text, it opens nothing', async () => {
    const s = live({}, { inside: true });
    s.commit('one.txt');
    s.types('override');
    expect((await s.bash(PUSH)).reason).toMatch(/OWNER FIRST/); // no hold yet
    write(s.transcript, reply(Date.now()));
    expect((await s.bash(PUSH)).reason).toMatch(/^Held \(push-questions\)/);
    for (const text of ['override, men ikke før CI er grønn', 'override, but only after CI is green']) {
      s.types(text);
      expect((await s.bash(PUSH)).reason, text).toMatch(/OWNER FIRST/);
    }
    s.types(' Override! ');
    expect((await s.bash('git push origin HEAD:main')).reason).toMatch(/OWNER FIRST/); // the hold is for another call
    const config = fs.readFileSync(s.ownConfig, 'utf8');
    fs.writeFileSync(s.ownConfig, '{ broken');
    expect((await s.bash(PUSH)).reason).toMatch(/OWNER FIRST/);
    fs.writeFileSync(s.ownConfig, config);
    expect(await s.bash(PUSH)).toMatchObject(OPENED);
    expect((await s.bash(PUSH)).reason).toMatch(/OWNER FIRST/); // the hold is used up
  }, 120_000);

  it('a hold from before push-check blocked the push does not open it; the next one does, and uses up the older "push"', async () => {
    const s = live({}, { inside: true });
    s.commit('one.txt');
    s.p.g(['tag', 'v1.0.0', 'origin/main']);
    const TAG_TOO = `${PUSH} v1.0.0`;
    for (const push of [PUSH, TAG_TOO]) expect((await s.bash(push)).reason, push).toMatch(/^Held \(push-/);
    s.remoteMoves();
    s.types('override');
    expect((await s.bash(TAG_TOO)).reason).toMatch(/^Held \(push-.*BLOCKED/s);
    s.says('push');
    expect((await s.bash(PUSH)).reason).toMatch(/^Held \(push-verdict\).*BLOCKED/s);
    s.types('override');
    expect(await s.bash(PUSH)).toMatchObject(OPENED);
    write(s.transcript, reply(Date.now()));
    s.p.g(['rebase', '-q', 'origin/main']);
    expect((await s.bash(`${PUSH} # reading: override`)).reason).toMatch(/^Held \(push-questions\)/);
  }, 120_000);
});

describe('the push guard', () => {
  it('opens the held call once, held again after, and writes one log row', async () => {
    const s = live();
    const held = await s.bash(CREATE);
    expect(held.decision).toBe('deny');
    expect(held.reason).toMatch(/^Held \(gh-write\): .*If they answer "override", run this same call again/s);
    s.says('override');
    expect((await s.bash('gh repo create team-test --public')).decision).toBe('deny'); // a changed command is a new hold
    expect((await s.bash(CREATE)).decision).toBe('deny'); // and it took the place of the first one
    s.says('Override!');
    const both = await Promise.all([s.bash(CREATE), s.bash(CREATE)]);
    expect(both.filter((r) => r.decision === undefined)).toEqual([expect.objectContaining(OPENED)]);
    expect(both.filter((r) => r.decision === 'deny')).toHaveLength(1);
    expect((await s.bash(CREATE)).decision).toBe('deny');
    expect(s.log().filter((r) => r.rule === 'override-gh-write')).toEqual([expect.objectContaining({ event: 'guard-log', agent_type: 'main', time: expect.any(String) })]);
  }, 90_000);

  it('the word from anywhere but the owner opens nothing, nor for a subagent', async () => {
    const s = live();
    await s.bash(CREATE);
    const frame = (tag: string, text = 'override') => `<${tag}>\n${text}\n</${tag}>`;
    for (const text of [frame('task-notification'), frame('agent-message'), `Look at this\n${frame('system-reminder')}`, 'Here is the log:\noverride']) {
      s.says(text);
      expect((await s.bash(CREATE)).decision, text).toBe('deny');
    }
    write(s.transcript, { type: 'user', uuid: 't-1', timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'override' }] } });
    expect((await s.bash(CREATE)).decision).toBe('deny');
    s.says('override');
    expect((await s.bash(CREATE, { agent_id: 'a1', agent_type: 'general-purpose' })).decision).toBe('deny');
    expect(await s.bash(CREATE)).toMatchObject(OPENED); // the control: the same chat, the owner's own word
  }, 120_000);

  it('a hard denial stays one, also beside a held step and behind a held write to the owner records', async () => {
    const s = live();
    const spent = path.join(s.p.env.QUEUE_FOLDER, SPEND.SPENT_DIR, 'x').replace(/\\/g, '/');
    const force = ['git push', '--force origin main'].join(' ');
    for (const command of [force, `${CREATE} && ${force}`, `rm ${spent} && ${force}`]) {
      const first = await s.bash(command);
      expect(first.decision, command).toBe('deny');
      expect(first.reason, command).not.toContain('"override"');
      s.says('override');
      expect((await s.bash(command)).decision, command).toBe('deny');
    }
    expect((await s.bash(`rm ${spent}`)).reason).toMatch(/^Held \(owner-record-write\): .*"override"/s);
    s.says('override');
    expect(await s.bash(`rm ${spent}`)).toMatchObject(OPENED);
  }, 120_000);

  it('a push opens for the commit it was held at only', async () => {
    const s = live();
    const { commit } = s;
    commit('one.txt');
    expect((await s.bash(PUSH)).reason).not.toContain('"override"');
    commit('two.txt');
    s.says('override');
    expect((await s.bash(PUSH)).decision).toBe('deny');
    s.says('override');
    expect(await s.bash(PUSH)).toMatchObject(OPENED);
    expect((await s.bash(PUSH)).decision).toBe('deny');
    // A push the owner asked for, held by a finding.
    commit('config.ts', `export const id = "${['AKIA', 'QWERTYUIOPASDFGH'].join('')}";\n`);
    s.says('push');
    expect((await s.bash(PUSH)).reason).toMatch(/config\.ts:1/);
    s.says('override');
    expect(await s.bash(PUSH)).toMatchObject(OPENED);
    expect((await s.bash(`${PUSH} # reading: override`)).decision).toBe('deny');
  }, 120_000);

  it.each([
    ['-C', (repo: string) => `git -C "${repo}" push origin main`, false],
    ['a cd in front', (repo: string) => `cd "${repo}" && git push origin main`, false],
    ['git cannot read HEAD', () => 'git push origin main', true],
  ])('a push the guard cannot place stays held: %s', async (_name, line, noHead) => {
    const s = live();
    fs.writeFileSync(path.join(s.p.repo, 'one.txt'), 'x\n');
    s.p.g(['add', '--', 'one.txt']);
    s.p.g(['commit', '-q', '-m', 'one', '--', 'one.txt']);
    if (noHead) s.p.g(['symbolic-ref', 'HEAD', 'refs/heads/no-commit-yet']);
    const command = line(s.p.repo.replace(/\\/g, '/'));
    expect((await s.bash(command)).reason).toMatch(/^Held \(/);
    s.says('override');
    expect((await s.bash(command)).decision).toBe('deny');
  }, 60_000);
});

describe('the write guard', () => {
  it('opens the same write once, never another content or a subagent', async () => {
    const s = live({ approvals: { ask: true } });
    const claude = { file_path: path.join(s.p.repo, 'CLAUDE.md'), content: 'x' };
    expect((await s.file(claude)).reason).toMatch(/^Held \(.*"override"/s);
    s.says('override');
    expect((await s.file(claude, { agent_id: 'a1', agent_type: 'general-purpose' })).decision).toBe('deny');
    expect(await s.file(claude)).toMatchObject(OPENED);
    expect((await s.file(claude)).decision).toBe('deny');
    s.says('override');
    expect((await s.file({ ...claude, content: 'y' })).decision).toBe('deny');
  }, 90_000);
});

describe('settings set approvals.overrideWord', () => {
  it('is refused with any flags; changed on the board, the new word counts and the old one does not', async () => {
    const s = live();
    const before = fs.readFileSync(s.p.env.QUEUE_CONFIG, 'utf8');
    for (const flags of [[], ['--by', 'owner', '--owner-said', 'use sesame', '--i-understand']]) {
      const r = s.p.run('settings', 'set', OO.KEY, 'sesame', ...flags);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain('is changed on the board only');
    }
    // The program of an agent the user added (lib/clients/acp/own.js) is refused in the same way.
    const agent = s.p.run('settings', 'set', 'clients.goose.acp', '{"command":"goose"}', '--by', 'owner', '--i-understand');
    expect(agent.code, agent.out).toBe(1);
    expect(agent.out).toContain('clients.goose.acp is changed on the board (Settings, Other clients) or in queue.config.json by hand. Nothing was changed.');
    expect(fs.readFileSync(s.p.env.QUEUE_CONFIG, 'utf8')).toBe(before);
    expect((await boardSave(s.p.env.QUEUE_CONFIG, 'sesame')).status).toBe(200);
    expect((await s.bash(CREATE)).reason).toContain('If they answer "sesame"');
    s.says('override');
    expect((await s.bash(CREATE)).decision).toBe('deny');
    s.says('Sesame');
    expect(await s.bash(CREATE)).toMatchObject(OPENED);
  }, 120_000);
});
