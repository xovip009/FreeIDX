import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { SearchUserHit, ThreadListItem } from '@freeidx/shared';
import { apiGet } from '../../../lib/api';
import { posInt } from '../../../lib/params';
import { Avatar } from '../../../components/Avatar';
import { Pagination } from '../../../components/Pagination';
import { ThreadList } from '../../../components/ThreadList';
import { ContentLangBar } from '../../../components/ContentLangBar';
import { Card, CardTitle, QueryErrorRow, cx } from '../../../components/ui';
import { ThreadListSkeleton } from '../../../components/ThreadListSkeleton';
import { Highlight } from '../../../components/Highlight';
import { Icon } from '../../../components/icons';
import { useT } from '../../../lib/i18n';
import { useContentLangFilter } from '../../../store/contentLang';
import { useAuth } from '../../../store/auth';
import { clearSearchHistory, pushSearchHistory, readSearchHistory, SEARCH_HISTORY_MAX_LEN } from '../../../lib/search-history';

type Range = 'thread' | 'all' | 'user';

interface SearchData {
  keyword: string;
  range: Range;
  list: ThreadListItem[];
  users: SearchUserHit[];
  page: number;
  size: number;
  total: number;
  totalPage: number;
  /** A1 零结果时的相似词建议（热搜词+标签词云，编辑距离排序） */
  similar?: string[];
}

/** B2 热搜词条目 */
interface HotKeyword {
  keyword: string;
  count: number;
}

/** 关键词高亮（idx_search「用户」结果昵称）见 components/Highlight.tsx（与主题列表共用唯一实现） */

/**
 * 站内搜索结果页（idx_search）。搜索框：白 25% 透明圆角 40px 容器 + 浅底输入 + 主色大按钮；
 * range 三档：主题（标题）/ 全部（标题+正文）/ 用户（昵称）；命中关键词高亮；主题结果复用 ThreadList（三样式）。
 */
export function SearchPage() {
  const t = useT();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const kw = search.get('q') ?? '';
  const rangeRaw = search.get('range');
  const range: Range = rangeRaw === 'all' || rangeRaw === 'user' ? rangeRaw : 'thread';
  const page = posInt(search.get('page'));
  /* C1 筛选：fid 版块 / uid 作者 / days 最近 N 天（与后端 /api/search 同口径） */
  const fidFilter = posInt(search.get('fid'));
  const uidFilter = posInt(search.get('uid'));
  const daysFilter = posInt(search.get('days'));
  /* C2 作者筛选：URL 只存 uid（权威过滤）+ author（展示名），输入时经 range=user 联想解析为 uid */
  const authorName = search.get('author') ?? '';
  const [authorInput, setAuthorInput] = useState(authorName);
  const [authorOpen, setAuthorOpen] = useState(false);
  const forumlist = useAuth((s) => s.forumlist);
  useEffect(() => setAuthorInput(authorName), [authorName, uidFilter]);
  const debouncedAuthor = useDebounce(authorInput.trim(), 250);
  const authorSuggestQ = useQuery({
    queryKey: ['search-author', debouncedAuthor],
    queryFn: () =>
      apiGet<SearchData>(
        `/api/search?q=${encodeURIComponent(debouncedAuthor)}&range=user&page=1`,
      ),
    enabled: authorOpen && debouncedAuthor.length >= 1 && debouncedAuthor !== authorName,
  });
  const authorOptions = useMemo(
    () => (authorSuggestQ.data?.users ?? []).slice(0, 6),
    [authorSuggestQ.data],
  );
  const [history, setHistory] = useState<string[]>(() => readSearchHistory());
  const [input, setInput] = useState(kw);
  /** C3：历史条目有长度上限，截断时必须让用户看见，避免查询词静默失真 */
  const [historyTruncated, setHistoryTruncated] = useState(false);
  /* A3 即输即搜：输入防抖 300ms 后拉轻量联想（复用 /api/search 的标题档） */
  const [suggestOpen, setSuggestOpen] = useState(false);
  const debounced = useDebounce(input.trim(), 300);
  // 仅 query 变化时 /search 不会重挂载（App.tsx 无 key）：input 必须跟随 URL 关键词同步，
  // 否则顶栏搜索或站内链接跳到新关键词后，输入框仍显示旧词。
  useEffect(() => setInput(kw), [kw]);
  /** 多关键词（空白分隔）取首个用于列表高亮（后端 AND 匹配，摘要已随行下发） */
  const kwFirst = kw.split(/\s+/).filter(Boolean)[0] ?? kw;

  /* 与列表同一内容语言偏好：搜索结果不跨语言串内容（空串 = 全部，站点关闭时后端会忽略） */
  const contentLang = useContentLangFilter();
  /* 联想只在输入与当前 URL 词不同、且长度≥2 时请求，避免与结果页重复查询 */
  const suggestQ = useQuery({
    queryKey: ['search-suggest', debounced, contentLang],
    queryFn: () =>
      apiGet<SearchData>(
        `/api/search?q=${encodeURIComponent(debounced)}&range=thread&page=1${contentLang ? `&lang=${encodeURIComponent(contentLang)}` : ''}`,
      ),
    enabled: suggestOpen && debounced.length >= 2 && debounced !== kw,
  });
  const suggestions = useMemo(() => (suggestQ.data?.list ?? []).slice(0, 6), [suggestQ.data]);
  const q = useQuery({
    queryKey: ['search', kw, range, page, contentLang, fidFilter, uidFilter, daysFilter],
    queryFn: () =>
      apiGet<SearchData>(
        `/api/search?q=${encodeURIComponent(kw)}&range=${range}&page=${page}${contentLang ? `&lang=${encodeURIComponent(contentLang)}` : ''}${fidFilter ? `&fid=${fidFilter}` : ''}${uidFilter ? `&uid=${uidFilter}` : ''}${daysFilter ? `&days=${daysFilter}` : ''}`,
      ),
    placeholderData: keepPreviousData,
    enabled: Boolean(kw),
  });
  /* B2 热搜词：仅无关键词的搜索首页拉取，结果挂 600s 缓存由后端负责 */
  const hotQ = useQuery({
    queryKey: ['search-hot'],
    queryFn: () => apiGet<{ list: HotKeyword[] }>('/api/search/hot'),
    enabled: !kw,
    staleTime: 600_000,
  });
  const hotList = hotQ.data?.list ?? [];

  const href = (p: number, r: Range = range) =>
    `/search?q=${encodeURIComponent(kw)}&range=${r}${p > 1 ? `&page=${p}` : ''}${fidFilter ? `&fid=${fidFilter}` : ''}${uidFilter ? `&uid=${uidFilter}` : ''}${uidFilter && authorName ? `&author=${encodeURIComponent(authorName)}` : ''}${daysFilter ? `&days=${daysFilter}` : ''}`;
  /** 改筛选条件：重置到第 1 页，保留关键词；uid 为权威过滤，author 仅用于回填输入框 */
  const withFilter = (patch: { fid?: number; uid?: number; days?: number; author?: string }) => {
    const p = new URLSearchParams();
    p.set('q', kw); p.set('range', range);
    const fid = patch.fid ?? fidFilter; const uid = patch.uid ?? uidFilter; const days = patch.days ?? daysFilter;
    const author = patch.author ?? authorName;
    if (fid) p.set('fid', String(fid));
    if (uid) {
      p.set('uid', String(uid));
      if (author) p.set('author', author);
    }
    if (days) p.set('days', String(days));
    navigate(`/search?${p.toString()}`);
  };
  const total = q.data?.total ?? 0;
  const ranges: { k: Range; label: string }[] = [
    { k: 'thread', label: t('search_range_thread') },
    { k: 'all', label: t('search_range_all') },
    { k: 'user', label: t('search_range_user') },
  ];

  return (
    <>
      {/* 搜索框：白 25% 透明圆角 40px p-2.5 容器，浅底输入 + 主色大按钮 */}
      <form
        className="relative mx-auto my-4 flex w-full max-w-[780px] rounded-[40px] bg-card/25 p-2.5"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const v = input.trim();
          setHistoryTruncated(v.length > SEARCH_HISTORY_MAX_LEN);
          if (v) setHistory(pushSearchHistory(v));
          const p = new URLSearchParams();
          if (v) {
            p.set('q', v);
            p.set('range', range);
            if (fidFilter) p.set('fid', String(fidFilter));
            if (uidFilter) {
              p.set('uid', String(uidFilter));
              if (authorName) p.set('author', authorName);
            }
            if (daysFilter) p.set('days', String(daysFilter));
          }
          navigate(v ? `/search?${p.toString()}` : '/search');
        }}
      >
        <input
          value={input}
          onChange={(e) => { setInput(e.target.value); setSuggestOpen(true); }}
          onFocus={() => input.trim().length >= 2 && setSuggestOpen(true)}
          onBlur={() => window.setTimeout(() => setSuggestOpen(false), 150)}
          placeholder={t('search_placeholder')}
          aria-label={t('search')}
          autoComplete="off"
          className="h-10 min-w-0 flex-1 rounded-l-[40px] border-0 bg-lt-soft px-5 text-sm text-foreground outline-none placeholder:text-zh-grey"
        />
        <button
          type="submit"
          aria-label={t('search')}
          className="h-10 w-[120px] shrink-0 rounded-r-[40px] bg-brand text-sm text-white transition-colors hover:bg-brand-hover"
        >
          <Icon name="search" className="mr-1 inline size-4" /> {t('search')}
        </button>
        {/* A3 即输即搜联想：点击建议直达主题；高亮命中词 */}
        {suggestOpen && debounced.length >= 2 && suggestions.length > 0 && (
          <ul className="absolute left-2 right-2 top-full z-30 mt-1 max-h-[320px] overflow-y-auto rounded-xl border border-line bg-card p-1 shadow-lg">
            {suggestions.map((s) => (
              <li key={s.tid}>
                <Link
                  to={`/thread/${s.tid}`}
                  className="block rounded-lg px-3 py-2 text-sm text-foreground hover:bg-lt-soft hover:text-brand"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { setSuggestOpen(false); setInput(s.subject); }}
                >
                  <Highlight text={s.subject} kw={debounced} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </form>
      {historyTruncated && (
        <p className="mx-auto -mt-1 mb-2 w-full max-w-[780px] text-center text-xs text-zh-grey">
          {t('search_history_truncated_hint', { n: SEARCH_HISTORY_MAX_LEN })}
        </p>
      )}

      {/* range 三档：主题/全部/用户 */}
      {kw && (
        <div className="mx-auto mb-3 flex w-full max-w-[780px] justify-center gap-2">
          {ranges.map((r) => (
            <Link
              key={r.k}
              to={href(1, r.k)}
              className={cx(
                'rounded-[20px] border px-4 py-1 text-sm transition-colors',
                r.k === range ? 'border-brand bg-brand text-white' : 'border-zh-line bg-card text-foreground hover:text-brand',
              )}
            >
              {r.label}
            </Link>
          ))}
        </div>
      )}

      {/* C1 搜索筛选：版块 / 作者 / 时间 */}
      {kw && range !== 'user' && (
        <div className="mx-auto mb-3 flex w-full max-w-[780px] flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1 text-lt-grey">
            {t('search_filter_forum')}
            <select
              aria-label={t('search_filter_forum')}
              className="h-8 rounded-[4px] border border-zh-line bg-card px-2 text-sm text-foreground"
              value={fidFilter}
              onChange={(e) => withFilter({ fid: Number(e.target.value) })}
            >
              <option value={0}>{t('search_all_forums')}</option>
              {forumlist.filter((f) => !f.fid || f.fid > 0).map((f) => (
                <option key={f.fid} value={f.fid}>{f.name}</option>
              ))}
            </select>
          </label>
          <label className="relative flex items-center gap-1 text-lt-grey">
            {t('search_filter_author')}
            <span className="relative">
              <input
                value={authorInput}
                onChange={(e) => { setAuthorInput(e.target.value); setAuthorOpen(true); }}
                onFocus={() => authorInput.trim().length >= 1 && setAuthorOpen(true)}
                onBlur={() => window.setTimeout(() => setAuthorOpen(false), 150)}
                placeholder={t('search_author_placeholder')}
                aria-label={t('search_filter_author')}
                className="h-8 w-[150px] rounded-[4px] border border-zh-line bg-card px-2 text-sm text-foreground outline-none placeholder:text-zh-grey"
              />
              {uidFilter > 0 && (
                <button
                  type="button"
                  aria-label={t('search_author_clear')}
                  title={t('search_author_clear')}
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded px-1 text-xs text-lt-grey hover:text-brand"
                  onClick={() => { setAuthorInput(''); setAuthorOpen(false); withFilter({ uid: 0, author: '' }); }}
                >
                  ×
                </button>
              )}
              {authorOpen && debouncedAuthor.length >= 1 && authorOptions.length > 0 && (
                <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-[240px] overflow-y-auto rounded-lg border border-line bg-card p-1 shadow-lg">
                  {authorOptions.map((u) => (
                    <li key={u.uid}>
                      <button
                        type="button"
                        className="block w-full truncate rounded px-2 py-1.5 text-left text-sm text-foreground hover:bg-lt-soft hover:text-brand"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setAuthorInput(u.username);
                          setAuthorOpen(false);
                          withFilter({ uid: u.uid, author: u.username });
                        }}
                      >
                        {u.username}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </span>
          </label>
          <label className="flex items-center gap-1 text-lt-grey">
            {t('search_filter_time')}
            <select
              aria-label={t('search_filter_time')}
              className="h-8 rounded-[4px] border border-zh-line bg-card px-2 text-sm text-foreground"
              value={daysFilter}
              onChange={(e) => withFilter({ days: Number(e.target.value) })}
            >
              <option value={0}>{t('search_all_time')}</option>
              <option value={1}>{t('search_time_1d')}</option>
              <option value={7}>{t('search_time_7d')}</option>
              <option value={30}>{t('search_time_30d')}</option>
              <option value={365}>{t('search_time_365d')}</option>
            </select>
          </label>
        </div>
      )}

      {/* 内容语言筛选条（后台开启后显示；与首页/版块页共用同一偏好） */}
      {kw && (
        <div className="mx-auto w-full max-w-[780px]">
          <ContentLangBar />
        </div>
      )}

      {/* C1 搜索历史：无关键词时展示最近搜索，点击即用该词搜索 */}
      {!kw && history.length > 0 && (
        <div className="mx-auto mb-3 w-full max-w-[780px] rounded-[4px] bg-card p-3">
          <div className="mb-2 flex items-center justify-between text-xs text-lt-grey">
            <span>{t('search_history')}</span>
            <button type="button" className="hover:text-brand" onClick={() => setHistory(clearSearchHistory())}>
              {t('search_clear_history')}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {history.map((h) => (
              <button
                key={h}
                type="button"
                className="rounded-full border border-zh-line bg-lt-soft px-3 py-1 text-xs text-foreground transition-colors hover:border-brand hover:text-brand"
                onClick={() => { setInput(h); navigate(`/search?q=${encodeURIComponent(h)}`); }}
              >
                {h}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* B2 热搜词：近 24 小时搜索 TOP 10，点击即用该词搜索 */}
      {!kw && hotList.length > 0 && (
        <div className="mx-auto mb-3 w-full max-w-[780px] rounded-[4px] bg-card p-3">
          <div className="mb-2 text-xs text-lt-grey">{t('search_hot')}</div>
          <div className="flex flex-wrap items-center gap-2">
            {hotList.map((h, i) => (
              <button
                key={h.keyword}
                type="button"
                className="rounded-full border border-zh-line bg-lt-soft px-3 py-1 text-xs text-foreground transition-colors hover:border-brand hover:text-brand"
                onClick={() => { setInput(h.keyword); navigate(`/search?q=${encodeURIComponent(h.keyword)}`); }}
              >
                <span className="mr-1 text-brand">{i + 1}.</span>{h.keyword}
              </button>
            ))}
          </div>
        </div>
      )}

      <Card
        header={
          <CardTitle>
            {kw ? t('search_results_for', { keyword: kw }) : t('search')}
            <span className="text-xs font-normal text-lt-grey">
              {kw ? t('search_result_count', { count: total }) : t('enter_keyword')}
            </span>
          </CardTitle>
        }
        bodyClass="p-0"
      >
        {/* P2：失败态带「重试」（原地 refetch，不再刷新整页）；加载中给同构骨架替代空白正文 */}
        {q.isError && <QueryErrorRow message={(q.error as Error).message} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
        {!q.data && q.isPending && <ThreadListSkeleton />}
        {q.data && total > 0 && range === 'user' && (
          <ul className="m-0 list-none p-0">
            {q.data.users.map((u) => (
              <li key={u.uid} className="flex items-center gap-3 border-b border-zh-line px-5 py-[0.7rem] last:border-b-0 hover:bg-zh-row-hover">
                {u.avatar_auto ? (
                  <img loading="lazy" decoding="async" src={u.avatar_auto} alt={u.username} className="size-10 shrink-0 rounded-full object-cover" />
                ) : (
                  <Avatar uid={u.uid} avatar={u.avatar} username={u.username} size={4} className="shrink-0" />
                )}
                <Link to={`/user/${u.uid}`} className="min-w-0 truncate text-sm font-bold text-foreground transition-colors hover:text-brand">
                  <Highlight text={u.username} kw={kw} />
                </Link>
              </li>
            ))}
          </ul>
        )}
        {q.data && total > 0 && range !== 'user' && <ThreadList data={q.data} baseHref={href} highlightKw={kwFirst} />}
        {q.data && total === 0 && (
          <div className="py-10 text-center text-lt-grey">
            <Icon name="bug" className="mx-auto size-10" />
            <p className="mt-2">{t('no_data')}</p>
            {/* A1 相似词：零结果时给可点击的相近词，避免用户搜索走死路 */}
            {q.data.similar && q.data.similar.length > 0 && (
              <div className="mx-auto mt-4 max-w-[600px]">
                <p className="mb-2 text-xs">{t('search_similar_hint')}</p>
                <div className="flex flex-wrap justify-center gap-2">
                  {q.data.similar.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="rounded-full border border-zh-line bg-lt-soft px-3 py-1 text-xs text-foreground transition-colors hover:border-brand hover:text-brand"
                      onClick={() => {
                        setInput(s);
                        setHistory(pushSearchHistory(s));
                        navigate(`/search?q=${encodeURIComponent(s)}&range=${range}`);
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>
      {q.data && <Pagination page={q.data.page} totalPage={q.data.totalPage} href={href} />}
    </>
  );
}

/** 通用防抖钩子（A3 即输即搜）：value 稳定 delay 毫秒后才更新返回值 */
function useDebounce<T>(value: T, delay: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return v;
}
