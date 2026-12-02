import { fileURLToPath } from 'node:url';

export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  dbMaxConns: number;
  migrationsDir: string;
}

/**
 * The Compose database is published on host port 5433, so these defaults work
 * for `npm run dev` next to any other Postgres on the machine.
 */
const DEFAULT_DATABASE_URL = 'postgres://wallet:wallet@127.0.0.1:5433/wallet';

/** migrationsDir is db/migrations, one level above src/ or dist/. */
export function migrationsDir(): string {
  return fileURLToPath(new URL('../db/migrations', import.meta.url));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env['HOST']?.trim() || '127.0.0.1',
    port: integer(env['PORT'], 'PORT', 3000, 1, 65_535),
    databaseUrl: env['DATABASE_URL']?.trim() || DEFAULT_DATABASE_URL,
    dbMaxConns: integer(env['DB_MAX_CONNS'], 'DB_MAX_CONNS', 10, 1, 100),
    migrationsDir: migrationsDir(),
  };
}

function integer(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}
