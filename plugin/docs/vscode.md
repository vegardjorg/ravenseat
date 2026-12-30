# Ravenseat in VS Code

There is no Ravenseat extension for VS Code. You use the terminal, the board in your browser, and the two things below.

## Open files from the board in VS Code

Set `board.editor` to `vscode`, in Settings on the board or with:

```
ravenseat settings set board.editor vscode
```

A `file:line` in a review finding, a merge conflict file and an owned file in a task's details are then links that open in VS Code.
`cursor` and `zed` work the same way.

## Ravenseat commands as VS Code tasks

Save this as `.vscode/tasks.json` in your project. If you have that file already, add the three tasks to its list.

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "Ravenseat: show the queue",
      "type": "shell",
      "command": "ravenseat show",
      "problemMatcher": []
    },
    {
      "label": "Ravenseat: what waits on me",
      "type": "shell",
      "command": "ravenseat decide",
      "problemMatcher": []
    },
    {
      "label": "Ravenseat: open the board",
      "type": "shell",
      "command": "ravenseat board open",
      "problemMatcher": []
    }
  ]
}
```

Run one with **Terminal > Run Task**. "Open the board" opens a board that is already running.

The tasks need `ravenseat` on the PATH of your own terminal. With the Claude Code plugin alone it is only there inside Claude Code. Run
`node scripts/install.mjs --user` in a copy of the Ravenseat repo, then restart VS Code. In a vendored install, write
`node scripts/orchestrator/ravenseat.mjs` instead of `ravenseat`.
