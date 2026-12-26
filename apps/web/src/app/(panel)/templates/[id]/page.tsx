import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { TemplatePage } from '@/features/templates';

export const metadata: Metadata = { title: 'Şablon' };

export default async function Page({ params }: PageProps<'/templates/[id]'>) {
  const { id } = await params;
  return (
    <Require permission="templates:read">
      <TemplatePage key={id} id={id} />
    </Require>
  );
}
