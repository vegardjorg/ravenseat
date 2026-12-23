Fixed: a security audit finding that nobody checked again stays listed as not checked again over several runs, and `ravenseat audit report` says PARTIAL when files were left out with `--exclude`, as the board does.
Fixed: `ravenseat plugins test` reads a valid answer when a setting such as X_AUTH_ENABLED=true is set, and `ravenseat calibrate` leaves out the time the machine slept.
