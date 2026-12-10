/** C1 即时邮件通知：订阅开关默认关 + HTML→纯文本 + fail-soft 发信 */
import { describe, it, expect } from 'vitest';
import { noticeToText, getMailNotify, setMailNotify, sendNoticeMails } from '../src/core/mail-notify';
import { fakeD1Sql, fakeKv } from './helpers/fake-d1';
import { t0 } from '../src/core/i18n';

describe('noticeToText', () => {
  it('去标签、实体还原、压缩空白', () => {
    const html = '<div class="x">你 <a href="/t/1">好</a>&nbsp;呀<br/>第二&nbsp;行 &amp; 更多</div>';
    const text = noticeToText(html);
    expect(text).toContain('你 好 呀');
    expect(text).toContain('第二 行 & 更多');
    expect(text).not.toContain('<');
  });
});

describe('订阅开关 bbs_kv', () => {
  it('默认关（无行返回 false）', async () => {
    const { db } = fakeD1Sql([{ test: /SELECT v FROM bbs_kv WHERE k = \?/, first: null }]);
    expect(await getMailNotify(db as never, 7)).toBe(false);
  });

  it('setMailNotify(true) REPLACE，false DELETE', async () => {
    const { db, calls } = fakeD1Sql([
      { test: /REPLACE INTO bbs_kv/, changes: 1 },
      { test: /DELETE FROM bbs_kv/, changes: 1 },
    ]);
    expect(await setMailNotify(db as never, 7, true)).toBe(true);
    expect(await setMailNotify(db as never, 7, false)).toBe(false);
    expect(calls.some((c) => /notify:mail:7/.test(JSON.stringify(c.params)) && /REPLACE/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /notify:mail:7/.test(JSON.stringify(c.params)) && /DELETE/.test(c.sql))).toBe(true);
  });
});

describe('sendNoticeMails', () => {
  it('邮件池未配置时静默返回 0（fail-soft，不查订阅/用户）', async () => {
    const { db, calls } = fakeD1Sql([
      { test: /FROM bbs_kv/, first: null },
      { test: /FROM bbs_cache/, first: null },
    ]);
    // 补齐 Cache 的 loaded 面，让 getEmailProvider 走「池空 → null」而非抛错路径
    const kv = fakeKv();
    const cache = { ...kv, hasLoaded: () => false, getLoaded: () => undefined, setLoaded: () => undefined };
    const n = await sendNoticeMails(
      { db: db as never, cache: cache as never, env: {} as never },
      [{ recvuid: 7, message: '你好', type: 2 }],
      t0,
    );
    expect(n).toBe(0);
    // 未进入订阅查询（notify:mail:7）
    expect(calls.some((c) => JSON.stringify(c.params).includes('notify:mail:7'))).toBe(false);
  });

  it('无收件人（recvuid=0）直接返回 0', async () => {
    const { db } = fakeD1Sql([]);
    expect(await sendNoticeMails({ db: db as never, cache: fakeKv() as never, env: {} as never }, [{ recvuid: 0, message: 'x', type: 2 }], t0)).toBe(0);
  });
});
