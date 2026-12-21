import { NextResponse, type NextRequest } from 'next/server';

/** Passes the locale in the path to the root layout, which sets the page language. */
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set('x-cards-locale', req.nextUrl.pathname.startsWith('/en') ? 'en' : 'lv');
  return NextResponse.next({ request: { headers } });
}
export const config = { matcher: ['/', '/lv/:path*', '/en/:path*', '/dev/:path*'] };
