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
- You can share folders that git leaves out, such as `notes/`, both ways. See [Shared folders](#shared-folders).

## What it does not do

- It does not share your queue. Nobody else can start, answer or approve anything of yours, and you cannot for them.
- It does not move code. Your work reaches the others when it is on the project's shared main, see [Deliver each task at once](#deliver-each-task-at-once).
- It is no lock. Without network a start goes on, with a line that it was not checked.
- It has no roles, no chat and no shared plan register. Plans you keep as files can go in a shared folder.

## Set it up for two people

You both have the project cloned, with Ravenseat set up in it: the file `queue.config.json` is there. If it is not, run `ravenseat init` first and
commit what it changed. The project needs at least one commit too.

You also need one **empty, private** git repo that you can both push to. Make it at your Git host, without a README, and give the other person
access. It is not the project's own repo, and `join` refuses one that has other branches. Give its `https://` or `ssh` address: `http://` is refused.

**You cannot be both people from one user account.** A second copy of the project on the same account is still you, and `join` with another
name stops with "you are ola in ... already". Alone, you can join and use the list by yourself. The rest takes two accounts or two PCs.

1. **Both: turn the plugin on.**

   ```bash
   ravenseat plugins enable team
   ```

2. **Both: let it act in your own queue.** Say yes to the power queue when enable asks in your terminal. Or, in your `queue.config.json`, add `"may": ["queue"]` to the plugin's entries under `hooks` (the ones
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

6. **Both, if you like: let tasks that would be stopped wait their turn.** Say yes when enable asks about the task order, or add this to your `queue.config.json`:

   ```json
   "pluginDecides": { "order": "team" }
   ```

   `ravenseat fill` then starts your other tasks first, so fewer agent starts are lost, see [Overlaps](#overlaps). It goes by the last list
   and leaves the rest of your order as it is. While a plugin decides the order, two tasks of yours that change the same file never run at once.

7. **Try it:** one of you adds a task, and the other sets who is responsible for it on the page Team. The lists are exchanged about every 5
   minutes, so give the page that long to show it. `ravenseat team status` gets the newest list at once.

   ```bash
   ravenseat team add "Try the team list"
   ```

## Every day

| You want to | Command |
|---|---|
| see the newest list | `ravenseat team status`. The page Team, and `--json`, show the list from the last exchange |
| add a task | `ravenseat team add "Login form" --description "With a reset link" --link https://github.com/example/app/issues/7` |
| set who is responsible, or nobody | `ravenseat team assign t-1a2b3c4d kari`, or `none` as the name |
| take a task off the list | `ravenseat team drop t-1a2b3c4d`: one that nobody has started, your own, or one whose person [is away](#when-someone-is-away) |
| start a task of yours that was stopped | `ravenseat team allow LOGIN-2`, with the task's id in your own queue |
| take a task you were given into your queue | `ravenseat team allow t-1a2b3c4d`. With `"may": ["queue"]` it comes by itself |
| see the shared folders, or share one | `ravenseat team folders`, `ravenseat team folders add notes` |

You can also ask your assistant to do it. The page cannot run commands, so it makes the command for you with a **Copy** button. A link is
copied too, since a page in this frame cannot open one. A link that is too long for the page is never cut: the task says so, and
`ravenseat team status` has the whole link. The list takes links of up to 500 characters.

- **An issue in GitHub or Linear** goes in as the `--link`. The list is then what you two do now, and the issue keeps the discussion.
- **A started task keeps its responsible person.** The page says who has it. Talk to them, or see [When someone is away](#when-someone-is-away).
- **You both set the responsible person at the same time:** one of you is first. The page shows who it became after the next exchange.
- **A task you start in your own queue** comes on the list by itself, with its title and description and you as responsible. A
  new title or description there reaches the list within about 5 minutes.
- **A task you are given** comes into your queue once, as a proposal with the id `TEAM-...`. If you say no to it, it stays on the shared list:
  give it to someone else with `ravenseat team assign`.
- **A started task is yours on the list** until its pull request is merged, or its commit is on the shared main. It is let go at once when you
  cancel or park it, and a parked task is checked again at its next start. `ravenseat team drop` is the way out when neither fits.
- Delivered tasks leave the page after a week. A long description is cut there.

## When someone is away

A person who has shown no sign of life for a day no longer holds what they started. Your own computer measures the day, from when it first saw
their last sign of life, so a clock that is wrong on theirs does not matter. Then anyone in the team can use `ravenseat team assign` or
`ravenseat team drop` on a task they have started, and the answer says who was away and since when.
The choice is yours, so it is refused from a task's own worktree. Someone with a newer version of the list than yours never counts as away.

When they are back, `ravenseat team status` tells them that the task is not theirs any more. Nothing takes it back by itself. If they go on with it
anyway, `ravenseat team allow <id>` tells the team so.

## Deliver each task at once

**Work that is only on your PC is not seen by the others.** They build on the old code, and your files stay taken until your work is on the
shared main. So deliver each task when it is finished, not ten at the end of the week. `ravenseat team status` names a task that is done on your
PC only, such as after a push that was turned down. Choose one way for the project:

- **Main is protected, or you review each other's work:** let Ravenseat deliver each finished task as a pull request. See
  [Settings](queue/configuration.md) for how a finished task is delivered.
- **You may both push to main:** set `push.mode` to `per-merge`, and each merge is pushed when it is done. Ask for it in the chat, or see the
  choices with `ravenseat setup --push`. [The three push modes](queue/configuration.md#the-three-push-modes) says what it checks first.

**Take in the others' work** with `ravenseat sync`. It fetches, tries the merge without touching your files, and stops with the file names when
there is a conflict.

## Overlaps

When you start a task that touches what a colleague has, the start stops with a line such as `kari has src/auth/login.ts in "Login form" since
10:20`. The same goes for a task on the list that a colleague has started or is responsible for. You have three ways on:

- wait: the task is let go when Kari's work is on the shared main, or is dropped, parked or cancelled. Kari sees that you wait
- talk to Kari, and agree on who goes first
- start it anyway: `ravenseat team allow <id>`. The choice is yours, so it is refused from a task's own worktree

Without `"may": ["queue"]`, `ravenseat team status` says "is free again" with the command that lets the task go.

**A stopped start costs one agent start.** The check runs in the agent's first step, so a small part of your quota is used before it stops.

**These give a line and never a stop:**

- a file in the project's `hotspots`, since many tasks change it
- a colleague's task when that person has shown no sign of life for a day
- a file you began to change after the start: it is compared with the last list right before your merge
- a task on the list that your version cannot read, such as one from a newer Ravenseat. If it had stopped a task of yours, that stop stays

The line of a start is in `ravenseat team status` and in `hooks.log`. The agent does not get it.

**A task you send to another machine is not checked at start.** It comes on the list at the next look, with a line in `ravenseat team status`.
The same goes for tasks that ran before you joined, and for a parked task that goes on without a new start.

## Shared folders

A folder that git leaves out of the project, such as `notes/` or `plans/`, can be shared with the team through the same private repo:

```bash
ravenseat team folders               # what you share, what is offered to you, and what waits for you
ravenseat team folders add notes     # share it, or receive it when a colleague offers it
ravenseat team folders remove notes  # stop. Nothing on your computer is deleted
```

Or on the board: Settings > Git & Push > Backup > **Show the folders**, and tick **Share with the team** on a folder, or **Receive it** on one a
colleague offers. No such tick though you have joined? Then your copy of the plugin is from before shared folders, and
`ravenseat team folders` says so.

Each person chooses on their own computer, and nothing is written in a folder you have not added. After that the files go both ways about every
5 minutes. `ravenseat backup folders` lists the folders you can share.

**Everyone who can read the team's repo can read the files, and they stay in its git history, also after you stop sharing.**

- **You both changed the same file:** yours stays as you left it, and the other version is put beside it with the colleague's name, such as
  `notes.kari.md`. Take what you want from it into yours and delete it. Then yours is sent.
- **You delete a file:** it leaves the shared set. The others are told, and keep their copy. A folder that is empty or gone as a whole is not
  taken for deleted files.
- **Never shared, either way:** pictures and other files that are not text, key files, private paths, every file and folder whose name starts
  with a dot, and instruction files for agents such as `CLAUDE.md`. Links and names that Windows reads as another file are left out too.
- **You make a shared file private later:** one you have sent leaves the shared set at the next look. It stays in the git history, and the others
  keep their copy. One you have only received is left alone on your computer, and the others go on sharing it.
- **To get a text out of the history:**
  1. **Each of you takes the text out of your own files in the folder**, also out of files that were deleted or made private by someone else: you
     still have your copy, and it is sent again if it is there in step 3.
  2. When all have done that, delete the branch `ravenseat-team-folders` at your Git host, which may keep old commits for a while.
  3. Each of you removes the shared folders with `folders remove`, and can then add them again.
- **Known keys in a text are masked in what is sent.** Your own file keeps them. A key in a form Ravenseat does not know is not masked. When a
  colleague changes a file where yours holds a key, their version is put beside yours.
- **Limits:** 1 MB for a file, and 2,000 files or 50 MB for a folder. `ravenseat team folders` names what is left out.
- **A received file must be one git leaves out in your clone too**, so that it does not land in the project by accident.
- **Only you choose the folders.** Plugins, tasks and agents under other clients are refused.

A shared file is text from someone else, and an agent you ask to read the folder reads it. **Scripts and test files are text too**, such as
`notes/x.test.js` or `conftest.py`, and they come in without a question. A test runner or a build that looks in the folder runs them, so keep the
folder out of what yours looks in. Share folders only with people you trust with that.

## Without network

Your own work goes on. After about 10 seconds without an answer a start goes on, with the line "not checked against the team" in
`ravenseat team status` and `hooks.log`, so two of you can then start the same thing. It shows as an overlap when the network is back. The page
keeps the last picture and says when the last exchange was and what went wrong. `ravenseat team status` shows the saved list and how old it is.

**If the list in the repo is set back or begun anew,** the tasks you have started are sent again at the next look. One that a colleague has now stays
with them, and `ravenseat team status` says so.

## What the others can see

Your name, and for each shared task: title, description, responsible person, status, link, who waits for whom, the task's id in your queue, and
the names of its branch, files and database objects. All of it stays in the git history of the shared repo, also after you leave. So keep that
repo private, and write no secrets in titles and descriptions.

If you share folders: their names and the text files in them, see [Shared folders](#shared-folders).

Never sent, unless you keep it in a folder you share: code, missions, questions and answers, costs and reports.

Text from a colleague is shown as plain text, and a task from the list comes into your queue only as a proposal. Read it before you approve it, as you would
any text from someone else: your agent will act on it.

## Leave

```bash
ravenseat team leave
ravenseat plugins disable team
```

`leave` hands back the tasks you have not started, takes your name off the list and deletes the copy of the list on your PC. While you have a
started task it refuses and names it: deliver it or drop it first. Without contact it stops too, since your tasks were not handed back. If the
list is gone from the repo, it removes only the copy on your PC and says so. The files in your shared folders stay where they are. When everyone has left, delete the shared repo at your Git host.
