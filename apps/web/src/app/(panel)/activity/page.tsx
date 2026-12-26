import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { ActivityPage } from '@/features/organization';

export const metadata: Metadata = { title: 'Etkinlik' };

export default function Page() {
  return (
    <Require permission="audit_logs:read">
      <ActivityPage />
    </Require>
  );
}
