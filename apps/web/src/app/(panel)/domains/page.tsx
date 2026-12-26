import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { DomainsPage } from '@/features/domains';

export const metadata: Metadata = { title: 'Alan adları' };

export default function Page() {
  return (
    <Require permission="domains:read">
      <DomainsPage />
    </Require>
  );
}
