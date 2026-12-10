// Prisma CLI configuration (migrate, generate, studio).
// Since Prisma 7 the database URL is defined here, not in schema.prisma.
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // `npm run db:seed` (and `prisma migrate reset`) load the test data.
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // process.env rather than env(): this way `prisma generate` (which runs on
    // postinstall) works even before the .env file exists.
    url: process.env['DATABASE_URL'],
  },
});
