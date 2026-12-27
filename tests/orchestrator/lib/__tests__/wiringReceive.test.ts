// =============================================================
// wiringReceive.test.ts: receive judges each exact WIRE line with the rules `wiring --apply` uses (WIRE-EXACT-FORM-1), so
// a line that would be refused after the merge is a fix-round item before it. Pure: the files are given as readers.
// The real receive is one case in __tests__/wiringFlow.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');
/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const WI = require('../../../../plugin/scripts/orchestrator/lib/wiringItems.js');

type Reader = (file: string) => string | null;
const itemsOf = (...lines: string[]) => WI.mergeItems([], WI.parseWiring(lines.join('\n')).items, { now: 'x' }).items;
const reader = (files: Record<string, string>): Reader => (f) => files[f] ?? null;
const FIX = 'ravenseat resume A --reason fix';
const lines = (items: unknown[], ...readers: Reader[]): string[] => WA.receiveLines(items, { readers: () => readers, fixCmd: FIX });

const good = 'WIRE src/a.ts | after `const a = 1;`: `const b = 2;`';

describe('receiveLines with the files: what --apply would refuse', () => {
  it('an anchor that is there once gives no line', () => {
    expect(lines(itemsOf(good), reader({ 'src/a.ts': 'const a = 1;\n' }))).toEqual([]);
  });

  it('a missing anchor, an anchor there twice and a line already there are each named, with one fix-round line', () => {
    const items = itemsOf(good, 'WIRE src/b.ts | before `x();`: `y();`', 'WIRE src/c.ts | after `one`: `two`');
    const out = lines(items, reader({ 'src/a.ts': 'let z;\n', 'src/b.ts': 'x();\nx();\n', 'src/c.ts': 'one\nx\ntwo\n' }));
    expect(out).toHaveLength(4);
    expect(out[0]).toContain('WIRE NOT APPLICABLE W1 (src/a.ts): the anchor `const a = 1;` is not in src/a.ts');
    expect(out[1]).toContain('WIRE NOT APPLICABLE W2 (src/b.ts): the anchor `x();` is in src/b.ts 2 times');
    expect(out[2]).toContain('WIRE NOT APPLICABLE W3 (src/c.ts): the line `two` is already in src/c.ts');
    expect(out[3]).toMatch(/^WIRE FIX ROUND: W1, W2, W3 /);
    expect(out[3]).toContain(FIX);
  });

  it('a target that does not exist says the track writes the new file itself', () => {
    const out = lines(itemsOf('WIRE changelog.d/A.md | after `Added`: `Fixed: x`'), reader({}));
    expect(out[0]).toContain('WIRE NOT APPLICABLE W1 (changelog.d/A.md): changelog.d/A.md does not exist');
    expect(out[0]).toContain('writes a new file itself');
  });

  it('a later item sees the earlier ones, as --apply does', () => {
    const items = itemsOf(good, 'WIRE src/a.ts | after `const b = 2;`: `const c = 3;`');
    expect(lines(items, reader({ 'src/a.ts': 'const a = 1;\n' }))).toEqual([]);
  });

  it('two readers (no trial merge): an item is named only when both refuse it', () => {
    const has = reader({ 'src/a.ts': 'const a = 1;\n' });
    const not = reader({ 'src/a.ts': 'let z;\n' });
    expect(lines(itemsOf(good), has, not)).toEqual([]);
    expect(lines(itemsOf(good), not, has)).toEqual([]);
    expect(lines(itemsOf(good), not, reader({}))[0]).toContain('the anchor `const a = 1;` is not in src/a.ts');
  });

  it('free text is in the fix-round line too, and a guard change is not', () => {
    const out = lines(itemsOf('WIRE src/a.ts | in launchDescriptors, the new row', 'WIRE .ravenseat/guards.json | after `a`: `b`'), reader({}));
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(/^WIRE NOT EXACT W1/);
    expect(out[1]).toMatch(/^WIRE GUARD W2/);
    expect(out[2]).toMatch(/^WIRE FIX ROUND: W1 /);
  });

  it('git that cannot read the files is said, never read as fine or as missing', () => {
    const broken: Reader = () => {
      throw new Error('bad object');
    };
    for (const out of [lines(itemsOf(good), broken), lines(itemsOf(good), reader({ 'src/a.ts': 'const a = 1;\n' }), broken)]) {
      expect(out).toHaveLength(1);
      expect(out[0]).toContain('WIRE NOT CHECKED W1');
      expect(out[0]).toContain('bad object');
    }
    expect(lines(itemsOf(good))[0]).toContain('WIRE NOT CHECKED W1');
  });
});

describe('receiveLines: an item the branch already holds (FR-246)', () => {
  const swap = 'WIRE src/r.ts | replace `const r = [];` with `const r = [A];`';
  const IN = /^WIRE IN BRANCH /;

  it('a replace item and an added-line item give one WIRE IN BRANCH line with the close command, and no fix round', () => {
    const items = itemsOf(swap, good, 'WIRE src/b.ts | before `x();`: `y();`');
    const out = lines(items, reader({ 'src/r.ts': 'const r = [A];\n', 'src/a.ts': '  const a = 1;\r\n  const b = 2;\r\n', 'src/b.ts': 'y();\nx();\n' }));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^WIRE IN BRANCH W1, W2, W3: /);
    expect(out[0]).toContain('ravenseat wiring A W1,W2,W3 --done "');
  });

  it('without fixCmd the close command has <task> in place of the id, and a line that is not there gets no fix round', () => {
    const out: string[] = WA.receiveLines(itemsOf(swap, good), { readers: () => [reader({ 'src/r.ts': 'const r = [A];\n', 'src/a.ts': 'let z;\n' })] });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^WIRE IN BRANCH W1: /);
    expect(out[0]).toContain('Close: ravenseat wiring <task> W1 --done "already in the branch"');
    expect(out[1]).toContain('WIRE NOT APPLICABLE W2');
  });

  it('a missing anchor with no new text there still gives WIRE NOT APPLICABLE and WIRE FIX ROUND', () => {
    const out = lines(itemsOf(swap, good), reader({ 'src/r.ts': 'const q = [];\n', 'src/a.ts': 'const b = 2;\n' }));
    expect(out).toHaveLength(3);
    expect(out[0]).toContain('WIRE NOT APPLICABLE W1');
    expect(out[1]).toContain('WIRE NOT APPLICABLE W2');
    expect(out[2]).toMatch(/^WIRE FIX ROUND: W1, W2 /);
  });

  it('a mixed delivery: only the item that is not there goes to the fix round', () => {
    const out = lines(itemsOf(swap, good), reader({ 'src/r.ts': 'const r = [A];\n', 'src/a.ts': 'let z;\n' }));
    expect(out[0]).toMatch(/^WIRE IN BRANCH W1: /);
    expect(out[1]).toContain('WIRE NOT APPLICABLE W2');
    expect(out[2]).toMatch(/^WIRE FIX ROUND: W2 /);
  });

  it('a new text that holds the old one is seen as made, and an old text left elsewhere is not', () => {
    const grow = itemsOf('WIRE src/r.ts | replace `A` with `A, B`');
    expect(lines(grow, reader({ 'src/r.ts': '[A, B]\n' }))[0]).toMatch(IN);
    expect(lines(grow, reader({ 'src/r.ts': '[A, B]\n[A]\n' })).join('\n')).not.toContain('WIRE IN BRANCH');
  });

  it('two lines added at the same anchor are both seen, in either order', () => {
    const two = itemsOf(good, 'WIRE src/a.ts | after `const a = 1;`: `const c = 3;`');
    for (const mid of ['const b = 2;\nconst c = 3;', 'const c = 3;\nconst b = 2;'])
      expect(lines(two, reader({ 'src/a.ts': `const a = 1;\n${mid}\n` }))[0]).toMatch(/^WIRE IN BRANCH W1, W2: /);
  });

  it('a replacement with nothing proves nothing, so a missing old text is still named', () => {
    const out = lines(itemsOf('WIRE src/r.ts | replace `gone` with ` `'), reader({ 'src/r.ts': 'a b\n' }));
    expect(out.join('\n')).not.toContain('WIRE IN BRANCH');
    expect(out[0]).toContain('WIRE NOT APPLICABLE W1');
  });

  describe('receive closes it (ANSWER-WIRE-FIT-1)', () => {
    type Closed = { ids: string[]; out: string[] };
    const run = (items: unknown[], tip: Reader, base?: Reader, takes = true): Closed => {
      const ids: string[] = [];
      const close = (list: string[]) => (takes ? (ids.push(...list), list) : []);
      return { ids, out: WA.receiveLines(items, { readers: () => [tip], base: base && (() => base), close, fixCmd: FIX }) };
    };

    it('closes the item with one line and no command or fix round; one whose text is missing is as before', () => {
      const r = run(itemsOf(swap, good), reader({ 'src/r.ts': 'const r = [A];\n', 'src/a.ts': 'let z;\n' }));
      expect(r.ids).toEqual(['W1']);
      expect(r.out).toHaveLength(3);
      expect(r.out[0]).toMatch(/^WIRE IN BRANCH W1: .*closed/);
      expect(r.out[0]).not.toContain('--done');
      expect(r.out[1]).toContain('WIRE NOT APPLICABLE W2');
      expect(r.out[2]).toMatch(/^WIRE FIX ROUND: W2 /);
    });

    it('an item that could not be closed keeps its close command', () => {
      const r = run(itemsOf(swap), reader({ 'src/r.ts': 'const r = [A];\n' }), undefined, false);
      expect(r.out).toHaveLength(1);
      expect(r.out[0]).toContain('ravenseat wiring A W1 --done "');
    });

    it('a line the branch added away from its anchor counts, and one the base already had does not (FLOW-SHOW-1)', () => {
      const tip = reader({ 'src/a.ts': 'const a = 1;\n// why\nconst b = 2;\n' });
      expect(run(itemsOf(good), tip, reader({ 'src/a.ts': 'const a = 1;\n' })).ids).toEqual(['W1']);
      expect(run(itemsOf(good), tip, reader({})).ids).toEqual(['W1']);
      for (const base of [reader({ 'src/a.ts': 'const a = 1;\nconst b = 2;\n' }), undefined]) {
        const r = run(itemsOf(good), tip, base);
        expect(r.ids).toEqual([]);
        expect(r.out[0]).toContain('WIRE NOT APPLICABLE W1');
      }
    });

    it('a line added away from its anchor that the file has more than once stays open, with its close command (reviewer-security#1:L1)', () => {
      const auth = itemsOf('WIRE src/r.ts | after `route("/b",`: `requireAuth,`');
      const file = (a: string, b: string, c: string) => reader({ 'src/r.ts': `route("/a",\n${a}h);\nroute("/b",\n${b}h);\nroute("/c",\n${c}h);\n` });
      const AUTH = 'requireAuth,\n';
      // Route C had the line, or the branch added it on two other routes: neither says route B has it.
      for (const [tip, base] of [[file(AUTH, '', AUTH), file('', '', AUTH)], [file(AUTH, '', AUTH), file('', '', '')]]) {
        const r = run(auth, tip, base);
        expect(r.ids).toEqual([]);
        expect(r.out).toHaveLength(1);
        expect(r.out[0]).toMatch(/^WIRE IN BRANCH W1: .*away from its anchor/);
        expect(r.out[0]).toContain('ravenseat wiring A W1 --done "already in the branch"');
      }
      // The only one in the file, but on route A (KS-S84 reviewer-security#1:L1 and #2:L1): the same.
      const one = run(auth, file(AUTH, '', ''), file('', '', ''));
      expect(one.ids).toEqual([]);
      expect(one.out).toHaveLength(1);
      expect(one.out[0]).toMatch(/^WIRE IN BRANCH W1: .*away from its anchor.*then close: ravenseat wiring A W1 --done "/);
      // At its anchor it is closed, however often the file has it.
      expect(run(auth, file(AUTH, AUTH, AUTH), file(AUTH, '', AUTH)).ids).toEqual(['W1']);
      // Beside an item that is closed, only the unsure one keeps a command.
      const both = run([...itemsOf(good, 'WIRE src/r.ts | after `route("/b",`: `requireAuth,`')], (f) => (f === 'src/a.ts' ? 'const a = 1;\nconst b = 2;\n' : file(AUTH, '', AUTH)(f)), file('', '', AUTH));
      expect(both.ids).toEqual(['W1']);
      expect(both.out).toHaveLength(2);
      expect(both.out[1]).toContain('ravenseat wiring A W2 --done "');
    });

    it('only blank and comment lines may stand between the anchor and the line for receive to close it', () => {
      const ids = (gap: string, name = 'src/a.ts', base = 'const a = 1;\n') =>
        run(itemsOf(good.replace('src/a.ts', name)), reader({ [name]: `const a = 1;\n${gap}\nconst b = 2;\n` }), reader({ [name]: base })).ids;
      for (const gap of ['', '// why', '\n  // why\n\n/* and why */', '<!-- why -->']) expect(ids(gap), gap).toEqual(['W1']);
      expect(ids('# why', 'src/a.py')).toEqual(['W1']);
      // Code, code between two comments, a comment that is still open (the line is then in it), and "# " where it is no comment.
      for (const gap of ['let z;', '/* x */ let z; /* y */', '/*', '// why\nlet z;', '# why']) expect(ids(gap), gap).toEqual([]);
      expect(ids('# A heading', 'docs/a.md')).toEqual([]);
      // Before the anchor too.
      const before = itemsOf('WIRE src/b.ts | before `x();`: `y();`');
      expect(run(before, reader({ 'src/b.ts': 'y();\n// why\nx();\n' }), reader({ 'src/b.ts': 'x();\n' })).ids).toEqual(['W1']);
      expect(run(before, reader({ 'src/b.ts': 'y();\nz();\nx();\n' }), reader({ 'src/b.ts': 'z();\nx();\n' })).ids).toEqual([]);
    });

    it('one added line does not close two items that ask for it, and a line of only signs proves nothing', () => {
      const two = itemsOf(good, 'WIRE src/a.ts | after `let z;`: `const b = 2;`');
      const base = reader({ 'src/a.ts': 'const a = 1;\nlet z;\n' });
      expect(run(two, reader({ 'src/a.ts': 'const a = 1;\nconst b = 2;\nlet z;\n' }), base).ids).toEqual(['W1']);
      const signs = itemsOf('WIRE src/a.ts | after `const a = 1;`: `});`');
      expect(run(signs, reader({ 'src/a.ts': 'const a = 1;\nlet z;\n});\n' }), base).ids).toEqual([]);
    });

    it('a guard change is never closed, and a base that cannot be read closes nothing', () => {
      const guard = itemsOf('WIRE .ravenseat/guards.json | after `a`: `b`');
      expect(run(guard, reader({ '.ravenseat/guards.json': 'a\nb\n' })).ids).toEqual([]);
      const broken: Reader = () => {
        throw new Error('bad object');
      };
      const r = run(itemsOf(good), reader({ 'src/a.ts': 'const a = 1;\n// why\nconst b = 2;\n' }), broken);
      expect(r.ids).toEqual([]);
      expect(r.out[0]).toContain('WIRE NOT CHECKED W1');
    });
  });

  it('two readers (a merge conflict): the tip, the last one, decides', () => {
    const base = reader({ 'src/r.ts': 'const r = [];\n' });
    const tip = reader({ 'src/r.ts': 'const r = [A];\n' });
    expect(lines(itemsOf(swap), base, tip)[0]).toMatch(IN);
    expect(lines(itemsOf(swap), tip, base)).toEqual([]);
  });
});
