# Postrota

[English](README.md)

Birden fazla e-posta sağlayıcısını tek API arkasında toplayan gönderim platformu.

Uygulamaların tek adrese e-posta bırakır. Postrota uygun sağlayıcıyı seçer, kotasını aşmaz, hata olursa diğerine geçer, sonucu izler ve panelde gösterir. SMTP sunucusu değildir; gönderimi sağlayıcılar yapar.

> **Durum:** Bütün aşamaların kodu tamam ve testleri geçiyor. **Hiçbir gerçek sağlayıcıyla henüz e-posta gönderilmedi**; ilk deneme sunucuda yapılacak. Ayrıntı: [PROGRESS.md](PROGRESS.md)

## Başlangıç

Gerekenler: Node.js 22.12+, pnpm 10, Docker.

```powershell
Copy-Item .env.example .env
```

```powershell
pnpm install
```

```powershell
pnpm infra:up
```

```powershell
pnpm db:setup
```

```powershell
pnpm dev
```

- Panel: http://localhost:3100
- API: http://localhost:4100
- Swagger: http://localhost:4100/docs
- İlk giriş: `.env` içindeki `SEED_ADMIN_EMAIL` ve `SEED_ADMIN_PASSWORD`

Gerçek e-posta göndermeden denemek için panelde **Sahte** sağlayıcıyı ekle.

Her şeyi Docker'da çalıştırmak için:

```powershell
docker compose up -d --build --wait api worker web
```

## Uygulamadan gönderim

Panelde sırayla: sağlayıcı ekle → alan adını doğrula → gönderici ekle → proje oluştur ve ikisini projeye ata → API anahtarı al.

```ts
import { EmailClient } from '@postrota/sdk';

const postrota = new EmailClient({
  apiKey: process.env.POSTROTA_API_KEY!,
  baseUrl: 'https://mail-api.example.com',
});
await postrota.send(
  { from: 'noreply@example.com', to: 'ayse@example.net', subject: 'Merhaba', text: 'Merhaba' },
  { idempotencyKey: 'order-42-confirmation' },
);
```

API anahtarını tarayıcıya veya mobil uygulamaya **koyma**. NestJS, Next.js ve webhook örnekleri: [SDK](packages/sdk/README.md)

## Sağlayıcılar

| Sağlayıcı                                                                           | Teslim bildirimi                                                             |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Amazon SES, Brevo, MailerSend, Mailjet, Mailtrap, Postal, Resend, SendGrid, SMTP2GO | Var                                                                          |
| Oracle Cloud Email Delivery                                                         | Var, [Oracle tarafında kurulum](DEPLOYMENT.md#oracle-teslim-bildirimi) ister |
| Generic SMTP                                                                        | Yalnızca geri dönenler, IMAP posta kutusundan                                |

Bildirim ayarlanmamışsa son durum "sağlayıcı kabul etti" olur. Generic SMTP teslimi hiç bildirmez. Oracle'da e-postanın ekleriyle birlikte boyutu varsayılan olarak en fazla 2 MB'tır; Oracle'dan artırılması istenebilir. Kotalar kodda yazılı değildir; hesabının sınırlarını panelde sen girersin.

## Kontrol

```powershell
pnpm check
```

Testler adı `_test` ile biten veritabanlarını **siler ve yeniden doldurur**; geliştirme verisine dokunmaz.

Panelin tarayıcı testleri `pnpm build` sonrasında ayrı çalışır. Yüklü Edge ile:

```powershell
$env:E2E_BROWSER_CHANNEL = 'msedge'; pnpm --filter "@postrota/web" test:e2e
```

Yüklü tarayıcı yoksa önce `pnpm --filter "@postrota/web" exec playwright install chromium` çalıştır ve değişkeni verme.

## Production

Kurulum, yedekleme, güncelleme ve izleme: [DEPLOYMENT.md](DEPLOYMENT.md)

## Sunucuda gerçek gönderim testi

`scripts/server-test.example.json` dosyasını kök klasöre `server-test.json` adıyla kopyala ve doldur (git'e girmez). Sonra:

```bash
docker run --rm -v "$PWD:/app:ro" -w /app node:22-bookworm-slim node scripts/server-test.mjs
```

Betik sağlayıcıyı, domaini ve projeyi kurar, kendi adresine **bir gerçek e-posta** gönderir ve sonucu yazar. İlk çalıştırmada eklenecek DNS kaydını söyleyip durur; kaydı ekleyip yeniden çalıştır. Domainin sağlayıcının kendi panelinde de doğrulanmış olması gerekir. İş bitince `server-test.json` dosyasını sil.

Her sağlayıcının istediği alanlar panelde ve `GET /manage/v1/orgs/:orgId/providers/types` yanıtında yazar. Örnek:

| `type`            | `config`                                                                                                                                         | `credentials`                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `resend`, `brevo` | `{}`                                                                                                                                             | `apiKey`                                                                |
| `oracle`          | `region`, `compartmentId`                                                                                                                        | `tenancyId`, `userId`, `fingerprint`, `privateKey` (satır sonları `\n`) |
| `generic_smtp`    | `host`, `port`, `security` (`tls`, `starttls`, `none`); geri dönenler için `bounceAddress`, `imapHost`, `imapPort`, `imapSecurity`, `imapFolder` | `username`, `password`; farklıysa `imapUsername`, `imapPassword`        |

## Kurumsal ağ

Ağ TLS trafiğini kendi sertifikasıyla açıyorsa kurulum `self-signed certificate` hatası verir. Kök sertifikayı PEM olarak `.certs/ca.pem` dosyasına koy, `.env` içinde `EXTRA_CA_FILE=./.certs/ca.pem` yaz ve kurulumdan önce:

```powershell
$env:NODE_EXTRA_CA_CERTS = "$PWD\.certs\ca.pem"
```

## Dokümanlar

[Mimari](ARCHITECTURE.md) · [Veritabanı](DATABASE_DESIGN.md) · [API](API_DESIGN.md) · [Güvenlik](SECURITY.md) · [Kurulum](DEPLOYMENT.md) · [SDK](packages/sdk/README.md) · [Plan](DEVELOPMENT_PLAN.md) · [İlerleme](PROGRESS.md)

## Lisans

[AGPL-3.0](LICENSE). Değiştirip ağ üzerinden hizmet olarak sunarsan kaynak kodunu kullanıcılarına açman gerekir. [SDK](packages/sdk/LICENSE) ise MIT lisanslıdır, kendi uygulamanda serbestçe kullanabilirsin.
