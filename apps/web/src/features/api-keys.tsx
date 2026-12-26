'use client';

import type { ApiKeyScope } from '@postrota/shared';
import type { ApiKey, NewApiKey, Project } from '@postrota/api/contract';
import { KeyRound, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { z } from 'zod';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Notice,
  PageHeader,
  Select,
} from '@/components/ui/basic';
import { CopyValue, SecretDialog } from '@/components/ui/copy';
import { DataTable, RowActions, type Columns } from '@/components/ui/data-table';
import { ChecksField, Form, SelectField, TextField, useForm } from '@/components/ui/form';
import { ConfirmButton, Dialog } from '@/components/ui/overlay';
import { formatDate, formatRelative } from '@/lib/format';
import { useOrgAction, useOrgList, useOrgOptions } from '@/lib/queries';
import { useOrganization } from '@/lib/session';
import { useUrlState } from '@/lib/url-state';
import { useAuthOptions } from './auth';

const SCOPES: Record<ApiKeyScope, string> = {
  'emails:send': 'E-posta gönderme ve iptal',
  'emails:read': 'E-posta durumlarını okuma',
  'templates:read': 'Şablonları okuma',
  'templates:write': 'Şablon güncelleme',
  'domains:read': 'Alan adı ve göndericileri okuma',
  'stats:read': 'İstatistik ve kota okuma',
};
const DAY_MS = 86_400_000;
const EXPIRY = [
  { value: '', label: 'Süresiz' },
  { value: '30', label: '30 gün' },
  { value: '90', label: '90 gün' },
  { value: '365', label: '1 yıl' },
];
const GRACE = [
  { value: '0', label: 'Hemen' },
  { value: '3600', label: '1 saat sonra' },
  { value: '86400', label: '1 gün sonra' },
  { value: '604800', label: '7 gün sonra' },
];

function KeyState({ apiKey }: { apiKey: ApiKey }) {
  if (apiKey.revokedAt && new Date(apiKey.revokedAt) <= new Date()) {
    return <Badge tone="critical">İptal edildi</Badge>;
  }
  if (apiKey.expiresAt && new Date(apiKey.expiresAt) <= new Date()) {
    return <Badge tone="warning">Süresi doldu</Badge>;
  }
  if (apiKey.expiresAt)
    return <Badge tone="good">{formatDate(apiKey.expiresAt)} tarihine dek</Badge>;
  return <Badge tone="good">Aktif</Badge>;
}

const isUsable = ({ revokedAt, expiresAt }: ApiKey) =>
  !revokedAt && !(expiresAt && new Date(expiresAt) <= new Date());

function Actions({
  projectId,
  apiKey,
  onSecret,
}: {
  projectId: string;
  apiKey: ApiKey;
  onSecret: (key: string) => void;
}) {
  const [isOpen, setOpen] = useState(false);
  const path = `/projects/${projectId}/api-keys/${apiKey.id}`;
  const rotate = useOrgAction<NewApiKey, { graceSeconds: string }>({
    path: `${path}/rotate`,
    body: ({ graceSeconds }) => ({ graceSeconds: Number(graceSeconds) }),
    silent: true,
  });
  const revoke = useOrgAction({ path, method: 'DELETE', success: 'Anahtar iptal edildi' });
  const form = useForm(z.object({ graceSeconds: z.string() }), { graceSeconds: '86400' });
  if (!isUsable(apiKey)) return null;
  return (
    <RowActions>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Yenile
      </Button>
      <ConfirmButton
        size="sm"
        mutation={revoke}
        confirm={{
          title: `${apiKey.name} iptal edilsin mi?`,
          text: 'Bu anahtarı kullanan uygulamalar hemen gönderemez olur.',
          action: 'İptal et',
        }}
      >
        İptal et
      </ConfirmButton>
      <Dialog
        open={isOpen}
        onOpenChange={setOpen}
        title="Anahtarı yenile"
        description="Aynı yetkilerle yeni bir anahtar oluşturulur."
      >
        <Form
          form={form}
          submit="Yenile"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            const { key } = await rotate.mutateAsync(values);
            setOpen(false);
            onSecret(key);
          }}
        >
          <SelectField
            name="graceSeconds"
            label="Eski anahtar ne zaman dursun?"
            options={GRACE}
            help="Uygulamalarını yeni anahtara geçirmek için süre bırak."
          />
        </Form>
      </Dialog>
    </RowActions>
  );
}

const schema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.string()).min(1, 'En az bir yetki seç'),
  days: z.string(),
});

export function ApiKeysCard({ projectId, canCreate }: { projectId: string; canCreate: boolean }) {
  const { can } = useOrganization();
  const canManage = can('api_keys:manage');
  const [isOpen, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const query = useOrgList<ApiKey>(`/projects/${projectId}/api-keys`);
  const create = useOrgAction<NewApiKey, z.output<typeof schema>>({
    path: `/projects/${projectId}/api-keys`,
    body: ({ name, scopes, days }) => ({
      name,
      scopes,
      ...(days && { expiresAt: new Date(Date.now() + Number(days) * DAY_MS).toISOString() }),
    }),
    silent: true,
  });
  const form = useForm(schema, { name: '', scopes: ['emails:send', 'emails:read'], days: '' });
  const columns = useMemo<Columns<ApiKey>>(
    () => [
      {
        id: 'name',
        header: 'Ad',
        cell: ({ row: { original } }) => (
          <>
            <p className="font-medium">{original.name}</p>
            <code className="font-mono text-xs text-muted-foreground">
              prt_{original.publicId}_…
            </code>
          </>
        ),
      },
      {
        id: 'scopes',
        header: 'Yetkiler',
        cell: ({ row }) => (
          <div className="flex max-w-80 flex-wrap gap-1">
            {row.original.scopes.map((scope) => (
              <Badge key={scope}>{scope}</Badge>
            ))}
          </div>
        ),
      },
      {
        id: 'lastUsedAt',
        header: 'Son kullanım',
        cell: ({ row }) =>
          row.original.lastUsedAt ? formatRelative(row.original.lastUsedAt) : 'Hiç kullanılmadı',
      },
      { id: 'state', header: 'Durum', cell: ({ row }) => <KeyState apiKey={row.original} /> },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: '',
              cell: ({ row }: { row: { original: ApiKey } }) => (
                <Actions projectId={projectId} apiKey={row.original} onSecret={setSecret} />
              ),
            },
          ]
        : []),
    ],
    [projectId, canManage],
  );
  const add = canManage && canCreate && (
    <Button
      variant="primary"
      onClick={() => {
        form.reset();
        setOpen(true);
      }}
    >
      <Plus />
      Yeni anahtar
    </Button>
  );
  return (
    <Card>
      <CardHeader
        title="Anahtarlar"
        description="Anahtar yalnızca sunucunda durmalı. Tarayıcıya veya mobil uygulamaya koyma: gören herkes senin adına gönderir."
      >
        {add}
      </CardHeader>
      <div className="border-t">
        <DataTable
          query={query}
          columns={columns}
          empty={
            <EmptyState
              icon={KeyRound}
              title="Henüz anahtar yok"
              text="Uygulaman API'yi bir anahtarla kullanır."
            />
          }
        />
      </div>
      <Dialog open={isOpen} onOpenChange={setOpen} title="Yeni API anahtarı">
        <Form
          form={form}
          submit="Oluştur"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            const { key } = await create.mutateAsync(values);
            setOpen(false);
            setSecret(key);
          }}
        >
          <TextField name="name" label="Ad" placeholder="Üretim sunucusu" autoFocus />
          <ChecksField
            name="scopes"
            label="Yetkiler"
            options={Object.entries(SCOPES).map(([value, label]) => ({
              value,
              label,
              help: value,
            }))}
          />
          <SelectField name="days" label="Geçerlilik" options={EXPIRY} />
        </Form>
      </Dialog>
      <SecretDialog
        secret={secret}
        onClose={() => setSecret(null)}
        title="Anahtarın hazır"
        text="Bu anahtar bir daha gösterilmez. Şimdi kopyalayıp güvenli bir yere kaydet."
      />
    </Card>
  );
}

export function ApiKeysPage() {
  const [read, set] = useUrlState();
  const { data: options } = useAuthOptions();
  const projects = useOrgOptions<Project>('/projects');
  const project = projects.find(({ id }) => id === read('project')) ?? projects[0];
  return (
    <>
      <PageHeader title="API anahtarları">
        {projects.length > 0 && (
          <Select
            aria-label="Proje"
            className="w-52"
            value={project?.id}
            onChange={(event) => set({ project: event.target.value })}
          >
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </PageHeader>
      <div className="space-y-4">
        {project ? (
          <ApiKeysCard
            key={project.id}
            projectId={project.id}
            canCreate={project.status !== 'archived'}
          />
        ) : (
          <Notice>
            Anahtarlar projelere aittir.{' '}
            <Link href="/projects" className="underline">
              Önce bir proje oluştur.
            </Link>
          </Notice>
        )}
        {options && (
          <Card className="p-5">
            <h2 className="mb-1 font-medium">API adresi</h2>
            <p className="mb-3 text-[13px] text-muted-foreground">
              SDK&apos;nın ve HTTP isteklerinin <code>baseUrl</code> değeri
            </p>
            <CopyValue value={options.apiUrl} />
          </Card>
        )}
      </div>
    </>
  );
}
