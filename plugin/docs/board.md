# The board (`queue-board.mjs`)

Back after lunch? Ask Claude what changed, or open **Since you left** on the board. Pick a delivery to see what passed.
Open a waiting question to see what your answer would unblock.

Say "Open the board" and it opens in your browser. A first round takes three stops:

1. **See what happened.** Open **Decisions**. The [Since you left](#since-you-left) line stands at the top with what merged,
   what is blocked and what it cost; **Expand** lists the events. It is hidden when nothing happened. In the chat: "What
   changed while I was away?"
2. **Answer one question.** Under the band is what waits on you, with a recommendation and the tasks the answer unlocks.
   In the chat: "What's waiting on me?" You can take the answer back for a few seconds; then it is saved and the tasks
   behind it are unblocked. The orchestrator picks it up the next time it runs, so with no Claude Code session open
   nothing starts yet.
3. **Check one delivery.** Click a merged task among the events to open its panel. **Verification** says verified (your
   checks passed), audited (an agent reviewed it, but no check ran) or unverified (neither). In the chat: "Show me the
   history of T-002."

**Nothing there yet?** [Demo mode](#demo-mode) shows Pebble, a made-up project, with work in every column. Commands you copy
from the demo run on your real project.

**Old view, or stopped queue?** The board and the chat use the same files, and an open tab fetches them about every 15
seconds and when you come back to it, so it can be a moment behind. A view that has stopped updating says so in a banner
and pauses changes ([Stale data](#stale-data)). A queue that has stopped is something else: the board is up to date, and
**Next up** over the columns says why nothing starts.

Looking something up? [Keyboard shortcuts](#keyboard-shortcuts) · [Search](#structured-search) ·
[Deep links](#deep-links-and-the-tab-title) · [A tour with pictures](#a-tour) · [Every part](#what-it-shows)

## How it runs

The board is a local web page for the queue and the plan register. It reads the same JSON files as `ravenseat` and writes
through the same functions (same lock, same validation, same undo).

The orchestration runs inside Claude Code, in the terminal or the desktop app, and you can follow and answer from your
phone with Claude Code's Remote Control. The board is a companion, not a requirement: it shows the same project state
from a wider angle, does not run a separate engine, and every change it makes to the queue has a command behind it.

<p align="center"><img src="../../assets/infographics/claude-code-and-board.webp" alt="Claude Code as the control surface plus the optional visual board, both on top of the same orchestration: task queue, agents, checks and your decisions" width="800"></p>

```
ravenseat board            # opens the board in your browser (port: board.port)
ravenseat board open       # opens the running board again (--follow: the follow-up page)
ravenseat board open --task EX-12   # opens it on that card (--no-open: prints the link without the key)
```

How to start it:
- **In Claude Code:** `/ravenseat:board`, or ask Claude to start the board. It runs `ravenseat board` in the background (never in
  the foreground: it is a server and would block the chat), and the board opens itself in your browser. It stops with
  the session.
- **From your own terminal** (keeps running on its own): in the project folder,
  `node "<plugin folder>/scripts/orchestrator/ravenseat.mjs" board`. `ravenseat` is on the PATH inside Claude Code, and in every new terminal after the install.mjs --user install;
  `/ravenseat:board` prints the full path. In a vendored install: `node scripts/orchestrator/ravenseat.mjs board`.

It listens on 127.0.0.1 only. There is no user login, but every request needs the key. The key is kept in a file and
stays the same after a restart (`board.key` persistent, the default), so an open tab keeps working. With `board.key`
session it changes on every restart (an old tab then shows the key banner: run `ravenseat board open`, or paste the new
link). Do not expose the port.

**The key stays out of Claude's view** (`board.hideKey`, on). The key gives every owner action on the board, and the
start line is what Claude reads when it starts the board for you. So the board opens your browser itself with the
key in the `#` part of the link (never sent to a server), and prints the link without it. `ravenseat board open`
asks the running board to open it again; it needs no key and never gets one. A write without the board's Origin (a
script, not your browser) is refused even with the key. No browser on the machine: the start line says so; set
`board.hideKey` false to print the link with the key, as before (a weakened guard). Scripts and tests can pass
`--key-file <path>` to get the link in a file instead of a browser; when Claude passes it, the approval guard asks you
first (`approvals.ask`). Limits: a model with a browser tool on the same browser, or one that reads the process list
while the browser starts, can still see the key; this closes the plain way (the start line, then curl). The persistent
key is also a stored file, `board.key` in the data folder: the guards stop a queue agent from reading it, but not the
main session. Set `board.key` to session to have no stored key.

## A tour

The screenshots use a made-up demo project ("Pebble", a habit tracker). The board follows your system's light or
dark mode; the gear lets you pick one.

<p align="center"><img src="../../assets/screenshots/light-01-queue.jpg" alt="The board: the work queue as a kanban with In queue, In progress and Review" width="800"></p>

**The queue.** A kanban: **In queue** (ready now, blocked, proposed by agents, and the batch queue where small tasks
wait to be packed into one track), **In progress** and **Review**. Each card shows the id, domain, class (the risk
level K, D, D+ or U, see [task classes](full-mode.md#agents-skip-security-and-edge-cases)), estimate and how many tasks
it unlocks. **Next up** shows what the orchestrator starts in the next free slot; a task with an open blocker that needs
action is not in it until `ravenseat unblock`. While you search, Next up shows only the tasks the
search keeps and says how many it hides ("1 hidden by the search"). Click a card for its mission, owned
files, cost and the actions for its status (see [task detail](guide.md#task-detail)).

<p align="center"><img src="../../assets/screenshots/light-06-waiting-on-you.jpg" alt="One question in Decisions: the recommendation, what each choice leads to and the answer buttons" width="800"></p>

**What waits on you.** The **Decisions** tab at the top is where everything only you can decide is answered:
questions from agents (with their recommendation), owner tasks and conditions. Its red badge counts what waits. Each question reads like a question in a chat: the question first, the recommendation in its own
highlighted block right under it, then why it is asked and one muted line with what the answer unlocks, the waiting
tasks and the source, and last the answers: **As recommended** (one click) or **Other / Comment** (a text field). An
owner task is done, not answered: **Mark done**, with an optional note. Answer on the board, and the orchestrator picks
up the answer and unblocks the tasks.

<p align="center"><img src="../../assets/screenshots/light-14-decisions.jpg" alt="The Decisions tab: open decisions with the recommendation as the main button" width="800"></p>

**Decisions.** The same list as `/ravenseat:decide`,
sorted by what each answer unlocks and grouped as Decide, Check, Approve and Unstick. The board opens on the
queue; the red count on the tab says when anything waits. The recommendation is the main button, an answer can be undone for 5 seconds, and j/k, Enter, 1-4 and
u work from the keyboard.

<p align="center"><img src="../../assets/screenshots/light-03-dependencies.jpg" alt="Dependency chains as a graph" width="800"></p>

**Dependencies.** The chains as a graph: circles are tasks, squares are open questions, and arrows point from what
must finish first to what waits. A sentence on top answers first: which question unlocks the most, by its text, and
the longest chain, by title (drawn as the thick line); the counts follow it, muted. Each task shows its title below
the ring (up to two lines), with the id and its state in words on a muted line under it; a question shows its text
and how many tasks it unlocks. The layout keeps room for every label, so they never overlap. The ring shows the state:
solid = ready, dashed = blocked (the only dashed sign), thick = in progress, a thick ring of its own colour = in review.
The fill is the project. The legend names each sign, and the words under each node say the same, so colour is never
the only signal. Zoomed far out (below half size) a big queue hides the titles until you hover or focus a node. The
legend also explains why a node looks dimmed, with only the entries that apply right now:
"faded: outside the selected chain" (while a chain is selected), "small gray: hidden by your filter or search" (a
predecessor or successor the filter or search hides, drawn because **Show neighbors** is on) and "pale: done" (a done
predecessor, with **Show finished**). The tooltip and screen reader name of a task give its title, id and state, what
it waits on and what it unlocks; a question's give its text, id, kind and what answering it unlocks. A neighbor's
first line adds ": hidden by the filter or search", and a click still opens it. Selecting a task fills the status
line at the bottom of the top area, "Showing the chain of <title> (<id>): 1 task before it, 2 after it · Clear
selection", with any chain members the view hides and their actions in between, and moves the chain into view left of
the side panel. The line always keeps its height, so the graph never moves; it is a polite live region, and **Clear
selection** or Esc (after Esc has closed the panel) clears the chain. With no chains the view says so in one sentence,
with only **Show standalone** above it.

<p align="center"><img src="../../assets/screenshots/light-15-focus.jpg" alt="The Focus tab: the focus steps and the forecast" width="800"></p>

**Focus.** The order the queue takes work in: one ordered list, In focus, where each step opens to show its tasks, and
under it Not in focus and On pause. Drag areas, projects and features between them. The name, the rest and the other
choices sit in Focus settings, a fold below the lists.
"How focus works" at the top explains it in four steps that follow your focus's own settings, and you can close it.
"What happens now" says in plain words what the queue does because of the focus (which step goes first, why nothing
starts, what is left) with buttons that settle it. The forecast under the In focus list says when the remaining tasks
are done.

<p align="center"><img src="../../assets/screenshots/light-13-checks.jpg" alt="The Checks tab, In place: what the project already has for checking its code" width="800"></p>

**Checks.** What your project already has for checking its code, and suggestions for what to add, in four tabs:
**Suggestions** (a table, the highest level first), **In place**, **Guards and failures** and **Secret reads**. It is read from your files, so it shows what is set up, not
that it works. A suggestion's button adds an investigation to the queue (the click is your yes), the investigation ends
in a plan and changes no files, you choose which steps become tasks, and nothing is built before you approve it; some
need no agent and turn a check on with one click. A line above the table counts the open suggestions per level, and
each row's level is a pill: red for high, orange for medium, yellow for low. The guard registry and the failures that
repeat are under **Guards and failures**. Every part and rule: [The Checks tab](checks.md).

<p align="center"><img src="../../assets/screenshots/light-39-routing.jpg" alt="The Routing tab: one row per kind of work, with the client, model and company that does it" width="800"></p>

**Routing.** Who does what: one row per kind of work (build, investigate, spare, review, security review, plan check,
external review, check of findings) with the client and the model that does it now, and which company gets the code.
"Standard" is the client that runs the queue, by name. A client that is not installed or not signed in is shown with the
reason and cannot be chosen; if it was set already, the row says who does the work until then. A client that is refused
for another reason may still run, so its row keeps the company it sends code to. A line above the table says what a
Codex reviewer can read on this machine. A client chosen for Build or Investigate starts the tasks that name none, by itself and with full access to your machine; to keep one
task with the client that runs the queue, name it in the task's **Edit** form. **Spare** is empty until you name a client: it takes new
tasks, in the same way, when the client that would take them has used 90 % of its quota. **Set everything back** names what goes,
asks first and then returns every row to its standard. The tab saves with `ravenseat route`, so the chat and the board
always show the same.

<p align="center"><img src="../../assets/screenshots/light-36-plugins.jpg" alt="The Plugins tab: the catalog with a Turn on button per plugin, and the form for creating your own" width="800"></p>

**Plugins.** The plugins this project has installed, a field for adding one from a link, and a way to create your own.
What a plugin can do, and what it can reach: [Plugins](queue/plugins.md).

<p align="center"><img src="../../assets/screenshots/light-04-statistics.jpg" alt="Statistics: the key numbers on top, panels from a plugin and the first cost charts" width="800"></p>

**Statistics and cost.** Five numbers on top (cost per merged change, finished against new, right first time, waiting
on you, weekly quota), then four tabs: Cost and tokens, Flow and speed, Quality and autonomy, and Machine and health.
Each chart asks one question and has a "Does this look bad?" line that opens the matching setting. This is where you
see whether the queue earns its keep.

<p align="center"><img src="../../assets/screenshots/light-38-statistics.jpg" alt="Statistics, Cost and tokens: cost per day and per merged task, and where the money goes" width="800"></p>

The plan register, the priority map, dark mode and the settings panel are shown in
[the board in detail](guide.md#the-board-in-detail).

<p align="center"><img src="../../assets/screenshots/light-12-mascot-night.png" alt="The mascot (switched on in the gear) at 02:47: the agents don't need sleep, you do" width="600"></p>

## What it shows

The switch at the top left changes between two workspaces, **Queue** and **Plans**.

**The top bar** has two rows of fixed height (40 px each) and looks the same in every room, so nothing in it moves
when you switch rooms or views. The Ravenseat logo sits in the left corner of row 1, as tall as the row. Row 1 is
then the room tabs (Plans, Queue, Decisions, Checks, Plugins, each with an icon; Decisions has a red badge with the count of what waits on you), then
the project title, the status ("Updated at ...", the checks count or an error) and the gear. The status comes last
and is cut short with an ellipsis when it is long; hover it for the full text. Row 2 starts at the left edge with the view tabs, then the search,
Filter and the grouping; in Plans it stays empty. Nothing in row 2 appears or changes width with a search or a
filter: the Filter button has a fixed width and its label is cut with an ellipsis. Below about 1200 px (a half-screen window) the top turns
compact: the room tabs drop their icons, the search starts narrower and the view tabs scroll sideways in their row
instead of wrapping, and the columns narrow to 220 px so four fit at 1000 px. From 1200 px a column is 280 px
(240 px in Project lanes) when there is room and otherwise gives way to its share of the board, down to 120 px, so
five columns or the panel beside the board never make the columns scroll sideways. On a phone (720 px and below) the rows
wrap as before. The focus line and the "Next up" strip keep their height: choosing a card puts its chain into the
"Next up" row instead of adding a row, so the board does not move down.

**The focus line is always one row.** Each step is cut with an ellipsis when its name is long (hover it for the full
name, the type and its counts), and the steps that do not fit go into **+N more** right after the last one shown.
**+N more** opens every step in a popover, in order, with Now or Next, what waits, what is ready and the time left,
and the line's counts under them; the arrow keys, Home and End move between the steps, and Esc or a click outside
closes it with focus back on the button. The first step (the current one) is always shown. **Edit focus** stays at
the right end. What fits is measured again when the window or the line changes width.

**The counts say how the focus moved since it was set:** "planned 18, done 12, left 4, added after the start 7, removed
2". Planned is the approved, open tasks in the steps when the focus was set; removed is what was cancelled or moved out
of the steps. A save in Edit focus begins a new count; `focus add` and `focus clean` keep it. A focus set before this
was kept shows no such figures. `ravenseat focus` prints the same line.

**One line says where the work is** (under the overview numbers, from 1200 px): "4 building, 2 waiting for tests, 3
ready to merge, 1 needs you, 12 ready to start". Each task at work, in review or ready is counted once. Needs you means
that the task stands still until you answer or approve; "in review" is added when a delivery is not ready to merge yet.
Both lines are for information only: they hold nothing back and ask nothing.

**Filter only changes what you see.** The Filter menu starts with **Preset views**: the built-in ones (Focus now,
Ready in focus, Outside focus ready, On hold, Sort, New since last visit), each with a short explanation under its
name. A preset view resets the search and the checked filters. Under them, **Saved** holds your own filters (the
search, the checked filters, the grouping and the view), saved in this browser with **Save current as…** and removed
with **Delete**; picking one brings all of that back. (They lived in a separate Selection menu before; the storage is
the same, so filters saved there are still under Saved.) Then come the sections Show, Projects and Plan entry; a
section with nothing to choose (Plan entry before any task has one) is left out. When anything narrows the board, the
first row of the menu has **Select all N matches** (it selects every shown card that can be changed together, for the
selection bar; **All N matches selected** when they are) and **Clear all**, which clears the preset view or saved
filter, the checked filters, the search and the quick filter buttons over the columns in one go. The same **Clear all**
ends the menu, and the row of quick filter buttons has one too while anything filters. The Filter button says what is
in use: **Filter**, **Filter · 2** (two boxes checked) or **Filter · Ready in focus** (the name of a preset view or
saved filter, cut with an ellipsis, with the full text
in its tooltip and the count in its accessible name). Pausing a project changes the queue for
everyone, so it is not in Filter: **Pause** and **Continue** sit in each project's lane header (Project lanes), with
the same warning as before when something is in progress, and the line under Projects in Filter has **Show project
lanes**, which switches the view and puts focus on the first Pause. A paused project still says "paused" in Filter.
Arrow up and down move between the preset views, the saved filters and the checkboxes, Esc closes the menu with
focus back on Filter (Esc in the name field closes only the field). What waits on you is in the **Decisions**
tab at the top, not a filter. The word "selection" on the board means the ticked cards only.

<p align="center"><img src="../../assets/screenshots/light-19-filter-menu.jpg" alt="The Filter menu: preset views with a line each, saved filters, and the Show and Projects sections" width="800"></p>

The Queue workspace has these tabs:
- **Flat:** the columns **In queue** (ready now, blocked, proposed by agents and the batch queue), **In progress**,
  **Review** and **Built**. Each card shows class, estimate, value, blockers and owner questions. Click a card for
  its details and actions (to the top of the queue, pick, put on hold, add to the batch queue, edit, cancel task,
  and decline for a proposal). Drag cards to reorder them. Under **Ready now**, **Blocked**, **Proposed** and **Batch queue** are folds: a button with an arrow before the name and
  the count ("Blocked (5)", or "Blocked or on hold (5)" when some of them are on hold, which the overview's Blocked leaves
  out), opened and closed with a click, Enter or Space. Blocked is open from the start when it
  has 20 cards or fewer and closed above that (its cards are then built only when you open it), Proposed and the
  batch queue are closed; your own choice holds for the rest of the visit. Clicking a card with a chain
  highlights the tasks before and after it and fades the rest. The chain line above the columns says so ("Showing
  the chain of <id> (<n> tasks): 2 before, 1 after · the rest is faded", with **Clear selection**) and why any of them are not
  visible, with a button where one helps: "2 in the closed Blocked group" (Show), "hidden by the search" (Clear
  search), "hidden by the filter" (Remove filter), "outside the filter" (Show all), "older than 7 days in Built"
  (Show more), or "not shown in this view". Column and group headings are in sentence case; the In progress header
  keeps its name on one line, and the agents badge ends in an ellipsis in a narrow column (the full text is in its
  tooltip). An empty column says in one line what goes there ("Nothing to review. Delivered tasks wait here for review
  and merge."). A search that matches nothing shows one message above the columns, "Nothing matches" with **Clear
  search**, and the columns show 0; a column the search empties while others still match says "No matches here." The
  chosen card keeps its shape: its ring shows it, and "selected" is read by a screen reader only.
- **Project lanes:** the same cards with one row per project; drag a lane to change the project's priority. A card keeps its project short name and color dot here, and in
  Flat grouped by area or feature, so a card looks the same in every view.

<p align="center"><img src="../../assets/screenshots/light-02-project-lanes.jpg" alt="Project lanes: the same cards with one row per project" width="800"></p>

- **Focus:** the order the queue takes work in, as one ordered list **In focus** (step 1 first; each step row has a
  **Tasks** fold that lists the step's tasks with a status per task: ready, blocked, waits on an answer, QA waiting on
  you and so on; a done step keeps its "done" badge), then **Not in focus** (the rest) and **On pause** (projects on
  pause). Drag areas, projects and features between them, or lift one with Space and move it with the arrow keys (up
  and down in In focus, left and right between the sections). While you drag in In focus, a thin gray bar shows the
  exact spot the step will land; there is no bar where the drop would leave the step where it is. With the keyboard
  the lifted row itself moves, so it needs no bar. The saved `now_count` (the old split into Now and Next)
  stays in the data and is sent back unchanged, but the board no longer draws it. Below the lists, **Focus settings**
  is a fold, closed by default, with the name, the rest (waits or fills free slots), the end date, dragging
  dependencies along, what happens when the focus is done, **Clear focus** and **Areas …** (creates and names the
  areas). The draft state, **Add to focus …**, **Discard** and **Save focus** stay beside the In focus heading. **Add
  to focus …** opens a picker (kind: task, feature, project or area; what; and the position) that puts the step into
  the draft, as a drag does; nothing is saved before Save focus and its preview. **What** is a search field over the
  list: type any part of the id or the title (every word must match), the arrow keys and Page Up/Down move the choice,
  the number of matches is read out, and Esc clears the search first and closes the dialog only on an empty field.
  **Position** is **First**, **After a step** or **Last** (the default); After a step opens a searchable list of the
  steps by their label (T3, the task id and title, or the step's name). A task step
  taken out of In focus in the draft stands in Not in focus until the draft is saved or discarded, so it can be dragged
  back. With more than 12 steps, In focus draws compact one-line rows, and every step row has a small **⋯** menu with
  **Move to top** and **Move to bottom** (into the draft; Home and End do the same for a step lifted with Space). A
  step whose task list holds more than 12 tasks shows about 12 at a time in its own scroll area, which is a tab stop
  with a label and a hint under it. On the cards, a task outside every step has **Add to focus** in the detail panel,
  on its card right after the reason (which then leaves out the `ravenseat focus` hint) and, for several ticked cards,
  in the selection bar: each goes in as its own `task:<id>` step, last in the list, in one change. Beside each one,
  **Add to focus at …** (on the card the **at …** half of the button) opens the same picker with the task or tasks
  already chosen, so only the position is picked; it sends the same change with `at` (First is 1, after step k is
  k+1, Last leaves it out). A task that is its own step has **Remove from focus**, which
  takes that step out. A task that a feature, project or area step holds gets a note naming that step and no button
  (it cannot leave the focus alone, and its own step would only move it to the end); a task dragged along says which
  task waits on it. These actions show the same preview as Save focus (before, after, the steps, Next up) and save on
  confirm (`POST /api/focus { change }`, the same code as `ravenseat focus add` / `focus remove`, so `undo` takes it
  back); taking out the only step is refused with a pointer to **Clear focus**. Below 600 px the order is
  What happens now, In focus, Not in focus, On pause and the settings fold, one under another. At the top, **How focus works** is a box in four steps
  (pick what comes first, step 1 before step 2, what the rest does, what happens when the focus is done) whose text
  follows this focus's rest and continue-when-empty values; it is open until you close it, and the choice is
  remembered in this browser only (no setting). Under it, **What happens now** is one sentence from the server
  (`focusNow`, built from the focus status and the step evaluation) with the buttons that settle the state: **QA
  <id>**, **Answer <question>** or **Review <proposal>** open that card in Decisions when the focus stands still on a
  rest, **Pack the batch queue** opens the pack dialog, and when the focus is done **Continue the regular queue**
  answers the owner question and **Set a new focus** opens the Focus tab. A copyable command shows only where the board
  has no button. When the focus line warns, the red band on the other tabs shows the same line and buttons instead of
  CLI advice. A **Forecast** box says when the remaining tasks in the focus are done at 50, 85 and 95 % (the same as
  `ravenseat forecast`; the saved focus counts). In Decisions, the answer **Set a new focus** to the "focus ended"
  question opens the Focus tab.
- **Dependencies:** a graph of which tasks wait on which.
- **Checks:** what the project has for checking its code, and suggestions for what to add, in the tabs
  **Suggestions**, **In place**, **Guards and failures** and **Secret reads**. Suggestions is one table, the highest
  level first, with the category as a column; how a suggestion becomes work stands behind the "?" on Action. A
  suggestion's button adds its investigation to the queue; building needs your approval afterwards. The stack
  pack suggestion needs no agent and writes `review.packs` on your click. A red dot on the tab while an important
  suggestion is open (`checksPanel.marker`). The row for the security audit shows how far the last run came and what it
  cost, or that the cost was not measured; its findings and what changed since the run before are under In place. Read from files, nothing is run. Off with the link on the tab, in Settings or with `ravenseat checks off`
  (see [the Checks tab](checks.md)).
- **Plugins:** Ravenseat plugins and your own hooks (not Claude Code plugins; see [Ravenseat plugins](queue/plugins.md)).
  **Installed** has a switch, the last run, missing environment variables, the powers (each can be taken away), Test,
  Read the code, Update and Remove. **Catalog** has the samples that ship with Ravenseat. **Add from link** reads the
  description of a plugin, asks in one dialog (source, commit, events, environment names, powers), and fetches the code
  only after a yes. **Create your own** makes the folder and a text for Claude. The board never edits a plugin's code. The
  old link `#hooks` opens this tab. A plugin can bring **a page of its own**: tick it under Installed to put it in the
  menu after the built-in tabs, and move it with Left and Right (kept in this browser). It shows only while the plugin
  is on; if it cannot be shown, its row says why. The page is drawn in a sandboxed frame that is served without the board
  key: it cannot reach the key, the board's storage or an owner action, and can load no file or address. It gets tasks,
  focus and figures by asking the board, read only (see [A page of your own](#a-page-of-your-own)). Off in demo mode, and with `features.plugins` (see [Modules](#modules)).
- **Cloud:** tasks that can run in a cloud session, and the cloud sessions (off by default, see [Modules](#modules)).
- **Statistics:** first a row of five numbers: **Cost per merged change** (the last 14 days, with this week against the week before;
  the estimate-based cost per content minute is its detail, see
  [Cost estimates and calibration](queue.md#cost-estimates-and-calibration)), **Finished against new** (it warns when
  more came in than was finished two weeks running), **Right first time**, **Waiting on you** (the median answer time
  of owner questions and the oldest open one; with too few answers it says so) and **Weekly quota** (the
  share of the 7-day limit used against the share of the week gone, from the status line's reading). Then the forecast
  line and four tabs. **Print report**, next to the 7d, 14d and 28d buttons, opens the
  browser's print dialog with every section for that window (choose Save as PDF there for a file):
  - **Cost and tokens:** cost per day, the token mix per day in USD (input, output, cache read, cache write, priced
    per model and per cache write type, so it adds up to the measured cost), the cost per phase and class with the fix
    share, the cache expiry per day with its extra cost in USD (the cache write, minus the read it replaced, of the
    turns that came after a
    pause longer than the cache lifetime), the five most expensive tasks, context at the end of tracks as one point per
    track against the compaction cap (it follows `autoCompactWindow` in the Claude Code settings, 300k when unset), the
    usage today and the section **Agents last 14 days: models, tools and errors** (only tools with an error rate over
    5 %, the same numbers as `ravenseat cost`).
  - **Flow and speed:** done per day (day and night; night is a muted blue, purple is only for D+), added versus finished, time
    per class against the estimate, the table **Blockers** over the page window (the same numbers as `ravenseat blockers`)
    and **Guard decisions** (what the guards denied or asked about, per rule, with the tasks in a closed fold).
  - **Quality and autonomy:** one card per question. **Does the work land right?** (fix rounds, defects after merge, main
    red after merge, CI after a push, per class; see [Flow and quality](queue.md#cost-estimates-and-calibration)).
    **Is review catching real faults?** (high and medium findings per stage, and each reviewer's runs split in led to a
    fix, dismissed and nothing found; the exact numbers, low findings too, are in closed folds). When under a quarter of
    the fix rounds name a reviewer, one line says so in place of the reviewer chart. **How much runs without you?**
    (the longest run without you, what got fixed without you, your edits per 10 merged tasks and the verified tasks per
    edit, and the automatic steps). **Are the checks worth their time?**
    (per command: runs, red, flaky, typical and slow time, time per catch, and a verdict: flaky, or silent after 50 or
    more runs with no red one). A silent check may guard a rare fault: verify it with a red-case test.
  - **Machine and health:** free memory and limited or stopped starts per day from the load rows, the gate queue wait per day
    (p50 and p95), the gate time against how many tracks ran at once, and the check load per command (a slower check
    or a busy machine). With
    `metrics.machineSampleMin` above 0 (default `0`, off) the board also writes a machine sample (free memory, CPU,
    running tracks) every that many minutes while it runs, and the lowest free memory per day counts those too.
  Every chart has a caption that is a question and a line **Does this look bad?** with a button per setting that
  changes it; the button opens the gear on that setting.
- A running card gets the badge **silent** when the track has an agent worktree but no sign of life for
  `limits.silentMin` minutes (the same rule as `SILENT` in `ravenseat show`; the server measures it at most once a minute).
  After 60 minutes it also gets a card under Decisions. A track or a prepared round no agent took gets a card at once.
- A card in Review gets the badge **reviews k/n**: how many of the reviewers `receive` chose have a FINDINGS report
  after that receive (the light review never counts). It warns while one is missing or the newest report has a HIGH
  (`reviews 2/2 H=1`), since `merge` stops on both; the tooltip names the reviewers. Off with
  `review.requireFindings`, like the gate.
- A built card gets the badge **Merged, not verified** when no gates, done command or agent review ran, and **Audited**
  when only an agent review ran ([When a project has no checks](queue.md#when-a-project-has-no-checks)).

<p align="center"><img src="../../assets/screenshots/light-16-statistics-flow.jpg" alt="Statistics, the Flow and speed tab" width="800"></p>

<p align="center">
  <img src="../../assets/screenshots/light-17-statistics-quality.jpg" alt="Statistics, the Quality and autonomy tab" width="400">
  <img src="../../assets/screenshots/light-18-statistics-machine.jpg" alt="Statistics, Machine and health: starts held back by memory, the wait for a check slot and check time by parallel tracks" width="400">
</p>

**The task panel.** A click on a card (or Enter on its title) opens its panel. It reads top down: the title, a short
line on what the task is about, the actions, the full mission, and last the technical facts (status, project, class,
placement and score, dependencies, owner files, branch, cloud, migrations, QA, verification, source and remarks) under
**Details**. Details is closed from the start and shows the status on its row; whether you keep it open is remembered
in this browser. Under it, **Discussion** (closed from the start, also remembered) lists what was said about the task and
what came of it, oldest first: the plan, the triage and plan review, additions to the mission, each review finding with
its outcome (open, fixed in a commit, moved to a task, or rejected with the reason), findings that were opened again,
questions and answers, fix rounds and their cause, and reviews by another client. A long text is cut at 300 characters;
point at it to see all of it, or run `ravenseat info <id> --discussion --json`. It is read-only. Under that, **History** (closed from the start, also remembered) lists what happened with the task,
oldest first, with the local time and the time since the step before: added, approved, picked, started, gate runs,
delivered, received, review rounds (H/M/L counts), fix rounds, questions and answers (by id), blocks, merge conflicts,
merged, QA, CI and changes in the changelog (field names only). A failure says "Failed:" in words. It is built from
data that already exists (the task, the queue, the time log and the finding log), never from text an agent wrote;
`ravenseat info <id> --history` prints the same list. The short line is the first paragraph under a heading such as "What and why", "Why", "Goal",
"Purpose", "Background" or "Summary" (or a bold `**Goal:**` label) in the mission; without one it is the first plain
paragraph, skipping generated lines such as the `=====ID=====` marker, `TITLE:` and `BRANCH:` lines, headings and
`**Ownership in the queue:**` blocks, and last the first list item. It is clipped at about 320 characters.

<p align="center"><img src="../../assets/screenshots/light-05-task-detail.jpg" alt="A task opened in the side panel: the short line, the actions, the mission and Details" width="800"></p>

**Where the side panel sits.** The task panel, Settings and the help share one side panel. From about 1200 px wide it
is not modal (no scrim, nothing on the board is made inert, Tab can leave it) and starts below the top bar, which
keeps its full width. It always floats:

- The panel floats over the right side of the board with a soft shadow. The board never
  changes size, so nothing reflows when it opens or closes: the focus line stays on one row and the Dependencies
  view's top row does not rewrap. A pointer click anywhere outside the panel closes it, with these exceptions: a click
  on another card or graph node shows that card instead; a click in a menu or dialog (one opened from the panel, such
  as a confirm or the focus picker) is not outside; a press that starts in the panel, or a drag such as panning the
  graph, does not count; and while a new-task form or an edit form with unsaved changes (a changed field in Edit, a
  typed reason in Cancel or Decline) is open, the panel stays and a short message says why. A keyboard activation
  outside (Enter or Space on a board control) leaves the panel open; Esc closes it.
A click on another card shows that card in the panel, Esc and Close close it, and focus goes back to the
card (unless the closing click put focus somewhere else, which is kept). On a narrower screen it is a modal sheet over
a scrim; a click on the scrim closes it, except while a form in it has unsaved changes. A new
value in the gear reaches an open board on its next refresh, also while the panel is open.

**Add task.** The button beside the search adds a waiting task: a title, and if you like a description, a project, the
files it may change and what it waits on. **Files it may change** takes one path per line; a folder ends with a slash.
**Waits on** takes more than one task: type a part of an id or a title and press the task, or Enter for the first match;
**Remove** takes one off again. A path outside the project, an id no task has and a ring (two tasks that wait on each
other) are refused in the form, at the field, and nothing is written.

**Cancel, decline and edit.** For a waiting task (also on hold or in the batch queue) the detail panel has **Edit**
(title, description, files, waits on, value 1-10, content minutes, class, client, model and effort, checked like
`ravenseat add` / `ravenseat edit`) and **Cancel task**; for a proposal it has
**Edit** and **Decline**. Cancel and decline ask first, with an optional one-line reason, and run `ravenseat cancel <id>
--remark "cancelled: …"` or `"declined: …"` (the same result as `ravenseat set <id> cancelled --remark …`, but logged).
Edit runs `ravenseat edit <id> --json '{…}'`. All three go through `/api/task-edit` and give **Undo** for 30 seconds. The
new value shows at once, with "Saving …" on the card and in the panel until the save is done. A refused save puts the old
value back, says why, and keeps what you wrote for the form. If the title, files or waits on changed while the form was
open, the form says what they are now, and your next save replaces them. A running, picked or
review task is never cancelled from the board, since an agent or a person may be working on it: the panel shows `ravenseat set <id> cancelled --remark "<why>"` instead. In **Decisions** each proposal has
**Decline** next to **Approve**; it asks for an optional reason first.

**Select several cards.** Every card in In queue, proposed and the batch queue has a checkbox at its top left.
Select with the box, x on the card, Ctrl/Cmd-click, Shift-click (everything from the previous selected), Ctrl/Cmd+A
or **Select all N matches** at the top of the Filter menu, or a whole group from its header. The **selection bar** then
opens at the bottom of the window, on every screen size (it no longer floats next to the checkbox, where it covered the
cards around it): the count and the summed estimate (and how many are hidden by the filter), then **Move to project**,
**Feature**, **Put on hold**, **Take off hold** (when one is on hold), **Move as block**, **Add to batch queue** /
**Take out of batch queue**, **Pack into track** (two or more, all in the batch queue; in the warning style, since
packing cannot be undone), **Label** and **Clear selection**. Shift+F10 on a card moves focus into the bar. Every
action shows what changes before it is saved, and **Undo** stands for 30 seconds afterwards.

**Decisions** (the tab next to Plans and Queue, with the count on it) is the owner's main view: everything that waits on
the owner as one list, one card per decision, most impact first (minutes unlocked in focus step 1 first, then what
the answer unlocks), grouped as **Decide** (owner questions), **Check** (QA), **Approve** (proposals) and **Unstick**
(an old pick, or work running long). Each card has an impact line, the recommendation as the filled button, and the
other answers next to it. On an owner question the recommendation also stands in its own block under the question,
and the filled button reads **As recommended** ("As recommended: Vendor B" when it is one of the choices). A click does not write at once: the card leaves and an **Undo** toast stands for 5 seconds;
a new answer, leaving the page or the timer writes it. Keys: `j` / `k` move, `Enter` takes the recommendation, `1`-`4`
picks an answer (on a question's choices the number is its `--choice` number), `u` undoes. With nothing waiting it
shows the listening status; **Decided today** (closed) is at the bottom, with **Decided for you** (closed) under it:
proposals your rules approved and choices an agent made that receive spotted, each with how to undo it, never in the
count ([queue.md](queue.md#decided-for-you)). A delivery card (Check, or a stopped review) shows the track's door and
blast radius and a reviewer who disagrees; a one-way door has the badge **One-way door: hard to undo** and comes first in
its group. Display only, never a guard ([queue.md](queue.md#door-and-blast-radius)). The board stays on the queue view you
used last instead of jumping to Decisions automatically; the Decisions tab carries a red count badge whenever anything waits
on you, so you can open it when you choose.
With two or more cards in **Check** or **Approve**, each card has a checkbox and the group gets **Select all** and
**QA ok for selected** or **Approve selected**, one write for all of them (`ravenseat qa ok` / `approve` with the ids).
**Sort** under the groups lists tasks without a project, with an uncertain proposal or with a project that conflicts
with the files and the plan; **Accept proposal** (or a selection and **Accept all proposals for selected**) moves them,
with the change shown before it is saved. It is cleanup, so it is not counted. A line at the bottom names answers not
in the decision log yet (`ravenseat resolutions --unlogged`).
The cards are drawn by `board/question.js`, the one renderer for owner questions that the Plans
overview uses too: the same type names (Question, Waiting on condition, Waiting on lawyer, Owner task), the choices in
their written order with the recommended one filled, and the same button words. The rules are
`lib/queueDecisions.js`, the same file `ravenseat decide` and `/ravenseat:decide` use, so the writes are the same commands (see
[CLI parity](cli-parity.md)). "Flag for the orchestrator" on running work is `ravenseat block <id> other` with a fixed note.

**The count on the Decisions tab** is what needs the owner: owner questions, proposals to approve,
QA (done tasks with the label `visual` that wait for a manual check, `qa ok` / `qa deviation`) and what is stuck.
A track whose agent stands still on a permission prompt gets a **NEEDS APPROVAL** card with the tool's name: answer the
prompt in the Claude Code session that started the agent, and the card goes once the agent moves on. The Notification
hook (`hook-approval-wait.mjs`, matcher `permission_prompt`) finds the agent from the session's subagent transcripts and
keeps only its id, the tool name and the time in `<dataFolder>/approval-waits.json`, never the prompt text. In auto mode
the classifier answers most prompts itself, so the card is rare there.
A track that auto mode refuses, or that fails the same tool three times within half an hour, gets a **TOOL TROUBLE**
card with the tool's name and the count: look at what it tried in its session, then allow it, stop it or give it what it
lacks. The PermissionDenied and PostToolUseFailure hooks (`hook-tool-trouble.mjs`) keep only the agent id, the tool name
and the time in `<dataFolder>/tool-trouble.json`, never the reason, the tool input or the error text; an interrupt and
the main session are left out, and events older than half an hour drop off. A NEEDS APPROVAL card on the same task wins.
An owner question with `choices` shows one button per choice; the one equal to the recommendation is filled and reads
"As recommended: <choice>" (its screen reader name says what is answered, "Answer Q-SSO as recommended: …"). A click
answers it through the same `POST /api/action { type: 'resolve' }` with `{ choice: <n> }`. With the text field open,
**Choose with this note** under it sends a choice with the text as its note. The choices stay in the order they were
written, so the number on a button is the `--choice` number. A question whose recommendation is not one of its choices gets an **As recommended**
button that answers with the recommendation's text. **Other / Comment** opens the free text answer. With
`catalog.captureAnswers` on (`explicit`, the default), a plain question also has a **Keep as design choice** toggle
under its answers: pressed, the answer is sent with `keep: true` (`resolve --keep`) and also written as a proposed
design choice, which you accept yourself later (see [From an owner answer to a design
choice](catalog.md#from-an-owner-answer-to-a-design-choice)). With `suggest`, "Reads like a lasting rule" stands beside
it when the question reads that way; it never presses the toggle. A proposal has a **Keep as not building** toggle the
same way: pressed, a Decline also writes a proposed [not-building entry](catalog.md#not-building) with the reason as its
text (`cancel --keep`), and a Checks card has **Set aside, keep as not building**. **Not building (n)** at the bottom of
Decisions lists those entries, drafts first, with a search that filters as you type. **Project catalog (n)** above it
lists the other catalog entries grouped by kind (Design language, Stack, Design choices), each with its status, its
invariant and where it applies; display only (see [the catalog](catalog.md)). A question's
optional `context` (`ravenseat question <id> --context "…"`, why it is asked) shows under the recommendation, and its
`source` is a link when it names a task or a plan entry. A new-format question also shows its category next to the
type and, under the recommendation, "If you follow the recommendation" and "If you choose something else" (`--if-yes`,
`--if-no`); an Approve or Check card gets those two lines from code. A plain question with no recommendation shows
"No recommendation: <reason>" in the same place (its `no_recommendation_reason`, or "none was given, so this needs your
call" on an old post); Enter then opens the text answer, as before. A track question written as free text in the
report, not registered with `ravenseat question`, is marked "Not filled in by the agent". A line under the title says
"Orchestrator listening" while `ravenseat wait` runs in the orchestrator session (its heartbeat is under 90 s old), so an
answer starts the next round at once; otherwise "Answers are picked up the next time the orchestrator runs".

The **Plans** workspace is the plan register. It opens on the **Roadmap**, which reads top to
bottom: one section per horizon, **Inbox** (plans captured with **+ New plan** and findings a track reported, that nobody has sorted), **Waiting on you**,
**Now** (in the queue, partly built or worked on), **Next**, **Later** and **Done**, each with its count. A plan is its
title, its text (the summary, or when there is none the lead of its plan document, in italics with "From the
plan document" as the tooltip; two lines, then **Show more**) and a muted line with the status in words, the area and the next step ("Being built: 3
of 7 tasks done · Account · AUTH-3 is running"), and for a plan with tasks a small bar with the percent in words
("43% done"). On a wide screen (from 1200 px) the horizons sit side by side as
columns; below that they are one list, and below 700 px always a list. **Columns** and **List** override the width
for you, **Area** groups by area instead of horizon, and **Compact** gives one line per plan; the board remembers these
choices in your browser. A long section shows 8 plans and then **Show n more**, Done is
folded until you open it, and a search shows every match. `/` goes to the search and `j`/`k` move between the plans.

<p align="center"><img src="../../assets/screenshots/light-08-plans-roadmap.jpg" alt="The Plans room on the Roadmap: Waiting on you, Now, Next, Later and Done as columns" width="800"></p>

<p align="center"><img src="../../assets/screenshots/light-30-roadmap-area-list.jpg" alt="The Roadmap grouped by area as a list, with progress per plan" width="800"></p>

The search (**Search plans**, on the Roadmap and on Plan entries) matches the id, title, summary, lead, project and
source paths at once. From three characters it also looks in each plan's own document (only the plan source in the
document folders, through the same guard as the reader, at most 512 KB, cached per file until the file changes):
plans found that way come after the ones whose own words match, with the matching sentence under the row, the match
marked and the heading it sits under. A line under the toolbar says how many the documents added.

**+ New plan** (key `n`, on the Roadmap and on Plan entries, while `features.plans` is on) opens a small form: **Title** (required, up to 160 characters) and **What and why, in your own words** (optional; a note past about 2000 characters, saved as written). **Add to inbox** saves at once, without a preview, and the toast offers **Undo**. Claude sorts the Inbox the next time plans are worked on. An empty register shows the same button.

<p align="center"><img src="../../assets/screenshots/light-35-new-plan.jpg" alt="The + New plan form: a title and what and why in your own words, added to the Inbox" width="800"></p>

The **Inbox** tab lists what nobody has sorted, 50 at a time, with the whole title and the summary (**Show more** when it is long). **Group by project** puts the items under a fold per project, the biggest first and **Without project** last. **Drop selected** takes only the ticked items you can see: closing a group unticks what is in it.

The **Issues** tab shows while a source of issues is on; until then the page is under **Tools** and says how to turn GitHub on. See [Issues once a day](queue/tasks.md#issues-once-a-day).

**Inbox proposals**: after `/plans inbox`, each Inbox row on the Roadmap and on its plan page says what Claude suggests ("Claude suggests: App · Now (important) · Investigated · size M"), why, the new summary, the plan it looks like and a folded **Suggested outline**. Nothing is applied until you choose: **Accept** (key `1`, saves at once), **Edit** (key `2`, a small form with the proposal's values, then Accept), **Decline** (key `3`, drops it with an optional reason, or merges it into any other plan) and **Merge into PL-…** (key `4`, when a duplicate was found). The keys work on the row with focus and on the open plan page. Each save goes through the board's write guard, a register changed since you looked answers in words (409), and the toast offers **Undo**. A row without a proposal offers Edit and Drop. `plans.inboxTriage` (`on-request`) and `plans.inboxAutoApply` (off) are in Settings.

The toolbar has the same **Filter** and **Sort** menus as the Tasks room, on the Roadmap and on Plan entries. The
Filter button says what is in use ("Filter", "Filter · 2", "Filter · Inbox"); its menu has **Clear all**, **Preset
views** (Waiting on you, Inbox, Being built, Ready to become tasks, Security, Stale, Dropped by
Claude), **Saved** (your own filters, with **Delete** and **Save current as…**, kept in this browser; views saved in
the old left column carry over), then the sections with counts (Horizon, Area, Priority and the rest, Has tasks)
and **Clear all** again (the filter and the search). **Sort** offers Roadmap order (the default), Recently changed, Recently added, Deadline, Title and
Most blocked; the choice is kept in your browser and a saved filter keeps its sort. Below 600 px the two become one
**Filter and sort** button with a tray that also holds Group by and Compact. `f` opens the Filter menu, Escape
closes it with focus back on its button, and the arrow keys move between its rows.

A click on a title opens the **plan page**: the title, the status with the next step ("Next: AUTH-3 is running"), the
progress in words with a small bar, the summary, **Open in Plan
entries** and **More** (the start line and the `/add-to-queue` line as CLI chips), the tasks, **Details** with the
priority, maturity, size, id and history (closed by default, remembered), and the plan document itself (its plan
source at its anchor, other sources under "Also"). A long document shows its first part, with **Contents** (its
headings) above it and **Read the whole document** under it. From 1200 px the document keeps a readable line length and
the tasks and Details sit in a column beside it. Escape or **Back to the roadmap** returns to the same card. "Also" lists only
the sources that are not open. A plan without a document says so in a short box, with what to do next.

<p align="center"><img src="../../assets/screenshots/light-31-plan-page.jpg" alt="A plan page: status and progress, the plan document beside the tasks" width="800"></p>

Small things: the column headers of the Roadmap stay in view while you scroll the columns; a search or filter with
no match says what is in use and offers **Clear search** and **Clear filter**, and a screen reader hears the new
count. The start lines for the area, project and plan sit in one **Copy start line** menu at the end of the
breadcrumb. The deadline band shows only when a plan has a deadline. Below 700 px the room tabs
stay on one line and scroll sideways inside their row.

From plan to tasks: a plan with tasks has **See tasks**, which opens the Queue with `plan:<id>` in its search (the
search takes `plan:<id>` next to plain words; clear the search to see all cards again). A shaped plan (maturity
ready) without tasks has **Turn into tasks**: it adds nothing itself, but says that Claude splits the plan into queue
tasks and gives the `/add-to-queue` line to copy, with the checks before packing (open questions). A plan
that is not shaped yet says so under Tasks. When a task of the plan sits in a focus step, the tasks say **In focus
through step Tn**.

**Tools**, at the end of the tab row, holds the **Overview** and the maps. **Overview** has one card per area,
what is being worked on now and what waits on you. An area card shows its entry count, a priority bar and a maturity bar, how much is built and the
warning counts that are over 0. Each bar segment carries a symbol and its count (the word is in the tooltip), and one
shared legend above the cards explains the symbols and colors: priority is primary for Now, the warn tone for Owner
and neutral for Later (never red, which means an error), the same colors as in the list, the tree map and the
dependencies of Plan entries. **Details** under each card lists every group with its word
and count; a click on the card opens Plan entries filtered on the area. **Plan entries** shows the entries as a list (the Priority map, Tree map and Dependencies
are under Tools), with the toolbar's search, Filter, Sort and **Clean up plans** ([below](#clean-up-plans-and-add-to-queue); no left filter column) and the details of the selected entry, and **Open the plan page** for the reading
view of the same entry. Owner questions are in the Decisions room.

<p align="center"><img src="../../assets/screenshots/light-32-plan-entries.jpg" alt="Plan entries with the details of the selected entry: priority, maturity and the start line" width="800"></p>

<p align="center">
  <img src="../../assets/screenshots/light-07-plans-overview.jpg" alt="Tools, Overview: one card per area with priority and maturity bars" width="400">
  <img src="../../assets/screenshots/light-09-priority-map.jpg" alt="Tools, Priority map: plan entries per area and priority column" width="400">
</p>

<p align="center">
  <img src="../../assets/screenshots/light-10-plan-tree-map.jpg" alt="Tools, Tree map: areas sized by the estimate and filled by how much is built" width="400">
  <img src="../../assets/screenshots/light-33-plan-dependencies.jpg" alt="Tools, Dependencies: the selected entry with its neighbors" width="400">
</p>

The gear holds the settings and the help. A second click on the gear while Settings is open closes the panel, as
Close does. **How to use the board**, the mode line, the banner for weakened guards and **Find a setting** sit at the
top, seen from every tab; under them the settings are in four tabs named after what you want to do, with links to the **Safety options** and **Plugins** pages:

| Tab | What is in it |
|---|---|
| **Run & Cost** | **Models**, Limits and cost (concurrent tracks, daily quota, night run, the agents' context), Machine load, **Other clients**, **Auto-accept proposals**, **Helper agents**, **External review**, Review and agents, Scope and catalog |
| **Quality & Safety** | Gates (the gate time limits among them), Tests and evidence, the **Show the Checks tab** switch, Checks tab and learning, File and read guards, Command and secret guards, Permission prompts |
| **Git & Push** | **Backup** (on or off, where to, how often, how the last one went, **Back up now** and the restore command), Project and git, Merge and push (who pushes, pull requests, migrations), **Tidy**, Private and sharing, History and storage, **Undo last** |
| **Board & Interface** | **Guidance**, Board and advice (owner questions, writing style), Theme, Plans and focus, **Keyboard shortcuts**, **Cloud**, and **Logo and mascot** last |

Under the tabs, one closed fold, **Diagnostics & config file**, holds **Add a custom helper**, the helper runs,
**Modules**, **Setup**, **Rules from the skill** and the rows that are read only or changed in the file.

**Backup** runs the same `ravenseat backup` commands as the terminal, with the same refusals, and shows an error at the
button you pressed. **Turn on** first shows what is copied, where to and who can read it; nothing is sent before you say yes there.
**Turn off** leaves the files already in the backup where they are. An open board also starts a backup that is due: it looks
when it starts and then once a minute, whichever client leads the queue. Demo mode starts none.

**Other folders in the backup** is there once the backup has been set up. **Show the folders** counts the folders and files git
leaves out of the project, such as notes, and shows each with its size; none goes in until you tick it, and a tick is saved at
once. A tick takes the text files. A second tick under it takes pictures and other files too, which cannot be checked for
keys. Key files, private paths, links and other git repos in a folder never go in, and what can be made again, such as
`node_modules`, is named with the reason and cannot be ticked. Inside a folder you tick, only `node_modules` and caches are
left out for that reason: a `build` or `vendor` folder there goes in. The count stops after 20,000 files in all, and a
folder after that says "not counted"; it can be ticked all the same. A folder you untick stays in the older copies in the repo.

**Share with the team** is a tick of its own on each folder in that list, once the project has joined a team with the plugin
`team` (see [Shared folders](team.md#shared-folders)). The list is then there without a backup too. The tick runs
`ravenseat team folders add` or `remove`, and a refusal is shown at its row. The form says who can read the files, and that
they stay in the history of the team's repo after you untick. A shared row names who has the folder, the last exchange, files
with two versions and what is not shared. Under the list are the folders colleagues offer that are not in it, with name and
size, and a tick to receive them. The board asks for a joined team at most every 5 minutes, so the tick can take that long to
come after you join; where the list is there already, **Show the folders** or **Look again** asks at once. Only you can tick: plugins, tasks and agents under other clients are refused.

**Find a setting** searches every tab at once: the title, the key, the group, the explanation and the plain words a
new user types for each row (`lib/settings/keywords.json`: "money" finds the daily quota, "timeout" the gate time
limits, "database" the migration rows, "pull request" the draft PR row). A synonym table adds the words the settings
use ("too many agents" also searches concurrent and slots). Words match whole or from their start, so "pr" never finds
"process". While the box has words, the hits show in place of the tabs, best first, each with its tab and group; the
count is read out by a screen reader, `Esc` empties the box and the tabs come back. A link to a row that is not a hit
empties the search and opens the row in its tab. The board's own sections are found too (**Theme** for "dark mode", **Backup** for "lost computer",
**Undo last** for "undo", **Tidy**, **Modules**, **Add a custom helper**, **Setup**, **Rules**), each only while the
section is drawn (Modules only while a module has no switch of its own): the hit names its tab and the section and is
a link that opens the section in its tab. With **Show only what I changed** on, the search looks only at the changed rows; a
search with no hit says so and offers **Search all settings**, which turns the filter off. Settings always opens with
an empty box.

Each row shows its title, its control and one short line: the explanation's first sentence that says what the row
does (a note such as "Off by default." goes behind the **?**). The **?** after the title (a button, `aria-expanded`)
opens the rest in place: the full explanation, the default and where it is saved. The warnings never hide behind it:
**Weakened**, **No effect now**, **Protects against**, **Has effect only when**, the "Off: ..." line of a row that can
weaken a guard and the changed line with **Reset** stay in sight. A row the board cannot set (read only, or set in the
file) shows its value now, "now: ...", next to how to change it. A list row that is edited in the file shows its entries one per line, with
the command that writes it where there is one (`ravenseat kickstart gates --apply` for the gates, `ravenseat checks
packs --apply` for the review packs), else the file and the key. Choices say what they do ("Stop until you decide",
"Warn only", "Ask me first"); the stored values are the same as before.

<p align="center"><img src="../../assets/screenshots/light-11-settings.jpg" alt="Settings on the Run & Cost tab: models and limits" width="800"></p>

<p align="center">
  <img src="../../assets/screenshots/light-23-settings-checks.jpg" alt="Settings, the Quality & Safety tab" width="400">
  <img src="../../assets/screenshots/light-24-settings-guards.jpg" alt="Settings, the Safety options page" width="400">
</p>

<p align="center">
  <img src="../../assets/screenshots/light-25-settings-agents.jpg" alt="Settings, Run & Cost tab: the helper agents" width="400">
  <img src="../../assets/screenshots/light-26-settings-project.jpg" alt="Settings, Git & Push tab: project and git, merge and push" width="400">
</p>

<p align="center">
  <img src="../../assets/screenshots/light-27-settings-tidy.jpg" alt="Settings, Git & Push tab: Tidy with nothing to tidy, and Undo last" width="400">
  <img src="../../assets/screenshots/light-28-settings-board.jpg" alt="Settings, Board & Interface tab: guidance and owner questions" width="400">
</p>

The tabs are a real tab list: one tab stop, the arrow keys, Home and End move between them, and the board remembers
the last one per browser (an old saved tab that no longer exists, or no browser storage, opens the first tab). **Auto-accept proposals** has the switch, the classes K and U, max
estimate and max value, saved together through `ravenseat proposals auto` via `/api/proposals`, and the log of what
was auto-accepted with an Undo button per row, `/api/proposals-undo` = `ravenseat proposals undo <id>`; see
[queue.md](queue.md#auto-accept-of-proposals).**Helper agents**: one row per [helper agent](orchestration.md#helper-agents) with what it does, when it runs
(classes, labels, paths in plain text), an on/off switch (a checkbox with role switch; Space toggles it) and what it
has cost: runs, median and total minutes, tokens and USD, its share of the task cost, and H/M/L findings per run ("No
runs yet" until it has run). The switch is saved through `ravenseat helpers on|off <agent>` (the board posts to
`/api/helper` behind the key and the Origin check, like every other write; it never writes files itself).
**Guidance** is `ravenseat guidance quiet`: no advice about CI, gates or lockfiles, and the guards stay on.

A way in to one setting opens its tab first, opens the fold it sits in and focuses its control: **Turn it off in
Settings** at the end of the Checks view lands on **Show the Checks tab**, and a link in the weakened banner or in a
"Has effect only when" line lands on that setting's control, in whichever tab it is.

**How to use the board** opens the help in the same side panel. A contents list at the top links every section and
the legend; a link scrolls there and moves focus to the section's heading without changing the address (the key lives
in the `#` part). The sections come in the order a new user needs them: What the board shows, Waiting on you and
Decisions, Picking and running work, The task panel, Focus, Plans and Queue, Checks and Statistics, then the advanced
parts: Filter, tabs and grouping, Bulk actions, Batch queue, The keyboard on the board, and Areas last, followed by
the legend. Opened from Settings, the help has **Back to menu** first in its header, which goes back to Settings with
focus on **How to use the board**; Esc and Close close the panel and focus goes back to the gear.

<p align="center"><img src="../../assets/screenshots/light-29-settings-help.jpg" alt="How to use the board: the help with its contents list, opened from Settings" width="800"></p>

Each room has a small **?** in its own header that opens the help at that room's section, with focus on its heading;
closing the help puts focus back on the **?**. It sits after the heading in Decisions, Checks and Statistics, first in
the Focus toolbar, last in the Plans breadcrumb line, and in the **In queue** column header for Flat and Project lanes
(the queue has no header of its own). Its name for a screen reader is "Help for Decisions" and so on. It is drawn
24 px with a 36 px hit area (44 px on touch), so no header and not the fixed top grows. Settings itself has the
**How to use the board** button instead.

**Every setting by category.** The tabs list every row of the settings registry (`lib/settingsRegistry.js`,
one file per area under `lib/settings/`, the same list as `ravenseat settings`) in its category: Project and git, Limits and cost, Machine load, Gates, Tests and
evidence, Checks tab and learning, File and read guards, Command and secret guards, Merge and push, Private and
sharing, Review and agents, Scope and catalog, Board and advice, Cloud, Plans and focus, History and storage; the
table above says which tab holds which. A category can have
one line under its title for what its rows share (Checks tab and learning explains the shared cap of three guard
proposals). Each category shows its basic rows first; the advanced ones are marked **Advanced** and
folded (closed) under them. In lite mode a row that only matters in full mode is hidden behind one line per category
("2 more apply only in full mode (why). Show them"), and a category with nothing for lite is one closed line. Each row
shows its default and where it is saved: **Saved only for you (queue.json)** or **Saved for the project
(queue.config.json, remember to commit)**. A row whose value differs from its default instead shows what it is now and
one line "Changed from the default (<default>)." with a **Reset** button, which sends the default through the row's own
path (`/api/setting`, or `/api/limit` for a limit), so a reset that would weaken a guard opens the same dialog as any
other change. The switch **Show only what I changed (N)** above the tabs (the board's `ravenseat settings --changed`)
puts the changed rows of every tab in one unfolded list instead of the tabs; it is remembered per browser, and a link
to a setting that is not in the list turns it off. A row changed in its own section (Checks, Cloud, Auto-accept and
the like) links to that section instead of having a Reset, and after a Reset in the list the focus moves to the next
Reset (or to the switch when the list is empty). A guard that is weaker than its default gets a **Weakened** mark and is named
in a banner at the top. A row that guards against something has one line "Protects against: ..." under its
explanation (the same text the weakening dialog shows); an advice row has none. A row that has an effect only while another setting is on says "Has effect only when <that
setting> is on", with a link to its row; while that setting is off the row is dimmed and marked **No effect now** (the
tooltip says which setting is off), but it stays in place and can still be changed. The limits keep their fields and guard rules (`/api/limit`); a setting that has its own section
(Guidance, Checks, Columns, Cloud, Auto-accept, Helper agents, Logo and mascot) is only there, with its real control,
and has no second row in its category (the Cloud category's other rows sit inside the Cloud section); the other rows with a switch,
a choice or a value save through `/api/setting` (= `ravenseat settings set <key> <value>`). Some choices show plain
words instead of their value (Who pushes reads **Only when I say push** for `owner`; Night run reads **On: new tasks
also start at night** and **Off: pause new tasks in the night window**); what is saved is still the value the command
takes. The board remembers which folds you opened, per browser.

**Weakening a guard.** Choosing the weaker option of a row that guards something (for example the secret scan off, git
hooks and config to warn, auto-accept on) does not change it. The control stays as it was, and the same red dialog
opens for every weakening: **This lowers a safety guard**, the setting's name, what the guard protects against, why
turning it off is not a good idea, what changes (from -> to, in the words the control shows), where it is saved and
how to undo it (set it back, or the `ravenseat settings set` command when one sets the value back exactly). With a
key held at the end, OK waits until that key is let go, so a held Enter never presses it. **OK, lower the guard** stays disabled until the slide at the bottom reaches the
end: drag the handle to the end (letting go earlier puts it back), or focus it and hold the right arrow key or Enter for
about a second, or press End (a screen reader can also step it with the arrow keys; it is a slider with "Not
confirmed" or "Confirmed"). Only OK then sends the change. A single click or one key press on the slide does not
complete it, and Cancel, Close, Escape or a click outside change nothing. The server refuses the same change without the dialog's confirmation (422), and the change writes a
`setting-weakened` row to the time log. Going back to the stronger value needs no dialog.

A [custom helper](orchestration.md#custom-helper-agents) has a **custom** badge, its scan level (red, yellow or
green) and its review state: **Approved** (with who approved it and when, in local time), **Needs review** or
**Changed since approval** (the file differs from the approved one, so it is turned off). Its switch is disabled,
with the reason read out to a screen reader, until it is approved for the file as it is now. **Add a custom helper**
takes the path to an agent file (`.md`) and an optional name, and posts to `/api/helper-add`, which runs
`ravenseat helpers add`: the file is copied, scanned and registered, and stays off. The board has no way to approve a
helper: approval is `ravenseat helpers approve`, after Claude has read the file and the owner has said yes (the `add-helper`
skill), and `/api/helper` refuses to switch on a helper that is not approved.

## Clean up plans and Add to queue

**Clean up plans** sits in the toolbar of Plan entries. It opens a panel under the toolbar with one row per plan entry
that is not dropped: the computed verdict as a chip, one line of evidence and one button. The verdicts come from
`ravenseat plan cleanup --json` (read-only; what each verdict means is in
[the plan register](plan-register.md#cleaning-up-the-register)). The buttons:

| Verdict | Button | What it does |
|---|---|---|
| built? close, maybe fixed | **Close** | Drops the entry, with the reason prefilled from the verdict |
| stale? | **Keep** | Records that you checked it (`plan verify` by the owner), which resets the entry's age |
| add-as-task candidate | **Add as task** | Opens the Add to queue form for the entry |
| dead source path, anchor without heading, possible duplicate | **Open entry** | The entry's details, where you edit or combine it |
| in queue, no action | none | |

Rows where "does the code cover this plan?" matters also have a quieter **Ask an agent**: it adds a proposed
read-only task (`ASK-…`) linked to the entry, and its answer shows on the next cleanup. Rows can be selected (a
checkbox each) and closed or kept together.

**Add to queue** is on the Documents tab of a plan entry, and the cleanup row's **Add as task** opens the same form: a
dialog with the task id (from the entry id, `PL-FINDING-12` gives `FINDING-12`), title, class, domain, mission (the
entry's title, summary and sources) and files. **Preview** runs `ravenseat add --plan <id> --proposed --dry` and
writes nothing; **Add to queue** saves the same form. The task is always a proposal linked to the entry: it starts only
after you approve it, and the entry shows "in queue" meanwhile.

Every write here is your click with a preview first, through the `ravenseat` CLI. A register or queue that changed
since the preview answers in words and asks for a new preview, and the toast offers **Undo** after Close and Keep.

## Keyboard shortcuts

`?` opens an overview of every key on the board (also from the gear: Help, Keyboard shortcuts). `/` goes to the
search, `g` and a letter opens a tab (`d` Decisions, `q` Queue, `c` Checks, `s` Statistics, `p` Plans), and `j`/`k`
move between the cards in Flat and Project lanes; `Enter` opens one. Decisions keeps its own keys. No shortcut fires in a
text field, a dialog or with Ctrl, Alt or Cmd held, so the browser's own keys are untouched. The left and right arrows
belong to the [Learn](#learn) card while it is open.

## Command palette

`Ctrl+K` (`Cmd+K` on a Mac), or **Open the palette** in the `?` overview, opens one field that finds a view (the tabs),
Settings, Since you left, a card by id or a word of its title, or a setting by its name or explanation. The arrows move,
`Enter` goes there (a card opens through its deep link, a setting opens Settings on its row), `Shift+Enter` or **Copy
command** copies the `ravenseat` command behind the item (`ravenseat info EX-12`, `ravenseat settings board.timeline`), and
`Esc` closes. It never changes anything itself: a switch is changed in Settings, where a weakened guard asks first. It
never fires in a text field or a dialog. In the Plans room `Ctrl+K` stays the Plans command line, so only one palette
opens.
## Structured search

The search box takes fields next to plain words: `class:D status:blocked age>2d`. Fields: `class` (exact, so `D` is not
`D+`), `status` (`blocked` is what the board calls Blocked: a block, or waiting on something), `project`, `block` (an open block's code), `label`, `plan`,
`age` (time since the card last changed: `age>2d`, `age<3h`, with m, h, d, w) and `cost` (measured USD: `cost>1`). A
comma or a repeated field is "or" (`class:d,u`), different fields are "and", and a leading minus leaves out
(`-class:K`). Plain words search id, title, feature and project as before. Typing a field name or `field:` opens
suggestions under the box (arrows, `Enter` or `Tab` takes one, `Esc` closes the list); an empty box lists the fields. An
unknown field or a bad value shows a hint under the box and is ignored, so a typo never empties the board. The rules are
`lib/boardSearch.js`.
## Deep links and the tab title

The view and the open card stand in the address, for example `#view=flat&task=EX-12`, so the back button works and a
link opens the card directly. `#view=learn&lesson=<id>` opens a [lesson](#learn). The board key is never written there: a link with `#key=` is stored for the tab and the key
taken out at once. `ravenseat board open --task <id>` opens the running board on that card the same way; with
`--no-open`, or when no browser opens, it prints the link without the key, to paste into the board's tab. The tab title starts with the number of decisions waiting on you, `(3) Queue board`; running tracks are not counted.

## Next step bar

The board no longer has this bar: it repeated what two other places say. What waits on you is counted on **Decisions**, and
**Next up** over the columns shows the next task, or why nothing starts and, when you stopped new tasks yourself, a
**Resume** button.

## Since you left

<p align="center"><img src="../../assets/screenshots/light-40-since-you-left.jpg" alt="Since you left, expanded: the numbers since the last visit and the latest events" width="800"></p>

A band under the Decisions head. Closed, it is one line with the numbers that are not zero. **Expand** shows the window
in words ("since 21:40 yesterday (9 h 20 min)"), five numbers (merged, recovered without you, blocked now, waiting on
you, spend) and the latest events, grouped by kind. A failure (a red
gate, a red base, a conflict, red CI, a new blocker) says **Failed** in words; an event with a task links to its card.
Hidden when nothing happened in the window; X hides it for the visit. The
numbers come from `lib/awaySummary.js`, the same join `ravenseat since` prints.

The window is a choice on the band (remembered per browser, default last seen): since last
seen, the last 24 hours or the last 7 days. Last seen is the server-side mark `<dataFolder>/seen.json`, set when
Decisions has shown the band for 5 seconds while the page is visible, by **Mark seen**, or by `ravenseat since --mark`;
never by a hidden tab. Without a mark, or one older than 7 days, the band shows the last 24 hours and says so. The board
keeps the window it opened with for the visit. **Decided** at the bottom follows the band's window, and the **New since
last visit** filter uses the seen mark too (this browser's last visit when there is none).

## Quick filter buttons

A row over the columns with **Changed 24 h** (added, edited by you, started, delivered, blocked, checked or finished in
the last day; your edits on the board (moving a card too) or with `ravenseat edit` or `edit-many --by owner` stamp `edited_at`, an agent's do not),
**Older than usual** and **Red gate** (an open task whose gates or done command failed). One click turns a button on or
off; several combine. They filter every column, and the empty state's Clear filters turns them off too. What is pressed is
remembered per browser. On in lite and full mode.

**Without project (N)** stands beside them while there are tasks without a project, with an uncertain proposal, or whose
project conflicts with the files or the plan. It shows only those cards and opens the list where you accept the proposals.

From 1200 px wide, the numbers above the columns count **Running**, **Waiting on you**, **Done, last 7 days**, **Blocked**
and, when there is any, **On hold**. Work on hold waits by choice, so it is never in the red Blocked number. Press a number
to see the cards it counts.

## Timeline

<p align="center"><img src="../../assets/screenshots/light-37-timeline.jpg" alt="The Timeline: what finished in the last day and the focus steps ahead" width="800"></p>

A tab with the plan from `ravenseat schedule` (`GET /api/schedule`, cached a minute). What finished in the last 6 hours
(**Show the whole last day** shows the rest, and this browser remembers it) and what runs come first, then one row per focus step (or per project). Bars give a rough band, never a promised time;
a wait on you is hatched, a review is the thin end of a bar, and tasks that cannot start are listed by reason, the
first 10 and then **Show all**. The legend and the notes are in one closed line, **Legend and notes**.
**Table** shows the same tasks, folded by Running, Planned, Cannot start and Finished (closed at first), with a header
that stays in view; on a phone each task is two lines. The chart scrolls sideways inside its box. A click on a bar opens the card.
`board.timeline` (on in full, off in lite), 3 days ahead, rows by focus step.

Each focus step has a shaded band from P50 to P85: the plan is played many times with lengths drawn from the measured
actual-to-estimate ratios (the last 28 days, at least 5 measured tasks), so the row says "done around X (likely by Y)".
Finished tasks count from the archive too. Under the chart a backtest line says how often past steps were done by the end of their band, played with today's limits: a past day with an overdue open task is late, and one whose open tasks still have time is left out and counted in the line. The band and the backtest are worked out in the background; if that fails, the chart is drawn without them and says why. Tasks get no band of
their own, only their one rough bar; in a step with a band that bar drops its likely-range line, since the step's band
shows the same doubt. The band can start after the step's last bar: the bars use typical lengths and some tasks take
longer, so the chart says so in one line. The table view has a step table with the same numbers. With too little data
the row says why there is no band, and the bars keep their likely-range line.
Drag a planned bar up or down within its focus step to give it a new place (`ravenseat rank`), or a step row up or
down to change the focus order. With the keyboard: Space lifts, the arrows move, Enter drops, Escape cancels; the
table has **Move up** and **Move down**. Time is calculated, so a sideways drag, or a task dragged into another
step, is refused with the reason. While you drag with the mouse, a ghost of the bar follows the pointer, the step row
it lands in is lit with a thick mark at its new place and a tag such as "Place 2 of 3, below UI-4"; a refusal lights
the row in red. Escape, or leaving the window, cancels the drag. Hover a bar to see whether it moves: one that ran or
is running says why it cannot. Marked tasks (Ctrl-click) in one step move as a block. A drop first shows the dry
run and what it does to the plan in words, then **Save order** or **Cancel**; every save has **Undo**.

## Other projects

When you run Ravenseat in more than one project, Settings (the gear) has a link **Other projects**, under the tabs. It
opens a small list of the other projects on this machine: how many owner questions wait in each and for how long, when
the project was last seen, its folder and the command that opens its board, with **Copy**. The longest waiting comes
first. The link is not there when no other project has written a summary. `ravenseat projects --others` prints the same
list. It is for looking only: no tasks or titles from the other projects, and nothing here changes them.

How it works: at its pulse each project writes one small file of its own in the machine's gate queue folder
(`QUEUE_GATE_QUEUE_DIR`, else a folder for your user under the system's temp folder), in `projects/`. It holds the
project's name and folder, the number of open questions and the time of the oldest, the number of running tracks, whether
the queue is stopped (`pause --drain`), the time and the port of a running board; never a title, a question text or the
board key. It is written when something changed or after 10 minutes. A project never writes or deletes another's file,
and no board calls another. A project not seen for 24 hours, or whose folder is gone, is shown as not active; after 30
days it is left out. A file that cannot be read is left out and the rest are shown.

`"projectsGlance": { "enabled": false }` in `queue.config.json` turns it off for this project: no file is written, its
own file is removed at the next pulse, and the board has no list.

## A page of your own

A [Ravenseat plugin](queue/plugins.md) can bring up to ten pages. In its `ravenseat-plugin.json`:

```json
"needs": ["pages"],
"board": { "pages": [{ "name": "week", "title": "My week", "file": "week.html" }] }
```

`file` is one HTML file in the plugin's folder, at most 1 MB, with its script and style in it: the page can load no other
file or address, only `data:` pictures and fonts. It has no storage of its own. It asks the board for data with a message and gets a copy back:

```html
<p id="open"></p>
<script>
  addEventListener('message', (e) => {
    if (e.data.ravenseat === 1) document.getElementById('open').textContent = `${e.data.data.openTasks} open tasks`;
  });
  parent.postMessage({ get: 'figures', id: 1 }, '*');
</script>
```

| `get` | `data` in the answer |
|---|---|
| `tasks` | the cards on the board: `id`, `title`, `status`, `column`, `project`, `feature`, `class`, `ready` |
| `focus` | the steps in focus: `title`, `now`, `waiting`, `ready`, `minutesLeft` |
| `figures` | how many cards each column has, `openTasks` and `waitingOnYou` |
| `panels` | what the panels of the page's own plugin last answered, never those of another plugin: `name`, `title`, `data` (as the panel gave it, checked), `ageSec`, `error`, `running`. An empty list: the plugin has no panels that run |

The columns, in `column` and as the names in `figures`, are `queue`, `proposed`, `batch`, `inProgress`, `review` and `built`.

The answer repeats `get` and `id`. Before the board has read the queue, `data` is `null`. Ask again when you want newer
data, but not in a loop: each `get` is answered at most about three times a second. Of the questions that come in between, only the
newest gets an answer. Any other message is ignored, and noted once in the browser's console.

`panels` is answered at most every 2 seconds, and `data` is `null` when the board could not get an answer. Asking works as when the panels
are on the screen: each one runs at most once a minute, also one you have set to **Not shown**. A panel that has not answered yet
has `data: null` and `running: true`. The page of the plugin [`machines`](machines.md#on-the-board) is an example.

The sandbox keeps the page from the board key, the board's storage and every owner action. It does not make the page honest or
quick: it can show what it likes inside its frame (the board writes the plugin's name above it), and it can be slow. **It can
also send what it reads, such as task titles, to another machine:** the board asks the browser to block direct connections (WebRTC),
but Chrome did not follow that rule when we tried it (December 2026). A resource hint (`preconnect` or `dns-prefetch`) with data in
the host name may get out too. In its frame it cannot move on to another site; opened by its own address in a
tab it can, but there it gets no data from the board. The plugin's own script still runs with your rights, so turn on only plugins you trust. An open page has its own address,
`#view=page&page=<plugin>/<name>`, which opens only a page you have put in the menu.

## Empty queue

When the queue has no task that is not done or cancelled, Flat and Project lanes show a first-run card instead of
empty columns: 1. add work (the **Add task** button, say "add to the queue" in Claude Code, or `ravenseat add --file`), 2. start the queue with
`/ravenseat:queue`, 3. answer questions in **Decisions** (the tab at the top with the count), plus a link to the help.
A queue that has never had a task also offers the demo board above it (see Demo mode).

## Demo mode

A made-up project, Pebble, with work in every column, questions to answer and a few days of history, so a first-time
user can see what a busy board looks like. An empty board that has never had a task offers it: **Show me a demo
board**, **Not now** (back on the next visit) or **Don't show again** (stored for the project in
`<dataFolder>/demo-offer.json`). The first real task ends the offer; after that **Show demo board** at the bottom of
Settings opens it.
While it is on, a banner at the top of every view says **Demo data: nothing here is real**, with **Back to my board**
and **Reset demo**, and the tab title starts with `Demo · `.

- **You can** answer questions, approve, mark QA ok or a deviation, edit, cancel and move cards, change the focus and
  filters, and read every tab and Settings.
- **Not in demo mode**: starting or filling work, the night run, agents, cloud sessions, push, merge, pull requests,
  git, gates and checks, new plans and project files, and settings changes. The server refuses them with "Not in demo
  mode" (409); anything not on its allow-list is refused.
- Branches, diffs and the Checks tab are empty, since the demo has no git. Commands you copy run on your real queue.

The demo lives in `<dataFolder>/demo/` (gitignored with the data folder), and while it is on the board reads and
writes only there. Nothing is copied from it into your queue, **Back to my board** deletes nothing, and a CLI command
in the project never sees it. **Reset demo** makes the folder again from the snapshot in the plugin, with its dates
moved to now. A restarted board starts on your own queue.

## Learn

`#view=learn` opens a small coach card at the bottom right with the list of lessons; `#view=learn&lesson=<id>` opens one.
The board stays usable beside it. **Learn Ravenseat in short lessons** opens it from the help ("How to use the board"), the
card on an empty queue and the demo offer. The four lessons are your first task, the board and Decisions, questions and
recommendations, and review, merge and push. Install, common problems and bug reports are in [Start here](start-here.md).

- **Back** and **Next**, or the left and right arrow keys, move through the steps, and `Esc` closes the card. The keys work
  while focus is in the card or on nothing, never from a field or a card on the board.
- A step can open a view and put a ring around what it talks about. When that is not on the page, the card says where to
  find it.
- A lesson on the demo board has **Open the demo board**. The lesson and the step are still there after the switch.
- The lessons you have done and your place in the last one are kept in this browser only.

The lessons are `LEARN` in `board/learn.js`: per step the `text` (plain, apart from `<code>`, `<strong>` and
`<term tip="…">`), and optionally `target` (a CSS selector), `view`, `card` (open a question's card first where
Decisions shows only the list) and `doc` (a link).

## Stale data

When the board cannot get a fresh state, it says so instead of looking live. One banner below the top says what is
wrong, when the last good update was, and what to do:

- **No server** ("The board lost contact with its server at 18:54."): the server stopped or the network is gone. The
  banner shows `ravenseat board` with a Copy button, and the board keeps trying by itself.
- **The queue file cannot be read** ("The board cannot read the queue file."): the server is up but queue.json is half
  written or broken. It tries again by itself.
- **A server error**: the server answered with an error; restart the board if it keeps happening.
- **Old data** ("The board has not been updated since 18:54."), on the warn tone: no error, but no fetch for over a
  minute, for example after the computer slept. It updates when the tab is in front.
- **The key changed** (the server was restarted): the key banner with the link field, plus the time of the last update.

The first three are on the danger tone (something is broken), old data on the warn tone. Each has **Try again**. While
the data is stale the cards are dimmed (surface and text color, not opacity, so they keep 4.5:1, with a dashed edge),
the running times stop at the last update ("times on the cards are as of then"), and **Changes are paused**: a write,
a drag or a Space lift is refused with a toast that says why, so nobody acts on old data. The status line only says
"Not updated since 18:54" meanwhile. Error text is plain words, never a code like "Failed to fetch" or "HTTP 503", and
never the key. When updates come back, the banner goes by itself and the board is drawn again, without a reload. A
screen reader hears going stale and coming back once each (a polite live region); a retry that fails again is silent.

## Modules

Some parts of the board can be switched off with `features` in `queue.config.json` (see
[configuration](queue.md#configuration)). The board server sends the resolved switches with the state, and the board
hides what is off:

| Key | Default | Hides when off |
|---|---|---|
| `plans` | on | The Plans button (and the room; a `?room=plans` link falls back to Queue) |
| `focus` | on (off in Lite mode) | The Focus tab |
| `statistics` | on | The Statistics tab |
| `plugins` | on | The Plugins tab. Off hides only the tab: plugins that are on still run |
| `cloud` | off | The Cloud tab, the "Suitable for cloud" filter and the Cloud row in the task detail |
| `follow` | off | The `/follow` page and its link in the terminal |

Each module has a row with its switch in the gear's categories (Plans and focus and Board and advice, both in the Board
& Interface tab; `/api/setting`, the same as `ravenseat settings set features.<name> on|off`). The board reads
queue.config.json when it starts, so restart it after a change. A module without such a row (from an older server) is
listed in the read-only **Modules** section of the **Diagnostics & config file** fold instead, never in both.

The cloud is the exception, because the board has its own section for it. The gear's **Cloud** section (Board & Interface tab) has one switch for all
of it (the same as `ravenseat cloud on|off`) and needs no restart. Off, nothing about the cloud shows. On, the section also
has the Cloud tab and the settings from `ravenseat cloud settings`.

## Update banner

The news of a newer version shows in four places: the banner on the board, one line in the terminal (`ravenseat show` and
`ravenseat doctor`), one line in the chat from the agent that runs the queue (at most every 12 hours, until you update or
hide the version), and one line in the morning brief.

When a newer ravenseat is out, a banner below the top says "ravenseat X is out (you have Y)", links to the CHANGELOG and lists the
steps with a Copy button each: `claude plugin update ravenseat@ravenseat`, then `/reload-plugins` (or a new session),
then `ravenseat setup --settings`. A vendored install gets `git pull` in your Ravenseat folder and
`node scripts/install.mjs <project> --overwrite` instead, and a copy installed with `node scripts/install.mjs --user` (Codex or
Antigravity alone) gets `git pull`, that same command again and `ravenseat setup --upgrade`. Close it with the X: it stays away until a newer version is out.
The X is remembered in this browser and in `<dataFolder>/update-check.json`, so other browsers, the CLI line below, the chat
and the morning brief stay quiet about that version too; `ravenseat update dismiss` writes the same field, and the board then hides it as well.

How it checks: the board server (not the browser) fetches the published `plugin.json` from GitHub at start, at most
once per 12 hours (cached in `<dataFolder>/update-check.json`). It is a plain GET with a 3 second timeout that sends
nothing about you or the project; any error just means no banner. Turn it off with `"updates": { "check": false }`
in `queue.config.json` (the old `"board": { "updateCheck": false }` still works); it is also off when `DISABLE_UPDATES` or
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set. Off never stops any work.

Without the board: `ravenseat show` prints one line, `ravenseat X is out (you have Y): claude plugin update
ravenseat@ravenseat, then ravenseat setup --settings`, at most once a day per version, and `ravenseat doctor` prints it as
an INFO row every time. `show` only reads the same cache and never waits on the network: when the cache is older than 12
hours it starts a background refresh (the same check and timeout), so the answer is there next time. `doctor` checks
directly when the cache is old. The line stays out of `--json` output, agents (track worktrees and the agent role), CI
(`CI=true`) and hooks, and out of every other command, so agent output stays clean. The chat line comes from the
orchestrator's pulse and the morning brief's from `ravenseat since --brief` or the brief on your return; both read only the cache.

Setup after an update (local, no network, also with the check off): `ravenseat setup --settings` records the plugin version
it set up in `<dataFolder>/setup.json`, and so does `ravenseat setup --record` (only that file), the last step of
`/ravenseat:setup`. When the installed plugin differs from that record, the banner names `/ravenseat:setup` for a full run
and has a **Record setup** button for a setup already done (the same write as `--record`; no settings file changes).
This notice cannot be closed; it goes away once setup is recorded. If setup was run for a newer plugin than the running board, it says to restart the board.

## Logo

The picture in the upper-left corner is loaded from `<dataFolder>/logo.webp` if it exists, otherwise from
`scripts/orchestrator/queue-board/logo.webp`. Keeping the picture there is a friendly request, not a license
condition (see "The name and the logo" in the README).

## The mascot

Speech bubbles come only from the mascot: the Ravenseat logo, the default picture, never talks and is not a button.
With **Show the mascot instead of the logo** on (see Logo or mascot below), the mascot in the upper-left corner
spans both rows of the top and now and then says something in a speech bubble: a night line when you work
between 00:00 and 05:00, encouragement, a statistic from the queue (the priciest task today, the oldest card in
Review, proposals waiting, and so on), and events between two polls (merged, queue empty, new owner question, high
finding, weekly quota over 90 %). Click the mascot for a line; five clicks within ten seconds gives another one.
On a phone (720 px or less) the bubble takes its own row under the top, at most three lines, and pushes the board
down while it shows, so it never covers a tab or a button.

Timing rules: a night line at most every 30 minutes, random chat at most every 10 minutes, events at most one per
minute. A line is never repeated within the last 8. The bubble stays 10 seconds (longer while the mouse is over it)
and closes on click. The text is always set as plain text.

**Modes.** The gear menu has a **Mascot** choice: **Chatty** (everything), **Events only** (only events and clicks)
or **Off** (no bubbles at all). The choice is remembered in this browser, like the theme. The default for every
browser comes from `queue.config.json`:

```json
"board": { "port": 2000, "title": "Queue board", "mascot": "chatty" }
```

`ravenseat board --mascot off` overrides it for one run. With `"off"` from the config or
the flag, the mascot is off for every viewer: no bubbles, no click, nothing is computed on the server, and the choice
in the gear is locked.

**Logo or mascot.** The Ravenseat logo is the default picture: as tall as row 1 of the top, quiet, and row 2 runs
from the left edge under it. **Show the mascot instead of the logo** under Logo and mascot (the last section of the
gear's Board & Interface tab) switches to the mascot (`/logo`), per browser: it spans both rows (row 2 then starts after it, and
the top keeps its height) and it is the only figure that talks. The modes above decide how much it talks.

**Hiding the picture.** Off keeps the picture. To remove it completely in one browser, click **Hide the picture
completely** in the gear. **Show the picture again** in the same place brings it back.

**Your own phrases.** The board ships the mascot's full built-in repertoire (night owl jabs, encouragement, stats roasts, events and vibe-coding jokes) in `lib/queueMascot.js`. To use your own, put
`mascot-phrases.json` in the queue's data folder (`<dataFolder>`, default `scripts/.queue/`, which the installer adds
to `.gitignore`, so your phrases never end up in git). Categories you leave out keep the built-in phrases; an
invalid file falls back to the built-in set and prints one line in the board's terminal.

```json
{
  "version": 1,
  "night": [{ "text": "It is {time}. Go to bed." }],
  "encouragement": [{ "text": "{done_today} done today.", "weight": 2 }],
  "statistics": [{ "text": "{id} cost ${cost} today.", "source": "priciest" }],
  "events": [{ "text": "Merged {id}!", "event": "merged" }],
  "vibe": [{ "text": "Another round. Onward." }]
}
```

- `weight` (optional, up to 10) makes a phrase more likely within its category.
- Placeholders that every phrase can use: `{time}`, `{done_today}`, `{done_week}`, `{days}` (days without a high
  finding), `{night_cost}`, `{n}` (answers after midnight) and `{p}` (weekly quota in percent, only with a calibrated
  quota). A phrase whose placeholder has no value right now is skipped.
- Statistics phrases take their values from a `source`: `priciest` ({id}, {cost}), `fixRounds` ({id}, {n}), `inbox`
  ({hours}), `review` ({id}, {hours}), `nightShare` ({share}), `proposed` ({n}), `qa` ({n}), `record` ({n}),
  `responseTime` ({min}), `remaining` ({n}, {date}) and `dPlus` ({min}). Without `source` it is guessed from the words
  in the text.
- Events: `merged` ({id}), `queue-empty`, `new-question`, `high-finding` ({id}), `quota-90` ({p}), `click` and
  `click-5`.
- Vibe phrases get a higher chance for 15 minutes after a D/D+ review is merged or a fix round starts.

## Files

The board is plain files under `scripts/orchestrator/queue-board/`, with no build step and no CDN. `queue-board.mjs`
serves only the files in its allow list (`STATIC`), all with the same strict Content-Security-Policy (`script-src
'self'`, no inline script).

- `index.html`, `board.css` and `theme.css` (built by the server): the page.
- `board/longlist.js` and `board/longlist.css`: the one long list (`longList`: groups, 10 rows first, **Show all**), long
  text (`longText`), fold (`longFold`) and queue reason in plain words (`reasonInWords`). Use them on every page with
  many rows or a long text, never a "show more" of the page's own.
- `board/`: the board itself, 43 classic scripts that `index.html` loads in this order with `defer`:
  `core.js` (constants, the state, helpers, toasts), `helptexts.js` (the `HELP_TEXTS` registry), `tips.js` (tips and
  toggletips, see below), `api.js` (key, API calls, fetching, the warning dialog), `lazyParts.js` (a view in parts), `longlist.js` (above),
  `cards.js` (filters, search, the card), `draw.js` (the columns, the chain, the strip), `views.js` (Focus wiring,
  grouping, saved views), `menus.js` (help, project lanes, the Filter menu), `statistics.js`, `statsPrint.js` (Print report), `settings.js` (the
  gear), `projectsGlance.js` (the Other projects list), `clients.js` (Settings > Other clients and the client choice on a task), `taskTypes.js` (Settings > Task types and the type choice on a task), `advReview.js` (the external review: its section in Settings, the counter at the top and the last results under Checks), `backup.js` (the section Backup in Settings), `securityAudit.js` (the last security audit on the Checks tab), `hooks.js` with `plugins.css` (the Plugins tab), `pluginPanels.js` (the panels of plugins in Statistics and on top of Flat), `pluginPages.js` (the plugins' own pages: menu, frame and message channel), `question.js` (the one renderer for owner questions and answer buttons), `decide.js` (the Decisions tab and its count), `checks.js` (the Checks tab), `routing.js` (the Routing tab), `panel.js` (the detail panel), `edit.js` (cancel, decline, edit, markdown),
  `select.js` (multi-select and the selection bar), `bulk.js` (bulk dialog and undo), `interact.js` (writing, drag, keyboard), `top.js`
  (theme, gear sections, modules, view tabs), `cloud.js` (the Cloud view), `timeline.js` (the Timeline tab), `timelinemove.js` (the Timeline's drag for order), `route.js` (deep links and the count in the
  tab title), `keys.js` (the shortcuts and the `?` overview), `palette.js` (the Ctrl+K palette), `search.js` (the structured search's suggestions and hint), `learn.js` (the Learn coach) and `start.js` (update banner, logo and
  the start). They share the page's global scope, so a top-level name in one is visible in the others, as when they
  were one `board.js`. Code that runs while a script loads may only use names from the scripts before it; a new
  file goes into `BOARD_SCRIPTS` in `queue-board.mjs` and into `index.html` in the same place.
- Tips and toggletips (`board/tips.js`, `board/helptexts.js`): to give an element a short hover and focus tip, add
  `data-tip="text"` (data-driven text) or `data-tip-id="<room>.<thing>"` (a key in `HELP_TEXTS`); `tipAttrs(idOrText)`
  gives either for `el()` or the SVG helper, and SVG elements work too. The tip shows after 400 ms of hover, at once on
  keyboard focus, can be hovered, and Escape hides it without moving focus. A tip on an element that takes no focus
  (an SVG bar, a `<span>`) shows on hover only: keyboard and touch users never see it, so the same information must
  also be reachable another way (a focusable trigger, a toggletip, the chart's summary or a table). A focusable trigger
  also carries its tip as `aria-description`, kept current on every focus. For longer help, or help with buttons,
  use `toggletip(id, { label, extra })`: a "?" button that opens a small non-modal popup with the entry's `tip`,
  `more.text`, a button per `more.settings` key, the `extra` nodes and "More in the help" when the entry has `help`; its
  text is read once through a polite live region, since focus stays on the button. A new
  entry goes at the end of `HELP_TEXTS` (one block per track): `'stat.thing': { tip: '…' }`, plain text, at most about 200
  characters in `tip`. `helpText(id)` reads an entry; `hideTips()` hides both.
- `a11y.js`, `performance.js`, `graph.js`, `plan.js` and `mascot.js`: shared helpers and views with their own
  `window.Queue…` object; the pure rules they use are served from `lib/` (the same files the tests use).
- `plans/`: the Plans room (see [plan register](plan-register.md)).
- `api/`: the server's `/api/*` route handlers, one module per route group (tasks, focus, plans, plan edits,
  actions, settings, views, and the shared write tools). `queue-board.mjs` stays the entry point and route map; these
  files run only on the server and are never served (`STATIC` is an allow list).
- `data/`: what those routes send, built on the server, one module per group: `tracks.mjs` (git, base health, push
  batch and the agent badges), `state.mjs` (the board's state), `statistics.mjs` (the time log, Statistics, History,
  Timeline and "Since you left"), `plans.mjs` (the plan register and its live update), `advReview.mjs` (the external review), `backup.mjs` (the backup, and the start of one that is due), `securityAudit.mjs` (the last security audit) and `setup.mjs` (the update
  banner and the setup panel). Each keeps its own caches; like `api/`, never served.
