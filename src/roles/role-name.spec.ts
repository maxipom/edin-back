import { roleNameKey } from './role-name.js';

describe('roleNameKey', () => {
  it('ignores case, accents and surrounding spaces', () => {
    expect(roleNameKey('  Admisión ')).toBe('admision');
    expect(roleNameKey('ADMISION')).toBe('admision');
    expect(roleNameKey('Acompañante')).toBe('acompanante');
  });
});
