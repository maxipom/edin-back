import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { testDatabaseUrl } from './database.js';

/**
 * Runs once before the e2e suite: creates the test database if it doesn't
 * exist and applies the migrations to it (same as `prisma migrate deploy`
 * in production, so a broken migration fails here too).
 */
export default async function setup(): Promise<void> {
  const url = testDatabaseUrl();
  const name = new URL(url).pathname.slice(1);

  // CREATE DATABASE can't run inside the database itself: connect to the
  // server's default "postgres" database to create it.
  const admin = new URL(url);
  admin.pathname = '/postgres';
  admin.search = '';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const found = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [name],
    );
    if (found.rowCount === 0) {
      // Identifiers can't be query parameters; the name comes from our own
      // .env, and pg's escapeIdentifier quotes it anyway.
      await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
    }
  } finally {
    await client.end();
  }

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'inherit',
  });
  // The base roles (Dirección, Terapeuta…) come with the HU-10 migration.
}
