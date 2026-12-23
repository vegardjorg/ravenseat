---
title: Go through the code with a security checklist
category: security
priority: low
when: has-git, known-stack
action: ask
why: A review reads what changed. The security audit goes through code that is already there, unit by unit, with a checklist, and remembers what it looked at, so a later run says what is new, fixed or not checked again. It starts review agents and uses many tokens, so begin with one folder. One run never says that the code is clean. The board shows the coverage and the findings under In place.
---

## Ask Claude

Run `/ravenseat:review audit`. Ask me first which area it shall look at: one folder, or the whole repo. Tell me how many units that gives before any agent starts, and suggest a smaller area when there are more than about 30. If the last run is not finished, ask me if you shall go on with it. When it stops, tell me how many units are done, shallow, blocked and deferred, which findings are open, and how many tokens the agents used. Change no code.
