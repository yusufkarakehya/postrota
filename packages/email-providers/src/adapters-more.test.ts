import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSesEvent, signAwsRequest, snsStringToSign } from './adapters/amazon-ses.js';
import { parseBrevoEvent } from './adapters/brevo.js';
import {
  InvalidWebhookError,
  PROVIDERS,
  type EmailMessage,
  type ProviderOptions,
} from './index.js';
import { verifyHexHmac, verifyStandardWebhook, verifyToken } from './webhook.js';

const options: ProviderOptions = { timeoutMs: 2000, allowPrivateNetwork: true, allowFake: true };
const message: EmailMessage = {
  messageId: 'm@example.com',
  idempotencyKey: '0190-id',
  from: { email: 'a@example.com', name: 'Çiğdem' },
  to: ['b@example.net'],
  cc: [],
  bcc: ['c@example.net'],
  replyTo: ['r@example.com'],
  subject: 'Hi',
  html: '<p>x</p>',
  text: 'x',
  headers: { 'X-A': '1' },
  attachments: [
    { filename: 'a.txt', contentType: 'text/plain', contentId: null, content: Buffer.from('hey') },
    { filename: 'l.png', contentType: 'image/png', contentId: 'logo', content: Buffer.from('p') },
  ],
};

let calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    (url: string, init: { headers: Record<string, string>; body?: string }): Promise<Response> => {
      calls.push({
        url,
        headers: init.headers,
        body: JSON.parse(init.body ?? '{}') as Record<string, unknown>,
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers }));
    },
  );
}
afterEach(() => vi.unstubAllGlobals());

const apiKey = { apiKey: 'key-12345678' };
const aws = { accessKeyId: 'AKIDEXAMPLE123456', secretAccessKey: 'x'.repeat(40) };
const mailjetKeys = { apiKey: 'public-key', secretKey: 'secret-key' };

describe('sending', () => {
  it('mailjet', async () => {
    answer(200, { Messages: [{ Status: 'success', To: [{ MessageUUID: 'u-1' }] }] });
    const provider = PROVIDERS.mailjet.open({}, mailjetKeys, options);
    expect(await provider.send(message)).toMatchObject({ providerMessageId: 'u-1' });
    expect(calls[0]!.body).toMatchObject({
      Messages: [
        {
          From: { Email: 'a@example.com', Name: 'Çiğdem' },
          Bcc: [{ Email: 'c@example.net' }],
          ReplyTo: { Email: 'r@example.com' },
          CustomID: '0190-id',
          Attachments: [{ Filename: 'a.txt', Base64Content: 'aGV5' }],
          InlinedAttachments: [{ ContentID: 'logo' }],
        },
      ],
    });
  });

  it('mailjet reports an unauthorized sender', async () => {
    const Errors = [{ ErrorCode: 'send-0008', ErrorMessage: 'no' }];
    answer(403, { Messages: [{ Status: 'error', Errors }] });
    const provider = PROVIDERS.mailjet.open({}, mailjetKeys, options);
    await expect(provider.send(message)).rejects.toMatchObject({ category: 'invalid_sender' });
  });

  it('mailtrap', async () => {
    answer(200, { success: true, message_ids: ['m-1', 'm-2'] });
    const provider = PROVIDERS.mailtrap.open({ stream: 'bulk' }, apiKey, options);
    expect(await provider.send(message)).toMatchObject({ providerMessageId: 'm-1' });
    expect(calls[0]).toMatchObject({
      url: 'https://bulk.api.mailtrap.io/api/send',
      body: {
        custom_variables: { postrota_email_id: '0190-id' },
        reply_to: { email: 'r@example.com' },
      },
    });
  });

  it('smtp2go, whose failures have status 200', async () => {
    answer(200, { data: { succeeded: 1, failed: 0, failures: [], email_id: 'e-1' } });
    const provider = PROVIDERS.smtp2go.open({ region: 'eu' }, apiKey, options);
    expect(await provider.send(message)).toMatchObject({ providerMessageId: 'e-1' });
    expect(calls[0]).toMatchObject({
      url: 'https://eu-api.smtp2go.com/v3/email/send',
      body: { inlines: [{ filename: 'logo' }], attachments: [{ filename: 'a.txt' }] },
    });
    for (const [reason, category] of [
      ['some reason', 'temporary'],
      ['552 Your monthly email allowance is exhausted', 'quota_exceeded'],
      ['550 Your username has exceeded the allowed sending rate', 'rate_limit'],
      ['550 Your IP address exceeded the allowed sending', 'rate_limit'],
      ['550 username rate limit exceeded', 'rate_limit'],
      ['421 Too many concurrent SMTP connections', 'rate_limit'],
      ['535 Incorrect authentication data', 'authentication'],
      ['550 Relay access denied - please authenticate', 'authentication'],
      ['550 That smtp username is not allowed to send', 'authentication'],
      ['550 that IP address on this account is not allowed to send', 'authentication'],
      [
        "This request is coming from an IP address that isn't in the IP allow list",
        'authentication',
      ],
      ['550 This ipaddr is blocked', 'authentication'],
      ['550 From header sender domain not verified', 'domain_verification'],
      ['550 Unable to verify sender address', 'invalid_sender'],
      ['550 Sender verify failed', 'invalid_sender'],
      ['550 That SMTP sender is not on your allowed list', 'invalid_sender'],
      ['550 Sender address <a@example.com> is on your banned list', 'invalid_sender'],
      ['550 Asked Not to Receive Your Email', 'invalid_recipient'],
      ['550 unroutable domain: example.invalid', 'invalid_recipient'],
      ['550 Recipient <a@example.com> is not on your allow list', 'permanent'],
    ]) {
      answer(200, { data: { succeeded: 0, failed: 1, failures: [reason] } });
      await expect(provider.send(message)).rejects.toMatchObject({ category });
    }
  });

  it('mailersend, which answers with a header', async () => {
    const warnings = [{ type: 'SOME_SUPPRESSED', recipients: [{ email: 'c@example.net' }] }];
    answer(202, { warnings }, { 'x-message-id': 'ms-1' });
    const provider = PROVIDERS.mailersend.open({}, apiKey, options);
    expect(await provider.send(message)).toEqual({
      providerMessageId: 'ms-1',
      rejectedRecipients: ['c@example.net'],
    });
    answer(422, { message: 'Your account reached its email usage limit. #MS42204' });
    await expect(provider.send(message)).rejects.toMatchObject({ category: 'quota_exceeded' });
    answer(202, { warnings: [{ type: 'ALL_SUPPRESSED' }] });
    await expect(provider.send(message)).rejects.toMatchObject({ category: 'invalid_recipient' });
  });

  it('sendgrid', async () => {
    answer(202, {}, { 'x-message-id': 'sg-1' });
    const provider = PROVIDERS.sendgrid.open({}, apiKey, options);
    expect(await provider.send(message)).toMatchObject({ providerMessageId: 'sg-1' });
    expect(calls[0]!.body).toMatchObject({
      content: [{ type: 'text/plain' }, { type: 'text/html' }],
      custom_args: { postrota_email_id: '0190-id' },
    });
    answer(403, { errors: [{ message: 'no', field: 'from' }] });
    await expect(provider.send(message)).rejects.toMatchObject({ category: 'invalid_sender' });
  });

  it('amazon ses', async () => {
    answer(200, { MessageId: 'ses-1' });
    const provider = PROVIDERS.amazon_ses.open({ region: 'eu-central-1' }, aws, options);
    expect(await provider.send(message)).toMatchObject({ providerMessageId: 'ses-1' });
    expect(calls[0]!.url).toBe('https://email.eu-central-1.amazonaws.com/v2/email/outbound-emails');
    expect(calls[0]!.body.FromEmailAddress).toBe('"=?UTF-8?B?w4dpxJ9kZW0=?=" <a@example.com>');
    answer(400, { message: 'x' }, { 'x-amzn-ErrorType': 'MailFromDomainNotVerifiedException:' });
    await expect(provider.send(message)).rejects.toMatchObject({ category: 'domain_verification' });
  });

  it('postal, only at an address that was checked', async () => {
    let received = '';
    let reply: object = { status: 'success', data: { message_id: 'p-1' } };
    let status = 200;
    const server = createServer((request, response) => {
      received = '';
      request.on('data', (chunk) => (received += chunk));
      request.on('end', () =>
        response.writeHead(status, { 'Retry-After': '7' }).end(JSON.stringify(reply)),
      );
    }).listen(0, '127.0.0.1');
    await expect.poll(() => server.listening).toBe(true);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const open = (allowPrivateNetwork: boolean, address = url) =>
      PROVIDERS.postal.open({ url: address }, apiKey, { ...options, allowPrivateNetwork });
    expect(await open(true).send(message)).toMatchObject({ providerMessageId: 'p-1' });
    expect(JSON.parse(received)).toMatchObject({ tag: '0190-id', plain_body: 'x' });
    reply = { status: 'error', data: { code: 'UnauthenticatedFromAddress', message: 'no' } };
    await expect(open(true).send(message)).rejects.toMatchObject({
      category: 'domain_verification',
    });
    status = 429;
    await expect(open(true).send(message)).rejects.toMatchObject({ retryAfterSeconds: 7 });
    // Answers that the Response class does not accept must not end the process.
    for (status of [205, 999])
      await open(true)
        .send(message)
        .catch(() => undefined);
    received = '';
    await expect(open(false).send(message)).rejects.toMatchObject({ code: 'insecure_url' });
    await expect(open(false, 'https://127.0.0.1').send(message)).rejects.toMatchObject({
      code: 'private_address',
    });
    expect(received).toBe('');
    server.close();
  });
});

it('signs AWS requests exactly like curl --aws-sigv4', () => {
  const headers = signAwsRequest(
    'POST',
    new URL('http://127.0.0.1:18099/v2/email/outbound-emails'),
    '{"a":"ü"}',
    'eu-central-1',
    { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    'ses',
    new Date('2026-12-26T06:26:39Z'),
  );
  expect(headers.authorization).toBe(
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261226/eu-central-1/ses/aws4_request, ' +
      'SignedHeaders=content-type;host;x-amz-date, ' +
      'Signature=4479cddfd1f4c8249ff2c0b7a8ec5699e762b7f43ff350fbf18008ac10a2b771',
  );
});

describe('webhook signatures', () => {
  // Example of the Standard Webhooks specification.
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const headers = {
    'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek',
    'webhook-timestamp': '1614265330',
    'webhook-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
  };
  const body = '{"test": 2432232314}';
  const now = 1614265330_000;

  it('accept the example of the specification and refuse changes', () => {
    verifyStandardWebhook('webhook', headers, body, secret, now);
    const refuse = (change: object, text = body, at = now) =>
      expect(() =>
        verifyStandardWebhook('webhook', { ...headers, ...change }, text, secret, at),
      ).toThrow(InvalidWebhookError);
    refuse({}, `${body} `);
    refuse({}, body, now + 6 * 60_000);
    refuse({ 'webhook-timestamp': 'x' });
    refuse({ 'webhook-signature': undefined });
  });

  it('check tokens in both authorization schemes', () => {
    verifyToken({ authorization: 'Bearer s3cret' }, 's3cret');
    const basic = (text: string) => `Basic ${Buffer.from(text).toString('base64')}`;
    verifyToken({ authorization: basic('postrota:s3cret') }, 's3cret');
    for (const authorization of [undefined, 'Bearer ', basic('s3cret'), basic('a:b')]) {
      expect(() => verifyToken({ authorization }, 's3cret')).toThrow(InvalidWebhookError);
    }
    expect(() => verifyHexHmac(undefined, 'x', 's')).toThrow(InvalidWebhookError);
  });

  it('check public key signatures of sendgrid and postal', async () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const publicKey = ec.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const events = JSON.stringify([
      { event: 'bounce', type: 'bounce', email: 'b@x.net', timestamp: 1, postrota_email_id: 'id' },
    ]);
    const at = (hoursAgo: number) => {
      const timestamp = String(Math.floor(Date.now() / 1000 - hoursAgo * 3600));
      const signature = sign('sha256', Buffer.from(timestamp + events), ec.privateKey);
      return {
        headers: {
          'x-twilio-email-event-webhook-timestamp': timestamp,
          'x-twilio-email-event-webhook-signature': signature.toString('base64'),
        },
        body: events,
      };
    };
    const request = at(0);
    const { receive } = PROVIDERS.sendgrid.webhook!;
    expect(await receive(request, publicKey)).toMatchObject([
      { type: 'bounced', permanent: true, emailId: 'id' },
    ]);
    expect(() => receive({ ...request, body: '[]' }, publicKey)).toThrow(InvalidWebhookError);
    // SendGrid repeats a request for a day. A recording sent again after that is refused.
    expect(await receive(at(24), publicKey)).toHaveLength(1);
    for (const hours of [26, -1]) {
      expect(() => receive(at(hours), publicKey)).toThrow('too old');
    }

    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const hook = JSON.stringify({
      event: 'MessageSent',
      timestamp: 1.5,
      uuid: 'e',
      payload: { message: { message_id: 'p', to: 'b@x.net', tag: 'id' } },
    });
    const pem = rsa.publicKey.export({ format: 'pem', type: 'spki' }) as string;
    const rsaSignature = sign('sha256', Buffer.from(hook), rsa.privateKey).toString('base64');
    const signed = { headers: { 'x-postal-signature-256': rsaSignature }, body: hook };
    expect(await PROVIDERS.postal.webhook!.receive(signed, pem)).toMatchObject([
      { type: 'delivered', providerMessageId: 'p', emailId: 'id' },
    ]);
  });

  it('refuse SNS messages of other topics and certificates from other hosts', async () => {
    const { receive } = PROVIDERS.amazon_ses.webhook!;
    const send = (value: object) => receive({ headers: {}, body: JSON.stringify(value) }, 'arn:a');
    await expect(send({ TopicArn: 'arn:b' })).rejects.toThrow(InvalidWebhookError);
    for (const host of ['evil.com', 'sns.eu-west-1.amazonaws.com.evil.com', 'x@evil.com']) {
      await expect(
        send({ TopicArn: 'arn:a', SigningCertURL: `https://${host}/cert.pem` }),
      ).rejects.toThrow('not from Amazon SNS');
    }
    for (const path of ['other', 'cert.pem?x=1']) {
      const SigningCertURL = `https://sns.eu-west-1.amazonaws.com/${path}`;
      await expect(send({ TopicArn: 'arn:a', SigningCertURL })).rejects.toThrow('not from');
    }
    expect(snsStringToSign({ Type: 'Notification', Message: 'm', TopicArn: 't' })).toBe(
      'Message\nm\nTopicArn\nt\nType\nNotification\n',
    );
  });
});

describe('events', () => {
  it('of ses name each recipient', () => {
    const event = {
      eventType: 'Bounce',
      mail: {
        messageId: 'x',
        tags: { postrota_email_id: ['id'] },
        timestamp: '2026-01-01T00:00:00Z',
      },
      bounce: {
        bounceType: 'Permanent',
        timestamp: '2026-01-01T00:00:01Z',
        bouncedRecipients: [{ emailAddress: 'b@x.net', diagnosticCode: '550' }],
      },
    };
    expect(parseSesEvent(event, 'n')).toMatchObject([
      { type: 'bounced', permanent: true, recipient: 'b@x.net', reason: '550', emailId: 'id' },
    ]);
  });

  it('of brevo tell hard and soft bounces apart and skip the unknown', () => {
    const parse = (event: string) => parseBrevoEvent({ event, ts_event: 1, email: 'b@x.net' })[0];
    expect(parse('hard_bounce')).toMatchObject({ type: 'bounced', permanent: true });
    expect(parse('soft_bounce')).toMatchObject({ type: 'bounced', permanent: false });
    expect(parse('unsubscribed')).toBeUndefined();
  });
});
