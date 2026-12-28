/**
 * Reads the text of an evolution: the Markdown the editor writes (bold,
 * italic and lists of one level). Same rules as `src/lib/markdown.ts` in
 * edin-front, which writes it: a format added there goes here too.
 */
export interface Inline {
  text: string;
  bold?: boolean;
  italic?: boolean;
}
export type Block =
  | { type: 'paragraph'; content: Inline[] }
  | { type: 'list'; ordered: boolean; items: Inline[][] };

export function parseMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  // Lines of the paragraph or list item being read.
  let lines: string[] = [];
  let inItem = false;
  const close = () => {
    const content = parseInline(lines.join('\n'));
    lines = [];
    if (content.length === 0) return;
    const last = blocks.at(-1);
    if (inItem && last?.type === 'list') last.items.push(content);
    else blocks.push({ type: 'paragraph', content });
  };

  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const bullet = /^- (.*)$/.exec(line);
    const item = bullet ?? /^\d{1,9}\. (.*)$/.exec(line);
    if (item) {
      close();
      const ordered = !bullet;
      const last = blocks.at(-1);
      if (last?.type !== 'list' || last.ordered !== ordered) {
        blocks.push({ type: 'list', ordered, items: [] });
      }
      inItem = true;
      lines = [item[1]!];
    } else if (line.trim() === '') {
      close();
      inItem = false;
    } else if (lines.length > 0 && (!inItem || /^\s/.test(line))) {
      lines.push(line.trimStart());
    } else {
      close();
      inItem = false;
      lines = [line.trimStart()];
    }
  }
  close();
  return blocks.filter((b) => b.type === 'paragraph' || b.items.length > 0);
}

function parseInline(source: string): Inline[] {
  const content: Inline[] = [];
  let bold = false;
  let italic = false;
  let text = '';
  const push = () => {
    if (text) {
      content.push({
        text,
        ...(bold ? { bold } : {}),
        ...(italic ? { italic } : {}),
      });
    }
    text = '';
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    const next = source[i + 1];
    if (char === '\\' && next && /[!-/:-@[-`{-~\n]/.test(next)) {
      text += next;
      i++;
    } else if (char === '*' && next === '*') {
      push();
      bold = !bold;
      i++;
    } else if (char === '_') {
      push();
      italic = !italic;
    } else {
      text += char;
    }
  }
  push();
  return content;
}
