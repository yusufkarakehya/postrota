'use client';

import type { Project, Provider, Stats } from '@postrota/api/contract';
import type { UseQueryResult } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { BarList, Meter, TimeChart } from '@/components/charts';
import {
  Button,
  Card,
  CardHeader,
  ErrorState,
  PageHeader,
  Select,
  Skeleton,
} from '@/components/ui/basic';
import {
  formatDay,
  formatLongDay,
  formatMonth,
  formatNumber,
  formatPercent,
  timezone,
} from '@/lib/format';
import { ERROR_CATEGORY, PERIOD } from '@/lib/labels';
import { useOrgOptions, useOrgQuery } from '@/lib/queries';
import { useOrganization } from '@/lib/session';
import { cn } from '@/lib/utils';
import { Tile } from './overview';

type StatsQuery = UseQueryResult<Stats>;
type Day = Stats['series'][number];

/** Long ranges are shown per month: a year of days would be too thin to read. */
function group(series: Day[], monthly: boolean) {
  if (!monthly) {
    return series.map((day) => ({
      ...day,
      label: formatDay(day.day),
      title: formatLongDay(day.day),
    }));
  }
  const months = new Map<string, Day[]>();
  for (const day of series) {
    const key = day.day.slice(0, 7);
    months.set(key, [...(months.get(key) ?? []), day]);
  }
  return [...months.values()].map((days) => {
    const sum = (key: 'total' | 'accepted' | 'delivered' | 'failed') =>
      days.reduce((result, day) => result + day[key], 0);
    const label = formatMonth(days[0]!.day);
    // Weighted by volume, so a quiet day does not count as much as a busy one.
    const finished = days.filter(({ successRate }) => successRate !== null);
    const weight = finished.reduce((result, { total }) => result + total, 0);
    const good = finished.reduce((result, day) => result + day.successRate! * day.total, 0);
    return {
      day: days[0]!.day,
      label,
      title: label,
      total: sum('total'),
      accepted: sum('accepted'),
      delivered: sum('delivered'),
      failed: sum('failed'),
      successRate: weight === 0 ? null : good / weight,
    };
  });
}

function ChartFrame({
  query,
  children,
}: {
  query: StatsQuery;
  children: (data: Stats) => React.ReactNode;
}) {
  if (query.data) return children(query.data);
  if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return <Skeleton className="h-60" />;
}

export function VolumeCard({
  stats,
  days,
  className,
}: {
  stats: StatsQuery;
  days: number;
  className?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  const rows = useMemo(() => group(stats.data?.series ?? [], days > 90), [stats.data, days]);
  return (
    <Card className={className}>
      <CardHeader
        title={days > 90 ? 'Aylık hacim' : 'Günlük hacim'}
        description={`Son ${days} gün, ${timezone()} saatine göre`}
      >
        <Button size="sm" variant="ghost" onClick={() => setAsTable(!asTable)}>
          {asTable ? 'Grafik' : 'Tablo'}
        </Button>
      </CardHeader>
      <div className="px-5 pb-5">
        <ChartFrame query={stats}>
          {() =>
            asTable ? (
              <div className="max-h-60 overflow-auto">
                <table className="tabular w-full text-[13px]">
                  <thead className="sticky top-0 bg-card text-left text-muted-foreground">
                    <tr>
                      {['Tarih', 'Toplam', 'Teslim', 'Başarısız', 'Başarı'].map((title) => (
                        <th key={title} scope="col" className="py-1.5 font-medium">
                          {title}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.toReversed().map((row) => (
                      <tr key={row.day} className="border-t">
                        <td className="py-1.5">{row.label}</td>
                        <td>{formatNumber(row.total)}</td>
                        <td>{formatNumber(row.delivered)}</td>
                        <td>{formatNumber(row.failed)}</td>
                        <td>{formatPercent(row.successRate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <TimeChart
                kind="bars"
                name="E-posta"
                points={rows.map(({ label, title, total, delivered, failed }) => ({
                  label,
                  title,
                  value: total,
                  extra: [
                    ['Teslim', formatNumber(delivered)],
                    ['Başarısız', formatNumber(failed)],
                  ],
                }))}
              />
            )
          }
        </ChartFrame>
      </div>
    </Card>
  );
}

export function ProviderUsage() {
  const query = useOrgQuery<{ data: Provider[] }>('/providers', { limit: 100 });
  if (!query.data) {
    if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
    return <Skeleton className="h-40" />;
  }
  const meters = query.data.data
    .filter(({ enabled }) => enabled)
    .flatMap(({ id, name, usage }) =>
      usage.map(({ period, used, limit, freeLimit }) => ({
        id: `${id}:${period}`,
        label: `${name} · ${PERIOD[period]}`,
        used,
        // Zero means that this provider has no free allowance at all.
        limit: freeLimit || limit,
      })),
    )
    .filter(({ limit }) => limit !== null);
  if (meters.length === 0) {
    return (
      <p className="py-8 text-center text-[13px] text-muted-foreground">
        Kota tanımlı sağlayıcı yok.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {meters.map(({ id, ...meter }) => (
        <Meter key={id} {...meter} />
      ))}
    </div>
  );
}

const RANGES = [7, 30, 90, 365];

export function AnalyticsPage() {
  const { can } = useOrganization();
  const [days, setDays] = useState(30);
  const [projectId, setProjectId] = useState('');
  const projects = useOrgOptions<Project>('/projects');
  const query = useOrgQuery<Stats>(
    '/stats',
    { days, projectId, timezone: timezone() },
    { keepPrevious: true },
  );
  const { data } = query;
  const share = (value: number, items: number[]) => {
    const total = items.reduce((sum, item) => sum + item, 0);
    return total === 0 ? '' : formatPercent(value / total);
  };
  return (
    <>
      <PageHeader title="Analiz">
        <Select
          aria-label="Proje"
          className="w-44"
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
        >
          <option value="">Tüm projeler</option>
          {projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Dönem"
          className="w-36"
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          {RANGES.map((range) => (
            <option key={range} value={range}>
              Son {range} gün
            </option>
          ))}
        </Select>
      </PageHeader>
      <div className={cn('space-y-4', query.isPlaceholderData && 'opacity-60')}>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Tile label="E-posta" value={formatNumber(data?.total)} />
          <Tile
            label="Başarı"
            value={formatPercent(data?.rates.success)}
            note="sağlayıcı kabul etti"
          />
          <Tile label="Teslim" value={formatPercent(data?.rates.delivery)} />
          <Tile label="Geri dönüş" value={formatPercent(data?.rates.bounce)} />
          <Tile label="Şikâyet" value={formatPercent(data?.rates.complaint)} />
        </div>
        <VolumeCard stats={query} days={days} />
        <Card>
          <CardHeader
            title="Başarı oranı"
            description="Bir sağlayıcının kabul ettiği e-postaların payı"
          />
          <div className="px-5 pb-5">
            <ChartFrame query={query}>
              {({ series }) => (
                <TimeChart
                  kind="line"
                  name="Başarı"
                  domain={[0, 1]}
                  format={formatPercent}
                  axisFormat={formatPercent}
                  points={group(series, days > 90).map(({ label, title, successRate }) => ({
                    label,
                    title,
                    value: successRate,
                  }))}
                />
              )}
            </ChartFrame>
          </div>
        </Card>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Sağlayıcı dağılımı" description="Kabul edilen e-postalar" />
            <div className="px-5 pb-5">
              <ChartFrame query={query}>
                {({ byProvider }) => (
                  <BarList
                    empty="Bu dönemde gönderim yok."
                    items={byProvider.map(({ id, name, accepted, failed }) => ({
                      id,
                      label: name,
                      value: accepted,
                      note: `${share(
                        accepted,
                        byProvider.map((row) => row.accepted),
                      )}${failed ? ` · ${formatNumber(failed)} hatalı deneme` : ''}`,
                    }))}
                  />
                )}
              </ChartFrame>
            </div>
          </Card>
          <Card>
            <CardHeader title="Proje dağılımı" />
            <div className="px-5 pb-5">
              <ChartFrame query={query}>
                {({ byProject }) => (
                  <BarList
                    empty="Bu dönemde e-posta yok."
                    items={byProject.map(({ id, name, total }) => ({
                      id,
                      label: name,
                      value: total,
                      note: share(
                        total,
                        byProject.map((row) => row.total),
                      ),
                    }))}
                  />
                )}
              </ChartFrame>
            </div>
          </Card>
          <Card>
            <CardHeader title="Başarısızlık nedenleri" />
            <div className="px-5 pb-5">
              <ChartFrame query={query}>
                {({ failures }) => (
                  <BarList
                    empty="Bu dönemde başarısız e-posta yok."
                    items={failures.map(({ reason, count }) => ({
                      id: reason,
                      label: ERROR_CATEGORY[reason] ?? reason,
                      value: count,
                      note: share(
                        count,
                        failures.map((row) => row.count),
                      ),
                    }))}
                  />
                )}
              </ChartFrame>
            </div>
          </Card>
          {can('providers:read') && (
            <Card>
              <CardHeader title="Kota kullanımı" description="Şu anki dönem" />
              <div className="px-5 pb-5">
                <ProviderUsage />
              </div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
