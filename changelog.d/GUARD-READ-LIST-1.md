Fixed: a read-only PowerShell pipeline that builds a `[pscustomobject]` row per item is no longer held, and a dot call of a variable (`. $c`) is held as `& $c` already was.
