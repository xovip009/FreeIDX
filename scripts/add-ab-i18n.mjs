// 一次性脚本：A+B 组前端词条（两步验证 / 密码强度 / 设备管理）幂等写入 10 语 override 的 bbs 段。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': {
    mfa_title: '两步验证', mfa_desc: '登录时需额外输入验证器 App 生成的 6 位码，提升账号安全。',
    mfa_secret: '密钥', mfa_secret_hint: '请在验证器 App 中添加此密钥，或扫描二维码', mfa_code: '验证码',
    mfa_code_placeholder: '输入 6 位验证码', mfa_enable: '开启两步验证', mfa_disable: '关闭两步验证',
    mfa_recovery_title: '请保存恢复码', mfa_recovery_hint: '以下恢复码仅显示一次，每个只能用一次。请妥善保存，用于无法使用验证器时登录。',
    mfa_verify_title: '两步验证', mfa_verify_hint: '请输入验证器 App 的 6 位码，或一次性恢复码',
    mfa_status_on: '已开启', mfa_status_off: '未开启', mfa_disabled_hint: '关闭需验证密码与当前验证码',
    pwd_strength: '密码强度', pwd_strength_0: '过弱', pwd_strength_1: '一般', pwd_strength_2: '良好', pwd_strength_3: '强',
    pwd_weak_hint: '至少 8 位，且包含字母和数字',
    sessions_title: '登录设备', sessions_hint: '管理已登录的设备，可将其它设备下线', sessions_current: '当前设备',
    sessions_kick: '下线', sessions_empty: '暂无登录记录', sessions_ip: 'IP', sessions_last: '最近活动',
  },
  'zh-tw': {
    mfa_title: '兩步驟驗證', mfa_desc: '登入時需額外輸入驗證器 App 產生的 6 位碼，提升帳號安全。',
    mfa_secret: '金鑰', mfa_secret_hint: '請在驗證器 App 中加入此金鑰，或掃描 QR Code', mfa_code: '驗證碼',
    mfa_code_placeholder: '輸入 6 位驗證碼', mfa_enable: '開啟兩步驟驗證', mfa_disable: '關閉兩步驟驗證',
    mfa_recovery_title: '請儲存復原碼', mfa_recovery_hint: '以下復原碼僅顯示一次，每個只能用一次。請妥善保存，用於無法使用驗證器時登入。',
    mfa_verify_title: '兩步驟驗證', mfa_verify_hint: '請輸入驗證器 App 的 6 位碼，或一次性復原碼',
    mfa_status_on: '已開啟', mfa_status_off: '未開啟', mfa_disabled_hint: '關閉需驗證密碼與當前驗證碼',
    pwd_strength: '密碼強度', pwd_strength_0: '過弱', pwd_strength_1: '普通', pwd_strength_2: '良好', pwd_strength_3: '強',
    pwd_weak_hint: '至少 8 位，且包含字母和數字',
    sessions_title: '登入裝置', sessions_hint: '管理已登入的裝置，可將其它裝置下線', sessions_current: '目前裝置',
    sessions_kick: '下線', sessions_empty: '暫無登入紀錄', sessions_ip: 'IP', sessions_last: '最近活動',
  },
  'en-us': {
    mfa_title: 'Two-factor authentication', mfa_desc: 'Require a 6-digit code from your authenticator app when signing in to protect your account.',
    mfa_secret: 'Secret key', mfa_secret_hint: 'Add this key to your authenticator app, or scan the QR code', mfa_code: 'Code',
    mfa_code_placeholder: 'Enter the 6-digit code', mfa_enable: 'Enable two-factor', mfa_disable: 'Disable two-factor',
    mfa_recovery_title: 'Save your recovery codes', mfa_recovery_hint: 'These codes are shown once and each can be used once. Keep them safe to sign in if you lose your authenticator.',
    mfa_verify_title: 'Two-factor verification', mfa_verify_hint: 'Enter the 6-digit code from your authenticator, or a one-time recovery code',
    mfa_status_on: 'Enabled', mfa_status_off: 'Disabled', mfa_disabled_hint: 'Disabling requires your password and current code',
    pwd_strength: 'Password strength', pwd_strength_0: 'Too weak', pwd_strength_1: 'Fair', pwd_strength_2: 'Good', pwd_strength_3: 'Strong',
    pwd_weak_hint: 'At least 8 characters with letters and digits',
    sessions_title: 'Signed-in devices', sessions_hint: 'Manage devices signed in to your account and sign out others', sessions_current: 'This device',
    sessions_kick: 'Sign out', sessions_empty: 'No sign-in records', sessions_ip: 'IP', sessions_last: 'Last active',
  },
  'ja-jp': {
    mfa_title: '二段階認証', mfa_desc: 'ログイン時に認証アプリの6桁コードを追加入力し、アカウントを保護します。',
    mfa_secret: '秘密鍵', mfa_secret_hint: 'この鍵を認証アプリに追加するか、QRコードをスキャンしてください', mfa_code: 'コード',
    mfa_code_placeholder: '6桁のコードを入力', mfa_enable: '二段階認証を有効化', mfa_disable: '二段階認証を無効化',
    mfa_recovery_title: '回復コードを保存', mfa_recovery_hint: '回復コードは一度だけ表示され、各コードは一度しか使えません。認証アプリが使えない時のログイン用に保管してください。',
    mfa_verify_title: '二段階認証', mfa_verify_hint: '認証アプリの6桁コード、または使い捨て回復コードを入力してください',
    mfa_status_on: '有効', mfa_status_off: '無効', mfa_disabled_hint: '無効化にはパスワードと現在のコードが必要です',
    pwd_strength: 'パスワード強度', pwd_strength_0: '弱すぎ', pwd_strength_1: '普通', pwd_strength_2: '良好', pwd_strength_3: '強い',
    pwd_weak_hint: '8文字以上で、英字と数字を含めてください',
    sessions_title: 'ログイン中のデバイス', sessions_hint: 'ログイン中のデバイスを管理し、他のデバイスをログアウトできます', sessions_current: 'このデバイス',
    sessions_kick: 'ログアウト', sessions_empty: 'ログイン履歴がありません', sessions_ip: 'IP', sessions_last: '最終アクティビティ',
  },
  'ko-kr': {
    mfa_title: '2단계 인증', mfa_desc: '로그인할 때 인증 앱의 6자리 코드를 추가로 입력해 계정을 보호합니다.',
    mfa_secret: '비밀 키', mfa_secret_hint: '이 키를 인증 앱에 추가하거나 QR 코드를 스캔하세요', mfa_code: '인증 코드',
    mfa_code_placeholder: '6자리 코드 입력', mfa_enable: '2단계 인증 켜기', mfa_disable: '2단계 인증 끄기',
    mfa_recovery_title: '복구 코드 저장', mfa_recovery_hint: '복구 코드는 한 번만 표시되며 각 코드는 한 번만 사용할 수 있습니다. 인증 앱을 쓸 수 없을 때 로그인용으로 보관하세요.',
    mfa_verify_title: '2단계 인증', mfa_verify_hint: '인증 앱의 6자리 코드 또는 일회용 복구 코드를 입력하세요',
    mfa_status_on: '켜짐', mfa_status_off: '꺼짐', mfa_disabled_hint: '끄려면 비밀번호와 현재 코드가 필요합니다',
    pwd_strength: '비밀번호 강도', pwd_strength_0: '너무 약함', pwd_strength_1: '보통', pwd_strength_2: '좋음', pwd_strength_3: '강함',
    pwd_weak_hint: '8자 이상, 영문과 숫자 포함',
    sessions_title: '로그인 기기', sessions_hint: '로그인한 기기를 관리하고 다른 기기를 로그아웃하세요', sessions_current: '현재 기기',
    sessions_kick: '로그아웃', sessions_empty: '로그인 기록 없음', sessions_ip: 'IP', sessions_last: '최근 활동',
  },
  'ru-ru': {
    mfa_title: 'Двухфакторная аутентификация', mfa_desc: 'При входе требуется дополнительный 6-значный код из приложения-аутентификатора для защиты аккаунта.',
    mfa_secret: 'Секретный ключ', mfa_secret_hint: 'Добавьте этот ключ в приложение-аутентификатор или отсканируйте QR-код', mfa_code: 'Код',
    mfa_code_placeholder: 'Введите 6-значный код', mfa_enable: 'Включить двухфакторную', mfa_disable: 'Отключить двухфакторную',
    mfa_recovery_title: 'Сохраните коды восстановления', mfa_recovery_hint: 'Коды показываются один раз, каждый используется однократно. Сохраните их для входа при потере аутентификатора.',
    mfa_verify_title: 'Двухфакторная проверка', mfa_verify_hint: 'Введите 6-значный код из приложения или одноразовый код восстановления',
    mfa_status_on: 'Включено', mfa_status_off: 'Отключено', mfa_disabled_hint: 'Для отключения нужны пароль и текущий код',
    pwd_strength: 'Надёжность пароля', pwd_strength_0: 'Слишком слабый', pwd_strength_1: 'Средний', pwd_strength_2: 'Хороший', pwd_strength_3: 'Надёжный',
    pwd_weak_hint: 'Минимум 8 символов, буквы и цифры',
    sessions_title: 'Устройства с входом', sessions_hint: 'Управляйте устройствами и завершайте вход на других', sessions_current: 'Это устройство',
    sessions_kick: 'Выйти', sessions_empty: 'Нет записей о входе', sessions_ip: 'IP', sessions_last: 'Последняя активность',
  },
  'th-th': {
    mfa_title: 'การยืนยันสองขั้นตอน', mfa_desc: 'ต้องป้อนรหัส 6 ตัวจากแอปตัวตรวจสอบเมื่อเข้าสู่ระบบเพื่อความปลอดภัยของบัญชี',
    mfa_secret: 'คีย์ลับ', mfa_secret_hint: 'เพิ่มคีย์นี้ในแอปตัวตรวจสอบหรือสแกนโค้ด QR', mfa_code: 'รหัส',
    mfa_code_placeholder: 'ป้อนรหัส 6 ตัว', mfa_enable: 'เปิดการยืนยันสองขั้นตอน', mfa_disable: 'ปิดการยืนยันสองขั้นตอน',
    mfa_recovery_title: 'บันทึกรหัสกู้คืน', mfa_recovery_hint: 'รหัสเหล่านี้แสดงครั้งเดียวและใช้ได้ครั้งเดียวต่อรหัส เก็บไว้เพื่อเข้าสู่ระบบเมื่อใช้แอปตัวตรวจสอบไม่ได้',
    mfa_verify_title: 'การยืนยันสองขั้นตอน', mfa_verify_hint: 'ป้อนรหัส 6 ตัวจากแอปตัวตรวจสอบหรือรหัสกู้คืนแบบใช้ครั้งเดียว',
    mfa_status_on: 'เปิดแล้ว', mfa_status_off: 'ยังไม่เปิด', mfa_disabled_hint: 'การปิดต้องยืนยันรหัสผ่านและรหัสปัจจุบัน',
    pwd_strength: 'ความแข็งแรงของรหัสผ่าน', pwd_strength_0: 'อ่อนเกินไป', pwd_strength_1: 'ปานกลาง', pwd_strength_2: 'ดี', pwd_strength_3: 'แข็งแรง',
    pwd_weak_hint: 'อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข',
    sessions_title: 'อุปกรณ์ที่เข้าสู่ระบบ', sessions_hint: 'จัดการอุปกรณ์ที่เข้าสู่ระบบและออกจากระบบอุปกรณ์อื่น', sessions_current: 'อุปกรณ์นี้',
    sessions_kick: 'ออกจากระบบ', sessions_empty: 'ไม่มีประวัติการเข้าสู่ระบบ', sessions_ip: 'IP', sessions_last: 'กิจกรรมล่าสุด',
  },
  'de-de': {
    mfa_title: 'Zwei-Faktor-Authentifizierung', mfa_desc: 'Bei der Anmeldung ist zusätzlich ein 6-stelliger Code aus der Authenticator-App erforderlich.',
    mfa_secret: 'Geheimschlüssel', mfa_secret_hint: 'Fügen Sie diesen Schlüssel in Ihre Authenticator-App ein oder scannen Sie den QR-Code', mfa_code: 'Code',
    mfa_code_placeholder: '6-stelligen Code eingeben', mfa_enable: 'Zwei-Faktor aktivieren', mfa_disable: 'Zwei-Faktor deaktivieren',
    mfa_recovery_title: 'Wiederherstellungscodes speichern', mfa_recovery_hint: 'Diese Codes werden nur einmal angezeigt und sind jeweils einmal gültig. Bewahren Sie sie für den Notfall auf.',
    mfa_verify_title: 'Zwei-Faktor-Prüfung', mfa_verify_hint: 'Geben Sie den 6-stelligen Code aus der App oder einen einmaligen Wiederherstellungscode ein',
    mfa_status_on: 'Aktiviert', mfa_status_off: 'Deaktiviert', mfa_disabled_hint: 'Zum Deaktivieren sind Passwort und aktueller Code erforderlich',
    pwd_strength: 'Passwortstärke', pwd_strength_0: 'Zu schwach', pwd_strength_1: 'Mittel', pwd_strength_2: 'Gut', pwd_strength_3: 'Stark',
    pwd_weak_hint: 'Mindestens 8 Zeichen mit Buchstaben und Ziffern',
    sessions_title: 'Angemeldete Geräte', sessions_hint: 'Verwalten Sie angemeldete Geräte und melden Sie andere ab', sessions_current: 'Dieses Gerät',
    sessions_kick: 'Abmelden', sessions_empty: 'Keine Anmeldeprotokolle', sessions_ip: 'IP', sessions_last: 'Letzte Aktivität',
  },
  'fr-fr': {
    mfa_title: 'Authentification à deux facteurs', mfa_desc: 'Un code à 6 chiffres de votre application d’authentification est demandé à la connexion pour protéger le compte.',
    mfa_secret: 'Clé secrète', mfa_secret_hint: 'Ajoutez cette clé à votre application ou scannez le code QR', mfa_code: 'Code',
    mfa_code_placeholder: 'Saisissez le code à 6 chiffres', mfa_enable: 'Activer la vérification en deux étapes', mfa_disable: 'Désactiver la vérification en deux étapes',
    mfa_recovery_title: 'Enregistrez vos codes de récupération', mfa_recovery_hint: 'Ces codes ne sont affichés qu’une fois et ne servent qu’une fois. Conservez-les pour vous connecter sans votre application.',
    mfa_verify_title: 'Vérification en deux étapes', mfa_verify_hint: 'Saisissez le code à 6 chiffres de l’application ou un code de récupération à usage unique',
    mfa_status_on: 'Activée', mfa_status_off: 'Désactivée', mfa_disabled_hint: 'La désactivation nécessite votre mot de passe et le code actuel',
    pwd_strength: 'Force du mot de passe', pwd_strength_0: 'Trop faible', pwd_strength_1: 'Moyen', pwd_strength_2: 'Bon', pwd_strength_3: 'Fort',
    pwd_weak_hint: 'Au moins 8 caractères avec lettres et chiffres',
    sessions_title: 'Appareils connectés', sessions_hint: 'Gérez les appareils connectés et déconnectez les autres', sessions_current: 'Cet appareil',
    sessions_kick: 'Déconnecter', sessions_empty: 'Aucune connexion enregistrée', sessions_ip: 'IP', sessions_last: 'Dernière activité',
  },
  'es-es': {
    mfa_title: 'Verificación en dos pasos', mfa_desc: 'Se requiere un código de 6 dígitos de la app de autenticación al iniciar sesión para proteger la cuenta.',
    mfa_secret: 'Clave secreta', mfa_secret_hint: 'Añade esta clave a tu app de autenticación o escanea el código QR', mfa_code: 'Código',
    mfa_code_placeholder: 'Introduce el código de 6 dígitos', mfa_enable: 'Activar verificación en dos pasos', mfa_disable: 'Desactivar verificación en dos pasos',
    mfa_recovery_title: 'Guarda tus códigos de recuperación', mfa_recovery_hint: 'Estos códigos se muestran una sola vez y cada uno se usa una vez. Guárdalos para entrar sin tu app.',
    mfa_verify_title: 'Verificación en dos pasos', mfa_verify_hint: 'Introduce el código de 6 dígitos de la app o un código de recuperación de un solo uso',
    mfa_status_on: 'Activada', mfa_status_off: 'Desactivada', mfa_disabled_hint: 'Para desactivar hacen falta tu contraseña y el código actual',
    pwd_strength: 'Seguridad de la contraseña', pwd_strength_0: 'Muy débil', pwd_strength_1: 'Media', pwd_strength_2: 'Buena', pwd_strength_3: 'Fuerte',
    pwd_weak_hint: 'Mínimo 8 caracteres con letras y números',
    sessions_title: 'Dispositivos conectados', sessions_hint: 'Gestiona los dispositivos conectados y cierra sesión en los demás', sessions_current: 'Este dispositivo',
    sessions_kick: 'Cerrar sesión', sessions_empty: 'Sin registros de acceso', sessions_ip: 'IP', sessions_last: 'Última actividad',
  },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const bbs = obj.bbs ?? (obj.bbs = {});
  for (const [k, v] of Object.entries(T[loc])) if (!(k in bbs)) bbs[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: ${Object.keys(T[loc]).length} A/B keys`);
}
