import pg from 'pg';

const { Pool } = pg;

// int8 (bigint) and numeric columns come back as strings, never as lossy
// JavaScript numbers: money has to stay exact.
pg.types.setTypeParser(20, (value: string) => value);
pg.types.setTypeParser(1700, (value: string) => value);

/** createPool builds a connection pool. It does not open a connection yet. */
export function createPool(databaseUrl: string, max: number): pg.Pool {
  const pool = new Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
  // An idle client can lose its connection; without a listener that is an
  // unhandled 'error' event that would crash the process.
  pool.on('error', (err) => {
    console.error('postgres pool error:', err.message);
  });
  return pool;
}
