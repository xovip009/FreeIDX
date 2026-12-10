/** E3 阈值告警：阈值判定 / 收件人解析 / 去重键 / 真实 D1 聚合与 kv-only 降级 */
import { describe, it, expect } from 'vitest';
import {
  ALERT_THRESHOLDS,
  alertDedupKey,
  alertRecipients,
  alertWebhookUrl,
  checkAndSendAlerts,
  collectAlertMetrics,
  evaluateAlertBreaches,
} from '../src/core/cron';
import { fakeD1Sql, fakeKv } from './helpers/fake-d1';

const NOW = 1_800_000_000;
const noopCache = () => fakeKv() as never;

describe('E3 阈值判定（严格大于，边界不告警）', () => {
  it('5 分钟阈值：unhandled 20/慢查询 50 不告警，21/51 告警', () => {
    expect(evaluateAlertBreaches({ window: '5m', unhandled: 20, slow: 50 })).toEqual([]);
    expect(evaluateAlertBreaches({ window: '5m', unhandled: 21, slow: 51 })).toEqual([
      { kind: 'unhandled', value: 21, threshold: ALERT_THRESHOLDS.unhandled_5m },
      { kind: 'slow', value: 51, threshold: ALERT_THRESHOLDS.slow_5m },
    ]);
  });

  it('每日阈值独立于 5 分钟阈值', () => {
    expect(evaluateAlertBreaches({ window: '1d', unhandled: 200, slow: 500 })).toEqual([]);
    expect(evaluateAlertBreaches({ window: '1d', unhandled: 201, slow: 501 })).toHaveLength(2);
  });
});

describe('E3 通道配置解析（Secret 注入，不写明文进仓库）', () => {
  it('收件人按逗号/分号拆分、去空格、过滤非法地址、限 5 人', () => {
    const env = {
      ALERT_EMAIL_TO: ' a@x.com ; b@x.com,c@x.com, bad-address ,d@x.com,e@x.com,f@x.com',
    } as never;
    expect(alertRecipients(env)).toEqual(['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com']);
    expect(alertRecipients(undefined)).toEqual([]);
  });

  it('webhook 只接受 https，http 视为未配置', () => {
    expect(alertWebhookUrl({ ALERT_WEBHOOK_URL: ' https://hooks.example.com/x ' } as never)).toBe('https://hooks.example.com/x');
    expect(alertWebhookUrl({ ALERT_WEBHOOK_URL: 'http://insecure.example.com' } as never)).toBe('');
    expect(alertWebhookUrl(undefined)).toBe('');
  });

  it('去重键按自然窗口分桶，同窗口同类一致、跨窗口不同', () => {
    const k1 = alertDedupKey('unhandled', '5m', NOW);
    expect(alertDedupKey('unhandled', '5m', NOW + 100)).toBe(k1);
    expect(alertDedupKey('unhandled', '5m', NOW + 300)).not.toBe(k1);
    expect(alertDedupKey('slow', '5m', NOW)).not.toBe(k1);
    expect(alertDedupKey('unhandled', '1d', NOW)).not.toBe(k1);
  });
});

describe('E3 D1 聚合与去重投递', () => {
  it('按 5 分钟窗口读取 bbs_backend_error / bbs_slow_query 并正确绑定起点', async () => {
    const { db, calls } = fakeD1Sql([
      {
        test: /FROM bbs_backend_error WHERE kind = 'unhandled' AND bucket >= \?/,
        first: { n: 7 },
      },
      { test: /COUNT\(\*\) AS n FROM bbs_slow_query WHERE create_date >= \?/, first: { n: 3 } },
    ]);
    const m = await collectAlertMetrics(db as never, '5m', NOW);
    expect(m).toEqual({ window: '5m', unhandled: 7, slow: 3 });
    expect(calls[0]!.params[0]).toBe(Math.floor((NOW - 300) / 60));
    expect(calls[1]!.params[0]).toBe(NOW - 300);
  });

  it('超阈值时原子去重，未配置外发通道只落 KV（不假称已发邮件）', async () => {
    let attempts = 0;
    const { db, calls } = fakeD1Sql([
      { test: /FROM bbs_backend_error WHERE kind = 'unhandled'/, first: { n: 25 } },
      { test: /COUNT\(\*\) AS n FROM bbs_slow_query/, first: { n: 60 } },
      // 前两次抢占成功，之后同窗口全部为 0（模拟 INSERT OR IGNORE）
      { test: /INSERT OR IGNORE INTO bbs_kv/, changes: () => (++attempts <= 2 ? 1 : 0) },
      { test: /REPLACE INTO bbs_kv/, rows: [] },
      { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: null },
    ]);
    const deps = { db: db as never, cache: noopCache(), now: NOW, env: undefined };
    const r = await checkAndSendAlerts(deps, '5m');
    expect(r.breaches).toHaveLength(2);
    expect(r.channel).toBe('kv-only');
    expect(r.sent).toBe(0);
    expect(calls.some((c) => c.sql.includes('INSERT OR IGNORE INTO bbs_kv'))).toBe(true);
    // 两条告警各占一个去重键，随后再跑一次同窗口应被去重短路
    expect(attempts).toBe(2);
    const again = await checkAndSendAlerts(deps, '5m');
    expect(again.channel).toBe('deduped');
    expect(again.sent).toBe(0);
    expect(attempts).toBe(4);
  });

  it('未超阈值时零写入、零投递', async () => {
    const { db, calls } = fakeD1Sql([
      { test: /FROM bbs_backend_error WHERE kind = 'unhandled'/, first: { n: 1 } },
      { test: /COUNT\(\*\) AS n FROM bbs_slow_query/, first: { n: 2 } },
    ]);
    const r = await checkAndSendAlerts({ db: db as never, cache: noopCache(), now: NOW }, '5m');
    expect(r.channel).toBe('none');
    expect(r.sent).toBe(0);
    expect(calls.some((c) => c.sql.includes('bbs_kv'))).toBe(false);
  });
});
