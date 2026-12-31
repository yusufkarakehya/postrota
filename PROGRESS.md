# İlerleme

Son güncelleme: 26.12.2026

| Aşama                 | Durum      |
| --------------------- | ---------- |
| 1. Temel              | Tamamlandı |
| 2. E-posta motoru     | Tamamlandı |
| 3. Akıllı yönlendirme | Tamamlandı |
| 4. Panel              | Tamamlandı |
| 5. İleri özellikler   | Tamamlandı |
| 6. Production         | Tamamlandı |

## Yapılanlar

- **Temel:** monorepo, RLS ile tenant ayrımı, giriş, davet, roller, proje, API key, audit log
- **Motor:** outbox, üç öncelik kuyruğu, yeniden deneme, belirsiz sonuç, çökmeden kurtarma
- **Yönlendirme:** beş strateji, kurallar, atomik kota, hız sınırı, circuit breaker, ücretli gönderim engeli
- **Sağlayıcılar:** Amazon SES, Brevo, MailerSend, Mailjet, Mailtrap, Oracle, Postal, Resend, SendGrid, SMTP2GO, Generic SMTP, geliştirme için sahte sağlayıcı
- **İçerik:** sürümlü ve çok dilli şablonlar, ekler, zamanlama, toplu gönderim, abonelikten çıkma, engel listesi
- **Webhook:** sağlayıcılardan teslim bildirimi, Generic SMTP için IMAP kutusundan geri dönenler, uygulamalara imzalı olaylar
- **Güvenlik:** e-posta koduyla iki adımlı giriş, şifreli e-posta içeriği ve ekler, şifre isteyen Redis
- **Panel:** 16 sayfa, açık ve koyu tema, telefon görünümü
- **SDK:** `@postrota/sdk`
- **Production:** Docker imajları, Traefik örneği, yedekleme ve geri yükleme, Prometheus, OpenTelemetry

## Sağlayıcı notları

- Oracle dokümanı bildirimin tek kayıt mı liste mi geldiğini ve imza doğrulamasını anlatmıyor. İkisi de kabul edilir, güvenlik adresteki gizli anahtara dayanır.
- SMTP2GO'nun hata metinleri SMTP için belgelenmiş. Tanınmayan metin geçici hata sayılır.

## Bilinen eksikler

- SDK npm'de yayımlanmadı
