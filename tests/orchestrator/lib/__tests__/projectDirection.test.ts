// The project direction (lib/projectDirection.js), its board route and its box on the Issues page. No process is started.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { directionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/direction.mjs';

const require = createRequire(import.meta.url);
const D = require('../../../../plugin/scripts/orchestrator/lib/projectDirection.js');
const BOX = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/plans/direction.js');

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A project tree and a data folder; own and proposed are the two files' texts. */
function project({ own = null, proposed = null }: { own?: string | null; proposed?: string | null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'direction-'));
  made.push(root);
  const place = { tree: path.join(root, 'tree'), folder: path.join(root, 'data') };
  const { file, proposal } = D.filesIn(place.tree);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(place.folder);
  if (own != null) fs.writeFileSync(file, own);
  if (proposed != null) fs.writeFileSync(proposal, proposed);
  const read = () => D.readDirection(place);
  const change = (o: object) => D.change(place, { expect: read().file.version, ...o });
  return { place, file, proposal, read, change, text: () => fs.readFileSync(file, 'utf8') };
}

const OWN = '# Project direction\n\n## What it is and who it is for\n\nA queue for small teams.\n\n## What matters most now\n\nOnboarding.\n';
const MAPPED = '# Project direction\n\n## What it is and who it is for\n\n- A queue (source: README.md)\n\n## What matters most now\n\n- Speed (source: plans)\n\n## What it is not meant to be\n';

describe('only an approved direction is given to a model', () => {
  it('gives nothing for no text, a draft, a mapped draft, or a file that calls itself approved', () => {
    for (const own of [null, OWN, `---\nstate: approved\n---\n${OWN}`]) {
      const d = project({ own }).read();
      expect(d.state).toBe(own ? 'draft' : 'none');
      expect(D.forModel(d)).toBeNull();
    }
    const mapped = project({ proposed: MAPPED }).read();
    expect([mapped.state, mapped.fields.what, D.forModel(mapped)]).toEqual(['draft', '- A queue', null]);
  });

  it('only the owner approves', () => {
    const p = project({ own: OWN });
    for (const by of ['', 'orchestrator', 'ISSUE-1']) expect(() => p.change({ approve: true, by })).toThrow(/owner's decision/);
    expect(p.read().state).toBe('draft');
    const d = p.change({ approve: true, by: 'owner', now: () => '2026-12-29T00:00:00.000Z' });
    expect([d.state, d.at]).toEqual(['approved', '2026-12-29T00:00:00.000Z']);
    expect(D.forModel(d)).toBe('## What it is and who it is for\nA queue for small teams.\n\n## What matters most now\nOnboarding.');
  });

  it('keeps the approved text in use after an edit, a removed file, and until the change is approved', () => {
    const p = project({ own: OWN });
    const approved = D.forModel(p.change({ approve: true, by: 'owner' }));
    fs.writeFileSync(p.file, OWN.replace('Onboarding', 'Everything'));
    expect(p.read().changed).toEqual(['now']);
    expect(D.forModel(p.read())).toBe(approved);
    fs.rmSync(p.file);
    expect(D.forModel(p.read())).toBe(approved);
    expect(() => p.change({ approve: true, by: 'owner' })).toThrow(/There is no/);
    fs.writeFileSync(p.file, OWN.replace('Onboarding', 'Everything'));
    expect(D.forModel(p.change({ approve: true, by: 'owner' }))).toContain('Everything');
  });

  it('a broken record approves nothing', () => {
    const p = project({ own: OWN });
    p.change({ approve: true, by: 'owner' });
    fs.writeFileSync(path.join(p.place.folder, 'direction-approved.json'), '{ "approved": ');
    expect(D.forModel(p.read())).toBeNull();
  });
});

describe('mapping again never overwrites what the user wrote', () => {
  it('shows a proposal per field, and only an accepted one changes the file', () => {
    const p = project({ own: OWN, proposed: MAPPED });
    const d = p.read();
    expect(d.proposals.map((x: { key: string; shown: string }) => [x.key, x.shown])).toEqual([['what', '- A queue (source: README.md)'], ['now', '- Speed (source: plans)']]);
    expect(p.text()).toBe(OWN);
    const [what, now] = d.proposals;
    D.answerProposal(p.place, { id: what.id, accept: false, expect: d.file.version });
    expect(p.text()).toBe(OWN);
    D.answerProposal(p.place, { id: now.id, accept: true, expect: d.file.version });
    expect(p.read().file.fields).toMatchObject({ what: 'A queue for small teams.', now: '- Speed' });
    expect(p.read().proposals).toEqual([]);
    // Both answers hold after the owner edits on; only a new text is proposed again.
    p.change({ fields: { now: 'My own words' } });
    expect(p.read().proposals).toEqual([]);
    fs.writeFileSync(p.proposal, MAPPED.replace('Speed', 'Safety'));
    expect(p.read().proposals.map((x: { text: string }) => x.text)).toEqual(['- Safety']);
  });

  it('leaves the approved text in use', () => {
    const p = project({ own: OWN });
    const approved = D.forModel(p.change({ approve: true, by: 'owner' }));
    fs.writeFileSync(p.proposal, MAPPED);
    expect(D.forModel(p.read())).toBe(approved);
  });

  it('gives the task only the proposal file, and the button back when it is done or cancelled', () => {
    const task = D.mapTask({ ids: ['KS-DIRECTION-MAP-2', 'X-9'], target: 'docs/queue/direction-proposal.md' });
    expect([task.id, task.owned_files]).toEqual(['KS-DIRECTION-MAP-3', ['docs/queue/direction-proposal.md']]);
    // A second mapping changes a file that is there, so it is no new file then.
    expect(task.new_files).toEqual(task.owned_files);
    expect(D.mapTask({ target: 'docs/queue/direction-proposal.md', exists: true })).not.toHaveProperty('new_files');
    // The owner's text may be a draft nobody approved, so the agent is not told to read it.
    expect(task.mission).toContain('Do not change direction.md');
    expect(task.mission).not.toMatch(/read it and/);
    for (const status of ['done', 'cancelled']) expect(D.mappingTask([{ id: task.id, status }])).toBeNull();
    expect(D.mappingTask([{ id: task.id, status: 'running' }])).toEqual({ id: task.id, status: 'running' });
  });
});

describe('saving', () => {
  it('keeps everything else in a file of another shape, with its line endings', () => {
    const own = '\uFEFFMy notes\r\n\r\n## Goals\r\nBe nice\r\n\r\n## what matters most now:\r\nOld\r\n\r\n## What matters most now\r\nTwice\r\n';
    const p = project({ own });
    expect(p.read().file.fields.now).toBe('Old');
    expect(p.read().file.rest).toContain('Be nice');
    p.change({ fields: { now: 'New\n## Not a part', not: 'A chat' } });
    const saved = ['\uFEFFMy notes', '', '## Goals', 'Be nice', '', '## what matters most now:', '', 'New', '### Not a part', '', '## What matters most now', 'Twice', '', '## What it is not meant to be', '', 'A chat', '', ''];
    expect(p.text()).toBe(saved.join('\r\n'));
    expect(p.read().file.fields).toMatchObject({ now: 'New\n### Not a part', not: 'A chat' });
  });

  it('refuses when the file changed since it was opened, and writes nothing', () => {
    const p = project({ own: OWN });
    const { version } = p.read().file;
    fs.writeFileSync(p.file, `${OWN}\nmore`);
    expect(() => p.change({ expect: version, fields: { now: 'x' }, approve: true, by: 'owner' })).toThrow(/changed on disk/);
    expect(p.text()).toBe(`${OWN}\nmore`);
    expect(p.read().state).toBe('draft');
  });

  it('never reads a file it cannot open as empty', () => {
    const p = project();
    fs.mkdirSync(p.file);
    expect(p.read().file.error).toMatch(/could not be read/);
    expect(() => p.change({ fields: { now: 'x' } })).toThrow(/could not be read/);
  });

  it('starts an empty project with the four headings, and stops at one page', () => {
    const p = project();
    p.change({ fields: { what: 'A tool' } });
    for (const f of D.FIELDS) expect(p.text()).toContain(`## ${f.heading}\n`);
    expect(() => p.change({ fields: { not: 'x'.repeat(D.MAX_CHARS) } })).toThrow(/one page/);
  });
});

describe('POST /api/direction', () => {
  const V = 'a'.repeat(16);
  const post = async (b: object) => {
    const calls: string[][] = [];
    const files: unknown[] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      const at = args.indexOf('--file');
      if (at >= 0) files.push(JSON.parse(fs.readFileSync(args[at + 1], 'utf8')));
      return { status: 200, answer: { ok: true } };
    };
    const no = (message: string) => ({ status: 400, answer: { ok: false, message } });
    const r = await directionRoutes({ tmpDir: () => os.tmpdir() }).direction(b, { no, run });
    return { r, calls, files };
  };

  it('approves the text the page showed, as the owner', async () => {
    expect((await post({ do: 'approve', expect: V })).calls).toEqual([['direction', 'approve', '--by', 'owner', '--expect', V]]);
    const saved = await post({ do: 'save', expect: V, fields: { now: 'x', other: 'y' }, settle: [V], approve: true });
    expect(saved.calls[0].slice(-3)).toEqual(['--approve', '--by', 'owner']);
    expect(saved.files).toEqual([{ fields: { now: 'x' }, settle: [V], expect: V }]);
  });

  it('refuses a body that names no text, a bad change or no field', async () => {
    for (const b of [{ do: 'approve' }, { do: 'accept', expect: V, id: '--by' }, { do: 'save', expect: V, fields: {} }, { do: 'x', expect: V }]) {
      const { r, calls } = await post(b);
      expect([r.status, calls]).toEqual([400, []]);
    }
  });
});

/** An element as the page's own el helper makes it, as a plain object: enough to find, type and click. */
interface El {
  attr: { id?: string; role?: string; text?: string; onclick?: () => void; oninput?: (e: { target: El }) => void };
  children: (El | string)[];
  value: string;
}
const all = (n: El | string): El[] => (typeof n === 'string' ? [] : [n, ...n.children.flatMap(all)]);

/** The box of the page, drawn on a project. */
async function openBox(p: ReturnType<typeof project>) {
  const sent: object[] = [];
  let root: El | null = null;
  const find = (is: (e: El) => boolean) => all(root!).find(is)!;
  const h = {
    el: (_: string, attr: El['attr'], ...children: unknown[]) => {
      const e = { attr: attr ?? {}, children: children.flat().filter((c) => c != null && c !== false) as El[], value: '', contains: () => false, focus() {} };
      return Object.assign(e, { replaceChildren: (...nodes: El[]) => void (e.children = nodes) });
    },
    message() {},
    async call(_: string, body?: { expect: string; fields: object; settle: string[] }) {
      if (!body) return { ok: true, ...p.read(), headings: D.FIELDS, max: D.MAX_CHARS, canMap: true, mapping: null };
      sent.push(body);
      return D.change(p.place, { fields: body.fields, expect: body.expect, settle: body.settle });
    },
  };
  const settled = () => new Promise((r) => setTimeout(r, 0));
  const click = async (text: string) => {
    find((e) => !!e.attr.onclick && e.attr.text === text).attr.onclick!();
    await settled();
  };
  const page = {} as { QueueProjectDirection: { box: (x: object) => El } };
  new Function('window', 'document', fs.readFileSync(BOX, 'utf8'))(page, { activeElement: null, getElementById: (id: string) => find((e) => e.attr.id === id) });
  root = page.QueueProjectDirection.box(h);
  await settled();
  const area = () => find((e) => e.attr.id === 'direction-now');
  const type = (value: string) => area().attr.oninput!({ target: { ...area(), value } });
  return { sent, root, find, click, area, type, again: () => page.QueueProjectDirection.box(h) };
}

it('the box keeps what is typed when a new mapping lands while the draft is open, and the next save goes through', async () => {
  const p = project({ proposed: MAPPED });
  const { click, area, type } = await openBox(p);
  await click('Edit');
  type('Typed');
  fs.writeFileSync(p.proposal, MAPPED.replace('Speed', 'Safety'));
  await click('Save as draft');
  expect(fs.existsSync(p.file)).toBe(false);
  expect(area().value).toBe('Typed');
  await click('Save as draft');
  expect(p.read().file.fields).toMatchObject({ what: '- A queue', now: 'Typed' });
  // The new point is not answered by it: it is shown beside the text.
  expect(p.read().proposals.map((x: { text: string }) => x.text)).toEqual(['- Safety']);
});

it('the box keeps what is typed when the file changed on disk, and does not write over it', async () => {
  const p = project({ own: OWN });
  const { sent, root, find, click, area, type, again } = await openBox(p);
  await click('Edit');
  type('Typed');
  fs.writeFileSync(p.file, OWN.replace('Onboarding', 'On disk'));
  await click('Save as draft');
  expect(p.text()).toContain('On disk');
  expect(find((e) => e.attr.role === 'alert').attr.text).toContain('changed on disk');
  expect(area().value).toBe('Typed');
  expect(again()).toBe(root);
  await click('Keep my text');
  await click('Save as draft');
  expect(sent).toHaveLength(2);
  expect(p.read().file.fields.now).toBe('Typed');
});
