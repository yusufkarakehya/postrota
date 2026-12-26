'use client';

import type { Overview, Stats } from '@postrota/api/contract';
import { ArrowRight, Rocket } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  TONE_ICON,
} from '@/components/ui/basic';
import { formatNumber, formatPercent, timezone } from '@/lib/format';
import { alertText } from '@/lib/labels';
import { useOrgQuery } from '@/lib/queries';
import { useOrganization } from '@/lib/session';
import { cn } from '@/lib/utils';
import { ProviderUsage, VolumeCard } from './analytics';

export function Tile({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <Card className="p-4">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold tracking-tight">{value}</p>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </Card>
  );
}

function Alerts({ alerts }: { alerts: Overview['alerts'] }) {
  if (alerts.length === 0) return null;
  return (
    <ul className="mb-6 space-y-2" aria-label="Uyarılar">
      {alerts.map((alert) => {
        const { title, text, href } = alertText(alert);
        const Icon = TONE_ICON[alert.level];
        const isCritical = alert.level === 'critical';
        return (
          <li key={title}>
            <Link
              href={href}
              className={cn(
                'flex items-center gap-3 rounded-xl px-4 py-3 text-[13px]',
                isCritical ? 'bg-critical-soft text-critical' : 'bg-warning-soft text-warning',
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <strong className="font-medium">{title}</strong> · {text}
              </span>
              <ArrowRight className="size-4 shrink-0" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function OverviewPage() {
  const zone = { timezone: timezone() };
  const { can } = useOrganization();
  const query = useOrgQuery<Overview>('/overview', zone, { refetchInterval: 30_000 });
  const stats = useOrgQuery<Stats>('/stats', { ...zone, days: 30 });
  const { data } = query;
  if (!data) {
    if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
    return (
      <>
        <PageHeader title="Genel bakış" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 12 }, (_, index) => (
            <Skeleton key={index} className="h-24" />
          ))}
        </div>
      </>
    );
  }
  const { emails, rates, providers, domains, queue, remaining } = data;
  const month = emails.last30Days;
  const failed = (month.failed ?? 0) + (month.rejected ?? 0) + (month.bounced ?? 0);
  const left = (value: number | null) =>
    providers.enabled === 0 ? '—' : value === null ? 'Sınırsız' : formatNumber(value);
  return (
    <>
      <PageHeader title="Genel bakış" description="Oranlar son 30 günü kapsar." />
      <Alerts alerts={data.alerts} />
      {providers.enabled === 0 && can('providers:manage') && (
        <Card className="mb-6">
          <EmptyState
            icon={Rocket}
            title="Göndermeye hazırlan"
            text="Önce bir sağlayıcı bağla, sonra alan adını doğrula ve bir proje oluştur."
          >
            <Button asChild variant="primary">
              <Link href="/providers">Sağlayıcı ekle</Link>
            </Button>
          </EmptyState>
        </Card>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Bugün" value={formatNumber(emails.today)} />
        <Tile label="Bu ay" value={formatNumber(emails.thisMonth)} />
        <Tile label="Toplam" value={formatNumber(emails.total)} />
        <Tile
          label="Kuyrukta"
          value={formatNumber(queue.waiting)}
          note={`${formatNumber(queue.processing)} gönderiliyor`}
        />
        <Tile
          label="Teslim edilen"
          value={formatNumber((month.delivered ?? 0) + (month.complained ?? 0))}
          note="son 30 gün"
        />
        <Tile label="Başarısız" value={formatNumber(failed)} note="son 30 gün" />
        <Tile
          label="Teslim oranı"
          value={formatPercent(rates.delivery)}
          note="sonucu bildirilenlerde"
        />
        <Tile
          label="Geri dönüş"
          value={formatPercent(rates.bounce)}
          note={`Şikâyet ${formatPercent(rates.complaint)}`}
        />
        <Tile
          label="Aktif sağlayıcı"
          value={`${providers.active} / ${providers.enabled}`}
          note={`${data.workers} worker çalışıyor`}
        />
        <Tile label="Doğrulanmış alan adı" value={`${domains.verified} / ${domains.total}`} />
        <Tile label="Kalan günlük kota" value={left(remaining.day)} />
        <Tile label="Kalan aylık kota" value={left(remaining.month)} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <VolumeCard className="lg:col-span-2" stats={stats} days={30} />
        {can('providers:read') && (
          <Card>
            <CardHeader title="Kota kullanımı" />
            <div className="px-5 pb-5">
              <ProviderUsage />
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
