import { createTransport } from 'nodemailer';
import { type MailMessage, MailSender } from './mail-sender.js';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];

/**
 * TLS is mandatory for any server outside this machine: the email carries a
 * sign-in link. Only a local Mailpit may go without it, and never in
 * production (a local relay there could still forward it in the clear).
 */
export function requiresTls(smtpUrl: string, production: boolean): boolean {
  return production || !LOCAL_HOSTS.includes(new URL(smtpUrl).hostname);
}

/**
 * Sends through any SMTP server: Mailpit locally, the chosen provider in
 * test and production environments.
 */
export class SmtpMailSender extends MailSender {
  private readonly transport;

  constructor(
    smtpUrl: string,
    private readonly from: string,
    production: boolean,
  ) {
    super();
    // Short timeouts: the invite request waits for the send, so a mail
    // server that doesn't answer should turn into a 503 quickly.
    this.transport = createTransport({
      url: smtpUrl,
      requireTLS: requiresTls(smtpUrl, production),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  override async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}
