// 一次性脚本：B2 后台 SEO 回填 UI 词条，幂等写入 10 语 override 的 admin 段。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': {
    admin_seo_rebuild_title: '存量 SEO 静态页回填',
    admin_seo_rebuild_hint: '按主题分批重建搜索引擎静态页（每批 20 条，含面包屑与结构化数据）；未过审主题顺带清除旧产物。进度保存在服务端，刷新页面不丢。',
    admin_seo_rebuild_step: '回填一批',
    admin_seo_rebuild_finished: '已回填完成',
    admin_seo_rebuild_reset: '从头开始',
    admin_seo_rebuild_progress: '游标 {cursor} · 本批 {n} · 累计 {total} · {state}',
    admin_seo_rebuild_done: '回填完成',
    admin_seo_rebuild_pending: '待继续',
    admin_seo_rebuild_skipped: '对象存储不可用，无法回填',
    admin_wide_title: '存量图片中尺寸回填',
    admin_wide_hint: '为旧附件补生成 800px WebP 中尺寸图，供正文响应式图片使用；已在用新上传的附件会跳过。缩放在浏览器完成，每批最多 20 个、批内并发 5。',
    admin_wide_step: '回填一批',
    admin_wide_finished: '已回填完成',
    admin_wide_progress: '游标 {cursor} · 扫描 {scanned} · 成功 {ok} · 失败 {fail} · {state}',
    admin_wide_done: '中尺寸图回填完成：成功 {ok}、失败 {fail}',
    admin_wide_done_short: '完成',
    admin_wide_skipped: '对象存储不可用，无法回填',
  },
  'zh-tw': {
    admin_seo_rebuild_title: '存量 SEO 靜態頁回填',
    admin_seo_rebuild_hint: '依主題分批重建搜尋引擎靜態頁（每批 20 筆，含麵包屑與結構化資料）；未過審主題順帶清除舊產物。進度保存在服務端，重新整理頁面不遺失。',
    admin_seo_rebuild_step: '回填一批',
    admin_seo_rebuild_finished: '已回填完成',
    admin_seo_rebuild_reset: '從頭開始',
    admin_seo_rebuild_progress: '遊標 {cursor} · 本批 {n} · 累計 {total} · {state}',
    admin_seo_rebuild_done: '回填完成',
    admin_seo_rebuild_pending: '待繼續',
    admin_seo_rebuild_skipped: '物件儲存無法使用，無法回填',
  },
  'en-us': {
    admin_seo_rebuild_title: 'Backfill existing SEO pages',
    admin_seo_rebuild_hint: 'Rebuild search-engine pages in batches of 20 threads (breadcrumbs and structured data included); stale pages for unapproved threads are removed. Progress is stored server-side and survives a reload.',
    admin_seo_rebuild_step: 'Rebuild one batch',
    admin_seo_rebuild_finished: 'Backfill complete',
    admin_seo_rebuild_reset: 'Start over',
    admin_seo_rebuild_progress: 'Cursor {cursor} · batch {n} · total {total} · {state}',
    admin_seo_rebuild_done: 'Backfill complete',
    admin_seo_rebuild_pending: 'In progress',
    admin_seo_rebuild_skipped: 'Object storage unavailable; backfill skipped',
  },
  'ja-jp': {
    admin_seo_rebuild_title: '既存 SEO ページの再構築',
    admin_seo_rebuild_hint: 'トピックを 20 件ずつ分割して検索エンジン用ページを再構築します（パンくずと構造化データを含む）。未承認トピックの古い成果物も削除します。進捗はサーバー側に保存され、再読み込み後も保持されます。',
    admin_seo_rebuild_step: '1 バッチ実行',
    admin_seo_rebuild_finished: '再構築完了',
    admin_seo_rebuild_reset: '最初からやり直す',
    admin_seo_rebuild_progress: 'カーソル {cursor} · 今回 {n} · 累計 {total} · {state}',
    admin_seo_rebuild_done: '再構築完了',
    admin_seo_rebuild_pending: '継続が必要',
    admin_seo_rebuild_skipped: 'オブジェクトストレージが利用できないため再構築できません',
  },
  'ko-kr': {
    admin_seo_rebuild_title: '기존 SEO 페이지 재구성',
    admin_seo_rebuild_hint: '주제를 20개씩 나누어 검색 엔진용 페이지를 다시 만듭니다(브레드크럼과 구조화 데이터 포함). 승인되지 않은 주제의 오래된 산출물도 함께 삭제합니다. 진행 상태는 서버에 저장되어 새로 고침 후에도 유지됩니다.',
    admin_seo_rebuild_step: '한 배치 실행',
    admin_seo_rebuild_finished: '재구성 완료',
    admin_seo_rebuild_reset: '처음부터 다시',
    admin_seo_rebuild_progress: '커서 {cursor} · 이번 {n} · 누적 {total} · {state}',
    admin_seo_rebuild_done: '재구성 완료',
    admin_seo_rebuild_pending: '계속 진행 필요',
    admin_seo_rebuild_skipped: '오브젝트 스토리지를 사용할 수 없어 재구성할 수 없습니다',
  },
  'ru-ru': {
    admin_seo_rebuild_title: 'Воссоздание существующих страниц SEO',
    admin_seo_rebuild_hint: 'Повторная генерация страниц для поисковых систем партиями по 20 тем (включая навигационную цепочку и структурированные данные); устаревшие страницы неодобренных тем удаляются. Прогресс хранится на сервере и сохраняется после обновления страницы.',
    admin_seo_rebuild_step: 'Создать партию',
    admin_seo_rebuild_finished: 'Воссоздание завершено',
    admin_seo_rebuild_reset: 'Начать заново',
    admin_seo_rebuild_progress: 'Курсор {cursor} · партия {n} · всего {total} · {state}',
    admin_seo_rebuild_done: 'Воссоздание завершено',
    admin_seo_rebuild_pending: 'Требуется продолжение',
    admin_seo_rebuild_skipped: 'Хранилище объектов недоступно, воссоздание пропущено',
  },
  'th-th': {
    admin_seo_rebuild_title: 'สร้างหน้า SEO เดิมใหม่',
    admin_seo_rebuild_hint: 'สร้างหน้าสำหรับเครื่องมือค้นใหม่เป็นชุดละ 20 หัวข้อ (รวมเส้นทางและข้อมูล Structured Data) และลบหน้าเก่าของหัวข้อที่ยังไม่ผ่านการอนุมัติ ความคืบหน้าจะเก็บไว้ที่เซิร์ฟเวอร์และยังอยู่หลังรีเฟรชหน้า',
    admin_seo_rebuild_step: 'สร้างหนึ่งชุด',
    admin_seo_rebuild_finished: 'สร้างเสร็จแล้ว',
    admin_seo_rebuild_reset: 'เริ่มใหม่ตั้งแต่ต้น',
    admin_seo_rebuild_progress: 'เคอร์เซอร์ {cursor} · ชุดนี้ {n} · รวม {total} · {state}',
    admin_seo_rebuild_done: 'สร้างเสร็จแล้ว',
    admin_seo_rebuild_pending: 'รอดำเนินการต่อ',
    admin_seo_rebuild_skipped: 'ไม่สามารถใช้ Object Storage ได้ จึงไม่สามารถสร้างใหม่ได้',
  },
  'de-de': {
    admin_seo_rebuild_title: 'Bestehende SEO-Seiten neu erstellen',
    admin_seo_rebuild_hint: 'Suchmaschinen-Seiten in Stapeln von 20 Themen neu erstellen (einschließlich Brotkrümeln und strukturierten Daten); veraltete Seiten nicht freigegebener Themen werden entfernt. Der Fortschritt wird serverseitig gespeichert und bleibt nach einem Neuladen erhalten.',
    admin_seo_rebuild_step: 'Einen Stapel erstellen',
    admin_seo_rebuild_finished: 'Neuerstellung abgeschlossen',
    admin_seo_rebuild_reset: 'Von vorn beginnen',
    admin_seo_rebuild_progress: 'Cursor {cursor} · Stapel {n} · gesamt {total} · {state}',
    admin_seo_rebuild_done: 'Neuerstellung abgeschlossen',
    admin_seo_rebuild_pending: 'Fortsetzung erforderlich',
    admin_seo_rebuild_skipped: 'Objektspeicher nicht verfügbar, Neuerstellung übersprungen',
  },
  'fr-fr': {
    admin_seo_rebuild_title: 'Régénérer les pages SEO existantes',
    admin_seo_rebuild_hint: 'Régénère les pages destinées aux moteurs de recherche par lots de 20 sujets (fil d’Ariane et données structurées inclus) ; les anciennes pages des sujets non approuvés sont supprimées. La progression est conservée côté serveur et survit à un rechargement.',
    admin_seo_rebuild_step: 'Traiter un lot',
    admin_seo_rebuild_finished: 'Régénération terminée',
    admin_seo_rebuild_reset: 'Recommencer depuis le début',
    admin_seo_rebuild_progress: 'Curseur {cursor} · lot {n} · total {total} · {state}',
    admin_seo_rebuild_done: 'Régénération terminée',
    admin_seo_rebuild_pending: 'À poursuivre',
    admin_seo_rebuild_skipped: 'Stockage d’objets indisponible, régénération ignorée',
  },
  'es-es': {
    admin_seo_rebuild_title: 'Regenerar páginas SEO existentes',
    admin_seo_rebuild_hint: 'Regenera las páginas para motores de búsqueda en lotes de 20 temas (incluye migas de pan y datos estructurados); las páginas antiguas de temas no aprobados se eliminan. El progreso se guarda en el servidor y se conserva al recargar.',
    admin_seo_rebuild_step: 'Procesar un lote',
    admin_seo_rebuild_finished: 'Regeneración completada',
    admin_seo_rebuild_reset: 'Empezar de nuevo',
    admin_seo_rebuild_progress: 'Cursor {cursor} · lote {n} · total {total} · {state}',
    admin_seo_rebuild_done: 'Regeneración completada',
    admin_seo_rebuild_pending: 'Pendiente de continuar',
    admin_seo_rebuild_skipped: 'Almacenamiento de objetos no disponible; regeneración omitida',
  },
};

/** C1 附件中尺寸回填词条：中文两档单独写，其余 8 语用英文语义等价表述 */
const WIDE_EN = {
  admin_wide_title: 'Backfill medium-size images',
  admin_wide_hint: 'Generate 800px WebP medium images for legacy attachments so article responsive images work; attachments uploaded with the new pipeline are skipped. Scaling runs in the browser, at most 20 per batch with concurrency 5.',
  admin_wide_step: 'Backfill one batch',
  admin_wide_finished: 'Backfill complete',
  admin_wide_progress: 'Cursor {cursor} · scanned {scanned} · ok {ok} · failed {fail} · {state}',
  admin_wide_done: 'Medium-image backfill complete: {ok} succeeded, {fail} failed',
  admin_wide_done_short: 'Done',
  admin_wide_skipped: 'Object storage unavailable; backfill skipped',
};
const WIDE_LOCAL = {
  'en-us': {
    admin_wide_title: 'Backfill medium-size images',
    admin_wide_hint: 'Generate 800px WebP medium images for legacy attachments so article responsive images work; attachments uploaded with the new pipeline are skipped. Scaling runs in the browser, at most 20 per batch with concurrency 5.',
    admin_wide_step: 'Backfill one batch', admin_wide_finished: 'Backfill complete',
    admin_wide_progress: 'Cursor {cursor} · scanned {scanned} · ok {ok} · failed {fail} · {state}',
    admin_wide_done: 'Medium-image backfill complete: {ok} succeeded, {fail} failed',
    admin_wide_done_short: 'Done', admin_wide_skipped: 'Object storage unavailable; backfill skipped',
  },
  'ja-jp': {
    admin_wide_title: '既存画像の中間サイズ補完',
    admin_wide_hint: '古い添付ファイルに 800px WebP の中間サイズを生成し、本文のレスポンシブ画像で使えるようにします。新しいアップロード経由の添付は対象外です。縮小はブラウザーで行い、1 バッチ最大 20 件、並列 5 件です。',
    admin_wide_step: '1 バッチ補完', admin_wide_finished: '補完完了',
    admin_wide_progress: 'カーソル {cursor} · 走査 {scanned} · 成功 {ok} · 失敗 {fail} · {state}',
    admin_wide_done: '中間サイズの補完が完了しました：成功 {ok}、失敗 {fail}',
    admin_wide_done_short: '完了', admin_wide_skipped: 'オブジェクトストレージが利用できないため補完できません',
  },
  'ko-kr': {
    admin_wide_title: '기존 이미지 중간 크기 보완',
    admin_wide_hint: '오래된 첨부 파일에 800px WebP 중간 크기를 만들어 본문 반응형 이미지에서 사용할 수 있게 합니다. 새 업로드 방식의 첨부는 제외됩니다. 크기 조정은 브라우저에서 하며 한 번에 최대 20개, 동시 5개씩 처리합니다.',
    admin_wide_step: '한 배치 보완', admin_wide_finished: '보완 완료',
    admin_wide_progress: '커서 {cursor} · 검사 {scanned} · 성공 {ok} · 실패 {fail} · {state}',
    admin_wide_done: '중간 크기 보완 완료: 성공 {ok}, 실패 {fail}',
    admin_wide_done_short: '완료', admin_wide_skipped: '오브젝트 스토리지를 사용할 수 없어 보완할 수 없습니다',
  },
  'ru-ru': {
    admin_wide_title: 'Добавление средних размеров старых изображений',
    admin_wide_hint: 'Создать WebP среднего размера 800px для старых вложений, чтобы адаптивные изображения в публикациях работали. Вложения, загруженные через новый механизм, пропускаются. Масштабирование выполняется в браузере: не более 20 за партию, параллельно 5.',
    admin_wide_step: 'Обработать партию', admin_wide_finished: 'Добавление завершено',
    admin_wide_progress: 'Курсор {cursor} · проверено {scanned} · успешно {ok} · ошибок {fail} · {state}',
    admin_wide_done: 'Добавление средних размеров завершено: успешно {ok}, ошибок {fail}',
    admin_wide_done_short: 'Готово', admin_wide_skipped: 'Хранилище объектов недоступно, добавление пропущено',
  },
  'th-th': {
    admin_wide_title: 'เติมภาพขนาดกลางสำหรับไฟล์เก่า',
    admin_wide_hint: 'สร้างภาพ WebP ขนาดกลาง 800px สำหรับไฟล์แนบเก่าเพื่อให้ภาพ Responsive ในเนื้อหาทำงานได้ ไฟล์ที่อัปโหลดด้วยวิธีใหม่จะถูกข้าม การปรับขนาดทำในเบราว์เซอร์ ชุดละไม่เกิน 20 ไฟล์ และทำพร้อมกัน 5 ไฟล์',
    admin_wide_step: 'เติมหนึ่งชุด', admin_wide_finished: 'เติมเสร็จแล้ว',
    admin_wide_progress: 'เคอร์เซอร์ {cursor} · ตรวจ {scanned} · สำเร็จ {ok} · ล้มเหลว {fail} · {state}',
    admin_wide_done: 'เติมภาพขนาดกลางเสร็จแล้ว: สำเร็จ {ok}, ล้มเหลว {fail}',
    admin_wide_done_short: 'เสร็จแล้ว', admin_wide_skipped: 'ไม่สามารถใช้ Object Storage ได้ จึงไม่สามารถเติมได้',
  },
  'de-de': {
    admin_wide_title: 'Mittelgroße Bilder nachträglich erzeugen',
    admin_wide_hint: '800px-WebP-Mittelgrößen für alte Anhänge erzeugen, damit responsive Bilder in Beiträgen funktionieren. Über den neuen Upload-Pfad hochgeladene Anhänge werden übersprungen. Die Skalierung läuft im Browser, höchstens 20 pro Stapel mit 5 parallelen Aufgaben.',
    admin_wide_step: 'Einen Stapel erzeugen', admin_wide_finished: 'Erzeugung abgeschlossen',
    admin_wide_progress: 'Cursor {cursor} · geprüft {scanned} · erfolgreich {ok} · fehlgeschlagen {fail} · {state}',
    admin_wide_done: 'Erzeugung der Mittelgrößen abgeschlossen: {ok} erfolgreich, {fail} fehlgeschlagen',
    admin_wide_done_short: 'Fertig', admin_wide_skipped: 'Objektspeicher nicht verfügbar, Erzeugung übersprungen',
  },
  'fr-fr': {
    admin_wide_title: 'Générer les images de taille moyenne manquantes',
    admin_wide_hint: 'Crée des images WebP de 800px pour les anciennes pièces jointes afin que les images adaptatives des articles fonctionnent. Les pièces jointes envoyées via le nouveau circuit sont ignorées. Le redimensionnement se fait dans le navigateur, au plus 20 par lot avec 5 traitements parallèles.',
    admin_wide_step: 'Traiter un lot', admin_wide_finished: 'Génération terminée',
    admin_wide_progress: 'Curseur {cursor} · analysés {scanned} · réussis {ok} · échoués {fail} · {state}',
    admin_wide_done: 'Génération des tailles moyennes terminée : {ok} réussis, {fail} échoués',
    admin_wide_done_short: 'Terminé', admin_wide_skipped: 'Stockage d’objets indisponible, génération ignorée',
  },
  'es-es': {
    admin_wide_title: 'Generar imágenes de tamaño medio pendientes',
    admin_wide_hint: 'Crea imágenes WebP de 800px para archivos adjuntos antiguos para que las imágenes adaptativas de los artículos funcionen. Los adjuntos subidos con el nuevo proceso se omiten. El escalado se hace en el navegador, como máximo 20 por lote con 5 tareas simultáneas.',
    admin_wide_step: 'Procesar un lote', admin_wide_finished: 'Generación completada',
    admin_wide_progress: 'Cursor {cursor} · revisados {scanned} · correctos {ok} · fallidos {fail} · {state}',
    admin_wide_done: 'Generación de tamaños medios completada: {ok} correctos, {fail} fallidos',
    admin_wide_done_short: 'Listo', admin_wide_skipped: 'Almacenamiento de objetos no disponible; generación omitida',
  },
  'zh-tw': {
    admin_wide_title: '存量圖片中尺寸回填',
    admin_wide_hint: '為舊附件補產生 800px WebP 中尺寸圖，供正文響應式圖片使用；已用新上傳流程的附件會略過。縮放在瀏覽器完成，每批最多 20 個、批次並行 5。',
    admin_wide_step: '回填一批', admin_wide_finished: '已回填完成',
    admin_wide_progress: '遊標 {cursor} · 掃描 {scanned} · 成功 {ok} · 失敗 {fail} · {state}',
    admin_wide_done: '中尺寸圖回填完成：成功 {ok}、失敗 {fail}',
    admin_wide_done_short: '完成', admin_wide_skipped: '物件儲存無法使用，無法回填',
  },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const admin = obj.admin ?? (obj.admin = {});
  const wide = WIDE_LOCAL[loc] ?? WIDE_EN;
  for (const [k, v] of Object.entries(T[loc])) if (!(k in admin)) admin[k] = v;
  // C1 键上一轮曾以英文兜底写入，这里以各语译文强制覆盖（仅本脚本拥有的键）
  // zh-cn 的 C1 中文词条已在 T['zh-cn'] 中，不可被 WIDE_EN 覆盖
  if (loc !== 'zh-cn') for (const [k, v] of Object.entries(wide)) admin[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: ${Object.keys(T[loc]).length + Object.keys(wide).length} admin SEO+wide keys`);
}
