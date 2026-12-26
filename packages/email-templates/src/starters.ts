import type { TemplateContent } from './render.js';

export const LOCALES = ['tr', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

export interface Starter extends TemplateContent {
  key: string;
  name: string;
  locale: Locale;
  text: string;
  sampleData: Record<string, string>;
}

interface Copy {
  name: string;
  subject: string;
  title: string;
  lines: string[];
  code?: string;
  button?: { label: string; url: string };
  note?: string;
}

const FOOTER = {
  tr: 'Bu e-postayı {{appName}} gönderdi.',
  en: 'This email was sent by {{appName}}.',
};

function toHtml({ title, lines, code, button, note }: Copy, locale: Locale): string {
  const paragraph = (text: string, style = 'margin:0 0 16px;color:#3f3f46') =>
    `<p style="${style}">${text}</p>`;
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6">
<tr><td style="padding:32px">
<div style="margin:0 0 24px;font-size:14px;font-weight:600;color:#71717a">{{appName}}</div>
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#18181b">${title}</h1>
${[
  ...lines.map((line) => paragraph(line)),
  ...(code
    ? [
        `<div style="margin:24px 0;padding:16px;border-radius:8px;background:#f4f4f5;text-align:center;font-family:Consolas,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:6px;color:#18181b">${code}</div>`,
      ]
    : []),
  ...(button
    ? [
        `<p style="margin:24px 0"><a href="${button.url}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:#18181b;color:#ffffff;font-weight:600;text-decoration:none">${button.label}</a></p>`,
      ]
    : []),
  ...(note ? [paragraph(note, 'margin:0;font-size:13px;color:#71717a')] : []),
].join('\n')}
</td></tr>
</table>
<p style="margin:16px 0 0;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;color:#71717a">${FOOTER[locale]}</p>
</td></tr>
</table>
</body>
</html>
`;
}

const toText = ({ title, lines, code, button, note }: Copy, locale: Locale) =>
  [title, ...lines, code, button && `${button.label}: ${button.url}`, note, `--\n${FOOTER[locale]}`]
    .filter(Boolean)
    .join('\n\n');

const COPIES: Record<string, { sample: Record<string, string>; tr: Copy; en: Copy }> = {
  welcome: {
    sample: { name: 'Deniz', actionUrl: 'https://example.com/start' },
    tr: {
      name: 'Hoş geldin',
      subject: '{{appName}} hesabın hazır',
      title: 'Hoş geldin {{name}}',
      lines: ['Hesabın açıldı. Hemen kullanmaya başlayabilirsin.'],
      button: { label: 'Başla', url: '{{actionUrl}}' },
    },
    en: {
      name: 'Welcome',
      subject: 'Your {{appName}} account is ready',
      title: 'Welcome {{name}}',
      lines: ['Your account is open. You can start using it right away.'],
      button: { label: 'Get started', url: '{{actionUrl}}' },
    },
  },
  'email-verification': {
    sample: { name: 'Deniz', actionUrl: 'https://example.com/verify', expiresIn: '24 saat' },
    tr: {
      name: 'E-posta doğrulama',
      subject: 'E-posta adresini doğrula',
      title: 'E-posta adresini doğrula',
      lines: ['Merhaba {{name}},', 'Bu adresin sana ait olduğunu doğrulamak için düğmeye bas.'],
      button: { label: 'Adresimi doğrula', url: '{{actionUrl}}' },
      note: 'Bağlantı {{expiresIn}} geçerli. Hesap açmadıysan bu e-postayı yok say.',
    },
    en: {
      name: 'Email verification',
      subject: 'Verify your email address',
      title: 'Verify your email address',
      lines: ['Hello {{name}},', 'Press the button to confirm that this address is yours.'],
      button: { label: 'Verify my address', url: '{{actionUrl}}' },
      note: 'The link is valid for {{expiresIn}}. Ignore this email if you did not sign up.',
    },
  },
  otp: {
    sample: { code: '482913', expiresIn: '10 dakika' },
    tr: {
      name: 'Tek kullanımlık kod',
      subject: '{{appName}} doğrulama kodun: {{code}}',
      title: 'Doğrulama kodun',
      lines: ['Giriş yapmak için bu kodu yaz.'],
      code: '{{code}}',
      note: 'Kod {{expiresIn}} geçerli. Kimseyle paylaşma. İsteği sen yapmadıysan bu e-postayı yok say.',
    },
    en: {
      name: 'One-time code',
      subject: 'Your {{appName}} code: {{code}}',
      title: 'Your verification code',
      lines: ['Enter this code to sign in.'],
      code: '{{code}}',
      note: 'The code is valid for {{expiresIn}}. Do not share it. Ignore this email if you did not ask for it.',
    },
  },
  'password-reset': {
    sample: { name: 'Deniz', actionUrl: 'https://example.com/reset', expiresIn: '1 saat' },
    tr: {
      name: 'Şifre sıfırlama',
      subject: 'Şifreni sıfırla',
      title: 'Şifreni sıfırla',
      lines: ['Merhaba {{name}},', 'Yeni bir şifre belirlemek için düğmeye bas.'],
      button: { label: 'Yeni şifre belirle', url: '{{actionUrl}}' },
      note: 'Bağlantı {{expiresIn}} geçerli. İsteği sen yapmadıysan şifren değişmez.',
    },
    en: {
      name: 'Password reset',
      subject: 'Reset your password',
      title: 'Reset your password',
      lines: ['Hello {{name}},', 'Press the button to choose a new password.'],
      button: { label: 'Choose a new password', url: '{{actionUrl}}' },
      note: 'The link is valid for {{expiresIn}}. Without it, your password stays the same.',
    },
  },
  'password-changed': {
    sample: { name: 'Deniz', changedAt: '26.12.2026 14:30' },
    tr: {
      name: 'Şifre değişti',
      subject: 'Şifren değiştirildi',
      title: 'Şifren değiştirildi',
      lines: ['Merhaba {{name}},', 'Hesabının şifresi {{changedAt}} tarihinde değiştirildi.'],
      note: 'Bunu sen yapmadıysan hemen şifreni sıfırla ve bize ulaş.',
    },
    en: {
      name: 'Password changed',
      subject: 'Your password was changed',
      title: 'Your password was changed',
      lines: ['Hello {{name}},', 'The password of your account was changed on {{changedAt}}.'],
      note: 'If this was not you, reset your password at once and contact us.',
    },
  },
  'subscription-activated': {
    sample: { name: 'Deniz', planName: 'Pro', renewsAt: '26.01.2027' },
    tr: {
      name: 'Abonelik başladı',
      subject: '{{planName}} aboneliğin başladı',
      title: 'Aboneliğin başladı',
      lines: [
        'Merhaba {{name}},',
        '{{planName}} aboneliğin kullanıma açıldı. Yenileme tarihi: {{renewsAt}}.',
      ],
    },
    en: {
      name: 'Subscription activated',
      subject: 'Your {{planName}} subscription is active',
      title: 'Your subscription is active',
      lines: [
        'Hello {{name}},',
        'Your {{planName}} subscription is active. It renews on {{renewsAt}}.',
      ],
    },
  },
  'subscription-expired': {
    sample: { name: 'Deniz', planName: 'Pro', actionUrl: 'https://example.com/renew' },
    tr: {
      name: 'Abonelik bitti',
      subject: '{{planName}} aboneliğin sona erdi',
      title: 'Aboneliğin sona erdi',
      lines: [
        'Merhaba {{name}},',
        '{{planName}} aboneliğin sona erdi. İstediğin zaman yenileyebilirsin.',
      ],
      button: { label: 'Aboneliği yenile', url: '{{actionUrl}}' },
    },
    en: {
      name: 'Subscription expired',
      subject: 'Your {{planName}} subscription has expired',
      title: 'Your subscription has expired',
      lines: [
        'Hello {{name}},',
        'Your {{planName}} subscription has expired. You can renew it at any time.',
      ],
      button: { label: 'Renew subscription', url: '{{actionUrl}}' },
    },
  },
  'payment-successful': {
    sample: { name: 'Deniz', amount: '249,00 TL', reference: 'INV-1042' },
    tr: {
      name: 'Ödeme alındı',
      subject: 'Ödemen alındı: {{amount}}',
      title: 'Ödemen alındı',
      lines: [
        'Merhaba {{name}},',
        '{{amount}} tutarındaki ödemen alındı. Referans: {{reference}}.',
      ],
    },
    en: {
      name: 'Payment successful',
      subject: 'Payment received: {{amount}}',
      title: 'We received your payment',
      lines: [
        'Hello {{name}},',
        'Your payment of {{amount}} was received. Reference: {{reference}}.',
      ],
    },
  },
  'payment-failed': {
    sample: { name: 'Deniz', amount: '249,00 TL', actionUrl: 'https://example.com/pay' },
    tr: {
      name: 'Ödeme alınamadı',
      subject: 'Ödemen alınamadı',
      title: 'Ödemen alınamadı',
      lines: [
        'Merhaba {{name}},',
        '{{amount}} tutarındaki ödemen alınamadı. Ödeme bilgilerini kontrol et.',
      ],
      button: { label: 'Tekrar dene', url: '{{actionUrl}}' },
    },
    en: {
      name: 'Payment failed',
      subject: 'Your payment failed',
      title: 'Your payment failed',
      lines: [
        'Hello {{name}},',
        'Your payment of {{amount}} failed. Please check your payment details.',
      ],
      button: { label: 'Try again', url: '{{actionUrl}}' },
    },
  },
  notification: {
    sample: {
      title: 'Bakım bildirimi',
      message: 'Pazar 02:00 ile 03:00 arasında bakım yapılacak.',
    },
    tr: {
      name: 'Genel bildirim',
      subject: '{{title}}',
      title: '{{title}}',
      lines: ['{{message}}'],
    },
    en: {
      name: 'General notification',
      subject: '{{title}}',
      title: '{{title}}',
      lines: ['{{message}}'],
    },
  },
};

export const STARTERS: Starter[] = Object.entries(COPIES).flatMap(([key, copies]) =>
  LOCALES.map((locale) => {
    const copy = copies[locale];
    return {
      key,
      locale,
      name: copy.name,
      subject: copy.subject,
      html: toHtml(copy, locale),
      text: toText(copy, locale),
      sampleData: { appName: 'Postrota', ...copies.sample },
    };
  }),
);

const INVITATION: Record<Locale, Copy> = {
  tr: {
    name: 'Davet',
    subject: '{{organizationName}} seni Postrota paneline davet etti',
    title: 'Postrota paneline davet edildin',
    lines: ['{{organizationName}} kuruluşuna katılmak için düğmeye bas.'],
    button: { label: 'Daveti kabul et', url: '{{actionUrl}}' },
    note: 'Bağlantı 7 gün geçerli. Bu daveti beklemiyorsan e-postayı yok say.',
  },
  en: {
    name: 'Invitation',
    subject: '{{organizationName}} invited you to Postrota',
    title: 'You are invited to Postrota',
    lines: ['Press the button to join {{organizationName}}.'],
    button: { label: 'Accept invitation', url: '{{actionUrl}}' },
    note: 'The link is valid for 7 days. Ignore this email if you did not expect it.',
  },
};

/** The code is not in the subject: subjects are stored as plain text and shown in the panel. */
const LOGIN_CODE: Record<Locale, Copy> = {
  tr: {
    name: 'Giriş kodu',
    subject: 'Postrota giriş kodun',
    title: 'Giriş kodun',
    lines: ['Merhaba {{name}},', 'Postrota paneline girmek için bu kodu yaz:'],
    code: '{{code}}',
    note: 'Kod 10 dakika geçerli. Girişi sen yapmadıysan şifreni hemen değiştir ve kodu kimseyle paylaşma.',
  },
  en: {
    name: 'Login code',
    subject: 'Your Postrota login code',
    title: 'Your login code',
    lines: ['Hello {{name}},', 'Enter this code to log in to Postrota:'],
    code: '{{code}}',
    note: 'The code is valid for 10 minutes. If this was not you, change your password at once and share the code with nobody.',
  },
};

/** What Postrota itself sends to the users of its dashboard. */
export function systemTemplate(
  kind: 'invitation' | 'password-reset' | 'login-code',
  locale: Locale,
) {
  if (kind === 'password-reset') {
    return STARTERS.find((starter) => starter.key === kind && starter.locale === locale)!;
  }
  const copy = (kind === 'login-code' ? LOGIN_CODE : INVITATION)[locale];
  return { subject: copy.subject, html: toHtml(copy, locale), text: toText(copy, locale) };
}
