// board/editorlink.js: a file or file:line on the board opens in the owner's editor (ECO-6, owner 17.12).
//
// board.editor in queue.config.json: off (the default), vscode, cursor or zed. Off keeps every path plain text, as
// before. With an editor, a review finding's file:line, a merge conflict's files and the owned files in the detail
// panel are links of that editor's scheme: vscode://file/<abs>:<line>, cursor://file/<abs>:<line>, zed://file/<abs>:<line>.
// <abs> is the project root (GET /api/editor, behind the key) joined with the repo-relative path. A path with "..",
// a control character, or an absolute path outside the root stays plain text, so a link never points out of the project.
//
// A classic script in the board's shared scope, so everything is inside this function: window.QueueEditorLink is the
// one name it adds. Node (the board server and the tests) gets the same object through module.exports.
(function (root) {
  'use strict';

  const EDITORS = Object.freeze(['off', 'vscode', 'cursor', 'zed']);
  const LABELS = Object.freeze({ vscode: 'VS Code', cursor: 'Cursor', zed: 'Zed' });

  /** The editor from a setting value: one of EDITORS, anything else is off. */
  function editorName(x) {
    const v = String(x ?? 'off')
      .trim()
      .toLowerCase();
    return EDITORS.includes(v) ? v : 'off';
  }

  /** "src/a.js:12", "src/a.js:12:3" or "src/a.js" as { file, line } (line null when there is none). */
  function splitFileLine(text) {
    const s = String(text ?? '').trim();
    const m = /^(.+?):(\d+)(?::\d+)?$/.exec(s);
    // "C:12" is not a file with a line; a drive letter alone is never a file.
    if (m && !/^[A-Za-z]$/.test(m[1])) return { file: m[1], line: Number(m[2]) };
    return { file: s, line: null };
  }

  /** Forward slashes, no trailing slash. */
  const slashes = (p) => String(p ?? '').replace(/\\/g, '/');

  /**
   * The absolute path of a project file, or null when it is not one: empty, a control character, a ".." part, or an
   * absolute path outside the root (compared without case, since Windows paths are). A repo-relative path is joined
   * to the root.
   */
  function absPath(projectRoot, file) {
    const f = slashes(file).trim();
    if (!f || /[\u0000-\u001f\u007f]/.test(f) || f.split('/').includes('..')) return null;
    const r = slashes(projectRoot).replace(/\/+$/, '');
    if (!r) return null;
    const absolute = f.startsWith('/') || /^[A-Za-z]:\//.test(f);
    if (absolute) return f.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? f : null;
    return `${r}/${f.replace(/^(\.\/)+/, '')}`;
  }

  /** Each path part URL-encoded, a drive letter ("C:") kept as it is. */
  function encodePath(p) {
    return p
      .split('/')
      .map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)))
      .join('/');
  }

  /**
   * The editor link for a file (and line), or null with the editor off or a path that is not in the project.
   * vscode://file/C:/repo/src/a.js:12 on Windows, vscode://file/home/me/repo/src/a.js:12 on Linux and macOS.
   */
  function editorUrl(editor, projectRoot, file, line) {
    const name = editorName(editor);
    if (name === 'off') return null;
    const abs = absPath(projectRoot, file);
    if (!abs) return null;
    const p = encodePath(abs);
    const n = Number(line);
    return `${name}://file${p.startsWith('/') ? '' : '/'}${p}${Number.isInteger(n) && n > 0 ? `:${n}` : ''}`;
  }

  // ---- In the browser ----
  // The setting and the root come from GET /api/editor once (the first path drawn asks; the panel is drawn again when
  // the answer turns links on). Until then, and on any error, a path is plain text.
  const conf = { editor: 'off', root: '', asked: false };

  function configure(answer) {
    conf.editor = editorName(answer?.editor);
    conf.root = typeof answer?.root === 'string' ? answer.root : '';
    return { ...conf };
  }

  function ask() {
    if (conf.asked) return;
    // api() and t are the board's (board/api.js, board/core.js); without a key the next draw asks again.
    if (typeof api !== 'function' || typeof t === 'undefined' || !t?.key) return;
    conf.asked = true;
    api('/api/editor')
      .then((answer) => {
        const was = conf.editor;
        configure(answer);
        if (was !== conf.editor && typeof drawPanel === 'function') drawPanel();
      })
      .catch(() => {});
  }

  /**
   * A <code> for a path or path:line: inside a link to the editor when board.editor is on and the path is in the
   * project, otherwise plain (exactly the <code> the panel drew before). `o` overrides the setting (the tests).
   */
  function code(text, o = {}) {
    if (!o.editor) ask();
    const doc = o.document ?? root.document;
    const c = doc.createElement('code');
    c.textContent = String(text ?? '');
    const l = link(text, { editor: o.editor ?? conf.editor, root: o.root ?? conf.root });
    if (!l) return c;
    const a = doc.createElement('a');
    a.className = 'editor-link';
    a.setAttribute('href', l.href);
    a.title = l.title;
    a.append(c);
    return a;
  }

  /** The link for a shown path or path:line (pure): { href, title }, or null when it stays plain text. */
  function link(text, o = {}) {
    const editor = editorName(o.editor);
    const { file, line } = splitFileLine(text);
    const href = editorUrl(editor, o.root, file, line);
    return href ? { href, title: `Open in ${LABELS[editor]}` } : null;
  }

  const api_ = Object.freeze({ EDITORS, editorName, splitFileLine, absPath, editorUrl, link, configure, code });
  if (root) root.QueueEditorLink = api_;
  if (typeof module === 'object' && module?.exports) module.exports = api_;
})(typeof window !== 'undefined' ? window : null);
