// 一次性脚本：v2.9.17 新增词条插入 10 语 override（幂等）
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const BBS = {
  'zh-cn': { order_reconciling_hint: '支付成功，权益仍在确认中，请稍后刷新。', order_refresh: '刷新状态', search_history_truncated_hint: '搜索历史仅保留前 {n} 个字符。' },
  'zh-tw': { order_reconciling_hint: '付款成功，權益仍在確認中，請稍後重新整理。', order_refresh: '重新整理狀態', search_history_truncated_hint: '搜尋歷史僅保留前 {n} 個字元。' },
  'en-us': { order_reconciling_hint: 'Payment received. Entitlement is still being confirmed; refresh later.', order_refresh: 'Refresh status', search_history_truncated_hint: 'Search history keeps only the first {n} characters.' },
  'ja-jp': { order_reconciling_hint: '支払い完了です。特典の確認中です。しばらくしてから更新してください。', order_refresh: '状態を更新', search_history_truncated_hint: '検索履歴は先頭 {n} 文字のみ保存されます。' },
  'ko-kr': { order_reconciling_hint: '결제가 완료되었으며 혜택을 확인 중입니다. 잠시 후 새로고침하세요.', order_refresh: '상태 새로고침', search_history_truncated_hint: '검색 기록은 앞 {n}자만 저장됩니다.' },
  'ru-ru': { order_reconciling_hint: 'Платёж принят, права ещё подтверждаются. Обновите страницу позже.', order_refresh: 'Обновить статус', search_history_truncated_hint: 'В истории поиска сохраняется только первые {n} символов.' },
  'th-th': { order_reconciling_hint: 'ชำระเงินแล้ว กำลังยืนยันสิทธิ์ กรุณารีเฟรชภายหลัง', order_refresh: 'รีเฟรชสถานะ', search_history_truncated_hint: 'ประวัติการค้นหาเก็บเฉพาะ {n} อักขระแรก' },
  'de-de': { order_reconciling_hint: 'Zahlung eingegangen. Berechtigung wird noch bestätigt – später aktualisieren.', order_refresh: 'Status aktualisieren', search_history_truncated_hint: 'Im Suchverlauf werden nur die ersten {n} Zeichen gespeichert.' },
  'fr-fr': { order_reconciling_hint: 'Paiement reçu. L’accès est encore en cours de validation ; actualisez plus tard.', order_refresh: 'Actualiser le statut', search_history_truncated_hint: 'L’historique ne conserve que les {n} premiers caractères.' },
  'es-es': { order_reconciling_hint: 'Pago recibido. La权益 aún se está confirmando; actualiza más tarde.', order_refresh: 'Actualizar estado', search_history_truncated_hint: 'El historial solo guarda los primeros {n} caracteres.' },
};
// 西语漏译修正（避免中文混入）
BBS['es-es'].order_reconciling_hint = 'Pago recibido. La licencia aún se está confirmando; actualiza más tarde.';

const ADMIN = {
  'zh-cn': { admin_perf_top_paths: '热点路径 TOP 10', admin_perf_path: '路径' },
  'zh-tw': { admin_perf_top_paths: '熱點路徑 TOP 10', admin_perf_path: '路徑' },
  'en-us': { admin_perf_top_paths: 'Top 10 hot paths', admin_perf_path: 'Path' },
  'ja-jp': { admin_perf_top_paths: 'ホットパス TOP 10', admin_perf_path: 'パス' },
  'ko-kr': { admin_perf_top_paths: '인기 경로 TOP 10', admin_perf_path: '경로' },
  'ru-ru': { admin_perf_top_paths: 'Топ-10 горячих путей', admin_perf_path: 'Путь' },
  'th-th': { admin_perf_top_paths: 'เส้นทางยอดฮิต TOP 10', admin_perf_path: 'เส้นทาง' },
  'de-de': { admin_perf_top_paths: 'Top-10-Hotpaths', admin_perf_path: 'Pfad' },
  'fr-fr': { admin_perf_top_paths: 'Top 10 des chemins les plus actifs', admin_perf_path: 'Chemin' },
  'es-es': { admin_perf_top_paths: 'Top 10 de rutas más activas', admin_perf_path: 'Ruta' },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const bbs = obj.bbs ?? (obj.bbs = {});
  const admin = obj.admin ?? (obj.admin = {});
  for (const [k, v] of Object.entries(BBS[loc])) if (!(k in bbs)) bbs[k] = v;
  for (const [k, v] of Object.entries(ADMIN[loc])) if (!(k in admin)) admin[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: 5 keys`);
}
