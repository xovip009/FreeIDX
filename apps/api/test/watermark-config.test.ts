import { describe, expect, it } from 'vitest';
import { lightPlugin, parseLightConfig } from '../src/extensions/light';

describe('上传图片水印配置', () => {
  it('出厂默认关闭，水印文字为空串（前台回落站点名）', () => {
    const cfg = parseLightConfig({});
    expect(cfg.imageWatermark).toBe(false);
    expect(cfg.imageWatermarkText).toBe('');
  });

  it('开启后下发水印文字，trim + 最长 40 字', () => {
    const cfg = parseLightConfig({ image_watermark: 1, image_watermark_text: `  ${'水'.repeat(50)}  ` });
    expect(cfg.imageWatermark).toBe(true);
    expect(cfg.imageWatermarkText).toBe('水'.repeat(40));
  });

  it('关闭时必须显式传 0，缺省不误开', () => {
    expect(parseLightConfig({ image_watermark_text: '品牌水印' }).imageWatermark).toBe(false);
  });

  it('后台 schema 暴露开关与文字两个字段', () => {
    const keys = (lightPlugin.schema?.fields ?? []).map((f) => f.key);
    expect(keys).toContain('image_watermark');
    expect(keys).toContain('image_watermark_text');
  });
});
