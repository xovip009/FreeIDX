// 一次性脚本：A1 收尾（恢复码余量/重新生成）前端词条，幂等写入 10 语 override 的 bbs 段。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'packages/shared/src/i18n/override');
const locales = ['zh-cn', 'zh-tw', 'en-us', 'ja-jp', 'ko-kr', 'ru-ru', 'th-th', 'de-de', 'fr-fr', 'es-es'];

const T = {
  'zh-cn': {
    mfa_recovery_left: '剩余恢复码：',
    mfa_regen_hint: '重新生成会使旧恢复码立即失效，需验证密码与当前验证码。',
    mfa_regen: '重新生成恢复码',
  },
  'zh-tw': {
    mfa_recovery_left: '剩餘復原碼：',
    mfa_regen_hint: '重新產生會使舊復原碼立即失效，需驗證密碼與當前驗證碼。',
    mfa_regen: '重新產生復原碼',
  },
  'en-us': {
    mfa_recovery_left: 'Recovery codes left: ',
    mfa_regen_hint: 'Regenerating invalidates the old codes immediately. Verify your password and current code.',
    mfa_regen: 'Regenerate codes',
  },
  'ja-jp': {
    mfa_recovery_left: '残りの回復コード：',
    mfa_regen_hint: '再生成すると古い回復コードは即座に無効になります。パスワードと現在のコードを確認してください。',
    mfa_regen: '回復コードを再生成',
  },
  'ko-kr': {
    mfa_recovery_left: '남은 복구 코드：',
    mfa_regen_hint: '다시 생성하면 이전 복구 코드가 즉시 무효화됩니다. 비밀번호와 현재 코드를 확인하세요.',
    mfa_regen: '복구 코드 재생성',
  },
  'ru-ru': {
    mfa_recovery_left: 'Осталось кодов восстановления: ',
    mfa_regen_hint: 'Повторная генерация мгновенно аннулирует старые коды. Подтвердите пароль и текущий код.',
    mfa_regen: 'Создать заново',
  },
  'th-th': {
    mfa_recovery_left: 'รหัสกู้คืนที่เหลือ ',
    mfa_regen_hint: 'การสร้างใหม่จะทำให้รหัสเดิมใช้ไม่ได้ทันที ต้องยืนยันรหัสผ่านและรหัสปัจจุบัน',
    mfa_regen: 'สร้างรหัสกู้คืนใหม่',
  },
  'de-de': {
    mfa_recovery_left: 'Verbleibende Wiederherstellungscodes: ',
    mfa_regen_hint: 'Eine Neuerstellung macht alte Codes sofort ungültig. Passwort und aktueller Code erforderlich.',
    mfa_regen: 'Codes neu erstellen',
  },
  'fr-fr': {
    mfa_recovery_left: 'Codes de récupération restants : ',
    mfa_regen_hint: 'La régénération invalide immédiatement les anciens codes. Vérifiez votre mot de passe et votre code actuel.',
    mfa_regen: 'Régénérer les codes',
  },
  'es-es': {
    mfa_recovery_left: 'Códigos de recuperación restantes: ',
    mfa_regen_hint: 'Regenerar invalida los códigos antiguos al instante. Verifica tu contraseña y código actual.',
    mfa_regen: 'Regenerar códigos',
  },
};

for (const loc of locales) {
  const p = join(dir, `${loc}.json`);
  const obj = JSON.parse(readFileSync(p, 'utf8'));
  const bbs = obj.bbs ?? (obj.bbs = {});
  for (const [k, v] of Object.entries(T[loc])) if (!(k in bbs)) bbs[k] = v;
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`updated ${loc}: ${Object.keys(T[loc]).length} recovery keys`);
}
