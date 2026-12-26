import type { Metadata } from 'next';
import { Require } from '@/components/shell';
import { ProjectsPage } from '@/features/projects';

export const metadata: Metadata = { title: 'Projeler' };

export default function Page() {
  return (
    <Require permission="projects:read">
      <ProjectsPage />
    </Require>
  );
}
