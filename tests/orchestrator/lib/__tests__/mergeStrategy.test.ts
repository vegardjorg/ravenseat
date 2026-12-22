// =============================================================
// mergeStrategy.test.ts: GITFLOW-2, the pure rules of merge.strategy (merge | squash) and git.commitStyle (plain |
// conventional) in lib/batchMerge.js.
//
// Locks: (1) the defaults: anything but "squash" is merge, anything but "conventional" is plain, and the plain merge
// message is exactly the one before (subject, Queue-Task, no Queue-Tip); (2) a conventional subject is
// "<type>(<area>): <title> (<id>)", fix for a bug or a Fixed fragment, chore for docs only, feat otherwise, at most 72
// characters with the id kept, and it passes commitlint's config-conventional header rules (checked here by the same
// rules, written out); (3) the Queue-Tip trailer of a squash commit and the ancestry answer from it (squashedInto), only
// under merge.strategy squash. Pure: no process, no repo (the temp-repo merges are in batchMerge.test.ts, GITFLOW-2).
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const TIP = 'a'.repeat(40);
const SQUASH = { merge: { strategy: 'squash' } };
const CONV = { git: { commitStyle: 'conventional' } };

/** commitlint's @commitlint/config-conventional header rules (level 2), written out: a non-empty list is a refusal. */
function commitlintHeader(header: string): string[] {
  const bad: string[] = [];
  const m = /^(\w+)(?:\(([^()\r\n]+)\))?!?: (.+)$/.exec(header);
  if (!m) return ['header-format'];
  const [, type, scope, subject] = m;
  const types = ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test'];
  if (!types.includes(type)) bad.push('type-enum');
  if (type !== type.toLowerCase()) bad.push('type-case');
  if (scope && scope !== scope.toLowerCase()) bad.push('scope-case');
  if (!subject.trim()) bad.push('subject-empty');
  if (subject.endsWith('.')) bad.push('subject-full-stop');
  const [word] = subject.split(' ');
  const sentence = `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}${subject.slice(word.length)}`;
  if (subject === sentence) bad.push('subject-case sentence-case');
  if (subject === subject.toUpperCase()) bad.push('subject-case upper-case');
  if (subject.split(' ').every((w) => /^[A-Z]/.test(w))) bad.push('subject-case start-case');
  if (/^[A-Z][a-z0-9]*(?:[A-Z][a-z0-9]*)+$/.test(subject)) bad.push('subject-case pascal-case');
  if (header.length > 100) bad.push('header-max-length');
  return bad;
}

describe('GITFLOW-2: the settings and their defaults', () => {
  it('merge.strategy is squash only when set so; git.commitStyle is conventional only when set so', () => {
    expect(BM.mergeStrategyOf({})).toBe('merge');
    expect(BM.mergeStrategyOf(undefined)).toBe('merge');
    expect(BM.mergeStrategyOf({ merge: { strategy: 'rebase' } })).toBe('merge');
    expect(BM.mergeStrategyOf(SQUASH)).toBe('squash');
    expect(BM.commitStyleOf({})).toBe('plain');
    expect(BM.commitStyleOf({ git: { commitStyle: 'Conventional' } })).toBe('plain');
    expect(BM.commitStyleOf(CONV)).toBe('conventional');
  });

  it('the default message is exactly the one before: the merge subject and Queue-Task, no Queue-Tip, whatever the task has', () => {
    const c = { branch: 'queue/EX-1', id: 'EX-1', title: 'Add a thing', feature: 'Push', tip: TIP };
    expect(BM.messageFor(c, { into: 'develop', config: {} })).toBe("Merge branch 'queue/EX-1' into develop\n\nQueue-Task: EX-1");
    expect(BM.messageFor({ branch: 'queue/EX-1' }, { into: 'main', config: {} })).toBe("Merge branch 'queue/EX-1'");
  });
});

describe('GITFLOW-2: the conventional subject', () => {
  it('feat(<area>): <title> (<id>), the area from feature, else domain, else project', () => {
    expect(BM.conventionalSubject({ id: 'EX-1', title: 'Add the squash merge.', feature: 'Push' })).toBe('feat(push): add the squash merge (EX-1)');
    expect(BM.conventionalSubject({ id: 'EX-2', title: 'Board view', domain: 'Queue Board' })).toBe('feat(queue-board): board view (EX-2)');
    expect(BM.conventionalSubject({ id: 'EX-3', title: 'x', project: 'cicd' })).toBe('feat(cicd): x (EX-3)');
    expect(BM.conventionalSubject({ id: 'EX-4', title: 'No area' })).toBe('feat: no area (EX-4)');
  });

  it('fix for a bug (kind, a title that starts with fix, a Fixed fragment), chore for docs only, feat otherwise', () => {
    expect(BM.conventionalType({ title: 'Fix the lock', files: ['a.js'] })).toBe('fix');
    expect(BM.conventionalType({ title: 'Lock', kind: 'bug' })).toBe('fix');
    expect(BM.conventionalType({ title: 'Lock', fragment: () => 'Fixed: The lock holds.\n' })).toBe('fix');
    expect(BM.conventionalType({ title: 'Lock', fragment: 'Added: A lock.\n' })).toBe('feat');
    expect(BM.conventionalType({ title: 'Guide', files: ['docs/a.md', 'README.md'] })).toBe('chore');
    expect(BM.conventionalType({ title: 'Guide', files: ['docs/a.md', 'lib/a.js'] })).toBe('feat');
    expect(BM.conventionalType({ title: 'Guide', files: [] })).toBe('feat');
    expect(BM.CONVENTIONAL_TYPES).toEqual(['feat', 'fix', 'chore']);
  });

  it('at most 72 characters: the title is cut, the type, area and id are kept', () => {
    const s = BM.conventionalSubject({ id: 'GITFLOW-2', title: `Squash merges ${'and more words '.repeat(10)}`, feature: 'Push' });
    expect(s.length).toBeLessThanOrEqual(BM.SUBJECT_MAX);
    expect(s).toMatch(/^feat\(push\): squash merges and more/);
    expect(s.endsWith(' (GITFLOW-2)')).toBe(true);
    expect(s).not.toMatch(/\s{2}/);
  });

  it.each([
    ['Add the squash merge', 'Push'],
    ['Add The Squash Merge', 'Push'],
    ['API keys in the board', 'Board'],
    ['Fix the lock.', 'Locks'],
    ['Quick gate per risk class', ''],
    ['AddThing', 'X'],
    ['A guard for locks', 'Locks'],
    ['I think it works', ''],
    ['I/O retries on the board', 'Board'],
    ['CI watch after push', 'Push'],
    ['A', ''],
  ])('passes commitlint\'s default header rules: %s', (title, feature) => {
    const s = BM.conventionalSubject({ id: 'EX-1', title, feature });
    expect(commitlintHeader(s), s).toEqual([]);
  });

  it('the case rule: a first word that is one capital letter or a capital then lower case is lower-cased; an acronym stays', () => {
    expect(BM.conventionalSubject({ id: 'EX-1', title: 'A guard for locks' })).toBe('feat: a guard for locks (EX-1)');
    expect(BM.conventionalSubject({ id: 'EX-1', title: 'Add a guard' })).toBe('feat: add a guard (EX-1)');
    expect(BM.conventionalSubject({ id: 'EX-1', title: 'A' })).toBe('feat: a (EX-1)');
    expect(BM.conventionalSubject({ id: 'EX-1', title: 'API keys' })).toBe('feat: API keys (EX-1)');
    expect(BM.conventionalSubject({ id: 'EX-1', title: 'CI watch' })).toBe('feat: CI watch (EX-1)');
    expect(BM.conventionalSubject({ id: 'EX-1', title: 'I/O retries' })).toBe('feat: I/O retries (EX-1)');
  });

  it('the rule set here refuses what the plain subjects are (so the check is not empty)', () => {
    expect(commitlintHeader("Merge branch 'queue/EX-1' into develop")).toEqual(['header-format']);
    expect(commitlintHeader('feat(push): Add the thing (EX-1)')).toContain('subject-case sentence-case');
    expect(commitlintHeader('feat(push): add the thing.')).toContain('subject-full-stop');
  });

  it('messageFor uses it under git.commitStyle conventional when the task has an id and a title; without a title it stays plain', () => {
    const msg = BM.messageFor({ branch: 'queue/EX-1', id: 'EX-1', title: 'Add a thing', feature: 'Push' }, { into: 'develop', config: CONV });
    expect(msg).toBe('feat(push): add a thing (EX-1)\n\nQueue-Task: EX-1');
    expect(BM.messageFor({ branch: 'queue/EX-1', id: 'EX-1' }, { into: 'develop', config: CONV })).toBe(
      "Merge branch 'queue/EX-1' into develop\n\nQueue-Task: EX-1",
    );
  });
});

describe('cicd-RV77: isDocPath is the "every file is documentation" rule, not reviewItems.js "the docs were touched"', () => {
  it('Markdown, reStructuredText and AsciiDoc anywhere, and a top-level docs/ folder, count', () => {
    for (const p of ['README.md', 'notes.md', 'src/lib/notes.md', 'guide.rst', 'a.adoc', 'b.mdx', 'docs/x.js', 'docs\\img.png', './docs/a.txt'])
      expect(BM.isDocPath(p), p).toBe(true);
  });
  it('the cases where it differs from lib/reviewItems.js isDocPath on purpose: a README without an extension, a nested docs/', () => {
    // reviewItems.js counts both as "the docs were touched"; a changed README file or code under pkg/docs/ is not
    // documentation-only for the conventional type, so such a task stays feat.
    expect(BM.isDocPath('README')).toBe(false);
    expect(BM.isDocPath('pkg/docs/build.js')).toBe(false);
    expect(BM.isDocPath('src/a.js')).toBe(false);
    expect(BM.conventionalType({ title: 'Docs', files: ['README', 'docs/a.md'] })).toBe('feat');
  });
});

describe('cicd-RV77: runBatch passes merge.strategy and the message to the packing', () => {
  const BASE = 'b'.repeat(40);
  const TREE = 'e'.repeat(40);
  /** A git that merges cleanly, has no changelog fragment, and records each commit-tree call. Pure: no process. */
  function fakeGit() {
    const commits: { parents: string[]; text: string }[] = [];
    const git = (args: string[], o: { input?: string } = {}) => {
      if (args[0] === 'merge-tree') return { code: 0, out: `${TREE}\0`, err: '' };
      if (args[0] === 'commit-tree') {
        const parents = args.filter((_, i) => args[i - 1] === '-p');
        commits.push({ parents, text: String(o.input ?? '') });
        return { code: 0, out: `${String(commits.length).repeat(40).slice(0, 40)}\n`, err: '' };
      }
      return { code: 1, out: '', err: 'not here' }; // ls-tree, show: no fragment
    };
    return { git, commits };
  }
  const candidates = [
    { id: 'EX-1', branch: 'queue/EX-1', tip: TIP, title: 'Add a thing', feature: 'Push' },
    { id: 'EX-2', branch: 'queue/EX-2', tip: 'f'.repeat(40), title: 'Fix the lock', feature: 'Locks' },
  ];
  const gate = () => ({ ok: true });

  it('squash with a conventional message: one parent each (the chain), the conventional subject and Queue-Tip', () => {
    const { git, commits } = fakeGit();
    const config = { ...SQUASH, ...CONV };
    const r = BM.runBatch({ git, base: BASE, candidates, gate, strategy: 'squash', message: (c: any) => BM.messageFor(c, { into: 'main', config }) });
    expect(r.landed.map((c: any) => c.id)).toEqual(['EX-1', 'EX-2']);
    expect(commits.map((c) => c.parents)).toEqual([[BASE], [r.landed[0].commit]]);
    expect(commits[0].text).toBe(`feat(push): add a thing (EX-1)\n\nQueue-Task: EX-1\nQueue-Tip: ${TIP}\n`);
    expect(commits[1].text.split('\n')[0]).toBe('fix(locks): fix the lock (EX-2)');
    expect(BM.squashTipOf(commits[1].text)).toBe('f'.repeat(40));
  });

  it('squash without a message callback: the titled squash subject and Queue-Tip', () => {
    const { git, commits } = fakeGit();
    BM.runBatch({ git, base: BASE, candidates: [candidates[0]], gate, strategy: 'squash' });
    expect(commits[0].parents).toEqual([BASE]);
    expect(commits[0].text).toBe(`Add a thing (EX-1)\n\nQueue-Task: EX-1\nQueue-Tip: ${TIP}\n`);
  });

  it('the default strategy keeps the two-parent merge commit and the plain subject', () => {
    const { git, commits } = fakeGit();
    BM.runBatch({ git, base: BASE, candidates: [candidates[0]], gate });
    expect(commits[0].parents).toEqual([BASE, TIP]);
    expect(commits[0].text).toBe("Merge branch 'queue/EX-1'\n");
  });
});

describe('GITFLOW-2: squashSubject and conventionalArea limits', () => {
  it('squashSubject cuts the title so the subject is at most 72 characters and keeps the id', () => {
    const long = `Add ${'word '.repeat(30)}end`;
    const s = BM.squashSubject({ id: 'EX-1', title: long, branch: 'queue/EX-1' });
    expect(s.length).toBeLessThanOrEqual(BM.SUBJECT_MAX);
    expect(s.endsWith(' (EX-1)')).toBe(true);
    expect(s.startsWith('Add word word')).toBe(true);
    expect(s).not.toMatch(/\s \(EX-1\)$/);
    expect(BM.squashSubject({ id: 'EX-1', title: 'Short title', branch: 'queue/EX-1' })).toBe('Short title (EX-1)');
  });

  it('squashSubject without an id: the title alone, cut at 72; without a title: the branch subject', () => {
    const s = BM.squashSubject({ title: 'x'.repeat(100), branch: 'queue/Y' });
    expect(s).toBe('x'.repeat(BM.SUBJECT_MAX));
    expect(BM.squashSubject({ title: '  Two   spaces  ' })).toBe('Two spaces');
    expect(BM.squashSubject({ branch: 'queue/Y' })).toBe("Squash branch 'queue/Y'");
  });

  it('conventionalArea is at most 24 characters, never ends in "-", and falls back to domain, then project', () => {
    expect(BM.conventionalArea({ feature: 'A very long feature name for the area' })).toBe('a-very-long-feature-name');
    expect(BM.conventionalArea({ feature: 'abcdefghijklmnopqrstuvw x' })).toBe('abcdefghijklmnopqrstuvw');
    expect(BM.conventionalArea({ feature: 'abcdefghijklmnopqrstuvw x' }).length).toBeLessThanOrEqual(24);
    expect(BM.conventionalArea({ feature: '---', domain: 'Queue Board' })).toBe('queue-board');
    expect(BM.conventionalArea({ project: 'Ravenseat' })).toBe('ravenseat');
    expect(BM.conventionalArea({})).toBe('');
  });
});

describe('GITFLOW-2: the squash message and the Queue-Tip trailer', () => {
  it('a squash message: the task subject, Queue-Task and Queue-Tip in one trailer block', () => {
    const msg = BM.messageFor({ branch: 'queue/EX-1', id: 'EX-1', title: 'Add a thing', squash: true, tip: TIP }, { into: 'develop', config: SQUASH });
    expect(msg).toBe(`Add a thing (EX-1)\n\nQueue-Task: EX-1\nQueue-Tip: ${TIP}`);
    const conv = BM.messageFor({ branch: 'queue/EX-1', id: 'EX-1', title: 'Add a thing', feature: 'Push', squash: true, tip: TIP }, { config: { ...SQUASH, ...CONV } });
    expect(conv.split('\n')[0]).toBe('feat(push): add a thing (EX-1)');
    expect(BM.squashTipOf(conv)).toBe(TIP);
    expect(BM.messageFor({ branch: 'queue/X', squash: true, tip: TIP }, {})).toBe(`Squash branch 'queue/X'\n\nQueue-Tip: ${TIP}`);
  });

  it('withTipTrailer adds the line once, joins a trailer block, and ignores a tip that is no full sha', () => {
    expect(BM.withTipTrailer('s\n\nQueue-Task: A', TIP)).toBe(`s\n\nQueue-Task: A\nQueue-Tip: ${TIP}`);
    expect(BM.withTipTrailer(`s\n\nQueue-Tip: ${TIP}`, TIP)).toBe(`s\n\nQueue-Tip: ${TIP}`);
    expect(BM.withTipTrailer('s', TIP)).toBe(`s\n\nQueue-Tip: ${TIP}`);
    expect(BM.withTipTrailer('s', 'abc123')).toBe('s');
  });

  it('squashTipOf reads only the closing trailer block, never the subject or the body', () => {
    expect(BM.squashTipOf(`Queue-Tip: ${TIP}`)).toBe(null);
    expect(BM.squashTipOf(`s\n\nQueue-Tip: ${TIP}\n\nbody`)).toBe(null);
    expect(BM.squashTipOf(`s\n\nbody\n\nQueue-Task: A\nQueue-Tip: ${TIP.toUpperCase()}`)).toBe(TIP);
  });

  it('squashedInto: only under merge.strategy squash, only a one-parent commit with the trailer, fail closed', () => {
    const record = (parents: string, body: string) => `${'b'.repeat(40)}\0${parents}\0${body}`;
    const calls: string[][] = [];
    const read = (out: string | null) => (args: string[]) => {
      calls.push(args);
      return out;
    };
    const one = record('c'.repeat(40), `s\n\nQueue-Task: A\nQueue-Tip: ${TIP}\n`);
    expect(BM.squashedInto(read(one), TIP, 'refs/heads/main', SQUASH)).toBe(true);
    expect(calls[0]).toContain(`--grep=Queue-Tip: ${TIP}`);
    expect(calls[0]).toContain('--fixed-strings');
    expect(BM.squashedInto(read(one), TIP, 'refs/heads/main', {})).toBe(false);
    expect(BM.squashedInto(read(record(`${'c'.repeat(40)} ${'d'.repeat(40)}`, `s\n\nQueue-Tip: ${TIP}`)), TIP, 'main', SQUASH)).toBe(false);
    expect(BM.squashedInto(read(record('c'.repeat(40), `s\n\nQueue-Tip: ${'e'.repeat(40)}`)), TIP, 'main', SQUASH)).toBe(false);
    expect(BM.squashedInto(read(null), TIP, 'main', SQUASH)).toBe(false);
    expect(BM.squashedInto(read(''), TIP, 'main', SQUASH)).toBe(false);
    expect(BM.squashedInto(read(one), 'abc', 'main', SQUASH)).toBe(false);
    expect(BM.squashCommitTip(read(one), 'HEAD')).toBe(TIP);
    expect(BM.squashCommitTip(read(null), 'HEAD')).toBe(null);
  });
});
