/** An email ready to send. Every email has an HTML and a plain-text version. */
export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Port for sending email. Services depend on this abstract class (Nest can
 * inject it as a token), not on a provider: changing provider means writing
 * another implementation, nothing else (ADR-003).
 */
export abstract class MailSender {
  abstract send(message: MailMessage): Promise<void>;
}
