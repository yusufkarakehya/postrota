import type { Metadata } from 'next';
import { SettingsPage } from '@/features/organization';

export const metadata: Metadata = { title: 'Ayarlar' };

export default function Page() {
  return <SettingsPage />;
}
