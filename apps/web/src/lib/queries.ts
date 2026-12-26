'use client';

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { toast } from 'sonner';
import { call, errorText, withQuery, type Call } from './api';
import { useOrganization } from './session';

type Params = Parameters<typeof withQuery>[1];
interface Options {
  enabled?: boolean;
  refetchInterval?: number;
  /** Keeps the old answer on screen while a new one is loading. */
  keepPrevious?: boolean;
}

export function useOrgPath() {
  const { organization } = useOrganization();
  return (path: string) => `/orgs/${organization.id}${path}`;
}

/** Reads one resource of the current organization. */
export function useOrgQuery<T>(path: string, params: Params = {}, options: Options = {}) {
  const url = withQuery(useOrgPath()(path), params);
  const { keepPrevious, ...rest } = options;
  return useQuery<T>({
    queryKey: [url.split('?')[0], url],
    queryFn: ({ signal }) => call<T>(url, { signal }),
    ...(keepPrevious && { placeholderData: keepPreviousData }),
    ...rest,
  });
}

interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/** A list that loads page after page. */
export function useOrgList<T>(path: string, params: Params = {}, options: Options = {}) {
  const base = useOrgPath()(path);
  const url = withQuery(base, params);
  const { keepPrevious, ...rest } = options;
  const query = useInfiniteQuery({
    queryKey: [base, 'list', url],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      call<Page<T>>(withQuery(base, { ...params, cursor: pageParam }), { signal }),
    getNextPageParam: (page: Page<T>) => page.nextCursor,
    ...(keepPrevious && { placeholderData: keepPreviousData }),
    ...rest,
  });
  const rows = useMemo(() => query.data?.pages.flatMap((page) => page.data), [query.data]);
  return { ...query, rows };
}

/** Everything at once, for pickers. No organization has so many projects or providers. */
export const useOrgOptions = <T>(path: string, options?: Options) =>
  useOrgQuery<Page<T>>(path, { limit: 100 }, options).data?.data ?? EMPTY;
const EMPTY: never[] = [];

interface Action<Input> extends Omit<Call, 'body' | 'signal'> {
  /** Relative to the organization. */
  path: string | ((input: Input) => string);
  body?: (input: Input) => unknown;
  success?: string;
  /** Forms show their errors themselves. */
  silent?: boolean;
}

/** Changes something, says so, and refreshes what is on screen. */
export function useOrgAction<Result = void, Input = void>({
  path,
  method = 'POST',
  body,
  success,
  silent,
}: Action<Input>): UseMutationResult<Result, Error, Input> {
  const toUrl = useOrgPath();
  const queries = useQueryClient();
  return useMutation<Result, Error, Input>({
    mutationFn: (input) =>
      call<Result>(toUrl(typeof path === 'function' ? path(input) : path), {
        method,
        ...(body && { body: body(input) }),
      }),
    onSuccess: async () => {
      if (success) toast.success(success);
      await queries.invalidateQueries();
    },
    onError: (error) => {
      if (!silent) toast.error(errorText(error));
    },
  });
}
