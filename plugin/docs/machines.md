# Tasks on another machine of yours

The plugin `machines` runs a task on another Mac, Linux or Windows machine you own, over SSH, and brings the work home as commits on the task's
branch. Your queue, your board and the merge stay on this computer. Nothing is installed there except one small script in a folder of
its own.

**Not tried on a real machine yet.** It is tried against a Linux container with a real SSH server and a stand-in client, and on Windows without its SSH server. See [What is not tried](#what-is-not-tried).

## Before you start

Two facts, which `add` also prints every time:

- **Your code and its git history will be on that machine.** They are copied there when you send tasks, and again when main has changed.
- **An agent there can read and change everything its account can.** It runs with full access, since nobody can answer a question there,
  and without the guards you have here.

So a separate user account on that machine is recommended: one without your SSH keys, your GitHub sign-in and your files. When the
account looks like your normal one, `add` says so. It does not stop you.

For this mode the Claude Code docs ask for a container, a virtual machine or the sandbox. A separate account is less than that: it
keeps your own files apart, and does not limit the network or the rest of the machine. Claude Code with full access must not run as root.

You need:

- this computer: `ssh`, `ssh-keygen` and `git`, with your name and email set in git (`user.name` and `user.email`)
- the other machine: macOS, Linux or Windows 10 or 11 ([what Windows needs](#a-windows-machine)) with an SSH server, `git`, `node` 20 or newer, and at least one of Claude Code, Codex and
  Antigravity, signed in as that user. SSH must answer on port 22: `add` takes no other port

## Set up

```bash
ravenseat plugins enable machines
ravenseat machines add mac-mini ola@192.168.1.20
```

The first `add` stores nothing and sends nothing. It shows the machine's fingerprint, a command that shows the same fingerprint on the
machine itself, and the full command that approves it. **Compare the two.** Only you can know that they are the same, and it is what
keeps your code from going to another machine. When they are the same, run the last line it printed: the same command, with
`--fingerprint` and the value after it. An assistant on this computer can run that command too, and Ravenseat cannot tell who compared
the fingerprint.

That is the only thing you are asked to approve. Then `add`:

1. makes an SSH key for this machine only, and adds its line there. If your own SSH sign-in works without a password, it does this itself.
   Otherwise it prints one line for you to paste on that machine
2. copies `worker.mjs` to `~/.ravenseat-worker/` there
3. checks git, node and each client, with one line for each
4. runs one small test task with each client it can use. **This is one very small model call per client, with that machine's own login.**
   It drops the connection on purpose, connects again, and brings the commit home

The machine is ready only after step 4, and only for the clients whose test task came home. You can run `add` again at any point: it goes on from where it was, and does not repeat a
test task that passed.

## A Windows machine

The commands are the same. Do this once on that PC, in PowerShell opened with **Run as administrator**:

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Set-Service sshd -StartupType Automatic
Start-Service sshd
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e
Restart-Service sshd
```

The last line matters: the SSH server keeps the `Path` it started with, so restart it after each program you install.

- **Which file has the keys** depends on the account. When your own sign-in works without a password, `add` picks the right one. Otherwise it prints a line for each, and says which is which.
  - **An administrator**, as most accounts on a PC of your own are: `C:\ProgramData\ssh\administrators_authorized_keys`, one file for all administrators.
    Only `SYSTEM` and the group Administrators may have rights to it. If you make the file yourself, this sets them:

    ```powershell
    icacls.exe "C:\ProgramData\ssh\administrators_authorized_keys" /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F"
    ```

    In a Windows that is not in English the group has another name: write `"*S-1-5-32-544:F"` in place of `"Administrators:F"`.
  - **Another account**: `C:\Users\<name>\.ssh\authorized_keys`.
- **An account that is not an administrator** is the better choice for the tasks, as for the other systems.
- **The name you give** is the short name of the account, without spaces and without a domain in front.
- **PowerShell or cmd** as the shell of the SSH server: both work. It is cmd until you change it.
- **A task goes on when the connection is gone.** Microsoft's pages do not say what happens to a program when its session ends. We count on the SSH server in Windows to end all that a session has started, so the task is started outside
  the session, by the service Windows Management Instrumentation (`winmgmt`), which is on unless someone has turned it off. If that fails, the task is not started, and the line says what to turn on.
- **Stop** ends the client and what it started at once. Windows has no way to ask such a program to end first, as Mac and Linux do.
- **A PC that sleeps** answers nobody. Turn off sleep in its power settings if it is to work at night.
- **Tried a Windows PC before version 1.4.0 of the plugin?** Run `ravenseat machines remove <name>` first, then `add`.
- **WSL** answers as Linux: with an SSH server inside WSL, that Linux is the machine, and the Linux lines in this document are the ones that count. We have not tried it, and
  Windows can shut WSL down when no window uses it.

## Daily use

| Command | What it does |
|---|---|
| `ravenseat start <id> --machine <name>` | sends a task there |
| `ravenseat start <id> <id> ... --machine <name>,<name>` | sends many tasks, shared out over the machines you name. Each machine gets your code once, and then all its tasks |
| `ravenseat machines limit <name> <number>` | how many tasks run at the same time there, 1 to 20. It is 1 until you change it |
| `ravenseat machines status` | per machine: the tasks that run, with the last contact, and those that wait for their turn |
| `ravenseat machines stop <id>` | stops a task there, with what it started, and brings home what it committed. One that waits is taken off the list |
| `ravenseat machines sync` | follows a task again after a restart, and brings its work home. For one that has ended it says how many commits came home, to which branch, and when the task is ready for review |
| `ravenseat machines list` | the machines you have added, and which are ready |

The task goes on when this computer sleeps or loses the network. The plugin's timer follows it again, at the latest after five minutes.

## Many tasks, one or several machines

```bash
ravenseat machines limit mac-mini 2
ravenseat start A-1 A-2 A-3 A-4 A-5 --machine mac-mini,linux-box
```

Each task goes to the machine that has the fewest open tasks from this queue for each one it runs at once: a machine with `limit` 4 gets four
times as many as one with 1. This computer knows the number from `limit` and from tasks it has sent, and counts 1 until then.

**Your code is sent once to each machine, however many tasks it gets.** First this computer sends main, and with it the branch of a task that has
commits from before. Then it sends the texts of all the tasks in one go, and the machine says for each one that it has it. The machines are sent to at
the same time. You get one line for each task when its machine has answered.

**The list is on the other machine.** When a task ends there, the next one starts by itself, so you can turn this computer off once the
tasks are sent. A task that fails does not stop the list. Each task has its own branch and folder there, and its commits come home to its own
branch when this computer is on again. You merge as before.

**A task that waits starts from your newest main.** You merge while the list runs, so main moves. While tasks wait on a machine, this computer sends it main
each time main has changed, and the next task there starts from that one.

- **One task sent alone** also starts from main as it is here when you send it, also after you have taken main back.
- **With no contact** the next task starts from the last main the machine got. It gets the newest one when there is contact again.
- **A task that runs is never changed**, and gets nothing new. It is finished on the main it started from.
- **A task whose branch has commits from an earlier round** starts from its own branch, as it was sent. The same goes for all that wait if you have rewritten main.
- **When the work comes home**, `receive` first looks for a text conflict with main, before tests and review. If there is one, a fix round starts
  here, with the names of the files. Two changes that do not touch the same lines can still be wrong together: that is for the tests and the review.
- **You change, cancel or finish a task that a machine still has:** the machine keeps the old one, and `edit` and `set` say so. Run `ravenseat machines stop <id>`,
  and after an edit start the task again.
- **A machine you added before this came** starts its tasks from the commit they were sent with, as before. `ravenseat machines add <name> <user@host>` updates it.

- **A task that cannot be sent is named, and the others go.** Examples: it depends on one that is not merged, or its mission file is gone.
- **They take no room here.** Tasks on another machine do not count in `maxPerDomain` or in the number of tracks, so local tasks start as before. They count
  in `maxReview` when they come home, as all work that waits for review.
- **A run that left files there does not stop the next round.** Work that came home while a loose file was left keeps its folder on that machine. The next round
  of the task there gets a folder of its own, and the old files stay until you throw them away. The message that says files are
  left there names the command for that, and the command says first what goes. A machine you added before this came needs `ravenseat machines add <name> <user@host>` once.
- **The worktree of a task is made here when its work comes home.** Until then it has only its branch.
- **A machine that is off gets nothing, and the others get its tasks.** When none is left, the tasks stay in your queue and are named on one line.
- **The same command again is safe**, also when it was cut off in the middle. It asks the machine what it has, sends only what is left, and no task runs twice.
- **NOT SENT YET** after a task: the connection was lost on the way. This computer goes on trying, so leave it on until `status` says that the task runs or waits.
- **After a restart of the other machine** the list goes on at the next contact from this computer, not before. The task that ran is then shown as crashed, and what it had done comes home.
- **How many at once** is your call: each task is a client of its own, with its own memory and its own use of the plan that machine is signed in with.
- **A machine you added before version 1.5.0 of the plugin** gets the code once, and then the tasks one at a time. That works, but takes longer. Run
  `ravenseat machines add <name> <user@host>` again to update it.
- **A machine you added before version 1.3.0 of the plugin** has a script without a list, and takes one task at a time. `ravenseat machines add <name> <user@host>` updates it.

## On the board

The plugin has a page and three panels. They only show: nothing is started, stopped or synced from them.

**The page Machines** has a card for each machine. Turn it on under the plugin on the Plugins tab: **Show the page Machines in the menu**.
Click a card, or press Enter on it, to open the machine:

- **Figures:** load, and free memory and disk
- **Run now:** the task id, the client, the last sign of life, the commits and the last step. To open the task, search for its id on the board: a
  plugin's page cannot open a card
- **Last steps:** up to five, the newest first
- **Clients:** found or not, and signed in or not, with the age of that check. It is from the last `ravenseat machines add`, so run that again after a
  sign-in. For a machine added before version 1.2.0 it says only which clients passed the test task
- **Last runs:** up to five of this project's, with how each ended. A task that is archived (30 days after it was done, unless you changed that) is not counted

Escape or **All machines** goes back. The page is light or dark as the board is (tried in Edge; another browser may follow its own setting). It shows what the three panels know, so it works
also when you hide them.

**The panels** show in Statistics until you move or hide them on the Plugins tab. **Machine details** has the last three parts of the page, with a row
for each machine. The other two:

**Machines** has a row for each machine you have added:

- **Online:** yes, or no with when it last answered. No answer within about 5 seconds counts as no, so a very slow machine can show as off.
- **Works on** and **For:** the task and how long it has run, then the others that run there and how many wait, `free`, `busy with another project`, or `not ready` with the command to go on.
  It knows only what was sent from this computer.
- **Load:** the average over the last minute, against the number of cores. More than the number of cores means that work is waiting. Windows has no such
  average: there it is how many cores are busy right now, so it is never more than their number.
- **Free:** memory and disk. On a Mac the memory is only what is unused right now. macOS can free more when it needs it, so the number reads low.

**Going on there** has a row for each task of this project that runs on another machine, and a line below with how many wait on each. A row has the client, how long since it last said
something, the commits so far, and the last step. A step is only its kind or the name of a tool, such as `uses Bash`: never the text of a
command, a prompt or an answer. The commits are from the last time the panel Machines got an answer.

**How often they ask:** while the board shows them, at most once a minute. Machines asks all machines at the same time over SSH, so one that
is off does not delay the others. The other two ask no machine: they read what is on this computer already. Each shows at most 20 rows, and a
machine after the 20th is not asked.

A machine you added before version 1.1.0 of the plugin shows as online without figures. `ravenseat machines add <name> <user@host>` updates
the script there. When the identity of a machine has changed, its row says so and nothing is sent: see the table below.

## When something is wrong

`add` prints one line that says what to do. The most common ones:

| What you see | What helps |
|---|---|
| Connection refused | No SSH server. Mac: System Settings > General > Sharing > Remote Login. Debian or Ubuntu: `sudo apt install openssh-server`. Windows: [turn it on](#a-windows-machine) |
| did not answer in time | The machine is asleep, off or on another network. A Windows PC without an SSH server can say this too |
| NOT the fingerprint you gave | Stop. Find out why before you approve another one |
| does not let us in yet | Paste the line it prints on that machine, then run `add` again. Windows: an administrator has [another file](#a-windows-machine) than other accounts |
| was not found over SSH | Add the program's folder to `PATH` in `~/.zshrc` (zsh) or `~/.bashrc` (bash) there. The line shows the `PATH` we saw. Windows: add it to `Path` under Environment Variables, then `Restart-Service sshd` as administrator |
| node is too old | Install node 20 or newer there |
| is not signed in over SSH | The line has the sign-in command for that client. A key in a variable, such as `GEMINI_API_KEY` with `modelProvider`, or `CLAUDE_CODE_OAUTH_TOKEN`, can work although a status command says no: then the test task decides |
| ended when the connection dropped | Linux: `sudo loginctl enable-linger <user>`. If that is not enough: `KillUserProcesses=no` in `/etc/systemd/logind.conf`. Windows: the next row |
| could not be started outside the SSH session | Windows, in PowerShell as administrator: `Set-Service winmgmt -StartupType Automatic; Start-Service winmgmt`. If it runs already, a security program can be what stops it: allow `node.exe` there |
| The identity has changed | A new system on it, or another machine. If you know why: `remove`, then `add` |
| the branch here has commits that the start commit does not have, or: already used by worktree | An earlier run of the task is left there. `ravenseat machines sync` brings its work home. If that cannot be done, for a run that was refused or whose attempt was closed: the same message names the command that throws it away |
| the disk there is full | The client has ended, but how it ended cannot be written. Make space there yourself: we delete nothing. Then `ravenseat machines sync`, or wait for the timer. A task that was done is then shown as crashed, since how it ended is lost |

## What is protected, and what is not

Protected:

- Each call goes only to a machine with the fingerprint you approved.
- The key works only for that machine, and its line there turns off forwarding.
- Work that comes home is checked as commits on the task's own branch, and waits for your yes before it is merged.

Not protected:

- What the agent does there: it can use the network, and every file and login of its account.
- Your code there, from anyone who can read that account.
- The key on this computer has no password. Who can read your home folder can sign in there as that user.
- The yes is asked for the tip of the work that came home. An older commit you merge by hand, or work that is rebased, is not recognised
  as work from another machine.

## Terms

Read the terms of the client you use. We draw no conclusion about what your plan allows.

- Claude Code: [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance),
  [Consumer Terms](https://www.anthropic.com/legal/consumer-terms), [Commercial Terms](https://www.anthropic.com/legal/commercial-terms),
  [Usage Policy](https://www.anthropic.com/legal/aup)
- Codex: [Terms and policies](https://openai.com/policies/)
- Antigravity: [Terms of Service](https://antigravity.google/terms)

## Remove a machine

```bash
ravenseat machines remove mac-mini
```

It is refused while a task runs there or its work is not home. When a task still runs there that this computer no longer knows, it prints
the command that stops it: `ravenseat machines stop <run id> --machine <name>`. That command says what work is left there, and brings
nothing home. Then run `remove` again. It deletes our folder and our key line there, and the key and the
settings here. Our folder can also hold ended runs with work that is not home. `remove` names each of them and then deletes it, without a question.
If the machine cannot be reached, the local side is removed and it prints what is left for you to delete there.

**The clients' own session logs in that account stay, and can hold parts of your code.** They are in the client's folder there, such as
`~/.claude/projects` (Claude Code), `~/.codex/sessions` (Codex) and `~/.gemini/antigravity-cli` (Antigravity). Delete them there yourself
if you want them gone; those folders can also hold sessions that are not from Ravenseat.

Remove your machines before you remove the plugin itself: their settings are in `~/.ravenseat/machines/`, not in the project.

## What is not tried

- a real Mac or Linux machine, with any of the three clients
- more than 50 tasks in one command, or real clients side by side on one machine
- macOS at all: its tests run only in a weekly job, and until that job is green a Mac is not a proven worker
- whether a real client leaves something running after `stop`. `stop` and the time limit of 4 hours also end what the client started in a
  session of its own. Not ended: a process in its own session whose parent had already ended, since nothing shows that it is from the task,
  and what a client leaves behind when it ends by itself
- whether a client that is signed in at the screen of a Mac is signed in over SSH too
- the `enable-linger` advice. It is from general knowledge of systemd
- a Windows machine over its real SSH server. What is tried, on one Windows 11 PC: the worker with real processes and real git, two tasks at once and a third
  that starts by itself, in folders with spaces, through a stand-in for the SSH server that runs each command with cmd or PowerShell and ends all that the
  session started. Not tried there: a real client, an account that is not an administrator, Windows 10, and the lines for `administrators_authorized_keys`
- that the SSH server in Windows ends what a session started. Microsoft's pages do not say it. How to turn the server on, its shell, and the file for
  administrators with its rights are from Microsoft's pages, read on 28 December 2026
- on Windows, a process whose parent had already ended when we looked is not ended by `stop`
