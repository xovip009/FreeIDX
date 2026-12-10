// 一次性脚本：C3 后端错误率看板词条插入 10 语 override 的 admin 段（幂等）
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': { admin_perf_backend: '后端错误（按类型）', admin_perf_be_unhandled: '未捕获异常', admin_perf_be_app: '业务异常', admin_perf_be_budget: '预算耗尽' },
  'zh-tw': { admin_perf_backend: '後端錯誤（依類型）', admin_perf_be_unhandled: '未捕獲異常', admin_perf_be_app: '業務異常', admin_perf_be_budget: '配額耗盡' },
  'en-us': { admin_perf_backend: 'Backend errors by type', admin_perf_be_unhandled: 'Uncaught exceptions', admin_perf_be_app: 'Business errors', admin_perf_be_budget: 'Budget exhausted' },
  'ja-jp': { admin_perf_backend: 'バックエンドエラー（種類別）', admin_perf_be_unhandled: '未捕捉例外', admin_perf_be_app: '業務エラー', admin_perf_be_budget: '予算超過' },
  'ko-kr': { admin_perf_backend: '백엔드 오류 (유형별)', admin_perf_be_unhandled: '처리되지 않은 예외', admin_perf_be_app: '비즈니스 오류', admin_perf_be_budget: '예산 소진' },
  'ru-ru': { admin_perf_backend: 'Ошибки сервера по типам', admin_perf_be_unhandled: 'Необработанные исключения', admin_perf_be_app: 'Бизнес-ошибки', admin_perf_be_budget: 'Исчерпание лимита' },
  'th-th': { admin_perf_backend: 'ข้อผิดพลาดฝั่งเซิร์ฟเวอร์ตามประเภท', admin_perf_be_unhandled: 'ข้อยกเว้นที่ไม่ได้จัดการ', admin_perf_be_app: 'ข้อผิดพลาดทางธุรกิจ', admin_perf_be_budget: 'งบประมาณหมด' },
  'de-de': { admin_perf_backend: 'Backend-Fehler nach Typ', admin_perf_be_unhandled: 'Unbehandelte Ausnahmen', admin_perf_be_app: 'Geschäftsfehler', admin_perf_be_budget: 'Budget erschöpft' },
  'fr-fr': { admin_perf_backend: 'Erreurs serveur par type', admin_perf_be_unhandled: 'Exceptions non interceptées', admin_perf_be_app: 'Erreurs métier', admin_perf_be_budget: 'Budget épuisé' },
  'es-es': { admin_perf_backend: 'Errores del servidor por tipo', admin_perf_be_unhandled: 'Excepciones no controladas', admin_perf_be_app: 'Errores de negocio', admin_perf_be_budget: 'Presupuesto agotado' },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const admin = obj.admin ?? (obj.admin = {});
  for (const [k, v] of Object.entries(T[loc])) if (!(k in admin)) admin[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: ${Object.keys(T[loc]).length} admin keys`);
}
