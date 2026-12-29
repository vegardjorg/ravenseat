# Two or more people on one project

The plugin `team` gives you and your colleagues one small shared list of tasks, each with a responsible person. Each of you keeps your own
queue, your own board and your own yes. The list is in a small private git repo of your own: there is no server and no account with us.

**It is new, and few have tried it.** Reports are welcome, also short ones: say what you did, what you saw and what you expected, in an
issue in the Ravenseat repo.

## What it does

- Anyone in the team can add a task to the list and set who is responsible, until someone has started it.
- Only the responsible person's Ravenseat starts a task. The one who starts it answers its questions, approves it and delivers it.
- A start that touches the same files or database objects as a colleague's started task stops, and says who has them and since when.
- The page **Team** on your board shows who waits for you, overlaps with your tasks, and all tasks by person.

## What it does not do

- It does not share your queue. Nobody else can start, answer or approve anything of yours, and you cannot for them.
- It does not move code. Your work reaches the others when it is on the project's shared main, see [Deliver each task at once](#deliver-each-task-at-once).
- It is no lock. Without network a start goes on, with a line that it was not checked.
- It has no roles, no chat and no shared plans.

## Set it up for two people

You both have the project cloned, with Ravenseat set up in it. You also need one **empty, private** git repo that you can both push to. Make it
at your Git host and give the other person access. It is not the project's own repo.

1. **Both: turn the plugin on.**

   ```bash
   ravenseat plugins enable team
   ```

2. **Both: let it act in your own queue.** In your `queue.config.json`, add `"may": ["queue"]` to the plugin's entries under `hooks` (the ones
   with `team` in them):

   ```json
   { "cmd": ["node", ".ravenseat/hooks/team/index.mjs"], "plugin": "team", "may": ["queue"] }
   ```

   Keep what else the entry has. Then a task you are given comes into your queue as a proposal, and a task that was stopped by an overlap is
   let go when the way is free. The word gives the plugin every `ravenseat` command in your queue, see
   [Powers](queue/plugins.md#powers). **Without it** the plugin still shares and checks, but changes nothing in your queue:
   `ravenseat team status` shows the command, and you run it yourself.

3. **The first person: join.** Use the address of the empty repo and a short name for yourself (a-z, 0-9 and -):

   ```bash
   ravenseat team join git@github.com:example/our-team.git --name ola
   ```

   It first says what the others will see. It uses your own git sign-in and stores no key.

4. **The second person: join** with the same address and another name, `--name kari`.

5. **Both: show the page.** On the board, open Plugins and tick **Show the page Team in the menu**.

6. **Try it:** one of you adds a task, and the other sets who is responsible for it on the page Team. The lists are exchanged about every 5
   minutes, so give it that long to show.

   ```bash
   ravenseat team add "Try the team list"
   ```

## Every day

| You want to | Command |
|---|---|
| see the list | `ravenseat team status`, or the page Team |
| add a task | `ravenseat team add "Login form" --description "With a reset link" --link https://github.com/example/app/issues/7` |
| set who is responsible, or nobody | `ravenseat team assign t-1a2b3c4d kari`, or `none` as the name |
| take a task off the list | `ravenseat team drop t-1a2b3c4d`: one that nobody has started, or your own |

You can also ask your assistant to do it. The page cannot run commands, so it makes the command for you with a **Copy** button. A link is
copied too, since a page in this frame cannot open one.

- **An issue in GitHub or Linear** goes in as the `--link`. The list is then what you two do now, and the issue keeps the discussion.
- **A started task keeps its responsible person.** The page says who has it. Talk to them.
- **You both set the responsible person at the same time:** one of you is first. The page shows who it became after the next exchange.
- **A task you start in your own queue** comes on the list by itself, with you as responsible.
- Delivered tasks leave the page after a week. A long description is cut there.

## Deliver each task at once

**Work that is only on your PC is not seen by the others.** They build on the old code, and your files stay taken until your work is on the
shared main. So deliver each task when it is finished, not ten at the end of the week. Choose one way for the project:

- **Main is protected, or you review each other's work:** let Ravenseat deliver each finished task as a pull request. See
  [Settings](queue/configuration.md) for how a finished task is delivered.
- **You may both push to main:** set `push.mode` to `per-merge`, and each merge is pushed when it is done. Ask for it in the chat, or see the
  choices with `ravenseat setup --push`. [The three push modes](queue/configuration.md#the-three-push-modes) says what it checks first.

**Take in the others' work** with `ravenseat sync`. It fetches, tries the merge without touching your files, and stops with the file names when
there is a conflict.

## Overlaps

When you start a task that touches what a colleague has, the start stops with a line such as "Kari has src/auth/login.ts in Login form since
10:20". You have three ways on:

- wait: the task is let go when Kari's work is on the shared main or is dropped
- talk to Kari, and agree on who goes first
- start it anyway: `ravenseat team allow <id>`

**A stopped start costs one agent start.** The check runs in the agent's first step, so a small part of your quota is used before it stops.

## Without network

Your own work goes on. A start says "not checked against the team" and is not stopped, so two of you can then start the same thing. It shows
as an overlap when the network is back. The page keeps the last picture and says when the last exchange was and what went wrong.

## What the others can see

Your name, and for each shared task: title, description, responsible person, status, link, who waits for whom, the task's id in your queue, and
the names of its branch, files and database objects. All of it stays in the git history of the shared repo, also after you leave. So keep that
repo private, and write no secrets in titles and descriptions.

Never sent: code, missions, questions and answers, costs and reports.

Text from a colleague is shown as plain text, and a task from the list comes into your queue only as a proposal. Read it before you approve it, as you would
any text from someone else: your agent will act on it.

## Try it alone first

You can be both people on one PC, with a shared repo that is only a folder. Nothing leaves the machine.

```bash
git init --bare ../our-team.git
git clone <your project> ../as-ola
git clone <your project> ../as-kari
```

Set Ravenseat up in both clones, and follow the steps above with the full path of `our-team.git` as the address: `ola` in the one, `kari` in
the other. Then start a task that changes the same file in both, and see the second one stop.

## Leave

```bash
ravenseat team leave
ravenseat plugins disable team
```

`leave` hands back the tasks you have not started, takes your name off the list and deletes the copy of the list on your PC. While you have a
started task it refuses and names it: deliver it or drop it first. When everyone has left, delete the shared repo at your Git host.
