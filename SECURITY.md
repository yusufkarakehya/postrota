# Güvenlik

## Kimlik doğrulama

- Şifreler Argon2id ile saklanır, en az 12 karakterdir.
- Şifreden sonra e-postayla gelen 6 haneli kod sorulur: 10 dakika geçerli, tek kullanımlık, en fazla 5 deneme. Kullanıcı bir cihaza 30 gün güvenebilir; şifre değişince bu güven kalkar. **Sistem e-postası ayarlanana kadar kod sorulmaz.**
- E-posta çalışmıyorsa sunucuya erişimi olan kişi tek kullanımlık kod üretebilir ([DEPLOYMENT.md](DEPLOYMENT.md#4-gerçek-gönderimi-dene)).
- Access token: JWT, 15 dakika. Her istekte kullanıcının durumu ve `tokenVersion` değeri kontrol edilir; şifre değişince eski token'lar hemen düşer.
- Refresh token: rastgele 256 bit, veritabanında yalnızca hash'i durur. `HttpOnly`, `SameSite=Strict` cookie ile taşınır ve her kullanımda değişir.
- Kullanılmış refresh token yeniden gelirse bütün oturum ailesi iptal edilir. İstisna: 10 saniye içindeki tekrar, eşzamanlı sekme sayılır; istek reddedilir ama oturum düşmez.
- Çıkış yapılınca refresh token hemen düşer; eldeki access token en fazla 15 dakika daha geçerlidir.
- Girişler IP ve e-posta bazında sınırlanır. Hata mesajı hesabın var olup olmadığını söylemez. Davetler kuruluş ve alıcı bazında sınırlıdır.

## API key

- Biçim: `prt_<açık kimlik>_<sır>`. Sır 256 bit rastgeledir, yalnızca SHA-256 hash'i saklanır ve bir kez gösterilir.
- Her key tek projeye bağlıdır, scope'larla sınırlıdır, süre verilebilir.
- Yenilemede eski key isteğe bağlı bir süre daha çalışabilir.
- Panel JWT'si gönderim API'sinde, API key yönetim API'sinde geçmez.
- Key'ler tarayıcıya veya mobil uygulamaya **gömülmemelidir**.

## Yetki

| Rol         | Kapsam                               |
| ----------- | ------------------------------------ |
| Super Admin | Bütün platform (`User.isSuperAdmin`) |
| Owner       | Organizasyonda her şey               |
| Admin       | Owner'ları yönetmek dışında her şey  |
| Developer   | Proje ve key yönetimi, okuma         |
| Viewer      | Yalnızca okuma                       |

Son owner silinemez veya düşürülemez.

Postrota'nın kendi e-postalarını (davet, şifre sıfırlama) gönderen kuruluşta proje, sağlayıcı ve alan adı ayarlarını yalnızca Super Admin değiştirir. Yoksa o kuruluşun yöneticisi sıfırlama bağlantılarını kendi sunucusuna yönlendirip herkesin hesabını alabilirdi. Birden fazla kuruluş varsa bu iş için ayrı bir kuruluş aç.

## Tenant ayrımı

Uygulama kontrolü ve PostgreSQL RLS birlikte çalışır. Ayrıntı: [ARCHITECTURE.md](ARCHITECTURE.md#tenant-ayrımı). Uygulama rolü tablo sahibi veya superuser **olmamalıdır**; API açılışta bunu kontrol eder ve aksi durumda başlamaz.

## Sırlar

- Sağlayıcı bilgileri AES-256-GCM ile, anahtar sürümüyle birlikte şifrelenir. Şifreli veri ait olduğu kayda bağlanır (AAD), başka satıra kopyalanamaz.
- E-postaların gövdesi, header'ları ve ekleri aynı yöntemle şifrelenir. Konu, adresler ve şablon metinleri şifrelenmez.
- Anahtar yalnızca ortam değişkeninden gelir. **Kaybolursa sağlayıcı bilgileri ve bekleyen e-postaların içeriği geri getirilemez.**
- Redis şifre ister ve dışarıya port açmaz.
- Generic SMTP sunucusu değiştirilirken şifre yeniden istenir; kayıtlı şifre başka sunucuya yönlendirilip okunamaz.
- İstek gövdeleri loglanmaz; `authorization` ve `cookie` header'ları maskelenir.

## Gönderim

- Gönderici projeye atanmış, domain'i TXT kaydıyla doğrulanmış olmalıdır. Açık relay yoktur.
- Proje duraklatılınca bekleyen e-postalar da durur. Arşivlenen projenin ve kapatılan göndericinin bekleyen e-postaları gönderilmez.
- Şifresiz SMTP yalnızca `ALLOW_PRIVATE_NETWORK=true` iken kullanılabilir.
- Satır sonu içeren konu, isim ve header'lar ile `From`, `Bcc` gibi ayrılmış header'lar reddedilir.
- SMTP hedefi DNS çözümünden sonra kontrol edilir, özel ağlar reddedilir, bağlantı doğrulanan IP'ye yapılır. `ALLOW_PRIVATE_NETWORK=true` bu korumayı kapatır; yalnızca kendi ağındaki relay için aç.
- E-posta içeriği API yanıtlarında ve loglarda yer almaz, `BODY_RETENTION_DAYS` sonunda silinir. Proje kendi süresini verebilir (0: gönderimden sonraki 15 dakika içinde); bekleyen e-postanın içeriği gönderilene kadar durur.
- `fake` sağlayıcı e-postaları sessizce yutar, production'da çalışmaz.

## Webhook'lar

- **Giden:** yalnızca `https`. Hedef her teslimde DNS çözümünden sonra kontrol edilir, özel ağlar reddedilir, bağlantı doğrulanan IP'ye yapılır, yönlendirme izlenmez. `ALLOW_PRIVATE_WEBHOOKS=true` bu korumayı kapatır ve SMTP ayarından bağımsızdır. İçerik HMAC-SHA256 ile imzalanır; zaman damgası eski isteklerin tekrar kullanılmasını önler.
- **Gelen:** her sağlayıcının kendi imzası veya gizli anahtarı doğrulanır. Doğrulanmayan istek hiçbir şeyi değiştirmez. SendGrid bildirimleri 24 saate kadar yeniden denediği için 25 saatten eski olanlar reddedilir.
- **Oracle:** adresin içindeki gizli anahtar doğrulanır. Abonelik onayı yalnızca `oraclecloud.com` altındaki bir adrese gider.
- **Geri dönen e-postalar:** posta kutusuna herkes yazabilir. Bir rapor ancak gönderilmiş bir e-postanın Message-ID'sini taşıyorsa sayılır ve yalnızca o e-postanın alıcısını engelleyebilir. IMAP sunucusuna SMTP ile aynı ağ kuralları uygulanır.

## Şablonlar

- Değişkenler HTML içinde kaçırılır; şablonda kod çalışmaz.
- Panel önizlemesi script'i kapalı, ayrı kökenli bir iframe'dedir.

## Panel

- Access token yalnızca bellekte durur, `localStorage` kullanılmaz.
- CSP her istekte yeni nonce üretir; panel başka sitede iframe içinde açılamaz.
- Davet ve şifre sıfırlama token'ları adresin `#` kısmındadır; sunucu loglarına ve `Referer` başlığına düşmez.
- Şifre sıfırlama bağlantısı 1 saat geçerlidir ve hesabın var olup olmadığını belli etmez.

## Bilinen sınırlar

- Şifreleme anahtarı uygulamanın ortamında durur: çalınan veritabanını veya yedeği korur, ele geçirilmiş sunucuyu korumaz.
- Giriş kodu e-postayla gelir. E-posta hesabı ele geçirilen kullanıcının şifresi sıfırlanıp koduna da ulaşılabilir.
- Örnek Traefik kurulumu Docker soketini okur; bu sokete erişen süreç sunucuyu yönetebilir. İstemiyorsan Traefik'i dosya tabanlı ayarla çalıştır.
