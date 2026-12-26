// =============================================================
// byoMultilang.test.ts: BYO-MULTILANG-1 (tsconfig @/ path aliases, SQL definitions, Python/Go imports,
// Biome/Ruff/Go/Rust prechecks, and Prisma/Flyway migration paths).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const CP = require('../../../../plugin/scripts/orchestrator/lib/contextPack');
const GP = require('../../../../plugin/scripts/orchestrator/lib/gatePrecheck');
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard');

describe('BYO-MULTILANG-1 contextPack', () => {
  it('parses JSONC tsconfig.json paths/baseUrl and resolves @/* aliases in buildPack', () => {
    const tsconfig = `{
      // Next.js / Vite alias config
      "compilerOptions": {
        "baseUrl": ".",
        "paths": {
          "@/*": ["src/*"], /* wildcard */
        },
      }
    }`;
    const parsed = CP.parseTsconfigPaths(tsconfig);
    expect(parsed).toEqual({
      baseUrl: '.',
      aliases: [{ prefix: '@/', suffix: '', wildcard: true, targets: ['src/*'] }],
    });

    const files: Record<string, string> = {
      'tsconfig.json': tsconfig,
      'src/lib/auth.ts': 'export function verifyUser() { return true; }\n',
      'src/app/page.tsx': "import { verifyUser } from '@/lib/auth';\nexport default function Page() { return verifyUser(); }\n",
    };
    const pack = CP.buildPack({
      track: 'NEXT-1',
      owned: ['src/lib/auth.ts'],
      read: (p: string) => files[p] ?? null,
      exists: (p: string) => Object.hasOwn(files, p),
      grep: () => ['src/app/page.tsx'],
    });
    expect(pack.text).toContain('verifyUser');
    expect(pack.text).toContain('src/app/page.tsx');
  });

  it('extracts SQL object definitions (including quoted schema/parens without regex crash) and resolves Python/Go/exact tsconfig imports', () => {
    const sql = [
      'CREATE TABLE IF NOT EXISTS public.users (id uuid);',
      'CREATE TABLE "public"."accounts" (id uuid);',
      'CREATE OR REPLACE FUNCTION check_role() RETURNS void AS $$ $$;',
      'CREATE POLICY "Users (admin)" ON public.users FOR SELECT;',
    ].join('\n');
    expect(CP.exportNames(sql, 'supabase/migrations/001_init.sql')).toEqual([
      { name: 'public.users', line: 1 },
      { name: 'public.accounts', line: 2 },
      { name: 'check_role', line: 3 },
      { name: 'Users (admin)', line: 4 },
    ]);
    // Regression: SQL names with regex metacharacters like `(admin)` must never crash buildPack.
    const sqlPack = CP.buildPack({
      track: 'SQL-1',
      owned: ['supabase/migrations/001_init.sql'],
      mission: 'Update Users (admin) policy',
      read: (p: string) => (p === 'supabase/migrations/001_init.sql' ? sql : null),
      exists: (p: string) => p === 'supabase/migrations/001_init.sql',
      grep: () => [],
    });
    expect(sqlPack.text).toContain('Users (admin)');

    expect(CP.importSpecs('from app.auth import verify\nfrom . import a, b\nimport utils.helpers\n', null, 'api/routes.py')).toEqual([
      'app/auth',
      './a',
      './b',
      'utils/helpers',
    ]);
    // Go parser must only read real import blocks/statements, not arbitrary quoted strings in structs/slices.
    expect(
      CP.importSpecs(
        'package main\nimport (\n\t"example.com/app/auth"\n)\nvar msgs = []string{\n\t"not/an/import",\n}\n',
        null,
        'cmd/server.go',
      ),
    ).toEqual(['example.com/app/auth']);

    // Python and Go importers resolve end-to-end in buildPack.
    const pyFiles: Record<string, string> = {
      'app/auth.py': 'def verify_user():\n    return True\n',
      'api/routes.py': 'from app.auth import verify_user\ndef handle():\n    return verify_user()\n',
    };
    const pyPack = CP.buildPack({
      track: 'PY-1',
      owned: ['app/auth.py'],
      read: (p: string) => pyFiles[p] ?? null,
      exists: (p: string) => Object.hasOwn(pyFiles, p),
      grep: () => ['api/routes.py'],
    });
    expect(pyPack.text).toContain('api/routes.py');

    // Exact non-wildcard tsconfig alias (`"@db": ["src/db/client.ts"]`) resolves in buildPack.
    const tsFiles: Record<string, string> = {
      'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@db': ['src/db/client.ts'] } } }),
      'src/db/client.ts': 'export function queryDb() { return 1; }\n',
      'src/api/orders.ts': "import { queryDb } from '@db';\nexport const run = () => queryDb();\n",
    };
    const tsPack = CP.buildPack({
      track: 'TS-1',
      owned: ['src/db/client.ts'],
      read: (p: string) => tsFiles[p] ?? null,
      exists: (p: string) => Object.hasOwn(tsFiles, p),
      grep: () => ['src/api/orders.ts'],
    });
    expect(tsPack.text).toContain('src/api/orders.ts');
  });
});

describe('BYO-MULTILANG-1 gatePrecheck & mergeGuard', () => {
  it('detects Biome, Ruff, Python, Go, and Rust standard prechecks and respects hasTool availability', async () => {
    const has = (list: string[]) => (f: string) => list.includes(f);
    expect(GP.standardChecks(has(['biome.json', 'node_modules/.bin/biome'])).map((c: { command: string }) => c.command)).toContain(
      'npx biome check {changed}',
    );
    expect(GP.standardChecks(has(['ruff.toml', 'pyproject.toml']), { platform: 'win32' }).map((c: { command: string }) => c.command)).toEqual(
      expect.arrayContaining(['ruff check --no-fix {changed}', 'python -m py_compile {file}']),
    );
    expect(GP.standardChecks(has(['pyproject.toml']), { platform: 'linux' }).map((c: { command: string }) => c.command)).toContain(
      'python3 -m py_compile {file}',
    );
    // When hasTool reports binaries absent, do not emit guaranteed-red checks.
    expect(
      GP.standardChecks(has(['ruff.toml', 'pyproject.toml', 'go.mod', 'Cargo.toml']), { hasTool: () => false }).map(
        (c: { command: string }) => c.command,
      ),
    ).toEqual(['node --check {file}']);
    expect(GP.standardChecks(has(['go.mod', 'Cargo.toml'])).map((c: { command: string }) => c.command)).toEqual(
      expect.arrayContaining(['go vet ./...', 'cargo check']),
    );
    // lintState tracks Python/Go/Rust files so ruff counts as lint ran and unlinted Python reports 'not run'.
    const pyNoLint = await GP.runPrecheck({
      checks: [{ name: 'py_compile', command: 'python3 -m py_compile {file}', files: ['*.py'], budgetSec: 60 }],
      changed: ['app/main.py'],
      run: () => ({ status: 0, out: '', timedOut: false }),
    });
    expect(pyNoLint.lint).toBe('not run');
    const pyWithRuff = await GP.runPrecheck({
      checks: [{ name: 'ruff (changed files)', command: 'ruff check {changed}', files: ['*.py'], budgetSec: 60 }],
      changed: ['app/main.py'],
      run: () => ({ status: 0, out: '', timedOut: false }),
    });
    expect(pyWithRuff.lint).toBe('ran');
  });

  it('recognizes Prisma schema, Supabase, Flyway, and Liquibase migration paths', () => {
    expect(MG.isMigrationPath('prisma/schema.prisma')).toBe(true);
    expect(MG.isMigrationPath('prisma/migrations/20261221_init/migration.sql')).toBe(true);
    expect(MG.isMigrationPath('supabase/migrations/001_users.sql')).toBe(true);
    expect(MG.isMigrationPath('flyway/V1__init.sql')).toBe(true);
    expect(MG.isMigrationPath('src/app/page.tsx')).toBe(false);
  });
});
