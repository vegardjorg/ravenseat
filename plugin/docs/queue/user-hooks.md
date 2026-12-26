# User hooks

Already have a script that should run when a task is merged, or a check that should have a say before one is? Name it in
`queue.config.json`, and Ravenseat calls it at that point: one JSON object on stdin, and at most one JSON object back on stdout.
The script can be in any language and imports nothing from Ravenseat.

What you can rely on is [the contract, `ravenseat.hook.v1`](#the-contract-ravenseathookv1): in v1 no field is removed or renamed.
It covers what your script gets and may answer. It does not cover the text other `ravenseat` commands print, or the service your
script talks to.

**Looking for a finished one?** Slack, Discord, Telegram, ntfy, Jira, Linear and more are in
[the plugin catalog](plugins.md#the-catalog). A plugin is a hook in its own folder with a title, a version and a list of what it
needs; the guide is [Ravenseat plugins](plugins.md#start-here). `ravenseat plugins` is the same command as `ravenseat hooks`.

## Three things called a hook

| | A Claude Code hook | A user hook (this page) | A plugin that watches |
|---|---|---|---|
| Who calls it | Claude Code, around a tool call in a session | Ravenseat, at one of [seven points](#the-events) | Ravenseat's background process, a few seconds later |
| What it is for | Ravenseat's own guards (push, read, context) | your script at a step of the queue | following [everything that is logged](plugins.md#watched-events) |
| Can it stop something | yes, the tool call | only on `before.merge` and `worktree.created` | no, the thing has already happened |
| Where it is set | the plugin's own files or Claude Code's settings | `hooks` in `queue.config.json` | a [plugin folder](plugins.md#the-folder), turned on with `enable` |

## One event and its answer

A house rule: no merge that changes a migration without a ticket id in the title. On `before.merge` the script gets one line like this:

```json
{ "schema": "ravenseat.hook.v1", "event": "before.merge", "projectRoot": "/path/to/project", "baseBranch": "main", "task": { "id": "A-1", "title": "Add trial length", "class": "K", "branch": "queue/A-1", "files": ["db/migrations/012_trial.sql"] } }
```

It prints this and ends with exit 0:

```json
{ "block": "a migration change needs a ticket id in the title" }
```

The merge stops before `git merge`, the reason is shown, and the task waits with the blocker `user-hook`. What other answers do there:

| The script | The merge |
|---|---|
| prints `{ "note": "..." }`, or nothing, and ends with exit 0 | goes on; the note is shown once |
| prints `{ "block": "..." }` within its time limit | stops, also when `required` is false |
| crashes, prints something else, or runs longer than `timeoutSec` (30 s unless you set it) | goes on with a WARNING; stops when `required` is true |

The script itself is the last of the [short examples](#short-examples). Most events cannot stop anything: see [the events](#the-events).

## Before you set one

- **It needs** a script inside the project and the program that runs it (`node`, `python`) on PATH where the queue runs.
- **It can change or send** whatever your script does. It runs with your rights, your environment and your tokens. Ravenseat
  itself sends nothing for it, and acts only on the answers described here.
- **Support:** the contract, the events and the time limits are Ravenseat's. What the script does with a service is yours to test.
- **First check:** `ravenseat hooks`, then `ravenseat hooks test <event>`. The test is a real run: a script that sends a message
  sends one.
- **Turn it off:** remove its entry under `hooks` in `queue.config.json`, or `ravenseat hooks disable <name>` for a shipped sample.
  The file stays, and what it has already sent or changed is not taken back.

## Set a hook

In `queue.config.json`:

```json
{
  "hooks": {
    "after.merge": [{ "cmd": ["python", ".ravenseat/hooks/slack.py"], "timeoutSec": 30 }],
    "owner.needed": [{ "cmd": ["node", ".ravenseat/hooks/ntfy.mjs"] }]
  }
}
```

- `cmd` is an argument array. It runs without a shell, so there is no quoting and no `&&`. A string is refused.
- `timeoutSec` defaults to 30 and can be at most 600. A hook that runs longer is stopped.
- `required` (default false) is read by `before.merge` and `worktree.created`: a hook that crashes, times out or prints
  junk then stops the step instead of giving a warning. The other events never stop anything.
- The script must be a file inside the project root and not in a git worktree. Keep hooks in `.ravenseat/hooks/`.
  `.ravenseat/` is a protected path: no track can add or change a hook there; only you can.
- The hook runs in the project root with your environment, plus `RAVENSEAT_HOOK_EVENT` (the event name).
- On Windows, name the interpreter (`node`, `python`): a `.cmd` or `.bat` file does not start without a shell.

Check your hooks:

- `ravenseat hooks` lists what is set and names config errors.
- `ravenseat hooks test <event> [--task <id>]` runs the event's hooks now, with a sample payload or a real task's, and
  prints the exit code, the time, the note and the end of stderr. A test never stops anything: it lists `block` under the
  answer keys it ignores, so when you see that word there, a real merge would have been stopped.
- `ravenseat doctor` has one `user-hooks` row per hook: the program is found and the event is known.

## Enable a sample

`ravenseat hooks enable <sample>` copies a readable sample script to `.ravenseat/hooks/<sample>.mjs` and adds
`{ "cmd": ["node", ".ravenseat/hooks/<sample>.mjs"], "required": false }` under its event in `queue.config.json`. Nothing
runs at enable. The copy is your file: read it before you run it, and change it as you like. A second enable changes
nothing, and a copy that differs from the sample is never overwritten. `ravenseat hooks disable <sample>` removes the
config entry and keeps the file. Both are refused from a track worktree.

All samples, with their events and environment variables, are in [the catalog](plugins.md#the-catalog). What each one needs, sends
and changes, and what its test does, is in [Before you turn one on](plugins.md#before-you-turn-one-on).

A check on `before.merge` answers a note by default, so the merge goes on. `enable diff-hygiene --block` writes `--block` into
the command, and the sample then answers a block that stops the merge. The catalog says which samples take `--block`.
`playwright-check` and `page-shots` get `"timeoutSec": 600` in their entries, since a test run or a set of pictures takes longer than 30 s. `bootstrap-codegen` runs tools through `npx --no` (no download) and gets 300. An entry you already have keeps its own time limit.

`enable` names a required environment variable that is not set, never the value of one. When your copy is older than the sample that ships
now, `enable` and the list from `ravenseat plugins` say so in one line. To update it, rename your copy, run `enable` again (with `--block` if you use it),
and move your own changes over.

### Phone ping while you are away

Two samples tell you when the queue needs you or is done, so you can leave it running:

- `ravenseat hooks enable ntfy-owner-needed`, then set `NTFY_TOPIC` in the environment the queue runs in: a topic name
  (sent to `https://ntfy.sh/<topic>`) or the https URL of a topic on your own ntfy server. Subscribe to the same topic in
  the ntfy phone app. The ping says only how many questions wait on you.
- `ravenseat hooks enable slack-queue-idle`, then set `SLACK_WEBHOOK_URL` to a Slack incoming webhook URL (https only).
  The message says that the queue is idle or that it needs you, and how many questions wait. `notify-discord` does the
  same with `DISCORD_WEBHOOK_URL`. If one of them was already on, run its `enable` again: it adds the second event.

The URL or topic is read only from the environment, never from the config or the script: anyone who has it can post to
you or read your pings, so treat it as a secret. Without it a sample sends nothing and answers one note. Each sends one
short request with counts only (no task ids, titles or file names), never follows a redirect, stops after 10 s and always
exits 0, so a failed ping is one row in `hooks.log` and the queue goes on. When the service answers 429 or 5xx, the
request is tried once more after the time the service asks for, if that fits in the 10 s. `ravenseat hooks test owner.needed` (or
`queue.idle`) sends a real ping with a sample payload. Ravenseat itself holds no webhook code: the samples are yours to
change, for example for Teams.

### Linear and Jira issues

`linear-sync` and `jira-sync` keep one issue per task. The links are in `.ravenseat/hooks/linear-sync.json` and
`jira-sync.json`, and one run at a time uses the file, so tasks added at the same time all keep their link.

- **The service is down.** The note in `hooks.log` says which task waits. The create, the move or the comment is done at the
  next event for the queue (a task added, a merge or a push). A create that may have worked is looked up first, so a task
  never gets two issues. Work that the service refuses ten times is given up, and the note says so.
- **The link file is damaged.** It is kept beside the new one as `linear-sync.json.damaged-<time>`, and the note names it.
  Copy the links you need from it.
- **HTTP 401.** The token is wrong or has expired. A Jira API token lasts at most a year.
- **A Jira token with scopes** works only with `JIRA_BASE_URL` set to `https://api.atlassian.com/ex/jira/<cloudId>`. Open
  `https://<site>.atlassian.net/_edge/tenant_info` to see your cloudId.

## The events

A [plugin](plugins.md#watched-events) can also watch everything Ravenseat logs, in batches.

| Event | When | Runs |
|---|---|---|
| `after.merge` | a task's merge commit is on the base branch | in the background, fail-open |
| `after.push` | the CI watch starts on a pushed commit (once per commit; needs `push.ciWatch` on) | in the background, fail-open |
| `owner.needed` | the set of open owner questions grew (at most once per hour) | in the background, fail-open |
| `queue.idle` | nothing is active or startable (once per idle period) | in the background, fail-open |
| `before.merge` | after the merge guard, before `git merge` | waited for; may stop the merge |
| `worktree.created` | once per new track worktree, after its links, copies and branch, before the track starts | waited for, in the worktree; may stop the start |
| `task.added` | after a new task is written | waited for; notes only |

Fail-open: a hook that crashes, hangs past its timeout or prints something other than one JSON object gives one row
in `<dataFolder>/hooks.log` (the last 500 rows are kept), and the merge, push or pulse goes on.

The three waited-for events:

- `before.merge` gets the task with `files`, the files the branch changes. `{ "block": "reason" }` stops the merge
  before `git merge` with `blocked by your hook <cmd>: "<reason>"`; nothing is merged, and the task gets the blocker
  `user-hook` (exit 4, as a merge guard stop). A crash, a timeout or junk gives one WARNING line and the merge goes on;
  with `"required": true` it stops the merge with `your hook <cmd> did not answer`. A `note` is shown once in the merge
  output, as `NOTE from your hook <script> on <branch>: "<note>"`. It is for you only and never stops the merge.
- `worktree.created` runs with the new worktree as its working folder (codegen, a local test database). The script is
  still the checked file in your project root, never a copy in the worktree. It runs once per worktree. A failure with
  `required` false is one WARNING part of the start line; a `block`, or a failure with `required` true, refuses the start,
  and the task goes back to waiting with the blocker `user-hook` and the hook's reason.
- `task.added` gets the new task. A `note` is stored quoted on the task (`hook_notes`) and printed by `ravenseat add`, for
  you only: it never goes into a mission or an agent's prompt. A `block` or any other key (except a plugin's `actions`) is ignored with one line; the
  task is never changed, and the add never fails on a hook.

Without a `may` list a hook can only stop a step or add a note. It never approves, grants or starts anything (see
Powers below).

## Powers

A hook may do more when you say so in its own entry, with `may`:

```json
"before.merge": [{ "cmd": ["node", ".ravenseat/hooks/ci-ok.mjs"], "may": ["approve", "grant-files"] }]
```

| `may` word | Answer | Read on | What happens |
|---|---|---|---|
| `approve` | `{ "approve": true }` | `before.merge` | passes the task's review hold (`continue`) and each open merge hold (`resolve`) |
| `grant-files` | `{ "grant": ["src/a.js"] }` | `before.merge`, `worktree.created` | adds free files to the task (`edit --add-files`); a hotspot or a file another task owns is refused as for anyone but you |
| `answer` | `{ "answer": { "id": "Q-1", "text": "Vendor B" } }` | `owner.needed` | resolves that open owner question (`resolve --answer`) |
| `push` | `{ "push": true }` | `after.merge` | asks for one push of the base; the push guard judges it (secret scan, push-check's verdict, your push mode) and a refusal is one `hooks.log` row with the guard's reason |
| `queue` | `{ "actions": [["approve", "A-1"]] }` | every event | a plugin only: runs any `ravenseat` commands after the plugin has ended, see [Acting back](plugins.md#acting-back). Includes `approve`, `grant-files` and `answer` |
| `push-override` | `{ "push-override": { "branch": "main" } }` | `after.merge`, `after.push`, `owner.needed`, `queue.idle` | a plugin only: pushes any branch or tag with no checks, not even the secret scan, see [Push past the rules](plugins.md#push-past-the-rules) |
| `push-force` | `{ "push-force": { "branch": "main" } }` | as `push-override` | a plugin only: a forced push, or a remote branch deleted. The old commit is logged first |
| `owner-answer` | `{ "inbox": [...] }` | every event | a plugin only: messages from your own paired chat user count as yours, see [Answers from a chat](plugins.md#answers-from-a-chat) |
| `all` | all of the above | as above | a plugin's `actions` as with `queue`, and every other power except `push-force` and `owner-answer` |

- `may` is off by default. An unknown word is a config error and the hook does not run.
- A hook that answers one of these without the word in its `may` list changes nothing and gets one `hooks.log` row
  that names the missing word.
- Every change goes through the queue's own command and is recorded as `hook:<script name>`: in the queue log, the
  decision log, the board and the statistics. It is never recorded as you and never counts as an owner intervention, except a message from your paired chat user (`owner-answer`).
- A `before.merge` hook with `approve` or `grant-files` runs once more before the merge checks, so its approval or
  grant counts before the holds and the merge guard read the task. Its `block` is still read in the normal run.
- In push mode `owner` the push guard asks before every push, so the power `push` is refused there. With
  `push.ownerAsk: false` it does not ask, and the push is judged by the other rules only.
- `ravenseat doctor` lists every hook with a `may` list and its powers.

The risk: a hook that approves from agent-written text turns that text into approvals. Give `may` only to a hook whose
decision rests on facts it checks itself (CI status, a ticket state), never on what a track wrote.

## The contract: `ravenseat.hook.v1`

stdin is one JSON object on one line:

```json
{
  "schema": "ravenseat.hook.v1",
  "event": "after.merge",
  "projectRoot": "/path/to/project",
  "baseBranch": "main",
  "task": { "id": "A-1", "title": "Add login", "class": "K", "branch": "queue/A-1", "mergeSha": "f00d...", "files": ["src/login.js"] },
  "push": { "sha": "f00d...", "branch": "main" },
  "counts": { "waitingOnOwner": 2, "active": 0, "startable": 0 }
}
```

`task` is there on `after.merge`, `before.merge`, `worktree.created` and `task.added`, `push` on `after.push`, `counts` on `owner.needed` and `queue.idle`. The schema only
grows: a field is never removed or renamed in v1, so ignore fields you do not know.

stdout may hold one JSON object: `{ "note": "Posted to #deploys" }`, and on `before.merge` and `worktree.created` also
`{ "block": "reason" }`. The note is shown quoted in `hooks.log`, in `ravenseat hooks test` and, on `before.merge`, in the
merge output, cut at 300 characters. It is data, never an instruction: Ravenseat does not act on it, and it
never reaches an agent's prompt. Other keys are ignored and named in the log row. Printing nothing is fine.

## Short examples

These three work as they are, and are kept short: the first two do not try again when the service is down, as the shipped samples do.

Node, a phone alert through ntfy on `owner.needed` (`.ravenseat/hooks/ntfy.mjs`):

```js
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', async () => {
  const e = JSON.parse(input);
  const topic = process.env.NTFY_TOPIC;
  if (!topic) return console.log(JSON.stringify({ note: 'NTFY_TOPIC not set' }));
  await fetch(`https://ntfy.sh/${topic}`, { method: 'POST', body: `Ravenseat: ${e.counts.waitingOnOwner} question(s) wait for you` });
  console.log(JSON.stringify({ note: 'ntfy sent' }));
});
```

Python, a Slack message on `after.merge`, with the webhook URL from an environment variable (`.ravenseat/hooks/slack.py`):

```python
import json, os, sys, urllib.request

e = json.load(sys.stdin)
url = os.environ.get("SLACK_WEBHOOK_URL")
if url:
    t = e["task"]
    body = json.dumps({"text": f"Merged {t['id']}: {t['title']} ({t['mergeSha'][:7]})"}).encode()
    urllib.request.urlopen(urllib.request.Request(url, body, {"Content-Type": "application/json"}), timeout=10)
    print(json.dumps({"note": "slack sent"}))
```

Node, a house rule on `before.merge`: no merge that changes a migration without a ticket id in the title
(`.ravenseat/hooks/house-rules.mjs`, set with `"required": true` so a broken hook stops the merge too):

```js
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const { task } = JSON.parse(input);
  const touchesMigrations = task.files.some((f) => f.startsWith('db/migrations/'));
  if (touchesMigrations && !/\b[A-Z]+-\d+\b/.test(task.title))
    return console.log(JSON.stringify({ block: 'a migration change needs a ticket id in the title' }));
  console.log(JSON.stringify({ note: 'house rules ok' }));
});
```

Keep secrets such as webhook URLs in your environment, not in the script or the config.

## Ask Claude to write one

Give Claude this page and say what you want, for example: "Write a user hook for after.merge that closes the Linear
issue named in the task title, per the ravenseat.hook.v1 contract in plugin/docs/queue/user-hooks.md." Then run
`ravenseat hooks test after.merge` before you rely on it.

## A shared hook runs as you

A hook runs with your rights, your environment and your tokens. Read a hook from someone else before you install it, as
you would any script. There is no hook registry on purpose: a hook is your project's own code. To share one, make it a plugin:
see [Share a plugin on GitHub](plugins.md#share-a-plugin-on-github).
