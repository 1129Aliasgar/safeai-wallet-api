import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import pg from 'pg';
import { migrationsDir } from '../../src/config.js';
import { migrate } from '../../src/database/migrate.js';
import { createPool } from '../../src/database/pool.js';

const IMAGE = 'postgres:17-alpine';

/**
 * A real PostgreSQL 17 server in a throwaway Docker container. The tests use it
 * instead of mocks: transactions, row locks and triggers only mean something
 * against a real database.
 */
export class TestDatabase {
  private constructor(
    readonly url: string,
    private readonly container: string,
  ) {}

  static async start(): Promise<TestDatabase> {
    requireDocker();

    const container = `safeai-wallet-test-${randomUUID().slice(0, 8)}`;
    const port = await freePort();
    docker([
      'run',
      '-d',
      '--name',
      container,
      '-e',
      'POSTGRES_USER=wallet',
      '-e',
      'POSTGRES_PASSWORD=wallet',
      '-e',
      'POSTGRES_DB=wallet',
      '-p',
      `127.0.0.1:${port}:5432`,
      IMAGE,
    ]);

    const url = `postgres://wallet:wallet@127.0.0.1:${port}/wallet`;
    const database = new TestDatabase(url, container);
    try {
      await waitFor('postgres', async () => {
        const client = new pg.Client({ connectionString: url });
        try {
          await client.connect();
          await client.query('SELECT 1');
          return true;
        } finally {
          await client.end().catch(() => {});
        }
      });
      const pool = createPool(url, 2);
      try {
        await migrate(pool, migrationsDir());
      } finally {
        await pool.end();
      }
    } catch (err) {
      database.stop();
      throw err;
    }
    return database;
  }

  stop(): void {
    spawnSync('docker', ['rm', '-f', this.container], { stdio: 'ignore' });
  }
}

function requireDocker(): void {
  const probe = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (probe.status !== 0) {
    throw new Error(
      'these tests need Docker: they start a real PostgreSQL 17 container. ' +
        'Start Docker and run `npm test` again.',
    );
  }
}

function docker(args: string[]): void {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(what: string, ready: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      if (await ready()) return;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${what} did not become ready: ${String(lastError ?? 'timeout')}`);
}
