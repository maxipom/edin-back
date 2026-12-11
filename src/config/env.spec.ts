import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/edin' };

describe('validateEnv', () => {
  it('keeps rate limits on by default', () => {
    expect(validateEnv(base).RATE_LIMIT_ENABLED).toBe(true);
  });

  it('lets development and test turn rate limits off', () => {
    const env = validateEnv({ ...base, RATE_LIMIT_ENABLED: 'false' });
    expect(env.RATE_LIMIT_ENABLED).toBe(false);
  });

  it('refuses rate limits off in production', () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: 'production',
        TRUST_PROXY: '1',
        RATE_LIMIT_ENABLED: 'false',
      }),
    ).toThrow(/RATE_LIMIT_ENABLED/);
  });

  it('requires TRUST_PROXY in production, 0 included', () => {
    const prod = { ...base, NODE_ENV: 'production' };
    expect(() => validateEnv(prod)).toThrow(/TRUST_PROXY/);
    expect(validateEnv({ ...prod, TRUST_PROXY: '0' }).TRUST_PROXY).toBe(0);
    expect(validateEnv({ ...prod, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
  });

  it('leaves TRUST_PROXY optional outside production', () => {
    expect(validateEnv(base).TRUST_PROXY).toBeUndefined();
  });
});
