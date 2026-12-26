'use client';

import type {
  Project,
  Sender,
  Starters,
  Template,
  TemplateDetail,
  TemplatePreview,
} from '@postrota/api/contract';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Copy, FileCode2, Monitor, Plus, Smartphone, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Notice,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
} from '@/components/ui/basic';
import { DataTable, type Columns } from '@/components/ui/data-table';
import { Form, SelectField, TextField, useForm } from '@/components/ui/form';
import { ConfirmButton, Dialog } from '@/components/ui/overlay';
import { call, errorText } from '@/lib/api';
import { formatDate, formatRelative } from '@/lib/format';
import { useOrgAction, useOrgList, useOrgOptions, useOrgPath, useOrgQuery } from '@/lib/queries';
import { useOrganization } from '@/lib/session';
import { cn } from '@/lib/utils';

const KEY = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Küçük harf, rakam, tire ve alt çizgi kullan');
const LOCALE = /^[a-z]{2}(-[A-Z]{2})?$/;
const toKey = (name: string) =>
  name
    .toLocaleLowerCase('tr')
    .replaceAll('ı', 'i')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);

const columns: Columns<Template> = [
  {
    id: 'name',
    header: 'Şablon',
    cell: ({ row: { original } }) => (
      <>
        <p className="font-medium">{original.name}</p>
        <code className="font-mono text-xs text-muted-foreground">{original.key}</code>
      </>
    ),
  },
  { id: 'project', header: 'Proje', cell: ({ row }) => row.original.project.name },
  {
    id: 'locales',
    header: 'Diller',
    cell: ({ row: { original } }) => {
      const published = new Set(
        original.versions
          .filter(({ status }) => status === 'published')
          .map(({ locale }) => locale),
      );
      const locales = [...new Set(original.versions.map(({ locale }) => locale))];
      return (
        <div className="flex flex-wrap gap-1">
          {locales.map((locale) =>
            published.has(locale) ? (
              <Badge key={locale} tone="good">
                {locale}
              </Badge>
            ) : (
              <Badge key={locale}>{locale} taslak</Badge>
            ),
          )}
          {locales.length === 0 && '—'}
        </div>
      );
    },
  },
  {
    id: 'updatedAt',
    header: 'Güncelleme',
    cell: ({ row }) => formatRelative(row.original.updatedAt),
  },
];

const createSchema = z.object({
  projectId: z.string().min(1, 'Proje seç'),
  starter: z.string(),
  name: z.string().trim().min(1).max(100),
  key: KEY,
});

export function TemplatesPage() {
  const { can } = useOrganization();
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  const [projectId, setProjectId] = useState('');
  const projects = useOrgOptions<Project>('/projects');
  const starters = useOrgQuery<Starters>('/templates/starters').data?.data ?? [];
  const query = useOrgList<Template>('/templates', { projectId }, { keepPrevious: true });
  const create = useOrgAction<Template, z.output<typeof createSchema>>({
    path: '/templates',
    body: ({ starter, ...values }) => ({ ...values, ...(starter && { starter }) }),
    silent: true,
  });
  const form = useForm(createSchema, { projectId: '', starter: '', name: '', key: '' });
  const names = new Map(
    starters.filter(({ locale }) => locale === 'tr').map(({ key, name }) => [key, name]),
  );
  const add = can('templates:manage') && (
    <Button variant="primary" onClick={() => setOpen(true)}>
      <Plus />
      Yeni şablon
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Şablonlar"
        description="Uygulaman yalnızca şablon adını ve verileri gönderir."
      >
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
        {add}
      </PageHeader>
      <Card>
        <DataTable
          query={query}
          columns={columns}
          onOpen={({ id }) => router.push(`/templates/${id}`)}
          empty={
            <EmptyState
              icon={FileCode2}
              title="Şablon yok"
              text="Hazır bir şablonla başlayıp kendine göre düzenleyebilirsin."
            >
              {add}
            </EmptyState>
          }
        />
      </Card>
      <Dialog open={isOpen} onOpenChange={setOpen} title="Yeni şablon">
        <Form
          form={form}
          submit="Oluştur"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            const { id } = await create.mutateAsync(values);
            router.push(`/templates/${id}`);
          }}
        >
          <SelectField
            name="projectId"
            label="Proje"
            options={[
              { value: '', label: 'Seç' },
              ...projects
                .filter(({ status }) => status !== 'archived')
                .map(({ id, name }) => ({ value: id, label: name })),
            ]}
          />
          <SelectField
            name="starter"
            label="Başlangıç"
            onChangeCapture={(event) => {
              const key = event.currentTarget.value;
              form.setValue('name', names.get(key) ?? '');
              form.setValue('key', key);
            }}
            options={[
              { value: '', label: 'Boş' },
              ...[...names].map(([value, label]) => ({ value, label })),
            ]}
          />
          <TextField
            name="name"
            label="Ad"
            onBlurCapture={(event) => {
              if (!form.getValues('key')) form.setValue('key', toKey(event.currentTarget.value));
            }}
          />
          <TextField name="key" label="Anahtar" help="Uygulamanın kullandığı ad" />
        </Form>
      </Dialog>
    </>
  );
}

type Version = TemplateDetail['versions'][number];
interface Draft {
  subject: string;
  html: string;
  text: string;
  sample: string;
}

function parseSample(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || '{}');
    const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
    return isObject ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const toDraft = (version: Version | undefined): Draft => ({
  subject: version?.subject ?? '',
  html: version?.html ?? '',
  text: version?.text ?? '',
  sample: JSON.stringify(version?.sampleData ?? {}, null, 2),
});

function usePreview(draft: Draft) {
  const orgPath = useOrgPath();
  const [delayed, setDelayed] = useState(draft);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(draft), 400);
    return () => clearTimeout(timer);
  }, [draft]);
  const { subject, html, text } = delayed;
  const data = parseSample(delayed.sample);
  return useQuery({
    queryKey: ['template-preview', delayed],
    enabled: subject !== '' && html !== '' && data !== null,
    queryFn: ({ signal }) =>
      call<TemplatePreview>(orgPath('/templates/preview'), {
        method: 'POST',
        body: { subject, html, ...(text && { text }), data },
        signal,
      }),
    placeholderData: (previous) => previous,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
}

function Preview({ draft }: { draft: Draft }) {
  const [view, setView] = useState<'desktop' | 'mobile' | 'text'>('desktop');
  const { data, error } = usePreview(draft);
  const views = [
    { value: 'desktop', label: 'Masaüstü', icon: Monitor },
    { value: 'mobile', label: 'Mobil', icon: Smartphone },
    { value: 'text', label: 'Düz metin', icon: FileCode2 },
  ] as const;
  return (
    <Card className="flex min-h-[32rem] flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <p className="min-w-0 truncate text-[13px]">
          <span className="text-muted-foreground">Konu: </span>
          {data?.subject}
        </p>
        <div className="flex gap-1">
          {views.map(({ value, label, icon: Icon }) => (
            <Button
              key={value}
              size="icon"
              variant="ghost"
              aria-label={label}
              aria-pressed={view === value}
              className={cn(view === value && 'bg-muted')}
              onClick={() => setView(value)}
            >
              <Icon />
            </Button>
          ))}
        </div>
      </div>
      {error && (
        <div className="border-b p-3">
          <Notice tone="warning">
            {errorText(error).replace('Missing variables:', 'Örnek veride eksik değişkenler:')}
          </Notice>
        </div>
      )}
      <div className={cn('flex flex-1 justify-center bg-muted/60 p-3', error && 'opacity-50')}>
        {view === 'text' ? (
          <pre className="w-full overflow-auto rounded-lg bg-card p-4 font-mono text-xs whitespace-pre-wrap">
            {data?.text}
          </pre>
        ) : (
          // Without scripts and in an origin of its own, a template cannot reach the dashboard.
          <iframe
            title="Önizleme"
            sandbox=""
            srcDoc={data?.html ?? ''}
            className={cn(
              'h-full min-h-[28rem] w-full rounded-lg bg-white transition-[max-width]',
              view === 'mobile' && 'max-w-[375px]',
            )}
          />
        )}
      </div>
    </Card>
  );
}

const testSchema = z.object({ from: z.string().min(1, 'Gönderici seç'), to: z.email() });

function TestWindow({
  template,
  locale,
  onClose,
}: {
  template: TemplateDetail;
  locale: string;
  onClose: () => void;
}) {
  const { user } = useOrganization();
  const senders = useOrgOptions<Sender>('/senders');
  const send = useOrgAction<{ id: string }, z.output<typeof testSchema>>({
    path: `/templates/${template.id}/test-email`,
    body: (values) => ({ ...values, locale }),
    success: 'Test e-postası kuyruğa alındı',
    silent: true,
  });
  const form = useForm(testSchema, { from: '', to: user.email });
  return (
    <Form
      form={form}
      submit="Gönder"
      onCancel={onClose}
      onSubmit={async (values) => {
        await send.mutateAsync(values);
        onClose();
      }}
    >
      <Notice>
        Kaydedilmiş son sürüm örnek verilerle gönderilir. Gönderici, şablonun projesine atanmış
        olmalı.
      </Notice>
      <SelectField
        name="from"
        label="Gönderen"
        options={[
          { value: '', label: 'Seç' },
          ...senders
            .filter(({ enabled, domain }) => enabled && domain.verifiedAt)
            .map(({ email }) => ({ value: email, label: email })),
        ]}
      />
      <TextField name="to" label="Alıcı" type="email" />
    </Form>
  );
}

function CopyWindow({ template, onClose }: { template: TemplateDetail; onClose: () => void }) {
  const router = useRouter();
  const copy = useOrgAction<Template, { name: string; key: string }>({
    path: `/templates/${template.id}/duplicate`,
    body: (values) => values,
    success: 'Şablon kopyalandı',
    silent: true,
  });
  const form = useForm(z.object({ name: z.string().trim().min(1).max(100), key: KEY }), {
    name: `${template.name} kopyası`.slice(0, 100),
    key: `${template.key}-2`.slice(0, 64),
  });
  return (
    <Form
      form={form}
      submit="Kopyala"
      onCancel={onClose}
      onSubmit={async (values) => {
        const { id } = await copy.mutateAsync(values);
        onClose();
        router.push(`/templates/${id}`);
      }}
    >
      <TextField name="name" label="Ad" autoFocus />
      <TextField name="key" label="Anahtar" />
    </Form>
  );
}

function SettingsWindow({ template, onClose }: { template: TemplateDetail; onClose: () => void }) {
  const save = useOrgAction<Template, { name: string; key: string; defaultLocale: string }>({
    path: `/templates/${template.id}`,
    method: 'PATCH',
    body: (values) => values,
    success: 'Şablon kaydedildi',
    silent: true,
  });
  const locales = [
    ...new Set([...template.versions.map(({ locale }) => locale), template.defaultLocale]),
  ];
  const form = useForm(
    z.object({ name: z.string().trim().min(1).max(100), key: KEY, defaultLocale: z.string() }),
    { name: template.name, key: template.key, defaultLocale: template.defaultLocale },
  );
  return (
    <Form
      form={form}
      submit="Kaydet"
      onCancel={onClose}
      onSubmit={async (values) => {
        await save.mutateAsync(values);
        onClose();
      }}
    >
      <TextField name="name" label="Ad" autoFocus />
      <TextField
        name="key"
        label="Anahtar"
        help="Değiştirirsen eski anahtarı kullanan uygulamalar bu şablonu bulamaz."
      />
      <SelectField
        name="defaultLocale"
        label="Varsayılan dil"
        help="İstenen dilde sürüm yoksa bu kullanılır."
        options={locales.map((value) => ({ value, label: value }))}
      />
    </Form>
  );
}

export function TemplatePage({ id }: { id: string }) {
  const query = useOrgQuery<TemplateDetail>(`/templates/${id}`);
  if (query.data) return <Editor template={query.data} />;
  if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return <Skeleton className="h-[36rem]" />;
}

function Editor({ template }: { template: TemplateDetail }) {
  const { can } = useOrganization();
  const canManage = can('templates:manage');
  const router = useRouter();
  const [added, setAdded] = useState<string[]>([]);
  const [locale, setLocale] = useState(
    template.versions.find((version) => version.locale === template.defaultLocale)?.locale ??
      template.versions[0]?.locale ??
      template.defaultLocale,
  );
  const [edits, setEdits] = useState<Record<string, Draft>>({});
  const [open, setOpen] = useState<'test' | 'copy' | 'settings' | null>(null);
  const [newLocale, setNewLocale] = useState('');

  const locales = [
    ...new Set([...template.versions.map((version) => version.locale), ...added, locale]),
  ];
  const versions = template.versions
    .filter((version) => version.locale === locale)
    .sort((a, b) => b.version - a.version);
  const [newest] = versions;
  const draft = edits[locale] ?? toDraft(newest);
  const isChanged = locale in edits;
  const change = (values: Partial<Draft>) =>
    setEdits((current) => ({ ...current, [locale]: { ...draft, ...values } }));
  const forget = () =>
    setEdits((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => key !== locale)),
    );

  const path = `/templates/${template.id}`;
  const save = useOrgAction<Template>({
    path: `${path}/drafts/${locale}`,
    method: 'PUT',
    body: () => ({
      subject: draft.subject,
      html: draft.html,
      ...(draft.text && { text: draft.text }),
      sampleData: parseSample(draft.sample),
    }),
  });
  const publish = useOrgAction<Template>({
    path: `${path}/drafts/${locale}/publish`,
    success: 'Sürüm yayınlandı',
  });
  const discard = useOrgAction<Template>({
    path: `${path}/drafts/${locale}`,
    method: 'DELETE',
    success: 'Taslak silindi',
  });
  const remove = useOrgAction({ path, method: 'DELETE', success: 'Şablon silindi' });

  const isValid = draft.subject !== '' && draft.html !== '' && parseSample(draft.sample) !== null;
  const store = async () => {
    await save.mutateAsync();
    forget();
  };
  const isBusy = save.isPending || publish.isPending;

  // Closing the tab would lose what was typed.
  const hasEdits = Object.keys(edits).length > 0;
  useEffect(() => {
    if (!hasEdits) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasEdits]);

  return (
    <>
      <Link
        href="/templates"
        className="mb-3 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" />
        Şablonlar
      </Link>
      <PageHeader title={template.name} description={`${template.project.name} · ${template.key}`}>
        {canManage && (
          <>
            <Button onClick={() => setOpen('settings')}>Ayarlar</Button>
            <Button onClick={() => setOpen('copy')}>
              <Copy />
              Kopyala
            </Button>
            <Button disabled={!newest} onClick={() => setOpen('test')}>
              Test gönder
            </Button>
            <Button
              disabled={!isChanged || !isValid || isBusy}
              isLoading={save.isPending && !publish.isPending}
              onClick={() =>
                void store().then(
                  () => toast.success('Taslak kaydedildi'),
                  () => {},
                )
              }
            >
              Taslağı kaydet
            </Button>
            <Button
              variant="primary"
              disabled={isBusy || (isChanged ? !isValid : newest?.status !== 'draft')}
              isLoading={publish.isPending}
              onClick={() =>
                void (async () => {
                  if (isChanged) await store();
                  await publish.mutateAsync();
                })().catch(() => {})
              }
            >
              Yayınla
            </Button>
          </>
        )}
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {locales.map((item) => (
          <Button
            key={item}
            size="sm"
            aria-pressed={item === locale}
            className={cn(item === locale && 'border-primary')}
            onClick={() => setLocale(item)}
          >
            {item}
            {item in edits && (
              <span className="size-1.5 rounded-full bg-warning" title="Kaydedilmedi" />
            )}
          </Button>
        ))}
        {canManage && (
          <form
            className="flex gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!LOCALE.test(newLocale)) {
                toast.error('Dil kodu "en" veya "en-GB" biçiminde olmalı');
                return;
              }
              if (!locales.includes(newLocale)) {
                setAdded([...added, newLocale]);
                // The other language is the best start for a translation.
                setEdits((current) => ({ ...current, [newLocale]: draft }));
              }
              setLocale(newLocale);
              setNewLocale('');
            }}
          >
            <Input
              className="h-8 w-20"
              aria-label="Yeni dil kodu"
              placeholder="Dil ekle"
              value={newLocale}
              onChange={(event) => setNewLocale(event.target.value.trim())}
            />
            <Button type="submit" size="icon" aria-label="Dil ekle" disabled={!newLocale}>
              <Plus />
            </Button>
          </form>
        )}
        <span className="ml-auto text-[13px] text-muted-foreground">
          {isChanged
            ? 'Kaydedilmemiş değişiklik var'
            : newest
              ? `Sürüm ${newest.version} · ${newest.status === 'draft' ? 'taslak' : `${formatDate(newest.publishedAt)} yayınlandı`}`
              : 'Henüz içerik yok'}
        </span>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="space-y-4 p-4">
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium">Konu</span>
            <Input
              value={draft.subject}
              maxLength={998}
              readOnly={!canManage}
              onChange={(event) => change({ subject: event.target.value })}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium">HTML</span>
            <Textarea
              value={draft.html}
              rows={18}
              spellCheck={false}
              readOnly={!canManage}
              className="font-mono text-xs leading-relaxed"
              onChange={(event) => change({ html: event.target.value })}
            />
            <span className="mt-1.5 block text-xs text-muted-foreground">
              Değişkenler <code>{'{{ad}}'}</code> biçiminde yazılır ve HTML içinde güvenli hale
              getirilir.
            </span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium">Düz metin</span>
            <Textarea
              value={draft.text}
              rows={4}
              spellCheck={false}
              readOnly={!canManage}
              placeholder="Boş bırakırsan HTML'den üretilir"
              className="font-mono text-xs"
              onChange={(event) => change({ text: event.target.value })}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium">Örnek veri (JSON)</span>
            <Textarea
              value={draft.sample}
              rows={6}
              spellCheck={false}
              readOnly={!canManage}
              aria-invalid={parseSample(draft.sample) === null}
              className="font-mono text-xs"
              onChange={(event) => change({ sample: event.target.value })}
            />
            {parseSample(draft.sample) === null && (
              <span className="mt-1.5 block text-xs text-critical">
                Geçerli bir JSON nesnesi değil.
              </span>
            )}
          </label>
        </Card>
        <Preview draft={draft} />
      </div>

      {canManage && (
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {isChanged && <Button onClick={forget}>Değişiklikleri geri al</Button>}
          {!isChanged && newest?.status === 'draft' && (
            <ConfirmButton
              mutation={discard}
              confirm={{
                title: 'Taslak silinsin mi?',
                text: `${locale} dilindeki yayınlanmamış değişiklikler kaybolur. Yayındaki sürüm kalır.`,
                action: 'Taslağı sil',
              }}
            >
              Taslağı sil
            </ConfirmButton>
          )}
          <ConfirmButton
            mutation={{
              isPending: remove.isPending,
              mutate: (input, options) =>
                remove.mutate(input, { ...options, onSuccess: () => router.push('/templates') }),
            }}
            confirm={{
              title: `${template.name} silinsin mi?`,
              text: 'Bütün dilleri ve sürümleri silinir. Bu şablonu kullanan uygulamalar gönderemez.',
              action: 'Sil',
            }}
          >
            <Trash2 />
            Şablonu sil
          </ConfirmButton>
        </div>
      )}

      <Dialog open={open === 'test'} onOpenChange={() => setOpen(null)} title="Test e-postası">
        <TestWindow template={template} locale={locale} onClose={() => setOpen(null)} />
      </Dialog>
      <Dialog open={open === 'copy'} onOpenChange={() => setOpen(null)} title="Şablonu kopyala">
        <CopyWindow template={template} onClose={() => setOpen(null)} />
      </Dialog>
      <Dialog open={open === 'settings'} onOpenChange={() => setOpen(null)} title="Şablon ayarları">
        <SettingsWindow template={template} onClose={() => setOpen(null)} />
      </Dialog>
    </>
  );
}
