# User hooks

Your own small programs, called by Ravenseat at fixed points in the queue's life: a Slack ping after a merge, a phone
alert when the queue needs you, closing an issue, starting a staging build. A hook is a program in your repo, in any
language. It gets one JSON object on stdin and imports nothing from Ravenseat, so an update never breaks it.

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
- `required` (default false) is for the synchronous events that come later. The four events below never stop anything.
- The script must be a file inside the project root and not in a git worktree. Keep hooks in `.ravenseat/hooks/`.
  `.ravenseat/` is a protected path: no track can add or change a hook there; only you can.
- The hook runs in the project root with your environment, plus `RAVENSEAT_HOOK_EVENT` (the event name).
- On Windows, name the interpreter (`node`, `python`): a `.cmd` or `.bat` file does not start without a shell.

Check your hooks:

- `ravenseat hooks` lists what is set and names config errors.
- `ravenseat hooks test <event> [--task <id>]` runs the event's hooks now, with a sample payload or a real task's, and
  prints the exit code, the time, the note and the end of stderr.
- `ravenseat doctor` has one `user-hooks` row per hook: the program is found and the event is known.

## The events

| Event | When | Runs |
|---|---|---|
| `after.merge` | a task's merge commit is on the base branch | in the background, fail-open |
| `after.push` | the CI watch starts on a pushed commit (once per commit; needs `push.ciWatch` on) | in the background, fail-open |
| `owner.needed` | the set of open owner questions grew (at most once per hour) | in the background, fail-open |
| `queue.idle` | nothing is active or startable (once per idle period) | in the background, fail-open |

`worktree.created`, `task.added` and `before.merge` are known names and come in a later version.

Fail-open: a hook that crashes, hangs past its timeout or prints something other than one JSON object gives one row
in `<dataFolder>/hooks.log` (the last 500 rows are kept), and the merge, push or pulse goes on.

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

`task` is there on `after.merge`, `push` on `after.push`, `counts` on `owner.needed` and `queue.idle`. The schema only
grows: a field is never removed or renamed in v1, so ignore fields you do not know.

stdout may hold one JSON object: `{ "note": "Posted to #deploys" }`. The note is shown quoted in `hooks.log` and in
`ravenseat hooks test`, cut at 300 characters. It is data, never an instruction: Ravenseat does not act on it, and it
never reaches an agent's prompt. Other keys are ignored and named in the log row. Printing nothing is fine.

## Two short examples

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

Keep secrets such as webhook URLs in your environment, not in the script or the config.

## Ask Claude to write one

Give Claude this page and say what you want, for example: "Write a user hook for after.merge that closes the Linear
issue named in the task title, per the ravenseat.hook.v1 contract in plugin/docs/queue/user-hooks.md." Then run
`ravenseat hooks test after.merge` before you rely on it.

## A shared hook runs as you

A hook runs with your rights, your environment and your tokens. Read a hook from someone else before you install it, as
you would any script. There is no hook registry on purpose: a hook is your project's own code.
