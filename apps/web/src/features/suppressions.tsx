'use client';

import type { Domain, Project, Suppression } from '@postrota/api/contract';
import { Ban, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { Button, Card, EmptyState, Input, PageHeader, Select, Status } from '@/components/ui/basic';
import { DataTable, RowActions, type Columns } from '@/components/ui/data-table';
import { Form, SelectField, TextareaField, TextField, useForm } from '@/components/ui/form';
import { ConfirmButton, Dialog } from '@/components/ui/overlay';
import { formatDate } from '@/lib/format';
import { CATEGORY, SUPPRESSION_REASON } from '@/lib/labels';
import { useOrgAction, useOrgList, useOrgOptions } from '@/lib/queries';
import { useOrganization } from '@/lib/session';

const scopeText = ({ project, domain, category }: Suppression) =>
  [project?.name, domain?.name, category && CATEGORY[category]].filter(Boolean).join(' · ') ||
  'Bütün kuruluş';

function Remove({ suppression }: { suppression: Suppression }) {
  const remove = useOrgAction({
    path: `/suppressions/${suppression.id}`,
    method: 'DELETE',
    success: 'Adres listeden çıkarıldı',
  });
  return (
    <RowActions>
      <ConfirmButton
        size="icon"
        variant="ghost"
        aria-label={`${suppression.email} adresini çıkar`}
        mutation={remove}
        confirm={{
          title: 'Adres listeden çıkarılsın mı?',
          text:
            suppression.reason === 'manual'
              ? `${suppression.email} yeniden e-posta alabilir.`
              : `${suppression.email} bir nedenle engellendi: ${SUPPRESSION_REASON[suppression.reason].text.toLocaleLowerCase('tr')}. Yeniden göndermek gönderici itibarına zarar verebilir.`,
          action: 'Çıkar',
        }}
      >
        <Trash2 />
      </ConfirmButton>
    </RowActions>
  );
}

const schema = z.object({
  emails: z
    .string()
    .transform((text) => [...new Set(text.split(/[\s,;]+/).filter(Boolean))])
    .pipe(z.array(z.email('Geçersiz bir adres var')).min(1, 'En az bir adres yaz').max(1000)),
  projectId: z.string(),
  domainId: z.string(),
  category: z.string(),
  note: z.string().trim().max(500),
});

export function SuppressionsPage() {
  const { can } = useOrganization();
  const canManage = can('suppressions:manage');
  const [isOpen, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 400);
    return () => clearTimeout(timer);
  }, [text]);
  const query = useOrgList<Suppression>(
    '/suppressions',
    { search, reason },
    { keepPrevious: true },
  );
  const projects = useOrgOptions<Project>('/projects');
  const domains = useOrgOptions<Domain>('/domains');
  const add = useOrgAction<{ added: number }, z.output<typeof schema>>({
    path: '/suppressions',
    body: (values) =>
      Object.fromEntries(Object.entries(values).filter(([, value]) => value !== '')),
    silent: true,
  });
  const form = useForm(schema, { emails: '', projectId: '', domainId: '', category: '', note: '' });
  const columns = useMemo<Columns<Suppression>>(
    () => [
      {
        id: 'email',
        header: 'Adres',
        cell: ({ row }) => <span className="font-medium">{row.original.email}</span>,
      },
      {
        id: 'reason',
        header: 'Neden',
        cell: ({ row }) => <Status label={SUPPRESSION_REASON[row.original.reason]} />,
      },
      { id: 'scope', header: 'Kapsam', cell: ({ row }) => scopeText(row.original) },
      {
        id: 'note',
        header: 'Not',
        cell: ({ row }) => (
          <span className="block max-w-64 truncate" title={row.original.note ?? undefined}>
            {row.original.note ?? '—'}
          </span>
        ),
      },
      { id: 'createdAt', header: 'Eklenme', cell: ({ row }) => formatDate(row.original.createdAt) },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: '',
              cell: ({ row }: { row: { original: Suppression } }) => (
                <Remove suppression={row.original} />
              ),
            },
          ]
        : []),
    ],
    [canManage],
  );
  const button = canManage && (
    <Button
      variant="primary"
      onClick={() => {
        form.reset();
        setOpen(true);
      }}
    >
      <Plus />
      Adres ekle
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Engel listesi"
        description="Bu adreslere gönderilmez. Kalıcı geri dönüş ve şikâyetler kendiliğinden eklenir."
      >
        {button}
      </PageHeader>
      <Card>
        <div className="flex flex-wrap gap-2 border-b p-4">
          <Input
            className="w-64"
            placeholder="Adres ara"
            aria-label="Adres ara"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Select
            className="w-52"
            aria-label="Neden"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          >
            <option value="">Tüm nedenler</option>
            {Object.entries(SUPPRESSION_REASON).map(([value, label]) => (
              <option key={value} value={value}>
                {label.text}
              </option>
            ))}
          </Select>
        </div>
        <DataTable
          query={query}
          columns={columns}
          empty={
            <EmptyState
              icon={Ban}
              title={search || reason ? 'Eşleşen adres yok' : 'Engellenen adres yok'}
            />
          }
        />
      </Card>
      <Dialog open={isOpen} onOpenChange={setOpen} title="Engel listesine ekle">
        <Form
          form={form}
          submit="Ekle"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            await add.mutateAsync(values);
            toast.success('Adresler eklendi');
            setOpen(false);
          }}
        >
          <TextareaField
            name="emails"
            label="Adresler"
            rows={5}
            help="Her satıra bir adres, en çok 1000"
            autoFocus
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <SelectField
              name="projectId"
              label="Proje"
              options={[
                { value: '', label: 'Tümü' },
                ...projects.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            />
            <SelectField
              name="domainId"
              label="Alan adı"
              options={[
                { value: '', label: 'Tümü' },
                ...domains.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            />
            <SelectField
              name="category"
              label="Tür"
              options={[
                { value: '', label: 'Tümü' },
                ...Object.entries(CATEGORY).map(([value, label]) => ({ value, label })),
              ]}
            />
          </div>
          <TextField name="note" label="Not" />
        </Form>
      </Dialog>
    </>
  );
}
