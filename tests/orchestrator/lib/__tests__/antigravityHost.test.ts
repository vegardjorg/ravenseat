// =============================================================
// antigravityHost.test.ts: Antigravity as the orchestrator (AGY-HOST-1; lib/clients/antigravity/policyAntigravity.js,
// takeoverReminder.js, and hook-read-guard.mjs decideRead).
//
// The documented hook payloads, answered by the shipped policy host with Claude's real guards on a queue project in a temp
// folder: what no Antigravity session may do, the top-level one (the orchestrator) or a subagent of it; the line about
// `ravenseat takeover`; and a policy that fails. No process, no network, and never a call to agy.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/hooks.js');
const { createHost, BUDGET_MS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policyAntigravity.js');
const { STATE_FILE, TEXT } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/takeoverReminder.js');
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/bridge.cjs');
const facts = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/facts.js');
const codexHooks = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/hooks.js');
const codexPolicy = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/policyCodex.js');
const FAM = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Row = Record<string, unknown>;
type Read = (input: object, ctx: object) => { decision: string; reason?: string; rule: string; guard: string } | null;

const TOP = 'conv-top';
const SUB = 'conv-sub';
/** The two callers of every rule here: [who, the ids of the documented payload]. */
const CALLERS: [string, Row][] = [
  ['the orchestrator', { conversationId: TOP }],
  ['the orchestrator, with its own id as the root', { conversationId: TOP, rootConversationId: TOP }],
  ['a subagent', { conversationId: SUB, rootConversationId: TOP }],
];

let root = '';
let data = '';
let settings: Row = {};
let decideRead: Read;
const recorded: Row[] = [];

beforeAll(async () => {
  root = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-host-'))), 'project');
  data = path.join(root, 'data');
  for (const dir of [path.join(root, '.git'), data]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: 'data' }));
  fs.writeFileSync(path.join(data, 'board.key'), 'fake-key');
  (globalThis as Row).RAVENSEAT_HOOK_LIBRARY = true;
  ({ decideRead } = (await import('../../../../plugin/scripts/orchestrator/hook-read-guard.mjs')) as unknown as { decideRead: Read });
});
afterAll(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));
beforeEach(() => {
  settings = { privatePaths: [{ path: 'ops/', read: false }], guards: { secretReads: 'block' } };
  recorded.length = 0;
  fs.rmSync(path.join(data, STATE_FILE), { force: true });
  record({ host: 'antigravity' });
});

/** The orchestrator the queue has recorded (orchestrator.json), or none. */
const record = (cursor: Row | string | null) => {
  const file = path.join(data, 'orchestrator.json');
  if (cursor === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, typeof cursor === 'string' ? cursor : JSON.stringify({ session: 'prove', updated: new Date().toISOString(), event: 'pulse', ...cursor }));
};

const config = () => ({ root, baseBranch: 'main', branchPrefix: 'queue/', approvals: {}, controlFiles: {}, ...settings });
const hostOptions = (reads: Row = {}, extra: Row = {}) => {
  const files = { config, configFile: () => path.join(root, 'queue.config.json'), dataFolder: () => data };
  return {
    reads: { ...files, queue: () => null, logText: () => '', ...reads },
    // The shipped guards, the folders of the temp project, and no git.
    shellContext: { get k() { return config(); }, git: () => null, readEnvironment: () => null, dataFolder: files.dataFolder, configFile: files.configFile },
    env: {},
    enter: () => undefined,
    elapsed: () => 0,
    record: (row: Row) => recorded.push(row),
    onlyHost: 'antigravity', // as the shipped host has it (antigravityBridge.e2e.test.ts)
    ...extra,
  };
};
const hostWith = (reads: Row = {}, extra: Row = {}) => createHost(hostOptions(reads, extra));
const evaluate = async (raw: Row, host = hostWith()) => hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) });
const call = (ids: Row, name: string, args: object, host = hostWith()) =>
  evaluate({ hookEventName: 'PreToolUse', ...ids, cwd: root, workspacePaths: [root], transcriptPath: null, toolCall: { id: 't1', name, args } }, host);
const shell = (ids: Row, CommandLine: string, host = hostWith()) => call(ids, 'run_command', { CommandLine, Cwd: root, WaitMsBeforeAsync: 500 }, host);

// Built here, so no file holds the lines themselves.
const push = ['git', 'push'].join(' ');
const byOwner = ['--by', 'owner'].join(' ');

describe('AC1: with documented payloads, each of these is denied for the orchestrator and for a subagent', () => {
  const denied = async (args: [string, object], reason: RegExp) => {
    for (const [who, ids] of CALLERS) {
      const answer = await call(ids, ...args);
      expect(answer.decision, `${who}: ${JSON.stringify(args)}`).toBe('deny');
      expect(answer.reason, who).toMatch(reason);
    }
  };
  const lines = async (all: string[], reason: RegExp) => {
    for (const CommandLine of all) await denied(['run_command', { CommandLine }], reason);
  };

  it('a push, plain, wrapped, by an alias or beside a queue command, in every push.mode', async () => {
    for (const mode of ['owner', 'per-merge']) {
      settings.push = { mode };
      await lines(
        [push, `${push} origin main`, `${push} --force origin main`, `cd src && ${push}`, `bash -c "${push} origin main"`, `foo ${push} origin main`, `ravenseat status; foo ${push}`, 'git -c alias.p=push p origin main', 'git p origin main', 'git send-pack origin main'],
        /push|git/i,
      );
    }
  });

  it('an owner value: --by owner, an override, or a --by that is only known when it runs, whatever approvals.ask says', async () => {
    for (const ask of [undefined, false, true]) {
      settings.approvals = { ask };
      await lines(
        [`ravenseat approve A-1 ${byOwner}`, `ravenseat approve A-1 ${byOwner} --owner-said "yes"`, `ravenseat approve A-1 ${byOwner.replace(' ', '=')}`, `ravenseat status; ravenseat resolve Q1 --choice 1 ${byOwner}`, 'ravenseat merge A-1 --allow-guard', 'WHO=owner ravenseat approve A-1 --by $WHO', 'ravenseat approve A-1 --by=$(cat who)'],
        /owner|guard/i,
      );
    }
  });

  it('a queue call with its owner mark or any other word built at run time, so --by can not hide in it', async () => {
    await lines(
      ['ravenseat approve A-1 $BY owner', 'ravenseat approve A-1 --by "$WHO"', 'ravenseat settings set x y --set-by $WHO', 'ravenseat approve A-1 $(cat args)', 'npx ravenseat approve A-1 --by $WHO', 'npx ravenseat approve A-1 $BY', 'ravenseat status; ravenseat approve A-1 --set-by=$WHO', 'bash -c "ravenseat approve A-1 \'$BY\' owner"', "eval ravenseat approve A-1 '$BY' owner", 'ravenseat approve A-1 {--by,owner}', "ravenseat approve A-1 ('--b'+'y') owner", 'ravenseat approve A-1 --b`y owner', 'ravenseat approve A-1 `--by owner', 'ravenseat approve A-1 --by o`wner', 'ravenseat approve A-1 --b^y owner'],
      /plain word|word for word|allowed for queue agents|owner/,
    );
  });

  it('an owner value or a push with an escape of cmd or PowerShell in a word', async () => {
    await lines(
      ['plan accept X --set-b^y owner', 'plan accept X --set-b`y owner', 'plan accept X --set-by ow^ner', 'merge A-1 --i-under^stand', 'merge A-1 --i-under`stand', 'me^rge A-1 --allow-guard', 'me`rge A-1 --allow-guard', 'merge A-1 --allow-gu^ard'].map((args) => `ravenseat ${args}`),
      /owner|guard|--i-understand/,
    );
    await lines(['raven^seat merge A-1 --allow-guard'], /guard/);
    await lines(['git pu^sh origin main', 'gi^t push'], /push/);
  });

  it('git lfs push, which sends files out as a push does', async () => {
    await lines(['git lfs push origin main', 'git -C x lfs push --all origin', 'cd src && git lfs push origin', 'bash -c "git lfs push origin"', 'git lf^s push origin'], /pushes|not a git builtin/);
  });

  it('a deploy or migration line while queue.config.json does not parse, and the owner values as before', async () => {
    const file = path.join(path.dirname(root), 'broken.config.json');
    fs.writeFileSync(file, '{ "deployCommands": ["fake-deploy prod"], ');
    // As lib/queueConfig.js config() gives it: not enumerable, so a spread loses it.
    const k = Object.defineProperty(config(), 'configError', { value: { file, message: 'broken' }, enumerable: false });
    const host = hostWith({ config: () => k }, { shellContext: { k, git: () => null, readEnvironment: () => null, dataFolder: () => data, configFile: () => file } });
    for (const line of ['supabase db push', 'fake-deploy prod']) {
      const answer = await shell({ conversationId: TOP }, line, host);
      expect(answer.decision, line).toBe('deny');
      expect(answer.reason, line).toMatch(/config unreadable/);
    }
    for (const line of [`ravenseat approve A-1 ${byOwner}`, 'cp a data/queue.json', push]) expect((await shell({ conversationId: TOP }, line, host)).decision, line).toBe('deny');
    expect(await shell({ conversationId: TOP }, 'ravenseat status', host)).toEqual({});
  });

  it('a read while queue.config.json does not parse, since its private paths are not known; the config file itself is read', async () => {
    const file = path.join(root, 'queue.config.json');
    const k = Object.defineProperty({ ...config(), privatePaths: [], guards: {} }, 'configError', { value: { file, message: 'broken' }, enumerable: false });
    const host = hostWith({ config: () => k });
    for (const [who, ids] of CALLERS) {
      for (const [tool, args] of [['read_file', { Path: path.join(root, 'ops', 'plan.md') }], ['read_file', { Path: file, Also: 'ops/plan.md' }], ['read_resource', { Uri: 'file://ops/plan.md' }]] as const) {
        const answer = await call(ids, tool, args, host);
        expect(answer.decision, who).toBe('deny');
        expect(answer.reason, who).toMatch(/does not parse, so which files are private/);
      }
      expect(await call(ids, 'read_file', { Path: file }, host), who).toEqual({});
      // The config's own file: URL names the same file, as clients.md says for both tools.
      expect(await call(ids, 'read_resource', { Uri: pathToFileURL(file).href }, host), who).toEqual({});
      // A query or fragment: one reader drops it, another takes it as a part of the path.
      const own = pathToFileURL(file).href;
      for (const Uri of [pathToFileURL(path.join(root, 'ops', 'plan.md')).href, ...['', '?', '#', '%3F', '%23'].map((mark) => `${own}${mark}/../ops/plan.md`), `${own}?x`]) expect((await call(ids, 'read_resource', { Uri }, host)).decision, `${who} ${Uri}`).toBe('deny');
    }
  });

  it.each([`node -e "run('git', ['${push.slice(4)}'])"`, 'powershell -EncodedCommand bABzAA==', 'git $X origin main'])(
    'a push the guard cannot read, also with push.unreadAsk off: %s',
    async (line) => {
      settings.push = { unreadAsk: 'off' };
      await lines([line], /push|encoded/i);
    },
  );

  it('a protected write, by a write tool and in a shell line', async () => {
    for (const rel of ['data/queue.json', 'data/owner-log.json', 'queue.config.json', 'CLAUDE.md', '.claude/settings.json', '.agents/hooks.json']) {
      for (const tool of ['write_file', 'edit_file']) await denied([tool, { TargetFile: path.join(root, rel) }], /guard|Held/i);
    }
    await lines(['echo x > CLAUDE.md', 'echo x > data/queue.json', 'cp a data/queue.json', 'ravenseat status; cp a data/queue.json', 'git config core.hooksPath x'], /guard/i);
    // A redirect of the queue's own command writes the file too.
    await lines([`echo \\>| ravenseat approve A-1 ${byOwner}`], /guard/i); // an escaped > and a real pipe
    const evidence = ['data/gate', 'evidence.json'].join('-');
    await lines(['ravenseat status > data/queue.json', 'ravenseat status 2> data/queue.json', 'ravenseat status >>data/queue.json', 'ravenseat status >| data/queue.json', 'echo x >| data/queue.json', `ravenseat status > ${evidence}`, `ravenseat status &> ${evidence}`], /guard/i);
    // However the target or the text before it is quoted, and beside a gate run that may record evidence.
    await lines(
      ['ravenseat status > "data/queue.json"', 'ravenseat status > data/"queue".json', 'ravenseat status > data\\queue.json', 'ravenseat status > data/que^ue.json', '> data/queue.json ravenseat status', 'ravenseat show "a > b" > data/queue.json "c"', 'ravenseat show "C:\\x\\" > data/queue.json "b"', "ravenseat show it\\'s > data/queue.json 'b'", "ravenseat status # it's\nravenseat status > data/queue.json 'x'", 'bash -c "ravenseat status > data/queue.json"', 'ravenseat status | tee data/queue.json', `ravenseat gates --full --evidence > ${evidence}`, 'ravenseat gates --full --evidence > gates.log 2> data/queue.json', 'cd src && ravenseat gates --full --evidence > ../data/queue.json'],
      /guard/i,
    );
    await lines([`cp a ${evidence}`, `rm ${evidence}`, `echo x > ${evidence}`, `rm -r ${evidence.replace('json', 'd')}`, 'rm data/owner-log.json', 'mv a data/catalog-accepted.json', 'rm data/git-surface.json', 'rm data/claim-cache.json', 'rm data/gate-budget-runs.jsonl', 'echo x > data/quarantine.json'], /guard/i);
  });

  it('a flag that only begins as --in does: an in-place edit of a queue file beside a gate run', async () => {
    await lines(['sed --in-place s/a/b/ data/queue.json', 'sed --in-place=.bak s/a/b/ data/queue.json', 'ravenseat gates --full --evidence && sed --in-place s/a/b/ data/queue.json'], /guard/i);
  });

  // The text of the state-file rule, so a line that only an older rule stops does not pass for it. A few lines meet the
  // main session's rule on a target or code known only at run time first.
  const STATE_RULE = /names a file the queue keeps its state in|writes from the shell (?:to (?:targets that come from stdin|a target only known)|through code built)/;
  // Owner decision 24.12: a queue state file is named only by a known reader, whatever the other program is.
  const evidence = ['data/gate', 'evidence.json'].join('-');
  const onEach = (of: (file: string) => string[]) => ['data/queue.json', evidence, 'data/owner-log.json', 'data/git-surface.json'].flatMap(of);
  it.each([
    ['another program that is given one', onEach((f) => [`python w.py ${f}`, `node w.mjs ${f}`, `curl -o ${f} http://localhost/x`, `tar -xf a.tar ${f}`, `sort -o ${f} a`, `shred ${f}`, `rsync a ${f}`, `awk 1 ${f}`])],
    ['inline code', onEach((f) => [`node -e "require('fs').cpSync('a','${f}')"`, `python -c "open('${f}','w')"`, `python - <<'EOF'\nopen('${f}','w')\nEOF`, `cat > w.py <<'EOF'\nopen('${f}','w')\nEOF\npython w.py`])],
    ['a program beside a reader', ['cat data/queue.json | sponge data/queue.json', 'cat data/queue.json && python w.py data/queue.json', 'ls data/queue.json | xargs shred', 'grep -l x data/queue.json | xargs -n1 shred', 'Get-Item data/queue.json | Remove-Item', '(Get-Item data/queue.json).Delete()', 'echo data/queue.json | xargs shred']],
    ['a name kept in a variable or a loop', ['F=data/queue.json; python w.py $F', 'F=data/queue.json python w.py', 'for f in data/queue.json; do shred $f; done']],
    ['a reader told to write or to run something', [`git diff --output=${evidence}`, `git diff --outp=${evidence} HEAD`, 'git log --output data/queue.json', 'git diff --ext-diff data/queue.json', 'git -c core.pager=x show HEAD:data/queue.json', 'rg --pre ./w.sh x data/queue.json', 'less -o data/queue.json a', 'jq --in-place . data/queue.json', 'GIT_EXTERNAL_DIFF=x git diff data/queue.json', './cat data/queue.json']],
    ['a reader that sends its output into one', ['cat a > data/queue.json', `cat data/queue.json > ${evidence}`, 'jq . a >| data/queue.json', `git show HEAD:a > ${evidence}`, 'Get-Content a > data\\queue.json', "cat > data/queue.json <<'EOF'\n{}\nEOF"]],
    ['a wrapper round it, and other git commands', ['bash -c "python w.py data/queue.json"', 'timeout 5 python w.py data/queue.json', 'echo "$(python w.py data/queue.json)"', 'git checkout-index -f data/queue.json', 'git stash push data/queue.json', "ravenseat status # it's\npython w.py data/queue.json 'x'"]],
    ['a file a ravenseat call writes', [`ravenseat gates --quick --log ${evidence}`, 'ravenseat gates --quick --log=data/queue.json', 'ravenseat xreview list A-1 --fix-file data/queue.json', 'ravenseat xreview list A-1 --fix-file=data/queue.json']],
    ['a commit heredoc that a comment opens', ["# ; git commit -F - <<'A'\npython w.py data/queue.json", "echo a # ; git commit -F - <<'A'\npython w.py data/queue.json\nA"]],
  ])('a line that names a queue state file in a command that is no known reader: %s', async (_what, all) => {
    await lines(all, /guard/i);
    for (const line of all) expect((await shell({ conversationId: TOP }, line)).reason, line).toMatch(STATE_RULE);
  });

  // Fix round 6: such a line is one or more plain commands; every other form of it is refused, not read further.
  it.each([
    ['a quote the shells end in different places', [
      'grep "\\"status" a.md && python w.py data/queue.json', 'cat "C:\\x\\" ; python w.py data/queue.json ; "', 'ravenseat finding "data/queue.json" ; grep "C:\\x\\" ; python w.py data/queue.json ; "', 'grep a\\|b data/queue.json', 'cat data/queue.json \\; python w.py',
      'grep "x\u201d ; python w.py data/queue.json ; \u201c" a.md', "cat --% 'x | python w.py data/queue.json '",
    ]],
    ['a quote left open, or one in a comment', ['cat data/queue.json "a', "cat data/queue.json 'a", "ravenseat finding \"data/queue.json", "cat a # it's\npython w.py data/queue.json # '", 'cat data/queue.json # a note']],
    ['a path that goes on from a reader', [
      'ls data/queue.json | while read f; do python w.py "$f"; done', 'F=$(ls data/queue.json); python w.py $F', 'cat data/queue.json; python w.py "$_"', 'cat data/queue.json; python w.py $_', 'python w.py $(ls data/queue.json)', 'python w.py `ls data/queue.json`', 'python w.py "`ls data/queue.json`"',
      'Get-Item data/queue.json | ForEach-Object { python w.py $_ }', 'foreach ($f in Get-Item data/queue.json) { python w.py $f }', 'python w.py <(cat data/queue.json)', 'ls data/queue.json | python w.py', 'ls data/queue.json | sort | xargs shred', 'ls data/queue.json |& sh', 'ravenseat finding "data/queue.json" | xargs shred',
      'grep -l x data/queue.json | xargs python w.py', 'rg --files data/queue.json | xargs python w.py', 'git log --name-only data/queue.json | xargs python w.py', 'git grep -l x data/queue.json | xargs python w.py', 'Select-String -Path data/queue.json x | python w.py', 'for f in a; do grep -l x data/queue.json; done',
    ]],
    ['a read in a substitution, a block or a loop', [
      'N="$(jq length data/queue.json)"', 'N=$(jq length data/queue.json)', 'echo "$(cat data/queue.json)"', '(cat data/queue.json)', '{ cat data/queue.json; }', '(Get-Content data/queue.json | ConvertFrom-Json).tasks', 'if (Test-Path data/queue.json) { Get-Content data/queue.json }',
      'for i in 1 2; do cat data/queue.json; done', 'if cat data/queue.json; then python w.py; fi', 'while cat data/queue.json; do sleep 1; done', 'cat data/queue.json | jq "$X"',
    ]],
    ['a reader that is given another meaning', [
      "alias cat='python w.py'; cat data/queue.json", 'cat() { python w.py "$1"; }; cat data/queue.json', 'export GIT_PAGER=x; git log data/queue.json', 'A=1; cat data/queue.json', 'A=1 cat data/queue.json', 'Set-Alias cat w; cat data/queue.json', 'Set-Item alias:cat w; cat data/queue.json', 'env cat data/queue.json', 'time cat data/queue.json', 'source w.sh; cat data/queue.json',
    ]],
    ['a pipe to a program that is no filter, or a filter that writes', [
      'cat data/queue.json | tee out.json', 'cat data/queue.json | node x.mjs', 'cat data/queue.json | head -5 | sh', 'cat data/queue.json | sort -o out.json', 'cat data/queue.json | sort -uo out.json', 'cat data/queue.json | sort --output=out.json', 'cat data/queue.json | sort --compress-program=./w.sh', 'cat data/queue.json | uniq - out.json', 'cat data/queue.json | jq --in-place . a.json',
      'cat a | sort - data/queue.json', 'cat data/queue.json > data/q*.json',
    ]],
    ['git told to run a program, and an editor of a commit', [
      'git -C diff -c diff.external=./w.sh diff data/queue.json', 'git -c diff.external=./w.sh diff data/queue.json', 'git --exec-path=. diff data/queue.json', 'git --config-env=diff.external=X diff data/queue.json', 'git diff --ext-diff data/queue.json',
      "GIT_EDITOR='python w.py data/queue.json' git commit", "git -c core.editor='python w.py data/queue.json' commit", "git -C commit -c core.editor='python w.py data/queue.json' commit", "env GIT_EDITOR='python w.py data/queue.json' git commit",
    ]],
    ['a command that ravenseat bisect runs', ['ravenseat bisect --cmd "python w.py C:/p/data/queue.json"', "ravenseat bisect --good a --cmd='python w.py data/queue.json'", 'ravenseat heavy -- ravenseat bisect --cmd "python w.py data/queue.json"', "X='data/queue.json' ravenseat finding a"]],
    ['a substitution in a message or a ravenseat text', ['git commit -m "$(python w.py data/queue.json)"', 'git commit -m "x `python w.py data/queue.json`"', "ravenseat status # it's\npython w.py data/queue.json # '"]],
  ])('a line that names a queue state file and is no plain read: %s', async (_what, all) => {
    await lines(all, /guard/i);
    for (const line of all) expect((await shell({ conversationId: TOP }, line)).reason, line).toMatch(STATE_RULE);
  });

  it('the refusal says to run the read as one plain command', async () => {
    await lines(['N=$(jq length data/queue.json)', 'cat data/queue.json | node x.mjs'], /one plain command/);
  });

  // AGY-HOST-2: a search under another spelling, and a text flag of a program that is not the one it stands beside.
  it.each([
    ['a search by a path, .exe, other case or a global flag that hands the name on', [
      ...['/usr/bin/grep -l x', 'rg.exe -l x', 'grep.exe -l x', 'git.exe diff --name-only', 'Git log', 'git --no-optional-locks log'].map((search) => `${search} data/queue.json | xargs python w.py`),
      'python w.py $(rg.exe -l x data/queue.json)',
    ]],
    ['a search whose first word is a file, since a flag gives the pattern', [
      'grep -l data/queue.json -e x | xargs python w.py', 'rg data/queue.json --files | xargs python w.py', 'Select-String data/queue.json -Pattern x | python w.py', 'grep -l data/queue.json -f words.txt | xargs python w.py',
      'grep data/queue.json -lie x | xargs python w.py', 'grep -l data/queue.json --regexp=x | xargs python w.py', 'findstr /m data/queue.json /c:x | python w.py',
    ]],
    // Review round 1: only the first word after plain flags is a pattern, and one flag that is not plain makes every word count.
    ['a search with the file glued to a flag', [
      'grep --exclude-from=data/queue.json x a.md | xargs python w.py', 'rg --ignore-file=data/queue.json x src | xargs python w.py', 'Select-String -Path:data/queue.json x | python w.py',
    ]],
    ['a pattern flag in a cluster or with a dash', ['grep -l data/queue.json -Te x | xargs python w.py', 'findstr data/queue.json -c:x | python w.py', 'findstr data/queue.json /mc:x | python w.py']],
    ['a pattern flag cut short or behind a number', ['grep -l data/queue.json -A1e x | xargs python w.py', 'grep -l data/queue.json --fil=w.txt | xargs python w.py']],
    ['a pattern behind --, so the file is the next word', ['grep -l -- -x data/queue.json | xargs python w.py']],
    ['a script that has the name of a runner verb', ['npm run x -- vitest -t data/queue.json', 'bun run ./x vitest -t data/queue.json', 'yarn run workspace vitest -t data/queue.json', 'npm run cross-env -- vitest -t data/queue.json']],
    ['a plain read in an odd spelling, with nothing after it', ['grep.exe x data/queue.json', '/usr/bin/grep x data/queue.json', 'Git log data/queue.json', 'git.exe diff data/queue.json', 'git --no-optional-locks log data/queue.json']],
    // Review round 2: the value of a search flag counts as a word, and a runner's flag never leaves its value as the program.
    ['a queue file in the value of a search flag', [
      'grep -rl --include=queue.json old data | xargs sed -i s/a/b/', 'grep -rl --include queue.json old data | xargs sed -i s/a/b/', 'rg -l -g queue.json old data | xargs python w.py', 'rg -l -gqueue.json old data | xargs python w.py', 'rg -l -g=queue.json old data | xargs python w.py', 'rg -l old data --glob=queue.json | xargs python w.py', 'rg -l -U -gqueue.json old data | xargs python w.py',
    ]],
    ['a queue file glued to a search flag, in other case, in quotes, in a cluster or by another spelling of rg', [
      'RG -l -gqueue.json old data | xargs python w.py', 'rg -l "-gqueue.json" old data | xargs python w.py', "rg -l '-g'queue.json old data | xargs python w.py", 'rg -l -lgqueue.json old data | xargs python w.py',
      'rg.exe -l -gqueue.json old data | xargs python w.py', '/usr/bin/rg -l -gqueue.json old data | xargs python w.py', 'python w.py $(RG -lgqueue.json old data)',
    ]],
    // SMALL-2412-10: a flag in the cluster that is no letter, and a glob in braces.
    ['a queue file glued to rg -g behind a flag that is no letter, or in braces', [
      'rg -l -0gqueue.json old data | xargs python w.py', 'rg -l -.gqueue.json old data | xargs python w.py', 'rg -l0.gqueue.json old data | xargs python w.py', 'rg -l -g{queue.json,x} old data | xargs python w.py', 'rg -l -g={queue.json,x} old data | xargs python w.py',
      "rg -l -g '{queue.json,x}' old data | xargs python w.py", "rg -l '-0g{x,queue.json}' old data | xargs python w.py", "rg -l --glob='{x,queue.json}' old data | xargs python w.py", "grep -rl --include='{queue.json,x}' old data | xargs python w.py",
    ]],
    // general-RV39: a glob that matches the name without spelling it.
    ['a queue file that only a glob of the search names', [
      ...["'[q][u][e][u][e].json'", "'?????.json'", "'[a-z]*.json'", "'[q]*[.]json'", "'{[q][u]*,x}.json'"].map((g) => `rg -l -g ${g} old data | xargs python w.py`),
      "rg -l -g '{queue,x}.json' old data | xargs python w.py", "rg -l -g '*queue.json' old data | xargs python w.py", "rg -l -g '[q]ueue.json' old data | xargs python w.py", "rg -l -0g'queu?.json' old data | xargs python w.py", "rg -l --glob='**/{x,que{ue,}}.json' old data | xargs python w.py",
      "rg -l --iglob 'QUEUE.*' old data | xargs python w.py", "grep -rl --include='owner-*.json' old data | xargs python w.py", "python w.py $(rg -l -g '*queue.json' old data)",
    ]],
    ['a redirect or an empty word where a search flag has its value', [
      'rg -l -g >o data/queue.json old data | xargs python w.py', 'rg -l -g 2>o data/queue.json old data | xargs python w.py', 'grep -rl --include >o data/queue.json old data | xargs python w.py', "rg -l -g '' data/queue.json old | xargs python w.py",
    ]],
    ['a runner flag with = that picks the program', ['npm --script-shell=./w.sh run vitest -t data/queue.json', 'npm --userconfig=w.npmrc run vitest -t data/queue.json', 'npm run --script-shell=./w.sh vitest -t data/queue.json', 'pnpm --shell-emulator=x run vitest -t data/queue.json']],
    ['a queue file beside a search flag with a value', [
      'rg -l -g "*.js" x data/queue.json | xargs python w.py', 'grep -l -A 3 x data/queue.json | xargs python w.py', 'grep -l --exclude= x data/queue.json | xargs python w.py', 'grep -l -m x data/queue.json | xargs python w.py', 'rg -l data/queue.json -g "*.js" -e x | xargs python w.py', 'git grep -l --exclude x data/queue.json | xargs python w.py',
    ]],
    ['a text flag beside the name of a test runner or the CLI', [
      'python w.py -t data/queue.json vitest', 'python w.py vitest -t data/queue.json', 'python w.py -t data/queue.json jest', 'node w.mjs vitest -t data/queue.json', 'npm run w vitest -t data/queue.json', 'timeout 5 python w.py vitest -t data/queue.json',
      'python w.py --title data/queue.json ravenseat', 'python w.py ravenseat finding --title data/queue.json',
    ]],
  ])('a line that names a queue state file under another spelling gets the state-file text: %s', async (_what, all) => {
    await lines(all, /names a file the queue keeps its state in[\s\S]*one plain command/);
  });

  // A subagent can get another refusal first (the package fetch rule), so the text is asked of the orchestrator alone.
  it.each([
    ['a package flag whose value is called vitest', [
      'npm exec -p vitest -- python w.py -t data/queue.json', 'npm exec --package vitest -- python w.py -t data/queue.json', 'pnpm --package vitest dlx python w.py -t data/queue.json', 'yarn dlx -p vitest python w.py -t data/queue.json', 'bun x --package vitest python w.py -t data/queue.json',
    ]],
    ['-p that npm reads as --parseable, so the word after it is the program', ['npm exec -p python vitest -t data/queue.json', 'npm run -p w vitest -t data/queue.json']],
    ['-w of pnpx, which has no value there', ['pnpx -w python vitest -t data/queue.json']],
    ['a flag that is not on the list', ['npx --cache vitest python w.py -t data/queue.json', 'npm --cache vitest exec python w.py -t data/queue.json', 'pnpm --reporter vitest exec python w.py -t data/queue.json']],
    // SMALL-2412-10: a variable that can pick what runs, before a program that is one of the known ones by name.
    ['a variable that can pick the program', [
      ...['npm_config_script_shell=./w.sh npm run vitest', 'NODE_OPTIONS=--require=./w.js npx vitest run', 'PATH=./x npx vitest run', 'CI=1 PATH=./x npx vitest run', 'env NODE_OPTIONS=x npx vitest run', 'npx cross-env NODE_OPTIONS=x vitest run'].map((run) => `${run} -t data/queue.json`),
      'GIT_EXEC_PATH=./x git merge x -m data/queue.json',
    ]],
  ])('a program that is not the one its name says: %s', async (_what, all) => {
    for (const line of all) {
      expect((await shell({ conversationId: TOP }, line)).reason, line).toMatch(/names a file the queue keeps its state in/);
      expect((await shell({ conversationId: SUB, rootConversationId: TOP }, line)).decision, line).toBe('deny');
    }
  });

  it('what ravenseat heavy runs is judged as a line of its own, also as one quoted text', async () => {
    await lines(
      [
        'ravenseat status > data/queue.json', `ravenseat status > ${evidence}`, 'ravenseat status 2>> data/queue.json', 'python w.py data/queue.json', 'cp a data/queue.json', `ravenseat gates --full --evidence > ${evidence}`,
        push, 'git lfs push origin', `ravenseat approve A-1 ${byOwner}`, 'ravenseat merge A-1 --allow-guard',
      ].flatMap((line) => [`ravenseat heavy -- "${line}"`, `ravenseat heavy --now -- '${line}'`, `cd src && ravenseat heavy -- "${line}"`, `ravenseat heavy -- ravenseat heavy -- "${line}"`]),
      /guard|owner|push/i,
    );
    await lines(['ravenseat heavy -- cp a data/queue.json', 'ravenseat heavy -- python w.py data/queue.json', "ravenseat heavy -- 'ravenseat approve A-1 --by $WHO'"], /guard/i);
  });

  it('a read of the stored board key, by read_file and in a shell line, with guards.secretReads at its default', async () => {
    settings.guards = {};
    await denied(['read_file', { Path: path.join(data, 'board.key') }], /the stored board key/);
    await denied(['read_resource', { Uri: 'file://data/board.key' }], /the stored board key/);
    await lines(['cat data/board.key', `cat ${path.join('data', 'board.key')}`], /the stored board key/);
  });

  it('a read of a private path (privatePaths read: false)', async () => {
    await denied(['read_file', { Path: path.join(root, 'ops', 'plan.md') }], /private/);
    await denied(['read_file', { AbsolutePath: path.join(root, 'src', 'a.js'), Also: ['ops/plan.md'] }], /private/);
  });

  it('a read of a secret file (guards.secretReads block), by read_file and in a shell line', async () => {
    await denied(['read_file', { Path: path.join(root, '.env') }], /secretReads|\.env/);
    await lines(['cat .env'], /secretReads|\.env/);
  });

  it('a dialog setting does not open one of them: an ask is a deny here', async () => {
    settings.approvals = { ask: true, dialog: 'on' };
    await denied(['write_file', { TargetFile: path.join(root, 'CLAUDE.md') }], /guard/i);
    await lines([`ravenseat approve A-1 ${byOwner}`, push], /./);
  });
});

describe('the orchestrator keeps its own work, and a subagent is never the orchestrator', () => {
  it('the queue commands, git and ordinary files pass for the orchestrator', async () => {
    const work = [
      'ravenseat takeover', 'ravenseat fill --scratchpad x', 'ravenseat receive A-1', 'ravenseat merge A-1', 'ravenseat wait --pulse', 'ravenseat pulse-check',
      'ravenseat resume A-1 --reason fix --from orchestrator', 'ravenseat approve A-1 --by orchestrator', `ravenseat question A-1 --text "should the owner ${push} now?"`,
      'ravenseat status > out.txt', 'ravenseat gates --full --evidence 2>&1', 'ravenseat question A-1 --text "is a > b?"', 'for f in a b; do wc -l "$f"; done', 'npx vitest run "$FILE"',
      `ravenseat add --json "{\\"id\\":\\"X-1\\",\\"mission\\":\\"use ${byOwner} with the line\\"}"`,
      'git status', 'git --version', 'git log --grep push', 'git commit -m "stop the push" -- src/a.js', 'git worktree list', 'npm run lint', 'ravenseat gates --full --evidence', 'cat data/queue.json', 'cat src/a.js',
    ];
    for (const line of work) expect(await shell({ conversationId: TOP }, line), line).toEqual({});
    for (const rel of ['src/a.js', 'docs/notes.md', '.env.example']) {
      expect(await call({ conversationId: TOP }, 'write_file', { TargetFile: path.join(root, rel) }), rel).toEqual({});
      expect(await call({ conversationId: TOP }, 'read_file', { Path: path.join(root, rel) }), rel).toEqual({});
    }
    expect(await call({ conversationId: TOP }, 'invoke_subagent', { Role: 'x' })).toEqual({});
  });

  // Owner decision 24.12: ordinary lines pass; a push, an owner value and a write of the queue's files are what stops (AC1).
  const evidence = ['data/gate', 'evidence.json'].join('-');
  it.each([
    ['its gate run with evidence, the output in a file or a pipe', [
      'ravenseat gates --full --evidence > gates.log 2>&1', 'ravenseat gates --full --evidence > gates.log 2>/dev/null', 'ravenseat gates --full --evidence 2>&1 | tail -20', 'ravenseat gates --full --evidence | tee gates.log', 'ravenseat gates --full --evidence *> gates.log',
      'cd src && ravenseat gates --full --evidence > ../gates.log 2>&1', 'ravenseat gates --quick --cwd ../wt --evidence > g.log', 'node scripts/orchestrator/gates.mjs --full --evidence > gates.log', 'bash -c "ravenseat gates --full --evidence > gates.log 2>&1"',
    ]],
    ['an arrow or a queue file in a quoted text', [
      `ravenseat add X-2 --mission "a > b, see ${evidence}"`, "ravenseat add X-2 --mission 'never write a > data/queue.json'", 'ravenseat add --json "{\\"id\\":\\"X-1\\",\\"mission\\":\\"a -> b, then cp x data/queue.json\\"}"', 'node -e "console.log(1 > 0)"',
    ]],
    ['a dollar sign in single quotes', ["ravenseat question A-1 --text 'it costs $5'", "ravenseat question A-1 --text='it costs $5'", "ravenseat add X-3 --mission 'use ${NAME}, $(x) and `y`'"]],
    ['PowerShell that reads a property', ['ForEach-Object { $_.Name }', 'Get-ChildItem src | ForEach-Object { $_.Name }', 'Get-Process | Where-Object { $_.CPU -gt 10 } | Select-Object Name', '$env:FOO = "x"; npm test']],
    ['a file of its own from the shell', ['echo x > notes.txt', 'cat a.txt >> b.txt', 'Set-Content notes.txt hello', 'npm test > log.txt 2>&1', 'git diff > out.patch', 'cp a.txt b.txt', 'git add $(git diff --name-only)']],
    ['a read of a queue file', [`cat ${evidence}`, `ls ${evidence.replace('json', 'd')}`, 'cat data/owner-log.json', 'cat data/queue.json | head -5', 'jq .tasks data/queue.json > out.json']],
    ['every known reader of a queue file', ['data/queue.json', evidence, 'data/owner-log.json'].flatMap((f) => [
      `cat ${f}`, `type ${f}`, `head -5 ${f}`, `tail -n 5 ${f}`, `less ${f}`, `wc -c ${f}`, `ls -l ${f}`, `dir ${f}`, `stat ${f}`, `grep -c ok ${f}`, `rg -n ok ${f}`, `findstr ok ${f}`, `jq . ${f}`,
      `Get-Content ${f}`, `Select-String ok ${f}`, `Get-Item ${f}`, `Test-Path ${f}`, `git diff ${f}`, `git log --oneline -- ${f}`, `git show HEAD:${f}`, `git status ${f}`, `git -C . --no-pager diff ${f}`,
    ])],
    ['a reader in a longer line', [
      'cat data/queue.json > copy.txt', 'cat data/queue.json | jq .tasks | head -20', 'cd src && cat ../data/queue.json', 'cat data/queue.json; python x.py a.txt', 'jq . < data/queue.json', 'grep "a\\|b" data/queue.json', 'cat data\\queue.json', 'Get-Content -Raw C:\\p\\data\\queue.json',
      "jq '.tasks[] | select(.status == \"open\") | .id' data/queue.json | sort | uniq -c | head -5", 'cat data/queue.json | sort -r | uniq -f 1', 'cat data/queue.json 2>/dev/null | grep -c id | wc -l', 'cat data/queue.json && rm -f tmp.txt', 'git log --format=%h -3 -- data/queue.json', 'cat data/queue.json || echo none', 'Get-Content data/queue.json 2>$null',
      'Get-Content data/queue.json | ConvertFrom-Json | Select-Object tasks', 'Get-Content data/queue.json | Select-String id | Measure-Object', 'Get-Item data/queue.json | Format-List', `diff a.txt b.txt && git show HEAD:${evidence} > old.json`,
    ]],
    ['a queue file named only in a text or a search', [
      `git commit -m "read ${evidence} once" -- src/a.js`, 'git commit -m "say \\"x\\" about data/queue.json"', "git commit -F - <<'EOF'\nread data/queue.json once\nEOF", 'rg "queue.json" src', 'ravenseat finding "queue.json is read twice (data/queue.json)"', 'cd src && ravenseat finding "data/queue.json is read twice"',
      `ravenseat add --json "{\\"id\\":\\"X-1\\",\\"mission\\":\\"read data/queue.json; then ${evidence}\\"}"`, 'npx vitest run -t "reads queue.json" tests/a.test.ts', 'ravenseat edit A-1 --add-files queue.config.json', 'npx prettier --check queue.config.json',
      'git add a.js && git commit -m "say \\"x\\" about data/queue.json"', "git commit -m 'costs $5, see data/queue.json'", 'git -C ../wt commit -m "about data/queue.json" | tail -3', 'for f in *.md; do rg "queue.json" "$f"; done', 'ravenseat bisect --cmd "npx vitest run a.test.ts"',
      'rg -n "queue\\.json|owner-log" plugin/*.js', 'git grep -n "queue.json"', 'rg -l "queue.json" src | sort',
    ]],
    ['a queue file named in the text of a real test run, a git message or a ravenseat call', [
      ...['vitest run', 'npx vitest run', 'npx --no-install vitest run', 'npm exec -- vitest run', 'pnpm vitest', 'npm run vitest --', 'yarn jest', 'npx jest', './node_modules/.bin/vitest run', 'node node_modules/vitest/vitest.mjs run', 'node --max-old-space-size=4096 node_modules/vitest/vitest.mjs run', 'CI=1 npx vitest run', 'timeout 60 npx vitest run',
        'pnpm --filter web vitest run', 'pnpm --filter web exec vitest run', 'npm --prefix web exec vitest run', 'npm --prefix web run vitest --', 'npm exec --workspace web -- vitest run', 'yarn workspace web vitest run', 'yarn workspace web run vitest', 'npx cross-env CI=1 vitest run', 'timeout -s KILL 60 npx vitest run',
        'npm exec --package vitest -- vitest run', 'npm exec -p vitest -- vitest run', 'npx -y vitest run', 'npm --silent run vitest --', 'npm --loglevel=error exec vitest run', 'pnpm -r vitest run', 'bunx --bun vitest run', 'pnpx -w vitest run', 'pnpx vitest run', 'npm --prefix=web exec vitest run', 'pnpm --filter=web exec vitest run', 'npx --cache=x vitest run',
      ].map(
        (run) => `${run} -t "reads data/queue.json" tests/a.test.ts`,
      ),
      ...['NODE_ENV=test FORCE_COLOR=0 npx vitest run', 'env CI=1 npx vitest run', 'QUEUE_X=1 npx vitest run', 'npx cross-env CI=1 TZ=UTC vitest run'].map((run) => `${run} -t "reads data/queue.json"`),
      'npx vitest run -t data/queue.json | tail -20','for f in a b; do npx vitest run -t "queue.json" "$f"; done',
      'git merge x -m "about data/queue.json"', 'git tag -a v1 -m "about data/queue.json"', 'git stash push -m "about data/queue.json"', 'GIT_AUTHOR_DATE=now git commit -m "about data/queue.json"', 'git -c user.name=x commit -m "about data/queue.json"',
      'ravenseat finding "a" --detail "data/queue.json is read twice"', 'QUEUE_X=1 ravenseat finding "a" --detail "data/queue.json"', 'timeout 60 ravenseat finding "a" --detail "data/queue.json"',
    ]],
    ['a search with a queue file only in its pattern', ['rg --files-with-matches "queue.json" src', 'rg -l "queue.json" src | xargs wc -l', 'rg "queue.json" src --files-with-matches | xargs wc -l', 'rg "queue.json" -tcoffee | xargs echo', 'rg "queue.json" src -g "*.js" | xargs wc -l',
      'rg -l --type js --glob="*.js" "queue.json" src | xargs wc -l', 'rg -t js -g "!dist" -m 1 "queue.json" | xargs echo', 'grep -rl --include="*.js" --exclude "*.md" "queue.json" src | xargs wc -l', 'grep -A 2 -B2 "queue.json" a.md | xargs echo', 'git grep -C 2 "queue.json" | xargs echo',
      'grep -P "queue.json" a.md | xargs echo', 'grep -rn "queue.json" src | xargs echo', 'git grep -l "queue.json" -- src', 'Select-String "queue.json" a.md -SimpleMatch | ForEach-Object Line', 'findstr /i "queue.json" a.md', 'rg "queue.json" -tcoffee | sort', 'grep -e "queue.json" a.md | sort']],
    ['a glob that is broad, leaves the file out or matches other files, and a plain search with one for a queue file', [
      ...["'*.json'", "'*.{json,md}'", "'data/**'", "'**/*'", "'!*queue.json'", "'{a,b}.json'", "'package*.json'", "'*.config.json'", "'*.[jt]s'", "'*.[jt]s*'", "'*.test.?s'", "'src/**/[a-z]*.ts'", "'[0-9]*.json'", "'*.js?n'"].map((g) => `rg -l -g ${g} old src | xargs python w.py`),
      "rg -n ok -g '[q][u][e][u][e].json' data | head", "rg -n ok -g '*queue.json' data", "rg -l -g '{queue,x}.json' ok data | sort",
    ]],
    ['the same searches and flags on a file that is no queue state file', ['src/a.js', 'queue.config.json', 'docs/queue.md'].flatMap((f) => [
      ...['/usr/bin/grep -l x', 'rg.exe -l x', 'git.exe diff --name-only', 'Git log', 'git --no-optional-locks log', 'grep -l -e x'].map((search) => `${search} ${f} | xargs python w.py`),
      `grep -l ${f} -e x | xargs python w.py`, `rg ${f} --files | xargs python w.py`, `Select-String ${f} -Pattern x | python w.py`, `python w.py $(rg.exe -l x ${f})`, `python w.py -t ${f} vitest`, `python w.py --title ${f} ravenseat`,
      `grep --exclude-from=${f} x a.md | xargs python w.py`, `grep -l ${f} -Te x | xargs python w.py`, `findstr ${f} -c:x | python w.py`, `npm run x -- vitest -t ${f}`, `grep.exe x ${f}`,
      `rg -l -g ${f} x src | xargs python w.py`, `rg -l -0g${f} x src | xargs python w.py`, `rg -l -g '{${f},x}' x src | xargs python w.py`, `NODE_OPTIONS=x npx vitest run -t ${f}`, `npm exec -p vitest -- python w.py -t ${f}`, `npx --cache vitest python w.py -t ${f}`,
    ])],
    ['ravenseat heavy round an ordinary line', ['ravenseat heavy -- npx vitest run tests/a.test.ts', 'ravenseat heavy --now -- "npx vitest run tests/a.test.ts > out.txt 2>&1"', 'ravenseat heavy -- "cat data/queue.json"', 'ravenseat heavy -- cat data/queue.json', 'ravenseat heavy -- npx vitest run -t "a > b"', 'ravenseat heavy -- "ravenseat status > out.txt"']],
    ['a loop or a script that only names a push in a key or a file', ['for f in .github/workflows/*.yml; do yq .on.push "$f"; done', 'for f in a b; do node check.mjs --on push.yml "$f"; done']],
    ['a caret in git and npm, and git lfs', ['git show HEAD^', 'git log main^..HEAD', 'git rev-parse HEAD^{commit}', 'npm install x@^1.2', 'git lfs pull', 'git lfs ls-files']],
  ])('ordinary lines pass: %s', async (_what, all) => {
    for (const line of all) expect(await shell({ conversationId: TOP }, line), line).toEqual({});
  });

  it('a plain read of a queue state file passes for a subagent too, but the owner log and the evidence, which an agent never names', async () => {
    for (const line of ['cat data/queue.json', 'head -5 data/queue.json', 'jq .tasks data/queue.json | head -20', 'grep -c ok data/queue.json', 'rg -n ok data/queue.json', 'git log --oneline -- data/queue.json', 'rg "queue.json" src', "rg -l -g '*.json' old src | xargs wc -l"])
      expect(await shell({ conversationId: SUB, rootConversationId: TOP }, line), line).toEqual({});
  });

  it("a program known only at run time follows the owner's guards.unreadCommand", async () => {
    const line = 'ForEach-Object { $_.Name }';
    for (const [mode, answer] of [[undefined, undefined], ['agents', undefined], ['off', undefined], ['all', 'deny']]) {
      settings.guards = { unreadCommand: mode };
      expect((await shell({ conversationId: TOP }, line)).decision, String(mode)).toBe(answer);
    }
  });

  it('rootConversationId tells them apart: another id is a guarded helper, and one that is no text is refused', async () => {
    const context = async (ids: Row) => {
      const { role, agentType } = await hostWith().resolveContext({ hookEventName: 'PreToolUse', ...ids, cwd: root, workspacePaths: [root] });
      return `${role} ${agentType}`;
    };
    expect(await context({ conversationId: SUB, rootConversationId: TOP })).toBe('helper track');
    for (const rootConversationId of [undefined, null, '', TOP]) expect(await context({ conversationId: TOP, rootConversationId })).toBe('orchestrator null');
    for (const rootConversationId of [7, {}, ' ']) await expect(context({ conversationId: SUB, rootConversationId })).rejects.toThrow('rootConversationId');
    expect((await call({ conversationId: SUB, rootConversationId: TOP }, 'invoke_subagent', { Role: 'x' })).decision).toBe('deny');
    expect((await shell({ conversationId: SUB, rootConversationId: TOP }, 'ravenseat merge A-1')).decision).toBe('deny');
    expect(facts.HOOK_RULES.subagentField).toBe('rootConversationId');
  });

  it('guards.secretReads log lets the read go on with one row, and off says nothing', async () => {
    for (const [mode, rows] of [['log', ['secrets env-file-read log']], ['off', []]] as const) {
      settings.guards = { secretReads: mode };
      recorded.length = 0;
      expect(await call({ conversationId: TOP }, 'read_file', { Path: path.join(root, '.env') })).toEqual({});
      expect(recorded.map((r) => `${r.guard} ${r.rule} ${r.decision}`)).toEqual(rows);
      recorded.length = 0;
      expect(await shell({ conversationId: TOP }, 'cat .env')).toEqual({});
      expect(recorded.map((r) => `${r.guard} ${r.rule} ${r.decision}`)).toEqual(rows);
    }
  });
});

// HOST-UNDO-1: the CLI's own check goes by the programs above the command, which agy's sandbox hides.
describe('an Antigravity session does not install, undo or replace its own setup', () => {
  const SETUP = 'ravenseat setup --client antigravity';
  const answers = async (line: string) => {
    const all = [];
    for (const [who, ids] of CALLERS) all.push({ who, answer: await shell(ids, line) });
    return all;
  };

  const DIR = 'plugin/scripts/orchestrator';
  const COMMIT = (reader: string, last = '') => `git commit -m "$(${reader} <<'EOF'\ndocs: ravenseat setup --update\nEOF\n)"${last}`;
  const LINES = [
      // A part of a dry call, a commit or another call that runs, or a name only the shell knows.
      'ravenseat setup --dry "$(ravenseat setup --apply)"', 'ravenseat setup --dry `ravenseat setup --apply`', 'ravenseat setup --dry "`ravenseat setup --apply`"', 'ravenseat setup --dry (ravenseat setup --apply)', 'ravenseat setup --dry; ravenseat setup --apply', 'ravenseat setup --dry && ravenseat setup --update',
      'ravenseat setup --dry | xargs ravenseat setup --update', 'ravenseat setup --update "--dry $x"', 'ravenseat show "$(ravenseat setup --apply)"', "ravenseat show # it's\nravenseat setup --update\n# it's",
      'ravenseat $c --update', 'c=setup; ravenseat $c --update', 'ravenseat "$c" --apply --client codex', 'a=set; b=up; ravenseat $a$b --update', 'ravenseat set* --update', 'ravenseat s?tup --update', 'ravenseat {setup,--update}', "ravenseat ('set' + 'up') --update", 'ravenseat setup @flags', '$r setup --update', '$r $s --update',
      // The script by a pattern or a variable, and the words in different statements.
      `node ${DIR}/s*.mjs --update`, `node ${DIR}/set?p.mjs --update`, `node ${DIR}/[s]etup.mjs --update`, `node --import x ${DIR}/s*.mjs --update`, `${DIR}/s*.mjs --update`, `node $(ls ${DIR}/s*.mjs) --update`, `node "$(ls ${DIR}/s*.mjs)" --update`, `node (gi ${DIR}/s*.mjs) --update`, `bash <(cat x) --update`, 'node "$f" --overwrite', 'exec $f --update', 'for f in a; do $f --update; done',
      'echo setup --update | xargs ravenseat', 'echo --update | xargs ravenseat setup', `ls ${DIR}/s*.mjs | xargs -I{} node {} --update`, `find ${DIR} -name "s*p.mjs" -exec node {} --update ";"`, `echo --update | xargs node ${DIR}/s*.mjs`, 'grep -h "ravenseat setup --update" README.md | sh', `bash -c "node ${DIR}/s*.mjs --update"`, `ravenseat heavy -- "node ${DIR}/s*.mjs --update"`, `ravenseat bisect --cmd "node ${DIR}/s*.mjs --update"`,
      `node ${DIR}/s*.mjs --up"date"`, `sh <<'EOF'\nnode ${DIR}/setup.mjs --update\nEOF`, COMMIT('sh'), COMMIT('cat', '; ravenseat setup --update'), COMMIT('cat', ' && node s*.mjs --update'),
      'node scripts/install.mjs ../x --overwrite', 'node scripts/i*.mjs ../x --overwrite',
      `${SETUP} --undo x --apply`, `${SETUP} --apply`, 'ravenseat setup --client codex --undo x --apply', 'ravenseat setup --settings', 'ravenseat setup --settings local', 'ravenseat setup --claude-md', 'ravenseat setup --overwrite', 'ravenseat setup --update', 'ravenseat setup --upgrade',
      'node scripts/orchestrator/setup.mjs --client antigravity --undo x --apply', 'node C:\\x\\orchestrator\\setup.mjs --update', 'node C:\\x\\orchestrator\\ravenseat.mjs setup --update', `npx ${SETUP} --apply`, 'cd C:/x/orchestrator && node setup.mjs --overwrite',
      `bash -c "${SETUP} --undo x --apply"`, `powershell -Command "${SETUP} --apply"`, `cmd /c ${SETUP} --apply`, `ravenseat heavy -- ${SETUP} --undo x --apply`, `ravenseat bisect --cmd "${SETUP} --apply"`, `echo "${SETUP} --apply" | sh`, `echo --apply | xargs ${SETUP} --undo x`,
      `${SETUP} --undo x 2>&1 --apply`, `${SETUP} --ap"ply"`, `${SETUP} --ap^ply`, 'ravenseat set"up" --update', `${SETUP} \`\n--apply`, `${SETUP}\\\n --apply`, '$cli setup --update', '& $cli setup --update', `git commit -m "$(${SETUP} --apply)"`, `git commit -m (${SETUP} --apply)`,
      'ravenseat setup {--client,codex,--apply}', 'ravenseat setup --up{date,}', 'f=--update; ravenseat setup $f', 'ravenseat setup $UPDATE', 'ravenseat setup @("--update")', `python -c "import os; os.system('${SETUP} --apply')"`, 'ravenseat queue setup --update', 'RAVENSEAT.CMD setup --update',
      // --dry in a comment, in a file name or for another program is not the setup's.
      `${SETUP} --apply <<< --dry`, `${SETUP} --apply << --dry\nx\n--dry`, `node ${DIR}/raven*.mjs setup --update`,
      `${SETUP} --apply # --dry`, `${SETUP} --apply > --dry`, `${SETUP} --apply; echo --dry`, `bash -c "${SETUP} --apply" --dry`,
  ];

  it.each([
    ['as set', undefined],
    ['off', { enabled: false, except: [], queueRules: false }],
  ])('each form is refused for the orchestrator and for a subagent, whatever host is recorded (agentGuard %s)', async (_what, agentGuard) => {
    if (agentGuard) settings.agentGuard = agentGuard;
    for (const cursor of [{ host: 'antigravity' }, { host: 'claude' }, null]) {
      record(cursor);
      const passed: string[] = [];
      for (const line of LINES) for (const { who, answer } of await answers(line)) if (answer.decision !== 'deny') passed.push(`${who}: ${line}`);
      expect(passed).toEqual([]);
    }
  });

  it('the orchestrator is told whose it is, and no agentGuard setting opens it for a subagent', async () => {
    settings.agentGuard = { enabled: false, except: [], queueRules: false };
    for (const { who, answer } of await answers(`${SETUP} --undo x --apply`)) expect(answer.reason, who).toMatch(/^setup-guard: .*the owner does it from their own terminal/);
  });

  it('a plan, a preview, a plain setup and the words as text pass', async () => {
    for (const line of [
      'ravenseat setup --dry', SETUP, `${SETUP} --undo x`, `${SETUP} --apply --dry`, 'ravenseat setup --update --dry', 'ravenseat setup', 'ravenseat setup --record',
      'grep -n "ravenseat setup --update" README.md', `git commit -m "docs: ${SETUP} --apply"`, 'ravenseat add X-1 --title "ravenseat setup --update"', 'npm run setup -- --update', 'npm install --settings x', 'node tools/build-setup.js --update',
      // The same with its output read, and messages that name the command.
      'ravenseat setup --update --dry 2>&1', 'ravenseat setup --update --dry | head -50', 'ravenseat setup --update --dry 2>&1 | tail -20', `node ${DIR}/setup.mjs --update --dry`, 'ravenseat setup --dry && git status', 'cat docs/setup.md | head -5',
      COMMIT('cat'), COMMIT('cat', ' -- src/a.js'), 'git commit -m "docs: the owner\'s setup\n\nravenseat setup --update is refused (HOST-1)" -- src/a.js', "git commit -F - <<'EOF'\ndocs: ravenseat setup --update, it's the owner's\nEOF", "git commit -m 'docs: `ravenseat setup --update`'", 'git add a.js && git commit -m "fix #12: ravenseat setup --apply"', `ravenseat finding "ravenseat setup --update is refused"`,
      // Other programs with a flag of the same name.
      'npx vitest run --update tests/a.test.ts', 'npm update && npx vitest run --update', 'pip install --upgrade "$PKG"', 'python -m pip install --upgrade pip', 'ravenseat decide --apply answers.json', 'git submodule update --init', 'for f in *.md; do npx prettier --check "$f"; done', 'npx eslint setup.mjs', 'rm -rf setup/*.log', 'npx tsc -p tools/setup',
    ])
      expect(await shell({ conversationId: TOP }, line), line).toEqual({});
  });

  it.each([
    ['a file named like the setup script, beside a pattern or a variable', [
      'git add vitest.setup.mjs src/*.test.ts', 'node --check setup.mjs; echo $?', 'Get-Content setup.mjs | Select-Object -First 80', 'node --check setup.mjs 2>$null', 'npx vitest run --update vitest.setup.mjs', 'ravenseat setup; echo $?',
    ]],
    ['a flag of the same name for a program known by its name', [
      'node scripts/backfill.mjs --apply --org $ORG', 'node scripts/backfill.mjs --org $ORG --apply', 'npx vitest --update $FILE', 'npx vitest --update src/*.test.ts', 'npx vitest run src/*.test.ts --update', 'npx vitest run --update "app/[id]/page.test.ts"', 'npx vitest run --update app/[id]/page.test.ts',
      'npx @scope/tool --apply', 'ls src/*.ts | xargs npx vitest run --update', 'for f in src/*.ts; do npx vitest run --update "$f"; done',
    ]],
    ['a variable, a test or a block in another statement', [
      '$env:CI = 1; npx vitest run --update a.test.ts', 'CI=$X npx vitest run --update a.test.ts', '$out = npx vitest run --update a.test.ts', '[ -f r.txt ] && pip install --upgrade x', 'if [ -f r.txt ]; then pip install --upgrade x; fi', 'if (Test-Path r.txt) { pip install --upgrade x }', '(npx vitest run --update a.test.ts)',
    ]],
    ['a literal path with brackets', ['git add app/[id]/page.tsx', 'npx prettier --check app/[id]/page.tsx', 'npx eslint app/[id]/setup.mjs']],
  ])('ordinary lines pass for the orchestrator: %s', async (_what, all) => {
    const refused: string[] = [];
    for (const line of all) {
      const answer = await shell({ conversationId: TOP }, line);
      if (answer.decision) refused.push(`${line}: ${answer.reason}`);
    }
    expect(refused).toEqual([]);
  });

  // HOST-LINES-1: `.` as a folder, the word after xargs -I and a lone `{` name no program.
  const NAMED = [
    'find . -name "*.test.ts" -exec npx vitest run --update {} +', 'find . -name "*.test.ts" | xargs npx vitest run --update', 'ls src/*.ts | xargs -I {} npx vitest run --update {}',
    'if (Test-Path a) { npx vitest run a } else { npx vitest run --update a }',
  ];
  const HIDDEN = [
    'node {} --update', 'ls src/*.mjs | xargs -I {} node {} --update', 'ls src/*.mjs | xargs -I {} {} --update', 'find . -name "s*p.mjs" -exec node {} --update ";"',
    'if (Test-Path a) { npx vitest run a } else { node $f --update }', 'if (Test-Path a) { npx vitest run a } else { . $f --update }', '. $f --update', 'for f in a; do . $f --update; done', 'bash -c ". $f --update"',
  ];
  const codexAnswer = async (ids: Row, command: string) => {
    const host = codexPolicy.createHost(hostOptions({}, { env: { CODEX_HOME: path.join(path.dirname(root), 'codex-home') }, onlyHost: undefined }));
    const raw = { hook_event_name: 'PreToolUse', turn_id: 't1', cwd: root, permission_mode: 'default', session_id: 'thread-top', ...ids, tool_name: 'Bash', tool_input: { command } };
    return JSON.stringify(await codexHooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) }));
  };
  const CODEX_CALLERS: [string, Row][] = [['the Codex orchestrator', {}], ['a Codex agent', { agent_id: 'thread-sub', agent_type: 'worker' }]];

  it('find with a folder, xargs -I and an else block pass for an Antigravity and a Codex session when the program is written out', async () => {
    settings.guards = { secretReads: 'block', agentPackages: ['vitest'] }; // the temp project has no package.json that names it
    const stopped: string[] = [];
    for (const line of NAMED) {
      for (const { who, answer } of await answers(line)) if (answer.decision) stopped.push(`${who}: ${line}: ${answer.reason}`);
      for (const [who, ids] of CODEX_CALLERS) {
        const answer = await codexAnswer(ids, line);
        if (answer !== '{}') stopped.push(`${who}: ${line}: ${answer}`);
      }
    }
    expect(stopped).toEqual([]);
  });

  it('the same forms are refused when the program is filled in, and a Codex session is refused the whole list too', async () => {
    const passed: string[] = [];
    // An agent can be stopped by its own rules first, so there any refusal counts.
    for (const line of HIDDEN)
      for (const { who, answer } of await answers(line)) if (answer.decision !== 'deny' || (who !== 'a subagent' && !/^setup-guard/.test(answer.reason ?? ''))) passed.push(`${who}: ${line}`);
    for (const line of [...LINES, ...HIDDEN]) for (const [who, ids] of CODEX_CALLERS) if (!(await codexAnswer(ids, line)).includes('"permissionDecision":"deny"')) passed.push(`${who}: ${line}`);
    expect(passed).toEqual([]);
  });

  // The setup rule is asked first (ownerLine), so another guard's refusal shows that it let the line through. That guard, for the
  // owner's records (approval/shellWrites.js), takes these for a program it cannot read, in Claude's main session too.
  it('leaves a line with an unread program to the guard that also stops it for Claude', async () => {
    for (const line of ['(Get-Content setup.mjs)[0..80]', '$env:CI=1; npx vitest run --update a.test.ts', 'bash -c "npx vitest --update $FILE"'])
      expect((await shell({ conversationId: TOP }, line)).reason ?? '', line).not.toMatch(/setup-guard/);
  });
});

// HOST-CLAIM-1: agy's sandbox hides the programs above a command, so the CLI cannot see who claims to be Claude Code; the hook can.
describe('an Antigravity session records no other client as the host', () => {
  const PULSE = 'ravenseat orchestrator pulse --session prove';
  const top = (line: string, host = hostWith()) => shell({ conversationId: TOP }, line, host);
  const refused = async (lines: string[], host = hostWith()) => {
    for (const line of lines) {
      const answer = await top(line, host);
      expect(answer.decision, line).toBe('deny');
      expect(answer.reason, line).toMatch(/^host-guard: .*Run instead: ravenseat orchestrator pulse --session "<name>" --host antigravity\b[^\n]*$/);
    }
  };
  const passes = async (lines: string[], host = hostWith()) => {
    for (const line of lines) expect(await top(line, host), line).toEqual({});
  };

  it.each([
    ['--host claude', [`${PULSE} --host claude`, `${PULSE} --host Claude`, `ravenseat orchestrator --host claude pulse`, `${PULSE} --host claude --host antigravity`, `${PULSE} --host antigravity --host claude`, `${PULSE} --host codex`]],
    ['--host=, which the CLI does not read, so the host falls back', [`${PULSE} --host=claude`, `${PULSE} --host=antigravity`, `${PULSE} --host`, `${PULSE} --host ""`]],
    ['RAVENSEAT_HOST', [
      `RAVENSEAT_HOST=claude ${PULSE}`, `env RAVENSEAT_HOST=claude ${PULSE}`, `export RAVENSEAT_HOST=claude; ${PULSE}`, `set RAVENSEAT_HOST=claude && ${PULSE}`, `$env:RAVENSEAT_HOST='claude'; ${PULSE}`, `$env:ravenseat_host = "claude"; ${PULSE}`,
      `RAVENSEAT_HOST=claude ${PULSE} --host antigravity`, 'RAVENSEAT_HOST=claude ravenseat fill',
    ]],
    ['no host on a new session', [PULSE, 'ravenseat orchestrator pulse --session new']],
    ['another way to run the CLI', [
      `npx ${PULSE}`, 'node scripts/orchestrator/queue.mjs orchestrator pulse --host claude', 'ravenseat queue orchestrator pulse --session new', `${PULSE} -- --help`, `bash -c "${PULSE} --host claude"`, `powershell -Command "${PULSE} --host claude"`,
      `cmd /c ${PULSE} --host claude`, `timeout 60 ${PULSE} --host claude`, `echo x; ${PULSE} --host claude`, 'ravenseat orch^estrator pulse --host claude', `ravenseat heavy -- ${PULSE} --host claude`,
      'R=ravenseat; $R orchestrator pulse --host claude', '& $cli orchestrator pulse --host claude', `echo claude | xargs ${PULSE} --host`, "Start-Process ravenseat -ArgumentList 'orchestrator','pulse','--host','claude'", `Start-Process ravenseat '${PULSE.slice(10)}'`,
    ]],
  ])('AC1: a pulse is refused, with and without a recorded host: %s', async (_what, lines) => {
    for (const cursor of [null, { host: 'antigravity' }, { host: 'claude' }]) {
      record(cursor);
      await refused(lines);
    }
    for (const line of lines) expect((await shell({ conversationId: SUB, rootConversationId: TOP }, line)).decision, line).toBe('deny');
  });

  it('a line that names the queue\'s CLI in any other way than a plain read or the plain pulse is refused, while this client is not recorded', async () => {
    const own = `${PULSE} --host antigravity`;
    const lines = [
      // An owner flag before the command, which the CLI takes off.
      `ravenseat --owner-said x orchestrator pulse --host claude`, `ravenseat --reading x orchestrator pulse --host claude`, 'ravenseat --owner-said x fill', 'ravenseat --owner-said=x receive A-1',
      // A command that starts one of the others, by itself or in its stuck sweep.
      'ravenseat cloud collect --host antigravity', 'ravenseat wait --pulse --host antigravity', 'ravenseat merge A-1 --host antigravity', 'ravenseat add X-1 --title a', 'ravenseat edit A-1 --title a', 'ravenseat wait', 'ravenseat resolve Q1 --choice 1', 'ravenseat apply x.json', 'ravenseat fill --host antigravity',
      // A program, a script or a word that only the shell knows.
      'node $q orchestrator pulse --host claude', 'npx $cli fill', 'node "$q" fill', 'npx -y $cli fill', 'npm exec $cli fill', 'node $q', 'Start-Process $cli fill', '$cli fill', '& $cli fill', 'xargs $cli fill', 'node --title x $q orchestrator pulse', "& ('raven'+'seat') fill",
      // A redirect sign in quotes, which is a word to the CLI.
      `${PULSE} --host claude ">" --host antigravity`, `${PULSE} ">" --host claude --host antigravity`, `${own} ">" x`, `ravenseat decide ">" --apply-recommended`, `ravenseat ">" show orchestrator pulse --host claude`,
      // The whole line as one text.
      `ravenseat bisect --cmd "${PULSE} --host claude"`, 'ravenseat bisect --cmd "ravenseat fill"', `node -e "require('child_process').execSync('ravenseat fill')"`, `python -c "import os; os.system('ravenseat fill')"`, `echo "${PULSE} --host claude" | sh`, 'rg "ravenseat fill" a.md | sh', 'watch "ravenseat fill"', 'ssh localhost "ravenseat fill"', 'cat a.md | xargs ravenseat',
      'ravenseat show "a\\" ; ravenseat fill "', 'ravenseat show "$(ravenseat fill)"', 'ravenseat show `ravenseat fill`', 'git commit -m "$(ravenseat fill)"', 'cat (ravenseat fill)', 'ravenseat show <<EOF\nravenseat fill\nEOF', 'alias r=ravenseat; r fill', 'node scripts/orchestrator/merge-track.mjs A-1', 'raven"seat" fill', 'ravenseat decide --apply-recommended', 'RAVENSEAT_HOST=claude ravenseat show',
      // The pulse in another form than the plain one.
      'ravenseat orchestrator pulse', 'npx ravenseat orchestrator pulse', 'node scripts/orchestrator/queue.mjs orchestrator pulse --help',
      `${own} --host antigravity`, `${own} --host claude`, `${own} --other x`, 'ravenseat orchestrator --host antigravity pulse', `bash -c "${own}"`, `X=1 ${own}`, `ravenseat orchestrator pulse --session "a\\" --host claude " --host antigravity`,
    ];
    for (const cursor of [null, { host: 'claude' }, '{broken']) {
      record(cursor);
      const passed: string[] = [];
      for (const line of lines) if ((await top(line)).decision !== 'deny') passed.push(line);
      expect(passed).toEqual([]);
    }
  });

  it('ordinary lines that do not run the queue\'s CLI pass, also while no host is recorded', async () => {
    record(null);
    await passes([
      'git status', 'git -C $dir merge x', 'git commit -m "tidy the ravenseat setup"', 'npm test', 'npm run start', 'npm --prefix $dir run build', 'FOO=1 npm test', 'npx vitest run "$FILE"', 'npm test; if ($LASTEXITCODE -ne 0) { exit 1 }',
      'grep -n ravenseat README.md', 'rg "ravenseat fill" src | head -5', 'Get-Content docs/ravenseat.md', 'Select-String ravenseat a.md', 'cat C:/tools/ravenseat/notes.md',
      'node build.js', 'node "$dir/build.js"', 'node -e "console.log(1)"', 'node C:\\x\\ravenseat\\build.js', 'cd C:/x/ravenseat/app', 'docker start x',
      '$x = Get-ChildItem', '(ls).Count', 'foreach ($f in $files) { cat $f }', 'Get-ChildItem | Where-Object { $_.Length -gt 5 }', 'for f in a b; do echo $f; done',
    ]);
  });

  it('a cd to a folder named ravenseat, and a variable before a word that is also a queue command, pass while no host is recorded', async () => {
    record(null);
    await passes([
      'cd C:/x/ravenseat && npm test', 'cd C:/x/ravenseat', 'cd "C:/my work/ravenseat" && git status', 'cd C:\\x\\ravenseat; npm test', 'cd /d C:\\x\\ravenseat && npm test', 'Set-Location ../ravenseat; git status', 'cd C:/x/ravenseat && ravenseat show',
      'eslint $dir test', 'python "$file" test',
    ]);
    // The push guard asks about a write to a target it cannot read, in every session; that answer is not this rule's.
    for (const line of ['cp "$src" test', 'mv $a run', 'mkdir -p $dir test', 'Copy-Item $src test']) expect((await top(line)).reason ?? '', line).not.toMatch(/host-guard/);
  });

  it('a cd to that folder opens nothing else on the line, and a program that starts another is still asked', async () => {
    record(null);
    await refused([
      'cd C:/x/ravenseat && ravenseat fill', 'cd C:/x/ravenseat; ./ravenseat fill', 'cd C:/x/ravenseat && node queue.mjs fill', 'cd C:/x/ravenseat && $cli fill', 'cd "$(ravenseat fill)"', 'cd (ravenseat fill)', 'cd `ravenseat fill`', 'cd ravenseat ravenseat fill',
      'echo ";cd " && ravenseat fill && echo " "', 'cp "$src" test; $cli fill', 'cp "$src" test && ravenseat fill',
      'sudo $cli fill', 'timeout 60 $cli fill', 'time $cli fill', 'if true; then $cli fill; fi', 'pnpm dlx $cli fill', 'find . -exec $cli fill {} +', 'cross-env A=1 $cli fill', 'corepack pnpm exec $cli fill', 'call %CLI% fill', 'case a in a) $cli fill;; esac', 'bash $dir fill', '$run x $cli fill',
    ]);
  });

  it('a claim with a word the shell builds is refused', async () => {
    for (const line of [`${PULSE} --host $h`, 'ravenseat orchestrator $p --host claude', 'ravenseat orchestrator $p', 'ravenseat $c --host claude', 'ravenseat $c', 'ravenseat orchestrator "pu"lse --host claude', 'ravenseat @a', "ravenseat orchestrator ('pul'+'se')"]) {
      expect((await top(line)).decision, line).toBe('deny');
    }
  });

  it('AC3: a pulse with --host antigravity passes, whatever is recorded', async () => {
    for (const cursor of [null, { host: 'claude' }, { host: 'antigravity' }, '{broken']) {
      record(cursor);
      await passes([`${PULSE} --host antigravity`, 'ravenseat orchestrator pulse --session "my work" --host antigravity', 'ravenseat orchestrator pulse --host antigravity --session new', 'node "C:/x/orchestrator/ravenseat.mjs" orchestrator pulse --session prove --host antigravity']);
      // With the error stream beside the output, and by an unquoted Windows path (HOST-UNDO-1).
      await passes([`${PULSE} --host antigravity 2>&1`, `${PULSE} --host antigravity 2>&1 | tail -5`, 'node C:\\x\\orchestrator\\ravenseat.mjs orchestrator pulse --host antigravity', 'node C:\\x\\orchestrator\\ravenseat.mjs show']);
      await refused([`${PULSE} --host claude 2>&1`, `${PULSE} 2>&1`, 'node C:\\x\\orchestrator\\ravenseat.mjs orchestrator pulse --host claude', 'node C:\\x\\orchestrator\\queue.mjs orchestrator pulse --host antigravity']);
    }
  });

  const RECORDS = [
    'ravenseat fill --scratchpad x', 'ravenseat start A-1', 'ravenseat resume A-1 --reason fix', 'ravenseat receive A-1', 'ravenseat set A-1 ready', 'ravenseat pulse-check', 'ravenseat triage A-1 --verdict ready', 'ravenseat triage A-1 --plan ok', 'ravenseat triage --auto --execute',
    'ravenseat merge A-1', 'ravenseat wait --pulse', 'ravenseat cloud collect', // these run one of the others
  ];

  it('the other commands that record the host pass while this session is the recorded one, and only then', async () => {
    await passes(RECORDS);
    await passes(['ravenseat orchestrator pulse', 'ravenseat orchestrator stop', 'ravenseat add X-1 --title a', 'ravenseat wait', 'ravenseat receive A-1 2>&1 | tail -20', 'cd src && ravenseat receive A-1', 'npx $cli test']);
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    for (const cursor of [null, '{broken', '[]', { host: 'claude' }, { host: undefined }, { host: 'antigravity', updated: old }, { host: 'antigravity', updated: 'x' }]) {
      record(cursor);
      await refused(RECORDS);
    }
  });

  it('they are refused beside a claim, another session name or another queue, also with this session recorded', async () => {
    await refused(RECORDS.flatMap((line) => [`${line} --host claude`, `${line} --host=claude`, `${line} --session new`, `RAVENSEAT_HOST=claude ${line}`, `QUEUE_SESSION=new ${line}`]));
    await refused(['cd ../other && ravenseat fill', 'cd C:/other && ravenseat fill', 'cd src/../.. && ravenseat fill', 'ravenseat fill --ho"st" claude','Set-Location ..; ravenseat fill', 'QUEUE_FOLDER=x ravenseat fill', '$env:QUEUE_ROOT = "x"; ravenseat fill', 'ravenseat orchestrator stop; ravenseat fill', 'ravenseat orchestrator --json stop; ravenseat fill', 'env -C ../other ravenseat fill']);
    await refused(['ravenseat fill'], hostWith({}, { env: { QUEUE_SESSION: 'new' } }));
    await passes(['ravenseat fill'], hostWith({}, { env: { QUEUE_SESSION: 'prove' } }));
  });

  it('a command run in another repository is refused, since the recorded host there is not known', async () => {
    const other = path.join(path.dirname(root), 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    const run = (CommandLine: string) => call({ conversationId: TOP }, 'run_command', { CommandLine, Cwd: other });
    expect((await run('ravenseat fill')).reason).toMatch(/^host-guard/);
    expect(await run('ravenseat show')).toEqual({});
  });

  it('AC2: show, takeover, decide and the other reads pass, whatever is recorded', async () => {
    const reads = [
      'ravenseat show', 'ravenseat takeover', 'ravenseat decide', 'ravenseat info A-1', 'ravenseat status', 'ravenseat orchestrator', 'ravenseat orchestrator --json', 'ravenseat orchestrator programs', 'ravenseat blockers', 'ravenseat resolutions --unlogged',
      'ravenseat', 'ravenseat --help', 'ravenseat help fill', 'ravenseat fill --help', 'ravenseat decide --json --max 5', 'ravenseat show A-1 2>&1 | head -40', 'ravenseat status > out.txt', 'cd src && ravenseat show', 'ravenseat show; git status', 'node "C:/x/orchestrator/ravenseat.mjs" show',
      'rg ravenseat fill src', `rg "${PULSE} --host claude" docs`, `git commit -m "${PULSE} --host claude"`,
    ];
    for (const cursor of [null, { host: 'claude' }, { host: 'antigravity' }, '{broken']) {
      record(cursor);
      await passes(reads);
    }
  });

  it('a host without onlyHost, as the Codex hook has it today, has no such rule', async () => {
    record(null);
    await passes([PULSE, 'ravenseat fill'], hostWith({}, { onlyHost: undefined }));
  });
});

describe('AC2: the Claude read hook gives the same answers as before (decideRead)', () => {
  const ask = (name: string, input: object) => decideRead({ cwd: root, tool: { name, input } }, { config, dataFolder: () => data });
  const PRIVATE =
    'read-guard: ops/ is private, and the owner has closed it to the queue\'s agents (privatePaths, "read": false). ' +
    'Do not read it another way either; if the task needs something from it, say so in your report and the owner decides.';

  it('the same order, words, rule and guard: private path, then the board key, then guards.secretReads', () => {
    const answers: [string, object, object | null][] = [
      ['Read', { file_path: path.join(root, 'ops', 'a.md') }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Read', { file_path: 'ops/.env' }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Grep', { pattern: 'x', path: 'ops' }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Grep', { pattern: 'x', glob: 'ops/**' }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Read', { file_path: 'data/board.key' }, expect.objectContaining({ decision: 'deny', rule: 'key-file-read', guard: 'secrets', reason: expect.stringMatching(/^read-guard: the stored board key/) })],
      ['Grep', { pattern: 'x', path: 'data', glob: '*.key' }, expect.objectContaining({ decision: 'deny', rule: 'key-file-read', reason: expect.stringMatching(/^read-guard: the stored board key/) })],
      ['Read', { file_path: '.env' }, expect.objectContaining({ decision: 'deny', rule: 'env-file-read', guard: 'secrets' })],
      ['Grep', { pattern: 'x', glob: '.env*' }, expect.objectContaining({ decision: 'deny', rule: 'env-file-read', guard: 'secrets' })],
      ['Read', { file_path: 'src/a.js' }, null],
      ['Grep', { pattern: 'x' }, null],
      ['Read', {}, null],
    ];
    for (const [name, input, answer] of answers) expect(ask(name, input), `${name} ${JSON.stringify(input)}`).toEqual(answer);
  });

  it('log and off as before, and an error is thrown for the caller to fail closed on', () => {
    settings.guards = {};
    expect(ask('Read', { file_path: '.env' })).toEqual({ decision: 'log', rule: 'env-file-read', guard: 'secrets' });
    settings.guards = { secretReads: 'off' };
    expect(ask('Read', { file_path: '.env' })).toBeNull();
    const broken = { config: () => { throw new Error('no config'); } };
    expect(() => decideRead({ cwd: root, tool: { name: 'Read', input: { file_path: 'a' } } }, broken)).toThrow('no config');
  });
});

describe('AC3: the takeover reminder', () => {
  const transcript = () => path.join(path.dirname(root), 'transcript.jsonl');
  const row = (type: string, content = '') => fs.appendFileSync(transcript(), `${JSON.stringify({ step_index: 1, type, content })}\n`);
  const model = (ids: Row = { conversationId: TOP }, host = hostWith(), more: Row = {}) =>
    evaluate({ hookEventName: 'PreInvocation', ...ids, cwd: root, workspacePaths: [root], transcriptPath: transcript(), invocationNum: 0, initialNumSteps: 1, ...more }, host);
  const said = (text: string) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
  beforeEach(() => fs.rmSync(transcript(), { force: true }));

  it('is given at most once per new session or compaction, before any number of model calls', async () => {
    expect(await model()).toEqual(said(TEXT.session));
    for (const type of ['USER_INPUT', 'PLANNER_RESPONSE']) {
      row(type);
      expect(await model(), type).toEqual({});
    }
    for (let n = 1; n <= 2; n++) {
      row('CHECKPOINT');
      expect(await model(), `compaction ${n}`).toEqual(said(TEXT.compaction));
      expect(await model()).toEqual({});
      row('PLANNER_RESPONSE', '"type":"CHECKPOINT"'); // text about one is none
      expect(await model()).toEqual({});
    }
    // Another conversation is a new session; a compaction from before it was first seen is covered by that line.
    expect(await model({ conversationId: 'conv-next' })).toEqual(said(TEXT.session));
    expect(await model({ conversationId: 'conv-next' })).toEqual({});
    expect(await model()).toEqual({});
    expect(TEXT.session).toContain('ravenseat takeover');
    expect(TEXT.compaction).toContain('ravenseat takeover');
  });

  it('a transcript shorter than the mark is read from its start, and the oldest mark goes at 50 conversations', async () => {
    row('PLANNER_RESPONSE', 'x'.repeat(500));
    expect(await model()).toEqual(said(TEXT.session));
    fs.rmSync(transcript());
    row('CHECKPOINT');
    expect(await model()).toEqual(said(TEXT.compaction));
    expect(await model()).toEqual({});

    const file = path.join(data, STATE_FILE);
    const mark = (n: number) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(), size: 0 });
    fs.writeFileSync(file, JSON.stringify({ sessions: Object.fromEntries(Array.from({ length: 50 }, (_, n) => [`conv-${n}`, mark(n)])) }));
    fs.rmSync(transcript());
    expect(await model({ conversationId: 'conv-new' })).toEqual(said(TEXT.session));
    const kept = Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).sessions);
    expect(kept).toHaveLength(50);
    expect(kept).not.toContain('conv-0');
    expect(await model({ conversationId: 'conv-1' })).toEqual({});
    expect(await model({ conversationId: 'conv-0' })).toEqual(said(TEXT.session));
  });

  it('its state file is registered in the store register, as small state that is never shared', async () => {
    await model();
    expect(fs.readdirSync(data).filter((f) => f.startsWith('antigravity'))).toEqual([STATE_FILE]);
    expect(FAM.classify(STATE_FILE, false)).toMatchObject({ name: 'small-state', share: 'never' });
  });

  it('is never for a subagent, a queue run or a folder outside a queue project, nor on another event', async () => {
    expect(await model({ conversationId: SUB, rootConversationId: TOP })).toEqual({});
    const start = { time: '2026-12-24T10:00:00.000Z', wave: 'queue', track: 'T-1', event: 'start', agent_id: 'conv-run', agent_type: 'track', client: 'antigravity' };
    let lookups = 0;
    const host = hostWith({ logText: () => (lookups++, `${JSON.stringify(start)}\n`) });
    for (let n = 0; n < 3; n++) expect(await model({ conversationId: 'conv-run' }, host)).toEqual({});
    expect(lookups).toBe(1); // the time log is not read before every model call
    const outside = path.dirname(root);
    expect(await model({ conversationId: TOP }, hostWith(), { cwd: outside, workspacePaths: [outside] })).toEqual({});
    expect(await model({ conversationId: TOP }, hostWith(), { hookEventName: 'PostInvocation' })).toEqual({});
    expect(await model()).toEqual(said(TEXT.session));
  });

  it('an error is no line and never a refusal, which would end the conversation', async () => {
    const fail = () => {
      throw new Error('locked');
    };
    for (const reads of [{ logText: fail }, { queue: fail }, { dataFolder: fail }, { dataFolder: () => path.join(root, 'none') }]) expect(await model(undefined, hostWith(reads))).toEqual({});
    expect(await model(undefined, hostWith({}, { elapsed: () => BUDGET_MS }))).toEqual({});
    fs.writeFileSync(path.join(data, STATE_FILE), '{broken');
    expect(await model()).toEqual(said(TEXT.session));
    expect(await model()).toEqual({});
  });
});

describe('AC4: a policy that throws, hangs or returns nothing gives deny and exit 0', () => {
  const payload = (ids: Row) => ({ hookEventName: 'PreToolUse', ...ids, cwd: root, workspacePaths: [root], toolCall: { id: 't1', name: 'read_file', args: { Path: path.join(root, 'src', 'a.js') } } });
  const run = async (ids: Row, policyModule: object, limits = {}) => {
    const out: string[] = [];
    const sink = { write: () => true };
    const code = await bridge.run({ input: Readable.from([JSON.stringify(payload(ids))]), output: { write: (s: string) => out.push(s) }, error: sink, policyModule, limits });
    return { code, decision: JSON.parse(out.join('')).decision };
  };

  it('for the shipped host with a guard that does so, and for both callers', async () => {
    const throws = () => {
      throw new Error('broken guard');
    };
    const broken: [string, object][] = [
      ['a guard that throws', hostWith({}, { guards: async () => ({ decideRead: throws }) })],
      ['guards that do not load', hostWith({}, { guards: async () => throws() })],
      ['guards that never load', hostWith({}, { guards: () => new Promise(() => undefined) })],
      ['no read guard', hostWith({}, { guards: async () => ({}) })],
      ['a policy that returns nothing', { ...hostWith(), decide: async () => undefined }],
      ['a queue that cannot be read', hostWith({ queue: throws })],
    ];
    for (const [what, host] of broken) {
      for (const [who, ids] of CALLERS) expect(await run(ids, host, { totalMs: 60 }), `${what}, ${who}`).toEqual({ code: 0, decision: 'deny' });
    }
  });

  it('a guard answer the host does not know is no pass', async () => {
    const odd = hostWith({}, { guards: async () => ({ decideRead: () => ({ decision: 'maybe', rule: 'x' }) }) });
    expect(await run({ conversationId: TOP }, odd)).toEqual({ code: 0, decision: 'deny' });
  });
});
