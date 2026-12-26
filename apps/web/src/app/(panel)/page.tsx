import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { OverviewPage } from '@/features/overview';

export const metadata: Metadata = { title: 'Genel bakış' };

export default function Page() {
  return (
    <Require permission="emails:read">
      <OverviewPage />
    </Require>
  );
}
