// 一次性脚本：给 10 语 override 的 admin 段插入 B3 角色 / B4 工作台词条（幂等）
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': {
    admin_staff_title: '后台角色', admin_staff_grant: '新增授权', admin_staff_role: '角色',
    admin_staff_moderator: '版主', admin_staff_ops: '运营', admin_staff_super: '超级版主',
    admin_staff_forum: '版块 ID（0=全站）', admin_staff_all: '全站', admin_staff_saved: '授权成功',
    admin_staff_status: '状态', admin_staff_time: '授权时间', admin_staff_enabled: '启用',
    admin_staff_disabled: '停用', admin_staff_enable: '启用', admin_staff_disable: '停用',
    admin_workbench_title: '统一审核工作台', admin_workbench_hint: '聚合主题、回帖、用户与举报待审队列；处理请进入对应页面。',
    admin_workbench_all: '全部', admin_workbench_thread: '主题', admin_workbench_post: '回帖',
    admin_workbench_user: '用户', admin_workbench_report: '举报', admin_workbench_type: '类型',
    admin_workbench_summary: '摘要', admin_workbench_forum: '版块', admin_workbench_time: '时间',
    admin_workbench_handle: '处理', admin_workbench_empty: '暂无待审内容',
  },
  'zh-tw': {
    admin_staff_title: '後台角色', admin_staff_grant: '新增授權', admin_staff_role: '角色',
    admin_staff_moderator: '版主', admin_staff_ops: '營運', admin_staff_super: '超級版主',
    admin_staff_forum: '版塊 ID（0=全站）', admin_staff_all: '全站', admin_staff_saved: '授權成功',
    admin_staff_status: '狀態', admin_staff_time: '授權時間', admin_staff_enabled: '啟用',
    admin_staff_disabled: '停用', admin_staff_enable: '啟用', admin_staff_disable: '停用',
    admin_workbench_title: '統一審核工作台', admin_workbench_hint: '彙整主題、回帖、使用者與檢舉待審佇列；處理請進入對應頁面。',
    admin_workbench_all: '全部', admin_workbench_thread: '主題', admin_workbench_post: '回帖',
    admin_workbench_user: '使用者', admin_workbench_report: '檢舉', admin_workbench_type: '類型',
    admin_workbench_summary: '摘要', admin_workbench_forum: '版塊', admin_workbench_time: '時間',
    admin_workbench_handle: '處理', admin_workbench_empty: '暫無待審內容',
  },
  'en-us': {
    admin_staff_title: 'Staff roles', admin_staff_grant: 'Grant role', admin_staff_role: 'Role',
    admin_staff_moderator: 'Moderator', admin_staff_ops: 'Operator', admin_staff_super: 'Super moderator',
    admin_staff_forum: 'Forum ID (0 = site-wide)', admin_staff_all: 'Site-wide', admin_staff_saved: 'Role granted',
    admin_staff_status: 'Status', admin_staff_time: 'Granted at', admin_staff_enabled: 'Active',
    admin_staff_disabled: 'Disabled', admin_staff_enable: 'Enable', admin_staff_disable: 'Disable',
    admin_workbench_title: 'Unified moderation workbench', admin_workbench_hint: 'Threads, posts, users and reports pending review. Use the linked pages to take action.',
    admin_workbench_all: 'All', admin_workbench_thread: 'Threads', admin_workbench_post: 'Posts',
    admin_workbench_user: 'Users', admin_workbench_report: 'Reports', admin_workbench_type: 'Type',
    admin_workbench_summary: 'Summary', admin_workbench_forum: 'Forum', admin_workbench_time: 'Time',
    admin_workbench_handle: 'Review', admin_workbench_empty: 'Nothing pending review',
  },
  'ja-jp': {
    admin_staff_title: 'スタッフ権限', admin_staff_grant: '権限を付与', admin_staff_role: '役割',
    admin_staff_moderator: 'モデレーター', admin_staff_ops: '運用担当', admin_staff_super: 'スーパーモデレーター',
    admin_staff_forum: 'フォーラム ID（0 = サイト全体）', admin_staff_all: 'サイト全体', admin_staff_saved: '権限を付与しました',
    admin_staff_status: '状態', admin_staff_time: '付与日時', admin_staff_enabled: '有効',
    admin_staff_disabled: '無効', admin_staff_enable: '有効にする', admin_staff_disable: '無効にする',
    admin_workbench_title: '統合審査ワークベンチ', admin_workbench_hint: 'スレッド・返信・ユーザー・通報の未審査キュー。処理は各ページから行ってください。',
    admin_workbench_all: 'すべて', admin_workbench_thread: 'スレッド', admin_workbench_post: '返信',
    admin_workbench_user: 'ユーザー', admin_workbench_report: '通報', admin_workbench_type: '種類',
    admin_workbench_summary: '概要', admin_workbench_forum: 'フォーラム', admin_workbench_time: '日時',
    admin_workbench_handle: '処理', admin_workbench_empty: '未審査の項目はありません',
  },
  'ko-kr': {
    admin_staff_title: '관리자 권한', admin_staff_grant: '권한 부여', admin_staff_role: '역할',
    admin_staff_moderator: '모더레이터', admin_staff_ops: '운영자', admin_staff_super: '수석 모더레이터',
    admin_staff_forum: '게시판 ID (0 = 전체 사이트)', admin_staff_all: '전체 사이트', admin_staff_saved: '권한이 부여되었습니다',
    admin_staff_status: '상태', admin_staff_time: '부여 시각', admin_staff_enabled: '활성',
    admin_staff_disabled: '비활성', admin_staff_enable: '활성화', admin_staff_disable: '비활성화',
    admin_workbench_title: '통합 심사 워크벤치', admin_workbench_hint: '게시글, 답글, 사용자, 신고 심사 대기를 모아 보여줍니다. 처리는 해당 페이지에서 하세요.',
    admin_workbench_all: '전체', admin_workbench_thread: '게시글', admin_workbench_post: '답글',
    admin_workbench_user: '사용자', admin_workbench_report: '신고', admin_workbench_type: '유형',
    admin_workbench_summary: '요약', admin_workbench_forum: '게시판', admin_workbench_time: '시간',
    admin_workbench_handle: '처리', admin_workbench_empty: '심사 대기 항목이 없습니다',
  },
  'ru-ru': {
    admin_staff_title: 'Роли персонала', admin_staff_grant: 'Назначить роль', admin_staff_role: 'Роль',
    admin_staff_moderator: 'Модератор', admin_staff_ops: 'Оператор', admin_staff_super: 'Старший модератор',
    admin_staff_forum: 'ID раздела (0 = весь сайт)', admin_staff_all: 'Весь сайт', admin_staff_saved: 'Роль назначена',
    admin_staff_status: 'Статус', admin_staff_time: 'Время назначения', admin_staff_enabled: 'Активна',
    admin_staff_disabled: 'Отключена', admin_staff_enable: 'Включить', admin_staff_disable: 'Отключить',
    admin_workbench_title: 'Единый центр модерации', admin_workbench_hint: 'Очереди тем, ответов, пользователей и жалоб на проверке. Действия выполняйте на соответствующих страницах.',
    admin_workbench_all: 'Все', admin_workbench_thread: 'Темы', admin_workbench_post: 'Ответы',
    admin_workbench_user: 'Пользователи', admin_workbench_report: 'Жалобы', admin_workbench_type: 'Тип',
    admin_workbench_summary: 'Кратко', admin_workbench_forum: 'Раздел', admin_workbench_time: 'Время',
    admin_workbench_handle: 'Проверить', admin_workbench_empty: 'Нет материалов на проверке',
  },
  'th-th': {
    admin_staff_title: 'บทบาทผู้ดูแล', admin_staff_grant: 'มอบบทบาท', admin_staff_role: 'บทบาท',
    admin_staff_moderator: 'ผู้ดูแลกระทู้', admin_staff_ops: 'เจ้าหน้าที่', admin_staff_super: 'ผู้ดูแลอาวุโส',
    admin_staff_forum: 'รหัสฟอรั่ม (0 = ทั้งไซต์)', admin_staff_all: 'ทั้งไซต์', admin_staff_saved: 'มอบบทบาทแล้ว',
    admin_staff_status: 'สถานะ', admin_staff_time: 'เวลาที่มอบ', admin_staff_enabled: 'เปิดใช้งาน',
    admin_staff_disabled: 'ปิดใช้งาน', admin_staff_enable: 'เปิดใช้งาน', admin_staff_disable: 'ปิดใช้งาน',
    admin_workbench_title: 'ศูนย์ตรวจสอบรวม', admin_workbench_hint: 'รวมคิวกระทู้ ความเห็น ผู้ใช้ และรายงานที่รอตรวจสอบ ดำเนินการในหน้าที่เกี่ยวข้อง',
    admin_workbench_all: 'ทั้งหมด', admin_workbench_thread: 'กระทู้', admin_workbench_post: 'ความเห็น',
    admin_workbench_user: 'ผู้ใช้', admin_workbench_report: 'รายงาน', admin_workbench_type: 'ประเภท',
    admin_workbench_summary: 'สรุป', admin_workbench_forum: 'ฟอรั่ม', admin_workbench_time: 'เวลา',
    admin_workbench_handle: 'ตรวจสอบ', admin_workbench_empty: 'ไม่มีรายการรอตรวจสอบ',
  },
  'de-de': {
    admin_staff_title: 'Mitarbeiterrollen', admin_staff_grant: 'Rolle zuweisen', admin_staff_role: 'Rolle',
    admin_staff_moderator: 'Moderator', admin_staff_ops: 'Betreiber', admin_staff_super: 'Senior-Moderator',
    admin_staff_forum: 'Forum-ID (0 = gesamte Website)', admin_staff_all: 'Gesamte Website', admin_staff_saved: 'Rolle zugewiesen',
    admin_staff_status: 'Status', admin_staff_time: 'Zugewiesen am', admin_staff_enabled: 'Aktiv',
    admin_staff_disabled: 'Deaktiviert', admin_staff_enable: 'Aktivieren', admin_staff_disable: 'Deaktivieren',
    admin_workbench_title: 'Zentrale Moderationsübersicht', admin_workbench_hint: 'Themen, Beiträge, Benutzer und Meldungen in Prüfung. Bearbeitung erfolgt auf den jeweiligen Seiten.',
    admin_workbench_all: 'Alle', admin_workbench_thread: 'Themen', admin_workbench_post: 'Beiträge',
    admin_workbench_user: 'Benutzer', admin_workbench_report: 'Meldungen', admin_workbench_type: 'Typ',
    admin_workbench_summary: 'Zusammenfassung', admin_workbench_forum: 'Forum', admin_workbench_time: 'Zeit',
    admin_workbench_handle: 'Prüfen', admin_workbench_empty: 'Keine Einträge in Prüfung',
  },
  'fr-fr': {
    admin_staff_title: 'Rôles du personnel', admin_staff_grant: 'Attribuer un rôle', admin_staff_role: 'Rôle',
    admin_staff_moderator: 'Modérateur', admin_staff_ops: 'Opérateur', admin_staff_super: 'Super modérateur',
    admin_staff_forum: 'ID du forum (0 = tout le site)', admin_staff_all: 'Tout le site', admin_staff_saved: 'Rôle attribué',
    admin_staff_status: 'Statut', admin_staff_time: 'Attribué le', admin_staff_enabled: 'Actif',
    admin_staff_disabled: 'Désactivé', admin_staff_enable: 'Activer', admin_staff_disable: 'Désactiver',
    admin_workbench_title: 'Tableau de modération unifié', admin_workbench_hint: 'Files de sujets, réponses, utilisateurs et signalements à modérer. Traitez-les sur les pages dédiées.',
    admin_workbench_all: 'Tout', admin_workbench_thread: 'Sujets', admin_workbench_post: 'Réponses',
    admin_workbench_user: 'Utilisateurs', admin_workbench_report: 'Signalements', admin_workbench_type: 'Type',
    admin_workbench_summary: 'Résumé', admin_workbench_forum: 'Forum', admin_workbench_time: 'Date',
    admin_workbench_handle: 'Traiter', admin_workbench_empty: 'Aucun élément à modérer',
  },
  'es-es': {
    admin_staff_title: 'Roles del personal', admin_staff_grant: 'Asignar rol', admin_staff_role: 'Rol',
    admin_staff_moderator: 'Moderador', admin_staff_ops: 'Operador', admin_staff_super: 'Supermoderador',
    admin_staff_forum: 'ID del foro (0 = todo el sitio)', admin_staff_all: 'Todo el sitio', admin_staff_saved: 'Rol asignado',
    admin_staff_status: 'Estado', admin_staff_time: 'Asignado el', admin_staff_enabled: 'Activo',
    admin_staff_disabled: 'Desactivado', admin_staff_enable: 'Activar', admin_staff_disable: 'Desactivar',
    admin_workbench_title: 'Panel unificado de moderación', admin_workbench_hint: 'Colas de temas, respuestas, usuarios y reportes pendientes. Gestiona cada una en su página correspondiente.',
    admin_workbench_all: 'Todo', admin_workbench_thread: 'Temas', admin_workbench_post: 'Respuestas',
    admin_workbench_user: 'Usuarios', admin_workbench_report: 'Reportes', admin_workbench_type: 'Tipo',
    admin_workbench_summary: 'Resumen', admin_workbench_forum: 'Foro', admin_workbench_time: 'Fecha',
    admin_workbench_handle: 'Gestionar', admin_workbench_empty: 'No hay elementos pendientes',
  },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const admin = obj.admin ?? (obj.admin = {});
  for (const [k, v] of Object.entries(T[loc])) if (!(k in admin)) admin[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: ${Object.keys(T[loc]).length} admin keys`);
}
