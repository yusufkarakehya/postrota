'use client';

import type { Queues } from '@postrota/api/contract';
import Link from 'next/link';
import { Card, CardHeader, ErrorState, Notice, PageHeader, Skeleton } from '@/components/ui/basic';
import { formatDate, formatNumber } from '@/lib/format';
import { PRIORITY } from '@/lib/labels';
import { useOrgQuery } from '@/lib/queries';
import { Tile } from './overview';

const COLUMNS = [
  ['queued', 'Bekleyen'],
  ['scheduled', 'Zamanlanmış'],
  ['deferred', 'Yeniden denenecek'],
  ['processing', 'Gönderilen'],
  ['unknown', 'Belirsiz'],
] as const;

export function QueuesPage() {
  const query = useOrgQuery<Queues>('/queues', {}, { refetchInterval: 5000 });
  const { data } = query;
  return (
    <>
      <PageHeader title="Kuyruklar" description="5 saniyede bir yenilenir." />
      {data ? (
        <div className="space-y-4">
          {data.workers === 0 && (
            <Notice tone="critical">
              Çalışan worker yok. E-postalar bekliyor, hiçbiri gönderilmiyor.
            </Notice>
          )}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Worker" value={formatNumber(data.workers)} />
            <Tile
              label="Zamanı gelen"
              value={formatNumber(data.due)}
              {...(data.dueSince && { note: `en eskisi ${formatDate(data.dueSince)}` })}
            />
            <Tile label="Bekleyen webhook" value={formatNumber(data.pendingWebhooks)} />
            <Tile
              label="İşlenecek sağlayıcı bildirimi"
              value={formatNumber(data.pendingProviderEvents)}
            />
          </div>
          <Card>
            <CardHeader
              title="Öncelik kuyrukları"
              description="Yüksek öncelikli e-postalar toplu gönderimleri beklemez."
            />
            <div className="overflow-x-auto">
              <table className="tabular w-full text-[13px]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th scope="col" className="px-5 py-2.5 font-medium">
                      Öncelik
                    </th>
                    {COLUMNS.map(([key, label]) => (
                      <th key={key} scope="col" className="px-4 py-2.5 font-medium">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.queues.map((queue) => (
                    <tr key={queue.priority} className="border-b last:border-0">
                      <th scope="row" className="px-5 py-3 text-left font-medium">
                        {PRIORITY[queue.priority]}
                      </th>
                      {COLUMNS.map(([key]) => (
                        <td key={key} className="px-4 py-3">
                          {queue[key] > 0 ? (
                            <Link
                              href={`/emails?status=${key}`}
                              className="text-primary underline-offset-4 hover:underline"
                            >
                              {formatNumber(queue[key])}
                            </Link>
                          ) : (
                            0
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <p className="text-[13px] text-muted-foreground">
            Bütün denemeleri tükenen e-postalar{' '}
            <Link href="/emails?status=failed" className="text-primary hover:underline">
              başarısız e-postalarda
            </Link>{' '}
            durur ve oradan yeniden gönderilebilir.
          </p>
        </div>
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : (
        <Skeleton className="h-80" />
      )}
    </>
  );
}
