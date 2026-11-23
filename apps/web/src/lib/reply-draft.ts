/**
 * 回帖草稿（本地暂存，D1）：快捷回复文本 + 引用楼层 + 高级回复正文，自动写入 localStorage，
 * 刷新 / 误关页面后可恢复。按 uid+tid 分键（不同主题各自暂存、同浏览器多账号不串稿）。
 * 发帖草稿见 compose-draft.ts（ComposePage 用）；本模块只覆盖主题内的回复框。
 * 所有读写吞掉异常（隐私模式、配额满），暂存失败不得影响回帖。
 */
import type { QuotedSummary } from '../components/Composer';

export interface ReplyDraft {
  /** 快捷回复框文本 */
  quick: string;
  /** 引用楼层（pid/username/snippet） */
  quoted: QuotedSummary | null;
  /** 是否处于高级回复模式（恢复时还原，避免回到快捷模式丢正文） */
  advanced: boolean;
  /** 高级回复正文（TipTap HTML，作为 Composer initialHtml 恢复） */
  html: string;
  /** 最近一次保存时间（ms），仅用于「已存草稿」提示 */
  savedAt: number;
}

const PREFIX = 'freeidx:reply-draft:';

const keyOf = (uid: number, tid: number) => `${PREFIX}${uid}:${tid}`;

function validQuoted(v: unknown): QuotedSummary | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Partial<QuotedSummary>;
  return typeof o.pid === 'number' && o.pid > 0 && typeof o.username === 'string'
    ? { pid: o.pid, username: o.username, snippet: typeof o.snippet === 'string' ? o.snippet : '' }
    : null;
}

/** 读取草稿：无草稿 / 解析失败 / 字段类型不符一律按无草稿处理（并就地清理脏数据） */
export function readReplyDraft(uid: number, tid: number): ReplyDraft | null {
  try {
    const raw = localStorage.getItem(keyOf(uid, tid));
    if (!raw) return null;
    const d: unknown = JSON.parse(raw);
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      clearReplyDraft(uid, tid);
      return null;
    }
    const o = d as Partial<ReplyDraft>;
    return {
      quick: typeof o.quick === 'string' ? o.quick : '',
      quoted: validQuoted(o.quoted),
      advanced: o.advanced === true,
      html: typeof o.html === 'string' ? o.html : '',
      savedAt: typeof o.savedAt === 'number' ? o.savedAt : 0,
    };
  } catch {
    return null;
  }
}

/** 写入草稿，返回保存时间（写入失败也返回，提示文案照常显示，仅代表「本次已尝试暂存」） */
export function writeReplyDraft(uid: number, tid: number, d: Omit<ReplyDraft, 'savedAt'>): number {
  const savedAt = Date.now();
  try {
    localStorage.setItem(keyOf(uid, tid), JSON.stringify({ ...d, savedAt }));
  } catch {
    /* 隐私模式 / 配额满：静默降级为内存态，不阻断回帖 */
  }
  return savedAt;
}

/** 清空草稿（回复成功后调用） */
export function clearReplyDraft(uid: number, tid: number): void {
  try {
    localStorage.removeItem(keyOf(uid, tid));
  } catch {
    /* 忽略 */
  }
}
