import 'dotenv/config';

/**
 * The e2e tests create users and invitations and never delete them (nothing
 * is deleted, ADR-005). Running them against the development database fills
 * the Team screen with test people, so they get their own database: the same
 * server and credentials as DATABASE_URL, with "_test" appended to its name
 * ("edin" → "edin_test").
 */
export function testDatabaseUrl(): string {
  const base = process.env['DATABASE_URL'];
  if (!base) throw new Error('Missing DATABASE_URL (see .env.example).');
  const url = new URL(base);
  const name = url.pathname.slice(1);
  if (!name.endsWith('_test')) url.pathname = `/${name}_test`;
  return url.toString();
}
