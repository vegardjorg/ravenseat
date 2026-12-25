// =============================================================
// startBoard.ts: starts the real board (queue-board.mjs) for a test and stops it again (LESS-BOARD-TEST-1).
//
// It lies in helpers/ on purpose: scripts/test-pools.mjs reads an import from helpers/ as the sign of an E2E test.
// The key file, the start line and the key come from boardKey.ts. No error text here carries the key.
// =============================================================
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { boardOpen, keyFileArgs, START_LINE } from '../boardKey';

const BOARD = path.resolve(__dirname, '..', '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board.mjs');

/** A port the OS says is free now. */
export const freePort = () =>
  new Promise<number>((done) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => done(p));
    });
  });

/** Ends the process and waits for its exit: Windows will not delete the folder it runs in before that. */
export async function stopProcess(proc: ChildProcess): Promise<void> {
  if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return;
  const gone = new Promise((done) => proc.once('exit', done));
  proc.kill();
  await gone;
}

/** `key` and `keyFile` are '' for a board started without a key file; `output` is stdout and stderr so far. */
export type Board = { base: string; key: string; port: number; keyFile: string; output: () => string; stop: () => Promise<void> };

/**
 * Starts the board in `cwd` with exactly this env, and waits for its start line (and its key, unless keyFile is false).
 * Throws with the output, the key hidden, when the board ends first or the time is up; the process is stopped then.
 */
export async function startBoard(cwd: string, env: NodeJS.ProcessEnv, { args = [] as string[], keyFile = true, timeoutMs = 60_000 } = {}): Promise<Board> {
  const port = await freePort();
  const kf = keyFile ? keyFileArgs() : null;
  const proc = spawn(process.execPath, [BOARD, '--port', String(port), ...(kf?.args ?? []), ...args], { cwd, env, windowsHide: true });
  let all = '';
  proc.stdout.on('data', (d) => (all += String(d)));
  proc.stderr.on('data', (d) => (all += String(d)));
  let ended = ''; // set on close, not on exit: all the output is read then
  proc.once('error', (e) => (ended ||= e.message)).once('close', (code, signal) => (ended ||= `exit code ${code ?? signal}`));
  const stop = () => stopProcess(proc);
  const late = Date.now() + timeoutMs;
  try {
    for (;;) {
      const open = kf ? boardOpen(all, kf.file) : /Queue: /.test(all) ? START_LINE.exec(all) : null;
      if (open) return { base: open[1], key: open[2] ?? '', port, keyFile: kf?.file ?? '', output: () => all, stop };
      if (ended || Date.now() > late) {
        const why = ended ? `the board ended (${ended}) before its start line` : `the board printed no start line in ${timeoutMs} ms`;
        throw new Error(`${why}: ${all.replace(/#key=\S+/g, '#key=...')}`);
      }
      await new Promise((done) => setTimeout(done, 50));
    }
  } catch (e) {
    await stop();
    throw e;
  }
}
