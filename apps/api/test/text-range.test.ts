import { describe, expect, it } from 'vitest';
import { replaceTextRange } from '@freeidx/shared';

describe('markdown source caret insertion', () => {
  it('inserts into an empty source and returns the caret after the snippet', () => {
    const r = replaceTextRange('', 0, 0, '![a](<https://cdn/x.png>)\n');
    expect(r.text).toBe('![a](<https://cdn/x.png>)\n');
    expect(r.cursor).toBe(r.text.length);
  });

  it('inserts at the caret without touching surrounding text', () => {
    const r = replaceTextRange('hello world', 6, 6, '![pic](<https://cdn/y.png>)\n');
    expect(r.text).toBe('hello ![pic](<https://cdn/y.png>)\nworld');
    expect(r.cursor).toBe(6 + '![pic](<https://cdn/y.png>)\n'.length);
  });

  it('replaces a selection when pasting over highlighted source', () => {
    const r = replaceTextRange('before old-text after', 7, 15, '![z](/u/z.png)');
    expect(r.text).toBe('before ![z](/u/z.png) after');
    expect(r.cursor).toBe(7 + '![z](/u/z.png)'.length);
  });

  it('clamps out-of-range and invalid offsets', () => {
    expect(replaceTextRange('abc', -5, 99, 'X')).toEqual({ text: 'X', cursor: 1 });
    expect(replaceTextRange('abc', Number.NaN, Number.NaN, 'X')).toEqual({ text: 'Xabc', cursor: 1 });
  });

  it('keeps multiple pasted images in order when applying successive insertions', () => {
    let text = 'A\nB';
    let cursor = 1;
    for (const src of ['/u/1.png', '/u/2.png']) {
      const snippet = `![img](${src})\n`;
      const r = replaceTextRange(text, cursor, cursor, snippet);
      text = r.text;
      cursor = r.cursor;
    }
    expect(text).toBe('A![img](/u/1.png)\n![img](/u/2.png)\n\nB');
    expect(cursor).toBe(text.indexOf('\n\nB') + 1);
  });
});
