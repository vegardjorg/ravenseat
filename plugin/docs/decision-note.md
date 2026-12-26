# Decision section for a large plan

One page of thinking before a large build, not a ceremony. It asks the questions people skip when they are keen to
build: is this a real need, what does done look like, what is out, what else could we do, what will it cost, when do we
stop, and what is the strongest case against it. Write it in plain words; a line or two per heading is often enough.

Ask Claude to draft it with `/plans <id>`, then correct what it got wrong. [A filled-in example](#a-filled-in-example) is
at the bottom.

| | |
|---|---|
| Applies to | A plan of size L or XL, or one that touches a sensitive zone (catalog kind `zone`) |
| Where it goes | A section in the plan's own investigation document. No new document type |
| Linked as | A source with role `decision` on the plan entry, with the section as anchor |
| Checked by | `ravenseat plan get` (Decision: missing, incomplete, skipped or done) and `plan edit … maturity=ready` |
| Settings | `plans.readyCheck` (`advisory`; `block` refuses the edit, `off` says nothing) |

## How to use it

1. `/plans <id>` writes the section for an L, XL or zone plan, as part of the investigation document (copy the
   headings below; the check looks for them by name, as markdown headings or bold labels).
2. Link it: `ravenseat plan edit <id> --set '{"sources":[…, {"path":"docs/plan.md","anchor":"§ 9","role":"decision"}]}'`
   (the whole list, the old sources included).
3. `plan get <id>` says `Decision: done` when every heading is there. Setting the plan to `ready` without them prints
   one WARNING with what is missing (or is refused in `block` mode).
4. Not worth it for this plan? Record why: `ravenseat plan edit <id> --skip-decision "<one sentence>"`. The skip is
   shown on the plan, so it stays a visible choice.

## The headings

Copy these under one heading of your own (for example `## 9. Decision`).

```markdown
### Need and evidence
Who has the problem, and how do we know? An idea is not a need: name the request, the incident or the measurement.

### Success measure
What will be true when it works, and how will we see it? One or two measurable lines.

### Non-goals
What this plan will not do, even though someone might expect it.

### Alternatives
At least: do not build it, buy or integrate something, and the smallest version that would help.

### Cost
Tracks and hours (the plan's size), and what gets pushed back while this is built.

### Stop criteria
A state plus a date: "if <this> is not true by <date>, we stop or rethink".

### Strongest case against
Assume the plan failed three months from now. Why did it fail? (A premortem: write the honest reasons.)

### Cheapest test
The smallest experiment that would show we are wrong before most of the work is done.

### Reversibility
Only when the plan touches a sensitive zone. What will be built on this; what would going back cost in three months;
can it sit behind an interface, a flag, a versioned contract or an expand-and-contract step; what is the cheapest
experiment; which invariants must hold.
```

## A filled-in example

The question: should the habit tracker send reminder emails before a 14-day trial ends? The project and its numbers are
made up. The example is a table so that copying the template above gives you one set of headings.

| Heading | What the owner wrote |
|---|---|
| Need and evidence | Four people wrote to support last month because their access had stopped. We do not know yet whether they forgot the date or had already decided to leave. |
| Success measure | At most one such message in the first month with reminders. |
| Non-goals | No emails to existing subscribers. No marketing. The trial stays 14 days. |
| Alternatives | Wait, and count the messages for one more month. Show the days left inside the app. Use the payment provider's own reminder, if it has one. |
| Cost | Size L, about 7 tracks. The new signup page waits meanwhile. |
| Stop criteria | If support still gets more than two such messages a month by 1 March, we turn the reminders off and rethink. |
| Strongest case against | It is three months later and nobody converts because of an email. People who forgot the trial were not using the app, and we now maintain an email system for them. |
| Cheapest test | Write by hand to everyone whose trial ends next week. Ask whether they knew. If most did, do not build this. |
| Reversibility | Needed here only because this project has an accepted [sensitive zone](catalog.md#sensitive-zones) for customer email. A sent email cannot be taken back, so sending sits behind a flag. Turning it off stops the next one. Nobody gets the same reminder twice. |

Without that zone, the first eight headings are enough. The answer to the cheapest test may be "do not build it", and
then the note has done its job.
