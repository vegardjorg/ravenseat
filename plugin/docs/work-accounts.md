# Ravenseat on a work account

For Claude Team or Enterprise, and for pay per use through an API key, Amazon Bedrock, Google or Microsoft Foundry.

**Not tried by us:** nobody has run Ravenseat on a company account yet. This page follows Claude Code's documentation as
read on 2026-12-24, and the code. If something is different for you, please [report it](start-here.md#4-reporting-a-bug).

## Three questions first

1. **Does your employer allow it?** Ask whether you may use Claude Code on this code, and whether plugins from outside the company
   are allowed. A company can switch parts of a plugin off: see [Managed settings](#managed-settings-that-stop-ravenseat).
2. **Where do the requests go?** To the provider your company chose for Claude Code: Anthropic, Bedrock, Google, Microsoft
   Foundry or your own gateway. The agents Ravenseat starts use the same Claude Code and the same sign-in. Ravenseat has no
   login of its own: Claude Code signs in, and Ravenseat runs inside it.
3. **Who pays, and how?** Three numbers are easy to mix up:
   - **A subscription** (a plan with a fixed price) has usage limits. Ravenseat's dollar amounts are not what you pay for it.
   - **Ravenseat's estimate** is the measured use at list price. It is what the daily budget counts.
   - **The bill** for pay per use comes from the provider. Discounts, agreements and the cloud provider's own prices are not in
     Ravenseat's numbers, so check the bill there.

## Try it on one task

- **You need** Claude Code signed in on the work account, and a yes to question 1.
- **Pay per use:** [set a daily budget](#pay-per-use-set-a-daily-budget) before the first task.
- **First check:** run `ravenseat doctor`. Look for the row `managed`, which shows only when it has something to say. Then run one
  small task, and compare the day's use at your provider with Ravenseat's estimate.
- **What it changes:** Ravenseat works in your repository on your machine. It changes nothing in the company's account or its managed settings.
- **Turn it off:** `ravenseat pause --drain` stops new starts, and running tasks finish. To take it out of a
  project, run `claude plugin uninstall ravenseat@ravenseat --scope project` there; for other kinds of installs, see
  [the guide](guide.md#install). What you have used up to then is still billed.

## Pay per use: set a daily budget

`ravenseat limit dailyBudget <usd>` stops new tracks when the day's cost reaches the amount. It is off until you set it, so
set it before the first long run. Running tracks go on, so the day can end above the amount. `ravenseat limit dailyBudget off` removes it.

The amounts are worked out at list price. They are not your company's bill: discounts, agreements and the cloud provider's own prices
are not in them.

## Managed settings that stop Ravenseat

A company can control Claude Code with managed settings. Three of them matter here:

| Setting | What it does to Ravenseat | What to ask IT for |
|---|---|---|
| `allowManagedHooksOnly` | The hooks of ordinary plugins are off, so Ravenseat's guards (push, read, context, end gate) do not run | Enable the plugin in `enabledPlugins` in the managed settings; its hooks then run |
| `allowManagedPermissionRulesOnly` | Only the company's own permission rules count, so the ones Ravenseat writes have no effect and you can get more prompts | Add the rules you need to the managed settings |
| `strictKnownMarketplaces` | Only marketplaces the company has listed can be added | Put Ravenseat's marketplace on the list |

`ravenseat doctor` warns about the first two when they are in the managed settings **file** on your machine. It cannot see
settings that are delivered from the server or by device management (MDM), so no warning is no proof. Ask IT.

## Reference: accounts, cache and terms

The provider details below are from Claude Code's documentation as read on 2026-12-24. They can have changed since.

### What works on each account

| Account | The queue, gates and merge | Weekly quota in percent | Prompt cache Ravenseat reckons with |
|---|---|---|---|
| Pro, Max, Ultra (a personal plan) | yes | yes | 1 hour |
| Team, Enterprise (signed in with the plan) | should work, not tried | not documented by Claude Code | 1 hour |
| API key, token or a company gateway | should work, not tried | no | 5 minutes, detected |
| Bedrock, Google, Microsoft Foundry | should work, not tried | no | 5 minutes, detected |
| Claude Console sign-in without a key | should work, not tried | no | 1 hour, so set it to 5 minutes yourself |

- **The weekly quota** in percent is documented only for Pro, Max and Ultra. Elsewhere, do not count on the limits that read
  it; use a daily budget.
- **The prompt cache** decides how long a call waits for a test run
  ([the wait mode](queue/limits-and-safety.md#long-calls-the-wait-mode)). A Console sign-in shows in no environment
  variable, so put this in `queue.config.json`: `"wait": { "cacheTtlSec": 300 }`. That setting wins over what is detected.
- Ravenseat looks only at whether the variables for a key, a token or a gateway are set, and at whether the address is
  Anthropic's. It never prints their values.

### Terms

A person may sign in to Claude Code with their own plan. Those who build products or services use an API key or a supported
cloud provider. The documentation does not settle the case of a plugin that starts `claude -p` on a plan's sign-in, so ask
Anthropic if that matters to you. This is not legal advice.
