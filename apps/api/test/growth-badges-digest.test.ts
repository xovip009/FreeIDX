/**
 * 批次1/2 新增纯函数单测：徽章（A4）、周报正文与收件人（C3）。
 */
import { describe, it, expect } from 'vitest';
import { evaluateBadges } from '../src/core/badges';
import { buildDigestText, collectRecipients } from '../src/modules/digest/core';

describe('evaluateBadges（A4）', () => {
  it('阈值判定与进度正确', () => {
    const badges = evaluateBadges({ threads: 1, posts: 50, credits: 1000, logins: 100, checkinDays: 7 });
    const byId = new Map(badges.map((b) => [b.id, b]));
    expect(byId.get('first_thread')?.unlocked).toBe(true);
    expect(byId.get('first_thread')?.percent).toBe(100);
    expect(byId.get('post_100')?.unlocked).toBe(false);
    expect(byId.get('post_100')?.percent).toBe(50);
    expect(byId.get('checkin_7')?.unlocked).toBe(true);
    expect(byId.get('credit_1000')?.unlocked).toBe(true);
  });

  it('负数/NaN/字符串按 0 计，不产生异常', () => {
    const badges = evaluateBadges({ threads: -5, posts: Number.NaN, credits: 0, logins: 0, checkinDays: 0 });
    expect(badges.every((b) => b.value === 0 && !b.unlocked && b.percent === 0)).toBe(true);
  });
});

describe('buildDigestText（C3）', () => {
  const labels = { title: '周报', newSection: '新帖', hotSection: '热门', empty: '无', footer: '退订说明' };
  it('有新帖/热帖时按段渲染并清洗控制字符', () => {
    const r = buildDigestText(
      [{ tid: 3, subject: 'hello\nworld' }],
      [{ tid: 9, subject: ' hot ', views: 42 }],
      labels,
    );
    expect(r.subject).toBe('周报');
    expect(r.text).toContain('- hello world (#3)');
    expect(r.text).toContain('- hot (#9, 42v)');
  });
  it('无内容时两段都显示空占位', () => {
    const r = buildDigestText([], [], labels);
    expect(r.text.match(/无/g)?.length).toBe(2);
  });
});

describe('collectRecipients（C3）', () => {
  it('仅订阅者、去重、按上限截断', () => {
    const emails = [
      { uid: 1, email: 'A@X.com' }, { uid: 1, email: 'a@x.com' },
      { uid: 2, email: 'b@x.com' }, { uid: 3, email: 'not-an-email' },
    ];
    const r = collectRecipients(emails, new Set([1, 2, 3]), 2);
    expect(r).toEqual([{ uid: 1, email: 'a@x.com' }, { uid: 2, email: 'b@x.com' }]);
  });
});
