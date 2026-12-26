import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { ProvidersPage } from '@/features/providers';

export const metadata: Metadata = { title: 'Sağlayıcılar' };

export default function Page() {
  return (
    <Require permission="providers:read">
      <ProvidersPage />
    </Require>
  );
}
