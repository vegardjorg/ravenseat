Fixed: the owner record shell check reads a brace list and a Windows 8.3 short name (RUNNER~1) as the paths they stand for, so a write far from the transcript folder and the spent record no longer asks or is denied; a variable, a substitution, xargs or a leading ~N still asks.
Fixed: an owner line that answers a question with everyday words ("Yes, add it to the plan for Q-12") passes resolve on the id it names; a command word right before an id still binds the line to that command.
Fixed: a hyphenated label in a label flag (--area front-end, --class ci-watch) is no longer read as an id the owner line has to name.
Hardened: an owner entry a lost dequeue left in the input queue stops holding owner calls after 10 minutes, as it already did for queue steps.
