import { CENTER_TIME_ZONE } from '../clinical-records/clinical-dates.js';
import { emailHtml } from '../mail/email-layout.js';
import type { MailMessage } from '../mail/mail-sender.js';

export interface CopyRequestEmailData {
  to: string;
  firstName: string;
  dueAt: Date;
  /** The clinical record: it asks them to sign in. */
  link: string;
  logoUrl: string;
}

const dueFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: CENTER_TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "28/12/2026 a las 11:20" */
export function dayAndTime(at: Date): string {
  const parts = dueFormat.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')}/${part('month')}/${part('year')} a las ${part('hour')}:${part('minute')}`;
}

/**
 * Tells Dirección that a therapist asked for a copy (HU-29, criterion 1).
 * Never who the patient is nor why: an inbox isn't a clinical record.
 */
export function copyRequestEmail(data: CopyRequestEmailData): MailMessage {
  const subject = 'Hay una solicitud de copia de historia clínica';
  const greeting = `Hola, ${data.firstName}:`;
  const intro =
    'Un terapeuta del equipo solicitó la copia de una historia clínica.';
  const due = `Hay que prepararla antes del ${dayAndTime(data.dueAt)}.`;
  const button = 'Ver solicitud';
  const footer =
    'Por privacidad, este correo no dice de quién es la historia clínica.';
  return {
    to: data.to,
    subject,
    html: emailHtml({
      logoUrl: data.logoUrl,
      heading: greeting,
      paragraphs: [intro, due],
      button: { label: button, link: data.link },
      footer,
    }),
    text: [
      greeting,
      '',
      intro,
      due,
      '',
      `${button}: ${data.link}`,
      '',
      footer,
    ].join('\n'),
  };
}
