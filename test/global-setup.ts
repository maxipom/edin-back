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

  // Several spec files upsert these roles in parallel: on an empty database
  // (always, in CI) two inserts race and one fails on the unique name.
  // Creating them once here, before any file runs, avoids it.
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    await db.query(
      `INSERT INTO role (id, name, priority, home_path) VALUES
         (gen_random_uuid(), 'Dirección', 1, '/dashboard'),
         (gen_random_uuid(), 'Coordinación', 2, '/team'),
         (gen_random_uuid(), 'Terapeuta', 3, '/my-patients')
       ON CONFLICT (name) DO NOTHING`,
    );
  } finally {
    await db.end();
  }
}
