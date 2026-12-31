// notify-sound 1.1.0: a sample user hook for owner.needed and queue.idle (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Plays a short sound on this machine when questions wait on you or the queue has nothing left to do. No network.
//   Windows: a console beep through PowerShell   macOS: afplay with a system sound   Linux: paplay
// `ravenseat hooks enable notify-sound` wires it on both events. It stops the sound after 5 s and always exits 0: a
// machine without sound is one note in hooks.log. Plain Node, no imports from Ravenseat: edit it freely (another
// sound file, or a different beep per event).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const EVENTS = ['owner.needed', 'queue.idle'];

/** The command that plays the sound on this platform: [cmd, ...args], or null when there is none. */
export function commandFor(platform, event = 'owner.needed') {
  const high = event === 'owner.needed'; // a higher tone when you are needed
  if (platform === 'win32')
    return ['powershell', '-NoProfile', '-NonInteractive', '-Command', `[console]::beep(${high ? 880 : 440},300)`];
  if (platform === 'darwin') return ['afplay', `/System/Library/Sounds/${high ? 'Glass' : 'Pop'}.aiff`];
  if (platform === 'linux') return ['paplay', `/usr/share/sounds/freedesktop/stereo/${high ? 'message-new-instant' : 'complete'}.oga`];
  return null;
}

/** Plays it; true when the command ran and exited 0. */
function play(cmd) {
  const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'ignore', timeout: 5000, windowsHide: true });
  return !r.error && r.status === 0;
}

/**
 * Reads the payload, plays at most one sound, prints one JSON note line. Always returns 0. bell: the terminal bell, tried when
 * nothing played. Only a terminal can ring it, and a hook in the background has none, so the note never counts it as a sound.
 * @param {{ input: string, platform?: string, run?: (cmd: string[]) => boolean, bell?: () => void, out?: (line: string) => void }} o
 */
export function main({
  input,
  platform = process.platform,
  run = play,
  bell = () => process.stderr.write('\u0007'),
  out = (l) => process.stdout.write(`${l}\n`),
}) {
  const note = (text) => out(JSON.stringify({ note: `notify-sound: ${text}` }));
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    note('no sound played: stdin was not one JSON object');
    return 0;
  }
  if (!EVENTS.includes(e?.event)) {
    note(`no sound played: it runs on ${EVENTS.join(' and ')}, not ${String(e?.event).slice(0, 40)}`);
    return 0;
  }
  const cmd = commandFor(platform, e.event);
  if (cmd && run(cmd)) {
    note(`played (${e.event})`);
    return 0;
  }
  bell();
  note(`no sound played: ${cmd ? `${cmd[0]} is missing or failed` : `there is no sound command for ${platform}`}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => (process.exitCode = main({ input })));
}
