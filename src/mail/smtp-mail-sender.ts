import { createTransport } from 'nodemailer';
import { type MailMessage, MailSender } from './mail-sender.js';

/**
 * Sends through any SMTP server: Mailpit locally, the chosen provider in
 * test and production environments.
 */
export class SmtpMailSender extends MailSender {
  private readonly transport;

  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    super();
    this.transport = createTransport(smtpUrl);
  }

  override async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}
