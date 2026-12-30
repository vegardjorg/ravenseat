// =============================================================
// taskTypesGolden.test.ts: what a task WITHOUT a type gets, recorded before task types existed (TYPE-DATA-1).
//
// The record is the proof that own task types change nothing for a project that has none. A task that builds on types
// passes it as it is and never records it again: a red row there means a plain task changed.
// Only a task that means to change what a class does, or a sentence of the mission, edits its own row or line by hand.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ORCH = '../../../../plugin/scripts/orchestrator';
const CFG = require(`${ORCH}/lib/queueConfig.js`) as any;
const H = require(`${ORCH}/lib/queueHelpers.js`) as any;
const GC = require(`${ORCH}/lib/gateClass.js`) as any;
const MR = require(`${ORCH}/lib/modelRouting.js`) as any;
const RT = require(`${ORCH}/lib/routeTable.js`) as any;
const F = require(`${ORCH}/lib/taskFields.js`) as any;
const PR = require(`${ORCH}/lib/planReview.js`) as any;
const L = require(`${ORCH}/lib/queueLogic.js`) as any;
const MT = require(`${ORCH}/missionText.js`) as any;
const { missionAddendum } = require(`${ORCH}/lib/clients/claude/mission.js`) as any;
const EXAMPLE = require('../../../../plugin/queue.config.example.json') as any;

const CLASSES = ['K', 'U', 'D', 'D+'];
const CONFIGS: Record<string, object> = {
  none: {},
  example: EXAMPLE,
  set: {
    gates: { quick: ['npm test'], byClass: { K: ['npm run lint'], 'D+': ['npm test', 'npm run audit'] } },
    models: { byClass: { K: 'sonnet', D: { model: 'opus', effort: 'low' } }, effortByClass: { U: 'high' } },
    reviewers: { K: ['reviewer'], U: [], D: ['reviewer', 'reviewer-tests'], 'D+': ['reviewer-security'] },
    clientRoutes: { build: { client: 'codex', model: 'gpt-5' }, investigate: 'codex', review: 'codex' },
    planReview: { mode: 'block', classes: ['D', 'D+'] },
  },
};
const FILES: Record<string, string[]> = {
  plain: ['src/list.ts'],
  auth: ['src/auth/login.ts'],
  protected: ['package.json', 'queue.config.json'],
  docs: ['docs/guide.md', 'docs/setup.md'],
};
const CASES = CLASSES.flatMap((cls) => Object.keys(CONFIGS).flatMap((config) => Object.keys(FILES).map((files) => ({ cls, config, files }))));

/** [class and config, sets of files, what is decided]. `gates`: the class whose list runs, then the list. `routing` and `model`: model, effort, set effort. */
const DECIDED: [string, string, string][] = [
  ['K none', 'plain protected docs', 'review reviewer-gap (acceptance: 1 criterion); gates K -; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['K none', 'auth', 'review reviewer (security path src/auth/login.ts) + reviewer-security (security path src/auth/login.ts, signal auth: src/auth/login.ts); gates K -; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['K example', 'plain protected docs', 'review reviewer-gap (acceptance: 1 criterion); gates K npm test; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['K example', 'auth', 'review reviewer (security path src/auth/login.ts) + reviewer-security (security path src/auth/login.ts, signal auth: src/auth/login.ts); gates K npm test; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['K set', 'plain docs', 'review reviewer (class K); gates K npm run lint; routing sonnet medium null; model gpt-5 medium null Routing; client codex route gpt-5 null; plan null'],
  ['K set', 'auth', 'review reviewer (class K, security path src/auth/login.ts) + reviewer-security (security path src/auth/login.ts, signal auth: src/auth/login.ts); gates K npm run lint; routing sonnet medium null; model gpt-5 medium null Routing; client codex route gpt-5 null; plan null'],
  ['K set', 'protected', 'review reviewer (class K); gates D+ npm test, npm run audit; routing sonnet medium null; model gpt-5 medium null Routing; client codex route gpt-5 null; plan null'],
  ['U none', 'plain protected docs', 'review reviewer-challenger (class U) + reviewer-gap (acceptance: 1 criterion); gates U -; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['U none', 'auth', 'review reviewer-challenger (class U) + reviewer (security path src/auth/login.ts) + reviewer-security (security path src/auth/login.ts, signal auth: src/auth/login.ts); gates U -; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['U example', 'plain protected docs', 'review reviewer-challenger (class U) + reviewer-gap (acceptance: 1 criterion); gates U npm test; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['U example', 'auth', 'review reviewer-challenger (class U) + reviewer (security path src/auth/login.ts) + reviewer-security (security path src/auth/login.ts, signal auth: src/auth/login.ts); gates U npm test; routing null medium null; model null medium null default; client null null null null; plan null'],
  ['U set', 'plain docs', 'review reviewer-challenger (class U) + reviewer-gap (acceptance: 1 criterion); gates U npm test; routing null high high; model null high high default; client codex route null null; plan null'],
  ['U set', 'auth', 'review reviewer-challenger (class U) + reviewer (security path src/auth/login.ts) + reviewer-security (security path src/auth/login.ts, signal auth: src/auth/login.ts); gates U npm test; routing null high high; model null high high default; client codex route null null; plan null'],
  ['U set', 'protected', 'review reviewer-challenger (class U) + reviewer-gap (acceptance: 1 criterion); gates D+ npm test, npm run audit; routing null high high; model null high high default; client codex route null null; plan null'],
  ['D none', 'plain protected docs', 'review reviewer (class D); gates D -; routing null high null; model null high null default; client null null null null; plan null'],
  ['D none', 'auth', 'review reviewer (class D) + reviewer-security (signal auth: src/auth/login.ts); gates D -; routing null high null; model null high null default; client null null null null; plan null'],
  ['D example', 'plain protected docs', 'review reviewer (class D); gates D npm test; routing null high null; model null high null default; client null null null null; plan null'],
  ['D example', 'auth', 'review reviewer (class D) + reviewer-security (signal auth: src/auth/login.ts); gates D npm test; routing null high null; model null high null default; client null null null null; plan null'],
  ['D set', 'plain docs', 'review reviewer (class D) + reviewer-tests (class D); gates D npm test; routing opus low low; model gpt-5 low low Routing; client codex route gpt-5 null; plan plan review: class D'],
  ['D set', 'auth', 'review reviewer (class D) + reviewer-tests (class D) + reviewer-security (signal auth: src/auth/login.ts); gates D npm test; routing opus low low; model gpt-5 low low Routing; client codex route gpt-5 null; plan plan review: class D'],
  ['D set', 'protected', 'review reviewer (class D) + reviewer-tests (class D); gates D+ npm test, npm run audit; routing opus low low; model gpt-5 low low Routing; client codex route gpt-5 null; plan plan review: class D'],
  ['D+ none', 'plain protected docs', 'review reviewer (class D+) + reviewer-security (class D+); gates D+ -; routing null high null; model null high null default; client null null null null; plan plan review: class D+'],
  ['D+ none', 'auth', 'review reviewer (class D+) + reviewer-security (class D+, signal auth: src/auth/login.ts); gates D+ -; routing null high null; model null high null default; client null null null null; plan plan review: class D+'],
  ['D+ example', 'plain protected docs', 'review reviewer (class D+) + reviewer-security (class D+); gates D+ npm test; routing null high null; model null high null default; client null null null null; plan plan review: class D+'],
  ['D+ example', 'auth', 'review reviewer (class D+) + reviewer-security (class D+, signal auth: src/auth/login.ts); gates D+ npm test; routing null high null; model null high null default; client null null null null; plan plan review: class D+'],
  ['D+ set', 'plain protected docs', 'review reviewer-security (class D+) + reviewer-gap (acceptance: 1 criterion); gates D+ npm test, npm run audit; routing null high null; model gpt-5 high null Routing; client codex route gpt-5 null; plan plan review: class D+'],
  ['D+ set', 'auth', 'review reviewer-security (class D+, signal auth: src/auth/login.ts) + reviewer-gap (acceptance: 1 criterion); gates D+ npm test, npm run audit; routing null high null; model gpt-5 high null Routing; client codex route gpt-5 null; plan plan review: class D+'],
];

/** The mission line by line: [the classes, configs or sets of files that have the line ('' = all), the line]. <FILES> is the task's own list. */
const MISSION: [string, string][] = [
  ['', '## SHARED PROTOCOL FOR TRACKS FROM THE WORK QUEUE (binding)'],
  ['none set', 'Made from `docs/queue/mission-template.md` for theProject. Other tracks start and finish while you work. The class (K, D, D+, U) is in the track block; the parts below are selected for it.'],
  ['example', 'Made from `docs/queue/mission-template.md` for example. Other tracks start and finish while you work. The class (K, D, D+, U) is in the track block; the parts below are selected for it.'],
  ['none', 'Base branch: `main`. Quick gate: none set up in queue.config.json. Full gate: none set up in queue.config.json.'],
  ['example', 'Base branch: `main`. Quick gate: `npm test`. Full gate: `npm run lint`, `npm test`.'],
  ['set', 'Base branch: `main`. Quick gate: `npm test`. Full gate: none set up in queue.config.json.'],
  ['', 'For every class.'],
  ['K', 'Section for K.'],
  ['U', 'Section for U.'],
  ['D', 'Section for D.'],
  ['D+', 'Section for D+.'],
  ['D+ protected', 'Security section.'],
  ['K', '## TRACK T-1 (A task; source: plan; class K, estimate 40 min)'],
  ['U', '## TRACK T-1 (A task; source: plan; class U, estimate 24 min)'],
  ['D', '## TRACK T-1 (A task; source: plan; class D, estimate 52 min)'],
  ['D+', '## TRACK T-1 (A task; source: plan; class D+, estimate 72 min)'],
  ['', '**Ownership in the queue:** files <FILES>; DB none; shared patch none. Do not touch anything other tasks in the queue own; if you need to, report it (SendMessage) instead of editing it.'],
  ['', '**Acceptance criteria (fixed, do not change):**'],
  ['', '1. It works'],
  ['', 'The owner set these before the start, and `ravenseat edit` refuses to change them from your worktree. Each one is'],
  ['', 'MET, NOT MET or UNCLEAR on the delivery: say in track-result.md how each is met (file:line or test). One that is'],
  ['', 'wrong or impossible: say so in the report (or SendMessage); never work around it.'],
  ['', 'Do it.'],
  ['', '## Before you deliver (checklist)'],
  ['', '- [ ] Changed only your owned files: <FILES>.'],
  ['', '- [ ] Do not change files other tasks own, hooks, settings, CLAUDE*.md, queue.json or gate evidence.'],
  ['', '- [ ] Do not push, merge, force anything or run the whole suite (`--quick`/`--full`): receive and merge do that.'],
  ['', '- [ ] Acceptance met, each with file:line or test in track-result.md: 1. It works'],
  ['K D D+', "- [ ] Verify: `ravenseat gates --precheck` green, and the targeted tests for what you changed green (the project's own test runner)."],
  ['U', '- [ ] Verify: `ravenseat gates --precheck` green.'],
  ['', '- [ ] Committed with a pathspec (`git commit -m "..." -- <paths>`), nothing left uncommitted.'],
  ['', '- [ ] The RESULT line first in the answer and in track-result.md; owner questions registered with `ravenseat question`.'],
  ['K D D+', '**Recurring review findings (rank order):**'],
  ['K D D+', '- [ ] Tests importing your files pass; the caller calls the new code.'],
  ['K D D+', '- [ ] Lists, help and docs name the change.'],
  ['K D D+', '- [ ] Each "Failure paths" line and refusal has a test, one via the real entry.'],
  ['K D D+', '- [ ] A failing git, fs or spawn fails closed, never reads as empty.'],
  ['K D D+', '- [ ] Every site of a changed rule changed; new tests red without it.'],
];

/** A template of its own: the text of the shipped one changes, how its sections are chosen does not. */
const TEMPLATE = [
  '## Common protocol',
  'For every class.',
  ...CLASSES.flatMap((c) => [`<!-- class: ${c} -->`, `Section for ${c}.`, '<!-- /class -->']),
  '<!-- when: security -->',
  'Security section.',
  '<!-- /when -->',
].join('\n');

const task = (cls: string, files: string): any => ({
  id: 'T-1', title: 'A task', class: cls, status: 'waiting', content_min: 40, source: 'plan', owned_files: FILES[files], acceptance: ['It works'],
});
const configOf = (name: string) => CFG.resolveOwn(CFG.merge(CFG.STANDARD, CONFIGS[name]), CONFIGS[name]);
const hostId = 'claude';

function decided(o: any, cfg: any): string {
  const files = o.owned_files;
  const reviewers = H.reviewersForTask(o, { config: cfg, changedPaths: files, diff: '', hashes: {} });
  const gate = GC.gatesForTask(o, files, { gates: cfg.gates, protectedPaths: cfg.protectedPaths, migrations: cfg.migrations });
  const routing = MR.resolveTaskRouting(o, cfg.models);
  const model = RT.modelFor(o, { cfg, hostId });
  const client = F.clientChoice(o, { cfg, hostId });
  const plan = PR.needsPlanReview(o, { tasks: [o] }, { setup: PR.setupOf(cfg) });
  return [
    `review ${reviewers.map((r: any) => `${r.type} (${r.reasons.join(', ')})`).join(' + ') || '-'}`,
    `gates ${gate.cls} ${gate.commands.join(', ') || '-'}`,
    `routing ${routing.model} ${routing.effort} ${routing.explicitEffort}`,
    `model ${model.model} ${model.effort} ${model.explicitEffort} ${model.from}`,
    `client ${client.client} ${client.by} ${client.model} ${client.problem}`,
    `plan ${plan.reason}`,
  ].join('; ');
}

/** The shared part for the class and flags, the task's own block and the checklist, without the empty lines. */
function mission(o: any, cfg: any): string[] {
  const flags = MT.missionFlags({ task: o, cls: o.class, gates: cfg.gates, protectedPaths: cfg.protectedPaths });
  const shared = MT.filterClass(MT.makeQueueCommon(TEMPLATE, 'C:/scratch', cfg), o.class, flags);
  const block = L.trackBlock(o, { tasks: [o], resolved: [] }, { text: 'Do it.', catalog: null, briefs: [], addendum: missionAddendum });
  return [shared, block, MT.missionChecklist(o, { cls: o.class, lines: null })].join('\n').split('\n').filter((l) => l.trim());
}
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

describe('a task without a type is what its class says (recorded before types existed)', () => {
  it.each(CASES)('$cls, config $config, $files files: reviewers, gates, model, client and plan review', ({ cls, config, files }) => {
    const row = DECIDED.find(([at, sets]) => at === `${cls} ${config}` && sets.split(' ').includes(files));
    expect(decided(task(cls, files), configOf(config))).toBe(row?.[2]);
  });

  it.each(CASES)('$cls, config $config, $files files: the mission', ({ cls, config, files }) => {
    const lines = MISSION.filter(([who]) => !who || who.split(' ').some((w) => [cls, config, files].includes(w)));
    expect(mission(task(cls, files), configOf(config))).toEqual(lines.map(([, line]) => line.replace('<FILES>', FILES[files].join(', '))));
  });
});
