import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { MailSender } from './mail-sender.js';
import { MemoryMailSender } from './memory-mail-sender.js';
import { UnavailableMailSender } from './unavailable-mail-sender.js';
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
          // The app still starts (no mail provider chosen yet), but every
          // send fails: invitations answer 503 MAIL_FAILED and the activity
          // log says "failure", instead of pretending the email went out.
          new Logger(MailModule.name).warn(
            'SMTP_URL is not set: emails will NOT be sent.',
          );
          return new UnavailableMailSender();
        }
        if (smtpUrl) {
          return new SmtpMailSender(
            smtpUrl,
            config.get('MAIL_FROM', { infer: true }),
            config.get('NODE_ENV', { infer: true }) === 'production',
          );
        }
        // Fine for CI and local work without Mailpit, but a deployed test
        // environment must not look like it is sending: say it at startup.
        if (config.get('NODE_ENV', { infer: true }) !== 'test') {
          new Logger(MailModule.name).warn(
            'SMTP_URL is not set: emails stay in memory and are NOT sent.',
          );
        }
        return new MemoryMailSender();
      },
    },
  ],
  exports: [MailSender],
})
export class MailModule {}
