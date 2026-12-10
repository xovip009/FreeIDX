/** Replace a textarea range and report the caret position after insertion. */
export interface TextRangeResult {
  text: string;
  cursor: number;
}

/**
 * Clamp and replace [start, end) with `replacement`.
 * Used when pasting/dropping images into the Markdown source editor: uploads
 * are async, so the insertion point is recorded at event time and applied to
 * whatever text is current when the upload finishes.
 */
export function replaceTextRange(text: string, start: number, end: number, replacement: string): TextRangeResult {
  const s = Math.max(0, Math.min(Number.isFinite(start) ? start : 0, text.length));
  const e = Math.max(s, Math.min(Number.isFinite(end) ? end : s, text.length));
  return {
    text: `${text.slice(0, s)}${replacement}${text.slice(e)}`,
    cursor: s + replacement.length,
  };
}
