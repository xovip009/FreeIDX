/**
 * 遥测访客 ID：Telemetry 采集与 ErrorBoundary 错误上报共用同一 vid。
 * 服务端按 vid 做 60s 冷却，二者共用可避免同一访客的指标被拆成两条队列、互相挤掉冷却窗口。
 * 纯本地随机 ID，不含任何服务端密钥；localStorage 不可用（隐私模式）时回落 'anon'。
 */
const VID_KEY = 'freeidx_telemetry_vid';

export function visitorId(): string {
  try {
    const cached = localStorage.getItem(VID_KEY);
    if (cached) return cached;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(VID_KEY, hex);
    return hex;
  } catch {
    return 'anon';
  }
}
