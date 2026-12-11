/**
 * T1-9 seo 插件一期（分发侧）+ SEO 核心保底测试：
 *  - .htm 301 映射（纯函数 + 经 Worker 分发）
 *  - robots.txt 装配引擎（基线 + 插件片段 + {SITE_URL} 占位）
 *  - sitemap.xml（契约 ③）
 *  - 爬虫预渲染（R2 → 模板串兜底；人类 UA 不受影响；分页 noindex）
 *  - 停用 seo 插件后核心保底仍可收录（§16.4 验收）
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { l0Clear } from '../src/core/cache';
import { assembleRobots, CORE_ROBOTS_BASE, newPageMeta } from '../src/modules/seo/core';
import { mapLegacyPath } from '../src/extensions/seo';
import { classifyUserAgent, matchRegisteredPath } from '../src/core/crawler';
import { fakeAssets, fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import type { RobotsContribution, SiteSetting } from '@freeidx/shared';

const BOT = { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' };
const HUMAN = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' };

const SETTING = JSON.stringify({
  runlevel: 5, sitename: 'FreeIDX', brief: 'b', url: 'http://localhost', kw: '', desc: '',
  user_create_on: 1, user_create_email_on: 0, user_resetpw_on: 1,
  forum_orderby: 0, update_views_on: 1, upload_max_size: 1048576, lang: 'zh-cn',
});
const GUEST_GROUP = {
  gid: 0, name: '游客组', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 0, allowpost: 1, allowattach: 0, allowdown: 1,
  allowtop: 0, allowupdate: 0, allowdelete: 0, allowmove: 0, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 0,
};
const FORUM_OPEN = {
  fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0,
  brief: '介绍', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '',
};

function rules(extState?: Record<string, unknown>): SqlRule[] {
  return [
    {
      test: /FROM bbs_kv/,
      first: (params: readonly unknown[]) =>
        params[0] === 'extensions' ? (extState ? { v: JSON.stringify(extState) } : null) : { v: SETTING },
    },
    { test: /FROM bbs_group/, rows: [GUEST_GROUP] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_OPEN] },
    { test: /FROM bbs_forum WHERE fid/, first: FORUM_OPEN },
    { test: /bbs_forum_access/, rows: [] },
    { test: /message_fmt FROM bbs_post/, first: { message_fmt: '<p>首贴内容</p>' } },
    { test: /SELECT subject,username FROM bbs_thread WHERE tid = \? AND ok = 1/, first: { subject: '标题 <OG> & 分享', username: 'admin' } },
    { test: /FROM bbs_thread WHERE tid = \?/, first: { subject: '你好世界', username: 'admin', create_date: 1700000001, posts: 1, ok: 1 } },
    { test: /SELECT COUNT\(\*\) AS cnt FROM bbs_thread WHERE ok = 1/, first: { cnt: 1 } },
    // threads 分片规则必须前置：下方通用 LIMIT 1000 规则是子串匹配，会抢走带 OFFSET 的分片 SQL
    { test: /SELECT tid,last_date FROM bbs_thread WHERE ok = 1 ORDER BY last_date DESC LIMIT 1000 OFFSET/, rows: [{ tid: 2, last_date: 1700000002 }] },
    { test: /FROM bbs_thread WHERE ok = 1 ORDER BY last_date DESC LIMIT 1000/, rows: [{ tid: 2, last_date: 1700000002, tags: '新闻,攻略' }] },
    { test: /FROM bbs_collection WHERE enabled = 1/, rows: [{ slug: 'starter-guide' }] },
    { test: /FROM bbs_collection WHERE slug = \?/, first: { name: '新手指南', intro: '从零开始', tids: '[2]' } },
    { test: /instr\(.*tags.*\) > 0/, rows: [{ tid: 2, subject: '你好世界' }] },
    { test: /FROM bbs_thread t LEFT JOIN bbs_user u/, rows: [{ tid: 2, subject: '你好 <b>世界</b> & 朋友', summary: '<p>摘要<b>粗</b></p>', last_date: 1700000002, author: 'admin' }] },
    { test: /FROM bbs_thread WHERE ok = 1 ORDER BY last_date DESC LIMIT 50/, rows: [{ tid: 2, subject: '你好世界' }] },
    { test: /FROM bbs_thread WHERE ok = 1 AND tid IN/, rows: [{ tid: 2, subject: '你好世界' }] },
    { test: /FROM bbs_thread WHERE fid = \?/, rows: [{ tid: 2, subject: '你好世界' }] },
    { test: /FROM bbs_thread WHERE uid = \?/, rows: [{ tid: 2, subject: '你好世界' }] },
    { test: /FROM bbs_user WHERE uid = \?/, first: { username: 'admin' } },
    { test: /bbs_cache/, first: null },
  ];
}

function envFor(extState?: Record<string, unknown>, files: Record<string, string> = {}) {
  const fake = fakeD1Sql(rules(extState));
  return {
    env: {
      DB: fake.db,
      CACHE: fakeKv(),
      FILES: { get: async (k: string) => (files[k] ? { text: async () => files[k]! } : null) },
      ASSETS: fakeAssets(),
      SITE_URL: 'http://localhost',
    },
    calls: fake.calls,
  };
}

beforeEach(() => l0Clear());

describe('mapLegacyPath（遗留 .htm dash-positional → 新路由）', () => {
  it('已知页名按参数位映射', () => {
    expect(mapLegacyPath('/thread-1.htm')).toBe('/thread/1');
    expect(mapLegacyPath('/thread-1-2.htm')).toBe('/thread/1/p/2');
    expect(mapLegacyPath('/thread-1-2-关键词.htm')).toBe('/thread/1/p/2');
    expect(mapLegacyPath('/forum-3.htm')).toBe('/forum/3');
    expect(mapLegacyPath('/forum-3-2.htm')).toBe('/forum/3?page=2');
    expect(mapLegacyPath('/index.htm')).toBe('/');
    expect(mapLegacyPath('/index-2.htm')).toBe('/page/2');
    expect(mapLegacyPath('/user-5.htm')).toBe('/user/5');
    expect(mapLegacyPath('/user-5-1.htm')).toBe('/user/5');
  });
  it('未知页名/非法参数回落首页（杜绝开放重定向）', () => {
    expect(mapLegacyPath('/post-1.htm')).toBe('/');
    expect(mapLegacyPath('/https://evil.example/x.htm')).toBe('/');
    expect(mapLegacyPath('/thread-abc.htm')).toBe('/');
    expect(mapLegacyPath('/thread-.htm')).toBe('/');
  });
});

describe('robots 装配引擎（核心）', () => {
  it('order 排序 + 逐行去重', () => {
    const contribs: RobotsContribution[] = [
      { order: 20, lines: ['Sitemap: x', 'Disallow: /api/'] },
      { order: 10, lines: ['Disallow: /special/'] },
    ];
    const out = assembleRobots(['User-agent: *', 'Disallow: /api/'], contribs);
    // 核心基线在前，插件片段按 order 升序追加；重复行丢弃
    expect(out.split('\n')).toEqual([
      'User-agent: *',
      'Disallow: /api/',
      'Disallow: /special/',
      'Sitemap: x',
      '',
    ]);
  });

  it('核心基线规则保留（含 serach-* 历史拼写）', () => {
    expect(CORE_ROBOTS_BASE).toEqual(['User-agent: *', 'Disallow: /admin', 'Disallow: /user-*', 'Disallow: /serach-*', 'Disallow: /api/stats/', 'Disallow: /api/admin/']);
  });
});

describe('robots.txt 端点', () => {
  it('seo 出厂启用：基线 + /api + Sitemap（{SITE_URL} 请求期替换）', async () => {
    const { env } = envFor();
    const res = await app.request('/robots.txt', {}, env as never);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('Disallow: /serach-*');
    expect(text).toContain('Disallow: /api/');
    expect(text).toContain('Sitemap: http://localhost/sitemap.xml');
    expect(text).not.toContain('{SITE_URL}');
  });

  it('停用 seo：核心保底仍在（基线规则 + /api，无 Sitemap 行）', async () => {
    const { env } = envFor({ seo: { installed: 1, enable: 0 } });
    const res = await app.request('/robots.txt', {}, env as never);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain('Disallow: /admin');
    expect(text).toContain('Disallow: /api/');
    expect(text).not.toContain('Sitemap:');
  });
});

describe('sitemap 分片（契约 ③ registerRoute）', () => {
  it('sitemap.xml 是 sitemapindex：列静态片 + 主题分片（1 帖 = 1 片）', async () => {
    const { env } = envFor();
    const res = await app.request('/sitemap.xml', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/xml');
    const xml = await res.text();
    expect(xml).toContain('<sitemapindex');
    expect(xml).toContain('<loc>http://localhost/sitemap-core.xml</loc>');
    expect(xml).toContain('<loc>http://localhost/sitemap-threads-1.xml</loc>');
    expect(xml).not.toContain('<urlset');
  });

  it('sitemap-core.xml：首页/可见版块/合集/热门标签', async () => {
    const { env } = envFor();
    const res = await app.request('/sitemap-core.xml', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('<urlset');
    expect(xml).toContain('<loc>http://localhost/</loc>');
    expect(xml).toContain('<loc>http://localhost/forum/1</loc>');
    expect(xml).toContain('<loc>http://localhost/collections/starter-guide</loc>');
    expect(xml).toContain('<loc>http://localhost/tags/%E6%96%B0%E9%97%BB</loc>');
    expect(xml).not.toContain('/thread/'); // 主题只在 threads 分片
  });

  it('sitemap-threads-1.xml：主题清单带 lastmod', async () => {
    const { env } = envFor();
    const res = await app.request('/sitemap-threads-1.xml', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('<urlset');
    expect(xml).toContain('<loc>http://localhost/thread/2</loc>');
    expect(xml).toContain('<lastmod>2023-11-14</lastmod>');
  });

  it('主题分片越界（page=0 / 非数字）返回 404', async () => {
    const { env } = envFor();
    expect((await app.request('/sitemap-threads-0.xml', { headers: HUMAN }, env as never)).status).toBe(404);
    expect((await app.request('/sitemap-threads-abc.xml', { headers: HUMAN }, env as never)).status).toBe(404);
  });

  it('停用 seo 后 404（属插件职责，核心不代发 sitemap）', async () => {
    const { env } = envFor({ seo: { installed: 1, enable: 0 } });
    const res = await app.request('/sitemap.xml', { headers: HUMAN }, env as never);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(-4);
  });
});

describe('feed.xml（A1 RSS 订阅源）', () => {
  it('启用：输出 RSS 2.0，主题标题/摘要去标签并转义', async () => {
    const { env } = envFor();
    const res = await app.request('/feed.xml', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/rss+xml');
    const xml = await res.text();
    expect(xml).toContain('<rss version="2.0">');
    expect(xml).toContain('<title>你好 世界 &amp; 朋友</title>'); // 标题标签被剥离 + XML 转义
    expect(xml).toContain('<description>摘要粗</description>'); // 摘要 HTML 去标签
    expect(xml).toContain('<link>http://localhost/thread/2</link>');
    expect(xml).toContain('<author>admin</author>');
  });

  it('停用 seo 后 404（随插件启停）', async () => {
    const { env } = envFor({ seo: { installed: 1, enable: 0 } });
    const res = await app.request('/feed.xml', { headers: HUMAN }, env as never);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(-4);
  });
});

describe('og/*.svg（A2 动态 OG 分享图）', () => {
  it('返回 SVG 且标题 XML 转义、含作者', async () => {
    const { env } = envFor();
    const res = await app.request('/og/2.svg', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/svg+xml');
    const svg = await res.text();
    expect(svg).toContain('<svg');
    expect(svg).toContain('标题  &amp; 分享'); // 标题标签被剥离，& 被 XML 转义
    expect(svg).not.toContain('<OG>'); // 杜绝原始标签注入
    expect(svg).toContain('admin');
  });

  it('B1 版块 /og/f{fid}.svg：返回版块名、无作者落款', async () => {
    const { env } = envFor();
    const res = await app.request('/og/f1.svg', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    const svg = await res.text();
    expect(svg).toContain('默认版块');
    expect(svg).not.toContain('>admin<'); // 版块封面不带作者落款
  });

  it('B1 用户 /og/u{uid}.svg：返回用户名', async () => {
    const { env } = envFor();
    const res = await app.request('/og/u1.svg', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    const svg = await res.text();
    expect(svg).toContain('admin');
  });

  it('非法路径 404', async () => {
    const { env } = envFor();
    const res = await app.request('/og/nope.svg', { headers: HUMAN }, env as never);
    expect(res.status).toBe(404);
    const res2 = await app.request('/og/fnope.svg', { headers: HUMAN }, env as never);
    expect(res2.status).toBe(404);
  });
});

describe('.htm 301 层（经插件路由分发）', () => {
  it('已知旧链接 301 到新路由', async () => {
    const { env } = envFor();
    const res = await app.request('/thread-1-2.htm', { headers: HUMAN }, env as never);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('http://localhost/thread/1/p/2');
  });
  it('未知页名 301 到站点根（不跟随任意输入）', async () => {
    const { env } = envFor();
    const res = await app.request('/whatever-9.htm', { headers: HUMAN }, env as never);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('http://localhost/');
  });
});

describe('静态资源未命中（not_found_handling="none"）', () => {
  it('public 根级文件命中 → 原样返回，不被 SPA 壳顶替', async () => {
    const fake = fakeD1Sql(rules());
    const env = {
      DB: fake.db,
      CACHE: fakeKv(),
      FILES: {},
      ASSETS: fakeAssets({ '/favicon.ico': 'ICO' }),
      SITE_URL: 'http://localhost',
    };
    const res = await app.request('/favicon.ico', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ICO');
  });

  it('缺失的 /assets/*.js → 真 404（不能回 index.html，否则浏览器把 HTML 当模块加载）', async () => {
    const { env } = envFor();
    const res = await app.request('/assets/ForumListPage-stalehash.js', { headers: HUMAN }, env as never);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type') ?? '').not.toContain('text/html');
  });
});

describe('爬虫预渲染分发（§16.1 核心管线）', () => {
  it('UA 分类：searchbot/aibot/human + 泛化兜底', () => {
    expect(classifyUserAgent(BOT['user-agent']!)).toBe('searchbot');
    expect(classifyUserAgent('Mozilla/5.0 (compatible; Baiduspider/2.0)')).toBe('searchbot');
    expect(classifyUserAgent('Mozilla/5.0 (compatible; some-generic-spider/1.0)')).toBe('searchbot');
    expect(classifyUserAgent('Mozilla/5.0 (compatible; GPTBot/1.0)')).toBe('aibot');
    expect(classifyUserAgent(HUMAN['user-agent']!)).toBe('human');
    expect(classifyUserAgent('')).toBe('human');
  });

  it('通配匹配：*.htm 命中页面路径，不命中其他后缀', () => {
    expect(matchRegisteredPath('*.htm', '/thread-1.htm')).toBe(true);
    expect(matchRegisteredPath('*.htm', '/thread-1.html')).toBe(false);
    expect(matchRegisteredPath('/sitemap.xml', '/sitemap.xml')).toBe(true);
  });

  it('searchbot GET /thread/2 → 兜底语义 HTML（title/canonical/h1 + seo 插件 JSON-LD/OG）', async () => {
    const { env } = envFor();
    const res = await app.request('/thread/2', { headers: BOT }, env as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    // 内页标题统一补「 - 站点名」，与前端 ThreadPage 的 document.title 同口径
    expect(html).toContain('<title>你好世界 - FreeIDX</title>');
    expect(html).toContain('<link rel="canonical" href="http://localhost/thread/2">');
    expect(html).toContain('<h1>你好世界</h1>');
    expect(html).toContain('DiscussionForumPosting'); // 契约 ⑤：seo 插件贡献 JSON-LD
    expect(html).toContain('og:title');
    expect(html).toContain('<p>首贴内容</p>');
  });

  it('B2 版块页 → CollectionPage（集合页）+ 面包屑，版块名取 forumName', async () => {
    const { env } = envFor();
    const res = await app.request('/forum/1', { headers: BOT }, env as never);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('"@type":"CollectionPage"');
    expect(html).toContain('"name":"默认版块"');
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain('og:image" content="http://localhost/og/f1.svg"'); // B1 动态 OG
  });

  it('B2 用户页 → ProfilePage（个人页），mainEntity 带用户名', async () => {
    const { env } = envFor();
    const res = await app.request('/user/1', { headers: BOT }, env as never);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('"@type":"ProfilePage"');
    expect(html).toContain('"@type":"Person"');
    expect(html).toContain('"name":"admin"');
    expect(html).toContain('og:image" content="http://localhost/og/u1.svg"'); // B1 动态 OG
  });

  it('A 标签聚合页 → 预渲染正文 + CollectionPage + 面包屑', async () => {
    const { env } = envFor();
    const res = await app.request('/tags/news', { headers: BOT }, env as never);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<h1>news</h1>');
    expect(html).toContain('"@type":"CollectionPage"');
    expect(html).toContain('"@type":"BreadcrumbList"');
    // C2 聚合页 ItemList：core 侧查询的主题条目透传为 mainEntity
    expect(html).toContain('"@type":"ItemList"');
    expect(html).toContain('"numberOfItems":1');
    expect(html).toContain('"url":"http://localhost/thread/2"');
    expect(html).toContain('<link rel="canonical" href="http://localhost/tags/news">');
  });

  it('A 内容合集页 → 预渲染正文 + CollectionPage + 面包屑', async () => {
    const { env } = envFor();
    const res = await app.request('/collections/starter-guide', { headers: BOT }, env as never);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<h1>新手指南</h1>');
    expect(html).toContain('"@type":"CollectionPage"');
    expect(html).toContain('<li><a href="/thread/2">你好世界</a></li>');
    // C2 合集页同样输出 ItemList
    expect(html).toContain('"@type":"ItemList"');
    expect(html).toContain('"name":"你好世界"');
    expect(html).toContain('"url":"http://localhost/thread/2"');
  });

  it('R2 已有 seo/2.html 产物 → 直接吐出（生成侧写权在 T2-7）', async () => {
    const { env } = envFor(undefined, { 'seo/2.html': '<html>PRERENDERED</html>' });
    const res = await app.request('/thread/2', { headers: BOT }, env as never);
    expect(await res.text()).toBe('<html>PRERENDERED</html>');
  });

  it('停用 seo：核心保底仍有语义 HTML，但无 JSON-LD/OG 片段', async () => {
    const { env } = envFor({ seo: { installed: 1, enable: 0 } });
    const res = await app.request('/thread/2', { headers: BOT }, env as never);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('<title>你好世界 - FreeIDX</title>');
    expect(html).toContain('<html lang="zh-cn">');
    expect(html).not.toContain('application/ld+json');
    expect(html).not.toContain('og:title');
  });

  it('人类 UA 不被预渲染接管（合并部署下回 SPA 壳，交给 BrowserRouter）', async () => {
    const { env } = envFor();
    const res = await app.request('/thread/2', { headers: HUMAN }, env as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    // 壳页而非预渲染正文：不含 thread 的语义化标题
    expect(html).not.toContain('<h1>你好世界</h1>');
    /* 但壳页本身要带站点级语义：index.html 的占位标题被替换、补上 description/OG。
       不执行 JS 的客户端（含不预渲染的 AI 爬虫）看到的是这一段，而不是裸占位。 */
    expect(html).toContain('<title>FreeIDX - b</title>');
    expect(html).toContain('<meta name="description" content="b">');
    expect(html).toContain('<meta property="og:title" content="FreeIDX - b">');
    /* B1：壳页 WebSite 带站点搜索框（相对 target，不写死域名避免深链收敛到首页） */
    expect(html).toContain('"@type":"SearchAction"');
    expect(html).toContain('/search?q={search_term_string}');
    expect(html).toContain('required name=search_term_string');
    expect(html).not.toContain('"url":'); // 壳页不写死 canonical/url
  });

  it('列表分页 page>1 兜底页带 noindex（§16.2 保底）', async () => {
    const { env } = envFor();
    const res = await app.request('/page/2', { headers: BOT }, env as never);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('noindex');
  });

  it('用户页 noindex + 论坛/首页语义列表', async () => {
    const { env } = envFor();
    const u = await app.request('/user/1', { headers: BOT }, env as never);
    expect(await u.text()).toContain('noindex,follow');
    const f = await app.request('/forum/1', { headers: BOT }, env as never);
    expect(await f.text()).toContain('<h1>默认版块</h1>');
    const i = await app.request('/', { headers: BOT }, env as never);
    // 首页 title = 「站点名 - 一句话定位」：本例 desc 为空，按约定回退 brief 的纯文本
    expect(await i.text()).toContain('<title>FreeIDX - b</title>');
  });

  it('主题不存在 → 交回核心 404，不硬造页面', async () => {
    const fake = fakeD1Sql([{ test: /FROM bbs_thread WHERE tid = \?/, first: null }, ...rules()]);
    const env = { DB: fake.db, CACHE: fakeKv(), FILES: {}, ASSETS: fakeAssets(), SITE_URL: 'http://localhost' };
    const res = await app.request('/thread/999', { headers: BOT }, env as never);
    expect(res.status).toBe(404);
  });
});

describe('newPageMeta 默认值（核心保底字段）', () => {
  const setting = { sitename: 'S', brief: 'br', desc: 'd' } as SiteSetting;
  it('thread 用实体标题，缺失回落站名；user 页 noindex', () => {
    const t = newPageMeta('thread', 'http://x/thread/1', setting, { tid: 1, seoTitle: 'T' });
    // 内页「页面标题 - 站点名」
    expect(t.title).toBe('T - S');
    const t2 = newPageMeta('thread', 'http://x/thread/1', setting);
    expect(t2.title).toBe('S');
    expect(newPageMeta('user', 'http://x/user/1', setting, { uid: 1 }).noindex).toBe(true);
  });
});
