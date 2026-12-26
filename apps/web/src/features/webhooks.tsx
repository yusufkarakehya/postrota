'use client';

import type { NewWebhook, Project, Webhook, WebhookDelivery } from '@postrota/api/contract';
import { MoreHorizontal, Plus, Webhook as WebhookIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { z } from 'zod';
import { Badge, Button, Card, EmptyState, PageHeader, Status } from '@/components/ui/basic';
import { SecretDialog } from '@/components/ui/copy';
import { DataTable, RowActions, type Columns } from '@/components/ui/data-table';
import {
  ChecksField,
  Form,
  SelectField,
  SwitchField,
  TextField,
  useForm,
} from '@/components/ui/form';
import { ConfirmDialog, Dialog, Menu, MenuItem, MenuSeparator } from '@/components/ui/overlay';
import { formatDate, formatRelative } from '@/lib/format';
import { EVENT, type Tone } from '@/lib/labels';
import { useOrgAction, useOrgList, useOrgOptions } from '@/lib/queries';
import { useOrganization } from '@/lib/session';

const EVENTS = Object.entries(EVENT).map(([type, { text }]) => ({
  value: `email.${type}`,
  label: text,
  help: `email.${type}`,
}));
const DEFAULT_EVENTS = ['email.delivered', 'email.bounced', 'email.complained', 'email.failed'];

const schema = z.object({
  projectId: z.string().min(1, 'Proje seç'),
  url: z.url({ protocol: /^https?$/ }),
  events: z.array(z.string()).min(1, 'En az bir olay seç'),
  enabled: z.boolean(),
});

function WebhookForm({
  webhook,
  onDone,
  onSecret,
}: {
  webhook: Webhook | null;
  onDone: () => void;
  onSecret: (secret: string) => void;
}) {
  const projects = useOrgOptions<Project>('/projects').filter(
    ({ status }) => status !== 'archived',
  );
  const save = useOrgAction<NewWebhook | Webhook, z.output<typeof schema>>({
    path: webhook ? `/webhooks/${webhook.id}` : '/webhooks',
    method: webhook ? 'PATCH' : 'POST',
    body: ({ projectId, ...values }) => (webhook ? values : { projectId, ...values }),
    success: 'Webhook kaydedildi',
    silent: true,
  });
  const form = useForm(schema, {
    projectId: webhook?.project.id ?? '',
    url: webhook?.url ?? '',
    events: webhook?.events ?? DEFAULT_EVENTS,
    enabled: webhook?.enabled ?? true,
  });
  return (
    <Form
      form={form}
      submit="Kaydet"
      onCancel={onDone}
      onSubmit={async (values) => {
        const result = await save.mutateAsync(values);
        onDone();
        if ('secret' in result) onSecret(result.secret);
      }}
    >
      {!webhook && (
        <SelectField
          name="projectId"
          label="Proje"
          options={[
            { value: '', label: 'Seç' },
            ...projects.map(({ id, name }) => ({ value: id, label: name })),
          ]}
        />
      )}
      <TextField name="url" label="Adres" placeholder="https://example.com/webhooks/postrota" />
      <ChecksField name="events" label="Olaylar" options={EVENTS} />
      <SwitchField name="enabled" label="Etkin" />
    </Form>
  );
}

const DELIVERY: Record<WebhookDelivery['status'], { text: string; tone: Tone }> = {
  pending: { text: 'Bekliyor', tone: 'info' },
  succeeded: { text: 'İletildi', tone: 'good' },
  failed: { text: 'Başarısız', tone: 'critical' },
};

function Redeliver({ webhookId, delivery }: { webhookId: string; delivery: WebhookDelivery }) {
  const redeliver = useOrgAction({
    path: `/webhooks/${webhookId}/deliveries/${delivery.id}/redeliver`,
    success: 'Yeniden gönderilecek',
  });
  if (delivery.status === 'pending') return null;
  return (
    <Button
      size="sm"
      variant="ghost"
      isLoading={redeliver.isPending}
      onClick={() => redeliver.mutate()}
    >
      Yeniden gönder
    </Button>
  );
}

function Deliveries({ webhook }: { webhook: Webhook }) {
  const { can } = useOrganization();
  const query = useOrgList<WebhookDelivery>(
    `/webhooks/${webhook.id}/deliveries`,
    {},
    {
      refetchInterval: 5000,
    },
  );
  const columns = useMemo<Columns<WebhookDelivery>>(
    () => [
      {
        id: 'event',
        header: 'Olay',
        cell: ({ row: { original } }) => (
          <>
            <code className="font-mono text-xs">
              {(original.payload as { type?: string } | null)?.type ?? '—'}
            </code>
            <p className="text-xs text-muted-foreground">{formatRelative(original.createdAt)}</p>
          </>
        ),
      },
      {
        id: 'status',
        header: 'Durum',
        cell: ({ row: { original } }) => (
          <>
            <Status label={DELIVERY[original.status]} />
            <p className="mt-1 max-w-52 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {original.responseStatus && `HTTP ${original.responseStatus} · `}
              {original.attemptCount} deneme
              {original.lastError && ` · ${original.lastError}`}
            </p>
          </>
        ),
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) =>
          can('webhooks:manage') && <Redeliver webhookId={webhook.id} delivery={row.original} />,
      },
    ],
    [webhook.id, can],
  );
  return (
    <div className="-m-5">
      <DataTable
        query={query}
        columns={columns}
        empty={
          <EmptyState
            icon={WebhookIcon}
            title="Henüz bildirim yok"
            text="Menüden test gönderip alıcı tarafını deneyebilirsin."
          />
        }
      />
    </div>
  );
}

function Actions({
  webhook,
  onEdit,
  onSecret,
}: {
  webhook: Webhook;
  onEdit: () => void;
  onSecret: (secret: string) => void;
}) {
  const [confirm, setConfirm] = useState<'delete' | 'rotate' | null>(null);
  const path = `/webhooks/${webhook.id}`;
  const close = () => setConfirm(null);
  const test = useOrgAction({ path: `${path}/test`, success: 'Test bildirimi gönderiliyor' });
  const rotate = useOrgAction<{ secret: string }>({ path: `${path}/rotate-secret` });
  const remove = useOrgAction({ path, method: 'DELETE', success: 'Webhook silindi' });
  return (
    <RowActions>
      <Menu
        trigger={
          <Button variant="ghost" size="icon" aria-label="Webhook işlemleri">
            <MoreHorizontal />
          </Button>
        }
      >
        <MenuItem onSelect={() => test.mutate()}>Test gönder</MenuItem>
        <MenuItem onSelect={onEdit}>Düzenle</MenuItem>
        <MenuItem onSelect={() => setConfirm('rotate')}>İmza sırrını yenile</MenuItem>
        <MenuSeparator />
        <MenuItem danger onSelect={() => setConfirm('delete')}>
          Sil
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={confirm === 'rotate'}
        onOpenChange={close}
        title="İmza sırrı yenilensin mi?"
        text="Eski sır hemen geçersiz olur. Uygulamana yenisini yazana kadar bildirimlerin imzası tutmaz."
        action="Yenile"
        isPending={rotate.isPending}
        onConfirm={() =>
          rotate.mutate(undefined, {
            onSuccess: ({ secret }) => onSecret(secret),
            onSettled: close,
          })
        }
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={close}
        title="Webhook silinsin mi?"
        text={`${webhook.url} artık bildirim almaz. Eski bildirim kayıtları da silinir.`}
        action="Sil"
        isPending={remove.isPending}
        onConfirm={() => remove.mutate(undefined, { onSettled: close })}
      />
    </RowActions>
  );
}

export function WebhooksPage() {
  const { can } = useOrganization();
  const canManage = can('webhooks:manage');
  const [editing, setEditing] = useState<Webhook | 'new' | null>(null);
  const [shown, setShown] = useState<Webhook | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const query = useOrgList<Webhook>('/webhooks');
  const columns = useMemo<Columns<Webhook>>(
    () => [
      {
        id: 'url',
        header: 'Adres',
        cell: ({ row }) => (
          <span className="block max-w-96 truncate font-medium">{row.original.url}</span>
        ),
      },
      { id: 'project', header: 'Proje', cell: ({ row }) => row.original.project.name },
      { id: 'events', header: 'Olaylar', cell: ({ row }) => `${row.original.events.length} olay` },
      {
        id: 'enabled',
        header: 'Durum',
        cell: ({ row }) =>
          row.original.enabled ? <Badge tone="good">Etkin</Badge> : <Badge>Kapalı</Badge>,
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
              cell: ({ row }: { row: { original: Webhook } }) => (
                <Actions
                  webhook={row.original}
                  onEdit={() => setEditing(row.original)}
                  onSecret={setSecret}
                />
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
      Webhook ekle
    </Button>
  );
  return (
    <>
      <PageHeader title="Webhooklar" description="E-postanın sonucu uygulamana buradan bildirilir.">
        {add}
      </PageHeader>
      <Card>
        <DataTable
          query={query}
          columns={columns}
          onOpen={setShown}
          empty={
            <EmptyState
              icon={WebhookIcon}
              title="Webhook yok"
              text="Teslim, geri dönüş ve şikâyetleri anında öğrenmek için bir adres ekle."
            >
              {add}
            </EmptyState>
          }
        />
      </Card>
      <Dialog
        open={editing !== null}
        onOpenChange={() => setEditing(null)}
        title={editing === 'new' ? 'Webhook ekle' : 'Webhooku düzenle'}
      >
        {editing && (
          <WebhookForm
            webhook={editing === 'new' ? null : editing}
            onDone={() => setEditing(null)}
            onSecret={setSecret}
          />
        )}
      </Dialog>
      <Dialog
        variant="panel"
        open={shown !== null}
        onOpenChange={() => setShown(null)}
        title="Bildirimler"
        description={shown?.url}
      >
        {shown && <Deliveries webhook={shown} />}
      </Dialog>
      <SecretDialog
        secret={secret}
        onClose={() => setSecret(null)}
        title="İmza sırrı"
        text="Bu sır bir daha gösterilmez. Uygulaman bildirimlerin Postrota'dan geldiğini bununla doğrular."
      />
    </>
  );
}
