// =============================================================
// pushCheckSecret.test.ts: PUSH-HOLD-FLOW-1 (FR-198), push-check as a process against a temporary repo with a bare
// origin: the "Secret scan:" line right after the verdict line, with the finding's file, line and rule and never its
// value, the JSON key secret_scan, and the clean line when nothing is found. The rules are unit tested in
// lib/__tests__/pushChatWord.test.ts (secretScanReport, secretScanOf).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

const SCRIPTS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}, 60_000);

function project() {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pcs-')));
  temporary.push(folder);
  const g = (...args: string[]) =>
    execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a\n');
  g('add', '--', 'a.txt');
  g('commit', '-q', '-m', 'start');
  const bare = path.join(folder, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  g('remote', 'add', 'origin', bare);
  g('push', '-q', 'origin', 'main');
  const data = path.join(folder, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const transcripts = path.join(folder, 'transcripts');
  fs.mkdirSync(transcripts);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', remote: 'origin', push: { controlsWarning: false, ownerAsk: false } }));
  const env = { ...process.env, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: folder, QUEUE_TRANSCRIPTS: transcripts, QUEUE_SECRET_SCANNER: 'builtin' };
  const commit = (file: string, text: string) => {
    fs.writeFileSync(path.join(folder, file), text);
    g('add', '--', file);
    g('commit', '-q', '-m', `add ${file}`);
    return g('rev-parse', 'HEAD');
  };
  const pushCheck = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'push-check.mjs'), ...args], { cwd: folder, env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return { commit, pushCheck };
}

describe('push-check: the secret scan line (process run)', { timeout: 120_000 }, () => {
  it('a finding: the line right after the verdict names file, line and rule and the range, never the value; JSON has secret_scan', () => {
    const p = project();
    // Built at run time, so this file holds no key the scanners know.
    const value = ['AKIA', 'IOSFODNN7', 'FAKEKEY'].join('');
    const tip = p.commit('k.txt', `one\nkey ${value}\n`);
    const text = p.pushCheck();
    const lines = text.out.split(/\r?\n/);
    const at = lines.findIndex((l) => l.startsWith('Verdict: '));
    expect(at, text.out + text.err).toBeGreaterThanOrEqual(0);
    const line = lines[at + 1];
    expect(line).toMatch(/^Secret scan: the push guard will hold a push of this tip \(origin\/main\.\.[0-9a-f]{8}; a batch\/ push is scanned on its own range at the push\) on 1 possible secret\(s\) \(built-in scan\): k\.txt:2 \(aws-access-key\) in [0-9a-f]{7}\./);
    expect(line).toMatch(/\(secret [0-9a-f]{12}\)\.$/);
    expect(text.out).not.toContain(value);
    const json = JSON.parse(p.pushCheck('--json').out);
    expect(json.secret_scan).toMatchObject({ scanner: 'built-in', incomplete: null, hits: [{ file: 'k.txt', line: 2, rule: 'aws-access-key', commit: tip.slice(0, 7) }] });
    expect(json.secret_scan.code).toMatch(/^secret [0-9a-f]{12}$/);
    expect(JSON.stringify(json)).not.toContain(value);
  });
  it('nothing found: the clean line after the verdict', () => {
    const p = project();
    p.commit('b.txt', 'b\n');
    const lines = p.pushCheck().out.split(/\r?\n/);
    const at = lines.findIndex((l) => l.startsWith('Verdict: '));
    expect(lines[at + 1]).toMatch(/^Secret scan: nothing found in what a push of this tip sends \(origin\/main\.\.[0-9a-f]{8}; /);
  });
});
