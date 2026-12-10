/** C4 相关帖子内容相似度：bigram 切词 + TF-IDF 余弦，纯函数回归 */
import { describe, it, expect } from 'vitest';
import { tokenizeRelated, relatedSimilarities } from '@freeidx/shared';

describe('C4 tokenizeRelated 词元切分', () => {
  it('中文取相邻 bigram，单字保留，拉丁数字按词', () => {
    expect(tokenizeRelated('工具推荐')).toEqual(['工具', '具推', '推荐']);
    expect(tokenizeRelated('中')).toEqual(['中']);
    expect(tokenizeRelated('Web3.0 入门')).toEqual(['web3', '0', '入门']);
  });

  it('空值/纯标点 → 空数组，不抛错', () => {
    expect(tokenizeRelated('')).toEqual([]);
    expect(tokenizeRelated('！！！')).toEqual([]);
    expect(tokenizeRelated(undefined as never)).toEqual([]);
  });
});

describe('C4 relatedSimilarities 内容相似度', () => {
  it('同主题相似度显著高于无关主题，且落在 0..1', () => {
    const query = '软件分享 软件分享 软件,推荐';
    const cands = ['软件分享推荐 软件分享推荐 软件,分享', '菜谱大全 红烧肉 美食'];
    const sims = relatedSimilarities(query, cands);
    expect(sims).toHaveLength(2);
    expect(sims[0]!).toBeGreaterThan(0.2);
    expect(sims[0]!).toBeGreaterThan(sims[1]!);
    expect(sims.every((s) => s >= 0 && s <= 1)).toBe(true);
  });

  it('完全相同文本 → 相似度 1；空候选 → 空数组', () => {
    expect(relatedSimilarities('开源工具', ['开源工具'])[0]).toBeCloseTo(1, 5);
    expect(relatedSimilarities('开源工具', [])).toEqual([]);
  });

  it('中英混合标题可比，顺序与候选一一对应', () => {
    const sims = relatedSimilarities('React 状态管理', ['React hooks 教程', ' garden 园艺 花卉']);
    expect(sims[0]!).toBeGreaterThan(sims[1]!);
  });

  it('结果确定性：同输入多次调用完全一致（无随机/无状态）', () => {
    const q = '网站搭建 网站搭建 建站';
    const c = ['网站搭建教程 网站搭建教程 建站', '网站优化 seo', '猫粮测评 宠物'];
    expect(relatedSimilarities(q, c)).toEqual(relatedSimilarities(q, c));
  });
});
