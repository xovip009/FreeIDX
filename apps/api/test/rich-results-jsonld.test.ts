/** C1 FAQ/HowTo JSON-LD 输出回归：seo 插件 headContribution 按 PageMeta.entity 追加节点 */
import { describe, it, expect } from 'vitest';
import { newPageMeta } from '../src/modules/seo/core';
import { headContribution } from '../src/extensions/seo';
import { shellWebsiteJsonLd, type SiteSetting } from '@freeidx/shared';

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

describe('A1 DiscussionForumPosting 时间字段', () => {
  function posting(entity: Record<string, unknown>) {
    const meta = threadMeta(entity);
    headContribution(meta);
    return meta.jsonLd.find((x) => x['@type'] === 'DiscussionForumPosting') as Record<string, unknown>;
  }

  it('createDate→datePublished、modifiedDate→dateModified，严格区分', () => {
    const node = posting({ createDate: 1700000000, modifiedDate: 1700003600 });
    expect(node.datePublished).toBe('2023-11-14T22:13:20.000Z');
    expect(node.dateModified).toBe('2023-11-14T23:13:20.000Z');
  });

  it('老插件只传 lastDate 时 datePublished 兼容回退，dateModified 省略', () => {
    const node = posting({ lastDate: 1700000000 });
    expect(node.datePublished).toBe('2023-11-14T22:13:20.000Z');
    expect(node.dateModified).toBeUndefined();
  });

  it('时间字段缺省时不填假值', () => {
    const node = posting({});
    expect(node.datePublished).toBeUndefined();
    expect(node.dateModified).toBeUndefined();
  });
});

describe('A1 VideoObject JSON-LD 输出', () => {
  it('entity.video 的每个视频各输出一个 VideoObject，embedUrl 正确', () => {
    const meta = threadMeta({
      video: [
        { name: '教学', embedUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD' },
        { name: '演示', embedUrl: 'https://www.youtube.com/embed/abc123XYZ09' },
      ],
    });
    headContribution(meta);
    const nodes = meta.jsonLd.filter((x) => x['@type'] === 'VideoObject');
    expect(nodes).toHaveLength(2);
    expect(nodes[0]?.name).toBe('教学');
    expect(nodes[0]?.embedUrl).toBe('https://player.bilibili.com/player.html?bvid=BV1xx411c7mD');
    expect(nodes[1]?.embedUrl).toBe('https://www.youtube.com/embed/abc123XYZ09');
  });

  it('直链视频输出 contentUrl 且不含 embedUrl / 虚构字段', () => {
    const meta = threadMeta({ video: [{ name: '文件', contentUrl: 'https://cdn.example.com/a.mp4' }] });
    headContribution(meta);
    const node = meta.jsonLd.find((x) => x['@type'] === 'VideoObject') as Record<string, unknown>;
    expect(node.contentUrl).toBe('https://cdn.example.com/a.mp4');
    expect(node.embedUrl).toBeUndefined();
    expect(node.uploadDate).toBeUndefined();
    expect(node.thumbnailUrl).toBeUndefined();
  });

  it('无 video 字段时不输出 VideoObject（默认文章页不变）', () => {
    const meta = threadMeta({});
    headContribution(meta);
    expect(meta.jsonLd.some((x) => x['@type'] === 'VideoObject')).toBe(false);
  });
});

describe('B1 WebSite SearchAction JSON-LD 输出', () => {
  function indexMeta(canonical = 'https://example.com/') {
    return newPageMeta('index', canonical, SETTING);
  }

  it('首页 WebSite 节点带 SearchAction，target 指向站内搜索', () => {
    const meta = indexMeta('https://example.com/');
    headContribution(meta);
    const site = meta.jsonLd.find((x) => x['@type'] === 'WebSite') as Record<string, unknown>;
    expect(site).toBeDefined();
    const action = site.potentialAction as Record<string, unknown>;
    expect(action['@type']).toBe('SearchAction');
    expect(action.target).toBe('https://example.com/search?q={search_term_string}');
    expect(action['query-input']).toBe('required name=search_term_string');
  });

  it('canonical 无尾斜杠时 target 仍正确（不产生双斜杠）', () => {
    const meta = indexMeta('https://xskjidx.555118.xyz');
    headContribution(meta);
    const site = meta.jsonLd.find((x) => x['@type'] === 'WebSite') as Record<string, unknown>;
    const action = site.potentialAction as Record<string, unknown>;
    expect(action.target).toBe('https://xskjidx.555118.xyz/search?q={search_term_string}');
  });

  it('非首页不输出 SearchAction', () => {
    const meta = threadMeta({});
    headContribution(meta);
    const withAction = meta.jsonLd.filter(
      (x) => (x.potentialAction as Record<string, unknown> | undefined)?.['@type'] === 'SearchAction',
    );
    expect(withAction).toHaveLength(0);
  });
});

describe('B1 壳页 WebSite SearchAction（相对 target，不写死域名）', () => {
  it('壳页 WebSite 带 SearchAction 且 target 为相对路径', () => {
    const ld = shellWebsiteJsonLd({ title: 'FreeIDX', description: '论坛' }) as Record<string, unknown>;
    expect(ld['@type']).toBe('WebSite');
    expect(ld.name).toBe('FreeIDX');
    expect(ld.description).toBe('论坛');
    const action = ld.potentialAction as Record<string, unknown>;
    expect(action['@type']).toBe('SearchAction');
    expect(action.target).toBe('/search?q={search_term_string}');
    expect(action['query-input']).toBe('required name=search_term_string');
    expect(ld.url).toBeUndefined(); // 壳页服务深链，不写死 canonical
  });

  it('无描述时不输出空 description；无站点信息返回 null', () => {
    const ld = shellWebsiteJsonLd({ title: 'FreeIDX' }) as Record<string, unknown>;
    expect(ld.description).toBeUndefined();
    expect(shellWebsiteJsonLd(null)).toBeNull();
    expect(shellWebsiteJsonLd({ title: '' })).toBeNull();
  });

  it('确定性：同输入同输出', () => {
    expect(shellWebsiteJsonLd({ title: 'X' })).toEqual(shellWebsiteJsonLd({ title: 'X' }));
  });
});
