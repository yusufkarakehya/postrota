import type { Metadata } from 'next';
import { RegisterPage } from '@/features/auth';

export const metadata: Metadata = { title: 'Hesap oluştur' };

export default function Page() {
  return <RegisterPage />;
}
