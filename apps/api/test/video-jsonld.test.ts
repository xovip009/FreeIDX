import { describe, it, expect } from 'vitest';
import { extractVideoObjects } from '@freeidx/shared';

describe('extractVideoObjects（VideoObject 结构化提取）', () => {
  it('B站播放器 iframe → embedUrl，name 取 title', () => {
    const html = '<p>教程</p><iframe src="https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&page=1" title="B站教学"></iframe>';
    expect(extractVideoObjects(html, '兜底标题')).toEqual([
      { name: 'B站教学', embedUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&page=1' },
    ]);
  });

  it('YouTube iframe → embedUrl，title 缺省用兜底名', () => {
    const html = '<iframe src="https://www.youtube.com/embed/abc123XYZ09" width="640" height="360"></iframe>';
    expect(extractVideoObjects(html, '帖子标题')).toEqual([
      { name: '帖子标题', embedUrl: 'https://www.youtube.com/embed/abc123XYZ09' },
    ]);
  });

  it('直链 mp4 的 video → contentUrl，不填 embedUrl', () => {
    const html = '<video src="https://cdn.example.com/clip.mp4" title="演示"></video>';
    expect(extractVideoObjects(html, 'X')).toEqual([
      { name: '演示', contentUrl: 'https://cdn.example.com/clip.mp4' },
    ]);
  });

  it('单引号属性 / 属性乱序也能解析', () => {
    const html = "<iframe title='Vimeo' src='https://player.vimeo.com/video/12345678'></iframe>";
    expect(extractVideoObjects(html, 'X')[0]).toEqual({
      name: 'Vimeo', embedUrl: 'https://player.vimeo.com/video/12345678',
    });
  });

  it('实体解码：title 中的 &amp; / &quot; 正确还原', () => {
    const html = '<iframe src="https://www.youtube.com/embed/abc123XYZ09" title="A &amp; B &quot;C&quot;"></iframe>';
    expect(extractVideoObjects(html, 'X')[0]?.name).toBe('A & B "C"');
  });

  it('非白名单 src 被忽略（防结构化数据注入）', () => {
    const html = '<iframe src="https://evil.example.com/embed/x" title="恶意"></iframe>';
    expect(extractVideoObjects(html, 'X')).toEqual([]);
  });

  it('javascript: 伪协议 src 被忽略', () => {
    const html = '<iframe src="javascript:alert(1)" title="x"></iframe>';
    expect(extractVideoObjects(html, 'X')).toEqual([]);
  });

  it('非视频 video src 被忽略', () => {
    expect(extractVideoObjects('<video src="https://x.com/pic.jpg"></video>', 'X')).toEqual([]);
  });

  it('重复 src 去重', () => {
    const url = 'https://www.youtube.com/embed/abc123XYZ09';
    const html = `<iframe src="${url}"></iframe><iframe src="${url}"></iframe>`;
    expect(extractVideoObjects(html, 'X')).toHaveLength(1);
  });

  it('最多 10 个，避免膨胀', () => {
    const html = Array.from({ length: 15 }, (_, i) =>
      `<iframe src="https://www.youtube.com/embed/vid${String(i).padStart(6, '0')}"></iframe>`).join('');
    expect(extractVideoObjects(html, 'X')).toHaveLength(10);
  });

  it('空值 / 无视频返回空数组', () => {
    expect(extractVideoObjects('', 'X')).toEqual([]);
    expect(extractVideoObjects('<p>纯文字</p>', 'X')).toEqual([]);
    expect(extractVideoObjects(undefined as unknown as string, 'X')).toEqual([]);
  });

  it('iframe 与 video 混合：各自产出正确字段', () => {
    const html = '<iframe src="https://player.vimeo.com/video/12345678"></iframe><video src="https://x.com/a.mp4"></video>';
    expect(extractVideoObjects(html, 'X')).toEqual([
      { name: 'X', embedUrl: 'https://player.vimeo.com/video/12345678' },
      { name: 'X', contentUrl: 'https://x.com/a.mp4' },
    ]);
  });
});
