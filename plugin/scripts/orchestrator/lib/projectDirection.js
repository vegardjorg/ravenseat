// =============================================================
// projectDirection.js: the project's direction, one short text in four fields that wishes are assessed against.
//
// The owner's text is direction.md in the docs folder. A mapping task writes only direction-proposal.md beside it, so
// mapping again cannot touch what the owner wrote. The approval is a record in the data folder that holds the approved
// text itself (family direction-approved, closed to queue agents): the file alone never counts, and after a later edit the
// last approved text stays in use. A model gets the text through forModel, nothing else.
//
// Used by: cli/direction.mjs, queue-board/api/direction.mjs. Tested in: projectDirection.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { family } = require('./store/families.js');

const FILE = path.posix.basename(family('direction').file);
const PROPOSAL_FILE = path.posix.basename(family('direction-proposal').file);
const FAMILY = 'direction-approved';
/** The fields in their order. The heading is what stands in the file. */
const FIELDS = Object.freeze([
  Object.freeze({ key: 'what', heading: 'What it is and who it is for' }),
  Object.freeze({ key: 'now', heading: 'What matters most now' }),
  Object.freeze({ key: 'not', heading: 'What it is not meant to be' }),
  Object.freeze({ key: 'yes', heading: 'What it takes to say yes to a wish' }),
]);
const KEYS = Object.freeze(FIELDS.map((f) => f.key));
/** About one page, all four fields together. */
const MAX_CHARS = 4000;
const TITLE = '# Project direction';
const OWNER_BY = new Set(['owner', 'theBoard']);
const TASK_PREFIX = 'KS-DIRECTION-MAP';
const TASK_ID = new RegExp(`^${TASK_PREFIX}-(\\d+)$`);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
const emptyFields = () => Object.fromEntries(KEYS.map((k) => [k, '']));
const hasText = (fields) => KEYS.some((k) => fields[k]);
const refuse = (message, code) => Object.assign(new Error(message), { code });

/** A tree's direction file and proposal file, in the docs folder the catalog is in too. */
function filesIn(tree) {
  const dir = require('./projectRoot.js').configHome(tree, { fs }).docsDir;
  return { file: path.join(dir, FILE), proposal: path.join(dir, PROPOSAL_FILE) };
}

// ---- the text -------------------------------------------------------------------------------------------------------

const plainHeading = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const KEY_OF = new Map(FIELDS.map((f) => [plainHeading(f.heading), f.key]));

/**
 * The text cut at its headings (# and ##), nothing dropped: joining head and body of every part gives the text again.
 * key: the field a part holds, null for anything else. A heading that comes twice is a field only the first time.
 */
function parts(text) {
  const out = [{ key: null, head: '', body: '' }];
  const seen = new Set();
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const m = /^\uFEFF?#{1,2}\s+(.*?)[\s#]*$/.exec(line);
    if (!m) {
      out[out.length - 1].body += line;
      continue;
    }
    const key = KEY_OF.get(plainHeading(m[1])) ?? null;
    out.push({ key: key && !seen.has(key) ? key : null, head: line, body: '' });
    if (key) seen.add(key);
  }
  return out;
}

const bodyText = (body) => body.replace(/\r\n/g, '\n').trim();

/** The four fields of a text, and `rest`: what else stands in it (shown, and kept on save). */
function parse(text) {
  const fields = emptyFields();
  const rest = [];
  for (const p of parts(text ?? '')) {
    if (p.key) fields[p.key] = bodyText(p.body);
    else if (p.body.trim() || (p.head.trim() && p.head.replace('\uFEFF', '').trim() !== TITLE)) rest.push(bodyText(p.head + p.body));
  }
  return { fields, rest: rest.join('\n\n') };
}

/** A field as it can be stored: a line that would start a new part of the file becomes a smaller heading. */
const cleanField = (v) =>
  String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/^#{1,2}(?=\s)/gm, '###')
    .trim();

/** `text` with these fields changed; every other byte stays, also the file's line endings. */
function withFields(text, fields) {
  const now = parse(text).fields;
  const eol = /\r\n/.test(text ?? '') ? '\r\n' : '\n';
  const block = (value) => `\n${value ? `${value}\n\n` : ''}`.replace(/\n/g, eol);
  const next = Object.fromEntries(KEYS.map((k) => [k, Object.hasOwn(fields, k) ? cleanField(fields[k]) : now[k]]));
  if (!text?.trim()) return `${TITLE}\n\n${FIELDS.map((f) => `## ${f.heading}\n${block(next[f.key])}`).join('')}`.replace(/\n+$/, '\n');
  const list = parts(text);
  let out = list
    .map((p) => (p.key && next[p.key] !== now[p.key] ? `${p.head.replace(/\r?\n$/, '')}${eol}${block(next[p.key])}` : p.head + p.body))
    .join('');
  for (const f of FIELDS)
    if (next[f.key] && !list.some((p) => p.key === f.key)) out = `${out.replace(/\s*$/, '')}${eol}${eol}## ${f.heading}${eol}${block(next[f.key])}`;
  return out;
}

/** A proposed field without its "(source: ...)" notes: they are for the owner's check, not for the text itself. */
const withoutSources = (text) => cleanField(text.replace(/[ \t]*\(sources?: [^()\n]*\)/gi, ''));

// ---- reading --------------------------------------------------------------------------------------------------------

/** { text, error }: text null when there is no file. A file that cannot be read is an error, never an empty text. */
function readText(file) {
  try {
    return { text: fs.readFileSync(file, 'utf8'), error: null };
  } catch (e) {
    return { text: null, error: e?.code === 'ENOENT' ? null : `${file} could not be read (${e?.code ?? e?.message})` };
  }
}

const versionOf = (text) => (text == null ? 'none' : hash(text));
const store = (folder) => require('./store/index.js').openStore({ folder });

/** The owner's record rebuilt field by field. A broken one approves nothing. */
function cleanRecord(j) {
  const a = isObject(j?.approved) && isObject(j.approved.fields) ? j.approved : null;
  const fields = a && Object.fromEntries(KEYS.map((k) => [k, typeof a.fields[k] === 'string' ? a.fields[k] : '']));
  const settled = isObject(j?.settled) ? j.settled : {};
  return {
    version: 1,
    approved: fields && hasText(fields) ? { fields, by: String(a.by ?? ''), at: String(a.at ?? '') } : null,
    settled: Object.fromEntries(KEYS.filter((k) => typeof settled[k] === 'string').map((k) => [k, settled[k]])),
  };
}

/** The proposed changes still open: not what the file says already, and not one the owner has answered. */
function openProposals(text, fields, settled) {
  const proposed = parse(text).fields;
  return FIELDS.flatMap(({ key }) => {
    const value = withoutSources(proposed[key]);
    const id = hash(`${key}\n${value}`);
    return value && value !== fields[key] && settled[key] !== id ? [{ key, id, text: value, shown: proposed[key] }] : [];
  });
}

/**
 * The direction of the project in `tree`. fields is the approved text when state is approved, else the draft; only
 * forModel says what a model may get.
 * @param {{ tree: string, folder: string }} x  tree: the main tree; folder: the queue's data folder
 * @returns {{ state: 'none'|'draft'|'approved', fields: object, at: string|null, changed: string[], proposals: object[],
 *   file: { path: string, exists: boolean, version: string, fields: object, rest: string, error: string|null } }}
 *   changed: the fields of the file that differ from the approved text; version: what a write must name (expect)
 */
function readDirection({ tree, folder }) {
  const at = filesIn(tree);
  const own = readText(at.file);
  const record = cleanRecord(store(folder).readJson(FAMILY));
  const { fields, rest } = parse(own.text);
  const proposals = own.error ? [] : openProposals(readText(at.proposal).text, fields, record.settled);
  const { approved } = record;
  const draft = hasText(fields) ? fields : { ...emptyFields(), ...Object.fromEntries(proposals.map((p) => [p.key, p.text])) };
  return {
    state: approved ? 'approved' : hasText(draft) ? 'draft' : 'none',
    fields: approved ? approved.fields : draft,
    at: approved?.at || null,
    changed: approved && own.text != null ? KEYS.filter((k) => fields[k] !== approved.fields[k]) : [],
    proposals,
    file: { path: path.relative(tree, at.file).split(path.sep).join('/'), exists: own.text != null, version: versionOf(own.text), fields, rest, error: own.error },
  };
}

/** The text a model gets: the approved fields, or null when the owner has approved none. */
function forModel(d) {
  if (d?.state !== 'approved') return null;
  return FIELDS.filter((f) => d.fields[f.key]).map((f) => `## ${f.heading}\n${d.fields[f.key]}`).join('\n\n');
}

// ---- writing --------------------------------------------------------------------------------------------------------

/**
 * The one write. fields: what to change in the file (left out: nothing); expect: the version the owner looked at;
 * settle: ids of proposals that are answered with it; approve: the text as it then stands becomes the approved one.
 * Throws with code ECHANGED when the file or a proposal is no longer what was looked at; nothing is written then.
 */
function change({ tree, folder }, { fields = {}, expect = null, settle = [], approve = false, by = '', now = () => new Date().toISOString() }) {
  if (approve && !OWNER_BY.has(by)) throw refuse('Approving the project direction is the owner\'s decision (--by owner). Nothing was changed.', 'EOWNER');
  const st = store(folder);
  return st.withLock(() => {
    const d = readDirection({ tree, folder });
    if (d.file.error) throw refuse(`${d.file.error}. Nothing was changed.`, 'EREAD');
    if (expect !== d.file.version) throw refuse(`${d.file.path} has changed on disk since you opened it. Nothing was written.`, 'ECHANGED');
    const answered = settle.map((id) => d.proposals.find((p) => p.id === id));
    if (answered.includes(undefined)) throw refuse('That proposed change is no longer there or has changed. Nothing was written.', 'ECHANGED');
    const { file } = filesIn(tree);
    const text = readText(file).text;
    const next = Object.keys(fields).length ? withFields(text, fields) : text;
    // A missing file is not an empty text: approving it would take the approved text out of use.
    if (approve && next == null) throw refuse(`There is no ${d.file.path} to approve. Nothing was changed.`, 'EMISSING');
    const after = parse(next).fields;
    const size = KEYS.reduce((n, k) => n + after[k].length, 0);
    if ((next !== text || approve) && size > MAX_CHARS)
      throw refuse(`The direction is ${size} characters, and one page is at most ${MAX_CHARS}. Shorten it first. Nothing was changed.`, 'ELONG');
    // The file first: stopped between the two writes, the text is one that waits for approval, never one in use unseen.
    if (next !== text) require('./store/fileBackend.js').writeText(file, next);
    if (approve || answered.length)
      st.update(FAMILY, (j) => {
        const r = cleanRecord(j);
        for (const p of answered) r.settled[p.key] = p.id;
        // Approving an empty text takes the approval back.
        if (approve) r.approved = hasText(after) ? { fields: after, by, at: now() } : null;
        return r;
      });
    return readDirection({ tree, folder });
  });
}

/** Accepts one proposed change (its text goes into the file, still to be approved) or declines it (the file stays). */
function answerProposal(place, { id, accept, expect = null }) {
  const p = readDirection(place).proposals.find((x) => x.id === id);
  return change(place, { fields: accept && p ? { [p.key]: p.text } : {}, expect, settle: [id] });
}

// ---- the mapping task -----------------------------------------------------------------------------------------------

/** The mapping task that waits or runs, or null: a done or cancelled one gives the button back. */
function mappingTask(tasks) {
  const o = (tasks ?? []).find((x) => TASK_ID.test(x?.id ?? '') && !['done', 'cancelled'].includes(x.status));
  return o ? { id: o.id, status: o.status } : null;
}

/** Is there anything a mapping could read? names: the files at the project's root. */
const canMap = ({ names = [], description = '', plans = 0, decisions = 0 }) =>
  names.some((n) => /^readme(\.|$)/i.test(n)) || !!String(description ?? '').trim() || plans > 0 || decisions > 0;

/**
 * The task that writes the draft. ids: every id taken, archived ones too. target: the proposal file, from the root;
 * exists: it is there already, from an earlier mapping.
 */
function mapTask({ ids = [], target, exists = false }) {
  const top = Math.max(0, ...ids.map((id) => Number(TASK_ID.exec(id)?.[1] ?? 0)));
  return {
    id: `${TASK_PREFIX}-${top + 1}`,
    title: 'Map the project: a draft of its direction',
    class: 'K',
    domain: 'ci',
    feature: 'issues',
    value: 6,
    content_min: 15,
    added_by: 'project direction',
    owned_files: [target],
    ...(exists ? {} : { new_files: [target] }),
    own_track: 'the owner asked for it on the Issues page',
    mission: [
      `Write a draft of the project's direction in ${target}: at most one page, in plain words. The owner edits and approves it; wishes are then assessed against it.`,
      `## Read\nThe README, the project's description where its package file has one, the plans (ravenseat plan show) and the accepted decisions (ravenseat catalog show). Do not read issues. Do not change ${FILE} in the same folder.`,
      `## Write\nReplace the whole of ${target} with exactly these headings:\n\n${TITLE}\n\n${FIELDS.map((f) => `## ${f.heading}`).join('\n\n')}\n\nUnder each, short points, one per line, each ending with where it comes from: "- The point (source: the README)". A field no source says anything about stays empty: never guess, and say in the report which are empty. ${MAX_CHARS} characters at most in all.`,
      '## Failure paths\n- A source is missing or cannot be read -> go on without it and name it in the report (test: manual)\n- No source says anything at all -> deliver the four headings empty (test: manual)',
      `## Deliver\nOnly ${target}, committed. No code, no test and no changelog line.`,
    ].join('\n\n'),
    acceptance: [
      `${target} has the four headings, and every point names its source (manual: read the file)`,
      'A field without a source is empty (manual: read the file)',
    ],
  };
}

module.exports = {
  FAMILY, FIELDS, FILE, MAX_CHARS, PROPOSAL_FILE,
  answerProposal, canMap, change, filesIn, forModel, mapTask, mappingTask, parse, readDirection, withFields,
};
