/**
 * 私信会话（A1）纯函数：
 * 会话以 uid_low/uid_high 唯一标识（小的在前），避免 A→B 与 B→A 生成两条会话。
 */

export const cidPair = (a: number, b: number): { low: number; high: number } => (a <= b ? { low: a, high: b } : { low: b, high: a });

/** 从通知正文里剥掉服务端生成的包装 HTML，取纯文本（用于会话摘要） */
export function pmSummary(html: string, max = 60): string {
  const plain = String(html ?? '')
    .replace(/<div class="comment-info">[\s\S]*?<\/div>/g, '')
    .replace(/<br\s*\/?>/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  return [...plain].length > max ? [...plain].slice(0, max).join('') + '…' : plain;
}
