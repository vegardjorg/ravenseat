---
title: Back up the queue and the plans
category: security
priority: low
when: off:backup
content_min: 1
action: ask
why: The queue, the plans, the missions and your answers live only on this computer, ignored by git. The backup copies them every 6 hours to a private repo of their own or to a folder on another disk. Known keys are masked, and the time log and key files never go in. Turn it on under Settings, Backup, or with ravenseat backup on.
---

## Ask Claude

Help me turn on the backup of the queue. It is also under Settings, Backup on the board.

1. Ask me where it goes: a private repo of its own (not this project's repo), or a folder on another disk.
2. Run `ravenseat backup on <repo or path>` without `--yes` first, and show me what it says goes in and what never does.
3. Run it again with `--yes` only when I say yes, then `ravenseat backup status`.
