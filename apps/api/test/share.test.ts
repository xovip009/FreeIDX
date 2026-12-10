import { describe, expect, it } from 'vitest';
import {
  buildSharePayload,
  normalizeShareUrl,
  pickShareStrategy,
  shareOutcomeKey,
  type ShareCapabilities,
} from '@freeidx/shared';

describe('A1 原生分享纯函数', () => {
  describe('normalizeShareUrl', () => {
    it('保留 http(s) 绝对地址并去掉 hash', () => {
      expect(normalizeShareUrl('https://xskjidx.555118.xyz/thread/123/p/2#pid-9')).toBe(
        'https://xskjidx.555118.xyz/thread/123/p/2',
      );
    });

    it('相对路径 / 非 http(s) 协议返回 undefined', () => {
      expect(normalizeShareUrl('/thread/123')).toBeUndefined();
      expect(normalizeShareUrl('javascript:alert(1)')).toBeUndefined();
      expect(normalizeShareUrl('mailto:a@b.c')).toBeUndefined();
    });

    it('空值与非法 URL 安全返回 undefined', () => {
      expect(normalizeShareUrl('')).toBeUndefined();
      expect(normalizeShareUrl(undefined)).toBeUndefined();
      expect(normalizeShareUrl(null)).toBeUndefined();
      expect(normalizeShareUrl('http://')).toBeUndefined();
    });
  });

  describe('buildSharePayload', () => {
    it('去空白；标题空回落 fallbackTitle', () => {
      const p = buildSharePayload({
        title: '   ',
        fallbackTitle: 'FreeIDX',
        text: '  看这条  ',
        url: 'https://a.com/t/1',
      });
      expect(p.title).toBe('FreeIDX');
      expect(p.text).toBe('看这条');
      expect(p.url).toBe('https://a.com/t/1');
    });

    it('无有效 URL 时省略 url 字段（share 可只分享文本）', () => {
      const p = buildSharePayload({ title: 't', url: 'relative/path' });
      expect(p).toEqual({ title: 't', text: '' });
      expect('url' in p).toBe(false);
    });

    it('fallbackTitle 也没有时 title 为空串', () => {
      expect(buildSharePayload({}).title).toBe('');
    });
  });

  describe('pickShareStrategy', () => {
    const cap = (canShare: boolean, canCopy: boolean): ShareCapabilities => ({ canShare, canCopy });
    it('原生可用优先原生', () => {
      expect(pickShareStrategy(cap(true, true))).toBe('native');
      expect(pickShareStrategy(cap(true, false))).toBe('native');
    });
    it('无原生但有复制则降级复制', () => {
      expect(pickShareStrategy(cap(false, true))).toBe('copy');
    });
    it('两者都无返回 unsupported', () => {
      expect(pickShareStrategy(cap(false, false))).toBe('unsupported');
    });
  });

  describe('shareOutcomeKey', () => {
    it('结果映射到正确 i18n key，取消无文案', () => {
      expect(shareOutcomeKey('shared')).toBe('share_done');
      expect(shareOutcomeKey('copied')).toBe('share_link_copied');
      expect(shareOutcomeKey('unsupported')).toBe('share_unsupported');
      expect(shareOutcomeKey('cancelled')).toBe('');
    });
  });
});
