// ECO-1: the JSON Schema of queue.config.json is built from the settings registry and the defaults, the committed file
// matches the build (drift is red), and setup adds "$schema" to a new config (or on --settings when missing) but never
// replaces one. Pure: no process is started.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const LIB = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/lib');
const CS = require(path.join(LIB, 'configSchema.js'));
const QC = require(path.join(LIB, 'queueConfig.js'));
const REG = require(path.join(LIB, 'settingsRegistry.js'));
const { row } = require(path.join(LIB, 'settings/rowKit.js'));

describe('configSchema: built from the registry and the defaults', () => {
  // The committed file has the defaults of Windows and Linux; on macOS these two are null (queueConfig.js loadGuard).
  const standard = QC.merge(QC.STANDARD, { loadGuard: { minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 15 } });

  it('the committed schema file is the build (regenerate: node plugin/scripts/orchestrator/lib/configSchema.js --write)', () => {
    expect(fs.readFileSync(CS.SCHEMA_FILE, 'utf8').replace(/\r\n/g, '\n')).toBe(CS.schemaText({ standard }));
  });

  it('a change to the defaults or a row changes the build (drift is red)', () => {
    const rows = REG.SETTINGS.filter((r: { store: string }) => r.store === 'config');
    const base = CS.schemaText({ standard: QC.STANDARD, rows });
    expect(CS.schemaText({ standard: { ...QC.STANDARD, baseBranch: 'develop' }, rows })).not.toBe(base);
    const extra = row('zzNew', 'project', 'onoff', 'A new switch', 'Explained.');
    expect(CS.schemaText({ standard: QC.STANDARD, rows: [...rows, extra] })).not.toBe(base);
  });

  it('every config row is in the schema with its help text, and the defaults are STANDARD', () => {
    const schema = CS.buildSchema();
    const at = (key: string) => {
      const segs = key.startsWith('features.') ? ['features', key.slice(9)] : key.split('.');
      let n = schema;
      for (const s of segs) n = n?.properties?.[s];
      return n;
    };
    for (const r of REG.SETTINGS.filter((x: { store: string }) => x.store === 'config')) {
      const n = at(r.key);
      if (!n) continue; // under an open object row that covers its subtree
      expect(n.description, r.key).toContain(r.title);
    }
    expect(at('baseBranch')).toMatchObject({ type: 'string', default: QC.STANDARD.baseBranch });
    expect(at('gates.quick')).toMatchObject({ type: 'array', default: [] });
    expect(at('features.cloud')).toMatchObject({ type: 'boolean', default: false });
    // A retired setting is known (an old file gives no error), with no type and a note that it is ignored.
    for (const key of ['features.plans.documents', 'features.plans.legal', 'features.plans.launch']) {
      expect(at(key)?.type, key).toBeUndefined();
      expect(at(key)?.deprecationMessage, key).toContain('Retired: ignored');
    }
    expect(schema.$schema).toBe('http://json-schema.org/draft-07/schema#');
    expect(schema.additionalProperties).toBe(false);
    expect(schema.patternProperties).toEqual({ '^[_$]': {} });
  });

  it('a choice row gives an enum, a number type follows the row, a null default gives no type', () => {
    const rows = [
      row('pick', 'project', 'choice', 'Pick', 'One of.', { choices: ['a', 'b'] }),
      row('count', 'project', 'integer', 'Count', 'How many.'),
      row('cmd', 'project', 'text', 'Command', 'A command.'),
      row('flag', 'project', 'onoff', 'Flag', 'On or auto.'),
    ];
    const s = CS.buildSchema({ standard: { pick: 'a', count: 3, cmd: null, flag: 'auto', nested: { x: 1 } }, rows });
    expect(s.properties.pick).toMatchObject({ enum: ['a', 'b'], default: 'a' });
    expect(s.properties.count).toMatchObject({ type: 'integer', default: 3 });
    expect(s.properties.cmd.type).toBeUndefined();
    expect(s.properties.flag.type).toEqual(['boolean', 'string']);
    expect(s.properties.nested).toMatchObject({ type: 'object', properties: { x: { type: 'integer', default: 1 } } });
    expect(s.properties.nested.additionalProperties).toBeUndefined();
  });

  it('the example config and this repo-shaped config validate (ajv, draft-07)', () => {
    const Ajv = require('ajv');
    const validate = new Ajv({ allErrors: true }).compile(CS.buildSchema());
    const example = QC.parseConfigText(fs.readFileSync(path.resolve(LIB, '../../../queue.config.example.json'), 'utf8'));
    expect(validate(example), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ $schema: './x.json', _note: 'a comment', protectedPaths: { add: ['a/'] }, costGuard: { mode: 'off' } }), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ baseBranh: 'main' })).toBe(false);
    expect(validate({ baseBranch: 3 })).toBe(false);
  });
});

describe('configSchema: the $schema setup writes', () => {
  const plugin = path.resolve('/p/project/plugin');
  it('a plugin inside the project gets a relative path, one outside the released raw URL', () => {
    expect(CS.schemaRef(path.resolve('/p/project/queue.config.json'), path.resolve('/p/project'), plugin)).toBe('./plugin/schema/queue.config.schema.json');
    expect(CS.schemaRef(path.resolve('/p/project/.ravenseat/queue.config.json'), path.resolve('/p/project'), plugin)).toBe('../plugin/schema/queue.config.schema.json');
    const url = CS.schemaRef(path.resolve('/p/other/queue.config.json'), path.resolve('/p/other'), plugin);
    expect(url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/main\/plugin\/schema\/queue\.config\.schema\.json$/);
    expect(url).toBe(CS.releasedUrl());
  });

  it('adds "$schema" as the first key and keeps the rest, the BOM and CRLF', () => {
    const r = CS.addSchemaKey('﻿{\r\n  "mode": "lite",\r\n  "baseBranch": "main"\r\n}\r\n', './s.json');
    expect(r.added).toBe(true);
    expect(r.text).toBe('﻿{\r\n  "$schema": "./s.json",\r\n  "mode": "lite",\r\n  "baseBranch": "main"\r\n}\r\n');
    expect(JSON.parse(r.text.slice(1))).toEqual({ $schema: './s.json', mode: 'lite', baseBranch: 'main' });
    expect(JSON.parse(CS.addSchemaKey('{"a":1}', 'x').text)).toEqual({ $schema: 'x', a: 1 });
    expect(JSON.parse(CS.addSchemaKey('{}', 'x').text)).toEqual({ $schema: 'x' });
  });

  it('never replaces an existing "$schema", and leaves an unreadable file alone', () => {
    const own = '{\n  "$schema": "https://example.invalid/mine.json",\n  "mode": "full"\n}\n';
    expect(CS.addSchemaKey(own, './s.json')).toEqual({ text: own, added: false, reason: 'present' });
    expect(CS.addSchemaKey('{ "mode": ', './s.json')).toMatchObject({ added: false, reason: 'unreadable' });
  });

  it('setup: a new config always gets it; an existing one only on --settings when the key is missing', () => {
    const text = '{\n  "mode": "full"\n}\n';
    const fresh = CS.setupSchemaStep({ text, isNew: true, settings: false, ref: './s.json' });
    expect(fresh.added).toBe(true);
    expect(fresh.note).toContain('"$schema" ./s.json');
    expect(CS.setupSchemaStep({ text, isNew: false, settings: false, ref: './s.json' })).toEqual({ text, added: false, note: null });
    expect(CS.setupSchemaStep({ text, isNew: false, settings: true, ref: './s.json' }).added).toBe(true);
    const own = '{\n  "$schema": "./mine.json",\n  "mode": "full"\n}\n';
    expect(CS.setupSchemaStep({ text: own, isNew: false, settings: true, ref: './s.json' })).toEqual({ text: own, added: false, note: null });
    expect(CS.setupSchemaStep({ text: own, isNew: true, settings: false, ref: './s.json' }).text).toBe(own);
  });
});
