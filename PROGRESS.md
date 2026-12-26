# İlerleme

Son güncelleme: 26.12.2026

| Aşama                 | Durum                                                |
| --------------------- | ---------------------------------------------------- |
| 1. Temel              | Tamamlandı                                           |
| 2. E-posta motoru     | Kod tamam, gerçek sağlayıcı testi bekliyor           |
| 3. Akıllı yönlendirme | Tamamlandı                                           |
| 4. Panel              | Tamamlandı                                           |
| 5. İleri özellikler   | Kod tamam, gerçek sağlayıcı bildirimi testi bekliyor |
| 6. Production         | Yerelde denendi, sunucuda kurulmadı                  |

## Yapılanlar

- **Temel:** monorepo, RLS ile tenant ayrımı, giriş, davet, roller, proje, API key, audit log
- **Motor:** outbox, üç öncelik kuyruğu, yeniden deneme, belirsiz sonuç, çökmeden kurtarma
- **Yönlendirme:** beş strateji, kurallar, atomik kota, hız sınırı, circuit breaker, ücretli gönderim engeli
- **Sağlayıcılar:** Amazon SES, Brevo, MailerSend, Mailjet, Mailtrap, Oracle, Postal, Resend, SendGrid, SMTP2GO, Generic SMTP, geliştirme için sahte sağlayıcı
- **İçerik:** sürümlü ve çok dilli şablonlar, ekler, zamanlama, toplu gönderim, abonelikten çıkma, engel listesi
- **Webhook:** sağlayıcılardan teslim bildirimi, uygulamalara imzalı olaylar
- **Panel:** 16 sayfa, açık ve koyu tema, telefon görünümü
- **SDK:** `@bitig/sdk`
- **Production:** Docker imajları, Traefik örneği, yedekleme ve geri yükleme, Prometheus, OpenTelemetry

## Doğrulama

26 Aralık 2026'da denenenler:

- 279 birim ve entegrasyon testi, gerçek PostgreSQL ve Redis ile
- Panelin 11 tarayıcı testi, Edge ile
- Production kurulumu gerçek Traefik arkasında, yerelde HTTP ile: yönlendirme, güvenli cookie, sahte `X-Forwarded-For`, panelin veritabanına ulaşamaması
- Bu kurulumdan yerel bir posta kutusuna SMTP ile tek e-posta, doğru Türkçe karakterlerle
- Yedek alma, bozuk yedeğin reddi ve sağlam yedeğin geri yüklenmesi
- Gönderim sırasında öldürülen worker: e-posta bir kez gitti, sonucu `unknown` oldu, yeniden gönderilmedi
- ARM64 imajları: dördü de emülasyonla derlendi, şifre özetleme denendi

Güvenlik için kod Codex ve Agy ile de incelendi; doğrulanan bulgular düzeltildi. En önemlisi, sistem e-postalarını gönderen kuruluşun yöneticisi şifre sıfırlama bağlantılarını kendi sunucusuna yönlendirebiliyordu.

## Doğrulanmayanlar

- **Hiçbir gerçek sağlayıcıyla gönderim yapılmadı ve gerçek bildirim alınmadı.** Adapter'lar resmi dokümana göre yazıldı, yanıtlar taklit edildi.
- Gerçek alan adı, Let's Encrypt sertifikası ve gerçek bir sunucu denenmedi.
- SMTP2GO'nun hata metinleri SMTP için belgelenmiş; API'nin aynı metinleri döndürdüğü gerçek hesapla görülmedi. Tanınmayan metin geçici hata sayılır.
- Yük testi yapılmadı.

## Bilinen eksikler

- İki adımlı doğrulama yok
- İçerik ve ekler saklama süresi boyunca veritabanında şifresiz
- SDK npm'de yayımlanmadı
