// =============================================================
// noSavedPath.ts (ROUTE-RESTART-1): an environment for a test's node processes in which no client of this machine is found
// outside PATH. Ravenseat also looks on the saved user PATH, which reg.exe reads (lib/clientPresence.js), and in the folders of
// the installers; a test that takes the clients off PATH takes these away too.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

/** Loaded before the program: reg.exe then answers as for a user with no saved PATH (exit code 1). */
const PRELOAD = `const cp = require('node:child_process');
const none = () => Object.assign(new Error('no saved PATH in this test'), { code: 1, status: 1 });
const stand = (name, answer) => {
  const real = cp[name];
  cp[name] = Object.defineProperties(function (file, ...rest) {
    return /(?:^|[\\\\/])reg(?:\\.exe)?$/i.test(String(file)) ? answer(rest) : real.call(this, file, ...rest);
  }, Object.getOwnPropertyDescriptors(real));
};
stand('execFileSync', () => { throw none(); });
stand('execFile', (rest) => { process.nextTick(rest.at(-1), none(), '', ''); });
`;

/** The variables to add to the environment of a process. `folder`: a temporary folder of the test, where the preload is written. */
export function noSavedPath(folder: string): Record<string, string> {
  const file = path.join(folder, 'no-saved-path.cjs');
  fs.writeFileSync(file, PRELOAD);
  return {
    APPDATA: folder,
    LOCALAPPDATA: folder,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${file.replace(/\\/g, '/')}"`.trim(),
  };
}
