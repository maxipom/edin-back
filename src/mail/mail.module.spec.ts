import type { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { createMailSender } from './mail.module.js';
import { MemoryMailSender } from './memory-mail-sender.js';
import { SmtpMailSender } from './smtp-mail-sender.js';
import { UnavailableMailSender } from './unavailable-mail-sender.js';

const MAIL_FROM = 'EDIN <no-reply@example.com>';

describe('createMailSender', () => {
  it.each([
    ['smtp://smtp.example.com:587', 'production', SmtpMailSender, 0],
    ['smtp://localhost:1025', 'development', SmtpMailSender, 0],
    [undefined, 'production', UnavailableMailSender, 1],
    [undefined, 'development', MemoryMailSender, 1],
    [undefined, 'test', MemoryMailSender, 0],
  ] as const)(
    'SMTP_URL %s, NODE_ENV %s → %s (%i warnings)',
    (SMTP_URL, NODE_ENV, expected, warnings) => {
      const warn = vi.fn();
      const logger = { warn } as unknown as Logger;
      const sender = createMailSender(
        { SMTP_URL, MAIL_FROM, NODE_ENV },
        logger,
      );
      expect(sender).toBeInstanceOf(expected);
      expect(warn).toHaveBeenCalledTimes(warnings);
    },
  );
});
