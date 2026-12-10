/** A1/A2/D1/D2：统计防刷、看板工具、配置搜索与审计脱敏 */
import { describe, it, expect } from 'vitest';
import { isBotUa, isRapidHit, HIT_WINDOW_SEC, recentDays, STAT_WINDOWS } from '../src/modules/stats/core';
import { searchConfigFields, redactConfig, changedKeys, locText, type SchemaField } from '../src/modules/admincfg/core';
import { CORE_ROBOTS_BASE } from '../src/modules/seo/core';

describe('统计防刷（A2）', () => {
  it('空 UA / 常见爬虫 UA 命中，浏览器 UA 放行', () => {
    expect(isBotUa(undefined)).toBe(true);
    expect(isBotUa('')).toBe(true);
    expect(isBotUa('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    expect(isBotUa('python-requests/2.31')).toBe(true);
    expect(isBotUa('curl/8.1')).toBe(true);
    expect(isBotUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120')).toBe(false);
  });
  it('同 vid 窗口内重复打点被节流，窗口外放行', () => {
    const now = 1_700_000_000;
    expect(isRapidHit(undefined, now)).toBe(false);
    expect(isRapidHit(now - 3, now)).toBe(true);
    expect(isRapidHit(now - HIT_WINDOW_SEC, now)).toBe(false);
  });
});

describe('看板窗口（A1）', () => {
  it('recentDays 生成连续日期且长度正确', () => {
    const d7 = recentDays('2026-11-25', STAT_WINDOWS.week);
    expect(d7).toHaveLength(7);
    expect(d7[0]).toBe('2026-11-19');
    expect(d7[6]).toBe('2026-11-25');
    expect(recentDays('2026-11-25', STAT_WINDOWS.month)).toHaveLength(30);
  });
});

describe('SEO robots（A3）', () => {
  it('基线排除统计/后台接口', () => {
    expect(CORE_ROBOTS_BASE).toContain('Disallow: /api/stats/');
    expect(CORE_ROBOTS_BASE).toContain('Disallow: /api/admin/');
  });
});

describe('配置搜索（D1）', () => {
  const cat = [{
    id: 'light',
    name: 'Light',
    fields: [
      { key: 'footer_copyright', type: 'text', label: { 'zh-cn': '页脚版权文案', 'en-us': 'Footer Copyright Text' } },
      { key: 'disc_page', type: 'switch', label: { 'zh-cn': '发现页' } },
      { key: 'api_key', type: 'password', target: 'secret', label: { 'en-us': 'API Key' } },
    ] as SchemaField[],
  }];
  it('按 key 或 label（任意语言）命中，空 q 返回空', () => {
    expect(searchConfigFields(cat, '')).toEqual([]);
    expect(searchConfigFields(cat, 'COPYRIGHT').map((x) => x.key)).toEqual(['footer_copyright']);
    expect(searchConfigFields(cat, '版权').map((x) => x.key)).toEqual(['footer_copyright']);
    expect(searchConfigFields(cat, 'footer').map((x) => x.key)).toEqual(['footer_copyright']);
  });
  it('私密字段标记 target=secret', () => {
    expect(searchConfigFields(cat, 'key')[0]?.target).toBe('secret');
    expect(locText({ 'zh-cn': '', 'en-us': 'Hello' })).toBe('Hello');
  });
});

describe('配置审计脱敏（D2）', () => {
  it('secret/token/apikey 类键脱敏，普通值保留', () => {
    const r = redactConfig({ api_key: 'sk-123', jwt_secret: 'abc', theme: 'light', nested: { token: 't' } });
    expect(r.api_key).toBe('[redacted]');
    expect(r.jwt_secret).toBe('[redacted]');
    expect(r.theme).toBe('light');
    expect((r.nested as Record<string, unknown>).token).toBe('[redacted]');
  });
  it('changedKeys 仅列出变更键', () => {
    expect(changedKeys({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 })).toEqual(['b', 'c']);
  });
});
