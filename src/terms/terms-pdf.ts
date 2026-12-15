/**
 * The PDF of an accepted version of the terms (HU-52, criterion 5): the
 * text, the version, the person's name and when they accepted it.
 *
 * Written by hand instead of with a library: it's plain text in the
 * standard Helvetica font (every PDF reader has it, nothing is embedded),
 * so a few hundred bytes of PDF syntax are enough and the backend keeps
 * no extra dependency. Accented Spanish letters use WinAnsi encoding.
 */

export interface TermsPdfInput {
  title: string;
  version: string;
  personName: string;
  /** "Aceptaste esta versión el 10/03/2026 a las 14:32." */
  acceptedLine: string;
  text: string;
}

const PAGE = { width: 595, height: 842, margin: 56 }; // A4, in points
const BODY = { size: 11, leading: 16 };
const TITLE = { size: 16, leading: 22 };

type Line = { text: string; bold: boolean; size: number; leading: number };

/**
 * Approximate Helvetica widths (thousandths of the font size). Exact for
 * the common letters; the rest use a safe average. Only for wrapping.
 */
const NARROW = new Set("iljI.,;:!|'’`".split(''));
const SEMI = new Set('frt() -/[]{}'.split(''));
const WIDE = new Set('mwMW@%'.split(''));
function charWidth(ch: string, bold: boolean): number {
  let w = 556;
  if (NARROW.has(ch)) w = 278;
  else if (SEMI.has(ch)) w = 333;
  else if (WIDE.has(ch)) w = 889;
  else if (ch >= 'A' && ch <= 'Z') w = 667;
  return bold ? w * 1.05 : w;
}
function textWidth(s: string, size: number, bold: boolean): number {
  let sum = 0;
  for (const ch of s) sum += charWidth(ch, bold);
  return (sum * size) / 1000;
}

/** Splits a paragraph into lines that fit the page width. */
function wrap(paragraph: string, size: number, bold: boolean): string[] {
  const max = PAGE.width - 2 * PAGE.margin;
  const lines: string[] = [];
  let line = '';
  for (const word of paragraph.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, bold) > max) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** "1. Objeto": a numbered short line is a subtitle (HU-52, criterion 3). */
const isSubtitle = (p: string) => /^\d+\.\s/.test(p) && p.length <= 80;

function layout(input: TermsPdfInput): Line[] {
  const lines: Line[] = [];
  const add = (p: string, bold: boolean, font = BODY) => {
    for (const text of wrap(p, font.size, bold)) {
      lines.push({ text, bold, ...font });
    }
  };
  const gap = () =>
    lines.push({ text: '', bold: false, size: BODY.size, leading: 8 });

  add(input.title, true, TITLE);
  add(`Versión ${input.version}`, false);
  add(`${input.personName}. ${input.acceptedLine}`, false);
  gap();
  gap();
  for (const p of input.text.split(/\n\s*\n/)) {
    const paragraph = p.replace(/\s*\n\s*/g, ' ').trim();
    if (!paragraph) continue;
    add(paragraph, isSubtitle(paragraph));
    gap();
  }
  return lines;
}

/** Typographic characters outside Latin-1 that WinAnsi still has. */
const WIN_ANSI: Record<string, number> = {
  '€': 0x80,
  '…': 0x85,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
};

/** A PDF string literal in WinAnsi: escapes \, ( and ), drops the rest. */
function pdfString(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = WIN_ANSI[ch] ?? ch.codePointAt(0) ?? 63;
    const byte = code >= 32 && code <= 255 ? code : 63; // "?" otherwise
    const c = String.fromCharCode(byte);
    out += c === '\\' || c === '(' || c === ')' ? `\\${c}` : c;
  }
  return `(${out})`;
}

/** Builds the PDF. The result is a complete file, ready to download. */
export function termsPdf(input: TermsPdfInput): Buffer {
  // Lines → pages.
  const pages: string[] = [];
  let ops: string[] = [];
  let y = PAGE.height - PAGE.margin;
  for (const line of layout(input)) {
    if (y - line.leading < PAGE.margin) {
      pages.push(ops.join('\n'));
      ops = [];
      y = PAGE.height - PAGE.margin;
    }
    y -= line.leading;
    if (line.text) {
      ops.push(
        `BT /${line.bold ? 'F2' : 'F1'} ${line.size} Tf ${PAGE.margin} ${y.toFixed(1)} Td ${pdfString(line.text)} Tj ET`,
      );
    }
  }
  pages.push(ops.join('\n'));

  // Objects: 1 catalog, 2 pages, 3-4 fonts, then a page and its content each.
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] =
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] =
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((content, i) => {
    const pageId = pageIds[i]!;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    const bytes = Buffer.byteLength(content, 'latin1');
    objects[pageId + 1] =
      `<< /Length ${bytes} >>\nstream\n${content}\nendstream`;
  });

  // Body with byte offsets for the cross-reference table.
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
