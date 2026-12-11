import { emailHtml } from '../mail/email-layout.js';
import type { MailMessage } from '../mail/mail-sender.js';

export interface InvitationEmailData {
  to: string;
  firstName: string;
  invitedBy: string;
  /** At least one (the API requires it). */
  roles: string[];
  /** Optional: only people who see patients have areas. */
  areas: string[];
  expiresAt: Date;
  link: string;
  /** Absolute URL of the EDIN logo (served by the frontend). */
  logoUrl: string;
}

/** The center works in Argentina: dates in the email use its time zone. */
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

/**
 * "A", "A y B", "A, B y C". Intl also turns "y" into "e" before an "i" sound
 * ("Terapeuta e Investigación"), as Spanish requires.
 */
const list = (values: string[]): string =>
  new Intl.ListFormat('es', { type: 'conjunction' }).format(values);

/** "viernes 18/12" */
export function dayAndDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'numeric',
    timeZone: TIME_ZONE,
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')}/${part('month')}`;
}

/**
 * "como Terapeuta y Coordinación, en las áreas de Psicología y
 * Psicopedagogía". Roles and areas are lists: 0 areas leaves that part out.
 */
export function roleAndAreaPhrase(roles: string[], areas: string[]): string {
  const asRoles = roles.length > 0 ? ` como ${list(roles)}` : '';
  if (areas.length === 0) return asRoles;
  const inAreas =
    areas.length === 1
      ? `en el área de ${list(areas)}`
      : `en las áreas de ${list(areas)}`;
  return asRoles ? `${asRoles}, ${inAreas}` : ` ${inAreas}`;
}

/**
 * Invitation email (HU-02, criterion 7). Texts follow "Voz y tono" in Penpot
 * Fundamentos: short, "correo", "botón", concrete dates.
 */
export function invitationEmail(data: InvitationEmailData): MailMessage {
  const subject = `${data.invitedBy} te sumó a EDIN`;
  const greeting = `Hola, ${data.firstName}:`;
  const intro = `${data.invitedBy} te sumó al equipo en EDIN${roleAndAreaPhrase(data.roles, data.areas)}.`;
  const button = 'Ingresar a EDIN';
  const footer = `El botón sirve una sola vez, hasta el ${dayAndDate(data.expiresAt)}. Si no esperabas este correo, ignoralo.`;

  const text = [
    greeting,
    '',
    intro,
    '',
    `${button}: ${data.link}`,
    '',
    footer,
  ].join('\n');

  const html = emailHtml({
    logoUrl: data.logoUrl,
    heading: greeting,
    paragraphs: [intro],
    button: { label: button, link: data.link },
    footer,
  });

  return { to: data.to, subject, html, text };
}
