// =============================================================
// contextPackLang.test.ts: the context pack for Python, Go and Rust files (CTX-MAP-LANG-1, lib/contextPack.js).
//
// Locks, per language, over a fake repo (pure, no git, no process): the owned file's public definitions are listed
// with their line (private ones are not), and the test named after it the language's way (test_x.py / x_test.py,
// x_test.go, tests/x.rs) is shown as a test candidate; isTestFile knows those names.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CP = require('../../../../plugin/scripts/orchestrator/lib/contextPack.js') as any;

const fakeRepo = (text: Record<string, string>) => ({
  files: Object.keys(text),
  read: (p: string) => (p in text ? text[p] : null),
  grep: () => Object.keys(text),
});

const section = (packText: string, file: string) => packText.split('\n## ').find((s) => s.startsWith(file)) ?? '';

describe('context pack for Python, Go and Rust', () => {
  it('Python: lists top-level def/class and finds test_<stem>.py as a candidate', () => {
    const r = fakeRepo({
      'pkg/orders.py': 'import os\n\ndef _helper():\n    pass\n\nclass Order:\n    def total(self):\n        pass\n\nasync def place(o):\n    pass\n',
      'tests/test_orders.py': 'from pkg import orders\n\ndef test_place():\n    pass\n',
      'tests/test_other.py': 'def test_x():\n    pass\n',
    });
    const pack = CP.buildPack({ track: 'T-PY', owned: ['pkg/orders.py'], runner: 'pytest', ...r });
    const s = section(pack.text, 'pkg/orders.py');
    expect(s).toContain('- exports (2): Order:6, place:10');
    expect(s).not.toContain('_helper');
    expect(s).toContain('test candidates by file name only (1');
    expect(s).toContain('tests/test_orders.py');
    expect(s).not.toContain('test_other.py');
  });

  it('Go: lists exported func, method and type and finds <stem>_test.go as a candidate', () => {
    const r = fakeRepo({
      'svc/store.go':
        'package svc\n\ntype Store struct{}\n\nfunc (s *Store) Get(k string) string { return k }\n\nfunc helper() {}\n\nfunc New() *Store { return &Store{} }\n',
      'svc/store_test.go': 'package svc\n\nfunc TestNew(t *testing.T) {}\n',
    });
    const pack = CP.buildPack({ track: 'T-GO', owned: ['svc/store.go'], runner: 'go test', ...r });
    const s = section(pack.text, 'svc/store.go');
    expect(s).toContain('- exports (3): Store:3, Get:5, New:9');
    expect(s).not.toContain('helper');
    expect(s).toContain('svc/store_test.go');
    expect(s).toContain('test candidates by file name only (1');
  });

  it('Rust: lists pub items (also impl methods) and finds tests/<stem>.rs as a candidate', () => {
    const r = fakeRepo({
      'src/parser.rs':
        'pub struct Parser;\n\nfn private() {}\n\nimpl Parser {\n    pub fn parse(&self) {}\n}\n\npub(crate) enum Kind { A }\n',
      'tests/parser.rs': 'use crate::parser;\n\n#[test]\nfn parses() {}\n',
    });
    const pack = CP.buildPack({ track: 'T-RS', owned: ['src/parser.rs'], ...r });
    const s = section(pack.text, 'src/parser.rs');
    expect(s).toContain('- exports (3): Parser:1, parse:6, Kind:9');
    expect(s).not.toContain('private');
    expect(s).toContain('tests/parser.rs');
    expect(s).toContain('test candidates by file name only (1');
  });

  it('isTestFile knows the Python, Go and Rust test names, and not the sources', () => {
    for (const p of ['tests/test_orders.py', 'pkg/orders_test.py', 'svc/store_test.go', 'tests/parser.rs', 'crate/tests/it/a.rs'])
      expect(CP.isTestFile(p)).toBe(true);
    for (const p of ['pkg/orders.py', 'svc/store.go', 'src/parser.rs', 'pkg/contest_x.py']) expect(CP.isTestFile(p)).toBe(false);
  });
});
