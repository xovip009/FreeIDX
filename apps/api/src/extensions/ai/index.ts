/**
 * AI Provider 扩展模块：统一调用主流大模型 API（千问、DeepSeek、智谱、魔搭、商汤等）。
 * 后台通过 ExtensionEditPage 配置各供应商密钥；前台编辑器调用 /ai/chat 完成辅助写作。
 *
 * 设计要点：
 *  - 契约 ③ registerRoute 只接管「非 /api」路径（index.ts:194 `if (/api/) return`），
 *    故端点取 /ai/chat；CSRF 中间件同样只校验 /api 路径（csrf.ts:33），
 *    故 /ai/chat 不走双提交，改用 loadViewer 登录校验（sid/JWT 双轨，cookie 天然不可跨站伪造）。
 *  - 密钥经 ext-store AES-GCM 加密存储，绝不回显；未配置时端点返回 503。
 *  - 限流：per-uid 内存计数（per-isolate），免费层零外部写；每用户每分钟 N 次。
 */
import type { ExtensionApi, ExtensionModule } from '../../core/extensions/registry';
import { L, t0 } from '../../core/i18n';
import { loadExtConfig, loadExtSecret } from '../../core/ext-store';
import { loadViewer } from '../../core/loaders';
import { chargePoints, applyPointChange } from '../../core/points';
import { rateLimitAllow, kvQuotaAllow, kvQuotaIncrement, aiCostReserve, aiCostRelease, buildSystemPrompt } from './pure';
import DEFAULT_BLOCK_LIST from './blocklist.json';
import type { D1b } from '../../core/db';
import type { Cache } from '../../core/cache';
import type { Env } from '../../types/env';

/** 支持的供应商清单（后台 schema 据此渲染密钥输入行；前台 chat 按 provider 路由） */
const AI_PROVIDERS = [
  { id: 'tongyi', name: L('千问（通义）', '千問（通義）', 'Tongyi Qianwen', 'Тунъи Цяньвэнь', 'Tongyi Qianwen', 'Tongyi Qianwen', 'Tongyi Qianwen', 'Tongyi Qianwen', 'Tongyi Qianwen', 'Tongyi Qianwen'), baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'deepseek', name: L('DeepSeek', 'DeepSeek', 'DeepSeek', 'DeepSeek', 'DeepSeek', 'DeepSeek', 'DeepSeek', 'DeepSeek', 'DeepSeek', 'DeepSeek'), baseUrl: 'https://api.deepseek.com' },
  { id: 'zhipu', name: L('智谱 GLM', '智譜 GLM', 'Zhipu GLM', 'Zhipu GLM', 'Zhipu GLM', 'Zhipu GLM', 'Zhipu GLM', 'Zhipu GLM', 'Zhipu GLM', 'Zhipu GLM'), baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'moka', name: L('魔搭 ModelScope', '魔搭 ModelScope', 'Moka ModelScope', 'Moka ModelScope', 'Moka ModelScope', 'Moka ModelScope', 'Moka ModelScope', 'Moka ModelScope', 'Moka ModelScope', 'Moka ModelScope'), baseUrl: 'https://api-inference.modelscope.cn/v1' },
  { id: 'tianshu', name: L('商汤 SenseNova', '商湯 SenseNova', 'SenseTime SenseNova', 'SenseTime SenseNova', 'SenseTime SenseNova', 'SenseTime SenseNova', 'SenseTime SenseNova', 'SenseTime SenseNova', 'SenseTime SenseNova', 'SenseTime SenseNova'), baseUrl: 'https://token.sensenova.cn/v1' },
] as const;

export type AiProviderId = (typeof AI_PROVIDERS)[number]['id'];

/** 默认模型名（可按 provider 覆盖；魔搭用 ModelScope Model-Id） */
const DEFAULT_MODELS: Record<string, string> = {
  tongyi: 'qwen-turbo',
  deepseek: 'deepseek-chat',
  zhipu: 'glm-4-flash',
  moka: 'Qwen/Qwen2.5-7B-Instruct',
  tianshu: 'sensenova-6.8-flash-lite',
};

/** 密钥存储键名（ext:ai:secret）：每个供应商一个 apiKey */
const SECRET_KEYS: Record<string, string> = {
  tongyi: 'tongyiKey',
  deepseek: 'deepseekKey',
  zhipu: 'zhipuKey',
  moka: 'mokaKey',
  tianshu: 'tianshuKey',
};

/** 供应商定义（运行时合并内置 + 配置自定义），name 为 LocText（多语言元组或普通字符串） */
export interface AiProviderDef {
  id: string;
  name: string | Record<string, string>;
  baseUrl: string;
  defaultModel: string;
  secretKey: string;
  builtin: boolean;
}

/**
 * 合并内置供应商 + 后台自定义供应商（ext:ai:config.customProviders 数组，每项 {id,name,baseUrl,defaultModel}）。
 * 自定义供应商须有 id 与 baseUrl；secretKey 统一为 `${id}Key`（存 ext:ai:secret）。
 * chat / pref / 测试 / 摘要回填 / bootstrap 全部走此解析，供应商不再固定死。
 */
export function getAllProviders(extCfg: Record<string, unknown>): AiProviderDef[] {
  const builtin: AiProviderDef[] = AI_PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    defaultModel: DEFAULT_MODELS[p.id] ?? '',
    secretKey: SECRET_KEYS[p.id] ?? p.id,
    builtin: true,
  }));
  const raw = extCfg['customProviders'];
  const custom: AiProviderDef[] = Array.isArray(raw)
    ? raw.map((r) => {
        const o = (r ?? {}) as Record<string, unknown>;
        const id = String(o.id ?? '').trim();
        return {
          id,
          name: String(o.name ?? '').trim() || id,
          baseUrl: String(o.baseUrl ?? '').trim().replace(/\/+$/, ''),
          defaultModel: String(o.defaultModel ?? '').trim(),
          secretKey: `${id}Key`,
          builtin: false,
        };
      }).filter((p) => p.id && p.baseUrl)
    : [];
  return [...builtin, ...custom];
}

/** 后台 schema 字段：每个供应商一行密钥（target=secret，AES-GCM） */
export const aiProviderSchema = {
  brief: L(
    'AI 大模型接入：配置各供应商密钥后，论坛编辑器即获 AI 辅助写作（续写/润色/摘要/翻译）。',
    'AI 大模型接入：配置各供應商密鑰後，論壇編輯器即獲 AI 輔助寫作（續寫/潤色/摘要/翻譯）。',
    'AI LLM integration: configure provider keys to unlock AI-assisted writing (continue / polish / summarize / translate) in the forum editor.',
    'Интеграция ИИ: настройте ключи провайдеров для ИИ-помощи в редакторе форума.',
    'การเชื่อมต่อ LLM: ตั้งค่าคีย์ผู้ให้บริการเพื่อเปิดใช้งาน AI ช่วยเขียนในหน้าแก้ไข',
    'KI-Integration: Provider-Keys konfigurieren, um KI-gestützte Textverarbeitung im Forum-Editor zu erhalten.',
    'AI LLM 連携：プロバイダーキーを設定すると、フォーラムエディタで AI 支援執筆（続き書き／推敲／要約／翻訳）が可能に。',
    'AI LLM 연동: 프로바이더 키를 설정하면 포럼 에디터에서 AI 보조 작성(계속쓰기/수정/요약/번역)을 사용할 수 있습니다.',
    'Integración de LLM: configura las claves de los proveedores para habilitar la escritura asistida por IA en el editor del foro.',
    'Intégration LLM : configurez les clés des fournisseurs pour activer l’écriture assistée par IA dans l’éditeur du forum.',
  ),
  intro: L(
    '填写需要使用的供应商 API 密钥并启用本插件，编辑器工具栏会出现 AI 按钮。未配置的供应商不会出现在可用列表中。',
    '填寫需要使用的供應商 API 密鑰並啟用本外掛，編輯器工具欄會出現 AI 按鈕。未配置的供應商不會出現在可用列表中。',
    'Fill in the API keys for the providers you want to use and enable this plugin. The AI button will appear in the editor toolbar. Unconfigured providers are hidden from the available list.',
    'Введите API-ключи нужных провайдеров и включите плагин. Кнопка AI появится в панели инструментов редактора.',
    'กรอกคีย์ API ของผู้ให้บริการที่ต้องการใช้และเปิดใช้ปลั๊กอิน ปุ่ม AI จะปรากฏในแถบเครื่องมือ',
    'Füllen Sie die API-Keys der gewünschten Provider aus und aktivieren Sie das Plugin.',
    '必要なプロバイダーの API キーを入力してプラグインを有効にすると、エディタのツールバーに AI ボタンが表示されます。',
    '사용할 프로바이더의 API 키를 입력하고 플러그인을 활성화하면 에디터 도구모양에 AI 버튼이 표시됩니다.',
    'Rellena las claves API de los proveedores que uses y activa el plugin; el botón de IA aparecerá en la barra de herramientas.',
    'Renseignez les clés API des fournisseurs souhaités et activez le plugin ; le bouton IA apparaîtra dans la barre d’outils.',
  ),
  fields: [
    ...AI_PROVIDERS.map((p) => ({
      key: SECRET_KEYS[p.id] ?? p.id,
      target: 'secret' as const,
      type: 'password' as const,
      label: p.name,
      placeholder: L('sk-…，留空保持不变', 'sk-…，留空保持不變', 'sk-…, leave blank to keep unchanged', 'sk-… оставьте пустым', 'sk-… เว้นว่าง', 'sk-… leer lassen', 'sk-… 空欄で変更なし', 'sk-… 비워 두면', 'sk-… dejar en blanco', 'sk-… laisser vide'),
      help: L(
        `获取 ${p.id} API 密钥后填入。密钥 AES-GCM 加密存储，永不回显。`,
        `取得 ${p.id} API 密鑰後填入。密鑰以 AES-GCM 加密儲存，絕不回顯。`,
        `Obtain the ${p.id} API key and paste it here. Stored encrypted (AES-GCM), never echoed back.`,
        `Получите API-ключ ${p.id} и вставьте. Хранится в зашифрованном виде (AES-GCM), не отображается.`,
        `กรอกคีย์ API ของ ${p.id} เก็บแบบเข้ารหัส AES-GCM ไม่แสดงกลับ`,
        `Rufen Sie den ${p.id}-API-Key ab und füllen Sie ihn ein. AES-GCM-verschlüsselt, nie wiederangezeigt.`,
        `${p.id} の API キーを取得して入力してください。AES-GCM で暗号化保存され、表示されません。`,
        `${p.id} API 키를 발급받아 입력하세요. AES-GCM으로 암호화 저장되며 화면에 표시되지 않습니다.`,
        `Obtén la clave API de ${p.id} y pégala. Se almacena cifrada (AES-GCM), nunca se muestra.`,
        `Obtenez la clé API ${p.id} et collez-la. Stockée chiffrée (AES-GCM), jamais affichée.`,
      ),
    })),
    // 每个供应商「模型」字段：留空用内置默认（DEFAULT_MODELS）；测试功能可直接验证该模型是否生效
    ...AI_PROVIDERS.map((p) => ({
      key: `${p.id}Model`,
      target: 'config' as const,
      type: 'text' as const,
      label: p.name,
      placeholder: L(
        `留空 = 默认 ${DEFAULT_MODELS[p.id]}`,
        `留空 = 默認 ${DEFAULT_MODELS[p.id]}`,
        `blank = default ${DEFAULT_MODELS[p.id]}`,
        `пусто = по умолчанию ${DEFAULT_MODELS[p.id]}`,
        `ว่าง = ค่าเริ่มต้น ${DEFAULT_MODELS[p.id]}`,
        `leer = Standard ${DEFAULT_MODELS[p.id]}`,
        `空欄 = デフォルト ${DEFAULT_MODELS[p.id]}`,
        `비우면 기본 ${DEFAULT_MODELS[p.id]}`,
        `vacío = por defecto ${DEFAULT_MODELS[p.id]}`,
        `vide = par défaut ${DEFAULT_MODELS[p.id]}`,
      ),
      help: L(
        '指定该供应商实际使用的模型名；留空则用内置默认。魔搭（moka）须用 ModelScope Model-Id（如 Qwen/Qwen2.5-7B-Instruct）。',
        '指定該供應商實際使用的模型名；留空則用內置預設。魔搭（moka）須用 ModelScope Model-Id（如 Qwen/Qwen2.5-7B-Instruct）。',
        'Set the actual model name for this provider; blank = built-in default. Moka requires a ModelScope Model-Id (e.g. Qwen/Qwen2.5-7B-Instruct).',
        'Укажите фактическое имя модели; пусто = встроенное по умолчанию. Moka требует ModelScope Model-Id.',
        'ระบุชื่อโมเดลจริง; ว่าง = ค่าเริ่มต้นในตัว Moka ต้องใช้ ModelScope Model-Id',
        'Tatsächlichen Modellnamen setzen; leer = eingebauter Standard. Moka benötigt ModelScope Model-Id.',
        '実際のモデル名を指定。空欄=内蔵デフォルト。Moka は ModelScope Model-Id が必要。',
        '실제 모델명 지정; 비우면 내장 기본값. Moka는 ModelScope Model-Id 필요.',
        'Establecer el nombre real del modelo; vacío = predeterminado integrado. Moka requiere ModelScope Model-Id.',
        'Définir le nom réel du modèle ; vide = valeur intégrée par défaut. Moka exige un ModelScope Model-Id.',
      ),
    })),
    {
      key: 'aiCost',
      target: 'config' as const,
      type: 'text' as const,
      numeric: true,
      label: L('每次调用消耗（经验值）', '每次調用消耗（經驗值）', 'Cost per call (exp)', 'Стоимость вызова (опыт)', 'ต้นทุนต่อครั้ง (XP)', 'Kosten pro Aufruf (Erfahrungspunkte)', '1 回あたりのコスト（経験値）', '1회당 비용(경험치)', 'Costo por llamada (XP)', 'Coût par appel (XP)'),
      placeholder: L('0 = 免费（不扣积分）', '0 = 免費（不扣積分）', '0 = free (no debit)', '0 = бесплатно', '0 = ฟรี', '0 = kostenlos', '0 = 無料', '0 = 무료', '0 = gratis', '0 = gratuit'),
      help: L(
        '每次调用 /ai/chat 从用户经验值扣除的数额（0=不扣、免费使用）。余额不足时拒绝调用。留空=免费。',
        '每次調用 /ai/chat 從用戶經驗值扣除的數額（0=不扣、免費使用）。餘額不足時拒絕調用。留空=免費。',
        'Experience points debited per /ai/chat call (0 = free, no debit). Calls are refused when the balance is insufficient. Blank = free.',
        'Опытные баллы, списываемые за каждый вызов /ai/chat (0 = бесплатно). Вызовы отклоняются при недостатке баланса.',
        'แต้ม XP ที่หักต่อครั้งในการเรียก /ai/chat (0 = ฟรี) การเรียกจะถูกปฏิเสธเมื่อยอดคงเหลือไม่พอ',
        'Erfahrungspunkte, die pro /ai/chat-Aufruf abgezogen werden (0 = kostenlos). Aufrufe werden bei unzureichendem Guthaben abgelehnt.',
        '1 回の /ai/chat 呼び出しごとに経験値から控除する額（0=無料）。残高不足時は呼び出しを拒否します。',
        '각 /ai/chat 호출 시 경험치에서 차감되는 금액(0=무료). 잔액 부족 시 호출을 거부합니다.',
        'Puntos de experiencia descontados por llamada a /ai/chat (0 = gratis). Las llamadas se rechazan si el saldo es insuficiente.',
        'Points d’expérience débités par appel /ai/chat (0 = gratuit). Les appels sont refusés si le solde est insuffisant.',
      ),
      initialValue: 0,
    },
    {
      key: 'aiDailyQuota',
      target: 'config' as const,
      type: 'text' as const,
      numeric: true,
      label: L('每用户每日调用上限', '每用戶每日調用上限', 'Daily calls per user', 'Вызовов в день на пользователя', 'จำกัดการเรียกต่อวัน', 'Tageslimit pro Nutzer', '1 日あたりの上限', '일별 호출 상한', 'Llamadas diarias por usuario', 'Appels quotidiens par utilisateur'),
      placeholder: L('0 = 不限', '0 = 不限', '0 = unlimited', '0 = без ограничения', '0 = ไม่จำกัด', '0 = unbegrenzt', '0 = 上限なし', '0 = 제한 없음', '0 = ilimitado', '0 = illimité'),
      help: L(
        '同一用户 24h（UTC 日）内可调用 /ai/chat 的次数上限（0=不限）。超额时拒绝调用并提示明日再来。',
        '同一用戶 24h（UTC 日）內可調用 /ai/chat 的次數上限（0=不限）。超額時拒絕調用並提示明日再來。',
        'Per-user daily cap (UTC day) for /ai/chat calls (0 = unlimited). Calls over the cap are refused until the next day.',
        'Повторные вызовы /ai/chat в день (0 = без лимита).',
        'จำนวนครั้งสูงสุดต่อวัน (0 = ไม่จำกัด)',
        'Tägliches Limit pro Nutzer (0 = unbegrenzt)',
        '1 日あたりの呼び出し上限（0 = 上限なし）。',
        '일별 호출 상한(0 = 제한 없음).',
        'Límite diario por usuario (0 = ilimitado).',
        'Limite quotidien par utilisateur (0 = illimité).',
      ),
      initialValue: 20,
    },
    {
      key: 'aiTokenCost',
      target: 'config' as const,
      type: 'text' as const,
      numeric: true,
      label: L('每千 token 消耗（经验值）', '每千 token 消耗（經驗值）', 'Cost per 1k tokens (exp)', 'Стоимость за 1k токенов (опыт)', 'ต้นทุนต่อ 1k token (XP)', 'Kosten pro 1k Tokens (Erfahrungspunkte)', '1,000 token あたりのコスト（経験値）', '1,000 token당 비용(경험치)', 'Costo por 1k tokens (XP)', 'Coût par 1k jetons (XP)'),
      placeholder: L('0 = 不按 token 计费（仅 aiCost）', '0 = 不按 token 計費（僅 aiCost）', '0 = no per-token charge (aiCost only)', '0 = без оплаты за токены', '0 = ไม่คิดตาม token', '0 = keine Token-Abrechnung', '0 = token 課金なし', '0 = token 별 청구 안 함', '0 = sin cargo por tokens', '0 = sans facturation par jeton'),
      help: L(
        '若设置，则每次调用按实际 token 用量计费：总费 = max(aiCost 固定费, aiTokenCost × ceil(总 token/1000))。长文本自动按 token 计，防低价滥用。0=仅按固定 aiCost。',
        '若設置，則每次調用按實際 token 用量計費：總費 = max(aiCost 固定費, aiTokenCost × ceil(總 token/1000))。長文本自動按 token 計，防低價濫用。0=僅按固定 aiCost。',
        'When set, each call is billed by actual token usage: total = max(aiCost flat, aiTokenCost × ceil(totalTokens/1000)). Long texts auto-bill by token, preventing low-price abuse. 0 = flat aiCost only.',
        'Если задано, каждый вызов оплачивается по фактическому расходу токенов: итог = max(aiCost, aiTokenCost × ceil(токены/1000)).',
        'หากตั้งค่า จะคิดค่าบริการตามการใช้ token จริง: รวม = max(aiCost, aiTokenCost × ceil(token/1000))',
        'Wenn gesetzt, wird pro Aufruf nach tatsächlichem Token-Verbrauch abgerechnet: gesamt = max(aiCost, aiTokenCost × ceil(Tokens/1000)).',
        '設定すると、実際のトークン使用量に応じて課金：合計 = max(aiCost, aiTokenCost × ceil(トークン/1000))。',
        '설정 시 실제 토큰 사용량 기준 청구: 총액 = max(aiCost, aiTokenCost × ceil(토큰/1000)).',
        'Si se establece, cada llamada se cobra según el uso real: total = max(aiCost, aiTokenCost × ceil(tokens/1000)).',
        'Si défini, chaque appel est facturé selon l’usage réel : total = max(aiCost, aiTokenCost × ceil(jetons/1000)).',
      ),
      initialValue: 0,
    },
    {
      key: 'aiFailover',
      target: 'config' as const,
      type: 'text' as const,
      label: L('备用供应商（故障转移）', '備用供應商（故障轉移）', 'Failover providers (comma-separated)', 'Резервные провайдеры (failover)', 'ผู้ให้บริการสำรอง (failover)', 'Fallback-Anbieter (Failover)', '予備プロバイダー（フェイルオーバー）', '예비 프로바이더(장애 조치)', 'Proveedores de respaldo (failover)', 'Fournisseurs de secours (failover)'),
      placeholder: L('如 deepseek,zhipu（逗号分隔，留空=不切换）', '如 deepseek,zhipu（逗號分隔，留空=不切換）', 'e.g. deepseek,zhipu (comma-separated; blank = no failover)', 'напр. deepseek,zhipu', 'เช่น deepseek,zhipu', 'z.B. deepseek,zhipu', '例: deepseek,zhipu', '예: deepseek,zhipu', 'p. ej. deepseek,zhipu', 'p. ex. deepseek,zhipu'),
      help: L(
        '主供应商调用失败（网络/5xx/密钥无效）时，按此顺序尝试已配置密钥的备用供应商；全部失败才返回错误。留空=不启用故障转移。',
        '主供應商調用失敗（網路/5xx/密鑰無效）時，按此順序嘗試已配置密鑰的備用供應商；全部失敗才返回錯誤。留空=不啟用故障轉移。',
        'When the primary provider fails (network / 5xx / invalid key), try the listed fallback providers that have a configured key, in order; an error is returned only after all fail. Blank = no failover.',
        'При сбое основного провайдера (сеть/5xx/неверный ключ) по порядку пробуются резервные с настроенным ключом; ошибка только после всех. Пусто = без failover.',
        'เมื่อผู้ให้บริการหลักล้มเหลว (เครือข่าย/5xx/คีย์ไม่ถูกต้อง) ให้ลองสำรองตามลำดับที่มีคีย์ เฉพาะเมื่อทั้งหมดล้มเหลวจึงคืนข้อผิดพลาด',
        'Fällt der Hauptanbieter aus (Netz/5xx/ungültiger Schlüssel), werden Fallback-Anbieter mit konfiguriertem Schlüssel der Reihe nach versucht; Fehler erst nach allen. Leer = kein Failover.',
        '主要プロバイダーが失敗した場合（ネットワーク/5xx/無効なキー）、キー設定済みの予備を順に試行し、全滅時のみエラー。空欄=フェイルオーバー無効。',
        '기본 프로바이더 실패 시(네트워크/5xx/잘못된 키) 키가 설정된 예비 프로바이더를 순서대로 시도, 전부 실패 시에만 오류. 비워두면 장애 조치 없음.',
        'Si el proveedor principal falla (red/5xx/clave inválida), se prueban los de respaldo con clave configurada en orden; solo error tras todos. Vacío = sin failover.',
        'Si le fournisseur principal échoue (réseau/5xx/clé invalide), les fournisseurs de secours avec clé configurée sont essayés dans l’ordre ; erreur seulement après tous. Vide = pas de failover.',
      ),
      initialValue: '',
    },
    {
      key: 'aiSummaryBackfill',
      target: 'config' as const,
      type: 'select' as const,
      label: L('发帖时 AI 摘要回填', '發帖時 AI 摘要回填', 'AI summary backfill on post', 'AI-резюме при создании темы', 'สร้างสรุป AI เมื่อโพสต์', 'KI-Zusammenfassung beim Erstellen', '投稿時の AI 要約バックフィル', '게시 시 AI 요약 백필', 'Relleno de resumen IA al publicar', 'Résumé IA à la création'),
      options: [
        { value: 1, label: L('开（推荐）', '開（推薦）', 'On (recommended)', 'Вкл (рекомендуется)', 'เปิด (แนะนำ)', 'An (empfohlen)', 'オン（推奨）', '켜기(권장)', 'Sí (recomendado)', 'Oui (recommandé)') },
        { value: 0, label: L('关', '關', 'Off', 'Выкл', 'ปิด', 'Aus', 'オフ', '끄기', 'No', 'Non') },
      ],
      initialValue: 0,
      help: L(
        '发帖后异步生成更优 AI 摘要写入列表 summary 列（需已配置供应商密钥；受每日配额限制，失败静默不阻塞发帖）。关闭则沿用正文提取摘要。',
        '發帖後非同步生成更優 AI 摘要寫入列表 summary 欄（需已配置供應商金鑰；受每日配額限制，失敗靜默不阻塞發帖）。關閉則沿用正文提取摘要。',
        'After posting, asynchronously generate a better AI summary into the list summary column (requires a configured provider key; capped by daily quota; failures are silent and never block posting). Off = keep the text-extracted summary.',
        'После публикации асинхронно формировать улучшенное AI-резюме в колонку summary (нужен ключ провайдера; лимит в день; ошибки молча, не блокируют публикацию).',
        'หลังโพสต์ สร้างสรุป AI ที่ดีกว่าแบบอะซิงก์ลงคอลัมน์ summary (ต้องตั้งคีย์ผู้ให้บริการ; จำกัดตามโควตารายวัน; ข้อผิดพลาดเงียบไม่บล็อกการโพสต์)',
        'Nach dem Erstellen asynchron eine bessere KI-Zusammenfassung in die summary-Spalte schreiben (erfordert Provider-Key; Tageslimit; Fehler still, blockieren nie).',
        '投稿後に、より良い AI 要約を非同期で summary 列へ書き込みます（プロバイダーキー必須、日次クォータ制限、失敗は黙って無視し投稿を妨げません）。',
        '게시 후 더 나은 AI 요약을 비동기로 summary 컬럼에 기록합니다(프로바이더 키 필요, 일일 쿼터 제한, 실패는 조용히 무시하고 게시를 막지 않음).',
        'Tras publicar, generar asíncronamente un mejor resumen IA en la columna summary (requiere clave del proveedor; limitado por cuota diaria; los fallos son silenciosos y nunca bloquean).',
        'Après publication, générer en asynchrone un meilleur résumé IA dans la colonne summary (clé fournisseur requise ; plafond quotidien ; échecs silencieux, ne bloquent jamais).',
      ),
    },
    {
      key: 'aiBlockWords',
      target: 'config' as const,
      type: 'text' as const,
      label: L('AI 输出违禁词（合规过滤）', 'AI 輸出違禁詞（合規過濾）', 'AI output block words (compliance)', 'Стоп-слова вывода ИИ (фильтр)', 'คำต้องห้ามของเอาต์พุต AI (ตัวกรอง)', 'KI-Ausgabe-Sperrwörter (Compliance)', 'AI 出力ブロック語（コンプライアンス）', 'AI 출력 차단어(준수)', 'Palabras bloqueadas de salida IA (cumplimiento)', 'Mots bloqués de sortie IA (conformité)'),
      placeholder: L('逗号分隔，如 卖淫,冰毒', '逗號分隔，如 賣淫,冰毒', 'Comma-separated, e.g. 卖淫,冰毒', 'Через запятую, напр. 卖淫,冰毒', 'คั่นด้วยจุลภาค เช่น 卖淫,冰毒', 'Kommagetrennt, z.B. 卖淫,冰毒', 'カンマ区切り、例: 卖淫,冰毒', '쉼표 구분, 예: 卖淫,冰毒', 'Separados por comas, p. ej. 卖淫,冰毒', 'Séparés par des virgules, p. ex. 卖淫,冰毒'),
      help: L(
        'AI 返回内容命中这些词（含内置默认违禁词库）时拒绝展示并提示内容不合规。留空 = 仅用内置默认词库（色情/赌博/毒品/诈骗/暴恐等明确违法词）。',
        'AI 返回內容命中這些詞（含內置默認違禁詞庫）時拒絕展示並提示內容不合規。留空 = 僅用內置默認詞庫（色情/賭博/毒品/詐騙/暴恐等明確違法詞）。',
        'When AI output hits these words (plus the built-in default list), it is refused and shown as non-compliant. Blank = built-in default list only (explicitly illegal terms: prostitution/gambling/drugs/fraud/terror).',
        'При попадании этих слов в вывод ИИ (плюс встроенный список) вывод отклоняется как несоответствующий. Пусто = только встроенный список.',
        'เมื่อเอาต์พุต AI ตรงคำเหล่านี้ (รวมรายการเริ่มต้น) จะถูกปฏิเสธว่าไม่เป็นไปตามข้อกำหนด ว่าง = ใช้รายการเริ่มต้นเท่านั้น',
        'Trifft die KI-Ausgabe diese Wörter (plus eingebaute Standardliste), wird sie als nicht konform abgelehnt. Leer = nur eingebaute Liste.',
        'AI 出力がこれらの語（内蔵デフォルトリスト含む）に該当する場合、非準拠として拒否。空欄 = 内蔵リストのみ。',
        'AI 출력이 이 단어들(내장 기본 목록 포함)에 해당하면 부적합으로 거부. 비우면 내장 목록만 사용.',
        'Si la salida de IA contiene estas palabras (más la lista integrada), se rechaza por no conforme. Vacío = solo lista integrada.',
        'Si la sortie IA contient ces mots (plus la liste intégrée), elle est refusée comme non conforme. Vide = liste intégrée uniquement.',
      ),
      initialValue: '',
    },
    {
      key: 'aiDailyCostCap',
      target: 'config' as const,
      type: 'text' as const,
      numeric: true,
      label: L('每日成本上限（经验值）', '每日成本上限（經驗值）', 'Daily cost cap (exp)', 'Дневной лимит стоимости (опыт)', 'เพดานต้นทุนรายวัน (XP)', 'Tägliches Kostenlimit (Erfahrungspunkte)', '1 日あたりのコスト上限（経験値）', '일일 비용 상한(경험치)', 'Tope de coste diario (XP)', 'Plafond de coût quotidien (XP)'),
      placeholder: L('0 = 不限（默认）', '0 = 不限（默認）', '0 = unlimited (default)', '0 = без лимита', '0 = ไม่จำกัด', '0 = unbegrenzt', '0 = 上限なし', '0 = 제한 없음', '0 = ilimitado', '0 = illimité'),
      help: L(
        'AI 调用每日（UTC 日）累计成本（经验值）达到此上限后，当日内后续调用一律拒绝（429）。基于 bbs_ai_audit 实际扣费统计。0=不限。',
        'AI 調用每日（UTC 日）累計成本（經驗值）達到此上限後，當日內後續調用一律拒絕（429）。基於 bbs_ai_audit 實際扣費統計。0=不限。',
        'After the daily (UTC day) cumulative AI cost (exp) reaches this cap, further calls are refused (429) for the rest of the day, based on actual charges in bbs_ai_audit. 0 = unlimited.',
        'После достижения дневного лимита стоимости ИИ (опыт) дальнейшие вызовы отклоняются (429), по фактическим списаниям в bbs_ai_audit. 0 = без лимита.',
        'เมื่อต้นทุน AI สะสมรายวันถึงเพดานนี้ การเรียกต่อไปจะถูกปฏิเสธ (429) อิงจากยอดจริงใน bbs_ai_audit 0 = ไม่จำกัด',
        'Nach Erreichen des täglichen KI-Kostenlimits (Erfahrungspunkte) werden weitere Aufrufe (429) abgelehnt, basierend auf tatsächlichen Abbuchungen in bbs_ai_audit. 0 = unbegrenzt.',
        'AI の日次コスト上限（経験値）に達すると、その日の以降の呼び出しは 429 で拒否（bbs_ai_audit の実請求に基づく）。0 = 上限なし。',
        '일일 AI 비용 상한(경험치)에 도달하면 그날의 이후 호출은 429로 거부(bbs_ai_audit 실제 청구 기준). 0 = 제한 없음.',
        'Tras alcanzar el tope de coste diario de IA (exp), las llamadas posteriores del día se rechazan (429), según cargos reales en bbs_ai_audit. 0 = ilimitado.',
        'Une fois le plafond de coût quotidien IA (XP) atteint, les appels suivants du jour sont refusés (429), d’après les débits réels dans bbs_ai_audit. 0 = illimité.',
      ),
      initialValue: 0,
    },
  ],
};

/* ---------------- per-uid 内存限流（per-isolate，零外部写） ---------------- */
/* ---------------- 纯逻辑由 ./pure 提供（单测友好） ---------------- */

/** 最小上下文面（registerRoute 注入的是 Hono Context，这里只用到这几个成员） */
interface AiCtx {
  env: Env;
  req: {
    json: () => Promise<Record<string, unknown>>;
    header: (k: string) => string | null;
  };
  get: (k: string) => unknown;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** 公开 API 路由 handler：POST /ai/chat（仅登录用户，登录态经 loadViewer 双轨校验） */
function aiChatHandler() {
  return async (c: unknown): Promise<Response> => {
    const ctx = c as AiCtx;
    const db = ctx.get('db') as D1b;
    const cache = ctx.get('cache') as Cache;

    // ① 登录校验：/ai/chat 非 /api 路径，CSRF 中间件豁免，故用 loadViewer（sid/JWT 双轨）把关。
    //    loadViewer 第 3 参要求 ViewerCtx（env/req.url/req.header/header，get 可选）；
    //    ViewerCtx 未导出，用结构断言适配 Hono Context（req.url 用于 session 续期）。
    const v = await loadViewer(
      cache,
      db,
      c as {
        env: Env;
        req: { url: string; header: (name: string) => string | undefined };
        header: (name: string, value: string) => void;
        get?: (key: string) => unknown;
      },
    );
    if (!v.uid) {
      return json({ code: 401, message: t0('common.pleaseLogin') }, 401);
    }

    // ② 限流：每用户每分钟 20 次（KV 跨实例，多 isolate 一致），超额即拒
    if (!(await rateLimitAllow(ctx.env.CACHE, v.uid))) {
      return json({ code: 429, message: 'Rate limit exceeded' }, 429);
    }

    let body: Record<string, unknown>;
    try {
      body = await ctx.req.json();
    } catch {
      return json({ code: -1, message: t0('common.invalidJson') });
    }

    const provider = String(body.provider ?? '');
    const prompt = String(body.prompt ?? '').trim();
    const action = String(body.action ?? 'continue') as 'continue' | 'polish' | 'summarize' | 'translate';
    const targetLang = String(body.targetLang ?? 'zh-cn');

    if (!provider || !prompt) {
      return json({ code: -1, message: 'provider and prompt are required' });
    }

    // 读扩展配置（aiCost 固定费 / aiTokenCost 按 token 计费 / aiDailyQuota 日配额 / aiFailover 备用链 / customProviders 自定义供应商）。
    //    需在解析供应商之前：自定义供应商来自 config.customProviders。
    const extCfg = await loadExtConfig(cache, db, 'ai');
    const providerDef = getAllProviders(extCfg).find((p) => p.id === provider);
    if (!providerDef) {
      return json({ code: -1, message: `unknown provider: ${provider}` });
    }

    // 读密钥（AES-GCM 解密）
    const secret = await loadExtSecret(db, 'ai', ctx.env);
    const apiKey = String(secret[providerDef.secretKey] ?? '').trim();
    if (!apiKey) {
      return json({ code: 503, message: `${provider} API key not configured` }, 503);
    }
    const cost = Math.max(0, Math.trunc(Number(extCfg['aiCost'] ?? 0)));
    const tokenCost = Math.max(0, Math.trunc(Number(extCfg['aiTokenCost'] ?? 0)));
    const quota = Math.max(0, Math.trunc(Number(extCfg['aiDailyQuota'] ?? 0)));
    const costCap = Math.max(0, Math.trunc(Number(extCfg['aiDailyCostCap'] ?? 0)));

    // A3 合规过滤：内置默认违禁词库 + 后台配置扩展（逗号分隔）。命中则拒绝展示（内容不合规）。
    const blockWords = [
      ...DEFAULT_BLOCK_LIST,
      ...String(extCfg['aiBlockWords'] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ];
    const findBlocked = (txt: string): string | null => blockWords.find((w) => w && txt.includes(w)) ?? null;

    // ③ 日配额闸门（D1 原子 UPSERT，按 uid+UTC 日分桶；多 isolate 并发以数据库权威计数判定）：
    //    在计费/调上游之前先拦并占位，超额直接 429，避免无效扣费。
    if (!(await kvQuotaAllow(ctx.env.CACHE, v.uid, quota, db))) {
      return json({ code: 429, message: t0('ai.quotaExceeded') }, 429);
    }

    /* A4 日成本上限：由「读审计 SUM(cost) 后写」改为「调用前原子预留，调用后按实际 cost 校正/释放」。
     * 预留走 rate_counter 的 ai_cost 日桶，与审计表口径一致（UTC 日）；超限立即释放预留。
     * 计费/上游失败路径一律释放，成功路径以实际 bill 校正，审计随后同步落库。 */
    let reservedCost = 0;
    const releaseCost = async (): Promise<void> => {
      if (reservedCost <= 0) return;
      await aiCostRelease(db, v.uid, reservedCost);
      reservedCost = 0;
    };
    const reconcileCost = async (bill: number): Promise<void> => {
      if (bill > reservedCost) {
        const total = await aiCostReserve(db, v.uid, bill - reservedCost);
        reservedCost = bill;
        if (costCap > 0 && total > costCap) {
          console.warn(`[ai] cost cap overshot by actual bill uid=${v.uid} total=${total} cap=${costCap}`);
        }
      } else if (bill < reservedCost) {
        await aiCostRelease(db, v.uid, reservedCost - bill);
        reservedCost = bill;
      }
    };
    if (costCap > 0) {
      const total = await aiCostReserve(db, v.uid, cost);
      reservedCost = cost;
      if (total > costCap) {
        await releaseCost();
        return json({ code: 429, message: t0('ai.costCapExceeded') }, 429);
      }
    }

    // ④ 端点可用性先查（baseUrl 留空 = 非可外部调用供应商）：在扣费前拦，避免无效扣费。
    if (!providerDef.baseUrl) {
      await releaseCost();
      return json({ code: 503, message: `${provider} endpoint not configured / not publicly available` }, 503);
    }

    // ⑤ 计费前置闸门：先扣经验值，余额不足即 403 拒绝。
    //    bizKey 带随机尾缀：同秒多次调用不被幂等键去重（避免第二次误判 already 而漏扣）。
    const bizKey = `ai_chat:${v.uid}:${Math.floor(Date.now() / 1000)}:${Math.random().toString(36).slice(2, 8)}`;
    let charged = false;
    if (cost > 0) {
      const r = await chargePoints({ db, cache }, {
        uid: v.uid,
        price: cost,
        reason: 'ai_chat',
        bizKey,
        ts: Math.floor(Date.now() / 1000),
      });
      if (r === 'insufficient') {
        await releaseCost();
        return json({ code: 403, message: t0('credits.insufficient') }, 403);
      }
      if (r === 'charged') charged = true;
      // r === 'already' 不可能（bizKey 含随机尾缀），但防御性放行
    }

    // 上游失败/网络异常时回滚已扣费（保持账本完整，扣费与结果对称）
    const refund = () => {
      if (!charged) return Promise.resolve();
      return applyPointChange({ db, cache }, {
        uid: v.uid,
        change: cost,
        reason: 'ai_chat',
        bizKey: `${bizKey}:refund`,
        ts: Math.floor(Date.now() / 1000),
      });
    };

    /* token 计费结算（按实际 usage 补差）：总费 = max(aiCost 固定, aiTokenCost × ceil(total/1000))。
     * 补差经 chargePoints 幂等键扣；余额不足返回 {ok:false}（调用方整体回滚并返回 402）。
     * tokenCost<=0 或无需补差 → {ok:true, bill:cost}。 */
    const settleTokenCharge = async (
      usage?: { prompt_tokens?: number; completion_tokens?: number },
    ): Promise<{ ok: boolean; bill: number }> => {
      if (tokenCost <= 0) return { ok: true, bill: cost };
      const total = (usage?.prompt_tokens ?? 0) + (usage?.completion_tokens ?? 0);
      const bill = Math.max(cost, tokenCost * Math.ceil(total / 1000));
      const delta = bill - cost;
      if (delta <= 0) return { ok: true, bill: cost };
      const r = await chargePoints({ db, cache }, {
        uid: v.uid,
        price: delta,
        reason: 'ai_chat',
        bizKey: `${bizKey}:tok`,
        ts: Math.floor(Date.now() / 1000),
      });
      if (r === 'insufficient') return { ok: false, bill };
      return { ok: true, bill };
    };

    const systemPrompt = buildSystemPrompt(action, targetLang);
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ];

    // 模型优先级：请求显式 model > 后台配置 <provider>Model > 供应商默认（内置 DEFAULT_MODELS / 自定义 defaultModel）；空则交给上游默认。
    const model = String(body.model ?? extCfg[`${provider}Model`] ?? providerDef.defaultModel ?? '');
    const stream = body.stream === true;
    const startedAt = Date.now();

    /* AI 调用审计（M）：独立落 bbs_ai_audit（provider/token/耗时/成败）。
     * A4：改为 await，不再 fire-and-forget——审计是成本上限的账本来源，异步写会在进程退出时丢账。 */
    const auditFn = async (
      ok: boolean,
      usage: { prompt_tokens?: number; completion_tokens?: number } | undefined,
      error?: string,
      bill?: number,
    ): Promise<void> => {
      await writeAiAudit(db, { uid: v.uid, provider, model: model || DEFAULT_MODELS[provider] || '', action, stream, ok, usage, cost: bill ?? cost, ms: Date.now() - startedAt, error });
    };

    /* 供应商故障转移链（#12）：主 provider 失败时按 aiFailover 顺序尝试已配密钥的备用。
     * 仅纳入端点有效（baseUrl 非空）且密钥非空的候选；主 provider 固定在首位。 */
    const providerChain = buildProviderChain(secret, extCfg, provider, model, String(extCfg['aiFailover'] ?? ''));

    /* 流式分支（SSE）：上游 stream:true 逐帧透传 data: 行；
     * 成功收口才扣费+配额+1，中途异常/上游报错走 refund() 对称回滚。 */
    if (stream) {
      return streamSse({
        chain: providerChain, messages,
        temperature: action === 'polish' ? 0.7 : 0.3,
        uid: v.uid,
        kv: ctx.env.CACHE,
        db,
        settle: settleTokenCharge,
        refund,
        costSettle: reconcileCost,
        costRelease: releaseCost,
        blockWords,
        audit: (ok, usage, error, bill) => auditFn(ok, usage, error, bill),
      });
    }

    // 调用 OpenAI-compatible chat/completions（故障转移：按链顺序尝试，全败才报错）
    try {
      let res: Response | null = null;
      let lastErr = '';
      for (const c of providerChain) {
        try {
          const r = await fetch(`${c.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${c.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: c.model || undefined,
              messages,
              max_tokens: 2048,
              temperature: action === 'polish' ? 0.7 : 0.3,
            }),
          });
          if (r.ok) {
            res = r;
            break;
          }
          lastErr = `AI provider error (${r.status}) from ${c.provider}`;
          await r.text().catch(() => undefined); // 释放 body
        } catch (e) {
          lastErr = `AI request failed from ${c.provider}: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
      if (!res) {
        await releaseCost();
        await refund();
        await auditFn(false, undefined, lastErr || 'AI provider unavailable');
        return json({ code: -1, message: lastErr || 'AI provider unavailable' }, 502);
      }

      const j = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = j.choices?.[0]?.message?.content ?? '';
      // A3 合规过滤：命中违禁词 → 回滚已扣费 + 不递增配额 + 拒绝展示
      const blockedWord = findBlocked(text);
      if (blockedWord) {
        await releaseCost();
        await refund();
        await auditFn(false, j.usage, `content blocked by compliance filter: ${blockedWord}`);
        return json({ code: 422, message: t0('ai.blockedContent') }, 422);
      }
      await kvQuotaIncrement(ctx.env.CACHE, v.uid, db);
      const settle = await settleTokenCharge(j.usage);
      if (!settle.ok) {
        await releaseCost();
        await refund();
        await auditFn(false, j.usage, 'insufficient balance for token usage');
        return json({ code: 402, message: t0('credits.insufficient') }, 402);
      }
      await reconcileCost(settle.bill);
      await auditFn(true, j.usage, undefined, settle.bill);
      return json({
        code: 0,
        data: {
          text,
          usage: j.usage,
          provider,
          model: model || DEFAULT_MODELS[provider] || 'default',
          charged: settle.bill,
        },
      });
    } catch (e) {
      await releaseCost();
      await refund();
      await auditFn(false, undefined, e instanceof Error ? e.message : String(e));
      return json({ code: -1, message: `AI request failed: ${e instanceof Error ? e.message : String(e)}` }, 502);
    }
  };
}

interface StreamSseArgs {
  chain: { provider: string; model: string; apiKey: string; baseUrl: string }[];
  messages: { role: string; content: string }[];
  temperature: number;
  uid: number;
  kv: KVNamespace;
  db: D1b;
  settle: (usage?: { prompt_tokens?: number; completion_tokens?: number }) => Promise<{ ok: boolean; bill: number }>;
  refund: () => Promise<unknown>;
  /** A4 成本预留：成功按实际账单校正，失败释放 */
  costSettle: (bill: number) => Promise<void>;
  costRelease: () => Promise<void>;
  /** A3 合规过滤：命中即中断流并回滚 */
  blockWords: string[];
  /** AI 调用审计（M）：流结束/失败时回调（ok/usage/error；ms 由调用方闭包计算） */
  audit: (ok: boolean, usage?: { prompt_tokens?: number; completion_tokens?: number }, error?: string, bill?: number) => Promise<void>;
}
function streamSse(a: StreamSseArgs): Promise<Response> {
  const { chain, messages, temperature, uid, kv, db, settle, refund, costSettle, costRelease, audit, blockWords } = a;
  return (async () => {
    const encoder = new TextEncoder();
    /* 故障转移：按链顺序尝试上游，第一个 2xx 即启用；全部失败才回滚+报错。 */
    let upstream: Response | null = null;
    let lastErr = '';
    for (const c of chain) {
      try {
        const res = await fetch(`${c.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${c.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: c.model || undefined, messages, max_tokens: 2048,
            temperature, stream: true,
            stream_options: { include_usage: true },
          }),
        });
        if (res.ok) {
          upstream = res;
          break;
        }
        lastErr = `AI provider error (${res.status}) from ${c.provider}`;
        await res.text().catch(() => undefined); // 释放 body
      } catch (e) {
        lastErr = `AI request failed from ${c.provider}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (!upstream) {
      await costRelease();
      await refund();
      return json({ code: -1, message: lastErr || 'AI provider unavailable' }, 502);
    }
    if (!upstream.body) {
      await costRelease();
      await refund();
      return json({ code: -1, message: 'AI provider returned empty stream' }, 502);
    }
    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    void decoder;
    void reader;

    /* 上游 SSE 逐行读取 → 本站 SSE 帧（text/event-stream）：
     *  data: {"d":"<delta>"}      增量文本
     *  data: {"done":true,...}    上游正常收尾（保持已扣费 + 配额+1）
     *  data: {"error":"..."}      上游报错/网络中断（refund 回滚）
     * 流结束前不提前扣费（已在前置闸门扣），仅成功收尾时确认配额。 */
    const sseStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let buffer = '';
        let acc = '';
        let settled = false;
        let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
        const send = (obj: unknown) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          } catch {
            /* 客户端已断开，忽略 */
          }
        };
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx: number;
            while ((idx = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, idx).replace(/\r$/, '');
              buffer = buffer.slice(idx + 1);
              if (!line.startsWith('data:')) continue;
              const payload = line.slice(5).trim();
              if (!payload) continue;
              if (payload === '[DONE]') {
                settled = true;
                await kvQuotaIncrement(kv, uid, db);
                const s = await settle(usage);
                if (!s.ok) {
                  await costRelease();
                  await refund();
                  await audit(false, usage, 'insufficient balance for token usage');
                  send({ error: 'insufficient balance for token usage' });
                } else {
                  await costSettle(s.bill);
                  await audit(true, usage, undefined, s.bill);
                  send({ done: true, charged: s.bill });
                }
                break;
              }
              let j: { choices?: { delta?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: string } = {};
              try {
                j = JSON.parse(payload);
              } catch {
                continue; // 半帧/噪声丢弃
              }
              if (j.error) {
                settled = true;
                await costRelease();
                await refund();
                await audit(false, usage, j.error);
                send({ error: j.error });
                break;
              }
              if (j.usage && (j.usage.prompt_tokens || j.usage.completion_tokens)) usage = j.usage;
              const delta = j.choices?.[0]?.delta?.content ?? '';
              if (delta) {
                acc += delta;
                const bw = blockWords.find((w) => w && acc.includes(w));
                if (bw) {
                  settled = true;
                  await costRelease();
                  await refund();
                  await audit(false, usage, `content blocked by compliance filter: ${bw}`);
                  send({ error: 'content blocked by compliance filter' });
                  break;
                }
                send({ d: delta });
              }
            }
            if (settled) break;
          }
          if (!settled) {
            // 上游流被截断但未发 [DONE]/error：按失败处理，回滚
            await costRelease();
            await refund();
            await audit(false, usage, 'AI stream ended unexpectedly');
            send({ error: 'AI stream ended unexpectedly' });
          }
        } catch (e) {
          if (!settled) {
            await costRelease();
            await refund();
          }
          await audit(false, usage, `AI stream interrupted: ${e instanceof Error ? e.message : String(e)}`);
          send({ error: `AI stream interrupted: ${e instanceof Error ? e.message : String(e)}` });
        } finally {
          try {
            controller.close();
          } catch {
            /* 已关闭 */
          }
        }
      },
    });

    return new Response(sseStream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      },
    });
  })();
}

/* ---------------- 用户级 AI 偏好（#11）：KV 存默认 provider，跨设备一致 ---------------- */
const AI_PREF_PREFIX = 'aip:';

/** 登录态经 loadViewer 校验；失败返回 null 表示已写响应（401）。 */
async function requireAiViewer(c: unknown): Promise<{ uid: number; kv: KVNamespace } | null> {
  const ctx = c as AiCtx;
  const db = ctx.get('db') as D1b;
  const cache = ctx.get('cache') as Cache;
  const v = await loadViewer(
    cache,
    db,
    c as { env: Env; req: { url: string; header: (name: string) => string | undefined }; header: (name: string, value: string) => void; get?: (key: string) => unknown },
  );
  if (!v.uid) return null;
  return { uid: v.uid, kv: ctx.env.CACHE };
}

/** GET /ai/pref：读用户默认 provider（KV 持久化，跨设备一致） */
function aiPrefReadHandler() {
  return async (c: unknown): Promise<Response> => {
    const u = await requireAiViewer(c);
    if (!u) return json({ code: 401, message: t0('common.pleaseLogin') }, 401);
    try {
      const raw = (await u.kv.get(`${AI_PREF_PREFIX}${u.uid}`)) ?? '';
      const parsed = raw ? (JSON.parse(raw) as { provider?: string }) : {};
      return json({ code: 0, data: { provider: parsed.provider ?? '' } });
    } catch {
      return json({ code: 0, data: { provider: '' } });
    }
  };
}

/** POST /ai/pref：保存用户默认 provider（空串=清除，回退到全局默认） */
function aiPrefWriteHandler() {
  return async (c: unknown): Promise<Response> => {
    const u = await requireAiViewer(c);
    if (!u) return json({ code: 401, message: t0('common.pleaseLogin') }, 401);
    const body = await (c as AiCtx).req.json().catch(() => ({} as Record<string, unknown>));
    const provider = String(body.provider ?? '').trim();
    if (provider) {
      const ctx = c as AiCtx;
      const db = ctx.get('db') as D1b;
      const cache = ctx.get('cache') as Cache;
      const extCfg = await loadExtConfig(cache, db, 'ai');
      if (!getAllProviders(extCfg).some((p) => p.id === provider)) {
        return json({ code: -1, message: `unknown provider: ${provider}` });
      }
    }
    try {
      if (provider) {
        await u.kv.put(`${AI_PREF_PREFIX}${u.uid}`, JSON.stringify({ provider }), { expirationTtl: 86400 * 365 });
      } else {
        await u.kv.delete(`${AI_PREF_PREFIX}${u.uid}`);
      }
      return json({ code: 0, data: { provider } });
    } catch (e) {
      return json({ code: -1, message: `AI pref save failed: ${e instanceof Error ? e.message : String(e)}` }, 500);
    }
  };
}

/* ---------------- 供应商故障转移链（#12）：构建 + 上游非流式调用（handler 与摘要回填共用） ---------------- */

interface ChainEntry {
  provider: string;
  model: string;
  apiKey: string;
  baseUrl: string;
}

/** 单供应商链项：端点有效且密钥非空才返回（无效=null），供链构建过滤 */
function chainEntry(secret: Record<string, unknown>, extCfg: Record<string, unknown>, pid: string, model: string): ChainEntry | null {
  const def = getAllProviders(extCfg).find((x) => x.id === pid);
  if (!def || !def.baseUrl) return null;
  const apiKey = String(secret[def.secretKey] ?? '').trim();
  if (!apiKey) return null;
  return { provider: pid, model: model || def.defaultModel || '', apiKey, baseUrl: def.baseUrl };
}

/** 主 + 备用链（failoverCsv 逗号分隔；仅纳入已配密钥且端点有效者；主固定在首位） */
function buildProviderChain(secret: Record<string, unknown>, extCfg: Record<string, unknown>, primary: string, model: string, failoverCsv: string): ChainEntry[] {
  const chain: ChainEntry[] = [];
  const first = chainEntry(secret, extCfg, primary, model);
  if (first) chain.push(first);
  const seen = new Set<string>([primary]);
  for (const p of String(failoverCsv ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !seen.has(s))) {
    const e = chainEntry(secret, extCfg, p, '');
    if (e) {
      chain.push(e);
      seen.add(p);
    }
  }
  return chain;
}

/** 上游非流式 chat/completions：按链顺序尝试，第一个 2xx 返回 {ok,data,provider}；全败返回 {ok:false,error} */
async function chatCompletionOnce(
  chain: ChainEntry[],
  messages: { role: string; content: string }[],
  temperature: number,
): Promise<{ ok: boolean; data?: { text: string; usage?: { prompt_tokens?: number; completion_tokens?: number } }; provider?: string; error?: string }> {
  let lastErr = '';
  for (const c of chain) {
    try {
      const r = await fetch(`${c.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: c.model || undefined, messages, max_tokens: 2048, temperature }),
      });
      if (r.ok) {
        const j = (await r.json()) as {
          choices?: { message?: { content?: string } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        return { ok: true, data: { text: j.choices?.[0]?.message?.content ?? '', usage: j.usage }, provider: c.provider };
      }
      lastErr = `AI provider error (${r.status}) from ${c.provider}`;
      await r.text().catch(() => undefined);
    } catch (e) {
      lastErr = `AI request failed from ${c.provider}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return { ok: false, error: lastErr || 'AI provider unavailable' };
}

/* ---------------- AI 调用审计（M）：独立落 bbs_ai_audit，含 provider/token/耗时/成败 ---------------- */
interface AiAuditEntry {
  uid: number;
  provider: string;
  model: string;
  action: string;
  stream: boolean;
  ok: boolean;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  cost: number;
  ms: number;
  error?: string;
}

/** 审计落库（失败静默：审计绝不影响 AI 主流程；AI 调用低频，写量可忽略） */
async function writeAiAudit(db: D1b, e: AiAuditEntry): Promise<void> {
  try {
    const pt = e.usage?.prompt_tokens ?? 0;
    const ct = e.usage?.completion_tokens ?? 0;
    await db
      .prepare(
        'INSERT INTO bbs_ai_audit (uid,provider,model,action,stream,ok,prompt_tokens,completion_tokens,total_tokens,cost,ms,error,create_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .bind(e.uid, e.provider, e.model, e.action, e.stream ? 1 : 0, e.ok ? 1 : 0, pt, ct, pt + ct, e.cost, e.ms, e.error ?? '', Math.floor(Date.now() / 1000))
      .run();
  } catch (err) {
    console.warn('[ai] audit insert failed:', err instanceof Error ? err.message : err);
  }
}

/* ---------------- #20 服务端 AI 摘要回填 summary 列 ---------------- */
/* 发帖后异步（waitUntil）生成更优摘要写 bbs_thread.summary（列表展示用，≤300 字）。
 * 失败/未启用/无密钥一律静默：绝不拖慢或阻断写路径，也绝不因回填失败报错给发帖者。
 * 受 aiDailyQuota 配额闸门限制（防反复发帖刷 AI）；不额外扣积分（发帖已走积分体系）。 */

const SUMMARY_STORE_MAX = 300;

/** 回填入口：write/core.ts 在 createThreadCore 尾部调用。
 * 仅在存在执行上下文（executionCtx.waitUntil）时后台触发 —— 回填属后台任务，绝不占用发帖请求的 D1 预算；
 * 无执行上下文（测试/缺省部署）时静默跳过，保持「写路径零额外 D1」纪律。 */
export function maybeBackfillThreadSummary(
  deps: { db: D1b; cache: Cache; env: Env; waitUntil?: (p: Promise<unknown>) => void },
  arg: { tid: number; uid: number; subject: string; message: string },
): void {
  if (!deps.waitUntil) return;
  deps.waitUntil(backfillThreadSummary(deps, arg).catch(() => undefined));
}

async function backfillThreadSummary(
  deps: { db: D1b; cache: Cache; env: Env; waitUntil?: (p: Promise<unknown>) => void },
  arg: { tid: number; uid: number; subject: string; message: string },
): Promise<void> {
  const extCfg = await loadExtConfig(deps.cache, deps.db, 'ai');
  // ① 开关：aiSummaryBackfill=1 才回填
  if (String(extCfg['aiSummaryBackfill'] ?? '0') !== '1') return;
  // ② 配额闸门（防反复发帖刷 AI；quota<=0 不限）
  const quota = Math.max(0, Math.trunc(Number(extCfg['aiDailyQuota'] ?? 0)));
  if (!(await kvQuotaAllow(deps.env.CACHE, arg.uid, quota, deps.db))) return;
  // ③ 默认 provider + 密钥（未配密钥静默跳过）
  const provider = String(extCfg['aiDefaultProvider'] ?? 'tongyi');
  const secret = await loadExtSecret(deps.db, 'ai', deps.env);
  const chain = buildProviderChain(secret, extCfg, provider, '', String(extCfg['aiFailover'] ?? ''));
  if (!chain.length) return;
  // ④ 调上游（summarize 提示词；主贴截断控制成本）
  const prompt = `[Subject] ${arg.subject}\n[OP] ${arg.message.slice(0, 6000)}`;
  const messages = [{ role: 'system', content: buildSystemPrompt('summarize', 'zh-cn') }, { role: 'user', content: prompt }];
  const r = await chatCompletionOnce(chain, messages, 0.3);
  if (!r.ok || !r.data?.text) return;
  // ⑤ 写回 summary 列（截断 ≤300 字，与 extractSummary 同上限；待审帖也写，审核通过即生效）
  const summary = r.data.text.trim().slice(0, SUMMARY_STORE_MAX);
  if (!summary) return;
  await deps.db.prepare('UPDATE bbs_thread SET summary = ? WHERE tid = ?').bind(summary, arg.tid).run();
  await kvQuotaIncrement(deps.env.CACHE, arg.uid, deps.db);
}

/** 测试单个供应商配置（后台「测试模型配置」按钮）：读密钥 + 配置模型，向上游发最小请求验证。
 * 不扣积分、不写审计、不走故障转移——只验证「密钥有效 + 模型可用」。 */
export async function aiTestProvider(
  db: D1b,
  cache: Cache,
  env: Env,
  provider: string,
): Promise<{ ok: boolean; message: string; model: string }> {
  const extCfg = await loadExtConfig(cache, db, 'ai');
  const def = getAllProviders(extCfg).find((p) => p.id === provider);
  if (!def) return { ok: false, message: `unknown provider: ${provider}`, model: '' };
  if (!def.baseUrl) return { ok: false, message: `${provider} endpoint not configured / not publicly available`, model: '' };
  const secret = await loadExtSecret(db, 'ai', env);
  const apiKey = String(secret[def.secretKey] ?? '').trim();
  if (!apiKey) return { ok: false, message: `${provider} API key not configured`, model: '' };
  const model = String(extCfg[`${provider}Model`] ?? def.defaultModel ?? '');
  try {
    const r = await fetch(`${def.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model || undefined,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 8,
        temperature: 0,
      }),
    });
    if (r.ok) {
      return { ok: true, message: `OK — ${model || '(default model)'} responded normally`, model };
    }
    const body = await r.text().catch(() => '');
    return { ok: false, message: `HTTP ${r.status}: ${body.slice(0, 200)}`, model };
  } catch (e) {
    return { ok: false, message: `request failed: ${e instanceof Error ? e.message : String(e)}`, model };
  }
}

export const aiProviderModule: ExtensionModule = {
  manifest: {
    id: 'ai',
    name: L('AI 大模型接入', 'AI 大模型接入', 'AI LLM Integration', 'Интеграция ИИ', 'การเชื่อมต่อ AI', 'KI-Integration', 'AI LLM 連携', 'AI LLM 연동', 'Integración IA', 'Intégration IA'),
    version: '1.0.0',
    installed: 1,
    enable: 0, // 出厂停用：未配密钥前不暴露入口
  },
  schema: aiProviderSchema,
  setup(api: ExtensionApi) {
    // 契约 ③ 只接管非 /api 路径 → 端点取 /ai/chat（CSRF 中间件同步豁免，登录态经 loadViewer 校验）
    api.registerRoute('POST', '/ai/chat', aiChatHandler());

    // #11 用户级 AI 偏好：GET/POST /ai/pref（KV 持久化，登录用户可读/存默认 provider）
    api.registerRoute('GET', '/ai/pref', aiPrefReadHandler());
    api.registerRoute('POST', '/ai/pref', aiPrefWriteHandler());

    // 贡献 bootstrap：前台据此知道 AI 功能是否可用 + 默认 provider + 可用供应商列表（含自定义）
    api.contributeBootstrap(async (ext) => {
      ext['aiEnabled'] = true;
      ext['aiDefaultProvider'] = 'tongyi';
      const ctx = api.ctx as { db: D1b; cache: Cache; env: Env } | null;
      if (!ctx) return;
      try {
        const secret = await loadExtSecret(ctx.db, 'ai', ctx.env);
        const extCfg = await loadExtConfig(ctx.cache, ctx.db, 'ai');
        const all = getAllProviders(extCfg);
        // 全部供应商（内置 + 自定义）：内置 name 留空（前台走 ai_provider_* 词条），自定义用配置 name；
        // hasKey 供前台禁用未配密钥的选项。
        ext['aiProviders'] = all.map((p) => ({
          id: p.id,
          name: p.builtin ? '' : (typeof p.name === 'string' ? p.name : p.id),
          defaultModel: p.defaultModel,
          hasKey: Boolean(String(secret[p.secretKey] ?? '').trim()),
        }));
        // 默认供应商 = 第一个已配密钥者；全未配则回退 tongyi（避免默认落到未配密钥供应商导致 503）
        const firstWithKey = all.find((p) => Boolean(String(secret[p.secretKey] ?? '').trim()));
        ext['aiDefaultProvider'] = firstWithKey?.id ?? 'tongyi';
      } catch {
        /* bootstrap 失败不阻断渲染，仅不下发 aiProviders */
      }
    });
  },
};
