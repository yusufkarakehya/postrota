import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { QueuesPage } from '@/features/queues';

export const metadata: Metadata = { title: 'Kuyruklar' };

export default function Page() {
  return (
    <Require permission="emails:read">
      <QueuesPage />
    </Require>
  );
}
