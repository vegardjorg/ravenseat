/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiPlans.test.ts: board UI tests in one jsdom window: the Plans page parts: areas, capture, filter, polish and
// triage.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow } from './boardClient';

describe('queueBoardPlansAreas', () => {
  // =============================================================
  // queueBoardPlansAreas.test.ts: the area cards on the Plans overview (board step B32, finding PL1).
  //
  // What the tests prove:
  //   - each segment of the priority and maturity bars carries its own text (symbol and count), with the word in a
  //     tooltip, and the card's accessible name names every group with its count, so color is never alone,
  //   - one shared legend above the cards explains the symbols and colors once, instead of a legend under every bar,
  //   - priority is never red: the overview's priority segments use the primary, warn and neutral tones, and red
  //     (error, danger) stays for errors; every segment's text holds 4.5:1 and its edge 3:1 in light and dark,
  //   - the card face is a short summary, and the full breakdown sits in a "Details" disclosure after the card button
  //     (its own tab stop, never inside the button), so all the numbers stay reachable.
  // The overview is the repo's own plans/overview.js, run in jsdom with the real QueuePlanView (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const V = require("../../../../plugin/scripts/orchestrator/lib/queuePlanView.js");
  const { PALETTE } = require("../../../../plugin/scripts/orchestrator/lib/queueBoard.js") as {
    PALETTE: { light: Record<string, string>; dark: Record<string, string> };
  };
  const U = require("../../../../plugin/scripts/orchestrator/queue-board/a11y.js") as {
    contrast: (a: string, b: string) => number;
  };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, "..", "..", "..", "..", "plugin", "scripts", "orchestrator", "queue-board");
  const overviewJs = readFileSync(join(CLIENT, "plans", "overview.js"), "utf8");
  const css = readFileSync(join(CLIENT, "plans", "plans.css"), "utf8");

  type Post = Record<string, unknown>;

  function entry(id: string, extra: Post = {}): Post {
    return {
      id,
      title: `Title ${id}`,
      project: "export",
      module: "alpha",
      priority: "later",
      now_category: [],
      maturity: "idea",
      size: "M",
      ownerQuestions: [],
      legal_open: 0,
      stale: false,
      tasks: [],
      finished: 0,
      total: 0,
      ...extra,
    };
  }

  const DATA = {
    exists: true,
    modules: [
      { oid: "alpha", title: "Alpha" },
      { oid: "beta", title: "Beta" },
    ],
    entries: [
      entry("PL-A", { priority: "now", maturity: "planned" }),
      entry("PL-B", { priority: "now", maturity: "ready" }),
      entry("PL-C", { priority: "owner", maturity: "idea" }),
      entry("PL-D", { priority: "later", maturity: "built" }),
      entry("PL-E", {
        module: "beta",
        priority: "later",
        maturity: "investigated",
      }),
    ],
    decisions: { openOnes: [] },
    recent: { changed: [], registered: [] },
  };

  /** The same small element helper as plans.js (attributes, text, events, CSS variables). */
  function el(
    tag: string,
    attr: Record<string, unknown> | null,
    ...children: unknown[]
  ) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = String(v);
      else if (k === "text") e.textContent = String(v);
      else if (k.startsWith("on"))
        e.addEventListener(k.slice(2), v as EventListener);
      else if (k.startsWith("--")) e.style.setProperty(k, String(v));
      else e.setAttribute(k, v === true ? "" : String(v));
    }
    for (const b of (children as unknown[]).flat())
      if (b != null && b !== false) e.append(b as Node);
    return e;
  }

  let page: HTMLElement;
  beforeAll(() => {
    const w: any = { QueuePlanView: V };
    new Function("window", overviewJs)(w);
    const h = {
      el,
      goToList: () => {},
      goToEntry: () => {},
      use: () => {},
      date: (x: string) => x,
    };
    page = w.QueuePlanOverview.side(h, DATA);
    document.body.append(page);
  });

  const cards = () =>
    [...page.querySelectorAll(".overview-summary-space")] as HTMLElement[];
  const alpha = () => cards()[0];

  describe("labelled segments", () => {
    it("the maturity groups have their own symbols, different from the priority symbols", () => {
      const k = V.moduleSummary(DATA)[0];
      const pri = k.priority.map((x: Post) => x.symbol);
      const mod = k.maturity.map((x: Post) => x.symbol);
      expect(
        mod.every((s: unknown) => typeof s === "string" && s.length > 0),
      ).toBe(true);
      expect(new Set([...pri, ...mod]).size).toBe(pri.length + mod.length);
    });

    it("each segment shows its symbol and count as text, with the word in the tooltip; a 0 draws no segment", () => {
      const segs = [
        ...alpha().querySelectorAll(".overview-del"),
      ] as HTMLElement[];
      // Alpha: Now 2, Owner 1 (Later 1 too), maturity early 1, planned 2, built 1.
      const texts = segs.map((s) => s.textContent?.replace(/\s+/g, " ").trim());
      expect(texts).toContain("● 2");
      expect(texts).toContain("◆ 1");
      expect(texts).toContain("○ 1");
      const titles = segs.map((s) => s.getAttribute("title"));
      expect(titles).toContain("Now: 2");
      expect(titles).toContain("Planned and ready: 2");
      expect(
        titles.some((t) => t?.startsWith("In queue and partially built")),
      ).toBe(false);
    });

    it("the card button's accessible name names every priority and maturity group with its count", () => {
      const name =
        alpha()
          .querySelector("button.overview-summary")
          ?.getAttribute("aria-label") ?? "";
      expect(name).toMatch(/^Alpha: 4 entries\./);
      for (const part of [
        "Now 2",
        "Owner 1",
        "Later 1",
        "Idea and investigated 1",
        "Planned and ready 2",
        "In queue and partially built 0",
        "Built and verified 1",
        "Built 1 of 4",
      ])
        expect(name).toContain(part);
      expect(name).toMatch(/Open the list filtered on the area\.$/);
    });
  });

  describe("one shared legend", () => {
    it("stands once, above the cards, and names every symbol with its word", () => {
      const legends = page.querySelectorAll(".overview-legend");
      expect(legends).toHaveLength(1);
      const legend = legends[0] as HTMLElement;
      const list = page.querySelector(".overview-shortlist") as HTMLElement;
      expect(
        legend.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const text = legend.textContent ?? "";
      for (const g of [...V.AREA_LEGEND.priority, ...V.AREA_LEGEND.maturity]) {
        expect(text).toContain(g.symbol);
        expect(text).toContain(g.text);
      }
    });

    it("no card repeats a legend under its bars", () => {
      expect(page.querySelectorAll(".overview-explanation")).toHaveLength(0);
    });
  });

  /** The declarations of one CSS rule with exactly this selector (comments stripped). */
  function rule(selector: string): Record<string, string> {
    const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = src.match(new RegExp(`(^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, "m"));
    if (!m) throw new Error(`no rule ${selector}`);
    const out: Record<string, string> = {};
    for (const d of m[2].split(";")) {
      const i = d.indexOf(":");
      if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
    }
    return out;
  }
  const token = (v: string | undefined) =>
    v?.match(/var\(--color-([a-z0-9-]+)\)/)?.[1];

  describe("priority without red, and contrast", () => {
    const SEGMENTS = [
      "pri-now",
      "pri-owner",
      "pri-later",
      "mod-early",
      "mod-planned",
      "mod-work",
      "mod-built",
    ];

    it("no overview priority rule uses an error or danger token", () => {
      for (const id of ["pri-now", "pri-owner", "pri-later"]) {
        const r = rule(`.overview-del.${id}`);
        expect(Object.values(r).join(" ")).not.toMatch(/error|danger/);
      }
      // And no other rule on the overview colors a priority red.
      const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of src.matchAll(
        /([^{}]*\.overview[^{}]*\.pri-[a-z]+[^{}]*)\{([^}]*)\}/g,
      ))
        expect(m[2]).not.toMatch(/error|danger/);
    });

    it("every segment: text 4.5:1 on its fill, edge 3:1 against the card and its hover surface, light and dark", () => {
      for (const mode of ["light", "dark"] as const) {
        const p = PALETTE[mode];
        for (const id of SEGMENTS) {
          const r = rule(`.overview-del.${id}`);
          const fill = token(r.background) ?? "surface-container-lowest";
          const text = token(r.color);
          const edge = token(r["border-color"]);
          expect(text, `${mode} ${id} color`).toBeTruthy();
          expect(edge, `${mode} ${id} border-color`).toBeTruthy();
          expect(
            U.contrast(p[text!], p[fill]),
            `${mode} ${id} text`,
          ).toBeGreaterThanOrEqual(4.5);
          for (const behind of [
            "surface-container-lowest",
            "surface-container-high",
            "surface-container-low",
          ])
            expect(
              U.contrast(p[edge!], p[behind]),
              `${mode} ${id} edge on ${behind}`,
            ).toBeGreaterThanOrEqual(3);
        }
      }
    });
  });

  describe("the card face is a summary, the details hold the rest", () => {
    it("the card face has no long maturity words and no running legend text", () => {
      const face = alpha().querySelector(
        "button.overview-summary",
      ) as HTMLElement;
      const text = face.textContent ?? "";
      expect(text).not.toContain("Idea and investigated");
      expect(text).not.toContain("In queue and partially built");
      expect(text).toContain("Built 1 of 4");
    });

    it("a Details disclosure follows the button (its own tab stop) and holds every group with its count", () => {
      const card = alpha();
      const button = card.querySelector("button.overview-summary") as HTMLElement;
      const details = card.querySelector(
        "details.overview-card-details",
      ) as HTMLDetailsElement;
      expect(details).toBeTruthy();
      expect(button.contains(details)).toBe(false);
      expect(
        button.querySelector("a,button,summary,input,[tabindex]"),
      ).toBeNull();
      expect(
        button.compareDocumentPosition(details) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const summary = details.querySelector("summary") as HTMLElement;
      expect(summary.textContent).toContain("Details");
      expect(summary.textContent).toContain("Alpha");
      const text = details.textContent ?? "";
      for (const part of [
        "Now 2",
        "Owner 1",
        "Later 1",
        "Idea and investigated 1",
        "Planned and ready 2",
        "In queue and partially built 0",
        "Built and verified 1",
      ])
        expect(text).toContain(part);
    });

    it("the CSS has no hex and no pill radius for the new parts", () => {
      const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      for (const sel of [".overview-del", ".overview-legend-swatch"])
        expect(rule(sel)["border-radius"] ?? "").not.toMatch(/9999|50%/);
    });
  });
});

describe('queueBoardPlansCapture', () => {
  // =============================================================
  // queueBoardPlansCapture.test.ts: "+ New plan" in the Plans room (P6 of plans/plans-tab-ux-review-2026-11-19.md).
  //
  // What the tests prove:
  //   - the button says "+ New plan", tells its key (n) and which form it opens, and is gone with features.plans.inbox off,
  //   - the form asks for a title only (Title, required, up to 160) and offers "What and why, in your own words" as
  //     optional, with one "Add to inbox" button and Cancel; Escape closes it and focus goes back to the button,
  //   - Add to inbox saves at once (POST /api/plan-capture, no preview), closes the form, and offers Undo in the board's
  //     toast; Undo sends the changelog number to POST /api/plan-undo,
  //   - an empty title, a failed save and the same title again are said in words, and what was typed is kept on failure,
  //   - n opens the form from the keyboard (keyAction), never while typing,
  //   - the Roadmap: the button sits in its toolbar, and the empty register invites the first plan,
  //   - the wiring: capture.js loads before plans.js, the server serves it and routes /api/plan-capture through queue.mjs
  //     plan capture with the text in a file; no innerHTML; tokens only in the CSS.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  const I = require('../../../../plugin/scripts/orchestrator/lib/planInbox.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const captureJs = readFileSync(join(CLIENT, 'plans', 'capture.js'), 'utf8');
  const roadmapJs = readFileSync(join(CLIENT, 'plans', 'roadmap.js'), 'utf8');
  const css = readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8');
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const server = readFileSync(join(CLIENT, '..', 'queue-board.mjs'), 'utf8');
  // The Plans row edits live in queue-board/api/planEdits.mjs since SPLIT-1; the route line stays in queue-board.mjs.
  const planEdits = readFileSync(join(CLIENT, 'api', 'planEdits.mjs'), 'utf8');
  const plansJs = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');
  const workJs = readFileSync(join(CLIENT, 'plans', 'work.js'), 'utf8');

  type Post = Record<string, unknown>;

  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else if (k.startsWith('--')) e.style.setProperty(k, String(v));
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
    return e;
  }

  /** capture.js in jsdom with the helpers plans.js gives it; `answer` is what the fake server says. */
  function setup({ on = true, open = false, answer = null as any, fail = null as string | null, title = '', text = '' } = {}) {
    const w: any = { QueuePlanView: V };
    new Function('window', captureJs)(w);
    const calls: { post: [string, Post][]; message: [string, boolean][]; undo: [string, () => void][]; set: Post[]; refresh: number } = {
      post: [],
      message: [],
      undo: [],
      set: [],
      refresh: 0,
    };
    const st: any = { open, title, text, busy: false, error: null };
    const h = {
      el,
      featureOn: () => on,
      capture: () => st,
      setCapture: (change: Post) => {
        calls.set.push(change);
        Object.assign(st, change);
        redraw();
      },
      post: async (path: string, body: Post) => {
        calls.post.push([path, body]);
        if (fail) throw new Error(fail);
        return path === '/api/plan-undo' ? { ok: true, message: 'Undone (one change).' } : answer;
      },
      message: (t: string, error = false) => calls.message.push([t, error]),
      undoToast: (t: string, fn: () => void) => calls.undo.push([t, fn]),
      refresh: async () => {
        calls.refresh += 1;
      },
    };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    function redraw() {
      root.replaceChildren(...[w.QueuePlanCapture.button(h), w.QueuePlanCapture.form(h)].filter(Boolean));
    }
    redraw();
    return { w, h, calls, root, st, redraw };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  describe('the button', () => {
    it('"+ New plan", with its key and the form it opens; a click opens the form with focus on Title', async () => {
      const { root, st } = setup();
      const b = root.querySelector('button.plans-capture-open') as HTMLButtonElement;
      expect(b.textContent).toBe('+ New plan');
      expect(b.getAttribute('aria-keyshortcuts')).toBe('n');
      expect(b.getAttribute('aria-expanded')).toBe('false');
      expect(b.getAttribute('aria-controls')).toBe('plans-capture');
      b.click();
      expect(st.open).toBe(true);
      expect(root.querySelector('#plans-capture')).toBeTruthy();
      expect((root.querySelector('button.plans-capture-open') as HTMLElement).getAttribute('aria-expanded')).toBe('true');
    });
    it('gone with features.plans.inbox off', () => {
      const { root } = setup({ on: false, open: true });
      expect(root.querySelector('button.plans-capture-open')).toBe(null);
      expect(root.querySelector('#plans-capture')).toBe(null);
    });
  });

  describe('the form', () => {
    it('only a title is required; the text is optional; one Add to inbox button and Cancel', () => {
      const { root } = setup({ open: true });
      const form = root.querySelector('form#plans-capture') as HTMLFormElement;
      expect(form.getAttribute('aria-labelledby')).toBe('plans-capture-heading');
      expect(root.querySelector('#plans-capture-heading')?.textContent).toBe('New plan');
      const title = form.querySelector('input#plans-capture-title') as HTMLInputElement;
      expect(title.hasAttribute('required')).toBe(true);
      expect(title.getAttribute('maxlength')).toBe('160');
      expect(form.querySelector('label[for="plans-capture-title"]')?.textContent).toBe('Title');
      const text = form.querySelector('textarea#plans-capture-text') as HTMLTextAreaElement;
      expect(text.hasAttribute('required')).toBe(false);
      expect(text.getAttribute('maxlength')).toBe(String(I.TEXT_MAX));
      expect(form.querySelector('label[for="plans-capture-text"]')?.textContent).toBe('What and why, in your own words (optional)');
      const buttons = [...form.querySelectorAll('button')].map((b) => b.textContent);
      expect(buttons).toEqual(['Add to inbox', 'Cancel']);
      expect((form.querySelector('button[type="submit"]') as HTMLElement).textContent).toBe('Add to inbox');
      // nothing else is asked: no id, project, priority or category
      expect(form.querySelectorAll('input, textarea, select')).toHaveLength(2);
    });
    it('what is typed is kept in the state (a live redraw keeps it)', () => {
      const { root, st, redraw } = setup({ open: true });
      const title = root.querySelector('#plans-capture-title') as HTMLInputElement;
      title.value = 'Dark mode';
      title.dispatchEvent(new Event('input'));
      expect(st.title).toBe('Dark mode');
      redraw();
      expect((root.querySelector('#plans-capture-title') as HTMLInputElement).value).toBe('Dark mode');
    });
    it('the soft limit is a note, not a stop', () => {
      const { root } = setup({ open: true, title: 'A', text: 'x'.repeat(I.TEXT_SOFT + 1) });
      const note = root.querySelector('#plans-capture-count') as HTMLElement;
      expect(note.textContent).toMatch(/2001 characters/);
      expect(note.textContent).toMatch(/plan document/);
      expect(root.querySelector('#plans-capture-text')?.getAttribute('aria-describedby')).toBe('plans-capture-count');
    });
    it('Escape and Cancel close it; the typed text goes with it', () => {
      const { root, st } = setup({ open: true, title: 'x' });
      (root.querySelector('form') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(st.open).toBe(false);
      expect(st.title).toBe('');
      const again = setup({ open: true });
      ([...again.root.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLElement).click();
      expect(again.st.open).toBe(false);
    });
  });

  describe('Add to inbox', () => {
    it('saves at once, closes the form and offers Undo, which sends the changelog number', async () => {
      const { root, calls, st } = setup({
        open: true,
        title: 'Dark mode',
        text: 'People read at night.',
        answer: { ok: true, id: 'PL-DARK-MODE-1', log: 7, message: 'Added to the inbox. Claude sorts it the next time plans are worked on.' },
      });
      (root.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
      expect(calls.post[0]).toEqual(['/api/plan-capture', { title: 'Dark mode', text: 'People read at night.' }]);
      expect(st.open).toBe(false);
      expect(st.title).toBe('');
      expect(calls.undo).toHaveLength(1);
      expect(calls.undo[0][0]).toBe('Added to the inbox. Claude sorts it the next time plans are worked on.');
      expect(calls.refresh).toBe(1);
      calls.undo[0][1]();
      await flush();
      expect(calls.post[1]).toEqual(['/api/plan-undo', { nr: [7] }]);
      expect(calls.message.at(-1)).toEqual(['Undone (one change).', false]);
    });
    it('an empty title is said in words, and nothing is sent', async () => {
      const { root, calls } = setup({ open: true, title: '   ' });
      (root.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
      expect(calls.post).toHaveLength(0);
      const err = root.querySelector('.plans-capture-error') as HTMLElement;
      expect(err.getAttribute('role')).toBe('alert');
      expect(err.textContent).toBe('Write a title first.');
    });
    it('a failed save keeps what was typed and says why', async () => {
      const { root, st } = setup({ open: true, title: 'Dark mode', fail: 'the board is offline' });
      (root.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
      expect(st.open).toBe(true);
      expect(st.title).toBe('Dark mode');
      expect(root.querySelector('.plans-capture-error')?.textContent).toBe('Could not add it: the board is offline');
    });
    it('the same title again: a plain message, no Undo (nothing was written)', async () => {
      const { root, calls } = setup({
        open: true,
        title: 'Dark mode',
        answer: { ok: true, id: 'PL-DARK-MODE-1', duplicate: 'PL-DARK-MODE-1', log: null, message: 'Already in the inbox as PL-DARK-MODE-1.' },
      });
      (root.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
      expect(calls.undo).toHaveLength(0);
      expect(calls.message.at(-1)).toEqual(['Already in the inbox as PL-DARK-MODE-1.', false]);
    });
  });

  describe('the key and the limits', () => {
    it('n opens the form, never while typing or with a modifier', () => {
      expect(V.keyAction({ key: 'n' })).toEqual({ type: 'new' });
      expect(V.keyAction({ key: 'n' }, { inputField: true })).toBe(null);
      expect(V.keyAction({ key: 'n', ctrlKey: true })).toBe(null);
    });
    it('one set of limits for the form, the server and the CLI', () => {
      expect(V.CAPTURE).toEqual({ TITLE_MAX: I.TITLE_MAX, TEXT_SOFT: I.TEXT_SOFT, TEXT_MAX: I.TEXT_MAX });
    });
  });

  describe('the Roadmap', () => {
    function roadmap(entries: Post[], withButton = true) {
      const w: any = { QueuePlanView: V };
      new Function('window', roadmapJs)(w);
      const h: any = {
        el,
        state: () => ({ filter: V.emptyFilter(), search: '', surface: 'roadmap', entry: null }),
        use: () => {},
        width: () => 1440,
        prefs: () => ({ layout: null, group: 'horizon', compact: false }),
        setPref: () => {},
        isExpanded: () => false,
        toggleExpanded: () => {},
        activeFilters: () => el('div', null),
        search: () => {},
        newPlanButton: withButton ? () => el('button', { class: 'plans-capture-open', text: '+ New plan' }) : undefined,
        captureForm: () => el('form', { id: 'plans-capture' }),
      };
      const d = { exists: entries.length > 0, modules: [], projects: {}, entries, view: {} };
      return w.QueuePlanRoadmap.cells(h, d, entries);
    }
    it('the button is in the toolbar and the form right under it', () => {
      const node = roadmap([{ id: 'PL-A', title: 'A', priority: 'later', maturity: 'idea', ownerQuestions: [], queue: [] }]);
      expect(node.querySelector('.roadmap-toolbar .plans-capture-open')).toBeTruthy();
      expect(node.querySelector('.roadmap-toolbar + #plans-capture, .roadmap-toolbar ~ #plans-capture')).toBeTruthy();
    });
    it('an empty register invites the first plan', () => {
      const node = roadmap([]);
      expect(node.querySelector('.empty p')?.textContent).toBe('No plans yet. Add the first one: a title and a few sentences are enough.');
      expect(node.querySelector('.empty .plans-capture-open')).toBeTruthy();
      // without quick capture the old pointer to Claude stays
      expect(roadmap([], false).querySelector('.empty p')?.textContent).toMatch(/\/plans/);
    });
  });

  describe('the wiring', () => {
    const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    it('capture.js loads before plans.js and is served; plans.js and work.js wire it in', () => {
      expect(html.indexOf('/plans/capture.js')).toBeGreaterThan(0);
      expect(html.indexOf('/plans/plans.js')).toBeGreaterThan(html.indexOf('/plans/capture.js'));
      expect(server).toMatch(/'\/plans\/capture\.js': \[path\.join\('plans', 'capture\.js'\)/);
      expect(plansJs).toMatch(/window\.QueuePlanCapture/);
      expect(plansJs).toMatch(/featureOn\('plans\.inbox'\)/);
      expect(workJs).toMatch(/t\.type === 'new'/);
    });
    it('the server: the route, the module switch, the text in a file, and the write via queue.mjs plan capture', () => {
      expect(server).toMatch(/filePath === '\/api\/plan-capture'\) return planCapture\(b\)/);
      const fn = planEdits.slice(planEdits.indexOf('async function planCapture'), planEdits.indexOf('// ---- Multi select'));
      expect(fn).toMatch(/FEATURES\['plans\.inbox'\]/);
      expect(fn).toMatch(/INBOX\.captureInput\(b\)/);
      expect(fn).toMatch(/'plan', 'capture', '--file', tmp/);
      expect(fn).toMatch(/fs\.rmSync\(tmp/);
      expect(fn).not.toMatch(/renameSync|PLAN_FILE/);
    });
    it('no innerHTML in capture.js; tokens only in its CSS', () => {
      expect(code(captureJs)).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|eval\(/);
      const start = css.indexOf('/* ---- Quick capture');
      expect(start).toBeGreaterThan(0);
      expect(css.slice(start)).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
  });
});

describe('queueBoardPlansFilter', () => {
  // =============================================================
  // queueBoardPlansFilter.test.ts: the Filter and Sort menus in the Plans room (P4 of
  // plans/plans-tab-ux-review-2026-11-19.md), drawn by plans/filter.js on the Roadmap and on Plan entries.
  //
  // What the tests prove:
  //   - one Filter button that says what is in use ("Filter", "Filter · 2", "Filter · Inbox"), with aria-expanded and
  //     aria-controls, and a menu like the Tasks room's: Show all, Quick filters (name plus a short line), Saved (own
  //     views with Delete and "Save current as…"), then the sections with counts and Reset,
  //   - a quick or saved filter is applied through the helpers, a checkbox adds or removes one value,
  //   - a Sort button that names the sort in use and a menu with one pressed choice,
  //   - below 600 px one "Filter and sort" button opens a tray with Sort, the extra view controls and the filter,
  //   - Escape closes a menu with focus back on its button, the arrow keys move between the rows,
  //   - the old left column is gone from plans.js, the toolbar sits on the Roadmap and on Plan entries, `f` opens Filter,
  //   - nothing is set with innerHTML, and the CSS uses tokens only.
  // The view is the repo's own plans/filter.js, run in jsdom with the real QueuePlanView (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const filterJs = readFileSync(join(CLIENT, 'plans', 'filter.js'), 'utf8');

  type Post = Record<string, unknown>;

  function entry(id: string, extra: Post = {}): Post {
    return {
      id,
      title: `Title ${id}`,
      summary: null,
      project: 'auth',
      module: 'account',
      priority: 'later',
      now_category: [],
      priority_set_by: 'owner',
      maturity: 'idea',
      size: 'M',
      deadline: null,
      sources: [],
      ownerQuestions: [],
      legal_open: 0,
      stale: false,
      finished: 0,
      total: 0,
      queue: [],
      active: null,
      inbox: null,
      lead: null,
      history: [],
      depends_on: [],
      blocks: [],
      ...extra,
    };
  }

  const DATA = {
    exists: true,
    modules: [{ oid: 'account', title: 'Account' }],
    projects: {},
    entries: [
      entry('PL-A', { priority: 'now', maturity: 'partial', total: 2, finished: 1 }),
      entry('PL-B', { inbox: { by: 'track' } }),
      entry('PL-C'),
    ],
  };

  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else if (k.startsWith('--')) e.style.setProperty(k, String(v));
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
    return e;
  }

  function setup({ width = 1440, search = '?room=plans&surface=roadmap', menu = null as string | null, own = [] as Post[], sort = 'roadmap', saveAs = false } = {}) {
    const w: any = { QueuePlanView: V };
    new Function('window', filterJs)(w);
    const calls: Record<string, unknown[]> = { menu: [], newFilter: [], view: [], sort: [], save: [], del: [], showAll: [], saveAs: [] };
    const state = V.readUrl(search);
    const h = {
      el,
      state: () => state,
      data: () => DATA,
      width: () => width,
      menu: () => menu,
      setMenu: (name: string | null, focus?: string) => calls.menu.push([name, focus ?? null]),
      ownViews: () => own,
      saveView: (name: string) => calls.save.push(name),
      deleteView: (name: string) => calls.del.push(name),
      saveAsOpen: () => saveAs,
      setSaveAsOpen: (v: boolean) => calls.saveAs.push(v),
      newFilter: (filter: Post, extra?: Post) => calls.newFilter.push([filter, extra ?? null]),
      applyView: (v: Post) => calls.view.push(v),
      showAll: () => calls.showAll.push(true),
      sort: () => sort,
      setSort: (id: string) => calls.sort.push(id),
    };
    return { F: w.QueuePlanFilter, h, calls };
  }

  function draw(o: Parameters<typeof setup>[0] = {}, opts: Post = { sort: true }) {
    const { F, h, calls } = setup(o);
    const node = F.controls(h, DATA, opts);
    document.body.replaceChildren(node);
    return { node, calls };
  }

  describe('the Filter button', () => {
    it('says "Filter" and is a closed menu button by default', () => {
      const { node } = draw();
      const b = node.querySelector('[data-focus="plans-filter"]') as HTMLElement;
      expect(b.textContent).toBe('Filter');
      expect(b.getAttribute('aria-expanded')).toBe('false');
      expect(b.getAttribute('aria-controls')).toBe('plans-filter-menu');
      expect(b.classList.contains('filter-fixed')).toBe(true);
      expect(node.querySelector('#plans-filter-menu')).toBe(null);
    });

    it('names the quick filter or the count in use', () => {
      expect(draw({ search: '?room=plans&hz=inbox' }).node.querySelector('[data-focus="plans-filter"]')?.textContent).toBe(
        'Filter · Inbox',
      );
      const two = draw({ search: '?room=plans&pri=now&mod=idea' }).node.querySelector('[data-focus="plans-filter"]') as HTMLElement;
      expect(two.textContent).toBe('Filter · 2');
      expect(two.getAttribute('aria-label')).toBe('Filter, 2 active');
      expect(two.classList.contains('active')).toBe(true);
    });

    it('a click opens the menu with focus on the first row', () => {
      const { node, calls } = draw();
      (node.querySelector('[data-focus="plans-filter"]') as HTMLElement).click();
      expect(calls.menu.at(-1)).toEqual(['filter', 'pf-quick:waiting']);
    });
  });

  describe('the Filter menu', () => {
    it('Quick filters with a short line each, then Saved, then the sections with counts, then Reset', () => {
      const { node } = draw({ menu: 'filter' });
      const menu = node.querySelector('#plans-filter-menu') as HTMLElement;
      expect(menu.getAttribute('aria-label')).toBe('Filter');
      expect(node.querySelector('[data-focus="plans-filter"]')?.getAttribute('aria-expanded')).toBe('true');
      const heads = [...menu.querySelectorAll('h3')].map((x) => x.textContent);
      expect(heads.slice(0, 2)).toEqual(['Quick filters', 'Saved']);
      expect(heads).toContain('Horizon');
      expect(heads).toContain('Has tasks');
      expect(heads.indexOf('Horizon')).toBeLessThan(heads.indexOf('Area'));
      const quick = menu.querySelector('[data-focus="pf-quick:inbox"]') as HTMLElement;
      expect(quick.getAttribute('aria-label')).toBe('Inbox');
      expect(document.getElementById(String(quick.getAttribute('aria-describedby')))?.textContent).toBe(
        'Reported or captured, not sorted yet.',
      );
      expect(menu.querySelector('.empty')?.textContent).toBe('No saved filters yet.');
      const inboxBox = menu.querySelector('#pf-horizon-inbox') as HTMLInputElement;
      expect(inboxBox.type).toBe('checkbox');
      expect(menu.querySelector('label[for="pf-horizon-inbox"] .filter-count')?.textContent).toBe('1');
      const reset = menu.querySelector('[data-focus="pf-reset"]') as HTMLButtonElement;
      expect(reset.disabled).toBe(true);
      // nothing narrows, so no Show all
      expect(menu.querySelector('[data-focus="pf-show-all"]')).toBe(null);
    });

    it('a quick filter is applied through the helpers', () => {
      const { node, calls } = draw({ menu: 'filter' });
      (node.querySelector('[data-focus="pf-quick:inbox"]') as HTMLElement).click();
      expect((calls.view.at(-1) as Post).name).toBe('Inbox');
    });

    it('the one in use is marked', () => {
      const { node } = draw({ menu: 'filter', search: '?room=plans&hz=inbox' });
      expect(node.querySelector('[data-focus="pf-quick:inbox"]')?.getAttribute('aria-current')).toBe('true');
      expect(node.querySelector('[data-focus="pf-quick:stale"]')?.getAttribute('aria-current')).toBe(null);
    });

    it('a checkbox adds or removes one value', () => {
      const { node, calls } = draw({ menu: 'filter', search: '?room=plans&pri=now' });
      const box = node.querySelector('#pf-horizon-now') as HTMLInputElement;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      const [filter] = calls.newFilter.at(-1) as [Post];
      expect(filter.horizon).toEqual(['now']);
      expect(filter.pri).toEqual(['now']);
      const pri = node.querySelector('#pf-pri-now') as HTMLInputElement;
      expect(pri.checked).toBe(true);
      pri.checked = false;
      pri.dispatchEvent(new Event('change'));
      expect(((calls.newFilter.at(-1) as [Post])[0]).pri).toEqual([]);
    });

    it('Show all and Reset when something narrows', () => {
      const { node, calls } = draw({ menu: 'filter', search: '?room=plans&pri=now&q=sync' });
      (node.querySelector('[data-focus="pf-show-all"]') as HTMLElement).click();
      expect(calls.showAll.length).toBe(1);
      const reset = node.querySelector('[data-focus="pf-reset"]') as HTMLButtonElement;
      expect(reset.disabled).toBe(false);
      reset.click();
      expect(calls.newFilter.at(-1)).toEqual([V.emptyFilter(), null]);
    });

    it('Saved: the own views with Delete, and "Save current as…" opens a name field', () => {
      const own = [{ name: 'Mine', search: '?room=plans&pri=now' }];
      const { node, calls } = draw({ menu: 'filter', own });
      const row = node.querySelector('[data-focus="pf-own:0"]') as HTMLElement;
      expect(row.getAttribute('aria-label')).toBe('Mine');
      row.click();
      expect((calls.view.at(-1) as Post).name).toBe('Mine');
      (node.querySelector('[data-focus="pf-delete:0"]') as HTMLElement).click();
      expect(calls.del).toEqual(['Mine']);
      (node.querySelector('[data-focus="pf-save-as"]') as HTMLElement).click();
      expect(calls.saveAs).toEqual([true]);
      const open = draw({ menu: 'filter', own, saveAs: true });
      const input = open.node.querySelector('[data-focus="pf-save-name"]') as HTMLInputElement;
      expect(input.getAttribute('aria-label')).toBe('Name of the saved filter');
      input.value = 'Auth now';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(open.calls.save).toEqual(['Auth now']);
    });

    it('Escape closes the menu with focus back on Filter', () => {
      const { node, calls } = draw({ menu: 'filter' });
      const quick = node.querySelector('[data-focus="pf-quick:inbox"]') as HTMLElement;
      quick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(calls.menu.at(-1)).toEqual([null, 'plans-filter']);
    });

    it('the arrow keys move between the rows', () => {
      const { node } = draw({ menu: 'filter' });
      const first = node.querySelector('[data-focus="pf-quick:waiting"]') as HTMLElement;
      first.focus();
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect((document.activeElement as HTMLElement).dataset.focus).toBe('pf-quick:inbox');
    });
  });

  describe('the Sort menu', () => {
    it('the button names the sort in use; the menu has one pressed choice with a short line', () => {
      const { node } = draw({ sort: 'deadline', menu: 'sort' });
      const b = node.querySelector('[data-focus="plans-sort"]') as HTMLElement;
      expect(b.textContent).toBe('Sort: Deadline');
      expect(b.getAttribute('aria-expanded')).toBe('true');
      const menu = node.querySelector('#plans-sort-menu') as HTMLElement;
      const pressed = [...menu.querySelectorAll('[aria-pressed="true"]')].map((x) => x.getAttribute('aria-label'));
      expect(pressed).toEqual(['Deadline']);
      expect(menu.querySelectorAll('.view-explain').length).toBe(V.PLAN_SORTS.length);
    });

    it('a choice sets the sort and closes the menu on the Sort button', () => {
      const { node, calls } = draw({ menu: 'sort' });
      (node.querySelector('[data-focus="pf-sort:title"]') as HTMLElement).click();
      expect(calls.sort).toEqual(['title']);
      expect(calls.menu.at(-1)).toEqual([null, 'plans-sort']);
    });

    it('left out where the order does not apply (the maps)', () => {
      const { node } = draw({}, { sort: false });
      expect(node.querySelector('[data-focus="plans-sort"]')).toBe(null);
    });
  });

  describe('narrow: one "Filter and sort" button and a tray', () => {
    it('below 600 px the two buttons become one', () => {
      const { node } = draw({ width: 390, search: '?room=plans&pri=now' });
      expect(node.querySelector('[data-focus="plans-filter"]')).toBe(null);
      expect(node.querySelector('[data-focus="plans-sort"]')).toBe(null);
      const b = node.querySelector('[data-focus="plans-tray"]') as HTMLElement;
      expect(b.textContent).toBe('Filter and sort · 1');
      expect(b.getAttribute('aria-controls')).toBe('plans-tray-menu');
    });

    it('the tray holds Sort, the extra view controls and the filter', () => {
      const { F, h } = setup({ width: 390, menu: 'tray' });
      const extra = el('div', { class: 'extra-toggles', text: 'Group by' });
      const node = F.controls(h, DATA, { sort: true, trayExtra: [extra] });
      document.body.replaceChildren(node);
      const tray = node.querySelector('#plans-tray-menu') as HTMLElement;
      const heads = [...tray.querySelectorAll('h3')].map((x) => x.textContent);
      expect(heads.slice(0, 4)).toEqual(['Sort', 'View', 'Quick filters', 'Saved']);
      expect(tray.querySelector('.extra-toggles')).toBeTruthy();
      expect(tray.querySelector('#pf-horizon-inbox')).toBeTruthy();
    });
  });

  describe('the code', () => {
    const plans = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');
    const roadmap = readFileSync(join(CLIENT, 'plans', 'roadmap.js'), 'utf8');
    const work = readFileSync(join(CLIENT, 'plans', 'work.js'), 'utf8');
    const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
    const server = readFileSync(join(CLIENT, '..', 'queue-board.mjs'), 'utf8');
    const css = readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8');

    it('loaded before plans.js and served', () => {
      expect(html.indexOf('/plans/filter.js')).toBeGreaterThan(0);
      expect(html.indexOf('/plans/filter.js')).toBeLessThan(html.indexOf('/plans/plans.js'));
      expect(server).toContain("'/plans/filter.js'");
    });

    it('the left filter column is gone from Plan entries; the toolbar is on the Roadmap and Plan entries', () => {
      expect(plans).not.toMatch(/function filtersEl/);
      expect(plans).toMatch(/QueuePlanFilter\.controls\(/);
      expect(roadmap).toMatch(/h\.filterControls/);
      // the saved views keep their storage key, so views saved before carry over
      expect(plans).toContain("'queue-board-plans-views'");
    });

    it('f opens the Filter menu', () => {
      expect(V.keyAction({ key: 'f' })).toEqual({ type: 'filter' });
      expect(work).toMatch(/t\.type === 'filter'/);
    });

    it('no innerHTML in filter.js, and the CSS of the toolbar uses tokens only', () => {
      expect(filterJs).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
      const start = css.indexOf('/* ---- The Filter and Sort menus');
      expect(start).toBeGreaterThan(0);
      const end = css.indexOf('/* ---- end of the Filter and Sort menus');
      expect(end).toBeGreaterThan(start);
      expect(css.slice(start, end)).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
  });
});

describe('queueBoardPlansPolish', () => {
  // =============================================================
  // queueBoardPlansPolish.test.ts: the polish of the Plans room (P9 of plans/plans-tab-ux-review-2026-11-19.md,
  // sections 7.6 and 7.7).
  //
  // What the tests prove:
  //   - empty states: no match names the search and the filter count and offers Clear search and Clear filter (each only
  //     when it applies); a plan without a plan document gets a short empty state that says what happens next; Plan
  //     entries uses the same words as the Roadmap,
  //   - the plan page's "Also:" lists only the sources that are not already open in the reader,
  //   - the breadcrumb's start lines sit in one "Copy start line" menu instead of a Copy button per part,
  //   - the deadline band is only drawn when there is a deadline,
  //   - a screen reader hears how many plans match after a search or filter change (one live region outside the redraw),
  //   - the layout: the Roadmap's column headers stick while scrolling, the Inbox buttons are compact in the columns,
  //     the room tabs never wrap at narrow width, and the mascot's bubble never covers the top controls on a phone,
  //   - tokens only (no raw hex) in the new CSS, and no innerHTML.
  // The views are the repo's own plans/*.js, run in jsdom with the real QueuePlanView (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  // the files as text with plain line ends (the working tree may have CRLF)
  const read = (...parts: string[]) => readFileSync(join(CLIENT, ...parts), 'utf8').replace(/\r\n/g, '\n');
  const roadmapJs = read('plans', 'roadmap.js');
  const readJs = read('plans', 'read.js');
  const mapJs = read('plans', 'map.js');
  const triageJs = read('plans', 'triage.js');
  const plansJs = read('plans', 'plans.js');
  const css = read('plans', 'plans.css');
  const boardCss = read('board.css');

  type Post = Record<string, unknown>;

  function entry(id: string, extra: Post = {}): Post {
    return {
      id,
      title: `Title ${id}`,
      summary: null,
      project: 'auth',
      module: 'account',
      priority: 'later',
      now_category: [],
      priority_set_by: 'owner',
      maturity: 'idea',
      size: 'M',
      deadline: null,
      sources: [],
      ownerQuestions: [],
      legal_open: 0,
      stale: false,
      finished: 0,
      total: 0,
      queue: [],
      active: null,
      inbox: null,
      lead: null,
      history: [],
      depends_on: [],
      blocks: [],
      ...extra,
    };
  }

  function data(entries: Post[]) {
    return {
      exists: true,
      modules: [{ oid: 'account', title: 'Account' }],
      projects: { auth: { area: 'account', title: 'Auth' } },
      entries,
      documents: [],
      view: { startView: 'roadmap', roadmapLayout: 'auto', roadmapFoldAfter: 8 },
    };
  }

  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else if (k.startsWith('--')) e.style.setProperty(k, String(v));
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat())
      if (b != null && b !== false) e.append(typeof b === 'string' ? document.createTextNode(b) : (b as Node));
    return e;
  }

  /** A CSS rule's body by its exact selector (the first match), or ''. */
  function rule(text: string, selector: string, from = 0): string {
    const at = text.indexOf(`${selector} {`, from);
    if (at < 0) return '';
    return text.slice(at, text.indexOf('}', at) + 1);
  }

  describe('the rules (queuePlanView.js)', () => {
    it('otherSources leaves out the source that is open in the reader', () => {
      const p = entry('PL-A', {
        sources: [
          { path: 'docs/plans/a.md', anchor: '§ 1', role: 'plan' },
          { path: 'docs/plans/a.md', anchor: '§ 2' },
          { path: 'docs/design/a.md' },
          { path: '../outside.md' },
        ],
      });
      const shown = { path: 'docs/plans/a.md', anchor: '§ 1' };
      expect(V.otherSources(p, shown).map((k: Post) => `${k.path} ${k.anchor ?? ''}`.trim())).toEqual([
        'docs/plans/a.md § 2',
        'docs/design/a.md',
      ]);
      // a followed link (not a source) leaves all the readable sources in the list
      expect(V.otherSources(p, { path: 'docs/other.md', anchor: null })).toHaveLength(3);
      // the same path without an anchor is another place than the path at § 1
      const two = entry('PL-B', { sources: [{ path: 'docs/a.md' }, { path: 'docs/a.md', anchor: '§ 1' }] });
      expect(V.otherSources(two, { path: 'docs/a.md', anchor: null })).toEqual([{ path: 'docs/a.md', anchor: '§ 1' }]);
    });

    it('planDocEmpty says what is missing and what happens next', () => {
      expect(V.planDocEmpty(entry('PL-A', { sources: [{ path: 'docs/plans/a.md' }] }))).toBeNull();
      const none = V.planDocEmpty(entry('PL-B'));
      expect(none.title).toBe('No plan document yet');
      expect(none.text).toMatch(/Claude writes one when the plan is shaped/);
      const outside = V.planDocEmpty(entry('PL-C', { sources: [{ path: '../secret.md' }] }));
      expect(outside.title).toBe('The plan document is not shown here');
      expect(outside.text).toMatch(/outside the document folders/);
    });

    it('pathCopyItems: one menu row per part with a start line, named by its level', () => {
      const d = data([entry('PL-AUTH')]);
      const parts = V.breadcrumbs({ surface: 'entries', entry: 'PL-AUTH', filter: V.emptyFilter() }, d);
      const items = V.pathCopyItems(parts);
      expect(items.length).toBeGreaterThan(0);
      for (const x of items) {
        expect(typeof x.line).toBe('string');
        expect(x.label).toMatch(/^(Area|Project|Plan): /);
      }
      expect(items.at(-1).label).toBe(`Plan: ${parts.at(-1).text}`);
      // the Roadmap's parts carry no start line, so no menu
      expect(V.pathCopyItems(V.breadcrumbs({ surface: 'roadmap', entry: null, filter: V.emptyFilter() }, d))).toEqual([]);
    });

    it('noMatchText names the search and the filter count (section 7.6)', () => {
      expect(V.noMatchText('sync', 2)).toBe('No plans match "sync" with Filter · 2.');
      expect(V.noMatchText('sync', 0)).toBe('No plans match "sync".');
      expect(V.noMatchText('', 1)).toBe('No plans match Filter · 1.');
    });

    it('matchAnnouncement is a short sentence for the live region', () => {
      expect(V.matchAnnouncement(0, true)).toBe('No plans match.');
      expect(V.matchAnnouncement(1, true)).toBe('1 plan matches.');
      expect(V.matchAnnouncement(3, true)).toBe('3 plans match.');
      expect(V.matchAnnouncement(9, false)).toBe('Showing all 9 plans.');
    });
  });

  describe('the Roadmap and the plan page (roadmap.js)', () => {
    function setup(state: Post = {}) {
      const w: any = { QueuePlanView: V };
      new Function('window', roadmapJs)(w);
      const used: Post[] = [];
      const t = { filter: V.emptyFilter(), search: '', surface: 'roadmap', entry: null, ...state };
      const h = {
        el,
        state: () => t,
        use: (change: Post) => used.push(change),
        width: () => 1000,
        prefs: () => ({ layout: null, group: 'horizon', compact: false }),
        setPref: () => {},
        isExpanded: () => false,
        toggleExpanded: () => {},
        detailsOpen: () => false,
        setDetailsOpen: () => {},
        activeFilters: () => el('div', { class: 'plans-chips' }),
        copyButton: () => el('button', { text: 'Copy' }),
        cliChip: (c: string) => el('span', { class: 'cli-chip' }, el('code', { text: c })),
        tabContent: (tab: string) => el('div', { class: `stub-tab-${tab}` }),
        planDocument: (p: Post) => el('div', { class: 'stub-doc', text: `doc of ${p.id}` }),
        showInQueue: () => {},
        search: () => {},
        date: (x: string) => x,
      };
      return { R: w.QueuePlanRoadmap, h, used };
    }

    it('no match with a search and a filter: the words name both, and each has its own Clear button', () => {
      const f = V.emptyFilter();
      f.pri = ['now'];
      const { R, h, used } = setup({ search: 'zzz', filter: f });
      const node = R.cells(h, data([entry('PL-A')]), []);
      expect(node.querySelector('.empty p')?.textContent).toBe('No plans match "zzz" with Filter · 1.');
      const buttons = [...node.querySelectorAll('.empty button')] as HTMLElement[];
      expect(buttons.map((b) => b.textContent)).toEqual(['Clear search', 'Clear filter']);
      buttons[0].click();
      expect(used.at(-1)).toEqual({ search: '' });
      buttons[1].click();
      expect(used.at(-1)).toEqual({ filter: V.emptyFilter() });
    });

    it('no match with only a search offers only Clear search', () => {
      const { R, h } = setup({ search: 'zzz' });
      const node = R.cells(h, data([entry('PL-A')]), []);
      expect([...node.querySelectorAll('.empty button')].map((b) => b.textContent)).toEqual(['Clear search']);
    });

    it('a plan without a plan document gets a short empty state instead of small text', () => {
      const { R, h } = setup({ entry: 'PL-N' });
      const page = R.page(h, data([entry('PL-N')]), entry('PL-N'));
      const doc = page.querySelector('.plans-page-doc') as HTMLElement;
      const box = doc.querySelector('.plans-page-empty') as HTMLElement;
      expect(box).toBeTruthy();
      expect(box.querySelector('.plans-page-empty-title')?.textContent).toBe('No plan document yet');
      expect(box.textContent).toMatch(/Claude writes one/);
      // no reader is drawn for a plan without a document
      expect(doc.querySelector('.stub-doc')).toBeNull();
    });

    it('a plan with a document still gets the reader', () => {
      const { R, h } = setup({ entry: 'PL-D' });
      const p = entry('PL-D', { sources: [{ path: 'docs/plans/d.md', role: 'plan' }] });
      const page = R.page(h, data([p]), p);
      expect(page.querySelector('.plans-page-doc .stub-doc')).toBeTruthy();
      expect(page.querySelector('.plans-page-empty')).toBeNull();
    });
  });

  describe('the plan document: "Also:" (read.js)', () => {
    function reader() {
      const w: any = { QueuePlanView: V };
      (globalThis as any).fetch = () => new Promise(() => {});
      new Function('window', readJs)(w);
      const h = { el, date: (x: string) => x, copyButton: () => el('button', { text: 'Copy' }), draw: () => {} };
      return { R: w.QueuePlanRead, h };
    }

    it('lists only the sources that are not open in the reader', () => {
      const { R, h } = reader();
      const p = entry('PL-ALSO', {
        sources: [
          { path: 'docs/plans/auth.md', anchor: '§ 1', role: 'plan' },
          { path: 'docs/plans/auth.md', anchor: '§ 2' },
          { path: 'docs/design/auth.md' },
        ],
      });
      const node = R.planDocument(h, p);
      expect([...node.querySelectorAll('.plans-page-also button')].map((b: any) => b.textContent)).toEqual([
        'docs/plans/auth.md § 2',
        'docs/design/auth.md',
      ]);
    });

    it('a plan with one source has no "Also:" line', () => {
      const { R, h } = reader();
      const node = R.planDocument(h, entry('PL-ONE', { sources: [{ path: 'docs/plans/one.md', role: 'plan' }] }));
      expect(node.querySelector('.plans-page-also')).toBeNull();
    });
  });

  describe('the deadline band (map.js)', () => {
    function band(entries: Post[]) {
      const w: any = { QueuePlanView: V, addEventListener: () => {} };
      new Function('window', mapJs)(w);
      return w.QueuePlanMap.deadlineBand({ el, message: () => {}, draw: () => {} }, data(entries), null);
    }

    it('is not drawn when nothing has a deadline', () => {
      expect(band([entry('PL-A')])).toBeNull();
    });

    it('is drawn when a plan has a deadline in the window', () => {
      const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
      const node = band([entry('PL-A', { deadline: soon })]);
      expect(node?.classList.contains('deadlineBand')).toBe(true);
    });
  });

  describe('the wiring (plans.js, triage.js)', () => {
    it('the breadcrumb has one Copy start line menu, not a Copy button per part', () => {
      const path = plansJs.slice(plansJs.indexOf('function pathEl('), plansJs.indexOf('// ---- The toolbar'));
      expect(path).not.toMatch(/copyButton\(/);
      expect(path).toMatch(/V\.pathCopyItems\(/);
      expect(path).toMatch(/plans-path-copy/);
    });

    it('one live region outside the room says how many plans match after a search or filter change', () => {
      expect(plansJs).toMatch(/'aria-live': 'polite'/);
      expect(plansJs).toMatch(/V\.matchAnnouncement\(/);
      // it sits outside the room, so the redraw does not replace it
      expect(plansJs).toMatch(/room\.after\(live\)/);
    });

    it('the scroll position keeps its sideways part too (the Roadmap columns)', () => {
      expect(plansJs).toMatch(/scrollLeft/);
    });

    it('Merge names its plan, and the plan id can be hidden in the narrow columns while the name stays whole', () => {
      expect(triageJs).toMatch(/plans-triage-target/);
      expect(triageJs).toMatch(/'aria-label': target \? `\$\{text\}\$\{target\}` : null/);
      expect(triageJs).toMatch(/action\(h, p, 'merge', 'Merge', '4', [^\n]*` into \$\{dup\.id\}`\)/);
    });
  });

  describe('the layout (plans.css, board.css)', () => {
    it('the Roadmap column headers stick while the Roadmap scrolls', () => {
      const r = rule(css, '.roadmap-section .col-header');
      expect(r).toMatch(/position: sticky/);
      expect(r).toMatch(/top: 0/);
      expect(r).toMatch(/background: var\(--color-/);
      // the columns are no scroll box of their own (a sticky header would stick to it, not to the Roadmap)
      expect(rule(css, '.roadmap-columns')).not.toMatch(/overflow-x: auto/);
      // the columns are as tall as the tallest, so an empty column keeps its header too
      expect(rule(css, '.roadmap-columns')).toMatch(/align-items: stretch/);
      // the columns are the scroll box under a fixed toolbar, and keep their place across a redraw
      expect(rule(css, '.plans-roadmap-scroll:has(> .roadmap > .roadmap-columns) .roadmap-columns')).toMatch(/flex: 1/);
      expect(roadmapJs).toMatch(/'data-scroll': layout === 'columns' \? 'roadmap-columns' : null/);
    });

    it('the Inbox buttons are compact in the columns, in one row that wraps', () => {
      expect(rule(css, '.roadmap-columns .plans-triage-button')).toMatch(/padding: 0 var\(--distance-sm\)/);
      expect(rule(css, '.roadmap-columns .plans-triage-key')).toMatch(/display: none/);
      expect(rule(css, '.roadmap-columns .plans-triage-target')).toMatch(/display: none/);
    });

    it('the room tabs never wrap at narrow width: they scroll sideways in their own row', () => {
      // the phone block of the Roadmap (the one that holds the tab list's narrow rule)
      const narrow = css.slice(css.indexOf('@media (max-width: 699px) {\n  .plans-roadmap-scroll'));
      const r = rule(narrow, '  .plans-surfaces');
      expect(r).toMatch(/flex-wrap: nowrap/);
      expect(r).toMatch(/overflow-x: auto/);
      expect(r).not.toMatch(/flex-wrap: wrap/);
    });

    it('the plan document empty state and the copy menu use tokens', () => {
      expect(rule(css, '.plans-page-empty')).toMatch(/var\(--color-outline/);
      expect(rule(css, '.plans-path-copy-list')).toMatch(/var\(--color-surface/);
    });

    it('on a phone the mascot bubble takes its own row in the top, never over a control (tabs, breadcrumb, buttons)', () => {
      const phone = boardCss.slice(boardCss.indexOf('@media (max-width: 720px) {\n  /* The only place'));
      const r = rule(phone, '  .bubble');
      // In the flow of the top's grid, its own full-width row below the two rows: it pushes the board down while it
      // shows instead of lying over it. Fixed or absolute would cover whatever is under it (fx0: a toast at the bottom
      // covered a button, and a click on it closes the bubble instead of pressing the button).
      expect(r).toMatch(/position: static/);
      expect(r).toMatch(/grid-column: 1 \/ -1/);
      expect(r).toMatch(/grid-row: 3/);
      expect(r).not.toMatch(/position: (fixed|absolute)/);
      // still clipped at three lines
      expect(r).toMatch(/max-height:/);
    });

    it('no raw hex in the new P9 CSS', () => {
      const p9 = css.slice(css.indexOf('/* ---- P9 polish'));
      expect(p9.length).toBeGreaterThan(50);
      expect(p9).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it('no innerHTML in the files P9 touches', () => {
      for (const js of [roadmapJs, readJs, mapJs, triageJs, plansJs]) expect(js).not.toMatch(/\.innerHTML\s*=/);
    });
  });
});

describe('queueBoardPlansTriage', () => {
  // =============================================================
  // queueBoardPlansTriage.test.ts: confirming Claude's proposals in the Inbox (P7 of plans/plans-tab-ux-review-2026-11-19.md).
  //
  // What the tests prove:
  //   - an Inbox row with a proposal reads "Claude suggests: ..." (with the reason, the summary and the plan it looks
  //     like) before its buttons Accept, Edit, Decline and, with a duplicate, Merge into PL-X; keys 1 to 4 are named,
  //   - a row without a proposal offers only Edit and Drop, and says how to get a proposal,
  //   - Accept saves at once (POST /api/plan-proposal, action accept, the register version as expect) with Undo
  //     (POST /api/plan-undo with the changelog number); a 409 (changed since) is said in words and nothing is assumed,
  //   - Edit opens a form with the proposal's values; Accept from the form sends the owner's edits,
  //   - Decline opens a panel with a reason and Drop it, and Merge into any other plan; Escape closes it,
  //   - the keys: 1 Accept, 2 Edit, 3 Decline, 4 Merge (only with a candidate), nothing on a sorted plan,
  //   - nothing shows with features.plans.inbox off, or for a plan outside the Inbox,
  //   - the wiring: triage.js loads before plans.js, the server serves it and routes /api/plan-proposal through
  //     queue.mjs plan accept|decline|merge with --set-by owner, --expect-changed and the edits in a file; plans.js
  //     stays read only; no innerHTML; tokens only in the CSS.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  const R = require('../../../../plugin/scripts/orchestrator/lib/planProposal.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const triageJs = readFileSync(join(CLIENT, 'plans', 'triage.js'), 'utf8');
  const roadmapJs = readFileSync(join(CLIENT, 'plans', 'roadmap.js'), 'utf8');
  const css = readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8');
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const server = readFileSync(join(CLIENT, '..', 'queue-board.mjs'), 'utf8');
  // The Plans row edits live in queue-board/api/planEdits.mjs since SPLIT-1; the route line stays in queue-board.mjs.
  const planEdits = readFileSync(join(CLIENT, 'api', 'planEdits.mjs'), 'utf8');
  const plansJs = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');
  const workJs = readFileSync(join(CLIENT, 'plans', 'work.js'), 'utf8');

  type Post = Record<string, unknown>;

  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else if (k.startsWith('--')) e.style.setProperty(k, String(v));
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(typeof b === 'string' ? document.createTextNode(b) : (b as Node));
    return e;
  }

  const PROPOSAL = {
    at: '2026-11-20T08:00:00.000Z',
    by: 'claude',
    fields: {
      project: 'app',
      priority: 'now',
      now_category: ['important'],
      priority_reason: 'Rule 4: many readers ask for it.',
      maturity: 'investigated',
      size: 'M',
      summary: 'A dark theme for night reading.',
    },
    merge: ['PL-THEME'],
    outline: 'Problem: the white page at night.',
  };
  const plan = (o: Post = {}) => ({
    id: 'PL-DARK-MODE-1',
    title: 'Dark mode',
    summary: 'People read at night.',
    project: 'general',
    priority: 'later',
    maturity: 'idea',
    maturity_plan: 'idea',
    size: null,
    now_category: [],
    priority_reason: null,
    inbox: { by: 'owner', at: '2026-11-20T07:00:00.000Z' },
    proposal: PROPOSAL,
    ...o,
  });
  const DATA = {
    changed: '2026-11-20T08:30:00.000Z',
    projects: { general: { title: 'General' }, app: { title: 'App' } },
    entries: [plan(), { id: 'PL-THEME', title: 'Themes', priority: 'later', maturity: 'planned', inbox: null }],
  };

  /** triage.js in jsdom with the helpers plans.js gives it; `answer` is what the fake server says. */
  function setup({ on = true, p = plan() as any, answer = { ok: true, log: 9, message: 'Accepted.' } as any, fail = null as string | null } = {}) {
    const w: any = { QueuePlanView: V };
    new Function('window', triageJs)(w);
    const calls: { post: [string, Post][]; message: [string, boolean][]; undo: [string, () => void][]; refresh: number } = {
      post: [],
      message: [],
      undo: [],
      refresh: 0,
    };
    const st: any = {};
    const h: any = {
      el,
      featureOn: () => on,
      data: () => ({ ...DATA, entries: [p, DATA.entries[1]] }),
      triage: () => st,
      setTriage: (change: Post) => {
        Object.assign(st, change);
        redraw();
      },
      post: async (path: string, body: Post) => {
        calls.post.push([path, body]);
        if (fail) {
          const e: any = new Error(fail);
          e.status = 409;
          throw e;
        }
        return path === '/api/plan-undo' ? { ok: true, message: 'Undone (one change).' } : answer;
      },
      message: (t: string, error = false) => calls.message.push([t, error]),
      undoToast: (t: string, fn: () => void) => calls.undo.push([t, fn]),
      refresh: async () => {
        calls.refresh += 1;
      },
    };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    function redraw() {
      const b = w.QueuePlanTriage.block(h, p);
      root.replaceChildren(...(b ? [b] : []));
    }
    redraw();
    return { w, h, calls, root, st, redraw };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const button = (root: HTMLElement, text: string) =>
    [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').startsWith(text)) as HTMLButtonElement;

  describe('an Inbox row with a proposal', () => {
    it('reads "Claude suggests: ..." with the reason, the summary and the duplicate, before the buttons', () => {
      const { root } = setup();
      const g = root.querySelector('.plans-triage') as HTMLElement;
      expect(g.getAttribute('role')).toBe('group');
      const says = root.querySelector('.plans-triage-says') as HTMLElement;
      expect(says.textContent).toBe('Claude suggests: App · Now (important) · Investigated · size M');
      expect(g.getAttribute('aria-labelledby')).toBe(says.id);
      expect(root.querySelector('.plans-triage-because')?.textContent).toBe('Because: Rule 4: many readers ask for it.');
      expect(root.querySelector('.plans-triage-summary')?.textContent).toBe('New summary: A dark theme for night reading.');
      expect(root.querySelector('.plans-triage-merge')?.textContent).toBe('Looks like PL-THEME, Themes');
      expect(root.querySelector('details.plans-triage-outline summary')?.textContent).toBe('Suggested outline');
      // the words come before the buttons in reading order
      const all = [...g.querySelectorAll('.plans-triage-says, button')];
      expect(all[0]).toBe(says);
    });
    it('the buttons: Accept, Edit, Decline and Merge into PL-THEME, each with its key', () => {
      const { root } = setup();
      const b = [...root.querySelectorAll('.plans-triage-actions button')];
      expect(b.map((x) => x.getAttribute('data-action'))).toEqual(['accept', 'edit', 'decline', 'merge']);
      expect(b.map((x) => x.getAttribute('aria-keyshortcuts'))).toEqual(['1', '2', '3', '4']);
      expect(b[3].textContent).toMatch(/^Merge into PL-THEME/);
    });
    it('no Merge button without a duplicate', () => {
      const { root } = setup({ p: plan({ proposal: { ...PROPOSAL, merge: undefined } }) });
      expect(root.querySelector('[data-action="merge"]')).toBe(null);
    });
  });

  describe('a row without a proposal', () => {
    it('only Edit and Drop, and how to get a proposal', () => {
      const { root } = setup({ p: plan({ proposal: null }) });
      expect(root.querySelector('.plans-triage-says')?.textContent).toMatch(/No suggestion yet.*\/plans inbox/);
      const b = [...root.querySelectorAll('.plans-triage-actions button')];
      expect(b.map((x) => x.getAttribute('data-action'))).toEqual(['edit', 'decline']);
      expect(b.map((x) => (x.textContent ?? '').replace(/\d$/, ''))).toEqual(['Edit', 'Drop']);
      expect(b.map((x) => x.getAttribute('aria-keyshortcuts'))).toEqual(['2', '3']);
    });
    it('nothing outside the Inbox, and nothing with features.plans.inbox off', () => {
      expect(setup({ p: plan({ inbox: null }) }).root.querySelector('.plans-triage')).toBe(null);
      expect(setup({ on: false }).root.querySelector('.plans-triage')).toBe(null);
    });
  });

  describe('Accept', () => {
    it('saves at once with the register version, offers Undo, and Undo sends the changelog number', async () => {
      const { root, calls } = setup({ answer: { ok: true, log: 9, message: 'Accepted: PL-DARK-MODE-1 has left the inbox.' } });
      button(root, 'Accept').click();
      await flush();
      expect(calls.post[0]).toEqual(['/api/plan-proposal', { action: 'accept', id: 'PL-DARK-MODE-1', edits: {}, expect: DATA.changed }]);
      expect(calls.undo[0][0]).toBe('Accepted: PL-DARK-MODE-1 has left the inbox.');
      expect(calls.refresh).toBe(1);
      calls.undo[0][1]();
      await flush();
      expect(calls.post[1]).toEqual(['/api/plan-undo', { nr: [9] }]);
    });
    it('a refusal (for example 409, changed since) is said in words on the row', async () => {
      const { root, calls } = setup({ fail: 'The plan register has changed since. Look again.' });
      button(root, 'Accept').click();
      await flush();
      expect(calls.undo).toHaveLength(0);
      const err = root.querySelector('.plans-triage-error') as HTMLElement;
      expect(err.getAttribute('role')).toBe('alert');
      expect(err.textContent).toBe('Not saved: The plan register has changed since. Look again.');
    });
  });

  describe('Edit then accept', () => {
    it('opens a form with the proposal\'s values; Accept sends the owner\'s edits', async () => {
      const { root, calls } = setup();
      button(root, 'Edit').click();
      const form = root.querySelector('form.plans-triage-form') as HTMLFormElement;
      expect(form).toBeTruthy();
      const project = form.querySelector('select[name="project"]') as HTMLSelectElement;
      expect(project.value).toBe('app');
      expect((form.querySelector('select[name="priority"]') as HTMLSelectElement).value).toBe('now');
      expect((form.querySelector('select[name="maturity"]') as HTMLSelectElement).value).toBe('investigated');
      expect((form.querySelector('select[name="size"]') as HTMLSelectElement).value).toBe('M');
      expect((form.querySelector('textarea[name="summary"]') as HTMLTextAreaElement).value).toBe('A dark theme for night reading.');
      expect((form.querySelector('input[name="now_category"][value="important"]') as HTMLInputElement).checked).toBe(true);
      // every control has a label
      for (const c of form.querySelectorAll('select, textarea, input[type="text"]'))
        expect(form.querySelector(`label[for="${c.id}"]`)).toBeTruthy();
      const size = form.querySelector('select[name="size"]') as HTMLSelectElement;
      size.value = 'L';
      size.dispatchEvent(new Event('change'));
      form.dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
      const [path, body] = calls.post[0];
      expect(path).toBe('/api/plan-proposal');
      expect(body).toMatchObject({ action: 'accept', id: 'PL-DARK-MODE-1', expect: DATA.changed });
      expect(body.edits).toMatchObject({ project: 'app', priority: 'now', now_category: ['important'], maturity: 'investigated', size: 'L', summary: 'A dark theme for night reading.' });
    });
    it('without a proposal the form starts from the plan as it is; Cancel and Escape close it', () => {
      const { root, st } = setup({ p: plan({ proposal: null }) });
      button(root, 'Edit').click();
      const form = root.querySelector('form.plans-triage-form') as HTMLFormElement;
      expect((form.querySelector('select[name="project"]') as HTMLSelectElement).value).toBe('general');
      expect((form.querySelector('select[name="priority"]') as HTMLSelectElement).value).toBe('later');
      // the categories only show for Now
      expect(form.querySelector('input[name="now_category"]')).toBe(null);
      form.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(st.edit).toBe(null);
    });
  });

  describe('Decline and Merge', () => {
    it('Decline opens a reason and Drop it; it sends the reason', async () => {
      const { root, calls } = setup({ answer: { ok: true, log: 10, message: 'Declined: dropped.' } });
      button(root, 'Decline').click();
      const panel = root.querySelector('.plans-triage-decline') as HTMLElement;
      const reason = panel.querySelector('input[name="reason"]') as HTMLInputElement;
      expect(panel.querySelector(`label[for="${reason.id}"]`)).toBeTruthy();
      reason.value = 'Not for this product.';
      reason.dispatchEvent(new Event('input'));
      button(panel, 'Drop it').click();
      await flush();
      expect(calls.post[0]).toEqual(['/api/plan-proposal', { action: 'decline', id: 'PL-DARK-MODE-1', reason: 'Not for this product.', expect: DATA.changed }]);
      expect(calls.undo).toHaveLength(1);
    });
    it('the panel can merge into any other plan, the duplicate first', async () => {
      const { root, calls } = setup();
      button(root, 'Decline').click();
      const sel = root.querySelector('select[name="merge-to"]') as HTMLSelectElement;
      expect([...sel.options].map((o) => o.value)).toEqual(['PL-THEME']);
      button(root.querySelector('.plans-triage-decline') as HTMLElement, 'Merge').click();
      await flush();
      expect(calls.post[0]).toEqual(['/api/plan-proposal', { action: 'merge', id: 'PL-DARK-MODE-1', to: 'PL-THEME', expect: DATA.changed }]);
    });
    it('Merge into PL-THEME on the row merges at once, with Undo', async () => {
      const { root, calls } = setup({ answer: { ok: true, log: 11, message: 'Merged.' } });
      button(root, 'Merge into PL-THEME').click();
      await flush();
      expect(calls.post[0][1]).toMatchObject({ action: 'merge', to: 'PL-THEME' });
      expect(calls.undo).toHaveLength(1);
    });
    it('Escape closes the panel', () => {
      const { root, st } = setup();
      button(root, 'Decline').click();
      (root.querySelector('.plans-triage-decline') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(st.decline).toBe(null);
    });
  });

  describe('the keys', () => {
    it('1 Accept, 2 Edit, 3 Decline, 4 Merge; 1 and 4 do nothing without a proposal or a duplicate', async () => {
      let s = setup();
      expect(s.w.QueuePlanTriage.key(s.h, s.h.data().entries[0], '2')).toBe(true);
      expect(s.st.edit?.id).toBe('PL-DARK-MODE-1');
      expect(s.w.QueuePlanTriage.key(s.h, s.h.data().entries[0], '3')).toBe(true);
      expect(s.st.decline?.id).toBe('PL-DARK-MODE-1');
      expect(s.w.QueuePlanTriage.key(s.h, s.h.data().entries[0], '1')).toBe(true);
      await flush();
      expect(s.calls.post[0][1]).toMatchObject({ action: 'accept' });
      s = setup({ p: plan({ proposal: null }) });
      expect(s.w.QueuePlanTriage.key(s.h, s.h.data().entries[0], '1')).toBe(false);
      expect(s.w.QueuePlanTriage.key(s.h, s.h.data().entries[0], '4')).toBe(false);
      s = setup({ p: plan({ inbox: null }) });
      expect(s.w.QueuePlanTriage.key(s.h, s.h.data().entries[0], '2')).toBe(false);
    });
    it('work.js sends the number keys on the Roadmap to the triage of the row with focus', () => {
      expect(workJs).toMatch(/h\.triageKey\?\.\(/);
    });
  });

  describe('the server call', () => {
    it('boardCall checks the body and builds the queue.mjs call with --set-by owner and --expect-changed', () => {
      const ok = R.boardCall({ action: 'accept', id: 'PL-DARK-MODE-1', edits: { size: 'L' }, expect: DATA.changed });
      expect(ok.error).toEqual([]);
      expect(ok.file).toEqual({ size: 'L' });
      expect(ok.args('/tmp/x.json')).toEqual([
        'plan', 'accept', 'PL-DARK-MODE-1', '--file', '/tmp/x.json', '--set-by', 'owner', '--by', 'theBoard', '--json',
        '--expect-changed', DATA.changed,
      ]);
      const d = R.boardCall({ action: 'decline', id: 'PL-DARK-MODE-1', reason: 'No.' });
      expect(d.file).toEqual({ reason: 'No.' });
      expect(d.args('/f')).toEqual(['plan', 'decline', 'PL-DARK-MODE-1', '--file', '/f', '--set-by', 'owner', '--by', 'theBoard', '--json']);
      const m = R.boardCall({ action: 'merge', id: 'PL-DARK-MODE-1', to: 'PL-THEME' });
      expect(m.file).toBe(null);
      expect(m.args(null)).toEqual(['plan', 'merge', 'PL-DARK-MODE-1', '--into', 'PL-THEME', '--set-by', 'owner', '--by', 'theBoard', '--json']);
      for (const bad of [
        { action: 'apply', id: 'PL-A' },
        { action: 'accept', id: '--all' },
        { action: 'accept', id: 'PL-A', edits: 'x' },
        { action: 'accept', id: 'PL-A', edits: { title: 'x' } },
        { action: 'merge', id: 'PL-A' },
        { action: 'merge', id: 'PL-A', to: 'PL-A' },
        { action: 'decline', id: 'PL-A', reason: 7 },
        { action: 'accept', id: 'PL-A', expect: 'yesterday' },
      ])
        expect(R.boardCall(bad).error.length).toBeGreaterThan(0);
    });
  });

  describe('the wiring', () => {
    const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    it('triage.js loads before plans.js and is served; plans.js and roadmap.js wire it in; plans.js stays read only', () => {
      expect(html.indexOf('/plans/triage.js')).toBeGreaterThan(0);
      expect(html.indexOf('/plans/plans.js')).toBeGreaterThan(html.indexOf('/plans/triage.js'));
      expect(server).toMatch(/'\/plans\/triage\.js': \[path\.join\('plans', 'triage\.js'\)/);
      expect(plansJs).toMatch(/window\.QueuePlanTriage/);
      expect(roadmapJs).toMatch(/h\.triageBlock\?\.\(/);
      expect(plansJs).not.toMatch(/method:\s*'POST'/);
      const urls = [...code(triageJs).matchAll(/'(\/api\/[a-z-]+)'/g)].map((m) => m[1]);
      expect([...new Set(urls)].sort()).toEqual(['/api/plan-proposal', '/api/plan-undo']);
    });
    it('the server: the route through the write guard, the module switch, the edits in a file, queue.mjs', () => {
      expect(server).toMatch(/filePath === '\/api\/plan-proposal'\) return planProposal\(b\)/);
      const fn = planEdits.slice(planEdits.indexOf('async function planProposal'), planEdits.indexOf('// ---- Multi select'));
      expect(fn).toMatch(/FEATURES\['plans\.inbox'\]/);
      expect(fn).toMatch(/PROPOSALS\.boardCall\(b\)/);
      expect(fn).toMatch(/fs\.rmSync\(tmp/);
      expect(fn).toMatch(/planWriteAnswer\(/);
      expect(fn).not.toMatch(/renameSync|PLAN_FILE|writeFileSync\(PLAN/);
    });
    it('no innerHTML in triage.js; tokens only in its CSS', () => {
      expect(code(triageJs)).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|eval\(/);
      const start = css.indexOf('/* ---- Inbox proposals');
      expect(start).toBeGreaterThan(0);
      expect(css.slice(start)).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
  });
});
