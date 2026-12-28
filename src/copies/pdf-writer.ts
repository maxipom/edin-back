import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import type { Inline } from './markdown.js';

/**
 * Lays out text on A4 pages, over pdfkit. The lines are broken here and not
 * by pdfkit because one line can mix fonts: bold, italic, and the emoji,
 * which come in a font of their own.
 */

const ASSETS = join(import.meta.dirname, 'assets');
const FONTS = {
  regular: 'InterTight_400Regular.ttf',
  italic: 'InterTight_400Regular_Italic.ttf',
  bold: 'InterTight_600SemiBold.ttf',
  boldItalic: 'InterTight_600SemiBold_Italic.ttf',
  emoji: 'NotoEmoji_400Regular.ttf',
} as const;
type FontName = keyof typeof FONTS;

export const COLORS = {
  text: '#1e2329',
  muted: '#6a6f78',
  line: '#d6d0c7',
} as const;

const A4 = { width: 595.28, height: 841.89 };
/** Where the text goes; the header and the folio are outside. */
const BODY = { left: 48, right: A4.width - 48, top: 84, bottom: 760 };

export interface TextStyle {
  size?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  /** Points from the left margin. */
  indent?: number;
  /** Blank space after it. */
  after?: number;
  /** "•" or "1.", hanging to the left of the text. */
  marker?: string;
}

/** Text of one font inside a line. */
interface Piece {
  text: string;
  font: FontName;
  width: number;
}

/** What a pdfkit font knows that its types don't say. */
interface FontkitFont {
  hasGlyphForCodePoint(codePoint: number): boolean;
}

/** Joiners and variation selectors: they only choose how to draw another. */
const INVISIBLE = /^(?:\p{Cf}|\p{Cc}|\p{Variation_Selector})$/u;

export class PdfWriter {
  private readonly doc: PDFKit.PDFDocument;
  private readonly chunks: Buffer[] = [];
  private readonly done: Promise<Buffer>;
  private readonly known = new Map<string, boolean>();
  private y = BODY.top;

  constructor(title: string, date: Date) {
    this.doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      // The folios say how many there are: written at the end.
      bufferPages: true,
      lang: 'es-AR',
      info: {
        Title: title,
        Author: 'EDIN',
        Creator: 'EDIN',
        Producer: 'EDIN',
        CreationDate: date,
      },
    });
    for (const [name, file] of Object.entries(FONTS)) {
      this.doc.registerFont(name, join(ASSETS, file));
    }
    this.done = new Promise((resolve, reject) => {
      this.doc.on('data', (chunk: Buffer) => this.chunks.push(chunk));
      this.doc.on('end', () => resolve(Buffer.concat(this.chunks)));
      this.doc.on('error', reject);
    });
  }

  get pages(): number {
    return this.doc.bufferedPageRange().count;
  }

  newPage(): void {
    this.doc.addPage();
    this.y = BODY.top;
  }

  gap(points: number): void {
    this.y += points;
  }

  /** Starts a page unless `height` fits: a title never stays alone. */
  keep(height: number): void {
    if (this.y + height > BODY.bottom) this.newPage();
  }

  logo(): void {
    this.doc.image(join(ASSETS, 'logo-edin.png'), BODY.left, this.y, {
      width: 149,
    });
    this.y += 48 + 24;
  }

  rule(): void {
    this.keep(24);
    this.doc
      .moveTo(BODY.left, this.y)
      .lineTo(BODY.right, this.y)
      .lineWidth(0.5)
      .stroke(COLORS.line);
    this.y += 16;
  }

  text(content: string | Inline[], style: TextStyle = {}): void {
    const { size = 10.5, indent = 0, after = 6, marker } = style;
    const x = BODY.left + indent;
    const lines = this.linesOf(content, BODY.right - x, size, style);
    const leading = size * 1.5;
    lines.forEach((line, i) => {
      this.keep(leading);
      const baseline = this.y + size * 1.1;
      if (marker && i === 0) {
        const pieces = this.piecesOf(marker, style, size);
        this.draw(pieces, x - 14, baseline, size, style.color);
      }
      this.draw(line, x, baseline, size, style.color);
      this.y += leading;
    });
    this.y += after;
  }

  /** "DNI          30.123.456" */
  field(label: string, value: string): void {
    const size = 10.5;
    const indent = 166;
    const labels = this.linesOf(label, indent - 16, size, {});
    const values = this.linesOf(
      value,
      BODY.right - BODY.left - indent,
      size,
      {},
    );
    const leading = size * 1.5;
    for (let i = 0; i < Math.max(labels.length, values.length); i++) {
      this.keep(leading);
      const baseline = this.y + size * 1.1;
      this.draw(labels[i] ?? [], BODY.left, baseline, size, COLORS.muted);
      this.draw(values[i] ?? [], BODY.left + indent, baseline, size);
      this.y += leading;
    }
    this.y += 6;
  }

  /** Header and footer of every page, and the file. */
  async finish(marks: {
    top: [left: string, right: string];
    bottom: (folio: number, of: number) => [left: string, right: string];
  }): Promise<Buffer> {
    const total = this.pages;
    for (let page = 0; page < total; page++) {
      this.doc.switchToPage(page);
      this.edge(marks.top, 48);
      this.edge(marks.bottom(page + 1, total), 790);
    }
    this.doc.end();
    return this.done;
  }

  private edge([left, right]: [string, string], baseline: number): void {
    const size = 9;
    const rightPieces = this.piecesOf(right, {}, size);
    const rightWidth = widthOf(rightPieces);
    const room = BODY.right - BODY.left - rightWidth - 16;
    const [first = [], ...rest] = this.linesOf(left, room, size, {});
    const cut = rest.length > 0 ? this.piecesOf('…', {}, size) : [];
    this.draw([...first, ...cut], BODY.left, baseline, size, COLORS.muted);
    const x = BODY.right - rightWidth;
    this.draw(rightPieces, x, baseline, size, COLORS.muted);
  }

  private draw(
    pieces: Piece[],
    x: number,
    baseline: number,
    size: number,
    color: string = COLORS.text,
  ): void {
    this.doc.fontSize(size).fillColor(color);
    let at = x;
    for (const { text, font, width } of merged(pieces)) {
      this.doc
        .font(font)
        .text(text, at, baseline, { lineBreak: false, baseline: 'alphabetic' });
      at += width;
    }
  }

  private linesOf(
    content: string | Inline[],
    width: number,
    size: number,
    style: TextStyle,
  ): Piece[][] {
    const runs = typeof content === 'string' ? [{ text: content }] : content;
    const lines: Piece[][] = [];
    let line: Piece[] = [];
    let used = 0;
    // A word can have several pieces: "**ho**la" doesn't break in the middle.
    let word: Piece[] = [];
    const endLine = () => {
      lines.push(line);
      line = [];
      used = 0;
    };
    const endWord = () => {
      const wide = widthOf(word);
      if (used > 0 && used + wide > width) endLine();
      if (wide <= width) {
        line.push(...word);
        used += wide;
      } else {
        // Longer than a line (a link, "jajajaja…"): cut where it ends.
        for (const { text, font } of word) {
          for (const char of text) {
            const w = this.width(char, font, size);
            if (used + w > width) endLine();
            line.push({ text: char, font, width: w });
            used += w;
          }
        }
      }
      word = [];
    };
    for (const run of runs) {
      const text = run.text.normalize('NFC').replace(/\r\n?/g, '\n');
      for (const token of text.split(/([^\S\n]+|\n)/)) {
        if (token === '') continue;
        if (token === '\n') {
          endWord();
          endLine();
        } else if (/^\s/.test(token)) {
          endWord();
          const font = fontOf(run, style);
          const w = this.width(' ', font, size);
          // Never at the start of a line that was cut here.
          if (used > 0) line.push({ text: ' ', font, width: w });
          used += used > 0 ? w : 0;
        } else {
          word.push(...this.piecesOf(token, { ...style, ...run }, size));
        }
      }
    }
    endWord();
    endLine();
    return lines;
  }

  /** The text by fonts. What no font has says its code: nothing is lost. */
  private piecesOf(
    text: string,
    style: Pick<TextStyle, 'bold' | 'italic'>,
    size: number,
  ): Piece[] {
    const own = fontOf(style, style);
    const pieces: { text: string; font: FontName }[] = [];
    for (const char of text) {
      if (INVISIBLE.test(char)) continue;
      const font = ([own, 'emoji'] as const).find((f) => this.has(f, char));
      const shown = font
        ? char
        : `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
      const last = pieces.at(-1);
      if (last && last.font === (font ?? own)) last.text += shown;
      else pieces.push({ text: shown, font: font ?? own });
    }
    return pieces.map((p) => ({
      ...p,
      width: this.width(p.text, p.font, size),
    }));
  }

  private has(font: FontName, char: string): boolean {
    const key = `${font}:${char}`;
    let has = this.known.get(key);
    if (has === undefined) {
      this.doc.font(font);
      const { font: file } = (
        this.doc as unknown as { _font: { font: FontkitFont } }
      )._font;
      has = file.hasGlyphForCodePoint(char.codePointAt(0)!);
      this.known.set(key, has);
    }
    return has;
  }

  private width(text: string, font: FontName, size: number): number {
    return this.doc.font(font).fontSize(size).widthOfString(text);
  }
}

function fontOf(
  run: Pick<TextStyle, 'bold' | 'italic'>,
  style: Pick<TextStyle, 'bold' | 'italic'>,
): FontName {
  const bold = run.bold ?? style.bold;
  const italic = run.italic ?? style.italic;
  if (bold) return italic ? 'boldItalic' : 'bold';
  return italic ? 'italic' : 'regular';
}

const widthOf = (pieces: readonly Piece[]) =>
  pieces.reduce((sum, p) => sum + p.width, 0);

/** Neighbours of the same font together: a smaller file. */
function merged(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (last && last.font === piece.font) {
      last.text += piece.text;
      last.width += piece.width;
    } else out.push({ ...piece });
  }
  return out;
}
