import { MailSender } from './mail-sender.js';

/**
 * Production without SMTP_URL: nothing can be sent, so every send fails
 * openly. Nothing is kept in memory (sign-in links are credentials).
 */
export class UnavailableMailSender extends MailSender {
  override send(): Promise<void> {
    return Promise.reject(new Error('No SMTP_URL configured'));
  }
}
