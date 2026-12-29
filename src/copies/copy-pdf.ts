import type { CopyRequester } from '../generated/prisma/client.js';
import { slashDate } from '../admissions/personal-changes.js';
import { centerDay } from '../clinical-records/clinical-dates.js';
import {
  type Entry,
  type FormBlock,
  modalityLabel,
  type PatientDossier,
  type PrintedSignature,
} from './copy-document.service.js';
import { dayAndTime } from './copy-request-email.js';
import { type Block, parseMarkdown } from './markdown.js';
import { COLORS, PdfWriter } from './pdf-writer.js';

export interface CopyDetails {
  /** "HC-2026-0014". */
  code: string;
  requester: CopyRequester;
  reason: string;
  /** Who authenticates it, as in their signature, and when. */
  signature: PrintedSignature;
}

const REQUESTER: Record<CopyRequester, string> = {
  PATIENT: 'El paciente',
  LEGAL_GUARDIAN: 'Su responsable legal',
  COURT: 'Un juzgado u organismo',
  OTHER: 'Otra persona, con autorización escrita del paciente',
};

const MUTED = { size: 9.5, color: COLORS.muted };

/** The authenticated copy (HU-29, criterion 8): the file and its folios. */
export async function copyPdf(
  patient: PatientDossier,
  copy: CopyDetails,
): Promise<{ file: Buffer; pages: number }> {
  const { signedAt } = copy.signature;
  const pdf = new PdfWriter(`Copia ${copy.code}`, signedAt);

  pdf.logo();
  pdf.text('Copia de historia clínica', { size: 18, bold: true, after: 12 });
  pdf.field('Nombre legal', patient.legalName);
  if (patient.preferredName) pdf.field('Nombre elegido', patient.preferredName);
  if (patient.nationalId) pdf.field('DNI', patient.nationalId);
  if (patient.birthDate) pdf.field('Fecha de nacimiento', patient.birthDate);
  const { record } = patient;
  pdf.field('Área', record.area);
  pdf.field('Terapeuta', `${record.therapistName} · ${record.periods}`);
  pdf.field('La pide', REQUESTER[copy.requester]);
  pdf.field('Motivo', copy.reason);
  pdf.field('Fecha de emisión', slashDate(centerDay(signedAt)));

  pdf.newPage();
  title(pdf, 'Datos del paciente');
  for (const [label, value] of patient.personal) pdf.field(label, value);
  if (patient.personal.length === 0) pdf.text('Sin datos cargados.', MUTED);
  for (const form of patient.forms) printForm(pdf, form);

  pdf.newPage();
  title(pdf, 'Diagnósticos y evoluciones');
  if (patient.entries.length === 0) {
    pdf.text('No hay diagnósticos ni evoluciones firmadas.', MUTED);
  }
  patient.entries.forEach((entry, i) => {
    if (i > 0) pdf.rule();
    printEntry(pdf, entry);
  });

  pdf.newPage();
  title(pdf, 'Constancia de autenticación');
  const total = pdf.pages;
  pdf.text(
    `Esta copia de la historia clínica de ${record.area} de ${patient.legalName}${patient.nationalId ? `, DNI ${patient.nationalId}` : ''}, tiene ${total} folios numerados, con este incluido. Reúne la ficha, los diagnósticos, las evoluciones firmadas y las notas aclaratorias de esa historia clínica, tal como están registrados en EDIN al momento de emitirla.`,
    { after: 16 },
  );
  pdf.field('Autenticada por', copy.signature.signerName);
  const { signerRole, licenseNumber } = copy.signature;
  if (signerRole) pdf.field('En carácter de', signerRole);
  if (licenseNumber) pdf.field('Matrícula', `MN ${licenseNumber}`);
  pdf.field('Fecha y hora', dayAndTime(signedAt));
  pdf.field('Identificador', copy.code);
  pdf.gap(8);
  pdf.text(
    'Firmada electrónicamente en EDIN. El sistema guarda la huella digital (SHA-256) de este archivo: cualquier cambio posterior se puede detectar.',
    MUTED,
  );

  const pages = pdf.pages;
  const dni = patient.nationalId ? ` · DNI ${patient.nationalId}` : '';
  const file = await pdf.finish({
    top: [`${patient.legalName}${dni}`, 'Documento confidencial'],
    bottom: (folio, of) => [`Folio ${folio} de ${of}`, `Copia ${copy.code}`],
  });
  return { file, pages };
}

function title(pdf: PdfWriter, text: string): void {
  pdf.keep(80);
  pdf.text(text, { size: 14, bold: true, after: 10 });
}

function printForm(pdf: PdfWriter, form: FormBlock): void {
  pdf.gap(16);
  title(pdf, form.title);
  if (form.sections.length === 0) pdf.text('Sin datos cargados.', MUTED);
  for (const section of form.sections) {
    pdf.keep(60);
    pdf.text(section.title, { bold: true });
    for (const [label, value] of section.fields) pdf.field(label, value);
    pdf.gap(8);
  }
}

function printEntry(pdf: PdfWriter, entry: Entry): void {
  pdf.keep(90);
  const heading = slashDate(entry.day);
  if (entry.type === 'diagnosis') {
    pdf.text(heading, { size: 13, bold: true, after: 2 });
    const kind = entry.status === 'DEFINITIVE' ? 'definitivo' : 'presuntivo';
    const error = entry.wrong ? ' · Error: se corrigió después' : '';
    pdf.text(`Diagnóstico ${kind}${error}`, { ...MUTED, after: 8 });
    pdf.text(entry.text);
    pdf.text(
      ['Registrado por ' + entry.recordedByName, license(entry.licenseNumber)]
        .filter(Boolean)
        .join(' · '),
      MUTED,
    );
    return;
  }
  pdf.text(heading, { size: 13, bold: true, after: 2 });
  pdf.text(`${entry.therapistName} · ${modalityLabel(entry.modality)}`, {
    ...MUTED,
    after: 8,
  });
  for (const section of entry.sections) {
    if (section.title) {
      pdf.keep(44);
      pdf.text(section.title, { bold: true, after: 2 });
    }
    parseMarkdown(section.text).forEach((block) => printBlock(pdf, block));
    pdf.gap(4);
  }
  pdf.text(signedBy(entry.signature), MUTED);
  for (const note of entry.notes) {
    pdf.gap(6);
    pdf.keep(60);
    pdf.text(`Nota aclaratoria · ${dayAndTime(note.signature.signedAt)}`, {
      bold: true,
      indent: 24,
      after: 2,
    });
    pdf.text(note.text, { indent: 24 });
    pdf.text(signedBy(note.signature), { ...MUTED, indent: 24 });
  }
}

function printBlock(pdf: PdfWriter, block: Block): void {
  if (block.type === 'paragraph') return pdf.text(block.content);
  block.items.forEach((item, i) =>
    pdf.text(item, {
      indent: 18,
      after: i === block.items.length - 1 ? 6 : 2,
      marker: block.ordered ? `${i + 1}.` : '•',
    }),
  );
}

const license = (number: string | null) => number && `MN ${number}`;

const signedBy = (s: PrintedSignature) =>
  [
    `Firmada por ${s.signerName}`,
    license(s.licenseNumber),
    s.signerRole,
    dayAndTime(s.signedAt),
  ]
    .filter(Boolean)
    .join(' · ');
