/** Escapes text that goes into the HTML (names are typed by people). */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface EmailLayout {
  /** Absolute URL of the EDIN logo (served by the frontend). */
  logoUrl: string;
  heading: string;
  /** Plain-text paragraphs (escaped here). */
  paragraphs: string[];
  /** Optional call to action. */
  button?: { label: string; link: string };
  /** Small grey note at the end. */
  footer: string;
}

/**
 * The HTML shared by every EDIN email: logo, heading, paragraphs, a button
 * and a note. Inline styles only: most email clients ignore <style> blocks.
 */
export function emailHtml(layout: EmailLayout): string {
  const e = escapeHtml;
  const paragraphs = layout.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 24px;font-size:16px;line-height:1.5;">${e(p)}</p>`,
    )
    .join('\n        ');
  const button = layout.button
    ? `<p style="margin:0 0 24px;">
          <a href="${e(layout.button.link)}" style="display:inline-block;padding:14px 24px;background:#2e6b66;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:bold;font-size:16px;">${e(layout.button.label)}</a>
        </p>`
    : '';
  return `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:24px;background:#f7f5f2;font-family:Arial,Helvetica,sans-serif;color:#1e2329;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;">
      <tr><td style="padding:32px;">
        <img src="${e(layout.logoUrl)}" alt="EDIN" width="149" height="48" style="display:block;margin:0 0 24px;border:0;" />
        <h1 style="margin:0 0 16px;font-size:24px;line-height:1.25;">${e(layout.heading)}</h1>
        ${paragraphs}
        ${button}
        <p style="margin:0;font-size:14px;line-height:1.4;color:#6a6f78;">${e(layout.footer)}</p>
      </td></tr>
    </table>
  </body>
</html>`;
}
