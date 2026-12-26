import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { ApiKeysPage } from '@/features/api-keys';

export const metadata: Metadata = { title: 'API anahtarları' };

export default function Page() {
  return (
    <Require permission="api_keys:read">
      <ApiKeysPage />
    </Require>
  );
}
