import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { SendersPage } from '@/features/domains';

export const metadata: Metadata = { title: 'Göndericiler' };

export default function Page() {
  return (
    <Require permission="domains:read">
      <SendersPage />
    </Require>
  );
}
