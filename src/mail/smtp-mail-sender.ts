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
    // Short timeouts: the invite request waits for the send, so a mail
    // server that doesn't answer should turn into a 503 quickly. TLS is
    // decided by the URL (smtps://); to force it once a provider is chosen.
    this.transport = createTransport({
      url: smtpUrl,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  override async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}
