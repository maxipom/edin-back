import { addressLine } from './address-line.js';

describe('addressLine', () => {
  it('joins what there is, without repeating CABA', () => {
    const blank = { address: null, city: null, province: null };
    expect(addressLine(blank)).toBeNull();
    expect(
      addressLine({ address: 'Mitre 10', city: 'CABA', province: 'CABA' }),
    ).toBe('Mitre 10, CABA');
    expect(
      addressLine({ ...blank, city: 'Quilmes', province: 'Buenos Aires' }),
    ).toBe('Quilmes, Buenos Aires');
  });
});
