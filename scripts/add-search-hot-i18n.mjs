// 一次性脚本：B2 热搜词前端词条，幂等写入 10 语 override 的 bbs 段。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': { search_hot: '热门搜索', search_hot_empty: '暂无热搜', search_similar_hint: '你是不是想找：' },
  'zh-tw': { search_hot: '熱門搜尋', search_hot_empty: '暫無熱搜', search_similar_hint: '您是否想找：' },
  'en-us': { search_hot: 'Trending searches', search_hot_empty: 'No trending searches yet', search_similar_hint: 'Did you mean:' },
  'ja-jp': { search_hot: '人気検索', search_hot_empty: '人気検索はまだありません', search_similar_hint: 'もしかして：' },
  'ko-kr': { search_hot: '인기 검색', search_hot_empty: '인기 검색이 없습니다', search_similar_hint: '혹시 찾으시는 단어:' },
  'ru-ru': { search_hot: 'Популярные запросы', search_hot_empty: 'Пока нет популярных запросов', search_similar_hint: 'Возможно, вы искали:' },
  'th-th': { search_hot: 'ค้นหายอดนิยม', search_hot_empty: 'ยังไม่มีคำค้นยอดนิยม', search_similar_hint: 'คุณหมายถึง:' },
  'de-de': { search_hot: 'Beliebte Suchen', search_hot_empty: 'Noch keine beliebten Suchen', search_similar_hint: 'Meinten Sie:' },
  'fr-fr': { search_hot: 'Recherches populaires', search_hot_empty: 'Aucune recherche populaire', search_similar_hint: 'Vouliez-vous dire :' },
  'es-es': { search_hot: 'Búsquedas populares', search_hot_empty: 'Aún no hay búsquedas populares', search_similar_hint: '¿Quizás querías decir:' },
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
console.log('search-hot i18n written (idempotent)');
