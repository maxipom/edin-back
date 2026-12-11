import {
  dayAndDate,
  invitationEmail,
  roleAndAreaPhrase,
} from './invitation-email.js';

const base = {
  to: 'sofia@edin.test',
  firstName: 'Sofía',
  invitedBy: 'Daiana López Cross',
  roles: ['Terapeuta'],
  areas: ['Psicología'],
  // 18/12/2026 00:30 in Buenos Aires (UTC-3): still the 18th there.
  expiresAt: new Date('2026-12-18T03:30:00Z'),
  link: 'http://localhost:3001/invitation/abc',
  logoUrl: 'http://localhost:3001/images/logo-edin.png',
};

describe('invitationEmail', () => {
  it('has the Penpot texts', () => {
    const mail = invitationEmail(base);
    expect(mail.subject).toBe('Daiana López Cross te sumó a EDIN');
    expect(mail.text).toBe(
      [
        'Hola, Sofía:',
        '',
        'Daiana López Cross te sumó al equipo en EDIN como Terapeuta, en el área de Psicología.',
        '',
        'Ingresar a EDIN: http://localhost:3001/invitation/abc',
        '',
        'El botón sirve una sola vez, hasta el viernes 18/12. Si no esperabas este correo, ignoralo.',
      ].join('\n'),
    );
    expect(mail.html).toContain('href="http://localhost:3001/invitation/abc"');
    expect(mail.html).toContain(
      'src="http://localhost:3001/images/logo-edin.png"',
    );
  });

  it('escapes names in the HTML', () => {
    const mail = invitationEmail({ ...base, firstName: '<b>Ana</b>' });
    expect(mail.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>Ana</b>');
  });
});

describe('roleAndAreaPhrase', () => {
  it.each([
    [['Terapeuta'], [], ' como Terapeuta'],
    [['Terapeuta', 'Coordinación'], [], ' como Terapeuta y Coordinación'],
    [
      ['Dirección', 'Terapeuta', 'Admisión'],
      [],
      ' como Dirección, Terapeuta y Admisión',
    ],
    [
      ['Terapeuta'],
      ['Psicología'],
      ' como Terapeuta, en el área de Psicología',
    ],
    [
      ['Terapeuta'],
      ['Psicología', 'Psicopedagogía'],
      ' como Terapeuta, en las áreas de Psicología y Psicopedagogía',
    ],
    [
      ['Terapeuta', 'Coordinación'],
      ['Psicología', 'Neurocognitiva', 'Orientación familiar'],
      ' como Terapeuta y Coordinación, en las áreas de Psicología, Neurocognitiva y Orientación familiar',
    ],
    // "y" becomes "e" before an "i" sound.
    [['Terapeuta', 'Investigación'], [], ' como Terapeuta e Investigación'],
    // Roles are required by the API; without them the sentence still reads well.
    [[], ['Psicología'], ' en el área de Psicología'],
    [[], [], ''],
  ])('%j + %j', (roles, areas, expected) => {
    expect(roleAndAreaPhrase(roles, areas)).toBe(expected);
  });
});

describe('dayAndDate', () => {
  it('uses the center time zone', () => {
    // 02:00 UTC on the 19th is still Friday the 18th in Buenos Aires.
    expect(dayAndDate(new Date('2026-12-19T02:00:00Z'))).toBe('viernes 18/12');
  });
});
