# Veritabanı Tasarımı

PostgreSQL 17. Şemanın kaynağı [schema.prisma](packages/database/prisma/schema.prisma) dosyasıdır; burada yalnızca nedenler yazar.

## İlişkiler

```
Organization ─┬─ OrganizationMember ── User ── RefreshToken, LoginCode, TrustedDevice
              │         └── Role ── RolePermission ── Permission
              ├─ Invitation
              ├─ Project ─┬─ ApiKey
              │           ├─ ProjectProvider ── Provider ─┬─ ProviderCredential
              │           ├─ ProjectSender ─── Sender     ├─ ProviderQuota / ProviderUsage
              │           ├─ EmailTemplate ── Version     └─ ProviderHealth / ProviderMailbox
              │           ├─ Webhook ── WebhookDelivery
              │           └─ Email ─┬─ EmailAttempt ── Provider
              │                     ├─ EmailEvent
              │                     └─ EmailAttachment
              ├─ Domain ─┬─ Sender
              │          └─ DomainProviderVerification ── Provider
              ├─ RoutingRule ── RoutingRuleProvider ── Provider
              ├─ SuppressionEntry
              ├─ OutboxEvent
              └─ AuditLog
```

## Kurallar

- Tenant verisi taşıyan **her** tabloda `organizationId` bulunur, alt tablolar dahil. RLS politikası join'e ihtiyaç duymaz.
- Yeni tenant tablosunun migration'ı `SELECT enable_tenant_isolation('tablo');` çağırmalıdır. Unutulursa test kırılır.
- Kimlikler UUIDv7, zamanlar `timestamptz` (UTC).
- `postrota` rolü tabloların sahibidir ve yalnızca migration çalıştırır. `postrota_app` uygulamanın rolüdür; audit log'u değiştiremez ve silemez, rolleri yalnızca okur.
- Foreign key'ler RLS'e takılmaz. Bu yüzden kullanıcıdan gelen her kimlik önce tenant bağlamında okunur, sonra ilişkilendirilir.

## Tekillik

| Kısıt                                               | Neyi önler                                  |
| --------------------------------------------------- | ------------------------------------------- |
| `Email(projectId, idempotencyKey)`                  | Aynı isteğin iki kez kabul edilmesi         |
| `Email(messageId)`                                  | Aynı Message-ID'nin iki e-postaya verilmesi |
| `EmailAttempt(emailId, number)`                     | İki worker'ın aynı denemeyi başlatması      |
| `EmailEvent(dedupeKey)`                             | Aynı bildirimin iki kez işlenmesi           |
| `SuppressionEntry(organizationId, email, scopeKey)` | Yinelenen engel kaydı                       |

`EmailAttempt(providerId, providerMessageId)` bilerek tekil değildir: idempotent sağlayıcı, tekrarlanan isteğe aynı kimliği döner.

## Gönderim alanları

- `Email.nextActionAt`: bekleyen e-postanın zamanı, işlenen e-postanın kilit bitişi; iş bitince boştur.
- `Email.contentCiphertext`: gövde ve header'ların şifreli hâli, `contentKeyVersion` ile. Message-ID'ye bağlıdır, başka satıra kopyalanınca açılmaz.
- `ProviderMailbox`: IMAP kutusunda okunan son ileti. `uidValidity` değişirse kutunun sonundan başlanır.
- `OutboxEvent` satırları kuyruğa aktarılınca silinir, tablo küçük kalır.

## Büyüyen tablolar

- `emails` listesi `(projectId, id)` ve `(organizationId, status, id)` index'leriyle cursor üzerinden okunur, OFFSET kullanılmaz.
- Alıcı araması `to` dizisindeki GIN index'ini kullanır.
- Gövdeler saklama süresi dolunca boşaltılır, kayıt kalır.
- Partition **şimdilik yok**. On milyonlarca satıra yaklaşıldığında `emails` UUIDv7 kimliğine göre bölünebilir; birincil anahtar ve foreign key'ler değişmez.
- Panel istatistikleri doğrudan `emails` tablosundan, tarih aralığıyla sınırlı okunur. Milyonlarca satırda yavaşlarsa saatlik özet tablosu eklenmelidir.

## Migration

Şema değişince SQL farkını üret, yeni bir klasöre koy ve gözden geçir:

```powershell
$env:SHADOW_DATABASE_URL = 'postgresql://postrota:postrota_owner_dev@localhost:55440/postrota_shadow'
pnpm --filter "@postrota/database" db:diff
```

Shadow veritabanı boş olmalıdır. Yeni kurulumda kendiliğinden açılır, eskisinde `createdb` ile bir kez açılır.
