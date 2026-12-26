import { NextResponse, type NextRequest } from 'next/server';

const isDev = process.env.NODE_ENV === 'development';

/**
 * Serves the management API under the address of the dashboard, so the session cookie stays
 * first-party. In production the reverse proxy usually does this before a request gets here.
 */
function toApi(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4100';
  return NextResponse.rewrite(new URL(pathname + search, api));
}

export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith('/manage/')) return toApi(request);

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    // Template previews show images from anywhere. They run in a sandbox without scripts.
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    `connect-src 'self'${isDev ? ' ws:' : ''}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  // Browsers ignore it on plain http.
  if (!isDev) response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  // Invitation and reset links carry their token in the address.
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|icon.svg).*)'] };
