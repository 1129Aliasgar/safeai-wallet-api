import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';

/**
 * migrate applies every migration the database does not have yet, in version
 * order, and returns the names of the ones it applied. Running it twice is a
 * no-op, which is what makes "start the API and it migrates itself" safe.
 *
 * Each file and its schema_migrations row commit in one transaction, so a
 * crash can never leave a migration half-applied and recorded.
 */
export async function migrate(pool: pg.Pool, dir: string): Promise<string[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
  if (files.length === 0) {
    throw new Error(`no migrations found in ${dir}`);
  }

  const client = await pool.connect();
  try {
    // One migrator at a time, even with several API instances starting at once.
    await client.query('SELECT pg_advisory_lock(hashtext($1))', ['safeai-wallet-api:migrations']);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    integer     PRIMARY KEY,
        name       text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const current = await client.query<{ version: number }>(
      'SELECT coalesce(max(version), 0) AS version FROM schema_migrations',
    );
    let version = Number(current.rows[0]?.version ?? 0);

    const applied: string[] = [];
    for (const file of files) {
      const fileVersion = Number(file.split('_')[0]);
      if (!Number.isInteger(fileVersion)) {
        throw new Error(`migration file name has no version prefix: ${file}`);
      }
      if (fileVersion <= version) continue;

      const sql = await readFile(join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [
          fileVersion,
          file,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }

      version = fileVersion;
      applied.push(file);
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock_all()').catch(() => {});
    client.release();
  }
}
