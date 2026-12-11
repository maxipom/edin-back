import { describe, expect, it } from 'vitest';
import { requiresTls } from './smtp-mail-sender.js';

describe('requiresTls', () => {
  it.each([
    ['smtp://localhost:1025', false, false],
    ['smtp://127.0.0.1:1025', false, false],
    ['smtp://[::1]:1025', false, false],
    ['smtp://smtp.example.com:587', false, true],
    ['smtp://localhost:25', true, true],
    ['smtp://smtp.example.com:587', true, true],
  ])('%s (production: %s) → %s', (url, production, expected) => {
    expect(requiresTls(url, production)).toBe(expected);
  });
});
