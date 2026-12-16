Changed: one engine parks, continues and ends auto parks: auto-unblock runs first each pulse and the autonomy hold step only resumes an idle merged partial, so two park paths can no longer disagree.
Fixed: a park whose end comes while another task holds one of its files stays parked with its files released (a PARK END WAITS line), and is claimed again once that task is done, so two tasks never own one file; this also holds with autonomy.transitions off.
Fixed: a review task whose reviewer still runs is not auto parked.
Fixed: the CLEARED line of a fix-cap park names the owner's answer, and a task skipped by a recent hand continue shows its AUTO-PARK SKIPPED line under a full review limit too.
Fixed: a new park by hand ends the skip a hand continue left on the task.
Hardened: add, import and pick refuse a `parked.by` reserved for the auto park (`auto-unblock`, `autonomy`); an edit that keeps the task's own auto park as it is passes.
Changed: the pulse shows the state of a cut-off or running batch run.
Changed: every auto-unblock edit writes an auto-transition audit event.
Fixed: `edit` and the board's edit form work again on an auto-parked task; an edit that writes a reserved park label is still refused.
Hardened: an agent that starts late on an auto-parked task takes its files back only when no other active task holds one; otherwise the task waits with its files released and claims them once the holder is done.
Fixed: a round reservation past its reservation time no longer keeps a task from the auto park.
Fixed: fill ends an expired park with the same claim check as the pulse: a review task whose file another task took waits with its files released instead of claiming it too.
Fixed: a late-started agent whose files were taken meanwhile gives its own ACTION LATE START line naming the agent and the holder, instead of an owner-wait line.
Hardened: `resolve --by` with a name reserved for the auto park is refused before anything is resolved, so a Stop, Adjust or Rewrite answer is never lost.
