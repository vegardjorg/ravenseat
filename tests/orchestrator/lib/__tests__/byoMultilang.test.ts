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

  it('extracts SQL object definitions and Python/Go import specifiers', () => {
    const sql = [
      'CREATE TABLE IF NOT EXISTS public.users (id uuid);',
      'CREATE OR REPLACE FUNCTION check_role() RETURNS void AS $$ $$;',
      'CREATE POLICY "users_read" ON public.users FOR SELECT;',
    ].join('\n');
    expect(CP.exportNames(sql, 'supabase/migrations/001_init.sql')).toEqual([
      { name: 'public.users', line: 1 },
      { name: 'check_role', line: 2 },
      { name: 'users_read', line: 3 },
    ]);

    expect(CP.importSpecs('from app.auth import verify\nimport utils.helpers\n', null, 'api/routes.py')).toEqual([
      'app/auth',
      'utils/helpers',
    ]);
    expect(CP.importSpecs('import (\n\t"example.com/app/auth"\n)\n', null, 'cmd/server.go')).toEqual([
      'example.com/app/auth',
    ]);
  });
});

describe('BYO-MULTILANG-1 gatePrecheck & mergeGuard', () => {
  it('detects Biome, Ruff, Python, Go, and Rust standard prechecks when marker files exist', () => {
    const has = (list: string[]) => (f: string) => list.includes(f);
    expect(GP.standardChecks(has(['biome.json', 'node_modules/.bin/biome'])).map((c: { command: string }) => c.command)).toContain(
      'npx biome check {changed}',
    );
    expect(GP.standardChecks(has(['ruff.toml', 'pyproject.toml'])).map((c: { command: string }) => c.command)).toEqual(
      expect.arrayContaining(['ruff check {changed}', 'python -m py_compile {file}']),
    );
    expect(GP.standardChecks(has(['go.mod', 'Cargo.toml'])).map((c: { command: string }) => c.command)).toEqual(
      expect.arrayContaining(['go vet ./...', 'cargo check']),
    );
  });

  it('recognizes Prisma schema, Supabase, Flyway, and Liquibase migration paths', () => {
    expect(MG.isMigrationPath('prisma/schema.prisma')).toBe(true);
    expect(MG.isMigrationPath('prisma/migrations/20261221_init/migration.sql')).toBe(true);
    expect(MG.isMigrationPath('supabase/migrations/001_users.sql')).toBe(true);
    expect(MG.isMigrationPath('flyway/V1__init.sql')).toBe(true);
    expect(MG.isMigrationPath('src/app/page.tsx')).toBe(false);
  });
});
