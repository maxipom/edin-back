import { describe, expect, it } from 'vitest';
import { maskEmail } from './auth.service.js';

describe('maskEmail', () => {
  it.each([
    ['maxi@gmail.com', 'ma***@gmail.com'],
    ['ab@edin.test', 'a***@edin.test'],
    ['a@edin.test', 'a***@edin.test'],
    ['weird@name@host.com', 'we***@host.com'],
    ['@host.com', '***'],
    ['no-at-sign', '***'],
  ])('%s → %s', (email, masked) => {
    expect(maskEmail(email)).toBe(masked);
  });
});
