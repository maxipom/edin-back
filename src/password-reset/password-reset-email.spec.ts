import {
  passwordChangedEmail,
  passwordResetEmail,
} from './password-reset-email.js';

const base = {
  to: 'sofia@edin.test',
  firstName: 'Sofía',
  logoUrl: 'http://localhost:3001/images/logo-edin.png',
};

describe('passwordResetEmail', () => {
  it('has the story texts (HU-04, criterion 6)', () => {
    const mail = passwordResetEmail({
      ...base,
      link: 'http://localhost:3001/reset-password/abc',
    });
    expect(mail.subject).toBe('Creá tu contraseña nueva de EDIN');
    expect(mail.text).toContain(
      'Crear contraseña nueva: http://localhost:3001/reset-password/abc',
    );
    expect(mail.text).toContain(
      'El enlace vence en 1 hora y sirve una sola vez. Si no lo pediste, ignorá este correo: tu contraseña no cambia.',
    );
    expect(mail.html).toContain(
      'href="http://localhost:3001/reset-password/abc"',
    );
  });

  it('escapes names in the HTML', () => {
    const mail = passwordResetEmail({
      ...base,
      firstName: '<b>Ana</b>',
      link: 'http://localhost:3001/reset-password/abc',
    });
    expect(mail.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>Ana</b>');
  });
});

describe('passwordChangedEmail', () => {
  it('tells the person and links to the login (criterion 9)', () => {
    const mail = passwordChangedEmail({
      ...base,
      loginUrl: 'http://localhost:3001/login',
    });
    expect(mail.subject).toBe('Tu contraseña de EDIN cambió');
    expect(mail.text).toContain('Ingresar a EDIN: http://localhost:3001/login');
    expect(mail.html).toContain('href="http://localhost:3001/login"');
  });
});
