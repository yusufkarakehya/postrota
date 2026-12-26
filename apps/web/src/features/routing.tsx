'use client';

import type { Domain, Project, Provider, RoutingRule } from '@postrota/api/contract';
import { ArrowDown, ArrowUp, Plus, Split, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useFieldArray, useFormContext } from 'react-hook-form';
import { z } from 'zod';
import { Badge, Button, Card, EmptyState, PageHeader, Select } from '@/components/ui/basic';
import { DataTable, RowActions, type Columns } from '@/components/ui/data-table';
import { Form, SelectField, SwitchField, TextField, useForm } from '@/components/ui/form';
import { ConfirmButton, Dialog } from '@/components/ui/overlay';
import { STRATEGY } from '@/lib/labels';
import { useOrgAction, useOrgList, useOrgOptions } from '@/lib/queries';
import { useOrganization } from '@/lib/session';

const schema = z.object({
  projectId: z.string(),
  domainId: z.string(),
  strategy: z.enum(['priority', 'round_robin', 'weighted_round_robin', 'quota', 'cost']),
  enabled: z.boolean(),
  providers: z.array(
    z.object({
      providerId: z.string(),
      weight: z.string().trim().transform(Number).pipe(z.int().min(1).max(1000)),
    }),
  ),
});
type Input = z.input<typeof schema>;

function ProviderOrder({ providers }: { providers: Provider[] }) {
  const { control, watch } = useFormContext<Input>();
  const { fields, append, remove, move } = useFieldArray({ control, name: 'providers' });
  const isWeighted = watch('strategy') === 'weighted_round_robin';
  const unused = providers.filter(({ id }) => !fields.some(({ providerId }) => providerId === id));
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium">Sağlayıcılar ve sıraları</legend>
      <ol className="space-y-2">
        {fields.map(({ id, providerId }, index) => (
          <li key={id} className="flex items-center gap-2 rounded-lg border py-1.5 pr-1.5 pl-3">
            <span className="tabular text-xs text-muted-foreground">{index + 1}</span>
            <span className="min-w-0 flex-1 truncate text-[13px]">
              {providers.find((provider) => provider.id === providerId)?.name ?? 'Bilinmeyen'}
            </span>
            {isWeighted && (
              <div className="w-24">
                <TextField name={`providers.${index}.weight`} label="Ağırlık" inputMode="numeric" />
              </div>
            )}
            <Button
              size="icon"
              variant="ghost"
              aria-label="Yukarı taşı"
              disabled={index === 0}
              onClick={() => move(index, index - 1)}
            >
              <ArrowUp />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Aşağı taşı"
              disabled={index === fields.length - 1}
              onClick={() => move(index, index + 1)}
            >
              <ArrowDown />
            </Button>
            <Button size="icon" variant="ghost" aria-label="Çıkar" onClick={() => remove(index)}>
              <Trash2 />
            </Button>
          </li>
        ))}
      </ol>
      {unused.length > 0 && (
        <Select
          aria-label="Sağlayıcı ekle"
          className="mt-2"
          value=""
          onChange={(event) => append({ providerId: event.target.value, weight: '1' })}
        >
          <option value="">Sağlayıcı ekle…</option>
          {unused.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      )}
      <p className="mt-1.5 text-xs text-muted-foreground">
        Boş bırakırsan projenin bütün sağlayıcıları kullanılır.
      </p>
    </fieldset>
  );
}

function RuleForm({ rule, onDone }: { rule: RoutingRule | null; onDone: () => void }) {
  const projects = useOrgOptions<Project>('/projects');
  const domains = useOrgOptions<Domain>('/domains');
  const providers = useOrgOptions<Provider>('/providers');
  const save = useOrgAction<RoutingRule, z.output<typeof schema>>({
    path: rule ? `/routing-rules/${rule.id}` : '/routing-rules',
    method: rule ? 'PUT' : 'POST',
    body: ({ projectId, domainId, providers: chosen, ...values }) => ({
      ...values,
      ...(projectId && { projectId }),
      ...(domainId && { domainId }),
      providers: chosen.map(({ providerId, weight }) => ({ id: providerId, weight })),
    }),
    success: 'Kural kaydedildi',
    silent: true,
  });
  const form = useForm(schema, {
    projectId: rule?.project?.id ?? '',
    domainId: rule?.domain?.id ?? '',
    strategy: rule?.strategy ?? 'priority',
    enabled: rule?.enabled ?? true,
    providers:
      rule?.providers.map(({ provider, weight }) => ({
        providerId: provider.id,
        weight: String(weight),
      })) ?? [],
  });
  const all = (items: { id: string; name: string }[], label: string) => [
    { value: '', label },
    ...items.map(({ id, name }) => ({ value: id, label: name })),
  ];
  // The options arrive after the form, and a select shows only values that it has an option for.
  const isReady = !rule || (projects.length > 0 && (!rule.domain || domains.length > 0));
  if (!isReady) return null;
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
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="projectId" label="Proje" options={all(projects, 'Tüm projeler')} />
        <SelectField
          name="domainId"
          label="Gönderen alan adı"
          options={all(domains, 'Tüm alan adları')}
        />
      </div>
      <SelectField
        name="strategy"
        label="Seçim yöntemi"
        help={STRATEGY[form.watch('strategy')].help}
        options={Object.entries(STRATEGY).map(([value, { text }]) => ({ value, label: text }))}
      />
      <ProviderOrder providers={providers} />
      <SwitchField name="enabled" label="Kural etkin" />
    </Form>
  );
}

function DeleteRule({ rule }: { rule: RoutingRule }) {
  const remove = useOrgAction({
    path: `/routing-rules/${rule.id}`,
    method: 'DELETE',
    success: 'Kural silindi',
  });
  return (
    <RowActions>
      <ConfirmButton
        size="icon"
        variant="ghost"
        aria-label="Kuralı sil"
        mutation={remove}
        confirm={{
          title: 'Kural silinsin mi?',
          text: 'E-postalar projenin kendi ayarına göre dağıtılmaya başlar.',
          action: 'Sil',
        }}
      >
        <Trash2 />
      </ConfirmButton>
    </RowActions>
  );
}

export function RoutingPage() {
  const { can } = useOrganization();
  const canManage = can('providers:manage');
  const [editing, setEditing] = useState<RoutingRule | 'new' | null>(null);
  const query = useOrgList<RoutingRule>('/routing-rules');
  const columns = useMemo<Columns<RoutingRule>>(
    () => [
      { id: 'project', header: 'Proje', cell: ({ row }) => row.original.project?.name ?? 'Tümü' },
      { id: 'domain', header: 'Alan adı', cell: ({ row }) => row.original.domain?.name ?? 'Tümü' },
      { id: 'strategy', header: 'Yöntem', cell: ({ row }) => STRATEGY[row.original.strategy].text },
      {
        id: 'providers',
        header: 'Sağlayıcılar',
        cell: ({ row: { original } }) =>
          original.providers
            .map(({ provider, weight }) =>
              original.strategy === 'weighted_round_robin'
                ? `${provider.name} (${weight})`
                : provider.name,
            )
            .join(' → ') || 'Projenin hepsi',
      },
      {
        id: 'enabled',
        header: 'Durum',
        cell: ({ row }) =>
          row.original.enabled ? <Badge tone="good">Etkin</Badge> : <Badge>Kapalı</Badge>,
      },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: '',
              cell: ({ row }: { row: { original: RoutingRule } }) => (
                <DeleteRule rule={row.original} />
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
      Yeni kural
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Yönlendirme"
        description="En özel kural kazanır: önce proje ve alan adı, sonra alan adı, sonra proje."
      >
        {add}
      </PageHeader>
      <Card>
        <DataTable
          query={query}
          columns={columns}
          {...(canManage && { onOpen: setEditing })}
          empty={
            <EmptyState
              icon={Split}
              title="Kural yok"
              text="Kural olmadan her proje kendi ayarındaki yöntemle gönderir."
            >
              {add}
            </EmptyState>
          }
        />
      </Card>
      <Dialog
        open={editing !== null}
        onOpenChange={() => setEditing(null)}
        title={editing === 'new' ? 'Yeni kural' : 'Kuralı düzenle'}
      >
        {editing && (
          <RuleForm rule={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
        )}
      </Dialog>
    </>
  );
}
