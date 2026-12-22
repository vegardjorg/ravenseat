// =============================================================
// nodeSafetyLintBom.test.ts: the json-bom rule of lib/nodeSafetyLint.js reads only the text after the readFileSync(...)
// call as a BOM strip (M14, review 18.12). A file name or variable with "bom" in it (sbom.json, bomPath) is no strip.
// Its own file because nodeSafetyLint.test.ts belongs to another task. Unit level: lintText on source text, no process.
// =============================================================
import { describe, expect, it } from 'vitest';

import NS from '../../../../plugin/scripts/orchestrator/lib/nodeSafetyLint.js';

const HEAD = "const fs = require('node:fs');\n";

/** The rules lintText gives for `body` after HEAD, every line added, as "<body line>:<rule>". */
function rules(body: string) {
  return NS.lintText(HEAD + body, 'all', { file: 'x.js' }).map((f: { rule: string; line: number }) => `${f.line - 1}:${f.rule}`);
}

describe('json-bom: only the text after readFileSync(...) is a strip (M14)', () => {
  it('flags a parse over a file or variable named with "bom"', () => {
    expect(rules("const v = JSON.parse(fs.readFileSync('sbom.json', 'utf8'));\n")).toEqual(['1:json-bom']);
    expect(rules("const v = JSON.parse(fs.readFileSync(bomPath, 'utf8'));\n")).toEqual(['1:json-bom']);
    expect(rules("const v = JSON.parse(readFileSync(path.join(dir, 'BOM.json'), 'utf8'));\n")).toEqual(['1:json-bom']);
  });

  it('still skips a strip after the call', () => {
    expect(rules("const v = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\\uFEFF/, ''));\n")).toEqual([]);
    expect(rules("const v = JSON.parse(fs.readFileSync(bomPath, 'utf8').replace(BOM_RE, ''));\n")).toEqual([]);
  });
});
