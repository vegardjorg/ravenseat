# Legacy plugins

Small scripts that used to ship with Ravenseat. They are **no longer kept up**: no fixes and no new features. They are
only in this repository, not in what you install, and `ravenseat plugins enable` does not turn them on.

| File | Sends | Replaced by |
|---|---|---|
| `notify-discord.mjs` | a count to a Discord webhook | [`discord`](../plugin/docs/queue/plugins.md#discord), which needs more setup: your own bot, and pairing |
| `slack-queue-idle.mjs` | a count to a Slack webhook | [`slack`](../plugin/docs/queue/plugins.md#slack), which needs more setup: your own Slack app, and pairing |
| `ntfy-owner-needed.mjs` | a count to an ntfy topic | [`ntfy`](../plugin/docs/queue/plugins.md#ntfy), with the same `NTFY_TOPIC` |
| `jira-sync.mjs` | each new task as a Jira issue, then its merge and push | [`jira`](../plugin/docs/queue/plugins.md#issues-from-your-tasks) with `JIRA_CREATE=on`, which uses the links this one stored. It comments the merge, not the push |
| `linear-sync.mjs` | each new task as a Linear issue, then its merge and push | [`linear`](../plugin/docs/queue/plugins.md#issues-from-your-tasks) with `LINEAR_CREATE=on`, in the same way |

## Use one anyway

You set it up by hand, as [a hook of your own](../plugin/docs/queue/user-hooks.md#set-a-hook):

1. Read the script, then copy it to `.ravenseat/hooks/` in your project. Keep its name.
2. Add it under its events in `queue.config.json`. For Discord:

   ```json
   {
     "hooks": {
       "owner.needed": [{ "cmd": ["node", ".ravenseat/hooks/notify-discord.mjs"] }],
       "queue.idle": [{ "cmd": ["node", ".ravenseat/hooks/notify-discord.mjs"] }]
     }
   }
   ```

   `slack-queue-idle.mjs` takes the same two events. `ntfy-owner-needed.mjs` takes only `owner.needed`.
   `jira-sync.mjs` and `linear-sync.mjs` take `task.added`, `after.merge` and `after.push`.
3. Set its address or token as an environment variable, never in a file in the project: `DISCORD_WEBHOOK_URL`, `SLACK_WEBHOOK_URL`
   or `NTFY_TOPIC`. The top of `jira-sync.mjs` and `linear-sync.mjs` names theirs.
4. Open a new terminal and run `ravenseat hooks test owner.needed`. This sends a real message. For the last two it is
   `ravenseat hooks test task.added`, which makes a real issue: delete it afterwards.

`ravenseat plugins` lists the copy and names the plugin that replaces it. To turn it off, run
`ravenseat plugins disable notify-discord` (or the name of the one you use). The file stays.
