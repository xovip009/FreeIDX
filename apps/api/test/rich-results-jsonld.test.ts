/** C1 FAQ/HowTo JSON-LD 输出回归：seo 插件 headContribution 按 PageMeta.entity 追加节点 */
import { describe, it, expect } from 'vitest';
import { newPageMeta } from '../src/modules/seo/core';
import { headContribution } from '../src/extensions/seo';
import type { SiteSetting } from '@freeidx/shared';

const SETTING = { lang: 'zh-cn', sitename: 'FreeIDX' } as SiteSetting;

function threadMeta(entity: Record<string, unknown>) {
  return newPageMeta('thread', 'https://example.com/thread/8', SETTING, { tid: 8, seoTitle: '测试主题', ...entity });
}

describe('C1 FAQ/HowTo JSON-LD 输出', () => {
  it('entity 带 faq≥2 时输出 FAQPage，Question/acceptedAnswer 结构正确', () => {
    const meta = threadMeta({
      faq: [
        { name: '如何安装？', text: '下载安装。' },
        { name: '是否收费？', text: '免费。' },
      ],
    });
    headContribution(meta);
    const faq = meta.jsonLd.find((x) => x['@type'] === 'FAQPage');
    expect(faq).toBeDefined();
    const main = faq?.mainEntity as Array<Record<string, unknown>>;
    expect(main).toHaveLength(2);
    expect(main[0]?.['@type']).toBe('Question');
    expect((main[0]?.acceptedAnswer as Record<string, unknown>)?.['@type']).toBe('Answer');
  });

  it('entity 带 howTo≥2 时输出 HowTo，step 带 position', () => {
    const meta = threadMeta({
      howTo: [
        { name: '步骤一', text: '下载' },
        { name: '步骤二', text: '安装' },
      ],
    });
    headContribution(meta);
    const ht = meta.jsonLd.find((x) => x['@type'] === 'HowTo');
    expect(ht).toBeDefined();
    const steps = ht?.step as Array<Record<string, unknown>>;
    expect(steps).toHaveLength(2);
    expect(steps[0]?.position).toBe(1);
    expect(steps[1]?.position).toBe(2);
  });

  it('无 entity 富媒体字段时，不输出 FAQPage/HowTo（默认文章页不变）', () => {
    const meta = threadMeta({});
    headContribution(meta);
    expect(meta.jsonLd.some((x) => x['@type'] === 'FAQPage')).toBe(false);
    expect(meta.jsonLd.some((x) => x['@type'] === 'HowTo')).toBe(false);
    expect(meta.jsonLd.some((x) => x['@type'] === 'DiscussionForumPosting')).toBe(true);
  });

  it('单条候选不输出（与纯函数阈值一致）', () => {
    const meta = threadMeta({ faq: [{ name: '一个问题？', text: '答' }] });
    headContribution(meta);
    expect(meta.jsonLd.some((x) => x['@type'] === 'FAQPage')).toBe(false);
  });
});
