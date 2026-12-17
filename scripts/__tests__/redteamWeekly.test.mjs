// REDTEAM-WEEKLY-1: every red-team file is in exactly one of the per-push (ci.yml, npm run redteam:all) and weekly
// (ci-weekly.yml, npm run redteam:weekly) lists, so no file is silently dropped; the scripts and workflows use them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REDTEAM_DIR, WEEKLY, redteamFiles, splitRedteam, vitestArgs } from '../red-team-run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('red-team per-push and weekly lists', () => {
  const files = redteamFiles(ROOT);
  const split = splitRedteam(files);

  it('puts every red-team file in exactly one list', () => {
    expect(files.length).toBeGreaterThan(WEEKLY.length);
    expect(split.unknown).toEqual([]);
    expect(split.duplicates).toEqual([]);
    for (const f of files) {
      const inPush = split.push.includes(f);
      const inWeekly = split.weekly.includes(f);
      expect(inPush !== inWeekly, f).toBe(true);
    }
    expect([...split.push, ...split.weekly].sort()).toEqual([...files].sort());
  });

  it('keeps the owner list: seven weekly files, rt03 and rt24 per push', () => {
    expect(split.weekly).toHaveLength(7);
    expect(split.push).toContain(`${REDTEAM_DIR}/rt03-two-sessions.test.ts`);
    expect(split.push).toContain(`${REDTEAM_DIR}/rt24-cold-restart.test.ts`);
  });

  it('builds the vitest arguments for each mode', () => {
    const push = vitestArgs('push', files).args;
    expect(push.slice(0, 2)).toEqual(['run', REDTEAM_DIR]);
    expect(push.filter((a, i) => push[i - 1] === '--exclude')).toEqual(split.weekly);
    expect(vitestArgs('weekly', files, WEEKLY, ['--reporter', 'dot']).args).toEqual(['run', ...split.weekly, '--reporter', 'dot']);
    expect(vitestArgs('other', files).error).toMatch(/unknown mode/);
  });

  it('refuses a stale, doubled or empty weekly list', () => {
    const a = `${REDTEAM_DIR}/a.test.ts`;
    expect(vitestArgs('push', [a], [`${REDTEAM_DIR}/gone.test.ts`]).error).toMatch(/gone\.test\.ts \(no such file\)/);
    expect(vitestArgs('weekly', [a], [a, a]).error).toMatch(/\(twice\)/);
    expect(vitestArgs('weekly', [a], []).error).toMatch(/empty/);
  });

  it('wires the lists into package.json and both workflows', () => {
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts['redteam:all']).toBe('node scripts/red-team-run.mjs push');
    expect(scripts['redteam:weekly']).toBe('node scripts/red-team-run.mjs weekly');
    expect(read('.github/workflows/ci.yml')).toMatch(/run: npm run redteam:all\b/);
    const weekly = read('.github/workflows/ci-weekly.yml');
    expect(weekly).toMatch(/run: npm run redteam:weekly\b/);
    expect(weekly).toMatch(/os: \[ubuntu-latest, windows-latest\]/);
  });
});
