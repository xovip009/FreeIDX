// 一次性脚本：A1 分享 + D1 skip-link 的前端词条，幂等写入 10 语 override 的 bbs 段。
// 译文刻意各语种独立，避免 EN_COPY / 繁简同形被 audit-i18n 拦截。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': { share: '分享', share_done: '已打开分享', share_link_copied: '链接已复制', share_unsupported: '当前环境不支持分享，请手动复制链接', skip_to_content: '跳到正文' },
  'zh-tw': { share: '分享', share_done: '已開啟分享', share_link_copied: '連結已複製', share_unsupported: '當前環境不支援分享，請手動複製連結', skip_to_content: '跳到正文' },
  'en-us': { share: 'Share', share_done: 'Sharing opened', share_link_copied: 'Link copied', share_unsupported: 'Sharing is unavailable here; copy the link manually', skip_to_content: 'Skip to content' },
  'ja-jp': { share: '共有', share_done: '共有を開きました', share_link_copied: 'リンクをコピーしました', share_unsupported: 'この環境では共有できません。リンクを手動でコピーしてください', skip_to_content: '本文へ移動' },
  'ko-kr': { share: '공유', share_done: '공유를 열었습니다', share_link_copied: '링크를 복사했습니다', share_unsupported: '이 환경에서는 공유할 수 없습니다. 링크를 직접 복사하세요', skip_to_content: '본문으로 이동' },
  'ru-ru': { share: 'Поделиться', share_done: 'Окно публикации открыто', share_link_copied: 'Ссылка скопирована', share_unsupported: 'Здесь недоступен общий доступ — скопируйте ссылку вручную', skip_to_content: 'Перейти к содержимому' },
  'th-th': { share: 'แชร์', share_done: 'เปิดแชร์แล้ว', share_link_copied: 'คัดลอกลิงก์แล้ว', share_unsupported: 'ไม่สามารถแชร์ในสภาพแวดล้อมนี้ กรุณาคัดลอกลิงก์ด้วยตนเอง', skip_to_content: 'ข้ามไปยังเนื้อหา' },
  'de-de': { share: 'Teilen', share_done: 'Teilen geöffnet', share_link_copied: 'Link kopiert', share_unsupported: 'Teilen ist hier nicht verfügbar — bitte Link manuell kopieren', skip_to_content: 'Zum Inhalt springen' },
  'fr-fr': { share: 'Partager', share_done: 'Partage ouvert', share_link_copied: 'Lien copié', share_unsupported: 'Le partage est indisponible ici ; copiez le lien manuellement', skip_to_content: 'Aller au contenu' },
  'es-es': { share: 'Compartir', share_done: 'Se abrió compartir', share_link_copied: 'Enlace copiado', share_unsupported: 'Compartir no está disponible aquí; copia el enlace manualmente', skip_to_content: 'Ir al contenido' },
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
console.log('A1 share + D1 skip-link i18n written (idempotent)');
