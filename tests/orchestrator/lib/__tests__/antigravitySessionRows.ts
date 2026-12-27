// Antigravity transcripts made by hand, with the field names agy 1.6.4 writes (AGY-OWNER-APP-1). No text here comes from a real conversation.
import fs from 'node:fs';
import path from 'node:path';

export type Row = Record<string, unknown>;
export const CONV = '0a1b2c3d-4e5f-4a6b-8c7d-0123456789ab';
export const OTHER = '9f8e7d6c-5b4a-4392-8170-ba9876543210';
export const APP = 'antigravity';
export const CLI = 'antigravity-cli';

let step = 0;
const row = (at: number, type: string, source: string, more: Row = {}): Row => ({ step_index: (step += 1), source, type, status: 'DONE', created_at: new Date(at).toISOString(), ...more });

type Typed = { at?: number; type?: string; source?: string };
/** The person's own message; by default 5 seconds old. */
export const says = (content: unknown, { at = Date.now() - 5000, type = 'USER_INPUT', source = 'USER_EXPLICIT' }: Typed = {}): Row => row(at, type, source, { content });
/** The same text in the tags the model reads it in, with what the client adds after it. */
export const framed = (text: string, extra = '<ADDITIONAL_METADATA>\nThe local time is 10:00.\n</ADDITIONAL_METADATA>'): string => `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n${extra}`;
/** The conversation's own text. */
export const asks = (content: string, at = Date.now() - 9000): Row => row(at, 'PLANNER_RESPONSE', 'MODEL', { content });
/** The conversation's tool call that runs a command. */
export const runs = (CommandLine: string, at = Date.now() - 1000): Row => row(at, 'PLANNER_RESPONSE', 'MODEL', { tool_calls: [{ name: 'run_command', args: { CommandLine, WaitMsBeforeAsync: 5000 } }] });
export const toolResult = (content: string, at = Date.now() - 4000): Row => row(at, 'GENERIC', 'MODEL', { content });
export const system = (content: string, at = Date.now() - 4000): Row => row(at, 'SYSTEM_MESSAGE', 'SYSTEM', { content });
export const compacted = (at = Date.now() - 7000): Row => row(at, 'CHECKPOINT', 'SYSTEM', { content: '' });

type Where = { conversation?: string; app?: string; name?: string };
/** Writes one conversation's transcript under `home` and gives its file. */
export function writeTranscript(home: string, rows: (Row | string)[], { conversation = CONV, app = APP, name = 'transcript_full.jsonl' }: Where = {}): string {
  const dir = path.join(home, '.gemini', app, 'brain', conversation, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  return file;
}
