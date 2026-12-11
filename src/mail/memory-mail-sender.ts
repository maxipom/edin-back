import { Logger } from '@nestjs/common';
import { type MailMessage, MailSender } from './mail-sender.js';

/** Only the latest emails are kept, so memory doesn't grow without limit. */
const MAX_KEPT = 50;

/**
 * Used when SMTP_URL is not set (CI, tests, or a machine without Mailpit):
 * nothing leaves the process. Keeps the messages so tests can read them.
 */
export class MemoryMailSender extends MailSender {
  readonly sent: MailMessage[] = [];
  private readonly logger = new Logger(MemoryMailSender.name);

  override send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    if (this.sent.length > MAX_KEPT) this.sent.shift();
    // Recipient and subject only: the body may carry a sign-in link.
    this.logger.log(
      `Email not sent (no SMTP_URL): "${message.subject}" to ${message.to}`,
    );
    return Promise.resolve();
  }
}
