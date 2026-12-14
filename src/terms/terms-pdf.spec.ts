import { termsPdf } from './terms-pdf.js';

const input = {
  title: 'Términos de uso y firma electrónica',
  version: '1.0',
  personName: 'Ana Gómez',
  acceptedLine: 'Aceptaste esta versión el 10/03/2026 a las 14:32.',
  text: '1. Objeto\n\nEstos términos (y sus anexos) regulan el uso de EDIN.',
};

describe('termsPdf (HU-52, criterion 5)', () => {
  it('is a PDF with the text, the version, the name and the acceptance', () => {
    const pdf = termsPdf(input).toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    // WinAnsi: accented letters are single Latin-1 bytes.
    expect(pdf).toContain(
      '(Ana G\xf3mez. Aceptaste esta versi\xf3n el 10/03/2026 a las 14:32.)',
    );
    expect(pdf).toContain('(Versi\xf3n 1.0)');
    expect(pdf).toContain('/F2 11 Tf'); // "1. Objeto" is a subtitle, in bold
    expect(pdf).toContain('\\(y sus anexos\\)'); // parentheses escaped
  });

  it('points the cross-reference table at each object', () => {
    const buf = termsPdf(input);
    const pdf = buf.toString('latin1');
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
    const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map(
      (m) => Number(m[1]),
    );
    offsets.forEach((offset, i) => {
      expect(pdf.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true);
    });
  });

  it('long texts continue on more pages', () => {
    const long = {
      ...input,
      text: Array(200).fill('Un párrafo largo.').join('\n\n'),
    };
    const pdf = termsPdf(long).toString('latin1');
    const count = Number(/\/Count (\d+)/.exec(pdf)![1]);
    expect(count).toBeGreaterThan(1);
  });
});
