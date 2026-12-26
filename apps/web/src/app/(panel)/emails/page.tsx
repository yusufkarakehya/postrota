import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { EmailsPage } from '@/features/emails';

export const metadata: Metadata = { title: 'E-postalar' };

export default function Page() {
  return (
    <Require permission="emails:read">
      <EmailsPage />
    </Require>
  );
}
