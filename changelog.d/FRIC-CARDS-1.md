Changed: a delivery with red gates is no longer listed as waiting on you, since the orchestrator starts its fix round
Fixed: a task in a new fix round is called long-running by that round's time, not from its first start
Changed: `resume --answer` is no longer refused by a file question that is not answered yet; an answered grant whose files are not owned still refuses
Fixed: `--help` as the last word of a queue command, such as `ravenseat plan cleanup --help`, prints the help instead of running the command
