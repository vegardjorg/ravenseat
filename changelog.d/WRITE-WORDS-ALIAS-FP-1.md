Fixed: PowerShell's short write aliases (ri, sc, mi and the rest) count as a write only where a command starts, so a script variable with the same name no longer refuses a read of a queue file.
