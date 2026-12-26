'use client';

import type { PermissionKey } from '@postrota/shared';
import type { Me, Session } from '@postrota/api/contract';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, call, refreshSession, setAccessToken } from './api';

type State = { status: 'loading' | 'signedOut' | 'offline' } | { status: 'signedIn'; me: Me };

interface SessionContext {
  state: State;
  organizationId: string | null;
  selectOrganization: (id: string) => void;
  /** After signing in, or when names and memberships have changed. */
  start: (session: Session) => Promise<void>;
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Context = createContext<SessionContext | null>(null);
const STORAGE_KEY = 'postrota:organization';

export function SessionProvider({ children }: { children: ReactNode }) {
  const queries = useQueryClient();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [organizationId, setOrganizationId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const me = await call<Me>('/auth/me');
    const saved = localStorage.getItem(STORAGE_KEY);
    const found = me.organizations.find(({ id }) => id === saved) ?? me.organizations[0];
    setOrganizationId(found?.id ?? null);
    setState({ status: 'signedIn', me });
  }, []);

  useEffect(() => {
    refreshSession()
      .then(reload)
      .catch((error: unknown) => {
        const isSignedOut = error instanceof ApiError && error.status === 401;
        setState({ status: isSignedOut ? 'signedOut' : 'offline' });
      });
  }, [reload]);

  // A session that ends while the dashboard is open shows up as a failed query.
  useEffect(
    () =>
      queries.getQueryCache().subscribe(({ query }) => {
        const error: unknown = query.state.error;
        if (error instanceof ApiError && error.code === 'unauthenticated') {
          setAccessToken(null);
          setState({ status: 'signedOut' });
        }
      }),
    [queries],
  );

  const value = useMemo<SessionContext>(
    () => ({
      state,
      organizationId,
      selectOrganization(id) {
        localStorage.setItem(STORAGE_KEY, id);
        setOrganizationId(id);
      },
      async start(session) {
        queries.clear();
        setAccessToken(session.accessToken);
        await reload();
      },
      reload,
      async signOut() {
        await call('/auth/logout', { method: 'POST' });
        setAccessToken(null);
        queries.clear();
        setState({ status: 'signedOut' });
      },
    }),
    [state, organizationId, reload, queries],
  );
  return <Context value={value}>{children}</Context>;
}

export function useSession(): SessionContext {
  const context = useContext(Context);
  if (!context) throw new Error('SessionProvider is missing');
  return context;
}

/** For pages behind the sign-in, where both always exist. */
export function useOrganization() {
  const { state, organizationId } = useSession();
  if (state.status !== 'signedIn' || !organizationId) throw new Error('Not signed in');
  const { user, organizations } = state.me;
  const organization = organizations.find(({ id }) => id === organizationId)!;
  return {
    user,
    organization,
    can: (permission: PermissionKey) =>
      user.isSuperAdmin || organization.permissions.includes(permission),
  };
}
