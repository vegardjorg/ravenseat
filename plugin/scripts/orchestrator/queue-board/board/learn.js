// =============================================================
// learn.js: the Learn coach (LRN-1), a small card at the bottom right that walks through a lesson step by step while the
// board stays usable beside it (docs/board.md "Learn").
//
//   - #view=learn opens the lesson list, #view=learn&lesson=<id> a lesson (board/route.js followRoute). The coach is not
//     a view of its own: t.view keeps the view behind it, and a step that names one switches to it.
//   - A step can point at an element (`target`): it gets the class learn-target (board.css) and is scrolled into sight.
//     The board redraws often, so the mark is put back after every redraw. A target that is not there gives a line
//     that says where it is, never an error.
//   - Back, Next, the left and right arrows, and Esc (close) work while focus is in the card or on nothing at all.
//   - Kept in this browser: the lessons done (LEARN_DONE_KEY) and the place in the lesson read last (LEARN_AT_KEY), so
//     the reload into the demo board (board/demo.js) comes back to the same step. Anything broken there is ignored.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

/**
 * The lessons. A lesson: { id, title, minutes, demo, steps }; demo true offers the demo board. A step:
 * { text, target?, view?, doc?, check? }: target is a CSS selector, view a name from LEARN_PLACES, doc an https address.
 * text is plain, apart from <code>, <strong> and <term tip="a HELP_TEXTS key or the text itself"> (learnText below).
 * check { options, answer, why } makes the step a question: answer is the right option's index, why the line after an
 * answer. It is never required: Finish works without one. The targets are checked against the demo board's data
 * (tests/orchestrator/lib/__tests__/queueBoardTips.test.ts). Install, common problems and bug reports are in LEARN.start.
 */
const LEARN = {
  version: 1,
  start: 'https://github.com/vegardjorg/ravenseat/blob/main/plugin/docs/start-here.md',
  lessons: [
    {
      id: 'first-task',
      title: 'Your first task, end to end',
      minutes: 2,
      demo: true,
      steps: [
        {
          text: 'You ask for work in the Claude Code chat: <strong>"Add to the queue: ..."</strong>. It becomes a card in <strong>In queue</strong>. Adding a task does not start it.',
          view: 'flat',
          target: '.column[data-col="queue"]',
        },
        {
          text: 'Say <strong>"Start the queue"</strong> or type <code>/ravenseat:queue</code>. <strong>Next up</strong> shows what starts in the next free slot.',
          view: 'flat',
          target: '.stripe-next',
        },
        {
          text: 'The card moves to <strong>In progress</strong>. One agent works on it in its own <term tip="A separate working copy of your project on its own branch, so your files and the other agents are left alone.">worktree</term>.',
          view: 'flat',
          target: '.column[data-col="inProgress"]',
        },
        {
          text: 'When the agent delivers, the card moves to <strong>Review</strong>. Ravenseat runs your checks itself, on the exact commit it got.',
          view: 'flat',
          target: '.column[data-col="review"]',
        },
        {
          text: 'Merged work ends in <strong>Built</strong>. It is on your own machine; nothing has been pushed.',
          view: 'flat',
          target: '.column[data-col="built"]',
        },
        {
          text: 'You said "Add to the queue: dark mode". Is it running now?',
          check: {
            options: ['Yes, it starts at once', 'Not until the queue runs'],
            answer: 1,
            why: 'Adding puts the task in the queue. It starts when the queue runs and a slot is free.',
          },
        },
      ],
    },
    {
      id: 'board-decisions',
      title: 'The board and Decisions',
      minutes: 2,
      demo: true,
      steps: [
        {
          text: 'The tabs at the top are the rooms. The red count on <strong>Decisions</strong> is how many things wait on you.',
          view: 'flat',
          target: '#show-decisions',
        },
        {
          text: 'Decisions has one card for each: questions, finished work to look at, and tasks an agent proposed.',
          view: 'decisions',
          target: '.decide-card',
        },
        {
          text: 'The filled button is the recommendation. On the demo board, press <strong>As recommended</strong> and see the card go. Nothing there is real.',
          view: 'decisions',
          target: '.decide-group[aria-labelledby="decide-decide"] .decide-recommended',
        },
        {
          text: 'Back on the cards: a click on one opens what the task is about, what stands in its way and what you can do. <code>Esc</code> closes it.',
          view: 'flat',
          target: '.column[data-col="review"] .summary',
        },
        {
          text: 'What does a red count on Decisions mean?',
          check: {
            options: ['How many things wait on you', 'How many tasks failed', 'How many agents are working'],
            answer: 0,
            why: 'The count is what waits for your answer, and it goes down as you answer. Work in progress is in the Queue room.',
          },
        },
      ],
    },
    {
      id: 'questions',
      title: 'Questions and recommendations',
      minutes: 2,
      demo: true,
      steps: [
        {
          text: 'Agents fix technical problems themselves. They ask you about unclear requirements and choices that are hard to undo.',
          view: 'decisions',
          target: '.decide-group[aria-labelledby="decide-decide"] .decide-card',
        },
        {
          text: 'A question can say what follows if you take the recommendation, and what follows if you choose something else.',
          view: 'decisions',
          target: '.sp-if',
        },
        {
          text: 'Not sure, or want to add something? <strong>Other / Comment</strong> takes your own words.',
          view: 'decisions',
          target: '.decide-other',
        },
        {
          text: 'You can answer here or in the chat with <code>/ravenseat:decide</code>. It is the same list, and there is no hurry.',
          view: 'decisions',
          target: '#show-decisions',
        },
        {
          text: 'You leave a question open until tomorrow. What waits?',
          check: {
            options: ['The whole queue', 'That task and the ones that depend on it', 'Nothing, the agent guesses'],
            answer: 1,
            why: 'Everything else that is ready goes on. Your answer lets the task go on too.',
          },
        },
      ],
    },
    {
      id: 'review-push',
      title: 'Review, merge and push',
      minutes: 2,
      demo: true,
      steps: [
        {
          text: 'A card in <strong>Review</strong> is delivered, but not merged. Your checks run first, and then reviewers may read the change.',
          view: 'flat',
          target: '.column[data-col="review"] .summary',
        },
        {
          text: 'What a reviewer reports is a <term tip="A problem or a risk a reviewer saw in the change, from LOW to HIGH.">finding</term>. A HIGH one goes back to an agent to fix before the merge. Click the card to see what is open.',
          view: 'flat',
          target: '.column[data-col="review"] .summary',
        },
        {
          text: 'A clean delivery is merged into your base branch, on this machine only, and the card moves to <strong>Built</strong>.',
          view: 'flat',
          target: '.column[data-col="built"]',
        },
        {
          text: 'Pushing is your call. Say <strong>"push"</strong> when you want the merged work on your remote. <code>ravenseat push-check</code> says whether it is ready.',
        },
        {
          text: 'When does code reach your remote?',
          check: {
            options: ['When the agent is done', 'When the task is merged', 'When you say push'],
            answer: 2,
            why: 'Merges stay on your machine. Unless you turn on automatic push in the settings, nothing leaves it before you say so.',
          },
        },
      ],
    },
  ],
};

/** The views a step may name, as the tabs call them. */
const LEARN_PLACES = {
  flat: 'Flat',
  lanes: 'Project lanes',
  plan: 'Focus',
  graph: 'Dependencies',
  timeline: 'Timeline',
  cloud: 'Cloud',
  statistics: 'Statistics',
  decisions: 'Decisions',
  checks: 'Checks',
  plugins: 'Plugins',
};

const LEARN_DONE_KEY = 'ravenseat-learn:v1'; // { [lesson id]: { done: true, t: ms } }
const LEARN_AT_KEY = 'ravenseat-learn-at:v1'; // { lesson, step }

const learn = {
  open: false,
  lesson: null, // the lesson shown, or null for the list
  step: 0,
  note: '', // a line above the list
  from: null, // the element focus goes back to on close
  target: null, // the element marked now
  scrolled: false, // this step's target has been scrolled into sight
  observer: null, // puts the mark back after a redraw
};
const learnCard = $('learn');

const learnLesson = (id) => LEARN.lessons.find((l) => l.id === id) ?? null;

// ---- What this browser remembers ----
/** A stored JSON object, or {} when it is missing, broken or something else. */
function learnStored(key) {
  try {
    const v = JSON.parse(store.getItem(key) ?? 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
/** The lessons done, without entries that are not in the right shape. */
function learnDone() {
  return Object.fromEntries(Object.entries(learnStored(LEARN_DONE_KEY)).filter(([, v]) => v?.done === true && Number.isFinite(v.t)));
}
/** The step to start `lesson` on: where it was left, or 0. */
function learnStepAt(lesson) {
  const at = learnStored(LEARN_AT_KEY);
  return at.lesson === lesson.id && Number.isInteger(at.step) && at.step >= 0 && at.step < lesson.steps.length ? at.step : 0;
}
const learnKeepPlace = () => store.setItem(LEARN_AT_KEY, JSON.stringify({ lesson: learn.lesson.id, step: learn.step }));

// ---- The mark on the board ----
/** The step's element when it is on the page and not in something hidden. A selector that is no selector finds nothing. */
function learnFind(step) {
  if (!step?.target) return null;
  try {
    const e = document.querySelector(step.target);
    return e && !e.closest('[hidden]') ? e : null;
  } catch {
    return null;
  }
}
/** The line for a target that is not there. */
function learnMissing(step) {
  if (learn.lesson.demo && !demoOn()) return 'Open the demo board to see this.';
  const place = LEARN_PLACES[step.view];
  return place && t.view !== step.view ? `Open ${place} to see this.` : 'This is not on the board right now.';
}
function learnUnmark() {
  learn.target?.classList.remove('learn-target');
  learn.target = null;
}
/** Marks the step's element and shows or hides the line for a missing one. Runs again after every change to the page. */
function learnMark() {
  const step = learn.lesson?.steps[learn.step];
  const hint = $('learn-hint');
  if (!step?.target || !hint) return;
  const target = learnFind(step);
  if (target !== learn.target) learnUnmark();
  if (target) {
    learn.target = target;
    target.classList.add('learn-target');
  }
  // Written only when it changes: the observer sees this too.
  const text = target ? '' : learnMissing(step);
  if (hint.textContent !== text) hint.textContent = text;
  hint.hidden = !text;
  if (target && !learn.scrolled) {
    learn.scrolled = true;
    learnScrollTo(target);
  }
}
/**
 * Scrolls the target into sight. When the card then hides more than half of its height, it is scrolled on to above the
 * card; a tall column that only ends behind the card stays where it is.
 */
function learnScrollTo(target) {
  target.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
  const a = target.getBoundingClientRect();
  const c = learnCard.getBoundingClientRect();
  const hidden = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
  if (a.right <= c.left || a.left >= c.right || hidden <= a.height / 2) return;
  // Only as far as it takes, the innermost scroll box first, and never past the top of a box: a scroll margin would
  // count in every box around the target, also in one that ends above the card.
  let left = Math.ceil(a.bottom - c.top) + 16;
  for (let box = target.parentElement; box && left > 0; box = box.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const room = target.getBoundingClientRect().top - box.getBoundingClientRect().top;
    const before = box.scrollTop;
    box.scrollTop = before + Math.max(0, Math.min(left, room));
    left -= box.scrollTop - before;
  }
}
function learnWatch(on) {
  learn.observer?.disconnect();
  learn.observer = null;
  if (!on) return;
  learn.observer = new MutationObserver(learnMark);
  learn.observer.observe(document.body, { childList: true, subtree: true });
}

// ---- The card ----
/** A step's text as nodes: <code>, <strong> and <term tip="..."> become elements, everything else stays text. */
function learnText(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/<(code|strong)>([^<]*)<\/\1>|<term tip="([^"]*)">([^<]*)<\/term>/g)) {
    out.push(text.slice(from, m.index));
    // A term takes focus, so its tip is there for the keyboard too (board/tips.js).
    out.push(m[1] ? el(m[1], { text: m[2] }) : el('span', { class: 'learn-term', tabindex: '0', ...tipAttrs(m[3]), text: m[4] }));
    from = m.index + m[0].length;
  }
  out.push(text.slice(from));
  return out;
}
const learnButton = (name, text, onclick, level = 'button-outline', more = {}) =>
  el('button', { type: 'button', class: `button ${level}`, 'data-learn': name, text, onclick, ...more });
/** A link that leaves the board, and says so. */
const learnDoc = (href, words) =>
  el('a', { class: 'learn-doc', href, target: '_blank', rel: 'noopener noreferrer', text: `${words} (opens in a new tab)` });

function learnHead(title) {
  return el(
    'div',
    { class: 'learn-head' },
    el('h2', { id: 'learn-title', class: 'learn-title', text: title }),
    el('button', { type: 'button', class: 'button-icon', 'aria-label': 'Close Learn', title: 'Close (Esc)', onclick: closeLearn }, icon('close')),
  );
}

function learnListNodes() {
  const done = learnDone();
  const count = LEARN.lessons.filter((l) => done[l.id]).length;
  const total = LEARN.lessons.length;
  return [
    learnHead('Learn Ravenseat'),
    learn.note ? el('p', { class: 'learn-text', text: learn.note }) : null,
    total
      ? el(
          'div',
          { class: 'learn-progress' },
          el('span', { id: 'learn-progress-text', text: `${count} of ${total} lessons done` }),
          el('progress', { max: total, value: count, 'aria-labelledby': 'learn-progress-text' }),
        )
      : el('p', { class: 'learn-text', text: 'There are no lessons yet.' }),
    el(
      'ul',
      { class: 'learn-list' },
      LEARN.lessons.map((l) =>
        el(
          'li',
          null,
          el(
            'button',
            { type: 'button', class: 'learn-lesson', 'data-learn': `lesson:${l.id}`, onclick: () => openLearn(l.id) },
            el('span', { class: 'learn-lesson-title', text: l.title }),
            el('span', { class: 'learn-lesson-info' }, done[l.id] ? [icon('checkmark'), 'Done'] : `${l.minutes} min`),
          ),
        ),
      ),
    ),
    learnDoc(LEARN.start, 'Install, common problems and bug reports'),
  ];
}

/** A step's question: the options as buttons, and under them whether the pressed one is right, and why. */
function learnCheck({ options, answer, why }) {
  const said = el('p', { class: 'learn-hint', 'data-learn': 'answer', hidden: true });
  const buttons = options.map((text, i) =>
    learnButton(`option:${i}`, text, () => {
      buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
      said.textContent = `${i === answer ? 'Right.' : `Not quite. The answer: ${options[answer]}.`} ${why}`;
      said.hidden = false;
      $('learn-live').textContent = said.textContent;
    }, 'button-outline', { 'aria-pressed': 'false' }),
  );
  return el('div', { class: 'learn-check', role: 'group', 'aria-label': 'Check yourself' }, buttons, said);
}

function learnStepNodes() {
  const { lesson } = learn;
  const step = lesson.steps[learn.step];
  const last = learn.step === lesson.steps.length - 1;
  const D = DEMO_UI();
  let demo = null;
  if (lesson.demo && D && !demoOn()) demo = learnButton('demo', 'Open the demo board', (e) => learnDemo('enter', e.currentTarget));
  else if (lesson.demo && D && last) demo = learnButton('leave', D.TEXTS.back, (e) => learnDemo('leave', e.currentTarget));
  return [
    learnHead(lesson.title),
    el('p', { class: 'learn-count', text: `Step ${learn.step + 1} of ${lesson.steps.length}` }),
    el('p', { class: 'learn-text' }, learnText(step.text)),
    el('p', { id: 'learn-hint', class: 'learn-hint', hidden: true }),
    step.check ? learnCheck(step.check) : null,
    step.doc ? learnDoc(step.doc, 'Read more') : null,
    demo ? el('div', { class: 'learn-demo' }, demo) : null,
    el(
      'div',
      { class: 'learn-buttons' },
      el('button', { type: 'button', class: 'link-button', 'data-learn': 'list', text: 'All lessons', onclick: () => openLearn(null) }),
      learnButton('back', 'Back', () => learnGo(-1), 'button-outline', { disabled: learn.step === 0 }),
      last ? learnButton('next', 'Finish', finishLearn, 'button-filled') : learnButton('next', 'Next', () => learnGo(1), 'button-filled'),
    ),
  ];
}

/** Draws the card and puts focus on the control `focus` names (data-learn), or on Next, or on the card itself. */
function drawLearn(focus) {
  learnUnmark();
  learn.scrolled = false;
  learnCard.replaceChildren(...(learn.lesson ? learnStepNodes() : learnListNodes()).filter(Boolean));
  learnCard.hidden = false;
  learnMark();
  learnWatch(!!learn.lesson?.steps[learn.step].target);
  // Focus is on a button, so the step is read through the live region.
  const said = learn.lesson ? '.learn-count, .learn-text, .learn-hint:not([hidden])' : '.learn-text, #learn-progress-text';
  $('learn-live').textContent = [...learnCard.querySelectorAll(said)].map((e) => e.textContent).join('. ');
  const find = (name) => learnCard.querySelector(`[data-learn="${CSS.escape(name)}"]:not(:disabled)`);
  (find(focus ?? 'next') ?? find('next') ?? learnCard).focus({ preventScroll: true });
  // The address names the lesson (or the list), also after a step that left the Plans room.
  syncRoute();
}

/** Shows the step learn.step: its view first, then the card with the mark. */
function showLearnStep(focus) {
  learnKeepPlace();
  const { view } = learn.lesson.steps[learn.step];
  // The open card is named too, so applyRoute leaves its panel open.
  if (view && (view !== t.view || document.body.classList.contains('room-plans'))) applyRoute({ view, task: t.selected });
  drawLearn(focus);
}

/** One step back (-1) or on (1); past either end nothing happens. */
function learnGo(by) {
  const n = learn.step + by;
  if (!learn.lesson?.steps[n]) return;
  learn.step = n;
  showLearnStep(by < 0 ? 'back' : 'next');
}

/** Opens lesson `id` where it was left, or the list (null, or an id no lesson has). */
function openLearn(id) {
  if (!learn.open) learn.from = document.activeElement;
  learn.open = true;
  const before = learn.lesson;
  learn.lesson = id ? learnLesson(id) : null;
  learn.note = id && !learn.lesson ? 'That lesson does not exist. Pick one from the list.' : '';
  if (learn.lesson) {
    learn.step = learnStepAt(learn.lesson);
    showLearnStep();
  } else drawLearn(`lesson:${(before ?? LEARN.lessons[0])?.id}`);
}

/** The last step's Finish: the lesson is done, and the list shows it. */
function finishLearn() {
  const { lesson } = learn;
  store.setItem(LEARN_DONE_KEY, JSON.stringify({ ...learnDone(), [lesson.id]: { done: true, t: Date.now() } }));
  store.removeItem(LEARN_AT_KEY);
  learn.lesson = null;
  learn.note = `Done: ${lesson.title}.`;
  drawLearn(`lesson:${lesson.id}`);
}

/** Closes the coach. The place in the lesson is kept. */
function closeLearn() {
  if (!learn.open) return;
  learn.open = false;
  learn.lesson = null;
  learnUnmark();
  learnWatch(false);
  const hadFocus = learnCard.contains(document.activeElement);
  learnCard.hidden = true;
  learnCard.replaceChildren();
  $('learn-live').textContent = '';
  const back = learn.from?.isConnected && learn.from !== document.body ? learn.from : $('room-queue');
  learn.from = null;
  if (hadFocus) back.focus();
  syncRoute();
}

/**
 * Into the demo board or back out: board/demo.js switches and reloads the page. The address names the lesson and
 * LEARN_AT_KEY the step, so the reload comes back here. Leaving from the last step finishes the lesson first.
 */
function learnDemo(action, button) {
  if (action === 'leave') finishLearn();
  window.QueuePlans?.showQueue?.(); // the Plans room has its own address, without the lesson
  syncRoute();
  return demoDo(action, button);
}

function learnKeys(e) {
  if (!learn.open || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (e.key === 'Escape') closeLearn();
  else if (learn.lesson && e.key === 'ArrowRight') learnGo(1);
  else if (learn.lesson && e.key === 'ArrowLeft') learnGo(-1);
  else return;
  e.preventDefault();
  e.stopPropagation(); // Esc closes the coach only, not the panel or the chain too
}
learnCard.addEventListener('keydown', learnKeys);
// Focus on nothing (after a click on the background): the keys still reach the coach, unless a dialog or the panel is open.
document.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  if ((!active || active === document.body) && !keysBusy()) learnKeys(e);
});

window.QueueLearn = { LEARN, open: openLearn, close: closeLearn };
