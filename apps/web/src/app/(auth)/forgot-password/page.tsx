import type { Metadata } from 'next';
import { ForgotPasswordPage } from '@/features/auth';

export const metadata: Metadata = { title: 'Şifre sıfırlama' };

export default function Page() {
  return <ForgotPasswordPage />;
}
