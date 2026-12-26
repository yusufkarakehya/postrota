import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { SuppressionsPage } from '@/features/suppressions';

export const metadata: Metadata = { title: 'Engel listesi' };

export default function Page() {
  return (
    <Require permission="suppressions:read">
      <SuppressionsPage />
    </Require>
  );
}
