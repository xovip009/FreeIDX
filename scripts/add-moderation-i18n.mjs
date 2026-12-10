// 一次性脚本：B2 词库后台 UI 词条插入 10 语 override 的 admin 段（幂等）
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': { admin_moderation_word_add: '新增敏感词', admin_moderation_word_search: '搜索词', admin_moderation_word_word: '敏感词', admin_moderation_word_note: '备注', admin_moderation_word_level: '级别', admin_moderation_word_added: '敏感词已添加', admin_moderation_word_removed: '敏感词已删除', admin_moderation_word_high: '严格', admin_moderation_word_normal: '普通', admin_moderation_word_hits: '命中日志', admin_moderation_word_scene: '场景' },
  'zh-tw': { admin_moderation_word_add: '新增敏感詞', admin_moderation_word_search: '搜尋詞', admin_moderation_word_word: '敏感詞', admin_moderation_word_note: '備註', admin_moderation_word_level: '級別', admin_moderation_word_added: '敏感詞已新增', admin_moderation_word_removed: '敏感詞已刪除', admin_moderation_word_high: '嚴格', admin_moderation_word_normal: '一般', admin_moderation_word_hits: '命中日誌', admin_moderation_word_scene: '場景' },
  'en-us': { admin_moderation_word_add: 'Add blocked word', admin_moderation_word_search: 'Search word', admin_moderation_word_word: 'Word', admin_moderation_word_note: 'Note', admin_moderation_word_level: 'Level', admin_moderation_word_added: 'Blocked word added', admin_moderation_word_removed: 'Blocked word deleted', admin_moderation_word_high: 'Strict', admin_moderation_word_normal: 'Normal', admin_moderation_word_hits: 'Hit log', admin_moderation_word_scene: 'Scene' },
  'ja-jp': { admin_moderation_word_add: '禁止語を追加', admin_moderation_word_search: '語句を検索', admin_moderation_word_word: '禁止語', admin_moderation_word_note: 'メモ', admin_moderation_word_level: 'レベル', admin_moderation_word_added: '禁止語を追加しました', admin_moderation_word_removed: '禁止語を削除しました', admin_moderation_word_high: '厳格', admin_moderation_word_normal: '通常', admin_moderation_word_hits: '検出ログ', admin_moderation_word_scene: '場面' },
  'ko-kr': { admin_moderation_word_add: '금지어 추가', admin_moderation_word_search: '단어 검색', admin_moderation_word_word: '금지어', admin_moderation_word_note: '메모', admin_moderation_word_level: '수준', admin_moderation_word_added: '금지어가 추가되었습니다', admin_moderation_word_removed: '금지어가 삭제되었습니다', admin_moderation_word_high: '엄격', admin_moderation_word_normal: '보통', admin_moderation_word_hits: '적중 기록', admin_moderation_word_scene: '장면' },
  'ru-ru': { admin_moderation_word_add: 'Добавить запрещённое слово', admin_moderation_word_search: 'Поиск слова', admin_moderation_word_word: 'Слово', admin_moderation_word_note: 'Примечание', admin_moderation_word_level: 'Уровень', admin_moderation_word_added: 'Слово добавлено', admin_moderation_word_removed: 'Слово удалено', admin_moderation_word_high: 'Строгий', admin_moderation_word_normal: 'Обычный', admin_moderation_word_hits: 'Журнал срабатываний', admin_moderation_word_scene: 'Сцена' },
  'th-th': { admin_moderation_word_add: 'เพิ่มคำต้องห้าม', admin_moderation_word_search: 'ค้นหาคำ', admin_moderation_word_word: 'คำต้องห้าม', admin_moderation_word_note: 'หมายเหตุ', admin_moderation_word_level: 'ระดับ', admin_moderation_word_added: 'เพิ่มคำต้องห้ามแล้ว', admin_moderation_word_removed: 'ลบคำต้องห้ามแล้ว', admin_moderation_word_high: 'เข้มงวด', admin_moderation_word_normal: 'ปกติ', admin_moderation_word_hits: 'บันทึกการตรวจพบ', admin_moderation_word_scene: 'สถานการณ์' },
  'de-de': { admin_moderation_word_add: 'Gesperrtes Wort hinzufügen', admin_moderation_word_search: 'Wort suchen', admin_moderation_word_word: 'Wort', admin_moderation_word_note: 'Notiz', admin_moderation_word_level: 'Stufe', admin_moderation_word_added: 'Wort hinzugefügt', admin_moderation_word_removed: 'Wort gelöscht', admin_moderation_word_high: 'Streng', admin_moderation_word_normal: 'Normal', admin_moderation_word_hits: 'Trefferprotokoll', admin_moderation_word_scene: 'Szene' },
  'fr-fr': { admin_moderation_word_add: 'Ajouter un mot bloqué', admin_moderation_word_search: 'Rechercher un mot', admin_moderation_word_word: 'Mot', admin_moderation_word_note: 'Note', admin_moderation_word_level: 'Niveau', admin_moderation_word_added: 'Mot ajouté', admin_moderation_word_removed: 'Mot supprimé', admin_moderation_word_high: 'Strict', admin_moderation_word_normal: 'Normal', admin_moderation_word_hits: 'Journal des détections', admin_moderation_word_scene: 'Scène' },
  'es-es': { admin_moderation_word_add: 'Añadir palabra bloqueada', admin_moderation_word_search: 'Buscar palabra', admin_moderation_word_word: 'Palabra', admin_moderation_word_note: 'Nota', admin_moderation_word_level: 'Nivel', admin_moderation_word_added: 'Palabra añadida', admin_moderation_word_removed: 'Palabra eliminada', admin_moderation_word_high: 'Estricto', admin_moderation_word_normal: 'Normal', admin_moderation_word_hits: 'Registro de coincidencias', admin_moderation_word_scene: 'Escena' },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const admin = obj.admin ?? (obj.admin = {});
  for (const [k, v] of Object.entries(T[loc])) if (!(k in admin)) admin[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: ${Object.keys(T[loc]).length} admin keys`);
}
