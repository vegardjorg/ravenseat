# Ravenseat plugins

A Ravenseat plugin is a small script that runs when something happens in your queue: a message when a task is merged, a check
before a merge, a setup step in a new worktree. It is not a Claude Code plugin.

**A plugin runs on your machine with your rights, your environment and your tokens.** Read one from someone else before you
turn it on.

## Start here

Ask Claude, use the **Plugins** tab on the board, or run the commands below. Four ways in:

| You want | Go to |
|---|---|
| to try one that stays on your machine | [Try one](#try-one-standup-note) |
| Slack, Discord, Telegram, ntfy, Linear or Jira | [Connect a service](#connect-a-service) |
| to run your own code, or add someone else's | [Your own check](#your-own-check-note-or-block), [Make a plugin](#make-a-plugin), [Add a plugin](#add-a-plugin) |
| the exact format | [the file](#the-file-ravenseat-pluginjson), [what the script gets and answers](user-hooks.md#the-contract-ravenseathookv1), [watched events](#watched-events) |

### Try one: standup-note

Tell Claude "Enable the standup-note plugin for this project", or run:

```
ravenseat plugins enable standup-note
```

From then on each task that is merged on this machine adds a line with its id and title to a file for the day in `.ravenseat/standup/`. Nothing
is sent anywhere, and no model is called. `enable` copies the script, or the folder of a plugin with more files, to
`.ravenseat/hooks/` and turns it on. A copy that is already there is never overwritten.

To see it work before the next merge, run `ravenseat plugins test standup-note`. **A test is a real run**: this one writes a line for
the made-up task `SAMPLE-1` in today's file, so delete that line afterwards.

`ravenseat plugins disable standup-note` turns it off. The script and the notes stay until you delete them.

### Connect a service

| You want | Plugins | What it takes |
|---|---|---|
| a ping when the queue needs you | `ntfy`; `notify-sound` for a sound on this machine | an ntfy topic in an environment variable (nothing for the sound). One way: you answer on the board |
| to answer from your phone | `telegram`, `slack`, `discord` | your own bot or app, the power `owner-answer`, and [pairing](#answers-from-a-chat) your chat user |
| issues to become proposed tasks | `linear`, `jira` | a token. Nothing starts before you accept the proposal |
| tasks to become issues | `linear`, `jira` | the same token, and `LINEAR_CREATE=on` or `JIRA_CREATE=on`: see [Issues from your tasks](#issues-from-your-tasks) |

Then read its row in [Before you turn one on](#before-you-turn-one-on).

### Your own check: note or block

A script that finds API changes that break existing clients can have its say before a merge:

```
ravenseat plugins new api-compat --event before.merge --want "Run our API compatibility check and report breaking changes"
ravenseat plugins test api-compat
ravenseat plugins enable api-compat
```

`new` makes a folder with a script that runs, but only answers a sample note: your checker is yours to put in, or give Claude the text
that `new` prints. Then the script chooses. `{ "note": "..." }` tells you, and the merge goes on. `{ "block": "..." }` stops the merge
with your reason. When the script crashes or takes too long, the merge goes on with a warning, unless you set `"required": true` on its entry.
See [one event and its answer](user-hooks.md#one-event-and-its-answer).

**From a link:** `ravenseat plugins add https://github.com/acme/slack-merged` (a made-up address) shows what the plugin is and what
it asks for before its code is fetched. See [Add a plugin](#add-a-plugin).

## What a plugin can and cannot do

| It can | How |
|---|---|
| run at one of seven points, such as after a merge | [the direct events](user-hooks.md#the-events) |
| follow what happens in the queue | [watched events](#watched-events) |
| ask a service for answers every few seconds, also when the queue is quiet | [on a timer](#on-a-timer) |
| add a note, or stop a merge or the start of a track | [the contract](user-hooks.md#the-contract-ravenseathookv1) |
| add its own `ravenseat` commands | [plugin commands](#plugin-commands) |
| change the queue, when you give it the power | [powers](#powers) and [acting back](#acting-back) |

It cannot turn itself on, give itself a power, update itself, or add or turn on another plugin with Ravenseat's commands. It
cannot choose where its panels and pages show on the board: you do that on the Plugins tab. A panel of a plugin that is on shows in
Statistics until you move or hide it there. A page comes in the menu only when you turn it on there. Both choices are kept in that browser.

These limits are about what Ravenseat does with its answers and commands. They do not lock the script in: it is a program on your
machine, and can read and change what you can.

## The catalog

These ship with Ravenseat. Turn one on with `ravenseat plugins enable <name>`; see
[Enable a sample](user-hooks.md#enable-a-sample). Set the environment variables where the queue runs. One marked "optional" has
a default. What each one sends, how well it is tried and what its test does: [Before you turn one on](#before-you-turn-one-on).

| Plugin | Event | What it does | Environment | `--block` |
|---|---|---|---|---|
| `diff-hygiene` | `before.merge` | names added `DO NOT MERGE`, conflict marks, focused tests (`.only(`) and debug lines in JavaScript, Python, PHP and Ruby, as file:line, see [below](#what-the-local-checks-read) | `DIFF_HYGIENE_IGNORE` (optional) | yes |
| `migration-safety` | `before.merge` | names added lines that destroy data in SQL, Knex, Rails, Alembic, Django and Laravel migrations, see [below](#what-the-local-checks-read) | none | yes |
| `commitlint` | `before.merge` | names commit subjects on the branch that do not follow Conventional Commits | none | yes |
| `bundle-size` | `before.merge` | says when the bundle, a file, a folder or a pattern, is over its size limit or has grown too much, see [below](#what-the-local-checks-read) | `BUNDLE_PATH`, `BUNDLE_MAX_KB`, `BUNDLE_MAX_GROWTH_PCT`, `BUNDLE_BUILD` (all optional) | yes |
| `playwright-check` | `before.merge` | runs your project's own Playwright tests in the task's worktree and names the failed ones, see [below](#playwright-tests-before-the-merge) | `PLAYWRIGHT_CHECK_SEC`, `PLAYWRIGHT_CHECK_ENV` (both optional) | yes |
| `page-shots` | `before.merge` | takes pictures of the pages you name before and after a task that changed UI files, see [below](#before-and-after-pictures) | `PAGE_SHOTS_PAGES`, `PAGE_SHOTS_START`, `PAGE_SHOTS_WIDTHS` (optional), `PAGE_SHOTS_FILES` (optional), `PAGE_SHOTS_SEC` (optional), `PAGE_SHOTS_ENV` (optional) | no |
| `auto-approve-rules` | `before.merge` | approves small class K tasks that change only docs or tests. Needs the power `approve`, which you give when you turn it on | none | no |
| `bootstrap-codegen` | `worktree.created` | runs `prisma generate`, `graphql-codegen` and the scripts `openapi`, `codegen` and `generate`, only when package.json or the lockfile shows them, see [below](#code-in-a-new-worktree) | none | no |
| `direnv-allow` | `worktree.created` | runs `direnv allow` in a new worktree with an `.envrc`, when direnv is installed | none | no |
| `sqlite-test-clone` | `worktree.created` | copies a SQLite test database into the new worktree | `SQLITE_TEST_DB` | no |
| `standup-note` | `after.merge` | adds each merged task's id and title to a daily Markdown note | `STANDUP_DIR` (optional) | no |
| `ntfy` | `queue.idle`, `owner.needed`, `question.opened`, `question.answered` | a phone ping through ntfy: that the queue is idle, how many new questions wait on you, or, when you turn that on, each question with its choices, see [below](#ntfy) | `NTFY_TOPIC`, `NTFY_QUESTION_TEXT` (optional) | no |
| `discord` | `queue.idle`, `question.opened`, `question.answered`, `task.created`, `task.status-changed`, `merge.red`, `merge.culprit`, `ci.finished` | sends you each owner question as a Discord direct message, takes your reply to it as your answer, and says when a task is proposed or ready for review, a merge or CI is red or the queue is idle. Needs the power `owner-answer`, see [below](#discord) | `DISCORD_BOT_TOKEN`, `DISCORD_USER_ID` | no |
| `notify-sound` | `owner.needed`, `queue.idle` | a short sound when questions wait or the queue is idle. No network | none | no |
| `jira` | `task.created`, `task.status-changed` | turns a Jira Cloud issue with a label into a proposed task, and the issue follows the task, see [below](#jira-issues-as-proposals). With `JIRA_CREATE=on` it also makes [an issue for each new task](#issues-from-your-tasks) | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT`, `JIRA_LABEL` (optional), `JIRA_CREATE` (optional), `JIRA_ISSUE_TYPE` (optional) | no |
| `linear` | `task.created`, `task.status-changed` | turns a Linear issue with a label into a proposed task, and the issue follows the task. Also lists your open issues on the Issues page, see [below](#linear-issues-as-proposals). With `LINEAR_CREATE=on` it also makes [an issue for each new task](#issues-from-your-tasks) | `LINEAR_API_KEY`, `LINEAR_LABEL` (optional), `LINEAR_TEAM_ID` (optional), `LINEAR_CREATE` (optional) | no |
| `slack` | `queue.idle`, `question.opened`, `question.answered`, `task.created`, `task.status-changed`, `merge.red`, `merge.culprit`, `ci.finished` | sends each owner question to Slack, takes your reply in its thread as your answer, and says when a task is proposed or ready for review, a merge or CI is red or the queue is idle. Needs the power `owner-answer`, see [below](#slack) | `SLACK_BOT_TOKEN`, `SLACK_CHANNEL` | no |
| `telegram` | `queue.idle`, `question.opened`, `question.answered`, `task.created`, `task.status-changed`, `merge.red`, `merge.culprit`, `ci.finished` | sends each owner question and proposed task to your private Telegram chat, takes a tap or a reply as your answer, and says when a task is ready for review, a merge or CI is red or the queue is idle. Needs the power `owner-answer`, see [below](#telegram) | `TELEGRAM_BOT_TOKEN` | no |
| `machines` | `machine.slept` | runs a task on another Mac, Linux or Windows machine of yours over SSH, and brings the work home, see [Tasks on another machine](../machines.md) | none | no |
| `team` | `worktree.created`, `before.merge`, `after.push`, `task.status-changed` | one list of tasks for a small team, with who is responsible for each, in a private git repo you share. Each person keeps their own queue. New, and tried by few, see [Two or more people on one project](../team.md) and [A list for the team](#a-list-for-the-team) | none | no |
| `fair-share` | `agent.*`, `gate.finished`, `task.status-changed` | one number of running tasks for all your projects on this PC, in equal parts, and what one does not use is lent to the others, see [Several projects on one PC](../fair-share.md) | none | no |
| `task-type` | none | an example to copy: the task type `payments` for tasks with files in a `payments` or `billing` folder, with a reviewer that looks only at sums, currency and rounding, see [Task types and reviewers](#task-types-and-reviewers) | none | no |

One with `--block` answers a note, and the merge goes on. Turned on with `--block`, it stops the merge instead. The note is one
quoted line in the output of `ravenseat merge`, and a row in `hooks.log`. It never goes into a mission. On the Plugins tab the same
choice is the checkbox "Stop the step instead of only a note", before you turn the plugin on or while it is on.

### Code in a new worktree

`bootstrap-codegen` runs with your project's package manager and downloads no tool.

- **Scripts.** It runs the first script with `openapi` in its name, and `codegen` and `generate`, when every command in it is a
  generator from a short list (`GENERATORS` in the file), such as `orval`, `openapi-typescript` or `buf generate`. Any other script is
  named in the note and not run, since it could change a database or files that other tasks use. Add a generator of your own to
  the list in your copy.
- **Prisma.** Worktrees share one `node_modules`, and Prisma writes its client there, so two tasks would overwrite each other's.
  There `prisma generate` is not run, and the note says so. To get a client per worktree, give each generator in the schema an
  `output` folder in the project.

### What the local checks read

- `diff-hygiene` reads words, not code. A document that shows a conflict mark, or says `DO NOT MERGE` in an example, is a known
  false hit: name the file or folder in `DIFF_HYGIENE_IGNORE`, with commas between, such as `docs/git.md,**/fixtures/**`. The note
  says how many files were left out.
- `migration-safety` looks at the lines a task adds in `.sql` files and in `migrations/`, `migration/`, `migrate/` and `alembic/`
  folders. It finds `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, `ALTER TABLE ... DROP <column>` and `DELETE FROM` without `WHERE`; `dropTable`
  and `dropColumn` (Knex); `drop_table` and `remove_column` (Rails); `drop_table` and `drop_column` (Alembic); `DeleteModel` and
  `RemoveField` (Django); `dropIfExists`, `drop`, `dropColumn` and `renameColumn` (Laravel). `DROP CONSTRAINT` deletes no data and gives no alarm. The rollback part of a code migration (`down`,
  `downgrade`) is not read. A file git shows no text for is named as not checked, and that alone never stops a merge. It looks for
  words, so "nothing found" is no promise.
- `bundle-size` measures the committed bundle, or else the one built in the task's worktree. It builds nothing unless you set `BUNDLE_BUILD`. With no built file
  there the note says "not built" and gives no size. The build in your main folder is never used.
  `BUNDLE_PATH` can be a folder (`dist`) or a pattern (`dist/**/*.js`): the sizes are added up, and the note names the files that grew most. With `BUNDLE_BUILD=npm run build` the task's last commit and the commit it started from are both built, each in a temporary worktree, also when files of the bundle are committed. Files an earlier build left are not counted, and your folders stay as they are. The builds get the same cleaned environment, linked folders and copied files as `page-shots`, and 5 minutes at most for both. The merge waits for them. A build that fails or takes too long never stops a merge. An entry you had before needs `"timeoutSec": 600`.

### Playwright tests before the merge

`ravenseat plugins enable playwright-check` runs `playwright test` in the task's worktree before each merge.

- It needs Playwright in the project (`npm install -D @playwright/test`), a `playwright.config` file at the top of the project
  and Playwright's browsers (`npx playwright install`). It installs nothing. When one is missing, the note says which, and the
  merge goes on.
- A failed run is a note that names up to five failed tests with the first line of each error. The whole report is saved as `playwright-report.json` in the task's report folder. The values of the variables in `PLAYWRIGHT_CHECK_ENV` show as `***` in both. With `--block` it stops the merge. This also counts for a run that
  breaks before a test, such as a dev server that does not start. What was not tested, because something is missing or the time
  ran out, never stops it. When the report also has another error, the run counts as failed. A flaky test, which failed and
  then passed on a retry, counts as passed.
- The tests run on the files in the worktree, but the merge takes the commit. When the worktree has uncommitted changes, also new
  files that git does not ignore, the answer says so first. That alone never stops the merge, also with `--block`.
- **The merge waits for the run**, 5 minutes at most. `PLAYWRIGHT_CHECK_SEC` sets another limit, up to 570. Keep `timeoutSec` in
  the entry above it; `enable` writes 600.
- At the limit, and when the hook itself is stopped, Playwright, its browsers and the dev server it started are ended too.
- **The tests get a cleaned environment, as the gate commands do.** They are code the task wrote. Variables whose name looks
  like a secret are left out (`GITHUB_TOKEN`, `DB_PASSWORD`, `AWS_...`), and so is what points to the queue's data. For secrets only the name
  is looked at, so a secret under another name stays: `PGPASSWORD`, `MYSQL_PWD`, a name that ends in `_PAT`, or a
  `DATABASE_URL` with a password in it. When a test needs one that is left out, name it:
  `PLAYWRIGHT_CHECK_ENV=TEST_USER_PASSWORD,STRIPE_TEST_KEY`. This is no sandbox: the tests run as you and can read your files.
- It sets `CI=1` when you have not set `CI`. The usual `reuseExistingServer: !process.env.CI` then starts a new server, and
  does not test the one you have running from another folder. If that one holds the port, the run fails and says so.

### Linear issues as proposals

`ravenseat plugins enable linear` reads your Linear issues with the label `ravenseat-import` every 5 minutes. Each one becomes a
proposed task, such as `LIN-ENG-12`. Set `LINEAR_API_KEY` (a personal API key) where the queue runs. `LINEAR_LABEL` sets another
label, and `LINEAR_TEAM_ID` reads one team only. Two projects that use the same Linear need a label each, or both import the issue.
Run `ravenseat linear check` to see whose key it is, which teams it reads and how many open issues have the label, or what is wrong and what to do.

- **Nothing starts before you accept the proposal.** Automatic acceptance never takes it, whatever your rules say, also
  when it is packed or folded into another task. This holds for what any plugin adds.
- The task gets the issue's title, marked as reporter text: anyone who can write in Linear can write it. It also gets the issue's address on linear.app, which is a link on its card. The description is
  not copied. Comments are never read, so a comment never answers a question to you.
- The issue moves to the first state of its team that means in progress, done or cancelled, when the task does. When the
  task is packed into a batch or folded into another task, the issue follows that one. A team without such a state gives one
  line in `hooks.log`, and the issue stays.
- **A proposal you turn down leaves its issue as it is.** The issue is cancelled only when you had approved the task. An issue
  that someone else completed, cancelled or marked as a duplicate in Linear is left alone too.
- Issues that had the label before you turned the plugin on are taken too, at most 10 at each look.
- An issue is imported once. Taking the label off keeps the task, and setting it again gives no second one. An issue that is
  already done or cancelled is not imported.
- A look is one small request for what changed. Linear does not say that a new label counts as a change, so once an hour the
  plugin asks for every issue with the label. An old issue can therefore take up to an hour. Linear prefers webhooks to such looks, but a
  webhook needs a public address, which your computer does not have.
- When Linear does not answer, the newest state is kept and sent at a later look. An issue that cannot be imported 5 times gives
  one line in `hooks.log`, and is then tried again about once an hour.
- An issue that always fails to move does not stop the others. When Linear does not answer or refuses the key for it, `hooks.log` says so
  at the first try. After 5 failed looks (about 25 minutes) one line names the issue, and it is then tried once an hour. When Linear itself says no to the move, it is not tried again until the task gets another status.
- A refusal quoted in `hooks.log` hides words from the issue's title only when they stand there whole, in the same case, and are longer
  than 3 characters.
- Not yet tried against the real Linear. Only that can show if its filters and states work as Linear's published schema says,
  and how it reports a wrong key and its rate limit. If your first look fails, `hooks.log` says why.
- It can also make issues from your tasks: see [Issues from your tasks](#issues-from-your-tasks).
- What is imported is in `.ravenseat/linear/linear.json`, which git ignores. It is kept when you turn the plugin off.

**Your open issues on the Issues page.** From version 1.1.0 the plugin is also [a source of issues](#a-source-of-issues): **Plans > Issues** on
the board lists every open issue the key can read, with no label. `LINEAR_TEAM_ID` limits it to one team. Open means not completed,
cancelled or marked as a duplicate. They are fetched once a day until you choose another interval (`ravenseat issues every linear 3h`).

- **It only reads.** A task or plan you make on the page moves nothing in Linear. Only the label does that.
- **One issue, one task.** An issue that is a task by its label is shown as made into that task. One you made into a task or a plan on
  the page gives no second task when it gets the label later: `hooks.log` says so once. What was made from a task is not listed. An
  issue you move to another team in Linear gets a new key: one made into something on the page is then listed as new.
- **When the fetch fails**, also half way, the list stays as it was, and the source's line on the page shows the fault.
  `ravenseat issues poll --source linear` says why.
- **With many issues**, the page takes the first 200 that Linear gives and counts the rest. About 1 MB of descriptions is read: an issue
  after that is listed without its text. A check then says that it read only the first part, and with the security check off no task is made from it.
- **You have an older version on already?** Your copy is kept: 1.0.0 is no source of issues, and the address in the task and `ravenseat linear check` came in 1.2.0. Move `.ravenseat/hooks/linear/` out of
  `.ravenseat/hooks/`, then run `ravenseat plugins enable linear`. What is imported is kept, as it is in another folder.

### Jira issues as proposals

`jira` reads the issues with the label `ravenseat-import` in one Jira Cloud project every 5 minutes. Each one becomes a proposed
task, such as `JIRA-ENG-12`. Everyone makes their own token, for their own site:

1. Open `https://id.atlassian.com/manage-profile/security/api-tokens` and choose **Create API token with scopes**. Atlassian may first
   ask for a code it sends you by email. Give the token a name and an end date, 1 to 365 days ahead. Pick Jira and the scopes
   `read:jira-work` and `write:jira-work`: the scopes of a token cannot be changed later. Copy the token at once: it is shown only
   once. Note the end date and make a new one before it. Atlassian also revokes a token that is not used for 90 days, and at a
   company an administrator can block tokens. `write:jira-work` can also edit and delete issues; the plugin only moves them.
2. Open `https://<site>.atlassian.net/_edge/tenant_info` in your browser. It shows `{"cloudId":"..."}`: copy only the value, without
   the quotes.
3. Set these as environment variables for your user, never in a file in the project: `JIRA_BASE_URL` to
   `https://api.atlassian.com/ex/jira/<cloudId>`, `JIRA_EMAIL` to the email of your account, `JIRA_API_TOKEN` to the token and
   `JIRA_PROJECT` to the project key, such as `ENG`. Then open a new terminal: one that was open does not see them. The background
   process that runs the plugins keeps the variables it was started with, so one that already runs does not see them either.
   For a token without scopes, `JIRA_BASE_URL` is `https://<site>.atlassian.net` instead. Such a token can do all that you can do.
4. Run `ravenseat plugins enable jira` in the new terminal. Then run `ravenseat jira check`: it says which account and project are used, what the account may do and how many open issues have the label, or what is wrong and what to do.
   `ravenseat plugins test jira` only finds a setting that is missing or badly written: it asks Jira nothing, so it also passes with
   a wrong token.
5. Put the label `ravenseat-import` on an issue. Within 5 minutes it is a proposal on the board. A look that works writes nothing
   in `hooks.log`, or only that the service answers again and what you should know about an issue. When something is wrong, the reason is
   there. The file is in the queue's data folder (`dataFolder` in `queue.config.json`, `scripts/.queue` when it is not set).

`JIRA_LABEL` sets another label. Two queues that read the same Jira project need a label each, or both import the issue.

- **Nothing starts before you accept the proposal.** Automatic acceptance never takes it, whatever your rules say.
- The task gets the issue's title, marked as reporter text: anyone who can write in the project can write it. It also gets the issue's address on your Jira site, which is a link on its card. The description is
  not copied. Comments are never read, so a comment never answers a question to you.
- **The issue moves to in progress and to done with the task.** The plugin reads which steps your workflow has open for the issue, and
  takes the first one that leads to a status of the right category. It never looks at names. So if several statuses count as
  done, such as "Done" and "Won't do", it takes the one Jira lists first. When there was a choice, one
  line per issue in `hooks.log` names the status it chose, for in progress and for done. With no such step, one line says so.
  Jira can refuse a step, for example because a field must be filled in. To done the plugin tries no other step, so a finished
  task does not end as "Won't do" for that reason: the issue stays, and you move it by hand. To in progress it tries the next one.
  The line about a refused step names up to three fields that Jira complained about, by their key.
- A refusal quoted in `hooks.log` hides words from the issue's title only when they stand there whole, in the same case, and are longer
  than 3 characters.
- **A cancelled task leaves its issue where it is**, because Jira has no category for cancelled. One line in `hooks.log` says so, unless
  it was a proposal you turned down. An issue that someone else moved to done is left alone too.
- When the task is packed into a batch or folded into another task, the issue follows that one.
- An issue is imported once. Taking the label off keeps the task, and setting it again gives no second one. An issue that is
  already done is not imported. Issues that had the label before you turned the plugin on are taken too, at most 10 at each look.
- Jira answers with an empty list when the account lacks a permission. So once an hour the plugin asks if the account may see
  the project (Browse projects) and move its issues (Transition issues), and `hooks.log` says when it may not.
- When Jira does not answer, the newest state is kept and sent at a later look. When Jira refuses the login, one line says that
  the token may have ended, and the plugin waits up to an hour before it tries the same token again. It waits as long when Jira
  asks for a CAPTCHA after failed logins: log in to Jira once in your browser. At a rate limit it sends nothing before the time
  Jira names, at most one hour.
- An issue that cannot be moved does not stop the others. When Jira does not answer or refuses the account for it, `hooks.log` says so
  at the first try. After 5 tries one line names the issue, and it is tried again once an hour. A token that lacks `write:jira-work` still imports issues, and one line says that they do not follow their tasks.
- The token is sent only to the two addresses above. Any other one is refused, also one that is not https.
- **When you change `JIRA_BASE_URL`**, nothing is imported or moved until you say if it is the same Jira site. The line in `hooks.log`
  tells how. Two sites can use the same numbers for their issues.
- It can also make issues from your tasks: see [Issues from your tasks](#issues-from-your-tasks).
- Not yet tried against the real Jira. If your first look fails, `hooks.log` says why.
- What is imported is in `.ravenseat/jira/jira.json`, which git ignores. It is kept when you turn the plugin off.
- **Your open issues on the Issues page.** From version 1.1.0 the plugin is also [a source of issues](#a-source-of-issues): **Plans > Issues** on the board lists every open issue of the project, with no label, once a day until you choose another interval (`ravenseat issues every jira 3h`). It only reads. One issue gives one task: one you made into a task or a plan on the page gives no second task by its label. When a fetch fails, the list stays as it was, and `ravenseat issues poll --source jira` says why. The page takes the 200 newest and counts the rest. If you have 1.0.0 on already, move `.ravenseat/hooks/jira/` out of `.ravenseat/hooks/`, then run `ravenseat plugins enable jira`.

### Issues from your tasks

`linear` and `jira` can also make an issue for each new task. This is off, because it sends each new task's id, title and class to the
service. Turn it on with the environment variable `LINEAR_CREATE=on` or `JIRA_CREATE=on`, set where the queue runs.

- Each task that is added from then on gets one issue, also a proposed one. The issue moves with the task, and when the task is
  merged it moves to done and gets a comment with the merge commit. Older tasks get none.
- **A task that was made from an issue gets no second one**, and an issue made from a task never becomes a proposal.
- A title with an issue's key in it, such as `[ENG-12]`, links that issue instead. If the service does not have it, a new one is made.
- An issue made for a task is cancelled with it, also when you turn a proposal down. In Jira it stays where it is, and one line says so.
  An issue that a title links, or that `linear-sync` or `jira-sync` stored, is never cancelled with its task.
- When the service does not answer, the task waits and is tried again at the next looks. An issue that may have been made is looked
  up first, so a task does not get two. `hooks.log` says why one waits.
- Linear needs `LINEAR_TEAM_ID` when the key sees more than one team. Jira makes issues of the type `Task`, or `JIRA_ISSUE_TYPE`.

**You use `linear-sync` or `jira-sync`?** They no longer ship. A copy you have turned on goes on working, and while it is on,
the plugin makes no issues and says so once. To change over: set the variable, enable `linear` or `jira`, then run
`ravenseat plugins disable linear-sync` (or `jira-sync`). The links the old one stored are used from then on, so no task gets a second
issue. One thing is gone: a push is not commented. If you have an older copy of `linear` or `jira` too, move its folder out of
`.ravenseat/hooks/` and enable it again: only `linear` 1.3.0 and `jira` 1.2.0 or newer make issues.

### Before and after pictures

`page-shots` takes a picture of each page you name, before and after a task, when the task changed UI files. Set these where the
queue runs, then `ravenseat plugins enable page-shots`:

```
PAGE_SHOTS_PAGES=http://localhost:3000/,http://localhost:3000/cart
PAGE_SHOTS_START=npm run dev
PAGE_SHOTS_WIDTHS=1440,390
```

- The pictures are in the task's report folder, under `page-shots/`: `cart-1440-before.png` and `cart-1440-after.png`. The note in
  `hooks.log` says where. Open `index.html` there: before and after side by side for each page and width, also without a network. The pictures of an earlier run of the same task are replaced. The board does not show them yet.
- The names and the note use only the path of an address. What comes after `?` or `#` is left out, since it can hold a token. Two
  addresses with the same path get a number, in the order you wrote them: `cart-1440-after.png` and `cart-2-1440-after.png`.
- Before is the commit the task started from, after is the last commit of its branch. Each runs in a git worktree of its own in
  the system's temp folder, so uncommitted files are neither used nor touched. The folders in `sharedLinks` that are written out
  in full are linked there, the same ones for both, and the files in `worktree.copyFiles` are copied. When your app needs
  another file that git ignores, or a build, let the start command make it.
- A page that answers 404 before the task is new: it gets only the after picture, and the note says so. An app that answers
  200 for every address gives a picture of its "not found" page instead.
- UI files are style and template files (`*.css`, `*.scss`, `*.sass`, `*.less`, `*.html`, `*.jsx`, `*.tsx`, `*.vue`, `*.svelte`, `*.astro`), without
  tests and stories. `PAGE_SHOTS_FILES=web/,*.twig` sets your own: a folder, a path with `*` and `**`, or a file name. A task that
  changed none of them starts nothing.
- It never stops a merge. It needs Playwright in the project and its browsers, and installs nothing. When something is missing,
  or the app does not start, the note says so.
- Your app must answer on the port in the addresses. When something already answers there, no pictures are taken: they would be of that.
- **The merge waits for the run**, 5 minutes at most. `PAGE_SHOTS_SEC` sets another limit, up to 570. The app gets 40 % of it for each
  of its two starts.
- At the limit, and when the hook itself is stopped, the app, the browser and the worktrees are removed too. A server that your
  start command leaves in the background cannot always be traced. When one still answers on the port, the note says so.
- When a worktree could not be removed, the note says what to do. If it names a link, remove that link first, as the note shows.
  It leads to your real `node_modules`, and a forced removal can empty that folder.
- The app gets the same cleaned environment as the Playwright tests above. `PAGE_SHOTS_ENV` names the secrets it needs.

### Run ravenseat in your own terminal

After `node scripts/install.mjs --user`, a new terminal finds `ravenseat` by itself, and you can skip this part. With the Claude Code
plugin alone, `ravenseat` is found only inside Claude Code. Where a step below says your own terminal, open one in the project folder and write
`node "<plugin folder>/scripts/orchestrator/ravenseat.mjs"` instead of `ravenseat`. In Claude Code, the `terminal` row of
`ravenseat doctor` shows that line with the right folder.

### Restart the background reader

One background process in each project, the reader, runs the plugins that watch events: all the chat plugins, and others such as `jira`.
It keeps the environment variables it was started with, also when it renews itself after some hours. So **a new or changed variable, such as
a token, reaches a plugin only after the reader is restarted**. That holds for the first setup too, when another such plugin is on already:

1. Set the variable for your user, in the settings window of the system, not on a command line.
2. Run `ravenseat plugins disable <name>` for every plugin that watches events. `ravenseat plugins` shows which are on.
3. Wait 1 minute, so that the old reader has ended.
4. Restart the board and Claude Code, and VS Code if you use its terminal. Each of them can start a reader with its own old variables.
5. Open a new terminal in the project and run `ravenseat plugins enable <name>` for the same plugins.
6. `disable` took the powers away, so `enable` asks about them again: for a chat plugin that brings answers, type `+1` to give it `owner-answer`.

The pairing stays. A question that was asked while the plugin was off is not sent: answer it on the board.

### Telegram

`telegram` sends each owner question to your private chat with the bot, with its choices as buttons and the recommended one
marked. Tap a choice, or reply to the message with its number or your own words. A proposed task comes with an Approve button. Set it up:

1. In Telegram, open **@BotFather**, send `/newbot` and choose a name. It gives you a token.
2. Set `TELEGRAM_BOT_TOKEN` to that token as an environment variable for your user, never in a file in the project. Open a new terminal.
   A new or changed token counts only after you [restart the background reader](#restart-the-background-reader).
3. Run `ravenseat plugins enable telegram` in [your own terminal](#run-ravenseat-in-your-own-terminal), and type `+1` to give it the power
   `owner-answer`.
4. Run `ravenseat plugins pair telegram` there. It shows a code.
5. Open the chat with your bot, tap Start and send the code within 10 minutes. The bot says that you are paired.

- **Commands:** `/status`, `/pause` (no new starts), `/resume` and `/add <title>`, a proposal with the mission on the lines after
  the title. What an answer from a chat can do, and what is left for the board: see [Answers from a chat](#answers-from-a-chat).
- **Only you, in a private chat.** Messages from other users and from groups change nothing and get no answer.
- `ravenseat telegram check` says which bot the token in this terminal belongs to, or why Telegram does not say it. It changes nothing.
- When you answer on the board, the message in the chat shows the answer and loses its buttons.
- **Short news in Telegram:** one message when a task is ready for review, a merge or CI is red or the queue is idle. Several at once are one message, and more than five are a count. Nothing is sent about what happened before you paired.
- While Telegram is down, what is to be sent waits, and comes when it answers again. Telegram keeps your taps and messages for up to
  24 hours. A message can take about 20 seconds to come, since the plugin is then waiting for one from you.
- If Telegram took a message but its answer was lost on the way, that message comes twice. Only one answer counts.
- **One bot per project.** Only one program can read a bot's messages, so two projects need two bots, and Claude Code's own Telegram
  channel needs its own bot too. When you change to another bot, run `ravenseat plugins unpair telegram` first, then pair again.
- To talk with Claude itself from your phone, use Claude Code's Channels or Remote Control. This plugin only carries the queue's
  questions and your answers.
- The question texts go to Telegram, which can read what a bot sends. Your chat id and the shown texts are kept in
  `.ravenseat/telegram/`, which git ignores. The plugin never writes the token to a file, a log or an error.
  `ravenseat plugins remove telegram` leaves that folder, so delete it yourself when you no longer want it.
- Do not set `NODE_DEBUG` to `fetch` or `undici` where the queue runs: Node itself can then print the address with the token.

### Slack

`slack` sends each owner question to Slack as a message of its own, with its choices as a numbered list. Reply **in the thread** of the
message, with a number or your own words, and that is your answer. Make your own app, in your own workspace:

1. Open `https://api.slack.com/apps?new_app=1`, choose to make the app from a manifest, pick your workspace and paste the text below.
   Then click **Next** and **Create**.
2. Under **OAuth & Permissions**, click **Install to Workspace**, then **Allow**. A workspace can ask an administrator first.
3. Copy the bot token there (`xoxb-...`) and set `SLACK_BOT_TOKEN` to it as an environment variable for your user, never in a file in the
   project. A new or changed one counts only after you [restart the background reader](#restart-the-background-reader).
4. In Slack, open your own profile and its menu, choose **Copy member ID**, and set `SLACK_CHANNEL` to that id (`U...`) in the same way.
   Open a new terminal.
5. Run `ravenseat plugins enable slack` in [your own terminal](#run-ravenseat-in-your-own-terminal), and type `+1` to give it the power
   `owner-answer`. Then run `ravenseat plugins test slack`: the app writes to you that the queue is idle.
6. The app also writes a message about pairing, when the queue or the board next runs a command.
7. Run `ravenseat plugins pair slack` in your own terminal, and reply in the thread of that message
   with the code within 10 minutes. From then on each new question is sent. Those already open are on the board.

```json
{
  "_metadata": { "major_version": 1, "minor_version": 1 },
  "display_information": { "name": "Ravenseat", "description": "Sends the queue's questions and reads your replies." },
  "features": {
    "app_home": { "home_tab_enabled": false, "messages_tab_enabled": true, "messages_tab_read_only_enabled": false },
    "bot_user": { "display_name": "ravenseat", "always_online": false }
  },
  "oauth_config": { "scopes": { "bot": ["chat:write", "im:history"] } },
  "settings": { "org_deploy_enabled": false, "socket_mode_enabled": false, "token_rotation_enabled": false }
}
```

- **Use a direct message or a private channel.** The question texts are sent there, and everyone in a channel can read them. A
  private channel has its id (`C...` or `G...`) at the end of its address in the browser. Set `SLACK_CHANNEL` to it, and type
  `/invite @ravenseat` there. The app then needs the scope `groups:history` too: add it under **OAuth & Permissions** and install the app
  again. A public channel is not advised, and needs `channels:history` instead.
- **Everyone makes their own app.** To read replies and history, Slack gives an app 50 calls a minute or more in the workspace it
  was made in, but only 1 call a minute and 15 messages in any other. So do not share yours. Two projects with one app share the
  limit: make one each. When you change to the token of another app, which cannot read the old messages, the open
  questions are sent again: reply to the newest. A wait that Slack asked the old app for does not hold the new one.
- **Only you.** Replies from others in the channel change nothing and get no answer. What an app writes, also this one, is never read
  as an answer. What an answer from a chat can do, and what is left for the board: see [Answers from a chat](#answers-from-a-chat).
- Only the threads of open questions are read, and the pairing message while nobody is paired. A message you write outside a thread
  is not seen. A proposed task is only named here: approve it on the board.
- A reply is read within about 15 seconds. With more than 7 open questions the threads take turns, so that Slack's limit holds: with
  20 it can take 45 seconds.
- A reply with a file is not read, and neither is a bare `1` on a question without choices. The thread then says what to write.
- When you answer on the board, the message in Slack shows the answer.
- **Short news in Slack:** one message when a task is proposed or ready for review, a merge or CI is red or the queue is idle. Several at once are one message, and more than five are a count. Nothing is sent about what happened before you paired.
- **It replaces `slack-queue-idle`**, which no longer ships. This one needs more setup than a webhook address. A copy you have turned on goes on working, and `ravenseat plugins` says how to change over.
  With both on you get two messages when the queue is idle.
- The message that the queue is idle holds counts only, and it is not tried again later when Slack is down.
- While Slack is down, the questions wait and come when it answers again. If Slack took a message but its answer was lost on the way,
  that message comes twice: reply to the newest.
- When a scope is missing, the token is wrong or the bot is not in the channel, one line in `hooks.log` says which. So it does when
  Slack will not change a message, or keeps telling the app to wait, or asks once for more than 10 minutes. One thread or message that fails does not stop the others.
- To pair another user, run `ravenseat plugins unpair slack` first, then pair again.
- Slack user and message ids and the shown texts are kept in `.ravenseat/slack/`, which git ignores. The plugin never writes the token to a
  file, a log or an error. `ravenseat plugins remove slack` leaves that folder, so delete it yourself when you no longer want it.
- Not yet tried against the real Slack. If your first look fails, `hooks.log` says why.

### Discord

`discord` sends you each owner question as a direct message of its own, with its choices as a numbered list. **Reply to that message**
(hold or right-click it and choose Reply) with a number or your own words, and that is your answer. Make your own bot:

1. Make a private Discord server, or use one you own. The bot can only write to someone it shares a server with.
2. Open `https://discord.com/developers/applications` and make a new application.
3. On its **Bot** page, click **Reset Token** and copy the token. Set `DISCORD_BOT_TOKEN` to it as an environment variable for your user,
   never in a file in the project. Leave Message Content Intent off. You can turn **Public Bot** off, so that only you can add the bot.
   A new or changed token counts only after you [restart the background reader](#restart-the-background-reader).
4. On its **Installation** page, choose **Discord Provided Link** as the install link, and turn on **Guild Install** with the scope `bot`. It
   needs no permissions. Open the link and add the bot to your server.
5. In that server's privacy settings, allow direct messages from its members.
6. In Discord's settings, turn on Developer Mode. Then right-click your own name (on a phone: the three dots on your profile), copy your
   user ID and set `DISCORD_USER_ID` to it in the same way. Open a new terminal.
7. Run `ravenseat plugins enable discord` in [your own terminal](#run-ravenseat-in-your-own-terminal), and type `+1` to give it the power
   `owner-answer`. Then run `ravenseat plugins test discord`: the bot writes to you that the queue is idle. If you see
   no message, look in Message Requests. If none is there either, turn on **User Install** in step 4 too, and add the bot to your account.
8. The bot also writes a message about pairing. Wait for this message, it can take up to 5 minutes. A code you send before it is not read.
9. Run `ravenseat plugins pair discord` in your own terminal, and send the bot the code within
   10 minutes. From then on each new question is sent. Those already open are on the board.

- **Only you.** Another user's messages change nothing and get no answer. What a bot writes, also this one, is never read as an answer, and
  no message can mention anyone. What an answer from a chat can do, and what is left for the board: see [Answers from a chat](#answers-from-a-chat).
- **A message that is not a reply answers nothing**, since it does not say which question it is for. The bot then tells you how to reply.
  While no question is open, your messages are not read. A proposed task is only named here: approve it on the board.
- A bare number on a question without choices is not taken, and neither is a message with a file. The bot says what to write. A reply you edit
  is not read again.
- The bot reads new messages about every 15 seconds. It is not shown as online, since it has no program that always runs.
- When you answer on the board, the bot replies to the question's message with the answer.
- **Short news in Discord:** one message when a task is proposed or ready for review, a merge or CI is red or the queue is idle. Several at once are one message, and more than five are a count. Nothing is sent about what happened before you paired.
- A long question is cut, and says so. The choices are always shown whole.
- **It replaces `notify-discord`**, which no longer ships. This one needs more setup than a webhook address. A copy you have turned on goes on working, and `ravenseat plugins` says how to change over.
  With both on you get two messages when the queue is idle.
- The message that the queue is idle holds counts only, and it is not tried again later when Discord is down. In a wait that Discord asked for it is
  left out.
- While Discord is down, the questions wait and come when it answers again. If a message still comes twice, reply to the newest.
- When the bot cannot write to you, the token is wrong or Discord will not take a message, one line in `hooks.log` says what to do.
  One message that fails does not stop the others. A wait of 10 minutes or more that Discord asks for is also logged.
- Use one bot per project: two projects with the same bot would write in the same chat, and each reads the other's messages. To pair another
  user, run `ravenseat plugins unpair discord` first, change `DISCORD_USER_ID`, then pair again. With another bot, the open questions are sent again.
- Discord ids and the texts of open questions are kept in `.ravenseat/discord/`, which git ignores. The plugin never writes the token to a
  file, a log or an error. `ravenseat plugins remove discord` leaves that folder, so delete it yourself when you no longer want it.
- **Not yet tried against the real Discord.** Its pages say that a bot gets the text of direct messages without Message Content Intent, but
  no page says it in so many words for messages that are fetched, as they are here. If `hooks.log` says that a message came without its
  text, turn that intent on, on the Bot page.

### ntfy

`ntfy` sends a ping to your phone when a question waits on you and when the queue is idle. Install the ntfy app, subscribe to a topic with a long random name, and set
`NTFY_TOPIC` to that name, or to the https URL of a topic on your own server, as an environment variable for your user. Open a new terminal
and run `ravenseat plugins enable ntfy`. A password manager can make the name: 30 letters and numbers, no other signs.

- **One way.** An ntfy message does not say who sent it, so nothing is read from the topic. Answer on the board.
- **The ping only says how many new questions wait**, a few seconds after they came. Many at once give one ping, and no question is counted in two. The first ping can have the number of all that wait. When the queue is idle you get one ping, without a number. That is all that is sent unless you ask for more.
- `NTFY_QUESTION_TEXT=on` sends each new question as a ping of its own instead: its text, its choices and the recommendation. **Anyone who
  knows the name of a public topic can read it**, and send false messages to it. On ntfy.sh a topic is public unless you reserve it with a
  paid plan, a message is kept for about 12 hours, and it also passes through Google's Firebase on its way to the phone.
- **`NTFY_QUESTION_TEXT` on or off counts only after you [restart the background reader](#restart-the-background-reader)**, which sends the
  texts. Turned on, you get counts until then, and the first question can give both a count and its text. Turned off, the texts still come
  until then. To stop the texts at once, run `ravenseat plugins disable ntfy`.
- For a topic with a password, add ntfy's `?auth=` to the URL. The log of that server can then hold the whole address, so use a token that
  can only write to this topic. With your own server, an iPhone gets quick pings only when `upstream-base-url` is set on it.
- A long question is cut, and says so. The choices are always shown whole.
- When ntfy is down or asks to wait, the text or the count comes with the next new question, unless you have answered it by then. `hooks.log` gets one line.
  When a text still waits after three tries, a count is sent. Until then the texts are in `.ravenseat/ntfy/`, which git ignores. The topic's
  name is never written there, only a hash of its address.
- **It replaces `ntfy-owner-needed`**, which no longer ships. A copy you have turned on goes on working, and `ravenseat plugins` says how to change over.
- `ravenseat plugins test ntfy` sends a real ping that the queue is idle. `ravenseat hooks test owner.needed` sends a count only before the
  background reader's first events, when it has another topic, or when something still waits after three tries.
- Not yet tried against the real ntfy.

## Before you turn one on

The variables each one reads are in [the catalog](#the-catalog). This is the rest: what it needs, what leaves your machine or changes,
how well it is tried, and how to check it. In the commands, write the plugin's name for `<name>`.

**Support**, in three steps:

- **Local:** it works on your own files and programs, and Ravenseat's tests cover it.
- **Stand-in:** Ravenseat's tests run it against a stand-in for the service. We have no recorded run against the real one.
- **Not tried live:** as stand-in, and we know that nobody has run it against the real service yet.

**Turn any of them off** with `ravenseat plugins disable <name>`. It stops from then on and its files stay. What it has already sent,
moved or approved is not taken back. For one that uses a token, also revoke the token at the service when you no longer need it.
`ravenseat plugins remove <name>` also deletes the folder of `discord`, `fair-share`, `jira`, `linear`, `machines`, `ntfy`, `slack`, `task-type`, `team` and `telegram`. The others are one file in
`.ravenseat/hooks/`: delete it yourself.

### Checks before a merge

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `diff-hygiene`, `migration-safety`, `commitlint` | git | reads the task's branch. Changes and sends nothing | local | `ravenseat plugins test <name> --task <id>` with a task that has a branch. Without `--task` the made-up branch is not found, and the note says that it could not be read |
| `bundle-size` | a built or committed bundle | reads the bundle's size. With `BUNDLE_BUILD` it also runs your build, which can do and send what your build does | local | the same |
| `playwright-check` | Playwright, its config and browsers in the project | runs your tests in the task's worktree. They can do and send what your tests do | local | the same, with a task that still has its worktree. It is a full test run |
| `page-shots` | Playwright and its browsers, the pages and your start command | starts your app twice and saves pictures in the task's report folder | local | the same, with a task that changed UI files |
| `auto-approve-rules` | the power `approve`, which `enable` asks about | **approves** a task: passes its review hold and open merge holds | local | the same. The note says if it would approve; a test uses no power |

They change nothing in the merge until you ask for it with `--block`, where the catalog says yes. `auto-approve-rules` is the exception: its
power is what makes it act.

### Setup of a new worktree

A test of these runs in the project's main folder, not in a new worktree.

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `bootstrap-codegen` | `prisma`, `graphql-codegen`, or a script `openapi`, `codegen` or `generate` in the project | writes the generated code. Downloads no tool. Does not run a script it does not know, or Prisma when worktrees [share its client](#code-in-a-new-worktree) | local | start a task and look at its start line. `test` generates the code in the main folder |
| `direnv-allow` | direnv, and the same `.envrc` in the main folder | trusts that `.envrc` in the new worktree, so direnv runs it there | local | start a task. `test` allows the `.envrc` of the main folder |
| `sqlite-test-clone` | the database file | copies it into the worktree. Never overwrites | local | start a task. `test` finds the file already there and copies nothing, or copies a database from outside the project into the main folder |

### Notes and pings

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `standup-note` | nothing | writes task ids and titles to a local file | local | `test` writes a line for `SAMPLE-1` in today's file |
| `notify-sound` | a sound device | plays a sound | local | `test` plays it |
| `ntfy` | an ntfy topic | sends a count, and that the queue is idle. With `NTFY_QUESTION_TEXT=on` also the question, its choices and the recommendation | not tried live | `test` **sends a real ping** |

### Answers from your phone

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `slack`, `discord` | your own app or bot, `owner-answer`, pairing | sends the questions and their choices to the service, and the ids and titles of tasks. Your reply **answers the question** as you | not tried live | `test` **sends a real message** that the queue is idle. Then pair |
| `telegram` | your own bot, `owner-answer`, pairing | the same, and proposed tasks. A tap can also **approve a proposed task**, and a command can pause the queue | not tried live | pairing: the bot says that you are paired. After that, `test` **sends a real message** that the queue is idle |

What a message can and cannot do is the same for all three: [Answers from a chat](#answers-from-a-chat). To stop only the answers, run
`ravenseat plugins unpair <name>`.

### Issues and tasks

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `linear`, `jira` | a token that can read and move issues | reads issues with the label and **adds proposed tasks**. Moves the issue when its task moves. Only with `LINEAR_CREATE=on` or `JIRA_CREATE=on`: sends each new task's id, title and class, **creates or links an issue**, and comments the merge commit | not tried live | put the label on one issue and wait up to 5 minutes. `test` asks the service nothing |

### Tasks on another machine

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `machines` | SSH to a Mac, Linux or Windows machine of yours, with git, node and a signed-in client | **copies your code and its history there**, and runs an agent with full access to what its account can reach | stand-in | `ravenseat machines add <name> <user@host>`: it stores and sends nothing before you approve the fingerprint. `test` contacts only machines that have a task |

### A list for the team

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `team` | a small private git repo that all of you can push to, used for nothing else | **sends the shared tasks' titles, descriptions, links, status, and file, database and branch names** to that repo, with who is responsible and when. They stay in its history. If you share folders with the team, the text files in them are sent too | local, with a git repo on the same computer | `ravenseat team join <repo url> --name <your name>` says what the others will see before it sends anything. Then `ravenseat team status` |

- Anyone in the team can add a task (`ravenseat team add "<title>"`) and set who is responsible (`ravenseat team assign <id> <name>`), until
  someone has started it. `ravenseat team drop <id>` takes away one that nobody has started, or your own. When the one who started a task has been silent for a day, anyone can do both.
- A start that touches what a colleague has started is stopped, with who, which file and since when. `ravenseat team allow <id>` starts it
  anyway, see [Overlaps](../team.md#overlaps).
- It uses your own git login and stores no key. It refuses a repo that GitHub or GitLab says is public, and the project's own remotes.
- Your computer keeps a copy in `~/.ravenseat/team/`, and looks for news every 5 minutes. `team status` gets the newest list first; without contact it shows that copy and its age.
- Secrets with a known form are masked in the title and description of a task you add, and a link with a login or such a secret is refused.
  File paths outside the project are left out.
- With no contact your own work goes on, and `team status` says what is wrong. A `team` command that did not get through says so: run it again.
- Run `ravenseat team leave` before you turn the plugin off for good: it hands back your open tasks and removes the copy.

### Several projects on one PC

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `fair-share` | a yes when `enable` asks if it may decide the number of tracks, in each project | writes counts and the project's name and folder to `~/.ravenseat/fair-share/`. **Changes how many tasks run at once.** Sends nothing | local | `ravenseat fair-share status` after a fill in each project |

### An example of a task type

| Plugin | Needs | Reads, changes or sends | Support | First check |
|---|---|---|---|---|
| `task-type` | your yes to its agent file, for the reviewer | gives a task of the type `payments` the class D+, a line in its mission and its reviewers. Sends nothing | local | `ravenseat types` |

## The folder

```
.ravenseat/hooks/slack-merged/
  ravenseat-plugin.json
  index.mjs
```

A plugin is a [user hook](user-hooks.md) in its own folder, with a small file that says what it is. What the script gets on
stdin and may answer is the same as for any hook: see [the contract](user-hooks.md#the-contract-ravenseathookv1). A
single-file hook with an entry in `queue.config.json` needs no change.

## Commands

- `ravenseat plugins` lists the hooks that are set and the installed plugins: title, version, events, on or off, and the
  names of required environment variables that are not set. A value is never printed. It names the powers a plugin has, and
  the ones it asks for and does not have.
- `ravenseat plugins add <link or folder>` shows a plugin and asks once if you trust it. See
  [Add a plugin](#add-a-plugin).
- `ravenseat plugins update <name>` fetches the newest version, shows the changed files and the diff, and asks. It keeps
  the powers you gave and asks only about the ones you have not answered: new ones, and ones an older Ravenseat could not
  give. Nothing is updated by itself. When `--may` or `--discard-edits` was not used, it says why, and exits 1 if you did
  not get what you asked for.
- `ravenseat plugins remove <name>` turns the plugin off, takes its powers away and removes its folder. Every entry that
  runs a script in that folder goes, also one you wrote. A copy you edited is kept unless you say yes to deleting it
  (`--discard-edits` without a terminal).
- `ravenseat plugins pair <name>` and `ravenseat plugins unpair <name>` say which chat user counts as you, see
  [Answers from a chat](#answers-from-a-chat).
- `ravenseat plugins enable <name>` adds one entry per event to `queue.config.json`, or one under `hooks`, `no-event` for a
  plugin without events (its powers go on that entry). Nothing runs. Add `--block` for a
  plugin with `canBlock`. Run it again after an update that changes `events`: it adds the new entries and removes its own
  on events the file no longer names. An entry you wrote by hand stays, unless it has `"required": false`: enable puts
  the plugin's name on it, and it then counts as the plugin's.
- In a terminal, `enable` asks about each power the plugin wants and does not have, with the same ticks as
  [Add a plugin](#add-a-plugin). Enter turns it on with the ticked ones. Without a terminal it gives none, and prints the command that
  does: `ravenseat plugins enable <name> --may <power>`, with a comma or one more `--may` for more powers.
  When the files of a plugin you added are not as they were added, it says so before it asks.
- A plugin that can decide the task order or the number of tracks (`team`, `fair-share`) gets that place in the same question, or
  with `--decides order` or `--decides slots`. When another plugin has the place, it is named and not ticked; without a terminal
  `--yes` replaces it. The board asks no such question: when you turn one on there, its answer names the command.
- `ravenseat plugins disable <name>` removes those entries, and the `order` or `slots` line that names the plugin, and keeps the folder.
- `ravenseat plugins new <name> --event <event>` makes a plugin that works as it is. See
  [Make a plugin](#make-a-plugin).
- `ravenseat plugins test <name>` runs one plugin now with a sample, also when it is off. It is a real run: a plugin that
  sends messages sends one. It prints the exit code, the time, the note and the end of stderr, and stops the plugin at its
  time limit. The sample is of the first event in the file; `--event <event>` takes another, and `--task <id>` a real task.
  A plugin without events has no sample: run one of its commands, or look at its panels and pages.
  No log row is written and no power is used.
- `ravenseat plugins test <event>` runs the event's hooks now. It takes the seven direct events, not a watched one.

`ravenseat hooks` is the same command. The names of the shipped samples work with `enable`, `disable` and `test`. A queue
agent in a track cannot run `new`, `add`, `update`, `remove`, `enable`, `disable`, `pair`, `unpair` or `test <name>`.

`<name>` is the name as `ravenseat plugins` lists it. Another case (`Slack` for `slack`) or a path is refused, also on a disk
where it leads to the same folder.

## Make a plugin

```
ravenseat plugins new deploy-note --event after.merge --want "Post the task's title to our deploy channel"
ravenseat plugins test deploy-note
ravenseat plugins enable deploy-note
```

1. `new` writes `.ravenseat/hooks/deploy-note/` with `ravenseat-plugin.json` and a short Node script, `index.mjs`. The script is a
   skeleton: it runs as it is, but only answers a note about the event and posts nothing. It is off, and nothing runs. `--event` is one of
   [the seven direct events](user-hooks.md#the-events), or one to [watch](#watched-events).
2. Write your own work in `index.mjs`, or give Claude the text that `new` prints. It names the folder, the event, this page
   and what you wrote in `--want`.
3. `test` runs it, and `enable` turns it on.

A name that is taken or not allowed is refused, and nothing is written. The files are yours: Ravenseat does not change them
after this.

## Share a plugin on GitHub

There is no marketplace: you share a link.

1. Put the plugin's folder in a **public** repository, at the top or in a folder of its own. One repository can hold several.
2. Fill in `title`, `description`, `author` and `homepage` in [the file](#the-file-ravenseat-pluginjson). Name each environment
   variable in `env`, and say in `wants` which powers it asks for and why. This is what others see before they say yes.
3. Keep keys and webhook URLs out of the files. Read them from the environment.
4. Put everything it needs in the folder: nobody runs `npm install` for it. A symbolic link is refused.
5. Try it as others will: `ravenseat plugins add ../my-plugin` in another project.
6. Share the link to the repository, or to the folder (`https://github.com/<you>/<repository>/tree/main/<plugin>`).

When you change it, raise `version` and push. Others get the change when they run `ravenseat plugins update <name>` and say yes
to what it shows. A link to a tag or a commit stays on that version.

## Add a plugin

```
ravenseat plugins add https://github.com/acme/slack-merged
ravenseat plugins add https://github.com/acme/plugins/tree/main/slack-merged
ravenseat plugins add ../my-plugin
```

1. Ravenseat finds the one commit the link means and reads only its `ravenseat-plugin.json`. Nothing else is fetched and
   nothing runs.
2. You see the title, author, source, commit, what it runs, its panels and pages, events, environment variables, task types
   and agent files, and each power it asks for, with the reason.
   Every power but `push-force` and `owner-answer` is ticked, and you can untick each one. Those two you tick yourself: on
   the board in the box, in the terminal with a `+` before the number.
3. You choose **add and turn on** (with exactly the ticked powers), **add only** (off, no powers) or no.
4. Only then are the files of that same commit fetched and copied to `.ravenseat/hooks/<name>/`. No install script, `npm
   install`, git hook or submodule is run or fetched, so a plugin must work with the files in its folder.

Without a terminal nothing is asked, and nothing is added without `--yes`. Then only the powers you name are given:
`ravenseat plugins add <link> --yes --may approve,push`. `--yes --off` is add only. `--yes` never approves an agent file: see
[Task types and reviewers](#task-types-and-reviewers).

**When Claude runs the command.** `push-override`, `push-force`, `owner-answer` and `all` need your yes in the chat first: when
`--may` names one, and when `update --yes` gives new code to a plugin that already has one. So does `plugins pair`, which
gives a chat user `owner-answer`. Claude then runs the command with `--by owner --owner-said "<your line>"`. The step follows
`approvals.dialog` as the other owner steps do. Your own terminal and the board ask nothing extra, and an add with other
powers asks nothing new.

- A clear yes has a yes word, names the plugin and each power, and says nothing else: "Yes, give slack-merged push-force" or
  "Ja, gi slack-merged push-force". For every other line, such as a plain "yes", one with other words in it or one with the word
  "all", Claude must also write how it reads the line (`--reading`), and you are shown that.
- An `update --yes` that runs after a `cd` to another project, or with `QUEUE_ROOT` or `QUEUE_CONFIG` or CDPATH on the line, is asked
  about too: the guard does not know which powers the plugin has there.
- The question says where the plugin comes from, `acme/slack-merged` or the folder. When your line does not name that, Claude
  is told to show it to you.
- A command the guard cannot read in full (`xargs`, a list in `{}`, a pipe into a shell) is asked about when it names
  `ravenseat`, `plugins` or `hooks`, and `update` or `--may`. So is an add, update or enable that a program such as `script` or
  `winpty` gives a terminal.

**Links.** Only public repositories on `https://github.com/`: the repository, or a branch, tag, commit or folder in it. No
token is asked for or sent. For a private repository, clone it and add the folder.

A branch or a tag is one the repository's owner made. A short commit id or a pull request is not accepted. With a full
commit id (40 characters) the commit may come from a fork: GitHub shows the commits of every fork at the address of the
original repository too, so the name in the link does not say who wrote it. Ravenseat asks GitHub if the default branch
holds the commit, and the dialog says that it may come from a fork when it does not, or when GitHub gives no answer.

**Folders.** `.git` and private files are left out, and the private ones are named when the plugin is added or updated:
`.env` files (`.env`, `.env.local`, `.envrc`, `prod.env`), keys (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`,
`id_rsa` and the like), `.npmrc`, `.netrc`, `.git-credentials`, `.pgpass`, `.pypirc`, `.yarnrc`, `.yarnrc.yml`,
`.pnpmfile.cjs`, `secrets.json` and `credentials.json`.

**Limits.** A plugin has at most 500 files and 10 MB, its `ravenseat-plugin.json` at most 64 KB, and the whole repository
at most 20 MB packed and 100 MB unpacked. It is refused, with nothing written, when a path leads outside the folder, when
a link or a name that is not safe on every system is found (also elsewhere in the repository), or when the fetched files
are not the commit you were shown.

**The diff** of an update shows every changed line, also in a file with a NUL byte. When it cannot show a change it says so,
and that the file may hold code: a picture, a font, sound, film, an archive or compiled code that the plugin's file does not
name as a script or a page is shown by its size only, and in any file a change in bytes that are not text cannot be seen. The lines you
have in a private file in the plugin's folder are not shown.

**Your answer** is kept in `queue.config.json` under `plugins.<name>`: `on`, `may` (the powers), `asked` (the powers you
have answered about, yes or no), `source`, `commit` (null for a folder), `digest`, a hash of the files that shows if you
have edited them, and for a plugin with task types `types`, a hash of those. `disable` keeps the powers there. `enable` gives them back when the files are still the ones that were
added; if not, it gives none and says so.

A plugin can also add commands of its own: see [Plugin commands](#plugin-commands).

## The file: `ravenseat-plugin.json`

An example of the format. `slack-merged`, like `my-stats` and the other `my-` names below, is made up and does not ship:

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
| `events` | see text | Event names, groups or `"*"`: see [Events](#events). It can be empty or left out when the plugin has at least one command, panel, page, task type or reviewer, or is a source of issues. |
| `timeoutSec` | no | Stop the script after this many seconds: 30 by default, 600 at most. |
| `description`, `author`, `homepage` | no | Text. `homepage` starts with `https://` or `http://`. |
| `category` | no | `notify`, `issues`, `checks`, `setup` or `other` (the default). |
| `env` | no | The environment variables it reads: `name`, `required` (default false) and `help`. Never put a value here. |
| `canBlock` | no | `true` when the script reads `--block` and then answers `block`. It is a description, not a limit: a plugin on `before.merge` or `worktree.created` can stop that step with or without it, and the list and `enable` say so. |
| `needs` | no | The features it cannot work without, as a list of words. A plugin with a word your Ravenseat does not know cannot be turned on. This version knows `["events.all", "commands", "decide", "panels", "pages", "poll", "issues", "types"]`: [task types and reviewers](#task-types-and-reviewers), [watched events](#watched-events), [plugin commands](#plugin-commands), [deciding](#deciding-the-task-order-and-the-number-of-tracks), [a timer](#on-a-timer), [a source of issues](#a-source-of-issues), and panels and pages on the board (`board`). |
| `poll` | no | Run the script on a timer too, this many seconds apart, 5 or more. It needs a watched event in `events`, and `"poll"` in `needs`. See [On a timer](#on-a-timer). |
| `issues` | no | It is a source of issues: `{ "run", "every" }`, with `"issues"` in `needs`. See [A source of issues](#a-source-of-issues). |
| `types` | no | Task types, written as in [`taskTypes`](configuration.md#your-own-task-types), at most 20, with `"types"` in `needs`. See [Task types and reviewers](#task-types-and-reviewers). |
| `reviewers` | no | Agent files in the plugin's folder, such as `["agents/money-reviewer.md"]`, at most 20, with `"types"` in `needs`. The file's name is the reviewer's name. |
| `commands` | no | Its own commands: a list of `{ "name", "run", "help" }`. See [Plugin commands](#plugin-commands). |
| `wants` | no | The powers it would like: `"approve"` or `{ "power": "approve", "why": "..." }`. See [Powers](#powers). |
| `board` | no | Its parts on the board: `{ "panels": [{ "name", "title", "run" }], "pages": [{ "name", "title", "file" }] }`, at most 10 of each, with `"needs": ["panels"]` or `["pages"]`. See [A page of your own](../board.md#a-page-of-your-own). |

**What a panel script prints.** It gets one JSON line on stdin (`{ "v": 1, "panel": "<name>", "projectRoot": "<path>" }`) and
prints one JSON object of at most 16 KB, one of these:

- a number: `{ "kind": "number", "value": 12, "unit": "merges" }`
- a list: `{ "kind": "list", "items": ["first", "second"] }`
- a table: `{ "kind": "table", "columns": ["Who", "Merges"], "rows": [["Ada", 3]] }`
- a chart: `{ "kind": "chart", "points": [{ "label": "Mon", "value": 3 }] }`

Each can have a `note`. The board draws it as text, in Statistics or on top of Flat: you pick the place on the Plugins tab.

Unknown fields are ignored.

**The environment** of the script is yours, plus `RAVENSEAT_PLUGIN_DIR`: the full path of the plugin's own folder. Use it to
find the plugin's other files, since the working folder is the project's. `RAVENSEAT_HOOK_EVENT` is the event's name.
`RAVENSEAT_CLI` is the path of the `ravenseat` command line, see [Acting back](#acting-back).

## Events

- A direct event, such as `after.merge`: one of [the seven events](user-hooks.md#the-events), sent when it happens. A step
  that waits for the plugin (`before.merge`, `worktree.created`, `task.added`) must be named in full.
- A watched event: a row of the time log or a change in the queue, by its name (`gate.finished`, `task.merged`), its group
  (`gate.*`) or `"*"` for every one. These only watch, and never include a direct event. See
  [Watched events](#watched-events).

Any other name is allowed and is shown as needing a newer Ravenseat. The plugin still gets the events that are known; with
none of those it cannot be turned on.

## Watched events

Ravenseat writes what happens to its time log, and keeps the tasks and questions in the queue. A plugin that watches gets the
new rows and [the changes in the queue](#changes-in-the-queue) in batches, a few seconds later:

| Group | Names |
|---|---|
| `agent.*` | `started`, `finished`, `compacted` |
| `task.*` | `delivered`, `fix-round`, `triaged`, `files-added`, `files-granted`, `parked`, `unstuck`, `partial`; from the queue: `created`, `status-changed`, `merged`, `on-hold`, `released`, `priority-changed` |
| `question.*` | from the queue: `opened`, `answered` |
| `review.*` | from the queue: `finding-opened`, `finding-closed` |
| `plan.*` | from the queue: `changed` |
| `gate.*` | `finished`, `layer`, `base`, `flaky` |
| `merge.*` | `conflict`, `red`, `culprit`, `batch`, `step` |
| `push.*` | `finished` |
| `ci.*` | `finished` |
| `owner.*` | `decision`, `dialog`, `permission` |
| `guard.*` | `denied`, `asked`, `logged`, `slow` |
| `machine.*` | `load`, `slept`, `session` |
| `queue.*` | `started`, `went-idle` |
| `setting.*` | `changed`, `weakened`, `changed-outside` |
| `log.*` | every other row, by its event word, such as `undone` |

The full name is the group and the name with a dot between: `gate.finished`, `log.undone`.

A row that has no name yet comes as `log.<word>`. If it gets a name later, a plugin that asked for `log.<word>` still gets it.

One batch on stdin is one JSON object on one line:

```json
{
  "schema": "ravenseat.events.v1",
  "plugin": "my-stats",
  "dropped": 0,
  "events": [
    { "id": "3f1c09ab12de-5120", "time": "2026-12-23T10:00:00.000Z", "name": "gate.finished", "task": "A-1", "source": "log", "via": [], "data": { "event": "gate", "track": "A-1" } }
  ]
}
```

- `schema`, `plugin`, `dropped`, `events`, and in an event `id`, `time`, `name`, `task` (or null), `source` and `via` only
  grow: none is removed or renamed in v1. `source` is `log` or `queue`. `data` is the row as it lies in the log, or what
  changed in the queue, and may change with any version.
- **The time log can be written by any agent, so check the facts yourself before you act on an event.**
- A batch has at most 200 events, in the log's order. The plugin runs once at a time.
- The script says it got the batch with exit 0. Of its answer on stdout only `actions`, a push and `inbox`
  are read, see [Acting back](#acting-back) and [Answers from a chat](#answers-from-a-chat). If it is stopped before that, it gets the same events again with the same `id`.
- After another exit code, or at `timeoutSec` (the script and what it started are ended), the batch is tried 3 times and then
  left out, with a row in `hooks.log`. After 5 such batches in a row that plugin is paused: `ravenseat plugins` says why, and
  `ravenseat plugins enable <name>` starts it again. Other plugins go on.
- With more than 5,000 events waiting, the oldest are left out. `dropped` is how many the plugin did not get since its last
  batch.
- **Events can be missing.** Batches are left out as said above, and a program that sets `RAVENSEAT_PLUGIN_CHAIN` hides its
  own rows from the plugins it names. So a plugin that watches is no audit trail: read the time log itself for that.
- A plugin gets whole rows in `data`, also owner decisions, setting values and reasons. `"*"` and the `task`, `question`,
  `review` and `plan` events also send task titles, question texts, the owner's answers and review findings. Think about that
  before the script sends them anywhere.
- A plugin starts from the moment you turn it on. Older rows are never sent, and none from while it was off. A plugin you
  take out of `queue.config.json` by hand counts as off from the next queue command or board look.
- A plugin never gets a log row it caused itself, also not through another plugin: `RAVENSEAT_PLUGIN_CHAIN` names the plugins
  that led to a run, what the script starts must keep that variable, and `via` shows it on the event. The direct events are
  always sent. A change in the queue does not say who made it: see [below](#changes-in-the-queue).
- A plugin can tell a batch from a direct event by `schema`; `RAVENSEAT_HOOK_EVENT` is `events`.

One background process per project reads the log and the queue. A queue command or the board starts it when a plugin watches (also the
receive that starts by itself when an agent stops), and no command waits for it. It ends after 15 quiet minutes, but not while a plugin
listens to a [chat](#answers-from-a-chat) or is on [a timer](#on-a-timer). After 6 hours it ends in any case: the next queue command
starts a new one, and while a plugin listens or is on a timer it starts the next one itself. With no plugin that watches it never
starts. Write `"needs": ["events.all"]` in the file, so that an older Ravenseat says it cannot turn the plugin on.

### On a timer

A plugin with `poll` is also run when nothing happens, so it can ask a service for answers:

```json
"events": ["question.opened"], "needs": ["events.all", "poll"], "poll": 30
```

- Such a run gets a batch with an empty `events`. It also gets `"poll": { "cursor": 7 }`, as every batch of the plugin does. Print
  `{ "cursor": 8 }` to move on: the cursor is `null`, a whole number or a text of at most 512 characters, and it is saved before
  anything else in the answer is used. So the plugin goes on from there after a restart, and an answer is not used twice.
- **`null` means from now**: read where the service is, print that as the cursor, and use no older answer. It is `null` the first
  time, and when the saved place is damaged. The last case gives one row in `hooks.log` (`place-lost`).
- A plugin with the power `owner-answer` has its cursor in `inbox` instead, see [Answers from a chat](#answers-from-a-chat).
- When a run fails or is stopped at `timeoutSec`, the wait doubles each time, to at most 5 minutes. `hooks.log` gets one row when
  the service goes down, one for each new line that starts with your plugin's name and a colon (not with `owner-answer`), and one when
  it answers again. The plugin is never paused for it, and other plugins go on. So exit with another code than 0 when the service does
  not answer.
- A run that worked can also tell the user something, without `owner-answer`: a line on stderr that starts with your plugin's name and a
  colon gets a row too, once while the runs after it repeat it. Exit with 0 and print the cursor as usual.
- A run can wait for the service (long polling), but not longer than `timeoutSec`. Events wait while it goes on, and are sent when
  it ends, before the next look.
- After the computer has slept, the plugin is run once, not once for each time that was missed.
- The Plugins tab shows when it last looked and if the service answers. `ravenseat plugins disable <name>` stops the timer.
- The background process looks every 2 seconds, so 5 seconds can be 6. After a restart of the computer, the next queue command or
  board look starts it again.
- Each look starts your script once. Choose the longest wait you can live with.

### A source of issues

A plugin can give the board's [Issues page](tasks.md#issues-once-a-day) the open issues of another service:

```json
"needs": ["issues"], "issues": { "run": ["node", "issues.mjs"], "every": "3h" }
```

Ravenseat runs the script when a fetch is due. It gets one JSON line on stdin (`{ "v": 1, "issues": true, "projectRoot": "<path>" }`)
and prints one JSON object with all the open issues, each time:

```json
{ "issues": [{ "key": "ENG-12", "title": "Export is empty", "url": "https://linear.example/ENG-12", "author": "Ada",
  "createdAt": "2026-12-28T09:00:00Z", "updatedAt": "2026-12-29T08:00:00Z", "text": "..." }] }
```

- `key` and `title` are needed, the rest is not. A key is at most 80 letters, digits and `. _ # / -`, and starts with a letter or digit. An
  item without a good key or title is left out.
- An issue that is no longer printed counts as closed. With none open, print `{ "issues": [] }`.
- At most 200 issues, 2 MB and 30 seconds. Exit with another code than 0 when the service does not answer: the issues from the last
  fetch stay, and the fault shows on the source's line. An answer with items where none is good is a fault too.
- Everything printed is data. Ravenseat cleans it and does not store `text`, with one exception: when the user has turned the
  security check of the source off and makes a task from an issue, the text is stored in that task. An issue printed without
  `text` then becomes no task, and a check of it says that not all was read, so print `"text": ""` for one that is empty at the service. The plugin gets no way to write the list or
  to add a task this way: an issue becomes a proposal only when the user picks it.
- `every` is how often it wants to be fetched: `"30m"`, `"3h"` or `"1d"`, at most 30 days. Less than 5 minutes counts as 5. Without
  it, once a day. The user's own choice goes first, also after an update of the plugin.
- A plugin named `github` cannot be a source: that is the built-in one.

### Changes in the queue

These events are no log rows. The background process compares the queue with the copy it kept for your plugin, and only
reads it. `source` is `queue`, `time` is when the queue was last written, and `task` is the task's id.

| Event | When | In `data` |
|---|---|---|
| `task.created` | a new task, also a proposed one (`task.added` is a direct event) | `title`, `status`, `class`, `project`, `added_by` |
| `task.status-changed` | another status, also `done` and `cancelled` | `title`, `from`, `to` |
| `task.merged` | the task has a new merge commit; its status is an event of its own | `title`, `commit`, `branch` |
| `task.on-hold`, `task.released` | a hold or a parking is set or lifted. A task that ends is not released | `title`, `kind` (`hold` or `parked`), `reason` |
| `task.priority-changed` | another `value` or `priority_bonus` | `title`, `from`, `to` |
| `question.opened` | you can answer it now. `task` is the task that asked, or null | `question` (its id), `type`, `text`, `choices`, `recommendation`, `context` |
| `question.answered` | it is resolved | the same, and `answer`, `by` |
| `review.finding-opened`, `review.finding-closed` | a review finding on the task | `finding` (its key), `item` |
| `plan.changed` | a plan entry. `task` is null | `plan` (its id), `title`, `change` (`added`, `changed`, `merged`, `removed`) |

- **Two quick changes are seen as one.** The queue is looked at every 2 seconds: a task that goes from waiting to running to
  review between two looks gives one event, from waiting to review. What is done and undone in between gives none.
  So if your script was stopped and the same task has changed again since, that event comes as one step with a new `id`.
- **`via` is always empty, so your plugin also gets the changes it made itself.** Make sure it does not answer its own change
  with a new one. Two plugins can also keep each other going: one answers the other's change, and the other answers that.
  The [limit](#the-limit) stops such a loop, but only after 60 commands in a minute, and a slower loop goes on.
- **Queue events are data too: check the facts yourself, and never take `by` as proof of the owner's word.** This counts
  most for a plugin with the power `queue` or `all`: `by` set to `owner` on an answered question is a text in a file, not an
  approval to act on.
- **`task.merged` means merged into the local base branch.** It does not say that the commit is pushed, or that a Git host
  has accepted it.
- **Task ids and project names are local.** Task, finding (`F-12`) and decision (`D-0012`) ids are unique within
  one data folder, so another project or clone can have the same ones. `project` on `task.created` is the id of a project
  in this queue, and it can be renamed. `projectName` in `queue.config.json` is a display name: it can change, and two projects can
  have the same one.
- A task or question that moves to the archive, or is removed, gives no event.
- A new text on a task, a question or an answer gives no event.
- Secrets in the texts are masked as [REDACTED:...], so a title or an answer can differ from the queue's. Ids, statuses,
  branches and a task's class, type and project are not masked.
- When the last plan is removed, its `removed` event comes only once there is a plan again.

## Task types and reviewers

A plugin can bring [task types](configuration.md#your-own-task-types) and the reviewers they use. `ravenseat types` lists them with the
plugin's name, and so does Settings > Task types on the board, where they can be turned off or copied but not changed.

```json
"needs": ["types"],
"types": { "payments": { "base": "D+", "reviews": [{ "role": "reviewer" }, { "role": "money-reviewer" }] } },
"reviewers": ["agents/money-reviewer.md"]
```

The shipped example is `task-type`: copy its folder, `plugin/docs/queue/hooks-examples/task-type/`, and change it. Start with `match.paths`: it says which files give a task the type.

- **Types** count while the plugin is on. Turned off or removed, its tasks run as their class. Your own type in `taskTypes` with the same
  name wins. When two plugins bring one name, the first plugin by name is used, and a line says so.
- A type from a plugin can do no more than your own: it cannot turn off a merge guard, the protected files or the security review of
  them.
- **Reviewers** are agent files (`---`, `name`, `description`, `tools`, `---`, then the text). Each is copied to `.claude/agents/<name>.md`
  and listed by `ravenseat helpers`. It runs only when you have approved the file as it is, and only where a type names it, or
  when you turn it on with conditions of its own (`ravenseat helpers when` and `on`).
- **Your yes.** The dialog of `plugins add`, in the terminal or on the board, says what each type changes (the client that builds or reviews and
  the company its code goes to, the reviewers, its own checks, what it is chosen for by itself, its mission text), and shows the tools and the red
  and yellow findings of [the scan](../orchestration.md#custom-helper-agents) for each agent file. "Add and turn on" there approves both, also a file with yellow findings. With **add only** and with `--yes` the agent files wait: the command prints the `ravenseat helpers approve` line for each.
  So does one with a red finding.
- **`plugins enable` approves no agent file.** It says how to add and approve one, also for `task-type`.
- **Changes.** An update shows the diff of an agent file, and your yes to it approves the new text. A copy in `.claude/agents/` that is changed in
  any other way is not used until you approve it again. Changed types are left out, with a line, until an update or a new add.
- A name you already have an agent for is left out with a line, and your own agent is used. A copy you have edited is never written over or
  deleted.
- `plugins disable` keeps an approved reviewer on the list. `plugins remove` takes it out and deletes the copy.

## Plugin commands

```json
"needs": ["commands"],
"commands": [{ "name": "report", "run": ["node", "report.mjs"], "help": "Prints this week's numbers" }]
```

With the plugin on, `ravenseat my-stats report --since 7d` runs `report.mjs` in the plugin's folder:

- `name` is lower case letters, digits and `-`. `run` follows the same rules as the plugin's own `run`. `help` is one line.
- The script gets the arguments in `run`, then the ones you typed, as they are. Its output and its exit code are the
  command's. The working folder is the one you typed the command in, and there is no time limit.
- `ravenseat --help` lists the commands under Plugins, and `ravenseat my-stats` lists the plugin's own.
- A plugin that is off has no commands. A plugin with commands needs no event: leave `events` out, and turn it on as any other.
  An older Ravenseat then refuses the file.
- A built-in command always wins, and never reads the plugins.

## Deciding the task order and the number of tracks

A plugin with `"needs": ["decide"]` can decide which tasks start first (`order`) and how many run at once (`slots`). It
decides nothing until you pick it, one plugin per point: `ravenseat plugins enable my-order --decides order`, and the same with
`slots`. That writes this in `queue.config.json`:

```json
"pluginDecides": { "order": "my-order", "slots": "my-order" }
```

`ravenseat fill` then runs the plugin's own script once per point, with `RAVENSEAT_HOOK_EVENT=decide` and one JSON object
on stdin. The script prints one JSON object and ends with exit 0:

| `point` | On stdin, next to `schema` (`ravenseat.decide.v1`) and `point` | The answer |
| --- | --- | --- |
| `order` | `tasks`: the waiting tasks in Ravenseat's own order, each with `id`, `title`, `class`, `domain`, `project`, `value`, `minutes`, `dependsOn`, `added` and `ready`. `running`: the ids that run now. | `{ "order": ["A-2", "A-1"] }` |
| `slots` | `limit`: your `maxConcurrent`. `max`: 20. `running`, `review` and `waiting`: how many. `freeMemoryPct` and `cpuPct`: a number or `null`. | `{ "slots": 4 }`, a whole number from 1 to 20 |

- The order puts the tasks it names first, also ahead of a focus stage. The rest follow in Ravenseat's own order, and an id
  that is not waiting is skipped. Tasks that are paused, held, parked or outside the focus still do not start.
- The number can be above or below your limit. Change your limit, and yours applies again until the next fill. With your
  limit at 0 nothing starts, and the plugin is not asked.
- Without a review limit of your own (`maxReview`), the review column follows your `maxConcurrent`, not the plugin's number.
- `next`, `start`, the board and the forecast use the last answer, until the next fill asks again. It counts only while you
  pick that plugin for the point and it is on and not paused. `fill --ids` does not ask, and neither does a `fill` that a
  plugin runs.
- A plugin cannot get past the other rules: what a task depends on, the other limits, the review column, the budget and
  the memory guard. While a plugin decides the order, two tasks that change the same file never run together, also with
  `locks.mode` at `soft`. Only a fix task, or one with the label `unblock`, may.
- The script has 10 seconds, and it runs before the queue is locked, so a slow one holds up only that fill. If it is slow,
  crashes or answers in another shape, Ravenseat's own order or your own limit is used. `fill` says why in one line, and
  `hooks.log` gets a row.
- Three time-outs in a row on one point pause the plugin: it is not asked again on any point and gets no watched events. `ravenseat plugins` says why,
  and `ravenseat plugins enable <name>` starts it again.

### Model, effort, reviewers and the launcher

The same plugin, or another one, can also choose the client, model and effort of a task (`model`), change who reviews a delivery
(`reviewers`) and start the tracks with its own program (`launch`):

```json
"pluginDecides": { "model": "my-models", "reviewers": "my-review", "launch": "my-launcher" }
```

`model` and `reviewers` are asked in the same way as above, with the same 10 seconds and the same pause:

| `point` | Asked by | On stdin, next to `schema` and `point` | The answer |
| --- | --- | --- | --- |
| `model` | `fill` and `start`, once for all the tasks that just started | `tasks`: each with `id`, `title`, `class`, `domain`, `project`, `value`, `minutes`, `client`, the `model` and `effort` it would get, and `models`: the names it can have, or `null` when any name goes. `efforts`: the levels. `clients`: the names a client can have. | `{ "tasks": { "A-1": { "client": "codex", "model": "gpt-5", "effort": "high" } } }`, one of the three is enough |
| `reviewers` | `receive` | `task`: as above, without the last four. `reviewers`: Ravenseat's own list. `known`: every name you can add, or remove when it is in `reviewers`. `files`: the changed files. | `{ "add": ["reviewer-docs"], "remove": ["reviewer"] }`, one of them is enough |

- **Model and effort** are stored on the task, so a fix round uses the same. What you set on the task yourself always stays.
  An unknown model or effort gives that task Ravenseat's own choice, and a line says so. A new start asks again.
- **A client** the plugin names builds the task, also in later rounds. Another client than the one that leads the queue is started by itself, with
  full access to your machine, and the mission and the code go to the company behind it, so pick a plugin for `model` that you trust with
  that. It chooses also over the client on your Routing tab, and when `clients.<name>.autoLaunch` is off. One that is unknown, away or
  cannot run here gives Ravenseat's own choice, with a line. A client on the task or in the task's type always stays, and a model the
  plugin named for another client is then not used.
- **Reviewers** are added and removed after Ravenseat's own list. One unknown name, or an agent of your own you have not
  approved, and the whole answer is dropped. A reviewer that Ravenseat needs for files it granted by itself, or for a test
  that got worse, stays whatever the plugin says, and `receive` prints which. A task with acceptance criteria always keeps
  one reviewer that answers them: `reviewer` when it is on the list, else `reviewer-gap`.
- With every reviewer removed the task is shown as **not reviewed**, in `receive` and in `ravenseat info`. The same goes for a
  list with only `reviewer-light`, which a merge does not wait for. The task then merges like any task without reviewers, so
  nobody has done a full review of the code. The time log keeps the plugin and the names it removed.
- `ravenseat info <id>` says which plugin chose.

`launch` is not a question. The plugin's own script is run for each track, in place of
[`tracks.launch`](../headless.md#start-tracks-with-your-own-program-trackslaunch), and works in the same way:

- It gets `RAVENSEAT_HOOK_EVENT=launch` and `RAVENSEAT_LAUNCH_FILE`, a JSON file with the task, the model, the worktree and the
  prompt file. It starts the agent, does not wait for it, and ends with exit 0.
- The other `tracks.*` settings apply: the time limit is `tracks.launchTimeoutSec`, and a key the script needs must be named in
  `tracks.launchEnvPass`. `clients.<id>.launch` still wins for that client.
- If the script fails or is too slow, a running task goes back to waiting, also in a later round. A task in a fix round stays in
  review, and `ravenseat resume` starts the round again. If the plugin is off, paused or cannot decide, tracks start as they
  would without it, and `fill` says why.
- Remove the variables that start with `RAVENSEAT_PLUGIN` when you start the agent. Otherwise its commands count as the
  plugin's, with [the limit](#the-limit) of 60 a minute.
- `ravenseat cloud send` uses the script too. If the script fails, the new tasks go back to waiting. If it is too slow, they stay
  in the cloud, since a session may have started: look for it, and use `ravenseat cloud cancel <id>` when there is none.
- Tracks started this way run outside Claude Code, without the agent guards. So no automatic merge takes a task a launcher
  started, also after you take the pick away, and also when the script ran and then failed: `run --once --auto-merge`, the
  pulse's batch and its merge of one all leave it to `ravenseat merge <id>`. `run --once --auto-merge` is refused altogether
  while a plugin is picked for `launch`, also one that is off, paused or gone. `tracks.autoMerge` on lifts all of this,
  except for work from [another machine](../machines.md): that waits for your yes. One yes covers later deliveries of the same task.
  The yes is asked for the tip of that work; an older commit merged by hand, or rebased work, is not recognised.

## Acting back

A plugin with the power `queue` or `all` can run `ravenseat` commands, in two ways.

**Return them.** Print one JSON object with `actions`, a list of commands. Each command is a list of texts, without the word
`ravenseat`:

```json
{ "actions": [["resolve", "Q-1", "--answer", "Vendor B"], ["approve", "A-2"], ["merge", "A-1"]] }
```

- It works on every event, direct and watched. The script must end with exit 0.
- The commands run in the background after the script has ended, in order, each when no merge is running. One list of a plugin
  runs at a time, and up to 10 wait. A list that has waited for more than 60 minutes is not run, and its file is deleted at
  the plugin's next list.
- A command that fails gets a line in `hooks.log`, and the next one still runs.
- `board`, `wait`, `push-check --watch-ci` and `gates`, `receive`, `merge` or `heavy` with `--wait <run-id>` are refused in a
  list, with a line in `hooks.log`: they run until they are stopped, or only wait, so the plugin's next commands would wait with
  them. `board open` works. Any other command is stopped after 3 hours, also what `heavy` runs.
- A list has 1 to 60 commands, and the whole answer at most 64 KB. If one command has the wrong shape, none is run.

**Start them yourself**, with the path in `RAVENSEAT_CLI`:

```js
spawnSync(process.execPath, [process.env.RAVENSEAT_CLI, 'show', 'A-1'], { encoding: 'utf8' });
```

Use this to read something, or when the script needs the result. On `before.merge` and `after.merge` a merge is running, so
return what changes the queue. On `worktree.created` the working folder is a track's worktree, where a plugin has no powers:
return the commands there too.

Both ways follow the same rules:

- Every command is recorded as `hook:<plugin>`, also when it says `--by owner`. It is never recorded as you.
- Without the power, a plugin can only do what an agent can, such as read the queue. `add` then makes a proposal. Anything
  else is refused, with a line in `hooks.log` that names the missing power.
- The powers are read from the project's `queue.config.json` before each command. Setting the variables gives nobody a power,
  and a track agent in its worktree is refused.
- What a command starts, such as `heavy -- <command>`, follows the same rules. The gate commands of a merge do not get the
  plugin's name: they are the project's own.
- `merge` works with its override flags, such as `--allow-unreviewed`: the merge logs the override as it does for you, and
  `hooks.log` names the plugin.
- No power lets a plugin add, update or turn on a plugin.
- A task a plugin adds says `hook:<plugin>` in `added_by`, whatever its JSON says, and `edit` cannot change that.
- A remark, a cancel reason, a `--bonus` text, a note of `triage`, the `--reason` of `add`, `edit`, `park` and `pause`, and the
  reason of `parked` in `edit-many` become one line that starts with `(from hook:<plugin>)` when a plugin writes them.

Some commands stay refused with any power, because what they write would say that you did it:

| Command | Why |
| --- | --- |
| `decide`, `relay`, `apply`, `away apply`, `unlock --force`, `catalog accept`, `owner-log accept`, `surface accept`, and accepting, declining or merging a plan proposal | They record your own yes or your own words, so they need `--by owner` (a plan: `--set-by owner`). A plugin's is always replaced. |
| `share on` and `off`, `checks turn-on` | They write you as the one who changed what is shared. `settings set` changes another check's setting as the plugin. |
| `backup on`, `off`, `restore` and `folders` | They decide what leaves this computer or replace the queue, and are always yours. `backup status` and `backup now` work. |
| `private add` and `remove`, `secrets clean` and `scan` | Their row in the time log always names you. |
| `qa deviation`, `plan capture`, `issues import` | The task or plan they make is always yours. A plugin can use `add` or `plan new`. |
| `resume --answer` | The mission would say "The owner's answer". A plugin can use `resolve`, or `edit --bonus`. |

Two more things are refused for the same reason: a bare `--` in any command but `heavy`, since the words after it are read
too, and JSON with an author field that names you, such as `verified.by` of a plan or `priority_set_by`.

### The limit

A plugin can run 60 commands in a minute. Returned commands and those it starts itself are counted together, reads too. One
more pauses the plugin: its commands are refused and it gets no watched events. `ravenseat plugins` says why, and
`ravenseat plugins enable <name>` starts it again.

The limit stops a loop, not a program that wants to get around it: a plugin runs as you, and can remove or change the
variables that name it. `RAVENSEAT_PLUGIN_COUNTED` only says that a command is counted already, never what it may do. Scripts that are no queue command, such as `ravenseat gates`, are not counted when the plugin starts them itself.

## Push past the rules

The power `push` is one push of the base branch that follows every rule, see [Powers](user-hooks.md#powers). Two powers pass
the rules. A plugin prints one of these and ends with exit 0:

| Power | Answer | What happens |
|---|---|---|
| `push-override` | `{ "push-override": { "branch": "main" } }` or `{ "push-override": { "tag": "v1.2.0" } }` | a plain push of that branch or tag with none of Ravenseat's checks: no secret scan, no push-check, no question to you |
| `push-force` | `{ "push-force": { "branch": "main" } }` or `{ "push-force": { "delete": "old-branch" } }` | a forced push of that branch, or that branch deleted on the remote |

**What cannot be undone.** After `push-override`, a published key or private file cannot be taken back: change the key. After
`push-force`, commits that nobody has fetched can be lost for good.

- They are read on `after.merge`, `after.push`, `owner.needed`, `queue.idle` and on watched events. Only a plugin can use
  them, not a hook of your own, and never from a track's worktree.
- `push-force` is its own word: `all` and `push-override` do not give it. `push-override` never forces.
- The push goes to the project's remote, with the branch or tag of the same name here. Nothing else goes along,
  no tags and no submodules.
- **One at a time.** A push waits up to 10 minutes while a background push or another plugin's push runs. One push of each
  plugin can wait: the next one is refused with a line in `hooks.log`. The power is read from `queue.config.json` again after
  the wait.
- **The project's own files.** The power, the pause and `hooks.log` are those of the project's main folder, the one git
  finds. `QUEUE_CONFIG` and `QUEUE_FOLDER` do not change that, and neither does a `QUEUE_ROOT` inside the project. `GIT_DIR`,
  `GIT_CONFIG_GLOBAL` and the other variables that point git somewhere else are not used for the push.
- **One try.** Each push gets a line in `hooks.log`, also when the remote says no. It is not tried again.
- **The old commit first.** Before a forced push or a delete, `hooks.log` gets a line with the commit the branch had on the
  remote and the command that puts it back. If that line cannot be written with the commit in it, nothing is pushed. The command
  works while the commit is still in this repository: git removes commits that no branch or tag has after some weeks.
- The old commit is the one this project last fetched or pushed. If the remote has moved since then, the push is refused: run
  `git fetch` and look first. A branch that is not known here is not deleted.
- Your project's own `pre-push` git hook and the remote's rules, such as a protected branch, still count.
- Claude and the track agents get nothing from these powers: their pushes are judged as before.

**Three limits.** Your yes in the chat is asked for when Claude runs a `ravenseat plugins` command, not in these three cases:

- **An unusual way to write the command.** `npm x ravenseat plugins …`, `pnpm dlx`, `bun x`, `tsx` on the script, or a variable in
  the command's name are not recognised, so no question comes up. It catches a slip, not someone who wants to get around it.
- **The config file.** Claude's main session can write `push-override`, `push-force`, `owner-answer` or `all`
  straight into `queue.config.json`, and no question about the power comes up. Look at the `may` lists when that file changes.
- **The plugin's files.** The files of a plugin that is on can be edited in place. It keeps its powers, `push-force` too, with no
  question and no check when it runs: only `ravenseat plugins enable` compares the files with the ones that were added.

An event is data, and an agent can cause one or write its text. A plugin with one of these powers should check the facts itself
before it pushes, and never take a branch name from a text.

## Answers from a chat

A plugin that carries messages between Ravenseat and a chat service can bring your answers back. They count as yours when
the plugin has the power `owner-answer` and you have paired your own chat user with it. An answer then wakes
`ravenseat wait` as one on the board does.

While Codex or Antigravity is the recorded orchestrator, answers from the chat are refused: answer on the board or in your own terminal.

**Pair.** Run `ravenseat plugins pair <name>` in your own terminal and send the code it shows to the bot, from your own
account in a private chat, within 10 minutes. When the plugin does not have the power yet, `pair` asks to give it. The user who sends it is the paired one, one per plugin; a new `pair` replaces
it. `ravenseat plugins unpair <name>` ends it, and so does removing the plugin. The id is kept in `plugin-inbox.json` in the data
folder on this machine, with only a hash of the pair code, and never in `queue.config.json`. A plugin cannot run `pair`, and a track can run neither. Without a
terminal the command needs `--may owner-answer`, so when Claude runs it for you, you are asked first.

**What a message can do**, and nothing else:

- answer an open question, with a choice or your own words
- approve a proposed task
- add a task as a proposal: `add <title>`, with the mission on the lines after it (automatic acceptance never takes it)
- `pause` (no new starts, as `ravenseat pause --drain`), `resume` and `status`

It never pushes, merges, changes a setting, turns on a plugin or gives a protected file. These are for the board:

- a question whose answer would run a held command line, or give a protected file or a whole folder
- a proposed task with a done command, a protected file or a whole folder

Any other answer goes through, whatever files its text names, and the mission shows that it came from a chat. Such an answer never
opens a protected file by itself. When the task needs one later, the usual rules decide as if the answer did not name it.

A task you approve in the chat is agreed work, as one you approve on the board. When it needs a guard file later (the push guard too), or a
protected file its mission names, it can be given it without a question, and the review checks the change. Only the files that
are always asked about, such as CI, settings, package files and secrets, wait for your yes. The chat shows the title of the task, not
its mission: read the mission on the board first if the title does not say enough.

**What the plugin gets.** With the power, a batch also has `inbox`: `{ "paired": true, "cursor": 7, "replies": [...] }`. The
events `question.opened` and `task.created` (a proposed task) have a short `code` in `data` while a user is paired. An event gets no
code when its question or task was changed before it was sent: answer that one on the board. A question or a proposed task that
was sent before you paired, or before another user pairs, has no code that works, and it is not sent again: that one is for the
board too. While you are
paired or a code is open, the plugin also gets a batch without events every 15 seconds, so it can look for messages. When such
a run fails, the next ones come less often, at most 2 minutes apart, and the plugin is not paused for it. With `poll` in its file
the plugin's own [timer](#on-a-timer) is used instead, also while nobody is paired.

**What it prints:**

```json
{ "inbox": [{ "messageId": 12, "from": 4711, "code": "7KQ2MPXA", "choice": 1 }], "cursor": 13 }
```

- At most 50 messages, and at most 64 KB for the whole answer. A larger answer is dropped and the cursor stays, so the same batch
  would be dropped each time: send fewer messages at a time. `from` is the id of the user who sent it, as the service gives it, not a name that can be changed. A
  message has a `code` with `choice` (its number or text) or `text`, or only `text` for the words above and the pair code.
- `cursor` is yours: it comes back in the next batch. It stays where it was while a message must be given again.
- A message id is used once. A code dies when its question or task is answered or changed, also in what a yes to it gives,
  such as files or a command.
- When the queue command fails, give the message again: it is tried 3 times at most. The messages after it in the batch are not
  done before it, so give them again too, in the same order.
- `replies` says how each message of the paired user went: `{ "messageId", "result", "text" }` with the result `paired`,
  `done`, `answered` (someone answered first), `unknown-code`, `empty`, `refused` or `failed`. The `text` can be sent to you as it is.
- A message that is refused changes nothing and gives one line in `hooks.log`, without the sender and the text.
- Send only the text of an event and its code: never the board's address or key, or a file path. Ravenseat does not check
  what a plugin sends to its service.

**The limit.** Ravenseat trusts the plugin to report the sender correctly. A plugin that lies about `from`, or whose bot key
somebody else has, can answer as you, within the list above. Question text leaves your machine to the chat service.

## What is refused

A plugin with an error gets one line in `ravenseat plugins`, cannot be turned on, and does not hide the others:

- the file is missing or is not valid JSON, or a field is wrong
- the script is an absolute path, is outside the plugin's folder, is missing, or is reached through a link
- `run` holds control, format or invisible characters, such as escape codes, line breaks or text direction marks
- another plugin already has the name, or it is the name of a `ravenseat` command, such as `stats`

The check is made when you list and turn on. A plugin that is already on runs from its entry in `queue.config.json`, so
`disable` works also when the file is broken.

## Powers

The file never turns a power on by itself. Only your yes does: the powers left ticked when you add the plugin, or the
ones you say yes to in an update. For a plugin you put in the folder yourself, or to change a power later, edit `may` on
the plugin's entry in `queue.config.json`, see [Powers](user-hooks.md#powers). A power this version cannot give is shown
as needing a newer Ravenseat and is not given; do not put it in `may`.

`queue` is any `ravenseat` command, also a merge with its override flags and the settings, and includes `approve`,
`grant-files` and `answer`. `all` is `queue`, `push` and `push-override`, and every later power except `push-force` and
`owner-answer`. On a watched event only `queue`, `push-override`, `push-force`, `owner-answer` and `all` count. See
[Acting back](#acting-back), [Push past the rules](#push-past-the-rules) and [Answers from a chat](#answers-from-a-chat).
An older Ravenseat does not know these five words and leaves out an entry that
has one.

Three words cannot be undone when they are used: `push-override` skips every check before a push, also the secret scan,
`push-force` can lose commits for good and always has its own line, and `all` is every power except `push-force` and
`owner-answer`.

A plugin runs with your rights, your environment and your tokens. Read one from someone else before you turn it on.
