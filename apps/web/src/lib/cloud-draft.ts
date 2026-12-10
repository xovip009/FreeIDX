/**
 * A1 草稿云同步（前端侧）：把本地草稿快照同步到登录账号，支持跨设备恢复与历史版本。
 * 设计约束：
 *  - 所有网络异常吞掉并 fail-soft，草稿同步失败不得阻断发帖/回帖；
 *  - 本地 localStorage 仍是首帧恢复源（同步、零延迟），云端仅在「云端更新」时覆盖；
 *  - payload 为对应草稿结构的 JSON 文本，服务端不解释字段。
 */
import { apiGet, apiSend } from './api';

export type CloudDraftKind = 'compose' | 'reply';

interface CloudDraftEnvelope<T> {
  draft: T | null;
  history: { id: number; payload: string; savedAt: number }[];
}

interface CloudDraftRow {
  payload: string;
  savedAt: number;
}

export interface CloudDraftResult<T> {
  /** 当前云端快照；localSavedAt 更大时调用方应保留本地 */
  draft: (T & { savedAt: number }) | null;
  history: { id: number; payload: string; savedAt: number }[];
}

const query = (kind: CloudDraftKind, target: number) => `kind=${kind}&target=${target}`;

function parse<T>(raw: string, savedAt: number): (T & { savedAt: number }) | null {
  if (!raw) return null;
  try {
    const obj: unknown = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    return { ...(obj as T), savedAt };
  } catch {
    return null;
  }
}

/** 拉取云端草稿与历史版本；任何失败返回空，调用方照常用本地草稿 */
export async function fetchCloudDraft<T>(
  kind: CloudDraftKind,
  target: number,
): Promise<CloudDraftResult<T>> {
  try {
    const d = await apiGet<CloudDraftEnvelope<CloudDraftRow>>(`/api/my/drafts?${query(kind, target)}`);
    return {
      draft: d.draft ? parse<T>(d.draft.payload, d.draft.savedAt) : null,
      history: (d.history ?? []).map((h) => ({ ...h })),
    };
  } catch {
    return { draft: null, history: [] };
  }
}

export interface CloudDraftPushResult {
  /** 服务端采纳的版本时间；网络失败为 0（fail-soft，不提示冲突） */
  savedAt: number;
  /** false = 云端版本比本地已知版本新，调用方必须保留本地草稿 */
  accepted: boolean;
}

/**
 * 上传草稿快照；baseSavedAt 为本地已知云端版本（乐观锁基线），clientSavedAt 取 draft.savedAt。
 * 不传 baseSavedAt 时走服务端旧行为（服务端时间覆盖），兼容旧调用方。
 */
export async function pushCloudDraft<T>(
  kind: CloudDraftKind,
  target: number,
  draft: T & { savedAt: number },
  baseSavedAt?: number,
): Promise<CloudDraftPushResult> {
  try {
    const r = await apiSend<{ savedAt: number; accepted?: boolean }>('PUT', '/api/my/drafts', {
      kind,
      target,
      payload: JSON.stringify(draft),
      /* 只在带基线时上报客户端时间：未传 baseSavedAt 的旧调用方行为完全不变（服务端时间覆盖） */
      ...(baseSavedAt === undefined ? {} : { baseSavedAt, clientSavedAt: draft.savedAt }),
    });
    return { savedAt: Number(r.savedAt) || 0, accepted: r.accepted !== false };
  } catch {
    return { savedAt: 0, accepted: false };
  }
}

/** 删除云端草稿（发布成功后）；失败静默 */
export async function dropCloudDraft(kind: CloudDraftKind, target: number): Promise<void> {
  try {
    await apiSend('DELETE', `/api/my/drafts?${query(kind, target)}`);
  } catch {
    /* 云端删除失败不影响本地已清空 */
  }
}

/** 历史版本条目解析为草稿对象 */
export function parseHistoryDraft<T>(payload: string, savedAt: number): (T & { savedAt: number }) | null {
  return parse<T>(payload, savedAt);
}
