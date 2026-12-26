import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { RoutingPage } from '@/features/routing';

export const metadata: Metadata = { title: 'Yönlendirme' };

export default function Page() {
  return (
    <Require permission="providers:read">
      <RoutingPage />
    </Require>
  );
}
