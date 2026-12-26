# @bitig/sdk

Bitig API'sinin TypeScript istemcisi. Node.js 20+ ister, bağımlılığı yoktur.

> **API anahtarını tarayıcıya veya mobil uygulamaya koyma.** Oraya giren anahtar herkesin eline geçer ve senin adına e-posta gönderilir. SDK tarayıcıda çalışmayı reddeder. Mobil veya web uygulaman kendi sunucuna istek atsın, sunucun Bitig'i çağırsın.

Paket npm'de yayımlanmadı. Başka bir projede kullanmak için `pnpm build` sonrası bu klasörde `pnpm pack` çalıştır, çıkan `.tgz` dosyasını projene ekle.

## Gönderim

```ts
import { EmailApiError, EmailClient } from '@bitig/sdk';

const bitig = new EmailClient({
  apiKey: process.env.BITIG_API_KEY!,
  baseUrl: 'https://mail-api.example.com',
});

const { id } = await bitig.send(
  {
    from: 'Mağaza <noreply@example.com>',
    to: 'ayse@example.net',
    template: { key: 'welcome', locale: 'tr', data: { name: 'Ayşe' } },
  },
  { idempotencyKey: `welcome-${user.id}` },
);
const { status } = await bitig.get(id);
```

- `idempotencyKey` ver: aynı anahtar ikinci bir e-posta göndermez. Vermezsen yalnızca tek çağrının kendi tekrarları korunur.
- Yanıt "kuyruğa alındı" demektir, teslim edildi demek değildir.
- Ağ hatası, 429 ve 5xx kendiliğinden yeniden denenir. Kalan hatalar `EmailApiError` (`code`, `status`, `requestId`) veya `EmailConnectionError` olur.
- Diğerleri: `sendBatch` (en fazla 100), `list`, `cancel`, `templates.list`, `templates.get`, `templates.push`.

## E-postaları listeleme

`listAll` sayfaları gerektikçe getirir ve `cursor` değerini kendisi yönetir. `limit` sayfa boyutunu belirler. Döngüden `break` ile çıkarsan sonraki sayfa istenmez.

```ts
for await (const email of bitig.listAll({ status: 'failed', limit: 50 })) {
  console.log(email.id);
}
```

## NestJS

```ts
@Module({
  providers: [
    {
      provide: EmailClient,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new EmailClient({
          apiKey: config.getOrThrow('BITIG_API_KEY'),
          baseUrl: config.getOrThrow('BITIG_URL'),
        }),
    },
  ],
  exports: [EmailClient],
})
export class EmailModule {}
```

## Next.js

İstemciyi yalnızca sunucu tarafında oluştur ve değişkene `NEXT_PUBLIC_` öneki **verme**:

```ts
// lib/bitig.ts
import 'server-only';
import { EmailClient } from '@bitig/sdk';

export const bitig = new EmailClient({
  apiKey: process.env.BITIG_API_KEY!,
  baseUrl: process.env.BITIG_URL!,
});
```

## Webhook doğrulama

Gövdeyi JSON'a çevirmeden, geldiği gibi ver:

```ts
// app/api/bitig/route.ts
import { verifyWebhook } from '@bitig/sdk';

export async function POST(request: Request) {
  const event = verifyWebhook(
    await request.text(),
    Object.fromEntries(request.headers),
    process.env.BITIG_WEBHOOK_SECRET!,
  );
  // Aynı olay birden fazla gelebilir; event.id ile ayırt et.
  return new Response(null, { status: 204 });
}
```

İmza yanlışsa veya istek 5 dakikadan eskiyse hata fırlatır.
