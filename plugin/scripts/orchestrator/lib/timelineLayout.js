// =============================================================
// timelineLayout.js: the pure layout of the board's Timeline tab (roadmap TIDSLINJE T-A; plans: gantt investigation
// 2026-11-18, sections 4 and 6).
//
// Input is what GET /api/schedule sends (lib/queueTimeline.js): the schedule from lib/queueSchedule.js as it is, the
// tasks that ran in the last day, and the project of each task. Nothing here plays the queue or knows a queue rule; it
// only turns times into rows, lanes and pixels, and into the table for screen readers:
//   - windowOf, scale, ticks: the time axis. It starts at the earliest ran or running start (at most a day back) and
//     ends an hour after the plan, at most at now + the horizon (board.timelineHorizonDays).
//   - packLanes: overlapping bars of one row go to separate lanes (first free lane).
//   - buildRows: the ran and running part first, then one row per focus step in the schedule's order (rest last) or
//     one per project (board.timelineRows). A task that starts after the horizon is counted (later), not drawn.
//   - layout: the y of each row and the geometry of each bar (lanes packed in pixels, labels counted): the band of a planned bar (start + low to start + high),
//     a wait on the owner as its own segment, the phases of a ran bar (track, review).
//   - stopsOf (BOARD-TL-PARK-1): a running row whose agent stopped (parked, or in review with no open attempt) is
//     drawn as a ran bar: its ran part ends at the last attempt's end (else delivered), then a light review or parked
//     phase to now; its label says "parked since ..." with the reason's first words. queueTimeline.js sends it as `stops`.
//   - tableRows: the same tasks as a table, with relative times only.
//   - bandOf, stepTable (T-C): a focus step's P50 to P85 band from the payload's `uncertainty` (a step row's end is
//     then the band's P50 and it gets `likelyBy`), and the step table with the same numbers. A task never gets one,
//     and a planned bar in a step with a band drops its own whisker (bandX0/bandX1); `bandAfterBars` marks a band
//     that starts after the step's last bar.
// HONESTY: no text here gives a clock time for one task (the measured spread per task is a factor 2.5 to 3); a step's
// end is the only time the renderer may show as "around".
//
// The file is both a CommonJS module (the tests) and a script in the browser (queue-board.mjs serves it as
// /timelineLayout.js and it sets window.QueueTimelineLayout), so the board uses exactly the tested code.
// Drawn by queue-board/board/timeline.js. Tested in lib/__tests__/timelineLayout.test.ts.
// =============================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QueueTimelineLayout = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  /** The horizon when the setting is missing or not a number, and its bounds (board.timelineHorizonDays). */
  const HORIZON = Object.freeze({ standard: 3, min: 1, max: 31 });
  /** How far back the ran part reaches at most, and the margin before now when nothing ran. */
  const LOOKBACK = DAY;
  const MARGIN = HOUR;
  /** TIMELINE-CALM-1: how far back the finished work reaches, per choice (`past`), with its words; no choice is the day. */
  const PAST = Object.freeze({
    recent: Object.freeze({ back: 6 * HOUR, words: 'last 6 hours' }),
    day: Object.freeze({ back: LOOKBACK, words: 'last day' }),
  });
  const pastOf = (past) => (past === 'recent' ? PAST.recent : PAST.day);
  /** The axis shows at least this far ahead of now, even for an empty or short plan. */
  const AHEAD_MIN = 6 * HOUR;
  /** A bar's label: about this many pixels per character (the ids are short and in the small text size), the gap
   * between a bar and its label, and the least gap between two bars (labels counted) in one lane. */
  const TEXT_PX = 7;
  const LABEL_GAP = 4;
  const LANE_GAP = 6;
  /** The least distance between two ticks on the axis, in pixels. */
  const MIN_TICK_PX = 56;
  /** The tick steps tried in order, in hours (the first that keeps MIN_TICK_PX wins). */
  const TICK_STEPS = [1, 2, 3, 6, 12, 24, 48, 168];
  /** Row geometry in pixels: the row's title line, one lane, the gap after a row. */
  const SIZE = Object.freeze({ head: 22, lane: 26, gap: 10, bar: 16 });

  /**
   * "15 min", "2.5 h", "3 d": a rough length. The same text as queueSchedule.roughDuration (a test locks it), copied
   * because that file is not a browser script.
   */
  function roughDuration(min) {
    const m = Math.max(0, Number(min) || 0);
    const five = Math.max(5, Math.round(m / 5) * 5);
    if (five < 60) return `${five} min`;
    if (m < 48 * 60) return `${Math.round((m / 60) * 2) / 2} h`;
    return `${Math.round(m / 1440)} d`;
  }

  /** "now", "in about 2 h" or "about 3 h ago": a moment relative to now, never a clock time. */
  function relativeText(ms, now) {
    const d = ms - now;
    if (Math.abs(d) < 5 * MIN) return 'now';
    return d > 0 ? `in about ${roughDuration(d / MIN)}` : `about ${roughDuration(-d / MIN)} ago`;
  }

  /** The horizon in days: a whole number 1 to 31; anything that is not a number gives 3. */
  function horizonDays(v) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (!Number.isFinite(n)) return HORIZON.standard;
    return Math.min(HORIZON.max, Math.max(HORIZON.min, Math.round(n)));
  }

  const ms = (v) => {
    const x = Date.parse(v ?? '');
    return Number.isFinite(x) ? x : null;
  };

  /**
   * TIMELINE-CALM-1: the finished tasks the choice `past` ('recent' or 'day') shows, by when they ended: { shown, hidden }
   * (hidden: how many the payload has besides). Only finished work is left out; what runs, waits or is planned never is.
   */
  function finishedIn(d, past) {
    const from = (ms(d?.schedule?.now) ?? Date.now()) - pastOf(past).back;
    const ran = d?.ran ?? [];
    const shown = past === 'recent' ? ran.filter((r) => (ms(r.end) ?? from) >= from) : ran;
    return { shown, hidden: ran.length - shown.length };
  }

  /**
   * The time window: { from, to, now, horizonEnd } in ms. With option.past 'recent' it starts at most 6 hours back. horizonEnd is now + the horizon: a task that starts after it
   * is counted, not drawn. `to` is where the axis ends: an hour after the farthest drawn reach (a bar's end or band, a
   * step's end), up to the whole hour, at least AHEAD_MIN after now and at most horizonEnd. So a plan of a few hours
   * fills the chart instead of the first eighth of a 3-day axis.
   */
  function windowOf(d, option = {}) {
    const s = d?.schedule ?? {};
    const now = ms(s.now) ?? Date.now();
    const starts = [
      ...finishedIn(d, option.past).shown.map((r) => ms(r.start)),
      ...(s.tasks ?? []).filter((r) => r.running).map((r) => ms(r.start)),
    ].filter((x) => x != null);
    const from = starts.length ? Math.max(now - pastOf(option.past).back,Math.min(Math.min(...starts), now - MARGIN)) : now - MARGIN;
    const horizonEnd = now + horizonDays(option.horizonDays) * DAY;
    let reachEnd = now;
    for (const r of s.tasks ?? []) {
      const st = ms(r.start);
      if (st == null || st >= horizonEnd) continue;
      const e = ms(r.end) ?? st;
      const high = r.band?.high_min != null ? st + r.band.high_min * MIN : e;
      reachEnd = Math.max(reachEnd, e, high);
    }
    for (const st of s.steps ?? []) {
      const e = ms(st.p50_end);
      if (e != null && e <= horizonEnd) reachEnd = Math.max(reachEnd, e);
    }
    // T-C: a step's band reaches to its P85 (up to the horizon, where it is cut).
    for (const b of bandSteps(d)) {
      const e = ms(b.p85_end);
      if (e != null) reachEnd = Math.max(reachEnd, Math.min(e, horizonEnd));
    }
    // `fill` (the Weeks and Months ranges): the axis always spans the whole horizon, however short the plan is.
    const to = option.fill === true ? horizonEnd : Math.min(horizonEnd, Math.max(now + AHEAD_MIN, Math.ceil((reachEnd + MARGIN) / HOUR) * HOUR));
    return { from, to, now, horizonEnd };
  }

  /**
   * T-C: the band per focus step (lib/scheduleUncertainty.js, in the payload as `uncertainty`), or [] when it is off or
   * there was too little data. Only steps have a band; a task never gets one (owner question 6).
   */
  function bandSteps(d) {
    const u = d?.uncertainty;
    return u && u.enough === true && Array.isArray(u.steps) ? u.steps : [];
  }

  /** The band of one schedule step: matched by its number, or by its title for the rest and the whole queue. */
  function bandOf(d, st) {
    return (
      bandSteps(d).find((b) => (st.step != null ? b.step === st.step : b.step == null && b.title === st.title)) ?? null
    );
  }

  /** The linear scale from the window to 0..width pixels, clamped (one decimal, so the SVG stays small). */
  function scale(w, width) {
    const span = Math.max(1, w.to - w.from);
    const x = (t) => Math.round(Math.min(width, Math.max(0, ((t - w.from) / span) * width)) * 10) / 10;
    return { x, width, from: w.from, to: w.to, now: w.now };
  }

  // One formatter per time zone (the browser's own when tz is undefined).
  const formatters = new Map();
  function partsOf(t, tz) {
    const key = tz ?? '';
    if (!formatters.has(key))
      formatters.set(
        key,
        new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', hour: '2-digit', hourCycle: 'h23' }),
      );
    const p = {};
    for (const x of formatters.get(key).formatToParts(new Date(t))) p[x.type] = x.value;
    return { weekday: p.weekday, day: p.day, hour: Number(p.hour) % 24 };
  }

  /**
   * The ticks of the axis: { ms, label, major }. Whole hours in `tz` (the browser's by default), every `step` hours,
   * the step the first of TICK_STEPS that keeps MIN_TICK_PX between ticks. Midnight is major and says the day
   * ("Mon 23"), the rest the hour ("14:00").
   */
  function ticks(w, width, option = {}) {
    const span = Math.max(1, w.to - w.from);
    const perHour = (HOUR / span) * width;
    const step = TICK_STEPS.find((h) => h * perHour >= MIN_TICK_PX) ?? TICK_STEPS[TICK_STEPS.length - 1];
    const out = [];
    let dayIndex = 0;
    for (let t = Math.ceil(w.from / HOUR) * HOUR; t <= w.to; t += HOUR) {
      const p = partsOf(t, option.tz);
      const midnight = p.hour === 0;
      const take = step < 24 ? p.hour % step === 0 : midnight && dayIndex % (step / 24) === 0;
      if (midnight) dayIndex += 1;
      if (!take) continue;
      out.push({
        ms: t,
        major: midnight,
        label: midnight ? `${p.weekday} ${p.day}` : `${String(p.hour).padStart(2, '0')}:00`,
      });
    }
    return out;
  }

  /** Puts overlapping items ({ s, e }) in separate lanes: { items (with lane), lanes }. */
  function packLanes(items) {
    const sorted = [...items].sort((x, y) => x.s - y.s || x.e - y.e);
    const ends = [];
    const out = sorted.map((it) => {
      let lane = ends.findIndex((end) => end <= it.s);
      if (lane < 0) lane = ends.push(0) - 1;
      ends[lane] = Math.max(it.e, it.s + 1);
      return { ...it, lane };
    });
    return { items: out, lanes: ends.length };
  }

  /** The item of a planned task: start, end, the band in ms, and the owner wait. */
  function plannedItem(r) {
    const s = ms(r.start);
    const e = ms(r.end);
    const low = r.band?.low_min ?? r.minutes;
    const high = r.band?.high_min ?? r.minutes;
    return {
      id: r.id,
      title: r.title ?? '',
      class: r.class ?? null,
      kind: 'planned',
      s,
      e,
      band: { low: s + low * MIN, high: s + high * MIN, label: r.band?.label ?? 'rough' },
      waitsOnYou: r.waits_on_you === true,
      step: r.step ?? null,
    };
  }

  /** The item of a running task: started, expected end, remaining minutes, over its estimate. */
  function runningItem(r) {
    const s = ms(r.start);
    return {
      id: r.id,
      title: r.title ?? '',
      class: r.class ?? null,
      kind: 'running',
      s,
      e: ms(r.end),
      remaining: r.remaining_min ?? 0,
      over: r.over_estimate === true,
      band: { low: s + (r.band?.low_min ?? 0) * MIN, high: s + (r.band?.high_min ?? 0) * MIN, label: r.band?.label ?? 'rough' },
    };
  }

  /** The statuses the schedule plays as running (queueSchedule.js RUNNING). */
  const LIVE = new Set(['running', 'review', 'picked']);
  /** How many words of a park reason the label shows. */
  const REASON_WORDS = 6;

  /** A moment as ms: an ISO text or a number, else null. */
  const msAny = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : ms(v));

  /**
   * BOARD-TL-PARK-1: what the Timeline must know about a task the schedule plays as running (running, review, picked)
   * whose agent may have stopped: { [id]: { parked: { at, to, reason } | null, ended, delivered, open } }. ended is the
   * last attempt's end, open says an attempt has not ended. queueTimeline.js puts it in the payload as `stops`; nothing
   * else of the task goes to the board.
   */
  function stopsOf(tasks) {
    const out = {};
    for (const o of tasks ?? []) {
      if (!o || o.id == null || !LIVE.has(o.status)) continue;
      const list = Array.isArray(o.attempts) ? o.attempts.filter((x) => x && typeof x === 'object') : [];
      const last = list.length ? list[list.length - 1] : null;
      const p = o.parked && typeof o.parked === 'object' ? o.parked : null;
      out[o.id] = {
        parked: p ? { at: p.at ?? null, to: p.to ?? null, reason: typeof p.reason === 'string' ? p.reason : '' } : null,
        ended: last?.ended ?? null,
        delivered: o.delivered ?? null,
        open: list.some((x) => x.state !== 'ended'),
      };
    }
    return out;
  }

  /** The first REASON_WORDS words of a park reason ("" for none). */
  function reasonWords(text) {
    const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
    return words.length > REASON_WORDS ? `${words.slice(0, REASON_WORDS).join(' ')} ...` : words.join(' ');
  }

  /**
   * BOARD-TL-PARK-1: a running row whose agent stopped, as a ran item that ends at now, or null when it still runs.
   * Parked (a park whose `to` is not past) or in review with no open attempt. Its ran part ends at the last attempt's
   * end, else at delivered; the time after is a light phase (review, then parked from the park on). With no ran part at
   * all the item has no phases: only its label is drawn.
   */
  function stoppedItem(r, st, now) {
    if (!st || typeof st !== 'object') return null;
    const to = msAny(st.parked?.to);
    const parked = st.parked && !(to != null && to <= now) ? st.parked : null;
    if (!parked && !(r.status === 'review' && st.open !== true)) return null;
    const s = ms(r.start);
    const end = msAny(st.ended) ?? msAny(st.delivered);
    const ranEnd = s != null && end != null && end > s ? Math.min(end, now) : null;
    return {
      id: r.id,
      title: r.title ?? '',
      class: r.class ?? null,
      kind: 'ran',
      stop: parked ? 'parked' : 'review',
      s: ranEnd != null ? s : now,
      e: now,
      delivered: null,
      ranEnd,
      parkedAt: parked ? msAny(parked.at) : null,
      reason: parked ? reasonWords(parked.reason) : '',
    };
  }

  /** The item of a task that ran: start, delivered (end of the track phase), end. */
  function ranItem(r) {
    return {
      id: r.id,
      title: r.title ?? '',
      class: r.class ?? null,
      kind: 'ran',
      s: ms(r.start),
      e: ms(r.end),
      delivered: ms(r.delivered),
    };
  }

  /** How far an item reaches on the axis (its band or wait included), for the lane packing. */
  function reach(it, now) {
    const s = it.waitsOnYou ? Math.min(it.s, now) : it.s;
    const e = it.kind === 'ran' ? it.e : Math.max(it.e, it.band?.high ?? it.e);
    return { s, e };
  }

  /** Lanes for the drawn items of a row (the later ones are kept for the table only). */
  function withLanes(group, now) {
    const packed = packLanes(group.items.map((it, i) => ({ i, ...reach(it, now) })));
    const items = packed.items.map((p) => ({ ...group.items[p.i], lane: p.lane }));
    return { ...group, items, lanes: packed.lanes };
  }

  /**
   * The rows: [{ key, kind: 'ran'|'step'|'project', title, items, laterItems, later, unscheduled, end, lanes }].
   * by 'step' (default), 'project' or 'status' (then the ran and running part is split by status too); past 'recent'
   * leaves out what finished more than 6 hours ago (finishedIn).
   */
  function buildRows(d, option = {}) {
    const s = d?.schedule ?? {};
    const w = windowOf(d, option);
    const now = w.now;
    const by = option.by === 'project' ? 'project' : 'step';
    const rows = [];

    const ranItems = [
      ...finishedIn(d, option.past).shown.map(ranItem),
      ...(s.tasks ?? []).filter((r) => r.running).map((r) => stoppedItem(r, d?.stops?.[r.id], now) ?? runningItem(r)),
    ].filter((it) => it.s != null && it.e != null);
    ranItems.sort((x, y) => x.s - y.s || x.id.localeCompare(y.id));
    if (ranItems.length)
      rows.push({ key: 'ran', kind: 'ran', title: 'Ran and running', items: ranItems, laterItems: [], later: 0, unscheduled: 0, end: null });

    const planned = (s.tasks ?? []).filter((r) => !r.running).map(plannedItem).filter((it) => it.s != null && it.e != null);
    planned.sort((x, y) => x.s - y.s || x.id.localeCompare(y.id));
    const split = (items) => ({ items: items.filter((it) => it.s < w.horizonEnd), laterItems: items.filter((it) => it.s >= w.horizonEnd) });

    // By status: one row per status that has tasks, with the count in its title. What cannot start has its own list.
    if (option.by === 'status') {
      const groups = [
        ['done', `Done, ${pastOf(option.past).words}`, ranItems.filter((it) => it.kind === 'ran' && !it.stop)],
        ['running', 'Running', ranItems.filter((it) => it.kind === 'running')],
        ['review', 'In review', ranItems.filter((it) => it.stop === 'review')],
        ['parked', 'On hold', ranItems.filter((it) => it.stop === 'parked')],
        ['waits', 'Waiting on you', planned.filter((it) => it.waitsOnYou)],
        ['planned', 'Planned', planned.filter((it) => !it.waitsOnYou)],
      ];
      return groups
        .filter(([, , items]) => items.length)
        .map(([id, title, items]) => {
          const parts = split(items);
          return withLanes({ key: `status:${id}`, kind: 'status', title: `${title} (${items.length})`, ...parts, later: parts.laterItems.length, unscheduled: 0, end: null }, now);
        });
    }

    if (by === 'step') {
      const steps = s.steps ?? [];
      const whole = steps.length === 1 && steps[0].stage == null && steps[0].title === 'the whole queue';
      for (const st of steps) {
        const mine = planned.filter((it) => (it.step ?? null) === (st.step ?? null));
        if (!mine.length && !st.unscheduled) continue;
        // T-C: with a band, the step's end is the band's P50 (the plan played many times) and likelyBy its P85;
        // without one, the plan's own end and no likelyBy.
        const band = bandOf(d, st);
        const end = band ? ms(band.p50_end) : ms(st.p50_end);
        rows.push({
          key: `step:${st.step ?? 'rest'}`,
          kind: 'step',
          title: st.step == null ? (whole ? 'Planned' : 'Rest') : `${st.step + 1} ${st.title ?? ''}`.trim(),
          // T-B: the focus step itself (its key in focus.order, its 0-based number and its name), for the drag.
          stage: st.stage ?? null,
          step: st.step ?? null,
          name: st.title ?? '',
          ...split(mine),
          later: mine.filter((it) => it.s >= w.horizonEnd).length,
          unscheduled: st.unscheduled ?? 0,
          tasks: st.tasks ?? mine.length,
          end: end != null && end <= w.horizonEnd ? end : null,
          likelyBy: band ? ms(band.p85_end) : null,
        });
      }
    } else {
      const pid = (id) => d?.projects?.[id] ?? 'without-project';
      const title = (p) => d?.projectTitles?.[p] ?? (p === 'without-project' ? 'Without project' : p);
      const order = [];
      const per = new Map();
      for (const it of planned) {
        const p = pid(it.id);
        if (!per.has(p)) {
          per.set(p, []);
          order.push(p);
        }
        per.get(p).push(it);
      }
      const cannot = new Map();
      for (const u of s.unscheduled ?? []) {
        const p = pid(u.id);
        cannot.set(p, (cannot.get(p) ?? 0) + 1);
        if (!per.has(p)) {
          per.set(p, []);
          order.push(p);
        }
      }
      for (const p of order) {
        const mine = per.get(p);
        rows.push({
          key: `project:${p}`,
          kind: 'project',
          title: title(p),
          ...split(mine),
          later: mine.filter((it) => it.s >= w.horizonEnd).length,
          unscheduled: cannot.get(p) ?? 0,
          end: null,
        });
      }
    }
    return rows.map((r) => withLanes(r, now));
  }

  /** The words for one bar (its aria-label and tooltip). Never a clock time. */
  function labelOf(it, now) {
    const head = `${it.id}${it.title ? ` ${it.title}` : ''}`;
    if (it.stop) return `${head}: ${stopWords(it, now)}${it.ranEnd != null ? `, ran about ${roughDuration((it.ranEnd - it.s) / MIN)}` : ''}`;
    if (it.kind === 'ran') return `${head}: ran, took about ${roughDuration((it.e - it.s) / MIN)}`;
    if (it.kind === 'running')
      return `${head}: running, ${it.over ? 'over its estimate' : `about ${roughDuration(it.remaining)} left (rough)`}`;
    return `${head}: starts ${relativeText(it.s, now)}, ${it.band.label}${it.waitsOnYou ? ', waits on you first' : ''}`;
  }

  /** "parked since about 2 d ago (reason words)" or "waits for review, no agent": a stopped item's state. */
  function stopWords(it, now) {
    if (it.stop === 'review') return 'waits for review, no agent';
    const since = it.parkedAt != null ? ` since ${relativeText(it.parkedAt, now)}` : '';
    return `parked${since}${it.reason ? ` (${it.reason})` : ''}`;
  }

  /** The width of a bar's label in pixels (an estimate: TEXT_PX per character). */
  function textWidth(text) {
    return String(text ?? '').length * TEXT_PX;
  }

  /**
   * Where a bar's label (its id) goes: inside the bar at its start when it fits, else after the bar and its band, else
   * (at the right edge) before the bar. { x, inside }.
   */
  function textOf(b, width) {
    const start = Math.max(b.wait ? b.wait.x0 : b.x0, 0);
    const tw = textWidth(b.id);
    // A running bar has two fills (the part that ran, the rough rest): the label sits on one of them only, so its
    // color can match that part (`on`); the ran part first, as for a bar that ran.
    if (b.kind === 'running') {
      if (b.nowX - (start + LABEL_GAP) >= tw + 2) return { x: start + LABEL_GAP, inside: true, on: 'ran' };
      if (b.x1 - (b.nowX + LABEL_GAP) >= tw + 2) return { x: b.nowX + LABEL_GAP, inside: true, on: 'rest' };
    }
    // A finished or stopped bar's label sits inside only on its ran (dark) part, never on the light review or parked part.
    const inner = b.kind === 'ran' ? (b.phases.find((p) => p.phase === 'track')?.x1 ?? b.x0) : b.x1;
    if (b.kind !== 'running' && inner - (start + LABEL_GAP) >= tw + 2) return { x: start + LABEL_GAP, inside: true };
    const after = Math.max(b.x1, b.bandX1 ?? 0) + LABEL_GAP;
    if (after + tw <= width) return { x: after, inside: false };
    return { x: Math.max(0, Math.min(b.x0, start) - LABEL_GAP - tw), inside: false };
  }

  /**
   * The geometry: { height, groups: [{ key, kind, title, y, h, lanes, end, endX, later, unscheduled }], bars: [...] }.
   * A bar: { id, title, class, kind, x0, x1, y, h, lane, label, text { x, inside }, clippedLeft, clippedRight } plus
   * bandX0/bandX1 (planned, running), wait { x0, x1 } (planned that waits on the owner), nowX (running), phases
   * [{ phase, x0, x1 }] (ran).
   */
  function layout(rows, sc) {
    const groups = [];
    const bars = [];
    let y = 0;
    for (const r of rows) {
      // The lanes are packed here in pixels, with a label outside its bar counted, so two short bars never put their
      // labels over each other (buildRows' lanes in time are only the first guess and are not used for drawing).
      const mine = r.items.map((it) => barOf(it, r, sc));
      const packed = packLanes(
        mine.map((b, i) => {
          const left = Math.min(b.x0, b.wait ? b.wait.x0 : b.x0, b.text.x);
          const right = Math.max(b.x1, b.bandX1 ?? b.x1, b.text.inside ? b.x1 : b.text.x + textWidth(b.id));
          return { i, s: left, e: right + LANE_GAP };
        }),
      );
      const lanes = Math.max(1, packed.lanes);
      const h = SIZE.head + lanes * SIZE.lane + SIZE.gap;
      const band =
        r.end != null && r.likelyBy != null
          ? { x0: sc.x(r.end), x1: sc.x(Math.min(r.likelyBy, sc.to)), clipped: r.likelyBy > sc.to }
          : null;
      // T-C follow-up: the band starts after the step's last planned bar (the board explains why in one line).
      const lastBar = Math.max(-Infinity, ...mine.filter((b) => b.kind === 'planned').map((b) => b.x1));
      groups.push({
        key: r.key,
        kind: r.kind,
        title: r.title,
        stage: r.stage ?? null,
        step: r.step ?? null,
        name: r.name ?? '',
        y,
        h,
        lanes: packed.lanes,
        end: r.end,
        endX: r.end == null ? null : sc.x(r.end),
        // T-C: the band from P50 to P85 in pixels (cut at the axis end: clipped), or null.
        likelyBy: r.likelyBy ?? null,
        band,
        bandAfterBars: band != null && Number.isFinite(lastBar) && band.x0 > lastBar,
        later: r.later,
        unscheduled: r.unscheduled,
      });
      for (const p of packed.items) {
        const b = mine[p.i];
        b.lane = p.lane;
        b.y = y + SIZE.head + p.lane * SIZE.lane + (SIZE.lane - SIZE.bar) / 2;
        bars.push(b);
      }
      y += h;
    }
    return { height: y, groups, bars };
  }

  /** One bar's x geometry, words and label place (layout adds the lane and y). */
  function barOf(it, r, sc) {
    const b = {
      id: it.id,
      title: it.title,
      class: it.class,
      kind: it.kind,
      row: r.key,
      x0: sc.x(it.s),
      x1: sc.x(it.e),
      y: 0,
      h: SIZE.bar,
      label: labelOf(it, sc.now),
      clippedLeft: it.s < sc.from,
      clippedRight: it.e > sc.to,
    };
    if (it.kind === 'planned') {
      // T-C follow-up: in a step row with its own band (P50 to P85) the bar draws no per-task whisker, since the
      // step's band already shows that doubt; without one (setting off, too few samples) the whisker stays.
      if (r.likelyBy == null) {
        b.bandX0 = sc.x(it.band.low);
        b.bandX1 = sc.x(it.band.high);
      }
      b.wait = it.waitsOnYou ? { x0: sc.x(sc.now), x1: sc.x(it.s) } : null;
    }
    if (it.kind === 'running') {
      b.nowX = sc.x(sc.now);
      b.over = it.over;
      b.bandX0 = sc.x(Math.max(sc.now, it.band.low));
      b.bandX1 = sc.x(Math.max(sc.now, it.band.high));
    }
    if (it.stop) {
      // BOARD-TL-PARK-1: the ran part to its end, then review (light) and, from the park on, parked (light) to now.
      b.stop = it.stop;
      b.phases = [];
      if (it.ranEnd != null) {
        b.phases.push({ phase: 'track', x0: sc.x(it.s), x1: sc.x(it.ranEnd) });
        const from =
          it.stop !== 'parked' ? it.e : it.parkedAt != null ? Math.min(Math.max(it.parkedAt, it.ranEnd), it.e) : it.ranEnd;
        if (it.stop === 'review' || from > it.ranEnd) b.phases.push({ phase: 'review', x0: sc.x(it.ranEnd), x1: sc.x(it.stop === 'review' ? it.e : from) });
        if (it.stop === 'parked' && from < it.e) b.phases.push({ phase: 'parked', x0: sc.x(from), x1: sc.x(it.e) });
      }
    } else if (it.kind === 'ran') {
      const cut = it.delivered != null && it.delivered > it.s && it.delivered < it.e ? it.delivered : it.e;
      b.phases = [{ phase: 'track', x0: sc.x(it.s), x1: sc.x(cut) }];
      if (cut < it.e) b.phases.push({ phase: 'review', x0: sc.x(cut), x1: sc.x(it.e) });
    }
    b.text = textOf(b, sc.width);
    return b;
  }

  /**
   * The table of the same data: { columns, rows: [{ id, title, row, state, starts, takes, note }] }, row by row as the
   * chart (later ones after the drawn ones of their row), then the tasks that cannot start with their reason.
   */
  function tableRows(rows, d, option = {}) {
    const now = option.now ?? ms(d?.schedule?.now) ?? Date.now();
    const out = [];
    for (const r of rows) {
      for (const it of [...r.items, ...(r.laterItems ?? [])]) {
        const later = (r.laterItems ?? []).includes(it);
        const base = { id: it.id, title: it.title, row: r.title, starts: relativeText(it.s, now) };
        if (it.stop)
          out.push({
            ...base,
            starts: it.ranEnd != null ? base.starts : '',
            state: it.stop === 'parked' ? 'Parked' : 'Waits for review',
            takes: it.ranEnd != null ? `ran about ${roughDuration((it.ranEnd - it.s) / MIN)}` : '',
            note: stopWords(it, now),
          });
        else if (it.kind === 'ran') out.push({ ...base, state: 'Ran', takes: `took about ${roughDuration((it.e - it.s) / MIN)}`, note: '' });
        else if (it.kind === 'running')
          out.push({
            ...base,
            state: 'Running',
            takes: it.over ? 'over its estimate' : `about ${roughDuration(it.remaining)} left (rough)`,
            note: '',
          });
        else
          out.push({
            ...base,
            state: it.waitsOnYou ? 'Waits on you' : 'Planned',
            takes: it.band.label,
            note: [
              it.waitsOnYou ? 'an answer is assumed after the median answer time' : '',
              later ? 'starts after the horizon' : '',
            ]
              .filter(Boolean)
              .join('; '),
          });
      }
    }
    const pid = (id) => d?.projects?.[id] ?? null;
    for (const u of d?.schedule?.unscheduled ?? [])
      out.push({
        id: u.id,
        title: d?.titles?.[u.id] ?? '',
        row: pid(u.id) ? (d?.projectTitles?.[pid(u.id)] ?? pid(u.id)) : '',
        state: 'Cannot start',
        starts: '',
        takes: '',
        note: u.reason ?? '',
      });
    return { columns: ['Task', 'Row', 'State', 'Starts', 'Takes', 'Note'], rows: out };
  }

  /**
   * T-C: the steps as a table, the same numbers as the chart's rows: { columns, rows: [{ key, title, tasks, end,
   * likelyBy }] } (end and likelyBy in ms or null; the renderer words them as "around ...").
   */
  function stepTable(rows) {
    const out = (rows ?? [])
      .filter((r) => r.kind === 'step')
      .map((r) => ({ key: r.key, title: r.title, tasks: r.tasks ?? 0, end: r.end ?? null, likelyBy: r.likelyBy ?? null }));
    return { columns: ['Step', 'Tasks', 'Done around', 'Likely by'], rows: out };
  }

  return {
    MIN_TICK_PX,
    HORIZON,
    SIZE,
    roughDuration,
    relativeText,
    horizonDays,
    finishedIn,
    windowOf,
    scale,
    ticks,
    packLanes,
    stopsOf,
    buildRows,
    layout,
    textWidth,
    tableRows,
    stepTable,
  };
});
