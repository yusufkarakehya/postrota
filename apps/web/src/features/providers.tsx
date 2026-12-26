'use client';

import type {
  NewProviderSecret,
  Provider,
  ProviderCheck,
  ProviderTestResult,
  ProviderTypeInfo,
  RemoteQuotaResult,
  Sender,
} from '@postrota/api/contract';
import { MoreHorizontal, Plus, Server } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { Meter } from '@/components/charts';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Notice,
  PageHeader,
  Skeleton,
} from '@/components/ui/basic';
import { CopyValue } from '@/components/ui/copy';
import {
  Form,
  optionalNumber,
  SelectField,
  SwitchField,
  TextareaField,
  TextField,
  toText,
  useForm,
} from '@/components/ui/form';
import { ConfirmDialog, Dialog, Menu, MenuItem, MenuSeparator } from '@/components/ui/overlay';
import { formatNumber, formatRelative } from '@/lib/format';
import { ERROR_CATEGORY, PERIOD, PROVIDER_TYPE } from '@/lib/labels';
import { useOrgAction, useOrgOptions, useOrgQuery } from '@/lib/queries';
import { useOrganization } from '@/lib/session';
import { useAuthOptions } from './auth';

type Properties = NonNullable<ProviderTypeInfo['config']['properties']>;

const FIELD: Record<string, { label: string; help?: string }> = {
  host: { label: 'Sunucu' },
  port: { label: 'Port', help: 'TLS için genelde 465, STARTTLS için 587' },
  security: { label: 'Bağlantı güvenliği' },
  bounceAddress: {
    label: 'Geri dönüş adresi',
    help: 'İsteğe bağlı. Ulaşmayan e-postalar bu adrese geri gelir. Boşsa gönderen adresine gelir.',
  },
  imapHost: {
    label: 'IMAP sunucusu',
    help: 'İsteğe bağlı. Geri dönen e-postalar bu posta kutusundan okunur. Kutuda hiçbir şey değişmez.',
  },
  imapPort: { label: 'IMAP portu' },
  imapSecurity: { label: 'IMAP bağlantı güvenliği' },
  imapFolder: { label: 'IMAP klasörü' },
  imapUsername: { label: 'IMAP kullanıcı adı', help: 'SMTP ile aynıysa boş bırak' },
  imapPassword: { label: 'IMAP şifresi', help: 'SMTP ile aynıysa boş bırak' },
  username: { label: 'Kullanıcı adı' },
  password: { label: 'Şifre' },
  region: { label: 'Bölge' },
  compartmentId: { label: 'Compartment OCID' },
  tenancyId: { label: 'Tenancy OCID' },
  userId: { label: 'Kullanıcı OCID' },
  fingerprint: { label: 'Anahtar parmak izi' },
  privateKey: { label: 'Özel anahtar (PEM)' },
  apiKey: { label: 'API anahtarı' },
  secretKey: { label: 'Gizli anahtar' },
  stream: { label: 'Gönderim türü' },
  accessKeyId: { label: 'Access key ID' },
  secretAccessKey: { label: 'Secret access key' },
  configurationSet: {
    label: 'Configuration set',
    help: 'İsteğe bağlı. Teslim bildirimleri için gerekir.',
  },
  url: { label: 'Sunucu adresi', help: 'Örnek: https://postal.example.com' },
};
const PUBLIC_FIELDS = new Set([
  'username',
  'imapUsername',
  'tenancyId',
  'userId',
  'fingerprint',
  'accessKeyId',
]);
const OPTION: Record<string, string> = {
  tls: 'TLS',
  starttls: 'STARTTLS',
  none: 'Şifresiz (yalnızca yerel ağ)',
  transactional: 'İşlemsel',
  bulk: 'Toplu',
  global: 'Genel',
  us: 'ABD',
  eu: 'AB',
  au: 'Avustralya',
};

/** The fields come from the API, so a new provider type needs no new form. */
function SchemaFields({ group, properties }: { group: string; properties: Properties }) {
  return Object.entries(properties).map(([key, schema]) => {
    const { label, help } = FIELD[key] ?? { label: key };
    const field = { name: `${group}.${key}`, label, ...(help && { help }) };
    if (schema.enum) {
      const options = schema.enum.map((value) => ({ value, label: OPTION[value] ?? value }));
      return <SelectField key={key} {...field} options={options} />;
    }
    if (key === 'privateKey') {
      return (
        <TextareaField
          key={key}
          {...field}
          rows={5}
          spellCheck={false}
          className="font-mono text-xs"
        />
      );
    }
    const isSecret = group === 'credentials' && !PUBLIC_FIELDS.has(key);
    return (
      <TextField
        key={key}
        {...field}
        spellCheck={false}
        autoComplete={isSecret ? 'new-password' : 'off'}
        type={isSecret ? 'password' : 'text'}
        {...(schema.type === 'integer' && { inputMode: 'numeric' as const })}
      />
    );
  });
}

type Values = Record<string, string>;
const initial = (properties: Properties, current: Record<string, unknown> = {}): Values =>
  Object.fromEntries(
    Object.entries(properties).map(([key, { enum: options, default: fallback }]) => {
      const value = current[key] ?? fallback ?? options?.[0];
      return [key, typeof value === 'string' || typeof value === 'number' ? String(value) : ''];
    }),
  );
/** Leaves out what was not filled in, so the API can say that it is missing. */
const toSettings = (properties: Properties, values: Values = {}) =>
  Object.fromEntries(
    Object.entries(values)
      .map(([key, value]) => [key, value.trim()] as const)
      .filter(([, value]) => value !== '')
      .map(([key, value]) => [key, properties[key]?.type === 'integer' ? Number(value) : value]),
  );

const settingsSchema = z.object({
  name: z.string().trim().min(1).max(100),
  priority: z.string().trim().transform(Number).pipe(z.int().min(0).max(10_000)),
  weight: z.string().trim().transform(Number).pipe(z.int().min(1).max(1000)),
  enabled: z.boolean(),
  config: z.record(z.string(), z.string()),
  credentials: z.record(z.string(), z.string()),
});

function ProviderForm({
  info,
  provider,
  onDone,
}: {
  info: ProviderTypeInfo;
  provider?: Provider;
  onDone: () => void;
}) {
  const config = info.config.properties ?? {};
  const credentials = info.credentials.properties ?? {};
  const save = useOrgAction<Provider, z.output<typeof settingsSchema>>({
    path: provider ? `/providers/${provider.id}` : '/providers',
    method: provider ? 'PATCH' : 'POST',
    body: ({ config: settings, credentials: secrets, ...values }) => {
      const given = toSettings(credentials, secrets);
      return {
        ...values,
        config: toSettings(config, settings),
        ...(provider
          ? Object.keys(given).length > 0 && { credentials: given }
          : { type: info.type, credentials: given }),
      };
    },
    success: provider ? 'Sağlayıcı kaydedildi' : 'Sağlayıcı eklendi',
    silent: true,
  });
  const form = useForm(settingsSchema, {
    name: provider?.name ?? PROVIDER_TYPE[info.type],
    priority: String(provider?.priority ?? 100),
    weight: String(provider?.weight ?? 1),
    enabled: provider?.enabled ?? true,
    config: initial(config, provider?.config as Record<string, unknown>),
    credentials: initial(credentials),
  });
  return (
    <Form
      form={form}
      submit={provider ? 'Kaydet' : 'Ekle'}
      onCancel={onDone}
      onSubmit={async (values) => {
        await save.mutateAsync(values);
        onDone();
      }}
    >
      <TextField name="name" label="Ad" />
      <SchemaFields group="config" properties={config} />
      {Object.keys(credentials).length > 0 && provider && (
        <Notice>
          Kimlik bilgileri şifreli saklanır ve gösterilmez. Değiştirmeyeceksen boş bırak,
          değiştireceksen hepsini yaz.
        </Notice>
      )}
      <SchemaFields group="credentials" properties={credentials} />
      <div className="grid grid-cols-2 gap-4">
        <TextField
          name="priority"
          label="Öncelik"
          inputMode="numeric"
          help="Küçük olan önce denenir"
        />
        <TextField
          name="weight"
          label="Ağırlık"
          inputMode="numeric"
          help="Ağırlıklı dağıtımdaki pay"
        />
      </div>
      <SwitchField name="enabled" label="Gönderimde kullan" />
    </Form>
  );
}

function AddProvider({ types, onDone }: { types: ProviderTypeInfo[]; onDone: () => void }) {
  const [info, setInfo] = useState<ProviderTypeInfo>();
  if (info) return <ProviderForm info={info} onDone={onDone} />;
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {types.map((type) => (
        <li key={type.type}>
          <button
            type="button"
            onClick={() => setInfo(type)}
            className="w-full rounded-lg border px-4 py-3 text-left outline-none hover:border-primary hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="block font-medium">{PROVIDER_TYPE[type.type]}</span>
            <span className="text-xs text-muted-foreground">
              {type.capabilities.api === 'smtp' ? 'SMTP' : 'HTTPS API'}
              {type.webhookSecret
                ? ' · teslim bildirimi var'
                : type.type === 'generic_smtp'
                  ? ' · geri dönenler IMAP ile'
                  : ' · teslim bildirimi yok'}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const limit = optionalNumber(z.int().min(0).max(1_000_000_000));
const money = optionalNumber(z.number().min(0).multipleOf(0.0001));
const quotaSchema = z.object({
  ratePerSecond: optionalNumber(z.int().min(1).max(1000)),
  hourlyLimit: limit,
  dailyLimit: limit,
  monthlyLimit: limit,
  freeDailyLimit: limit,
  freeMonthlyLimit: limit,
  costPerThousand: money,
  monthlySpendLimit: money,
  resetTimezone: z.string().trim().min(1),
  monthlyResetDay: z.string().transform(Number).pipe(z.int().min(1).max(28)),
  refundOnFailure: z.boolean(),
});

function QuotaForm({ provider, onDone }: { provider: Provider; onDone: () => void }) {
  const { quota } = provider;
  const save = useOrgAction<Provider, z.output<typeof quotaSchema>>({
    path: `/providers/${provider.id}/quota`,
    method: 'PUT',
    body: (values) => values,
    success: 'Kota kaydedildi',
    silent: true,
  });
  const form = useForm(quotaSchema, {
    ratePerSecond: toText(quota?.ratePerSecond),
    hourlyLimit: toText(quota?.hourlyLimit),
    dailyLimit: toText(quota?.dailyLimit),
    monthlyLimit: toText(quota?.monthlyLimit),
    freeDailyLimit: toText(quota?.freeDailyLimit),
    freeMonthlyLimit: toText(quota?.freeMonthlyLimit),
    costPerThousand: toText(quota?.costPerThousand),
    monthlySpendLimit: toText(quota?.monthlySpendLimit),
    resetTimezone: quota?.resetTimezone ?? 'UTC',
    monthlyResetDay: String(quota?.monthlyResetDay ?? 1),
    refundOnFailure: quota?.refundOnFailure ?? false,
  });
  const number = { inputMode: 'decimal' as const, placeholder: 'Sınırsız' };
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
      <Notice>
        Limitleri sağlayıcının kendi panelinden veya sözleşmenden al. Postrota sayıları tahmin
        etmez. Sayılar alıcı sayısıdır.
      </Notice>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField name="hourlyLimit" label="Saatlik" {...number} />
        <TextField name="dailyLimit" label="Günlük" {...number} />
        <TextField name="monthlyLimit" label="Aylık" {...number} />
        <TextField name="freeDailyLimit" label="Ücretsiz günlük" {...number} placeholder="Yok" />
        <TextField name="freeMonthlyLimit" label="Ücretsiz aylık" {...number} placeholder="Yok" />
        <TextField name="ratePerSecond" label="Saniyede istek" {...number} />
        <TextField
          name="costPerThousand"
          label="1000 e-posta ücreti"
          {...number}
          placeholder="Yok"
        />
        <TextField name="monthlySpendLimit" label="Aylık harcama sınırı" {...number} />
        <TextField name="monthlyResetDay" label="Ayın yenilenme günü" inputMode="numeric" />
      </div>
      <TextField
        name="resetTimezone"
        label="Kotanın yenilendiği saat dilimi"
        help="Örnek: UTC, Europe/Istanbul"
      />
      <SwitchField
        name="refundOnFailure"
        label="Reddedilen istekleri kotadan düşme"
        help="Yalnızca sağlayıcı başarısız istekleri saymıyorsa aç."
      />
    </Form>
  );
}

function UsageForm({ provider, onDone }: { provider: Provider; onDone: () => void }) {
  const schema = z.object({
    period: z.enum(['hour', 'day', 'month']),
    used: z.string().trim().min(1).transform(Number).pipe(z.int().min(0)),
  });
  const save = useOrgAction<Provider, z.output<typeof schema>>({
    path: `/providers/${provider.id}/usage`,
    body: (values) => values,
    success: 'Kullanım düzeltildi',
    silent: true,
  });
  const form = useForm(schema, { period: 'month', used: '' });
  return (
    <Form
      form={form}
      submit="Düzelt"
      onCancel={onDone}
      onSubmit={async (values) => {
        await save.mutateAsync(values);
        onDone();
      }}
    >
      <Notice>
        Aynı hesabı başka bir uygulama da kullanıyorsa sayılar ayrışır. Sağlayıcının panelinde
        gördüğün sayıyı yaz.
      </Notice>
      <SelectField
        name="period"
        label="Dönem"
        options={Object.entries(PERIOD).map(([value, label]) => ({ value, label }))}
      />
      <TextField name="used" label="Kullanılan" inputMode="numeric" autoFocus />
    </Form>
  );
}

const testSchema = z.object({ senderId: z.string().min(1, 'Gönderici seç'), to: z.email() });

function TestForm({ provider, onDone }: { provider: Provider; onDone: () => void }) {
  const { user } = useOrganization();
  const senders = useOrgOptions<Sender>('/senders');
  const [result, setResult] = useState<ProviderTestResult>();
  const send = useOrgAction<ProviderTestResult, z.output<typeof testSchema>>({
    path: `/providers/${provider.id}/test-email`,
    body: (values) => values,
    silent: true,
  });
  const form = useForm(testSchema, { senderId: '', to: user.email });
  return (
    <Form
      form={form}
      submit="Gönder"
      onCancel={onDone}
      onSubmit={async (values) => setResult(await send.mutateAsync(values))}
    >
      <SelectField
        name="senderId"
        label="Gönderen"
        options={[
          { value: '', label: 'Seç' },
          ...senders
            .filter(({ enabled, domain }) => enabled && domain.verifiedAt)
            .map(({ id, email }) => ({ value: id, label: email })),
        ]}
      />
      <TextField name="to" label="Alıcı" type="email" />
      {result && (
        <Notice tone={result.status === 'accepted' ? 'good' : 'critical'}>
          {result.status === 'accepted'
            ? 'Sağlayıcı e-postayı kabul etti. Gelen kutunu kontrol et.'
            : `${ERROR_CATEGORY[result.error.category]}: ${result.error.message}`}
        </Notice>
      )}
    </Form>
  );
}

function WebhookForm({ provider, onDone }: { provider: Provider; onDone: () => void }) {
  const webhook = provider.webhook!;
  const { data: options } = useAuthOptions();
  const [secret, setSecret] = useState<string | null>(null);
  const isGenerated = webhook.secret === 'generated';
  const isOracle = provider.type === 'oracle';
  const address = `${options?.apiUrl ?? ''}${webhook.path}`;
  const save = useOrgAction<NewProviderSecret, { secret: string }>({
    path: `/providers/${provider.id}/webhook-secret`,
    body: (values) => (isGenerated ? {} : values),
    ...(!isGenerated && { success: 'Webhook sırrı kaydedildi' }),
    silent: true,
  });
  const form = useForm(
    z.object({ secret: isGenerated ? z.string() : z.string().trim().min(8).max(5000) }),
    { secret: '' },
  );
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        Teslim, geri dönüş ve şikâyet bilgileri bu adrese gelir.{' '}
        {isOracle
          ? 'Oracle panelinde alan adının "Outbound Relayed" logunu aç ve Connector Hub ile bir Notifications konusuna aktar.'
          : 'Adresi sağlayıcının paneline ekle.'}
      </p>
      {!isOracle && <CopyValue value={address} />}
      {secret ? (
        <>
          <Notice tone="warning">
            {isOracle ? (
              <>
                Bu adres sırrı da içerir ve bir daha gösterilmez. Oracle Notifications konusunda{' '}
                <code>HTTPS (Custom URL)</code> aboneliğinin adresi olarak yaz.
              </>
            ) : (
              <>
                Bu sır bir daha gösterilmez. Sağlayıcının panelinde{' '}
                <code>Authorization: Bearer</code> değeri olarak ya da temel kimlik doğrulamanın
                şifresi olarak yaz.
              </>
            )}
          </Notice>
          <CopyValue value={isOracle ? address.replace('://', `://postrota:${secret}@`) : secret} />
          <div className="flex justify-end">
            <Button variant="primary" onClick={onDone}>
              Kaydettim
            </Button>
          </div>
        </>
      ) : (
        <Form
          form={form}
          submit={isGenerated ? 'Sır oluştur' : 'Kaydet'}
          onCancel={onDone}
          onSubmit={async (values) => {
            const result = await save.mutateAsync(values);
            if (result.secret) setSecret(result.secret);
            else onDone();
          }}
        >
          {webhook.isConfigured && (
            <Notice>Bu webhook zaten ayarlı. Devam edersen eski sır hemen geçersiz olur.</Notice>
          )}
          {!isGenerated && (
            <TextareaField
              name="secret"
              label={
                provider.type === 'amazon_ses'
                  ? 'SNS konusunun ARN değeri'
                  : ['postal', 'sendgrid'].includes(provider.type)
                    ? 'Doğrulama için açık anahtar'
                    : 'Sağlayıcının verdiği imza sırrı'
              }
              rows={3}
              spellCheck={false}
              className="font-mono text-xs"
            />
          )}
        </Form>
      )}
    </div>
  );
}

type Window = 'edit' | 'quota' | 'usage' | 'test' | 'webhook';
const WINDOW_TITLE: Record<Window, string> = {
  edit: 'Ayarlar',
  quota: 'Kota ve ücret',
  usage: 'Kullanımı düzelt',
  test: 'Test e-postası',
  webhook: 'Teslim bildirimleri',
};

function ProviderState({ provider }: { provider: Provider }) {
  if (!provider.enabled) return <Badge>Kapalı</Badge>;
  switch (provider.health?.circuitState) {
    case 'open':
      return <Badge tone="critical">Geçici devre dışı</Badge>;
    case 'half_open':
      return <Badge tone="warning">Deneniyor</Badge>;
    default:
      return provider.health?.lastSuccessAt ? (
        <Badge tone="good">Çalışıyor</Badge>
      ) : (
        <Badge>Henüz kullanılmadı</Badge>
      );
  }
}

/** How this provider tells what happened to an email. */
function reportState({ type, webhook, mailbox }: Provider): string {
  if (mailbox) {
    if (mailbox.lastError) return 'Posta kutusu okunamadı';
    return mailbox.checkedAt ? 'Yalnızca geri dönenler' : 'Henüz okunmadı';
  }
  if (webhook) return webhook.isConfigured ? 'Açık' : 'Ayarlanmadı';
  return type === 'generic_smtp' ? 'Posta kutusu ayarlanmadı' : 'Desteklenmiyor';
}

function ProviderCard({
  provider,
  info,
}: {
  provider: Provider;
  info: ProviderTypeInfo | undefined;
}) {
  const { can } = useOrganization();
  const [open, setOpen] = useState<Window | 'delete' | null>(null);
  const path = `/providers/${provider.id}`;
  const report = (error: { category: string; message: string }) =>
    toast.error(`${ERROR_CATEGORY[error.category] ?? 'Hata'}: ${error.message}`);
  const verify = useOrgAction<ProviderCheck>({ path: `${path}/verify` });
  const remote = useOrgAction<RemoteQuotaResult>({ path: `${path}/remote-quota` });
  const reset = useOrgAction({
    path: `${path}/reset-circuit`,
    success: 'Sağlayıcı yeniden açıldı',
  });
  const remove = useOrgAction({ path, method: 'DELETE', success: 'Sağlayıcı silindi' });
  const { health, usage } = provider;
  const isPaused = health && health.circuitState !== 'closed';
  const done = () => setOpen(null);
  const meters = usage.filter(({ limit: total, freeLimit }) => total !== null || freeLimit);

  const windows: Record<Window, ReactNode> = {
    edit: info && <ProviderForm info={info} provider={provider} onDone={done} />,
    quota: <QuotaForm provider={provider} onDone={done} />,
    usage: <UsageForm provider={provider} onDone={done} />,
    test: <TestForm provider={provider} onDone={done} />,
    webhook: provider.webhook && <WebhookForm provider={provider} onDone={done} />,
  };
  return (
    <Card className="flex flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate font-semibold">{provider.name}</h2>
          <p className="text-[13px] text-muted-foreground">{PROVIDER_TYPE[provider.type]}</p>
        </div>
        <div className="flex items-center gap-1">
          <ProviderState provider={provider} />
          {can('providers:manage') && (
            <Menu
              trigger={
                <Button variant="ghost" size="icon" aria-label={`${provider.name} işlemleri`}>
                  <MoreHorizontal />
                </Button>
              }
            >
              <MenuItem
                onSelect={() =>
                  verify.mutate(undefined, {
                    onSuccess: (result) => {
                      if (result.status === 'failed') report(result.error);
                      else if (result.status === 'ok') toast.success('Bağlantı çalışıyor');
                      else toast.info('Bu sağlayıcı bağlantı denemesini desteklemiyor');
                    },
                  })
                }
              >
                Bağlantıyı dene
              </MenuItem>
              <MenuItem onSelect={() => setOpen('test')}>Test e-postası gönder</MenuItem>
              <MenuItem
                onSelect={() =>
                  remote.mutate(undefined, {
                    onSuccess: (result) => {
                      if (result.status === 'failed') return report(result.error);
                      if (!result.quota) {
                        return toast.info('Bu sağlayıcı kalan kotayı bildirmiyor');
                      }
                      const { limit: total, remaining } = result.quota;
                      toast.success(
                        `Sağlayıcıya göre kalan: ${formatNumber(remaining)}${total === null ? '' : ` / ${formatNumber(total)}`}`,
                      );
                    },
                  })
                }
              >
                Kalan kotayı sor
              </MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => setOpen('edit')}>Ayarlar</MenuItem>
              <MenuItem onSelect={() => setOpen('quota')}>Kota ve ücret</MenuItem>
              <MenuItem onSelect={() => setOpen('usage')}>Kullanımı düzelt</MenuItem>
              {provider.webhook && (
                <MenuItem onSelect={() => setOpen('webhook')}>Teslim bildirimleri</MenuItem>
              )}
              <MenuSeparator />
              <MenuItem danger onSelect={() => setOpen('delete')}>
                Sil
              </MenuItem>
            </Menu>
          )}
        </div>
      </div>

      <div className="my-4 flex-1 space-y-3">
        {provider.mailbox?.lastError && (
          <Notice tone="warning">
            Geri dönen e-postalar okunamadı: {provider.mailbox.lastError}
          </Notice>
        )}
        {isPaused && (
          <Notice tone="critical">
            {health.lastErrorMessage ?? 'Art arda hata verdi.'}
            {health.openedUntil && ` ${formatRelative(health.openedUntil)} yeniden denenecek.`}
            {can('providers:manage') && (
              <Button
                size="sm"
                className="mt-2 flex"
                isLoading={reset.isPending}
                onClick={() => reset.mutate()}
              >
                Şimdi yeniden aç
              </Button>
            )}
          </Notice>
        )}
        {meters.map(({ period, used, limit: total, freeLimit }) => (
          <Meter
            key={period}
            label={`${PERIOD[period]}${freeLimit ? ' (ücretsiz)' : ''}`}
            used={used}
            limit={freeLimit || total}
          />
        ))}
        {meters.length === 0 && (
          <p className="text-[13px] text-muted-foreground">
            Kota tanımlı değil. Bu ay{' '}
            {formatNumber(usage.find(({ period }) => period === 'month')?.used)} alıcıya gönderildi.
          </p>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-3 border-t pt-4 text-xs">
        <div>
          <dt className="text-muted-foreground">Öncelik / ağırlık</dt>
          <dd className="mt-0.5">
            {provider.priority} / {provider.weight}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Son başarı</dt>
          <dd className="mt-0.5">{formatRelative(health?.lastSuccessAt)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Teslim bildirimi</dt>
          <dd className="mt-0.5">
            <span title={provider.mailbox?.lastError ?? undefined}>{reportState(provider)}</span>
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Son hata</dt>
          <dd className="mt-0.5 truncate" title={health?.lastErrorMessage ?? undefined}>
            {formatRelative(health?.lastErrorAt)}
          </dd>
        </div>
      </dl>

      {(Object.keys(WINDOW_TITLE) as Window[]).map((name) => (
        <Dialog
          key={name}
          open={open === name}
          onOpenChange={done}
          title={`${provider.name} · ${WINDOW_TITLE[name]}`}
        >
          {windows[name]}
        </Dialog>
      ))}
      <ConfirmDialog
        open={open === 'delete'}
        onOpenChange={done}
        title={`${provider.name} silinsin mi?`}
        text="Kimlik bilgileri kalıcı olarak silinir ve bu sağlayıcı projelerden çıkar. Eski e-posta kayıtları kalır."
        action="Sil"
        isPending={remove.isPending}
        onConfirm={() => remove.mutate(undefined, { onSettled: done })}
      />
    </Card>
  );
}

export function ProvidersPage() {
  const { can } = useOrganization();
  const [isOpen, setOpen] = useState(false);
  const query = useOrgQuery<{ data: Provider[] }>(
    '/providers',
    { limit: 100 },
    { refetchInterval: 30_000 },
  );
  const types = useOrgQuery<{ data: ProviderTypeInfo[] }>('/providers/types').data?.data ?? [];
  const add = can('providers:manage') && (
    <Button variant="primary" onClick={() => setOpen(true)}>
      <Plus />
      Sağlayıcı ekle
    </Button>
  );
  const providers = query.data?.data;
  return (
    <>
      <PageHeader title="Sağlayıcılar" description="E-postaları gerçekten gönderen servisler.">
        {add}
      </PageHeader>
      {providers ? (
        providers.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                info={types.find(({ type }) => type === provider.type)}
              />
            ))}
          </div>
        ) : (
          <Card>
            <EmptyState
              icon={Server}
              title="Henüz sağlayıcı yok"
              text="Hesabın olan bir e-posta servisini veya SMTP sunucusunu bağla."
            >
              {add}
            </EmptyState>
          </Card>
        )
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-64" />
          ))}
        </div>
      )}
      <Dialog open={isOpen} onOpenChange={setOpen} title="Sağlayıcı ekle">
        <AddProvider types={types} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}
