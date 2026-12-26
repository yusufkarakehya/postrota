import type { Metadata } from 'next';
import { ResetPasswordPage } from '@/features/auth';

export const metadata: Metadata = { title: 'Yeni şifre' };

export default function Page() {
  return <ResetPasswordPage />;
}
