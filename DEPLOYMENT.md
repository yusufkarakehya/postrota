# Sunucuya kurulum

Gerekenler: Docker ve Compose eklentisi, iki alan adı (panel ve API), 80 ve 443 portları.

## 1. Ayarlar

```bash
cp .env.production.example .env && chmod 600 .env
```

Boş alanları doldur. `ENCRYPTION_KEYS` değerini sunucunun **dışında** da sakla: kaybolursa kayıtlı sağlayıcı şifreleri açılamaz, bekleyen e-postalar da gönderilemez. `REDIS_PASSWORD` zorunludur; adresin içine yazıldığı için yalnızca harf ve rakam kullan.

## 2. Traefik

Sunucuda Traefik zaten çalışıyorsa bu adımı atla. Bağlı olduğu ağın adını `TRAEFIK_NETWORK` içine yaz; `websecure` girişi tanımlı olmalı. Sertifika için router'da `certresolver` kullanmıyorsan `TRAEFIK_CERT_RESOLVER=` satırını boş bırak.

```bash
docker network create traefik
ACME_EMAIL=sen@example.com docker compose -f infrastructure/traefik/compose.yml up -d
```

## 3. Başlat

```bash
docker compose -f compose.prod.yml up -d --build --wait
```

Migration ve ilk yönetici kendiliğinden kurulur. Veriler `data/` klasöründe durur (`DATA_DIR` ile değişir); bu klasörü silme, elle düzenleme. PostgreSQL ve Redis dışarıya port açmaz. ARM64 sunucuda imajlar aynı komutla, sunucunun üzerinde derlenir.

## 4. Gerçek gönderimi dene

[README'deki](README.tr.md#sunucuda-gerçek-gönderim-testi) betiği çalıştır ya da panelden sağlayıcı ekleyip "Deneme e-postası gönder" de.

Şifre sıfırlama ve davet e-postaları için panelde **Ayarlar** sayfasından bir proje ve gönderici seç. Birden fazla kuruluş varsa bunun için ayrı bir kuruluş kullan; nedeni [SECURITY.md](SECURITY.md#yetki) içinde. Seçene kadar davet bağlantısını kişiye sen iletirsin.

Bu ayar yapılınca girişte e-posta kodu da sorulmaya başlar. **Paneli internete açmadan önce yap.** E-posta çalışmadığı için giremiyorsan 15 dakika geçerli, tek kullanımlık kod üret:

```bash
docker compose -f compose.prod.yml exec api node dist/login-code.js sen@example.com
```

Bu kod da şifreden sonra sorulur, şifrenin yerine geçmez.

## Oracle teslim bildirimi

1. Panelde Oracle sağlayıcısının menüsünden **Teslim bildirimleri**'ni aç, sır oluştur ve çıkan adresi kopyala.
2. Oracle konsolunda e-posta alan adının **Outbound Relayed** logunu aç.
3. Bir Notifications konusu oluştur, 1. adımdaki adresi **HTTPS (Custom URL)** aboneliği olarak ekle. Postrota aboneliği kendiliğinden onaylar.
4. Connector Hub'da kaynağı bu log, hedefi bu konu olan bir bağlantı kur. İleti biçimi olarak ham (raw) biçimi seç.

Oracle adresin geçerli bir sertifikayla HTTPS üzerinden açılmasını ister.

## SMTP geri dönüşleri

Generic SMTP sağlayıcısının ayarlarına bir **IMAP sunucusu** yaz. Ulaşmayan e-postalar **Geri dönüş adresi**'ne, boşsa gönderenin adresine döner; IMAP hesabı o adresin kutusu olmalıdır. Kutu dakikada bir okunur, içinde hiçbir şey değişmez. İlk okumadan önce gelmiş iletilere bakılmaz.

## Cloudflare

`TRUST_PROXY_HOPS=2` yap ve sunucuya yalnızca Cloudflare IP'lerinden erişime izin ver. Yanlış değer IP bazlı sınırları etkisizleştirir.

## Yedek

```bash
./scripts/backup.sh
```

`backups/` klasörüne tek dosya yazar, 14 günden eskileri siler (`KEEP_DAYS`, `BACKUP_DIR` ile değişir). Her gece için crontab satırı:

```
0 3 * * * /srv/postrota/scripts/backup.sh >> /var/log/postrota-backup.log 2>&1
```

Dosya kişisel veri içerir; şifreleyip başka bir makineye kopyala. Aynı diskteki yedek disk arızasında işe yaramaz.

### Google Drive ve benzeri (rclone)

Sunucuda rclone kullanan ortak bir yedekleme imajın varsa (`/opt/yedekleme`, ayarı `/opt/rclone`) `.env` içinde şunu yaz:

```
COMPOSE_FILE=compose.prod.yml:compose.backup.yml
```

İmaj bu depoda yoktur; beklediği ayarlar [compose.backup.yml](compose.backup.yml) içindedir. Bu yolu kullanıyorsan yukarıdaki crontab satırına gerek yok. `ENCRYPTION_KEYS` bu yedekte de yoktur. Geri yüklemeden önce `web`, `api` ve `worker` servislerini durdur, sonra `up -d` çalıştır.

### Geri dönmek

```bash
./scripts/restore.sh backups/postrota-20270101T030000Z.dump
```

Yedek önce yeni bir veritabanına açılır; açılmazsa çalışan sisteme dokunulmaz. Eski veritabanı silinmez, `postrota_before_...` adıyla kalır.

Yedekten sonra gönderilmiş e-postalar yedekte hâlâ "kuyrukta" görünebilir ve **yeniden gönderilebilir**. Yedeğin tarihi ne kadar yeniyse bu risk o kadar küçüktür.

## Güncelleme

```bash
./scripts/backup.sh && git pull && docker compose -f compose.prod.yml up -d --build --wait
```

## İzleme

- **Sağlık:** API `/health/ready`, worker `:4101/health/ready` (yalnızca iç ağ).
- **Prometheus:** `METRICS_TOKEN` ver, API'de `/metrics` ve worker'da `:4101/metrics` adresini `Authorization: Bearer <token>` ile oku.
- **OpenTelemetry:** `OTEL_EXPORTER_OTLP_ENDPOINT` ver (OTLP/HTTP, ör. `http://collector:4318`). API istekleri, sağlayıcı çağrıları ve beklenmeyen hatalar iz olarak gider. OTLP kabul eden hata izleme servisleri de aynı adresle bağlanır; anahtar `OTEL_EXPORTER_OTLP_HEADERS` içine yazılır.
- **Log:** JSON olarak stdout'a yazılır, `docker compose logs` ile okunur.

## Büyütme

Worker sayısı artırılabilir; kota ve hız sınırı worker'lar arasında ortaktır:

```bash
docker compose -f compose.prod.yml up -d --scale worker=3
```

Yönetilen PostgreSQL kullanıyorsan migration'dan sonra `ALTER ROLE postrota_app LOGIN PASSWORD '...'` çalıştır.
