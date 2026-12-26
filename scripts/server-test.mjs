/**
 * Sends one real email through a running Postrota and follows it.
 * Copy server-test.example.json to server-test.json in the project root and fill it in first.
 * Safe to run again: it reuses the provider, domain, sender and project it created.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const file = process.argv[2] ?? 'server-test.json';
const settings = JSON.parse(await readFile(file, 'utf8'));
const base = settings.apiUrl.replace(/\/$/, '');
const PROJECT = 'Postrota server test';

async function call(method, path, { token, body, headers } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (response.ok) return text ? JSON.parse(text) : null;
  throw new Error(`${method} ${path} -> ${response.status}\n${text.slice(0, 1000)}`);
}

const step = (text) => console.log(`\n• ${text}`);
function stop(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

step('Giriş yapılıyor');
const login = await call('POST', '/manage/v1/auth/login', {
  body: { email: settings.adminEmail, password: settings.adminPassword },
});
const token = login.accessToken;
const { organizations } = await call('GET', '/manage/v1/auth/me', { token });
const org = `/manage/v1/orgs/${organizations[0].id}`;

/** Finds an item in a list endpoint or creates it. */
async function ensure(path, matches, body) {
  let cursor = '';
  do {
    const page = await call('GET', `${org}${path}?limit=100${cursor}`, { token });
    const found = page.data.find(matches);
    if (found) return found;
    cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : '';
  } while (cursor);
  return call('POST', org + path, { token, body });
}

step(`Sağlayıcı: ${settings.provider.name}`);
const provider = await ensure(
  '/providers',
  ({ name }) => name === settings.provider.name,
  settings.provider,
);
await call('PATCH', `${org}/providers/${provider.id}`, {
  token,
  body: { config: settings.provider.config, credentials: settings.provider.credentials },
});
const connection = await call('POST', `${org}/providers/${provider.id}/verify`, { token });
if (connection.status === 'failed') {
  stop(`Sağlayıcıya bağlanılamadı: ${connection.error.category} - ${connection.error.message}`);
}
console.log(
  connection.status === 'ok'
    ? '  Bağlantı çalışıyor'
    : '  Bu sağlayıcı bağlantı testi sunmuyor, gönderimle denenecek',
);

const domainName = settings.senderEmail.split('@')[1].toLowerCase();
step(`Domain: ${domainName}`);
const domain = await ensure('/domains', ({ name }) => name === domainName, { name: domainName });
if (!domain.verifiedAt) {
  try {
    await call('POST', `${org}/domains/${domain.id}/verify`, { token });
  } catch (error) {
    if (!String(error.message).includes('409')) throw error;
    const { name, value } = domain.verificationRecord;
    stop(
      `DNS'e şu TXT kaydını ekle, birkaç dakika bekle ve komutu yeniden çalıştır:\n\n  Ad:    ${name}\n  Değer: ${value}`,
    );
  }
}
const providerIds = [...new Set([...(domain.providerIds ?? []), provider.id])];
await call('PUT', `${org}/domains/${domain.id}/providers`, { token, body: { ids: providerIds } });

const senderEmail = settings.senderEmail.toLowerCase();
const sender = await ensure('/senders', ({ email }) => email === senderEmail, {
  email: senderEmail,
});
const project = await ensure('/projects', ({ name }) => name === PROJECT, { name: PROJECT });
const projectPath = `${org}/projects/${project.id}`;
await call('PUT', `${projectPath}/providers`, { token, body: { ids: [provider.id] } });
await call('PUT', `${projectPath}/senders`, { token, body: { ids: [sender.id] } });
const apiKey = await call('POST', `${projectPath}/api-keys`, {
  token,
  body: {
    name: 'server-test',
    scopes: ['emails:send', 'emails:read'],
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  },
});

try {
  step(`Gönderiliyor: ${settings.recipient}`);
  const options = {
    token: apiKey.key,
    headers: { 'Idempotency-Key': randomUUID() },
    body: {
      from: senderEmail,
      to: settings.recipient,
      subject: 'Postrota sunucu testi',
      html: '<p>Merhaba, bu e-posta <b>Postrota</b> kuyruğundan geçerek gönderildi. Türkçe: ğüşıöç</p>',
      text: 'Merhaba, bu e-posta Postrota kuyruğundan geçerek gönderildi. Türkçe: ğüşıöç',
    },
  };
  const first = await call('POST', '/v1/emails', options);
  const second = await call('POST', '/v1/emails', options);
  if (first.id !== second.id) stop('Aynı istek iki e-posta oluşturdu');

  let email;
  const deadline = Date.now() + 120_000;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    email = await call('GET', `/v1/emails/${first.id}`, { token: apiKey.key });
  } while (['queued', 'processing', 'deferred'].includes(email.status) && Date.now() < deadline);

  for (const { number, status, provider: used, errorCategory, errorMessage } of email.attempts) {
    console.log(
      `  ${number}. deneme: ${status} (${used?.name})${errorCategory ? ` ${errorCategory}: ${errorMessage}` : ''}`,
    );
  }
  if (!['accepted', 'delivered'].includes(email.status))
    stop(`Sonuç: ${email.status} ${email.lastErrorMessage ?? ''}`);
  console.log(
    `\n✓ Sağlayıcı e-postayı kabul etti. ${settings.recipient} kutusuna ve spam klasörüne bak.\n  E-posta kimliği: ${email.id}`,
  );
} finally {
  await call('DELETE', `${projectPath}/api-keys/${apiKey.id}`, { token });
}
