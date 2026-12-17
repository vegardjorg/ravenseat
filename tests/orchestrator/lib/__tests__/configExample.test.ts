// =============================================================
// configExample.test.ts: plugin/queue.config.example.json says the same as STANDARD in lib/queueConfig.js.
//
// Why: setup copies the example file into a new project as its queue.config.json, so a value in the example IS the
// project's value. The two had drifted (board.showCloud false and indexFile null in the example, true and
// docs/INDEX.md in STANDARD), so a set-up project ran on other defaults than the code and the docs describe. Every
// setting in the example must equal STANDARD, or be on EXAMPLE_VALUES below with the reason it differs on purpose.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const EXAMPLE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'queue.config.example.json');
const example = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));

/**
 * The deliberate example values: the key and why it differs from STANDARD. A key here is compared as a whole (its
 * subtree is not walked), and it must really differ, so a stale entry is caught too.
 */
const EXAMPLE_VALUES: Record<string, string> = {
  projectName: 'a sample name; setup and the owner replace it',
  'gates.quick': 'shows the form of a gate list; setup fills in the project\'s own checks',
  'gates.full': 'shows the form of a gate list; setup fills in the project\'s own checks',
  architectureRules: 'one sample rule to show the form',
  areas: 'the sample area, worded for a new user',
  projectAreaSuggestion: 'one sample link to show the form',
};

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Every setting in the example (the `_` comment keys skipped) as [dotted key, example value, STANDARD value, known]. */
function settings(own: Record<string, unknown>, std: Record<string, unknown>, prefix = '') {
  const out: [string, unknown, unknown, boolean][] = [];
  for (const [k, v] of Object.entries(own)) {
    if (k.startsWith('_') || k.startsWith('$')) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    const known = isObject(std) && k in std;
    if (known && !(key in EXAMPLE_VALUES) && isObject(v) && isObject(std[k])) {
      out.push(...settings(v, std[k] as Record<string, unknown>, key));
    } else out.push([key, v, known ? std[k] : undefined, known]);
  }
  return out;
}

describe('queue.config.example.json against STANDARD', () => {
  const rows = settings(example, QC.STANDARD);

  it('names only keys STANDARD knows', () => {
    expect(rows.filter(([, , , known]) => !known).map(([k]) => k)).toEqual([]);
  });

  it('every value equals STANDARD unless it is a deliberate example value', () => {
    const drift = rows
      .filter(([k, , , known]) => known && !(k in EXAMPLE_VALUES))
      .filter(([, mine, std]) => JSON.stringify(mine) !== JSON.stringify(std))
      .map(([k, mine, std]) => `${k}: example ${JSON.stringify(mine)}, STANDARD ${JSON.stringify(std)}`);
    expect(drift).toEqual([]);
  });

  it('indexFile follows STANDARD (the drift found in the settings review)', () => {
    expect(example.indexFile).toBe(QC.STANDARD.indexFile);
  });

  // SETTINGS-CUT-A: a new project must not start with a setting that is gone (doctor would name it at once).
  it('sets no retired setting', () => {
    expect(QC.retiredSettings(example).map((r) => r.key)).toEqual([]);
  });

  it('each deliberate example value is in the example, really differs, and has a reason', () => {
    const byKey = new Map(rows.map(([k, mine, std]) => [k, { mine, std }]));
    for (const [key, why] of Object.entries(EXAMPLE_VALUES)) {
      expect(why.trim().length, key).toBeGreaterThan(0);
      const r = byKey.get(key);
      expect(r, `${key} in the example`).toBeTruthy();
      expect(JSON.stringify(r?.mine), `${key} differs from STANDARD`).not.toBe(JSON.stringify(r?.std));
    }
  });
});

// U1 (P0-1): the example is a new project's config, and `ravenseat init` adds "mode": "lite". resolveOwn softens a
// setting only when the file leaves it out, so a value pinned in the example turned lite into the full stop surface,
// and the loadGuard numbers overrode the macOS null default.
describe('queue.config.example.json leaves the mode- and platform-dependent settings to the code', () => {
  it('pins none of the settings lite mode softens', () => {
    expect(example.gitSurface).toBeUndefined();
    expect(example.dependencyFiles).toBeUndefined();
    expect(example.wiring?.stop).toBeUndefined();
    expect(example.reviewItems?.stop).toBeUndefined();
    expect(example.scopeNotes?.drift).toBeUndefined();
    expect(example.features?.focus).toBeUndefined();
    expect(example.board?.timeline).toBeUndefined();
  });

  it('a lite config from the example gets the lite defaults; a full one keeps the full stops', () => {
    const lite = QC.resolveOwn(QC.merge(QC.STANDARD, { ...example, mode: 'lite' }), { ...example, mode: 'lite' });
    expect(lite.gitSurface).toBe('warn');
    expect(lite.wiring.stop).toBe(false);
    expect(lite.reviewItems.stop).toBe(false);
    expect(lite.scopeNotes.drift).toBe(false);
    expect(lite.features.focus).toBe(false);
    const full = QC.resolveOwn(QC.merge(QC.STANDARD, { ...example, mode: 'full' }), { ...example, mode: 'full' });
    // SEC-EASE-3 (owner 17.12): gitSurface warns by default in full mode too.
    expect(full.gitSurface).toBe('warn');
    expect(full.wiring.stop).toBe(true);
    expect(full.reviewItems.stop).toBe(true);
    expect(full.scopeNotes.drift).toBe(true);
    expect(full.features.focus).toBe(true);
  });

  // V1 (P1-1): agentGuard.enabled true in the example turned owner decision Q-U2 (off by default: only the queue's own
  // agent types are guarded) off again in every new project.
  it('pins no agentGuard, so a new project gets the Q-U2 default', () => {
    expect(example.agentGuard).toBeUndefined();
    expect(QC.merge(QC.STANDARD, example).agentGuard.enabled).toBe(false);
  });

  it('leaves the loadGuard memory limits to the platform default (null on macOS)', () => {
    expect(example.loadGuard.minFreeMemoryPct).toBeUndefined();
    expect(example.loadGuard.allSlotsFreeMemoryPct).toBeUndefined();
    const k = QC.resolveOwn(QC.merge(QC.STANDARD, example), example);
    expect(k.loadGuard.minFreeMemoryPct).toBe(QC.STANDARD.loadGuard.minFreeMemoryPct);
    expect(k.loadGuard.allSlotsFreeMemoryPct).toBe(QC.STANDARD.loadGuard.allSlotsFreeMemoryPct);
  });

  // Salvaged from timeLogFollows.test.ts (TC-1c, IN-5 item 4): the time rows must not split over two files.
  it('pins no timeLog, so it follows dataFolder; an explicit timeLog still wins', () => {
    expect(example).not.toHaveProperty('timeLog');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'timelog-follows-'));
    const saved = process.env.QUEUE_CONFIG;
    delete process.env.QUEUE_CONFIG;
    try {
      const at = (own: object) => {
        fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(own));
        return QC.config({ root }).timeLog;
      };
      expect(at({ dataFolder: '.ravenseat/data' })).toBe('.ravenseat/data/times.jsonl');
      expect(at({})).toBe('scripts/.queue/times.jsonl');
      expect(at({ dataFolder: '.ravenseat/data', timeLog: 'logs/t.jsonl' })).toBe('logs/t.jsonl');
    } finally {
      if (saved !== undefined) process.env.QUEUE_CONFIG = saved;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
