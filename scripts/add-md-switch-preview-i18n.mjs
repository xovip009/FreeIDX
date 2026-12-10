// 一次性脚本：模式切换「预览确认」前端词条，幂等写入 10 语 override 的 bbs 段。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': {
    md_switch_preview_title: '切换前预览',
    md_switch_to_md_hint: '切换到 Markdown 源码前，请先确认转换结果。确认后才会替换当前内容，取消则保持原样不动。',
    md_switch_to_rich_hint: '切换到富文本前，请先预览渲染效果。确认后才会替换当前内容，取消则保持原样不动。',
    md_switch_confirm: '确认切换',
    md_switch_hotkey_hint: '快捷键：{combo}（先预览再确认）',
  },
  'zh-tw': {
    md_switch_preview_title: '切換前預覽',
    md_switch_to_md_hint: '切換到 Markdown 原始碼前，請先確認轉換結果。確認後才會取代目前內容，取消則保持原樣不動。',
    md_switch_to_rich_hint: '切換到所見即所得編輯器前，請先預覽渲染效果。確認後才會取代目前內容，取消則保持原樣不動。',
    md_switch_confirm: '確認切換',
    md_switch_hotkey_hint: '快捷鍵：{combo}（先預覽再確認）',
  },
  'en-us': {
    md_switch_preview_title: 'Preview before switching',
    md_switch_to_md_hint: 'Before switching to Markdown source, review the converted text. Your current content is replaced only after you confirm; cancel leaves it untouched.',
    md_switch_to_rich_hint: 'Before switching to the rich text editor, preview how the content will render. Your current content is replaced only after you confirm; cancel leaves it untouched.',
    md_switch_confirm: 'Confirm switch',
    md_switch_hotkey_hint: 'Shortcut: {combo} (preview first, then confirm)',
  },
  'ja-jp': {
    md_switch_preview_title: '切り替え前のプレビュー',
    md_switch_to_md_hint: 'Markdown ソースに切り替える前に、変換結果をご確認ください。確定すると現在の内容が置き換えられます。キャンセルすると内容はそのままです。',
    md_switch_to_rich_hint: 'リッチテキストに切り替える前に、表示結果をプレビューしてください。確定すると現在の内容が置き換えられます。キャンセルすると内容はそのままです。',
    md_switch_confirm: '切り替えを確定',
    md_switch_hotkey_hint: 'ショートカット：{combo}（プレビューしてから確定）',
  },
  'ko-kr': {
    md_switch_preview_title: '전환 전 미리 보기',
    md_switch_to_md_hint: 'Markdown 소스로 전환하기 전에 변환 결과를 확인하세요. 확인하면 현재 내용이 교체되며, 취소하면 내용이 그대로 유지됩니다.',
    md_switch_to_rich_hint: '리치 텍스트로 전환하기 전에 렌더링 결과를 미리 보세요. 확인하면 현재 내용이 교체되며, 취소하면 내용이 그대로 유지됩니다.',
    md_switch_confirm: '전환 확인',
    md_switch_hotkey_hint: '단축키: {combo} (미리 본 후 확인)',
  },
  'ru-ru': {
    md_switch_preview_title: 'Предпросмотр перед переключением',
    md_switch_to_md_hint: 'Перед переключением в исходный Markdown проверьте результат преобразования. Текущее содержимое заменится только после подтверждения; при отмене оно останется без изменений.',
    md_switch_to_rich_hint: 'Перед переключением в визуальный редактор посмотрите, как будет выглядеть текст. Текущее содержимое заменится только после подтверждения; при отмене оно останется без изменений.',
    md_switch_confirm: 'Подтвердить переключение',
    md_switch_hotkey_hint: 'Горячие клавиши: {combo} (сначала предпросмотр, затем подтверждение)',
  },
  'th-th': {
    md_switch_preview_title: 'ดูตัวอย่างก่อนสลับ',
    md_switch_to_md_hint: 'ก่อนสลับไปเป็นซอร์ส Markdown โปรดตรวจสอบผลการแปลง เนื้อหาปัจจุบันจะถูกแทนที่ก็ต่อเมื่อคุณยืนยัน หากยกเลิกเนื้อหาจะคงเดิม',
    md_switch_to_rich_hint: 'ก่อนสลับไปเป็นตัวแก้ไขแบบเห็นภาพ โปรดดูตัวอย่างผลการแสดงผล เนื้อหาปัจจุบันจะถูกแทนที่ก็ต่อเมื่อคุณยืนยัน หากยกเลิกเนื้อหาจะคงเดิม',
    md_switch_confirm: 'ยืนยันการสลับ',
    md_switch_hotkey_hint: 'ทางลัด: {combo} (ดูตัวอย่างก่อน ยืนยันทีหลัง)',
  },
  'de-de': {
    md_switch_preview_title: 'Vorschau vor dem Wechseln',
    md_switch_to_md_hint: 'Prüfen Sie vor dem Wechsel in den Markdown-Quelltext das Ergebnis der Umwandlung. Der aktuelle Inhalt wird erst nach Ihrer Bestätigung ersetzt; bei Abbruch bleibt er unverändert.',
    md_switch_to_rich_hint: 'Sehen Sie sich vor dem Wechsel in den Rich-Text-Editor an, wie der Inhalt dargestellt wird. Der aktuelle Inhalt wird erst nach Ihrer Bestätigung ersetzt; bei Abbruch bleibt er unverändert.',
    md_switch_confirm: 'Wechsel bestätigen',
    md_switch_hotkey_hint: 'Tastenkürzel: {combo} (zuerst Vorschau, dann bestätigen)',
  },
  'fr-fr': {
    md_switch_preview_title: 'Aperçu avant bascule',
    md_switch_to_md_hint: "Avant de passer à la source Markdown, vérifiez le résultat de la conversion. Votre contenu actuel ne sera remplacé qu'après confirmation ; une annulation le laisse inchangé.",
    md_switch_to_rich_hint: "Avant de passer à l'éditeur enrichi, prévisualisez le rendu du contenu. Votre contenu actuel ne sera remplacé qu'après confirmation ; une annulation le laisse inchangé.",
    md_switch_confirm: 'Confirmer la bascule',
    md_switch_hotkey_hint: "Raccourci : {combo} (aperçu d'abord, confirmation ensuite)",
  },
  'es-es': {
    md_switch_preview_title: 'Vista previa antes de cambiar',
    md_switch_to_md_hint: 'Antes de cambiar al código fuente Markdown, revisa el resultado de la conversión. Tu contenido actual solo se reemplazará después de confirmar; si cancelas, se mantendrá sin cambios.',
    md_switch_to_rich_hint: 'Antes de cambiar al editor de texto enriquecido, previsualiza cómo se mostrará el contenido. Tu contenido actual solo se reemplazará después de confirmar; si cancelas, se mantendrá sin cambios.',
    md_switch_confirm: 'Confirmar cambio',
    md_switch_hotkey_hint: 'Atajo: {combo} (primero vista previa, luego confirmar)',
  },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const bbs = obj.bbs ?? (obj.bbs = {});
  for (const [k, v] of Object.entries(T[loc])) if (!(k in bbs)) bbs[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: ${Object.keys(T[loc]).length} md-switch keys`);
}
