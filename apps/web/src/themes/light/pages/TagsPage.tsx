/**
 * C1 标签/话题聚合页：
 *  /tags       —— 全站标签云（按已过审主题数倒序）
 *  /tags/:tag  —— 单标签主题列表（全站可读版块，精确匹配 tags 列）
 *
 * 标签统计由 GET /api/tags 提供；列表复用 GET /api/threads?tag=，
 * 分页总数取标签统计而非 forum.threads，避免把非本标签主题算进总页数。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { PageSize, type TagItem, type TagListData } from '@freeidx/shared';
import { apiGet } from '../../../lib/api';
import { useT } from '../../../lib/i18n';
import { useLight } from '../../../store/theme';
import { useContentLangFilter } from '../../../store/contentLang';
import type { ThreadPageData } from '../../../components/ThreadList';
import { ThreadList } from '../../../components/ThreadList';
import { ThreadListSkeleton } from '../../../components/ThreadListSkeleton';
import { Pagination } from '../../../components/Pagination';
import { QueryErrorRow, TagBadge } from '../../../components/ui';
import { Icon } from '../../../components/icons';

function decodeTag(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function TagsPage() {
  const { tag } = useParams<{ tag?: string }>();
  return tag ? <TagThreads tag={decodeTag(tag)} /> : <TagCloud />;
}

function TagCloud() {
  const t = useT();
  const light = useLight();
  const q = useQuery({ queryKey: ['tags'], queryFn: () => apiGet<TagListData>('/api/tags') });
  const styles = new Map(light.tags.map((x) => [x.name, x.style]));
  const list = q.data?.list ?? [];
  return (
    <div className="mx-auto max-w-[960px] space-y-3 px-3 py-6">
      <h1 className="text-xl font-semibold">{t('all_tags')}</h1>
      {q.isError && <QueryErrorRow message={(q.error as Error).message} onRetry={() => void q.refetch()} />}
      {!q.data && q.isPending && <p className="py-8 text-center text-sm text-lt-grey">{t('loading')}</p>}
      {q.data && list.length === 0 && (
        <div className="zh-card py-12 text-center text-sm text-lt-grey">
          <Icon name="tag" className="mx-auto size-9" />
          <p className="mt-2">{t('no_data')}</p>
        </div>
      )}
      {list.length > 0 && (
        <div className="zh-card flex flex-wrap gap-2 p-4">
          {list.map((item: TagItem) => (
            <div key={item.name} className="flex items-center gap-1.5 rounded-full border border-zh-line bg-lt-soft px-2 py-1">
              <TagBadge
                name={item.name}
                style={item.style ?? styles.get(item.name) ?? 'primary'}
                to={`/tags/${encodeURIComponent(item.name)}`}
              />
              <span className="text-xs text-lt-grey">{t('search_result_count', { count: item.count })}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TagThreads({ tag }: { tag: string }) {
  const t = useT();
  const [search] = useSearchParams();
  const page = Math.max(1, Number(search.get('page')) || 1);
  const contentLang = useContentLangFilter();
  const href = (p: number) =>
    `/tags/${encodeURIComponent(tag)}${p > 1 ? `?page=${p}` : ''}${contentLang ? `${p > 1 ? '&' : '?'}lang=${encodeURIComponent(contentLang)}` : ''}`;
  const tagsQ = useQuery({ queryKey: ['tags'], queryFn: () => apiGet<TagListData>('/api/tags') });
  const q = useQuery({
    queryKey: ['tag-threads', tag, page, contentLang],
    queryFn: () =>
      apiGet<ThreadPageData>(
        `/api/threads?tag=${encodeURIComponent(tag)}&page=${page}${contentLang ? `&lang=${encodeURIComponent(contentLang)}` : ''}`,
      ),
    placeholderData: keepPreviousData,
    enabled: Boolean(tag),
  });
  const total = tagsQ.data?.list.find((x) => x.name === tag)?.count ?? 0;
  const totalPage = Math.max(1, Math.ceil(total / PageSize.THREAD_LIST));
  return (
    <div className="mx-auto max-w-[960px] space-y-3 px-3 py-6">
      <Link to="/tags" className="text-xs text-brand">
        ← {t('all_tags')}
      </Link>
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <Icon name="tag" className="size-5 text-brand" />
        {tag}
        <span className="text-xs font-normal text-lt-grey">{t('search_result_count', { count: total })}</span>
      </h1>
      {q.isError && <QueryErrorRow message={(q.error as Error).message} onRetry={() => void q.refetch()} />}
      {!q.data && q.isPending && <ThreadListSkeleton />}
      {q.data && q.data.list.length === 0 && (
        <div className="zh-card py-12 text-center text-sm text-lt-grey">{t('no_data')}</div>
      )}
      {q.data && q.data.list.length > 0 && <ThreadList data={q.data} baseHref={href} />}
      {q.data && <Pagination page={page} totalPage={totalPage} href={href} />}
    </div>
  );
}
