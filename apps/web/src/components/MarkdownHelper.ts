/**
 * Composer markdown helpers.
 *
 * The conversion itself lives in @freeidx/shared so the browser bundle and the
 * Node test suite run byte-identical code. Keeping the re-export here preserves
 * every existing import site in the web app.
 */
import { useRef } from 'react';
export { htmlToMarkdown, markdownToHtml } from '@freeidx/shared';

/** Detect pasted Markdown (headings, emphasis, tables, images, lists). */
export function looksLikeMarkdown(text: string): boolean {
  return /^(\s*(#|[*_~`]|\|)|!\s*\[|\d+\.\s|-\s|\*\s)/m.test(text);
}

export function useMarkdown() {
  const mdRef = useRef(false);
  const toggleMarkdown = () => {
    mdRef.current = !mdRef.current;
  };
  return { mdRef, toggleMarkdown };
}
