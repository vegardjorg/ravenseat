// =============================================================
// agentWireForms.test.ts: the three WIRE forms the track agent files teach are read by the real WIRE reader and applier
// (B8-5 review tests L1). agentFiles.test.ts pins them as text only; here each example from plugin/agents/track.md and
// track-d.md goes through lib/wiringItems.js parseWiring (receive's item), lib/wiringApply.js fullDescriptions and
// parseEdit (the batch merge's reading) and applyEdit, so the doc and the applier cannot drift apart. Pure, no process.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WI = require('../../../../plugin/scripts/orchestrator/lib/wiringItems.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');

const AGENTS = path.resolve(__dirname, '../../../../plugin/agents');
/** The ``WIRE ...`` examples of an agent file, without the double backticks around them. */
const examples = (file: string): string[] =>
  [...fs.readFileSync(path.join(AGENTS, file), 'utf8').matchAll(/``(WIRE [^\n]*?) ``/g)].map((m) => m[1]);

const CONTENT: Record<string, string> = {
  'src/routes.ts': 'export const routes = [\n  { path: "/", view: Home },\n];\n',
  'src/app.ts': 'const app = make();\nexport default app;\n',
  'src/registry.ts': 'const registry = [];\nexport { registry };\n',
};
const AFTER: Record<string, string> = {
  // The added line takes the anchor line's indentation (none here).
  'src/routes.ts': 'export const routes = [\n{ path: "/a", view: A },\n  { path: "/", view: Home },\n];\n',
  'src/app.ts': 'const app = make();\napp.use(a);\nexport default app;\n',
  'src/registry.ts': 'const registry = [A];\nexport { registry };\n',
};

describe.each(['track.md', 'track-d.md'])('%s: the WIRE examples apply', (file) => {
  const lines = examples(file);

  it('has the three forms, one each', () => {
    expect(lines).toHaveLength(3);
  });

  it('every example is one valid item and one exact-text edit that applies', () => {
    const report = lines.join('\n');
    const { items } = WI.parseWiring(report);
    expect(items.map((x: { file: string }) => x.file)).toEqual(['src/routes.ts', 'src/app.ts', 'src/registry.ts']);
    for (const x of items) expect(x.invalid, x.text).toBeUndefined();
    const full = WA.fullDescriptions(report);
    const kinds: string[] = [];
    for (const x of items) {
      const edit = WA.parseEdit(WA.descriptionOf(x, full));
      expect(edit.error, `${x.file}: ${edit.error}`).toBeUndefined();
      kinds.push(edit.kind);
      expect(WA.applyEdit(CONTENT[x.file], edit, x.file)).toEqual({ text: AFTER[x.file] });
    }
    expect(kinds).toEqual(['after', 'before', 'replace']);
  });
});
