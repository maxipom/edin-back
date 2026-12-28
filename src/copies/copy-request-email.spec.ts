import { copyRequestEmail } from './copy-request-email.js';

describe('copyRequestEmail', () => {
  it('has the story texts, with the deadline in Argentina', () => {
    const link = 'http://localhost:3001/clinical-records/abc';
    const mail = copyRequestEmail({
      to: 'marta@edin.test',
      firstName: 'Marta',
      dueAt: new Date('2026-12-29T01:20:00Z'),
      link,
      logoUrl: 'http://localhost:3001/images/logo-edin.png',
    });
    expect(mail.subject).toBe('Hay una solicitud de copia de historia clínica');
    expect(mail.text).toContain(
      'Hay que prepararla antes del 28/12/2026 a las 22:20.',
    );
    expect(mail.text).toContain(`Ver solicitud: ${link}`);
    expect(mail.html).toContain(`href="${link}"`);
  });
});
