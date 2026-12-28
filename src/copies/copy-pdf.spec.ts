import { inflateSync } from 'node:zlib';
import type { PatientDossier } from './copy-document.service.js';
import { periodsOf } from './copy-document.service.js';
import { type CopyDetails, copyPdf } from './copy-pdf.js';
import { parseMarkdown } from './markdown.js';
import { PdfWriter } from './pdf-writer.js';

const signature = {
  signerName: 'Lic. Ana Suárez',
  signerRole: 'Terapeuta',
  licenseNumber: '45678',
  signedAt: new Date('2026-11-28T15:20:00Z'),
};

const copy: CopyDetails = {
  code: 'HC-2026-0014',
  requester: 'PATIENT',
  reason: 'Lo pide la obra social.',
  askedAt: new Date('2026-12-20T13:00:00Z'),
  signature: { ...signature, signerName: 'Marta Ruiz' },
};

const patient = (entries: PatientDossier['entries']): PatientDossier => ({
  legalName: 'Lucía Peñaloza Ibáñez',
  sortName: 'Peñaloza Ibáñez Lucía',
  preferredName: 'Lu',
  nationalId: '30.123.456',
  birthDate: '14/02/1990',
  records: [
    {
      area: 'Psicología',
      therapistName: 'Ana Suárez',
      periods: 'desde el 04/02/2026',
    },
  ],
  personal: [['Teléfono', '11 5555-1234']],
  forms: [],
  entries,
});

const evolution = (text: string): PatientDossier['entries'][number] => ({
  type: 'evolution',
  day: '2026-11-28',
  area: 'Psicología',
  therapistName: 'Lic. Ana Suárez',
  modality: 'IN_PERSON',
  sections: [{ title: 'Evolución', text }],
  signature,
  notes: [{ text: 'Una aclaración', signature }],
});

describe('copyPdf (HU-29)', () => {
  it('numbers every page and gives how many there are', async () => {
    const { file, pages } = await copyPdf(patient([evolution('Hola')]), copy);
    expect(file.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pages).toBe(4);
    expect(pagesOf(file)).toBe(4);
  });

  it('draws accents, emoji, lists and what no font has', async () => {
    const text =
      'Ñandú **negrita _y cursiva_** 🙂👩‍👩‍👧\n\n- uno\n- dos\n\n1. primero\n\n漢字';
    const { pages } = await copyPdf(patient([evolution(text)]), copy);
    expect(pages).toBe(4);
  });

  it('goes on in the next page without losing lines', async () => {
    const drawn = vi.spyOn(
      PdfWriter.prototype as unknown as { draw(pieces: unknown): void },
      'draw',
    );
    const words = Array.from({ length: 3000 }, (_, i) => `palabra${i}`);
    const { pages } = await copyPdf(
      patient([evolution(`${words.join(' ')} ${'x'.repeat(400)}fin`)]),
      copy,
    );
    const all = drawn.mock.calls
      .map(([line]) => (line as { text: string }[]).map((p) => p.text).join(''))
      .join(' ');
    drawn.mockRestore();
    expect(pages).toBeGreaterThan(6);
    const found = new Set(all.split(/\s+/));
    expect(words.filter((word) => !found.has(word))).toEqual([]);
    expect(all.replaceAll(' ', '')).toContain(`${'x'.repeat(400)}fin`);
  });

  it('takes 300 evolutions', async () => {
    const entries = Array.from({ length: 300 }, () =>
      evolution('Trabajamos lo de la semana. '.repeat(20)),
    );
    const { file, pages } = await copyPdf(patient(entries), copy);
    expect(pagesOf(file)).toBe(pages);
  }, 20_000);
});

describe('periodsOf', () => {
  it('tells when it was open, with its closures and reopenings', () => {
    const at = (day: string) => new Date(`${day}T15:00:00Z`);
    expect(periodsOf('2025-02-04', [])).toBe('desde el 04/02/2025');
    expect(
      periodsOf('2025-02-04', [
        { closedAt: at('2026-02-28'), reopenedAt: at('2026-03-10') },
      ]),
    ).toBe('del 04/02/2025 al 28/02/2026 y desde el 10/03/2026');
    expect(
      periodsOf('2025-02-04', [
        { closedAt: at('2026-02-28'), reopenedAt: null },
      ]),
    ).toBe('del 04/02/2025 al 28/02/2026');
  });
});

describe('parseMarkdown', () => {
  it('reads bold, italic, lists and escaped signs', () => {
    expect(parseMarkdown('a **b** _c_ 2\\*3\n\n- x\n- y')).toEqual([
      {
        type: 'paragraph',
        content: [
          { text: 'a ' },
          { text: 'b', bold: true },
          { text: ' ' },
          { text: 'c', italic: true },
          { text: ' 2*3' },
        ],
      },
      {
        type: 'list',
        ordered: false,
        items: [[{ text: 'x' }], [{ text: 'y' }]],
      },
    ]);
  });
});

/** Page objects, also inside compressed streams. */
function pagesOf(file: Buffer): number {
  const raw = file.toString('latin1');
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(
    ([, data]) => {
      try {
        return inflateSync(Buffer.from(data!, 'latin1')).toString('latin1');
      } catch {
        return '';
      }
    },
  );
  return [raw, ...streams].join('\n').match(/\/Type \/Page\b/g)?.length ?? 0;
}
