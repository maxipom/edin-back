import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { MailSender } from './mail-sender.js';
import { MemoryMailSender } from './memory-mail-sender.js';
import { SmtpMailSender } from './smtp-mail-sender.js';

/**
 * Picks the MailSender implementation from the configuration, as we did with
 * Google: with SMTP_URL it sends for real (to Mailpit locally); without it,
 * it keeps the emails in memory, so CI starts without a mail server.
 */
@Global()
@Module({
  providers: [
    {
      provide: MailSender,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): MailSender => {
        const smtpUrl = config.get('SMTP_URL', { infer: true });
        if (
          !smtpUrl &&
          config.get('NODE_ENV', { infer: true }) === 'production'
        ) {
          // Loud on purpose: invitations would be saved but never arrive.
          new Logger(MailModule.name).warn(
            'SMTP_URL is not set: emails will NOT be sent.',
          );
        }
        return smtpUrl
          ? new SmtpMailSender(
              smtpUrl,
              config.get('MAIL_FROM', { infer: true }),
            )
          : new MemoryMailSender();
      },
    },
  ],
  exports: [MailSender],
})
export class MailModule {}
