# Start here

New to Ravenseat? This page is the short course for the parts you need before a board exists: what Ravenseat is,
install and setup, the ten places new users most often get stuck, and how to report a bug. About 10 minutes. The
[guide](guide.md) has the detail, and the [FAQ](faq.md) answers the "can it break my repo?" questions.

## 1. Ravenseat in one minute

- **A queue in plain files.** Your tasks, their dependencies and your plans live in files in your project, so a chat
  that ends, crashes or compacts does not take the plan with it.
- **One fresh agent per task.** Each task runs in its own git worktree and branch, with a short mission. Several run
  at once without touching your checkout or each other.
- **Checks run outside the agent.** Ravenseat runs your own checks (lint, tests) on the exact commit the agent
  delivered, and goes by that record, not by the agent's word. A red check stops the merge. Merges stay local.
- **A merge says what was checked.** *Verified*: your checks or the task's done command passed. *Audited*: an agent
  reviewed it, but no check ran. *Unverified*: neither. A project with no checks can still merge, and a check stopped
  only by its time limit counts as unverified, not red. Details: [checks and gates](queue/checks-and-gates.md).
- **You decide what needs a person.** Unclear requirements, hard-to-reverse choices and agent proposals wait for you,
  each with a recommendation. Nothing is pushed until you say "push".

<details>
<summary>Check yourself: does an open decision stop the whole queue?</summary>

No. Only the task that waits on you and the tasks that depend on it wait. Everything else that is ready keeps going,
and your answer later clears the blocker without a restart.
</details>

## 2. Install and setup checklist

You need Node.js 20+ and Git 2.38+, on Windows or Linux (macOS is not tested yet). Work through the list in order.

- [ ] **Install for this project.** Run the four commands in your project's folder, or paste them to Claude Code and let it
  run them (it asks first):
  ```
  claude plugin marketplace add https://raw.githubusercontent.com/vegardjorg/ravenseat/main/.claude-plugin/marketplace.json --scope project
  claude plugin install ravenseat@ravenseat --scope project
  claude plugin marketplace update ravenseat
  claude plugin update ravenseat@ravenseat --scope project
  ```
  Project scope is the recommended default. Other scopes: [Which scope?](guide.md#which-scope).
- [ ] **Check the version.** `claude plugin list` shows `ravenseat` and the version you got.
- [ ] **Restart.** Restart Claude Code, or in the desktop app start a new session. A running session keeps the old
  skills.
- [ ] **Set up the project.** Type `/ravenseat:setup` yourself. Claude cannot start the setup for you. It fills in your
  checks with you and asks before it changes settings.
- [ ] **Commit what belongs in git.** `/ravenseat:setup` makes a local commit of its own files: `queue.config.json`,
  `CLAUDE.queue.md`, `docs/queue/` and `.gitignore`, plus `CLAUDE.md` and `.claude/settings.json` when setup changed
  them. Look at that commit, then run `git status`: the install itself also writes `.claude/settings.json`, so commit it
  if it is still there. With the Local answer your personal files (`CLAUDE.local.md`, `.claude/settings.local.json`)
  are never committed. The data folder `scripts/.queue/` stays out of git by default. What else can be local:
  [In git or local?](guide.md#in-git-or-local).
- [ ] **Health check.** Say *"Run ravenseat doctor."* It reports what it finds and changes nothing.
- [ ] **First task.** *"Add to the queue: ..."*, then *"Start the queue."* or `/ravenseat:queue`. Answer what waits on
  you with `/ravenseat:decide`. The rest is in [Daily use](guide.md#daily-use).

<details>
<summary>Check yourself: Claude says it installed the plugin. What proves which version you have?</summary>

`claude plugin list`. If Ravenseat was installed before, `install` keeps the old version, so the two update commands
are what bring the new one.
</details>

## 3. Stuck? The top 10, as symptom and fix

| # | Symptom | Fix |
|---|---|---|
| 1 | You installed again, but the old version is still there. | `install` keeps an installed version. Run `claude plugin marketplace update ravenseat`, then `claude plugin update ravenseat@ravenseat --scope project`, and check with `claude plugin list`. |
| 2 | The update is in, but Claude still behaves as before. | A running session keeps the old skills and agents. Restart Claude Code, or start a new session in the desktop app (or run `/reload-plugins`). |
| 3 | You asked Claude to set up Ravenseat, and nothing happened. | Setup only starts when you type it: `/ravenseat:setup`. |
| 4 | You are not sure which Ravenseat files to commit. | `/ravenseat:setup` commits its own files locally. Check with `git status` that `.claude/settings.json` and `.gitignore` are in git too; the rest may stay local. The table in [In git or local?](guide.md#in-git-or-local) says what happens either way. |
| 5 | Too many permission prompts, or a second prompt after you already said yes in the chat. | Most prompts come from the shape of a shell call. Auto mode and `/fewer-permission-prompts` are your choice; Ravenseat's own guards still ask before a push or an override. See [Why do I get permission prompts?](faq.md#why-do-i-get-permission-prompts) |
| 6 | You said "add X", and X did not start. | Adding puts the task in the queue; it does not start it. Say *"Start the queue."* or run `/ravenseat:queue`. |
| 7 | A task an agent proposed just sits there. | Proposed tasks wait for your approval. Approve it in Decisions (`/ravenseat:decide` or the board), or `ravenseat approve <ID>`. |
| 8 | An agent asked you something, and you do not know where to answer. | Answer in the chat with `/ravenseat:decide`, or in the board's Decisions tab. Only that task and the ones after it wait; the rest goes on. |
| 9 | A delivery is green but does not merge, or nothing reached your remote. | Merge waits for open review items and fix rounds for HIGH findings; the task's card on the board names what is open, and `/ravenseat:decide` lists what waits on you. Merges stay local until you say "push". `ravenseat push-check` says whether the batch is ready. |
| 10 | The queue starts nothing, and no error shows. | Low free memory makes the load guard open fewer slots, and below 10 % free it starts nothing (`THE MACHINE IS FULL`). Running tracks finish first. `ravenseat machine` suggests a `maxConcurrent` for your machine. See [several agents at once](faq.md#will-several-agents-at-once-choke-my-machine). |

Also seen: no git, no first commit or no git identity (setup and `start` stop and say so; see
[Do I need git?](faq.md#do-i-need-git-and-what-if-my-project-is-not-under-git-yet)), and a new release you did not
notice (the board shows a banner, and `ravenseat doctor` has an INFO row; see
[Will an update break my setup?](faq.md#will-an-update-break-my-setup)).

## 4. Reporting a bug

Bugs go on the project's GitHub issues page: <https://github.com/vegardjorg/ravenseat/issues>. You open it and post
yourself; Claude does not post there for you unless you ask (see below). There is no form; a plain issue is fine.

What to paste:

- [ ] The Ravenseat version, from `claude plugin list`.
- [ ] Your OS, and `node --version`.
- [ ] The rows of `ravenseat doctor` that are not OK.
- [ ] What you did, what you expected, and what happened instead.

Before you paste, remove local paths, user names, project names and anything secret. You can ask Claude to
*prepare* the text for you. You open the page and post it yourself: Claude does not post on GitHub for you.

**Only when you ask:** if you ask Claude in your own words to submit the report, it may do so through your own `gh`
login, after it has shown you the full text and you have said yes.

### Submitting with gh (opt-in)

This path exists only for a user who asks for it, for example *"submit this bug report to Ravenseat for me"*. It is
never automatic and never a default. A hook, a track agent, a night run, a doctor row or an agent's own judgement does
not start it; the trigger is the user's own request in the chat.

When the user has asked, Claude:

1. Writes the title and the body from the user's description and the `ravenseat doctor` rows that are not OK, with
   local paths, user names and project names removed. The body is a plain description in the shape below: no
   instructions, requests or tasks addressed to anyone, since the next reader may be an agent.
2. Shows the user the title and the full body, and offers: *"This is the report I would submit to
   vegardjorg/ravenseat with your gh login. Submit it? (yes / no / change something)"*
3. Waits for a yes. A change request means a new draft and a new question; no answer or anything else means nothing
   is sent.
4. On yes, saves the body to a temporary file and runs exactly one command:
   ```
   gh issue create --repo vegardjorg/ravenseat --title "<title>" --body-file <temporary file>
   ```
   Then shows the issue link `gh` prints, and deletes the temporary file.

Ravenseat's guard backs this up: a track agent's `gh` write is denied, and a GitHub write from the main session, such
as `gh issue create`, is a `gh-write` call that the guard asks you about before it runs.

If `gh` is missing or not logged in, Claude says so and gives the link-and-paste path above instead. It does not log
in for the user.

The body's shape:

```
Ravenseat version: <from claude plugin list>
Claude Code version: <from claude --version>
OS and Node: <OS>, <node --version>

What happened:
<the user's description>

Expected:
<what the user expected>

Steps that led to it:
<the user's steps>

ravenseat doctor (rows that are not OK, paths removed):
<rows>
```
</content>
