import { z } from 'zod';

/** Optional text variable; an empty value (`NAME=`) counts as missing. */
const optionalString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().optional(),
);

/**
 * Environment variables the backend needs.
 * If one is missing or malformed, the app does not start
 * (better to fail at startup than in the middle of a request).
 */
const envSchema = z
  .object({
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
    /**
     * Front-end base URL. After Google login the browser is sent back here:
     * to the user's home page, or to /login?error=CODE if it failed.
     */
    FRONTEND_URL: z
      .url({ protocol: /^https?$/ })
      .default('http://localhost:3001'),
    /**
     * Google OAuth client (HU-01, ADR-004), created in Google Cloud Console.
     * Optional: without them the app starts and "Continue with Google"
     * answers GOOGLE_UNAVAILABLE. Both or neither.
     */
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    /** Must match one of the redirect URIs registered for the Google client. */
    GOOGLE_CALLBACK_URL: z
      .url({ protocol: /^https?$/ })
      .default('http://localhost:3000/auth/google/callback'),
    /**
     * SMTP server for outgoing email, e.g. smtp://localhost:1025 (Mailpit,
     * see docker-compose.yml). Without it, emails are kept in memory and
     * logged, never sent. A real provider is a decision still pending.
     */
    SMTP_URL: optionalString,
    MAIL_FROM: z.string().min(1).default('EDIN <no-responder@edin.com.ar>'),
    /**
     * Request rate limits (see src/throttling). Only the e2e suite turns them
     * off, because it signs in many times per minute from the same IP. They
     * can't be turned off in production.
     */
    RATE_LIMIT_ENABLED: z.stringbool().default(true),
    /**
     * How many proxies sit in front of the backend (the hosting's load
     * balancer counts as 1). Express uses it to take the client's real IP
     * from X-Forwarded-For; without it every request looks like it comes
     * from the proxy, and the per-IP limits would lock out the whole team
     * at once. 0 = no proxy (local). Required in production.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).optional(),
  })
  .refine((env) => !env.GOOGLE_CLIENT_ID === !env.GOOGLE_CLIENT_SECRET, {
    message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET go together',
    path: ['GOOGLE_CLIENT_SECRET'],
  })
  .refine((env) => env.RATE_LIMIT_ENABLED || env.NODE_ENV !== 'production', {
    message: 'Rate limits cannot be turned off in production',
    path: ['RATE_LIMIT_ENABLED'],
  })
  .refine(
    (env) => env.TRUST_PROXY !== undefined || env.NODE_ENV !== 'production',
    {
      message:
        'Set TRUST_PROXY in production (1 behind the hosting proxy, 0 without one)',
      path: ['TRUST_PROXY'],
    },
  );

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
