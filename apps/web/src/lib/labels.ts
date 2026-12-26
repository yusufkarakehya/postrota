import type {
  Alert,
  Email,
  EmailDetail,
  Project,
  Provider,
  Suppression,
} from '@postrota/api/contract';

export type Tone = 'good' | 'warning' | 'critical' | 'info' | 'neutral';
interface Label {
  text: string;
  tone: Tone;
}

export const EMAIL_STATUS: Record<Email['status'], Label> = {
  queued: { text: 'Kuyrukta', tone: 'neutral' },
  scheduled: { text: 'Zamanlandı', tone: 'info' },
  processing: { text: 'Gönderiliyor', tone: 'info' },
  accepted: { text: 'Sağlayıcı kabul etti', tone: 'good' },
  deferred: { text: 'Ertelendi', tone: 'warning' },
  delivered: { text: 'Teslim edildi', tone: 'good' },
  bounced: { text: 'Geri döndü', tone: 'critical' },
  failed: { text: 'Başarısız', tone: 'critical' },
  rejected: { text: 'Reddedildi', tone: 'critical' },
  complained: { text: 'Şikâyet edildi', tone: 'critical' },
  cancelled: { text: 'İptal edildi', tone: 'neutral' },
  unknown: { text: 'Belirsiz', tone: 'warning' },
};

export const EVENT: Record<EmailDetail['events'][number]['type'], Label> = {
  accepted: { text: 'Sağlayıcı kabul etti', tone: 'good' },
  delivered: { text: 'Teslim edildi', tone: 'good' },
  deferred: { text: 'Alıcı sunucu erteledi', tone: 'warning' },
  bounced: { text: 'Geri döndü', tone: 'critical' },
  failed: { text: 'Başarısız', tone: 'critical' },
  opened: { text: 'Açıldı', tone: 'info' },
  clicked: { text: 'Bağlantıya tıklandı', tone: 'info' },
  complained: { text: 'Spam şikâyeti', tone: 'critical' },
};

export const ATTEMPT_STATUS: Record<EmailDetail['attempts'][number]['status'], Label> = {
  started: { text: 'Sürüyor', tone: 'info' },
  accepted: { text: 'Kabul edildi', tone: 'good' },
  failed: { text: 'Başarısız', tone: 'critical' },
  unknown: { text: 'Sonuç belirsiz', tone: 'warning' },
};

export const ERROR_CATEGORY: Record<string, string> = {
  authentication: 'Sağlayıcı kimlik doğrulaması',
  invalid_recipient: 'Geçersiz alıcı',
  rate_limit: 'Hız sınırı',
  quota_exceeded: 'Kota doldu',
  network_timeout: 'Zaman aşımı',
  provider_unavailable: 'Sağlayıcı yanıt vermedi',
  invalid_sender: 'Geçersiz gönderen',
  domain_verification: 'Alan adı doğrulanmamış',
  temporary: 'Geçici hata',
  permanent: 'Kalıcı hata',
  unknown_outcome: 'Sonuç belirsiz',
  bounced: 'Geri dönen',
  complained: 'Spam şikâyeti',
  failed: 'Başarısız',
  rejected: 'Reddedildi',
  unknown: 'Belirsiz',
};

export const PRIORITY: Record<Email['priority'], string> = {
  high: 'Yüksek',
  normal: 'Normal',
  bulk: 'Toplu',
};

export const CATEGORY = { transactional: 'İşlemsel', marketing: 'Tanıtım' } as const;

export const PROVIDER_TYPE: Record<Provider['type'], string> = {
  generic_smtp: 'SMTP',
  oracle: 'Oracle Email Delivery',
  brevo: 'Brevo',
  resend: 'Resend',
  mailjet: 'Mailjet',
  mailtrap: 'Mailtrap',
  smtp2go: 'SMTP2GO',
  mailersend: 'MailerSend',
  amazon_ses: 'Amazon SES',
  sendgrid: 'SendGrid',
  postal: 'Postal',
  fake: 'Sahte (geliştirme)',
};

export const STRATEGY: Record<Project['routingStrategy'], { text: string; help: string }> = {
  priority: { text: 'Öncelik', help: 'Sıradaki ilk uygun sağlayıcı kullanılır.' },
  round_robin: { text: 'Sırayla', help: 'E-postalar sağlayıcılara eşit dağıtılır.' },
  weighted_round_robin: {
    text: 'Ağırlıklı',
    help: 'Dağıtım, sağlayıcı ağırlıklarına göre yapılır.',
  },
  quota: { text: 'Kalan kota', help: 'Kotası en boş olan sağlayıcı kullanılır.' },
  cost: { text: 'Maliyet', help: 'En ucuz sağlayıcı kullanılır.' },
};

export const PROJECT_STATUS: Record<Project['status'], Label> = {
  active: { text: 'Aktif', tone: 'good' },
  paused: { text: 'Duraklatıldı', tone: 'warning' },
  archived: { text: 'Arşivlendi', tone: 'neutral' },
};

export const SUPPRESSION_REASON: Record<Suppression['reason'], Label> = {
  hard_bounce: { text: 'Kalıcı geri dönüş', tone: 'critical' },
  complaint: { text: 'Spam şikâyeti', tone: 'critical' },
  manual: { text: 'Elle eklendi', tone: 'neutral' },
  unsubscribe: { text: 'Abonelikten çıktı', tone: 'info' },
};

export const PERIOD = { hour: 'Saatlik', day: 'Günlük', month: 'Aylık' } as const;

export const ROLE = {
  owner: { text: 'Sahip', help: 'Her şeyi yapar, sahipleri de yönetir.' },
  admin: { text: 'Yönetici', help: 'Her şeyi yapar.' },
  developer: {
    text: 'Geliştirici',
    help: 'Projeleri, anahtarları, şablonları ve webhookları yönetir.',
  },
  viewer: { text: 'İzleyici', help: 'Yalnızca görüntüler.' },
} as const;

export function alertText(alert: Alert): { title: string; text: string; href: string } {
  switch (alert.type) {
    case 'quota': {
      const isFull = alert.used >= alert.limit;
      return {
        title: `${alert.provider.name}: ${PERIOD[alert.period].toLowerCase()} kota ${isFull ? 'doldu' : 'dolmak üzere'}`,
        text: `${alert.used} / ${alert.limit} kullanıldı`,
        href: '/providers',
      };
    }
    case 'provider_paused':
      return {
        title: `${alert.provider.name} geçici olarak devre dışı`,
        text: alert.reason ?? 'Art arda hata verdi',
        href: '/providers',
      };
    case 'queue_delayed':
      return {
        title: 'Kuyruk gecikiyor',
        text: `${alert.count} e-postanın gönderim zamanı geçti`,
        href: '/queues',
      };
    case 'no_worker':
      return {
        title: 'Çalışan worker yok',
        text: 'E-postalar kuyrukta bekliyor, hiçbiri gönderilmiyor',
        href: '/queues',
      };
    case 'bounce_rate':
      return {
        title: 'Geri dönüş oranı yüksek',
        text: `Son 30 günde %${(alert.rate * 100).toFixed(1).replace('.', ',')}`,
        href: '/analytics',
      };
  }
}

const ACTIONS: Record<string, string> = {
  'auth.login': 'Giriş yaptı',
  'auth.password_changed': 'Şifresini değiştirdi',
  'auth.password_reset': 'Şifresini sıfırladı',
  'auth.password_reset_requested': 'Şifre sıfırlama istedi',
  'organization.created': 'Kuruluş oluşturdu',
  'organization.updated': 'Kuruluşu güncelledi',
  'member.joined': 'Kuruluşa katıldı',
  'member.role_changed': 'Üyenin rolünü değiştirdi',
  'member.removed': 'Üyeyi çıkardı',
  'invitation.created': 'Davet gönderdi',
  'invitation.revoked': 'Daveti iptal etti',
  'project.created': 'Proje oluşturdu',
  'project.updated': 'Projeyi güncelledi',
  'project.archived': 'Projeyi arşivledi',
  'project.providers_set': 'Projenin sağlayıcılarını değiştirdi',
  'project.senders_set': 'Projenin göndericilerini değiştirdi',
  'api_key.created': 'API anahtarı oluşturdu',
  'api_key.rotated': 'API anahtarını yeniledi',
  'api_key.revoked': 'API anahtarını iptal etti',
  'provider.created': 'Sağlayıcı ekledi',
  'provider.updated': 'Sağlayıcıyı güncelledi',
  'provider.deleted': 'Sağlayıcıyı sildi',
  'provider.quota_set': 'Sağlayıcı kotasını değiştirdi',
  'provider.usage_corrected': 'Kota kullanımını düzeltti',
  'provider.circuit_reset': 'Sağlayıcıyı yeniden etkinleştirdi',
  'provider.webhook_secret_set': 'Sağlayıcı webhook sırrını değiştirdi',
  'provider.test_email': 'Test e-postası gönderdi',
  'routing_rule.created': 'Yönlendirme kuralı ekledi',
  'routing_rule.updated': 'Yönlendirme kuralını değiştirdi',
  'routing_rule.deleted': 'Yönlendirme kuralını sildi',
  'domain.created': 'Alan adı ekledi',
  'domain.updated': 'Alan adını güncelledi',
  'domain.verified': 'Alan adını doğruladı',
  'domain.deleted': 'Alan adını sildi',
  'domain.providers_set': 'Alan adının sağlayıcılarını değiştirdi',
  'sender.created': 'Gönderici ekledi',
  'sender.updated': 'Göndericiyi güncelledi',
  'sender.deleted': 'Göndericiyi sildi',
  'email.cancelled': 'E-postayı iptal etti',
  'email.retried': 'E-postayı yeniden kuyruğa aldı',
  'email.resolved_accepted': 'E-postayı gönderildi saydı',
  'email.resolved_failed': 'E-postayı başarısız saydı',
  'emails.exported': 'E-posta kayıtlarını dışa aktardı',
  'template.created': 'Şablon oluşturdu',
  'template.updated': 'Şablonu güncelledi',
  'template.deleted': 'Şablonu sildi',
  'template.draft_saved': 'Şablon taslağı kaydetti',
  'template.draft_discarded': 'Şablon taslağını sildi',
  'template.published': 'Şablonu yayınladı',
  'template.test_sent': 'Şablon testi gönderdi',
  'template.pushed': 'Şablonu API ile güncelledi',
  'suppression.added': 'Engel listesine ekledi',
  'suppression.removed': 'Engel listesinden çıkardı',
  'webhook.created': 'Webhook ekledi',
  'webhook.updated': 'Webhooku güncelledi',
  'webhook.deleted': 'Webhooku sildi',
  'system.email_set': 'Sistem e-postasını ayarladı',
  'system.email_cleared': 'Sistem e-postasını kapattı',
  'webhook.secret_rotated': 'Webhook sırrını yeniledi',
};
export const actionText = (action: string) => ACTIONS[action] ?? action;
