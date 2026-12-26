'use client';

import type { PermissionKey } from '@postrota/shared';
import {
  Activity,
  AtSign,
  Ban,
  Building2,
  ChartColumn,
  Check,
  ChevronsUpDown,
  FileCode2,
  FolderKanban,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Layers,
  LogOut,
  Mail,
  Menu as MenuIcon,
  Monitor,
  Moon,
  Server,
  Settings,
  Split,
  Sun,
  Users,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { errorText } from '@/lib/api';
import { useOrganization, useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { Logo } from './logo';
import { Button, EmptyState } from './ui/basic';
import { Dialog, Menu, MenuItem, MenuLabel, MenuSeparator } from './ui/overlay';

interface Item {
  href: string;
  label: string;
  icon: LucideIcon;
  permission?: PermissionKey;
}
const NAVIGATION: { title: string; items: Item[] }[] = [
  {
    title: 'İzleme',
    items: [
      { href: '/', label: 'Genel bakış', icon: LayoutDashboard, permission: 'emails:read' },
      { href: '/emails', label: 'E-postalar', icon: Mail, permission: 'emails:read' },
      { href: '/analytics', label: 'Analiz', icon: ChartColumn, permission: 'emails:read' },
      { href: '/queues', label: 'Kuyruklar', icon: Layers, permission: 'emails:read' },
    ],
  },
  {
    title: 'Gönderim',
    items: [
      { href: '/projects', label: 'Projeler', icon: FolderKanban, permission: 'projects:read' },
      { href: '/providers', label: 'Sağlayıcılar', icon: Server, permission: 'providers:read' },
      { href: '/routing', label: 'Yönlendirme', icon: Split, permission: 'providers:read' },
      { href: '/domains', label: 'Alan adları', icon: Globe, permission: 'domains:read' },
      { href: '/senders', label: 'Göndericiler', icon: AtSign, permission: 'domains:read' },
      { href: '/templates', label: 'Şablonlar', icon: FileCode2, permission: 'templates:read' },
      { href: '/suppressions', label: 'Engel listesi', icon: Ban, permission: 'suppressions:read' },
    ],
  },
  {
    title: 'Geliştirici',
    items: [
      { href: '/api-keys', label: 'API anahtarları', icon: KeyRound, permission: 'api_keys:read' },
      { href: '/webhooks', label: 'Webhooklar', icon: Webhook, permission: 'webhooks:read' },
    ],
  },
  {
    title: 'Yönetim',
    items: [
      { href: '/users', label: 'Kullanıcılar', icon: Users, permission: 'members:read' },
      { href: '/activity', label: 'Etkinlik', icon: Activity, permission: 'audit_logs:read' },
      { href: '/settings', label: 'Ayarlar', icon: Settings },
    ],
  },
];

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { can } = useOrganization();
  return (
    <nav aria-label="Ana menü" className="space-y-5">
      {NAVIGATION.map(({ title, items }) => {
        const visible = items.filter(({ permission }) => !permission || can(permission));
        if (visible.length === 0) return null;
        return (
          <div key={title}>
            <p className="mb-1 px-2.5 text-xs text-muted-foreground">{title}</p>
            <ul className="space-y-0.5">
              {visible.map(({ href, label, icon: Icon }) => {
                const isActive = href === '/' ? pathname === '/' : pathname.startsWith(href);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      {...(onNavigate && { onClick: onNavigate })}
                      {...(isActive && { 'aria-current': 'page' as const })}
                      className={cn(
                        'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
                        isActive && 'bg-muted font-medium',
                      )}
                    >
                      <Icon
                        className={cn('size-4 text-muted-foreground', isActive && 'text-primary')}
                        aria-hidden
                      />
                      {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function OrganizationMenu() {
  const { state, selectOrganization } = useSession();
  const { organization } = useOrganization();
  const router = useRouter();
  if (state.status !== 'signedIn') return null;
  return (
    <Menu
      trigger={
        <Button className="w-full justify-between" aria-label="Kuruluş seç">
          <span className="flex min-w-0 items-center gap-2">
            <Building2 className="text-muted-foreground" />
            <span className="truncate">{organization.name}</span>
          </span>
          <ChevronsUpDown className="text-muted-foreground" />
        </Button>
      }
    >
      {state.me.organizations.map(({ id, name }) => (
        <MenuItem
          key={id}
          onSelect={() => {
            selectOrganization(id);
            // A record of the old organization does not exist in the new one.
            router.push('/');
          }}
        >
          <span className="flex-1">{name}</span>
          {id === organization.id && <Check />}
        </MenuItem>
      ))}
    </Menu>
  );
}

function UserMenu() {
  const { user } = useOrganization();
  const { signOut } = useSession();
  const { setTheme, theme } = useTheme();
  const themes = [
    { value: 'light', label: 'Açık', icon: Sun },
    { value: 'dark', label: 'Koyu', icon: Moon },
    { value: 'system', label: 'Sistem', icon: Monitor },
  ];
  return (
    <Menu
      trigger={
        <Button variant="ghost" className="w-full justify-start px-2" aria-label="Hesap menüsü">
          <span className="grid size-6 place-items-center rounded-full bg-primary text-xs text-primary-foreground">
            {user.name.charAt(0).toLocaleUpperCase('tr')}
          </span>
          <span className="truncate">{user.name}</span>
        </Button>
      }
    >
      <MenuLabel>{user.email}</MenuLabel>
      <MenuSeparator />
      {themes.map(({ value, label, icon: Icon }) => (
        <MenuItem key={value} onSelect={() => setTheme(value)}>
          <Icon />
          <span className="flex-1">{label}</span>
          {theme === value && <Check />}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        onSelect={() => void signOut().catch((error: unknown) => toast.error(errorText(error)))}
      >
        <LogOut />
        Çıkış yap
      </MenuItem>
    </Menu>
  );
}

const Sidebar = ({ onNavigate }: { onNavigate?: () => void }) => (
  <div className="flex h-full flex-col">
    <div className="space-y-4 p-4">
      <Logo />
      <OrganizationMenu />
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
      <Navigation {...(onNavigate && { onNavigate })} />
    </div>
    <div className="border-t p-2.5">
      <UserMenu />
    </div>
  </div>
);

export function Shell({ children }: { children: ReactNode }) {
  const { state, organizationId } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [isMenuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (state.status === 'signedOut') {
      router.replace(pathname === '/' ? '/login' : `/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [state.status, router, pathname]);

  if (state.status === 'offline') {
    return (
      <main className="grid min-h-dvh place-items-center">
        <EmptyState
          icon={Server}
          title="Sunucuya ulaşılamıyor"
          text="API şu anda yanıt vermiyor. Çalıştığından emin olup tekrar dene."
        >
          <Button onClick={() => window.location.reload()}>Tekrar dene</Button>
        </EmptyState>
      </main>
    );
  }
  if (state.status !== 'signedIn') {
    return (
      <main className="grid min-h-dvh place-items-center" role="status" aria-label="Yükleniyor">
        <div className="animate-pulse">
          <Logo />
        </div>
      </main>
    );
  }
  if (!organizationId) return <NoOrganization />;
  return (
    <div className="lg:pl-60">
      <a
        href="#content"
        className="sr-only z-50 rounded-lg bg-card px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        İçeriğe geç
      </a>
      <aside className="fixed inset-y-0 left-0 hidden w-60 border-r bg-sidebar lg:block">
        <Sidebar />
      </aside>
      <div className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-background px-4 lg:hidden">
        <Logo />
        <Button variant="ghost" size="icon" aria-label="Menü" onClick={() => setMenuOpen(true)}>
          <MenuIcon />
        </Button>
      </div>
      <Dialog open={isMenuOpen} onOpenChange={setMenuOpen} title="Menü" variant="panel">
        <div className="-m-5 h-full">
          <Sidebar onNavigate={() => setMenuOpen(false)} />
        </div>
      </Dialog>
      {/* The key drops the state of every page when the organization changes. */}
      <main key={organizationId} id="content" className="mx-auto max-w-7xl p-4 sm:p-6 lg:p-8">
        {children}
      </main>
    </div>
  );
}

function NoOrganization() {
  const { signOut } = useSession();
  return (
    <main className="grid min-h-dvh place-items-center">
      <EmptyState
        icon={Inbox}
        title="Hiçbir kuruluşta değilsin"
        text="Bir yöneticinin seni davet etmesi gerekiyor."
      >
        <Button onClick={() => void signOut()}>Çıkış yap</Button>
      </EmptyState>
    </main>
  );
}

/** Shows a page only to people who may read what is on it. */
export function Require({
  permission,
  children,
}: {
  permission: PermissionKey;
  children: ReactNode;
}) {
  const { can } = useOrganization();
  if (can(permission)) return children;
  return (
    <EmptyState
      icon={Ban}
      title="Bu sayfayı görme yetkin yok"
      text="Erişim gerekiyorsa kuruluş yöneticine başvur."
    />
  );
}
