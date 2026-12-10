/**
 * 遥测上报队列的纯逻辑（不依赖 DOM/React，便于在 API 的 vitest 中回归）。
 * 背景：前端每 30s flush 一次，服务端按 vid 冷却 60s；若 flush 先清空队列再无条件丢弃响应，
 * 落在冷却窗口内的那批指标会永久丢失。这里把「取出 / 失败回滚 / 入队裁剪」收敛成可测的纯函数。
 */

/** 入队：超出上限时丢最旧的一条，保证队列有界 */
export function pushItem<T>(queue: T[], item: T, max: number): void {
  if (queue.length >= max) queue.shift();
  queue.push(item);
}

/** 取出准备上报的全部条目（调用方负责在失败时回滚） */
export function drain<T>(queue: T[]): T[] {
  return queue.splice(0, queue.length);
}

/**
 * 回滚：把取出的条目放回队首，再裁剪到上限。
 * 放在队首优先重试；若期间又有新指标入队导致超长，队尾（较新的指标）被裁掉，
 * 遥测本就是尽力而为，优先保住已被服务端明确拒绝的那批。
 */
export function rollback<T>(queue: T[], items: T[], max: number): void {
  queue.unshift(...items.slice(0, max));
  if (queue.length > max) queue.splice(max);
}
