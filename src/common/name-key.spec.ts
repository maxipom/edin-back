import { describe, expect, it } from 'vitest';
import { nameKey } from './name-key.js';

describe('nameKey', () => {
  it('drops accents, case and outer spaces', () => {
    expect(nameKey('  Matrícula ')).toBe('matricula');
    expect(nameKey('CONSTANCIA DE ARCA')).toBe('constancia de arca');
  });

  // The migrations fill existing rows with translate(): these are the
  // characters it maps, so both rules must agree on them.
  it('matches the migrations for the Spanish letters', () => {
    expect(nameKey('áàäâã éèëê íìïî óòöôõ úùüû ñ ç')).toBe(
      'aaaaa eeee iiii ooooo uuuu n c',
    );
    expect(nameKey('ÁÉÍÓÚÜÑ')).toBe('aeiouun');
  });
});
