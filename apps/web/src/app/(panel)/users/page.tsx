import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { UsersPage } from '@/features/organization';

export const metadata: Metadata = { title: 'Kullanıcılar' };

export default function Page() {
  return (
    <Require permission="members:read">
      <UsersPage />
    </Require>
  );
}
