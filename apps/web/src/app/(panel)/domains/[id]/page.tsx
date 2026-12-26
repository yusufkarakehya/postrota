import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { DomainPage } from '@/features/domains';

export const metadata: Metadata = { title: 'Alan adı' };

export default async function Page({ params }: PageProps<'/domains/[id]'>) {
  const { id } = await params;
  return (
    <Require permission="domains:read">
      <DomainPage key={id} id={id} />
    </Require>
  );
}
