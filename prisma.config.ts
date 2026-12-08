// Configuración del CLI de Prisma (migrate, generate, studio).
// Desde Prisma 7 la URL de la base se define acá y no en schema.prisma.
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // process.env y no env(): así `prisma generate` (que corre en el
    // postinstall) funciona aunque todavía no exista el .env.
    url: process.env['DATABASE_URL'],
  },
});
