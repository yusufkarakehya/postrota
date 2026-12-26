# Sunucuya kurulum

Gerekenler: Docker ve Compose eklentisi, iki alan adı (panel ve API), 80 ve 443 portları.

## 1. Ayarlar

```bash
cp .env.production.example .env && chmod 600 .env
```

Boş alanları doldur. `ENCRYPTION_KEYS` değerini sunucunun **dışında** da sakla: kaybolursa kayıtlı sağlayıcı şifreleri açılamaz.

## 2. Traefik

Sunucuda Traefik zaten çalışıyorsa bu adımı atla; `traefik` adlı ağa bağlı olması ve `websecure` girişinin tanımlı olması yeter.

```bash
docker network create traefik
ACME_EMAIL=sen@example.com docker compose -f infrastructure/traefik/docker-compose.yml up -d
```

## 3. Başlat

```bash
docker compose -f docker-compose.prod.yml up -d --build --wait
```

Migration ve ilk yönetici kendiliğinden kurulur. PostgreSQL ve Redis dışarıya port açmaz. ARM64 sunucuda imajlar aynı komutla, sunucunun üzerinde derlenir.

## 4. Gerçek gönderimi dene

[README'deki](README.md#sunucuda-gerçek-gönderim-testi) betiği çalıştır ya da panelden sağlayıcı ekleyip "Deneme e-postası gönder" de.

Şifre sıfırlama ve davet e-postaları için panelde **Ayarlar** sayfasından bir proje ve gönderici seç. Birden fazla kuruluş varsa bunun için ayrı bir kuruluş kullan; nedeni [SECURITY.md](SECURITY.md#yetki) içinde. Seçene kadar davet bağlantısını kişiye sen iletirsin.

## Cloudflare

`TRUST_PROXY_HOPS=2` yap ve sunucuya yalnızca Cloudflare IP'lerinden erişime izin ver. Yanlış değer IP bazlı sınırları etkisizleştirir.

## Yedek

```bash
./scripts/backup.sh
```

`backups/` klasörüne tek dosya yazar, 14 günden eskileri siler (`KEEP_DAYS`, `BACKUP_DIR` ile değişir). Her gece için crontab satırı:

```
0 3 * * * /srv/bitig/scripts/backup.sh >> /var/log/bitig-backup.log 2>&1
```

Dosya kişisel veri içerir; şifreleyip başka bir makineye kopyala. Aynı diskteki yedek disk arızasında işe yaramaz.

Geri dönmek için:

```bash
./scripts/restore.sh backups/bitig-20270101T030000Z.dump
```

Yedek önce yeni bir veritabanına açılır; açılmazsa çalışan sisteme dokunulmaz. Eski veritabanı silinmez, `bitig_before_...` adıyla kalır.

Yedekten sonra gönderilmiş e-postalar yedekte hâlâ "kuyrukta" görünebilir ve **yeniden gönderilebilir**. Yedeğin tarihi ne kadar yeniyse bu risk o kadar küçüktür.

## Güncelleme

```bash
./scripts/backup.sh && git pull && docker compose -f docker-compose.prod.yml up -d --build --wait
```

## İzleme

- **Sağlık:** API `/health/ready`, worker `:4101/health/ready` (yalnızca iç ağ).
- **Prometheus:** `METRICS_TOKEN` ver, API'de `/metrics` ve worker'da `:4101/metrics` adresini `Authorization: Bearer <token>` ile oku.
- **OpenTelemetry:** `OTEL_EXPORTER_OTLP_ENDPOINT` ver (OTLP/HTTP, ör. `http://collector:4318`). API istekleri, sağlayıcı çağrıları ve beklenmeyen hatalar iz olarak gider. OTLP kabul eden hata izleme servisleri de aynı adresle bağlanır; anahtar `OTEL_EXPORTER_OTLP_HEADERS` içine yazılır.
- **Log:** JSON olarak stdout'a yazılır, `docker compose logs` ile okunur.

## Büyütme

Worker sayısı artırılabilir; kota ve hız sınırı worker'lar arasında ortaktır:

```bash
docker compose -f docker-compose.prod.yml up -d --scale worker=3
```

Yönetilen PostgreSQL kullanıyorsan migration'dan sonra `ALTER ROLE bitig_app LOGIN PASSWORD '...'` çalıştır.
