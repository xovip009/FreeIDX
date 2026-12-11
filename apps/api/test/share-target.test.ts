/** Web Share Target 预填草稿纯函数（packages/shared/src/share-target.ts） */
import { describe, it, expect } from 'vitest';
import { sharedComposeDraft } from '@freeidx/shared';

describe('sharedComposeDraft（PWA 分享预填）', () => {
  it('title/text/url 全给：生成标题 + 转义正文 + 安全链接', () => {
    const d = sharedComposeDraft('分享标题', '第一行<脚本>\n第二行 & "引号"', 'https://example.com/a?b=1&c=2');
    expect(d).not.toBeNull();
    expect(d!.title).toBe('分享标题');
    expect(d!.html).toContain('第一行&lt;脚本&gt;<br>第二行 &amp; &quot;引号&quot;');
    expect(d!.html).toContain('href="https://example.com/a?b=1&amp;c=2"');
    expect(d!.html).toContain('rel="noopener noreferrer"');
  });

  it('仅标题：正文空但草稿非空', () => {
    const d = sharedComposeDraft('只有标题', null, null);
    expect(d?.title).toBe('只有标题');
    expect(d?.html).toBe('');
  });

  it('仅 URL：生成单个链接段落', () => {
    const d = sharedComposeDraft(null, null, 'https://example.com');
    expect(d?.html).toContain('https://example.com');
  });

  it('javascript:/data: 伪协议 URL 被丢弃，不进 href', () => {
    expect(sharedComposeDraft(null, null, 'javascript:alert(1)')).toBeNull();
    expect(sharedComposeDraft('t', null, 'data:text/html,x')?.html).toBe('');
  });

  it('全空返回 null（回退普通草稿恢复）', () => {
    expect(sharedComposeDraft(null, null, null)).toBeNull();
    expect(sharedComposeDraft('   ', '  ', '   ')).toBeNull();
  });

  it('长度上限：标题 200 / 正文 5000', () => {
    const d = sharedComposeDraft('标'.repeat(300), '文'.repeat(6000), null);
    expect(d!.title).toHaveLength(200);
    expect(d!.html.replace(/<[^>]*>/g, '')).toHaveLength(5000);
  });
});
