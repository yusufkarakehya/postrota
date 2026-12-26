# Postrota Mimarisi

Postrota, birden fazla e-posta sağlayıcısını tek REST API arkasında birleştiren bir e-posta orkestrasyon platformudur. SMTP sunucusu değildir.

## Bileşenler

```
Uygulamalar ──API key──▶ API (NestJS) ──▶ PostgreSQL (kayıt + outbox)
Dashboard ───JWT──────▶      │                  │
                             ▼                  ▼
                           Redis ◀── BullMQ ── Worker ──▶ Sağlayıcılar
                       (kota, limit)              ▲
                                  Sağlayıcı webhook'ları (API üzerinden)
```

| Parça                      | Görev                                                         |
| -------------------------- | ------------------------------------------------------------- |
| `apps/api`                 | Yönetim ve gönderim API'si, sağlayıcı webhook'larını alma     |
| `apps/worker`              | Kuyruk, gönderim, olay işleme, webhook teslimi, temizlik      |
| `apps/web`                 | Yönetim paneli (Next.js)                                      |
| `packages/database`        | Prisma şeması, migration, tenant bağlamı                      |
| `packages/shared`          | İzinler, scope'lar, kripto, kota hesabı, hata kodları, izleme |
| `packages/email-providers` | Sağlayıcı adapter'ları                                        |
| `packages/email-templates` | Şablon motoru ve hazır şablonlar                              |
| `packages/sdk`             | TypeScript SDK                                                |

Panelin tipleri `@postrota/api/contract` üzerinden doğrudan API servislerinden türetilir; ayrı bir tip paketi yoktur.

## Kararlar

| Karar                                     | Gerekçe                                                                                 |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| PostgreSQL (ilk dokümandaki MySQL yerine) | Row-level security ile tenant ayrımı veritabanında da uygulanır.                        |
| Modüler monolith + ayrı worker            | Tek geliştirici için işletmesi kolay; gönderim yükü bağımsız ölçeklenir.                |
| UUIDv7 kimlikler                          | Zamana göre sıralıdır: cursor pagination ve ileride kimliğe göre partition mümkün olur. |
| Transactional outbox                      | "Veritabanına yazıldı ama kuyruğa girmedi" durumu oluşmaz.                              |
| PostgreSQL asıl kaynak, Redis hız katmanı | Redis kaybolursa kuyruk ve sayaçlar veritabanından yeniden kurulur.                     |

## Tenant ayrımı

İki katman vardır:

1. **Uygulama:** `/orgs/:orgId` rotaları üyelik ve izin kontrolünden geçer. Üye olmayana 404 döner.
2. **Veritabanı:** Uygulama, superuser olmayan `postrota_app` rolüyle bağlanır. Tenant tablolarında RLS zorunludur. `withTenant(orgId, fn)` transaction içinde `app.org_id` değerini ayarlar. Bağlam ayarlanmamışsa sorgu **sıfır satır** döner.

Giriş, API key arama ve outbox gibi tenant'ı henüz bilinmeyen işler `withSystem(fn)` kullanır. Bu işaret unutulmuş `where` koşullarına karşı korur; uygulamanın bağlantısını tamamen ele geçirmiş bir saldırgana karşı korumaz.

## Gönderim akışı

1. API key, gönderici yetkisi, idempotency, engel listesi ve projenin sınırı kontrol edilir; şablon işlenir.
2. `Email` ve `OutboxEvent` aynı transaction'da yazılır, `202 queued` döner.
3. Outbox aktarıcısı işi BullMQ'ya koyar. `jobId = emailId-deneme` olduğu için çift aktarım zararsızdır.
4. Worker e-postayı kilitler, sağlayıcı seçer, kota rezerve eder ve **göndermeden önce** `EmailAttempt` kaydını açar.
5. Sonuç sınıflandırılır; tamamlanır, yeniden denenir ya da belirsiz işaretlenir.

Zamanlanmış ve ertelenmiş e-postalar outbox'ta `availableAt` ile bekler, ayrı bir zamanlayıcı yoktur. Teslim edilemeyenler (`failed`, `unknown`) panelde listelenir; ayrı bir dead-letter kuyruğu tutulmaz.

### Kurtarma

- **Worker gönderirken ölürse:** kilit süresi (`SEND_TIMEOUT_SECONDS` × 4) dolunca deneme belirsiz sayılır. Sağlayıcı idempotent ise (şu an yalnızca Resend) aynı anahtarla tekrar istenir, değilse e-posta `unknown` olur.
- **Redis verisini kaybederse:** zamanı bir dakikadan fazla geçmiş e-postalar veritabanından yeniden kuyruğa konur.

### Durum makinesi

`queued | scheduled → processing → accepted → delivered | bounced | complained`

- `processing → deferred → processing`: geçici hata
- `processing → unknown`: sağlayıcının kabul edip etmediği bilinmiyor
- `processing → failed | rejected`: kalıcı hata
- `queued | scheduled → cancelled`
- `delivered → complained` geçerlidir; `delivered → accepted` gibi geriye dönüşler yok sayılır.
- `opened` ve `clicked` durum değil, olaydır.

## Sağlayıcı seçimi

Önce **eleme**, sonra **sıralama** yapılır.

1. Eleme: aktiflik, organizasyon ve proje yetkisi, domain doğrulaması, gönderici, yetenekler (ek, boyut, header), circuit breaker, ücretli gönderim izni.
2. Sıralama: `priority`, `round_robin`, `weighted_round_robin`, `quota`, `cost`. İstekte sağlayıcı belirtilmişse yalnızca o kullanılır.
3. Sıradaki adayda kota rezerve edilir; dolmuşsa sonrakine geçilir.
4. Aday kalmazsa e-posta en yakın kota sıfırlanmasına ertelenir. Uygun hiçbir sağlayıcı tanımlı değilse `failed` olur.

Kural önceliği: istekteki `providerId` > domain ve proje > domain > proje > organizasyon > projenin kendi ayarı.

## Kota yönetimi

- Saatlik, günlük ve aylık sayaçlar Redis'tedir. Tek bir Lua script'i bütün pencereleri kontrol eder ve **hepsini birden** artırır; paralel worker'lar limiti aşamaz.
- Pencere anahtarı sağlayıcının sıfırlama saat dilimine göre hesaplanır.
- E-postayı aynı anda tek worker işleyebildiği için bir deneme bir kez sayılır. Worker rezervasyondan hemen sonra ölürse kota pencere sonuna kadar biraz eksik görünür; aşılmaz.
- Kesin başarısızlıkta sağlayıcı kuralı izin veriyorsa bırakılır. **Belirsiz sonuçta bırakılmaz.**
- Kota alıcı sayısına göre düşer (`to + cc + bcc`), çünkü sağlayıcıların çoğu böyle sayar.
- Kalıcı sayım `ProviderUsage` tablosundadır ve her rezervasyonda büyük olan sayı geçerlidir. Redis boşalırsa sayaç buradan kurulur.
- Ücretli gönderim varsayılan olarak **kapalıdır**.

## Failover

| Hata                                 | Davranış                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------- |
| Ağ hatası, istek gitmeden            | Başka sağlayıcıya geç                                                                         |
| 429, kota doldu                      | Başka sağlayıcıya geç                                                                         |
| 5xx, sağlayıcı açıkça reddetti       | Bekle ve dene, sonra başka sağlayıcı                                                          |
| Kimlik, domain veya gönderici hatası | Sağlayıcıyı işaretle, başkasına geç                                                           |
| Geçersiz alıcı, içerik reddi         | Dur, kalıcı hata                                                                              |
| İstek gittikten sonra timeout        | İdempotent sağlayıcıda aynı anahtarla tekrar; diğerlerinde `unknown`, **otomatik tekrar yok** |

Bekleme süresi üstel artar ve rastgele sapma içerir. Circuit breaker açılan sağlayıcıyı süre dolunca tek deneme ile yoklar.

**Exactly-once garantisi yoktur.** Postrota belirsizlikte tekrar göndermek yerine durmayı seçer: çift e-posta riskini azaltır, karşılığında bazı e-postalar elle karar bekler.

## Webhook ve olaylar

- Sağlayıcının bildirimi doğrulanıp outbox'a yazılır, worker uygular. Böylece istek hızlı biter ve bildirim kaybolmaz.
- Generic SMTP bildirim göndermez. Worker, ayarlanmışsa posta kutusunu dakikada bir okur ve geri dönen e-postaları aynı olaylara çevirir. Çalışan worker'lardan yalnızca biri okur.
- Olaylar `dedupeKey` ile tekildir; sırası bozuk gelen olay durumu geriye götürmez.
- Kalıcı bounce, şikâyet ve abonelikten çıkma alıcıyı engel listesine ekler.
- Uygulamalara giden webhook'lar olayla aynı transaction'da kaydedilir ve en az bir kez teslim edilir.

## Varsayımlar

- Panel, yönetim API'sine kendi adresi üzerinden (`/manage`) ulaşır. Refresh cookie'si bu yüzden `SameSite=Strict` kalabilir ve CORS gerekmez.
- İlk kullanım tek organizasyondur, kayıt varsayılan olarak kapalıdır.
- Sağlayıcı koşullarını aşmak için çoklu hesap mekanizması yapılmaz.
