/**
 * 文章 AI 摘要面板（文章详情页）：对已发布主贴正文一键生成总结/摘要，结果可复制。
 * 复用 /ai/chat 的 summarize 动作，零后端改动；仅 AI 扩展启用（aiProvider 非空）时渲染。
 */
import { useEffect, useState } from 'react';
import { useT } from '../lib/i18n';
import { aiChatStream } from '../lib/api';
import { getAiPref } from '../lib/aiPref';

/** HTML → 纯文本（与 AiAssistButtons 同口径） */
function htmlToText(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/** 整帖摘要输入：单条热评（来自 hot-posts 端点，message 为服务端下发的纯文本） */
export interface ThreadReplyForSummary {
  username: string;
  message: string;
}

/* 整帖摘要 prompt 预算（控制 token 成本与供应商上限，兼顾长帖） */
const OP_TEXT_MAX = 6000;
const REPLY_TEXT_MAX = 1200;
const HOT_REPLY_MAX = 10;

/**
 * 整帖摘要 prompt（#19）：主贴 + 热门回复拼接。
 * 结构标记用英文（[Subject]/[OP]/[Reply name]），不属 UI 词条、不触发硬编码中文门禁；
 * 模型按正文语言输出摘要（中文帖→中文摘要）。分段截断，不再整体 slice 丢尾部。
 */
function buildThreadPrompt(subject: string, opText: string, replies: ThreadReplyForSummary[]): string {
  const parts: string[] = [];
  if (subject) parts.push(`[Subject] ${subject}`);
  parts.push(`[OP] ${opText.slice(0, OP_TEXT_MAX)}`);
  for (const r of replies.slice(0, HOT_REPLY_MAX)) {
    const m = r.message.slice(0, REPLY_TEXT_MAX);
    if (m) parts.push(`[Reply ${r.username}] ${m}`);
  }
  return parts.join('\n\n');
}

export function AiArticleSummary({
  html,
  provider,
  subject = '',
  hotReplies = [],
  initialSummary = '',
}: {
  /** 主贴原始 HTML（op.message） */
  html: string;
  /** 当前默认供应商（来自 bootstrap ext.aiDefaultProvider） */
  provider: string;
  /** 主题标题（整帖摘要展示用） */
  subject?: string;
  /** 热门回复（整帖摘要：主贴 + 热评） */
  hotReplies?: ThreadReplyForSummary[];
  /** 已有摘要（A2：#7 服务端回填写 bbs_thread.summary 或发帖基础摘要），有则直接展示，免重复生成耗积分 */
  initialSummary?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [summary, setSummary] = useState(initialSummary ?? '');
  const [copied, setCopied] = useState(false);
  const [ctrl, setCtrl] = useState<AbortController | null>(null);
  // #19 整帖摘要「含热评」开关：默认开（主贴 + 热评一起总结），关则只总结主贴
  const [includeHot, setIncludeHot] = useState(true);
  // 用户级偏好（#11）：挂载时读 /ai/pref 覆盖全局默认 provider
  const [effectiveProvider, setEffectiveProvider] = useState(provider);

  useEffect(() => {
    let alive = true;
    void getAiPref().then((p) => {
      if (alive && p.provider) setEffectiveProvider(p.provider);
    });
    return () => {
      alive = false;
    };
  }, []);

  const text = htmlToText(html);

  const generate = async () => {
    if (!text || busy) return;
    setOpen(true);
    setBusy(true);
    setErr('');
    setSummary('');
    const ac = new AbortController();
    setCtrl(ac);
    try {
      // 整帖摘要（#19）：主贴 + 热评拼接（开关关闭则只主贴），分段截断控制 token 成本；流式逐块累加
      await aiChatStream(
        {
          provider: effectiveProvider,
          prompt: buildThreadPrompt(subject, text, includeHot ? hotReplies : []),
          action: 'summarize',
        },
        (_delta, full) => setSummary(full),
        { signal: ac.signal },
      );
    } catch (e) {
      if (!ac.signal.aborted) setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setCtrl(null);
    }
  };

  /** 点开面板：无结果时触发生成；再次点按收起（保留已生成结果） */
  const toggle = () => {
    if (!open && !summary && !err && !busy) void generate();
    setOpen((v) => !v);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard 不可用（非 https 等）静默失败 */
    }
  };

  return (
    <div className="mt-3">
      <button
        type="button"
        className={`inline-flex items-center gap-1.5 rounded-[4px] bg-[#8b5cf6]/10 px-2.5 py-1.5 text-xs text-[#8b5cf6] transition-colors hover:bg-[#8b5cf6]/20 disabled:opacity-40 ${
          open ? 'bg-[#8b5cf6]/20' : ''
        }`}
        disabled={busy}
        onClick={toggle}
      >
        <span>{t('ai_summary')}</span>
        {busy && <span className="animate-pulse">{t('ai_generating')}</span>}
      </button>
      {open && (
        <div className="mt-2 rounded-[5px] bg-[#8b5cf6]/5 p-2.5">
          {/* #19 整帖摘要「含热评」开关：切换后旧结果作废（避免开关状态与结果不符），不自动重生成省积分 */}
          <label className="mb-2 flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-3.5 cursor-pointer"
              checked={includeHot}
              onChange={(e) => {
                setIncludeHot(e.target.checked);
                setSummary('');
                setErr('');
              }}
            />
            {t('ai_summary_include_hot')}
          </label>
          {err && <p className="text-xs text-destructive">{err}</p>}
          {!summary && !err && (
            <div className="flex items-center gap-2">
              <p className="text-xs text-muted-foreground">{t('ai_generating')}</p>
              <button
                type="button"
                className="rounded-[4px] border border-[#8b5cf6]/30 px-2 py-0.5 text-xs text-[#8b5cf6] transition-colors hover:bg-[#8b5cf6]/10"
                onClick={() => {
                  ctrl?.abort();
                  setCtrl(null);
                }}
              >
                {t('ai_stop')}
              </button>
            </div>
          )}
          {summary && (
            <>
              {initialSummary && summary === initialSummary && (
                <p className="mb-1.5 text-xs text-muted-foreground">{t('ai_summary_existing')}</p>
              )}
              <div className="max-h-[12rem] overflow-y-auto whitespace-pre-wrap rounded border border-[#8b5cf6]/20 bg-card p-2 text-xs text-ink-soft">
                {summary}
              </div>
              <div className="mt-1.5 flex gap-1.5">
                <button
                  type="button"
                  className="rounded-[4px] bg-[#8b5cf6] px-2.5 py-1 text-xs text-white transition-colors hover:bg-[#7c3aed]"
                  onClick={() => void copy()}
                >
                  {copied ? t('ai_copied') : t('ai_copy')}
                </button>
                <button
                  type="button"
                  className="rounded-[4px] px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-canvas"
                  onClick={() => void generate()}
                  disabled={busy}
                >
                  {t('ai_regenerate')}
                </button>
                <button
                  type="button"
                  className="rounded-[4px] px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-canvas"
                  onClick={() => setOpen(false)}
                >
                  {t('ai_close')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
