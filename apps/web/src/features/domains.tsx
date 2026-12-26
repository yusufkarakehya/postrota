'use client';

import type { Domain, DomainCheck, Provider, Sender } from '@postrota/api/contract';
import { AtSign, ChevronLeft, Globe, Plus, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Notice,
  PageHeader,
  Skeleton,
  Switch,
} from '@/components/ui/basic';
import { CopyButton } from '@/components/ui/copy';
import { DataTable, RowActions, type Columns } from '@/components/ui/data-table';
import { ChecksField, Form, TextField, useForm } from '@/components/ui/form';
import { ConfirmButton, Dialog } from '@/components/ui/overlay';
import { formatDate, formatRelative } from '@/lib/format';
import { PROVIDER_TYPE, type Tone } from '@/lib/labels';
import { useOrgAction, useOrgList, useOrgOptions, useOrgQuery } from '@/lib/queries';
import { useOrganization } from '@/lib/session';

const Verified = ({ at }: { at: string | null }) =>
  at ? <Badge tone="good">Doğrulandı</Badge> : <Badge tone="warning">Doğrulama bekliyor</Badge>;

const domainColumns: Columns<Domain> = [
  {
    id: 'name',
    header: 'Alan adı',
    cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
  },
  {
    id: 'verified',
    header: 'Sahiplik',
    cell: ({ row }) => <Verified at={row.original.verifiedAt} />,
  },
  {
    id: 'providers',
    header: 'Sağlayıcılar',
    cell: ({ row: { original } }) => {
      const ready = original.providers.filter(({ status }) => status === 'verified').length;
      return original.providers.length === 0
        ? '—'
        : `${ready} / ${original.providers.length} hazır`;
    },
  },
  {
    id: 'checked',
    header: 'Son DNS kontrolü',
    cell: ({ row }) => formatRelative(row.original.dnsCheckedAt),
  },
];

export function DomainsPage() {
  const { can } = useOrganization();
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  const query = useOrgList<Domain>('/domains');
  const schema = z.object({ name: z.string().trim().min(3).max(253) });
  const create = useOrgAction<Domain, { name: string }>({
    path: '/domains',
    body: (values) => values,
    silent: true,
  });
  const form = useForm(schema, { name: '' });
  const add = can('domains:manage') && (
    <Button variant="primary" onClick={() => setOpen(true)}>
      <Plus />
      Alan adı ekle
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Alan adları"
        description="Yalnızca sahibi olduğun alan adlarından gönderebilirsin."
      >
        {add}
      </PageHeader>
      <Card>
        <DataTable
          query={query}
          columns={domainColumns}
          onOpen={({ id }) => router.push(`/domains/${id}`)}
          empty={
            <EmptyState
              icon={Globe}
              title="Henüz alan adı yok"
              text="E-postaların çıkacağı alan adını ekleyip DNS kaydıyla doğrula."
            >
              {add}
            </EmptyState>
          }
        />
      </Card>
      <Dialog open={isOpen} onOpenChange={setOpen} title="Alan adı ekle">
        <Form
          form={form}
          submit="Ekle"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            const { id } = await create.mutateAsync(values);
            router.push(`/domains/${id}`);
          }}
        >
          <TextField
            name="name"
            label="Alan adı"
            placeholder="example.com"
            help="Gönderim için mail.example.com gibi ayrı bir alt alan adı da kullanabilirsin."
            autoFocus
          />
        </Form>
      </Dialog>
    </>
  );
}

interface RecordRow {
  type: string;
  host: string;
  value: string;
  priority?: number | undefined;
  found?: boolean;
  note?: string;
}

function DnsRecords({ records }: { records: RecordRow[] }) {
  return (
    <div className="overflow-x-auto border-t">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            {['Tür', 'Ad', 'Değer', 'Durum'].map((title) => (
              <th key={title} scope="col" className="px-4 py-2.5 font-medium first:pl-5">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {records.map(({ type, host, value, priority, found, note }) => (
            <tr key={`${type}${host}${value}`} className="border-b align-top last:border-0">
              <td className="py-3 pr-4 pl-5">
                {type}
                {priority !== undefined && (
                  <span className="block text-xs text-muted-foreground">öncelik {priority}</span>
                )}
              </td>
              <td className="px-4 py-2">
                <div className="flex min-w-40 items-start gap-1">
                  <code className="flex-1 py-1.5 font-mono text-xs break-all">{host}</code>
                  <CopyButton value={host} label="Adı kopyala" />
                </div>
              </td>
              <td className="px-4 py-2">
                <div className="flex min-w-56 items-start gap-1">
                  <code className="flex-1 py-1.5 font-mono text-xs break-all">{value}</code>
                  <CopyButton value={value} label="Değeri kopyala" />
                </div>
                {note && <p className="pb-1 text-xs text-muted-foreground">{note}</p>}
              </td>
              <td className="px-4 py-3">
                {found === undefined ? null : found ? (
                  <Badge tone="good">Bulundu</Badge>
                ) : (
                  <Badge tone="warning">Bulunamadı</Badge>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DNS_STATE: Record<string, { text: string; tone: Tone }> = {
  ok: { text: 'Tamam', tone: 'good' },
  missing: { text: 'Eksik', tone: 'warning' },
  invalid: { text: 'Hatalı', tone: 'critical' },
  revoked: { text: 'İptal edilmiş', tone: 'critical' },
};
const SPF_PROBLEM = {
  multiple_records: 'Birden fazla SPF kaydı var. Tek kayıtta birleştir.',
  too_many_lookups: 'SPF kaydı 10 DNS sorgusu sınırını aşıyor.',
  allows_everyone: 'SPF kaydı herkesin göndermesine izin veriyor.',
  broken_include: 'SPF kaydındaki bir include bulunamıyor.',
} as const;

function DnsSummary({ status }: { status: NonNullable<Domain['dnsStatus']> }) {
  const { spf, dkim, dmarc, mx } = status;
  const rows: { name: string; state: string; text: string }[] = [
    {
      name: 'SPF',
      state: spf.status,
      text: spf.problems.map((problem) => SPF_PROBLEM[problem]).join(' ') || spf.records.join(' '),
    },
    ...dkim.map(({ selector, status: state }) => ({
      name: `DKIM (${selector})`,
      state,
      text: '',
    })),
    {
      name: 'DMARC',
      state: dmarc.status,
      text:
        dmarc.policy === 'none'
          ? 'Politika "none": yalnızca izler, engellemez.'
          : (dmarc.record ?? ''),
    },
    { name: 'MX', state: mx.status, text: mx.records.join(', ') },
  ];
  return (
    <ul className="divide-y border-t text-[13px]">
      {rows.map(({ name, state, text }) => (
        <li key={name} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
          <span className="w-36 font-medium break-all">{name}</span>
          <Badge tone={DNS_STATE[state]!.tone}>{DNS_STATE[state]!.text}</Badge>
          <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{text}</span>
        </li>
      ))}
    </ul>
  );
}

const PROVIDER_STATE = {
  verified: { text: 'Hazır', tone: 'good' },
  pending: { text: 'DNS kaydı bekleniyor', tone: 'warning' },
  failed: { text: 'Sağlayıcı doğrulayamadı', tone: 'critical' },
} as const;

export function DomainPage({ id }: { id: string }) {
  const { can } = useOrganization();
  const canManage = can('domains:manage');
  const router = useRouter();
  const [open, setOpen] = useState<'providers' | 'dkim' | null>(null);
  const query = useOrgQuery<Domain>(`/domains/${id}`);
  const providers = useOrgOptions<Provider>('/providers');
  const verify = useOrgAction<Domain>({
    path: `/domains/${id}/verify`,
    success: 'Alan adı doğrulandı',
  });
  const check = useOrgAction<DomainCheck>({ path: `/domains/${id}/check` });
  const remove = useOrgAction({
    path: `/domains/${id}`,
    method: 'DELETE',
    success: 'Alan adı silindi',
  });
  const assign = useOrgAction<Domain, { ids: string[] }>({
    path: `/domains/${id}/providers`,
    method: 'PUT',
    body: (values) => values,
    success: 'Sağlayıcılar kaydedildi',
    silent: true,
  });
  const update = useOrgAction<Domain, { selectors: string }>({
    path: `/domains/${id}`,
    method: 'PATCH',
    body: ({ selectors }) => ({ dkimSelectors: selectors.split(/[\s,]+/).filter(Boolean) }),
    success: 'Seçiciler kaydedildi',
    silent: true,
  });
  const providersForm = useForm(z.object({ ids: z.array(z.string()) }), { ids: [] });
  const dkimForm = useForm(z.object({ selectors: z.string() }), { selectors: '' });
  const domain = query.data;
  if (!domain) {
    if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
    return <Skeleton className="h-96" />;
  }
  return (
    <>
      <Link
        href="/domains"
        className="mb-3 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" />
        Alan adları
      </Link>
      <PageHeader title={domain.name}>
        <Verified at={domain.verifiedAt} />
        {canManage && domain.verifiedAt && (
          <Button
            isLoading={check.isPending}
            onClick={() =>
              check.mutate(undefined, {
                onSuccess: ({ errors }) => {
                  if (errors.length === 0) toast.success('DNS kontrolü bitti');
                  for (const { providerId, message } of errors) {
                    const name = providers.find((item) => item.id === providerId)?.name;
                    toast.error(`${name ?? 'Sağlayıcı'}: ${message}`);
                  }
                },
              })
            }
          >
            {!check.isPending && <RefreshCw />}
            DNS kontrol et
          </Button>
        )}
      </PageHeader>
      <div className="space-y-4">
        {!domain.verifiedAt && (
          <Card>
            <CardHeader
              title="1. Sahipliği doğrula"
              description="Bu TXT kaydını alan adının DNS ayarlarına ekle. Yayılması birkaç dakika sürebilir."
            >
              {canManage && (
                <Button
                  variant="primary"
                  isLoading={verify.isPending}
                  onClick={() => verify.mutate()}
                >
                  Doğrula
                </Button>
              )}
            </CardHeader>
            <DnsRecords
              records={[{ ...domain.verificationRecord, host: domain.verificationRecord.name }]}
            />
          </Card>
        )}
        <Card>
          <CardHeader
            title={domain.verifiedAt ? 'Gönderen sağlayıcılar' : '2. Sağlayıcıları seç'}
            description="Bu alan adından yalnızca seçtiğin sağlayıcılar gönderir. Alan adını sağlayıcının kendi panelinde de eklemelisin."
          >
            {canManage && domain.verifiedAt && (
              <Button
                size="sm"
                onClick={() => {
                  providersForm.reset({ ids: domain.providerIds });
                  setOpen('providers');
                }}
              >
                Düzenle
              </Button>
            )}
          </CardHeader>
          {domain.providers.map(({ providerId, name, type, status, records, checkedAt }) => (
            <div key={providerId} className="border-t">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
                <span className="font-medium">{name}</span>
                <span className="text-[13px] text-muted-foreground">{PROVIDER_TYPE[type]}</span>
                <Badge tone={PROVIDER_STATE[status].tone}>{PROVIDER_STATE[status].text}</Badge>
                {checkedAt && (
                  <span className="text-xs text-muted-foreground">{formatRelative(checkedAt)}</span>
                )}
              </div>
              {records && records.length > 0 ? (
                <DnsRecords
                  records={records.map(({ mergedValue, value, ...record }) => ({
                    ...record,
                    value: mergedValue ?? value,
                    ...(mergedValue && {
                      note: 'Mevcut SPF kaydınla birleştirildi. Eskisinin yerine yaz.',
                    }),
                  }))}
                />
              ) : (
                <p className="px-5 pb-4 text-[13px] text-muted-foreground">
                  {checkedAt
                    ? 'Bu sağlayıcı DNS kayıtlarını API ile vermiyor. Kayıtları sağlayıcının panelinden al.'
                    : 'Kayıtları görmek için DNS kontrolünü çalıştır.'}
                </p>
              )}
            </div>
          ))}
          {domain.providers.length === 0 && (
            <p className="border-t px-5 py-6 text-center text-[13px] text-muted-foreground">
              {domain.verifiedAt
                ? 'Sağlayıcı seçilmedi. Bu alan adından e-posta gönderilemez.'
                : 'Önce sahipliği doğrula.'}
            </p>
          )}
        </Card>
        {domain.verifiedAt && (
          <Card>
            <CardHeader
              title="DNS durumu"
              description={
                domain.dnsCheckedAt ? `Son kontrol: ${formatDate(domain.dnsCheckedAt)}` : undefined
              }
            >
              {canManage && (
                <Button
                  size="sm"
                  onClick={() => {
                    dkimForm.reset({ selectors: domain.dkimSelectors.join(', ') });
                    setOpen('dkim');
                  }}
                >
                  DKIM seçicileri
                </Button>
              )}
            </CardHeader>
            {domain.dnsStatus ? (
              <DnsSummary status={domain.dnsStatus} />
            ) : (
              <p className="border-t px-5 py-6 text-center text-[13px] text-muted-foreground">
                Henüz kontrol edilmedi.
              </p>
            )}
          </Card>
        )}
        {canManage && (
          <div className="flex justify-end">
            <ConfirmButton
              mutation={{
                isPending: remove.isPending,
                mutate: (input, options) =>
                  remove.mutate(input, { ...options, onSuccess: () => router.push('/domains') }),
              }}
              confirm={{
                title: `${domain.name} silinsin mi?`,
                text: 'Bu alan adının göndericileri de silinir ve projeler bu adreslerden gönderemez.',
                action: 'Sil',
              }}
            >
              <Trash2 />
              Alan adını sil
            </ConfirmButton>
          </div>
        )}
      </div>
      <Dialog
        open={open === 'providers'}
        onOpenChange={() => setOpen(null)}
        title="Gönderen sağlayıcılar"
      >
        <Form
          form={providersForm}
          submit="Kaydet"
          onCancel={() => setOpen(null)}
          onSubmit={async (values) => {
            await assign.mutateAsync(values);
            setOpen(null);
          }}
        >
          <ChecksField
            name="ids"
            label="Bu alan adından gönderebilecekler"
            options={providers.map(({ id: value, name, type }) => ({
              value,
              label: name,
              help: PROVIDER_TYPE[type],
            }))}
          />
        </Form>
      </Dialog>
      <Dialog open={open === 'dkim'} onOpenChange={() => setOpen(null)} title="DKIM seçicileri">
        <Form
          form={dkimForm}
          submit="Kaydet"
          onCancel={() => setOpen(null)}
          onSubmit={async (values) => {
            await update.mutateAsync(values);
            setOpen(null);
          }}
        >
          <Notice>
            DKIM kaydının adında <code>._domainkey</code> bölümünden önce gelen kısımdır. Örnek:{' '}
            <code>resend._domainkey</code> için <code>resend</code>.
          </Notice>
          <TextField name="selectors" label="Seçiciler" help="Virgülle ayır" autoFocus />
        </Form>
      </Dialog>
    </>
  );
}

function SenderActions({ sender }: { sender: Sender }) {
  const remove = useOrgAction({
    path: `/senders/${sender.id}`,
    method: 'DELETE',
    success: 'Gönderici silindi',
  });
  const toggle = useOrgAction<void, boolean>({
    path: `/senders/${sender.id}`,
    method: 'PATCH',
    body: (enabled) => ({ enabled }),
  });
  return (
    <RowActions>
      <Switch
        aria-label={`${sender.email} kullanımda`}
        checked={toggle.isPending ? toggle.variables : sender.enabled}
        onCheckedChange={(enabled) => toggle.mutate(enabled)}
      />
      <ConfirmButton
        size="icon"
        variant="ghost"
        aria-label={`${sender.email} sil`}
        mutation={remove}
        confirm={{
          title: `${sender.email} silinsin mi?`,
          text: 'Projeler bu adresten gönderemez olur.',
          action: 'Sil',
        }}
      >
        <Trash2 />
      </ConfirmButton>
    </RowActions>
  );
}

const senderSchema = z.object({ email: z.email(), displayName: z.string().trim().max(100) });

function SenderForm({ sender, onDone }: { sender: Sender | null; onDone: () => void }) {
  const save = useOrgAction<Sender, z.output<typeof senderSchema>>({
    path: sender ? `/senders/${sender.id}` : '/senders',
    method: sender ? 'PATCH' : 'POST',
    body: ({ email, displayName }) =>
      sender ? { displayName } : { email, ...(displayName && { displayName }) },
    success: 'Gönderici kaydedildi',
    silent: true,
  });
  const form = useForm(senderSchema, {
    email: sender?.email ?? '',
    displayName: sender?.displayName ?? '',
  });
  return (
    <Form
      form={form}
      submit="Kaydet"
      onCancel={onDone}
      onSubmit={async (values) => {
        await save.mutateAsync(values);
        onDone();
      }}
    >
      <TextField
        name="email"
        label="Adres"
        type="email"
        placeholder="noreply@example.com"
        readOnly={sender !== null}
        help="Alan adı önce Alan adları sayfasında eklenmiş olmalı."
      />
      <TextField name="displayName" label="Görünen ad" placeholder="İsteğe bağlı" />
    </Form>
  );
}

export function SendersPage() {
  const { can } = useOrganization();
  const canManage = can('domains:manage');
  const [editing, setEditing] = useState<Sender | 'new' | null>(null);
  const query = useOrgList<Sender>('/senders');
  const columns = useMemo<Columns<Sender>>(
    () => [
      {
        id: 'email',
        header: 'Adres',
        cell: ({ row }) => <span className="font-medium">{row.original.email}</span>,
      },
      { id: 'name', header: 'Görünen ad', cell: ({ row }) => row.original.displayName ?? '—' },
      {
        id: 'state',
        header: 'Durum',
        cell: ({ row: { original } }) =>
          original.enabled ? <Verified at={original.domain.verifiedAt} /> : <Badge>Kapalı</Badge>,
      },
      {
        id: 'createdAt',
        header: 'Oluşturma',
        cell: ({ row }) => formatDate(row.original.createdAt),
      },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: '',
              cell: ({ row }: { row: { original: Sender } }) => (
                <SenderActions sender={row.original} />
              ),
            },
          ]
        : []),
    ],
    [canManage],
  );
  const add = canManage && (
    <Button variant="primary" onClick={() => setEditing('new')}>
      <Plus />
      Gönderici ekle
    </Button>
  );
  return (
    <>
      <PageHeader title="Göndericiler" description="Projelere atanabilen gönderen adresleri.">
        {add}
      </PageHeader>
      <Card>
        <DataTable
          query={query}
          columns={columns}
          {...(canManage && { onOpen: setEditing })}
          empty={
            <EmptyState
              icon={AtSign}
              title="Henüz gönderici yok"
              text="Eklediğin bir alan adından, örneğin noreply@ ile başlayan bir adres oluştur."
            >
              {add}
            </EmptyState>
          }
        />
      </Card>
      <Dialog
        open={editing !== null}
        onOpenChange={() => setEditing(null)}
        title={editing === 'new' ? 'Gönderici ekle' : 'Göndericiyi düzenle'}
      >
        {editing && (
          <SenderForm sender={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
        )}
      </Dialog>
    </>
  );
}
