# Several projects on one PC

Each project has its own queue and its own limit on running tasks. With three projects at 5 each, 15 tasks can run at once, and that is
more than most PCs take. The plugin `fair-share` gives them one number to share.

## Set it up

Do this in each project:

1. Turn the plugin on:

   ```bash
   ravenseat plugins enable fair-share
   ```

2. Let it decide the number of tracks: say yes when enable asks in your terminal, or add this to the project's `queue.config.json`:

   ```json
   "pluginDecides": { "slots": "fair-share" }
   ```

The number is 5 for the whole PC. Change it from any of the projects:

```bash
ravenseat fair-share limit 6
```

It can be 1 to 20, and each project uses it from its next `ravenseat fill`.

## How the number is shared

- **Equal parts.** Each project with tasks that can start gets the same. With 5 and three projects that is 2, 2 and 1, and the one that has
  waited longest is first in line for the extra ones.
- **Unused parts are lent out.** With work in only one project, that project can use all 5.
- **A lent track comes back when its task ends.** Nothing that runs is ever stopped.
- **Your own limit still counts.** A project never gets more than its own `maxConcurrent`.

`ravenseat fair-share status` shows each project: what runs, what waits, its part and when it was last seen. `--json` gives the same for a
script. "Waiting" is the tasks that could start now, not those that wait for another task or for you.

## It is a soft limit

- **A project always gets at least one track**, also when the others use the whole number. So three projects can be at 7 for a while with the
  number 5. No project is ever starved.
- `ravenseat start` and `fill --ids` do not ask. They use the answer from the last fill, which can be old.
- It counts tasks, not how heavy they are. The memory guard still holds back new starts when the PC is low on memory.
- A project without the plugin is not counted.

## When a project is closed or something is wrong

A project counts for 30 minutes after it was last seen. While its pulse (`ravenseat wait`) runs, the plugin counts it again every 2 minutes, so
a long task keeps its track. It is also counted when a task changes status, an agent starts or ends, or a gate is done. When you close
the session or turn the plugin off, the project stops counting after 30 minutes. A crash in one project never keeps the others from starting.

| What is wrong | What happens |
|---|---|
| a project's file is damaged | that project is left out, and `status` names the file. Its own Ravenseat writes it again |
| the shared numbers are busy for more than 3 seconds, the folder cannot be used, or the number is damaged | the project uses its own limit for that fill. `fill` says so, and `hooks.log` has the reason |
| the PC's clock was changed | a file with a time more than 30 minutes away does not count until its project writes it again |

## What it stores

One small file per project in `~/.ravenseat/fair-share/`: the project's name and folder, a few counts and times. No task titles. Nothing is
sent anywhere, and a project only writes its own file and the shared number.

To stop, run `ravenseat plugins disable fair-share` and take the `pluginDecides` line out again if disable did not. You can delete the folder when no
project uses it.
