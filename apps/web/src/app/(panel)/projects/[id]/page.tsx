import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { ProjectPage } from '@/features/projects';

export const metadata: Metadata = { title: 'Proje' };

export default async function Page({ params }: PageProps<'/projects/[id]'>) {
  const { id } = await params;
  return (
    <Require permission="projects:read">
      <ProjectPage key={id} id={id} />
    </Require>
  );
}
