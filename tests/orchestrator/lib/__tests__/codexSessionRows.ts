// Codex session files made by hand, with the field names Codex 0.179 writes (SELF-ACCESS-1). No text here comes from a real session.
import fs from 'node:fs';
import path from 'node:path';

export type Row = Record<string, unknown>;
export const THREAD = '01234567-89ab-7cde-8f01-23456789abcd';

let count = 0;
const row = (at: number, type: string, payload: Row, extra: Row = {}): Row => ({ timestamp: new Date(at).toISOString(), type, payload, ...extra });

type Typed = { at?: number; trigger?: string; agent?: string | null; from?: string; kind?: string; order?: boolean; started?: boolean };
/** A user row and the start of its turn; by default the person's own, sent from the composer. */
export const says = (text: string, { at = Date.now() - 5000, trigger = 'composer', agent = null, from = 'user', kind = 'user.text', order = true, started = true }: Typed = {}): Row[] => {
  const turn = `turn-${(count += 1)}`;
  const meta = { turn_id: turn, content_item_metadata: [{ provenance: { type: from } }], content_item_kinds: [kind] };
  const start = row(at, 'event_msg', { type: 'task_started', turn_id: turn, turn_attribution: { turn_trigger: trigger, initiating_agent_path: agent } });
  const message = { type: 'message', role: 'user', id: `msg-${turn}`, content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: meta };
  return [...(started ? [start] : []), row(at, 'response_item', message, order ? { metadata: { user_input_order: 0 } } : {})];
};
/** The session's own text. */
export const asks = (text: string, at = Date.now() - 9000): Row => row(at, 'response_item', { type: 'message', role: 'assistant', id: `msg-${(count += 1)}`, content: [{ type: 'output_text', text }] });
/**
 * The session's tool call that runs a command. custom_tool_call, a program text with the line in it, is what the desktop sessions
 * of 0.179 have; the two others are the forms of the API Codex speaks, not seen for a command in a file here.
 */
const CALLS = {
  custom_tool_call: (cmd: string): Row => ({ name: 'exec', input: `const r = await tools.exec_command(${JSON.stringify({ cmd })});\ntext(r.output);` }),
  function_call: (command: string): Row => ({ name: 'shell', arguments: JSON.stringify({ command, workdir: '/x' }) }),
  local_shell_call: (command: string): Row => ({ action: { type: 'exec', command: ['bash', '-lc', command] } }),
};
export const runs = (command: string, at = Date.now() - 1000, type: keyof typeof CALLS = 'custom_tool_call'): Row =>
  row(at, 'response_item', { type, call_id: `call-${(count += 1)}`, ...CALLS[type](command) });
/** A row longer than what is read of a file's end (session.js TAIL). */
export const padding = (at = Date.now() - 7000): Row => row(at, 'event_msg', { type: 'x', text: 'x'.repeat(8 * 1024 * 1024) });
export const compacted = (at = Date.now() - 3000): Row => row(at, 'compacted', { message: '' });

/**
 * A made git, (args) => output or null, where `ids` wait on the local main, whose newest commit is `tip` (SELF-AUTOPUSH-1). An
 * id is a task the queue merged, and null is a commit from outside it. first: the remote has no main yet; behind: commits only
 * the remote has.
 */
export const waitingGit = ({ tip, ids = ['A-1'], first = false, behind = 0 }: { tip: string; ids?: (string | null)[]; first?: boolean; behind?: number }) => (args: string[]): string | null => {
  const [US, RS] = [0x1f, 0x1e].map((c) => String.fromCharCode(c));
  const last = args.at(-1) ?? '';
  if (args[0] === 'rev-parse') {
    if (last === '--git-dir') return '.git';
    if (last.startsWith('refs/remotes/')) return first ? null : 'b2'.repeat(20);
    return ['main', tip].includes(last.replace(/\^\{commit\}$/, '').replace(/^refs\/heads\//, '')) ? tip : null;
  }
  if (args[0] === 'merge-base') return [tip, 'b2'.repeat(20)].includes(args[2]) ? '' : null;
  if (args[0] === 'rev-list') return String(behind);
  if (args[0] !== 'log') return null;
  const shas = [tip, ...ids.slice(1).map((_, i) => String(i + 1).padStart(40, 'c')), 'b2'.repeat(20)];
  return ids
    .map((id, i) => {
      const [subject, at] = [id ? `merge ${id}` : 'by hand', Date.now() - 60_000];
      const rest = args.includes('--name-only')
        ? [new Date(at).toISOString(), subject, id ? `${subject}\n\nQueue-Task: ${id}` : subject, '\na.txt']
        : [String(Math.floor(at / 1000)), subject, id ?? ''];
      return RS + [shas[i], shas[i + 1], ...rest].join(US);
    })
    .join('\n');
};

/** Writes the session of one thread under `home` and gives its file. */
export function writeSession(home: string, rows: (Row | string)[], { source = 'vscode', thread = THREAD }: { source?: unknown; thread?: string } = {}): string {
  const dir = path.join(home, '.codex', 'sessions', '2026', '12', '27');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-27T10-00-00-${thread}.jsonl`);
  const all = [row(Date.now() - 60_000, 'session_meta', { id: thread, source }), ...rows];
  fs.writeFileSync(file, all.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  return file;
}
