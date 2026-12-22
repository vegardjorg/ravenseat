# Board QA (by hand)

A hand-run check of the board: pictures of every tab, and flows that click, type and wait like a user. It lives
outside the plugin and outside CI: Playwright is a dependency of this folder only, never of the repo.

## Run

```
node tools/board-qa/qa.mjs
```

There is no install step. When Playwright is missing, the run first installs the version pinned in this folder's
`package.json` into `tools/board-qa/node_modules` (it runs `npm install`, needs the network, and says so in one line).
It uses the installed Edge (or Chrome when Edge is missing); no browser is downloaded. A failed install exits 2 with
the npm error. To install ahead of time: `npm install --prefix tools/board-qa --no-package-lock`.

One run:

1. seeds the Pebble demo project (`seed-demo.mjs`) into a temp folder, turns the Timeline tab and the Cloud module on,
2. starts the board there on a free port with `--key-file` (the key is read from that file, never printed or saved),
3. layer 1: a still of every tab in `surfaces.json`, in light and dark at 1440 px, plus light at 390 px,
4. layer 2: every flow in `flows/`; each step takes a picture, and a console error or page error fails the step,
5. writes `runs/<date>_r<NN>/` with `katalog.json`, `notater.md`, the pictures (`L1_*`, `L2_*`), `board.log`,
   `setup.log` and a `trace_<flow>.zip` for each failed flow (open it with `npx playwright show-trace <file>` from
   this folder), then stops the board and removes the temp folder.

Exit code 0 means every still and flow was clean, 1 that something failed (see `notater.md`), 2 that the run could not start.

Options: `--only <text>` (only the flows whose name contains it), `--no-stills`, `--no-flows`, `--keep` (keep the
temp project), `--headed` (show the browser). `BOARD_QA_CHANNEL=chrome` picks the browser; `BOARD_QA_PLAYWRIGHT=<folder>`
uses a Playwright package installed elsewhere. `BOARD_QA_IGNORE=<regular expression>` lets errors that match pass (they
are still listed in `katalog.json` and `notater.md`), for a known bug that already has a task.

After a run, a reviewer (for example `ravenseat:reviewer-design`) reads the pictures and `katalog.json` and writes
findings in `notater.md`; findings go to the queue as ordinary tasks, nothing is fixed automatically.

`shoot.mjs` is the older no-install still tool (Edge over the DevTools protocol), now with a crash guard and waiting
for the data: `node tools/board-qa/shoot.mjs <board link with key> <out folder> < plan.json`.

## The flows

A flow file exports a list of `{ name, tab, why, run(q) }`. `q.step(label, action)` does one user step, takes the
picture and checks for errors; `q.expectVisible`, `q.expectHidden`, `q.expectText` and `q.check` are the assertions
(every flow makes at least one). See `qa.mjs` (`flowApi`).

Cross-tab flows:

| Flow | Why it is common |
|---|---|
| tabs-switch-all | Moving between the views is the first thing every user does. |
| tabs-resize-narrow | The board is used in a side window next to the terminal, so it must work narrow. |
| tabs-theme-switch | Light and dark are chosen in the settings; the choice must apply at once and stick. |
| tabs-waiting-on-you | What waits on the owner is the reason to open the board; the count must lead to the list. |
| task-open-and-close | Reading a card (mission, status, result) is the most common action on the board. |
| task-filter-project | Narrowing the board to one project is how a user finds their part of the queue. |
| task-dialog-palette | The command palette is the quickest way to a task or view; it must open and close cleanly. |
| keyboard-tab-through-top | Keyboard users reach every control with Tab, and the focus must be visible. |
| keyboard-enter-esc-card | Opening a card with Enter and closing it with Esc must return the focus to the card. |
| keyboard-shortcut-overview | The ? overview is where a keyboard user learns the shortcuts; Esc must close it. |

The three most common uses of each tab (`flows/tab-<tab>.mjs`):

| Tab | Flow | Why it is common |
|---|---|---|
| Flat | flat-search-by-id | Finding one task by its id or title is the most frequent question to the board. |
| Flat | flat-read-built-result | Checking what got built and merged since last time is the daily review. |
| Flat | flat-group-by-project | Grouping the columns by project is how a user scans one part of a busy queue. |
| Project lanes | lanes-read-projects | Seeing how far each project has come is what the lanes are for. |
| Project lanes | lanes-open-blocked-card | A blocked card in a lane is opened to see what it waits on. |
| Project lanes | lanes-search-one-project | Narrowing the lanes to one project with the search keeps a long board readable. |
| Focus | focus-read-steps | The focus steps say what the queue does next; reading them is why the tab is opened. |
| Focus | focus-expand-step-tasks | Opening a step to see its tasks shows what the focus still waits on. |
| Focus | focus-how-it-works | A new user opens "How focus works" before changing the focus. |
| Dependencies | dependencies-read-chains | Seeing what holds a task back, and which answer unlocks the most, is what the graph is for. |
| Dependencies | dependencies-per-project | Splitting the graph per project is how a user follows one project's chain. |
| Dependencies | dependencies-zoom-and-fit | A big graph is zoomed in to read a chain and fitted back to see the whole. |
| Timeline | timeline-read-chart | When will the focus be done is the question the Timeline answers. |
| Timeline | timeline-as-table | The table is the readable form of the bars (and the one a screen reader uses). |
| Timeline | timeline-rows-by-project | Rows per project answer "when is my project done" rather than per focus step. |
| Cloud | cloud-read-sessions | Checking what runs in the cloud now is the reason to open the tab. |
| Cloud | cloud-refresh | Refreshing after starting a cloud session shows whether it was picked up. |
| Cloud | cloud-back-button | The browser Back button returns to the last view (the view stands in the address). |
| Statistics | statistics-period | Changing the period (7, 14, 28 days) is the first thing a user does on the figures. |
| Statistics | statistics-flow-and-speed | Flow and speed answers "is the queue growing", the most asked question about the numbers. |
| Statistics | statistics-needs-attention-link | A "Needs attention" line leads straight to where it can be fixed. |
| Decisions | decisions-since-last-seen | After a night run the owner first expands "Since last seen" to see what happened. |
| Decisions | decisions-open-waiting-task | Before answering, the owner opens the task the answer unlocks. |
| Decisions | decisions-read-recommendation | Each question shows its recommendation and both outcomes; reading them is the decision. |
| Checks | checks-read-suggestions | The suggestion list, highest first, is what a user reads when the tab shows a count. |
| Checks | checks-in-place | "In place" answers "what does my project already check". |
| Checks | checks-guards-and-failures | After a red gate the user looks at Guards and failures for what keeps failing. |
| Plans | plans-open-a-plan | Opening a plan to read its scope and progress is the main use of the room. |
| Plans | plans-search | Searching the plans is how a user finds one entry among many. |
| Plans | plans-entries-list | The Plan entries list is where the owner opens one entry to check its maturity and priority. |

No flow answers a question or adds a task: a write would change the demo queue for the flows after it.
