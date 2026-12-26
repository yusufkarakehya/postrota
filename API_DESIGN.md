# API Tasarımı

İki ayrı yüzey vardır. Birinin kimliği diğerinde geçmez.

| Yüzey           | Yol          | Kimlik           |
| --------------- | ------------ | ---------------- |
| Gönderim API'si | `/v1`        | Proje API key'i  |
| Yönetim API'si  | `/manage/v1` | Kullanıcı JWT'si |

Swagger: `/docs` (production'da varsayılan olarak kapalı).

## Ortak kurallar

- JSON, UTC ISO 8601 zaman.
- Listeler cursor kullanır: `?limit=50&cursor=...` → `{ "data": [], "nextCursor": null }`
- Her yanıtta `X-Request-Id` bulunur.
- Bilinmeyen alanlar 400 döner.

```json
{ "error": { "code": "validation_failed", "message": "...", "details": [], "requestId": "..." } }
```

| HTTP | Kodlar                                                                                             |
| ---- | -------------------------------------------------------------------------------------------------- |
| 400  | `validation_failed`                                                                                |
| 401  | `unauthenticated`, `invalid_credentials`, `refresh_conflict`                                       |
| 403  | `forbidden`, `insufficient_scope`, `registration_disabled`, `sender_not_allowed`, `project_paused` |
| 404  | `not_found` (yetkisiz tenant dahil)                                                                |
| 409  | `conflict`, `last_owner`, `idempotency_conflict`, `not_cancellable`                                |
| 413  | `payload_too_large`                                                                                |
| 422  | `recipient_suppressed`, `template_error`                                                           |
| 429  | `rate_limited`, `quota_exceeded` (projenin kendi sınırı); `Retry-After` ile                        |

## Yönetim API'si

### Kimlik

```
GET  /manage/v1/auth/options             Kayıt ve şifre sıfırlama açık mı
POST /manage/v1/auth/forgot-password     Hesap olmasa da aynı yanıt
POST /manage/v1/auth/reset-password
POST /manage/v1/auth/register            Kayıt açıksa kullanıcı + organizasyon
POST /manage/v1/auth/login               Oturum ya da { verification: { token, emailSent } }
POST /manage/v1/auth/login/verify        { token, code, trustDevice }
POST /manage/v1/auth/refresh             Cookie ile
POST /manage/v1/auth/logout
GET  /manage/v1/auth/me
POST /manage/v1/auth/change-password
POST /manage/v1/auth/accept-invitation
```

### Organizasyon

```
GET|POST     /manage/v1/orgs
GET|PATCH    /manage/v1/orgs/:orgId
GET          /manage/v1/orgs/:orgId/members
PATCH|DELETE /manage/v1/orgs/:orgId/members/:memberId
GET|POST     /manage/v1/orgs/:orgId/invitations
DELETE       /manage/v1/orgs/:orgId/invitations/:invitationId
GET          /manage/v1/orgs/:orgId/audit-logs
```

Sistem e-postası ayarlıysa davet e-postayla gider. Değilse bağlantı bir kez yanıtta döner, davet eden kişi iletir.

### Proje ve API key

```
GET|POST         /manage/v1/orgs/:orgId/projects
GET|PATCH|DELETE /manage/v1/orgs/:orgId/projects/:projectId
GET|POST         /manage/v1/orgs/:orgId/projects/:projectId/api-keys
DELETE           /manage/v1/orgs/:orgId/projects/:projectId/api-keys/:keyId
POST             /manage/v1/orgs/:orgId/projects/:projectId/api-keys/:keyId/rotate
```

`DELETE project` arşivler; key'leri çalışmaz, kayıtlar kalır.

### Sistem

```
GET /health/live     Süreç ayakta mı
GET /health/ready    PostgreSQL ve Redis erişilebilir mi
GET /metrics         Prometheus, METRICS_TOKEN ile
GET|PUT|DELETE /manage/v1/system/email   Postrota'nın kendi e-postaları hangi projeden gitsin
```

### Sağlayıcı, domain ve gönderici

```
GET|POST         /manage/v1/orgs/:orgId/providers
GET|PATCH|DELETE /manage/v1/orgs/:orgId/providers/:providerId
POST             /manage/v1/orgs/:orgId/providers/:providerId/verify       Bağlantıyı dener
POST             /manage/v1/orgs/:orgId/providers/:providerId/test-email   Gerçek e-posta gönderir
PUT              /manage/v1/orgs/:orgId/providers/:providerId/quota        Sınırlar ve ücret
POST             /manage/v1/orgs/:orgId/providers/:providerId/usage        Sayacı düzeltir
POST             /manage/v1/orgs/:orgId/providers/:providerId/remote-quota Sağlayıcı bildiriyorsa
POST             /manage/v1/orgs/:orgId/providers/:providerId/reset-circuit
POST             /manage/v1/orgs/:orgId/providers/:providerId/webhook-secret
GET|POST         /manage/v1/orgs/:orgId/domains
GET|PATCH|DELETE /manage/v1/orgs/:orgId/domains/:domainId
POST             /manage/v1/orgs/:orgId/domains/:domainId/check            SPF, DKIM, DMARC durumu
POST             /manage/v1/orgs/:orgId/domains/:domainId/verify           TXT kaydına bakar
PUT              /manage/v1/orgs/:orgId/domains/:domainId/providers        { "ids": [] }
GET|POST         /manage/v1/orgs/:orgId/senders
PATCH|DELETE     /manage/v1/orgs/:orgId/senders/:senderId
PUT              /manage/v1/orgs/:orgId/projects/:projectId/providers      { "ids": [] }
PUT              /manage/v1/orgs/:orgId/projects/:projectId/senders        { "ids": [] }
```

`PUT` listenin tamamını değiştirir. Sağlayıcı bilgileri yazılır ama hiçbir yanıtta dönmez.

Bir sağlayıcının bir e-postayı gönderebilmesi için etkin olması, projeye atanması ve gönderen domain için listelenmesi gerekir.

### İzleme ve içerik

```
GET              /manage/v1/orgs/:orgId/overview | stats | queues
GET              /manage/v1/orgs/:orgId/emails  /emails/export  /emails/:emailId
POST             /manage/v1/orgs/:orgId/emails/:emailId/cancel | retry | resolve
GET|POST         /manage/v1/orgs/:orgId/routing-rules        PUT|DELETE .../:ruleId
GET|POST         /manage/v1/orgs/:orgId/suppressions         DELETE .../:suppressionId
GET|POST         /manage/v1/orgs/:orgId/templates            GET|PATCH|DELETE .../:templateId
PUT|DELETE       /manage/v1/orgs/:orgId/templates/:templateId/drafts/:locale
POST             /manage/v1/orgs/:orgId/templates/:templateId/drafts/:locale/publish
GET|POST         /manage/v1/orgs/:orgId/webhooks             PATCH|DELETE .../:webhookId
POST             /manage/v1/orgs/:orgId/webhooks/:webhookId/rotate-secret | test
GET              /manage/v1/orgs/:orgId/webhooks/:webhookId/deliveries
```

`resolve`, `unknown` durumundaki e-postanın gerçekte gidip gitmediğini senin söylemendir.

## Gönderim API'si

```
POST /v1/emails              202 { "id": "...", "status": "queued" }
POST /v1/emails/batch        En fazla 100 e-posta; her birinin sonucu ayrı döner
GET  /v1/emails              ?status= &to=
GET  /v1/emails/:id          Denemeler ve olaylarla birlikte, içerik hariç
POST /v1/emails/:id/cancel   Yalnızca henüz gönderilmemişse
GET  /v1/templates           /v1/templates/:key
POST /v1/templates           Oluşturur veya yeni sürüm ekler
GET  /v1/project  /v1/domains  /v1/senders  /v1/usage  /v1/statistics
```

```json
{
  "from": "Postrota <noreply@example.com>",
  "to": ["a@example.net"],
  "subject": "Merhaba",
  "html": "<p>Merhaba</p>",
  "text": "Merhaba",
  "priority": "high"
}
```

İçerik yerine şablon: `"template": { "key": "welcome", "locale": "tr", "data": {} }`

İsteğe bağlı: `cc`, `bcc`, `replyTo`, `headers`, `tags`, `metadata`, `priority` (`high`, `normal`, `bulk`), `category` (`transactional`, `marketing`), `attachments`, `scheduledAt` (en fazla 30 gün sonrası), `providerId`.

- Toplam en fazla 50 alıcı, ekler en fazla 10 MB.
- `marketing` tek alıcıya gider ve tek tıkla abonelikten çıkma bağlantısı taşır.
- `202` yalnızca "kuyruğa alındı" demektir, teslim edildi demek değildir.

**Idempotency:** Aynı proje, aynı `Idempotency-Key` ve aynı gövde ilk yanıtı döner. Gövde farklıysa 409 döner.

## Webhook'lar

**Postrota'dan uygulamana:** `email.accepted`, `email.delivered`, `email.bounced` gibi olaylar POST edilir. İmza [Standard Webhooks](https://www.standardwebhooks.com) biçimindedir (`webhook-id`, `webhook-timestamp`, `webhook-signature`); SDK'daki `verifyWebhook` doğrular. 2xx dışındaki yanıtlar artan aralıklarla 10 kez denenir. Aynı olay birden fazla gelebilir.

**Sağlayıcıdan Postrota'ya:** `POST /webhooks/providers/:providerId`. Adresi ve gizli anahtarı panel gösterir.

## Scope'lar

`emails:send`, `emails:read`, `templates:read`, `templates:write`, `domains:read`, `stats:read`
