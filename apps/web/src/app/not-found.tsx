import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center text-center">
      <div>
        <h1 className="text-lg font-semibold">Sayfa bulunamadı</h1>
        <Link href="/" className="mt-3 inline-block text-primary hover:underline">
          Genel bakışa dön
        </Link>
      </div>
    </main>
  );
}
