import { describe, expect, it } from 'vitest';
import { htmlImageUrls, imageFilesFrom } from '@freeidx/shared';

describe('imageFilesFrom', () => {
  const png = { name: 'shot.png', type: 'image/png', size: 1234 };

  it('reads image files even when text/html is present in source mode', () => {
    const dt = { types: ['text/html', 'Files'], files: [png] };
    expect(imageFilesFrom(dt)).toEqual([]);
    expect(imageFilesFrom(dt, true)).toEqual([png]);
  });

  it('falls back to items.getAsFile() and skips non-images', () => {
    const dt = {
      types: ['Files'],
      files: [],
      items: [
        { kind: 'string', type: 'text/plain', getAsFile: () => null },
        { kind: 'file', type: 'image/png', getAsFile: () => png },
      ],
    };
    expect(imageFilesFrom(dt, true)).toEqual([png]);
  });

  it('tolerates array-like DOMStringList and null inputs', () => {
    const dt = { types: { 0: 'Files', length: 1 }, files: [png] };
    expect(imageFilesFrom(dt, true)).toEqual([png]);
    expect(imageFilesFrom(null)).toEqual([]);
  });
});

describe('htmlImageUrls', () => {
  it('returns an empty list for empty or non-image HTML', () => {
    expect(htmlImageUrls('')).toEqual([]);
    expect(htmlImageUrls(null)).toEqual([]);
    expect(htmlImageUrls('<p>hello <a href="/x">world</a></p>')).toEqual([]);
  });

  it('extracts image URLs in order and deduplicates', () => {
    const html =
      '<p>a</p><img src="https://cdn.example.com/1.png"><span>x</span>' +
      '<img src="/u/2.webp"><img src="https://cdn.example.com/1.png">';
    expect(htmlImageUrls(html)).toEqual(['https://cdn.example.com/1.png', '/u/2.webp']);
  });

  it('decodes entities and upgrades protocol-relative URLs', () => {
    const html = '<img src="https://cdn.example.com/a?x=1&amp;y=2"><img src="//cdn.example.com/b.jpg">';
    expect(htmlImageUrls(html)).toEqual([
      'https://cdn.example.com/a?x=1&y=2',
      'https://cdn.example.com/b.jpg',
    ]);
  });

  it('supports single quotes and unquoted src', () => {
    expect(htmlImageUrls("<img src='/u/a.png'><img src=/u/b.gif>")).toEqual(['/u/a.png', '/u/b.gif']);
  });

  it('drops executable and inline data sources', () => {
    const html =
      '<img src="javascript:alert(1)"><img src="data:image/png;base64,AAAA">' +
      '<img src="blob:https://x/y"><img src="https://cdn.example.com/ok.png">';
    expect(htmlImageUrls(html)).toEqual(['https://cdn.example.com/ok.png']);
  });

  it('ignores img-like text and src on other tags', () => {
    expect(htmlImageUrls('&lt;img src="https://x/y.png"&gt;<video src="/v.mp4"></video>')).toEqual([]);
  });
});
