import { emailHtml } from '../mail/email-layout.js';
import type { MailMessage } from '../mail/mail-sender.js';

interface BaseData {
  to: string;
  firstName: string;
  /** Absolute URL of the EDIN logo (served by the frontend). */
  logoUrl: string;
}

/**
 * "Creá tu contraseña nueva de EDIN" (HU-04, criterion 6), with the texts
 * from Penpot (HU-04 · 3).
 */
export function passwordResetEmail(
  data: BaseData & { link: string },
): MailMessage {
  const subject = 'Creá tu contraseña nueva de EDIN';
  const greeting = `Hola, ${data.firstName}:`;
  const intro =
    'Recibimos un pedido para cambiar tu contraseña de EDIN. Si fuiste vos, creá una nueva con el botón.';
  const button = 'Crear contraseña nueva';
  const footer =
    'El enlace vence en 1 hora y sirve una sola vez. Si no lo pediste, ignorá este correo: tu contraseña no cambia.';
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

/**
 * "Tu contraseña de EDIN cambió" (HU-04, criterion 9): lets the person know
 * in case they weren't the one who changed it.
 */
export function passwordChangedEmail(
  data: BaseData & { loginUrl: string },
): MailMessage {
  const subject = 'Tu contraseña de EDIN cambió';
  const greeting = `Hola, ${data.firstName}:`;
  const intro =
    'Cambiaste tu contraseña de EDIN. Desde ahora ingresás y firmás con la nueva.';
  const footer =
    'Si no fuiste vos, creá una contraseña nueva con «Olvidé mi contraseña» y avisale a la dirección del centro.';
  const text = [
    greeting,
    '',
    intro,
    '',
    `Ingresar a EDIN: ${data.loginUrl}`,
    '',
    footer,
  ].join('\n');
  const html = emailHtml({
    logoUrl: data.logoUrl,
    heading: greeting,
    paragraphs: [intro],
    button: { label: 'Ingresar a EDIN', link: data.loginUrl },
    footer,
  });
  return { to: data.to, subject, html, text };
}
