import { generateKeyPairSync } from 'node:crypto';
import { createDatabase } from '@postrota/database';
import { EmailApiError, EmailClient } from '@postrota/sdk';
import { Keyring, openContent } from '@postrota/shared';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, ENCRYPTION_KEYS, PORTS } from './settings.mjs';

const OWNER_URL =
  process.env.E2E_DATABASE_OWNER_URL ??
  'postgresql://postrota:postrota_owner_dev@localhost:55440/postrota_e2e_test';
const DOMAIN = 'panel-test.example';

test.describe.configure({ mode: 'serial' });

let page: Page;
let client: EmailClient;
const problems: string[] = [];

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // The first visit has no session, an unfinished template cannot be rendered, and Playwright
    // looks into the preview, which refuses every script.
    const isExpected = /status of (401|422)|frame is sandboxed/.test(message.text());
    if (message.type() === 'error' && !isExpected) problems.push(message.text());
  });
});
test.afterAll(async () => {
  await page.close();
  expect(problems).toEqual([]);
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const dialog = () => page.getByRole('dialog');

test('signs in and comes back to the page that was asked for', async () => {
  await page.goto('/projects');
  await expect(page).toHaveURL(/\/login\?next=%2Fprojects$/);
  await page.getByLabel('E-posta').fill(ADMIN.email);
  await page.getByLabel('Şifre').fill('wrong-password-here');
  await button('Giriş yap').click();
  await expect(page.getByText('E-posta veya şifre yanlış.')).toBeVisible();
  await page.getByLabel('Şifre').fill(ADMIN.password);
  await button('Giriş yap').click();
  await expect(page.getByRole('heading', { name: 'Projeler' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Projeler' })).toBeVisible();
  // Browsers drop the tab, which would make this an address on another site.
  await page.goto('/login?next=/%09/evil.example');
  await expect(page).toHaveURL(`http://localhost:${PORTS.web}/`);
});

test('connects a provider', async () => {
  await page.goto('/providers');
  await button('Sağlayıcı ekle').first().click();
  await dialog()
    .getByRole('button', { name: /^Sahte/ })
    .click();
  await dialog().getByLabel('Ad', { exact: true }).fill('Deneme sağlayıcısı');
  await dialog().getByRole('button', { name: 'Ekle' }).click();
  await expect(page.getByRole('heading', { name: 'Deneme sağlayıcısı' })).toBeVisible();

  await button('Deneme sağlayıcısı işlemleri').click();
  await page.getByRole('menuitem', { name: 'Bağlantıyı dene' }).click();
  await expect(page.getByText('Bağlantı çalışıyor')).toBeVisible();

  await button('Deneme sağlayıcısı işlemleri').click();
  await page.getByRole('menuitem', { name: 'Kota ve ücret' }).click();
  await dialog().getByLabel('Günlük', { exact: true }).fill('10');
  await button('Kaydet').click();
  await expect(page.getByRole('meter', { name: 'Günlük' })).toBeVisible();
});

test('adds a domain with its DNS record, and a sender', async () => {
  await page.goto('/domains');
  await button('Alan adı ekle').first().click();
  await dialog().getByLabel('Alan adı').fill(DOMAIN);
  await dialog().getByRole('button', { name: 'Ekle' }).click();
  await expect(page.getByText('1. Sahipliği doğrula')).toBeVisible();
  await expect(button('Değeri kopyala')).toBeVisible();

  // There is no real DNS for this domain, so the test stands in for the check.
  const owner = createDatabase(OWNER_URL);
  await owner.client.domain.updateMany({
    where: { name: DOMAIN },
    data: { verifiedAt: new Date() },
  });
  await owner.client.$disconnect();
  await page.reload();
  await button('Düzenle').click();
  await dialog()
    .getByLabel(/Deneme sağlayıcısı/)
    .check();
  await button('Kaydet').click();
  await expect(page.getByText('Hazır', { exact: true })).toBeVisible();

  await page.goto('/senders');
  await button('Gönderici ekle').first().click();
  await dialog().getByLabel('Adres').fill(`noreply@${DOMAIN}`);
  await button('Kaydet').click();
  await expect(page.getByRole('cell', { name: `noreply@${DOMAIN}`, exact: true })).toBeVisible();
});

test('creates a project with an API key that the SDK can use', async () => {
  await page.goto('/projects');
  await button('Yeni proje').first().click();
  await dialog().getByLabel('Ad', { exact: true }).fill('Mağaza');
  await button('Oluştur').click();
  await expect(page.getByRole('heading', { name: 'Mağaza' })).toBeVisible();
  for (const [index, name] of ['Deneme sağlayıcısı', `noreply@${DOMAIN}`].entries()) {
    await button('Düzenle').nth(index).click();
    await dialog().getByLabel(name).check();
    await button('Kaydet').click();
    await expect(dialog()).toBeHidden();
    await expect(page.getByRole('listitem').filter({ hasText: name })).toBeVisible();
  }
  await page.getByRole('tab', { name: 'API anahtarları' }).click();
  await button('Yeni anahtar').click();
  await dialog().getByLabel('Ad', { exact: true }).fill('Sunucu');
  await dialog().getByLabel('Şablonları okuma').check();
  await button('Oluştur').click();
  await expect(page.getByText('Anahtarın hazır')).toBeVisible();
  const apiKey = (await dialog().locator('code').textContent()) ?? '';
  await button('Kaydettim').click();
  await expect(page.getByText(apiKey)).toBeHidden();

  client = new EmailClient({ apiKey, baseUrl: `http://localhost:${PORTS.api}` });
});

test('shows emails sent with the SDK and what happened to them', async () => {
  const from = `Mağaza <noreply@${DOMAIN}>`;
  const email = { from, to: 'ayse@example.net', subject: 'Siparişin yolda', text: 'Merhaba' };
  const sent = await client.send(email, { idempotencyKey: 'order-1' });
  expect(await client.send(email, { idempotencyKey: 'order-1' })).toEqual(sent);
  const batch = await client.sendBatch([
    { ...email, to: 'permanent-failure@example.net', subject: 'Olmayacak' },
    { ...email, to: 'unknown-outcome@example.net', subject: 'Belirsiz kalacak' },
    { ...email, from: 'intruder@other.example', subject: 'Reddedilecek' },
  ]);
  expect(batch[2]).toMatchObject({ error: { code: 'sender_not_allowed' } });
  await expect
    .poll(async () => (await client.get(sent.id)).status, { timeout: 15_000 })
    .toBe('accepted');
  await expect(client.get('00000000-0000-7000-8000-000000000000')).rejects.toThrow(EmailApiError);

  await page.goto('/emails');
  await expect(page.getByRole('row')).toHaveCount(4);
  await page.getByLabel('Konuda ara').fill('yolda');
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page).toHaveURL(/search=yolda/);
  await page.getByRole('cell', { name: 'Siparişin yolda' }).click();
  await expect(dialog().getByText(/1\. deneme · Deneme sağlayıcısı · Kabul edildi/)).toBeVisible();
  await button('Kapat').click();

  await page.goto('/emails?status=unknown');
  await page.getByRole('cell', { name: 'Belirsiz kalacak' }).click();
  await button('Gönderilmiş').click();
  await expect(dialog().getByText('Sağlayıcı kabul etti', { exact: true })).toBeVisible();
  await button('Kapat').click();

  const download = page.waitForEvent('download');
  await page.goto('/emails');
  await button('CSV indir').click();
  expect((await download).suggestedFilename()).toMatch(/^postrota-emails-.*\.csv$/);
});

test('edits, previews and publishes a template', async () => {
  await page.goto('/templates');
  await button('Yeni şablon').first().click();
  await dialog().getByLabel('Proje').selectOption({ label: 'Mağaza' });
  await dialog().getByLabel('Başlangıç').selectOption({ index: 1 });
  const key = await dialog().getByLabel('Anahtar').inputValue();
  await button('Oluştur').click();
  await page.getByLabel('Konu', { exact: true }).fill('Selam {{ad}}');
  await page.getByRole('textbox', { name: 'Düz metin' }).fill('Selam {{ad}}');
  await page.getByLabel('HTML', { exact: false }).first().fill('<h1>Selam {{ad}}</h1>');
  await page.getByLabel('Örnek veri (JSON)').fill('{}');
  await expect(page.getByText('Örnek veride eksik değişkenler: ad')).toBeVisible();
  await page.getByLabel('Örnek veri (JSON)').fill('{"ad": "<b>Ayşe</b>"}');
  const preview = page.frameLocator('iframe[title="Önizleme"]');
  await expect(preview.getByRole('heading')).toHaveText('Selam <b>Ayşe</b>');
  await button('Yayınla').click();
  await expect(page.getByText('Sürüm yayınlandı')).toBeVisible();

  const { id } = await client.send({
    from: `noreply@${DOMAIN}`,
    to: 'ayse@example.net',
    template: { key, locale: 'tr', data: { ad: 'Zeynep' } },
  });
  expect((await client.get(id)).subject).toBe('Selam Zeynep');
});

test('invites a colleague who can only look', async ({ browser }) => {
  await page.goto('/users');
  await button('Davet et').first().click();
  await dialog().getByLabel('E-posta').fill('izleyici@example.com');
  await dialog().getByLabel('Rol').selectOption('viewer');
  await dialog().getByRole('button', { name: 'Davet et' }).click();
  await expect(dialog().getByText(/Bu bağlantıyı kişiye kendin ilet/)).toBeVisible();
  const url = (await dialog().locator('code').textContent()) ?? '';

  const guest = await browser.newPage();
  await guest.goto(url);
  await guest.getByLabel('Adın').fill('İzleyen');
  await guest.getByLabel('Şifre').fill('another-test-password');
  await guest.getByRole('button', { name: 'Katıl' }).click();
  await expect(guest.getByRole('heading', { name: 'Genel bakış' })).toBeVisible();
  expect(guest.url()).not.toContain('#');
  await guest.goto('/providers');
  await expect(guest.getByRole('heading', { name: 'Deneme sağlayıcısı' })).toBeVisible();
  await expect(guest.getByRole('button', { name: 'Sağlayıcı ekle' })).toHaveCount(0);
  await guest.goto('/activity');
  await expect(guest.getByText('Bu sayfayı görme yetkin yok')).toBeVisible();
  await guest.close();
});

test('explains how SMTP and Oracle report what happened', async () => {
  const start = async (type: RegExp) => {
    await page.goto('/providers');
    await button('Sağlayıcı ekle').first().click();
    await dialog().getByRole('button', { name: type }).click();
  };
  await start(/SMTP ile|IMAP ile/);
  await dialog().getByLabel('Ad', { exact: true }).fill('Kendi sunucum');
  await dialog().getByLabel('Sunucu', { exact: true }).fill('smtp.example.com');
  await dialog().getByLabel('Port', { exact: true }).fill('587');
  await dialog().getByLabel('IMAP sunucusu').fill('imap.example.com');
  await expect(dialog().getByLabel('IMAP portu')).toHaveValue('993');
  if (process.env.E2E_SCREENSHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/smtp-form.png` });
  }
  await dialog().getByRole('button', { name: 'Ekle' }).click();
  await expect(page.getByRole('heading', { name: 'Kendi sunucum' })).toBeVisible();

  await start(/^Oracle/);
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  for (const [label, value] of [
    ['Ad', 'Oracle deneme'],
    ['Bölge', 'eu-frankfurt-1'],
    ['Compartment OCID', 'ocid1.compartment.oc1..aaaa'],
    ['Tenancy OCID', 'ocid1.tenancy.oc1..aaaa'],
    ['Kullanıcı OCID', 'ocid1.user.oc1..aaaa'],
    ['Anahtar parmak izi', Array<string>(16).fill('ab').join(':')],
    ['Özel anahtar (PEM)', privateKey.export({ type: 'pkcs8', format: 'pem' }) as string],
  ] as const) {
    await dialog().getByLabel(label, { exact: true }).fill(value);
  }
  await dialog().getByRole('button', { name: 'Ekle' }).click();
  await expect(page.getByRole('heading', { name: 'Oracle deneme' })).toBeVisible();
  await button('Oracle deneme işlemleri').click();
  await page.getByRole('menuitem', { name: 'Teslim bildirimleri' }).click();
  await button('Sır oluştur').click();
  await expect(dialog().locator('code').last()).toHaveText(
    new RegExp(`^http://postrota:[\\w-]+@localhost:${PORTS.api}/webhooks/providers/[\\w-]+$`),
  );
  if (process.env.E2E_SCREENSHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/oracle-webhook.png` });
  }
  await button('Kaydettim').click();
});

test('opens every page without an error', async () => {
  const pages = {
    '/': 'Genel bakış',
    '/emails': 'E-postalar',
    '/analytics': 'Analiz',
    '/queues': 'Kuyruklar',
    '/projects': 'Projeler',
    '/providers': 'Sağlayıcılar',
    '/routing': 'Yönlendirme',
    '/domains': 'Alan adları',
    '/senders': 'Göndericiler',
    '/templates': 'Şablonlar',
    '/suppressions': 'Engel listesi',
    '/api-keys': 'API anahtarları',
    '/webhooks': 'Webhooklar',
    '/users': 'Kullanıcılar',
    '/activity': 'Etkinlik',
    '/settings': 'Ayarlar',
  };
  for (const [path, title] of Object.entries(pages)) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page).toHaveTitle(`${title} · Postrota`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Yüklenemedi')).toHaveCount(0);
    if (process.env.E2E_SCREENSHOTS) {
      const name = path === '/' ? 'overview' : path.slice(1);
      await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${name}.png`, fullPage: true });
    }
  }
});

test('follows the dark theme of the system', async () => {
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const path of ['/', '/analytics', '/providers', '/emails']) {
    await page.goto(path);
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.waitForLoadState('networkidle');
    if (process.env.E2E_SCREENSHOTS) {
      const name = `dark-${path.slice(1)}`;
      await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${name}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
});

test('works on a phone', async () => {
  await page.setViewportSize({ width: 375, height: 780 });
  for (const path of ['/', '/emails', '/providers', '/templates', '/settings']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${path} scrolls sideways`).toBe(0);
    if (process.env.E2E_SCREENSHOTS && path === '/') {
      await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/phone.png` });
    }
  }
  await button('Menü').click();
  await dialog().getByRole('link', { name: 'Kuyruklar' }).click();
  await expect(page.getByRole('heading', { name: 'Kuyruklar' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
});

test('signs out', async () => {
  await page.goto('/');
  await button('Hesap menüsü').click();
  await page.getByRole('menuitem', { name: 'Çıkış yap' }).click();
  await expect(button('Giriş yap')).toBeVisible();
  await page.goto('/emails');
  await expect(page).toHaveURL(/\/login/);
});

/** Reads the last code from the database, because the fake provider delivers nothing. */
async function lastCode(): Promise<string | undefined> {
  const owner = createDatabase(OWNER_URL);
  const email = await owner.client.email.findFirst({
    where: { to: { has: ADMIN.email } },
    orderBy: { id: 'desc' },
  });
  await owner.client.$disconnect();
  const text = email && openContent(new Keyring(ENCRYPTION_KEYS), email)?.text;
  return /\b\d{6}\b/.exec(text ?? '')?.[0];
}

test('asks for an emailed code, except on a trusted device', async () => {
  const enterPassword = async () => {
    await page.goto('/login');
    await page.getByLabel('E-posta').fill(ADMIN.email);
    await page.getByLabel('Şifre').fill(ADMIN.password);
    await button('Giriş yap').click();
  };
  const signOut = async () => {
    await button('Hesap menüsü').click();
    await page.getByRole('menuitem', { name: 'Çıkış yap' }).click();
    await expect(button('Giriş yap')).toBeVisible();
  };
  await enterPassword();
  await expect(button('Hesap menüsü')).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByText('girişte e-posta kodu sorulmaz')).toBeVisible();
  await page.getByLabel('Proje', { exact: true }).selectOption({ label: 'Mağaza' });
  await page.getByLabel('Gönderen').selectOption(`noreply@${DOMAIN}`);
  await page
    .locator('form')
    .filter({ has: page.getByLabel('Gönderen') })
    .getByRole('button', { name: 'Kaydet' })
    .click();
  await expect(page.getByText('Sistem e-postası kaydedildi')).toBeVisible();
  await signOut();

  await enterPassword();
  await expect(page.getByRole('heading', { name: 'Giriş kodu' })).toBeVisible();
  await expect(page.getByText('6 haneli bir kod gönderdik')).toBeVisible();
  const code = (await lastCode())!;
  await page.getByLabel('Kod', { exact: true }).fill(code === '000000' ? '111111' : '000000');
  await button('Doğrula').click();
  await expect(page.getByText('Kod yanlış')).toBeVisible();
  if (process.env.E2E_SCREENSHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/login-code.png` });
  }
  await page.getByLabel('Kod', { exact: true }).fill(code);
  await page.getByLabel('Bu cihaza 30 gün güven').click();
  await button('Doğrula').click();
  await expect(button('Hesap menüsü')).toBeVisible();
  await signOut();

  await enterPassword();
  await expect(button('Hesap menüsü')).toBeVisible();
});
