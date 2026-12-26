import { Controller, Get, Header, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { suppressionScopeKey, type Database } from '@postrota/database';
import { Keyring, notFound } from '@postrota/shared';
import { Public } from '../access/access.js';
import { UNSUBSCRIBE_CONTEXT } from '../emails/emails.service.js';
import { DATABASE } from '../infra/infra.module.js';

const page = (title: string, body: string) => `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="robots" content="noindex"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:15vh auto;padding:0 1.5rem;color:#18181b}
button{font:inherit;padding:.6rem 1.1rem;border:0;border-radius:.5rem;background:#18181b;color:#fff;cursor:pointer}
small{color:#71717a}</style></head><body><h1>${title}</h1>${body}</body></html>`;

/** The link in marketing emails. RFC 8058: mail clients POST to it without showing a page. */
@ApiExcludeController()
@Controller('unsubscribe/:token')
export class UnsubscribeController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly keyring: Keyring,
  ) {}

  /** Changes nothing: link scanners open every link in an email. */
  @Public()
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  show(@Param('token') token: string) {
    this.read(token);
    return page(
      'Abonelikten çık',
      `<p>Bu gönderenden artık tanıtım e-postası almayacaksın.<br><small>You will no longer receive marketing emails from this sender.</small></p>
<form method="post"><button>Abonelikten çık / Unsubscribe</button></form>`,
    );
  }

  @Public()
  @Post()
  @HttpCode(200)
  @Header('Content-Type', 'text/html; charset=utf-8')
  async unsubscribe(@Param('token') token: string) {
    const [projectId, email] = this.read(token);
    const project = await this.db.withSystem((tx) =>
      tx.project.findUnique({ where: { id: projectId }, select: { organizationId: true } }),
    );
    if (project) {
      const scope = { projectId, category: 'marketing' as const };
      await this.db.withTenant(project.organizationId, (tx) =>
        tx.suppressionEntry.createMany({
          data: [
            {
              ...scope,
              organizationId: project.organizationId,
              email: email.toLowerCase(),
              reason: 'unsubscribe',
              scopeKey: suppressionScopeKey(scope),
            },
          ],
          skipDuplicates: true,
        }),
      );
    }
    return page('Abonelikten çıktın', '<p>You have been unsubscribed.</p>');
  }

  private read(token: string): [projectId: string, email: string] {
    const value = this.keyring.unseal(token, UNSUBSCRIBE_CONTEXT);
    if (!Array.isArray(value)) throw notFound('Link');
    return value as [string, string];
  }
}
