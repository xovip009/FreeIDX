/**
 * A 标签/合集聚合页的爬虫路由识别（pageRoute 纯函数）。
 * 只接受 URL 安全字符与中文，畸形百分号按原串处理，杜绝把异常串带进 SQL/HTML。
 */
import { describe, expect, it } from 'vitest';
import { pageRoute } from '../src/core/crawler';

describe('pageRoute：标签/合集聚合页', () => {
  it('中文标签与百分号编码都能解码为原标签名', () => {
    expect(pageRoute('/tags/新闻')).toEqual({ kind: 'tag', slug: '新闻' });
    expect(pageRoute('/tags/%E6%96%B0%E9%97%BB')).toEqual({ kind: 'tag', slug: '新闻' });
  });

  it('ASCII 标签与连字符/下划线保留', () => {
    expect(pageRoute('/tags/news')).toEqual({ kind: 'tag', slug: 'news' });
    expect(pageRoute('/tags/web-dev')).toEqual({ kind: 'tag', slug: 'web-dev' });
  });

  it('合集 slug 限小写字母/数字/连字符', () => {
    expect(pageRoute('/collections/starter-guide')).toEqual({ kind: 'collection', slug: 'starter-guide' });
    expect(pageRoute('/collections/AbC')).toBeNull();
  });

  it('畸形百分号按原串处理，不抛异常', () => {
    expect(pageRoute('/tags/%ZZ')).toEqual({ kind: 'tag', slug: '%ZZ' });
  });

  it('超长 slug 拒绝（与前端路由/API 限长一致）', () => {
    expect(pageRoute('/tags/' + 'a'.repeat(81))).toBeNull();
    expect(pageRoute('/collections/' + 'a'.repeat(62))).toBeNull();
  });
});
