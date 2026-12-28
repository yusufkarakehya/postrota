'use client';

import { type RoleKey } from '@postrota/shared';
import type {
  AuditLog,
  Invitation,
  Member,
  NewInvitation,
  Project,
  ProjectDetail,
  Sender,
  SystemEmail,
} from '@postrota/api/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Mail, Plus, Trash2, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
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
  Select,
  Skeleton,
} from '@/components/ui/basic';
import { CopyValue } from '@/components/ui/copy';
import { DataTable, RowActions, type Columns } from '@/components/ui/data-table';
import { Form, password, SelectField, TextField, useForm } from '@/components/ui/form';
import { ConfirmButton, Dialog, Tooltip } from '@/components/ui/overlay';
import { call, errorText } from '@/lib/api';
import { formatDate, formatPrecise, formatRelative, timezone } from '@/lib/format';
import { actionText, ROLE } from '@/lib/labels';
import { useOrgAction, useOrgList, useOrgOptions, useOrgQuery } from '@/lib/queries';
import { useOrganization, useSession } from '@/lib/session';

const roleText = (role: string) => ROLE[role as RoleKey]?.text ?? role;
/** Only an owner may make or change owners. The API checks the same. */
const useRoleOptions = () => {
  const { user, organization } = useOrganization();
  const isOwner = user.isSuperAdmin || organization.role === 'owner';
  return (Object.keys(ROLE) as RoleKey[]).filter((role) => role !== 'owner' || isOwner);
};

function MemberActions({ member }: { member: Member }) {
  const roles = useRoleOptions();
  const { user } = useOrganization();
  const path = `/members/${member.id}`;
  const change = useOrgAction<void, string>({
    path,
    method: 'PATCH',
    body: (role) => ({ role }),
    success: 'Rol değiştirildi',
  });
  const remove = useOrgAction({ path, method: 'DELETE', success: 'Kullanıcı çıkarıldı' });
  if (member.role === 'owner' && !roles.includes('owner')) return roleText(member.role);
  return (
    <RowActions>
      <Select
        aria-label={`${member.user.name} rolü`}
        className="w-36"
        disabled={change.isPending}
        value={change.isPending ? change.variables : member.role}
        onChange={(event) => change.mutate(event.target.value)}
      >
        {roles.map((role) => (
          <option key={role} value={role}>
            {ROLE[role].text}
          </option>
        ))}
      </Select>
      {member.user.id !== user.id && (
        <ConfirmButton
          size="icon"
          variant="ghost"
          aria-label={`${member.user.name} çıkar`}
          mutation={remove}
          confirm={{
            title: `${member.user.name} çıkarılsın mı?`,
            text: 'Bu kuruluşa erişimi hemen kesilir.',
            action: 'Çıkar',
          }}
        >
          <Trash2 />
        </ConfirmButton>
      )}
    </RowActions>
  );
}

function RevokeInvitation({ invitation }: { invitation: Invitation }) {
  const revoke = useOrgAction({
    path: `/invitations/${invitation.id}`,
    method: 'DELETE',
    success: 'Davet iptal edildi',
  });
  return (
    <RowActions>
      <Button
        size="sm"
        variant="ghost"
        isLoading={revoke.isPending}
        onClick={() => revoke.mutate()}
      >
        İptal et
      </Button>
    </RowActions>
  );
}

export function UsersPage() {
  const { can } = useOrganization();
  const canManage = can('members:manage');
  const roles = useRoleOptions();
  const [isOpen, setOpen] = useState(false);
  const [invitation, setInvitation] = useState<NewInvitation | null>(null);
  const members = useOrgList<Member>('/members');
  const invitations = useOrgList<Invitation>('/invitations');
  const invite = useOrgAction<NewInvitation, { email: string; role: string }>({
    path: '/invitations',
    body: (values) => values,
    silent: true,
  });
  const form = useForm(z.object({ email: z.email(), role: z.string() }), {
    email: '',
    role: 'developer',
  });
  const memberColumns = useMemo<Columns<Member>>(
    () => [
      {
        id: 'user',
        header: 'Kullanıcı',
        cell: ({ row: { original } }) => (
          <>
            <p className="font-medium">{original.user.name}</p>
            <p className="text-muted-foreground">{original.user.email}</p>
          </>
        ),
      },
      { id: 'since', header: 'Katılma', cell: ({ row }) => formatDate(row.original.createdAt) },
      {
        id: 'role',
        header: 'Rol',
        cell: ({ row }) =>
          canManage ? <MemberActions member={row.original} /> : roleText(row.original.role),
      },
    ],
    [canManage],
  );
  const invitationColumns = useMemo<Columns<Invitation>>(
    () => [
      {
        id: 'email',
        header: 'Adres',
        cell: ({ row }) => <span className="font-medium">{row.original.email}</span>,
      },
      { id: 'role', header: 'Rol', cell: ({ row }) => roleText(row.original.role) },
      {
        id: 'expires',
        header: 'Geçerlilik',
        cell: ({ row: { original } }) =>
          new Date(original.expiresAt) < new Date() ? (
            <Badge tone="warning">Süresi doldu</Badge>
          ) : (
            `${formatRelative(original.expiresAt)} dolar`
          ),
      },
      ...(canManage
        ? [
            {
              id: 'actions',
              header: '',
              cell: ({ row }: { row: { original: Invitation } }) => (
                <RevokeInvitation invitation={row.original} />
              ),
            },
          ]
        : []),
    ],
    [canManage],
  );
  const add = canManage && (
    <Button
      variant="primary"
      onClick={() => {
        form.reset();
        setInvitation(null);
        setOpen(true);
      }}
    >
      <Plus />
      Davet et
    </Button>
  );
  return (
    <>
      <PageHeader title="Kullanıcılar" description="Bu kuruluşa erişebilen kişiler ve rolleri.">
        {add}
      </PageHeader>
      <div className="space-y-4">
        <Card>
          <DataTable
            query={members}
            columns={memberColumns}
            empty={<EmptyState icon={Users} title="Kullanıcı yok" />}
          />
        </Card>
        <Card>
          <CardHeader title="Bekleyen davetler" />
          <div className="border-t">
            <DataTable
              query={invitations}
              columns={invitationColumns}
              empty={<EmptyState icon={Mail} title="Bekleyen davet yok" />}
            />
          </div>
        </Card>
      </div>
      <Dialog open={isOpen} onOpenChange={setOpen} title="Kullanıcı davet et">
        {invitation ? (
          <div className="space-y-4">
            <Notice tone={invitation.emailSent ? 'good' : 'warning'}>
              {invitation.emailSent
                ? `Davet ${invitation.email} adresine gönderildi.`
                : 'Sistem e-postası ayarlı olmadığı için davet gönderilmedi. Bu bağlantıyı kişiye kendin ilet.'}
            </Notice>
            {invitation.url && (
              <>
                <CopyValue value={invitation.url} />
                <p className="text-xs text-muted-foreground">
                  Bağlantıyı bilen herkes bu daveti kullanabilir. Bir daha gösterilmez.
                </p>
              </>
            )}
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => setOpen(false)}>
                Tamam
              </Button>
            </div>
          </div>
        ) : (
          <Form
            form={form}
            submit="Davet et"
            onCancel={() => setOpen(false)}
            onSubmit={async (values) => setInvitation(await invite.mutateAsync(values))}
          >
            <TextField name="email" label="E-posta" type="email" autoFocus />
            <SelectField
              name="role"
              label="Rol"
              help={ROLE[form.watch('role') as RoleKey].help}
              options={roles.map((value) => ({ value, label: ROLE[value].text }))}
            />
          </Form>
        )}
      </Dialog>
    </>
  );
}

const auditColumns: Columns<AuditLog> = [
  {
    id: 'action',
    header: 'İşlem',
    cell: ({ row: { original } }) => {
      const data = original.data as Record<string, unknown> | null;
      const text = data && Object.keys(data).length > 0 ? JSON.stringify(data) : '';
      return (
        <div className="max-w-md">
          <p className="font-medium">{actionText(original.action)}</p>
          {text && (
            <p className="truncate font-mono text-xs text-muted-foreground" title={text}>
              {text}
            </p>
          )}
        </div>
      );
    },
  },
  {
    id: 'user',
    header: 'Kim',
    cell: ({ row: { original } }) => original.user?.name ?? 'API veya sistem',
  },
  { id: 'ip', header: 'IP adresi', cell: ({ row }) => row.original.ip ?? '—' },
  {
    id: 'createdAt',
    header: 'Zaman',
    cell: ({ row }) => (
      <Tooltip text={formatPrecise(row.original.createdAt)}>
        <time dateTime={row.original.createdAt} className="whitespace-nowrap">
          {formatRelative(row.original.createdAt)}
        </time>
      </Tooltip>
    ),
  },
];

export function ActivityPage() {
  const query = useOrgList<AuditLog>('/audit-logs');
  return (
    <>
      <PageHeader title="Etkinlik" description="Kuruluşta kimin neyi değiştirdiği." />
      <Card>
        <DataTable
          query={query}
          columns={auditColumns}
          empty={<EmptyState icon={Activity} title="Kayıt yok" />}
        />
      </Card>
    </>
  );
}

function OrganizationForm() {
  const { organization } = useOrganization();
  const { reload } = useSession();
  const save = useOrgAction<void, { name: string }>({
    path: '',
    method: 'PATCH',
    body: (values) => values,
    success: 'Kuruluş kaydedildi',
    silent: true,
  });
  const form = useForm(z.object({ name: z.string().trim().min(1).max(100) }), {
    name: organization.name,
  });
  return (
    <Form
      form={form}
      submit="Kaydet"
      onSubmit={async (values) => {
        await save.mutateAsync(values);
        await reload();
      }}
    >
      <TextField name="name" label="Kuruluş adı" />
    </Form>
  );
}

function PasswordForm() {
  const { signOut } = useSession();
  const form = useForm(z.object({ currentPassword: z.string().min(1), newPassword: password }), {
    currentPassword: '',
    newPassword: '',
  });
  return (
    <Form
      form={form}
      submit="Şifreyi değiştir"
      onSubmit={async (body) => {
        await call('/auth/change-password', { method: 'POST', body });
        toast.success('Şifren değişti. Yeni şifrenle giriş yap.');
        await signOut();
      }}
    >
      <TextField
        name="currentPassword"
        label="Şu anki şifre"
        type="password"
        autoComplete="current-password"
      />
      <TextField
        name="newPassword"
        label="Yeni şifre"
        type="password"
        autoComplete="new-password"
        help="En az 12 karakter. Bütün cihazlardaki oturumların kapanır."
      />
    </Form>
  );
}

const systemSchema = z.object({
  projectId: z.string().min(1, 'Proje seç'),
  from: z.string().min(1, 'Gönderen seç'),
  locale: z.enum(['tr', 'en']),
});

function SystemEmailForm({ current }: { current: SystemEmail }) {
  const queries = useQueryClient();
  const projects = useOrgOptions<Project>('/projects').filter(
    ({ status }) => status !== 'archived',
  );
  const act = useMutation({
    mutationFn: (options: { path?: string; method: 'PUT' | 'DELETE' | 'POST'; body?: unknown }) =>
      call(`/system/email${options.path ?? ''}`, options),
    onSuccess: () => queries.invalidateQueries(),
  });
  const form = useForm(systemSchema, {
    projectId: current?.projectId ?? '',
    from: current?.from ?? '',
    locale: current?.locale ?? 'tr',
  });
  const projectId = form.watch('projectId');
  const isListed = projects.some(({ id }) => id === projectId);
  const project = useOrgQuery<ProjectDetail>(`/projects/${projectId}`, {}, { enabled: isListed });
  const all = useOrgQuery<{ data: Sender[] }>('/senders', { limit: 100 });
  const assigned = project.data?.senders.map(({ id }) => id);
  const senders = (all.data?.data ?? [])
    .filter((sender) => assigned?.includes(sender.id) && sender.domain.verifiedAt)
    .map(({ email }) => email);
  const known = assigned && all.data && senders.join();
  // An address of the previous project does not belong to the new one.
  useEffect(() => {
    if (known === undefined) return;
    const emails = known ? known.split(',') : [];
    if (!emails.includes(form.getValues('from'))) {
      form.setValue('from', emails.length === 1 ? emails[0]! : '');
    }
  }, [known, projectId, form]);
  const run = (options: Parameters<typeof act.mutate>[0], success: string) =>
    act.mutate(options, {
      onSuccess: () => toast.success(success),
      onError: (error) => toast.error(errorText(error)),
    });
  return (
    <div className="space-y-4">
      {!current && (
        <Notice tone="warning">
          Ayarlanana kadar girişte e-posta kodu sorulmaz, davetler ve şifre sıfırlama bağlantıları
          gönderilmez. Paneli internete açmadan önce ayarla.
        </Notice>
      )}
      <Form
        form={form}
        submit="Kaydet"
        onSubmit={async (body) => {
          await act.mutateAsync({ method: 'PUT', body });
          toast.success('Sistem e-postası kaydedildi');
        }}
      >
        <SelectField
          // The options arrive later, and a select shows only values that it has an option for.
          key={projects.length}
          name="projectId"
          label="Proje"
          options={[
            { value: '', label: 'Seç' },
            ...(current && !projects.some(({ id }) => id === current.projectId)
              ? [{ value: current.projectId, label: 'Başka bir kuruluşun projesi' }]
              : []),
            ...projects.map(({ id, name }) => ({ value: id, label: name })),
          ]}
        />
        <SelectField
          key={`${projectId}:${known}`}
          name="from"
          label="Gönderen"
          help={
            known === ''
              ? 'Bu projeye alan adı doğrulanmış bir gönderici atanmamış. Projeler sayfasından ata.'
              : 'Projeye atanmış, alan adı doğrulanmış göndericiler.'
          }
          options={[
            { value: '', label: 'Seç' },
            ...(current && current.projectId === projectId && !isListed
              ? [current.from]
              : senders
            ).map((email) => ({ value: email, label: email })),
          ]}
        />
        <SelectField
          name="locale"
          label="Dil"
          options={[
            { value: 'tr', label: 'Türkçe' },
            { value: 'en', label: 'English' },
          ]}
        />
      </Form>
      {current && (
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button
            isLoading={act.isPending}
            onClick={() => run({ path: '/test', method: 'POST' }, 'Test e-postası kuyruğa alındı')}
          >
            Bana test gönder
          </Button>
          <ConfirmButton
            mutation={{
              isPending: act.isPending,
              mutate: (_input, { onSettled }) => {
                run({ method: 'DELETE' }, 'Sistem e-postası kapatıldı');
                onSettled();
              },
            }}
            confirm={{
              title: 'Sistem e-postası kapatılsın mı?',
              text: 'Girişte e-posta kodu sorulmaz olur: hesaplara yalnızca şifreyle girilir. Davetler ve şifre sıfırlama bağlantıları da gönderilmez.',
              action: 'Kapat',
            }}
          >
            Kapat
          </ConfirmButton>
        </div>
      )}
    </div>
  );
}

function SystemEmailCard() {
  const query = useQuery({
    queryKey: ['system-email'],
    queryFn: () => call<{ email: SystemEmail }>('/system/email'),
  });
  return (
    <Card>
      <CardHeader
        title="Sistem e-postası"
        description="Giriş kodu, davet ve şifre e-postalarını hangi projenin göndereceği. Kaydettikten sonra oturumun açıkken bir test gönder. Bu projenin kuruluşunda proje, sağlayıcı ve alan adı ayarlarını yalnızca platform yöneticileri değiştirebilir."
      />
      <div className="px-5 pb-5">
        {query.data ? (
          <SystemEmailForm key={JSON.stringify(query.data.email)} current={query.data.email} />
        ) : query.error ? (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        ) : (
          <Skeleton className="h-52" />
        )}
      </div>
    </Card>
  );
}

export function SettingsPage() {
  const { user, organization, can } = useOrganization();
  return (
    <>
      <PageHeader title="Ayarlar" />
      <div className="max-w-2xl space-y-4">
        <Card>
          <CardHeader
            title="Kuruluş"
            description={`Rolün: ${user.isSuperAdmin ? 'Platform yöneticisi' : roleText(organization.role)}`}
          />
          <div className="px-5 pb-5">
            {can('organization:update') ? <OrganizationForm /> : organization.name}
          </div>
        </Card>
        {user.isSuperAdmin && <SystemEmailCard />}
        <Card>
          <CardHeader title="Şifre" description={user.email} />
          <div className="px-5 pb-5">
            <PasswordForm />
          </div>
        </Card>
        <p className="text-[13px] text-muted-foreground">
          Saatler {timezone()} saat dilimine göre gösterilir. Kayıtlar UTC olarak saklanır.
        </p>
      </div>
    </>
  );
}
