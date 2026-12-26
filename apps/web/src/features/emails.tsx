'use client';

import type { Email, EmailDetail, Project, Provider } from '@postrota/api/contract';
import { ArrowDown, ArrowUp, Download, Mail, Paperclip, RotateCw, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Badge,
  Button,
  Card,
  Details,
  EmptyState,
  ErrorState,
  Input,
  Notice,
  PageHeader,
  Select,
  Skeleton,
  Status,
} from '@/components/ui/basic';
import { DataTable, type Columns } from '@/components/ui/data-table';
import { ConfirmButton, Dialog, Tooltip } from '@/components/ui/overlay';
import { callRaw, errorText, withQuery } from '@/lib/api';
import { formatBytes, formatDate, formatPrecise, formatRelative } from '@/lib/format';
import {
  ATTEMPT_STATUS,
  CATEGORY,
  EMAIL_STATUS,
  ERROR_CATEGORY,
  EVENT,
  PRIORITY,
  type Tone,
} from '@/lib/labels';
import { useOrgAction, useOrgList, useOrgOptions, useOrgPath, useOrgQuery } from '@/lib/queries';
import { useOrganization } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';

const isEmail = (value: string) => /^\S+@\S+\.\S+$/.test(value);

/** Applies text when typing stops, and only when the API would accept it. */
function TextFilter({
  value,
  onChange,
  isValid = () => true,
  ...props
}: {
  value: string;
  onChange: (value: string) => void;
  isValid?: (value: string) => boolean;
  placeholder: string;
}) {
  const [text, setText] = useState(value);
  const [applied, setApplied] = useState(value);
  if (value !== applied) {
    setApplied(value);
    setText(value);
  }
  const trimmed = text.trim();
  const canApply = trimmed === '' || isValid(trimmed);
  useEffect(() => {
    if (trimmed === value || !canApply) return;
    const timer = setTimeout(() => onChange(trimmed), 400);
    return () => clearTimeout(timer);
  }, [trimmed, value, canApply, onChange]);
  return (
    <Input
      {...props}
      aria-label={props.placeholder}
      aria-invalid={!canApply && trimmed !== value}
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

/** The local day of the reader, as the moments in UTC that the API expects. */
const startOfDay = (day: string) => (day ? new Date(`${day}T00:00:00`).toISOString() : '');
const endOfDay = (day: string) => (day ? new Date(`${day}T23:59:59.999`).toISOString() : '');

export function EmailsPage() {
  const [read, set] = useUrlState();
  const orgPath = useOrgPath();
  const { can } = useOrganization();
  const projects = useOrgOptions<Project>('/projects');
  const providers = useOrgOptions<Provider>('/providers');
  const [isExporting, setExporting] = useState(false);
  const order = read('order') === 'asc' ? 'asc' : 'desc';
  const filters = {
    search: read('search'),
    status: read('status'),
    projectId: read('project'),
    providerId: read('provider'),
    from: read('from'),
    to: read('to'),
    since: startOfDay(read('since')),
    until: endOfDay(read('until')),
    order,
  };
  const query = useOrgList<Email>('/emails', filters, {
    keepPrevious: true,
    refetchInterval: 15_000,
  });
  const hasFilters = [
    'search',
    'status',
    'project',
    'provider',
    'from',
    'to',
    'since',
    'until',
  ].some((key) => read(key));
  const setters = useMemo(
    () => ({
      search: (search: string) => set({ search }),
      from: (from: string) => set({ from }),
      to: (to: string) => set({ to }),
    }),
    [set],
  );
  const columns = useMemo<Columns<Email>>(
    () => [
      {
        id: 'to',
        header: 'Alıcı',
        cell: ({ row: { original } }) => (
          <span className="block max-w-56 truncate font-medium">
            {original.to[0]}
            {original.to.length > 1 && (
              <span className="text-muted-foreground"> +{original.to.length - 1}</span>
            )}
          </span>
        ),
      },
      {
        id: 'subject',
        header: 'Konu',
        cell: ({ row }) => <span className="block max-w-72 truncate">{row.original.subject}</span>,
      },
      {
        id: 'status',
        header: 'Durum',
        cell: ({ row }) => <Status label={EMAIL_STATUS[row.original.status]} />,
      },
      { id: 'project', header: 'Proje', cell: ({ row }) => row.original.project.name },
      {
        id: 'provider',
        header: 'Sağlayıcı',
        cell: ({ row }) => row.original.provider?.name ?? '—',
      },
      {
        id: 'createdAt',
        header: () => (
          <button
            type="button"
            className="flex items-center gap-1 hover:text-foreground"
            onClick={() => set({ order: order === 'desc' ? 'asc' : null })}
          >
            Oluşturma
            {order === 'desc' ? (
              <ArrowDown className="size-3.5" />
            ) : (
              <ArrowUp className="size-3.5" />
            )}
          </button>
        ),
        cell: ({ row }) => (
          <Tooltip text={formatPrecise(row.original.createdAt)}>
            <time dateTime={row.original.createdAt} className="whitespace-nowrap">
              {formatRelative(row.original.createdAt)}
            </time>
          </Tooltip>
        ),
      },
    ],
    [order, set],
  );

  const exportCsv = async () => {
    setExporting(true);
    try {
      const response = await callRaw(withQuery(orgPath('/emails/export'), filters));
      const url = URL.createObjectURL(await response.blob());
      const link = Object.assign(document.createElement('a'), {
        href: url,
        download: `postrota-emails-${new Date().toISOString().slice(0, 10)}.csv`,
      });
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHeader title="E-postalar">
        <Button onClick={() => void query.refetch()} isLoading={query.isRefetching}>
          {!query.isRefetching && <RotateCw />}
          Yenile
        </Button>
        {can('emails:manage') && (
          <Button isLoading={isExporting} onClick={() => void exportCsv()}>
            {!isExporting && <Download />}
            CSV indir
          </Button>
        )}
      </PageHeader>
      <Card>
        <div className="grid gap-2 border-b p-4 sm:grid-cols-2 lg:grid-cols-4">
          <TextFilter placeholder="Konuda ara" value={filters.search} onChange={setters.search} />
          <TextFilter
            placeholder="Alıcı adresi"
            value={filters.to}
            onChange={setters.to}
            isValid={isEmail}
          />
          <TextFilter
            placeholder="Gönderen adresi"
            value={filters.from}
            onChange={setters.from}
            isValid={isEmail}
          />
          <Select
            aria-label="Durum"
            value={filters.status}
            onChange={(event) => set({ status: event.target.value })}
          >
            <option value="">Tüm durumlar</option>
            {Object.entries(EMAIL_STATUS).map(([value, { text }]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Proje"
            value={filters.projectId}
            onChange={(event) => set({ project: event.target.value })}
          >
            <option value="">Tüm projeler</option>
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Sağlayıcı"
            value={filters.providerId}
            onChange={(event) => set({ provider: event.target.value })}
          >
            <option value="">Tüm sağlayıcılar</option>
            {providers.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <Input
            type="date"
            aria-label="Başlangıç tarihi"
            value={read('since')}
            max={read('until') || undefined}
            onChange={(event) => set({ since: event.target.value })}
          />
          <Input
            type="date"
            aria-label="Bitiş tarihi"
            value={read('until')}
            min={read('since') || undefined}
            onChange={(event) => set({ until: event.target.value })}
          />
        </div>
        <DataTable
          query={query}
          columns={columns}
          onOpen={({ id }) => set({ email: id })}
          empty={
            hasFilters ? (
              <EmptyState icon={Search} title="Eşleşen e-posta yok" text="Filtreleri gevşet.">
                <Button onClick={() => window.location.assign('/emails')}>
                  Filtreleri temizle
                </Button>
              </EmptyState>
            ) : (
              <EmptyState
                icon={Mail}
                title="Henüz e-posta yok"
                text="Projenden API ile gönderdiğin e-postalar burada görünür."
              />
            )
          }
        />
      </Card>
      <EmailPanel id={read('email') || null} onClose={() => set({ email: null })} />
    </>
  );
}

const DOT: Record<Tone, string> = {
  good: 'bg-good',
  warning: 'bg-warning',
  critical: 'bg-critical',
  info: 'bg-info',
  neutral: 'bg-muted-foreground',
};

function Timeline({ email }: { email: EmailDetail }) {
  const entries = [
    {
      id: 'created',
      at: email.createdAt,
      tone: 'neutral' as Tone,
      title: 'Postrota kabul etti',
      text: '',
    },
    ...email.attempts.map((attempt) => ({
      id: attempt.id,
      at: attempt.startedAt,
      tone: ATTEMPT_STATUS[attempt.status].tone,
      title: `${attempt.number}. deneme · ${attempt.provider?.name ?? 'Silinmiş sağlayıcı'} · ${ATTEMPT_STATUS[attempt.status].text}`,
      text: [
        attempt.errorCategory && ERROR_CATEGORY[attempt.errorCategory],
        attempt.errorCode,
        attempt.errorMessage,
        attempt.providerMessageId && `Kimlik: ${attempt.providerMessageId}`,
        attempt.durationMs !== null && `${attempt.durationMs} ms`,
      ]
        .filter(Boolean)
        .join(' · '),
    })),
    ...email.events.map((event) => ({
      id: event.id,
      at: event.occurredAt,
      tone: EVENT[event.type].tone,
      title: EVENT[event.type].text,
      text: event.recipient ?? '',
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <ol className="space-y-4">
      {entries.map(({ id, at, tone, title, text }) => (
        <li key={id} className="relative flex gap-3 text-[13px]">
          <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', DOT[tone])} aria-hidden />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="font-medium">{title}</p>
            {text && <p className="text-muted-foreground">{text}</p>}
            <time dateTime={at} className="text-xs text-muted-foreground">
              {formatPrecise(at)}
            </time>
          </div>
        </li>
      ))}
    </ol>
  );
}

function EmailPanel({ id, onClose }: { id: string | null; onClose: () => void }) {
  // Keeps the content while the panel slides away.
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  const query = useOrgQuery<EmailDetail>(
    `/emails/${shown}`,
    {},
    {
      enabled: id !== null,
      refetchInterval: 10_000,
    },
  );
  const email = query.data;
  return (
    <Dialog
      variant="panel"
      open={id !== null}
      onOpenChange={onClose}
      title={email?.subject ?? 'E-posta'}
    >
      {email ? (
        <EmailContent email={email} />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : (
        <div className="space-y-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-48" />
          <Skeleton className="h-32" />
        </div>
      )}
    </Dialog>
  );
}

function EmailContent({ email }: { email: EmailDetail }) {
  const { can } = useOrganization();
  const path = `/emails/${email.id}`;
  const cancel = useOrgAction({ path: `${path}/cancel`, success: 'E-posta iptal edildi' });
  const retry = useOrgAction({
    path: `${path}/retry`,
    body: () => ({ acceptDuplicate: email.status === 'unknown' }),
    success: 'E-posta yeniden kuyruğa alındı',
  });
  const settle = useOrgAction<void, 'accepted' | 'failed'>({
    path: `${path}/resolve`,
    body: (status) => ({ status }),
    success: 'Sonuç kaydedildi',
  });
  const { status } = email;
  const canCancel = ['queued', 'scheduled', 'deferred'].includes(status);
  const canRetry = ['failed', 'rejected'].includes(status) && !email.bodyPurgedAt;
  const metadata = email.metadata as Record<string, unknown> | null;
  const tags = (email.tags ?? []) as { name: string; value: string }[];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Status label={EMAIL_STATUS[status]} />
        <Badge>{PRIORITY[email.priority]} öncelik</Badge>
        <Badge>{CATEGORY[email.category]}</Badge>
      </div>
      {email.lastErrorMessage && !['delivered', 'accepted'].includes(status) && (
        <Notice tone="critical">
          {email.lastErrorCategory && <strong>{ERROR_CATEGORY[email.lastErrorCategory]}: </strong>}
          {email.lastErrorMessage}
        </Notice>
      )}
      {status === 'unknown' && (
        <Notice tone="warning">
          Bağlantı, sağlayıcı yanıt vermeden koptu. E-posta gitmiş olabilir. Sağlayıcının panelinden
          kontrol edip sonucu seç.
        </Notice>
      )}
      {can('emails:manage') && (canCancel || canRetry || status === 'unknown') && (
        <div className="flex flex-wrap gap-2">
          {canCancel && (
            <ConfirmButton
              size="sm"
              mutation={cancel}
              confirm={{
                title: 'E-posta iptal edilsin mi?',
                text: 'Bu e-posta hiç gönderilmeyecek.',
                action: 'İptal et',
              }}
            >
              Gönderimi iptal et
            </ConfirmButton>
          )}
          {canRetry && (
            <Button size="sm" isLoading={retry.isPending} onClick={() => retry.mutate()}>
              Yeniden gönder
            </Button>
          )}
          {status === 'unknown' && (
            <>
              <Button
                size="sm"
                isLoading={settle.isPending}
                onClick={() => settle.mutate('accepted')}
              >
                Gönderilmiş
              </Button>
              <Button
                size="sm"
                isLoading={settle.isPending}
                onClick={() => settle.mutate('failed')}
              >
                Gönderilmemiş
              </Button>
              {!email.bodyPurgedAt && (
                <ConfirmButton
                  size="sm"
                  mutation={retry}
                  confirm={{
                    title: 'Yeniden gönderilsin mi?',
                    text: 'İlk deneme başarılı olduysa alıcı aynı e-postayı iki kez alır.',
                    action: 'Yine de gönder',
                  }}
                >
                  Yeniden gönder
                </ConfirmButton>
              )}
            </>
          )}
        </div>
      )}
      <Details
        items={[
          ['Gönderen', email.fromName ? `${email.fromName} <${email.fromEmail}>` : email.fromEmail],
          ['Alıcı', email.to.join(', ')],
          ...(email.cc.length ? [['Bilgi', email.cc.join(', ')] as [string, string]] : []),
          ...(email.bcc.length ? [['Gizli', email.bcc.join(', ')] as [string, string]] : []),
          ...(email.replyTo.length
            ? [['Yanıt adresi', email.replyTo.join(', ')] as [string, string]]
            : []),
          ['Proje', email.project.name],
          ...(email.templateVersion
            ? [
                [
                  'Şablon',
                  `${email.templateVersion.template.name} (${email.templateVersion.locale}, sürüm ${email.templateVersion.version})`,
                ] as [string, string],
              ]
            : []),
          ...(email.scheduledAt
            ? [['Zamanlandı', formatDate(email.scheduledAt)] as [string, string]]
            : []),
          ...(canCancel && email.nextActionAt
            ? [['Sonraki deneme', formatDate(email.nextActionAt)] as [string, string]]
            : []),
          [
            'Kimlik',
            <code key="id" className="font-mono text-xs">
              {email.id}
            </code>,
          ],
          [
            'Message-ID',
            <code key="mid" className="font-mono text-xs">
              {email.messageId}
            </code>,
          ],
          [
            'İçerik',
            email.bodyPurgedAt
              ? `${formatDate(email.bodyPurgedAt)} tarihinde silindi`
              : 'Saklama süresi dolunca silinir',
          ],
        ]}
      />
      {email.attachments.length > 0 && (
        <ul className="space-y-1.5">
          {email.attachments.map(({ id, filename, size }) => (
            <li key={id} className="flex items-center gap-2 text-[13px]">
              <Paperclip className="size-4 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{filename}</span>
              <span className="text-muted-foreground">{formatBytes(size)}</span>
            </li>
          ))}
        </ul>
      )}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tags.map(({ name, value }) => (
            <Badge key={name}>
              {name}: {value}
            </Badge>
          ))}
        </div>
      )}
      {metadata && Object.keys(metadata).length > 0 && (
        <pre className="overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs">
          {JSON.stringify(metadata, null, 2)}
        </pre>
      )}
      <section>
        <h3 className="mb-3 font-medium">Geçmiş</h3>
        <Timeline email={email} />
      </section>
    </div>
  );
}
