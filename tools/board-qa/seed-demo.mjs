// Seeds a demo project (a made-up habit tracker app, "Pebble") for board QA and screenshots of the board.
// Copied from demo/tools/seed-demo.mjs into tools/board-qa (BOARD-QA-PW-1), so the board QA in this folder is committed.
// Usage: node seed-demo.mjs <repo> <target folder>. It DELETES the target folder first.
// Afterwards run "ravenseat setup --settings" in the target (qa.mjs does), or every shot gets the setup banner.
// Dates are relative: seed on the day you shoot.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const REPO = path.resolve(process.argv[2]);
const DEMO = process.argv[3];
const CQ = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const require = createRequire(import.meta.url);
const L = require(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'queueLogic.js'));

// The env for every child: no QUEUE_* key from the caller (QUEUE_CONFIG, QUEUE_FOLDER and QUEUE_TIME_LOG win over
// QUEUE_ROOT in queueConfig.js, so one of them would send the demo data into a real queue), then QUEUE_ROOT on the
// demo, and no update checks or other nonessential traffic from the children.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^QUEUE_/i.test(k)));
Object.assign(ENV, { QUEUE_ROOT: DEMO, DISABLE_UPDATES: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: DEMO, encoding: 'utf8', env: ENV, windowsHide: true, ...opts });
  if (r.status !== 0 && !opts.okFail) {
    console.error(`FAILED: ${cmd} ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
    process.exit(1);
  }
  return r.stdout;
}
const cq = (...a) => run('node', [CQ, ...a]);
const tmp = (name, data) => {
  const f = path.join(DEMO, '.seed-' + name + '.json');
  fs.writeFileSync(f, JSON.stringify(data, null, 2));
  return f;
};
// add and edit through this: the demo must seed without a single WARNING (a dead task link, an anchor without a
// heading, a plan entry that is not ready, an unknown field). Any it prints are collected and shown at the end.
const warnings = [];
const cqChecked = (...a) => {
  const r = spawnSync('node', [CQ, ...a], { cwd: DEMO, encoding: 'utf8', env: ENV, windowsHide: true });
  if (r.status !== 0) {
    console.error(`FAILED: ravenseat ${a.join(' ')}\n${r.stdout}\n${r.stderr}`);
    process.exit(1);
  }
  for (const l of `${r.stdout}\n${r.stderr}`.split(/\r?\n/)) if (/WARNING/.test(l)) warnings.push(`${a[0]}: ${l.trim()}`);
  return r.stdout;
};

// ---- 0. The demo's documents (written in step 1) ----
const DOCS = {
  'docs/roadmap.md': `
# Pebble roadmap

Where Pebble is going and why, written for people. The queue never reads this file: a task links to a plan entry
(the PL- ids below), and the plan entry points at its plan document under docs/plans/.

## 1. Where we are

Pebble 0.3 is a private beta with about 400 testers on iOS and Android. Habits, streaks and reminders work well on
one device. The testers ask for three things: an account, so a new phone does not lose their streaks; sync between
phone and tablet; and a way to pay for an app they like.

## 2. Before the public launch

### 2.1 Accounts (PL-AUTH)

Email and password first, then Sign in with Apple once the owner has decided on social sign-in. Sessions must survive
a lost phone without giving the finder a way in.

### 2.2 Sync between devices (PL-SYNC)

The most requested feature in the beta. A user's habits are the same on every device, also after a day offline.
This is the active plan.

### 2.3 Paid plans (PL-BILL)

Pebble stays free for three habits. Pebble Plus unlocks the rest, with a free trial long enough for a habit to stick.

## 3. After the launch

Home screen widgets (PL-WIDGETS) and sharing streaks with friends (PL-SOCIAL). Both wait for usage data from the
launch, so we build what people use and not what we guess.

## 4. Open and dropped

- Full offline mode (PL-OFFLINE) is open: a big effort that the owner weighs against sync.
- Data export as files (PL-EXPORT) is dropped for now: the sync API already gives users their data.

## 5. How this document is kept

Edited by hand at each milestone. It names plan ids, never task ids, so it does not go stale when the queue moves.
`,
  'docs/plans/auth.md': `
# Accounts and sign-in

Plan entry PL-AUTH. The roadmap tells the story; this document holds the rules the auth tasks build to.

## 1. Scope and rules

Pebble gets accounts so a user keeps their habits and streaks when they change phones. Every auth task follows these
rules:

- An account is keyed on its user id (a UUID), never on the email address. The email can change.
- No password, token or email address in a log line or an error message.
- Every auth endpoint answers with the shared error shape \`{ code, message }\`, and the message never says whether an
  email address has an account.
- Times are stored in UTC.

## 2. Design

### 2.1 Email and password

Passwords are hashed with argon2id (64 MB memory, 3 passes). A new account confirms its email before sync turns on.
Sign-in returns an access token (15 minutes) and a refresh token.

### 2.2 Sessions and refresh tokens

One row per signed-in device in \`sessions\`: user id, device name, a hash of the refresh token, and the created and
last-used times. A refresh rotates the token, and the old one stops working at once. A refresh token used twice ends
every session of that user, since one of the two uses was not the user.

### 2.3 Abuse protection

- Sign-in is rate limited to 5 attempts per minute per IP address and 10 per hour per account. Over the limit the
  endpoint answers 429 with \`Retry-After\` and the same message as a wrong password.
- The counters live in Redis with a time to live, so nothing about a failed attempt is kept for long.
- An account locks for 15 minutes after 10 failed sign-ins in a row, and the user gets an email with a reset link.

### 2.4 Password reset

A reset link is valid for 30 minutes and works once. Using it ends every other session of the account.

### 2.5 Sign in with Apple

For the iOS app, and it waits on the owner question Q-SSO. An Apple relay address is stored like any other email.

## 3. Build order

1. AUTH-1 email and password sign-in, AUTH-2 sessions and refresh tokens.
2. AUTH-3 rate limit, AUTH-5 password reset.
3. AUTH-4 Sign in with Apple, after Q-SSO.
4. AUTH-6 review of the token storage on mobile: tokens stay in the iOS Keychain and the Android Keystore.

## 4. Decision log

- 2026-10-02: argon2id over bcrypt, since the hosting has the memory for it.
- 2026-10-20: refresh tokens rotate on every use.
- 2026-11-12: lock the account after 10 failed sign-ins (review of AUTH-2, finding M1).
`,
  'docs/plans/sync.md': `
# Cloud sync between devices

Plan entry PL-SYNC. The rules the sync tasks build to.

## 1. Scope and rules

A user's habits, check-ins and streaks are the same on every device they sign in on, also after a day offline.

- The server is the source of truth; each device keeps a local SQLite copy.
- Every change is a row in an append-only change log. Nothing is updated in place on the server.
- Sync survives a bad mobile network: every request can be retried without doing the work twice.
- A sync response carries the signed-in user's own data and nothing else.

## 2. Design

### 2.1 Change log and cursors

\`changes\` holds one row per change: user id, entity, entity id, operation, payload, server time and a sequence
number. Each device keeps the last sequence number it has seen (its cursor) and asks for everything after it.

### 2.2 Client queue and retry

The client writes each local change to an outbox table first, then sends the outbox in batches of up to 200 changes.
A failed batch is retried with backoff (2, 4, 8 seconds and so on, at most 5 minutes). Every change carries a client
id, so a retried batch is applied once.

### 2.3 Conflicts

Two devices can change the same habit while offline. How the user sees that waits on the owner task Q-CONFLICT:
silent last-write-wins, or a choice for the user.

### 2.4 Status in the header

The header shows one of three states: synced, syncing, or offline with the number of changes waiting.

## 3. Protocol findings

From the investigation SYNC-1. Three approaches were compared on a test set of 50,000 check-ins:

| Approach | Data per sync | Effort | Verdict |
|---|---|---|---|
| Full snapshot | 1.8 MB | Low | Too heavy on mobile data |
| CRDT per habit | 40 KB | High | More than a habit tracker needs |
| Change log with cursor | 12 KB | Medium | Chosen |

The change log also gives support the history of a habit for free, which they asked for.

## 4. Build order

1. SYNC-1 investigation, SYNC-2 change log and cursors.
2. SYNC-3 client queue with retry, SYNC-5 status in the header.
3. SYNC-4 conflict handling, after Q-CONFLICT.
`,
  'docs/plans/billing.md': `
# Paid plans with a free trial

Plan entry PL-BILL. The rules the billing tasks build to.

## 1. Scope and rules

Pebble stays free for up to three habits. Pebble Plus unlocks unlimited habits, the full history and sync to more
than two devices.

- Stripe handles cards and payment details. Pebble never sees or stores a card number.
- Prices are stored in minor units (cents) with a currency code, never as a decimal number.
- Only a Stripe webhook changes a subscription. The app never trusts its own checkout redirect.

## 2. Design

### 2.1 Plans and prices

\`plans\` holds a monthly and a yearly price per currency (EUR, USD and NOK at launch). A price is never edited: a
new price is a new row, so an old invoice still shows what the user paid.

### 2.2 Checkout

Stripe Checkout opens in the system browser and returns to the app with a deep link. The app shows "Waiting for
payment" until the webhook has changed the subscription.

### 2.3 Free trial

One trial per account. Its length waits on the owner question Q-TRIAL (the recommendation is 14 days).

### 2.4 VAT and invoices

Stripe Tax collects the VAT; which countries at launch waits on Q-VAT. Invoices show the VAT on its own line.

### 2.5 Webhooks

Every webhook's signature is checked with the signing secret before anything in it is read. Events are stored by
event id, so an event Stripe sends twice is applied once.

## 3. Build order

1. BILL-1 plans and prices.
2. BILL-2 checkout, then BILL-5 webhook signatures.
3. BILL-3 free trial after Q-TRIAL, BILL-4 VAT after Q-VAT.

## 4. Stripe notes

- Use Stripe's own test mode and its published test cards in development, never a real card.
- The webhook events Pebble handles: checkout.session.completed, customer.subscription.updated and
  customer.subscription.deleted.
`,
};

// ---- 1. Empty git repo with a little app layout ----
fs.rmSync(DEMO, { recursive: true, force: true });
fs.mkdirSync(DEMO, { recursive: true });
run('git', ['init', '-q', '-b', 'main']);
for (const f of ['src/auth/login.ts', 'src/sync/queue.ts', 'src/billing/plans.ts', 'src/ui/HabitCard.tsx']) {
  fs.mkdirSync(path.join(DEMO, path.dirname(f)), { recursive: true });
  fs.writeFileSync(path.join(DEMO, f), `// ${f}\n`);
}
// The documents (roadmap 0p2 B5). The roadmap is a human document: it names plan ids, and no task or plan entry
// points at it. The three plan documents hold the rules, with numbered sections the plan entries anchor into
// ("§ 2"), so a mission reads a line range instead of the whole file. They are committed, so a track's worktree has them.
for (const [f, text] of Object.entries(DOCS)) {
  fs.mkdirSync(path.join(DEMO, path.dirname(f)), { recursive: true });
  fs.writeFileSync(path.join(DEMO, f), text.replace(/^\n/, ''));
}
fs.mkdirSync(path.join(DEMO, '.github/workflows'), { recursive: true });
fs.writeFileSync(path.join(DEMO, 'package.json'), "{\n  \"name\": \"pebble\",\n  \"version\": \"0.3.0\",\n  \"private\": true,\n  \"scripts\": {\n    \"test\": \"vitest run\",\n    \"lint\": \"eslint .\",\n    \"typecheck\": \"tsc --noEmit\"\n  },\n  \"devDependencies\": {\n    \"vitest\": \"^3.0.0\",\n    \"eslint\": \"^9.0.0\",\n    \"typescript\": \"^5.0.0\"\n  }\n}");
fs.writeFileSync(path.join(DEMO, '.github/workflows/ci.yml'), "name: CI\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npm test\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npm run lint\n");
fs.writeFileSync(path.join(DEMO, 'README.md'), '# Pebble\n\nA small habit tracker (demo project for the queue board).\n');
run('git', ['add', '.']);
run('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', 'commit', '-q', '-m', 'init']);

// ---- 2. Setup and config ----
cq('setup', '--claude-md');
const cfgFile = path.join(DEMO, 'queue.config.json');
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
Object.assign(cfg, {
  projectName: 'pebble',
  // The demo shows the whole board: setup now writes mode lite, which hides the Focus and Timeline tabs.
  mode: 'full',
  gates: { quick: [], full: [] },
  areas: [
    { oid: 'account', title: 'Account', description: 'Sign-in, profiles and settings' },
    { oid: 'data', title: 'Data and sync', description: 'Storage, sync and offline' },
    { oid: 'money', title: 'Billing', description: 'Plans, payments and invoices' },
    { oid: 'app', title: 'App', description: 'Screens and components' },
  ],
  projectAreaSuggestion: { auth: 'account', sync: 'data', offline: 'data', billing: 'money', ui: 'app' },
  // Plan documents live in docs/plans. The roadmap (docs/roadmap.md) is a human document no entry points at, so
  // plan check must not count it as an unregistered plan.
  documentFolders: ['docs/plans'],
  // No board.mascot: a retired setting (each viewer picks the mascot in the gear).
  board: { port: 2077, title: 'Pebble queue' },
});
fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
cq('init');
cq('plan', 'areas');
// The areas the projects go into: `plan areas` does not make them, so `project --area` needs them first
// (BOARD-QA-PW-1; the original in demo/tools stopped here with "unknown area account").
for (const m of cfg.areas) cq('area', m.oid, '--title', m.title, '--description', m.description);

// ---- 3. Projects ----
cq('project', 'auth', '--title', 'Sign-in and accounts', '--prefix', 'AUTH-', '--area', 'account');
cq('project', 'sync', '--title', 'Cloud sync', '--prefix', 'SYNC-', '--area', 'data');
cq('project', 'billing', '--title', 'Subscriptions', '--prefix', 'BILL-', '--area', 'money');
cq('project', 'ui', '--title', 'Habit screens', '--prefix', 'UI-', '--area', 'app');
cq('project', 'offline', '--title', 'Offline mode', '--area', 'data', '--phase', 'plan');

// ---- 3b. Plan register: before the tasks, since a task's `plan` must name an entry that exists ----
// Each entry owns the paths, anchors and roles of its documents; a task links to the entry's id, and the mission looks
// the sections up when it is made. Roles: plan, spec and investigation are read; history and reference are not.
// The entries with tasks in the queue are ready (an add that links to a plan that is not ready warns).
const doc = (p, anchor, role) => ({ path: `docs/plans/${p}.md`, anchor, role });
const plan = (id, title, project, priority, maturity, reason, extra = {}) => ({
  id, title, project, priority, maturity, priority_reason: reason, ...extra,
});
cq('plan', 'new', '--file', tmp('plans', [
  plan('PL-AUTH', 'Accounts and sign-in', 'auth', 'now', 'ready', 'Nothing works without accounts.', {
    sources: [doc('auth', '§ 1', 'plan'), doc('auth', '§ 2', 'spec'), doc('auth', '§ 4', 'history')],
  }),
  plan('PL-SYNC', 'Cloud sync between devices', 'sync', 'now', 'ready', 'The most requested feature in the beta.', {
    sources: [doc('sync', '§ 1', 'plan'), doc('sync', '§ 2', 'spec'), doc('sync', '§ 3', 'investigation')],
  }),
  plan('PL-BILL', 'Paid plans with a free trial', 'billing', 'now', 'ready', 'Needed before the public launch.', {
    sources: [doc('billing', '§ 1', 'plan'), doc('billing', '§ 2', 'spec'), doc('billing', '§ 4', 'reference')],
  }),
  plan('PL-OFFLINE', 'Full offline mode for the mobile app', 'offline', 'owner', 'idea', 'Big effort; owner must weigh it against sync.'),
  plan('PL-WIDGETS', 'Home screen widgets', 'ui', 'later', 'investigated', 'Nice to have after launch.'),
  plan('PL-SOCIAL', 'Share streaks with friends', 'ui', 'later', 'idea', 'Wait for usage data.'),
  plan('PL-EXPORT', 'Data export (CSV and JSON)', 'sync', 'drop', 'idea', 'Covered by the sync API for now.', { drop_reason: 'The sync API already gives users their data.' }),
]), '--set-by', 'owner');
cq('plan', 'active', 'PL-SYNC');

// ---- 4. Owner questions and tasks ----
const question = {
  'Q-TRIAL': {
    type: 'question',
    text: 'How long should the free trial be?',
    choices: ['7 days', '14 days', '30 days'],
    recommendation: '14 days',
    context: 'Habits take about two weeks to stick, so a 7-day trial ends before users see the value. 30 days delays revenue with little gain in the beta data.',
    category: 'product',
    if_yes: 'BILL-3 builds a 14-day trial this round, and the beta can measure who converts after two weeks.',
    if_no: 'BILL-3 builds the trial you pick: 7 days ends before habits stick, 30 days delays revenue by a month.',
    source: 'PL-BILL',
  },
  'Q-VAT': {
    type: 'condition',
    text: 'Which countries do we charge VAT in at launch?',
    recommendation: 'Start with the EU only; add others when there are customers there.',
    context: 'Stripe Tax can collect EU VAT from day one. Other countries need their own registration, which costs time before there is any revenue.',
    source: 'PL-BILL',
  },
  'Q-SSO': {
    type: 'question',
    text: 'Do we offer sign-in with Apple and Google from day one?',
    recommendation: 'Yes for Apple, Google later.',
    context: 'Apple requires Sign in with Apple on iOS when an app offers any other social sign-in. Google adds a second consent screen and review for little gain in the beta.',
    category: 'security',
    if_yes: 'AUTH-4 adds Apple sign-in now, which iOS review requires; Google waits for a later round.',
    if_no: 'Both providers in one round: a second consent screen and a Google review before the beta ships.',
    source: 'PL-AUTH',
  },
  // An owner-task needs a context now (the add refuses one without).
  'Q-CONFLICT': {
    type: 'owner-task',
    text: 'Decide how sync conflicts are shown: silent last-write-wins or a choice for the user.',
    context: 'Two devices can change the same habit while offline. SYNC-4 waits on this choice.',
    source: 'PL-SYNC',
  },
};
// `context` on a question came with board step B15: a repo from before it refuses the field, so it is dropped there.
if (L.setQuestion({ question: {} }, { 'Q-PROBE': { text: 'x', context: 'y' } }).error.length)
  for (const q of Object.values(question)) delete q.context;
// Each task's mission: short and self-contained. The rules behind it come from the task's plan entry, which the
// mission looks up into its read-first list, so no mission names a document.
const MISSION = {
  'AUTH-1': 'Build email and password sign-in: the sign-up and sign-in endpoints, password hashing and the email confirmation step, with tests.',
  'AUTH-2': 'Add the sessions table and refresh tokens that rotate on every use, with a test for a token used twice.',
  'AUTH-3': 'Rate limit the sign-in endpoint per IP address and per account. Over the limit it answers 429 with Retry-After and the same message as a wrong password.',
  'AUTH-4': 'Add Sign in with Apple to the iOS sign-in screen and the auth API.',
  'AUTH-5': 'Build password reset by email: a one-time link valid for 30 minutes that ends the other sessions when it is used.',
  'AUTH-6': 'Review how the mobile apps store tokens and report the findings. Change no code.',
  'AUTH-7': 'Lock an account for 15 minutes after 10 failed sign-ins in a row, and email the user a reset link.',
  'SYNC-1': 'Compare full snapshots, CRDTs and a change log with cursors for sync, measured on a test set. Write down the findings; build nothing.',
  'SYNC-2': 'Add the server change log table and the per-device cursor, with an endpoint that returns the changes after a cursor.',
  'SYNC-3': 'Build the client outbox and sync queue: send changes in batches, retry with backoff, and apply a retried batch only once.',
  'SYNC-4': 'Handle two devices that changed the same habit while offline, the way the owner chose.',
  'SYNC-5': 'Show the sync state in the header: synced, syncing, or offline with the number of changes waiting.',
  'SYNC-6': 'Compress sync payloads over 4 KB and measure the gain on the test set.',
  'BILL-1': 'Add the plans and prices table, prices in minor units per currency, with rows for Pebble Plus monthly and yearly.',
  'BILL-2': 'Build Stripe Checkout for Pebble Plus. The subscription changes only when the webhook arrives, never on the redirect.',
  'BILL-3': 'Add the free trial for Pebble Plus, one per account, with the length the owner chose.',
  'BILL-4': 'Add VAT to invoices with Stripe Tax, for the countries the owner chose.',
  'BILL-5': 'Check the signature of every Stripe webhook before reading it, and apply an event id only once.',
  'UI-1': "Build the habit card for the Today screen: name, icon, today's check and the current streak, in light and dark mode.",
  'UI-2': 'Build the streak calendar on the History screen: one dot per day for the last 12 weeks.',
  'UI-3': 'Set the dark mode colours as theme tokens and use them on every screen.',
  'UI-4': 'Give every screen an empty state with one line of text and one action.',
  'UI-5': 'Fix the typo on the second onboarding screen ("remeber" to "remember").',
  'UI-6': 'Give every icon button an accessible label.',
  'UI-7': 'Build the reminder settings screen: time of day, days of the week and a test notification.',
};
// The plan entry a project's tasks belong to. The UI tasks are small screen work with no plan behind them, so they
// read nothing extra, as before.
const PLAN_OF = { auth: 'PL-AUTH', sync: 'PL-SYNC', billing: 'PL-BILL' };
const t = (id, title, cls, project, feature, value, min, extra = {}) => ({
  id, title, domain: project, class: cls, project, feature, value, content_min: min,
  mission: MISSION[id],
  owned_files: [`src/${project === 'ui' ? 'ui' : project}/${id.toLowerCase()}.ts`],
  ...(PLAN_OF[project] ? { plan: PLAN_OF[project] } : {}),
  ...extra,
});
const tasks = [
  t('AUTH-1', 'Email and password sign-in', 'K', 'auth', 'Sign-in', 9, 100),
  t('AUTH-2', 'Session table and refresh tokens', 'D', 'auth', 'Sign-in', 8, 40),
  // The one task with its own `sources`: of PL-AUTH it needs the rules and the abuse protection part, not the
  // sessions or the reset design. It replaces the entry's sources in its mission.
  t('AUTH-3', 'Rate limit on the login endpoint', 'D+', 'auth', 'Security', 8, 30, {
    depends_on: ['AUTH-2'],
    sources: [{ path: 'docs/plans/auth.md', anchor: '§ 1' }, { path: 'docs/plans/auth.md', anchor: '§ 2.3', role: 'spec' }],
  }),
  t('AUTH-4', 'Sign in with Apple', 'K', 'auth', 'Social sign-in', 6, 90, { waiting_on: ['Q-SSO'] }),
  t('AUTH-5', 'Password reset by email', 'K', 'auth', 'Sign-in', 7, 90, { depends_on: ['AUTH-1'] }),
  t('AUTH-6', 'Review of the token storage on mobile', 'U', 'auth', 'Security', 6, 60),
  t('SYNC-1', 'Sync protocol investigation', 'U', 'sync', 'Protocol', 8, 60),
  t('SYNC-2', 'Change log table with per-device cursor', 'D', 'sync', 'Protocol', 8, 40, { depends_on: ['SYNC-1'] }),
  t('SYNC-3', 'Client sync queue with retry', 'K', 'sync', 'Client', 7, 110, { depends_on: ['SYNC-2'] }),
  t('SYNC-4', 'Conflict handling', 'K', 'sync', 'Client', 6, 90, { depends_on: ['SYNC-3'], waiting_on: ['Q-CONFLICT'] }),
  t('SYNC-5', 'Sync status indicator in the header', 'K', 'sync', 'Client', 6, 95, { labels: ['visual'] }),
  t('BILL-1', 'Plans and prices table', 'D', 'billing', 'Plans', 7, 40),
  t('BILL-2', 'Stripe checkout', 'K', 'billing', 'Checkout', 8, 100, { depends_on: ['BILL-1'] }),
  t('BILL-3', 'Free trial', 'K', 'billing', 'Plans', 7, 60, { depends_on: ['BILL-1'], waiting_on: ['Q-TRIAL'] }),
  t('BILL-4', 'VAT on invoices', 'D+', 'billing', 'Invoices', 6, 30, { depends_on: ['BILL-2'], waiting_on: ['Q-VAT'] }),
  t('BILL-5', 'Webhook signature check', 'D+', 'billing', 'Checkout', 9, 25, { depends_on: ['BILL-2'] }),
  t('UI-1', 'Habit card component', 'K', 'ui', 'Today', 7, 90, { labels: ['visual'] }),
  t('UI-2', 'Streak calendar', 'K', 'ui', 'History', 6, 100, { labels: ['visual'], depends_on: ['UI-1'] }),
  t('UI-3', 'Dark mode colours', 'K', 'ui', 'Theme', 5, 90, { labels: ['visual'] }),
  t('UI-4', 'Empty states on all screens', 'K', 'ui', 'Today', 3, 20, { batched: true }),
  t('UI-5', 'Fix typo in the onboarding text', 'K', 'ui', 'Onboarding', 2, 10, { batched: true }),
  t('UI-6', 'Accessible labels on icon buttons', 'K', 'ui', 'Today', 4, 25, { batched: true }),
  t('UI-7', 'Reminder notification settings screen', 'K', 'ui', 'Reminders', 6, 90),
];
cqChecked('add', '--file', tmp('tasks', { tasks, question }), '--approved');
// Two proposals from agents (status proposed, waiting for approval).
cqChecked('add', '--file', tmp('proposals', { tasks: [
  // The one task with `source`: where it came from (origin, printed in the track heading, never read).
  t('AUTH-7', 'Lock the account after 10 failed sign-ins', 'D', 'auth', 'Security', 7, 40, { source: 'review of AUTH-2, finding M1' }),
  t('SYNC-6', 'Compress the sync payloads', 'K', 'sync', 'Protocol', 5, 90),
] }));

// ---- 5. Move tasks through the statuses ----
const done = ['AUTH-1', 'AUTH-2', 'AUTH-6', 'SYNC-1', 'SYNC-2', 'BILL-1', 'UI-1', 'UI-3', 'SYNC-5'];
for (const id of done) {
  cq('set', id, 'running');
  cq('set', id, 'done', '--without-cost', '--result', `RESULT status=GREEN branch=queue/${id} commits=3 gates=green ownerQuestions=0`);
}
for (const id of ['AUTH-3', 'SYNC-3', 'BILL-2']) cq('set', id, 'running');
// The night session behind "Since you left" (AW-6): AUTH-3 and SYNC-3 merged while the owner was away.
for (const id of ['AUTH-3', 'SYNC-3'])
  cq('set', id, 'done', '--without-cost', '--result', `RESULT status=GREEN branch=queue/${id} commits=2 gates=green ownerQuestions=0`);
cq('set', 'AUTH-5', 'running');
cq('set', 'AUTH-5', 'review');
cq('pick', 'UI-7', '--by', 'Vegard');

// ---- 6. Cost, timestamps and findings for the finished tasks (normally measured from the transcripts) ----
const qFile = path.join(DEMO, 'scripts', '.queue', 'queue.json');
const q = JSON.parse(fs.readFileSync(qFile, 'utf8'));
const list = Array.isArray(q.tasks) ? q.tasks : Object.values(q.tasks);
const profile = { K: [2.6, 10e6, 60], D: [5.0, 25e6, 105], 'D+': [7.4, 36e6, 137], U: [1.8, 6.5e6, 42] };
const DAY = 864e5;
done.forEach((id, i) => {
  const o = list.find((x) => x.id === id);
  const [usd, tok, turns] = profile[o.class];
  const f = 0.75 + ((i * 37) % 50) / 100;
  const sum = Math.round(tok * f);
  o.cost = {
    usd: Math.round(usd * f * 100) / 100,
    tokens: { input: Math.round(sum * 0.002), output: Math.round(sum * 0.01), cache_read: Math.round(sum * 0.93), cache_written: Math.round(sum * 0.058), sum },
    turns: Math.round(turns * f),
    agents: [{ agent: `a${i}`, type: L.agentTypeFor(o.class), usd: Math.round(usd * f * 100) / 100, source: 'transcript' }],
    measured: new Date(Date.now() - (6 - (i % 6)) * DAY).toISOString(),
  };
  o.done = o.cost.measured;
  o.started = new Date(Date.parse(o.done) - (o.content_min + 25) * 60e3).toISOString();
  o.delivered = new Date(Date.parse(o.done) - 20 * 60e3).toISOString();
  if (o.class === 'D' || o.class === 'D+') o.findings = L.batchFindings([L.parseFindings('FINDINGS H=0 M=1 L=2 deferrable=1')]);
});
// Running tasks: started this morning.
for (const id of ['AUTH-3', 'SYNC-3', 'BILL-2']) list.find((x) => x.id === id).started = new Date(Date.now() - 50 * 60e3).toISOString();
fs.writeFileSync(qFile, JSON.stringify(q, null, 2));

// ---- 6a. The night session for "Since you left" (AW-6): the owner was last seen 9 hours ago ----
// AUTH-3 ran into a red quick gate, took one fix round and merged without the owner; SYNC-3 merged; BILL-2 is stuck
// on a merge conflict; Q-VAT was asked in the night. The seen mark (seen.json) is what the band counts from.
const ago = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
{
  const byId = (id) => list.find((x) => x.id === id);
  Object.assign(byId('AUTH-3'), { started: ago(8), delivered: ago(5.3), done: ago(5), resumed: [{ reason: 'fix', round: 1, at: ago(6.4) }] });
  Object.assign(byId('SYNC-3'), { started: ago(7.5), delivered: ago(3.2), done: ago(3) });
  byId('BILL-2').started = ago(4.5);
  byId('BILL-2').blocks = [{ code: 'merge-conflict', from: ago(2) }];
  // The other questions were asked before the owner left; only Q-VAT is new.
  for (const [qid, x] of Object.entries(q.question ?? {})) x.added_at = qid === 'Q-VAT' ? ago(4) : ago(48);
  fs.writeFileSync(qFile, JSON.stringify(q, null, 2));
  fs.writeFileSync(path.join(DEMO, 'scripts', '.queue', 'seen.json'), JSON.stringify({ at: ago(9), by: 'board', previous: null }, null, 2));
}

// ---- 6a2. added_at to match the backdated dates (J14 follow-up) ----
// `add` stamps added_at with the seed time, but the dates above are days back, so History read "Merged" before
// "Added" and the Added sort was upside down. Each task is now added a day or two before its first date; a task with
// no date yet was added 2 to 6 days ago, and the two agent proposals 30 hours ago (before the owner left, so the
// "Since you left" band stays as it was). An `approved` time follows ten minutes after added_at.
{
  const DATES = ['picked_at', 'started', 'delivered', 'done'];
  list.forEach((o, i) => {
    const first = Math.min(...DATES.map((f) => Date.parse(o[f] ?? '')).filter(Number.isFinite));
    const at = Number.isFinite(first)
      ? first - (24 + (i % 3) * 12) * 3_600_000
      : Date.parse(['AUTH-7', 'SYNC-6'].includes(o.id) ? ago(30) : ago(24 * (2 + (i % 5))));
    o.added_at = new Date(at).toISOString();
    if (typeof o.approved === 'string') o.approved = new Date(at + 10 * 60e3).toISOString();
  });
  fs.writeFileSync(qFile, JSON.stringify(q, null, 2));
}

// ---- 6b. Time log rows (normally written by hook-time.mjs when a subagent stops) ----
const rows = [];
rows.push(
  { time: ago(8.5), event: 'queue-start', command: 'fill' },
  { time: ago(6.5), event: 'gate', kind: 'quick', track: 'AUTH-3', ok: false, failed: ['npm test'] },
  { time: ago(6.4), event: 'fixRound', task: 'AUTH-3', reason: 'fix', round: 1 },
  // "Gates run twice" (CI-1): SYNC-3's quick gate waited 35 s for a slot; after the merges the base gate reused AUTH-3's
  // green run (the skip rule) and ran SYNC-3's gates again on the merge commit (48 s).
  { time: ago(3.6), event: 'gate', kind: 'quick', track: 'SYNC-3', ok: true, failed: [], duration_s: 52, wait_sec: 35 },
  { time: ago(5), event: 'baseGate', tip: 'a3c91e0', ok: true, skipped: 'the merge commit has the tree of the track tip, and ravenseat\'s own gate run was green on it', duration_s: null, made_red_by: null },
  { time: ago(3), event: 'baseGate', tip: 's3d4b17', ok: true, skipped: null, duration_s: 48, made_red_by: null },
  { time: ago(2), event: 'mergeConflict', task: 'BILL-2', files: 2 },
  { time: ago(1.5), event: 'push', task_count: 2, branch: 'main' },
  { time: ago(1), event: 'queue-idle', duration_s: 7.5 * 3600 },
  // Cumulative main-session cost readings: the one before the window is the start, so the night costs 14.35 USD.
  { time: ago(9.5), event: 'session', session_id: 'demo-night', orchestrator: true, usd: 4.1 },
  { time: ago(4), event: 'session', session_id: 'demo-night', orchestrator: true, usd: 11.8 },
  { time: ago(1), event: 'session', session_id: 'demo-night', orchestrator: true, usd: 18.45 },
);
const logRow = (agentId, type, track, time, tokens, turns, ctxEnd) =>
  rows.push({ time, wave: 'queue', track, event: 'done', agent_id: agentId, agent_type: type, cumulative: true,
    model: 'claude-opus-5-5', tokens, modelTurns: turns, toolCall: Math.round(turns * 1.3), cache_expiry: 0,
    context: { end: ctxEnd, max: ctxEnd } });
done.forEach((id, i) => {
  const o = list.find((x) => x.id === id);
  logRow(`a${i}`, L.agentTypeFor(o.class), id, o.delivered, o.cost.tokens, o.cost.turns, 120000 + ((i * 53) % 9) * 21000);
});
// Today's usage: the three running tracks so far.
['AUTH-3', 'SYNC-3', 'BILL-2'].forEach((id, i) => {
  const sum = 4e6 + i * 2.5e6;
  logRow(`r${i}`, i === 0 ? 'track-d' : 'track', id, new Date(Date.now() - (10 + i * 7) * 60e3).toISOString(),
    { input: sum * 0.002, output: sum * 0.01, cache_read: sum * 0.93, cache_written: sum * 0.058 }, 25 + i * 9, 90000 + i * 40000);
});
fs.writeFileSync(path.join(DEMO, 'scripts', '.queue', 'times.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

// ---- 7. Agent proposals ----
// Agent proposals stay proposed (add without --approved approves when no agent context is detected).
cq('set', 'AUTH-7', 'proposed');
cq('set', 'SYNC-6', 'proposed');

// ---- 8. Focus (board step B17): a done-with-rests feature step, the next feature, then a project ----
cq('focus', 'set', 'feature:ui/Theme', 'feature:ui/Today', 'project:billing', '--name', 'Today screen, then billing');

for (const f of fs.readdirSync(DEMO)) if (f.startsWith('.seed-')) fs.rmSync(path.join(DEMO, f));
console.log(cq('show'));
console.log(warnings.length ? `SEED WARNINGS (${warnings.length}):\n${warnings.join('\n')}` : 'seed: add printed no WARNING');
