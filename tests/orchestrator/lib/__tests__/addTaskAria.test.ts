// cicd-RV91 (ECO-6 review rest): board/addtask.js. An error is tied to its field (aria-invalid and aria-describedby on
// the error list), and Enter on an empty title shows one message, not the hint and the error both. Unit level: a small
// fake document, no process, no server.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const addTaskJs = fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'addtask.js'), 'utf8');
const w: Any = {};
new Function('window', addTaskJs)(w);
const T: Any = w.QueueAddTask;

function fakeDoc(): Any {
  const doc: Any = { activeElement: null };
  doc.createElement = (tag: string) => {
    const e: Any = { tagName: tag.toUpperCase(), attrs: {}, children: [], on: {}, value: '', disabled: false, hidden: false, textContent: '' };
    e.setAttribute = (k: string, v: string) => (e.attrs[k] = v);
    e.removeAttribute = (k: string) => delete e.attrs[k];
    e.addEventListener = (k: string, fn: Any) => (e.on[k] = fn);
    e.append = (...c: Any[]) => e.children.push(...c);
    e.replaceChildren = (...c: Any[]) => (e.children = c);
    e.focus = () => (doc.activeElement = e);
    return e;
  };
  return doc;
}

describe('invalidFields', () => {
  it('a Title line marks the title, a Project line the project, any other line no field', () => {
    expect(T.invalidFields(['Title is missing.'])).toEqual({ title: true, project: false });
    expect(T.invalidFields(['Project: one short word (letters, digits, dot, dash or underscore).'])).toEqual({ title: false, project: true });
    expect(T.invalidFields(['The board does not answer.'])).toEqual({ title: false, project: false });
    expect(T.invalidFields(null)).toEqual({ title: false, project: false });
  });
});

describe('the form ties an error to its field', () => {
  it('Enter on an empty title: one message (the error), the title invalid and described by the error list', async () => {
    const form = T.create({ document: fakeDoc(), post: vi.fn() });
    await form.submit();
    const v = T.view(form.state());
    expect(v.error).toEqual(['Title is missing.']);
    expect(v.hint).toBe('');
    expect(form.title.attrs['aria-invalid']).toBe('true');
    expect(form.title.attrs['aria-describedby']).toBe('add-task-error');
    expect(form.project.attrs['aria-invalid']).toBeUndefined();
    expect(form.project.attrs['aria-describedby']).toBe('add-task-project-help');
  });

  it('a bad project keeps its help and adds the error list; typing clears the marks again', async () => {
    const form = T.create({ document: fakeDoc(), post: vi.fn() });
    form.title.value = 'A task';
    form.project.value = 'two words';
    await form.submit();
    expect(form.project.attrs['aria-invalid']).toBe('true');
    expect(form.project.attrs['aria-describedby']).toBe('add-task-project-help add-task-error');
    expect(form.title.attrs['aria-invalid']).toBeUndefined();
    form.project.value = 'one';
    form.project.on.input();
    expect(form.project.attrs['aria-invalid']).toBeUndefined();
    expect(form.project.attrs['aria-describedby']).toBe('add-task-project-help');
  });
});
