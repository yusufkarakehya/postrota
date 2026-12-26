import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { AnalyticsPage } from '@/features/analytics';

export const metadata: Metadata = { title: 'Analiz' };

export default function Page() {
  return (
    <Require permission="emails:read">
      <AnalyticsPage />
    </Require>
  );
}
