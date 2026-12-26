# Geliştirme Planı

Her aşama çalışan bir ürünle biter. Bitiş koşulu: build, tip kontrolü, lint, format ve testler temiz; README ve PROGRESS güncel.

## 1. Temel

Monorepo, şema, RLS, giriş, organizasyonlar, davetler, projeler, API key'ler, audit log, Docker.

## 2. E-posta motoru

- Şifreli sağlayıcı bilgileri, sağlayıcı arayüzü ve ortak hata sınıfları
- Fake, Generic SMTP, Oracle Cloud, Brevo, Resend adapter'ları (güncel resmi dokümanlardan)
- Domain ve gönderici kayıtları; doğrulanmamış göndericiyi reddetme
- `POST /v1/emails`, idempotency, listeleme, iptal
- Outbox, BullMQ, `apps/worker`, durum makinesi, temel retry, `unknown` sonucu

**Bitti sayılır:** Worker gönderim ortasında öldürüldüğünde e-posta kaybolmaz ve sessizce iki kez gönderilmez.

## 3. Akıllı yönlendirme

Beş strateji, Lua ile atomik kota, circuit breaker, failover, hız sınırı, ücretli gönderim engeli.

**Bitti sayılır:** 20 paralel worker, 100'lük kotada tam 100 gönderim yapar.

## 4. Panel

Next.js paneli: genel bakış, sağlayıcılar, projeler, e-posta kayıtları, domain ve DNS, kuyruklar, analiz. Yalnızca çalışan sayfalar menüde görünür.

## 5. İleri özellikler

Şablonlar, webhook'lar, suppression, zamanlanmış ve toplu gönderim, ekler, kalan sağlayıcılar, SDK.

## 6. Production

Güvenlik ve yük testi, Prometheus ve OpenTelemetry, yedekleme ve geri dönüş provası, ARM64 imaj denemesi, uçtan uca testler.
