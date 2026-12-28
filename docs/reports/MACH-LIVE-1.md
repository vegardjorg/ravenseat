# MACH-LIVE-1: a full round against a Linux machine in a container

Date: 27.12.2026. This computer: Windows 11, Docker 29.10.1, node 24.16.0. The container: Debian 12, OpenSSH 9.2p1, git 2.39.5,
node 22.24.0. How to make it again: `tools/machines-live/README.md`.

## Verdict

**The plugin `machines` works against a real SSH server on Linux.** Set up, send, follow, bring home, stop and remove did what the page
`plugin/docs/machines.md` says, also after a dropped connection, a killed follower and a restarted machine. After a changed host key
nothing was let in.

**It is not proof for a Mac or for a real client.** The client was a stand-in script, and the connection never left this computer.

Four faults were seen. One was fixed here, and the other three later the same day (MACH-FAULTS-1), each with a new try in a container:

| Fault | What happens | State |
|---|---|---|
| Commits outside the task's branch | A clean run was removed there, and nothing named those commits. Without a branch they were lost with the run. A branch the client had made stayed in the project's shared repo there | Fixed: they are named and the run stays, with a test and a new live try. After that try, the saved report names them too and work in `git stash` counts (`launch.mjs`, `worker.mjs`): in tests only |
| Full disk | A run whose client has ended is shown as running until there is space, and nothing here names the disk | Fixed (PL-FINDING-543). Tried again in a container with a 24 MB disk: `status` and `sync` said "not home ... the disk there is full", not running. After the file was deleted, `sync` brought its commit and one WIP commit home as `crashed` |
| A process in its own session | One that the client starts that way lives on after `stop` | Fixed (PL-FINDING-544). Tried again: `stop` and the time limit ended it, also one that ignores the soft signal. A process that was not from the run lived on. Still not ended: one whose parent had ended before the stop |
| `remove` after `run.json` was deleted | It points at `sync`, which finds nothing, for as long as the old client runs | Fixed (PL-FINDING-545). Tried again: `remove` named the run and `machines stop T-2-a1 --machine box`. That stopped it and named its work, and the next `remove` named it again and went through |

## How it was run

- **The main round had no network.** `docker inspect -f {{.HostConfig.NetworkMode}} dd3d161fd9db` said `none`, with no mount and no port. The
  container for the full disk said `none` too (seen by hand, output not saved). Only the image build and the step with a port had a route out.
- **SSH went through a `ProxyCommand` line in the generated config:** `docker exec -i <id> //usr/sbin/sshd -i -E //var/log/sshd.log`. It
  worked. The double slash keeps Git Bash from changing the path.
- **The commands are the plugin's own entry,** `node index.mjs <command>`, with a temporary home, project and queue. Two parts were not that:
  - `add` was called as a function when a machine was new, so that a wrapper could put the line in the config.
  - A task was sent with the event `launch` and a launch file, which is what `ravenseat start <id> --machine <name>` gives the plugin. That
    command itself was not run: a track may not turn a plugin on.

`machines` below is short for `ravenseat machines`.

## Tried

| Step | Command | Result | |
|---|---|---|---|
| Add, no fingerprint | `machines add box ola@box.invalid` | Exit 1. Showed `SHA256:zhNFGpq6...`, the same as `ssh-keygen -lf` in the container, and "If an assistant runs this: show the fingerprint to the user and wait for their yes." Nothing was stored | tried, ok |
| Add, wrong fingerprint | the same with `--fingerprint SHA256:AAAA...` | Exit 1. "This is NOT the fingerprint you gave". Nothing was stored | tried, ok |
| Add, right fingerprint | the same with the right one | Exit 0. "Our key line was added there with your own SSH sign-in." "It started, survived a dropped connection and came home." | tried, ok |
| The key line, file without a last line break | `authorized_keys` before and after | The user's own line stayed whole, and ours came on a line of its own | tried, ok |
| Add again | `machines add box ola@box.invalid` | Exit 0, no new test task. One line of ours | tried, ok |
| Add with the pasted line | in the step with a port | Exit 1 and the line to paste. After pasting it: exit 0 | tried, ok |
| Send, follow, receive | launch T-1 | `outcome: done`, 1 commit on the branch here, the report here, the run removed there | tried, ok |
| Merge hold, no answer and no | `mergeStop` on T-1 in the temporary queue | "waits for the owner's answer to T-1.machine-merge"; then `the owner's answer ... is "Do not merge"` | tried, ok |
| Merge hold, yes | the same, with test answers | A yes recorded by an agent does not count. One recorded as the owner's lets it through | tried, ok |
| Merge hold, the merge commands | `vitest run queueAttemptReceive.test.ts -t "another machine"` | 2 passed: `receive`, `resolve` and `merge` in a test queue, not on the container's branch | tried in the test only |
| Dropped connection | `pkill -9 -f '[s]shd: ola'` in the container | 0 sshd left, the client alive. Then `done`, events `one, two` once each | tried, ok |
| Killed follower, sync | the follower killed, `machines status`, `machines sync` | "NOT followed", then "ended (done), and the machine is free." Each event once | tried, ok |
| Stop | `machines stop T-4` | "ended (stopped), 2 commit(s) came home": its commit and one WIP commit. No client left | tried, ok |
| Stop, a process in its own session | `machines stop T-5` | "ended (stopped)", but the process still ran and wrote 3 s later | tried, **fault** |
| Restart in mid-run | `docker restart -t 0 <id>` | `crashed`. The commit and the half-done file (as a WIP commit) came home | tried, ok |
| New host key | see below | `not-home`, "The identity of box has changed". No command got in | tried, ok |
| Branch not built on the sent commit | launch T-7 | `refused-work`. The branch here did not move; the work is kept as `refs/ravenseat/machines/T-7-a1` and there | tried, ok |
| Commits on no branch, or another one | launch S-1 and S-2, before the fix | `done`, and the run was removed there. The commits were not named. S-2's branch `side` was still in the shared repo there | tried, **fault** |
| The same after the fix | launch R-1 and R-2 | `done`, "commits that are not on the task's branch: no branch (1)" and "side-R (1)" in the run's state here, not yet in the saved report. The run stays until `--discard`. The branch `side-R` was still in the shared repo after that; `machines remove` deletes the repo | tried, ok |
| Full disk in mid-run | a 24 MB tmpfs, launch D-1 | The client saw `ENOSPC` and ended. `machines sync` said "running 88 s ... last contact 1 s ago"; `state` and `stop` there said `ENOSPC` (seen by hand, output not saved). After the file was deleted: `crashed`, its commit came home | tried, **fault** |
| Full disk before the start | launch D-4 | `failed-start`, "git init failed: ... failed to write new configuration file". Nothing left there, and the next start worked | tried, ok |
| Two tasks to one machine | launch T-9 while T-8 ran | Exit 1. "box still has T-8-a1. Next: ravenseat machines sync". After T-8 it was sent and came home | tried, ok |
| A local task beside it | a commit in the worktree of L-1 while T-8 ran | Both ended well. The merge hold stops T-8 and not L-1. L-1 was a plain process, not an agent | tried, ok |
| Remove, another identity | `machines remove box` | Refused while T-10 was not home. After `run.json` was deleted: exit 1, removed here, and it printed the folder and the line to delete there | tried, ok |
| Remove, while the old client ran | add again, `machines remove box` | "A task runs on box ... First: ravenseat machines sync". `sync`: "Nothing runs on another machine." | tried, **fault** |
| Remove | `machines remove box` | Exit 0. "box is removed, there and here." See below | tried, ok |
| A real TCP connection | port 52022 on 127.0.0.1, with Windows' own OpenSSH 9.5p2 | Add, one task and remove worked. The log: "Accepted publickey for ola from 172.17.0.1" | tried, ok |

The three rows with **fault** that are not about commits show the round before the fix. The new try is in the table under Verdict. The time limit was
tried with `worker.mjs` alone in the container, with a limit of 4 seconds, and there the `ps` call for macOS gave the same processes on Linux.

### After a changed host key

The keys in the container were made again while T-10 ran, and the open connection was cut. The follower, `sync`, a new launch and `remove`
then tried to connect. The SSH server's whole log from that moment, sorted and counted:

```
5 Connection closed by UNKNOWN port 65535 [preauth]
5 Connection from UNKNOWN port 65535 on UNKNOWN port 65535
```

`[preauth]` means that the connection ended before anyone signed in. There is no `Accepted publickey` and no `Starting session`, which this
log has for every call that gets in.

### After remove

| Where | Before | After |
|---|---|---|
| `~/.ravenseat-worker` there | the folder of this computer | `No such file or directory` |
| `~/.ssh/authorized_keys` there, mode 600 | the user's own line and ours | the user's own line, and one empty line |
| `~/.ravenseat/machines` here | `box` | only `.gitignore` and `.main-id` |

The empty line is the line break that `add` puts before its line. It does no harm.

### Mistakes in the test itself

Not faults in the plugin: the first containers for the disk and the port were set up wrong (the owner of the home folder, and a path that Git
Bash changed) and were made again. The first cut in the dropped-connection step also ended its own shell, so it was done again with a count
before and after.

## Not tried

- **macOS was not tried**, and neither was the **keychain**. The macOS tests of `worker.mjs` run only in the weekly CI job. Until that job is
  green, a Mac is not a proven worker.
- **A real client was not tried**: not Claude Code, Codex or Antigravity, and no real login. So it is not known if one of them leaves a
  process behind after `stop`. The stand-in shows only that it can happen, and that what is still below the client is ended.
- **A real network was not tried**: no Wi-Fi, no sleep, no other computer.
- The plugin's timer, and a merge after the owner's yes. The rest of the way was tried on 28.12, see below.
- systemd and `enable-linger`: the container has no systemd.

## 28.12: the whole way, as a user goes it

On main `2b92cb43b`, from a new project on Windows, with `plugins enable machines`, `machines add` and `start <id> --machine <name>`. The same
container, on port 22 of this computer only, with the stand-in client.

- `add` showed the fingerprint, stopped until it was given, printed the line to paste, and was ready after the test task.
- The first task started, came home as one commit, and `receive` asked for the merge. `merge` stopped until the owner answers.
- While it ran, the three panels showed the task, the last step, one commit, and the load, memory and disk of the machine.
- The container was stopped in the middle of a second task. The panel said "no, last answered 35 s ago". After it was started again, the
  commit came home by itself, and `pulse-check` said that the client had crashed and which command goes on. `ravenseat show` still said
  "running" until that check.
- `remove` cleaned both sides.

## Later, on a real Mac

1. Wait for a green weekly macOS job.
2. Make a separate account on the Mac. Turn on System Settings > General > Sharing > Remote Login for it.
3. In that account install git, node 20 or newer and one client, and sign in at the screen.
4. Here: `ravenseat plugins enable machines`, then `ravenseat machines add <name> <user@host>`. Compare the fingerprint on the Mac.
5. **Keychain:** note if `add` says that the client is signed in over SSH. Lock the keychain (`security lock-keychain`) and run a task. Then
   restart the Mac, do not sign in at the screen, and run one again.
6. **Real login:** send a small task with `ravenseat start <id> --machine <name>`, receive it, and answer the merge question once with no and
   once with yes.
7. **Stop:** give the client a task that starts a dev server and a test watcher, run `ravenseat machines stop <id>`, and look on the Mac with
   `ps -axo pid,ppid,pgid,command`. Do it once for each client.
8. **Sleep:** let the Mac sleep in mid-run and wake it; then the same with this computer.
9. **Wi-Fi:** turn Wi-Fi off for two minutes in mid-run, and change to another network once.
10. `ravenseat machines remove <name>`, then look for `~/.ravenseat-worker` and our line in `~/.ssh/authorized_keys`.
