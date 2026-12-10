/**
 * C4 相关帖子内容相似度：中文 bigram + 拉丁词元 的 TF-IDF 余弦相似度。
 *
 * 为什么不用分词库：Workers/浏览器都要跑，零依赖是硬约束。中文以「相邻二元组」近似分词
 * （「工具推荐」→ 工具/具推/推荐），对短标题/标签这种语料足够区分主题；拉丁字母数字按词元切。
 * 纯函数、无副作用，测试落在 API 侧 vitest（shared 自身无测试框架）。
 *
 * 用途：related 插件「全站补齐」命中项之外的候选按主题内容相似度排序；
 * 规则命中项（同标签/同版块/同作者）的排序语义不变，仅对 score=0 的补齐段生效。
 */

/** 词元切分：中文取 bigram，拉丁/数字取连续词，忽略标点与空白 */
export function tokenizeRelated(text: string): string[] {
  const s = String(text ?? '').toLowerCase();
  const out: string[] = [];
  // 连续拉丁/数字作为一个词元（≥1 字符），中文逐字收集后组 bigram
  const latin = s.match(/[a-z0-9]+/g) ?? [];
  out.push(...latin);
  const cjk = s.match(/[\u3400-\u9fff]/g) ?? [];
  if (cjk.length === 1) out.push(cjk[0]!);
  for (let i = 0; i + 1 < cjk.length; i++) out.push(cjk[i]! + cjk[i + 1]!);
  return out;
}

/** 词频：词元 → 出现次数 */
function termFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  return tf;
}

/** 逆文档频率：idf = ln((1+N)/(1+df)) + 1（平滑，避免除零与常见词权重爆炸） */
function inverseDocumentFrequency(docs: Map<string, number>[]): Map<string, number> {
  const n = docs.length;
  const df = new Map<string, number>();
  for (const d of docs) for (const term of d.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [term, c] of df) idf.set(term, Math.log((1 + n) / (1 + c)) + 1);
  return idf;
}

/** 稀疏向量余弦相似度（两 map 只遍历较小者） */
function cosine(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [t, v] of small) dot += v * (big.get(t) ?? 0);
  for (const v of a.values()) na += v * v;
  for (const v of b.values()) nb += v * v;
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * 用候选语料拟合 IDF 后，返回 query 与每个候选文本的余弦相似度（0..1，同序）。
 * @param queryText 当前帖子标题 + 标签
 * @param candidateTexts 候选帖子的标题 + 标签（与返回数组同序）
 */
export function relatedSimilarities(queryText: string, candidateTexts: string[]): number[] {
  if (!candidateTexts.length) return [];
  const qTf = termFrequency(tokenizeRelated(queryText));
  const docTf = candidateTexts.map((t) => termFrequency(tokenizeRelated(t)));
  const idf = inverseDocumentFrequency(docTf);
  const vec = (tf: Map<string, number>): Map<string, number> => {
    const v = new Map<string, number>();
    for (const [t, c] of tf) v.set(t, c * (idf.get(t) ?? 1));
    return v;
  };
  const qVec = vec(qTf);
  return docTf.map((tf) => cosine(qVec, vec(tf)));
}
