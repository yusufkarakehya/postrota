# Postrota

Çok sağlayıcılı e-posta orkestrasyon platformu. Önce [PROGRESS.md](PROGRESS.md) oku; tasarım kararları [ARCHITECTURE.md](ARCHITECTURE.md) içinde.

## Komutlar

- `pnpm infra:up` PostgreSQL ve Redis'i başlatır (testler için gerekir)
- `pnpm db:setup` migration, roller, ilk yönetici
- `pnpm dev` geliştirme sunucusu
- `pnpm check` build, tip, lint, format, test. Bir aşama bitmeden önce temiz olmalı.
- `pnpm --filter "@postrota/web" test:e2e` panelin tarayıcı testleri, önce `pnpm build` ister. Yüklü Edge için `E2E_BROWSER_CHANNEL=msedge`.

## Kurallar

- Proje ESM: göreli import'lar `.js` ile biter.
- Bütün rotalar varsayılan olarak giriş ister. `:orgId` içeren rota `@RequirePermission` olmadan çalışmaz.
- Tenant tablolarına yalnızca `db.withTenant` ile eriş. `withSystem` sadece tenant henüz bilinmiyorsa kullanılır.
- Yeni tenant tablosu: `organizationId` + migration'da `enable_tenant_isolation`.
- Hata fırlatırken `AppError` kullan. Yeni kod `packages/shared/src/errors.ts` içine eklenir.
- Değişiklik ve audit kaydı aynı transaction'da yazılır. Audit'e sır yazılmaz.
- Panel tipleri `apps/api/src/contract.ts` üzerinden gelir; API yanıtı değişince API'yi yeniden derle.
- `apps/web` içinde `@/` alias'ı kullanılır, `.js` uzantısı yazılmaz.
- Grafik ve durum renkleri `globals.css` içindeki değişkenlerden gelir.
- Decorator'lı parametrelerde interface'ler `import type` ile alınır.
- Sağlayıcı adapter'ı yazmadan önce resmi API dokümanını oku; özellik varsayma.
- Testler gerçek PostgreSQL ve Redis kullanır, gerçek e-posta sağlayıcısına asla bağlanmaz.

## Sürüm notları

- Prisma 7.10.1: Prisma 8'in `@prisma/client` paketi 26.12.2026'da kararlı yayımlanmamıştı.
- TypeScript 6.0.3: typescript-eslint henüz 7'yi desteklemiyor.
