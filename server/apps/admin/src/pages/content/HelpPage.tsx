import type { AdminHelpSummary } from '@app/shared';
import { ArrowUpDown, ChevronLeft, ChevronRight, LifeBuoy, Plus, SearchX } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { NativeSelect } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import {
  helpQuestion,
  helpStatusFilters,
  helpTopicFilters,
  helpTopicWord,
  isHelpStatusFilter,
  isHelpTopicFilter,
  orderHelpTopic,
  reloadHelp,
  useHelpArticles,
  type HelpStatusFilter,
  type HelpTopicFilter,
} from '@/lib/help';
import { formatPlain } from '@/lib/format';
import { useListKeys } from '@/lib/listKeys';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { savedToast } from '@/lib/users';
import { useSession } from '@/lib/useSession';
import { ListKeysHint } from '../users/parts';
import { CatalogOrderDialog, LanguageChips } from './CatalogParts';

const STATUS_WORD: Readonly<Record<HelpStatusFilter, MessageKey>> = {
  all: 'help.filter.all',
  draft: 'help.status.draft',
  published: 'help.status.published',
};

/**
 * `/content/help`: the articles of the app's help page, by topic and place
 * (`?topic=&status=`); how many are published of the most allowed; a new
 * draft for writers, and a topic's order. J and K move through the rows,
 * Enter opens one.
 */
export function HelpPage() {
  const { t, dir, locale } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'content.write');
  const [params, setParams] = useSearchParams();
  const rawTopic = params.get('topic');
  const rawStatus = params.get('status');
  const topic: HelpTopicFilter = isHelpTopicFilter(rawTopic) ? rawTopic : 'all';
  const status: HelpStatusFilter = isHelpStatusFilter(rawStatus) ? rawStatus : 'all';
  const articles = useHelpArticles(topic, status);
  const items = articles.data?.items ?? [];
  const [ordering, setOrdering] = useState(false);

  function filter(next: { topic?: HelpTopicFilter; status?: HelpStatusFilter }) {
    const nextTopic = next.topic ?? topic;
    const nextStatus = next.status ?? status;
    const query: Record<string, string> = {};
    if (nextTopic !== 'all') query['topic'] = nextTopic;
    if (nextStatus !== 'all') query['status'] = nextStatus;
    setParams(query, { replace: true });
  }

  const newButton = (main: boolean) => (
    <Button asChild variant={main ? 'default' : 'outline'} gradient={main}>
      <Link to={topic === 'all' ? '/content/help/new' : `/content/help/new?topic=${topic}`}>
        <Plus aria-hidden="true" />
        {t('help.new')}
      </Link>
    </Button>
  );
  // A topic's order names every article of it, drafts included: offered on a topic's whole list.
  const orderable = writer && topic !== 'all' && status === 'all' && items.length > 1;

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={LifeBuoy}
        title={t('help.title')}
        description={t('help.intro')}
        meta={
          articles.data && (
            <span>{t('help.publishedCount', { count: formatPlain(articles.data.published, locale), max: formatPlain(articles.data.publishedMax, locale) })}</span>
          )
        }
        actions={
          writer && (
            <>
              {newButton(true)}
              {orderable && (
                <Button variant="outline" onClick={() => setOrdering(true)}>
                  <ArrowUpDown aria-hidden="true" />
                  {t('content.order.title')}
                </Button>
              )}
            </>
          )
        }
      />
      <Tabs value={status} onValueChange={(value) => isHelpStatusFilter(value) && filter({ status: value })} dir={dir} className="min-w-0 gap-0">
        <Card data-list-scope="" className="gap-0 overflow-hidden py-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5">
            <TabsScroller value={status} className="min-w-0">
              <TabsList aria-label={t('help.col.status')}>
                {helpStatusFilters.map((f) => (
                  <TabsTrigger key={f} value={f}>
                    {t(STATUS_WORD[f])}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsScroller>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('help.topic')}</span>
              <NativeSelect value={topic} onChange={(event) => isHelpTopicFilter(event.target.value) && filter({ topic: event.target.value })} className="w-48">
                {helpTopicFilters.map((f) => (
                  <option key={f} value={f}>
                    {f === 'all' ? t('help.filter.allTopics') : t(helpTopicWord[f])}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>
          {articles.isPending ? (
            <TableSkeleton rows={6} />
          ) : articles.isError ? (
            <div className="p-4">
              <LoadError error={articles.error} onRetry={() => void articles.refetch()} />
            </div>
          ) : items.length === 0 ? (
            topic === 'all' && status === 'all' ? (
              <EmptyState icon={LifeBuoy} title={t('help.empty')} action={writer ? newButton(false) : undefined} />
            ) : (
              <EmptyState icon={SearchX} title={t('help.emptyFilter')} />
            )
          ) : (
            <>
              <HelpTable rows={items} />
              <div className="hidden items-center gap-3 border-t px-4 py-3 md:flex">
                <ListKeysHint />
              </div>
            </>
          )}
        </Card>
      </Tabs>
      {ordering && topic !== 'all' && (
        <CatalogOrderDialog
          items={items.map((item) => ({ id: Number(item.id), name: helpQuestion(item.questions, locale) ?? t('help.untitled'), muted: item.status === 'draft' }))}
          onClose={() => setOrdering(false)}
          save={(ids) => orderHelpTopic(topic, ids.map(String))}
          onSaved={(result) => {
            savedToast(result.sideEffects, 'content.order.saved');
            setOrdering(false);
            void reloadHelp();
          }}
          onStale={() => {
            showToast((t) => t('help.conflict'), 'error', 6_000);
            setOrdering(false);
            void reloadHelp();
          }}
        />
      )}
    </div>
  );
}

function HelpTable({ rows }: { rows: readonly AdminHelpSummary[] }) {
  const { t, dir, locale } = useI18n();
  const navigate = useNavigate();
  const open = (article: AdminHelpSummary) => void navigate(`/content/help/${article.id}`);
  const { rowProps } = useListKeys({ items: rows, open });
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('help.col.question')}</TableHead>
          <TableHead>{t('help.col.status')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('help.topic')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('help.col.languages')}</TableHead>
          <td aria-hidden="true" className="hidden w-10 sm:table-cell" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((article, index) => (
          <TableRow key={article.id} {...rowProps(index)} className="cursor-pointer" onClick={(event) => !(event.target as HTMLElement).closest('a') && open(article)}>
            <TableCell className="min-w-56 py-3.5 align-top whitespace-normal">
              <Link to={`/content/help/${article.id}`} data-list-primary="" className="block w-fit max-w-full rounded-sm font-semibold break-words text-foreground hover:underline">
                <bdi>{helpQuestion(article.questions, locale) ?? t('help.untitled')}</bdi>
              </Link>
              {article.store && (
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">{t(`store.${article.store}`)}</Badge>
                </span>
              )}
            </TableCell>
            <TableCell className="py-3.5 align-top">
              <Badge variant={article.status === 'published' ? 'success' : 'muted'}>{t(STATUS_WORD[article.status])}</Badge>
            </TableCell>
            <TableCell className="hidden py-3.5 align-top text-[0.8125rem] sm:table-cell">{t(helpTopicWord[article.topic])}</TableCell>
            <TableCell className="hidden py-3.5 align-top md:table-cell">
              <LanguageChips texts={article.questions} />
            </TableCell>
            <TableCell aria-hidden="true" className="hidden w-10 py-3.5 align-top text-muted-foreground sm:table-cell">
              <Chevron className="mt-0.5 size-4" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
