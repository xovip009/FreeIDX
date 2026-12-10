/**
 * C3 内容合集 / 专题前台页：
 *  无 slug → 专题卡片列表；有 slug → 专题详情（名称/简介 + 主题清单）。
 * 数据与后台管理同源（/api/collections），仅展示启用专题与可见主题。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { fetchCollection, fetchCollections, fmtDate } from '../../../lib/api';
import { useT } from '../../../lib/i18n';
import { Pagination } from '../../../components/Pagination';
import { QueryErrorRow } from '../../../components/ui';
import { NotFoundPage } from './NotFoundPage';

export function CollectionPage() {
  const { slug } = useParams<{ slug?: string }>();
  return slug ? <CollectionDetail slug={slug} /> : <CollectionList />;
}

function CollectionList() {
  const t = useT();
  const q = useQuery({ queryKey: ['collections'], queryFn: fetchCollections });
  const list = q.data?.list ?? [];
  return (
    <div className="mx-auto max-w-[960px] space-y-3 px-3 py-6">
      <h1 className="text-xl font-semibold">{t('collection_title')}</h1>
      {q.isError && <QueryErrorRow onRetry={() => void q.refetch()} />}
      {q.isLoading && <p className="py-8 text-center text-sm text-lt-grey">{t('loading')}</p>}
      {!q.isLoading && !list.length && <p className="py-10 text-center text-sm text-lt-grey">{t('collection_empty')}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {list.map((c) => (
          <Link key={c.id} to={`/collections/${c.slug}`} className="zh-card block p-4 transition-colors hover:text-brand">
            <div className="font-medium">{c.name}</div>
            {c.intro && <p className="mt-1 line-clamp-2 text-xs text-lt-grey">{c.intro}</p>}
            <div className="mt-2 text-xs text-muted">{t('collection_thread_count', { n: c.tids.length })}</div>
          </Link>
        ))}
      </div>
    </div>
  );
}

function CollectionDetail({ slug }: { slug: string }) {
  const t = useT();
  const [search] = useSearchParams();
  const page = Math.max(1, Number(search.get('page')) || 1);
  const pageHref = (p: number) => (p === 1 ? `/collections/${slug}` : `/collections/${slug}?page=${p}`);
  const q = useQuery({
    queryKey: ['collection', slug, page],
    queryFn: () => fetchCollection(slug, page),
    placeholderData: keepPreviousData,
  });
  if (q.isError) return <NotFoundPage />;
  const d = q.data;
  return (
    <div className="mx-auto max-w-[960px] space-y-3 px-3 py-6">
      <Link to="/collections" className="text-xs text-brand">← {t('collection_title')}</Link>
      {!d ? <p className="py-8 text-center text-sm text-lt-grey">{t('loading')}</p> : (
        <>
          <h1 className="text-xl font-semibold">{d.name}</h1>
          {d.intro && <p className="text-sm text-lt-grey">{d.intro}</p>}
          <div className="zh-card divide-y divide-line-soft">
            {d.threads.length === 0 && <p className="py-8 text-center text-sm text-lt-grey">{t('collection_empty')}</p>}
            {d.threads.map((th) => (
              <Link key={th.tid} to={`/thread/${th.tid}`} className="block px-4 py-3 transition-colors hover:text-brand">
                <div className="truncate text-sm">{th.subject}</div>
                <div className="mt-1 flex gap-3 text-xs text-lt-grey">
                  <span>{th.username || '-'}</span>
                  <span>{fmtDate(th.lastDate)}</span>
                </div>
              </Link>
            ))}
          </div>
          <Pagination page={d.page} totalPage={d.totalPage} href={pageHref} />
        </>
      )}
    </div>
  );
}
