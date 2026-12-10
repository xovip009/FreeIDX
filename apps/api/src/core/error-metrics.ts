/**
 * C3 后端错误率告警：纯分类 + 分钟桶。
 * 写入在 envelope.handleError() 里用 waitUntil 异步落 D1（bbs_backend_error），不阻塞错误响应；
 * 后台 GET /api/admin/error-overview 读聚合。所有写路径 fail-soft，遥测失败绝不影响主流程。
 */
import type { D1b } from './db';

export const ERROR_KINDS = ['budget', 'app', 'unhandled'] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];

/** 错误分类：预算耗尽（可自愈）/ 业务异常（AppError，多为 4xx 语义）/ 未捕获异常（真正 5xx） */
export function errorKindOf(err: unknown, isAppError: boolean, isBudgetError: boolean): ErrorKind {
  if (isBudgetError) return 'budget';
  if (isAppError) return 'app';
  return err instanceof Error && err.name === 'AppError' ? 'app' : 'unhandled';
}

/** 归一化请求路径：去掉查询串，数字 ID 折叠为 :n，避免高基数污染聚合行 */
export function normalizePath(raw: string): string {
  return String(raw ?? '')
    .split('?')[0]!
    .replace(/\/\d+(?=\/|$)/g, '/:n')
    .slice(0, 80);
}

/**
 * fail-soft 写入：按分钟桶 + 类别 + 归一化路径 UPSERT；异常吞掉，不影响错误响应。
 * path 已经过 normalizePath 折叠数字 ID 并截长（D1），高基数受控：路由模式数量级而非 URL 数量级。
 */
export async function recordBackendError(db: D1b, kind: ErrorKind, path: string): Promise<void> {
  try {
    const bucket = Math.floor(Date.now() / 60_000);
    const safePath = normalizePath(path);
    await db
      .prepare(
        `INSERT INTO bbs_backend_error (bucket, kind, path, cnt) VALUES (?, ?, ?, 1)
         ON CONFLICT(bucket, kind, path) DO UPDATE SET cnt = cnt + 1`,
      )
      .bind(bucket, kind, safePath)
      .run();
  } catch {
    /* 遥测失败不影响错误响应 */
  }
}
