import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { WebhooksPage } from '@/features/webhooks';

export const metadata: Metadata = { title: 'Webhooklar' };

export default function Page() {
  return (
    <Require permission="webhooks:read">
      <WebhooksPage />
    </Require>
  );
}
