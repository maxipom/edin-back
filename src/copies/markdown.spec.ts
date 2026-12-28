import { parseMarkdown } from './markdown.js';

describe('parseMarkdown', () => {
  it('reads paragraphs, bold and italic', () => {
    expect(parseMarkdown('Vino **sola** y _tranquila_.\n\nOtro')).toEqual([
      {
        type: 'paragraph',
        content: [
          { text: 'Vino ' },
          { text: 'sola', bold: true },
          { text: ' y ' },
          { text: 'tranquila', italic: true },
          { text: '.' },
        ],
      },
      { type: 'paragraph', content: [{ text: 'Otro' }] },
    ]);
  });

  it('reads both kinds of list', () => {
    expect(parseMarkdown('- a\n- b\n\n1. c')).toEqual([
      {
        type: 'list',
        ordered: false,
        items: [[{ text: 'a' }], [{ text: 'b' }]],
      },
      { type: 'list', ordered: true, items: [[{ text: 'c' }]] },
    ]);
  });

  it('keeps what was typed as it is, and HTML as text', () => {
    expect(parseMarkdown('2 \\* 3 \\_ <b>x</b>')).toEqual([
      { type: 'paragraph', content: [{ text: '2 * 3 _ <b>x</b>' }] },
    ]);
  });
});
