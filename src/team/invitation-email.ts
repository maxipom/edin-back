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

/** Escapes text that goes into the HTML (names are typed by people). */
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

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
 * Fundamentos: short, "correo", "botón", concrete dates. Inline styles only:
 * most email clients ignore <style> blocks.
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

  const e = escapeHtml;
  const html = `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:24px;background:#f7f5f2;font-family:Arial,Helvetica,sans-serif;color:#1e2329;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;">
      <tr><td style="padding:32px;">
        <img src="${e(data.logoUrl)}" alt="EDIN" width="149" height="48" style="display:block;margin:0 0 24px;border:0;" />
        <h1 style="margin:0 0 16px;font-size:24px;line-height:1.25;">${e(greeting)}</h1>
        <p style="margin:0 0 24px;font-size:16px;line-height:1.5;">${e(intro)}</p>
        <p style="margin:0 0 24px;">
          <a href="${e(data.link)}" style="display:inline-block;padding:14px 24px;background:#2e6b66;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:bold;font-size:16px;">${e(button)}</a>
        </p>
        <p style="margin:0;font-size:14px;line-height:1.4;color:#6a6f78;">${e(footer)}</p>
      </td></tr>
    </table>
  </body>
</html>`;

  return { to: data.to, subject, html, text };
}
