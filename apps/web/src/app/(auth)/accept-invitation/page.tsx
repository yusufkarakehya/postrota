import type { Metadata } from 'next';
import { AcceptInvitationPage } from '@/features/auth';

export const metadata: Metadata = { title: 'Davet' };

export default function Page() {
  return <AcceptInvitationPage />;
}
