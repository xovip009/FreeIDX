import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, markdownToHtml } from '@freeidx/shared';
import { xnHtmlSafe } from '../src/core/sanitize';

/** Rich-text HTML as TipTap / the server renderer produce it. */
const RICH_HTML = [
  '<p>开场 <strong>粗体</strong> 与 <a href="https://example.com/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">链接</a></p>',
  '<p><img src="/upload/2026/pic-1.webp" alt="封面" loading="lazy" decoding="async"></p>',
  '<ul><li>第一项</li><li>第二项</li></ul>',
  '<blockquote><p>引用内容</p></blockquote>',
  '<pre><code class="language-ts">const a = 1;\nconst b = 2;</code></pre>',
  '<table><thead><tr><th>列一</th><th>列二</th></tr></thead><tbody><tr><td>甲</td><td>乙</td></tr></tbody></table>',
].join('');

describe('composer markdown round trip', () => {
  it('keeps image URLs when entering source mode', () => {
    const md = htmlToMarkdown(RICH_HTML);
    expect(md).toContain('![封面](/upload/2026/pic-1.webp)');
    expect(md).toContain('[链接](https://example.com/a?x=1&y=2)');
    expect(md).toContain('**粗体**');
    expect(md).toContain('- 第一项');
    expect(md).toContain('> 引用内容');
    expect(md).toContain('```ts');

    const html = markdownToHtml(md);
    expect(html).toContain('/upload/2026/pic-1.webp');
    expect(html).toContain('alt="封面"');
    expect(html).toContain('href="https://example.com/a?x=1&amp;y=2"');
    expect(html).toContain('<strong>粗体</strong>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<pre><code class="language-ts">');
    expect(html).toContain('<table>');
  });

  it('survives repeated rich/source toggles without dropping the image', () => {
    let html = RICH_HTML;
    for (let round = 0; round < 4; round++) {
      const md = htmlToMarkdown(html);
      expect(md).toContain('![封面](/upload/2026/pic-1.webp)');
      html = markdownToHtml(md);
      expect(html).toContain('<img src="/upload/2026/pic-1.webp"');
    }
  });

  it('preserves an existing article body with several images in order', () => {
    const body = '<p>前文</p><p><img src="/r2/a.webp" alt="A"></p><p><img src="/r2/b.webp" alt="B"></p><p>后文</p>';
    const md = htmlToMarkdown(body);
    expect(md).toContain('![A](/r2/a.webp)');
    expect(md).toContain('![B](/r2/b.webp)');
    expect(md.indexOf('/r2/a.webp')).toBeLessThan(md.indexOf('/r2/b.webp'));
    const back = markdownToHtml(md);
    expect(back.match(/<img /g)).toHaveLength(2);
  });

  it('unwraps a TipTap video atom instead of losing the player', () => {
    const html = '<div class="video-embed-wrap"><iframe class="video-embed" src="https://www.youtube.com/embed/abc12345" width="640" height="360" frameborder="0"></iframe></div>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('https://www.youtube.com/embed/abc12345');
    const back = markdownToHtml(md);
    expect(back).toContain('<iframe');
    expect(back).toContain('src="https://www.youtube.com/embed/abc12345"');
  });

  it('accepts image destinations with spaces or parentheses', () => {
    expect(markdownToHtml('![shot](<https://cdn.example.com/a b.png>)'))
      .toContain('src="https://cdn.example.com/a b.png"');
    const encoded = markdownToHtml('![shot](https://cdn.example.com/a%20b(pic).png)');
    expect(encoded).toContain('src="https://cdn.example.com/a%20b(pic).png"');
    expect(htmlToMarkdown('<img src="https://cdn.example.com/a%20b(pic).png" alt="shot">'))
      .toContain('![shot](https://cdn.example.com/a%20b%28pic%29.png)');
  });

  it('unescapes literal punctuation and keeps inline code literal', () => {
    const md = htmlToMarkdown('<p>价格 a*b_c 与 <code>x*y</code></p>');
    expect(md).toContain('a\\*b\\_c');
    expect(md).toContain('`x*y`');
    expect(markdownToHtml(md)).toBe('<p>价格 a*b_c 与 <code>x*y</code></p>');
  });

  it('keeps the paid-content marker as plain text', () => {
    const md = htmlToMarkdown('<p>[ttPay]付费正文[/ttPay]</p>');
    expect(md).toBe('[ttPay]付费正文[/ttPay]');
    expect(markdownToHtml(md)).toBe('<p>[ttPay]付费正文[/ttPay]</p>');
  });

  it('never passes a non-whitelisted embed through verbatim', () => {
    expect(htmlToMarkdown('<iframe src="https://evil.example/x" onload="alert(1)"></iframe>')).toBe('');
    expect(markdownToHtml('<iframe src="https://evil.example/x"></iframe>')).not.toContain('<iframe');
  });

  it('rejects executable URL schemes in links and images even after entity unescaping', () => {
    for (const md of [
      '[点我](javascript:alert(1))',
      '[点我](&lt;javascript:alert(1)&gt;)',
      '![图](data:text/html;base64,PHNjcmlwdD4=)',
      '![图](&lt;vbscript:msgbox(1)&gt;)',
    ]) {
      const html = markdownToHtml(md);
      expect(html).not.toMatch(/(?:href|src)="(?:javascript|data|vbscript):/i);
    }
  });

  // 真实文章（tid=37/36 等）正文含转义的 &lt;strong&gt;。进入源码模式会把它
  // 原样保留，退出时不得二次转义成 &amp;lt;——否则页面直接显示实体字面量。
  it('does not double-escape HTML entities already present in a real article', () => {
    const html = '<p>国产开发者做的 &lt;strong&gt;Win顺&lt;/strong&gt;给出的答案。<img src="/api/attachments/159/preview" alt="Win顺主图" loading="eager" /></p>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('&lt;strong&gt;Win顺&lt;/strong&gt;');
    const back = markdownToHtml(md);
    expect(back).toContain('&lt;strong&gt;Win顺&lt;/strong&gt;');
    expect(back).not.toContain('&amp;lt;');
    expect(back).toContain('<img src="/api/attachments/159/preview"');
  });

  // 一个 <ul> 的两个 <li> 切换后必须仍是单个 <ul>；此前每个 li 被当成独立块，
  // 块间空行让 markdownToHtml 误判为列表结束，把一条列表拆成两个 <ul>。
  it('keeps one list as a single list across a source-mode toggle', () => {
    const html = '<h2>它是什么</h2><ul><li>第一项</li><li>第二项</li><li>第三项</li></ul>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('- 第一项\n- 第二项\n- 第三项');
    expect(md).not.toMatch(/- 第一项\n\s*\n- 第二项/);
    const back = markdownToHtml(md);
    expect(back.match(/<ul>/g)).toHaveLength(1);
    expect(back.match(/<li>/g)).toHaveLength(3);
  });

  it('round-trips a real daily-digest article without corrupting its structure', () => {
    const body = [
      '<blockquote>潇洒科技 · GitHub 热门中文开源软件日报 · 2026-12-06</blockquote>',
      '<p>找文件这件事，很多人还在资源管理器里一层层翻文件夹。国产开发者做的 &lt;strong&gt;Win顺&lt;/strong&gt;，连按两下 Ctrl。</p>',
      '<p><img src="/api/attachments/159/preview" alt="Win顺主图" loading="eager" decoding="async"></p>',
      '<h2>它是什么</h2>',
      '<ul><li>第一项</li><li>第二项</li></ul>',
    ].join('');
    for (let round = 0; round < 3; round++) {
      const md = htmlToMarkdown(body);
      const back = markdownToHtml(md);
      expect(back).toContain('&lt;strong&gt;Win顺&lt;/strong&gt;');
      expect(back).not.toContain('&amp;lt;');
      expect(back).toContain('<blockquote>');
      expect(back).toContain('<img src="/api/attachments/159/preview"');
      expect(back.match(/<ul>/g)).toHaveLength(1);
      expect(back.match(/<li>/g)).toHaveLength(2);
      expect(back).toContain('<h2>它是什么</h2>');
    }
  });

  it('stays stable across 5 toggles with every node type mixed together', () => {
    const body = [
      '<h1>标题</h1>',
      '<p>开头 <strong>粗</strong> <em>斜</em> <s>删</s> <a href="https://x.test/a?b=1&amp;c=2">链接</a></p>',
      '<blockquote><p>引用 &lt;strong&gt;实体&lt;/strong&gt;</p></blockquote>',
      '<ul><li>甲</li><li>乙</li></ul>',
      '<ol><li>一</li><li>二</li></ol>',
      '<pre><code class="language-ts">const a = 1 &lt; 2;</code></pre>',
      '<table><thead><tr><th>列一</th><th>列二</th></tr></thead><tbody><tr><td>A</td><td>B</td></tr></tbody></table>',
      '<p><img src="/r2/x.webp" alt="图"></p>',
    ].join('');
    let html = body;
    for (let i = 0; i < 5; i++) {
      const md = htmlToMarkdown(html);
      html = markdownToHtml(md);
      expect(html).toContain('<strong>粗</strong>');
      expect(html).toContain('<em>斜</em>');
      expect(html).toContain('<a href="https://x.test/a?b=1&amp;c=2"');
      expect(html).toContain('&lt;strong&gt;实体&lt;/strong&gt;');
      expect(html).not.toContain('&amp;lt;');
      expect(html.match(/<ul>/g)).toHaveLength(1);
      expect(html.match(/<ol>/g)).toHaveLength(1);
      expect(html).toContain('<pre><code class="language-ts">');
      expect(html).toContain('<table>');
      expect(html).toContain('<img src="/r2/x.webp"');
    }
  });

  it('keeps raw HTML the user typed in source mode instead of escaping it', () => {
    const md = [
      '<p>推荐 <strong>Tools3000</strong>，见 <a href="https://github.com/x/y">仓库</a></p>',
      '<p><img src="https://imgbed.example/a.jpg" alt="主图" width="100%" data-image-align="center"></p>',
      '<div>自定义区块</div>',
    ].join('\n');
    const html = markdownToHtml(md);
    expect(html).toContain('<strong>Tools3000</strong>');
    expect(html).not.toContain('&lt;strong&gt;');
    expect(html).toContain('<a href="https://github.com/x/y">仓库</a>');
    expect(html).toContain('<img src="https://imgbed.example/a.jpg" alt="主图"');
    expect(html).toContain('data-image-align="center"');
    expect(html).toContain('<div>自定义区块</div>');
  });

  it('never turns literal entities back into live markup', () => {
    const html = markdownToHtml('字面 &lt;strong&gt;文本&lt;/strong&gt; 与 &lt;img src="x"&gt;');
    expect(html).toContain('&lt;strong&gt;文本&lt;/strong&gt;');
    expect(html).toContain('&lt;img src="x"&gt;');
    expect(html).not.toContain('<strong>文本');
  });

  it('strips unsafe raw HTML tags, attributes and URL schemes', () => {
    const html = markdownToHtml([
      '<script>alert(1)</script>',
      '<a href="javascript:alert(1)" onclick="alert(2)" style="color:red">危险</a>',
      '<img src="data:text/html;base64,xxx" onerror="alert(3)">',
      '<iframe src="https://evil.example/x"></iframe>',
    ].join('\n'));
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('style=');
    expect(html).toContain('<a>危险</a>');
  });

  it('keeps inline code literal even when it contains HTML-looking text', () => {
    const html = markdownToHtml('用 `<strong>` 标签包裹文本');
    expect(html).toContain('<code>&lt;strong&gt;</code>');
    expect(html).not.toContain('<strong>标签包裹');
  });

  it('survives the server sanitizer with styles intact (source -> submit -> store)', () => {
    const src = [
      '<p>国产开发者做的 <strong>Tools3000</strong>，项目已获 <strong>781 Star</strong></p>',
      '<p><img src="https://imgbed.example/a.jpg" alt="主图" width="100%"></p>',
      '<h2>核心功能</h2>',
      '<ul><li><strong>秒搜</strong>：Rust SIMD</li><li>离线 OCR</li></ul>',
    ].join('\n');
    const stored = xnHtmlSafe(markdownToHtml(src));
    expect(stored).toContain('<strong>Tools3000</strong>');
    expect(stored).toContain('<strong>781 Star</strong>');
    expect(stored).toContain('<img src="https://imgbed.example/a.jpg"');
    expect(stored).toContain('<h2>核心功能</h2>');
    expect(stored).toContain('<ul>');
    expect(stored).not.toContain('&lt;strong&gt;');
    expect(stored).not.toContain('&lt;img');
  });
});
