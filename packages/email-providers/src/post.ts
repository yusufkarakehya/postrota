import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { resolveHost } from './network.js';

const MAX_RESPONSE_BYTES = 256 * 1024;

export interface PinnedRequest {
  body: string | Uint8Array<ArrayBuffer>;
  headers: Record<string, string>;
  timeoutMs: number;
  allowPrivateNetwork: boolean;
}

/**
 * Posts to an address chosen by a user. Connects only to the address that was checked, so a second
 * DNS answer cannot lead to an internal service, and does not follow redirects.
 */
export async function postPinned(
  target: string,
  { body, headers, timeoutMs, allowPrivateNetwork }: PinnedRequest,
): Promise<Response> {
  const url = new URL(target);
  if (url.protocol !== 'https:' && !(allowPrivateNetwork && url.protocol === 'http:')) {
    throw new Error('Only https addresses are allowed');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const address = await resolveHost(host, allowPrivateNetwork);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.request(
      {
        host: address,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        method: 'POST',
        path: url.pathname + url.search,
        ...(!isIP(host) && { servername: host }),
        headers: {
          Host: url.host,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'Postrota/1.0',
          ...headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => {
          // An exception in this callback would end the process, and the server picks the status.
          try {
            const status = response.statusCode ?? 502;
            const text = [204, 205, 304].includes(status) ? null : Buffer.concat(chunks);
            const retryAfter = response.headers['retry-after'];
            resolve(
              new Response(text, {
                status,
                ...(retryAfter && { headers: { 'Retry-After': retryAfter } }),
              }),
            );
          } catch {
            reject(new Error('The server sent an invalid response'));
          }
        };
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_RESPONSE_BYTES) chunks.push(chunk);
          else response.destroy();
        });
        // After the status line, a broken connection no longer changes the result.
        response.on('close', finish);
        response.on('error', finish);
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}
