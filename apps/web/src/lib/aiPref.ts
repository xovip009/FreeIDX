/**
 * 用户级 AI 偏好（#11）：默认 provider 的读 / 存。
 * 后端端点 GET/POST /ai/pref（KV `aip:{uid}` 持久化，跨设备一致）；
 * 前端在编辑器 / 文章摘要组件挂载时读偏好覆盖全局默认，用户切换 provider 时保存。
 * 与 /ai/chat 同口径：登录态经 loadViewer 校验（非 /api 路径不走 CSRF，多带 token 无害）。
 */
import { apiGet, apiSend } from './api';

export interface AiPref {
  /** 用户偏好的默认 provider id；空串 = 未设置（回退到全局默认 aiDefaultProvider） */
  provider: string;
}

/** 读取用户 AI 偏好；失败（未登录/网络）返回空偏好，绝不让偏好读取影响主流程 */
export async function getAiPref(): Promise<AiPref> {
  try {
    return await apiGet<AiPref>('/ai/pref');
  } catch {
    return { provider: '' };
  }
}

/** 保存用户 AI 偏好（空串=清除，回退全局默认）；失败静默（偏好丢失可容忍） */
export async function saveAiPref(provider: string): Promise<void> {
  try {
    await apiSend<AiPref>('POST', '/ai/pref', { provider });
  } catch {
    /* 保存失败不阻断 UI：下次仍用当前值 */
  }
}
