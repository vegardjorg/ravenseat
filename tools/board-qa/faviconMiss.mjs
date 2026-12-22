// faviconMiss.mjs: which browser log entry is only the missing favicon (shoot.mjs's crash guard).
//
// The browser asks for /favicon.ico on its own on the first page; the board serves none, so the 404 is not a board
// error. The same filter as qa.mjs (its console handler); in shoot.mjs the 404 arrives as a Log entry with the url.
// Tested in tests/orchestrator/lib/__tests__/faviconMiss.test.ts.

export function isFaviconMiss(entry) {
  try {
    return new URL(entry?.url ?? '').pathname === '/favicon.ico';
  } catch {
    return false; // error-ignored: an entry without a url is some other error, and stays one
  }
}
