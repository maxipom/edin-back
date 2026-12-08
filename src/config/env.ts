import { z } from 'zod';

/**
 * Variables de entorno que necesita el back.
 * Si falta alguna o tiene un formato inválido, la app no arranca
 * (mejor fallar al inicio que en medio de un pedido).
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /**
   * Orígenes (esquema + host + puerto) desde los que un navegador puede
   * llamar a esta API. Separados por coma, ej.:
   * "http://localhost:3001,https://edin.vercel.app"
   */
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3001')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url({ protocol: /^https?$/ })).min(1)),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new Error(
      `Variables de entorno inválidas:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
