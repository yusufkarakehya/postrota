'use client';

import type { Project, ProjectDetail, Provider, Sender } from '@postrota/api/contract';
import { ChevronLeft, FolderKanban, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Status,
} from '@/components/ui/basic';
import { DataTable, type Columns } from '@/components/ui/data-table';
import {
  ChecksField,
  Form,
  optionalNumber,
  SelectField,
  SwitchField,
  TextareaField,
  TextField,
  toText,
  useForm,
} from '@/components/ui/form';
import { ConfirmButton, Dialog, Tabs } from '@/components/ui/overlay';
import { formatDate, formatNumber } from '@/lib/format';
import { PROJECT_STATUS, PROVIDER_TYPE, STRATEGY } from '@/lib/labels';
import { useOrgAction, useOrgList, useOrgOptions, useOrgQuery } from '@/lib/queries';
import { useOrganization } from '@/lib/session';
import { ApiKeysCard } from './api-keys';

const columns: Columns<Project> = [
  {
    id: 'name',
    header: 'Proje',
    cell: ({ row: { original } }) => (
      <div className="max-w-80">
        <p className="truncate font-medium">{original.name}</p>
        {original.description && (
          <p className="truncate text-muted-foreground">{original.description}</p>
        )}
      </div>
    ),
  },
  {
    id: 'status',
    header: 'Durum',
    cell: ({ row }) => <Status label={PROJECT_STATUS[row.original.status]} />,
  },
  {
    id: 'strategy',
    header: 'Dağıtım',
    cell: ({ row }) => STRATEGY[row.original.routingStrategy].text,
  },
  {
    id: 'quota',
    header: 'Günlük / aylık kota',
    cell: ({ row: { original } }) =>
      `${original.dailyQuota === null ? 'sınırsız' : formatNumber(original.dailyQuota)} / ${original.monthlyQuota === null ? 'sınırsız' : formatNumber(original.monthlyQuota)}`,
  },
  { id: 'createdAt', header: 'Oluşturma', cell: ({ row }) => formatDate(row.original.createdAt) },
];

const basics = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500),
});

export function ProjectsPage() {
  const { can } = useOrganization();
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  const query = useOrgList<Project>('/projects');
  const create = useOrgAction<Project, z.output<typeof basics>>({
    path: '/projects',
    body: (values) => values,
    success: 'Proje oluşturuldu',
    silent: true,
  });
  const form = useForm(basics, { name: '', description: '' });
  const add = can('projects:manage') && (
    <Button variant="primary" onClick={() => setOpen(true)}>
      <Plus />
      Yeni proje
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Projeler"
        description="Her uygulama kendi anahtarları, göndericileri ve kotasıyla bir projedir."
      >
        {add}
      </PageHeader>
      <Card>
        <DataTable
          query={query}
          columns={columns}
          onOpen={({ id }) => router.push(`/projects/${id}`)}
          empty={
            <EmptyState
              icon={FolderKanban}
              title="Henüz proje yok"
              text="E-posta gönderecek ilk uygulaman için bir proje oluştur."
            >
              {add}
            </EmptyState>
          }
        />
      </Card>
      <Dialog open={isOpen} onOpenChange={setOpen} title="Yeni proje">
        <Form
          form={form}
          submit="Oluştur"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            const { id } = await create.mutateAsync(values);
            router.push(`/projects/${id}`);
          }}
        >
          <TextField name="name" label="Ad" autoFocus />
          <TextareaField name="description" label="Açıklama" />
        </Form>
      </Dialog>
    </>
  );
}

const settings = basics.extend({
  isActive: z.boolean(),
  routingStrategy: z.enum(['priority', 'round_robin', 'weighted_round_robin', 'quota', 'cost']),
  defaultProviderId: z.string().transform((id) => id || null),
  allowPaidSending: z.boolean(),
  dailyQuota: optionalNumber(),
  monthlyQuota: optionalNumber(),
  bodyRetentionDays: optionalNumber(z.int().min(0).max(365)),
});

function SettingsForm({ project }: { project: ProjectDetail }) {
  const save = useOrgAction<void, z.output<typeof settings>>({
    path: `/projects/${project.id}`,
    method: 'PATCH',
    body: ({ isActive, ...values }) => ({ ...values, status: isActive ? 'active' : 'paused' }),
    success: 'Proje kaydedildi',
    silent: true,
  });
  const form = useForm(settings, {
    name: project.name,
    description: project.description ?? '',
    isActive: project.status === 'active',
    routingStrategy: project.routingStrategy,
    defaultProviderId: project.defaultProviderId ?? '',
    allowPaidSending: project.allowPaidSending,
    dailyQuota: toText(project.dailyQuota),
    monthlyQuota: toText(project.monthlyQuota),
    bodyRetentionDays: toText(project.bodyRetentionDays),
  });
  const strategy = STRATEGY[form.watch('routingStrategy')];
  return (
    <Form form={form} submit="Kaydet" onSubmit={(values) => save.mutateAsync(values)}>
      <SwitchField
        name="isActive"
        label="Gönderime açık"
        help="Kapalıyken API yeni e-posta kabul etmez, bekleyenler durur."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="name" label="Ad" />
        <TextField name="description" label="Açıklama" />
        <SelectField
          name="routingStrategy"
          label="Sağlayıcı seçimi"
          help={strategy.help}
          options={Object.entries(STRATEGY).map(([value, { text }]) => ({ value, label: text }))}
        />
        <SelectField
          name="defaultProviderId"
          label="Varsayılan sağlayıcı"
          help="Seçilirse her zaman ilk bu denenir."
          options={[
            { value: '', label: 'Yok' },
            ...project.providers.map(({ id, name }) => ({ value: id, label: name })),
          ]}
        />
        <TextField
          name="dailyQuota"
          label="Günlük kota"
          inputMode="numeric"
          placeholder="Sınırsız"
          help="Alıcı sayısı, UTC gününe göre"
        />
        <TextField
          name="monthlyQuota"
          label="Aylık kota"
          inputMode="numeric"
          placeholder="Sınırsız"
          help="Alıcı sayısı, UTC ayına göre"
        />
        <TextField
          name="bodyRetentionDays"
          label="İçeriği saklama süresi (gün)"
          inputMode="numeric"
          placeholder="Platform varsayılanı"
          help="Gönderilen e-postaların içeriği bu süre sonunda silinir."
        />
      </div>
      <SwitchField
        name="allowPaidSending"
        label="Ücretli gönderime izin ver"
        help="Sağlayıcının ücretsiz kotası dolunca ücretli gönderim yapılabilir."
      />
    </Form>
  );
}

/** Chooses which providers or senders a project may use. */
function AssignmentCard({
  project,
  kind,
  title,
  text,
  options,
  assigned,
}: {
  project: ProjectDetail;
  kind: 'providers' | 'senders';
  title: string;
  text: string;
  options: { value: string; label: string; help?: string }[];
  assigned: string[];
}) {
  const { can } = useOrganization();
  const [isOpen, setOpen] = useState(false);
  const save = useOrgAction<void, { ids: string[] }>({
    path: `/projects/${project.id}/${kind}`,
    method: 'PUT',
    body: (values) => values,
    success: 'Seçim kaydedildi',
    silent: true,
  });
  const form = useForm(z.object({ ids: z.array(z.string()) }), { ids: assigned });
  const items = kind === 'providers' ? project.providers : project.senders;
  return (
    <Card>
      <CardHeader title={title} description={text}>
        {can('projects:manage') && (
          <Button
            size="sm"
            onClick={() => {
              form.reset({ ids: assigned });
              setOpen(true);
            }}
          >
            Düzenle
          </Button>
        )}
      </CardHeader>
      <ul className="divide-y border-t text-[13px]">
        {items.map((item) => (
          <li key={item.id} className="px-5 py-3">
            {'email' in item ? (
              item.email
            ) : (
              <>
                {item.name}
                <span className="ml-2 text-muted-foreground">{PROVIDER_TYPE[item.type]}</span>
              </>
            )}
          </li>
        ))}
        {items.length === 0 && (
          <li className="px-5 py-6 text-center text-muted-foreground">
            Seçim yapılmadı. Bu proje e-posta gönderemez.
          </li>
        )}
      </ul>
      <Dialog open={isOpen} onOpenChange={setOpen} title={title} description={text}>
        <Form
          form={form}
          submit="Kaydet"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            await save.mutateAsync(values);
            setOpen(false);
          }}
        >
          <ChecksField name="ids" label="Kullanılabilecekler" options={options} />
        </Form>
      </Dialog>
    </Card>
  );
}

export function ProjectPage({ id }: { id: string }) {
  const { can } = useOrganization();
  const router = useRouter();
  const query = useOrgQuery<ProjectDetail>(`/projects/${id}`);
  const providers = useOrgOptions<Provider>('/providers');
  const senders = useOrgOptions<Sender>('/senders');
  const archive = useOrgAction({
    path: `/projects/${id}`,
    method: 'DELETE',
    success: 'Proje arşivlendi',
  });
  const project = query.data;
  if (!project) {
    if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
    return <Skeleton className="h-96" />;
  }
  const isArchived = project.status === 'archived';
  const canManage = can('projects:manage') && !isArchived;
  return (
    <>
      <Link
        href="/projects"
        className="mb-3 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" />
        Projeler
      </Link>
      <PageHeader title={project.name} description={project.description}>
        <Status label={PROJECT_STATUS[project.status]} />
        <Button asChild size="sm">
          <Link href={`/emails?project=${id}`}>E-postaları gör</Link>
        </Button>
      </PageHeader>
      <Tabs
        tabs={[
          {
            value: 'access',
            label: 'Sağlayıcı ve gönderici',
            content: (
              <div className="grid items-start gap-4 lg:grid-cols-2">
                <AssignmentCard
                  project={project}
                  kind="providers"
                  title="Sağlayıcılar"
                  text="Bu proje yalnızca bunlar üzerinden gönderir."
                  assigned={project.providers.map((provider) => provider.id)}
                  options={providers.map((provider) => ({
                    value: provider.id,
                    label: provider.name,
                    help: PROVIDER_TYPE[provider.type],
                  }))}
                />
                <AssignmentCard
                  project={project}
                  kind="senders"
                  title="Göndericiler"
                  text="Bu proje yalnızca bu adreslerden gönderir."
                  assigned={project.senders.map((sender) => sender.id)}
                  options={senders.map((sender) => ({
                    value: sender.id,
                    label: sender.email,
                    ...(!sender.domain.verifiedAt && { help: 'Alan adı doğrulanmadı' }),
                  }))}
                />
              </div>
            ),
          },
          ...(can('api_keys:read')
            ? [
                {
                  value: 'keys',
                  label: 'API anahtarları',
                  content: <ApiKeysCard projectId={id} canCreate={!isArchived} />,
                },
              ]
            : []),
          ...(canManage
            ? [
                {
                  value: 'settings',
                  label: 'Ayarlar',
                  content: (
                    <div className="max-w-3xl space-y-4">
                      <Card className="p-5">
                        <SettingsForm key={project.updatedAt} project={project} />
                      </Card>
                      <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
                        <div>
                          <h2 className="font-medium">Projeyi arşivle</h2>
                          <p className="text-[13px] text-muted-foreground">
                            Gönderim durur, anahtarlar çalışmaz. Kayıtlar kalır.
                          </p>
                        </div>
                        <ConfirmButton
                          mutation={{
                            isPending: archive.isPending,
                            mutate: (input, options) =>
                              archive.mutate(input, {
                                ...options,
                                onSuccess: () => router.push('/projects'),
                              }),
                          }}
                          confirm={{
                            title: `${project.name} arşivlensin mi?`,
                            text: 'Bu projenin API anahtarları hemen çalışmaz olur. Arşivden çıkarılamaz.',
                            action: 'Arşivle',
                          }}
                        >
                          Arşivle
                        </ConfirmButton>
                      </Card>
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      />
    </>
  );
}
