// =============================================================
// criteriaLint.test.ts: the acceptance-criteria lint AC1-AC6 (AC-1, lib/criteriaLint.js) and its use at add
// (lib/startChecks.js addCheckLines) and in PS-7 (noCriteriaLine widened to some K tasks).
//
// Locks: (1) on the 48 hand-written criteria of 06.12 (the Ravenseat and ads manager queues, generated gate criteria
// left out) AC1 flags exactly ARCH-1 A1 and AC3 exactly the 5 long ones; (2) GM-2 and MVP-4 get an AC5 line, EFF-0b
// no AC6 line (its A4 names the states); (3) warn mode stores the task with one line, refuse mode lists every failing
// rule id as an error, which makes add say "Nothing added"; (4) PS-7 asks a K task for criteria when it is visual,
// touches security or is over 60 minutes. Pure logic: no process, no file.
// =============================================================
import { describe, expect, it } from 'vitest';

const CL = require('../../../../plugin/scripts/orchestrator/lib/criteriaLint.js');
const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks.js');

type T = { id: string; class: string; labels?: string[]; title: string; fixes?: string[]; acceptance: string[] };

// The real criteria, copied from the two queues as they were on 06.12 (plans/task-format-research-2026-12-06.md 2d).
const FIXTURE: T[] = [
  { id: 'GM-1', class: 'K', title: 'Kanalporten: plattformnøytral modell, adapter-grensesnitt og fellesdeler', acceptance: [
    'runChannelContract kjøres grønt mot fakeChannel',
    'Ingen Node-API-er i src/channels/ og ingen flyttall for penger i modellen',
    'npm run check er grønn',
  ] },
  { id: 'GM-2', class: 'K', title: 'Meta-adapteren (Marketing API) mot kanalporten', acceptance: [
    'runChannelContract kjøres grønt mot Meta-adapteren med avspilte fiksturer',
    'spend gjøres om til spendMinor uten flyttall, også for valuta uten desimaler',
    'Ingen kastet feil inneholder access token',
  ] },
  { id: 'GM-3', class: 'K', title: 'Google Ads-adapteren (Google Ads API) mot kanalporten', acceptance: [
    'runChannelContract kjøres grønt mot Google Ads-adapteren med avspilte fiksturer',
    'cost_micros gjøres om til spendMinor med heltallsregning, også for valuta uten desimaler',
    'Ingen kastet feil inneholder access token eller developer token',
  ] },
  { id: 'GM-4', class: 'K', title: 'Opprydding i kanalporten etter review av GM-1 (cause-rensing, fake-vakt, README)', acceptance: [
    'En kastet ChannelError inneholder ikke token-verdien, heller ikke i cause',
    'npm run check er grønn',
  ] },
  { id: 'GM-2-RV2', class: 'K', title: 'Rester fra review av kanallaget: syklisk cause-kjede i errors.ts, listAccounts not_found, delt compare', acceptance: [
    'En syklisk ChannelError-kjede som cause kaster ikke og kuttes etter MAX_CAUSE_DEPTH nivåer',
    'npm run typecheck og npm test er grønne',
  ] },
  { id: 'MVP-1', class: 'K', title: 'API-versjoner (Google v26, Meta v26.0) og Google uten developer token', acceptance: [
    'Headeren developer-token sendes aldri til Google Ads',
    'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION gir en norsk permission-feil som sier at prosjektet trenger Explorer-tilgang',
  ] },
  { id: 'MVP-2', class: 'K', title: 'Annonseinnhold (creative), checkAccess, forhåndsvisning og nye nøkkeltall i kanalporten', acceptance: [
    'Annonser fra begge kanaler har creative med overskrifter, tekst, bilde/miniatyr og landingsside når plattformen gir det',
    'CPA og ROAS er null (ikke NaN eller Infinity) når grunnlaget mangler',
  ] },
  { id: 'MVP-3a', class: 'D+', title: 'Kryptert tokenlager og CredentialProvider for tilkoblinger', acceptance: [
    'list og get i tilkoblingslageret inneholder aldri tokenet i klartekst',
    'Uten ADS_MANAGER_TOKEN_KEY lagres ingenting (ingen fallback til klartekst)',
  ] },
  { id: 'MVP-3b', class: 'D+', title: 'OAuth-flyt Koble til Meta og Koble til Google (state, PKCE, fornyelse, koble fra)', acceptance: [
    'Ingen token, kode, app-hemmelighet eller PKCE-verifier finnes i kastede feil',
    'En state kan bare brukes én gang og bare av samme virksomhet og kanal',
  ] },
  { id: 'MVP-4', class: 'K', title: 'Lokal API (/api/v1) for GUI-et: tilkoblinger, kontoer, annonser, detaljer og OAuth-ruter', acceptance: [
    'Ingen svar fra API-et inneholder tokens eller hemmeligheter',
    'Med ADS_MANAGER_FAKE=1 gir /api/v1/ads annonser fra begge kanaler uten noen tilgang',
  ] },
  { id: 'MVP-5', class: 'K', labels: ['visual'], title: 'Web-app med HMS-utseende: skall, Tilkoblinger og annonsetabell med KPI-fliser', acceptance: [
    'Siden Tilkoblinger viser status per kanal med Koble til og Koble fra',
    'Oversikten viser annonser fra begge kanaler i én tabell med KPI-fliser, også med eksempeldata',
    'Lys og mørk modus med HMS-fargene, WCAG 2.2 AA-kontrast',
  ] },
  { id: 'MVP-6', class: 'K', labels: ['visual'], title: 'Annonseskuffen: innhold, forhåndsvisning og daglig trend', acceptance: [
    'Klikk på en annonse åpner en skuff med innhold, forhåndsvisning for Meta og daglig trend',
    'Skuffen lukkes med Esc, og fokus går tilbake til raden',
  ] },
  { id: 'MVP-8', class: 'K', labels: ['visual'], title: 'Avslagsårsaker: hvorfor en annonse er avvist eller begrenset (Meta og Google Ads)', acceptance: [
    'En avvist annonse viser årsakene fra plattformen i skuffens banner (Meta og Google Ads), som ren tekst.',
    'En begrenset annonse (Meta WITH_ISSUES, Google APPROVED_LIMITED) får en mildere advarsel med årsakene.',
    'Falsk modus viser et eksempel på en avvist og en begrenset annonse.',
  ] },
  { id: 'EFF-0a', class: 'K', labels: ['efficiency'], title: "Link every agent's cost to a task, and record the orchestrator's own cost (session rows)", acceptance: [
    'An agent started by fill, start, resume or receive gets a cost row linked to its task id (test)',
    'An agent with no task is counted as unlinked with a reason, never guessed (test)',
    'doctor names the missing status line setting in one INFO row and changes no settings',
    'The unlinked share and its top reasons show in ravenseat cost',
  ] },
  { id: 'EFF-0b', class: 'K', labels: ['efficiency', 'visual'], title: 'Efficiency block in the board statistics from numbers Ravenseat already computes', acceptance: [
    'The block shows cost per accepted task, first-pass, right first time, lead time, orchestration overhead, owner interventions, reviewer hit rate, the build/review/fix split and the unlinked share on its own line',
    'ravenseat cost and the board block give the same numbers from one fixture (test)',
    'Each number has a one-line help saying how it is computed and when it is an estimate',
    'Empty, loading and error states, keyboard and dark mode; a QA list for the owner',
  ] },
  { id: 'EFF-1', class: 'K', labels: ['efficiency'], title: 'Cost by phase (planning, implementation, corrections, review, orchestration) and the rework ratio', acceptance: [
    'The phases sum to the total minus unlinked (fixture test)',
    "A fix task's cost also shows on its origin task",
    'Rework ratio per class and in total, in the board and in ravenseat cost',
  ] },
  { id: 'ARCH-1', class: 'U', title: 'Write ARCHITECTURE.md: decisions, trade-offs and failure modes', acceptance: [
    'Covers all eight points in the mission',
    'Only ARCHITECTURE.md is changed',
    'Claims about behaviour name a file that backs them, and three picked at random hold up against the code',
    'Says where the guarantees stop, with real failures, their fixes and their tests',
  ] },
  { id: 'CIW-1', class: 'K', labels: ['bug', 'friction'], title: 'A green CI watch clears the red base it set itself (FR-28)', acceptance: [
    'Red set by the CI watch then green by the CI watch at the same tip gives a green base (test, red first)',
    'A red set by the local base gate is not cleared by a green CI watch (test)',
  ] },
];

/** "<id> A<n>" for every criterion a rule flags across the fixture. */
const flagged = (rule: string) =>
  FIXTURE.flatMap((t) => CL.lint(t).filter((f: { rule: string }) => f.rule === rule).flatMap((f: { items: number[] }) => f.items.map((i) => `${t.id} A${i}`)));
const byTask = (rule: string) => FIXTURE.filter((t) => CL.lint(t).some((f: { rule: string }) => f.rule === rule)).map((t) => t.id);
const get = (id: string) => FIXTURE.find((t) => t.id === id) as T;

describe('AC-1 acceptance 1: the 48 real criteria', () => {
  it('holds 48 criteria', () => {
    expect(FIXTURE.reduce((n, t) => n + t.acceptance.length, 0)).toBe(48);
  });
  it('AC1 flags exactly ARCH-1 A1 ("Covers all eight points")', () => {
    expect(flagged('AC1')).toEqual(['ARCH-1 A1']);
  });
  it('AC3 flags exactly the 5 long ones', () => {
    expect(flagged('AC3').sort()).toEqual(['ARCH-1 A4', 'EFF-0b A1', 'EFF-0b A4', 'EFF-1 A3', 'MVP-2 A1'].sort());
    expect(CL.lint(get('EFF-0b')).find((f: { rule: string }) => f.rule === 'AC3').detail).toBe('9, 6 parts, split it');
  });
  it('AC2 passes only the criteria that end with their check in brackets', () => {
    expect(flagged('AC2')).toHaveLength(48 - 6);
    expect(CL.namedCheck('x (test)')).toBe('test');
    expect(CL.namedCheck('x (fixture test)')).toBe('test');
    expect(CL.namedCheck('x (cmd: npm run lint).')).toBe('cmd');
    expect(CL.namedCheck('x (manual: open the board)', ['screenshot', 'test', 'manual'])).toBe('manual');
    expect(CL.namedCheck('x (Meta og Google Ads), som ren tekst.')).toBeNull();
    expect(CL.namedCheck('x (screenshot: /board)', ['test'])).toBeNull();
    // TASKQ-ADD-1: a review read and the long form of cmd name their check too
    expect(CL.namedCheck('x (review: docs/x.md)')).toBe('review');
    expect(CL.namedCheck('x (command: npm run lint)')).toBe('command');
    expect(CL.namedCheck('x (Works on Windows)')).toBeNull();
  });
  it('autonomi-RV15: a bracket that says there is no check names none; a "not" after the colon is the check text', () => {
    for (const c of ['x (no review)', 'x (command not decided)', 'x (without test)', 'x (ingen test)', 'x (no test: later)'])
      expect(CL.namedCheck(c), c).toBeNull();
    expect(CL.namedCheck('x (test: refuses when not allowed)')).toBe('test');
    expect(CL.namedCheck('x (review: no secret in docs/x.md)')).toBe('review');
  });
  it('AC4 asks a bug fix for a red-first and a negative case; CIW-1 has both', () => {
    expect(byTask('AC4')).toEqual([]);
    const fix = { id: 'F1', class: 'K', title: 'Fix the login redirect', acceptance: ['The redirect goes to /home (test)'] };
    expect(CL.lint(fix).find((f: { rule: string }) => f.rule === 'AC4').detail).toBe(
      'a bug fix needs one that reproduces the bug (red first) and an edge or negative case',
    );
    expect(CL.lint({ ...fix, title: 'Login', fixes: ['B1'] }).some((f: { rule: string }) => f.rule === 'AC4')).toBe(true);
    expect(CL.lint({ ...fix, acceptance: ['Fails before the fix, red first (test)', 'A bad token is not accepted (test)'] }).some((f: { rule: string }) => f.rule === 'AC4')).toBe(false);
  });
});

describe('AC-1 acceptance 2: AC5 denial and AC6 states', () => {
  it('GM-2 and MVP-4 get an AC5 line', () => {
    for (const id of ['GM-2', 'MVP-4']) {
      const line = CL.lintLine(get(id), CL.lint(get(id)));
      expect(line).toMatch(new RegExp(`^WARNING: ${id}: acceptance criteria: .*fails AC5 \\(security-touching`));
    }
  });
  it('a criterion that says what is refused quiets AC5, and token counts are no security word', () => {
    const t = { ...get('GM-2'), acceptance: [...get('GM-2').acceptance, 'A token for account A cannot read account B (test)'] };
    expect(CL.lint(t).some((f: { rule: string }) => f.rule === 'AC5')).toBe(false);
    expect(CL.securityWord({ title: 'Zero-token checks at add', mission: 'Costs 0 tokens; token cost per call stays', acceptance: [] })).toBeNull();
    expect(CL.securityWord({ title: 'Refresh the OAuth session', acceptance: [] })).toBe('oauth');
    expect(CL.securityTouching({ class: 'D+', title: 'x', acceptance: [] })).toBe(true);
  });
  it('a token named by its security kind stays a security word next to a cost word (AC-1 review)', () => {
    expect(CL.securityWord({ title: 'Limit refresh token use per device', acceptance: [] })).toBe('token');
    expect(CL.securityWord({ title: 'API token budget per tenant key', acceptance: [] })).toBe('token');
    expect(CL.securityWord({ title: 'Count refresh-tokens per user', acceptance: [] })).toBe('tokens');
    // the cost forms without a security kind are still stripped
    expect(CL.securityWord({ title: 'Cut input tokens and token use per call', acceptance: [] })).toBeNull();
  });
  it('EFF-0b gets no AC6 line (its A4 names the states); MVP-5, MVP-6 and MVP-8 do', () => {
    expect(CL.lint(get('EFF-0b')).some((f: { rule: string }) => f.rule === 'AC6')).toBe(false);
    expect(byTask('AC6')).toEqual(['MVP-5', 'MVP-6', 'MVP-8']);
    expect(CL.namesStates('states: n/a (a CLI line, no screen)')).toBe(true);
  });
});

describe('AC-1 acceptance 3: warn mode adds, refuse mode refuses', () => {
  const t = { ...get('EFF-0b'), title: 'Efficiency block', mission: 'Build the block.', owned_files: [] };
  it('warn (the default at add): no error, so the task is stored, and one WARNING line', () => {
    const r = SC.addCheckLines(t, { ravenseat: 'rs' });
    expect(r.errors).toEqual([]);
    const lint = r.lines.filter((l: string) => l.includes('acceptance criteria'));
    expect(lint).toHaveLength(1);
    expect(lint[0]).toMatch(/^WARNING: EFF-0b: acceptance criteria: A1, A3, A4 fail AC2 \(say how .*; A1, A4 fail AC3 \(9, 6 parts, split it\)\. .*rs edit EFF-0b --accept "<criterion>"/);
  });
  it('refuse: an error listing every failing rule id, and no line (add says "Nothing added" on any error)', () => {
    const r = SC.addCheckLines(t, { ravenseat: 'rs', criteriaMode: 'refuse' });
    expect(r.lines.some((l: string) => l.includes('acceptance criteria'))).toBe(false);
    expect(r.errors).toHaveLength(1);
    const ids = [...new Set(CL.lint(t).map((f: { rule: string }) => f.rule))];
    expect(ids).toEqual(['AC2', 'AC3']);
    expect(r.errors[0]).toMatch(/^acceptance criteria fail AC2, AC3: /);
    const many = { ...get('MVP-2'), labels: ['visual'], title: 'Fix the ad drawer token view', fixes: ['B1'] };
    expect(CL.criteriaLint(many, { mode: 'refuse' }).errors[0]).toMatch(/^acceptance criteria fail AC2, AC3, AC4, AC5, AC6: /);
  });
  it('a task with no criteria gets no lint (PS-7 speaks for it)', () => {
    expect(CL.criteriaLint({ id: 'X', class: 'K', title: 'x', acceptance: [] })).toEqual({ errors: [], lines: [] });
    expect(CL.criteriaLint({ id: 'X', class: 'K', title: 'x' }, { mode: 'refuse' })).toEqual({ errors: [], lines: [] });
  });
});

describe('PS-7 widened to some K tasks (AC-1)', () => {
  const k = (extra: Record<string, unknown> = {}) => ({ id: 'K1', class: 'K', title: 'A task', mission: '', owned_files: ['a.js'], content_min: 60, ...extra });
  it('asks a K task for criteria when it is visual, touches security or is over 60 minutes', () => {
    expect(SC.noCriteriaLine(k({ labels: ['visual'] }), {})).toMatch(/^WARNING: K1: class K labelled visual with no acceptance/);
    expect(SC.noCriteriaLine(k({ mission: 'Check the session cookie' }), {})).toMatch(/class K touching security \("session"\)/);
    expect(SC.noCriteriaLine(k({ content_min: 90 }), {})).toMatch(/class K over 60 min/);
  });
  it('stays quiet for a plain K task of 60 minutes, with criteria or a reason, and when PS-7 is off', () => {
    expect(SC.noCriteriaLine(k(), {})).toBeNull();
    expect(SC.noCriteriaLine(k({ mission: 'Costs 0 tokens' }), {})).toBeNull();
    expect(SC.noCriteriaLine(k({ content_min: 90, acceptance: ['Shows 3 rows (test)'] }), {})).toBeNull();
    expect(SC.noCriteriaLine(k({ content_min: 90, no_criteria_reason: 'a spike' }), {})).toBeNull();
    expect(SC.noCriteriaLine(k({ content_min: 90 }), { classes: [] })).toBeNull();
    expect(SC.warningLines(k({ content_min: 90, labels: ['visual'] }), { config: {}, lite: true })).toEqual([]);
    expect(SC.warningLines(k({ content_min: 90 }), { config: {} }).filter((l: string) => l.includes('no acceptance'))).toHaveLength(1);
  });
});
