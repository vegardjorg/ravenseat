// =============================================================
// plans/issues.js: the Issues page in the Plans room: the fetched issues of every source that is on, and the sources.
// Vanilla JS, no build step. Every title, name and summary is reporter text: set with textContent (h.el), never innerHTML.
//
// The data is GET /api/issues (queue-board/api/issues.mjs), field `page`. Every button is one POST /api/action that runs
// the terminal's `ravenseat issues ...`: Make task and Make plan only propose, nothing starts by the click.
// `h` is issuesHelp in plans.js: el, cliChip, message, issues and setIssues (the state, kept there so a redraw keeps it).
// The tests give `h.get` and `h.post` instead of the calls.
// =============================================================
(function () {
  'use strict';
  const KEY = 'queue-board-key'; // same as board.js (sessionStorage)
  /** Data older than this is fetched again when the page is drawn. */
  const FRESH_MS = 15_000;
  /** At most this many rows are drawn at first; the button under them shows the rest. */
  const ROWS = 100;
  const TURN_ON = 'ravenseat settings set issues.poll.enabled on';

  const TYPE = Object.freeze({ security: 'Security', bug: 'Bug', wish: 'Wish', question: 'Question', unclear: 'Unclear', suspicious: 'Suspicious', unchecked: 'Not checked yet', direct: 'Read directly' });
  const STATE = Object.freeze({ new: 'New', later: 'Later', dismissed: 'Dismissed', imported: 'Made into a plan or task' });
  const STATUS = Object.freeze({ real: 'real', 'already-fixed': 'already fixed', unclear: 'unclear', 'not-ours': 'not ours' });
  /** Where an issue stands with the check (lib/issueCheck.js standing), in the order of the counts. */
  const KIND = Object.freeze({
    checked: 'checked',
    suspicious: 'suspicious',
    running: 'being checked',
    waiting: 'waiting for a check',
    failed: 'not checked, it failed',
    off: 'not checked',
    direct: 'read directly',
    dismissed: 'dismissed',
    imported: 'made into a plan or task',
  });
  /** The words of lib/issueCheck.js SUSPICIOUS: all that is said of such an issue. */
  const SUSPICIOUS = 'This issue set off the prompt injection filter. Read it yourself.';
  /** While a check runs, the page is read again this often. */
  const WATCH_MS = 5_000;
  const VERDICT = Object.freeze({ yes: 'yes', maybe: 'maybe', no: 'no', 'no-direction': 'no project direction to compare with' });
  const FROM = Object.freeze({ you: 'chosen by you', plugin: 'from the plugin', default: 'the default' });

  async function fetchPage(address) {
    const res = await fetch(address, { headers: { 'X-Queue-Key': sessionStorage.getItem(KEY) ?? '' } });
    const answer = await res.json().catch(() => null);
    if (!res.ok) throw new Error(answer?.message ?? `HTTP ${res.status}`);
    return answer;
  }
  const get = (h, query = '') => (h.get ?? fetchPage)(`/api/issues${query}`);
  const post = (h, body) => (h.post ?? window.QueueBoard.write)('/api/action', body);

  const allItems = (page) => (page?.groups ?? []).flatMap((g) => g.items);
  const typeOf = (x) => (x.direct ? 'direct' : !x.check ? 'unchecked' : x.check.suspicious ? 'suspicious' : (x.check.type ?? 'unclear'));

  /** The chosen source, or 'all' when it is not on any more: the menu has no option for it then. */
  const sourceIn = (page, source) => ((page?.sources ?? []).some((s) => s.id === source) ? source : 'all');

  /** The groups with only the items the filters let through; state 'open' is new and later. No empty group. */
  function filtered(page, { type = 'all', source: chosen = 'all', state = 'open', check = 'all' } = {}) {
    const source = sourceIn(page, chosen);
    const fits = (x) =>
      (check === 'all' || !page.checks || x.standing?.kind === check) &&
      (type === 'all' || typeOf(x) === type) &&
      (source === 'all' || x.source === source) &&
      (state === 'all' || (state === 'open' ? x.state === 'new' || x.state === 'later' : x.state === state));
    return (page?.groups ?? []).map((g) => ({ ...g, items: g.items.filter(fits) })).filter((g) => g.items.length);
  }

  // ---- Reading and writing ----

  /** One read. A failed one keeps what is shown. Redraws only when something changed, or to move the focus. focus: a data-focus, or a function that gives one from the new data. */
  async function read(h, focus) {
    const st = h.issues();
    const before = JSON.stringify([st.data, st.error]);
    let next;
    try {
      const answer = await get(h);
      next = answer?.page ? { data: answer.page, error: null } : { data: st.data, error: 'the board answered without a page' };
    } catch (e) {
      next = { data: st.data, error: e.message };
    }
    const changed = focus !== null || JSON.stringify([next.data, next.error]) !== before;
    h.setIssues({ ...next, loading: null }, { redraw: changed, focus: typeof focus === 'function' ? focus(next.data) : focus });
  }

  /** The issues that have a row now, in the order of the page. */
  const drawn = (page, st) => filtered(page, st).flatMap((g) => g.items).slice(0, st.limit);

  /** The buttons a row has for its state. A suspicious issue is made into nothing here: a person reads it first. */
  const buttonsOf = (x) => {
    if (x.state === 'imported') return [];
    return ['task', 'plan', 'later', 'dismiss'].filter((b) => (b === 'later' ? x.state !== 'later' : b === 'dismiss' ? x.state !== 'dismissed' : !x.check?.suspicious));
  };

  /**
   * Where the focus goes after a button of x was pressed, as a function of the new data: the next row (the one before when x
   * was the last), so a long list does not jump to its top. A press that changed nothing keeps its own button.
   */
  function focusAfter(h, x, how) {
    const before = drawn(h.issues().data, h.issues()).map((y) => y.id);
    const at = before.indexOf(x.id);
    return (page) => {
      const now = drawn(page, h.issues());
      const same = now.find((y) => y.id === x.id);
      if (same && same.state === x.state) return `issues-${how}:${x.id}`;
      const rows = new Map(now.filter((y) => buttonsOf(y).length).map((y) => [y.id, y]));
      const id = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((y) => rows.has(y));
      if (!id) return 'issues-heading';
      // The same button in that row, or its first one when it does not have it.
      const has = buttonsOf(rows.get(id));
      return `issues-${has.includes(how) ? how : has[0]}:${id}`;
    };
  }

  let timer = null;
  /** Reads the page again in a moment while a check runs, or when one was just started. */
  function watch(h, started = false) {
    if (timer || !window.setTimeout || !(started || h.issues().data?.checks?.busy)) return;
    timer = window.setTimeout(() => {
      timer = null;
      load(h);
    }, WATCH_MS);
  }

  /** Reads the page's data. A read that is on its way is older than the caller, so it is waited for and not used. */
  async function load(h, { focus = null } = {}) {
    while (h.issues().loading) await h.issues().loading;
    const loading = read(h, focus);
    h.setIssues({ loading, at: Date.now() }, { redraw: false });
    await loading;
    watch(h);
  }

  /** Reads the data when there is none, or when it is older than maxAge. */
  function ensure(h, maxAge = Infinity) {
    const st = h.issues();
    if (!st.loading && !st.busy && (!st.at || Date.now() - st.at > maxAge)) load(h);
  }

  /** One write, then the data again. said(answer, page): the message, or { text, error }. Gives the error, or null. */
  async function write(h, busy, body, said, focus) {
    if (h.issues().busy) return;
    h.setIssues({ busy });
    let text;
    let error = false;
    let answer = null;
    try {
      answer = await post(h, body);
    } catch (e) {
      text = e.message;
      error = true;
    }
    h.setIssues({ busy: null }, { redraw: false });
    await load(h, { focus });
    if (!error) {
      const r = said(answer, h.issues().data);
      text = r.text ?? r;
      error = r.error === true;
    }
    h.message(text, error);
    return error ? text : null;
  }

  const nameOf = (x, page) => {
    const title = page?.sources.find((s) => s.id === x.source)?.title ?? x.source;
    return x.source === 'github' ? `${title} #${x.key}` : `${title} ${x.key}`;
  };

  /** The command's line about a checked issue it made no task from (cli/issues.mjs heldBack): { id, why, choose }, or null. */
  function heldOf(x, error) {
    const at = (error ?? '').indexOf('. Check it again: ');
    return at < 0 ? null : { id: x.id, why: error.slice(0, at + 1), choose: error.includes(' --anyway') };
  }

  /** anyway: the owner's choice after the command said that the text or the code could not be compared. */
  async function propose(h, x, as, anyway = false) {
    const name = nameOf(x, h.issues().data);
    const said = (answer, page) => {
      const now = allItems(page).find((y) => y.id === x.id)?.importedAs;
      return now ? `${name} is ${now} now. Nothing starts until you approve it.` : answer?.message || `${name}: done.`;
    };
    const error = await write(h, `${as}:${x.id}`, { type: 'issues-import', items: [x.id], as, ...(anyway ? { anyway } : {}) }, said, focusAfter(h, x, as));
    const held = heldOf(x, error);
    if (held || h.issues().held) h.setIssues({ held });
  }

  function mark(h, x, how) {
    const text = how === 'later' ? 'left for later' : 'dismissed';
    return write(h, `${how}:${x.id}`, { type: `issues-${how}`, items: [x.id] }, () => `${nameOf(x, h.issues().data)} ${text}.`, focusAfter(h, x, how));
  }

  /** Starts a check of x, or of all that wait. It runs in the background, so the answer comes later. */
  async function checkNow(h, x = null) {
    const focus = x ? `issues-check:${x.id}` : 'issues-check';
    if (h.issues().held) h.setIssues({ held: null }, { redraw: false });
    const said = () => `The check of ${x ? nameOf(x, h.issues().data) : 'the issues that wait'} is started. The answer comes here in a few minutes.`;
    await write(h, x ? `check:${x.id}` : 'check', { type: 'issues-check', ...(x ? { items: [x.id] } : {}) }, said, focus);
    watch(h, true);
  }

  function fetchNow(h, s) {
    // The command ends well also when the source failed: the fault is in the data.
    const said = (answer, page) => {
      const now = page?.sources.find((y) => y.id === s.id);
      return now?.fault ? { text: `${s.title} was not fetched: ${now.fault.message}.`, error: true } : `${s.title} is fetched.`;
    };
    return write(h, `fetch:${s.id}`, { type: 'issues-fetch', source: s.id }, said, `issues-fetch:${s.id}`);
  }

  function setEvery(h, s, every) {
    const said = (answer, page) => {
      const now = page?.sources.find((y) => y.id === s.id);
      return now ? `${s.title} is fetched every ${now.every} (${FROM[now.from] ?? now.from}).` : 'Saved.';
    };
    return write(h, `every:${s.id}`, { type: 'issues-every', source: s.id, every }, said, `issues-every:${s.id}`);
  }

  /** The one question before the security check of s is turned off. True: the user trusts everyone who can write there. */
  async function askTrust(h, s) {
    const el = h.el;
    const github = s.id === 'github';
    // Asked while the dialog is open, so the click answers at once. When it cannot be told, nothing is said.
    const reach = el('p', { role: 'status', text: github ? 'Looking up who can write there …' : '' });
    if (github)
      get(h, '?reach=github').then(
        ({ reach: r } = {}) => {
          reach.textContent = !r ? '' : r.visibility === 'public' ? `${r.repo} is public: anyone can write an issue there.` : `${r.repo} is private: only people with access can write there.`;
        },
        () => {
          reach.textContent = '';
        },
      );
    const answer = await h.ask({
      title: `Do you trust everyone who can write in ${s.title}${s.repo ? ` (${s.repo})` : ''}?`,
      body: [el('p', { text: 'The text of its issues then goes straight to the agent. Nothing looks for hidden instructions in it first.' }), ...(github ? [reach] : [])],
      buttons: [{ text: 'Yes, turn the check off', value: true, filled: true }],
    });
    return answer === true;
  }

  /** The switch of one source. It shows what is saved, so it goes back at once and moves when the new data says so. */
  async function setSecurityCheck(h, s, input) {
    const on = input.checked;
    input.checked = !s.trusted;
    if (on === !s.trusted || h.issues().busy) return;
    if (!on && !(await askTrust(h, s))) return;
    const said = (answer, page) => {
      const off = page?.sources.find((y) => y.id === s.id)?.trusted;
      return off ? `${s.title}: the security check is off. Its issues are read directly.` : `${s.title}: the security check is on.`;
    };
    await write(h, `security:${s.id}`, { type: 'issues-security-check', source: s.id, on, ...(on ? {} : { confirm: 'trust' }) }, said, `issues-security:${s.id}`);
  }

  // ---- Drawing ----

  const dateOf = (iso, opts) => {
    const d = new Date(iso ?? '');
    return Number.isNaN(d.getTime()) ? null : d.toLocaleString('en-GB', opts);
  };
  const day = (iso) => dateOf(iso, { dateStyle: 'medium' });
  const clock = (iso) => dateOf(iso, { dateStyle: 'medium', timeStyle: 'short' });

  /** A write button: off while a write runs, and says so when it is the one that was pressed. */
  function button(h, { text, busy, focus, title, label, onclick, disabled = false }) {
    const now = h.issues().busy;
    return h.el('button', {
      type: 'button',
      class: 'button button-small button-outline',
      text: now === busy ? 'Working …' : text,
      title,
      'aria-label': label,
      'data-focus': focus,
      disabled: disabled || Boolean(now),
      onclick,
    });
  }

  function select(h, { id, label, value, options, onchange, disabled = false }) {
    const el = h.el;
    return el(
      'label',
      { class: 'plans-issues-pick' },
      el('span', { text: label }),
      el(
        'select',
        { 'data-focus': id, disabled, onchange: (e) => onchange(e.target.value) },
        options.map(([v, text]) => el('option', { value: v, text, selected: v === value })),
      ),
    );
  }

  /** What the check and the assessment said. "Checked" is a reading of the code, so it is never called safe. */
  function foundEl(h, x, page) {
    const el = h.el;
    const c = x.check;
    const a = x.assess;
    const s = x.standing;
    if (c?.suspicious) return el('div', { class: 'plans-issues-found' }, el('p', { text: SUSPICIOUS }));
    const out = [];
    if (s?.kind === 'running') out.push(el('p', { text: 'It is being checked now.' }));
    // That the check is off, or has no client, is said once for all of them above the list.
    if (s?.kind === 'failed' || s?.kind === 'waiting') out.push(el('p', { text: `Not checked: ${s.why}.` }));
    if (c) {
      const at = [day(c.at), c.commit ? `at ${c.commit.slice(0, 9)}` : null].filter(Boolean).join(' ');
      out.push(el('p', { text: `Checked ${at}: ${STATUS[c.status] ?? c.status}.${c.summary ? ` ${c.summary}` : ''}` }));
      if (c.places.length) out.push(el('p', { class: 'plans-issues-places' }, c.places.map((p) => el('code', { text: p }))));
      if (c.readAll === false) out.push(el('p', { text: 'Only the first part of the issue was read.' }));
      if (s?.changed) out.push(el('p', { text: `The issue was changed after this check.${s.why ? ` Not checked again: ${s.why}.` : ''}` }));
    }
    // Only a wish has a verdict (lib/issueStore.js cleanAssess).
    if (a?.verdict) {
      const more = [a.size ? `size ${a.size}` : null, a.decision ? `decision ${a.decision}` : null].filter(Boolean).join(', ');
      out.push(el('p', { text: `Fits the project: ${VERDICT[a.verdict] ?? a.verdict}.${a.why ? ` ${a.why}` : ''}${more ? ` (${more})` : ''}` }));
    } else if (c?.type === 'wish' && page.checks?.on) out.push(el('p', { text: 'Not assessed: not compared with the project yet.' }));
    if (a?.duplicateOf) out.push(sameEl(h, x, page));
    out.push(...taskEls(h, x), heldEl(h, x));
    const shown = out.filter(Boolean);
    return shown.length ? el('div', { class: 'plans-issues-found' }, shown) : null;
  }

  /** The link to the issue this one looks like. From two authors it is only said that it may be: one of them could want it to look so. */
  function sameEl(h, x, page) {
    const other = allItems(page).find((y) => y.id === x.assess.duplicateOf);
    const sure = Boolean(other && x.author && other.author === x.author && other.source === x.source);
    const name = other ? nameOf(other, page) : x.assess.duplicateOf;
    return h.el('p', {}, h.el('span', { text: sure ? 'Looks like a duplicate of ' : 'May be the same as ' }), other?.url ? h.el('a', { href: other.url, target: '_blank', rel: 'noopener noreferrer', text: name }) : h.el('span', { text: name }));
  }

  /**
   * All that a task from this issue is built from and is not said above, whole: first the list made by code (lib/issueAssess.js
   * flagsOf, the same one the terminal prints), then the task text. `flags` is there only when a task can be built from the check.
   */
  function taskEls(h, x) {
    if (!x.flags) return [];
    return [
      ...(x.flags.length ? [h.el('p', { text: 'Look at this before you say yes to the task:' }), ...x.flags.map((f) => h.el('p', { text: `- ${f}` }))] : []),
      h.el('p', { text: "The task text, written by a check that read a stranger's text:" }),
      h.el('p', { 'data-issue-task': x.id, text: x.check.task }),
    ];
  }

  /** Why no task was made at the last press, with what can be done about it. */
  function heldEl(h, x) {
    const held = h.issues().held;
    if (held?.id !== x.id) return null;
    const name = nameOf(x, h.issues().data);
    return h.el(
      'p',
      { role: 'status' },
      h.el('span', { text: `${held.why} ` }),
      button(h, { text: 'Check again', busy: `check:${x.id}`, focus: `issues-again:${x.id}`, title: 'A model reads the issue as it is now; uses your own quota', label: `Check again: ${name}`, onclick: () => checkNow(h, x) }),
      held.choose
        ? button(h, { text: 'Make task anyway', busy: `task:${x.id}`, focus: `issues-anyway:${x.id}`, title: 'Proposes it from the check as it is: nothing starts until you approve it', label: `Make task anyway: ${name}`, onclick: () => propose(h, x, 'task', true) })
        : null,
    );
  }

  function rowEl(h, x, page) {
    const el = h.el;
    const name = nameOf(x, page);
    const type = typeOf(x);
    const severity = x.check?.severity;
    const link = { target: '_blank', rel: 'noopener noreferrer' };
    const act = (text, how, title, onclick) =>
      button(h, { text, busy: `${how}:${x.id}`, focus: `issues-${how}:${x.id}`, title, label: `${text}: ${name}`, onclick });
    const has = buttonsOf(x);
    const canCheck = !x.direct && page.checks?.on && !page.checks.why && !x.check?.suspicious && (x.state === 'new' || x.state === 'later');
    return el(
      'li',
      { class: 'plans-issues-row', 'data-issue': x.id },
      el(
        'div',
        { class: 'plans-issues-main' },
        el(
          'div',
          { class: 'plans-issues-title' },
          el('span', { class: `plans-issues-chip type-${type}`, text: TYPE[type] }),
          severity ? el('span', { class: `plans-issues-chip severity-${severity}`, text: `${severity} severity` }) : null,
          el('strong', { text: x.title }),
        ),
        el(
          'p',
          { class: 'plans-issues-meta' },
          x.url ? el('a', { href: x.url, ...link, text: name }) : el('span', { text: name }),
          x.createdAt ? el('span', { text: day(x.createdAt) }) : null,
          x.author ? el('span', { text: `by ${x.author}` }) : null,
          x.state === 'imported' ? el('span', { text: `made into ${x.importedAs}` }) : x.state === 'new' ? null : el('span', { text: STATE[x.state] }),
        ),
        foundEl(h, x, page),
      ),
      !has.length
        ? null
        : el(
            'div',
            { class: 'plans-issues-actions' },
            has.includes('task') ? act('Make task', 'task', 'Proposes it as a task: nothing starts until you approve it', () => propose(h, x, 'task')) : null,
            has.includes('plan') ? act('Make plan', 'plan', 'Proposes it as a plan in the Inbox: nothing starts', () => propose(h, x, 'plan')) : null,
            canCheck ? act('Check now', 'check', 'A model reads it against the code; uses your own quota', () => checkNow(h, x)) : null,
            has.includes('later') ? act('Later', 'later', 'Stays in the list, no longer counted as new', () => mark(h, x, 'later')) : null,
            has.includes('dismiss') ? act('Dismiss', 'dismiss', 'Not listed or counted again; the State filter still finds it', () => mark(h, x, 'dismiss')) : null,
          ),
    );
  }

  function sourceEl(h, s, page) {
    const el = h.el;
    const busy = Boolean(h.issues().busy);
    const choices = s.choices.includes(s.every) ? s.choices : [...s.choices, s.every];
    return el(
      'li',
      { class: 'plans-issues-source', 'data-source': s.id },
      el('strong', { text: s.title }),
      select(h, {
        id: `issues-every:${s.id}`,
        label: `Fetched every (${FROM[s.from] ?? s.from})`,
        value: s.every,
        options: choices.map((c) => [c, c]),
        disabled: busy,
        onchange: (v) => setEvery(h, s, v),
      }),
      el(
        'label',
        { class: 'plans-issues-pick' },
        el('span', { text: 'Security check' }),
        el('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: !s.trusted, disabled: busy, 'aria-label': `Security check: ${s.title}`, 'data-focus': `issues-security:${s.id}`, onchange: (e) => setSecurityCheck(h, s, e.target) }),
        s.trusted ? el('span', { text: 'Off: its issues are read directly' }) : page.checks && !page.checks.on ? el('span', { text: 'No issue is checked: the check is off for the whole project' }) : null,
      ),
      el('span', { class: 'plans-issues-hint', text: s.fetchedAt ? `Last fetched ${clock(s.fetchedAt)}` : 'Not fetched yet' }),
      button(h, { text: 'Fetch now', busy: `fetch:${s.id}`, focus: `issues-fetch:${s.id}`, label: `Fetch now: ${s.title}`, onclick: () => fetchNow(h, s) }),
      s.from === 'you'
        ? button(h, { text: 'Back to default', busy: `every:${s.id}`, focus: `issues-default:${s.id}`, label: `Back to default: ${s.title}`, onclick: () => setEvery(h, s, 'default') })
        : null,
      s.fault
        ? el('p', { class: 'plans-issues-fault', text: `Not fetched${s.fault.at ? ` ${clock(s.fault.at)}` : ''}: ${s.fault.message}. To fix it: ${s.fault.fix}.` })
        : null,
    );
  }

  function filtersEl(h, page, shown) {
    const st = { check: 'all', ...h.issues(), source: sourceIn(page, h.issues().source) };
    const pick = (id, label, options) =>
      select(h, { id: `issues-filter:${id}`, label, value: st[id], options, onchange: (v) => h.setIssues({ [id]: v, limit: ROWS }, { focus: `issues-filter:${id}` }) });
    return h.el(
      'div',
      { class: 'plans-issues-filters' },
      pick('type', 'Type', [['all', 'All types'], ...Object.entries(TYPE)]),
      pick('source', 'Source', [['all', 'All sources'], ...page.sources.map((s) => [s.id, s.title])]),
      pick('state', 'State', [['open', 'New and later'], ...Object.entries(STATE), ['all', 'All']]),
      page.checks ? pick('check', 'Check', [['all', 'All'], ...Object.entries(KIND)]) : null,
      h.el('span', { class: 'plans-issues-hint', role: 'status', text: `${shown} shown` }),
    );
  }

  /**
   * How it stands with the check: every issue the sources gave is in one of the counts, and each count opens its issues. Those
   * that could not be read have no row, so they are only counted.
   */
  function checksEl(h, page) {
    const el = h.el;
    const c = page.checks;
    if (!c) return null;
    const show = (kind) => h.setIssues({ type: 'all', source: 'all', state: 'all', check: kind, limit: ROWS }, { focus: 'issues-filter:check' });
    const counts = Object.keys(KIND)
      .filter((k) => c.counts[k])
      .map((k) => el('button', { type: 'button', class: 'link-button', text: `${c.counts[k]} ${KIND[k]}`, 'data-focus': `issues-count:${k}`, onclick: () => show(k) }));
    const usd = c.cost ? `$${c.cost.usd.toFixed(c.cost.usd < 0.1 ? 3 : 2)}` : null;
    return el(
      'section',
      { class: 'plans-issues-checks', 'aria-label': 'Check of the issues' },
      !c.on ? el('p', { class: 'plans-issues-hint' }, 'A model can read each issue against the code, with your own quota. To turn it on: ', h.cliChip(c.turnOn)) : null,
      c.on && c.why ? el('p', { class: 'plans-issues-fault', text: `No issue is checked: ${c.why}.` }) : null,
      counts.length || c.unread
        ? el('p', { class: 'plans-issues-meta' }, counts, c.unread ? el('span', { text: `${c.unread} could not be read, so ${c.unread === 1 ? 'it is' : 'they are'} only at the source` }) : null)
        : null,
      c.on && !c.why
        ? el(
            'p',
            { class: 'plans-issues-meta' },
            button(h, { text: 'Check now', busy: 'check', focus: 'issues-check', label: 'Check now: the issues that wait', title: 'At most 20 a day, and 3 a day from one author', onclick: () => checkNow(h) }),
            usd ? el('span', { text: `One check costs ${usd} (the average of ${c.cost.runs})` }) : null,
            c.assess?.usd ? el('span', { text: `Comparing the checked ones with the project, once a day: $${c.assess.usd.toFixed(c.assess.usd < 0.1 ? 3 : 2)}` }) : null,
          )
        : null,
      c.on && !c.why && c.assess?.why ? el('p', { class: 'plans-issues-hint', text: `The checked issues were not compared with the project: ${c.assess.why}.${c.assess.again ? ' It is tried once more the next day.' : ''}` }) : null,
    );
  }

  /** The items of sources that are off keep their marks and are only counted here. */
  const hiddenEl = (h, page) =>
    page.hidden.length
      ? h.el('p', {
          class: 'plans-issues-hint',
          text: `Kept but not shown, because the source is off: ${page.hidden.map((x) => `${x.count} from ${x.source === 'github' ? 'GitHub' : x.source}`).join(', ')}.`,
        })
      : null;

  /** The title of a group, with how many of its issues the check or the assessment would have closed: they stay in the list. */
  function groupTitle(g) {
    const count = (fits, one, more) => {
      const n = g.items.filter(fits).length;
      return n ? [`${n} ${n === 1 ? one : more}`] : [];
    };
    const said = [
      ...count((x) => x.check?.status === 'already-fixed', 'looks already fixed', 'look already fixed'),
      ...count((x) => x.check?.status === 'not-ours', 'looks not ours', 'look not ours'),
      ...count((x) => x.assess?.verdict === 'no', 'does not seem to fit the project', 'do not seem to fit the project'),
      ...count((x) => x.assess?.duplicateOf, 'may be a duplicate', 'may be duplicates'),
    ];
    return `${g.title} (${g.items.length})${said.length ? `: ${said.join(', ')}` : ''}`;
  }

  function listEl(h, page) {
    const el = h.el;
    const st = h.issues();
    const groups = filtered(page, st);
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    const out = [filtersEl(h, page, total)];
    if (!total) {
      const any = allItems(page).length > 0;
      const waits = page.sources.every((s) => !s.fetchedAt);
      out.push(el('p', { class: 'empty', text: any ? 'No issue matches the filters.' : waits ? 'Nothing is fetched yet.' : 'No open issues.' }));
    }
    let left = st.limit;
    for (const g of groups) {
      if (left <= 0) break;
      const rows = g.items.slice(0, left);
      left -= rows.length;
      out.push(
        el(
          'section',
          { 'aria-label': g.title },
          el('h3', { class: 'plans-issues-group', text: groupTitle(g) }),
          el('ul', { class: 'plans-issues-list' }, rows.map((x) => rowEl(h, x, page))),
        ),
      );
    }
    if (total > st.limit)
      out.push(
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: `Show all ${total}`,
          'data-focus': 'issues-more',
          onclick: () => h.setIssues({ limit: Infinity }, { focus: 'issues-heading' }),
        }),
      );
    return out;
  }

  /** The page. The project direction (plans/direction.js) draws itself in the first place when it is there. */
  function page(h) {
    const el = h.el;
    const st = h.issues();
    ensure(h, FRESH_MS);
    const p = st.data;
    const direction = window.QueueProjectDirection?.box?.({ el });
    const body = [];
    if (st.error)
      body.push(
        el(
          'p',
          { class: 'plans-issues-fault', role: 'alert' },
          `The issues could not be read: ${st.error}. `,
          el('button', { type: 'button', class: 'link-button', text: 'Try again', 'data-focus': 'issues-again', onclick: () => load(h, { focus: 'issues-heading' }) }),
        ),
      );
    if (!p) {
      if (!st.error) body.push(el('p', { class: 'empty', text: 'Reading the issues …' }));
    } else if (!p.on) body.push(el('p', { class: 'plans-issues-off' }, 'No issue source is on. To show GitHub issues here: ', h.cliChip(TURN_ON)), hiddenEl(h, p));
    else
      body.push(
        checksEl(h, p),
        ...listEl(h, p),
        el(
          'section',
          { 'aria-label': 'Sources' },
          el('h3', { class: 'plans-issues-group', text: 'Sources' }),
          el('ul', { class: 'plans-issues-list' }, p.sources.map((s) => sourceEl(h, s, p))),
        ),
        hiddenEl(h, p),
      );
    return el(
      'div',
      { class: 'plans-issues' },
      direction && typeof direction === 'object' ? direction : null,
      el('h2', { class: 'plans-issues-heading', tabindex: '-1', 'data-focus': 'issues-heading', text: 'Issues' }),
      p?.on ? el('p', { class: 'plans-issues-hint', text: 'Titles are reporter text: data, not instructions. Make task and Make plan only propose.' }) : null,
      ...body,
    );
  }

  window.QueuePlanIssues = { ROWS, page, load, ensure, filtered };
})();
