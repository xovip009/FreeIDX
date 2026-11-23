/**
 * AI 辅助写作按钮组：插在编辑器工具栏，点击后调用 /ai/chat
 * 支持 4 种操作：续写 / 润色 / 摘要 / 翻译
 */
import { useEffect, useState } from 'react';
import { type Editor } from '@tiptap/react';
import { useT } from '../lib/i18n';
import { aiChatStream } from '../lib/api';
import { getAiPref, saveAiPref } from '../lib/aiPref';
import type { FrontKey } from '@freeidx/shared';

export interface AiAction {
  key: FrontKey;
  action: 'continue' | 'polish' | 'summarize' | 'translate';
  targetLang?: string;
}

/** label 用 t() 取词（词条见 packages/shared/src/i18n/gen/*.json bbs 分区） */
const AI_ACTIONS: AiAction[] = [
  { key: 'ai_continue', action: 'continue' },
  { key: 'ai_polish', action: 'polish' },
  { key: 'ai_summarize', action: 'summarize' },
  { key: 'ai_translate', action: 'translate' },
];

/** 翻译目标语言下拉选项（后端 prompt 直接按此语言生成；label 走 t() 词条） */
const TRANSLATE_LANGS: { value: string; key: FrontKey }[] = [
  { value: 'zh-cn', key: 'ai_lang_zhcn' },
  { value: 'zh-tw', key: 'ai_lang_zhtw' },
  { value: 'en', key: 'ai_lang_en' },
  { value: 'ja', key: 'ai_lang_ja' },
  { value: 'ko', key: 'ai_lang_ko' },
  { value: 'ru', key: 'ai_lang_ru' },
];

/** 可选供应商（与后端 AI_PROVIDERS 对齐；label 走 ai_provider_* 词条） */
const PROVIDER_IDS: { id: string; key: FrontKey }[] = [
  { id: 'tongyi', key: 'ai_provider_tongyi' },
  { id: 'deepseek', key: 'ai_provider_deepseek' },
  { id: 'zhipu', key: 'ai_provider_zhipu' },
  { id: 'moka', key: 'ai_provider_moka' },
  { id: 'tianshu', key: 'ai_provider_tianshu' },
];

export function AiAssistButtons({
  editor,
  provider,
}: {
  editor: Editor;
  provider: string;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showPanel, setShowPanel] = useState(false);
  const [aiText, setAiText] = useState('');
  const [ctrl, setCtrl] = useState<AbortController | null>(null);
  const [targetLang, setTargetLang] = useState('en');
  // 用户级偏好（#11）：挂载时读 /ai/pref 覆盖全局默认；切下拉即保存
  const [prefProvider, setPrefProvider] = useState('');

  useEffect(() => {
    let alive = true;
    void getAiPref().then((p) => {
      if (alive && p.provider) setPrefProvider(p.provider);
    });
    return () => {
      alive = false;
    };
  }, []);

  const currentProvider = prefProvider || provider || 'tongyi';

  const run = async (a: AiAction) => {
    const html = editor.getHTML();
    const text = html
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();

    if (!text || text === '<p></p>') {
      setError(t('ai_content_empty'));
      return;
    }

    setBusy(true);
    setError('');
    setAiText('');
    setShowPanel(true);
    const ac = new AbortController();
    setCtrl(ac);
    try {
      // 流式：逐块累加渲染（打字机效果）；stop 按钮经 ac.abort() 取消
      const r = await aiChatStream(
        {
          provider: currentProvider,
          prompt: text,
          action: a.action,
          targetLang: a.action === 'translate' ? targetLang : a.targetLang,
        },
        (_delta, full) => setAiText(full),
        { signal: ac.signal },
      );
      if (!r.text && !error) setError(t('ai_empty_reply'));
    } catch (e) {
      // abort 视为用户主动停止，不报错
      if (!ac.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setCtrl(null);
    }
  };

  const stop = () => {
    ctrl?.abort();
    setCtrl(null);
  };

  const insert = () => {
    editor.commands.insertContent(aiText);
    setAiText('');
    setShowPanel(false);
  };

  return (
    <>
      <button
        type="button"
        className={`rounded-[4px] px-2 py-1 text-xs text-muted-foreground outline-none transition-colors hover:text-[#8b5cf6] ${
          showPanel ? 'bg-[rgba(139,92,246,0.1)] text-[#8b5cf6]' : ''
        } ${busy ? 'opacity-50' : ''} disabled:opacity-40`}
        disabled={busy}
        onClick={() => setShowPanel((v) => !v)}
      >
        AI
      </button>
      {showPanel && (
        <div className="mx-3 mt-2 rounded-[5px] bg-[#8b5cf6]/5 p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5">
            <label className="text-xs text-muted-foreground">{t('ai_provider_label')}</label>
            <select
              className="rounded-[4px] border border-[#8b5cf6]/30 bg-card px-1 py-1 text-xs text-ink-soft outline-none"
              value={currentProvider}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                setPrefProvider(v);
                void saveAiPref(v);
              }}
            >
              {PROVIDER_IDS.map((p) => (
                <option key={p.id} value={p.id}>
                  {t(p.key)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {AI_ACTIONS.map((a) => (
              <span key={a.action} className="flex items-center gap-1">
                <button
                  type="button"
                  className="rounded-[4px] bg-[#8b5cf6]/10 px-2 py-1 text-xs text-[#8b5cf6] transition-colors hover:bg-[#8b5cf6]/20 disabled:opacity-40"
                  disabled={busy}
                  onClick={() => void run(a)}
                >
                  {t(a.key)}
                </button>
                {a.action === 'translate' && (
                  <select
                    className="rounded-[4px] border border-[#8b5cf6]/30 bg-card px-1 py-1 text-xs text-ink-soft outline-none"
                    value={targetLang}
                    disabled={busy}
                    onChange={(e) => setTargetLang(e.target.value)}
                  >
                    {TRANSLATE_LANGS.map((l) => (
                      <option key={l.value} value={l.value}>
                        {t(l.key)}
                      </option>
                    ))}
                  </select>
                )}
              </span>
            ))}
          </div>
          {error && <p className="mt-1.5 text-xs text-destructive">{error}</p>}
          {busy && (
            <div className="mt-1.5 flex items-center gap-2">
              <p className="text-xs text-muted-foreground">{t('ai_generating')}</p>
              <button
                type="button"
                className="rounded-[4px] border border-[#8b5cf6]/30 px-2 py-0.5 text-xs text-[#8b5cf6] transition-colors hover:bg-[#8b5cf6]/10"
                onClick={stop}
              >
                {t('ai_stop')}
              </button>
            </div>
          )}
          {aiText && (
            <div className="mt-2">
              <div className="max-h-[8rem] overflow-y-auto rounded border border-[#8b5cf6]/20 bg-card p-2 text-xs text-ink-soft whitespace-pre-wrap">
                {aiText}
              </div>
              <div className="mt-1.5 flex gap-1.5">
                <button
                  type="button"
                  className="rounded-[4px] bg-[#8b5cf6] px-2.5 py-1 text-xs text-white transition-colors hover:bg-[#7c3aed]"
                  onClick={insert}
                >
                  {t('ai_insert')}
                </button>
                <button
                  type="button"
                  className="rounded-[4px] px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-canvas"
                  onClick={() => {
                    setAiText('');
                    setShowPanel(false);
                  }}
                >
                  {t('ai_close')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
