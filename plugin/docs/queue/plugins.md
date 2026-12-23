# Ravenseat plugins

A Ravenseat plugin is a [user hook](user-hooks.md) in its own folder, with a small file that says what it is. It is not a
Claude Code plugin. What the script gets on stdin and may answer is the same as for any hook: see
[User hooks](user-hooks.md#the-contract-ravenseathookv1). A single-file hook with an entry in `queue.config.json` needs
no change.

```
.ravenseat/hooks/slack-merged/
  ravenseat-plugin.json
  index.mjs
```

## Commands

- `ravenseat plugins` lists the hooks that are set and the installed plugins: title, version, events, on or off, and the
  names of required environment variables that are not set. A value is never printed.
- `ravenseat plugins enable <name>` adds one entry per event to `queue.config.json`. Nothing runs. Add `--block` for a
  plugin with `canBlock`. Run it again after an update that changes `events`: it adds the new entries and removes its own
  on events the file no longer names.
- `ravenseat plugins disable <name>` removes those entries and keeps the folder.
- `ravenseat plugins test <event>` runs the event's hooks now.

`ravenseat hooks` is the same command. The names of the shipped samples work too.

## The file: `ravenseat-plugin.json`

```json
{
  "format": 1,
  "name": "slack-merged",
  "version": "1.0.0",
  "title": "Slack message on merge",
  "description": "Posts the task's title to a channel.",
  "category": "notify",
  "run": ["node", "index.mjs"],
  "events": ["after.merge"],
  "env": [{ "name": "SLACK_WEBHOOK_URL", "required": true, "help": "A Slack incoming webhook URL" }]
}
```

| Field | Required | What it is |
|---|---|---|
| `format` | yes | `1`. A higher number is refused with a line that says to update Ravenseat. |
| `name` | yes | Lower case letters, digits and `-`, at most 40. The same as the folder's name, and not the name of a shipped sample. It is the plugin's name in the list, the config and the log. |
| `version` | yes | A short text such as `1.0.0`. |
| `title` | yes | One line for the list. |
| `run` | yes | The program, the script, then any arguments. The script is a relative path with `/`, read from the plugin's own folder. The arguments are passed as they are. The working folder is the project root (the new worktree for `worktree.created`). |
| `events` | yes | Event names, groups or `"*"`: see [Events](#events). |
| `timeoutSec` | no | Stop the script after this many seconds: 30 by default, 600 at most. |
| `description`, `author`, `homepage` | no | Text. `homepage` starts with `https://` or `http://`. |
| `category` | no | `notify`, `issues`, `checks`, `setup` or `other` (the default). |
| `env` | no | The environment variables it reads: `name`, `required` (default false) and `help`. Never put a value here. |
| `canBlock` | no | `true` when the script reads `--block` and then answers `block`. It is a description, not a limit: a plugin on `before.merge` or `worktree.created` can stop that step with or without it, and the list and `enable` say so. |
| `needs` | no | The features it cannot work without, as a list of words. A plugin with a word your Ravenseat does not know cannot be turned on. This version knows none yet. |
| `wants` | no | The powers it would like: `"approve"` or `{ "power": "approve", "why": "..." }`. See [Powers](#powers). |
| `board` | no | Reserved: `{ "panels": [], "pages": [] }`. Parts here are never run by this version. |

Unknown fields are ignored.

## Events

- A name, such as `after.merge`: one of [the events](user-hooks.md#the-events).
- A group, such as `gate.*`, or `"*"` for everything. These only watch. A step that waits for the plugin (`before.merge`,
  `worktree.created`, `task.added`) must be named in full.

This version sends only the events in that list, by name. Any other name, a group or `"*"` is allowed and is shown as
needing a newer Ravenseat. The plugin still gets the events that are named and known; with none of those it cannot be
turned on.

## What is refused

A plugin with an error gets one line in `ravenseat plugins`, cannot be turned on, and does not hide the others:

- the file is missing or is not valid JSON, or a field is wrong
- the script is an absolute path, is outside the plugin's folder, is missing, or is reached through a link
- `run` holds control, format or invisible characters, such as escape codes, line breaks or text direction marks
- another plugin already has the name

The check is made when you list and turn on. A plugin that is already on runs from its entry in `queue.config.json`, so
`disable` works also when the file is broken.

## Powers

The file never turns a power on by itself. Only your yes does, and it is stored in `queue.config.json`: add `may` to the
plugin's entry there, see [Powers](user-hooks.md#powers). A power word this version does not know is shown as needing a
newer Ravenseat; do not put it in `may`.

A plugin runs with your rights, your environment and your tokens. Read one from someone else before you turn it on.
