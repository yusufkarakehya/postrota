'use client';

import type { AuthOptions, LoginAnswer, Session } from '@postrota/api/contract';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { Button, Notice, Skeleton } from '@/components/ui/basic';
import { Form, password, SwitchField, TextField, useForm } from '@/components/ui/form';
import { call } from '@/lib/api';
import { useSession } from '@/lib/session';

export const useAuthOptions = () =>
  useQuery({ queryKey: ['auth-options'], queryFn: () => call<AuthOptions>('/auth/options') });

const Title = ({ children, text }: { children: ReactNode; text?: string }) => (
  <div className="mb-5">
    <h1 className="text-lg font-semibold">{children}</h1>
    {text && <p className="mt-1 text-[13px] text-muted-foreground">{text}</p>}
  </div>
);
const TextLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="text-primary underline-offset-4 hover:underline">
    {children}
  </Link>
);

/** Only pages of this dashboard: anything else would send people to a foreign site. */
export function safePath(next: string | null): string {
  // Browsers drop tabs and line breaks, which turns "/<tab>/evil.example" into another site.
  return next && /^\/(?![/\\])\P{Cc}*$/u.test(next) ? next : '/';
}

type Verification = Extract<LoginAnswer, { verification: unknown }>['verification'];

/** The second step of a login. */
function CodeForm({
  verification,
  onDone,
  onBack,
}: {
  verification: Verification;
  onDone: () => void;
  onBack: () => void;
}) {
  const { start } = useSession();
  const { token, emailSent } = verification;
  const form = useForm(
    z.object({
      code: z.string().trim().min(6, 'Kodu eksiksiz yaz').max(40),
      trustDevice: z.boolean(),
    }),
    { code: '', trustDevice: false },
  );
  return (
    <>
      <Title
        {...(emailSent && {
          text: 'E-postana 6 haneli bir kod gönderdik. Gelmesi bir dakika sürebilir.',
        })}
      >
        Giriş kodu
      </Title>
      {!emailSent && (
        <div className="mb-4">
          <Notice tone="critical">
            Kod e-postası gönderilemedi. Platform yöneticin sunucuda senin için tek kullanımlık bir
            kod üretebilir.
          </Notice>
        </div>
      )}
      <Form
        form={form}
        submit="Doğrula"
        onSubmit={async (values) => {
          const body = { ...values, token };
          await start(await call<Session>('/auth/login/verify', { method: 'POST', body }));
          onDone();
        }}
      >
        <TextField name="code" label="Kod" autoComplete="one-time-code" autoFocus />
        <SwitchField
          name="trustDevice"
          label="Bu cihaza 30 gün güven"
          help="Yalnızca kendi cihazında aç. Şifreni değiştirince geçersiz olur."
        />
      </Form>
      <div className="mt-5 border-t pt-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          Yeni kod için baştan başla
        </Button>
      </div>
    </>
  );
}

export function LoginPage() {
  const { state, start } = useSession();
  const [verification, setVerification] = useState<Verification | null>(null);
  const router = useRouter();
  const next = safePath(useSearchParams().get('next'));
  const options = useAuthOptions().data;
  const form = useForm(z.object({ email: z.email(), password: z.string().min(1) }), {
    email: '',
    password: '',
  });
  useEffect(() => {
    if (state.status === 'signedIn') router.replace(next);
  }, [state.status, router, next]);
  if (verification) {
    return (
      <CodeForm
        verification={verification}
        onDone={() => router.replace(next)}
        onBack={() => setVerification(null)}
      />
    );
  }
  return (
    <>
      <Title>Giriş yap</Title>
      <Form
        form={form}
        submit="Giriş yap"
        onSubmit={async (body) => {
          const answer = await call<LoginAnswer>('/auth/login', { method: 'POST', body });
          if ('verification' in answer) setVerification(answer.verification);
          else await start(answer);
        }}
      >
        <TextField name="email" label="E-posta" type="email" autoComplete="username" autoFocus />
        <TextField name="password" label="Şifre" type="password" autoComplete="current-password" />
      </Form>
      <div className="mt-5 flex justify-between border-t pt-4 text-[13px]">
        <TextLink href="/forgot-password">Şifremi unuttum</TextLink>
        {options?.registration && <TextLink href="/register">Hesap oluştur</TextLink>}
      </div>
    </>
  );
}

export function RegisterPage() {
  const { start } = useSession();
  const router = useRouter();
  const options = useAuthOptions();
  const name = z.string().trim().min(1).max(100);
  const form = useForm(z.object({ name, organizationName: name, email: z.email(), password }), {
    name: '',
    organizationName: '',
    email: '',
    password: '',
  });
  if (options.isPending) return <Skeleton className="h-72" />;
  if (!options.data?.registration) {
    return (
      <>
        <Title text="Bu kurulumda hesaplar davetle açılıyor. Yöneticinden davet iste.">
          Kayıt kapalı
        </Title>
        <TextLink href="/login">Girişe dön</TextLink>
      </>
    );
  }
  return (
    <>
      <Title>Hesap oluştur</Title>
      <Form
        form={form}
        submit="Hesap oluştur"
        onSubmit={async (body) => {
          await start(await call<Session>('/auth/register', { method: 'POST', body }));
          router.replace('/');
        }}
      >
        <TextField name="name" label="Adın" autoComplete="name" autoFocus />
        <TextField name="organizationName" label="Kuruluş adı" autoComplete="organization" />
        <TextField name="email" label="E-posta" type="email" autoComplete="username" />
        <TextField
          name="password"
          label="Şifre"
          type="password"
          autoComplete="new-password"
          help="En az 12 karakter"
        />
      </Form>
      <p className="mt-5 border-t pt-4 text-[13px]">
        <TextLink href="/login">Zaten hesabım var</TextLink>
      </p>
    </>
  );
}

export function ForgotPasswordPage() {
  const options = useAuthOptions();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm(z.object({ email: z.email() }), { email: '' });
  if (sentTo) {
    return (
      <>
        <Title text={`${sentTo} için hesap varsa birkaç dakika içinde bağlantı gelir.`}>
          E-postanı kontrol et
        </Title>
        <TextLink href="/login">Girişe dön</TextLink>
      </>
    );
  }
  return (
    <>
      <Title text="Yeni şifre belirlemen için bir bağlantı göndereceğiz.">Şifreni sıfırla</Title>
      {options.data?.passwordReset === false ? (
        <Notice tone="warning">
          Sistem e-postası ayarlanmadığı için bağlantı gönderilemiyor. Platform yöneticine başvur.
        </Notice>
      ) : (
        <Form
          form={form}
          submit="Bağlantı gönder"
          onSubmit={async (body) => {
            await call('/auth/forgot-password', { method: 'POST', body });
            setSentTo(body.email);
          }}
        >
          <TextField name="email" label="E-posta" type="email" autoComplete="username" autoFocus />
        </Form>
      )}
      <p className="mt-5 border-t pt-4 text-[13px]">
        <TextLink href="/login">Girişe dön</TextLink>
      </p>
    </>
  );
}

/** The part after "#" never reaches a server log. It also leaves the address bar at once. */
function useLinkToken(): string | null | undefined {
  const token = useSyncExternalStore(
    () => () => {},
    () => (linkToken ??= window.location.hash.slice(1) || null),
    () => undefined,
  );
  useEffect(() => {
    if (token) window.history.replaceState(null, '', window.location.pathname);
  }, [token]);
  return token;
}
let linkToken: string | null = null;

const BrokenLink = () => (
  <>
    <Title text="Bağlantı eksik kopyalanmış olabilir. E-postadaki bağlantıyı yeniden aç.">
      Bağlantı geçersiz
    </Title>
    <TextLink href="/login">Girişe dön</TextLink>
  </>
);

export function ResetPasswordPage() {
  const token = useLinkToken();
  const router = useRouter();
  const form = useForm(z.object({ password }), { password: '' });
  if (token === undefined) return <Skeleton className="h-40" />;
  if (!token) return <BrokenLink />;
  return (
    <>
      <Title text="Kaydedince diğer cihazlardaki oturumların kapanır.">Yeni şifre belirle</Title>
      <Form
        form={form}
        submit="Şifreyi kaydet"
        onSubmit={async (values) => {
          await call('/auth/reset-password', { method: 'POST', body: { ...values, token } });
          toast.success('Şifren değişti. Yeni şifrenle giriş yap.');
          router.replace('/login');
        }}
      >
        <TextField
          name="password"
          label="Yeni şifre"
          type="password"
          autoComplete="new-password"
          help="En az 12 karakter"
          autoFocus
        />
      </Form>
    </>
  );
}

export function AcceptInvitationPage() {
  const token = useLinkToken();
  const { start } = useSession();
  const router = useRouter();
  const [isNew, setIsNew] = useState(true);
  const [verification, setVerification] = useState<Verification | null>(null);
  const form = useForm(
    z.object({ name: z.string().trim().max(100), password: z.string().min(1).max(200) }),
    { name: '', password: '' },
  );
  if (verification) {
    return (
      <CodeForm
        verification={verification}
        onDone={() => router.replace('/')}
        onBack={() => router.replace('/login')}
      />
    );
  }
  if (token === undefined) return <Skeleton className="h-56" />;
  if (!token) return <BrokenLink />;
  return (
    <>
      <Title
        text={
          isNew
            ? 'Hesabını oluşturup kuruluşa katıl.'
            : 'Mevcut hesabının şifresiyle kuruluşa katıl.'
        }
      >
        Daveti kabul et
      </Title>
      <Form
        form={form}
        submit="Katıl"
        onSubmit={async ({ name, password: secret }) => {
          if (isNew && !name) return form.setError('name', { message: 'Adını yaz' });
          if (isNew && secret.length < 12) {
            return form.setError('password', { message: 'En az 12 karakter olmalı' });
          }
          const body = { token, password: secret, ...(isNew && { name }) };
          const answer = await call<LoginAnswer>('/auth/accept-invitation', {
            method: 'POST',
            body,
          });
          if ('verification' in answer) return setVerification(answer.verification);
          await start(answer);
          router.replace('/');
        }}
      >
        {isNew && <TextField name="name" label="Adın" autoComplete="name" autoFocus />}
        <TextField
          name="password"
          label="Şifre"
          type="password"
          autoComplete={isNew ? 'new-password' : 'current-password'}
          {...(isNew && { help: 'En az 12 karakter' })}
        />
      </Form>
      <div className="mt-5 border-t pt-3">
        <Button variant="ghost" size="sm" onClick={() => setIsNew(!isNew)}>
          {isNew ? 'Zaten hesabım var' : 'Hesabım yok'}
        </Button>
      </div>
    </>
  );
}
