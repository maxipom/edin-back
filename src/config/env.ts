import { z } from 'zod';

/**
 * Environment variables the backend needs.
 * If one is missing or malformed, the app does not start
 * (better to fail at startup than in the middle of a request).
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /**
   * Origins (scheme + host + port) a browser may call this API from.
   * Comma-separated, e.g.:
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
  /**
   * Minutes without activity after which a session ends on its own
   * (HU-01, criterion 13). Proposal pending confirmation with the client: 30.
   */
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new Error(
      `Invalid environment variables:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
