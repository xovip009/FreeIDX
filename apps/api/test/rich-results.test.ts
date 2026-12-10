/** C1 FAQ/HowTo 结构化数据提取：纯函数回归 */
import { describe, it, expect } from 'vitest';
import { extractRichResults } from '@freeidx/shared';

describe('C1 extractRichResults 富媒体识别', () => {
  it('识别 2 组以上问答为 FAQ（中英文问号）', () => {
    const html =
      '<h3>如何安装？</h3><p>下载后直接安装。</p>' +
      '<h3>Why it fails?</h3><p>Check the log.</p>';
    const r = extractRichResults(html);
    expect(r.faq).toHaveLength(2);
    expect(r.faq[0]).toEqual({ name: '如何安装？', text: '下载后直接安装。' });
    expect(r.faq[1]?.name).toBe('Why it fails?');
    expect(r.howTo).toEqual([]);
  });

  it('识别 2 步以上序号标题为 HowTo', () => {
    const html =
      '<h3>步骤一：下载</h3><p>打开官网。</p>' +
      '<h3>第2步 安装</h3><p>运行安装程序。</p>' +
      '<h3>Step 3 完成</h3><p>重启生效。</p>';
    const r = extractRichResults(html);
    expect(r.howTo).toHaveLength(3);
    expect(r.howTo[0]?.name).toBe('步骤一：下载');
    expect(r.howTo[2]?.text).toBe('重启生效。');
    expect(r.faq).toEqual([]);
  });

  it('普通标题不误判：无问号非序号 → 空结果', () => {
    const html = '<h3>背景介绍</h3><p>这是一段正文。</p><h2>总结</h2><p>完。</p>';
    const r = extractRichResults(html);
    expect(r.faq).toEqual([]);
    expect(r.howTo).toEqual([]);
  });

  it('单条问答/单步不输出（宁缺毋滥）', () => {
    const one = '<h3>只有一个问题？</h3><p>答案。</p>';
    expect(extractRichResults(one).faq).toEqual([]);
    const step = '<h3>步骤一：仅此一步</h3><p>做一次。</p>';
    expect(extractRichResults(step).howTo).toEqual([]);
  });

  it('实体解码与标签去除正确', () => {
    const html =
      '<h3>什么是 &amp; 用法？</h3><p>见 &lt;code&gt; 示例。</p>' +
      '<h3>什么是安全？</h3><p>避免 &quot;风险&quot;。</p>';
    const r = extractRichResults(html);
    expect(r.faq[0]?.name).toBe('什么是 & 用法？');
    expect(r.faq[0]?.text).toBe('见 <code> 示例。');
    expect(r.faq[1]?.text).toBe('避免 "风险"。');
  });

  it('空值/无匹配不抛错', () => {
    expect(extractRichResults('')).toEqual({ faq: [], howTo: [] });
    expect(extractRichResults(null as unknown as string)).toEqual({ faq: [], howTo: [] });
  });
});
