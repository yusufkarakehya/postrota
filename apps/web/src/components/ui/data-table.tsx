'use client';

import { tableFeatures, useTable, type ColumnDef, type RowData } from '@tanstack/react-table';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Button, ErrorState, Skeleton } from './basic';

// Filters, order and pages come from the server, so the table only needs the core.
const features = tableFeatures({});
export type Columns<T extends RowData> = ColumnDef<typeof features, T>[];

interface ListQuery<T> {
  rows: T[] | undefined;
  error: Error | null;
  refetch: () => unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
  isPlaceholderData?: boolean;
}

export function DataTable<T extends { id: string }>({
  query,
  columns,
  empty,
  onOpen,
}: {
  query: ListQuery<T>;
  /** Must keep its identity between renders. */
  columns: Columns<T>;
  empty: ReactNode;
  onOpen?: (row: T) => void;
}) {
  const table = useTable({
    features,
    columns,
    data: query.rows ?? (NO_ROWS as T[]),
    getRowId: (row) => row.id,
  });
  if (!query.rows) {
    if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
    return (
      <div className="space-y-3 p-5" aria-label="Yükleniyor" role="status">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-9" />
        ))}
      </div>
    );
  }
  if (query.rows.length === 0) return empty;
  return (
    <>
      <div className={cn('overflow-x-auto', query.isPlaceholderData && 'opacity-60')}>
        <table className="w-full text-[13px]">
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id} className="border-b text-left text-muted-foreground">
                {group.headers.map((header) => (
                  <th
                    key={header.id}
                    scope="col"
                    className="px-4 py-2.5 font-medium whitespace-nowrap first:pl-5 last:pr-5"
                  >
                    {!header.isPlaceholder && <table.FlexRender header={header} />}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr
                key={row.id}
                className={cn(
                  'border-b last:border-0',
                  onOpen && 'cursor-pointer hover:bg-muted/50',
                )}
                {...(onOpen && {
                  tabIndex: 0,
                  onClick: () => onOpen(row.original),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' && event.target === event.currentTarget) {
                      onOpen(row.original);
                    }
                  },
                })}
              >
                {row.getAllCells().map((cell) => (
                  <td key={cell.id} className="px-4 py-3 align-middle first:pl-5 last:pr-5">
                    <table.FlexRender cell={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {query.hasNextPage && (
        <div className="flex justify-center border-t p-3">
          <Button
            variant="ghost"
            isLoading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Daha fazla göster
          </Button>
        </div>
      )}
    </>
  );
}
const NO_ROWS: never[] = [];

/** Keeps clicks on the controls of a row from opening the row. */
export const RowActions = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center justify-end gap-1" onClick={(event) => event.stopPropagation()}>
    {children}
  </div>
);
