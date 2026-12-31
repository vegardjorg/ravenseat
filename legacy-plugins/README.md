# Legacy plugins

Small notification scripts that used to ship with Ravenseat. They are **no longer kept up**: no fixes and no new features. They are
only in this repository, not in what you install, and `ravenseat plugins enable` does not turn them on.

| File | Sends | Replaced by |
|---|---|---|
| `notify-discord.mjs` | a count to a Discord webhook | [`discord`](../plugin/docs/queue/plugins.md#discord), which needs more setup: your own bot, and pairing |
| `slack-queue-idle.mjs` | a count to a Slack webhook | [`slack`](../plugin/docs/queue/plugins.md#slack), which needs more setup: your own Slack app, and pairing |
| `ntfy-owner-needed.mjs` | a count to an ntfy topic | [`ntfy`](../plugin/docs/queue/plugins.md#ntfy), with the same `NTFY_TOPIC` |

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
3. Set its address as an environment variable, never in a file in the project: `DISCORD_WEBHOOK_URL`, `SLACK_WEBHOOK_URL` or `NTFY_TOPIC`.
4. Open a new terminal and run `ravenseat hooks test owner.needed`. This sends a real message.

`ravenseat plugins` lists the copy and names the plugin that replaces it. To turn it off, run
`ravenseat plugins disable notify-discord` (or the name of the one you use). The file stays.
