/**
 * 多语言内容差异提示（E3）：当主题标注的内容语言 ≠ 当前界面语言时，
 * 显示一条轻量提示，提醒读者该内容可能需要翻译。
 * 站点关闭内容语言维度（useContentLangMode=0）时不显示，避免噪音。
 */
import { CONTENT_LANG_NATIVE_NAMES, contentLangOfLocale, type ContentLang } from '@freeidx/shared';
import { useLang, useT } from '../lib/i18n';
import { useContentLangMode } from '../store/contentLang';

/** 返回提示文案；无需提示时返回空串 */
export function useContentLangHint(lang: string | undefined): string {
  const t = useT();
  const uiLang = useLang();
  const mode = useContentLangMode();
  if (!lang || mode <= 0) return '';
  const myLang = contentLangOfLocale(uiLang);
  if (!myLang || lang === myLang) return '';
  const name = CONTENT_LANG_NATIVE_NAMES[lang as ContentLang] ?? lang;
  return t('content_lang_diff_hint', { lang: name });
}

/** 提示徽标（列表/详情复用） */
export function ContentLangHint({ lang, className = '' }: { lang?: string; className?: string }) {
  const hint = useContentLangHint(lang);
  if (!hint) return null;
  return (
    <span
      className={`inline-flex items-center rounded-full border border-zh-line bg-lt-soft px-2 py-[2px] text-[11px] leading-none text-ink-soft ${className}`}
      title={hint}
    >
      {hint}
    </span>
  );
}
