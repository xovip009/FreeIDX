/**
 * 扩展详情 / 配置（/admin/extensions/:id，§4.10）。
 * 结构：卡体内一条媒体行（54×54 图标砖，取自 ./ext-icon 与列表卡同源、`<h4>` 名称+版本、brief 段）
 * → `<hr>` → 双列元信息栅格 → `<hr>` → 提示条 → 居中按钮行；卡**外**另有 [返回]（次要按钮，width:210px）。
 *
 * 配置区已**表单化**（尽量不让管理员写 JSON）：
 *  - 有 schema 的插件默认渲染结构化表单：开关/文本/键值行 + 每项 help 说明获取方法；
 *    顶部 intro 说明「开箱即用」的部分，零配置插件（card）直接声明无需配置。
 *    schema 由**插件自声明**（挂后端 ExtensionModule，随 GET /api/admin/extensions/:id 下发，
 *    target 已由服务端归一化：password→secret）；旧 api / 无 schema 插件自动降级裸 JSON 高级模式。
 *  - 密钥类字段永不回显：GET 只回 secretKeys 键名 → 徽章「已配置/未配置」；保存走 PUT secretPatch
 *    增量合并（只提交填写了的键），实现「留空即保持原值」。
 *  - 右上角「高级模式」切换回裸 JSON 文本域（secret 整体覆盖），面向未知插件/兜底排查。
 * 三处按现实现改判（§7 记账，勿当遗漏）：
 *  1) 配置编辑落在本页（schema 与 ext:{id}:config 键位一一对应），不再依赖插件自带配置表单。
 *  2) 价格/安装量/销量/认证等列来自官方插件市场接口，本地扩展无数据，整体不出。
 *  3) [返回] 是回列表的链接，不用 history.back()——直接输 URL 进入本页时不会退出后台。
 */
import { useEffect, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { getExtension, putExtension, testAiProvider } from '../api';
import { useAdminLang, useAdminT, type AdminT } from '../t';
import { useAdminAction } from '../use-action';
import { apiErrorMessage } from '../../lib/errors';
import { extName } from '../extName';
import { ExtIcon } from './ext-icon';
import { AdSlotGrid } from './AdSlotGrid';
import { McpTokenGrid } from './McpTokenGrid';
import { extText, type ExtField } from '@freeidx/shared';
import { PLUGIN_TABS } from '../tabs';
import { Alert, Button, Card, Checkbox, ErrorState, LinkButton, Select, TabBar, cx, inputCls } from '../ui';

/** 文本域必须是 JSON 对象；空串视为空对象（提交 `{}` 即清空该项）——高级模式专用 */
function parseJsonObject(text: string, label: string, t: AdminT): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  let v: unknown;
  try {
    v = JSON.parse(trimmed);
  } catch {
    throw new Error(t('ext_json_invalid', '{label}不是合法的 JSON', { label }));
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(t('ext_json_not_object', '{label}需为 JSON 对象', { label }));
  return v as Record<string, unknown>;
}

/** 内置 AI 供应商（与后端 AI_PROVIDERS 对齐；label 走 ai_provider_* 词条，AdminT 合并 bbs 字典可命中） */
const BUILTIN_PROVIDERS = [
  { id: 'tongyi', key: 'ai_provider_tongyi' },
  { id: 'deepseek', key: 'ai_provider_deepseek' },
  { id: 'zhipu', key: 'ai_provider_zhipu' },
  { id: 'moka', key: 'ai_provider_moka' },
  { id: 'tianshu', key: 'ai_provider_tianshu' },
] as const;
const BUILTIN_PROVIDER_IDS = new Set<string>(BUILTIN_PROVIDERS.map((p) => p.id));
/** 自定义供应商 id 校验：小写字母/数字/中划线（OpenAI 兼容端点标识惯例） */
const CUSTOM_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

function getPath(obj: Record<string, unknown>, path: string[]): unknown {
  let cur: unknown = obj;
  for (const k of path) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

/** 不可变地按路径写值（中途缺对象则补建），返回新根对象 */
function setPath(obj: Record<string, unknown>, path: string[], v: unknown): Record<string, unknown> {
  const [head = '', ...rest] = path;
  if (!head) return obj;
  if (!rest.length) return { ...obj, [head]: v };
  const child = (obj[head] && typeof obj[head] === 'object' && !Array.isArray(obj[head])
    ? obj[head]
    : {}) as Record<string, unknown>;
  return { ...obj, [head]: setPath(child, rest, v) };
}

/** 字段标签行：label + （密钥的已配置徽章） */
function FieldLabel({ field, configured }: { field: ExtField; configured?: boolean }) {
  const t = useAdminT();
  const lang = useAdminLang();
  return (
    <span className="mb-[.5rem] flex items-center gap-2 font-medium">
      {extText(field.label, lang) || field.key}
      {field.target === 'secret' && (
        <span
          className={cx(
            'rounded-full px-2 py-0.5 text-[.75rem] font-normal',
            configured ? 'bg-success/10 text-success' : 'bg-canvas text-muted',
          )}
        >
          {configured ? t('ext_configured', '已配置') : t('ext_not_configured', '未配置')}
        </span>
      )}
    </span>
  );
}

/** 帮助文案（说明方法） */
function FieldHelp({ text }: { text: string }) {
  return <p className="mt-[.4rem] mb-0 text-xs leading-relaxed text-muted-2">{text}</p>;
}

/** kv 键值行：受控组件，对象是唯一数据源（改名=删旧键写新键），底部固定一行「添加」 */
function KvRows({
  field,
  value,
  onChange,
}: {
  field: ExtField;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const t = useAdminT();
  const lang = useAdminLang();
  const [addKey, setAddKey] = useState('');
  const [addVal, setAddVal] = useState('');
  const entries = Object.entries(value);
  const numeric = field.type === 'kv' && field.numeric;
  const coerce = (v: string): unknown => (numeric && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

  const rename = (oldKey: string, newKey: string): void => {
    const next: Record<string, unknown> = {};
    for (const [k, v] of entries) if (k !== oldKey) next[k] = v;
    const val = String(value[oldKey] ?? '');
    if (newKey.trim()) next[newKey.trim()] = coerce(val);
    onChange(next);
  };
  const setValue = (key: string, v: string): void => onChange({ ...value, [key]: coerce(v) });
  const remove = (key: string): void => {
    const next = { ...value };
    delete next[key];
    onChange(next);
  };
  const add = (): void => {
    const k = addKey.trim();
    if (!k) return;
    onChange({ ...value, [k]: coerce(addVal) });
    setAddKey('');
    setAddVal('');
  };

  return (
    <div className="space-y-1.5">
      {entries.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] gap-1.5">
          <input
            aria-label={extText(field.keyLabel, lang) || t('ext_key', '键')}
            value={k}
            spellCheck={false}
            onChange={(e) => rename(k, e.target.value)}
            className={cx(inputCls, 'font-mono text-[.8125rem]')}
          />
          <input
            aria-label={extText(field.valueLabel, lang) || t('ext_value', '值')}
            value={String(v ?? '')}
            spellCheck={false}
            onChange={(e) => setValue(k, e.target.value)}
            className={cx(inputCls, 'font-mono text-[.8125rem]')}
          />
          <Button type="button" variant="secondary" size="sm" onClick={() => remove(k)}>
            {t('delete', '删除')}
          </Button>
        </div>
      ))}
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] gap-1.5">
        <input
          aria-label={t('ext_add_key', '新增{label}', { label: extText(field.keyLabel, lang) || t('ext_key', '键') })}
          value={addKey}
          spellCheck={false}
          placeholder={extText(field.placeholder, lang) || extText(field.keyLabel, lang)}
          onChange={(e) => setAddKey(e.target.value)}
          className={cx(inputCls, 'font-mono text-[.8125rem]')}
        />
        <input
          aria-label={t('ext_add_value', '新增{label}', { label: extText(field.valueLabel, lang) || t('ext_value', '值') })}
          value={addVal}
          spellCheck={false}
          placeholder={extText(field.valueLabel, lang)}
          onChange={(e) => setAddVal(e.target.value)}
          className={cx(inputCls, 'font-mono text-[.8125rem]')}
        />
        <Button type="button" variant="secondary" size="sm" disabled={!addKey.trim()} onClick={add}>
          {t('ext_add', '添加')}
        </Button>
      </div>
    </div>
  );
}

export function ExtensionEditPage() {
  const t = useAdminT();
  const lang = useAdminLang();
  const id = useParams().id ?? '';
  const q = useQuery({ queryKey: ['admin', 'extensions', id], queryFn: () => getExtension(id) });
  const d = q.data;
  const schema = d?.schema; // 插件自声明 schema（API 下发）；未加载或无 schema 时降级高级模式

  const [draft, setDraft] = useState<Record<string, unknown> | null>(null); // 结构化模式的 config 副本
  const [secretDraft, setSecretDraft] = useState<Record<string, string>>({}); // 密钥输入（永不回显，初始全空）
  const [configText, setConfigText] = useState<string | null>(null); // 高级模式
  const [secretText, setSecretText] = useState(''); // 高级模式
  const [advancedOverride, setAdvancedOverride] = useState<boolean | null>(null);
  const advanced = advancedOverride ?? !schema; // 无 schema 的未知插件只有高级模式
  const [toggling, setToggling] = useState(false);

  useEffect(() => {
    if (d && draft === null) setDraft(JSON.parse(JSON.stringify(d.config ?? {})) as Record<string, unknown>);
    if (d && configText === null) setConfigText(JSON.stringify(d.config ?? {}, null, 2));
  }, [d, draft, configText]);

  /** 模式互切时同步两边状态，避免编辑内容丢失 */
  const toggleMode = (): void => {
    if (!advanced) {
      if (draft) setConfigText(JSON.stringify(draft, null, 2));
      setAdvancedOverride(true);
      return;
    }
    if (schema) {
      try {
        setDraft(configText === null ? JSON.parse(JSON.stringify(d?.config ?? {})) : parseJsonObject(configText, t('admin_ext_config', '配置'), t));
        setAdvancedOverride(false);
      } catch (e) {
        setFlash({ tone: 'warn', text: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    setAdvancedOverride(false);
  };

  /** 结构化保存：config 整体写；密钥只提交填写了的键（secretPatch 增量合并 → 留空即保持原值） */
  const saveStructured = async (): Promise<unknown> => {
    if (!schema || !draft) return undefined;
    for (const f of schema.fields) {
      if (f.type !== 'kv' || !f.keyPattern) continue;
      const obj = getPath(draft, f.path ?? [f.key]) as Record<string, unknown> | undefined;
      for (const k of Object.keys(obj ?? {})) {
        if (!k.trim()) throw new Error(t('ext_empty_key', '「{label}」存在空键名，请补全或删除该行', { label: extText(f.label, lang) }));
        if (!new RegExp(f.keyPattern).test(k)) throw new Error(t('ext_key_pattern_err', '「{label}」的键「{key}」不符合格式要求（{pattern}）', { label: extText(f.label, lang), key: k, pattern: f.keyPattern }));
      }
    }
    // 自定义供应商：id 仅限小写字母/数字/中划线，且不可与内置或其它自定义重复
    const customList = (draft.customProviders as Array<Record<string, unknown>> | undefined) ?? [];
    const customIds = customList.map((c) => String(c.id ?? '').trim()).filter(Boolean);
    for (const cid of customIds) {
      if (!CUSTOM_ID_RE.test(cid) || BUILTIN_PROVIDER_IDS.has(cid)) {
        throw new Error(t('admin_ai_custom_id_err', 'ID 仅限小写字母/数字/中划线，且不可与内置或其它自定义重复'));
      }
    }
    if (new Set(customIds).size !== customIds.length) {
      throw new Error(t('admin_ai_custom_id_err', 'ID 仅限小写字母/数字/中划线，且不可与内置或其它自定义重复'));
    }
    const body: { config?: Record<string, unknown>; secretPatch?: Record<string, unknown> } = {};
    if (schema.fields.length) body.config = draft;
    const patch: Record<string, unknown> = {};
    for (const f of schema.fields) {
      if (f.target !== 'secret') continue; // password / text / textarea 密钥统一走增量合并
      const v = secretDraft[f.key]?.trim();
      if (v) patch[f.key] = v;
    }
    // 自定义供应商密钥（存 ext:ai:secret 的 `${id}Key`，与后端 getAllProviders 的 secretKey 一致）
    for (const c of customList) {
      const cid = String(c.id ?? '').trim();
      if (!cid) continue;
      const v = secretDraft[`${cid}Key`]?.trim();
      if (v) patch[`${cid}Key`] = v;
    }
    if (Object.keys(patch).length) body.secretPatch = patch;
    const r = await putExtension(id, body);
    if (Object.keys(patch).length) setSecretDraft({}); // 提交成功才清空密码框
    return r;
  };

  const { flash, setFlash, mutate, pending } = useAdminAction(
    () => (schema && !advanced ? saveStructured() : putExtension(id, {
        config: parseJsonObject(configText ?? '{}', t('admin_ext_config', '配置'), t),
        ...(secretText.trim() ? { secret: parseJsonObject(secretText, t('admin_ext_secret', '私密项'), t) } : {}),
      })),
    { ok: t('ext_save_success', '保存成功'), invalidate: [['admin', 'extensions']] },
  );

  const flip = async () => {
    if (!d) return;
    const next = d.enable === 1 ? 0 : 1;
    setToggling(true);
    try {
      await putExtension(id, { enable: next });
      await q.refetch();
      setFlash({ tone: 'ok', text: next === 1 ? t('enabled', '已启用') : t('disabled', '已禁用') });
    } catch (e) {
      setFlash({ tone: 'warn', text: apiErrorMessage(e) });
    } finally {
      setToggling(false);
    }
  };

  const setIn = (path: string[], v: unknown): void => {
    if (draft) setDraft(setPath(draft, path, v));
  };

  return (
    <div className="space-y-3">
      <TabBar active="local" items={PLUGIN_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}

      {d && (
        <>
          <Card>
            <div className="flex items-start">
              {/* 与插件中心列表卡同源（./ext-icon）：同一插件列表/详情图色一致 */}
              <ExtIcon id={d.manifest.id} size="detail" className="mr-[1rem]" />
              <div className="min-w-0 flex-1">
                <h4 className="mb-[.5rem] text-[1.5rem] font-medium leading-[1.2]">
                  {extName(d.manifest.name, lang, d.manifest.id)} v{d.manifest.version}
                </h4>
                <p className="mb-0 text-sm leading-relaxed text-muted">{extText(d.schema?.brief, lang)}</p>
              </div>
            </div>
            <hr className="my-[1rem] border-t border-line" />

            <div className="grid grid-cols-1 gap-x-[30px] md:grid-cols-2">
              <div>
                <span className="text-muted">{t('plugin_dir', '插件目录名')}</span>：{d.manifest.id}
              </div>
              <div>
                <span className="text-muted">{t('plugin_version', '版本')}</span>：v{d.manifest.version}
              </div>
              <div>
                <span className="text-muted">{t('enable', '启用')}</span>：
                {d.enable === 1 ? (
                  <span className="text-success">{t('enabled', '已启用')}</span>
                ) : (
                  <span className="text-muted">{t('disabled', '已禁用')}</span>
                )}
              </div>
              <div>
                <span className="text-muted">{t('admin_ext_secret', '私密项')}</span>：
                {d.hasSecret ? t('ext_secret_configured', '已配置（内容不回显）') : t('ext_not_configured', '未配置')}
              </div>
            </div>
            <hr className="my-[1rem] border-t border-line" />

            {schema && (
              <div className="mb-[1rem] rounded-[6px] bg-brand/5 px-3 py-2 text-sm leading-relaxed text-ink-soft">
                {extText(schema.intro, lang)}
              </div>
            )}

            <form
              onSubmit={(e: FormEvent) => (e.preventDefault(), mutate())}
            >
              {schema && !advanced && (
                <div className="space-y-4">
                  {schema.fields.map((f) => {
                    const configured = d.secretKeys?.includes(f.key) ?? false;
                    // 自动生成字段（如 IndexNow Key）：值由服务端自动生成并持久化（公开值，可展示），无需人工填写
                    if (f.autoGenerate) {
                      const val = String(getPath(draft ?? {}, f.path ?? [f.key]) ?? '');
                      return (
                        <div key={f.key} className="mb-[1rem]">
                          <span className="mb-[.5rem] flex items-center gap-2 font-medium">
                            {extText(f.label, lang) || f.key}
                            <span
                              className={cx(
                                'rounded-full px-2 py-0.5 text-[.75rem] font-normal',
                                val ? 'bg-success/10 text-success' : 'bg-canvas text-muted',
                              )}
                            >
                              {val ? t('ext_auto_generated', '已自动生成') : t('ext_auto_generate_pending', '首次推送时自动生成')}
                            </span>
                          </span>
                          <input
                            type="text"
                            readOnly
                            spellCheck={false}
                            value={val}
                            placeholder={t('ext_auto_placeholder', '无需填写——系统自动生成并持久化')}
                            className={cx(inputCls, 'font-mono text-[.8125rem] opacity-70')}
                          />
                          {f.help && <FieldHelp text={extText(f.help, lang)} />}
                        </div>
                      );
                    }
                    if (f.type === 'switch') {
                      const raw = getPath(draft ?? {}, f.path ?? [f.key]);
                      const checked = raw === undefined ? !!f.defaultOn : raw === f.onValue;
                      return (
                        <div key={f.key} className="mb-[1rem]">
                          <label className="flex cursor-pointer items-center gap-2">
                            <input
                              type="checkbox"
                              className="size-4 accent-brand"
                              checked={checked}
                              onChange={(e) => setIn(f.path ?? [f.key], e.target.checked ? f.onValue : f.offValue)}
                            />
                            <span className="font-medium">{extText(f.label, lang) || f.key}</span>
                          </label>
                          {f.help && <FieldHelp text={extText(f.help, lang)} />}
                        </div>
                      );
                    }
                    if (f.type === 'password') {
                      return (
                        <div key={f.key} className="mb-[1rem]">
                          <FieldLabel field={f} configured={configured} />
                          <input
                            type="password"
                            autoComplete="new-password"
                            spellCheck={false}
                            value={secretDraft[f.key] ?? ''}
                            placeholder={configured ? t('ext_secret_configured_placeholder', '已配置——留空表示保持不变') : extText(f.placeholder, lang)}
                            onChange={(e) => setSecretDraft((s) => ({ ...s, [f.key]: e.target.value }))}
                            className={cx(inputCls, 'font-mono text-[.8125rem]')}
                          />
                          {f.help && <FieldHelp text={extText(f.help, lang)} />}
                        </div>
                      );
                    }
                    if (f.type === 'kv') {
                      const obj = (getPath(draft ?? {}, f.path ?? [f.key]) ?? {}) as Record<string, unknown>;
                      return (
                        <div key={f.key} className="mb-[1rem]">
                          <FieldLabel field={f} />
                          <KvRows field={f} value={obj} onChange={(next) => setIn(f.path ?? [f.key], next)} />
                          {f.help && <FieldHelp text={extText(f.help, lang)} />}
                        </div>
                      );
                    }
                    // 枚举类取值：单选用原生下拉、多选用复选框组——省掉「管理员记格式/拼写」这一层出错源
                    if (f.type === 'select') {
                      const raw = getPath(draft ?? {}, f.path ?? [f.key]);
                      const cur = String(raw === undefined || raw === null ? f.initialValue ?? '' : raw);
                      const opts = f.options ?? [];
                      return (
                        <div key={f.key} className="mb-[1rem]">
                          <FieldLabel field={f} configured={configured} />
                          {/* Select 自带 w-full，定宽要靠包裹层 */}
                          <div className="max-w-[16rem]">
                            <Select
                              value={cur}
                              onChange={(e) => {
                                const hit = opts.find((o) => String(o.value) === e.target.value);
                                // 命中候选按候选原值落库（数字型如限流阈值仍是 number），否则保留自由值
                                setIn(f.path ?? [f.key], hit ? hit.value : e.target.value);
                              }}
                            >
                              {/* 库里的值不在候选中（历史配置）时补一个选项，避免下拉把它显示成别的值 */}
                              {!opts.some((o) => String(o.value) === cur) && (
                                <option value={cur}>{cur || extText(f.placeholder, lang) || '—'}</option>
                              )}
                              {opts.map((o) => (
                                <option key={String(o.value)} value={String(o.value)}>
                                  {extText(o.label, lang) || String(o.value)}
                                </option>
                              ))}
                            </Select>
                          </div>
                          {f.help && <FieldHelp text={extText(f.help, lang)} />}
                        </div>
                      );
                    }
                    if (f.type === 'checks') {
                      const raw = getPath(draft ?? {}, f.path ?? [f.key]);
                      const sep = f.separator ?? ',';
                      const val = raw === undefined || raw === null ? f.initialValue ?? '' : raw;
                      const picked = (Array.isArray(val) ? val.map(String) : String(val).split(sep))
                        .map((s) => s.trim())
                        .filter(Boolean);
                      const opts = f.options ?? [];
                      // 不在候选里的值（手工写过的、其他插件贡献的）也渲染成勾选项：可见即可取消，不静默丢配置
                      const extra = picked.filter((v) => !opts.some((o) => String(o.value) === v));
                      const toggle = (v: string, on: boolean): void => {
                        const next = [...new Set(on ? [...picked, v] : picked.filter((x) => x !== v))];
                        const ordered = [
                          ...opts.map((o) => String(o.value)).filter((x) => next.includes(x)),
                          ...next.filter((x) => !opts.some((o) => String(o.value) === x)),
                        ];
                        setIn(f.path ?? [f.key], ordered.join(sep));
                      };
                      return (
                        <div key={f.key} className="mb-[1rem]">
                          <FieldLabel field={f} configured={configured} />
                          <div className="flex flex-wrap items-center gap-x-[1.25rem] gap-y-[.5rem] pt-1">
                            {[
                              ...opts.map((o) => ({ value: String(o.value), text: extText(o.label, lang) || String(o.value) })),
                              ...extra.map((v) => ({ value: v, text: v })),
                            ].map((o) => (
                              <Checkbox
                                key={o.value}
                                checked={picked.includes(o.value)}
                                onChange={(on) => toggle(o.value, on)}
                                label={<span className="text-sm">{o.text}</span>}
                              />
                            ))}
                          </div>
                          {f.help && <FieldHelp text={extText(f.help, lang)} />}
                        </div>
                      );
                    }

                    // text / textarea（target=secret 的文本类密钥同样走 secretDraft：不回显、留空保持原值）
                    const secretText = f.target === 'secret';
                    const rawVal = secretText ? secretDraft[f.key] ?? '' : getPath(draft ?? {}, f.path ?? [f.key]);
                    const val = rawVal === undefined || rawVal === null ? '' : String(rawVal);
                    return (
                      <div key={f.key} className="mb-[1rem]">
                        <FieldLabel field={f} configured={configured} />
                        {f.type === 'textarea' ? (
                          <textarea
                            rows={f.rows ?? 4}
                            spellCheck={false}
                            value={val}
                            placeholder={secretText && configured ? t('ext_secret_configured_placeholder', '已配置——留空表示保持不变') : extText(f.placeholder, lang)}
                            onChange={(e) =>
                              secretText
                                ? setSecretDraft((s) => ({ ...s, [f.key]: e.target.value }))
                                : setIn(f.path ?? [f.key], e.target.value)
                            }
                            className={cx(inputCls, 'font-mono text-[.8125rem]')}
                          />
                        ) : (
                          <input
                            type="text"
                            spellCheck={false}
                            value={val}
                            placeholder={secretText && configured ? t('ext_secret_configured_placeholder', '已配置——留空表示保持不变') : extText(f.placeholder, lang)}
                            onChange={(e) =>
                              secretText
                                ? setSecretDraft((s) => ({ ...s, [f.key]: e.target.value }))
                                : setIn(f.path ?? [f.key], e.target.value)
                            }
                            className={cx(inputCls, 'font-mono text-[.8125rem]')}
                          />
                        )}
                        {f.help && <FieldHelp text={extText(f.help, lang)} />}
                      </div>
                    );
                  })}
                </div>
              )}

              {advanced && (
                <>
                  <div className="mb-[1rem]">
                    <label htmlFor="ext-config" className="mb-[.5rem] inline-block font-medium">
                      {t('ext_config_json_label', '配置（JSON）：')}
                    </label>
                    <textarea
                      id="ext-config"
                      rows={10}
                      spellCheck={false}
                      disabled={configText === null}
                      value={configText ?? ''}
                      onChange={(e) => setConfigText(e.target.value)}
                      className={cx(inputCls, 'font-mono text-[.8125rem]')}
                    />
                    <p className="mt-[.5rem] mb-0 text-xs text-muted-2">
                      {t('ext_config_hint_pre', '对应 kv ')}<code>{`ext:${d.manifest.id}:config`}</code>{t('ext_config_hint_post', '，明文存储、只放非敏感项；扩展运行期读取，保存后即时生效。')}
                    </p>
                  </div>
                  <div className="mb-[1rem]">
                    <label htmlFor="ext-secret" className="mb-[.5rem] inline-block font-medium">
                      {t('ext_secret_json_label', '私密项（JSON，选填）：')}
                    </label>
                    <textarea
                      id="ext-secret"
                      rows={4}
                      spellCheck={false}
                      placeholder={t('ext_secret_placeholder', '留空则不改动；填写即整体覆盖，AES-GCM 加密存储且永不回显')}
                      value={secretText}
                      onChange={(e) => setSecretText(e.target.value)}
                      className={cx(inputCls, 'font-mono text-[.8125rem]')}
                    />
                  </div>
                </>
              )}

              {flash && <Alert tone={flash.tone}>{flash.text}</Alert>}

              <p className="mb-0 flex flex-wrap items-center justify-center gap-2">
                {(schema?.fields.length ?? 0) > 0 && (
                  <Button type="submit" loading={pending}>
                    {t('save', '保存')}
                  </Button>
                )}
                <Button variant="secondary" loading={toggling} onClick={() => void flip()}>
                  {d.enable === 1 ? t('disable', '禁用') : t('enable', '启用')}
                </Button>
                {schema && (
                  <Button type="button" variant="default" onClick={toggleMode}>
                    {advanced ? t('ext_return_simple', '返回简单模式') : t('ext_advanced_json', '高级模式（直接编辑 JSON）')}
                  </Button>
                )}
              </p>
            </form>

            {/* AI 插件专属（v2.6.1）：自定义供应商（不固定死）+ 模型连通性测试。置于 form 外避免误触提交 */}
            {id === 'ai' && draft && (
              <div className="space-y-3">
                <AiCustomProviders
                  t={t}
                  draft={draft}
                  setIn={setIn}
                  secretDraft={secretDraft}
                  setSecretDraft={setSecretDraft}
                />
                <AiTestCard t={t} draft={draft} />
              </div>
            )}
          </Card>

          {/* 广告位管理并入「广告系统」插件页：配置表单在上，槽位表在下（原顶层「广告位」tab 已移除） */}
          {id === 'ads' && <AdSlotGrid />}

          {/* MCP 访问令牌并入「MCP 服务」插件页：配置（档位/限流/资源）在上，令牌表在下 */}
          {id === 'mcp' && <McpTokenGrid />}

          <p className="mt-[1rem] text-center">
            <LinkButton to="/admin/extensions" variant="secondary" className="w-[210px]">
              {t('back', '返回')}
            </LinkButton>
          </p>
        </>
      )}
    </div>
  );
}

/** 自定义供应商行（存 ext:ai:config.customProviders；密钥另存 ext:ai:secret 的 `${id}Key`） */
interface CustomAiProviderRow {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
}

/**
 * AI 插件「自定义供应商」管理（v2.6.1）：供应商不再固定死。
 * 在 5 个内置之外，管理员可自行接入任意 OpenAI 兼容端点（id / 名称 / 接口地址 / 默认模型 + API 密钥）。
 * 保存走 putExtension（config 整体写 customProviders + secretPatch 收 `${id}Key`），保存后前台面板与测试功能即用。
 */
function AiCustomProviders({
  t,
  draft,
  setIn,
  secretDraft,
  setSecretDraft,
}: {
  t: AdminT;
  draft: Record<string, unknown>;
  setIn: (path: string[], v: unknown) => void;
  secretDraft: Record<string, string>;
  setSecretDraft: Dispatch<SetStateAction<Record<string, string>>>;
}) {
  const custom = (draft.customProviders as CustomAiProviderRow[] | undefined) ?? [];
  const update = (next: CustomAiProviderRow[]): void => setIn(['customProviders'], next);
  const patchRow = (i: number, key: keyof CustomAiProviderRow, v: string): void =>
    update(custom.map((r, idx) => (idx === i ? { ...r, [key]: v } : r)));
  const add = (): void => update([...custom, { id: '', name: '', baseUrl: '', defaultModel: '' }]);
  const remove = (i: number): void => update(custom.filter((_, idx) => idx !== i));

  return (
    <section className="rounded-[6px] border border-line p-3">
      <div className="mb-2 flex items-center justify-between">
        <h4 className="m-0 text-[1rem] font-medium">{t('admin_ai_custom_title', '自定义供应商')}</h4>
        <Button type="button" variant="secondary" size="sm" onClick={add}>
          {t('admin_ai_custom_add', '添加供应商')}
        </Button>
      </div>
      <p className="mt-0 mb-3 text-xs leading-relaxed text-muted-2">{t('admin_ai_custom_hint', '内置 5 个之外，可接入任意 OpenAI 兼容接口（如 agnes-ai）；保存后前台面板与测试功能即用。')}</p>
      {custom.length === 0 ? (
        <p className="mb-0 text-sm text-muted">{t('admin_ai_custom_add', '添加供应商')}…</p>
      ) : (
        <div className="space-y-3">
          {custom.map((r, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-[4px] border border-line/60 p-2 md:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t('admin_ai_custom_id', 'ID')}</span>
                <input
                  value={r.id}
                  placeholder="agnes-ai"
                  spellCheck={false}
                  onChange={(e) => patchRow(i, 'id', e.target.value)}
                  className={cx(inputCls, 'font-mono text-[.8125rem]')}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t('admin_ai_custom_name', '名称')}</span>
                <input
                  value={r.name}
                  placeholder="Agnes AI"
                  spellCheck={false}
                  onChange={(e) => patchRow(i, 'name', e.target.value)}
                  className={cx(inputCls, 'text-[.8125rem]')}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t('admin_ai_custom_baseurl', '接口地址')}</span>
                <input
                  value={r.baseUrl}
                  placeholder="https://api.example.com/v1"
                  spellCheck={false}
                  onChange={(e) => patchRow(i, 'baseUrl', e.target.value)}
                  className={cx(inputCls, 'font-mono text-[.8125rem]')}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t('admin_ai_custom_model', '默认模型')}</span>
                <input
                  value={r.defaultModel}
                  placeholder="model-name"
                  spellCheck={false}
                  onChange={(e) => patchRow(i, 'defaultModel', e.target.value)}
                  className={cx(inputCls, 'font-mono text-[.8125rem]')}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t('admin_ai_custom_key', 'API 密钥')}</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={!r.id.trim()}
                  value={r.id.trim() ? (secretDraft[`${r.id.trim()}Key`] ?? '') : ''}
                  placeholder={t('admin_ai_custom_key', 'API 密钥')}
                  onChange={(e) => setSecretDraft((s) => ({ ...s, [`${r.id.trim()}Key`]: e.target.value }))}
                  className={cx(inputCls, 'font-mono text-[.8125rem]')}
                />
              </label>
              <div className="flex items-end">
                <Button type="button" variant="secondary" size="sm" onClick={() => remove(i)}>
                  {t('admin_ai_custom_delete', '删除')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * AI 插件「模型连通性测试」块（v2.6.1）：供应商下拉（内置 + 自定义）→ 显示当前配置模型 → 发一次最小请求验证。
 * 用已保存的密钥与模型，不扣积分、不计费、不写审计；结果在下方展示（绿=通过 / 红=失败 + 原因）。
 */
function AiTestCard({
  t,
  draft,
}: {
  t: AdminT;
  draft: Record<string, unknown>;
}) {
  const custom = (draft.customProviders as CustomAiProviderRow[] | undefined) ?? [];
  const providers = [
    ...BUILTIN_PROVIDERS.map((b) => ({ id: b.id, label: t(b.key, b.id) })),
    ...custom.map((c) => ({ id: String(c.id ?? '').trim(), label: String(c.name ?? c.id ?? '') })),
  ].filter((p) => p.id);
  const [provider, setProvider] = useState(providers[0]?.id ?? 'tongyi');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; message: string; model: string } | null>(null);
  // 当前选中供应商被删除时回退到首个可用
  const cur = providers.some((p) => p.id === provider) ? provider : (providers[0]?.id ?? '');
  const model = String(draft[`${cur}Model`] ?? '');

  const run = async (): Promise<void> => {
    if (!cur) return;
    setBusy(true);
    setRes(null);
    try {
      setRes(await testAiProvider(cur));
    } catch (e) {
      setRes({ ok: false, message: e instanceof Error ? e.message : String(e), model: '' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-[6px] border border-line p-3">
      <h4 className="mt-0 mb-2 text-[1rem] font-medium">{t('admin_ai_test_title', '模型连通性测试')}</h4>
      <p className="mt-0 mb-3 text-xs leading-relaxed text-muted-2">{t('admin_ai_test_hint', '用已保存的密钥与模型发一次最小请求，不扣积分、不计费、不写审计。')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">{t('admin_ai_test_provider', '选择供应商')}</span>
          <Select className="min-w-[10rem]" value={cur} onChange={(e) => setProvider(e.target.value)}>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </label>
        <div className="pb-1 text-xs text-muted">
          <span className="font-medium">{t('admin_ai_test_model', '当前模型')}：</span>
          <code className="text-[.8125rem]">{model || t('admin_ai_test_default', '(default)')}</code>
        </div>
        <Button type="button" loading={busy} onClick={() => void run()}>
          {busy ? t('admin_ai_test_loading', '测试中…') : t('admin_ai_test_button', '测试')}
        </Button>
      </div>
      {res && (
        <div
          className={cx(
            'mt-2 rounded-[4px] px-2 py-1.5 text-sm',
            res.ok ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger',
          )}
        >
          {res.ok ? t('admin_ai_test_ok', '测试通过') : t('admin_ai_test_fail', '测试失败')}：{res.message}
        </div>
      )}
    </section>
  );
}
