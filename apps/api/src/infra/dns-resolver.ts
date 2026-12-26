import { resolveCname, resolveMx, resolveTxt } from 'node:dns/promises';
import { Injectable } from '@nestjs/common';
import { AppError } from '@postrota/shared';

@Injectable()
export class DnsResolver {
  async txt(name: string): Promise<string[]> {
    return (await this.lookup(() => resolveTxt(name))).map((chunks) => chunks.join(''));
  }

  async mx(name: string): Promise<{ priority: number; exchange: string }[]> {
    const records = await this.lookup(() => resolveMx(name));
    return records.sort((a, b) => a.priority - b.priority);
  }

  cname(name: string): Promise<string[]> {
    return this.lookup(() => resolveCname(name));
  }

  /** "No such record" is an answer. Anything else is not, and must not look like one. */
  private async lookup<T>(resolve: () => Promise<T[]>): Promise<T[]> {
    try {
      return await resolve();
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return [];
      throw new AppError('service_unavailable', 'DNS lookup failed, try again');
    }
  }
}
