---
id: R
title: ready check (first turn, before you build)
always: true
---
1. Write the goal back in one line ("Goal as I read it: ...") and put it in the report summary.
2. Check that the owned files cover every file you will create or change, tests included. A gap goes in the report (a WIRE line or a finding); build the rest.
3. Check the work is not already on the base branch (git log -S, git grep). What is there, reuse, and say so in the report.
4. Name the one assumption that would waste the most work if wrong, and check it first.
5. Write the acceptance criteria as test names before the code (red first).
