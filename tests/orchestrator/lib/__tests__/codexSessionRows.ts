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
/** The session's tool call that runs a command, as Codex writes it: a program text with the line in it. */
export const runs = (command: string, at = Date.now() - 1000): Row =>
  row(at, 'response_item', { type: 'custom_tool_call', name: 'exec', call_id: `call-${(count += 1)}`, input: `const r = await tools.exec_command(${JSON.stringify({ cmd: command })});\ntext(r.output);` });
export const compacted = (at = Date.now() - 3000): Row => row(at, 'compacted', { message: '' });

/** Writes the session of one thread under `home` and gives its file. */
export function writeSession(home: string, rows: (Row | string)[], { source = 'vscode', thread = THREAD }: { source?: unknown; thread?: string } = {}): string {
  const dir = path.join(home, '.codex', 'sessions', '2026', '12', '27');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-27T10-00-00-${thread}.jsonl`);
  const all = [row(Date.now() - 60_000, 'session_meta', { id: thread, source }), ...rows];
  fs.writeFileSync(file, all.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  return file;
}
