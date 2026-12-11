import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { MailSender } from './mail-sender.js';
import { MemoryMailSender } from './memory-mail-sender.js';
import { UnavailableMailSender } from './unavailable-mail-sender.js';
import { SmtpMailSender } from './smtp-mail-sender.js';

type MailConfig = Pick<Env, 'SMTP_URL' | 'MAIL_FROM' | 'NODE_ENV'>;

/**
 * Picks the MailSender implementation from the configuration, as we did with
 * Google: with SMTP_URL it sends for real (to Mailpit locally); without it,
 * production fails every send and other environments keep the emails in
 * memory, so CI starts without a mail server.
 */
export function createMailSender(
  { SMTP_URL, MAIL_FROM, NODE_ENV }: MailConfig,
  logger = new Logger('MailModule'),
): MailSender {
  const production = NODE_ENV === 'production';
  if (SMTP_URL) return new SmtpMailSender(SMTP_URL, MAIL_FROM, production);
  if (production) {
    // The app still starts (no mail provider chosen yet), but every send
    // fails: invitations answer 503 MAIL_FAILED and the activity log says
    // "failure", instead of pretending the email went out.
    logger.warn('SMTP_URL is not set: emails will NOT be sent.');
    return new UnavailableMailSender();
  }
  // Fine for CI and local work without Mailpit, but a deployed test
  // environment must not look like it is sending: say it at startup.
  if (NODE_ENV !== 'test') {
    logger.warn('SMTP_URL is not set: emails stay in memory and are NOT sent.');
  }
  return new MemoryMailSender();
}

@Global()
@Module({
  providers: [
    {
      provide: MailSender,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): MailSender =>
        createMailSender({
          SMTP_URL: config.get('SMTP_URL', { infer: true }),
          MAIL_FROM: config.get('MAIL_FROM', { infer: true }),
          NODE_ENV: config.get('NODE_ENV', { infer: true }),
        }),
    },
  ],
  exports: [MailSender],
})
export class MailModule {}
