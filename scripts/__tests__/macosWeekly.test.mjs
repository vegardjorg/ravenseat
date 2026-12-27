// MACOS-CI-1: the suite runs on macOS in the weekly workflow only (ci-weekly.yml, job test-macos), never on the push path
// (ci.yml), and a red run is red and leaves its report. Plain text reads: the jobs are two-space blocks, as written.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A workflow without its comment lines. */
const workflow = (name) =>
  fs
    .readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
/** The text of each job, by its id. */
function jobs(yml) {
  const body = yml.split(/^jobs:\n/m)[1] ?? '';
  const parts = body.split(/^ {2}([\w-]+):\n/m).slice(1);
  return Object.fromEntries(parts.flatMap((id, i) => (i % 2 ? [] : [[id, parts[i + 1]]])));
}
/** Every action a text uses, as [name, version]. */
const uses = (text) => [...text.matchAll(/uses:\s*([^@\s]+)@(\S+)/g)].map((m) => [m[1], m[2]]);

const weekly = workflow('ci-weekly.yml');
const push = workflow('ci.yml');
const mac = jobs(weekly)['test-macos'] ?? '';

describe('the weekly macOS job', () => {
  it('runs npm test for the whole suite on macos-latest with node 22, weekly and on demand', () => {
    expect(mac).toMatch(/^ {4}runs-on: macos-latest$/m);
    expect(mac).toMatch(/^ {10}node-version: 22$/m);
    expect(mac).toMatch(/^ {4}timeout-minutes: 60$/m);
    const run = /^ {6}- run: npm test\b(.*)$/m.exec(mac)?.[1] ?? 'no npm test step';
    expect(run).not.toMatch(/--shard|\.test\./);
    expect(mac).not.toMatch(/redteam/);
    expect(weekly).toMatch(/^ {2}schedule:$/m);
    expect(weekly).toMatch(/^ {2}workflow_dispatch:$/m);
  });

  it('is red when tests fail, and keeps the JSON report for 14 days then too', () => {
    expect(mac).not.toMatch(/continue-on-error/);
    const file = /--reporter=json --outputFile\.json=(\S+)/.exec(mac)?.[1];
    expect(file).toBeTruthy();
    const upload = mac.slice(mac.indexOf('uses: actions/upload-artifact@'));
    expect(upload).toMatch(/^ {8}if: always\(\)$/m);
    expect(upload).toContain(`path: ${file}\n`);
    expect(upload).toMatch(/^ {10}retention-days: 14$/m);
  });

  it('pins its actions by commit, at the versions the other jobs use', () => {
    const own = uses(mac);
    expect(own.map(([name]) => name)).toEqual(['actions/checkout', 'actions/setup-node', 'actions/upload-artifact']);
    const others = uses(push).map((u) => u.join('@'));
    for (const [name, version] of own) {
      expect(version, name).toMatch(/^[0-9a-f]{40}$/);
      expect(others).toContain(`${name}@${version}`);
    }
  });

  it('is not on the push path: ci.yml has no macOS job', () => {
    expect(Object.keys(jobs(push))).toContain('ci-ok');
    expect(push).not.toMatch(/macos/i);
  });
});
