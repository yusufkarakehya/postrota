import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { TemplatesPage } from '@/features/templates';

export const metadata: Metadata = { title: 'Şablonlar' };

export default function Page() {
  return (
    <Require permission="templates:read">
      <TemplatesPage />
    </Require>
  );
}
