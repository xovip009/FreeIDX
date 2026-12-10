// 一次性脚本：F2 主题榜日/月维度的前端词条，幂等写入 10 语 override 的 bbs 段。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': { day_rank: '日排行', month_rank: '月排行' },
  'zh-tw': { day_rank: '日排行', month_rank: '月排行' },
  'en-us': { day_rank: 'Daily Rank', month_rank: 'Monthly Rank' },
  'ja-jp': { day_rank: 'デイリーランキング', month_rank: 'マンスリーランキング' },
  'ko-kr': { day_rank: '일간 순위', month_rank: '월간 순위' },
  'ru-ru': { day_rank: 'Дневной рейтинг', month_rank: 'Месячный рейтинг' },
  'th-th': { day_rank: 'อันดับรายวัน', month_rank: 'อันดับรายเดือน' },
  'de-de': { day_rank: 'Tagesrang', month_rank: 'Monatsrang' },
  'fr-fr': { day_rank: 'Classement du jour', month_rank: 'Classement du mois' },
  'es-es': { day_rank: 'Ranking diario', month_rank: 'Ranking mensual' },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  obj.bbs ??= {};
  let changed = false;
  for (const [k, v] of Object.entries(T[loc])) {
    if (!(k in obj.bbs)) { obj.bbs[k] = v; changed = true; }
  }
  if (changed) writeFileSync(p, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}
console.log('rank day/month i18n written (idempotent)');
