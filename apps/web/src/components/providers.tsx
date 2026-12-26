'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { useState, type ReactNode } from 'react';
import { Toaster } from 'sonner';
import { ApiError } from '@/lib/api';
import { SessionProvider } from '@/lib/session';
import { TooltipProvider } from './ui/overlay';

export function Providers({
  children,
  nonce,
}: {
  children: ReactNode;
  nonce?: string | undefined;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            // Asking again does not change what the API refuses.
            retry: (count, error) =>
              count < 2 && !(error instanceof ApiError && error.status < 500 && error.status > 0),
          },
        },
      }),
  );
  return (
    <ThemeProvider attribute="class" disableTransitionOnChange {...(nonce && { nonce })}>
      <QueryClientProvider client={client}>
        <SessionProvider>
          <TooltipProvider>{children}</TooltipProvider>
        </SessionProvider>
      </QueryClientProvider>
      <Toaster position="bottom-right" richColors closeButton />
    </ThemeProvider>
  );
}
