/** C1 用户等级纯函数测试：LV 门槛、进度、满级夹取、异常输入 */
import { describe, expect, it } from 'vitest';
import { levelOf, levelThreshold, perksOf } from '@freeidx/shared';

describe('levelThreshold（等级门槛）', () => {
  it('LV1 = 0，逐级递增且等差递增', () => {
    expect(levelThreshold(1)).toBe(0);
    expect(levelThreshold(2)).toBe(100); // 100
    expect(levelThreshold(3)).toBe(300); // 100 + 200
    expect(levelThreshold(4)).toBe(600); // 100 + 200 + 300
    expect(levelThreshold(5)).toBe(1000);
  });
});

describe('levelOf（经验 → 等级）', () => {
  it('0 经验为 LV1，进度 0', () => {
    expect(levelOf(0)).toEqual({ level: 1, current: 0, next: 100, progress: 0, maxed: false });
  });

  it('刚好达门槛时升到对应级，进度归零', () => {
    expect(levelOf(100).level).toBe(2);
    expect(levelOf(100).progress).toBe(0);
    expect(levelOf(300).level).toBe(3);
    expect(levelOf(600).level).toBe(4);
  });

  it('级中进度按比例计算', () => {
    const lv = levelOf(450); // LV4 区段 [600? no] → 300..600 为 LV3
    expect(lv.level).toBe(3);
    expect(lv.progress).toBe(50); // (450-300)/(600-300)
    expect(lv.next - 450).toBe(150);
  });

  it('满级夹取，progress=100 且 maxed', () => {
    const huge = levelOf(10_000_000);
    expect(huge.maxed).toBe(true);
    expect(huge.level).toBe(60);
    expect(huge.progress).toBe(100);
    expect(huge.next).toBe(huge.current);
  });

  it('负数/字符串/空值安全回落', () => {
    expect(levelOf(-5).level).toBe(1);
    expect(levelOf('250').level).toBe(2); // [100,300) 为 LV2
    expect(levelOf(null).level).toBe(1);
    expect(levelOf(undefined).level).toBe(1);
    expect(levelOf('abc').level).toBe(1);
  });
});

describe('perksOf（等级权益，A1）', () => {
  it('权益随等级单调不减，且不超过服务端硬上限', () => {
    const lv1 = perksOf(0);
    const lv3 = perksOf(300); // LV3
    const lv5 = perksOf(1000); // LV5
    const lv10 = perksOf(4500); // LV10 = 100*9+100*9*8/2 = 4500
    expect(levelOf(4500).level).toBe(10);
    expect(lv1.attachMaxBytes).toBeLessThanOrEqual(lv3.attachMaxBytes);
    expect(lv3.attachMaxBytes).toBeLessThanOrEqual(lv5.attachMaxBytes);
    expect(lv5.attachMaxBytes).toBeLessThanOrEqual(lv10.attachMaxBytes);
    expect(lv1.dailyWriteLimit).toBeLessThanOrEqual(lv10.dailyWriteLimit);
    expect(lv10.attachMaxBytes).toBeLessThanOrEqual(20 * 1024 * 1024);
  });

  it('异常输入按 LV1 兜底', () => {
    expect(perksOf(null)).toEqual(perksOf(0));
    expect(perksOf('abc')).toEqual(perksOf(0));
    expect(perksOf(-1)).toEqual(perksOf(0));
  });
});
