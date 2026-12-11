/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueDecisionsCommentFlow.test.ts: the Decisions card after the owner's review of 10.12 (track DEC-UI).
//
// What the tests prove, with the whole board in jsdom on a small synthetic queue:
//   - recommended: a bold "Context" block comes first (why, then the question), then a bold "Recommended" block, then
//     ONE filled "As recommended" and ONE outline "Answer with a comment"; the other choices are not loose buttons,
//   - comment with the recommended choice: the field is optional ("Comment (optional)"); "As recommended, with this
//     comment" sends the recommended choice with or without the comment as its note; the other choices are under it,
//   - "Own answer" is the only one that needs text, and the error shows under the field (aria-invalid,
//     aria-describedby, role alert), not only in a toast,
//   - no recommendation: one bold "No recommendation: <reason>" line, no filled button, every choice an equal outline
//     button plus "Answer with a comment",
//   - needs text: a track question's text option is "Write your answer to the track", never recommended,
//   - an old post whose recommendation is not one of its choices still gets one-click "As recommended" (L4),
//   - QueueDecisions.withComment never replaces a recommendation's text with the comment.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
const KK = require('../queueConfig.js') as any;
const D = require('../queueDecisions.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const CLIENT = join(__dirname, '..', '..', 'queue-board');
const iso = new Date(Date.now() - 86_400_000).toISOString();
const WHY = 'The report shows the wrong day at midnight for users outside UTC.';
const posts: { path: string; body: any }[] = [];

const task = (id: string, status: string, own: object = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'ui',
  class: 'K',
  value: 5,
  content_min: 45,
  status,
  depends_on: [],
  waiting_on: [],
  owned_files: [`file/${id}.ts`],
  owner_db: [],
  shared_patch: [],
  mission: `scripts/.queue/mission/${id}.md`,
  added_by: 'test',
  added_at: iso,
  ...own,
});

const question = (text: string, own: object = {}) => ({
  type: 'question',
  text,
  category: 'dependency',
  context: WHY,
  if_yes: 'One new package, and the bug is fixed in this round.',
  if_no: 'About 40 lines of our own code, and one more round.',
  added_at: iso,
  ...own,
});

function makeQueue() {
  return {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      task('EX-1', 'waiting', { waiting_on: ['REC'] }),
      task('EX-4', 'review', {
        blocks: [{ code: 'track-question', from: iso, note: 'Should the export include archived rows?', unfilled: 0, registered: [] }],
      }),
    ],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: {
      REC: question('Use date-fns for time zones?', { recommendation: 'Use date-fns', choices: ['Write it ourselves', 'Use date-fns'] }),
      PLAIN: question('Ship the export on Monday?', { recommendation: 'Monday', choices: ['Monday', 'Friday'] }),
      NOREC: question('Which colour for the badge?', {
        no_recommendation_reason: 'a matter of taste',
        if_yes: undefined,
        if_no: undefined,
        choices: ['Blue', 'Green'],
      }),
      OLD: { type: 'question', text: 'An old post?', recommendation: 'Ship it on Monday morning', choices: ['Monday', 'Friday'], added_at: iso },
    },
    resolutions: {},
    changelog: [],
  };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const card = (key: string) => document.querySelector(`.decide-card[data-key="${key}"]`) as HTMLElement;
const answers = (key: string) =>
  [...card(key).querySelectorAll(':scope > .decide-options > button')] as HTMLButtonElement[];
const before = (a: Element | null, b: Element | null) =>
  !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const lastAction = () => posts.filter((p) => p.path === '/api/action').at(-1)?.body;
/** Writes the answer waiting in its undo window now (leaving the page does that). */
const commitNow = async () => {
  window.dispatchEvent(new Event('pagehide'));
  await flush();
};
const openComment = async (key: string) => {
  answers(key)
    .find((b) => b.textContent === 'Answer with a comment')!
    .click();
  await flush();
  return card(key).querySelector('.decide-form') as HTMLElement;
};

beforeAll(async () => {
  const state = {
    version: 'v1',
    data: {
      ...T.board(makeQueue()),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
    },
  };
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  const w = window as any;
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
  w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
    return {
      ok: true,
      status: 200,
      json: async () =>
        filePath.startsWith('/api/state')
          ? filePath.includes(`version=${state.version}`)
            ? { version: state.version, unchanged: true }
            : state
          : filePath.startsWith('/api/settings')
            ? { ok: false, message: 'not in this test' }
            : { ok: true, message: 'ok', info: [] },
    };
  };
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'])
    (0, eval)(clientSource(f));
  await flush();
  (document.getElementById('show-decisions') as HTMLButtonElement).click();
  await flush();
}, 60_000);

describe('recommended: Context first, Recommended next, one filled "As recommended"', () => {
  it('reads Context (why, then the question), then Recommended, then the answers', () => {
    const c = card('decide:REC');
    const context = c.querySelector('.sp-context-block');
    expect(context?.querySelector('.sp-context-label')?.textContent).toBe('Context');
    expect(context?.querySelector('.sp-why')?.textContent).toBe(WHY);
    expect(context?.querySelector('.sp-ask')?.textContent).toBe('Use date-fns for time zones?');
    const rec = c.querySelector('.sp-recommendation');
    expect(rec?.querySelector('.sp-recommendation-label')?.textContent).toBe('Recommended');
    expect(before(context, rec)).toBe(true);
    expect(before(rec, c.querySelector('.decide-options'))).toBe(true);
  });

  it('has ONE filled "As recommended" and ONE outline "Answer with a comment", and no loose choice buttons', () => {
    const b = answers('decide:REC');
    expect(b.map((x) => x.textContent?.replace(/^\d/, ''))).toEqual(['As recommended: Use date-fns', 'Answer with a comment']);
    expect(b[0].className).toContain('button-filled');
    expect(b[0].className).toContain('decide-recommended');
    expect(b[1].className).toContain('button-outline');
    expect(card('decide:REC').querySelectorAll('.button-filled')).toHaveLength(1);
  });
});

describe('comment with the recommended choice', () => {
  it('the comment is optional; "Own answer" needs text and says so under the field', async () => {
    const form = await openComment('decide:PLAIN');
    const field = form.querySelector('textarea') as HTMLTextAreaElement;
    expect(form.querySelector(`label[for="${field.id}"]`)?.textContent).toBe('Comment (optional)');
    const buttons = [...form.querySelectorAll('button')] as HTMLButtonElement[];
    expect(buttons.map((x) => x.textContent)).toEqual([
      'As recommended, with this comment',
      'Friday, with this comment',
      'Own answer',
      'Cancel',
    ]);
    const sent = posts.length;
    buttons.find((x) => x.textContent === 'Own answer')!.click();
    await flush();
    const error = form.querySelector('.decide-field-error') as HTMLElement;
    expect(error.hidden).toBe(false);
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toMatch(/write your answer/);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(error.id);
    expect(posts.length).toBe(sent);
  });

  it('"As recommended, with this comment" sends the recommended choice with the comment as its note', async () => {
    const form = card('decide:PLAIN').querySelector('.decide-form') as HTMLElement;
    const field = form.querySelector('textarea') as HTMLTextAreaElement;
    field.value = 'after the demo';
    field.dispatchEvent(new Event('input'));
    expect(field.hasAttribute('aria-invalid')).toBe(false);
    ([...form.querySelectorAll('button')] as HTMLButtonElement[])
      .find((x) => x.textContent === 'As recommended, with this comment')!
      .click();
    await commitNow();
    expect(lastAction()).toEqual({ type: 'resolve', sp: 'PLAIN', choice: 1, answer: 'after the demo' });
  });

  it('with the field left empty it sends the recommended choice alone', async () => {
    const form = await openComment('decide:REC');
    ([...form.querySelectorAll('button')] as HTMLButtonElement[])
      .find((x) => x.textContent === 'As recommended, with this comment')!
      .click();
    await commitNow();
    expect(lastAction()).toEqual({ type: 'resolve', sp: 'REC', choice: 2 });
  });
});

describe('no recommendation', () => {
  it('one bold "No recommendation: <reason>" line, no filled button, equal outline choices plus the comment', () => {
    const c = card('decide:NOREC');
    expect(c.querySelector('.sp-no-recommendation')?.textContent).toBe('No recommendation: a matter of taste');
    expect(c.querySelector('.sp-no-recommendation strong')).not.toBeNull();
    expect(c.querySelectorAll('.button-filled')).toHaveLength(0);
    const b = answers('decide:NOREC');
    expect(b.map((x) => x.textContent?.replace(/^\d/, ''))).toEqual(['Blue', 'Green', 'Answer with a comment']);
    for (const x of b) expect(x.className).toContain('button-outline');
  });
});

describe('an old post whose recommendation is not a choice word for word (L4)', () => {
  it('still gets one-click "As recommended", which sends the recommendation text', async () => {
    const b = answers('decide:OLD');
    expect(b[0].textContent?.replace(/^\d/, '')).toBe('As recommended');
    expect(b[0].className).toContain('button-filled');
    b[0].click();
    await commitNow();
    expect(lastAction()).toEqual({ type: 'resolve', sp: 'OLD', answer: 'Ship it on Monday morning' });
  });
});

describe('needs text: a track question', () => {
  it('labels its text option "Write your answer to the track", never recommended, and asks for the text under the field', async () => {
    const c = card('unstick:EX-4');
    const b = answers('unstick:EX-4');
    const write = b.find((x) => x.textContent?.includes('Write your answer to the track'))!;
    expect(write).toBeTruthy();
    expect(write.textContent).not.toMatch(/recommended/);
    expect(write.className).not.toContain('button-filled');
    expect(c.querySelector('.button-filled')).toBeNull();
    write.click();
    await flush();
    const form = card('unstick:EX-4').querySelector('.decide-form') as HTMLElement;
    const field = form.querySelector('textarea') as HTMLTextAreaElement;
    expect(form.querySelector('label')?.textContent).toBe('Your answer to the track');
    const sent = posts.length;
    (form.querySelector('.button-filled') as HTMLButtonElement).click();
    await flush();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect((form.querySelector('.decide-field-error') as HTMLElement).hidden).toBe(false);
    expect(posts.length).toBe(sent);
  });
});

describe('QueueDecisions (pure)', () => {
  it('withComment keeps a recommendation text and adds the comment after it; a choice takes the comment as its note', () => {
    const rec = { action: { type: 'resolve', sp: 'Q', answer: 'Use B' } };
    const choice = { action: { type: 'resolve', sp: 'Q', choice: 2 } };
    expect(D.withComment(rec, '')).toBe('Use B');
    expect(D.withComment(rec, ' from March ')).toBe('Use B (owner comment: from March)');
    expect(D.withComment(choice, '')).toBeNull();
    expect(D.withComment(choice, 'from March')).toBe('from March');
  });

  it('a question with a recommendation never has a recommended option that needs text', () => {
    const items = D.fromInbox({
      question: [{ sp: 'Q', text: 'x?', recommendation: 'Yes', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
      stuck: [],
    });
    for (const item of items) for (const o of item.options) if (o.recommended) expect(o.needsText ?? null).toBeNull();
  });
});
