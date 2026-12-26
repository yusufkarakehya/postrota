# Postrota

[Türkçe](README.tr.md)

A self-hosted platform that puts several email providers behind one API.

Your applications hand their emails to a single address. Postrota picks a suitable provider, stays within its quota, moves on to the next one when it fails, tracks what happened and shows it in a dashboard. It is not an SMTP server: the providers do the sending.

> **Status:** early. The code is complete and its tests pass, but **no email has been sent through a real provider yet**. The adapters follow the official documentation of each provider and are tested against simulated answers.

## Features

- **Routing:** five strategies, rules, quotas, rate limits, circuit breaker, and no paid sending unless you allow it
- **Reliability:** transactional outbox, priority queues, retries, idempotency keys, recovery after a crash
- **Content:** versioned templates in several languages, attachments, scheduling, batches, unsubscribe links, suppression list
- **Webhooks:** delivery events from the providers, signed events to your applications
- **Security:** isolated organizations with PostgreSQL row-level security, roles, login codes by email, encrypted credentials and email content, audit log
- **Operations:** Docker images, Traefik example, backups, Prometheus, OpenTelemetry

The dashboard and the detailed documents are in Turkish for now.

## Quick start

You need Node.js 22.12+, pnpm 10 and Docker.

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:setup
pnpm dev
```

The `infra` scripts call `docker-compose`. If you only have `docker compose`, run `docker compose up -d --wait postgres redis` instead of `pnpm infra:up`.

- Dashboard: http://localhost:3100
- API: http://localhost:4100
- Swagger: http://localhost:4100/docs
- First login: `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `.env`

To try it without sending real email, add the fake provider (**Sahte**) in the dashboard.

## Sending from your application

In the dashboard: add a provider, verify your domain, add a sender, create a project and assign both to it, then create an API key.

```ts
import { EmailClient } from '@postrota/sdk';

const postrota = new EmailClient({
  apiKey: process.env.POSTROTA_API_KEY!,
  baseUrl: 'https://mail-api.example.com',
});
await postrota.send(
  { from: 'noreply@example.com', to: 'jane@example.net', subject: 'Hello', text: 'Hello' },
  { idempotencyKey: 'order-42-confirmation' },
);
```

**Never** put an API key into a browser or a mobile app. The [SDK](packages/sdk/README.md) is not on npm yet; build it from this repository.

## Providers

| Provider                                                                            | Delivery events                             |
| ----------------------------------------------------------------------------------- | ------------------------------------------- |
| Amazon SES, Brevo, MailerSend, Mailjet, Mailtrap, Postal, Resend, SendGrid, SMTP2GO | Yes                                         |
| Oracle Cloud Email Delivery                                                         | Yes, after some setup in the Oracle console |
| Generic SMTP                                                                        | Only bounces, read from a mailbox over IMAP |

Provider limits are not built in. You enter the limits of your own account. Postrota does not help to get around the terms of a provider, for example with several accounts.

## Development

```bash
pnpm check
```

This builds, type-checks, lints and tests everything. The tests **wipe** the databases whose names end with `_test`, and never contact a real provider.

## Documents (Turkish)

[Architecture](ARCHITECTURE.md) · [Database](DATABASE_DESIGN.md) · [API](API_DESIGN.md) · [Security](SECURITY.md) · [Deployment](DEPLOYMENT.md) · [Progress](PROGRESS.md)

## License

[AGPL-3.0](LICENSE). If you change Postrota and offer it over a network, you must give its users your source code. The [SDK](packages/sdk/LICENSE) is under the MIT license, so you can use it in any application.
