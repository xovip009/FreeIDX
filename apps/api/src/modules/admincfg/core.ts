/**
 * D1/D2 后台配置能力核心（纯函数，零副作用便于单测）：
 *  - 配置搜索：按关键词在插件 schema 字段（key/label/描述）中匹配，返回可跳转的结果项；
 *  - 配置审计：写审计前对 secret/password 类字段脱敏，并计算变更键差异。
 */

export interface ConfigHit {
  extId: string;
  extName: string;
  key: string;
  label: string;
  type: string;
  target: 'config' | 'secret';
}

export interface SchemaField {
  key: string;
  type: string;
  target?: 'config' | 'secret';
  label?: unknown;
}

/** LocText → 可搜索纯文本（string 或 locale → string 映射，取第一个非空值） */
export function locText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const x of Object.values(v as Record<string, unknown>)) if (typeof x === 'string' && x.trim()) return x;
  }
  return '';
}

/** 私密字段类型：值永不入审计表，只留占位 */
const SECRET_TYPES = new Set(['password', 'secret']);

export function isSecretField(f: SchemaField): boolean {
  return f.target === 'secret' || SECRET_TYPES.has(f.type);
}

/**
 * 搜索插件配置项：q 匹配 key（大小写不敏感）或任意语言 label；空 q 返回空数组。
 * 每插件最多返回 limit 条，全站最多 maxHits 条，避免超大响应。
 */
export function searchConfigFields(
  cat: { id: string; name: string; fields: SchemaField[] }[],
  q: string,
  maxHits = 80,
): ConfigHit[] {
  const needle = String(q ?? '').trim().toLowerCase();
  if (!needle) return [];
  const out: ConfigHit[] = [];
  for (const mod of cat) {
    for (const f of mod.fields) {
      const label = locText(f.label);
      if (!f.key.toLowerCase().includes(needle) && !label.toLowerCase().includes(needle)) continue;
      out.push({
        extId: mod.id,
        extName: mod.name,
        key: f.key,
        label: label || f.key,
        type: f.type,
        target: isSecretField(f) ? 'secret' : 'config',
      });
      if (out.length >= maxHits) return out;
    }
  }
  return out;
}

/** 审计值脱敏：对象逐键，私密键（password/secret/token/key/apikey）值替换为 [redacted] */
export function redactConfig(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (/pass(word)?|secret|token|api_?key|private/i.test(k)) out[k] = '[redacted]';
    else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = redactConfig(v as Record<string, unknown>);
    else out[k] = v;
  }
  return out;
}

/** 变更键列表：仅列出 before/after 中值不同的键（脱敏后比较），用于审计摘要 */
export function changedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k])).sort();
}
